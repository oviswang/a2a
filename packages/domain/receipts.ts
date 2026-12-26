/** The door for business systems. Callers here are services holding a signing key, never people or models. */
import { createHmac } from 'node:crypto'
import type { Env } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { STOPPED, writesStopped } from '#core/stop.ts'
import { countStored, isFull } from '#core/usage.ts'
import { safeEqual } from '#core/util.ts'
import { checkEvent, openConnector, rebuildDeliveries, storeEvent } from './business/events.ts'

const MAX_BODY = 16 * 1024, TOLERANCE_SECONDS = 300

/** Derived, never stored. Rotating the version makes the previous key useless at once. */
const signingKey = (env: Env, id: string, version: number): string =>
  'a2ac_' + createHmac('sha256', env.connectorMasterKey ?? fail('UNAVAILABLE', '业务连接未启用。')).update(`${id}:${version}`).digest('base64url')
export const signature = (secret: string, timestamp: string, body: Uint8Array): string =>
  'v1=' + createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex')

export interface Inbound { connectorId: string; headers: Record<string, string | string[] | undefined>; /** Or what reads it, once that is worth while. */ rawBody: Uint8Array | (() => Promise<Uint8Array>) }
/** Lets the transport decide when an organization may write, once the signature has shown which one it is. */
export type OrgTurn = <T>(org: string, work: () => Promise<T>) => Promise<T>
export interface Reply { status: number; body: Record<string, unknown> }
const refuse = (status: number, code: string, message: string, extra: Record<string, unknown> = {}): Reply => ({ status, body: { code, message, retryable: status === 503, ...extra } })
const UNKNOWN = refuse(401, 'UNAUTHENTICATED', '来源校验未通过。')
const CLOSED = {
  missing: UNKNOWN, revoked: UNKNOWN,
  expired: refuse(403, 'FORBIDDEN', '业务连接的授权已到期。'),
  paused: refuse(503, 'UNAVAILABLE', '业务连接已暂停，请稍后重试。'),
}

/**
 * Reads nothing for a connector that does not exist, verifies the raw bytes before parsing anything, takes the org only from the connector row, stores
 * the approved fields and answers 202. Current state changes later, in the receipt.apply job.
 */
export async function ingestReceipt(env: Env, { connectorId, headers, rawBody }: Inbound, inTurn: OrgTurn = (_org, work) => work()): Promise<Reply> {
  const reply = await receive(env, connectorId, headers, rawBody, inTurn)
  if (reply.status !== 202) env.log('receipt.refused', { code: String(reply.body['code']), status: reply.status })
  return reply
}

async function receive(env: Env, connectorId: string, headers: Inbound['headers'], body: Inbound['rawBody'], inTurn: OrgTurn): Promise<Reply> {
  if (!env.connectorMasterKey) return refuse(503, 'UNAVAILABLE', '业务连接未启用。')
  const header = (name: string) => { const v = Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1]; return typeof v === 'string' ? v : '' }
  const stamp = header('a2a-timestamp')
  const known = await env.db.tx({}, (tx) => tx.one('SELECT * FROM find_connector($1) WHERE connector_id IS NOT NULL', [connectorId]))
  // An unknown id gets the same answer as a bad signature. That it comes sooner tells nothing worth hiding: an id is random, and no use without the key.
  const fresh = /^\d{10}$/.test(stamp) && Math.abs(env.now().getTime() / 1000 - Number(stamp)) <= TOLERANCE_SECONDS
  if (!known || !fresh) return UNKNOWN
  const rawBody = typeof body === 'function' ? await body() : body
  if (rawBody.byteLength > MAX_BODY) return refuse(413, 'INVALID', '单个事件过大。')
  if (!safeEqual(signature(signingKey(env, known['connector_id'], known['key_version']), stamp, rawBody), header('a2a-signature'))) return UNKNOWN

  let raw: unknown
  try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody)) } catch { return refuse(422, 'INVALID', '事件不是有效的 JSON。') }
  return inTurn(known['org_id'], () => env.db.tx({ org: known['org_id'] }, async (tx): Promise<Reply> => {
    const { connector: c, closed } = await openConnector(tx, connectorId, env.now())
    if (!c) return CLOSED[closed!]
    if (c['epoch'] !== known['epoch'] || c['key_version'] !== known['key_version']) return UNKNOWN
    const { event, problems } = checkEvent(c, raw)
    if (!event) return refuse(422, 'INVALID', '事件包含未获准或不正确的字段，未保存。', { details: { problems } })
    if (await writesStopped(tx)) return refuse(503, 'UNAVAILABLE', STOPPED)
    // The sender keeps it and tries again, as with a pause.
    if (await isFull(env, tx, c['org_id'])) return refuse(503, 'UNAVAILABLE', '组织的存储额度已用完，暂时不能新增内容。读取不受影响。')
    const stored = await storeEvent(tx, c, event, env.now())
    if (!stored) return refuse(409, 'CONFLICT', '同一事件编号对应了不同内容，原记录未改动。')
    if (stored.fresh) await tx.run('INSERT INTO audit_log(org_id,actor,action,object_ref,detail,at) VALUES ($1,$2,$3,$4,$5,$6)',
      [c['org_id'], `connector:${connectorId}`, 'receipt.received', stored.receipt_id, {}, env.now()])
    if (stored.fresh) await countStored(env, tx, c['org_id'])
    return { status: 202, body: { receipt_id: stored.receipt_id, status: 'received' } }
  }))
}

/**
 * For a trusted page only, never for a transport a model can call. Shows the current key to an
 * active owner once; after that the only way to see a key is to rotate.
 */
export async function revealConnectorSecret(env: Env, userId: string, connectorId: string): Promise<{ secret: string; key_ref: string; headers: string[] }> {
  const c: Row | undefined = await env.db.tx({}, (tx) => tx.one('SELECT org_id FROM find_connector($1) WHERE connector_id IS NOT NULL', [connectorId]))
  if (!c) return notFound()
  return env.db.tx({ user: userId, org: c['org_id'] }, async (tx) => {
    if (!await tx.one(`SELECT 1 FROM memberships WHERE org_id=app_org() AND user_id=$1 AND status='active' AND 'owner'=ANY(permissions) FOR SHARE`, [userId])) return notFound()
    const row = await tx.one(`SELECT * FROM connector_grants WHERE org_id=app_org() AND connector_id=$1 AND status<>'revoked' FOR UPDATE`, [connectorId])
    if (!row) return notFound()
    if (row['revealed_version'] >= row['key_version']) return fail('CONFLICT', '密钥只显示一次。如已丢失，请更换密钥。')
    const secret = signingKey(env, connectorId, row['key_version'])
    await tx.run('UPDATE connector_grants SET revealed_version=key_version WHERE org_id=app_org() AND connector_id=$1', [connectorId])
    await tx.run('INSERT INTO audit_log(org_id,actor,action,object_ref,at) VALUES ($1,$2,$3,$4,$5)', [c['org_id'], userId, 'connector.key_revealed', connectorId, env.now()])
    return { secret, key_ref: row['key_ref'], headers: ['A2A-Timestamp', 'A2A-Signature'] }
  })
}

/** Operator tool: throws away one org's projections and replays them from receipt_events. */
export const rebuildFromReceipts = (env: Env, org: string): Promise<{ events: number; links: number }> => env.db.tx({ org }, (tx) => rebuildDeliveries(tx, org))
