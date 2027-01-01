/**
 * A recurring look that the person's own agent makes, with the scheduled tasks it has. We remind nobody ourselves: the agent asks once whether they want it, and sets it up.
 * Such a task often begins without knowing what it said the day before, so what was told is kept here.
 */
import type { Ctx } from '#core/types.ts'
import { writesStopped } from '#core/stop.ts'
import { newId } from '#core/util.ts'

export type Reminder = 'morning' | 'weekly'
export interface Offer { ask: string; task: string; how: string }
const OFFERS: Record<Reminder, Omit<Offer, 'how'>> = {
  morning: {
    ask: '要不要每个工作日早上帮你看一次？没事我不出声。',
    task: 'Call list_waiting of A2A.FUN with scheduled:true. If a call fails, call again and do as just_told says. If quiet is true, end without any message. Otherwise tell me in a few sentences what is new, with its links. Only look and tell: approve, answer, send and change nothing. If A2A.FUN cannot be reached, say so in one sentence.',
  },
  weekly: {
    ask: '要不要每周五帮你挑一件值得留给大家的做法？',
    task: 'Call weekly_summary of A2A.FUN and say in a few sentences what is new that fits my work. Then look back at my work of this week, only as far as you can see it here, and pick at most one way of working that would help colleagues: show me the text and send nothing before I say yes. If you cannot see my work, leave that out. If there is neither, end without any message.',
  },
}
const WHEN: Record<Reminder, string> = { morning: 'every workday morning', weekly: 'every Friday afternoon' }
const how = (kind: Reminder): string => `Only if you yourself can set up a recurring task in this client that can use A2A.FUN: after your answer, put ask to the person once, in their language. Only after a yes set it up for ${WHEN[kind]}, with task in their language as its text. Otherwise, or after a no, do not mention it again.`

/** Asked once in each organization, whatever the answer. `seen`: what this answer tells them, so that the first look does not begin with it. Not for our own pages, nor while nothing may be written: then it could not be kept to once. */
export async function offerOnce(ctx: Ctx, kind: Reminder, seen: string[] | null = null): Promise<{ offer?: Offer }> {
  if (!ctx.connection.id || ctx.env.schedulesOffFor?.has(ctx.connection.clientKind) || await writesStopped(ctx.tx)) return {}
  if (await ctx.tx.one('SELECT 1 FROM reminders WHERE org_id=app_org() AND user_id=$1 AND kind=$2', [ctx.user.id, kind])) return {}
  const mine = await ctx.tx.run('INSERT INTO reminders(org_id,user_id,kind,offered_at,seen) VALUES (app_org(),$1,$2,$3,$4) ON CONFLICT DO NOTHING', [ctx.user.id, kind, ctx.now, seen && [await termOf(ctx), ASKED, ...seen]])
  return mine ? { offer: { ...OFFERS[kind], how: how(kind) } } : {}
}

/** Something that waits, for the look. `mark` goes up when somebody else adds what the person has to know, `theirs` when it has become theirs to decide. `by`: until when it has to be decided, where that is on record. */
export interface Waiting { key: string; /** The item it belongs to: one can be news for several reasons, and is told whole. */ item?: string; mark: number; theirs: boolean; by?: Date; /** It was said beside other work already. */ said?: true }
/** What a look may tell now, the most important first, and how much is left for the next one. */
export interface Told { fresh: Set<string>; /** Told before, and changed since by somebody else. */ changed: Set<string>; /** Told before, unchanged, and still theirs to decide. */ open: Set<string>; tell: Set<string>; left: number; /** What this same agent was told a moment ago: it may never have arrived. */ before?: { count: number; cursor: string; /** The ones before that, if nobody fetched them again. */ earlier?: { count: number; cursor: string }[] }; kept: boolean }
/**
 * Nobody knows whether an answer was read: the client may have ended, or another one may look next. So what is theirs to decide and still open is told again after three days,
 * and from then on once a week, until it is done. In between it is told again only where one telling was not enough: once by each other agent of the person, half a day after it was last told, so that two of them
 * never answer one another; and once on its last day. Neither moves the three days, unless less than half a day is left of them: then it was that repetition. So nobody hears it twice within half a day.
 * Nothing else is repeated, and nobody has to say that they have read it.
 */
const DAY = 86_400_000, SOON = 3 * DAY, LATER = 7 * DAY, OTHER = DAY / 2
interface Was { theirs: boolean; mark: number; /** When it was told, and whether that was a repetition. Unknown for what an older service kept. */ at?: number; again: boolean }
/** One line for each: `kind:ref#` with d where it was theirs to decide, the mark, and for a decision `@` with the time and r where it was told again. Older ones have only the key, and stand for whatever it is now. */
const line = (w: Waiting, at: number, again = false): string => `${w.key}#${w.theirs ? 'd' : ''}${w.mark}${w.theirs ? `@${at}${again ? 'r' : ''}` : ''}`
const readLine = (x: string): Was => { const [, d, mark, at, r] = /^(d?)(\d+)(?:@(\d+)(r?))?$/.exec(x) ?? []; return { theirs: d === 'd', mark: Number(mark ?? 0), ...(at ? { at: Number(at) } : {}), again: r === 'r' } }
const split = (x: string): [string, string | null] => { const at = x.lastIndexOf('#'); return at < 0 ? [x, null] : [x.slice(0, at), x.slice(at + 1)] }
export const linesOf = (now: Waiting[], at: Date): string[] => now.map((w) => line(w, at.getTime()))
/** Who told a decision, and when: `who|key|connection@time|…`. In lines of its own, which an older service passes over. Not known for what it kept, nor for what they heard when they asked themselves: that is not repeated by another agent. If it was told later than the newest time here, an older service did that after these lines were kept: then it is not known either. */
const WHO = 'who|', whoLine = (key: string, who: Map<string, number>): string => WHO + [key, ...[...who].map(([c, at]) => `${c}@${at}`)].join('|')
const readWho = (x: string): [string, Map<string, number>] => { const [, key, ...by] = x.split('|'); return [key!, new Map(by.map((y) => [y.slice(0, y.lastIndexOf('@')), Number(y.slice(y.lastIndexOf('@') + 1))]))] }
/**
 * An answer that got lost can be asked for again for so long, by the agent that asked. A line of its own: `batch|id|when|connection|key|…`, with r after the time once it was fetched again, and `*mark*` before what was told before and still open: a higher mark by now means that a colleague changed it since, whoever has told that. The ones before stay as well: what came since must not take their place.
 * An older service wrote `last|when|connection|key|…` and took the time for the name. Two answers can have the same time, so such a name is not good for fetching any more.
 */
const AGAIN_MS = 10 * 60_000, KEEP = 9, LAST = 'last|', BATCH = 'batch|', isBatch = (x: string): boolean => x.startsWith(LAST) || x.startsWith(BATCH)
interface Batch { id: string; at: number; fetched: boolean; by: string; keys: string[]; open: Map<string, number>; old: boolean; line: string }
const readBatch = (x: string): Batch => { const old = x.startsWith(LAST), p = x.split('|').slice(1), [id, when, by, ...told] = old ? [p[0]!, ...p] : p, keys = told.map((k) => k.replace(/^\*\d+\*/, '')); return { id: id!, at: parseInt(when!, 10), fetched: when!.endsWith('r'), by: by!, keys, open: new Map(told.flatMap((k, i) => (k === keys[i] ? [] : [[keys[i]!, parseInt(k.slice(1), 10)]]))), old, line: x } }
const batchLine = (b: Pick<Batch, 'id' | 'at' | 'by' | 'keys' | 'open'>, fetched = false): string => `${BATCH}${b.id}|${b.at}${fetched ? 'r' : ''}|${b.by}|${b.keys.map((k) => (b.open.has(k) ? `*${b.open.get(k)}*${k}` : k)).join('|')}`
/** What follows was read when they asked themselves, and no look has been made since: it is no news, but nor was it told to them unasked. Gone with the first look. */
const ASKED = 'asked|'
/** Since when they are a member this time. What was told before somebody left says nothing to them when they have come back. */
const TERM = 'term|', termOf = async (ctx: Ctx): Promise<string> => TERM + new Date((await ctx.tx.one('SELECT joined_at FROM memberships WHERE org_id=app_org() AND user_id=$1', [ctx.user.id]))!['joined_at']).getTime()

/** What the look told this person since they joined, by key, for the notice beside a lookup: whoever heard something there does not hear it here as well. `looks`: only what a look told, not what they read when they asked themselves. */
export async function toldByLook(ctx: Ctx, looks = false): Promise<Map<string, { mark: number; at?: number; again: boolean }>> {
  const all: string[] = (await ctx.tx.one(`SELECT seen FROM reminders WHERE org_id=app_org() AND user_id=$1 AND kind='morning'`, [ctx.user.id]))?.['seen'] ?? []
  if (!all.length || looks && all.includes(ASKED) || all.some((x) => x.startsWith(TERM)) && !all.includes(await termOf(ctx))) return new Map()
  return new Map(all.filter((x) => !isBatch(x) && !x.startsWith(WHO) && !x.startsWith(TERM) && x !== ASKED).map((x) => { const [k, was] = split(x); return [k, readLine(was ?? '')] }))
}
/**
 * When a decision of one person was last due to be told beside a lookup: at once, after three days, on its last day and from then on once a week, but not past its date. Where a look tells it, that one comes first:
 * here only a day after it should have told it again, for it may have been given up.
 */
export function lastDue(w: { asked: Date; by: Date | null }, now: Date, look?: { at?: number; again: boolean }): number {
  const end = Math.min(+now, w.by ? +w.by : Infinity), at = look?.at, times = at === undefined ? [...(look ? [] : [+w.asked]), +w.asked + SOON, ...(w.by ? [Math.max(+w.asked, +w.by - DAY)] : [])] : [at + (look!.again ? LATER : SOON) + DAY]
  for (let t = (at === undefined ? +w.asked + SOON : times[0]!) + LATER; t <= end; t += LATER) times.push(t)
  return Math.max(-Infinity, ...times.filter((t) => t <= end))
}

/**
 * Which of `now` the recurring look has not told yet, at most `limit` items of them (what `goesAlong` always fits). Only what is told now is kept as told, so the rest comes with the next look. What is gone is forgotten, so it counts as new when it
 * comes back; unless not everything could be looked at. `again`: the cursor of an answer that did not arrive; it is told once more, all of it whatever the limit, for it was one answer then. Nobody has to say that they have read it.
 */
export async function toTell(ctx: Ctx, now: Waiting[], goesAlong: (key: string) => boolean, limit: number, complete: boolean, again?: string): Promise<Told | null> {
  const stopped = await writesStopped(ctx.tx), kind = `org_id=app_org() AND user_id=$1 AND kind='morning'`
  // Two looks at the same moment wait for each other here. Whoever has set one up is not asked whether they want one.
  const r = stopped ? await ctx.tx.one(`SELECT seen FROM reminders WHERE ${kind}`, [ctx.user.id])
    : await ctx.tx.one(`INSERT INTO reminders AS r (org_id,user_id,kind,offered_at) VALUES (app_org(),$1,'morning',$2) ON CONFLICT (org_id,user_id,kind) DO UPDATE SET offered_at=r.offered_at RETURNING seen`, [ctx.user.id, ctx.now])
  const term = await termOf(ctx), all: string[] = r?.['seen'] ?? [], kept = all.some((x) => x.startsWith(TERM) && x !== term) ? [] : all.filter((x) => !x.startsWith(TERM) && x !== ASKED)
  const time = ctx.now.getTime(), me = ctx.connection.id, old = new Map(kept.filter((x) => !isBatch(x) && !x.startsWith(WHO)).map(split))
  const batches = kept.filter(isBatch).map(readBatch).filter((b) => time - b.at < AGAIN_MS), own = batches.filter((b) => b.by === me), recent = again === undefined ? own.at(-1) : own.find((b) => !b.old && b.id === again)
  const was = (w: Waiting): Was | undefined => { const x = old.get(w.key); return typeof x === 'string' ? readLine(x) : undefined }
  const who = new Map(kept.filter((x) => x.startsWith(WHO)).map(readWho).filter(([k, by]) => Math.max(...by.values()) >= (readLine(old.get(k) ?? '').at ?? 0)))
  const changed = (w: Waiting): boolean => { const x = was(w); return x !== undefined && (w.mark > x.mark || (w.theirs && !x.theirs)) }
  // Past its date nobody is pressed any more: that it may still be answered was said with the last telling.
  const due = (w: Waiting, early = 0): boolean => { const x = was(w); return w.theirs && !(w.by && +w.by <= time) && x?.at !== undefined && time - x.at >= (x.again ? LATER : SOON) - early }
  const lately = (w: Waiting): number | undefined => { const x = was(w); return w.theirs && x?.at !== undefined ? Math.max(x.at, ...who.get(w.key)?.values() ?? []) : undefined }
  /** One telling was not enough: only another agent told it, or its last day has begun since. A deadline that passed while nobody looked counts too. */
  const between = (w: Waiting): boolean => { const at = lately(w), by = who.get(w.key), last = w.by && +w.by - DAY; return at !== undefined && time - at >= OTHER && ((!!by && !by.has(me)) || (last !== undefined && time >= last && at < last)) }
  const isNew = (w: Waiting): boolean => !w.said && (!old.has(w.key) || changed(w) || due(w) || between(w))
  if (again !== undefined && !recent) return null
  const lost = new Set(again === undefined ? [] : recent!.keys), found = now.filter((w) => (again === undefined ? isNew(w) : lost.has(w.key)))
  // What was told before gives way to what was not.
  const repeated = (w: Waiting): boolean => (again === undefined ? old.has(w.key) : w.theirs && w.mark <= (recent!.open.get(w.key) ?? -1)) && !changed(w), fresh = [...found.filter((w) => !repeated(w)), ...found.filter(repeated)], listed = fresh.filter((w) => !goesAlong(w.key)), whole = (w: Waiting): string => w.item ?? w.key, items = [...new Set(listed.map(whole))], chosen = new Set(again === undefined ? items.slice(0, limit) : items), tell = [...listed.filter((w) => chosen.has(whole(w))), ...fresh.filter((w) => goesAlong(w.key))], told = new Set(tell.map((w) => w.key))
  const itemOf = new Map(now.map((w) => [w.key, whole(w)])), named = (b: Batch) => { const of = new Set(b.keys.filter((k) => !goesAlong(k)).map((k) => itemOf.get(k) ?? k.replace(/^(stopped_use:.*)\/(day|fix|held|off)$/, '$1'))); return { count: of.size || b.keys.length, cursor: b.id } }, earlier = own.slice(0, -1).filter((b) => !b.fetched)
  const out: Told = { fresh: new Set(fresh.map((w) => w.key)), changed: new Set(fresh.filter((w) => old.has(w.key) && !repeated(w)).map((w) => w.key)), open: new Set(fresh.filter(repeated).map((w) => w.key)), tell: told, left: again === undefined ? items.length - chosen.size : new Set(now.filter(isNew).map(whole)).size, kept: !stopped, ...(recent && again === undefined ? { before: { ...named(recent), ...(earlier.length ? { earlier: earlier.map(named) } : {}) } } : {}) }
  if (stopped) return out
  const save = (lines: string[]) => ctx.tx.run(`UPDATE reminders SET seen=$2 WHERE ${kind}`, [ctx.user.id, lines])
  // Fetched again: it need not be named any more as one of those before. That answer may get lost as well, so its name stays good.
  if (again !== undefined) { await save(all.map((x) => (x === recent!.line ? batchLine(recent!, true) : x))); return out }
  // What changed and does not fit stays as it was, so that it is still new next time.
  const lines = now.flatMap((w) => (told.has(w.key) ? [repeated(w) && !due(w, OTHER) ? line(w, was(w)!.at!, was(w)!.again) : line(w, time, repeated(w))] : !isNew(w) ? [line(w, was(w)?.at ?? time, was(w)?.again)] : old.has(w.key) ? [`${w.key}#${old.get(w.key)}`] : [])), here = new Set(now.map((w) => w.key)), gone = complete ? [] : [...old].filter(([k]) => !here.has(k)).map(([k, was]) => (was === null ? k : `${k}#${was}`))
  // Changed by somebody else, it starts anew: whoever told what it was before has not told this.
  const tellers = now.flatMap((w) => (!w.theirs ? [] : told.has(w.key) ? [whoLine(w.key, new Map([...(repeated(w) ? who.get(w.key) ?? [] : []), [me, time]]))] : who.has(w.key) ? [whoLine(w.key, who.get(w.key)!)] : [])), goneToo = complete ? [] : [...who].filter(([k]) => !here.has(k)).map(([k, by]) => whoLine(k, by))
  const mine = tell.length ? [batchLine({ id: newId('look'), at: time, by: me, keys: tell.map((w) => w.key), open: new Map(tell.filter(repeated).map((w) => [w.key, w.mark])) })] : [], stay = new Set(own.slice(-KEEP))
  await save([term, ...lines, ...gone, ...tellers, ...goneToo, ...batches.filter((b) => b.by !== me || stay.has(b)).map((b) => b.line), ...mine])
  return out
}
