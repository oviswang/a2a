/**
 * Where a person confirms what an agent of theirs prepared: one page for each, and one that has all of them. This file and web.ts are the only code outside core/
 * that may import core/trusted.ts. Both pages decide and carry out in the same way, see `agree`: the yes to one says nothing about another.
 */
import express, { type Request, type Response } from 'express'
import type { Row } from '#core/db.ts'
import type { Env } from '#core/types.ts'
import { keeperSheet } from '#domain/assets/share.ts'
import { AppError, fail } from '#core/errors.ts'
import { execute, MOST_TEXTS, OWN_TEXTS, OWNERS_ONLY, pageKey, TICKED, type Lapsed } from '#core/execute.ts'
import { goesOn, refuseWhenStopped, STOPPED, writesStopped } from '#core/stop.ts'
import { decideConfirmation, endConfirmation, handedIn, RIGHTS_CHANGED, viewConfirmation, viewOpen, worksAlready, type Confirmation, type Decision } from '#core/trusted.ts'
import { stillPossible, viewClosing } from '#domain/act.ts'
import { CHAT, viewConnections } from '#domain/connect.ts'
import { EFFECTS } from '#domain/effects.ts'
import { EARLY, NOBODY, UNFINISHED } from '#domain/assets/share.ts'
import type { AlsoSaid } from '#domain/assets/first-use.ts'
import { getOp } from '#domain/registry.ts'
import type { Replaced } from '#core/place.ts'
import { beijing, brief, isPrepared, PREPARED_STEP, SEND_REPLY } from '#core/util.ts'
import { AUDIENCES, type Audience } from '#contracts/kinds.ts'
import { nameless } from '../agents.ts'
import { telling } from '../answers.ts'
import { askYourself, closingNote, day, describe, firstMethod, forPage, Html, html, inParts, linked, onClock, pick, strong, theirs, when } from '../html.ts'
import { inLang, tagOf } from '../language.ts'
import type { WebSession } from '../login.ts'
import { toAppError } from '../respond.ts'
import { e, many, z, type Tag } from '../texts.ts'
import { problemOf, saying, TITLES, type Lang } from '../words.ts'
import type { PageKit } from './act.ts'
import { apart, inARow, oneAfterAnother } from './row.ts'
import { changes, whole as allOf } from './tables.ts'

type Pair = Record<Lang, string>
/** `head`: the few words that stand above everything else when this is all that a page says. `then`: what is left to say below them. Without them all of it is the heading. */
type Outcome = Pair & { head?: Pair; then?: Pair }
const GO_ON = { zh: '请回到你的智能体继续。', en: 'Go back to your agent to continue.' }, NOTHING_DONE = { zh: '没有执行', en: 'Not done' }
const STATUS_TEXT: Record<string, Outcome> = {
  confirmed: { zh: '已确认。请回到你的智能体继续。', en: 'Confirmed. Go back to your agent to continue.', head: { zh: '已确认', en: 'Confirmed' }, then: GO_ON }, approved: { zh: '已同意。请回到你的智能体继续。', en: 'Agreed. Go back to your agent to continue.', head: { zh: '已同意', en: 'Agreed' }, then: GO_ON },
  consumed: { zh: '这次确认已经使用过。', en: 'This confirmation was already used.' }, redeemed: { zh: '这次绑定已经使用过。', en: 'This session binding was already used.' },
  denied: { zh: '已拒绝，没有执行任何操作。', en: 'Refused. Nothing was done.' }, cancelled: ended({ zh: '这次操作已过期或已取消，没有执行任何操作，内容已清除。需要的话，请让你的智能体重新准备。', en: 'This action has expired or was cancelled. Nothing was done and its content was erased. If you still want it, ask your agent to prepare it again.' }),
}
/** What did not happen, with the reason below. */
function ended(says: Pair): Outcome { return { ...says, head: NOTHING_DONE, then: says } }
/** What a page says that has carried something out itself, for every operation that a connection fixed to one organization can ask to have confirmed. `then`: what still has to happen. */
const DONE: Record<string, { head: Pair; then?: Pair }> = {
  commit_share: { head: { zh: '已提交给组织。', en: 'Submitted to the organization for review.' }, then: { zh: '检查并批准以后，其他成员才能使用。', en: 'Other members can use it once it has been checked and approved.' } }, leave_question: { head: { zh: '问题已留给组织。', en: 'The organization has your question.' } }, ask_colleague: { head: { zh: '已发给对方。', en: 'It was sent.' }, then: { zh: '对方答复以后，你的智能体会告诉你。', en: 'Your agent tells you once they answer.' } }, send_platform_feedback: { head: { zh: '已发给 A2A.FUN 团队。', en: 'The A2A.FUN team has it.' } },
  prepare_step: { head: { zh: '已经处理好了。', en: 'It is settled.' } },
  prepare_approval: { head: { zh: '已经处理好了。', en: 'It is settled.' } }, keep_document: { head: { zh: '已经处理好了。', en: 'It is settled.' } },
  leave_org: { head: { zh: '你已退出这个组织。', en: 'You have left this organization.' } }, accept_invite: { head: { zh: '你已加入这个组织。', en: 'You have joined this organization.' } }, create_org: { head: { zh: '组织已创建。', en: 'The organization has been created.' } },
}
/** One of the texts of this page in the language of the reader. */
const inTag = (x: Pair, tag: Tag): string => pick(tag, x.zh, x.en)
/** A whole sentence as a heading, which ends without a full stop. */
export const headline = (x: string | Html): Html => new Html(html`${x}`.text.replace(/[.。।۔]$/u, ''))
/** A method that works before anybody approved it. */
const IN_USE = { head: { zh: '已经留下，同事现在就能用。', en: 'It is kept, and colleagues can use it now.' }, then: { zh: '它标为“新方法”。两位同事用过并且说有效，就变成“已验证”。想撤回，随时可以。', en: 'It is marked as new. Once two colleagues used it and said that it worked, it is proven. You can take it back at any time.' } }
/** A correction that colleagues are shown while it waits. */
const SHOWN_EARLY = { head: DONE['commit_share']!.head, then: { zh: '负责人确认以前，同事会同时看到原来的和你的改法，标着还没确认。', en: 'Until whoever looks after it confirms it, colleagues see the old one and your correction side by side, marked as not confirmed yet.' } }
/** A fact, a price or a rule that whoever looks after it put in force alone. */
const IN_FORCE = { head: { zh: '已经生效。', en: 'It is in force.' }, then: { zh: '同事会看到：由负责人本人确认，没有第二个人检查过。想停用，或者用回上一个版本，对你的智能体说一声就行。', en: 'Colleagues see that whoever looks after it confirmed it and that no second person checked it. To stop it or go back to the version before, just tell your agent.' } }
/** The same for one that holds only from a later day. */
const CONFIRMED_LATER = { head: { zh: '已经确认，到写明的那天生效。', en: 'It is confirmed and will be in force from the day it names.' }, then: IN_FORCE.then }
/** A whole table or long text, kept or changed. What colleagues can do with it was said above the button. */
const KEPT = { kept: { head: IN_USE.head }, changed: { head: { zh: '已经改好。', en: 'It is changed.' } } }
const inUse = (out?: Row): boolean => out?.['status'] === 'in_use' && !out['confirmed_by']
const nowIn = (out?: Row): { head: Pair; then?: Pair } | null => (inUse(out) ? IN_USE : out?.['status'] === 'kept' || out?.['status'] === 'changed' ? KEPT[out['status'] as keyof typeof KEPT] : out?.['confirmed_by'] ? out['starts'] ? CONFIRMED_LATER : IN_FORCE : String(out?.['next'] ?? '').startsWith(EARLY) ? SHOWN_EARLY : null)
const doneHead = (action: string, lang: Tag, out?: Row): string => nowIn(out) ? inTag(nowIn(out)!.head, lang) : inTag(DONE[action]?.head ?? { zh: '已经执行。', en: 'It has been carried out.' }, lang)
const done = (action: string, lang: Tag, out?: Row): Html => { const then = (nowIn(out) ?? DONE[action])?.then; return oneAfterAnother([doneHead(action, lang, out), then && inTag(then, lang)], lang) }
/** The end of a page with nothing left to do on it. */
export const nothingMore = (lang: Tag): Html => html`<p>${pick(lang, '不用再做别的，可以关闭这个页面。', 'Nothing more to do. You can close this page.')}</p>`
/** A page that says only how something ended. `over`: they wanted no more than this, so nothing is left for them. */
export const ending = (x: Outcome, lang: Tag): { title: Html; says: Html | false; over: boolean } => ({ title: headline(inTag(x.head ?? x, lang)), says: !!x.then && html`<p>${inTag(x.then, lang)}</p>`, over: !x.then })
const TOO_LATE = ended({ zh: '你同意过，但没有在有效期内使用，现在已过期，没有执行任何操作。请回到你的智能体重新发起。', en: 'You agreed, but it was not used in time. It has now expired and nothing was done. Go back to your agent and start again.' })
const NOT_DONE = ended({ zh: '没有执行：这个请求已过期或已被拒绝。请回到你的智能体重新发起。', en: 'Not done: this request has expired or was refused. Go back to your agent and start again.' })
const CHANGED = ended({ zh: '没有执行：你的权限变了，或者智能体重新连接了，所以这一份不能再确认，内容已清除。需要的话，请让你的智能体重新准备。', en: 'Nothing was done: your permissions changed, or your agent connected again, so this can no longer be confirmed. Its content was erased. If you still want it, ask your agent to prepare it again.' })
const REPLACED = ended({ zh: '没有执行：这一份已经取消，或者已由更新的一份代替。', en: 'Not done: this one was cancelled, or a newer one has taken its place.' })
const NEWER = ended({ zh: '这一份已由更新的一份代替，没有提交。', en: 'A newer one has taken the place of this one, and this one was not handed in.' })
const OVER = ended({ zh: '这一份已经取消，或者已由更新的一份代替，没有执行任何操作，内容已清除。需要的话，请让你的智能体重新准备。', en: 'This one was cancelled, or a newer one has taken its place. Nothing was done and its content was erased. If you still want it, ask your agent to prepare it again.' })
const ERASED = { zh: '已清除。需要的话，请让你的智能体重新准备。', en: 'Erased. If you still want it, ask your agent to prepare it again.', head: { zh: '已清除', en: 'Erased' }, then: { zh: '需要的话，请让你的智能体重新准备。', en: 'If you still want it, ask your agent to prepare it again.' } }
/** After the other button of a request to a colleague, which refuses nobody. */
const NOT_SENT = { zh: '没有发出，内容已清除。', en: 'It was not sent, and its content is erased.' }
const TAKEN_BACK = { zh: '已收回同意，没有提交，内容已清除。', en: 'You took back your yes. It was not handed in, and its content is erased.' }
/** What an answer that was already given means now. An approval nobody used in time can no longer run. */
export const answered = (status: string, expiresAt: Date, now: Date, how?: Confirmation['ended']): Outcome => (['confirmed', 'approved'].includes(status) && expiresAt <= now || how === 'agreed' ? TOO_LATE : how === 'changed' ? CHANGED : STATUS_TEXT[status]!)
/** Someone who agreed too late must not read that they refused. */
export const outcome = (status: string, wanted: Decision, how?: Confirmation['ended']): Outcome => (wanted === 'approve' && status === 'cancelled' && how === 'taken' ? REPLACED : wanted === 'approve' && status === 'cancelled' && how === 'changed' ? CHANGED : wanted === 'approve' && ['denied', 'cancelled'].includes(status) ? NOT_DONE : STATUS_TEXT[status]!)

const operationOf = (c: Confirmation): string => (c.action === 'commit_share' ? '提交提案' : getOp(c.action === PREPARED_STEP || c.action === SEND_REPLY ? String(c.preview?.['step'] ?? c.action) : c.action)?.title ?? c.action)
const operation = (res: Response, c: Confirmation): string => { const o = operationOf(c); return inLang(res)(o, TITLES[o] ?? o) }
const isText = (c: Confirmation): boolean => OWN_TEXTS.includes(c.action)
/** The one text that goes to the team of A2A.FUN. The organization it was written in never reads it, so no page may name that as where it goes. */
const isReport = (c: { action: string }): boolean => c.action === 'send_platform_feedback'
/** Of whom a line about it speaks. */
const goesTo = (res: Response, c: { action: string }, org: string | null | undefined): string | null | undefined => (isReport(c) ? inLang(res)('给 A2A.FUN 团队的反馈', 'Feedback for the A2A.FUN team') : org)
const seeOrTakeBack = (res: Response): string => inLang(res)('看进展或撤回', 'See how it goes, or take it back')
/** Where the person sees what became of it. Without the answer of the operation, on a page that is opened again, that is where all of theirs stand. */
const becomes = (res: Response, action: string, out?: Row): Html | false => {
  const to = action === 'send_platform_feedback' ? '/do/platform' : action === 'commit_share' ? out?.['submission_id'] ? `/do/proposal/${out['submission_id']}` : '/do' : action === 'leave_question' ? out?.['question_id'] ? `/do/question/${out['question_id']}` : '/do' : action === 'ask_colleague' ? out?.['request_id'] ? `/do/request/${out['request_id']}` : '/do' : undefined
  return !!to && html`<a href="${to}">${action === 'commit_share' ? inLang(res)('看进展', 'See how it goes') : seeOrTakeBack(res)}</a>`
}
/** What the person calls it: their title, or how their question begins. Null once it is erased, or where it is no text of theirs. */
const nameOf = (c: Confirmation): string | null => {
  if (c.action === 'keep_document') return c.preview?.['标题'] as string | undefined ?? null
  const s = isText(c) && (c.action === 'commit_share' ? c.preview?.['title'] : c.preview?.[isReport(c) ? '内容（原文）' : '问题（原文）'])
  return typeof s !== 'string' || !s ? null : c.action === 'commit_share' ? s : brief(s)
}
const quoted = (res: Response, name: string | Html): Html => inLang(res)(z`“${name}”`, e`“${name}”`)
/** The earlier texts whose place this one has. */
const replaces = (c: Confirmation): Replaced[] => (isText(c) ? c.preview?.['replaces'] as Replaced[] | undefined : undefined) ?? []
/** Said above the text itself: whoever said yes to the one before must not think that this counts for the new one, or that the old one was sent. */
const instead = (res: Response, c: Confirmation): Html | false => {
  const all = replaces(c), t = inLang(res), yes = all.some((x) => x.agreed)
  const names = all.filter((x) => x.title !== null).map((x) => { const name = brief(x.title!); return x.agreed ? t(z`“${name}”（你确认过）`, e`“${name}” (you had said yes to it)`) : quoted(res, name) }), which = inARow(names, tagOf(res))
  return !!all.length && html`<p class="note"><strong>${names.length ? t(z`这一份代替前一份：${which}。`, e`This takes the place of an earlier one: ${which}.`) : t('这一份代替前一份。', 'This takes the place of an earlier one.')}</strong> ${yes ? t('前一份没有提交，已经清除，那次确认不再有效。', 'The earlier one was not handed in and is erased, and that yes no longer counts.') : t('前一份没有提交，已经清除。', 'The earlier one was not handed in and is erased.')}</p>`
}
/** In the order in which each kind first came. */
const grouped = <T>(all: T[], by: (x: T) => string): [string, T[]][] => { const m = new Map<string, T[]>(); for (const x of all) m.set(by(x), [...(m.get(by(x)) ?? []), x]); return [...m] }
/** Who can see a text of the person's own, and whether it may leave the organization, in the words that stand beside every button for it. */
const reach = (res: Response, c: Confirmation): Html => {
  const t = inLang(res), tag = tagOf(res), p = c.preview ?? {}, share = c.action === 'commit_share', whom = share ? AUDIENCES[p['audience'] as Audience] ?? '' : String(p['谁能看到'] ?? ''), who = t(whom, saying(whom)), readers = p['readers']
  const names = share && Array.isArray(readers) && inARow(readers as string[], tag)
  return apart([names ? t(z`谁能看到：${who}：${names}`, e`Who can see it: ${who}: ${names}`) : t(z`谁能看到：${who}`, e`Who can see it: ${who}`), !share ? t('不随组织导出', 'never part of an export') : p['export_allowed'] ? t('允许导出', 'export allowed') : t('不允许导出', 'no export')], tag)
}
const line = (res: Response, c: Confirmation): Html => { const org = strong(c.org ?? '', tagOf(res)); return html`<p class="note">${apart([inLang(res)(z`送到：${org}`, e`Goes to: ${org}`), reach(res, c)], tagOf(res))}</p>` }

/** For /do. `now`: how many wait for this person's yes, and where. `later`: what they agreed to and an agent has yet to hand in, what can no longer be confirmed, and what was never handed in. Null if there is none of it. */
export async function waitsCard(env: Env, res: Response, me: WebSession): Promise<{ now?: { href: string; title: Html; note: Html }; later: Html | false } | null> {
  const { open, over, kept, gone: ended } = await viewOpen(env, me.userId), t = inLang(res), n = open.length, k = kept.length, m = over.length, last = ended.length
  const names = (all: Confirmation[]): Html => html`${all.slice(0, 3).map((c): string | Html => nameOf(c) ?? operation(res, c)).reduce((some, one) => t(z`${some}；${one}`, e`${some}; ${one}`))}${all.length > 3 && '…'}`
  const card = (title: string | Html, note: string | Html): Html => html`<a class="go" href="/confirm"><strong>${title}</strong><small>${note}</small></a>`, quiet = (title: string | Html, note: string | Html): Html => html`<p class="quiet"><a href="/confirm">${title}</a><br>${note}</p>`
  const gone = !!m && t(z`${m} 项不能再确认，打开后可以清除`, many(m, e`1 can no longer be confirmed. Open it to erase it`, e`${m} can no longer be confirmed. Open it to erase them`))
  if (!n && !gone && !k && !last) return null
  return { ...(n ? { now: { href: '/confirm', title: t(z`${n} 项等你确认`, many(n, e`1 waits for your yes`, e`${n} wait for your yes`)) as Html, note: apart([names(open), gone], tagOf(res)) } } : {}), later: (!n && !!gone || !!k || !!last) && html`${!n && gone && card(t('等你确认', 'Waiting for your yes'), gone)}
    ${!!k && card(t(z`${k} 项你已同意，等智能体提交`, many(k, e`1 you agreed to, for your agent to hand in`, e`${k} you agreed to, for your agent to hand in`)), names(kept))}
    ${!!last && quiet(t(z`${last} 份内容没有提交，已经清除`, many(last, e`1 text was not handed in and is erased`, e`${last} texts were not handed in and are erased`)), t('打开看看原因', 'open it to see why'))}` }
}

/** The reason of a colleague that nobody has looked at yet, see startUse(): with what can be done about it, and where. */
export const alsoSaid = (res: Response, out?: Row): Html | false => { const t = inLang(res), x = out?.['also_said'] as AlsoSaid | undefined
  return !!x && html`<div class="note"><p>${t('还有一位同事交来过同样的改法，并写了旧的哪里不对：', 'A colleague had handed in the same correction and wrote what is wrong with the old one:')}</p><p>${theirs(x.why, tagOf(res))}</p>${!out!['starts'] && html`<p>${t('确实不对，就停用旧的版本，用过它的同事才会知道。', 'If it is wrong, stop the old version. Only then do colleagues who used it hear of it.')} <a href="/do/version/${x.ref}">${t('打开旧的版本', 'Open the old version')}</a></p>`}</div>` }
/** What a yes in the conversation is enough for and what it is not, in the same words wherever somebody can agree to it. */
export const chatCovers = (res: Response, /** env.keepDocuments */ documents?: boolean): Html => { const t = inLang(res); return html`${t('留下方法、向同事提问、答复同事、更新你负责的价格和规定，都先给你看内容，你说“好”才生效，说错了可以改回去。', 'Keeping methods, asking or answering colleagues, updating prices and rules you look after: you see it first, your yes decides, and mistakes can be put right.')}${documents && html`<br>${t('大家共用的表格和长文，你说留就留下，说清楚要改什么就马上替大家改好，写上你的名字，能退回去。', 'Tables and long texts for everybody are kept when you say so. Say clearly what to change, and it is changed for everybody at once, under your name, and can be taken back.')}`}<br>${documents ? t('合同、邀请成员、权限、导出和彻底删除，仍然在网页上确认。', 'Contracts, invitations, rights, exports and erasing for good stay on a page.') : t('合同、邀请成员、权限、导出和删除，仍然在网页上确认。', 'Contracts, invitations, rights, exports and deletion stay on a page.')}` }
/** The same with the button, for a connection that lacks any part of it. False where nothing is left to agree to. */
export async function chatOffer(env: Env, res: Response, me: WebSession, csrf: Html, connection: string): Promise<Html | false> {
  const t = inLang(res), c = (await viewConnections(env, me.userId)).connections.find((x) => x['id'] === connection)
  return !!c?.['ready'] && !CHAT.every((k) => c[k]) && html`<h2>${t('以后小事在对话里说“好”就行？', 'Say yes in the conversation next time?')}</h2><p>${chatCovers(res, env.keepDocuments)}</p><p>${t('随时可以在“我的连接”关闭。', 'You can switch this off at any time under “My connections”.')}</p><form method="post" action="/connections">${csrf}<input type="hidden" name="back" value="confirm"><input type="hidden" name="connection" value="${connection}"><div class="actions"><button name="change" value="agree_on">${t('以后在对话里确认', 'Confirm in the chat')}</button></div></form><p class="muted">${t('不需要的话，关闭这个页面就可以。', 'If you do not want that, just close this page.')}</p>`
}

export function confirmPages(env: Env, { send, field, signedIn, posted, csrf, client, decision, decide }: PageKit): express.Router {
  const r = express.Router(), now = () => env.now()

  // Narrowing a license or pausing something runs without being asked about, so what waits here for an approval would open something.
  const ONLY_TO_OPEN = new Set(['manage_license', 'set_org_controls'])
  /** Whether the operator's stop holds back what this confirmation is for. An operation we do not know waits as well. */
  const heldBack = (action: string): boolean => { const op = getOp(action); return !op || !goesOn(op) || ONLY_TO_OPEN.has(action) }

  // ── A yes, wherever it is given ───────────────────────────────────────────────────────────
  /** `done`: carried out here, `out` with the operation's own answer if just now. `kept`: for the agent to carry out. `over`: answered or ended before. `blocked`: not agreed to, because it could not be carried out any more. `failed`: agreed to and not done. `waits`: not agreed to, because nothing new is taken there for now; the text stays as it is. */
  type Result = { how: 'done'; out?: Row } | { how: 'kept' } | { how: 'over'; status: string } | { how: 'blocked' | 'failed' | 'waits'; why: AppError }
  /** Whether the same yes may still work a little later. */
  const passing = (why: AppError): boolean => why.retryable || why.code === 'INTERNAL'
  async function agree(me: WebSession, c: Confirmation, digest: string, back?: boolean): Promise<Result> {
    const { id, action } = c, live = c.status === 'pending' && c.expiresAt > now()
    if (heldBack(action)) await env.db.tx({}, refuseWhenStopped)
    // Otherwise somebody would read "confirmed" and nothing would come of it. Where the page carries it out itself, that says at once whether it can, but a pause must not cost them the text.
    if (live && !c.stale && !c.paused && isText(c) && c.place) {
      const why = await stillPossible(env, me.userId, c.place, action, id).then(() => null, toAppError)
      if (why && (why.details as Row | undefined)?.['reason'] === 'org_writes_paused') return { how: 'waits', why }
      if (why && !c.atOnce) { if (passing(why)) throw why; return { how: 'blocked', why } }
    }
    const said = await decideConfirmation(env, me.userId, id, 'approve', digest, back).catch((e: unknown) => { const why = toAppError(e); if ([RIGHTS_CHANGED, OWNERS_ONLY].includes(why.message)) return why; throw e })
    if (said instanceof AppError) return { how: 'blocked', why: said }
    const { status } = said
    if (!c.atOnce || !['confirmed', 'consumed'].includes(status)) return status === 'confirmed' ? { how: 'kept' } : { how: 'over', status }
    if (status === 'consumed') return { how: 'done' }
    // Under what holds at this moment. The same key for every press: a second one waits for the first and gets its answer.
    const share = action === 'commit_share', out = await execute(env, { userId: me.userId, connectionId: c.connection }, getOp(action)!, share ? { intent_id: id } : {}, { idempotencyKey: pageKey(id), ...(share ? {} : { intentId: id }) }).catch(toAppError)
    if (!(out instanceof AppError)) return { how: 'done', out: out.data }
    return !passing(out) && await endConfirmation(env, me.userId, id) === 'consumed' ? { how: 'done' } : { how: 'failed', why: out }
  }
  /** What the receipt adds for a share that waits for something, in the words of the person's own page. */
  const adds = (out?: Row): { text: string; /** It is about this one text. Otherwise it is the same for all of the organization. */ own: boolean; routine: boolean } | null => {
    const text = inUse(out) ? undefined : (out?.['next'] ?? out?.['notice']) as string | undefined
    return text ? { text, own: text === UNFINISHED || text === NOBODY, routine: text !== UNFINISHED && text !== NOBODY && !!out?.['next'] } : null
  }
  const added = (res: Response, text: string): Html => {
    // This one speaks of the person to an agent. Here they read it themselves.
    const t = inLang(res), [, chosen, to] = /^现在等(指定的检查人或)?维护人决定是否接受。它会列在对方的“等你处理的事”里.*：(https?:\/\/\S+)$/.exec(text) ?? [], at = to && html`<a href="${to}">${to}</a>`
    if (!at) return html`<p>${linked(told(res, text))}</p>`
    return html`<p>${chosen ? t(z`现在等指定的检查人或维护人决定是否接受。它会列在对方的“等你处理的事”里，不用另外通知。想提醒对方，也可以自己发这个地址，那样对方会知道这份内容是你提交的：${at}`, e`Now the chosen reviewer or a maintainer has to decide whether to accept it. It is on their list “Waiting for you”, so nobody has to tell them. To remind them, you can send them this address yourself. They will then know that you submitted this content: ${at}`)
      : t(z`现在等维护人决定是否接受。它会列在对方的“等你处理的事”里，不用另外通知。想提醒对方，也可以自己发这个地址，那样对方会知道这份内容是你提交的：${at}`, e`Now a maintainer has to decide whether to accept it. It is on their list “Waiting for you”, so nobody has to tell them. To remind them, you can send them this address yourself. They will then know that you submitted this content: ${at}`)}</p>`
  }
  const told = (res: Response, text: string): Html => html`${inLang(res)(text, telling(text) ?? text)}`
  const refusal = (res: Response, why: AppError): Html => inLang(res)(why.message, problemOf(why.code, why.message))
  const nothingDone = (res: Response, why: AppError): Html => { const says = refusal(res, why); return inLang(res)(z`没有执行：${says}`, e`Nothing was done: ${says}`) }

  // ── All of them ───────────────────────────────────────────────────────────────────────────
  const more = (res: Response, n: number): Html => inLang(res)(z`还有 ${n} 项等你确认。`, many(n, e`1 more waits for your yes.`, e`${n} more wait for your yes.`))
  /**
   * What they said yes to for the same organization and no agent has handed in yet. If one of these is an earlier form of the text at hand, and the agent did not say so,
   * nobody else can tell them that it still goes out.
   */
  const agreedBefore = (res: Response, all: Confirmation[]): Html => {
    const t = inLang(res), one = all.length === 1, some = html`${inARow(all.slice(0, 5).map((c) => quoted(res, brief(nameOf(c) ?? operation(res, c)))), tagOf(res))}${all.length > 5 && '…'}`, names = html`<strong>${t(z`${some}。`, e`${some}.`)}</strong>`
    return html`<p class="note">${t(z`你同意过、还没有提交的：${names}`, one ? e`You said yes to this, and it is not handed in yet: ${names}` : e`You said yes to these, and they are not handed in yet: ${names}`)} ${one ? t('它会按你同意过的样子提交。如果这一份是它的修改，请先收回对它的同意。', 'It goes out as you agreed to it. If this one changes it, take back your yes to it first.')
      : t('它们会按你同意过的样子提交。如果这一份是其中一份的修改，请先收回对那一份的同意。', 'They go out as you agreed to them. If this one changes one of them, take back your yes to that one first.')} <a href="${one ? `/confirm/${all[0]!.id}` : '/confirm'}">${t('去收回', 'Take it back')}</a></p>`
  }
  /**
   * For every page that is about one of them: how many others wait, the way on to the next of them, and in `left` which texts were agreed to before. The way on leads to
   * the list where several can be agreed to by one press. `on(true)`: beside another button that is the one to press now.
   */
  const rest = async (res: Response, me: WebSession, about: Confirmation): Promise<{ n: number; left: Html | false; on: (beside?: boolean) => Html | false }> => {
    const { open, kept } = await viewOpen(env, me.userId), others = open.filter((c) => ![about.id, about.newer].includes(c.id)), n = others.length, t = inLang(res), before = isText(about) ? kept.filter((c) => c.action === about.action && c.place === about.place && ![about.id, about.newer].includes(c.id)) : []
    const to = others.filter((c) => c.status === 'pending' && TICKED.includes(c.action)).length > 1 ? '/confirm' : `/confirm/${others[0]?.id}`
    return { n, left: !!before.length && agreedBefore(res, before), on: (beside = false) => !!n && html`<p><a class="button${beside && ' plain'}" href="${to}">${t(z`继续确认下一项（还有 ${n} 项）`, many(n, e`Go on to the next one (1 left)`, e`Go on to the next one (${n} left)`))}</a></p>` }
  }
  /** The whole of one, as both pages show it. */
  const whole = (res: Response, c: Confirmation): Html => {
    const lang = tagOf(res), t = inLang(res), { main, technical, open } = inParts(c.action, forPage(c.action, c.preview, lang))
    return html`${instead(res, c)}<div class="preview">${describe(main, '', lang)}</div><details${open && html` open`}><summary>${t('技术信息', 'Technical details')}</summary><div class="preview">${technical && describe({ details: technical }, '', lang)}<dl><dt>${t('核对码', 'Check code')}</dt><dd><code>${c.digest}</code></dd></dl></div></details>
      ${isText(c) && html`<p>${t('这份内容已经到达 A2A.FUN，组织里只有你能看到。不确认，过了有效期就清除。', 'This content has already reached A2A.FUN. In the organization only you can see it. If you do not confirm, it is erased when the time above runs out.')}</p>`}`
  }
  const confirms = (c: Confirmation): boolean => !!keeperSheet(c.preview ?? {})
  /** The day from which it holds, where that is not at once. */
  const fromDay = (c: Confirmation): string | null => keeperSheet(c.preview ?? {})?.from ?? null
  /** The question that the same yes answers, in the words of whoever asked. It stands above the rule, because it is what the person decides about. */
  const asked = (res: Response, c: Confirmation): Html | false => {
    const lang = tagOf(res), t = inLang(res), a = c.preview?.['answers'] as Row | undefined; if (!a) return false
    const said = (x: unknown): Html => html`<p><span class="said">${theirs(String(x), lang)}</span></p>`, others = (a['together'] ?? []) as string[]
    return html`<h2>${t('同事的问题', 'What a colleague asks')}</h2><div class="preview">${(a['question'] as string[]).map(said)}${!!others.length && html`<p class="muted">${t('一起答复的问题', 'Answered together with it')}</p>${others.map(said)}`}${['language', 'market', 'limits'].some((k) => a[k]) && describe(Object.fromEntries(['language', 'market', 'limits'].filter((k) => a[k]).map((k) => [k, a[k]])), '', lang)}</div>
      <p class="note">${t(String(a['sent_to']), saying(String(a['sent_to'])))} ${t(String(a['becomes']), saying(String(a['becomes'])))}</p><h2>${t('答复，也是以后的规定', 'The answer, and the rule from now on')}</h2>`
  }
  /** One that works at once, to be read at a glance: what colleagues get to read stands open, and what holds for every such method is folded. */
  const method = (res: Response, c: Confirmation): Html => {
    const lang = tagOf(res), t = inLang(res), { main, technical } = inParts(c.action, forPage(c.action, c.preview, lang)), org = strong(c.org ?? '', lang)
    // Against another rule of theirs there is no difference to show, so both stand open, and for what each holds where that is not the same. What was planned stands open as well.
    const against = !!c.preview?.['only_one'], swaps = !!c.preview?.['stops_now'], folds = swaps && !against, full = ['payload', 'details'], open = ['title', 'why_stopped', 'why_wrong', 'until_then', 'past_work', 'change', 'holds_now', 'was_planned', 'planned_from', ...(folds ? [] : full), ...(against ? ['only_one', 'left_without', 'stops_now', 'also_stops'] : []), ...((c.preview?.['holds_now'] as Row | undefined)?.['适用范围'] ? ['applicability'] : [])]
    const [text, about] = [true, false].map((want) => Object.fromEntries(Object.entries(main as Row).filter(([k, v]) => k !== 'answers' && !(folds && full.includes(k)) && want === (open.includes(k) || k === 'diff' && typeof v !== 'string'))))
    const all = folds && Object.fromEntries(Object.entries(main as Row).filter(([k]) => full.includes(k)))
    const from = fromDay(c) && onClock(fromDay(c)!, lang), told = from ? c.preview?.['base_ref'] ? t(z`确认后，从 ${from} 起生效。在那以前，${org}的同事继续用旧的，到那天自动换成新的。他们会看到：由负责人本人确认，没有第二个人检查过。`, e`After your yes it is in force from ${from}. Until then colleagues in ${org} go on using the old one, which is replaced by itself on that day. They see that whoever looks after it confirmed it and that no second person checked it.`)
      : t(z`确认后，从 ${from} 起生效。在那以前，${org}的同事还不能用它。他们会看到：由负责人本人确认，没有第二个人检查过。`, e`After your yes it is in force from ${from}. Until then colleagues in ${org} cannot use it. They see that whoever looks after it confirmed it and that no second person checked it.`) : confirms(c) ? swaps ? t(z`确认后，旧的马上停用，${org}的同事马上改用新的。他们会看到：由负责人本人确认，没有第二个人检查过。`, e`After your yes the old one stops at once, and colleagues in ${org} use the new one. They see that whoever looks after it confirmed it and that no second person checked it.`) : t(z`确认后马上生效。${org}的同事会看到：由负责人本人确认，没有第二个人检查过。`, e`After your yes it is in force at once. Colleagues in ${org} see that whoever looks after it confirmed it and that no second person checked it.`) : null
    return html`${instead(res, c)}<p>${told ?? (c.preview?.['stops_now'] ? t(z`确认后，旧的马上停用，${org}的同事马上改用新的，也会看到是你写的。新的先标为“新方法”，随时可以撤回。`, e`After your yes the old one stops at once, and colleagues in ${org} use the new one and see that you wrote it. It is marked as new, and you can take it back at any time.`) : t(z`确认后，${org}的同事马上能用，也会看到是你写的。它先标为“新方法”，随时可以撤回。`, e`After your yes, colleagues in ${org} can use it at once and see that you wrote it. It is marked as new, and you can take it back at any time.`))}</p>${asked(res, c)}
      <div class="preview">${describe(text, '', lang)}</div>${all && html`<details><summary>${t('看新的完整内容', 'Read all of the new content')}</summary><div class="preview">${describe(all, '', lang)}</div></details>`}<p class="note">${confirms(c) ? t('合同和对客户的承诺不要这样确认。请点“拒绝”，再让智能体交给另一位维护人批准。', 'Do not confirm contracts or promises to customers in this way. Refuse, and ask your agent to hand it to another maintainer for approval.') : t('价格、合同和公司规定不要这样留。请点“拒绝”，再让智能体交给维护人批准。', 'Do not keep prices, contracts or company rules in this way. Refuse, and ask your agent to hand it to a maintainer for approval.')}</p>
      <details><summary>${t('适用范围、许可和其他信息', 'Scope, license and more')}</summary><div class="preview">${describe(about, '', lang)}<dl><dt>${t('智能体自称', 'The agent calls itself')}</dt><dd>${client(res, { kind: c.client, called: c.called, agent: c.agent }, true)}</dd><dt>${t('有效期至', 'Valid until')}</dt><dd>${when(c.expiresAt, lang)}</dd></dl>
      ${technical && describe({ details: technical }, '', lang)}<dl><dt>${t('核对码', 'Check code')}</dt><dd><code>${c.digest}</code></dd></dl></div></details>
      <p class="muted">${t('现在组织里只有你能看到。不确认，过了有效期就清除。', 'Now only you in the organization can see it. If you do not confirm, it is erased when its time runs out.')}</p>`
  }
  /** A stop, with what colleagues are told and what they can use then. */
  const STOPS_AT_ONCE = '确认后立即停用，所有人都不能再使用它。已经拿到的副本收不回来。'
  const stop = (res: Response, c: Confirmation): Html => {
    const lang = tagOf(res), t = inLang(res), p = c.preview ?? {}, why = p['告诉同事'], back = p['恢复标题'], past = p['以前的工作'], was = p['原来']
    const other = p['说明'] !== STOPS_AT_ONCE && describe(p['说明'], '说明', lang)
    return html`<p>${was ? t('这个版本已经停用。确认后只改一点：以前的工作要不要回头看。', 'This version is stopped already. After your yes only one thing changes: whether earlier work has to be looked at again.') : other || t('确认后，同事马上不能再用它。已经看过的收不回来。', 'After your yes colleagues can no longer use it. What they already read cannot be called back.')}</p>${!!p['提醒'] && html`<p class="warn">${describe(p['提醒'], '提醒', lang)}</p>`}<div class="preview"><dl><dt>${t('停用', 'Stopped')}</dt><dd>${strong(String(p['标题'] ?? ''), lang)}</dd>
      <dt>${t('原因', 'Reason')}</dt><dd>${why ? html`<span class="said">${theirs(String(why), lang)}</span>` : p['停用原因'] && !other ? describe(p['停用原因'], '停用原因', lang) : t('没有写明', 'Not said')}</dd>${!!back && html`<dt>${t('大家用回', 'Everybody uses again')}</dt><dd>${strong(String(back), lang)}</dd>`}${!!was && html`<dt>${t('以前的工作，原来说的', 'Earlier work, as said before')}</dt><dd>${describe(was, '原来', lang)}</dd>`}${!!past && html`<dt>${was ? t('以前的工作，改为', 'Earlier work, from now on') : t('以前的工作', 'Earlier work')}</dt><dd>${describe(past, '以前的工作', lang)}</dd>`}</dl></div>
      ${!!why && html`<p class="muted">${t('用过它的同事会看到这个原因。', 'Colleagues who used it will see this reason.')}</p>`}
      <details><summary>${t('技术信息', 'Technical details')}</summary><div class="preview"><dl><dt>${t('版本', 'Version')}</dt><dd><code>${[p['版本'], p['恢复版本']].filter(Boolean).join(' → ')}</code></dd><dt>${t('智能体自称', 'The agent calls itself')}</dt><dd>${client(res, { kind: c.client, called: c.called, agent: c.agent }, true)}</dd><dt>${t('核对码', 'Check code')}</dt><dd><code>${c.digest}</code></dd></dl></div></details>`
  }
  /** What goes to one colleague: the text first, then what becomes of it. */
  const ask = (res: Response, c: Confirmation): Html => {
    const lang = tagOf(res), t = inLang(res), p = c.preview ?? {}, pick = (...left: string[]): Row => Object.fromEntries(Object.entries(p).filter(([k]) => !['发给', '谁能看到', '说明', ...left].includes(k)))      // who sees it and what it means stand in one sentence below the text
    return html`<div class="preview">${describe(pick('组织'), '', lang)}</div><p class="note">${t('只有你和这位同事能看到，所有者和维护人也看不到。对方会看到你的名字，也可以不答复。答复只对这件事有效。你可以随时撤回，文字会清除。', 'Only you and this colleague can see it, owners and maintainers cannot. Your colleague sees your name and does not have to answer. The answer is for this one thing only. You can take it back at any time, and its text is erased.')}</p>
      <details><summary>${t('关于这次发送', 'About this request')}</summary><div class="preview"><dl><dt>${t('组织', 'Organization')}</dt><dd>${theirs(p['组织'], lang)}</dd><dt>${t('智能体自称', 'The agent calls itself')}</dt><dd>${client(res, { kind: c.client, called: c.called, agent: c.agent }, true)}</dd><dt>${t('有效期至', 'Valid until')}</dt><dd>${when(c.expiresAt, lang)}</dd><dt>${t('核对码', 'Check code')}</dt><dd><code>${c.digest}</code></dd></dl></div></details>`
  }
  /** All of a report: the text, then who gets it and what becomes of it. Said here and not by `whole`, `line` and `reach`, whose words are about the organization. */
  const report = (res: Response, c: Confirmation): Html => {
    const lang = tagOf(res), t = inLang(res), p = c.preview ?? {}, kind = String(p['类型'] ?? ''), org = strong(c.org ?? '', lang), sort = client(res, { kind: String(p['智能体类别'] ?? c.client), called: null, agent: null }), on = p['接着'] && day(String(p['接着']), lang)
    const said = (x: unknown): Html => html`<span class="said">${theirs(x, lang)}</span>`
    return html`${instead(res, c)}<div class="preview"><p><strong>${t(kind, saying(kind))}</strong></p><p>${said(p['内容（原文）'])}</p>${!!p['应该怎样'] && html`<p><strong>${t('应该怎样', 'What should have happened')}</strong><br>${said(p['应该怎样'])}</p>`}${on && html`<p class="muted">${t(z`接着你 ${on} 的那份反馈`, e`Goes with your feedback of ${on}`)}</p>`}</div>
      <p class="note">${t(z`送到 A2A.FUN 团队，不是你的组织 ${org}。不显示你的名字，但团队有可能知道是谁写的。会带上智能体的类别：${sort}。`, e`Goes to the A2A.FUN team, not to your organization ${org}. Your name is not shown, but the team may be able to tell who wrote it. The kind of agent goes along: ${sort}.`)}</p>
      <p>${t('请确认里面没有客户、同事和公司内部的内容。', 'Check that it holds nothing about customers, colleagues or your company.')}</p>${!!p['提醒'] && html`<p class="warn">${t('文字里有你或你组织的名字，或内部编号。', 'The text holds your name, that of your organization, or an internal number.')}</p>`}
      <p>${t('我们只用这段文字来改进 A2A.FUN，不公开它，也不把它交给 AI 服务。', 'We use this text only to improve A2A.FUN. We do not make it public or give it to an AI service.')}</p>
      <p>${t('这段文字已经到达 A2A.FUN，但团队要等你确认后才收到。不确认，到期就清除。确认后也可以随时撤回。', 'This text has reached A2A.FUN, but the team gets it only after your yes. Without it, it is erased when its time is over. You can also take it back at any time later.')}</p>
      <p class="muted">${t('有效期至', 'Valid until')} ${when(c.expiresAt, lang)}</p>
      <details><summary>${t('技术信息', 'Technical details')}</summary><div class="preview"><dl><dt>${t('智能体自称', 'The agent calls itself')}</dt><dd>${client(res, { kind: c.client, called: c.called, agent: c.agent }, true)}</dd><dt>${t('核对码', 'Check code')}</dt><dd><code>${c.digest}</code></dd></dl></div></details>`
  }
  /** A whole table or long text, or what changes in one. Who sees it and who may change it stands right above the button. */
  const shared = (res: Response, c: Confirmation): Html => {
    const lang = tagOf(res), t = inLang(res), p = c.preview ?? {}, body = p['整张表或长文（原文）'] as string | undefined
    return html`<p>${body === undefined ? strong(c.org ?? '', lang) : t(z`留给：${strong(c.org ?? '', lang)}`, e`Kept for: ${strong(c.org ?? '', lang)}`)}${!!p['作什么用（原文）'] && html`<br>${theirs(p['作什么用（原文）'], lang)}`}</p>${((p['注意'] ?? []) as string[]).map((x) => html`<p class="warn">${describe(x, '说明', lang)}</p>`)}
      ${p['任务类型'] ? html`<div class="facts">${describe(p['任务类型'], '任务类型', lang)}</div>` : body === undefined ? changes(res, p['改动（原文）'] as Row[]) : allOf(res, body, String(p['标题']), p['行数'] !== undefined)}${!!p['说明'] && html`<p class="note">${describe(p['说明'], '说明', lang)}</p>`}
      <details><summary>${t('技术信息', 'Technical details')}</summary><div class="preview"><dl><dt>${t('智能体自称', 'The agent calls itself')}</dt><dd>${client(res, { kind: c.client, called: c.called, agent: c.agent }, true)}</dd><dt>${t('有效期至', 'Valid until')}</dt><dd>${when(c.expiresAt, lang)}</dd><dt>${t('核对码', 'Check code')}</dt><dd><code>${c.digest}</code></dd></dl></div></details>`
  }
  const until = (res: Response, c: Confirmation): Html => { const at = when(c.expiresAt, tagOf(res)); return inLang(res)(z`${at}前有效`, e`valid until ${at}`) }
  /** What it is called, or what is done where it has no name. */
  const titleOf = (res: Response, c: Confirmation): Html => { const name = nameOf(c); return html`${name === null ? operation(res, c) : theirs(name, tagOf(res))}` }
  const headed = (res: Response, c: Confirmation): Html => strong(titleOf(res, c), tagOf(res))
  const mark = (c: Confirmation): string => `${c.id}.${c.digest}`
  const go = (c: Confirmation, title: Html, note: Html): Html => html`<a class="go" href="/confirm/${c.id}">${title}<small>${note}</small></a>`

  /** Folded, with what tells it from the others, or open where it is the first. Its tick stands below the whole text, so nobody can tick what they have not opened, and without scripts too. */
  const text = (res: Response, c: Confirmation, stopped: boolean, open: boolean): Html => {
    const t = inLang(res), share = c.action === 'commit_share'
    return html`<details class="text"${open && html` open`}><summary>${headed(res, c)}<small>${apart([reach(res, c), until(res, c)], tagOf(res))}</small>${!!replaces(c).length && html`<small><strong>${replaces(c).some((x) => x.agreed) ? t('代替你确认过的前一份', 'takes the place of one that you had said yes to') : t('代替前一份', 'takes the place of an earlier one')}</strong></small>`}</summary>${whole(res, c)}
      ${line(res, c)}${!stopped && html`<label class="option"><input type="checkbox" name="yes" value="${mark(c)}" autocomplete="off"> ${share ? t('看过全文，同意提交这一份', 'I have read it all and agree to hand it in') : t('看过全文，同意把这个问题留给组织', 'I have read it all and agree to leave this question')}</label>`}
      <div class="actions"><button class="plain" form="refuse" name="refuse" value="${mark(c)}">${t('拒绝这一份，立即清除', 'Refuse this one and erase it now')}</button></div></details>`
  }
  /** That an organization is being closed explains why nothing can be handed in there. `named`: where the page is about several. */
  const closing = async (res: Response, me: WebSession, all: Confirmation[], named: boolean): Promise<Html[]> => {
    const about = new Map(all.map((c) => [c.place ?? c.leaving, c])), ends = await viewClosing(env, me.userId, [...about.keys()])
    return [...ends].map(([id, x]) => { const c = about.get(id)!; return html`${named && html`<p>${strong(String(c.org ?? c.preview?.['组织'] ?? ''), tagOf(res))}</p>`}${closingNote(x, tagOf(res))}` })
  }
  /**
   * The texts, under what one agent prepared for one organization each, in one form with one button: whatever is ticked on this page is handed in by one press. Where it goes
   * and who sees it there is said once more right above the button, so that one that goes further than the others is not overlooked.
   */
  const toTick = (res: Response, me: WebSession, all: Confirmation[], stopped: boolean): Html => {
    const t = inLang(res), shown = all.slice(0, MOST_TEXTS), left = all.length - shown.length
    const groups = grouped(shown, (c) => `${c.place} ${c.connection}`).map(([, of]) => { const c = of[0]!, silent = !c.agent && nameless(c.client, c.called), by = client(res, { kind: c.client, called: c.called, agent: c.agent }); return html`<section class="group"><h2>${c.org}</h2><p class="muted">${silent ? t('由一个没有写名称的智能体准备。', 'Prepared by an agent that gave no name.') : t(z`由这个智能体准备：${by}。`, e`Prepared by the agent: ${by}.`)} ${c.atOnce ? t('你按下按钮，打勾的就提交了。', 'Your press hands in what you ticked.') : t('你按下按钮后，由它继续提交打勾的。', 'After your press it goes on and hands in what you ticked.')}</p>${of.map((x) => text(res, x, stopped, x === shown[0]))}</section>` })
    const later = !!left && html`<p>${t(z`这里先列出 ${shown.length} 份，处理完再显示其余 ${left} 份。`, e`These are the first ${shown.length}. The other ${left} are shown once these are dealt with.`)}</p>`
    const goes = grouped(shown, (c) => String(c.place)).map(([, of]) => { const org = strong(of[0]!.org ?? '', tagOf(res)); return html`<p class="note">${t(z`打勾的会送到：${org}`, e`What you ticked goes to: ${org}`)}${grouped(of, (x) => reach(res, x).text).map(([, same]) => { const whom = reach(res, same[0]!); return html`<br>${shown.length > 1 ? t(z`${whom}（${same.length} 份）`, e`${whom} (texts: ${same.length})`) : whom}` })}</p>` })
    return stopped ? html`${groups}${later}` : html`<form method="post" action="/confirm" autocomplete="off">${csrf(me)}${groups}${later}${goes}<div class="actions"><button>${t('确认打勾的', 'Confirm what I ticked')}</button></div></form>`
  }
  /** Agreed to, and an agent has yet to hand it in. Nothing waits for them here, but they see it and can take it back. */
  const agreedTo = (res: Response, kept: Confirmation[]): Html => {
    const t = inLang(res)
    return html`<section><h2>${t('你已同意，等智能体提交', 'You agreed, for your agent to hand in')}</h2><p>${t('还没有提交。可以对准备它的智能体说：“提交我已经同意的内容”。', 'Not handed in yet. You can tell the agent that prepared it: “Hand in what I agreed to”.')}</p>${kept.map((c) => (isText(c) ? html`<div class="facts"><strong><a href="/confirm/${c.id}">${titleOf(res, c)}</a></strong><br><span class="muted">${apart([goesTo(res, c, c.org), client(res, { kind: c.client, called: c.called, agent: c.agent }), until(res, c)], tagOf(res))}</span>${instead(res, c)}
      <div class="actions"><button class="plain" form="refuse" name="refuse" value="${mark(c)}">${t('收回同意，立即清除', 'Take back my yes and erase it now')}</button></div></div>` : go(c, html`<strong>${operation(res, c)}</strong>`, apart([c.org ?? c.preview?.['组织'] as string | undefined, until(res, c)], tagOf(res)))))}</section>`
  }
  /** Whoever forgot one must not believe that it was sent. The text is erased, so only where it was to go and why it ended is left to say. */
  const notSent = (res: Response, gone: Lapsed[]): Html => {
    const t = inLang(res), WHY: Record<Lapsed['why'], string> = { late: t('到期前没有确认', 'not confirmed in time'), agreed: t('你同意过，但智能体没有在到期前提交', 'you agreed, but the agent did not hand it in in time'), changed: t('你的权限变了，或者智能体重新连接了，所以不能再确认', 'your permissions changed, or your agent connected again, so it could no longer be confirmed') }
    return html`<section><h2>${t('没有提交的', 'Not handed in')}</h2><p>${t('这些没有提交，内容已经清除，所以这里不能显示标题。需要的话，请让你的智能体重新准备。这里保留 7 天。', 'These were not handed in. Their content is erased, so no title can be shown. If you still want one, ask your agent to prepare it again. They are listed here for 7 days.')}</p><ul>${gone.map((x) => html`<li>${apart([when(x.at, tagOf(res)), goesTo(res, x, x.name), WHY[x.why]], tagOf(res))}</li>`)}</ul></section>`
  }
  /** `said`: how the last press went, above what still waits. */
  async function list(res: Response, me: WebSession, o: { title?: string | Html; /** All that was pressed was done. */ well?: boolean; /** And it leaves nothing for them to do. */ over?: boolean; said?: Html; status?: number; /** Ticks that were set before this press are gone. */ again?: boolean } = {}): Promise<void> {
    const { open, over, kept, gone } = await viewOpen(env, me.userId), stopped = await env.db.tx({}, writesStopped), t = inLang(res), texts = open.filter((c) => c.status === 'pending' && TICKED.includes(c.action)), others = open.filter((c) => !texts.includes(c)), n = open.length, next = texts.length || stopped ? undefined : others[0]
    const about = (c: Confirmation): Html => apart([nameOf(c) && operation(res, c), !isReport(c) && (c.org ?? c.preview?.['组织'] as string | undefined), c.status === 'confirmed' ? t('你已确认，还没有执行', 'you confirmed it, not carried out yet') : until(res, c)], tagOf(res))
    // After a press that went well, what is left comes first: whoever reads only the heading must not think that this was all.
    const title = n && (o.title === undefined || o.well) ? o.well ? headline(more(res, n)) : t(z`${n} 项等你确认`, many(n, e`1 waits for your yes`, e`${n} wait for your yes`)) : o.title ?? headline(t('现在没有等你确认的内容。', 'Nothing waits for your yes now.'))
    send(res, title, html`${o.said}${await closing(res, me, [...open, ...over, ...kept], true)}${stopped && !!open.length && html`<p class="warn" role="alert">${t(STOPPED, problemOf('UNAVAILABLE', STOPPED))}</p>`}
      ${n ? html`${!!o.said && !o.well && html`<p><strong>${more(res, n)}</strong></p>`}${!!texts.length && !stopped && html`<p>${t('逐份打开，看完全文，在最下面打勾，再按最下面的按钮。没有打勾的不会提交。', 'Open each one, read all of it, tick it at its end, then press the button below them. What you do not tick is not handed in.')}</p>`}` : o.over ? nothingMore(tagOf(res)) : !o.said && !kept.length && !over.length && !gone.length && html`<p>${t('可以关闭此页面。', 'You can close this page.')}</p>`}
      ${o.again && !!texts.length && html`<p class="note">${t('其他的都没有提交。刚才打过勾的，请重新打勾。', 'None of the others was handed in. If you had ticked some, please tick them again.')}</p>`}${!!texts.length && toTick(res, me, texts, stopped)}
      ${next && html`<div class="facts">${headed(res, next)}<br><span class="muted">${about(next)}</span></div><p><a class="button" href="/confirm/${next.id}">${t('打开，核对后确认', 'Open it to check and confirm')}</a></p>`}
      ${others.length > (next ? 1 : 0) && html`<section>${!next && html`<h2>${t('要单独打开确认的', 'To be confirmed on a page of its own')}</h2>`}${others.filter((c) => c !== next).map((c) => go(c, headed(res, c), about(c)))}</section>`}
      ${!!kept.length && agreedTo(res, kept)}
      ${!!over.length && html`<section><h2>${t('不能再确认的', 'Can no longer be confirmed')}</h2><p>${t('组织内的权限变了、组织正在注销，或者组织暂时只有所有者可以进入。这些内容到期会清除，你也可以打开后现在清除。', 'Permissions in the organization have changed, it is being closed, or only owners can enter for now. This content is erased when its time is over. You can also open it and erase it now.')}</p>${over.map((c) => go(c, html`<strong>${operation(res, c)}</strong>`, apart([!isReport(c) && c.org, until(res, c)], tagOf(res))))}</section>`}
      ${!!gone.length && notSent(res, gone)}
      ${[...texts, ...kept].some(isText) && html`<form id="refuse" method="post" action="/confirm">${csrf(me)}</form>`}`, o.status ? { status: o.status } : {})
  }
  r.get('/confirm', signedIn((_req, res, me) => list(res, me)))

  /** What a browser sends for several ticks. Each is `<id>.<digest>`: a tick agrees to the text it stood under and to nothing else. */
  const marks = (req: Request, name: string): [id: string, digest: string][] => [...new Set([(req.body as Record<string, unknown> | undefined)?.[name] ?? []].flat())].filter((x) => typeof x === 'string').map((x) => { const at = x.indexOf('.'); return at < 0 ? [x, ''] : [x.slice(0, at), x.slice(at + 1)] })
  const stillWaits = (res: Response, c: Confirmation): string => isReport(c) ? inLang(res)('内容还在等你确认。组织不再暂停以后，再回到这里确认。', 'The text still waits for your yes. Come back and confirm it once your organization is no longer paused.') : inLang(res)('内容还在等你确认。组织恢复接收以后，再回到这里确认。', 'The text still waits for your yes. Come back and confirm it once the organization takes new content again.')
  type Told = { title: string | Html; how: 'done' | 'kept' | 'refused' | 'not'; says: Html; note?: string | undefined; /** What it was, where nothing else has to be said about it. */ head?: string }
  /** One of them, by itself: whatever happens here ends here. */
  async function one(res: Response, me: WebSession, id: string, digest: string, wanted: Decision): Promise<Told> {
    const t = inLang(res), lang = tagOf(res), not = (why: AppError) => nothingDone(res, why), again = html` ${t('需要的话，请让你的智能体重新准备。', 'If you still want it, ask your agent to prepare it again.')}`
    let title: string | Html = t('这一项', 'This one')
    try {
      const c = await viewConfirmation(env, me.userId, id), page = (says: string) => html` <a href="/confirm/${c.id}">${says}</a>`
      title = nameOf(c) ?? (c.status === 'consumed' ? await handedIn(env, me.userId, c) : null) ?? apart([operation(res, c), !isReport(c) && c.org], lang)
      if (!(wanted === 'deny' ? isText(c) : TICKED.includes(c.action))) return { title, how: 'not', says: html`${t('没有执行：这一项要在它自己的页面确认。', 'Nothing was done: this one is confirmed on its own page.')}${page(t('打开', 'Open'))}` }
      if (wanted === 'deny') {
        const { status } = await decideConfirmation(env, me.userId, id, 'deny', digest)
        return status === 'denied' ? { title, how: 'refused', says: html`${c.status === 'confirmed' ? inTag(TAKEN_BACK, lang) : t('已拒绝，没有提交，内容已清除。', 'Refused. It was not handed in, and its content is erased.')}` } : { title, how: 'not', says: html`${status === 'consumed' ? html`${done(c.action, lang)}${isReport(c) && html` ${becomes(res, c.action)}`}` : inTag(outcome(status, 'deny'), lang)}` }
      }
      const x = await agree(me, c, digest)
      if (x.how === 'done') { const note = adds(x.out); return { title, how: 'done', says: html`${done(c.action, lang, x.out)}${note?.own && html` ${told(res, note.text)}`}<br><span class="quiet">${becomes(res, c.action, x.out)}</span>${alsoSaid(res, x.out)}`, note: note && !note.own && !note.routine ? note.text : undefined, ...(note && !note.routine ? {} : { head: doneHead(c.action, lang, x.out) }) } }
      if (x.how === 'kept') return { title, how: 'kept', says: html`${inTag(STATUS_TEXT['confirmed']!, lang)}` }
      if (x.how === 'over') return { title, how: x.status === 'consumed' ? 'done' : 'not', says: html`${inTag(outcome(x.status, 'approve', c.ended), lang)}${c.ended === 'taken' && html` ${t('如果有更新的一份，它在下面。', 'If there is a newer one, it is below.')}`}` }
      if (x.how === 'waits') return { title, how: 'not', says: html`${not(x.why)} ${stillWaits(res, c)}` }
      return { title, how: 'not', says: html`${not(x.why)}${x.how === 'failed' && passing(x.why) ? html` ${t('你的同意还有效。', 'Your yes is still valid.')}${page(t('再试一次', 'Try again'))}` : x.how === 'blocked' ? html`${again}${page(t('打开后可以清除', 'Open it to erase it'))}` : again}` }
    } catch (e) {
      const why = toAppError(e); if (why.code === 'INTERNAL') env.log('web.failed', { name: (e as Error)?.name ?? 'Error', request_id: res.locals['requestId'] })
      return { title, how: 'not', says: not(why) }
    }
  }
  r.post('/confirm', ...posted(async (req, res, me) => {
    const refused = marks(req, 'refuse'), asked = refused.length ? refused : marks(req, 'yes'), t = inLang(res)
    if (!asked.length) return list(res, me, { status: 422, said: html`<p class="warn" role="alert">${t('没有打勾，所以什么都没有提交。请打开一份，看完全文后在最下面打勾。', 'Nothing was ticked, so nothing was handed in. Open one, read all of it and tick it at its end.')}</p>` })
    if (asked.length > MOST_TEXTS) return fail('INVALID', '一次处理的太多，请分几次。')
    const all: Told[] = []; for (const [id, digest] of asked) all.push(await one(res, me, id, digest, refused.length ? 'deny' : 'approve'))
    const n = (how: Told['how']) => all.filter((x) => x.how === how).length, not = n('not'), done = n('done'), kept = n('kept'), no = n('refused')
    const sums = [!!done && t(z`${done} 项完成`, many(done, e`1 done`, e`${done} done`)), !!kept && t(z`${kept} 项已确认`, many(kept, e`1 confirmed`, e`${kept} confirmed`)), !!no && t(z`${no} 项已拒绝`, many(no, e`1 refused`, e`${no} refused`)), !!not && t(z`${not} 项没有完成`, many(not, e`1 not done`, e`${not} not done`))].filter((x) => x !== false).reduce((some, one) => t(z`${some}，${one}`, e`${some}, ${one}`))
    const title = not === all.length ? t('没有执行', 'Not done') : not ? t('有的没有完成', 'Some were not done') : kept ? t('已确认', 'Confirmed') : no ? t('已拒绝', 'Refused') : all[0]!.head && all.every((x) => x.head === all[0]!.head) ? headline(all[0]!.head) : t('已完成', 'Done')
    return list(res, me, { title, well: !not, over: !not && !kept && all.every((x) => x.how === 'refused' || x.head), again: !!refused.length, said: html`<p class="${not ? 'warn' : 'note'}" role="${not ? 'alert' : 'status'}"><strong>${t(z`${sums}。`, e`${sums}.`)}</strong></p>
      ${all.map((x) => html`<div class="facts">${strong(x.title, tagOf(res))}<br>${x.says}</div>`)}${[...new Set(all.flatMap((x) => x.note ?? []))].map((x) => added(res, x))}` })
  }))

  // ── One of them ───────────────────────────────────────────────────────────────────────────
  /** Carried out here. `first`: just now, with the operation's own answer, which speaks of the person to an agent. The heading says what happened, then comes what is still to do, or that nothing is. */
  const doneHere = async (res: Response, me: WebSession, c: Confirmation, first?: Row): Promise<void> => {
    if (!first && c.action === 'commit_share') { const was = await worksAlready(env, me.userId, c); if (was) first = { status: 'in_use', ...(was.how === 'confirmed' ? { confirmed_by: 'you' } : {}), ...(was.starts ? { starts: was.starts } : {}) } }
    const t = inLang(res), lang = tagOf(res), joined = !!first && ['create_org', 'accept_invite'].includes(c.action), connect = joined && !first?.['in_use'], note = c.action === 'commit_share' ? adds(first) : null, left = await rest(res, me, c), then = (nowIn(first) ?? DONE[c.action])?.then, see = becomes(res, c.action, first)
    // Asked where it would have saved them this page, and only until they agreed to all of it.
    const chat = (nowIn(first) || c.action === 'ask_colleague' && !!first) && !left.n && await chatOffer(env, res, me, csrf(me), c.connection)
    send(res, headline(doneHead(c.action, lang, first)), html`${!!first?.['answered'] && html`<p>${t('已经答复提问的同事。他下次查看有什么等他处理时，就会看到。', 'The colleague who asked has been answered, and sees it the next time they look at what waits for them.')}</p>`}${!!first?.['starts'] && html`<p>${t(z`从 ${beijing(String(first['starts']))} 起生效。`, e`In force from ${onClock(beijing(String(first['starts'])), lang)}.`)}</p>`}${then && (!note || note.routine) && html`<p>${inTag(then, lang)}</p>`}${joined && html`<p>${!connect ? askYourself(lang) : html`<strong>${t('要在这个智能体里使用它，请重新连接 A2A.FUN，并在授权页面上选择它。', 'To use it in this agent, connect A2A.FUN again and choose it on the page that opens.')}</strong>`}</p>`}${note && !note.routine && added(res, note.text)}${alsoSaid(res, first)}${joined && firstMethod(lang)}${left.left}
      ${chat || left.on() || (connect || left.left || note && !note.routine ? html`<p>${t('可以回到对话，也可以关闭这个页面。', 'You can go back to the conversation or close this page.')}</p>` : nothingMore(lang))}
      ${see && html`<p class="quiet">${see}</p>`}${note?.routine && html`<details><summary>${t('由谁决定，怎么提醒对方', 'Who decides, and how to remind them')}</summary>${added(res, note.text)}</details>`}`)
  }
  /** An old link to a text that a newer one has replaced leads on to that one. */
  const onward = (res: Response, c: Confirmation): Html | false => !!c.newer && html`<p><a class="button" href="/confirm/${c.newer}">${inLang(res)('打开更新的一份', 'Open the newer one')}</a></p>`
  const prepareAgain = (res: Response): Html => html`<p>${inLang(res)('需要的话，请让你的智能体重新准备。', 'If you still want it, ask your agent to prepare it again.')}</p>`
  /** For what still waits and can no longer be agreed to. */
  const erase = (res: Response, me: WebSession, c: Confirmation): Html => html`<form method="post">${csrf(me)}<input type="hidden" name="digest" value="${c.digest}"><div class="actions"><button class="plain" name="decision" value="erase">${inLang(res)('清除这份内容', 'Erase this content')}</button></div></form>`
  /** While an agent still has to use the yes. */
  const takeBack = (res: Response, me: WebSession, c: Confirmation): Html => { const t = inLang(res), name = nameOf(c); return html`${instead(res, c)}<p>${name && html`${strong(name, tagOf(res))}<br>`}${t('还没有执行。不想继续了，可以现在收回。', 'It has not been carried out yet. If you no longer want it, you can take it back now.')}</p><form method="post">${csrf(me)}<input type="hidden" name="digest" value="${c.digest}"><div class="actions"><button class="plain" name="decision" value="deny">${t('收回同意，立即清除', 'Take back my yes and erase it now')}</button></div></form>` }
  /** Agreed to but not done. Where trying again may help, the yes stays valid until it expires, here and for the agent, or until it is taken back here. `kept`: it was not agreed to at all. */
  const notDone = async (res: Response, me: WebSession, c: Confirmation, why?: AppError, kept = false): Promise<void> => {
    const t = inLang(res), again = !why || passing(why), left = await rest(res, me, c)
    send(res, why ? t('没有执行', 'Not done') : headline(t('你已确认，但还没有执行。', 'You confirmed it, but it has not been carried out yet.')), html`${why ? html`<p class="warn" role="alert">${nothingDone(res, why)}</p>` : html`<p>${headed(res, c)}</p>`}
      ${kept ? prepareAgain(res) : again ? html`<form method="post">${csrf(me)}${decide(res, why ? t('再试一次', 'Try again') : t('现在执行', 'Do it now'))}</form>` : prepareAgain(res)}${left.left}${left.on(again && !kept)}${kept && erase(res, me, c)}`, { status: why?.status ?? 200 })
  }
  /** How one of them ended, and the way on. */
  const over = (res: Response, x: Outcome, left: Awaited<ReturnType<typeof rest>>, more: Html | false = false, beside = false): void => { const lang = tagOf(res), at = ending(x, lang); send(res, at.title, html`${at.says}${more}${left.left}${left.on(beside) || at.over && !left.left && nothingMore(lang)}`) }
  r.get('/confirm/:id', signedIn(async (req, res, me) => {
    const c = await viewConfirmation(env, me.userId, String(req.params['id']))
    if (isPrepared(c.action) && c.status === 'pending' && c.expiresAt > now() && !c.paused) return res.redirect(303, `/do/ready/${c.id}`)
    if (c.atOnce && c.status === 'consumed') return doneHere(res, me, c)
    if (c.atOnce && c.status === 'confirmed' && c.expiresAt > now()) return notDone(res, me, c)
    const waits = c.status === 'pending' && c.expiresAt > now(), lang = tagOf(res), t = inLang(res), left = await rest(res, me, c), ends = waits ? await closing(res, me, [c], false) : [], cannot = t('这一项现在不能确认', 'This cannot be confirmed now'), op = html`${operation(res, c)}`
    if (c.status !== 'pending') return over(res, isText(c) && c.ended === 'taken' ? c.newer ? NEWER : OVER : answered(c.status, c.expiresAt, now(), c.ended), left, html`${onward(res, c)}${c.status === 'confirmed' && c.expiresAt > now() && takeBack(res, me, c)}`, !!c.newer)
    if (!waits || c.stale || c.paused) return send(res, waits ? cannot : t('没有执行', 'Not done'), html`${ends}<p>${c.paused && c.leaving ? html`${t('组织正在核对成员和授权，暂时只有所有者可以进入，所以这里不显示内容。你仍然可以退出。', 'The organization is checking its members and authorizations. For now only owners can enter, so the content is not shown here. You can still leave.')} <a href="/do/leave/${c.leaving}">${t('退出组织…', 'Leave…')}</a>` : c.paused ? t('组织正在核对成员和授权，暂时只有所有者可以进入，所以这里不显示内容，也不能确认。重新开放后，请回到智能体重新发起。', 'The organization is checking its members and authorizations. For now only owners can enter, so the content is not shown here and cannot be confirmed. Once it is open again, go back to your agent and start again.')
      : c.stale && ends.length ? t('这一项不能再确认，没有执行任何操作。', 'This can no longer be confirmed. Nothing was done.') : c.stale ? t('组织内的权限已变化，请回到智能体重新预览。', 'Permissions in the organization have changed. Go back to your agent and preview again.') : t('确认已过期，请回到智能体重新预览。', 'This confirmation has expired. Go back to your agent and preview again.')}</p>${left.left}${left.on()}${waits && erase(res, me, c)}`)
    if (heldBack(c.action) && await env.db.tx({}, writesStopped)) return send(res, cannot, html`<p class="warn" role="alert">${t(STOPPED, problemOf('UNAVAILABLE', STOPPED))}</p>${left.left}<p class="quiet"><a href="/confirm">${t('所有等你确认的内容都在这里', 'Everything that waits for your yes is here')}</a></p>`, { status: 503 })
    const atOnce = !!c.preview?.['works_at_once'], swaps = !!c.preview?.['stops_now'], stops = c.action === 'suspend_version', back = stops && !!c.preview?.['恢复版本'], past = stops && !!c.preview?.['原来'], asks = !!c.preview?.['answers'], to = c.action === 'ask_colleague' && strong(String(c.preview?.['发给'] ?? ''), lang), table = c.action === 'keep_document' && quoted(res, nameOf(c) ?? ''), fresh = c.preview?.['整张表或长文（原文）'] !== undefined
    send(res, past ? t('改正以前的工作要不要回头看吗？', 'Correct what is said about earlier work?') : to ? t(z`发给${to}吗？`, e`Send this to ${to}?`) : table ? fresh ? t(z`把${table}留给大家吗？`, e`Keep ${table} for everybody?`) : t(z`改${table}吗？`, e`Change ${table}?`) : back ? t('停用新版，恢复旧版吗？', 'Stop this one and bring the earlier one back?') : stops ? t('停用这个版本吗？', 'Stop this version?') : swaps ? asks ? t('停用旧的，换成新的，并答复这个问题吗？', 'Stop the old one, use the new one and answer the question?') : t('停用旧的，换成新的吗？', 'Stop the old one and use the new one?') : asks ? fromDay(c) ? t(z`让它从 ${fromDay(c)!} 起生效，并答复这个问题吗？`, e`Put this in force from ${onClock(fromDay(c)!, lang)} and answer the question?`) : t('让它马上生效，并答复这个问题吗？', 'Put this in force and answer the question?') : confirms(c) ? fromDay(c) ? t(z`让它从 ${fromDay(c)!} 起生效吗？`, e`Put this in force from ${onClock(fromDay(c)!, lang)}?`) : t('让它马上生效吗？', 'Put this in force?') : atOnce ? t('留给团队吗？', 'Keep this for the team?') : t(z`请你确认：${op}`, e`Please confirm: ${op}`), html`${ends}${!atOnce && !stops && !to && !table && html`<p>${t('请看完下面的内容，在最后确认或拒绝。', 'Read what stands below, then confirm or refuse at the end.')}</p>`}
      ${to ? ask(res, c) : table ? shared(res, c) : stops ? stop(res, c) : atOnce ? method(res, c) : isReport(c) ? report(res, c) : html`<div class="facts"><dl><dt>${t('操作', 'Action')}</dt><dd><strong>${operation(res, c)}</strong></dd>${!(c.org === null && c.preview && '组织' in c.preview) && html`<dt>${t('组织', 'Organization')}</dt><dd>${c.org ?? t('不属于任何组织', 'Does not belong to any organization')}</dd>`}<dt>${t('智能体自称', 'The agent calls itself')}</dt><dd>${client(res, { kind: c.client, called: c.called, agent: c.agent }, true)}</dd>
        <dt>${t('有效期至', 'Valid until')}</dt><dd>${when(c.expiresAt, lang)}</dd></dl></div>
      <h2>${t('将要执行的内容', 'What will be done')}</h2>${whole(res, c)}
      <p>${t('请核对全部内容。确认只对这份内容有效一次。', 'Check all of it. Your confirmation is valid once, and only for this content.')}</p>${isText(c) && line(res, c)}`}${left.left}
      <form method="post">${csrf(me)}<input type="hidden" name="digest" value="${c.digest}">${back && html`<input type="hidden" name="back" value="yes">`}${decide(res, past ? t('改正这一点', 'Correct this') : to ? t('发出', 'Send it') : table ? fresh ? t('留给大家', 'Keep it for everybody') : t('就这样改', 'Make this change') : back ? t('停用新版，恢复旧版', 'Stop this one and bring the earlier one back') : stops ? t('停用', 'Stop it') : swaps ? asks ? t('停用旧的，换成新的，并答复', 'Stop the old one, use the new one and answer') : atOnce ? t('停用旧的，换成新的', 'Stop the old one and use the new one') : t('停用旧的，提交新的', 'Stop the old one and hand in the new one') : isReport(c) ? t('确认，发给 A2A.FUN 团队', 'Confirm and send it to the A2A.FUN team') : asks ? fromDay(c) ? t('确认并答复', 'Confirm and answer') : t('确认，马上生效并答复', 'Confirm, put it in force and answer') : confirms(c) ? fromDay(c) ? t('确认，到那天生效', 'Confirm, in force from that day') : t('确认，马上生效', 'Confirm and put it in force') : atOnce ? t('留给团队，马上能用', 'Keep it for the team, to be used at once') : t('确认执行', 'Confirm and run'), !back && !past && (EFFECTS.removes as readonly string[]).includes(c.action), to ? t('先不发', 'Not now') : undefined)}</form>
      ${back && html`<details><summary>${t('只停用，不恢复…', 'Only stop it, bring nothing back…')}</summary><p>${t('那样同事暂时没有可用的版本。', 'Colleagues then have no version to use for now.')}</p><form method="post">${csrf(me)}<input type="hidden" name="digest" value="${c.digest}"><input type="hidden" name="back" value="no"><div class="actions"><button class="plain" name="decision" value="approve">${t('只停用，不恢复', 'Only stop it, bring nothing back')}</button></div></form></details>`}
      <p class="quiet">${!!left.n && html`${t(z`另外还有 ${left.n} 项等你确认。`, many(left.n, e`1 more waits for your yes.`, e`${left.n} more wait for your yes.`))} `}<a href="/confirm">${left.n ? t('看全部，可以一起处理', 'See all of them on one page') : t('所有等你确认的内容都在这里', 'Everything that waits for your yes is here')}</a></p>`)
  }))
  r.post('/confirm/:id', ...posted(async (req, res, me) => {
    const wanted = field(req, 'decision') === 'erase' ? 'erase' as const : decision(req), id = String(req.params['id']), c = await viewConfirmation(env, me.userId, id), lang = tagOf(res), t = inLang(res)
    const x: Result = wanted === 'approve' ? await agree(me, c, field(req, 'digest'), field(req, 'back') ? field(req, 'back') === 'yes' : undefined) : { how: 'over', ...await decideConfirmation(env, me.userId, id, wanted, field(req, 'digest')) }
    if (x.how === 'done' || x.how === 'over' && c.atOnce && x.status === 'consumed') return doneHere(res, me, c, x.how === 'done' ? x.out : undefined)
    const left = await rest(res, me, c)
    if (x.how === 'waits') return send(res, inLang(res)('没有执行', 'Not done'), html`<p class="warn" role="alert">${nothingDone(res, x.why)}</p><p>${stillWaits(res, c)}</p>${left.left}${left.on()}`, { status: x.why.status })
    if (x.how === 'failed' || x.how === 'blocked') return notDone(res, me, c, x.why, x.how === 'blocked')
    const status = x.how === 'over' ? x.status : 'confirmed'
    const says = c.newer && status === 'cancelled' ? NEWER : wanted === 'erase' ? status === 'cancelled' ? ERASED : STATUS_TEXT[status]! : status === 'denied' && c.action === 'ask_colleague' ? NOT_SENT : status === 'denied' && c.status === 'confirmed' && !c.atOnce ? TAKEN_BACK : wanted === 'deny' && status === 'consumed' ? { ...STATUS_TEXT[status]!, then: GO_ON } : outcome(status, wanted, c.ended)
    over(res, says, left, html`${onward(res, c)}${status === 'confirmed' && ['create_org', 'accept_invite'].includes(c.action) && firstMethod(lang)}${status === 'confirmed' && html`<p class="quiet"><a href="/confirm/${c.id}">${t('还没有执行，可以收回同意', 'Not carried out yet. You can take back your yes')}</a></p>`}`, !!c.newer)
  }))
  return r
}
