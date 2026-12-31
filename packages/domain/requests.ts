/**
 * What one member asks of one colleague: a promise that only this person can make, or something that only they have. It is for the two of them and for one matter. Nobody else reads it,
 * owners included, no search finds it, and an answer to it is no rule. Whoever leaves has nothing to do with it any more, also after coming back.
 */
import { endOpen } from '#core/execute.ts'
import { fail } from '#core/errors.ts'
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { writesStopped } from '#core/stop.ts'
import { brief, dayAt, sameName, SEND_REPLY } from '#core/util.ts'

export type Answered = 'agreed' | 'declined' | 'answered' | 'other_person'
export const OPEN = 5, A_DAY = 10, TO_ONE = 3, ANSWERS_A_DAY = 20
/** `overdue`: not answered by the date. `gone`: whoever was asked has left, so no answer can come any more. Both only for whoever asked. */
export type Status = 'waiting' | 'overdue' | 'gone' | Answered
/** One request as one of the two may read it. `mark` goes up with everything that is news to whoever asked. */
export interface Asked { id: string; mine: boolean; with: string; /** The other one of the two. */ peer: string; text: string; task_kind: string | null; status: Status; version: number; by: Date | null; asked: Date; answer: string | null; name: string | null; by_agent: boolean; left: boolean; mark: number; news: boolean; /** Since when it stands as it does. */ since: Date }

/** Whoever asked is a member since then, or it would have been taken back. Whoever was asked may have left meanwhile, or left and come back. */
const FROM = `requests r JOIN memberships a ON a.org_id=r.org_id AND a.user_id=r.asker_id JOIN memberships t ON t.org_id=r.org_id AND t.user_id=r.to_id LEFT JOIN memberships o ON o.org_id=r.org_id AND o.user_id=r.other_id`
const ASKER = `a.status='active' AND a.joined_at=r.asker_since`, THERE = `(t.status='active' AND t.joined_at=r.to_since)`
/** Every reading goes through this: the two of them, and whoever was asked only as long as they are here. */
const SEES = `r.org_id=app_org() AND r.status<>'withdrawn' AND ${ASKER} AND (r.asker_id=$1 OR r.to_id=$1 AND ${THERE})`
const asRead = (r: Row, ctx: Ctx): Asked => {
  const mine = r['asker_id'] === ctx.user.id, waiting = r['status'] === 'waiting', left = !r['there'], late = waiting && r['answer_by'] && r['answer_by'] <= ctx.now
  const status: Status = waiting && left ? 'gone' : late ? 'overdue' : r['status'], mark = r['version'] * 4 + (left ? 2 : late ? 1 : 0)
  return { id: r['request_id'], mine, with: mine ? r['to_alias'] : r['asker_alias'], peer: mine ? r['to_id'] : r['asker_id'], text: r['text'], task_kind: r['task_kind'], status, version: r['version'], by: r['answer_by'], asked: r['created_at'], answer: r['answer'], name: r['other_alias'], by_agent: r['by_chat'], left: mine && left, mark, news: mine && status !== 'waiting' && mark > r['asker_heard'], since: left ? r['gone_at'] : late ? r['answer_by'] : r['answered_at'] ?? r['created_at'] }
}
/** The newest first: all of this person's, or this one. */
export const requestsOf = async (ctx: Ctx, id: string | null = null): Promise<Asked[]> => (await ctx.tx.rows(`SELECT r.*, a.alias AS asker_alias, t.alias AS to_alias, o.alias AS other_alias, ${THERE} AS there, CASE WHEN t.status='active' THEN t.joined_at ELSE t.ended_at END AS gone_at FROM ${FROM} WHERE ${SEES} AND ($2::text IS NULL OR r.request_id=$2) ORDER BY r.created_at DESC, r.request_id`, [ctx.user.id, id])).map((r) => asRead(r, ctx))
/** For somebody who leaves: what they asked goes with them, what they answered stays with whoever asked. */
export async function whenLeaving(ctx: Ctx): Promise<{ asked: { id: string; text: string }[]; answered: number }> {
  const all = (await requestsOf(ctx)).reverse(); return { asked: all.filter((r) => r.mine).map((r) => ({ id: r.id, text: brief(r.text) })), answered: all.filter((r) => !r.mine && !isOpen(r)).length }
}
/** For the lists. `received`: theirs to answer. `sent`: their own, as long as they wait or have news. While organization learning is off nobody could answer, so nobody is asked to. */
export async function requestsHere(ctx: Ctx): Promise<{ received: Asked[]; sent: Asked[] }> {
  const off = ctx.env.orgLearning === 'off', all = await requestsOf(ctx)
  return { received: off ? [] : all.filter((r) => !r.mine && isOpen(r)).reverse(), sent: all.filter((r) => r.mine && (r.news && !off || isOpen(r))) }
}

const ANSWERS: Record<Answered, (who: string, name: string) => string> = { agreed: (w) => `${w} 同意了`, declined: (w) => `${w} 没有同意`, answered: (w) => `${w} 答复了`, other_person: (w, n) => `${w} 说应该找 ${n}` }
const NOT_PASSED = '没有转给对方，要不要去问由你决定。', LATE = '说好的时间已经过了，仍然可以答复', THEIR_OWN = '这是本人的答复，只对这件事有效，不是组织规定。'
/** What there is to hear, in a few words. */
export const saysNews = (r: Asked): string => (!r.mine ? r.status === 'overdue' ? `${r.with} 请你决定。${LATE}` : `${r.with} 请你决定` : r.status === 'waiting' ? `等 ${r.with} 答复` : r.status === 'gone' ? `${r.with} 已经不在组织里，不会再答复` : r.status === 'overdue' ? `说好的时间到了，${r.with} 还没有答复`
  : r.left ? `${r.with} 已经不在组织里，之前的答复请先确认还算不算数` : r.version > 2 ? `${r.with} 改了答复，请看现在的` : ANSWERS[r.status](r.with, r.name ?? ''))
/** The same for whoever looks it up, with what follows from it. */
export const saysAll = (r: Asked): string => (!r.mine ? (r.status === 'overdue' ? `${r.with} 请你决定。${LATE}。只有本人能答复。` : r.status === 'waiting' ? `${r.with} 请你决定。只有本人能答复。` : `你已经答复 ${r.with}。想法变了可以改，对方会再收到一次。`)
  : r.status === 'waiting' ? `已经发给 ${r.with}，还没有答复。` : r.status === 'overdue' ? `说好的时间到了，${r.with} 还没有答复。可以继续等，也可以撤回。` : r.status === 'gone' ? `${r.with} 已经不在组织里，不会再答复。`
  : r.left ? `${r.with} 已经不在组织里，之前的答复请先确认还算不算数。` : r.status === 'other_person' ? `${ANSWERS.other_person(r.with, r.name ?? '')}。${NOT_PASSED}` : `${ANSWERS[r.status as Answered](r.with, '')}。${THEIR_OWN}`)

/** One after the other: taken before anything is read that decides whether one may be sent or answered. */
export const inOrder = (ctx: Ctx): Promise<void> => ctx.tx.lock(`requests:${ctx.org.id}`)
export const note = (ctx: Ctx, id: string, action: 'asked' | 'read' | 'answered' | 'changed' | 'heard' | 'withdrawn', byChat = false): Promise<number> => ctx.tx.run('INSERT INTO request_events(org_id,request_id,actor_id,action,by_chat,at) VALUES (app_org(),$1,$2,$3,$4,$5)', [id, ctx.user.id, action, byChat, ctx.now])
export const isOpen = (r: Asked): boolean => r.status === 'waiting' || r.status === 'overdue'
/** Whoever was asked has these before them, in whatever way they got there. Kept once, for the chain; nobody is told. Not while nothing may be written. */
export async function noteRead(ctx: Ctx, ids: string[]): Promise<void> {
  if (ids.length && !await writesStopped(ctx.tx)) await ctx.tx.run(`INSERT INTO request_events(org_id,request_id,actor_id,action,at) SELECT app_org(), n.id, $2, 'read', $3 FROM unnest($1::text[]) AS n(id) WHERE NOT EXISTS (SELECT 1 FROM request_events e WHERE e.org_id=app_org() AND e.request_id=n.id AND e.action='read')`, [ids, ctx.user.id, ctx.now])
}
/** So many are shown at once. What has news comes first, then what is open, each the newest first: an answer to an old one must not fall out. */
const SHOWN = 50, rank = (r: Asked): number => (r.news ? 0 : isOpen(r) ? 1 : 2)
/** The person looks at theirs, or at this one: from now on what became of those that are given back is no news. What did not fit, and what changes meanwhile and so has a higher mark, stays news. */
export async function lookAt(ctx: Ctx, id: string | null = null): Promise<Asked[]> {
  const shown = (await requestsOf(ctx, id)).sort((a, b) => rank(a) - rank(b)).slice(0, SHOWN), news = shown.filter((r) => r.news)
  if (news.length && !await writesStopped(ctx.tx)) for (const r of news) {
    if (await ctx.tx.run('UPDATE requests SET asker_heard=$3 WHERE org_id=app_org() AND request_id=$1 AND asker_id=$2 AND asker_heard<$3', [r.id, ctx.user.id, r.mark]) && r.status in ANSWERS) await note(ctx, r.id, 'heard')
  }
  await noteRead(ctx, shown.filter((r) => !r.mine && isOpen(r)).map((r) => r.id))
  return shown
}

/** An active member by number or name. Two of one name are not guessed between, and whatever is wrong with it, the answer is the same and names nobody. */
export async function colleague(ctx: Ctx, who: string): Promise<{ id: string; alias: string; since: Date }> {
  const all = await ctx.tx.rows(`SELECT user_id, alias, joined_at FROM memberships WHERE org_id=app_org() AND status='active'`), byId = all.filter((m) => m['user_id'] === who.trim()), found = byId.length ? byId : all.filter((m) => sameName(m['alias'], who))
  if (found.length !== 1) return fail('NOT_FOUND', '组织里没有找到这个人，或者不能确定是哪一位。没有发出。请核对名字。')
  return { id: found[0]!['user_id'], alias: found[0]!['alias'], since: found[0]!['joined_at'] }
}
/** A day lasts until it ends in Beijing, like every day here. */
export function until(ctx: Ctx, given: string): Date {
  const day = /^\d{4}-\d\d-\d\d$/.test(given), at = new Date(day ? `${given}T23:59:00+08:00` : given)
  if (!day && !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(given) || Number.isNaN(+at) || day && dayAt(at) !== given) fail('INVALID', '请把最晚答复的时间写成日期，例如 2026-12-27，或者带时区的时间。')
  if (at <= ctx.now || +at > +ctx.now + 366 * 86_400_000) fail('INVALID', '最晚答复的时间要在现在以后、一年以内。')
  return at
}

/** How often they took back what they had asked this one. A yes in a conversation counts from the last time on, or it would send again what they no longer want. */
export const takenBack = async (ctx: Ctx, to: string): Promise<number> => (await ctx.tx.one(`SELECT count(*)::int AS n FROM requests WHERE org_id=app_org() AND asker_id=$1 AND to_id=$2 AND status='withdrawn'`, [ctx.user.id, to]))!['n']
/** Under the lock: how many there are already. Whoever has left does not count, for nothing can come of those. */
export async function refuseTooMany(ctx: Ctx, to: string): Promise<void> {
  const n = (await ctx.tx.one(`SELECT count(*) FILTER (WHERE r.status='waiting' AND ${THERE})::int AS open, count(*) FILTER (WHERE r.status='waiting' AND ${THERE} AND r.to_id=$2)::int AS one, count(*) FILTER (WHERE r.created_at>$3::timestamptz-interval '1 day')::int AS today FROM ${FROM} WHERE r.org_id=app_org() AND r.asker_id=$1`, [ctx.user.id, to, ctx.now]))!
  if (n['one'] >= TO_ONE) fail('QUOTA', `你请这位同事决定的事，已经有 ${TO_ONE} 件还没有答复。请等答复，或先撤回一件。`)
  if (n['open'] >= OPEN) fail('QUOTA', `你请同事决定的事，已经有 ${OPEN} 件还没有答复。请等答复，或先撤回一件。`)
  if (n['today'] >= A_DAY) fail('QUOTA', `一天最多发出 ${A_DAY} 件。请明天再来。`)
}
/** The new version, or the one it has if this is what they answered already: then nothing has changed, and nobody hears of a change. */
export async function change(ctx: Ctx, id: string, version: number, a: { status: Answered; answer: string | null; other: string | null }): Promise<number> {
  await inOrder(ctx)
  const was = await ctx.tx.one(`SELECT r.status, r.version, r.answer, r.other_id FROM ${FROM} WHERE ${SEES} AND r.to_id=$1 AND r.request_id=$2 FOR UPDATE OF r`, [ctx.user.id, id])
  if (!was || was['version'] !== version) return fail('CONFLICT', '这件事刚刚有变化，没有发出。请重新查看后再答复。')
  if (was['status'] === a.status && was['answer'] === a.answer && was['other_id'] === a.other) return version
  await ctx.tx.run('UPDATE requests SET status=$2, answer=$3, other_id=$4, by_chat=$5, version=version+1, answered_at=$6 WHERE org_id=app_org() AND request_id=$1', [id, a.status, a.answer, a.other, !!ctx.inChat, ctx.now])
  await note(ctx, id, was['status'] === 'waiting' ? 'answered' : 'changed', !!ctx.inChat)
  return version + 1
}
/** How many answers more this person may send from conversations today. */
export const requestsLeftInChat = async (ctx: Ctx): Promise<number> => ANSWERS_A_DAY - (await ctx.tx.one(`SELECT count(*)::int AS n FROM request_events WHERE org_id=app_org() AND actor_id=$1 AND by_chat AND action IN ('answered','changed') AND at>$2`, [ctx.user.id, new Date(+ctx.now - 86_400_000)]))!['n']

/** Takes back what one person asked, all of it or this one, with every word of both, also in an answer that is being prepared. The row stays without any, so that nobody can ask more by taking back. */
export async function takeBackRequests(ctx: Ctx, asker: string, id: string | null = null): Promise<string[]> {
  await inOrder(ctx)
  const { tx, org, user } = ctx, gone = await tx.rows(`UPDATE requests SET status='withdrawn', text=NULL, answer=NULL, other_id=NULL, task_kind=NULL, version=version+1 WHERE org_id=app_org() AND asker_id=$1 AND status<>'withdrawn' AND ($2::text IS NULL OR request_id=$2) RETURNING request_id, to_id`, [asker, id]), ids = gone.map((r) => r['request_id'] as string)
  for (const one of ids) await note(ctx, one, 'withdrawn')
  await endOpen(ctx, [...new Set(gone.map((r) => r['to_id'] as string))], `action='${SEND_REPLY}' AND payload->>'to'='request' AND payload->>'id'=ANY($3) OR action='answer_request' AND payload->>'request_id'=ANY($3)`, ids)
  if (gone.length) await tx.setScope({ user: user.id, org: org.id, email: user.email })
  return ids
}
