/** A world with the one agreement, and how somebody keeps, asks and says yes in it. For yes-for-rules.test.ts and yes-reviewed.test.ts. */
import assert from 'node:assert/strict'
import { newId } from '#core/util.ts'
import { put, share, world } from './assets-fixtures.ts'
import { type Session, type World } from '../harness.ts'
export const w: World = await world({ useFirst: true }); await w.join('kim', 'studio'); await w.join('ann', 'studio', ['member', 'maintainer'])
export const on = (n: string) => w.connect(n, 'other', { singleOrg: 'studio' })
export const ann = await on('ann'), mei = await on('mei'), lin = await on('lin'), zhou = await on('zhou'), kim = await on('kim')
export type Obj = Record<string, any>
/** Counts what was made, so that every fact has a name and a kind of work of its own. */
let n = 0
export const made = (): number => n
export const BY_CHAT = '由智能体按本人的话记录。', DAY = 24 * 60
/** The one agreement stamps all four, see connect.ts. */
export const agreed = (): Promise<unknown> => w.sql(`UPDATE connections SET chat_yes_at=now(), chat_steps_at=now(), chat_asks_at=now(), chat_rules_at=now()`)
export const not = (): Promise<unknown> => w.sql(`UPDATE connections SET chat_yes_at=NULL, chat_steps_at=NULL, chat_asks_at=NULL, chat_rules_at=NULL`)
/** What counted towards the day so far is made old, so that no test depends on another one. */
export const fresh = async (): Promise<void> => { await w.sql(`UPDATE submissions SET submitted_at=submitted_at-interval '3 days' WHERE by_chat`); await w.sql(`UPDATE chat_decisions SET at=at-interval '3 days'`); await agreed() }
export const fact = (statement = '加急费 50 元', more: Obj = {}): Obj => { n += 1; return { ...share('knowledge', { title: `加急费口径${n}`, export_allowed: false, origin: undefined, applicability: { task_kinds: [`fee_${n}`], languages: ['*'], markets: ['*'] } }), payload: { ...share('knowledge')['payload'], scope: `费用${n}` }, details: { statement, source_basis: 'own_word' }, ...more } }
export const way = (steps = '先看编号，再看时间'): Obj => { n += 1; return { ...share('skill', { title: `整理方法${n}`, export_allowed: false, origin: undefined, applicability: { task_kinds: [`sort_${n}`], languages: ['*'], markets: ['*'] } }), payload: { ...share('skill')['payload'], steps } } }
export const changed = (p: Obj, ref: string, statement: string, more: Obj = {}): Obj => { const [asset_id, rev] = ref.split('@'); return { ...p, asset_id, base_revision: Number(rev), details: { ...p['details'], statement }, stops_base: { why: '费用涨了' }, ...more } }
export const row = async (ref: string): Promise<Obj> => (await w.sql(`SELECT status, confirmed_by, first_use_at, verified_at FROM asset_versions WHERE org_id='studio' AND asset_id||'@'||revision=$1`, [ref]))[0]!
export const usable = async (s: Session, ref: string): Promise<boolean> => (await s.call('get_version', { ref }).catch(() => ({ usable: false }))).usable
export const use = (s: Session, ref: string): Promise<Obj> => s.call('report_use', { ref, purpose: 'internal_production', task_alias: newId('job'), explicit: true })
export const noPage = (x: unknown): void => assert.ok(!/https?:\/\/[^"\s]*\/(confirm|do)\b/.test(JSON.stringify(x)), JSON.stringify(x).slice(0, 1500))
/** What the person is asked first, and then their yes for exactly that. */
export const ask = async (s: Session, op: string, input: Obj): Promise<Obj> => { const x = await s.call(op, input); assert.equal(x.status, 'yes_in_chat', JSON.stringify(x)); noPage(x); return x }
export const yes = async (s: Session, op: string, input: Obj): Promise<Obj> => { const x = await ask(s, op, input); return s.call(op, { ...input, digest: x['digest'], person_said_yes: true }) }
export const keep = async (s: Session, p: Obj): Promise<Obj> => { const x = await s.call('prepare_share', p); assert.equal(x.status, 'yes_in_chat', JSON.stringify(x)); return s.call('commit_share', { intent_id: x.intent_id, digest: x.digest, person_said_yes: true }) }
/** Two rules that contradict each other, the first one approved long ago. `b` was taken in and nobody has put it in force. */
export const contradicting = async (): Promise<{ a: string; b: string; issue: string }> => {
  const p = fact('加急费 50 元'), a = await put(w, `fee-old-${n}@1`, { kind: 'knowledge', title: p['title'], payload: p['payload'], details: p['details'], about: p['applicability'] })
  const sent = await keep(lin, { ...p, title: `新口径${n}`, details: { statement: '加急费 80 元', source_basis: 'own_word' } }), done = await (await w.session('ann', 'claude_code', 'studio')).call('resolve_submission', { submission_id: sent['submission_id'], expected_version: 1, decision: 'accept', reason: '先收下' }) as Obj
  return { a, b: done['ref'], issue: done['conflicts'][0].issue_ids[0] }
}
