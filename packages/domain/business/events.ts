/** Business receipts after they are authenticated: field rules, storage, ordering, linking, replay. */
import type { Row, Tx } from '#core/db.ts'
import { validate } from '#core/execute.ts'
import { fail } from '#core/errors.ts'
import { digestOf, newId } from '#core/util.ts'
import { scan } from '#contracts/content-checks.mjs'
import { code, int, label, obj, REVISION, str, when } from './schema.ts'

export const CORE_FIELDS = ['event_id', 'project', 'delivery_id', 'revision', 'source_revision', 'status'] as const
export const OPTIONAL_FIELDS = ['review_ref', 'rubric_rev', 'occurred_at', 'rework_minutes', 'cost_minor', 'currency'] as const
export const FIELDS: readonly string[] = [...CORE_FIELDS, ...OPTIONAL_FIELDS]
export const INTEGER_FIELDS: readonly string[] = ['revision', 'source_revision', 'rework_minutes', 'cost_minor']
const EVENT = obj({
  event_id: code, project: label, delivery_id: code, revision: REVISION, source_revision: REVISION,
  status: { type: 'string', enum: ['accepted', 'rejected', 'withdrawn'] },
  review_ref: code, rubric_rev: code, occurred_at: when, rework_minutes: int(0, 1_000_000),
  cost_minor: int(0, 1_000_000_000_000), currency: str(3, { pattern: '^[A-Z]{3}$' }),   // the cost of this one piece; an amount without its currency means nothing
}, [...CORE_FIELDS])

const DAY = 86_400_000
export interface Problem { field: string; rule: string }
export interface BusinessEvent { payload: Record<string, string | number>; digest: string }
export const mappedProjects = (c: Row): Record<string, string> => c['projects']

/** Checks one event against the global schema and this connector's own approval. Problems never repeat a value or an unknown name. */
export function checkEvent(connector: Row, raw: unknown): { event?: BusinessEvent; problems: Problem[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { problems: [{ field: '/', rule: 'not_an_object' }] }
  const problems: Problem[] = [], fields = Object.keys(raw)
  if (fields.some((k) => !FIELDS.includes(k))) problems.push({ field: '(other)', rule: 'unknown_field' })
  for (const k of fields) if (FIELDS.includes(k) && !connector['fields'].includes(k)) problems.push({ field: k, rule: 'field_not_approved' })
  for (const p of validate(EVENT, raw)) {
    const [path = '', rule = ''] = p.split(' ')
    if (rule.startsWith('required:')) problems.push({ field: rule.slice(9), rule: 'missing' })
    else if (!rule.startsWith('additionalProperties')) problems.push({ field: path.slice(1), rule: 'invalid' })
  }
  for (const [k, other] of [['cost_minor', 'currency'], ['currency', 'cost_minor']] as const) if (fields.includes(k) && !fields.includes(other)) problems.push({ field: other, rule: 'missing' })
  if (problems.length) return { problems }
  const e = raw as Record<string, string | number>, hit = scan(e)[0]
  if (hit) return { problems: [{ field: hit.path.slice(1), rule: 'sensitive' }] }
  const project = Object.hasOwn(mappedProjects(connector), String(e['project'])) ? mappedProjects(connector)[String(e['project'])] : undefined
  if (!project) return { problems: [{ field: 'project', rule: 'unmapped_project' }] }
  return { problems: [], event: { payload: { ...e, project }, digest: digestOf(e) } }
}

/** Locks one connector and says why it cannot accept events now, if it cannot. */
export async function openConnector(tx: Tx, id: string, now: Date): Promise<{ connector?: Row; closed?: 'missing' | 'revoked' | 'expired' | 'paused' }> {
  const c = await tx.one(`SELECT g.*, o.connectors_paused OR o.writes_paused AS org_paused, o.auto_archive FROM connector_grants g JOIN orgs o ON o.id=g.org_id
    WHERE g.org_id=app_org() AND g.connector_id=$1 FOR SHARE OF g`, [id])
  if (!c) return { closed: 'missing' }
  if (c['status'] === 'revoked') return { closed: 'revoked' }
  if (c['valid_until'] <= now) return { closed: 'expired' }
  if (c['status'] === 'paused' || c['org_paused']) return { closed: 'paused' }
  return { connector: c }
}

export const queue = (tx: Tx, org: string, topic: string, key: string, payload: Record<string, unknown> = {}, due: Date | null = null): Promise<number> =>
  tx.run('INSERT INTO outbox(org_id,topic,event_key,payload,next_at) VALUES ($1,$2,$3,$4,coalesce($5,now())) ON CONFLICT DO NOTHING', [org, topic, key, payload, due])

/**
 * Persists an event once. Null means the source reused an event id for different content; nothing is
 * changed. `fresh` says whether it still has to be applied because of this call. `imported`: a maintainer confirmed it, so it need not wait for automatic archiving.
 */
export async function storeEvent(tx: Tx, c: Row, e: BusinessEvent, now: Date, imported = false): Promise<{ receipt_id: string; fresh: boolean } | null> {
  const receipt = newId('rcpt'), id = e.payload['event_id']
  const fresh = await tx.run(`INSERT INTO receipt_events(org_id,connector_id,event_id,receipt_id,digest,payload,connector_epoch,received_at,imported)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (org_id,connector_id,event_id) DO NOTHING`, [c['org_id'], c['connector_id'], id, receipt, e.digest, e.payload, c['epoch'], now, imported])
  if (!fresh) {
    const prior = await tx.one('SELECT receipt_id, digest FROM receipt_events WHERE org_id=app_org() AND connector_id=$1 AND event_id=$2', [c['connector_id'], id])
    if (prior?.['digest'] !== e.digest) return null
    const released = imported && await tx.run(`UPDATE receipt_events SET imported=true WHERE org_id=app_org() AND receipt_id=$1 AND state='received' AND NOT imported`, [prior['receipt_id']])
    if (released) await queue(tx, c['org_id'], 'receipt.apply', `${prior['receipt_id']}:imported`, { receipt_id: prior['receipt_id'] })
    return { receipt_id: prior['receipt_id'], fresh: !!released }
  }
  await queue(tx, c['org_id'], 'receipt.apply', receipt, { receipt_id: receipt })
  const purge = new Date((Math.floor(now.getTime() / DAY) + c['retention_days'] + 1) * DAY)   // midnight after the last allowed day
  await queue(tx, c['org_id'], 'receipts.purge', `${c['connector_id']}:${purge.toISOString().slice(0, 10)}`, { connector_id: c['connector_id'] }, purge)
  return { receipt_id: receipt, fresh: true }
}

/** Receipts and uses may arrive in either order at the same moment; whoever comes second must see the first. */
export const lockDeliveries = (tx: Tx, org: string): Promise<void> => tx.lock(`deliveries:${org}`)

export type Applied = 'applied' | 'historical' | 'duplicate' | 'conflict'
/** Moves the current state of one delivery revision. Only a higher source_revision may; equal but different marks a conflict. */
async function advance(tx: Tx, e: Row): Promise<Applied> {
  const { event_id, project, delivery_id, revision, source_revision, status, review_ref, ...metrics } = e['payload']
  const key = [e['org_id'], e['connector_id'], project, delivery_id, revision]
  const prior = await tx.one(`SELECT d.source_revision, r.payload - 'event_id' = $6::jsonb - 'event_id' AS same FROM delivery_current d JOIN receipt_events r USING (org_id,connector_id,event_id)
    WHERE d.org_id=$1 AND d.connector_id=$2 AND d.project=$3 AND d.delivery_id=$4 AND d.revision=$5`, [...key, e['payload']])
  if (prior && source_revision < prior['source_revision']) return 'historical'
  if (prior && source_revision === prior['source_revision']) {
    if (prior['same']) return 'duplicate'
    await tx.run('UPDATE delivery_current SET conflicted=true WHERE org_id=$1 AND connector_id=$2 AND project=$3 AND delivery_id=$4 AND revision=$5', key)
    return 'conflict'
  }
  await tx.run(`INSERT INTO delivery_current(org_id,connector_id,project,delivery_id,revision,source_revision,status,event_id,review_ref,metrics,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT (org_id,connector_id,project,delivery_id,revision) DO UPDATE SET source_revision=excluded.source_revision, status=excluded.status, conflicted=false,
      event_id=excluded.event_id, review_ref=excluded.review_ref, metrics=excluded.metrics, updated_at=excluded.updated_at`,
    [...key, source_revision, status, event_id, review_ref ?? null, metrics, e['processed_at']])
  return 'applied'
}

/**
 * Links uses to deliveries by org + project + delivery + revision, only where the connector's
 * mapping was in force when both sides were known. Everything else stays unknown. The rule reads
 * recorded times only, so a rebuild gives the same links as the live path did.
 */
export async function linkUses(tx: Tx, only?: { project: string; delivery_id: string; revision: number }): Promise<number> {
  return tx.run(`INSERT INTO use_delivery_links(org_id,use_id,connector_id,project,delivery_id,revision,linked_at)
    SELECT d.org_id, u.use_id, d.connector_id, d.project, d.delivery_id, d.revision, greatest(u.created_at, e.known_at)
    FROM delivery_current d JOIN connector_grants c USING (org_id,connector_id)
    JOIN uses u ON u.org_id=d.org_id AND u.project=d.project AND u.delivery_id=d.delivery_id AND u.delivery_revision=d.revision
    JOIN LATERAL (SELECT min(r.processed_at) AS known_at FROM receipt_events r WHERE r.org_id=d.org_id AND r.connector_id=d.connector_id AND r.state NOT IN ('received','dropped')
      AND r.payload->>'project'=d.project AND r.payload->>'delivery_id'=d.delivery_id AND (r.payload->>'revision')::int=d.revision) e ON true
    WHERE d.org_id=app_org() AND EXISTS (SELECT 1 FROM jsonb_each_text(c.projects) p WHERE p.value=d.project)
      AND greatest(u.created_at, e.known_at) < least(c.valid_until, coalesce(c.inactive_since,'infinity'))
      AND ($1::text IS NULL OR (d.project=$1 AND d.delivery_id=$2 AND d.revision=$3))
    ON CONFLICT DO NOTHING`, [only?.project ?? null, only?.delivery_id ?? null, only?.revision ?? null])
}

/** Applies one stored event after checking again that the approval it arrived under still stands. */
export async function applyReceipt(tx: Tx, org: string, receiptId: string, now: Date): Promise<Applied | 'dropped' | 'waiting' | 'done'> {
  await lockDeliveries(tx, org)
  const e = await tx.one(`SELECT * FROM receipt_events WHERE org_id=app_org() AND receipt_id=$1 AND state='received' FOR UPDATE`, [receiptId])
  if (!e) return 'done'
  const { connector: c, closed } = await openConnector(tx, e['connector_id'], now)
  if (closed === 'paused') {                       // resuming a connector sweeps at once; an org-wide pause is polled
    const quarter = 900_000, next = Math.floor(Date.now() / quarter) + 1
    await queue(tx, org, 'receipts.sweep', String(next), {}, new Date(next * quarter))
    return 'waiting'
  }
  if (!c || c['epoch'] !== e['connector_epoch'] || !Object.values(mappedProjects(c)).includes(e['payload'].project)) {
    await tx.run(`UPDATE receipt_events SET state='dropped', payload='{}', processed_at=$2 WHERE org_id=app_org() AND receipt_id=$1`, [receiptId, now])
    return 'dropped'
  }
  if (!c['auto_archive'] && !e['imported']) return 'waiting'      // switching it on sweeps everything that waits
  const state = await advance(tx, { ...e, processed_at: now })
  await tx.run('UPDATE receipt_events SET state=$2, processed_at=$3 WHERE org_id=app_org() AND receipt_id=$1', [receiptId, state, now])
  await linkUses(tx, e['payload'])
  return state
}

export async function sweepReceipts(tx: Tx, org: string, now: Date): Promise<void> {
  for (const r of await tx.rows(`SELECT receipt_id FROM receipt_events WHERE org_id=app_org() AND state='received' ORDER BY seq`)) await applyReceipt(tx, org, r['receipt_id'], now)
}

/** Reconstructs current deliveries and links from the event history alone. */
export async function rebuildDeliveries(tx: Tx, org: string): Promise<{ events: number; links: number }> {
  await lockDeliveries(tx, org)
  await tx.run('DELETE FROM use_delivery_links WHERE org_id=app_org()')
  await tx.run('DELETE FROM delivery_current WHERE org_id=app_org()')
  const events = await tx.rows(`SELECT * FROM receipt_events WHERE org_id=app_org() AND state NOT IN ('received','dropped') ORDER BY seq`)
  for (const e of events) await advance(tx, e)
  return { events: events.length, links: await linkUses(tx) }
}

/** Enforces the approved retention: a delivery with nothing newer than the limit disappears, history included. */
export async function purgeReceipts(tx: Tx, org: string, connectorId: string, now: Date): Promise<void> {
  await lockDeliveries(tx, org)
  const c = await tx.one('SELECT retention_days FROM connector_grants WHERE org_id=app_org() AND connector_id=$1', [connectorId])
  if (!c) return
  const limit = new Date(now.getTime() - c['retention_days'] * DAY), args = [connectorId, limit]
  const stale = `(SELECT d.project, d.delivery_id, d.revision FROM delivery_current d JOIN receipt_events r USING (org_id,connector_id,event_id) WHERE d.org_id=app_org() AND d.connector_id=$1 AND r.received_at<=$2)`
  for (const table of ['use_delivery_links', 'delivery_current']) await tx.run(`DELETE FROM ${table} WHERE org_id=app_org() AND connector_id=$1 AND (project,delivery_id,revision) IN ${stale}`, args)
  await tx.run(`DELETE FROM receipt_events e WHERE e.org_id=app_org() AND e.connector_id=$1 AND e.received_at<=$2
    AND NOT EXISTS (SELECT 1 FROM delivery_current d WHERE d.org_id=e.org_id AND d.connector_id=e.connector_id AND d.event_id=e.event_id)`, args)
}

/**
 * CTE body `state(project, delivery_id, revision, status, accepted_at, cost_minor, currency)`: what the receipts known at `at`
 * said about each delivery revision. Sources that disagree, or a source that disagrees with itself, give
 * 'conflict'. Reading history instead of delivery_current is what makes an old report reproducible.
 */
export const deliveryStates = (at: string): string => `
  ev AS (SELECT connector_id, payload->>'project' AS project, payload->>'delivery_id' AS delivery_id, (payload->>'revision')::int AS revision,
      (payload->>'source_revision')::int AS sr, payload->>'status' AS status, payload - 'event_id' AS body, processed_at
    FROM receipt_events WHERE org_id=app_org() AND state NOT IN ('received','dropped') AND processed_at<=${at}),
  ranked AS (SELECT *, max(sr) OVER (PARTITION BY connector_id,project,delivery_id,revision) AS top FROM ev),
  per_source AS (SELECT project, delivery_id, revision, CASE WHEN count(DISTINCT body) FILTER (WHERE sr=top)>1 THEN 'conflict' ELSE min(status) FILTER (WHERE sr=top) END AS status,
      CASE WHEN count(DISTINCT body) FILTER (WHERE sr=top)=1 THEN min(body->>'currency') FILTER (WHERE sr=top) END AS currency, CASE WHEN count(DISTINCT body) FILTER (WHERE sr=top)=1 THEN min((body->>'cost_minor')::bigint) FILTER (WHERE sr=top) END AS cost_minor,
      min(processed_at) FILTER (WHERE status='accepted') AS accepted_at FROM ranked GROUP BY connector_id, project, delivery_id, revision),
  state AS (SELECT project, delivery_id, revision, CASE WHEN count(DISTINCT status)>1 THEN 'conflict' ELSE min(status) END AS status, min(accepted_at) AS accepted_at,
      CASE WHEN count(DISTINCT currency||cost_minor)=1 THEN min(cost_minor) END AS cost_minor, CASE WHEN count(DISTINCT currency||cost_minor)=1 THEN min(currency) END AS currency
    FROM per_source GROUP BY project, delivery_id, revision)`

/** For operations: the open connector, or a refusal in plain words. */
export async function usableConnector(tx: Tx, id: string, now: Date): Promise<Row> {
  const { connector, closed } = await openConnector(tx, id, now)
  if (connector) return connector
  if (closed === 'missing') return fail('NOT_FOUND', '没有找到可访问的内容。')
  if (closed === 'paused') return fail('UNAVAILABLE', '业务连接已暂停。')
  return fail('PRECONDITION', closed === 'expired' ? '业务连接的授权已到期。' : '业务连接已撤销。')
}
