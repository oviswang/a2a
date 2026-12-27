/**
 * Handing a finished export to the person who asked for it, from the trusted pages only. Never an MCP
 * tool. Every step repeats every check, and a package whose rights have narrowed is withdrawn for good.
 */
import type { Env } from '#core/types.ts'
import type { Tx, Row } from '#core/db.ts'
import { AppError, fail, notFound } from '#core/errors.ts'
import { refuseWhenStopped } from '#core/stop.ts'
import { newSecret, sha256 } from '#core/util.ts'
import { listOwnOrgs } from '#core/trusted.ts'
import { stopReason } from '#domain/exports/checks.ts'
import { auditExport, endExport, objectKey } from '#ops/exports.ts'

type Outcome<T> = { ok: T } | { blocked: string }

/** The export, wherever among this person's organizations it is, provided they are the one who asked for it. */
async function locate(env: Env, userId: string, exportId: string): Promise<string> {
  for (const o of await listOwnOrgs(env, userId)) {
    if (await env.db.tx({ user: userId, org: o['id'] }, (tx) => tx.one('SELECT 1 FROM exports WHERE org_id=$1 AND export_id=$2 AND requested_by=$3', [o['id'], exportId, userId]))) return o['id']
  }
  return notFound()
}

/** Runs `use` on a downloadable export, or withdraws it. The withdrawal commits before the refusal is thrown. */
async function whileDownloadable<T>(env: Env, userId: string, org: string, find: (tx: Tx) => Promise<Row | undefined>, use: (tx: Tx, x: Row) => Promise<T>): Promise<T> {
  const out = await env.db.tx({ user: userId, org }, async (tx): Promise<Outcome<T>> => {
    // First, because ending a membership takes this row and then the person's tickets.
    await tx.one('SELECT 1 FROM memberships WHERE org_id=$1 AND user_id=$2 FOR SHARE', [org, userId])
    const x = await find(tx)
    if (!x || x['requested_by'] !== userId) return notFound()
    if (x['status'] === 'expired' || x['expires_at'] <= env.now()) return fail('CONFLICT', '这个导出已过期，请重新导出。')
    if (x['status'] !== 'ready') return fail('CONFLICT', ['queued', 'building'].includes(x['status']) ? '导出还没有准备好。' : '这个导出已失效，请重新导出。')
    const why = await stopReason(tx, x, env.now())
    if (why === 'exports_paused') return fail('UNAVAILABLE', '组织已暂停导出。')      // a pause can be lifted; keep the package
    if (!why) { await refuseWhenStopped(tx); return { ok: await use(tx, x) } }
    await endExport(tx, x['export_id'], 'blocked', why)
    await auditExport(tx, org, userId, 'export.blocked', x['export_id'], { reason: why })
    await tx.run(`INSERT INTO outbox(org_id,topic,event_key) VALUES ($1,'export.discard',$2) ON CONFLICT DO NOTHING`, [org, x['export_id']])
    return { blocked: x['export_id'] }
  })
  if ('ok' in out) return out.ok
  // The queued job deletes it again if this attempt fails.
  await env.objects.delete(org, objectKey(out.blocked)).catch(() => env.log('export.discard_failed'))
  return fail('CONFLICT', '权限已变化，这个导出已失效，请重新导出。')
}

const LOCKED = 'SELECT * FROM exports WHERE org_id=$1 AND export_id=$2 FOR UPDATE'

/** A one-time ticket, valid for a few minutes. Asking again cancels the previous one. Only its hash is stored. */
export async function issueTicket(env: Env, userId: string, exportId: string): Promise<{ ticket: string; expires_at: string; package_digest: string; size_bytes: number }> {
  const org = await locate(env, userId, exportId), ticket = newSecret()
  return whileDownloadable(env, userId, org, (tx) => tx.one(LOCKED, [org, exportId]), async (tx, x) => {
    const until = new Date(Math.min(env.now().getTime() + env.ttl.ticketMinutes * 60_000, x['expires_at'].getTime()))
    await tx.run('DELETE FROM download_tickets WHERE org_id=$1 AND export_id=$2 AND redeemed_at IS NULL', [org, exportId])
    await tx.run('INSERT INTO download_tickets(org_id,ticket_hash,export_id,user_id,expires_at) VALUES ($1,$2,$3,$4,$5)', [org, sha256(ticket), exportId, userId, until])
    await auditExport(tx, org, userId, 'export.ticket_issued', exportId)
    return { ticket, expires_at: until.toISOString(), package_digest: x['package_digest'], size_bytes: x['size_bytes'] }
  })
}

/** Uses the ticket up and returns the package. Of two simultaneous attempts, one succeeds. */
export async function redeemDownload(env: Env, userId: string, ticket: string): Promise<{ filename: string; body: Uint8Array; package_digest: string }> {
  const hash = sha256(ticket)
  const org = (await env.db.tx({ user: userId }, (tx) => tx.one('SELECT find_ticket_org($1) AS org', [hash])))?.['org'] as string | null
  if (!org) return notFound()
  return whileDownloadable(env, userId, org, async (tx) => {
    const t = await tx.one('SELECT export_id FROM download_tickets WHERE org_id=$1 AND ticket_hash=$2 AND user_id=$3', [org, hash, userId])
    if (!t) return undefined
    const x = await tx.one(LOCKED, [org, t['export_id']])        // the export before its tickets, as when a new ticket is issued
    if (!await tx.run('UPDATE download_tickets SET redeemed_at=$3 WHERE org_id=$1 AND ticket_hash=$2 AND redeemed_at IS NULL AND expires_at>$3', [org, hash, env.now()])) return fail('CONFLICT', '下载凭据已使用或已过期，请重新获取。')
    return x
  }, async (tx, x) => {
    const body = await env.objects.get(org, x['object_key'])
    // Thrown inside the transaction: a storage failure does not use the ticket up.
    if (!body || sha256(body) !== x['package_digest']) throw new AppError('UNAVAILABLE', '导出文件暂时无法读取，请稍后重试。')
    await auditExport(tx, org, userId, 'export.downloaded', x['export_id'], { package_digest: x['package_digest'] })
    return { filename: `a2a-${org}-${x['snapshot_at'].toISOString().slice(0, 10)}.zip`, body, package_digest: x['package_digest'] }
  })
}
