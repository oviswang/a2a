/**
 * Questions that people leave when there is no method to say something about. Who asked is used for three things only: their own answer, taking it back,
 * and not letting a keeper deal with their own question. No answer to a keeper may hold it, nor let them find it out.
 */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { formatRef, parseRef } from '#core/util.ts'
import { accessParams, isKeeper } from './access.ts'
import { offered } from './assets/caution.ts'

export type Outcome = 'already_answered' | 'other_name' | 'condition_corrected' | 'conflict' | 'no_conclusion'

/** SQL on questions `q`: who may see one. Every reading goes through it, with seesParams(). */
export const SEES = `(q.org_id=app_org() AND q.status<>'withdrawn' AND (q.asker_id=$1 OR $2 AND (q.audience='maintainers' OR $3)))`, OWN = 'q.asker_id=$1'
/** What keepers add: their own is not theirs to deal with, nor is a group that holds one. If they could take the others of it, the one left out would tell whose it is. */
export const NOT_OWN = `NOT EXISTS (SELECT 1 FROM questions o WHERE o.org_id=q.org_id AND o.case_id=q.case_id AND o.asker_id=$1 AND o.status<>'withdrawn')`
export const seesParams = (ctx: Ctx): [string, boolean, boolean] => [ctx.user.id, isKeeper(ctx), ctx.org.permissions.has('owner')]
/** Who among the members `m` may deal with a question for this audience. */
const KEEPS = (audience: string): string => `m.status='active' AND m.permissions && CASE ${audience} WHEN 'owners' THEN '{owner}' ELSE '{maintainer,owner}' END::text[]`
/** Who has taken it. The claim of somebody who has left or lost the role counts as free. */
export const HELD_BY = `(SELECT m.user_id FROM memberships m WHERE m.org_id=q.org_id AND m.user_id=q.handler_id AND ${KEEPS('q.audience')})`
/** Every change to the questions of an organization in turn: there are few, and a merge or a withdrawal touches several. */
export const inOrder = (ctx: Ctx): Promise<void> => ctx.tx.lock(`questions:${ctx.org.id}`)

export const nobodyThere = async (ctx: Ctx, audience: string): Promise<boolean> => !await ctx.tx.one(`SELECT 1 FROM memberships m WHERE m.org_id=app_org() AND m.user_id<>$1 AND ${KEEPS('$2::text')} LIMIT 1`, [ctx.user.id, audience])
export const record = (ctx: Ctx, ids: string[], action: string, more: { outcome?: string | undefined; ref?: string | undefined; text?: string | undefined } = {}): Promise<number> => ctx.tx.run(
  `INSERT INTO question_events(org_id,question_id,actor_id,action,outcome,ref,text,at) SELECT app_org(),id,$2,$3,$4,$5,$6,$7 FROM unnest($1::text[]) AS n(id)`, [ids, ctx.user.id, action, more.outcome ?? null, more.ref ?? null, more.text ?? null, ctx.now])
/** Its lines, oldest first. `mine`: the asker wrote it. */
export const eventsOf = (ctx: Ctx, ids: string[]): Promise<Row[]> => ctx.tx.rows(`SELECT e.*, e.actor_id=q.asker_id AS mine FROM question_events e JOIN questions q USING (org_id,question_id) WHERE e.org_id=app_org() AND e.question_id=ANY($1) ORDER BY e.id`, [ids])
/** Keepers read the day, and within it any order: the moment could be held against what somebody was seen doing just then. */
export const DAY = `to_char(q.created_at AT TIME ZONE 'UTC','YYYY-MM-DD')`
export const aboutOf = (q: Row): string | null => (q['about_id'] ? formatRef(q['about_id'], q['about_rev']) : null)

/** A version of the whole organization that was approved once, as this person may know it now. `forWork`: and that may be used for new work. */
export async function sharedMethod(ctx: Ctx, ref: string, forWork = false): Promise<{ ref: string; title: string } | null> {
  const n = parseRef(ref), v = n && await ctx.tx.one(`SELECT v.title, a.usable FROM asset_access($1,$2,$3) a JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision
    WHERE v.asset_id=$4 AND v.revision=$5 AND v.scope='org' AND v.verified_at IS NOT NULL AND a.can_see`, [...accessParams(ctx), n.id, n.revision])
  return v && (!forWork || (v['usable'] && await offered(ctx, n!))) ? { ref, title: v['title'] } : null
}

/** Erases every word of these questions, also in what others have open about them. */
export async function forget(ctx: Ctx, ids: string[]): Promise<void> {
  const { tx, org, user } = ctx
  await tx.run('UPDATE question_events SET text=NULL WHERE org_id=app_org() AND question_id=ANY($1) AND text IS NOT NULL', [ids])
  // Whoever asked may have an addition open and a keeper an answer, and both quote it. Previews are visible to their own person only. One that is being used right now is skipped: its question has changed, so it is refused.
  const keepers = await tx.rows(`SELECT m.user_id FROM memberships m WHERE m.org_id=app_org() AND (m.user_id=$1 OR ${KEEPS(`'maintainers'`)} OR m.user_id IN (SELECT asker_id FROM questions WHERE org_id=app_org() AND question_id=ANY($2)))`, [user.id, ids])
  for (const k of keepers) {
    await tx.setScope({ user: k['user_id'], org: org.id })
    await tx.run(`UPDATE confirmations SET status='cancelled', payload=NULL, preview=NULL WHERE id IN (SELECT id FROM confirmations WHERE user_id=$1 AND org_id=$2 AND action IN ('leave_question','handle_question') AND status IN ('pending','confirmed')
      AND (payload->>'question_id'=ANY($3) OR payload->>'with_question_id'=ANY($3) OR jsonb_exists_any(payload->'seen',$3)) FOR UPDATE SKIP LOCKED)`, [k['user_id'], org.id, ids])
  }
  await tx.setScope({ user: user.id, org: org.id, email: user.email })
}
/** Takes back questions of one person, all of them or this one, with every word in them. The row stays without any, so that nobody can ask more by taking back. */
export async function takeBack(ctx: Ctx, asker: string, id: string | null = null): Promise<void> {
  await inOrder(ctx)
  const gone = (await ctx.tx.rows(`UPDATE questions SET status='withdrawn', settled=false, handler_id=NULL, task_kind='', about_id=NULL, about_rev=NULL, version=version+1, updated_at=$3 WHERE org_id=app_org() AND asker_id=$1 AND status<>'withdrawn' AND ($2::text IS NULL OR question_id=$2) RETURNING question_id`, [asker, id, ctx.now])).map((q) => q['question_id'] as string)
  if (!gone.length) return
  await record(ctx, gone, 'withdrawn')
  await forget(ctx, gone)
}

/** How it stands for the asker: taken by nobody who is still there, it waits. */
export const stateOf = (q: Row): string => (q['status'] === 'being_looked_at' && !q['held_by'] ? 'waiting' : q['status'])
export const LEFT = '已交给组织处理。这不代表已有答案，也不会自动变成方法。', OUT_OF_SIGHT = '已处理，目前没有你能查看的方法。'
/** An outcome in words. `method`: what it names, as this reader may know it. */
export function saysOutcome(outcome: Outcome, method: { title: string } | null, name = ''): string {
  if (outcome === 'conflict') return '依据互相矛盾，先保留疑点。'
  if (outcome === 'no_conclusion') return '目前没有结论。'
  return !method ? OUT_OF_SIGHT : outcome === 'other_name' ? `用“${name}”也能找到“${method.title}”。` : outcome === 'condition_corrected' ? `适用条件已经改正：${method.title}` : `已有方法：${method.title}`
}
const NOT_YET = '修订已提出，还没有批准。'

/** One's own questions and what became of them, newest first. Nothing of how they were dealt with together with others, and a method only while one may use it. */
export async function ownQuestions(ctx: Ctx, id: string | null = null) {
  const rows = await ctx.tx.rows(`SELECT q.*, ${HELD_BY} AS held_by FROM questions q WHERE ${SEES} AND ${OWN} AND ($4::text IS NULL OR q.question_id=$4) ORDER BY q.created_at DESC, q.question_id LIMIT 50`, [...seesParams(ctx), id])
  const events = await eventsOf(ctx, rows.map((q) => q['question_id'])), told = new Map<string, { ref: string; title: string } | null>()
  for (const ref of new Set(events.flatMap((e) => (e['ref'] ? [e['ref'] as string] : [])))) told.set(ref, await sharedMethod(ctx, ref, true))
  const out = []
  for (const q of rows) {
    const lines = events.filter((e) => e['question_id'] === q['question_id'] && ['asked', 'added', 'asked_back', 'answered', 'erased'].includes(e['action'])), status = stateOf(q), last = lines.findLast((e) => (status === 'answered' ? e['action'] === 'answered' : !e['mine'])), about = aboutOf(q)
    const said = (e: Row): string => (e['outcome'] === 'condition_corrected' && !e['ref'] ? NOT_YET : saysOutcome(e['outcome'], told.get(e['ref']) ?? null, e['text'] ?? ''))
    out.push({
      question_id: q['question_id'] as string, task_kind: q['task_kind'] as string, audience: q['audience'] as string, about_ref: about && (await sharedMethod(ctx, about)) ? about : null, asked_at: q['created_at'] as Date, status,
      message: status === 'answered' && last ? said(last) : status === 'needs_more' ? (last?.['action'] === 'erased' ? '维护人清除了文字，里面可能有不该提交的内容。仍想问的话，请重新写。' : '维护人想多了解一些，请看最后一条。可以补充，也可以不管。') : status === 'being_looked_at' ? '有人正在处理。' : LEFT,
      ref: status === 'answered' ? told.get(last?.['ref'])?.ref ?? null : null,
      entries: lines.map((e) => { const closed = e['ref'] && !told.get(e['ref']); return { by: e['mine'] ? 'you' : 'maintainer', what: e['action'] as string, ...(e['outcome'] ? { outcome: e['outcome'] as string } : {}), text: closed ? null : e['text'] as string | null, at: e['at'] as Date } }),
    })
  }
  return out
}
/** How a list names it: by how it begins, or by the kind of work once its text is erased. */
const BEGINS = `coalesce((SELECT e.text FROM question_events e WHERE e.org_id=q.org_id AND e.question_id=q.question_id AND e.action IN ('asked','added') AND e.text IS NOT NULL ORDER BY e.id LIMIT 1),q.task_kind)`
const begins = (text: string): string => ([...text].length > 80 ? `${[...text].slice(0, 79).join('')}…` : text)
/** What is taken back with somebody who leaves, as they themselves are shown it. */
export const goesWithYou = async (ctx: Ctx): Promise<{ id: string; text: string }[]> => (await ctx.tx.rows(`SELECT q.question_id, ${BEGINS} AS text FROM questions q WHERE ${SEES} AND ${OWN} ORDER BY q.created_at, q.question_id`, seesParams(ctx))).map((q) => ({ id: q['question_id'], text: begins(q['text']) }))

export interface Listed { id: string; text: string; task_kind: string; day: string; status: string }
/**
 * For the page that lists what waits, and the notice that counts it. `open`: a keeper can do something about it now. `later`: it is with somebody else, or was answered
 * without a method. What is dealt with together stands there once. `own`: one's own, newest first. While ORG_LEARNING is off nothing waits, but all of it can be found.
 */
export async function questionsHere(ctx: Ctx): Promise<{ open: Listed[]; later: Listed[]; own: Listed[] }> {
  const rows = await ctx.tx.rows(`SELECT q.question_id, q.case_id, q.task_kind, q.status, ${OWN} AS mine, ${DAY} AS day, ${HELD_BY} AS held_by, ${BEGINS} AS text FROM questions q WHERE ${SEES} AND (${OWN} OR NOT q.settled AND ${NOT_OWN}) ORDER BY day, q.question_id`, seesParams(ctx))
  const listed = (q: Row): Listed => ({ id: q['question_id'], text: begins(q['text']), task_kind: q['task_kind'], day: q['day'], status: stateOf(q) }), others = rows.filter((q) => !q['mine'])
  const now = (q: Row): boolean => ctx.env.orgLearning !== 'off' && ['waiting', 'being_looked_at'].includes(q['status']) && (!q['held_by'] || q['held_by'] === ctx.user.id)
  const firsts = [...new Set(others.map((q) => q['case_id']))].map((id) => { const g = others.filter((q) => q['case_id'] === id); return g.find(now) ?? g[0]! })
  return { open: firsts.filter(now).map(listed), later: firsts.filter((q) => !now(q)).map(listed), own: rows.filter((q) => q['mine']).reverse().map(listed) }
}
/** One's own questions to which a keeper said something since then: an answer, or that they need to know more. */
export const repliesSince = async (ctx: Ctx, since: Date): Promise<{ id: string; answered: boolean }[]> => (ctx.env.orgLearning === 'off' ? [] : (await ctx.tx.rows(`SELECT q.question_id, q.status='answered' AS answered FROM questions q WHERE ${SEES} AND ${OWN} AND EXISTS (SELECT 1 FROM question_events e WHERE e.org_id=q.org_id AND e.question_id=q.question_id AND e.at>$4
  AND CASE q.status WHEN 'answered' THEN e.action='answered' WHEN 'needs_more' THEN e.action IN ('asked_back','erased') END) ORDER BY q.updated_at DESC, q.question_id`, [...seesParams(ctx), since])).map((q) => ({ id: q['question_id'], answered: q['answered'] })))
