/**
 * The A2A.FUN team's side of what people tell it about the service, for the page /do/team. Everything here is read and written through the role
 * a2a_desk (migration 049): it sees one view without names and organizations and the numbers that were given out, and may call two functions. Nothing in packages/domain/ops may import this file.
 */
import type { Tx } from '#core/db.ts'
import { notFound } from '#core/errors.ts'
import type { Env } from '#core/types.ts'
import { digestOf } from '#core/util.ts'

export type Answer = 'more_needed' | 'declined' | 'planned' | 'released' | 'stopped' | 'slip'
/** One line of the view desk_reports, which says what each column means. */
export interface Report {
  report_id: string; kind: string; client_kind: string; text: string | null; expected: string | null; again_of: string | null; taken_back: boolean; day: string
  needs: 'new' | 'again' | 'live' | 'stop' | null; last: string | null; task: string | null; commit: string | null; note: string | null; said_on: string | null
  released_task: string | null; hours: number | null; released_on: string | null; came_back: boolean; followed: boolean
}
export interface Figures { tasks: number; tried: number; confirmed: number; cameBack: number; hours: number }
export interface TeamView { reports: Report[]; /** In the last seven days. */ since: string; /** Whether work that began before this day is done is asked now. */ monday: string; /** Undefined until four weeks after the first report. */ figures: Figures | undefined }
export interface Chosen { reports: Report[]; people: 'one' | 'several'; orgs: 'one_or_unknown' | 'several'; state: string }

/**
 * Why nothing was written. The page has the words for it. `none`: nothing was chosen. `changed`: it is not any more what the page showed. `week_full`: no number is left,
 * `about` says S for a security task. `copied`: `about` is the passage. `same_version`, `no_version`: said to be live, while the same version runs as when the work began, or nobody knows which.
 */
export class NotDone extends Error {
  readonly why: 'none' | 'changed' | 'week_full' | 'copied' | 'same_version' | 'no_version'; readonly about: string
  constructor(why: NotDone['why'], about = '') { super(why); this.why = why; this.about = about }
}

/** Runs `fn` with the rights of the desk and of nobody else, for somebody of the team; for others there is no such thing. */
const asTeam = <T>(env: Env, userId: string, fn: (tx: Tx) => Promise<T>): Promise<T | undefined> => !env.team?.length ? Promise.resolve(undefined) : env.db.tx({ user: userId }, async (tx) => {
  const email = (await tx.one('SELECT verified_email FROM users WHERE id=$1', [userId]))?.['verified_email']
  if (!email || !env.team!.includes(email)) return undefined
  await tx.setScope({}); await tx.run('SET LOCAL ROLE a2a_desk')          // ends with the transaction
  return fn(tx)
})
const team = async <T>(env: Env, userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> => { const done = await asTeam(env, userId, async (tx) => ({ is: await fn(tx) })); return done ? done.is : notFound() }
const all = (tx: Tx): Promise<Report[]> => tx.rows<Report>('SELECT * FROM desk_reports ORDER BY day, report_id')

// Days and weeks as the view and the phone count them: in Singapore, which has no summer time. A week begins on Monday.
const DAY = 86_400_000
const dayOf = (ms: number): string => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10)
const mondayOf = (day: string): number => { const d = Date.parse(day); return d - (new Date(d).getUTCDay() + 6) % 7 * DAY }
/** As 2026-W53: the week belongs to the year that its Thursday is in. */
const weekOf = (now: Date): string => { const thursday = mondayOf(dayOf(+now)) + 3 * DAY, year = new Date(thursday).getUTCFullYear(); return `${year}-W${String(Math.floor((thursday - Date.UTC(year, 0, 1)) / (7 * DAY)) + 1).padStart(2, '0')}` }

const thisMonday = (env: Env): string => new Date(mondayOf(dayOf(+env.now()))).toISOString().slice(0, 10)

export const onTeam = async (env: Env, userId: string): Promise<boolean> => !!await asTeam(env, userId, async () => true)

/** How many reports wait for the team, undefined for everybody else. Whether work is done is asked once a week: only what began before this Monday counts. */
export const waitingForTeam = (env: Env, userId: string): Promise<number | undefined> => asTeam(env, userId, async (tx) => {
  const monday = thisMonday(env)
  return (await all(tx)).filter((r) => r.needs && (r.needs !== 'live' || r.said_on! < monday)).length
})

/** What became of the tasks that have been live for two weeks. Whoever took a report back is not counted; a task that nobody tried is, and not as working. */
function figuresOf(reports: Report[], now: Date): Figures | undefined {
  const ago = (days: number) => dayOf(+now - days * DAY), tasks = new Map<string, Report[]>()
  if (!reports.some((r) => r.day <= ago(28))) return undefined
  for (const r of reports) if (r.released_task && !r.taken_back && r.released_on! <= ago(14)) tasks.set(r.released_task, [...tasks.get(r.released_task) ?? [], r])
  const count = (of: (rs: Report[]) => boolean) => [...tasks.values()].filter(of).length, works = (r: Report) => r.last === 'works'
  return { tasks: tasks.size, tried: count((rs) => rs.some((r) => works(r) || r.came_back)), confirmed: count((rs) => rs.some(works) && rs.every((r) => works(r) || !r.came_back)), cameBack: count((rs) => rs.some((r) => r.came_back)),
    hours: [...tasks.values()].reduce((sum, rs) => sum + Math.max(...rs.map((r) => r.hours ?? 0)), 0) }
}
export const viewTeam = (env: Env, userId: string): Promise<TeamView> => team(env, userId, async (tx) => { const reports = await all(tx), now = env.now(); return { reports, since: dayOf(+now - 7 * DAY), monday: thisMonday(env), figures: figuresOf(reports, now) } })

const inOrder = (rs: Report[]): Report[] => [...rs].sort((a, b) => (a.report_id < b.report_id ? -1 : 1))
/** What a form shows of the reports that it is about. An answer only counts while this is so. */
export const stateOf = (rs: Report[]): string => digestOf(inOrder(rs).map((r) => [r.report_id, r.last, r.task, r.note, r.taken_back, r.followed]))
const pick = (reports: Report[], ids: string[]): Report[] => {
  if (!ids.length) throw new NotDone('none')
  const chosen = inOrder(reports.filter((r) => ids.includes(r.report_id)))
  if (chosen.length !== new Set(ids).size) throw new NotDone('changed')
  return chosen
}
/** The next free number of this week. What was begun counts, whatever became of it, also when nobody's report is left of it: three a week, and no number twice. */
async function nextTask(env: Env, tx: Tx, chosen: Report[], secret: boolean): Promise<string> {
  const apart = secret || chosen.some((r) => r.kind === 'security'), week = weekOf(env.now()), used = new Set((await tx.rows('SELECT task FROM platform_tasks WHERE starts_with(task, $1)', [week])).map((r) => r['task']))
  for (let n = 1; n <= (apart ? 9 : 3); n++) { const task = `${week}-${apart ? 'S' : ''}${n}`; if (!used.has(task)) return task }
  throw new NotDone('week_full', apart ? 'S' : '')
}

/**
 * What somebody chose, as it is now. With `state` it has to be what the page before showed. Without one it was ticked in the list, which offers only what waits and what was answered.
 * `plan`: also asks whether a number is left.
 */
export const viewChosen = (env: Env, userId: string, ids: string[], o: { state?: string; plan?: boolean; secret?: boolean } = {}): Promise<Chosen> => team(env, userId, async (tx) => {
  const every = await all(tx), reports = pick(every, ids), state = stateOf(reports)
  if (o.state ? o.state !== state : !reports.every((r) => !r.taken_back && (r.needs === 'new' || r.needs === 'again' || r.last === 'more_needed' || r.last === 'declined'))) throw new NotDone('changed')
  if (o.plan) await nextTask(env, tx, reports, !!o.secret)
  return { ...await tx.one('SELECT people, orgs FROM desk_spread($1)', [ids]) as Pick<Chosen, 'people' | 'orgs'>, reports, state }
})

const bare = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, ''), DENSE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/gu
/** Whether most of it is of a script that writes much in few signs. */
const dense = (s: string): boolean => (s.match(DENSE)?.length ?? 0) > s.length / 2
/** Shorter than this, a whole report is no more than an ordinary expression, such as "Dark mode". */
const whole = (t: string): boolean => t.length >= (dense(t) ? 8 : 24)
/**
 * What of the letters and digits in `mine` also stands in one of `theirs`: the first run of 12 where most of them are of such a script, and of 40 elsewhere; or all of one of `about`, the texts that it is
 * written about. A shorter part of a report, and other words for the same thing, can only be noticed by reading.
 */
export function copied(mine: string, theirs: string[], about: string[] = theirs): string | null {
  const m = bare(mine), all = theirs.map(bare), one = about.map(bare).find((t) => whole(t) && m.includes(t)); if (one) return one
  const enough = Array.from({ length: Math.max(0, m.length - 11) }, (_, i) => (dense(m.slice(i, i + 12)) ? 12 : 40))
  const at = new Map<string, number[]>(); for (let i = m.length - 12; i >= 0; i--) at.set(m.slice(i, i + 12), [i, ...at.get(m.slice(i, i + 12)) ?? []])
  for (const t of at.size ? all : []) for (let k = 0; k + 12 <= t.length; k++) for (const i of at.get(t.slice(k, k + 12)) ?? []) {
    const n = enough[i]!; if (i + n <= m.length && t.startsWith(m.slice(i, i + n), k)) return m.slice(i, i + n)
  }
  return null
}
const ownWords = (reports: Report[], ids: string[], own: string[]): void => {
  const texts = (rs: Report[]) => rs.flatMap((r) => [r.text, r.expected]).filter((x) => x !== null), theirs = texts(reports), about = texts(reports.filter((r) => ids.includes(r.report_id)))
  for (const x of own) { const run = copied(x, theirs, about); if (run) throw new NotDone('copied', run) }
}
/** Refuses what repeats a passage of any report, or all of a short one among the chosen `ids`. */
export const checkOwn = (env: Env, userId: string, ids: string[], own: string[]): Promise<void> => team(env, userId, async (tx) => ownWords(await all(tx), ids, own))

/** One answer for all that were chosen, or for none. The same answer again writes nothing and is no mistake. To ask for an example once more after one was sent is not the same: see `told`. */
export const answerReports = (env: Env, userId: string, a: { ids: string[]; what: Answer; state: string; note?: string; secret?: boolean; own?: string[]; hours?: number; /** It is live although the version says nothing about it. */ sure?: boolean }): Promise<{ task?: string; already: boolean }> => team(env, userId, async (tx) => {
  await tx.lock('desk')
  const every = await all(tx), chosen = pick(every, a.ids), note = a.note?.trim() || null, last = a.what === 'slip' ? 'planned' : a.what, one = new Set(chosen.map((r) => r.task)).size === 1, [first] = chosen
  ownWords(every, a.ids, a.own ?? [])          // also for a repeat: the page shows them again
  /** With its example it is one matter: where both are asked again, the newer one asks for both. */
  const together = (r: Report): boolean => chosen.some((x) => x.again_of === r.report_id), told = (r: Report): boolean => r.last === last && (!['more_needed', 'declined'].includes(last) || r.note === note && (!r.followed || together(r)))
  if (chosen.every(told) && (last !== 'planned' || one)) return { ...(first!.task ? { task: first!.task } : {}), already: true }
  if (a.state !== stateOf(chosen)) throw new NotDone('changed')
  if (note) ownWords(every, a.ids, [note])
  if (last === 'released' && !a.sure) { if (!env.commit || chosen.some((r) => !r.commit)) throw new NotDone('no_version'); if (chosen.some((r) => r.commit === env.commit)) throw new NotDone('same_version') }
  if (a.what === 'slip' && !(one && chosen.every((r) => r.last === 'released'))) throw new NotDone('changed')
  const task = a.what === 'planned' ? await nextTask(env, tx, chosen, !!a.secret) : last === 'planned' ? first!.task : null
  // An earlier one beside the example that was asked for may have this answer already.
  const to = last === 'more_needed' || last === 'declined' ? chosen.filter((r) => !told(r)) : chosen
  const n = (await tx.one('SELECT desk_answer($1,$2,$3,$4,$5,$6) AS n', [to.map((r) => r.report_id), last, note, task, last === 'planned' || last === 'released' ? env.commit ?? null : null, a.hours ?? null]))!['n']
  if (n !== to.length) throw new NotDone('changed')          // one was taken back at this moment: undone for all
  return { ...(task ? { task } : {}), already: false }
})
