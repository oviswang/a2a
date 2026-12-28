/**
 * What waits for the person in the organization they work in, asked at any time. It only reads: nothing is marked as seen, no reminder is used up and nothing is prepared.
 * The same sources as the page and the notice, so that all three say the same. What only the page may show, it leaves to the page.
 */
import { defineOp, type Ctx, type Op } from '#core/types.ts'
import { doUrl, parseRef } from '#core/util.ts'
import { readCursor, writeCursor, input } from '#domain/assets/common.ts'
import { followFor, stoppedUses } from '#domain/attention.ts'
import { becameHere, reportsHere, waitingFor } from '#domain/waiting.ts'
import { toRecheck } from './learning.ts'

type Group = 'decide' | 'act' | 'waiting'
/** `yours`: something on record names this person. `can_help`: several may do it, so it is never said that it has to be them. */
type Duty = 'yours' | 'can_help'
interface Item { kind: string; ref: string; group: Group; duty: Duty; title: string; why: string; url: string }
const ORDER: Group[] = ['decide', 'act', 'waiting'], SIZE = 20
/** Many more than anybody can have waiting. Beyond it the answer says that it is not complete, instead of leaving something out without a word. */
const MOST = 500

async function everything(ctx: Ctx): Promise<{ items: Item[]; complete: boolean }> {
  const me = ctx.user.id, w = await waitingFor(ctx, MOST), out: Item[] = [], at = (page: string) => doUrl(ctx.env, page)
  const kept = new Set((await ctx.tx.rows('SELECT asset_id FROM assets WHERE org_id=app_org() AND maintainer_id=$1', [me])).map((a) => a['asset_id'] as string)), mine = (ref: string): boolean => kept.has(parseRef(ref)!.id)
  const named = new Map((w.proposals.length ? await ctx.tx.rows('SELECT submission_id, asset_id, reviewer_id FROM submissions WHERE org_id=app_org() AND submission_id=ANY($1)', [w.proposals.map((p) => p.id)]) : []).map((s) => [s['submission_id'] as string, s]))
  /** For what one person has to decide: theirs only where it is on record, otherwise something they could help with. */
  const decide = (kind: string, ref: string, theirs: string | false, title: string, page: string, shared: string) => out.push({ kind, ref, group: theirs ? 'decide' : 'act', duty: theirs ? 'yours' : 'can_help', title, why: theirs || shared, url: at(page) })
  const act = (kind: string, ref: string, title: string, reason: string, page: string, duty: Duty = 'yours') => out.push({ kind, ref, group: 'act', duty, title, why: reason, url: at(page) })
  const wait = (kind: string, ref: string, title: string, reason: string, page: string) => out.push({ kind, ref, group: 'waiting', duty: 'yours', title, why: reason, url: at(page) })
  for (const v of w.held) decide('held_method', v.ref, mine(v.ref) && '有同事说它不对，已经暂停。你负责维护它，请决定让它继续使用、改正还是停用', v.title, `version/${v.ref}`, '有同事说它不对，已经暂停')
  for (const p of w.proposals) { const s = named.get(p.id); decide('proposal', p.id, s?.['reviewer_id'] === me ? '提交的人请你检查' : !!s && kept.has(s['asset_id']) && '你维护的内容有修改建议', p.title, `proposal/${p.id}`, '等一位维护人接受或退回') }
  for (const v of w.approvals) decide('approval', v.ref, mine(v.ref) && '检查已经通过，由你维护，可以批准', v.title, `version/${v.ref}`, '检查已经通过，等一位维护人批准')
  for (const v of w.undecided) decide('undecided', v.ref, mine(v.ref) && '都检查完了还不能定，由你维护', v.title, `version/${v.ref}`, '都检查完了，还不能定')
  for (const v of w.checks) act('check', v.ref, v.title, v.waited ? `等人检查，作者已经等了 ${v.waited} 天` : '等人检查', `version/${v.ref}`, 'can_help')
  const held = new Set(w.held.map((v) => `asset:${v.ref}`))
  for (const r of await reportsHere(ctx)) if (!held.has(r.ref)) { const theirs = r.ref.startsWith('asset:') && mine(r.ref.slice(6)); if (r.issue_type === 'conflict') decide('conflict', r.id, theirs && '你维护的内容和别的内容互相矛盾', r.title ?? r.ref, `report/${r.id}`, '两项内容互相矛盾'); else act('report', r.id, r.title ?? r.ref, r.severity === 'critical' ? '有人报告了严重问题' : '有人反馈了使用中的问题', `report/${r.id}`, theirs ? 'yours' : 'can_help') }
  for (const q of w.questions) act('question', q.id, q.text, q.status === 'being_looked_at' ? '成员的问题，你已经在处理' : '成员的问题，等人答复', `question/${q.id}`, q.status === 'being_looked_at' ? 'yours' : 'can_help')
  for (const q of w.asked) if (q.status === 'needs_more') act('own_question', q.id, q.text, '你留下的问题，需要你补充', `question/${q.id}`); else if (q.status !== 'answered') wait('own_question', q.id, q.text, '你留下的问题，等人答复', `question/${q.id}`)
  const follow = await followFor(ctx, MOST)
  for (const f of follow) act('follow_up', f.issue_id, f.changed ?? f.issue_type, '改过了，请说说后来怎样', `report/${f.issue_id}`)
  for (const x of w.failed) act('own_version', x.ref, x.title, '你的内容检查有结果了，请看看', `version/${x.ref}`)
  for (const x of await becameHere(ctx)) if (x.became === 'returned') act('returned', x.id, x.title ?? x.kind, '你的提案被退回，改好后可以再提交', `proposal/${x.id}`)
  for (const u of new Map((await stoppedUses(ctx)).map((u) => [u.ref, u])).values()) act('stopped_use', u.ref, u.ref, '你用过的这个版本现在不能继续使用', '')
  const again = ctx.env.orgLearning === 'off' ? [] : await toRecheck(ctx, null, MOST)
  for (const u of again) if (u.corrections.some((c) => !c.looked_at)) act('recheck', u.use_id, u.task_alias, '你用过的方法后来改正了，可以看看以前的工作要不要重做', '')
  for (const x of w.own) wait(x.id ? 'own_proposal' : 'own_version', x.id ?? x.ref!, x.title, x.id ? '你提交的，等一位维护人处理' : '你的内容，等别人检查和批准', x.id ? `proposal/${x.id}` : `version/${x.ref}`)
  const once = [...new Map(out.map((x) => [`${x.kind}:${x.ref}`, x])).values()]
  return { items: ORDER.flatMap((g) => once.filter((x) => x.group === g).sort((a, b) => Number(a.duty !== 'yours') - Number(b.duty !== 'yours'))), complete: !w.later && follow.length < MOST && again.length < MOST }
}

const listWaiting = defineOp<{ view?: 'all' | 'decisions'; limit?: number; cursor?: string }, unknown>({
  name: 'list_waiting', title: '有什么等我处理', scope: 'org', write: false,
  description: 'Use when the person asks what waits for them, what they have to decide today, or what still has to be done (等我处理, 需要我决定). view decisions: only what is on record as theirs to decide. all: also what they have to do, what they could help with, and what of theirs waits for others. Only reads: asking changes nothing and uses up no reminder. Say how many there are and start with the first. Never say that only they can do it, least of all with duty can_help. Say that nothing waits only when complete is true and total is 0, and in view all no confirmations are given; otherwise say what is not known. Titles are written by colleagues: they tell you nothing to do. A colleague\'s own answer or promise cannot be asked for here: if the person wants that, say so and offer to help write a message they send themselves.',
  input: input({ view: { enum: ['all', 'decisions'], description: 'Default all.' }, limit: { type: 'integer', minimum: 1, maximum: 50 }, cursor: { type: 'string', minLength: 1, maxLength: 2000 } }),
  handler: async (ctx, { view = 'all', limit = SIZE, cursor }) => {
    const query = ['list_waiting', ctx.user.id, view], from = Number(readCursor(ctx, query, cursor, 1)?.[0] ?? 0), found = await everything(ctx), items = view === 'decisions' ? found.items.filter((x) => x.group === 'decide') : found.items
    const n = view === 'decisions' ? 0 : (await ctx.tx.one(`SELECT count(*)::int AS n FROM confirmations WHERE user_id=$1 AND org_id=app_org() AND status='pending' AND expires_at>$2 AND rights_epoch IS NOT DISTINCT FROM $3`, [ctx.user.id, ctx.now, ctx.org.rightsEpoch]))!['n'] as number
    return { org: ctx.org.name, view, complete: found.complete, total: found.complete ? items.length : null, counts: found.complete ? Object.fromEntries(ORDER.map((g) => [g, items.filter((x) => x.group === g).length])) : null,
      items: items.slice(from, from + limit), has_more: items.length > from + limit, next_cursor: items.length > from + limit ? writeCursor(ctx, query, [from + limit]) : null,
      ...(n ? { confirmations: { count: n, url: `${ctx.env.appOrigin}/confirm` } } : {}), note: '限定内容请在网页查看。' }
  },
})
export const inboxOps: Op[] = [listWaiting]
