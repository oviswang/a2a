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
  const mine = await ctx.tx.run('INSERT INTO reminders(org_id,user_id,kind,offered_at,seen) VALUES (app_org(),$1,$2,$3,$4) ON CONFLICT DO NOTHING', [ctx.user.id, kind, ctx.now, seen])
  return mine ? { offer: { ...OFFERS[kind], how: how(kind) } } : {}
}

/** Which of `now` the recurring look has not told yet. What is gone is forgotten, so it counts as new when it comes back; unless not everything could be looked at. */
export async function notTold(ctx: Ctx, now: string[], complete: boolean): Promise<Set<string>> {
  // Two looks at the same moment wait for each other here. Whoever has set one up is not asked whether they want one.
  if (await writesStopped(ctx.tx)) { const r = await ctx.tx.one(`SELECT seen FROM reminders WHERE org_id=app_org() AND user_id=$1 AND kind='morning'`, [ctx.user.id]); return without(now, r?.['seen']) }
  const r = await ctx.tx.one(`INSERT INTO reminders AS r (org_id,user_id,kind,offered_at) VALUES (app_org(),$1,'morning',$2) ON CONFLICT (org_id,user_id,kind) DO UPDATE SET offered_at=r.offered_at RETURNING seen`, [ctx.user.id, ctx.now]), seen: string[] = r!['seen'] ?? []
  await ctx.tx.run(`UPDATE reminders SET seen=$2 WHERE org_id=app_org() AND user_id=$1 AND kind='morning'`, [ctx.user.id, complete ? now : [...new Set([...seen, ...now])]])
  return without(now, seen)
}
const without = (now: string[], seen: string[] | null | undefined): Set<string> => { const old = new Set(seen); return new Set(now.filter((x) => !old.has(x))) }
