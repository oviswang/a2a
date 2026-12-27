/**
 * What a person tells the A2A.FUN team about the service itself. It belongs to that person and not to an organization: only sending is asked of the organization it is written in, all else goes on
 * after leaving, with every switch off and during a stop. `authorize()` sets no organization for scope `user`, so the database cannot tell here what was written where. Therefore no operation
 * returns a word of a report or of a note of the team: they stand on the person's own page only, see ../platform.ts.
 */
import { defineOp, type Ctx, type Op } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { AppError, fail, notFound } from '#core/errors.ts'
import { DAY, ENDED_NOW, roomForText } from '#core/execute.ts'
import { alike, type Replaced } from '#core/place.ts'
import { canonical, dayAt, doUrl, newId } from '#core/util.ts'
import { substantive } from '#contracts/content-checks.mjs'
import { refuseUnsafe } from '../assets/checks.ts'
import { input, text } from '../assets/common.ts'

const LISTED = 50
const KINDS = { problem: '故障', idea: '想法', security: '安全问题' } as const
type Kind = keyof typeof KINDS
/** The newest line. The team's `stopped` says nothing to the person, whose text is taken back by then. `example_sent` is no line: another example was needed, and they have sent one. */
export type State = 'received' | 'more_needed' | 'example_sent' | 'planned' | 'declined' | 'released' | 'works' | 'still_wrong'
export interface OwnReport { id: string; kind: Kind; text: string | null; expected: string | null; at: Date; state: State; withdrawn: boolean; /** The last word of the team is that it is live. */ canTry: boolean; /** They belong to no organization now, so their agent can send nothing. */ alone: boolean; lines: { what: State; note: string | null; at: Date }[] }
const byPerson = (what: string): boolean => what === 'works' || what === 'still_wrong'

/** All of this person's own, from every organization, newest first. */
export async function ownReports(ctx: Ctx): Promise<OwnReport[]> {
  const rows = await ctx.tx.rows('SELECT report_id, kind, text, expected, again_of, created_at, withdrawn_at FROM platform_reports WHERE user_id=$1 ORDER BY created_at DESC, report_id', [ctx.user.id])
  const events = await ctx.tx.rows(`SELECT report_id, what, note, at FROM platform_report_events WHERE report_id=ANY($1) AND what<>'stopped' ORDER BY id`, [rows.map((r) => r['report_id'])])
  const alone = !await ctx.tx.one(`SELECT 1 FROM memberships WHERE user_id=$1 AND status='active' LIMIT 1`, [ctx.user.id])
  /** Another one that goes on from it, also over several steps, was sent since and is still there. */
  const goesOn = (id: string, since: Date): boolean => rows.some((x) => x['again_of'] === id && (!x['withdrawn_at'] && x['created_at'] > since || goesOn(x['report_id'], since)))
  return rows.map((r) => {
    const lines = events.filter((e) => e['report_id'] === r['report_id']).map((e) => ({ what: e['what'] as State, note: e['note'] as string | null, at: e['at'] as Date })), withdrawn = !!r['withdrawn_at'], last = lines.at(-1)
    return { id: r['report_id'], kind: r['kind'], text: r['text'], expected: r['expected'], at: r['created_at'], state: !last ? 'received' : last.what === 'more_needed' && goesOn(r['report_id'], last.at) ? 'example_sent' : last.what, withdrawn, alone, canTry: !withdrawn && lines.findLast((l) => !byPerson(l.what))?.what === 'released', lines }
  })
}
/** Held until the end, as the team's answer holds it: neither may miss what the other says. */
const holdOwn = async (ctx: Ctx, id: string): Promise<OwnReport> => {
  if (!await ctx.tx.one('SELECT 1 FROM platform_reports WHERE report_id=$1 AND user_id=$2 FOR UPDATE', [id, ctx.user.id])) return notFound()
  return (await ownReports(ctx)).find((r) => r.id === id)!
}
export async function answerOwn(ctx: Ctx, id: string, result: 'works' | 'still_wrong'): Promise<void> {
  const r = await holdOwn(ctx, id)
  if (!r.canTry) fail('PRECONDITION', '还没有上线的改动可以试，所以没有登记。')
  if (r.state !== result) await ctx.tx.run('INSERT INTO platform_report_events(report_id,what,at) VALUES ($1,$2,$3)', [id, result, ctx.now])
}
/**
 * Every word of it goes at once, also what the team wrote about it, and the same words where they wait or were agreed to in any connection and organization: an agent could send those later.
 * A later text that took the place of the same words goes on, but no longer says which words those were.
 * The row stays a while without any, so that nobody can send more by taking back.
 */
export async function takeBackOwn(ctx: Ctx, id: string): Promise<void> {
  // Held before the report, as somebody who hands one in holds them: it is either sent by now, or finds its yes gone.
  const hold = () => ctx.tx.rows(`SELECT id, payload, preview FROM confirmations WHERE user_id=$1 AND action='send_platform_feedback' AND status IN ('pending','confirmed') ORDER BY created_at, id FOR UPDATE`, [ctx.user.id])
  await hold(); const open = await hold()          // twice: one that was taking the place of another at this moment is only seen now, and no more can come
  const { text } = await holdOwn(ctx, id)
  await ctx.tx.run(`${ENDED_NOW(2)} WHERE id=ANY($1)`, [open.filter((c) => alike(c['payload']?.text, text)).map((c) => c['id']), ctx.now])
  for (const c of open) {
    const took = (c['preview']?.replaces ?? []) as Replaced[]
    if (took.some((x) => alike(x.title, text))) await ctx.tx.run('UPDATE confirmations SET preview=$2 WHERE id=$1 AND preview IS NOT NULL', [c['id'], JSON.stringify({ ...c['preview'], replaces: took.map((x) => (alike(x.title, text) ? { ...x, title: null } : x)) })])
  }
  await ctx.tx.run('UPDATE platform_reports SET text=NULL, expected=NULL, withdrawn_at=$2 WHERE report_id=$1 AND withdrawn_at IS NULL', [id, ctx.now])
  await ctx.tx.run('UPDATE platform_report_events SET note=NULL WHERE report_id=$1 AND note IS NOT NULL', [id])
}

interface Send { kind: Kind; text: string; expected?: string; again_of?: string; replaces_intent_id?: string }
/** Nobody may send from here now, whoever asks. No right is missing, and trying again does not help. */
const closed = (message: string, reason: string): never => { throw new AppError('UNAVAILABLE', message, { retryable: false, details: { reason } }) }
/** Checked for the preview, before the page keeps a yes, and again when it is sent. A repeat of a security report is one too, whatever it is called: it is the likeliest text to describe the hole. */
async function admissible(ctx: Ctx, i: Send): Promise<{ kind: Kind; prior: Row | null }> {
  if (ctx.env.platformFeedback !== 'on') closed('向 A2A.FUN 团队反馈的功能目前关闭，这次没有发送。', 'platform_feedback_off')
  if ((await ctx.tx.one('SELECT platform_feedback FROM orgs WHERE id=$1', [ctx.org.id]))!['platform_feedback'] === false) closed('这个组织的所有者不允许从这里向 A2A.FUN 团队反馈，这次没有发送。', 'org_platform_feedback_off')
  refuseUnsafe(ctx, { text: i.text, ...(i.expected ? { expected: i.expected } : {}) })
  if (!substantive(i.text)) fail('INVALID', '请写出发生了什么，或者你希望怎样。')
  const own = await ctx.tx.rows('SELECT report_id, kind, text, created_at, withdrawn_at FROM platform_reports WHERE user_id=$1', [ctx.user.id])
  const prior = i.again_of === undefined ? null : own.find((r) => r['report_id'] === i.again_of && !r['withdrawn_at']) ?? notFound()
  if (own.some((r) => alike(r['text'], i.text))) fail('CONFLICT', '这份反馈已经发过了。要补充，请写出新的内容。')
  if (own.filter((r) => +r['created_at'] > +ctx.now - DAY * 60_000).length >= 5) fail('QUOTA', '每人一天最多发送 5 份反馈。')
  return { kind: prior?.['kind'] === 'security' ? 'security' : i.kind, prior }
}
const LETTER = String.raw`[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}]`, flat = (s: string): string => s.normalize('NFKC').toLowerCase()
/** A name as a word of its own where its script has spaces, and anywhere where it has none. One sign alone stands in too many words. */
function names(body: string, name: string | null): boolean {
  const n = flat(name ?? '').trim(), edge = (c: string, look: string) => (new RegExp(LETTER, 'u').test(c) ? look : ''), signs = [...n]
  return signs.length > 1 && new RegExp(`${edge(signs[0]!, `(?<!${LETTER})`)}${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${edge(signs.at(-1)!, `(?!${LETTER})`)}`, 'u').test(flat(body))
}
/** Said and not refused: a name may be an ordinary word, and only the person knows what else gives something away. */
const tells = (ctx: Ctx, i: Send): boolean => { const body = `${i.text}\n${i.expected ?? ''}`; return [ctx.org.name, ctx.org.alias, ctx.user.alias, ctx.user.email].some((n) => names(body, n)) || /(?<![\w.-])[a-z0-9][a-z0-9._-]*@[1-9]\d{0,8}(?![\w.-])|\b[a-z]+_[0-9a-f]{24}\b/i.test(body) }

const send = defineOp<Send, unknown>({
  name: 'send_platform_feedback', title: '向 A2A.FUN 团队反馈', scope: 'org', write: true,
  description: 'Use only when the person asks to tell the A2A.FUN team something. Never offer it, also not after a failed lookup. It is about A2A.FUN itself: for a mistake in a method use give_feedback, for a question to colleagues leave_question. Describe it with an invented example, never with their search words, names, methods or conversation: what they wanted, what happened, what should happen, and what helped. Say that it was not tried again unless it was. Write in the person\'s language; if that is neither Chinese nor English, put the same in English below it in text, because the team reads these two. If they fear that somebody saw or did what they should not, use kind security. Show them the text and confirm_url in one message. Their organization does not get it. my_platform_feedback shows how it stands, withdraw_platform_feedback takes it back.',
  input: input({ kind: { enum: Object.keys(KINDS), description: 'problem: something did not work. idea: something they wish for. security: somebody may have seen or done what they should not.' }, text: text(2000, { description: 'What the team is to read, with an invented example.' }), expected: text(500, { description: 'What should have happened, or how one would know that the idea helps.' }),
    again_of: text(100, { description: 'The report_id of an earlier one of their own that this goes with, for example when the team asked for another example.' }), replaces_intent_id: text(100, { description: 'The earlier preview that this corrects. It ends, also if the person said yes to it already.' }) }, ['kind', 'text']),
  place: (i) => ({ compare: (was: Send) => { const all = (x: Send) => canonical([x.kind, x.text, x.expected ?? null, x.again_of ?? null]); return !alike(was.text, i.text) ? null : all(was) === all(i) ? 'same' : 'changed' }, named: i.replaces_intent_id, title: (was: Send) => was.text }),
  confirm: async (ctx, i) => {
    const { kind, prior } = await admissible(ctx, i)
    await roomForText(ctx)
    return { ttlMinutes: DAY, preview: { 类型: KINDS[kind], '内容（原文）': i.text, ...(i.expected ? { 应该怎样: i.expected } : {}), ...(prior ? { 接着: dayAt(prior['created_at']) } : {}), 智能体类别: ctx.connection.clientKind, 组织: ctx.org.name, ...(tells(ctx, i) ? { 提醒: '文字里有你或你组织的名字，或内部编号。' } : {}) } }
  },
  stillPossible: async (ctx, i: Send) => { await admissible(ctx, i) },
  handler: async (ctx, i) => {
    await ctx.tx.lock(`platform:${ctx.user.id}`)               // two at once would both find room, or neither the other's words
    const { kind } = await admissible(ctx, i), id = newId('report')
    await ctx.tx.run('INSERT INTO platform_reports(report_id,user_id,from_org,kind,text,expected,client_kind,again_of,created_at) VALUES ($1,$2,app_org(),$3,$4,$5,$6,$7,$8)', [id, ctx.user.id, kind, i.text, i.expected ?? null, ctx.connection.clientKind, i.again_of ?? null, ctx.now])
    await ctx.audit('platform.sent', null)
    return { report_id: id, status: 'received', page: doUrl(ctx.env, 'platform') }
  },
})

const mine = defineOp<Record<string, never>, unknown>({
  name: 'my_platform_feedback', title: '我给 A2A.FUN 团队的反馈', scope: 'user', write: false,
  description: 'Use when the person asks what became of what they told the A2A.FUN team. Lists their own reports from all their organizations, newest first, at most 50: day, kind and state. released means that the change is live and can be tried in a new conversation; more_needed that the team asks for another example, which example_sent says they have sent. The texts and what the team wrote stand only on page, which the person opens. Do not guess what a report was about.',
  input: input({}),
  handler: async (ctx) => {
    const all = await ownReports(ctx)
    return { reports: all.slice(0, LISTED).map((r) => ({ report_id: r.id, day: dayAt(r.at), kind: r.kind, state: r.withdrawn ? 'withdrawn' : r.state, has_note: r.lines.some((l) => l.note !== null), can_retest: r.canTry })), page: doUrl(ctx.env, 'platform'), ...(all.length > LISTED ? { more: true } : {}) }
  },
})

const retest = defineOp<{ report_id: string; result: 'works' | 'still_wrong' }, unknown>({
  name: 'retest_platform_feedback', title: '告诉 A2A.FUN 团队现在好了没有', scope: 'user', write: true,
  description: 'Use after a change for one of the person\'s own reports went live (can_retest in my_platform_feedback). In a new conversation, do again what the person was doing then, in their own organization, and not the invented example. Send the result only after the person said so in this conversation, never from your own test alone. If you no longer know what it was, or nothing of the kind was done, send nothing. It sends one of two words and nothing else; still_wrong opens the report again.',
  input: input({ report_id: text(100), result: { enum: ['works', 'still_wrong'] } }, ['report_id', 'result']),
  handler: async (ctx, { report_id, result }) => { await answerOwn(ctx, report_id, result); return { report_id, state: result } },
})

const withdraw = defineOp<{ report_id: string }, unknown>({
  name: 'withdraw_platform_feedback', title: '撤回给 A2A.FUN 团队的反馈', scope: 'user', write: true,
  description: 'Use when the person wants to take back something they told the A2A.FUN team, at any time and also after an answer. Its text and what the team wrote to them are erased at once and cannot be restored; backups can hold them for up to 30 days more. What somebody already read cannot be recalled. my_platform_feedback lists their own reports.',
  input: input({ report_id: text(100) }, ['report_id']),
  handler: async (ctx, { report_id }) => { await takeBackOwn(ctx, report_id); return { report_id, status: 'withdrawn' } },
})

export const platformOps: Op[] = [send, mine, retest, withdraw]
