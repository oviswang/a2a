/**
 * A recurring look that the person's own agent makes, with the scheduled tasks it has. We remind nobody ourselves: the agent asks once whether they want it, and sets it up.
 * Such a task often begins without knowing what it said the day before, so what was told is kept here.
 */
import type { Ctx } from '#core/types.ts'
import { writesStopped } from '#core/stop.ts'

export type Reminder = 'morning' | 'weekly'
export interface Offer { ask: string; task: string; how: string }
const OFFERS: Record<Reminder, Omit<Offer, 'how'>> = {
  morning: {
    ask: '要不要每个工作日早上帮你看一次？没事我不出声。',
    task: 'Call list_waiting of A2A.FUN with scheduled:true. If quiet is true, end without any message. Otherwise tell me in a few sentences what is new, with its links. Only look and tell: approve, answer, send and change nothing. If A2A.FUN cannot be reached, say so in one sentence.',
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
  const mine = await ctx.tx.run('INSERT INTO reminders(org_id,user_id,kind,offered_at,seen) VALUES (app_org(),$1,$2,$3,$4) ON CONFLICT DO NOTHING', [ctx.user.id, kind, ctx.now, seen && [await termOf(ctx), ...seen]])
  return mine ? { offer: { ...OFFERS[kind], how: how(kind) } } : {}
}

/** Something that waits, for the look. `mark` goes up when somebody else adds what the person has to know, `theirs` when it has become theirs to decide. */
export interface Waiting { key: string; mark: number; theirs: boolean }
/** What a look may tell now, the most important first, and what is left for the next one. */
export interface Told { fresh: Set<string>; /** Told before, and changed since by somebody else. */ changed: Set<string>; /** Told before, unchanged, and still theirs to decide. */ open: Set<string>; tell: Set<string>; left: number; /** What this same agent was told a moment ago: it may never have arrived. */ before?: { count: number; cursor: string }; kept: boolean }
/**
 * Nobody knows whether an answer was read: the client may have ended, or another one may look next. So what is theirs to decide and still open is told again after three days,
 * and from then on once a week, until it is done. Nothing else is, and nobody has to say that they have read it.
 */
const DAY = 86_400_000, SOON = 3 * DAY, LATER = 7 * DAY
interface Was { theirs: boolean; mark: number; /** When it was told, and whether that was a repetition. Unknown for what an older service kept. */ at?: number; again: boolean }
/** One line for each: `kind:ref#` with d where it was theirs to decide, the mark, and for a decision `@` with the time and r where it was told again. Older ones have only the key, and stand for whatever it is now. */
const line = (w: Waiting, at: number, again = false): string => `${w.key}#${w.theirs ? 'd' : ''}${w.mark}${w.theirs ? `@${at}${again ? 'r' : ''}` : ''}`
const readLine = (x: string): Was => { const [, d, mark, at, r] = /^(d?)(\d+)(?:@(\d+)(r?))?$/.exec(x) ?? []; return { theirs: d === 'd', mark: Number(mark ?? 0), ...(at ? { at: Number(at) } : {}), again: r === 'r' } }
const split = (x: string): [string, string | null] => { const at = x.lastIndexOf('#'); return at < 0 ? [x, null] : [x.slice(0, at), x.slice(at + 1)] }
export const linesOf = (now: Waiting[], at: Date): string[] => now.map((w) => line(w, at.getTime()))
/** An answer that got lost can be asked for again for so long, by the agent that asked. A line of its own: `last|when|connection|key|…`. The one before stays as well: what came since must not take its place. */
const AGAIN_MS = 10 * 60_000, KEEP = 9, LAST = 'last|'
/** Since when they are a member this time. What was told before somebody left says nothing to them when they have come back. */
const TERM = 'term|', termOf = async (ctx: Ctx): Promise<string> => TERM + new Date((await ctx.tx.one('SELECT joined_at FROM memberships WHERE org_id=app_org() AND user_id=$1', [ctx.user.id]))!['joined_at']).getTime()

/**
 * Which of `now` the recurring look has not told yet, at most `limit` of them (what `goesAlong` always fits). Only what is told now is kept as told, so the rest comes with the next look. What is gone is forgotten, so it counts as new when it
 * comes back; unless not everything could be looked at. `again`: the cursor of an answer that did not arrive; it is told once more. Nobody has to say that they have read it.
 */
export async function toTell(ctx: Ctx, now: Waiting[], goesAlong: (w: Waiting) => boolean, limit: number, complete: boolean, again?: string): Promise<Told | null> {
  const stopped = await writesStopped(ctx.tx), kind = `org_id=app_org() AND user_id=$1 AND kind='morning'`
  // Two looks at the same moment wait for each other here. Whoever has set one up is not asked whether they want one.
  const r = stopped ? await ctx.tx.one(`SELECT seen FROM reminders WHERE ${kind}`, [ctx.user.id])
    : await ctx.tx.one(`INSERT INTO reminders AS r (org_id,user_id,kind,offered_at) VALUES (app_org(),$1,'morning',$2) ON CONFLICT (org_id,user_id,kind) DO UPDATE SET offered_at=r.offered_at RETURNING seen`, [ctx.user.id, ctx.now])
  const term = await termOf(ctx), all: string[] = r?.['seen'] ?? [], kept = all.some((x) => x.startsWith(TERM) && x !== term) ? [] : all.filter((x) => !x.startsWith(TERM))
  const old = new Map(kept.filter((x) => !x.startsWith(LAST)).map(split)), lasts = kept.filter((x) => x.startsWith(LAST) && ctx.now.getTime() - Number(x.split('|')[1]) < AGAIN_MS), own = lasts.map((x) => x.split('|').slice(1)).filter((x) => x[1] === ctx.connection.id), recent = again === undefined ? own.at(-1) : own.find((x) => x[0] === again)
  const time = ctx.now.getTime(), was = (w: Waiting): Was | undefined => { const x = old.get(w.key); return typeof x === 'string' ? readLine(x) : undefined }
  const changed = (w: Waiting): boolean => { const x = was(w); return x !== undefined && (w.mark > x.mark || (w.theirs && !x.theirs)) }
  const due = (w: Waiting): boolean => { const x = was(w); return w.theirs && x?.at !== undefined && time - x.at >= (x.again ? LATER : SOON) }
  const isNew = (w: Waiting): boolean => !old.has(w.key) || changed(w) || due(w)
  if (again !== undefined && !recent) return null
  const lost = new Set(again === undefined ? [] : recent!.slice(2)), found = now.filter((w) => (again === undefined ? isNew(w) : lost.has(w.key)))
  // What was told before gives way to what was not.
  const repeated = (w: Waiting): boolean => again === undefined && old.has(w.key) && !changed(w), fresh = [...found.filter((w) => !repeated(w)), ...found.filter(repeated)], listed = fresh.filter((w) => !goesAlong(w)), tell = [...listed.slice(0, limit), ...fresh.filter(goesAlong)], told = new Set(tell.map((w) => w.key))
  const out: Told = { fresh: new Set(fresh.map((w) => w.key)), changed: new Set(fresh.filter((w) => old.has(w.key) && !repeated(w)).map((w) => w.key)), open: new Set(fresh.filter(repeated).map((w) => w.key)), tell: told, left: fresh.length - tell.length, kept: !stopped, ...(recent && again === undefined ? { before: { count: recent.length - 2, cursor: recent[0]! } } : {}) }
  if (stopped || again !== undefined) return out
  // What changed and does not fit stays as it was, so that it is still new next time.
  const lines = now.flatMap((w) => (told.has(w.key) ? [line(w, time, repeated(w))] : !isNew(w) ? [line(w, was(w)?.at ?? time, was(w)?.again)] : old.has(w.key) ? [`${w.key}#${old.get(w.key)}`] : [])), here = new Set(now.map((w) => w.key)), gone = complete ? [] : [...old].filter(([k]) => !here.has(k)).map(([k, was]) => (was === null ? k : `${k}#${was}`))
  const mine = tell.length ? [`${LAST}${ctx.now.getTime()}|${ctx.connection.id}|${tell.map((w) => w.key).join('|')}`] : []
  await ctx.tx.run(`UPDATE reminders SET seen=$2 WHERE ${kind}`, [ctx.user.id, [term, ...lines, ...gone, ...lasts.slice(-KEEP), ...mine]])
  return out
}
