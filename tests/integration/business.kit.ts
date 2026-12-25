/** Shared arrangement for the business, receipt and pilot tests. Contains no tests. */
import assert from 'node:assert/strict'
import { drainOutbox } from '#domain/worker.ts'
import { ingestReceipt, revealConnectorSecret, signature } from '#domain/receipts.ts'
import { sha256 } from '#core/util.ts'
import type { Session, World } from '../harness.ts'

export { world } from '../harness.ts'

export const FIELDS = ['event_id', 'project', 'delivery_id', 'revision', 'source_revision', 'status', 'review_ref']
export const GRANT = { source: 'loomore', projects: { story: 'story-in-house' }, fields: FIELDS, purpose: '登记正式交付的验收结果', retention_days: 365, valid_until: '2027-06-01T00:00:00Z' }
/** Same shape as reference/fixtures/companion.json "delivery". */
export const EVENT = { event_id: 'e-17', project: 'story', delivery_id: 'd-07', revision: 1, source_revision: 1, status: 'accepted', review_ref: 'r-2' }
export interface Connector { id: string; secret: string }

export async function connect(w: World, owner: Session, grant: object = {}): Promise<Connector> {
  const c = await owner.confirmed('create_connector', { ...GRANT, ...grant })
  // Off by default. The switch itself belongs to set_org_controls; one receipts test leaves it off.
  await w.sql('UPDATE orgs SET auto_archive=true WHERE id=(SELECT org_id FROM connector_grants WHERE connector_id=$1)', [c.connector_id])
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
export const use = (s: Session, extra: object = {}): Promise<{ use_id: string }> => s.call('report_use', { explicit: true, ref: 'asset:skill@1', purpose: 'internal_production', task_alias: '第七集检查', ...extra })

export const PLAN = { permission_ref: 'permit-1', stop_rule: '出现越权即停止', primary_comparison: '新做法对比原做法', planned_units: 4, minimum_benefit: 0.15, quality_margin: 0, budget: { max_calls: 10, max_cost_minor: 1000, max_minutes: 600, currency: 'CNY' } }
/** A real work-mode trial with the complete W plan it has to cite. `over` changes the trial, `doc` the registered plan. */
export async function workTrial(keeper: Session, over: Record<string, any> = {}, doc: object = {}): Promise<Record<string, any>> {
  const trial = { ...EXPERIMENT, purpose: 'work_mode', arms: ['W0', 'W1', 'W2'], ...over, plan: { ...PLAN, primary_comparison: 'W2-W1', baseline_arm: 'W1', new_arm: 'W2', ...over['plan'] } }, p = trial.plan
  const { env_id } = await keeper.call('report_model_version', { provider: 'demo', model: 'model-w', model_revision: '1', client: 'codex', client_version: '1', tools_digest: sha256('t'), config_digest: sha256('c'), confidence: 'reported' })
  const { plan_id } = await keeper.call('request_adaptation_eval', { plan: {
    live_enabled: true, permission_ref: p.permission_ref, owner_ref: 'mei', experiment: 'W', arms: trial.arms, environment_refs: [env_id], sample_manifest_digest: sha256('holdout'), independent_unit: 'work',
    planned_units: p.planned_units, repeats: 1, randomization_rule: 'shuffle per person', primary_comparison: 'W2-W1', metric_definition: 'share of works delivered', minimum_benefit: { quality: 0.05, relative_saving: p.minimum_benefit },
    quality_margin: p.quality_margin, hard_gate_refs: ['judgment@1'], blind_review_protocol: 'arms hidden', reviewer_aliases: ['mei'], stop_rule: p.stop_rule, budget: p.budget, window_utc: { from: trial.observe_from, to: trial.observe_until },
    tasks: Array.from({ length: p.planned_units }, (_, i) => `work-${i + 1}`), sample_isolation: { development_digest: sha256('dev'), holdout_excluded_from_context: true, separate_sessions: true }, ...doc } })
  return { ...trial, plan_id }
}
export const EXPERIMENT = { experiment_id: 'exp', purpose: 'reuse', arms: ['agent'], rule_version: 'rules@1', observe_from: '2026-12-24T00:00:00Z', observe_until: '2026-12-30T00:00:00Z', plan: PLAN }
export const OPPORTUNITY = { experiment_id: 'exp', arm: 'agent', user: 'zhou', method: 'asset:skill@1', task_class: 'subtitle_check', deadline: '2026-12-28T00:00:00Z' }

export const register = (keeper: Session, id: string, extra: object = {}) => keeper.call('register_opportunity', { ...OPPORTUNITY, opportunity_id: id, sample_alias: `clip-${id}`, ...extra })
/** The three separate acts behind one proven reuse: the member reports a use, a reviewer passes it, the business system accepts it. */
export async function complete(w: World, c: Connector, doer: Session, reviewer: Session, id: string, o: { experiment?: string; receipt?: object | null; result?: object; ref?: string; purpose?: string } = {}): Promise<string> {
  const { use_id } = await use(doer, { ref: o.ref ?? 'asset:skill@1', ...(o.purpose ? { purpose: o.purpose } : {}), delivery: delivery(`piece-${id}`) })
  await reviewer.call('record_result', { experiment_id: o.experiment ?? 'exp', opportunity_id: id, outcome: 'passed', author_help: false, completed_at: w.clock.toISOString(), use_id, ...o.result })
  if (o.receipt !== null) await deliver(w, c, { event_id: `ev-${id}`, delivery_id: `piece-${id}`, ...o.receipt })
  return use_id
}
