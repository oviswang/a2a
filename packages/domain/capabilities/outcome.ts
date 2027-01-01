/** What the author of a version is told of its check, wherever they ask: on the pages, in the notice and through their agent. When that is, author.ts says. */
import type { Ctx } from '#core/types.ts'
import { doUrl, formatRef } from '#core/util.ts'
import type { Node } from '#domain/access.ts'
import { askedAbout, REMIND_AFTER_DAYS, TELL_AFTER_DAYS } from './author.ts'
import { nodeRef } from './graph.ts'
import { verdicts, type Verdict } from './state.ts'

export const TOLD = ['being_checked', 'not_checked', 'nobody_can_check', 'passed', 'failed', 'disputed', 'more_needed', 'replaced'] as const
/** `left`: how many have not checked it yet, only once their results so far are told; before that even the number would say that somebody has. `next`: what the author can do, null for nothing. */
export interface Told { status: (typeof TOLD)[number]; days: number; left: number | null; text: string; next: string | null }

const WHEN = ['等每一位要检查的人都检查完，才告诉你结果和理由。', `满 ${TELL_AFTER_DAYS} 天还没有都检查完的话，会先告诉你当时已有的结果。`].join('')
const CAME: Record<Exclude<Verdict, 'none'>, { status: Told['status']; text: string; soFar: string }> = {
  passed: { status: 'passed', text: '检查通过了。', soFar: '到现在为止：检查通过了。' }, failed: { status: 'failed', text: '没有通过检查。', soFar: '到现在为止：没有通过检查。' },
  disputed: { status: 'disputed', text: '检查的人意见不一致。', soFar: '到现在为止：检查的人意见不一致。' }, more: { status: 'more_needed', text: '现有的检查还不够批准。', soFar: '到现在为止：现有的检查还不够批准。' },
}
/** Of these versions, all written by the caller, the ones that wait for a check or have been checked and are not approved, by nodeRef. */
export async function toldAuthor(ctx: Ctx, own: Node[]): Promise<Map<string, Told>> {
  const asked = await askedAbout(ctx, own), ready = own.filter((n) => { const a = asked.get(nodeRef(n)); return a && (!a.left.length || a.days >= TELL_AFTER_DAYS) }), came = await verdicts(ctx.tx, ready), out = new Map<string, Told>()
  for (const n of own) {
    const a = asked.get(nodeRef(n)); if (!a) continue
    const ref = formatRef(n.id, n.revision), verdict = came.get(nodeRef(n)), { days } = a, page = doUrl(ctx.env, `version/${ref}`), remind = `想提醒维护人，可以自己把这个地址发给对方，那样对方会知道是你提交的：${page}`
    const say = (status: Told['status'], text: string, next: string | null = null, left: number | null = null) => out.set(nodeRef(n), { status, days, left, text, next })
    if (!verdict) { say('being_checked', (days >= REMIND_AFTER_DAYS ? `正在检查，已经 ${days} 天。` : '正在检查。') + WHEN); continue }
    const early = a.left.length
    if (verdict === 'none') {
      if (a.replaced) say('replaced', '已经有更新的版本批准了，这个版本不再需要检查。')
      else if (early) say('not_checked', `已经 ${days} 天了，还没有人检查过它。`, remind, early)
      else say('nobody_can_check', '现在没有人可以检查它。检查的人不能参与制作，也要看得到全部内容。', '请组织的所有者邀请一位维护人，或把一位成员设为维护人。')
      continue
    }
    const { status, text, soFar } = CAME[verdict], next: Record<typeof verdict, string | null> = {
      passed: early ? null : '接下来由维护人决定是否批准，你不用做什么。',
      failed: `请按理由修改，再提一个新版本。可以对你的智能体说：“按检查的理由修改 ${ref}，提一个新版本”。`,
      disputed: '要由另一位没有参与制作、也没有检查过的人来裁定，由维护人安排。', more: '还要再检查一次，由维护人安排。' + remind,
    }
    if (a.replaced) say('replaced', '已经有更新的版本批准了，这个版本不再需要检查。' + text)
    else say(status, early ? [`已经 ${days} 天了，还有 ${early} 人没有检查。`, soFar, '请先不要告诉还没有检查的人，免得影响他们的判断。'].join('') : text, next[verdict], early || null)
  }
  return out
}

/** What independent people said of a version, for whoever wrote it. `reasons` is null where the reviewer was not told that the author would read them. */
export interface Said { verdict: string; reasons: string | null }
/** Of these versions, by `id@revision`, oldest first and never by whom. Whether the author may read it yet is asked before. */
export async function saidTo(ctx: Ctx, refs: string[]): Promise<Map<string, Said[]>> {
  const out = new Map<string, Said[]>()
  for (const r of !refs.length ? [] : await ctx.tx.rows(`SELECT target_id||'@'||target_rev AS ref, verdict, CASE WHEN shown_to_author THEN reasons END AS reasons FROM reviews
      WHERE org_id=app_org() AND target_type='asset' AND target_id||'@'||target_rev=ANY($1) AND independent AND reviewer_kind='human' ORDER BY created_at, review_id`, [refs])) out.set(r['ref'], [...out.get(r['ref']) ?? [], { verdict: r['verdict'], reasons: r['reasons'] }])
  return out
}

/** Of these, what the author has yet to hear of in a notice: that there is something to read, or that it did not go through. Each once, kept with their reading of it in the ledger. */
export async function unheard(ctx: Ctx, told: { ref: string; told: Told }[]): Promise<{ ref: string; word: Heard }[]> {
  const news = told.flatMap(({ ref, told: x }) => { const word: Heard | null = x.status === 'replaced' || x.status === 'nobody_can_check' ? null : x.left ? 'early' : x.status === 'failed' ? 'failed' : ['disputed', 'more_needed'].includes(x.status) ? 'again' : null; return word ? [{ ref, word }] : [] })
  if (!news.length) return []
  return notSaid(ctx, news)
}
/** Of these, what no notice has told this person yet. */
export async function notSaid<T extends { ref: string; word: string }>(ctx: Ctx, news: T[], named = false): Promise<T[]> {
  if (!news.length) return []
  const said = new Set((await ctx.tx.rows(`SELECT object_ref, detail->>'check' AS word FROM audit_log WHERE org_id=app_org() AND actor=$1 AND action='asset.read' AND object_ref=ANY($2) AND detail->>'check' IS NOT NULL AND (NOT $3 OR detail->>'named'='true')`, [ctx.user.id, news.map((x) => x.ref), named])).map((r) => `${r['object_ref']} ${r['word']}`))
  return news.filter((x) => !said.has(`${x.ref} ${x.word}`))
}
export type Heard = 'early' | 'failed' | 'again'
/** `named`: with its name and all there is to say, so that the recurring look does not say it again. */
export const noteHeard = async (ctx: Ctx, news: { ref: string; word: string; named?: boolean }[]): Promise<void> => { for (const { ref, word, named } of news) await ctx.audit('asset.read', ref, { check: word, ...(named ? { named } : {}) }) }
