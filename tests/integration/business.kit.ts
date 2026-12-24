/** Shared arrangement for the business, receipt and pilot tests. Contains no tests. */
import assert from 'node:assert/strict'
import { drainOutbox } from '#domain/worker.ts'
import { ingestReceipt, revealConnectorSecret, signature } from '#domain/receipts.ts'
import { world as plainWorld, type Session, type World } from '../harness.ts'

/**
 * world(), minus a race in its cleanup: pool.end() resolves before the sockets close, so DROP DATABASE
 * ... FORCE can still cut an idle connection, and an unheard pool error fails a test that already passed.
 */
export async function world(): Promise<World> {
  const w = await plainWorld()
  for (const pool of [w.env.db.pool, w.admin]) pool.on('error', () => {})
  return w
}

export const FIELDS = ['event_id', 'project', 'delivery_id', 'revision', 'source_revision', 'status', 'review_ref']
export const GRANT = { source: 'loomore', projects: { story: 'story-in-house' }, fields: FIELDS, purpose: '登记正式交付的验收结果', retention_days: 365, valid_until: '2027-06-01T00:00:00Z' }
/** Same shape as reference/fixtures/companion.json "delivery". */
export const EVENT = { event_id: 'e-17', project: 'story', delivery_id: 'd-07', revision: 1, source_revision: 1, status: 'accepted', review_ref: 'r-2' }
export interface Connector { id: string; secret: string }

export async function connect(w: World, owner: Session, grant: object = {}): Promise<Connector> {
  const c = await owner.confirmed('create_connector', { ...GRANT, ...grant })
  return { id: c.connector_id, secret: (await revealConnectorSecret(w.env, owner.user, c.connector_id)).secret }
}
export const headers = (w: World, secret: string, body: string, at = w.clock) => {
  const stamp = String(Math.floor(at.getTime() / 1000))
  return { 'a2a-timestamp': stamp, 'a2a-signature': signature(secret, stamp, Buffer.from(body)) }
}
export async function send(w: World, c: Connector, event: object = {}) {
  const body = JSON.stringify({ ...EVENT, ...event })
  return ingestReceipt(w.env, { connectorId: c.id, headers: headers(w, c.secret, body), rawBody: Buffer.from(body) })
}
/** Sends, expects 202, and lets the worker apply it. */
export async function deliver(w: World, c: Connector, event: object = {}): Promise<string> {
  const r = await send(w, c, event)
  assert.equal(r.status, 202, JSON.stringify(r.body))
  await drainOutbox(w.env)
  return String(r.body['receipt_id'])
}
export const delivery = (id = 'd-07', revision = 1, project = 'story-in-house') => ({ project, delivery_id: id, revision })
export const use = (s: Session, extra: object = {}): Promise<{ use_id: string }> => s.call('report_use', { ref: 'asset:skill@1', purpose: 'internal_production', task_alias: '第七集检查', ...extra })

export const PLAN = { permission_ref: 'permit-1', stop_rule: '出现越权即停止', primary_comparison: '新做法对比原做法', planned_units: 4, minimum_benefit: 0.15, quality_margin: 0, budget: { max_calls: 10, max_cost_minor: 1000, max_minutes: 600, currency: 'CNY' } }
export const EXPERIMENT = { experiment_id: 'exp', purpose: 'reuse', arms: ['agent'], rule_version: 'rules@1', observe_from: '2026-12-24T00:00:00Z', observe_until: '2026-12-30T00:00:00Z', plan: PLAN }
export const OPPORTUNITY = { experiment_id: 'exp', arm: 'agent', user: 'zhou', method: 'asset:skill@1', task_class: 'subtitle_check', deadline: '2026-12-28T00:00:00Z' }

export const register = (keeper: Session, id: string, extra: object = {}) => keeper.call('register_opportunity', { ...OPPORTUNITY, opportunity_id: id, sample_alias: `clip-${id}`, ...extra })
/** The three separate acts behind one proven reuse: the member reports a use, a reviewer passes it, the business system accepts it. */
export async function complete(w: World, c: Connector, doer: Session, reviewer: Session, id: string, o: { experiment?: string; receipt?: object | null; result?: object; ref?: string } = {}): Promise<string> {
  const { use_id } = await use(doer, { ref: o.ref ?? 'asset:skill@1', delivery: delivery(`piece-${id}`) })
  await reviewer.call('record_result', { experiment_id: o.experiment ?? 'exp', opportunity_id: id, outcome: 'passed', author_help: false, completed_at: w.clock.toISOString(), use_id, ...o.result })
  if (o.receipt !== null) await deliver(w, c, { event_id: `ev-${id}`, delivery_id: `piece-${id}`, ...o.receipt })
  return use_id
}
