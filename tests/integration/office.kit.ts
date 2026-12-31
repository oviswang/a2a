/** A small office for the tests about questions: one who keeps the rules, two colleagues, and how a question is left and answered there. Made-up people and content. */
import assert from 'node:assert/strict'
import { share, world } from './assets-fixtures.ts'
import type { ClientKind } from '#core/types.ts'
import type { Session, World } from '../harness.ts'

export type Obj = Record<string, any>
export const about = (kind: string, more: Obj = {}): Obj => ({ task_kinds: [kind], markets: ['*'], languages: ['*'], ...more })
/** A price as it is kept here: a fact that its keeper confirms alone. */
export const price = (kind: string, statement: string, more: Obj = {}): Obj => ({ ...share('knowledge', { title: `${kind} 的费用`, export_allowed: false, origin: undefined, applicability: about(kind) }), payload: { ...share('knowledge')['payload'], scope: `费用 ${kind}` }, details: { statement, source_basis: 'own_word' }, ...more })
/** The next version of it, which stops the one before as wrong. */
export const next = (p: Obj, ref: string, statement: string, more: Obj = {}): Obj => { const [asset_id, rev] = ref.split('@'); return { ...p, asset_id, base_revision: Number(rev), details: { ...p['details'], statement }, stops_base: { why: '费用已经改了' }, ...more } }

export async function office() {
  const w: World = await world({ useFirst: true }); w.env.orgLearning = 'on'; await w.sql('UPDATE orgs SET auto_suggest=true')
  await w.join('amy', 'studio', ['member', 'maintainer']); await w.join('yang', 'studio')
  const on = (name: string, client: ClientKind = 'other'): Promise<Session> => w.connect(name, client, { singleOrg: 'studio', autoLookup: true })
  const amy = await on('amy', 'claude_code'), mei = await on('mei'), lin = await on('lin', 'codex'), yang = await on('yang', 'claude_code')
  /** Leaves a question as the person does, and gives its id. */
  const leaves = async (s: Session, kind: string, text: string, more: Obj = {}): Promise<string> => { const p = await s.call('leave_question', { task_kind: kind, text, ...more }); await s.approve(p.intent_id); return (await s.call('leave_question', {}, { intentId: p.intent_id })).question_id }
  const adds = async (s: Session, question_id: string, text: string, more: Obj = {}): Promise<Obj> => { const p = await s.call('leave_question', { question_id, text, ...more }); await s.approve(p.intent_id); return s.call('leave_question', {}, { intentId: p.intent_id }) }
  /** Dealing with a question takes a session bound to the organization, as somebody has it who opened it on their own computer. */
  const desk = (s: Session): Promise<Session> => w.session(s.user.slice('user_'.length), 'codex', 'studio')
  const answer = async (s: Session, question_id: string, version: number, more: Obj): Promise<Obj> => (await desk(s)).confirmed('handle_question', { question_id, version, action: 'answer', ...more })
  let people = 0
  /** Somebody new, so that no test meets the number of questions that one person may leave. */
  const someone = async (): Promise<Session> => { const name = `asker${people += 1}`; await w.join(name, 'studio'); return on(name) }
  const receipt = async (s: Session, id: string): Promise<Obj> => { const q = (await s.call('my_feedback_receipts')).questions?.find((x: Obj) => x['question_id'] === id); assert.ok(q, 'their own question is listed'); return q }
  const row = async (id: string): Promise<Obj> => (await w.sql('SELECT * FROM questions WHERE question_id=$1', [id]))[0]!
  const answers = (id: string): Promise<Obj[]> => w.sql(`SELECT * FROM question_events WHERE question_id=$1 AND action='answered' ORDER BY id`, [id])
  const heard = async (s: Session): Promise<Obj[]> => (await s.call('list_waiting')).items.filter((x: Obj) => x['kind'] === 'own_answer')
  const finds = async (s: Session, kind: string, more: Obj = {}): Promise<string[]> => (await s.call('suggest_assets', { task_kind: kind, ...more })).cards.map((c: Obj) => c['ref'])
  const versions = async (): Promise<number> => (await w.sql(`SELECT count(*)::int AS n FROM asset_versions WHERE org_id='studio'`))[0]!['n']
  return { w, on, amy, mei, lin, yang, desk, someone, leaves, adds, answer, receipt, row, answers, heard, finds, versions }
}
