/**
 * What a person reads of their own questions: the answer as it was given, and what holds now where the version it named has ended or has a newer one. Nothing is written over what was decided then.
 * Apart from questions.ts, because it needs to know what was stopped and why.
 */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { writesStopped } from '#core/stop.ts'
import { formatRef, parseRef, plainTitle } from '#core/util.ts'
import { accessParams } from './access.ts'
import { NEWER_STOPPED, offered } from './assets/caution.ts'
import { READABLE } from './assets/common.ts'
import { aboutStopped } from './assets/stop.ts'
import { aboutOf, asksOf, eventsOf, HELD_BY, holdsOf, lacks, LEFT, limitsFor, NOT_YET, OWN, saysOutcome, SEES, seesParams, sharedMethod, stateOf, type Holds } from './questions.ts'

/** What became of the versions that answers named: which of them may still be used, which one holds now, and since when. Of one stopped for a leak or its rights there is nothing here. */
interface Since { title: string; stopped: boolean; at: Date | null }
async function sinceThen(ctx: Ctx, refs: string[]) {
  const told = new Map<string, { ref: string; title: string } | null>(), since = new Map<string, Since>()
  for (const ref of refs) told.set(ref, await sharedMethod(ctx, ref, true))
  // Members no longer see a version that was stopped. That it was, and what it was called, they may know where all of them could read it.
  const lost = refs.filter((r) => !told.get(r)), known = lost.length ? (await ctx.tx.rows(`SELECT v.asset_id||'@'||v.revision AS ref FROM asset_versions v JOIN licenses l ON l.org_id=v.org_id AND l.license_id=v.license_id AND l.status='active' AND l.can_read AND (l.valid_until IS NULL OR l.valid_until>$2)
    WHERE v.org_id=app_org() AND v.scope='org' AND v.verified_at IS NOT NULL AND v.asset_id||'@'||v.revision=ANY($1)`, [lost, ctx.now])).map((v) => v['ref'] as string) : []
  const stopped = await aboutStopped(ctx, known), ends = new Map((stopped.size ? await ctx.tx.rows(`SELECT asset_id||'@'||revision AS ref, max(at) AS at FROM version_stops WHERE org_id=app_org() AND asset_id||'@'||revision=ANY($1) GROUP BY 1`, [[...stopped.keys()]]) : []).map((x) => [x['ref'] as string, x['at'] as Date]))
  for (const [ref, x] of stopped) since.set(ref, { title: x.title, stopped: true, at: ends.get(ref) ?? null })
  for (const [ref, x] of told) if (x) since.set(ref, { title: x.title, stopped: false, at: null })
  const newest = new Map<string, { ref: string; title: string; at: Date; holds: Holds }>()
  for (const v of since.size ? await ctx.tx.rows(`SELECT DISTINCT ON (v.asset_id) v.asset_id, v.revision, v.title, v.applicability, v.verified_at FROM ${READABLE} WHERE a.usable AND NOT ${NEWER_STOPPED} AND v.asset_id=ANY($4) ORDER BY v.asset_id, v.revision DESC`, [...accessParams(ctx), [...since.keys()].map((r) => parseRef(r)!.id)]) : [])
    if (await offered(ctx, { id: v['asset_id'], revision: v['revision'] })) newest.set(v['asset_id'], { ref: formatRef(v['asset_id'], v['revision']), title: plainTitle(v['title']), at: v['verified_at'], holds: v['applicability'] ?? {} })
  return { told, since, newest, holds: await holdsOf(ctx, [...told].flatMap(([ref, x]) => (x ? [ref] : []))) }
}

interface OwnQuestion {
  question_id: string; task_kind: string; language?: string; market?: string; audience: string; about_ref: string | null; asked_at: Date; status: string; message: string; ref: string | null; limits?: string[]; instead?: { ref: string; title: string }
  entries: ({ by: 'you' | 'maintainer'; what: string; outcome?: string; text: string | null; at: Date; by_agent?: true })[]
}
/** What the asker has yet to hear of it. `mark` goes up with every answer, and with every version that takes the place of the one named. */
export interface Heard { id: string; what: 'answer' | 'replaced' | 'newer' | 'ended'; mark: number; ref: string | null; instead?: { ref: string; title: string }; at: Date }
/** One's own questions and what became of them, newest first. Nothing of how they were dealt with together with others, and a method only while one may use it. */
export const ownQuestions = async (ctx: Ctx, id: string | null = null): Promise<OwnQuestion[]> => (await ownWithNews(ctx, id)).map((x) => x.own)
async function ownWithNews(ctx: Ctx, id: string | null = null): Promise<{ own: OwnQuestion; news: Heard | null }[]> {
  const rows = await ctx.tx.rows(`SELECT q.*, ${HELD_BY} AS held_by FROM questions q WHERE ${SEES} AND ${OWN} AND ($4::text IS NULL OR q.question_id=$4) ORDER BY q.created_at DESC, q.question_id LIMIT 50`, [...seesParams(ctx), id])
  const events = await eventsOf(ctx, rows.map((q) => q['question_id'])), { told, since, newest, holds } = await sinceThen(ctx, [...new Set(events.flatMap((e) => (e['ref'] ? [e['ref'] as string] : [])))])
  const read = new Set((newest.size ? await ctx.tx.rows(`SELECT DISTINCT object_ref FROM audit_log WHERE org_id=app_org() AND actor=$1 AND action='asset.read' AND object_ref=ANY($2)`, [ctx.user.id, [...newest.values()].map((x) => x.ref)]) : []).map((x) => x['object_ref'] as string)), out = []
  for (const q of rows) {
    const lines = events.filter((e) => e['question_id'] === q['question_id'] && ['asked', 'added', 'asked_back', 'answered', 'erased'].includes(e['action'])), status = stateOf(q), last = lines.findLast((e) => (status === 'answered' ? e['action'] === 'answered' : !e['mine'])), about = aboutOf(q)
    const said = (e: Row): string => (e['outcome'] === 'condition_corrected' && !e['ref'] ? NOT_YET : saysOutcome(e['outcome'], told.get(e['ref']) ?? null, e['text'] ?? ''))
    // What was decided then stays as it was. What holds now stands beside it, only where it holds for what was asked.
    const ref = status === 'answered' ? last?.['ref'] as string | null | undefined ?? null : null, was = ref ? since.get(ref) : undefined, n = was && newest.get(parseRef(ref!)!.id), now = n && n.ref !== ref && (was.stopped || parseRef(n.ref)!.revision > parseRef(ref!)!.revision && n.at >= last!['at']) && !lacks(n.holds, asksOf(q)).length ? n : undefined, instead = now && { ref: now.ref, title: now.title }
    const later = !was || !last ? null : was.stopped ? instead ? `当时的答复是“${was.title}”，现在已经不再有效。现在请用“${instead.title}”。` : `当时的答复是“${was.title}”，现在已经不再有效。需要的话，可以再问一次。` : !instead ? null
      : last['outcome'] === 'other_name' ? `用“${last['text'] ?? ''}”也能找到“${was.title}”。后来有了新版本，现在请用“${instead.title}”。` : last['outcome'] === 'condition_corrected' ? `适用条件已经改正：${was.title}。后来有了新版本，现在请用“${instead.title}”。` : `已有方法：${was.title}。后来有了新版本，现在请用“${instead.title}”。`
    const limits = ref && told.get(ref) ? limitsFor(holds.get(ref) ?? {}, [asksOf(q)]) : []
    const own: OwnQuestion = {
      question_id: q['question_id'], task_kind: q['task_kind'], ...(q['language'] ? { language: q['language'] } : {}), ...(q['market'] ? { market: q['market'] } : {}), audience: q['audience'], about_ref: about && (await sharedMethod(ctx, about)) ? about : null, asked_at: q['created_at'], status,
      message: later ?? (status === 'answered' && last ? said(last) : status === 'needs_more' ? (last?.['action'] === 'erased' ? '维护人清除了文字，里面可能有不该提交的内容。仍想问的话，请重新写。' : '维护人想多了解一些，请看最后一条。可以补充，也可以不管。') : status === 'being_looked_at' ? '有人正在处理。' : LEFT),
      ref: ref && told.get(ref)?.ref || null, ...(limits.length ? { limits } : {}), ...(instead ? { instead } : {}),
      entries: lines.map((e) => { const closed = e['ref'] && !since.has(e['ref']); return { by: e['mine'] ? 'you' : 'maintainer', what: e['action'], ...(e['outcome'] && !closed ? { outcome: e['outcome'] as string } : {}), text: closed ? null : e['text'] as string | null, at: e['at'] as Date, ...(e['by_chat'] ? { by_agent: true as const } : {}) } }),
    }
    // Unread is what came at or after the last look. Whoever read the version that holds now knows of it.
    const seen = q['asker_read_at'] as Date | null, unread = (at: Date | null | undefined): boolean => !!at && (!seen || at >= seen), moved = was?.stopped ? now && was.at && now.at > was.at ? now.at : was.at : now?.at ?? null
    const fresh = status === 'answered' && !!last && unread(last['at']), changed = !!later && !fresh && unread(moved) && !(now && read.has(now.ref)), at = !last || !fresh && !changed ? null : moved && moved > last['at'] ? moved : last['at'] as Date
    const steps = lines.filter((e) => e['action'] === 'answered').length * 1_000_000 + (!later ? 0 : now ? 2 * parseRef(now.ref)!.revision : 2 * parseRef(ref!)!.revision + 1)
    out.push({ own, news: at && { id: q['question_id'] as string, what: later ? was!.stopped ? instead ? 'replaced' as const : 'ended' as const : 'newer' as const : 'answer' as const, mark: steps, ref, ...(instead ? { instead } : {}), at } })
  }
  return out
}
/** For what waits. Asking what waits is not looking at it. */
export const toHear = async (ctx: Ctx): Promise<Heard[]> => (ctx.env.orgLearning === 'off' ? [] : (await ownWithNews(ctx)).flatMap((x) => (x.news ? [x.news] : [])))
/** One's own questions, for their own eyes: from here on what became of them counts as read. Two things of one moment are told apart by the next one, so it is kept as a moment later. */
export async function lookAtOwn(ctx: Ctx, id: string | null = null): Promise<OwnQuestion[]> {
  const all = await ownWithNews(ctx, id), news = all.flatMap((x) => (x.news ? [x.news] : []))
  if (news.length && !await writesStopped(ctx.tx)) await ctx.tx.run(`UPDATE questions q SET asker_read_at=greatest($2::timestamptz, n.at+interval '1 millisecond') FROM unnest($3::text[],$4::timestamptz[]) AS n(id,at) WHERE q.org_id=app_org() AND ${OWN} AND q.question_id=n.id`, [ctx.user.id, ctx.now, news.map((x) => x.id), news.map((x) => x.at)])
  return all.map((x) => x.own)
}
