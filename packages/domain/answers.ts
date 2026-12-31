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
import { aboutStopped, endsOf, SAYS, type Ended, type Instead } from './assets/stop.ts'
import { aboutOf, asksOf, eventsOf, HELD_BY, holdsOf, lacks, LEFT, limitsFor, NOT_YET, OWN, saysOutcome, SEES, seesParams, sharedMethod, stateOf, type Holds } from './questions.ts'

/**
 * What became of the versions that answers named: whether each may still be used, which one holds now, and since when.
 * `over`: it no longer holds, because it was stopped or ran out itself or because a newer one was stopped and nobody went back to it. `paused`: somebody said that it is wrong, and whoever looks after it has yet to look.
 * `ends`: when it and the ones after it were stopped, paused or ran out. Of one stopped for a leak or its rights there is nothing here. `aside`: it is a newer one that ended it. `at`: since when it holds, after a pause or a return from then on.
 */
interface Since { title: string; state: 'holds' | 'paused' | 'over'; ends: Ended[]; aside?: true; at?: Date }
interface Version { ref: string; title: string; kind: string; revision: number; at: Date; holds: Holds; says?: string; paused: boolean; /** A newer one was stopped, so it is not offered. */ aside: boolean }
async function sinceThen(ctx: Ctx, refs: string[]) {
  const told = new Map<string, { ref: string; title: string } | null>(), since = new Map<string, Since>()
  for (const ref of refs) told.set(ref, await sharedMethod(ctx, ref, true))
  // Members no longer see a version that was stopped. That it was, and what it was called, they may know where all of them could read it.
  const lost = refs.filter((r) => !told.get(r)), known = lost.length ? await ctx.tx.rows(`SELECT v.asset_id||'@'||v.revision AS ref, v.title, a.can_see AND v.status='verified' AS stands, a.reason, coalesce((a.usable OR a.reason='held') AND ${NEWER_STOPPED},false) AS set_aside FROM asset_versions v JOIN licenses l ON l.org_id=v.org_id AND l.license_id=v.license_id AND l.status='active' AND l.can_read AND (l.valid_until IS NULL OR l.valid_until>$3)
    LEFT JOIN asset_access($1,$2,$3) a ON a.asset_id=v.asset_id AND a.revision=v.revision WHERE v.org_id=app_org() AND v.scope='org' AND v.verified_at IS NOT NULL AND v.asset_id||'@'||v.revision=ANY($4)`, [...accessParams(ctx), lost]) : []
  const ends = await endsOf(ctx, [...new Set(refs.map((r) => parseRef(r)!.id))]), from = (ref: string): Ended[] => (ends.get(parseRef(ref)!.id) ?? []).filter((x) => x.revision >= parseRef(ref)!.revision), may = (ref: string): Ended[] => from(ref).filter((x) => x.told)
  for (const [ref, x] of await aboutStopped(ctx, known.map((v) => v['ref']))) since.set(ref, { title: x.title, state: 'over', ends: from(ref) })
  for (const v of known) {
    const ref = v['ref'] as string, title = plainTitle(v['title'])
    if (v['set_aside']) { if (from(ref).length && from(ref).every((x) => x.told)) since.set(ref, { title, state: 'over', ends: from(ref), aside: true }) }
    else if (v['stands'] && ['expired', 'held'].includes(v['reason'])) since.set(ref, { title, state: v['reason'] === 'held' ? 'paused' : 'over', ends: may(ref) })
  }
  // Of each, everything in force or only paused, newest first: which one holds for a question depends on what was asked, as in a lookup.
  const all = new Map<string, Version[]>()
  for (const v of refs.length ? await ctx.tx.rows(`SELECT v.asset_id, v.revision, v.title, v.kind, v.applicability, ${SAYS} AS says, greatest(v.verified_at,v.first_use_at) AS at, NOT a.usable AS paused, ${NEWER_STOPPED} AS aside FROM ${READABLE} WHERE a.can_see AND v.status='verified' AND (a.usable OR a.reason='held' AND v.scope='org') AND v.asset_id=ANY($4) ORDER BY v.asset_id, v.revision DESC`, [...accessParams(ctx), [...new Set(refs.map((r) => parseRef(r)!.id))]]) : []) {
    const ref = formatRef(v['asset_id'], v['revision']); all.set(v['asset_id'], [...all.get(v['asset_id']) ?? [], { ref, title: plainTitle(v['title']), kind: v['kind'], revision: v['revision'], at: v['at'], holds: v['applicability'] ?? {}, ...(v['says'] ? { says: v['says'] as string } : {}), paused: v['paused'], aside: v['aside'] }])
    const x = told.get(ref); if (x) since.set(ref, { title: x.title, state: 'holds', ends: may(ref), at: v['at'] })
  }
  for (const [ref, x] of told) if (x && !since.has(ref)) since.set(ref, { title: x.title, state: 'holds', ends: may(ref) })
  return { told, since, all, holds: await holdsOf(ctx, [...told].flatMap(([ref, x]) => (x ? [ref] : []))) }
}
/** For those who deal with questions: whether they may read these versions now, and what to say beside an answer that names one that no longer holds or is paused. */
export async function standingOf(ctx: Ctx, refs: string[]): Promise<Map<string, { read: boolean; note?: string }>> {
  return new Map((refs.length ? await ctx.tx.rows(`SELECT v.asset_id||'@'||v.revision AS ref, a.can_see AND a.can_read AS read, v.status<>'verified' OR a.reason IN ('expired','license_expired','license_revoked') OR ${NEWER_STOPPED} AS over, a.reason='held' AS paused
    FROM asset_access($1,$2,$3) a JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision WHERE v.asset_id||'@'||v.revision=ANY($4)`, [...accessParams(ctx), refs]) : []).map((v) => [v['ref'] as string, { read: v['read'] as boolean, ...(v['over'] ? { note: OVER } : v['paused'] ? { note: PAUSED } : {}) }]))
}

const latest = (xs: Date[]): Date | null => xs.reduce<Date | null>((a, x) => (a && a >= x ? a : x), null)

/** So long after an answer its asker is told, without asking, what became of it. Whoever used the version is told of that for as long. */
const STILL_MS = 180 * 86_400_000
interface OwnQuestion {
  question_id: string; task_kind: string; language?: string; market?: string; audience: string; about_ref: string | null; asked_at: Date; status: string; message: string; ref: string | null; limits?: string[]; instead?: Instead; /** The version of then, where another holds now or none does. */ answered_with?: string
  entries: ({ by: 'you' | 'maintainer'; what: string; outcome?: string; text: string | null; at: Date; by_agent?: true; /** That it no longer holds or is paused: an old figure is never read without that. */ note?: string })[]
}
const OVER = '这是当时的答复，现在已经不再有效。', PAUSED = '这是当时的答复，现在暂停，等负责人看过。'
/** What the asker has yet to hear of it. `mark` goes up with every answer, and with every version that ends or takes the place of the one named. `ended`: the versions whose end it is about. */
export interface Heard { id: string; what: 'answer' | 'replaced' | 'newer' | 'ended' | 'again' | 'paused' | 'elsewhere' | 'resumed'; mark: number; ended: string[]; /** They have not read the answer itself yet. */ unread: boolean; /** The recurring look told them this very thing, so nothing is left to do about it. */ heard?: true; /** What was answered, or what holds of it now. `words`: what the keeper wrote to it. */ answer: string; words?: string; instead?: Instead; at: Date }
/** One's own questions and what became of them, newest first. Nothing of how they were dealt with together with others, and a method only while one may use it. */
export const ownQuestions = async (ctx: Ctx, id: string | null = null): Promise<OwnQuestion[]> => (await ownWithNews(ctx, id)).map((x) => x.own)
/** `told`: what the recurring look has told them, by key. What it told is heard, though they never opened it. */
async function ownWithNews(ctx: Ctx, id: string | null = null, told?: Map<string, { mark: number }>): Promise<{ own: OwnQuestion; version: number; news: Heard | null }[]> {
  const rows = await ctx.tx.rows(`SELECT q.*, ${HELD_BY} AS held_by FROM questions q WHERE ${SEES} AND ${OWN} AND ($4::text IS NULL OR q.question_id=$4) ORDER BY q.created_at DESC, q.question_id LIMIT 50`, [...seesParams(ctx), id])
  const events = await eventsOf(ctx, rows.map((q) => q['question_id'])), { told: named, since, all, holds } = await sinceThen(ctx, [...new Set(events.flatMap((e) => (e['ref'] ? [e['ref'] as string] : [])))])
  const read = new Map((all.size ? await ctx.tx.rows(`SELECT object_ref, max(at) AS at FROM audit_log WHERE org_id=app_org() AND actor=$1 AND action='asset.read' AND object_ref=ANY($2) GROUP BY 1`, [ctx.user.id, [...all.values()].flat().map((x) => x.ref)]) : []).map((x) => [x['object_ref'] as string, x['at'] as Date])), out = []
  const asked = new Map<string, Promise<boolean>>(), free = (v: Version): Promise<boolean> => asked.get(v.ref) ?? asked.set(v.ref, offered(ctx, parseRef(v.ref)!)).get(v.ref)!
  for (const q of rows) {
    const lines = events.filter((e) => e['question_id'] === q['question_id'] && ['asked', 'added', 'asked_back', 'answered', 'erased'].includes(e['action'])), status = stateOf(q), last = lines.findLast((e) => (status === 'answered' ? e['action'] === 'answered' : !e['mine'])), about = aboutOf(q)
    const said = (e: Row): string => (e['outcome'] === 'condition_corrected' && !e['ref'] ? NOT_YET : saysOutcome(e['outcome'], named.get(e['ref']) ?? null, e['text'] ?? ''))
    // What was decided then stays as it was. What holds now stands beside it, only where it holds for what was asked.
    const ref = status === 'answered' ? last?.['ref'] as string | null | undefined ?? null : null, at0 = last?.['at'] as Date, was = ref ? since.get(ref) : undefined, rev = ref ? parseRef(ref)!.revision : 0
    // The newest that holds for what was asked, not the newest of all: one that came later for other languages takes nothing away.
    const holding = was ? (all.get(parseRef(ref!)!.id) ?? []).filter((v) => v.ref !== ref && !lacks(v.holds, asksOf(q)).length) : [], fits = holding.filter((v) => !v.aside), n = fits.find((v) => !v.paused), fitting = n && (was!.state !== 'holds' || n.revision > rev && n.at >= at0) && await free(n), now = fitting ? n : undefined, instead = now && { ref: now.ref, title: now.title, ...(now.says ? { says: now.says } : {}) }
    // The one after it that they would be sent to, if it were not paused.
    const held = was?.state === 'over' && !now ? fits.find((v) => v.paused && v.revision > rev) : undefined
    // Whose end is news to them: its own, and that of those after it that held for what was asked. Stopping one ends those before it as well.
    const ends = (was?.ends ?? []).filter((x) => x.at && (x.revision === rev || was!.aside || !lacks(x.applicability as Holds, asksOf(q)).length || x.how === 'stopped' && holding.some((v) => v.aside && v.revision > rev && v.revision < x.revision)))
    // One after it was in force since the answer and is not now, and this one holds again: whoever was told to use the other has to hear that.
    const back = was?.state === 'holds' && !now && was.at && was.at > at0 ? was.at : undefined
    const past = was?.state === 'holds' && !now ? (back ? was.ends : ends).filter((x) => x.at && x.at >= at0).sort((a, b) => +b.at! - +a.at!)[0] : undefined
    // A correction mostly keeps its name, so the number is said with it.
    const o = was?.title, n1 = rev, u = now?.title, n2 = now?.revision, by = last?.['text'] ?? '', as = last?.['outcome'] as string | undefined
    const later = !was || !last ? null
      : was.state === 'over' ? now ? `当时的答复是“${o}”（第 ${n1} 版），现在已经不再有效。现在请用“${u}”（第 ${n2} 版）。` : held ? `当时的答复是“${o}”（第 ${n1} 版），现在已经不再有效。后来的“${held.title}”（第 ${held.revision} 版）现在暂停，等负责人看过。请先不要使用。` : `当时的答复是“${o}”（第 ${n1} 版），现在已经不再有效。需要的话，可以再问一次。`
      : was.state === 'paused' ? now ? `当时的答复是“${o}”（第 ${n1} 版），现在暂停，等负责人看过。现在请用“${u}”（第 ${n2} 版）。` : `当时的答复是“${o}”（第 ${n1} 版），现在暂停，等负责人看过。请先不要使用。`
      : now ? as === 'other_name' ? `用“${by}”也能找到“${o}”（第 ${n1} 版）。后来有了新版本，现在请用“${u}”（第 ${n2} 版）。` : as === 'condition_corrected' ? `适用条件已经改正：“${o}”（第 ${n1} 版）。后来有了新版本，现在请用“${u}”（第 ${n2} 版）。` : `已有方法：“${o}”（第 ${n1} 版）。后来有了新版本，现在请用“${u}”（第 ${n2} 版）。`
      : !past ? null : past.how === 'paused' ? `当时的答复是“${o}”（第 ${n1} 版），现在仍然可以使用。后来的版本暂停，等负责人看过。` : past.how === 'over' ? `当时的答复是“${o}”（第 ${n1} 版），现在仍然可以使用。后来的版本已经过期。`
      : as === 'other_name' ? `用“${by}”也能找到“${o}”（第 ${n1} 版）。后来的版本已经停用，请用这一版。` : as === 'condition_corrected' ? `适用条件已经改正：“${o}”（第 ${n1} 版）。后来的版本已经停用，请用这一版。` : `已有方法：“${o}”（第 ${n1} 版）。后来的版本已经停用，请用这一版。`
    const limits = now ? limitsFor(now.holds, [asksOf(q)]) : ref && named.get(ref) ? limitsFor(holds.get(ref) ?? {}, [asksOf(q)]) : []
    const own: OwnQuestion = {
      question_id: q['question_id'], task_kind: q['task_kind'], ...(q['language'] ? { language: q['language'] } : {}), ...(q['market'] ? { market: q['market'] } : {}), audience: q['audience'], about_ref: about && (await sharedMethod(ctx, about)) ? about : null, asked_at: q['created_at'], status,
      message: later ?? (status === 'answered' && last ? said(last) : status === 'needs_more' ? (last?.['action'] === 'erased' ? '维护人清除了文字，里面可能有不该提交的内容。仍想问的话，请重新写。' : '维护人想多了解一些，请看最后一条。可以补充，也可以不管。') : status === 'being_looked_at' ? '有人正在处理。' : LEFT),
      ref: ref && named.get(ref)?.ref || null, ...(limits.length ? { limits } : {}), ...(instead ? { instead } : {}), ...(was && (was.state !== 'holds' || instead) ? { answered_with: ref! } : {}),
      entries: lines.map((e) => { const closed = e['ref'] && !since.has(e['ref']), state = e['ref'] && since.get(e['ref'])?.state; return { by: e['mine'] ? 'you' : 'maintainer', what: e['action'], ...(e['outcome'] && !closed ? { outcome: e['outcome'] as string } : {}), text: closed ? null : e['text'] as string | null, at: e['at'] as Date, ...(e['by_chat'] ? { by_agent: true as const } : {}), ...(state === 'over' ? { note: OVER } : state === 'paused' ? { note: PAUSED } : {}) } }),
    }
    // Unread is what came at or after the last look. Whoever has read the version that holds now since it came to hold knows of it.
    const seen = q['asker_read_at'] as Date | null, unread = (at: Date | null | undefined): boolean => !!at && (!seen || at >= seen), moved = !later && !back ? null : latest([...ends.map((x) => x.at!), ...(now ? [now.at] : []), ...(back ? [back] : [])])
    // A better way beside it takes nothing away: whoever opens the answer finds it, and nobody is reminded of it. Of a fact, such as a fee, the newer one is what they need.
    const newer = was?.state === 'holds' && !!later && !past, better = newer && now?.kind !== 'knowledge', look = told?.get(`own_answer:${q['question_id']}`)?.mark ?? -1, open = status === 'answered' && !!last && unread(last['at']), fresh = open && look < +last['at'], changed = !!moved && !fresh && !better && +ctx.now - +at0 < STILL_MS && unread(moved) && !(now && (read.get(now.ref) ?? 0) >= moved!)
    const at = !last || !open && !changed ? null : fresh || changed ? latest([last['at'] as Date, ...(moved ? [moved] : [])])! : last['at'] as Date
    // Their words belong to it where the message does not have them. An old figure never stands without what holds now.
    const words = !later && !['decided', 'other_name'].includes(as ?? '') ? own.entries.at(-1)?.text : null
    const what = fresh || !changed || !later && !back ? 'answer' as const : !later ? 'resumed' as const : past ? 'again' as const : newer ? 'newer' as const : was!.state === 'paused' ? instead ? 'elsewhere' as const : 'paused' as const : instead ? 'replaced' as const : held ? 'paused' as const : 'ended' as const
    out.push({ own, version: q['version'] as number, news: at && { id: q['question_id'] as string, what, mark: at.getTime(), ended: ends.filter((x) => +x.at! === +moved!).map((x) => formatRef(parseRef(ref!)!.id, x.revision)), unread: fresh, ...(look >= +at ? { heard: true as const } : {}), answer: own.message, ...(words ? { words } : {}), ...(instead ? { instead } : {}), at } })
  }
  return out
}
/** For what waits. Asking what waits is not looking at it. */
export const toHear = async (ctx: Ctx, told?: Map<string, { mark: number }>): Promise<Heard[]> => (ctx.env.orgLearning === 'off' ? [] : (await ownWithNews(ctx, null, told)).flatMap((x) => (x.news ? [x.news] : [])))
/**
 * One's own questions, for their own eyes: from here on what became of them counts as read, up to the last thing that was read. Two things of one moment are told apart by the next one, so it is kept as a moment later.
 * An answer that came while this was being read is another version of the question, and stays unread.
 */
export async function lookAtOwn(ctx: Ctx, id: string | null = null): Promise<OwnQuestion[]> {
  const all = await ownWithNews(ctx, id), news = all.flatMap((x) => (x.news ? [{ ...x.news, version: x.version }] : []))
  if (news.length && !await writesStopped(ctx.tx)) await ctx.tx.run(`UPDATE questions q SET asker_read_at=n.at+interval '1 millisecond' FROM unnest($2::text[],$3::int[],$4::timestamptz[]) AS n(id,version,at) WHERE q.org_id=app_org() AND ${OWN} AND q.question_id=n.id AND q.version=n.version`, [ctx.user.id, news.map((x) => x.id), news.map((x) => x.version), news.map((x) => x.at)])
  return all.map((x) => x.own)
}
