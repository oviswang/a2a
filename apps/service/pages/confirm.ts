/**
 * Where a person confirms what an agent of theirs prepared: one page for each, and one that has all of them. This file and web.ts are the only code outside core/
 * that may import core/trusted.ts. Both pages decide and carry out in the same way, see `agree`: the yes to one says nothing about another.
 */
import express, { type Request, type Response } from 'express'
import type { Row } from '#core/db.ts'
import type { Env } from '#core/types.ts'
import { AppError, fail } from '#core/errors.ts'
import { execute, MOST_TEXTS, OWN_TEXTS, OWNERS_ONLY, pageKey } from '#core/execute.ts'
import { goesOn, refuseWhenStopped, STOPPED, writesStopped } from '#core/stop.ts'
import { decideConfirmation, endConfirmation, handedIn, RIGHTS_CHANGED, viewConfirmation, viewOpen, type Confirmation, type Decision } from '#core/trusted.ts'
import { stillPossible, viewClosing } from '#domain/act.ts'
import { NOBODY, UNFINISHED } from '#domain/assets/share.ts'
import { getOp } from '#domain/registry.ts'
import { AUDIENCES, type Audience } from '#contracts/kinds.ts'
import { tell } from '../answers.ts'
import { askYourself, closingNote, describe, firstMethod, forPage, html, inParts, linked, when, type Html } from '../html.ts'
import { inLang, langOf } from '../language.ts'
import type { WebSession } from '../login.ts'
import { toAppError } from '../respond.ts'
import { problem, say, TITLES, type Lang } from '../words.ts'
import type { PageKit } from './act.ts'

const STATUS_TEXT: Record<string, Record<Lang, string>> = {
  confirmed: { zh: '已确认。请回到你的智能体继续。', en: 'Confirmed. Go back to your agent to continue.' }, approved: { zh: '已同意。请回到你的智能体继续。', en: 'Agreed. Go back to your agent to continue.' },
  consumed: { zh: '这次确认已经使用过。', en: 'This confirmation was already used.' }, redeemed: { zh: '这次绑定已经使用过。', en: 'This session binding was already used.' },
  denied: { zh: '已拒绝，没有执行任何操作。', en: 'Refused. Nothing was done.' }, cancelled: { zh: '这次操作已过期或已取消，没有执行任何操作，内容已清除。需要的话，请让你的智能体重新准备。', en: 'This action has expired or was cancelled. Nothing was done and its content was erased. If you still want it, ask your agent to prepare it again.' },
}
/** What a page says that has carried something out itself, for every operation that a connection fixed to one organization can ask to have confirmed. */
const DONE: Record<string, Record<Lang, string>> = {
  commit_share: { zh: '已提交给组织审核。检查并批准以后，其他成员才能使用。', en: 'Submitted to the organization for review. Other members can use it once it has been checked and approved.' }, leave_question: { zh: '问题已留给组织。', en: 'The organization has your question.' },
  leave_org: { zh: '你已退出这个组织。', en: 'You have left this organization.' }, accept_invite: { zh: '你已加入这个组织。', en: 'You have joined this organization.' }, create_org: { zh: '组织已创建。', en: 'The organization has been created.' },
}
const done = (action: string, lang: Lang): string => (DONE[action] ?? { zh: '已经执行。', en: 'It has been carried out.' })[lang]
const TOO_LATE = { zh: '你同意过，但没有在有效期内使用，现在已过期，没有执行任何操作。请回到你的智能体重新发起。', en: 'You agreed, but it was not used in time. It has now expired and nothing was done. Go back to your agent and start again.' }
const NOT_DONE = { zh: '没有执行：这个请求已过期或已被拒绝。请回到你的智能体重新发起。', en: 'Not done: this request has expired or was refused. Go back to your agent and start again.' }
/** What an answer that was already given means now. An approval nobody used in time can no longer run. */
export const answered = (status: string, expiresAt: Date, now: Date, lang: Lang): string => (['confirmed', 'approved'].includes(status) && expiresAt <= now ? TOO_LATE : STATUS_TEXT[status]!)[lang]
/** Someone who agreed too late must not read that they refused. */
export const outcome = (status: string, wanted: Decision, lang: Lang): string => (wanted === 'approve' && ['denied', 'cancelled'].includes(status) ? NOT_DONE : STATUS_TEXT[status]!)[lang]

const operationOf = (c: Confirmation): string => (c.action === 'commit_share' ? '提交提案' : getOp(c.action)?.title ?? c.action)
const operation = (res: Response, c: Confirmation): string => { const o = operationOf(c); return inLang(res)(o, TITLES[o] ?? o) }
const isText = (c: Confirmation): boolean => OWN_TEXTS.includes(c.action)
/** What the person calls it: their title, or how their question begins. Null once it is erased, or where it is no text of theirs. */
const nameOf = (c: Confirmation): string | null => {
  const s = isText(c) && (c.action === 'commit_share' ? c.preview?.['title'] : c.preview?.['问题（原文）'])
  return typeof s !== 'string' || !s ? null : c.action === 'commit_share' || s.length <= 60 ? s : `${[...s].slice(0, 60).join('')}…`
}
/** In the order in which each kind first came. */
const grouped = <T>(all: T[], by: (x: T) => string): [string, T[]][] => { const m = new Map<string, T[]>(); for (const x of all) m.set(by(x), [...(m.get(by(x)) ?? []), x]); return [...m] }
/** Who can see a text of the person's own, and whether it may leave the organization, in the words that stand beside every button for it. */
const reach = (res: Response, c: Confirmation): string => {
  const t = inLang(res), p = c.preview ?? {}, share = c.action === 'commit_share', whom = share ? AUDIENCES[p['audience'] as Audience] ?? '' : String(p['谁能看到'] ?? ''), readers = p['readers']
  return `${t('谁能看到：', 'Who can see it: ')}${t(whom, say(whom))}${share && Array.isArray(readers) ? `${t('：', ': ')}${readers.join(t('、', ', '))}` : ''} · ${!share ? t('不随组织导出', 'never part of an export') : p['export_allowed'] ? t('允许导出', 'export allowed') : t('不允许导出', 'no export')}`
}
const line = (res: Response, c: Confirmation): Html => html`<p class="note">${inLang(res)('送到：', 'Goes to: ')}<strong>${c.org}</strong> · ${reach(res, c)}</p>`

/** How many wait for this person's yes, as a link to all of them: the first thing on /do. Nothing if nothing does. */
export async function waitsCard(env: Env, res: Response, me: WebSession): Promise<Html | null> {
  const { open, over } = await viewOpen(env, me.userId), t = inLang(res), n = open.length, named = open.slice(0, 3).map((c) => nameOf(c) ?? operation(res, c))
  const gone = !!over.length && t(`${over.length} 项不能再确认，打开后可以清除`, `${over.length} can no longer be confirmed. Open it to erase ${over.length === 1 ? 'it' : 'them'}`)
  return n || gone ? html`<a class="go" href="/confirm"><strong>${n ? t(`${n} 项等你确认`, n === 1 ? '1 waits for your yes' : `${n} wait for your yes`) : t('等你确认', 'Waiting for your yes')}</strong><small>${[...(n ? [`${named.join(t('；', '; '))}${n > 3 ? '…' : ''}`] : []), ...(gone ? [gone] : [])].join(' · ')}</small></a>` : null
}

export function confirmPages(env: Env, { send, field, signedIn, posted, csrf, whoami, ways, client, decision, decide }: PageKit): express.Router {
  const r = express.Router(), now = () => env.now()

  // Narrowing a license or pausing something runs without being asked about, so what waits here for an approval would open something.
  const ONLY_TO_OPEN = new Set(['manage_license', 'set_org_controls'])
  /** Whether the operator's stop holds back what this confirmation is for. An operation we do not know waits as well. */
  const heldBack = (action: string): boolean => { const op = getOp(action); return !op || !goesOn(op) || ONLY_TO_OPEN.has(action) }

  // ── A yes, wherever it is given ───────────────────────────────────────────────────────────
  /** `done`: carried out here, `out` with the operation's own answer if just now. `kept`: for the agent to carry out. `over`: answered or ended before. `blocked`: not agreed to, because it could not be carried out any more. `failed`: agreed to and not done. */
  type Result = { how: 'done'; out?: Row } | { how: 'kept' } | { how: 'over'; status: string } | { how: 'blocked' | 'failed'; why: AppError }
  /** Whether the same yes may still work a little later. */
  const passing = (why: AppError): boolean => why.retryable || why.code === 'INTERNAL'
  async function agree(me: WebSession, c: Confirmation, digest: string): Promise<Result> {
    const { id, action } = c, live = c.status === 'pending' && c.expiresAt > now()
    if (heldBack(action)) await env.db.tx({}, refuseWhenStopped)
    // Only here: where the page carries it out itself, that says at once whether it can. Otherwise somebody would read "confirmed" and nothing would come of it.
    if (live && !c.stale && !c.paused && !c.atOnce && isText(c) && c.place) {
      const why = await stillPossible(env, me.userId, c.place, action, id).then(() => null, toAppError)
      if (why) { if (passing(why)) throw why; return { how: 'blocked', why } }
    }
    const said = await decideConfirmation(env, me.userId, id, 'approve', digest).catch((e: unknown) => { const why = toAppError(e); if ([RIGHTS_CHANGED, OWNERS_ONLY].includes(why.message)) return why; throw e })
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
    const text = (out?.['next'] ?? out?.['notice']) as string | undefined
    return text ? { text, own: text === UNFINISHED || text === NOBODY, routine: text !== UNFINISHED && text !== NOBODY && !!out?.['next'] } : null
  }
  const added = (res: Response, text: string): Html => html`<p>${linked(inLang(res)(text, (tell(text) ?? text).replace('The person can', 'You can')))}</p>`

  // ── All of them ───────────────────────────────────────────────────────────────────────────
  const more = (res: Response, n: number): string => inLang(res)(`还有 ${n} 项等你确认。`, n === 1 ? '1 more waits for your yes.' : `${n} more wait for your yes.`)
  /** For every page that is about one of them: how many others wait, and where. */
  const rest = async (res: Response, me: WebSession, not: string): Promise<{ n: number; html: Html }> => {
    const n = (await viewOpen(env, me.userId)).open.filter((c) => c.id !== not).length, t = inLang(res)
    return { n, html: n ? html`<p class="note">${more(res, n)}</p><p><a class="button" href="/confirm">${t('看全部', 'See all')}</a></p>` : html`<p class="muted">${t('没有别的等你确认了。', 'Nothing else waits for your yes.')} <a href="/confirm">${t('以后等你确认的内容都在这里', 'Whatever does later is here')}</a></p>` }
  }
  /** The whole of one, as both pages show it. */
  const whole = (res: Response, c: Confirmation): Html => {
    const lang = langOf(res), t = inLang(res), { main, technical, open } = inParts(c.action, forPage(c.action, c.preview, lang))
    return html`<div class="preview">${describe(main, '', lang)}</div><details${open && html` open`}><summary>${t('技术信息', 'Technical details')}</summary><div class="preview">${technical && describe({ details: technical }, '', lang)}<dl><dt>${t('核对码', 'Check code')}</dt><dd><code>${c.digest}</code></dd></dl></div></details>
      ${isText(c) && html`<p>${t('这份内容已经到达 A2A.FUN，组织里只有你能看到。不确认，过了有效期就清除。', 'This content has already reached A2A.FUN. In the organization only you can see it. If you do not confirm, it is erased when the time above runs out.')}</p>`}`
  }
  const until = (res: Response, c: Confirmation): string => inLang(res)(`${when(c.expiresAt, 'zh')}前有效`, `valid until ${when(c.expiresAt, 'en')}`)
  const mark = (c: Confirmation): string => `${c.id}.${c.digest}`
  const go = (c: Confirmation, title: string, note: string): Html => html`<a class="go" href="/confirm/${c.id}"><strong>${title}</strong><small>${note}</small></a>`

  /** Folded, with what tells it from the others. Its tick stands below the whole text, so nobody can tick what they have not opened, and without scripts too. */
  const text = (res: Response, c: Confirmation, stopped: boolean): Html => {
    const t = inLang(res), share = c.action === 'commit_share'
    return html`<details class="text"><summary><strong>${nameOf(c) ?? operation(res, c)}</strong><small>${reach(res, c)} · ${until(res, c)}</small></summary>${whole(res, c)}
      ${line(res, c)}${!stopped && html`<label class="option"><input type="checkbox" name="yes" value="${mark(c)}" autocomplete="off"> ${share ? t('看过全文，同意提交这一份', 'I have read it all and agree to hand it in') : t('看过全文，同意把这个问题留给组织', 'I have read it all and agree to leave this question')}</label>`}
      <div class="actions"><button class="plain" form="refuse" name="refuse" value="${mark(c)}">${t('拒绝这一份，立即清除', 'Refuse this one and erase it')}</button></div></details>`
  }
  /** That an organization is being closed explains why nothing can be handed in there. `named`: where the page is about several. */
  const closing = async (res: Response, me: WebSession, all: Confirmation[], named: boolean): Promise<Html[]> => {
    const about = new Map(all.map((c) => [c.place ?? c.leaving, c])), ends = await viewClosing(env, me.userId, [...about.keys()])
    return [...ends].map(([id, x]) => { const c = about.get(id)!; return html`${named && html`<p><strong>${c.org ?? c.preview?.['组织']}</strong></p>`}${closingNote(x, langOf(res))}` })
  }
  /** What one agent prepared for one organization. What is in it is said once more right above the button, so that one that goes further than the others is not overlooked. */
  const group = (res: Response, me: WebSession, all: Confirmation[], stopped: boolean): Html => {
    const t = inLang(res), c = all[0]!, shown = all.slice(0, MOST_TEXTS), kinds = grouped(shown, (x) => reach(res, x)), agent = client(res, { kind: c.client, called: c.called, agent: c.agent })
    const texts = shown.map((x) => text(res, x, stopped)), later = all.length > shown.length && html`<p>${t(`这里先列出 ${shown.length} 份，处理完再显示其余 ${all.length - shown.length} 份。`, `These are the first ${shown.length}. The other ${all.length - shown.length} are shown after them.`)}</p>`
    return html`<section class="group"><h2>${c.org}</h2><p class="muted">${t('由这个智能体准备：', 'Prepared by the agent: ')}${agent}${t('。', '.')} ${c.atOnce ? t('你按下按钮，打勾的就提交了。', 'Your press hands in what you ticked.') : t('你按下按钮后，由它继续提交打勾的。', 'After your press it goes on and hands in what you ticked.')}</p>
      ${stopped ? html`${texts}${later}` : html`<form method="post" action="/confirm" autocomplete="off">${csrf(me)}${texts}${later}<p class="note">${t('打勾的会送到：', 'What you ticked goes to: ')}<strong>${c.org}</strong>${kinds.map(([k, of]) => html`<br>${k}${shown.length > 1 && t(`（${of.length} 份）`, ` (${of.length})`)}`)}</p><div class="actions"><button>${t('确认打勾的', 'Confirm what I ticked')}</button></div></form>`}</section>`
  }
  /** `said`: how the last press went, above what still waits. */
  async function list(res: Response, me: WebSession, o: { title?: string; /** All that was pressed was done. */ well?: boolean; said?: Html; status?: number } = {}): Promise<void> {
    const { open, over } = await viewOpen(env, me.userId), stopped = await env.db.tx({}, writesStopped), t = inLang(res), texts = open.filter((c) => c.status === 'pending' && isText(c)), others = open.filter((c) => !texts.includes(c))
    const groups = grouped(texts, (c) => `${c.place} ${c.connection}`).map(([, g]) => g)
    // After a press that went well, what is left comes first: whoever reads only the heading must not think that this was all.
    const title = o.title === undefined ? t('等你确认', 'Waiting for your yes') : o.well && open.length ? t('还有等你确认的', 'More to confirm') : o.title
    send(res, title, html`${o.said}${await closing(res, me, [...open, ...over], true)}${stopped && !!open.length && html`<p class="warn" role="alert">${t(STOPPED, problem('UNAVAILABLE', STOPPED))}</p>`}
      ${open.length ? html`<p>${o.said ? html`<strong>${more(res, open.length)}</strong> ` : ''}${!!texts.length && !stopped && t('逐份打开，看完全文，在最下面打勾，再按那一组的按钮。没有打勾的不会提交。', 'Open each one, read all of it, tick it at its end, then press the button of its group. What you do not tick is not handed in.')}</p>` : html`<p>${o.said ? t('没有别的等你确认了。', 'Nothing else waits for your yes.') : t('现在没有等你确认的内容。', 'Nothing waits for your yes now.')}</p>`}
      ${groups.map((g) => group(res, me, g, stopped))}
      ${!!others.length && html`<section><h2>${t('要单独打开确认的', 'To be confirmed on a page of its own')}</h2>${others.map((c) => go(c, nameOf(c) ?? operation(res, c), [nameOf(c) && operation(res, c), c.org ?? c.preview?.['组织'], c.status === 'confirmed' ? t('你已确认，还没有执行', 'you confirmed it, not carried out yet') : until(res, c)].filter(Boolean).join(' · ')))}</section>`}
      ${!!over.length && html`<section><h2>${t('不能再确认的', 'Can no longer be confirmed')}</h2><p>${t('组织内的权限变了、组织正在注销，或者组织暂时只有所有者可以进入。这些内容到期会清除，你也可以打开后现在清除。', 'Permissions in the organization have changed, it is being closed, or only owners can enter for now. This content is erased when its time is over. You can also open it and erase it now.')}</p>${over.map((c) => go(c, operation(res, c), [c.org, until(res, c)].filter(Boolean).join(' · ')))}</section>`}
      ${!!texts.length && html`<form id="refuse" method="post" action="/confirm">${csrf(me)}</form>`}${ways(res)}${whoami(res, me)}`, o.status ? { status: o.status } : {})
  }
  r.get('/confirm', signedIn((_req, res, me) => list(res, me)))

  /** What a browser sends for several ticks. Each is `<id>.<digest>`: a tick agrees to the text it stood under and to nothing else. */
  const marks = (req: Request, name: string): [id: string, digest: string][] => [...new Set([(req.body as Record<string, unknown> | undefined)?.[name] ?? []].flat())].filter((x) => typeof x === 'string').map((x) => { const at = x.indexOf('.'); return at < 0 ? [x, ''] : [x.slice(0, at), x.slice(at + 1)] })
  type Told = { title: string; how: 'done' | 'kept' | 'refused' | 'not'; says: Html; note?: string | undefined }
  /** One of them, by itself: whatever happens here ends here. */
  async function one(res: Response, me: WebSession, id: string, digest: string, wanted: Decision): Promise<Told> {
    const t = inLang(res), lang = langOf(res), not = (why: AppError) => html`${t('没有执行：', 'Nothing was done: ')}${t(why.message, problem(why.code, why.message))}`, again = html` ${t('需要的话，请让你的智能体重新准备。', 'If you still want it, ask your agent to prepare it again.')}`
    let title = t('这一项', 'This one')
    try {
      const c = await viewConfirmation(env, me.userId, id), page = (says: string) => html` <a href="/confirm/${c.id}">${says}</a>`
      title = nameOf(c) ?? (c.status === 'consumed' ? await handedIn(env, me.userId, c) : null) ?? [operation(res, c), c.org].filter(Boolean).join(' · ')
      if (!isText(c)) return { title, how: 'not', says: html`${t('没有执行：这一项要在它自己的页面确认。', 'Nothing was done: this one is confirmed on its own page.')}${page(t('打开', 'Open'))}` }
      if (wanted === 'deny') {
        const { status } = await decideConfirmation(env, me.userId, id, 'deny', digest)
        return status === 'denied' ? { title, how: 'refused', says: html`${t('已拒绝，没有提交，内容已清除。', 'Refused. It was not handed in, and its content is erased.')}` } : { title, how: 'not', says: html`${status === 'consumed' && c.atOnce ? done(c.action, lang) : outcome(status, 'deny', lang)}` }
      }
      const x = await agree(me, c, digest)
      if (x.how === 'done') { const note = adds(x.out); return { title, how: 'done', says: html`${done(c.action, lang)}${note?.own && html` ${t(note.text, tell(note.text) ?? note.text)}`}`, note: note && !note.own && !note.routine ? note.text : undefined } }
      if (x.how === 'kept') return { title, how: 'kept', says: html`${STATUS_TEXT['confirmed']![lang]}` }
      if (x.how === 'over') return { title, how: x.status === 'consumed' ? 'done' : 'not', says: html`${outcome(x.status, 'approve', lang)}` }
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
    const n = (how: Told['how']) => all.filter((x) => x.how === how).length, not = n('not'), sums = ([[n('done'), '项完成', 'done'], [n('kept'), '项已确认', 'confirmed'], [n('refused'), '项已拒绝', 'refused'], [not, '项没有完成', 'not done']] as const).filter(([k]) => k)
    const title = not === all.length ? t('没有执行', 'Not done') : not ? t('有的没有完成', 'Some were not done') : n('kept') ? t('已确认', 'Confirmed') : n('refused') ? t('已拒绝', 'Refused') : t('已完成', 'Done')
    return list(res, me, { title, well: !not, said: html`<p class="${not ? 'warn' : 'note'}" role="${not ? 'alert' : 'status'}"><strong>${sums.map(([k, zh, en]) => t(`${k} ${zh}`, `${k} ${en}`)).join(t('，', ', '))}${t('。', '.')}</strong></p>
      ${all.map((x) => html`<div class="facts"><strong>${x.title}</strong><br>${x.says}</div>`)}${[...new Set(all.flatMap((x) => x.note ?? []))].map((x) => added(res, x))}` })
  }))

  // ── One of them ───────────────────────────────────────────────────────────────────────────
  /** Carried out here. `first`: just now, with the operation's own answer, which speaks of the person to an agent. */
  const doneHere = async (res: Response, me: WebSession, c: Confirmation, first?: Row): Promise<void> => {
    const t = inLang(res), lang = langOf(res), joined = ['create_org', 'accept_invite'].includes(c.action), connect = !!first && joined && !first['in_use'], note = c.action === 'commit_share' ? adds(first) : null, left = await rest(res, me, c.id)
    send(res, left.n ? t('这一项已完成，还有等你确认的', 'This one is done, more to confirm') : t('已完成', 'Done'), html`<p class="note" role="status"><strong>${done(c.action, lang)}</strong></p>${first && joined && html`<p>${!connect ? askYourself(lang) : t('要在这个智能体里使用它，请重新连接 A2A.FUN，并在授权页面上选择它。', 'To use it in this agent, connect A2A.FUN again and choose it on the page that opens.')}</p>`}${note && added(res, note.text)}${first && joined && firstMethod(lang)}
      ${!left.n && html`<p>${connect || note && !note.routine ? '' : t('不用再做别的。', 'Nothing more to do here. ')}${t('可以回到对话，也可以关闭这个页面。', 'You can go back to the conversation or close this page.')}</p>`}${left.html}${ways(res)}${whoami(res, me)}`)
  }
  const prepareAgain = (res: Response): Html => html`<p>${inLang(res)('需要的话，请让你的智能体重新准备。', 'If you still want it, ask your agent to prepare it again.')}</p>`
  /** For what still waits and can no longer be agreed to. */
  const erase = (res: Response, me: WebSession, c: Confirmation): Html => html`<form method="post">${csrf(me)}<input type="hidden" name="digest" value="${c.digest}"><div class="actions"><button class="plain" name="decision" value="deny">${inLang(res)('清除这份内容', 'Erase this content')}</button></div></form>`
  /** Agreed to but not done. Where trying again may help, the yes stays valid until it expires, here and for the agent, or until it is taken back here. `kept`: it was not agreed to at all. */
  const notDone = async (res: Response, me: WebSession, c: Confirmation, why?: AppError, kept = false): Promise<void> => {
    const t = inLang(res), again = !why || passing(why)
    send(res, t('没有执行', 'Not done'), html`<p class="warn" role="alert">${why ? html`${t('没有执行：', 'Nothing was done: ')}${t(why.message, problem(why.code, why.message))}` : t('你已确认，但还没有执行。', 'You confirmed it, but it has not been carried out.')}</p>
      ${kept ? html`${prepareAgain(res)}${erase(res, me, c)}` : again ? html`<form method="post">${csrf(me)}${decide(res, why ? t('再试一次', 'Try again') : t('现在执行', 'Do it now'))}</form>` : prepareAgain(res)}${(await rest(res, me, c.id)).html}${whoami(res, me)}`, { status: why?.status ?? 200 })
  }
  r.get('/confirm/:id', signedIn(async (req, res, me) => {
    const c = await viewConfirmation(env, me.userId, String(req.params['id']))
    if (c.atOnce && c.status === 'consumed') return doneHere(res, me, c)
    if (c.atOnce && c.status === 'confirmed' && c.expiresAt > now()) return notDone(res, me, c)
    const waits = c.status === 'pending' && c.expiresAt > now(), lang = langOf(res), t = inLang(res), title = t('确认操作', 'Confirm an action'), left = await rest(res, me, c.id), ends = waits ? await closing(res, me, [c], false) : []
    if (!waits || c.stale || c.paused) return send(res, title, html`${ends}<p>${c.status !== 'pending' ? answered(c.status, c.expiresAt, now(), lang) : c.paused && c.leaving ? html`${t('组织正在核对成员和授权，暂时只有所有者可以进入，所以这里不显示内容。你仍然可以退出。', 'The organization is checking its members and authorizations. For now only owners can enter, so the content is not shown here. You can still leave.')} <a href="/do/leave/${c.leaving}">${t('退出组织…', 'Leave…')}</a>` : c.paused ? t('组织正在核对成员和授权，暂时只有所有者可以进入，所以这里不显示内容，也不能确认。重新开放后，请回到智能体重新发起。', 'The organization is checking its members and authorizations. For now only owners can enter, so the content is not shown here and cannot be confirmed. Once it is open again, go back to your agent and start again.')
      : c.stale && ends.length ? t('这一项不能再确认，没有执行任何操作。', 'This can no longer be confirmed. Nothing was done.') : c.stale ? t('组织内的权限已变化，请回到智能体重新预览。', 'Permissions in the organization have changed. Go back to your agent and preview again.') : t('确认已过期，请回到智能体重新预览。', 'This confirmation has expired. Go back to your agent and preview again.')}</p>${waits && erase(res, me, c)}${left.html}${whoami(res, me)}`)
    if (heldBack(c.action) && await env.db.tx({}, writesStopped)) return send(res, title, html`<p class="warn" role="alert">${t(STOPPED, problem('UNAVAILABLE', STOPPED))}</p>${left.html}${whoami(res, me)}`, { status: 503 })
    send(res, title, html`${ends}
      <div class="facts"><dl><dt>${t('操作', 'Action')}</dt><dd><strong>${operation(res, c)}</strong></dd>${!(c.org === null && c.preview && '组织' in c.preview) && html`<dt>${t('组织', 'Organization')}</dt><dd>${c.org ?? t('不属于任何组织', 'Does not belong to any organization')}</dd>`}<dt>${t('智能体自称', 'The agent calls itself')}</dt><dd>${client(res, { kind: c.client, called: c.called, agent: c.agent }, true)}</dd>
        <dt>${t('有效期至', 'Valid until')}</dt><dd>${when(c.expiresAt, lang)}</dd></dl></div>
      <h2>${t('将要执行的内容', 'What will be done')}</h2>${whole(res, c)}
      <p>${t('请核对全部内容。确认只对这份内容有效一次。', 'Check all of it. Your confirmation is valid once, and only for this content.')}</p>${isText(c) && line(res, c)}
      <form method="post">${csrf(me)}<input type="hidden" name="digest" value="${c.digest}">${decide(res, t('确认执行', 'Confirm and run'))}</form>
      ${left.n ? html`<p class="note">${t(`另外还有 ${left.n} 项等你确认。`, left.n === 1 ? '1 more waits for your yes.' : `${left.n} more wait for your yes.`)} <a href="/confirm">${t('看全部，可以一起处理', 'See all of them on one page')}</a></p>` : html`<p class="muted"><a href="/confirm">${t('所有等你确认的内容都在这里', 'Everything that waits for your yes is here')}</a></p>`}${whoami(res, me)}`)
  }))
  r.post('/confirm/:id', ...posted(async (req, res, me) => {
    const wanted = decision(req), id = String(req.params['id']), c = await viewConfirmation(env, me.userId, id), lang = langOf(res)
    const x: Result = wanted === 'approve' ? await agree(me, c, field(req, 'digest')) : { how: 'over', ...await decideConfirmation(env, me.userId, id, wanted, field(req, 'digest')) }
    if (x.how === 'done' || x.how === 'over' && c.atOnce && x.status === 'consumed') return doneHere(res, me, c, x.how === 'done' ? x.out : undefined)
    if (x.how === 'failed' || x.how === 'blocked') return notDone(res, me, c, x.why, x.how === 'blocked')
    const status = x.how === 'over' ? x.status : 'confirmed', left = await rest(res, me, id)
    send(res, inLang(res)('确认操作', 'Confirm an action'), html`<p>${outcome(status, wanted, lang)}</p>${status === 'confirmed' && ['create_org', 'accept_invite'].includes(c.action) && firstMethod(lang)}${left.html}${ways(res)}${whoami(res, me)}`)
  }))
  return r
}
