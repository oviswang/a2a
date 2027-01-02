/**
 * The pages under /do: what waits for a person, and doing it. An agent only gets an address here and cannot fill anything in. Every step first
 * shows all of it, and runs only what was shown, see packages/domain/act.ts. No scripts: what has to be asked twice is asked on a second page.
 */
import express, { type Request, type RequestHandler, type Response } from 'express'
import type { Env, Permission } from '#core/types.ts'
import { AppError, fail } from '#core/errors.ts'
import { STOPPED } from '#core/stop.ts'
import { brief, COMPANION_SETUP, newId, sha256 } from '#core/util.ts'
import { AUDIENCES, type Audience } from '#contracts/kinds.ts'
import { filledIn, isErased } from './filled.ts'
import { CHANGED, checkAndApprove, checkSaid, OWN_WORK, previewGood, previewStep, takeStep, viewDocument, viewInvitations, viewInvite, viewNext, viewPrepared, viewProposal, viewVersion, viewWaiting, type Approval, type Check, type Invitation, type Place, type ProposalView, type Waiting } from '#domain/act.ts'
import { waitingForTeam } from '#domain/desk.ts'
import { saysNews } from '#domain/requests.ts'
import { onlyOne } from '#domain/waiting.ts'
import { REMIND_AFTER_DAYS } from '#domain/capabilities/author.ts'
import type { Told } from '#domain/capabilities/outcome.ts'
import { viewConnections } from '#domain/connect.ts'
import { EXAMPLE } from '#domain/assets/example.ts'
import { NOBODY, UNFINISHED } from '#domain/assets/share.ts'
import { PAST_WORDS } from '#domain/assets/stop-words.ts'
import { MENTIONED } from '#domain/assets/prepared.ts'
import { storedTable } from '#domain/assets/table.ts'
import { isPoint, pointId, STANDARD, STANDARD_NAME } from '#domain/capabilities/standard.ts'
import { LABEL } from '#ops/identity.ts'
import { getOp } from '#domain/registry.ts'
import { telling } from '../answers.ts'
import { copyable } from './copyable.ts'
import { closingNote, day, describe, firstMethod, howTo, html, onClock, when, WORDS, strong, theirs, type Html } from '../html.ts'
import { inLang, langOf, tagOf, type InLang } from '../language.ts'
import type { WebSession } from '../login.ts'
import { e, inSource, many, NAMES, z } from '../texts.ts'
import { problemOf, saying, TITLES } from '../words.ts'
import { alsoSaid, nothingMore, waitsCard } from './confirm.ts'
import { feedbackSwitch, ownReports } from './platform.ts'
import { fieldOf } from './refused.ts'
import { apart, inARow, ofOurs } from './row.ts'
import { longText, sheet } from './tables.ts'
import { TEAM } from './team-words.ts'

type Obj = Record<string, any>
type Text = string | Html
type Handler = (req: Request, res: Response, me: WebSession) => Promise<void>
/** What every trusted page is made with, from web.ts. */
export interface PageKit {
  send: (res: Response, title: string | Html, body: Html, o?: { status?: number; /** The page may run the scripts of this service. Only the one that copies a text, see `copyable`. */ script?: boolean }) => void
  field: (req: Request, name: string) => string
  /** Who is signed in, without sending anybody anywhere. */
  session: (req: Request) => Promise<WebSession | undefined>
  /** `out`: what somebody sees who is not signed in, instead of being sent there at once. */
  signedIn: (fn: Handler, out?: (req: Request, res: Response) => void) => RequestHandler
  posted: (fn: Handler, limit?: string) => RequestHandler[]
  csrf: (me: WebSession) => Html
  /** `howTo` from html.ts for somebody without an agent that works, and nothing for everybody else. */
  notConnected: (res: Response, me: WebSession) => Promise<Html | false>
  /** A client by the name it gave itself, else by its kind, which may be a sentence with a name in it. */
  client: (res: Response, c: { kind: string; called: string | null; agent: string | null }, /** Also says so when it came through a helper program. */ inFull?: boolean) => string | Html
  /** The answer of a form that `decide` ended: yes or no. */
  decision: (req: Request) => 'approve' | 'deny'
  /** `removes`: something is gone after the yes, so that button is not green either. */
  decide: (res: Response, yes: string, removes?: boolean, no?: string) => Html
}
/** Four thousand Chinese characters, as a browser sends them, and room for the rest of the form. */
const LONG_FORM = '64kb'

/** What the person had entered when they went back, or when it could not be done, and then why not. */
export interface Tried { error?: AppError; was: (name: string) => string }
/** What stands above a field that was wrong, and what goes into its tag: that of a field, or of the group around several. */
export interface Wrong { why?: Html; field?: Html; group?: Html }
const KINDS = WORDS['kind']!, STATUS: Record<string, [zh: string, en: string]> = {
  submitted: ['等待处理', 'Waiting for a decision'], accepted: ['已接受', 'Accepted'], returned: ['已退回', 'Sent back'], rejected: ['已拒绝', 'Rejected'], withdrawn: ['提交人已撤回', 'Withdrawn'],
  draft: ['草稿', 'Draft'], candidate: ['还没有批准', 'Not approved yet'], verified: ['已批准', 'Approved'], suspended: ['已停用', 'Stopped'], retired: ['已退役', 'Retired'],
  // What a check came to, for whoever wrote it.
  check_passed: ['检查通过了，等维护人决定是否批准', 'It passed the check, and a maintainer decides whether to approve it'], check_failed: ['没有通过检查', 'It did not pass the check'], check_disputed: ['检查的人意见不一致', 'Those who checked it disagree'],
  check_more_needed: ['还要再检查一次', 'It needs another check'], check_so_far: ['检查还没有都做完，可以先看已有的结果', 'Not everybody has checked it, and you can read the results so far'],
}
/** The same in a line of the list. */
const HOW: Record<Told['status'], (t: InLang, n: number) => Text> = {
  being_checked: (t, n) => (n >= REMIND_AFTER_DAYS ? t(z`正在检查，已经 ${n} 天`, many(n, e`being checked, for 1 day now`, e`being checked, for ${n} days now`)) : t('正在检查', 'being checked')),
  not_checked: (t, n) => t(z`已经 ${n} 天，还没有人检查`, many(n, e`1 day, and nobody has checked it yet`, e`${n} days, and nobody has checked it yet`)), nobody_can_check: (t) => t('现在没有人可以检查它', 'nobody can check it at the moment'),
  passed: (t) => t('检查通过了，等维护人决定是否批准', 'passed the check, a maintainer decides on it'), failed: (t) => t('没有通过检查，请看理由并修改', 'did not pass the check, see why and change it'), disputed: (t) => t('检查的人意见不一致，由维护人安排', 'those who checked it disagree, the maintainers see to it'),
  more_needed: (t) => t('还要再检查一次，由维护人安排', 'needs another check, the maintainers see to it'), replaced: (t) => t('已经有更新的版本', 'there is a newer version'),
}
const how = (t: InLang, x: Told): Text => (!x.left || x.status === 'not_checked' ? HOW[x.status](t, x.days) : x.status === 'failed' ? t('目前没有通过，还有人没有检查', 'did not pass so far, and not everybody has checked it yet') : t('还有人没有检查，可以先看已有的结果', 'not everybody has checked it yet, you can read the results so far'))
/** The beginning of what somebody wrote. A picture made of several signs is not cut in the middle. */
const beginning = (s: string): string => { const all = [...new Intl.Segmenter('en').segment(s)]; return all.length > 120 ? `${all.slice(0, 120).map((x) => x.segment).join('')}…` : s }

/** Why an approved version must not be used now, for whoever looks after it: others are told to ask them. */
const LICENSE_OVER = ['它的许可现在无效。', 'Its license is not valid now.'] as const, WHY_NOT: Record<string, readonly [zh: string, en: string]> = {
  revalidation_due: ['它到了复验日期，要重新检查。', 'The date for checking it again has come.'], expired: ['它写明的有效期已过。', 'It is past the date until which it holds.'], requirement_unavailable: ['它必须用到的一份内容现在不能用。', 'Something it needs cannot be used now.'],
  license_revoked: LICENSE_OVER, license_expired: LICENSE_OVER, license_not_started: LICENSE_OVER,
}

/** Kept as the reason where the page asks for none. */
const SEEN_ON_PAGE = '本人在页面上看过，认为没有问题。'
/** How many people one form invites. */
const INVITED = 20

/** What the service itself writes down a report for. Any other code is from whoever reported it, and stays as it is. */
const REPORTED: Record<string, readonly [zh: string, en: string]> = { conflict: ['两份说法不一样，留哪一份？', 'Two of them disagree. Which one stays?'], said_to_be_wrong: ['有同事说这条不对', 'A colleague says that this is wrong'], key_regression: ['有必须通过的用例没过', 'A case that must pass has failed'] }
/** Parts of a record that say how software reads it. */
const NOTATION = new Set(['input_schema', 'output_schema', 'template_rev', 'rubric_rev', 'definition_rev', 'source_digest'])

/** What the pages for doing something are put together from. */
export function pieces({ send, field, csrf }: PageKit) {
  const ours = (res: Response, zh: string): Html => inLang(res)(zh, saying(zh))
  const codeName = (res: Response, table: Record<string, string>, code: string): Text => (table[code] ? ours(res, table[code]) : code)
  const kindName = (res: Response, kind: string): Text => codeName(res, KINDS, kind)
  const statusName = (res: Response, s: string): Text => { const x = STATUS[s]; return x ? inLang(res)(...x) : s }
  /** A refusal or a note of ours in the language of the page, as it is where we have no other words for it. */
  const told = (res: Response, zh: string): Html => inLang(res)(zh, telling(zh) ?? zh) as Html
  const rights = (res: Response, p: Permission[]): Html => ofOurs(p.map((x) => ours(res, LABEL[x])), tagOf(res))
  const facts = (rows: [Html | string, unknown][]) => html`<div class="facts"><dl>${rows.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl></div>`
  const shown = (res: Response, v: Obj): Html => html`<div class="preview">${describe(v, '', tagOf(res))}</div>`
  /** What a person or client wrote, under the names of our fields. */
  const written = (res: Response, v: Obj, key: string): Html => html`<div class="preview">${describe(v, key, tagOf(res), 'record')}</div>`
  /** What somebody typed in several lines keeps them. */
  const said = (x: unknown): Html => html`<span class="said">${x}</span>`
  const more = (title: Text, body: Html, open = false): Html => html`<details${open && ' open'}><summary>${title}</summary>${body}</details>`
  const go = (res: Response, href: string, title: Text, note: Text): Html => html`<a class="go" href="${href}">${strong(title, tagOf(res))}<small>${note}</small></a>`
  /** The same for what only stands there to be looked up. */
  const quiet = (res: Response, href: string, title: Text, note: Text): Html => html`<p class="quiet"><a href="${href}">${html`${typeof title === 'string' ? theirs(title, tagOf(res)) : title}`}</a>${note && html`<br>${note}`}</p>`
  const option = (name: string, value: string, title: Text, was: string, note: Text = '') => html`<label class="option"><input type="radio" name="${name}" value="${value}" required${was === value && html` checked`}> ${title}${note && html`<small>${note}</small>`}</label>`
  const tick = (name: string, title: Text, was: string) => html`<label class="option"><input type="checkbox" name="${name}" value="yes"${was === 'yes' && html` checked`}> ${title}</label>`
  /** What ties a refusal to the field it is about: the reason stands above the field, is read out with it, and the page starts there. `here`: this is the form that was sent. */
  const wrong = (res: Response, tried: Tried | undefined, name: string, here = true): Wrong => {
    if (!here || !tried?.error || fieldOf(tried.error) !== name) return {}
    return { why: html`<p class="note" id="why">${refusal(res, tried.error)}</p>`, field: html` aria-invalid="true" aria-describedby="why" autofocus`, group: html` tabindex="-1" aria-describedby="why" autofocus` }
  }
  const words = (name: string, title: Text, was: string, max = 1000, w: Wrong = {}) => html`${w.why}<label class="field">${title}<textarea name="${name}" rows="4" maxlength="${max}" required${w.field}>${was}</textarea></label>`
  const line = (name: string, title: Text, was: string, o: { max: number; required?: boolean; note?: Text; hint?: string; wrong?: Wrong }) => html`${o.wrong?.why}<label class="field">${title}<input type="text" name="${name}" maxlength="${o.max}" autocomplete="off"${o.required && html` required`}${o.hint && html` placeholder="${o.hint}"`} value="${was}"${o.wrong?.field}>${o.note && html`<small>${o.note}</small>`}</label>`
  const group = (title: Text, body: Html, w: Wrong = {}) => html`${w.why}<fieldset${w.group}><legend>${title}</legend>${body}</fieldset>`
  const once = (): Html => html`<input type="hidden" name="once" value="${newId('page')}">`
  const refusal = (res: Response, why: AppError): Html => inLang(res)(why.message, problemOf(why.code, why.message))
  /** Why it was not done, above everything else on the page. The page starts here unless a field of it is what was wrong. */
  const notice = (res: Response, tried: Tried | undefined, page: Html): Html => {
    if (!tried?.error) return page
    const { error } = tried, t = inLang(res), d = (error.details ?? {}) as Obj, reasons = Array.isArray(d['reasons']) ? d['reasons'].map((x: Obj) => String(x['text'] ?? '')).filter(Boolean) as string[] : []
    return html`<div class="warn"${!page.text.includes(' id="why"') && html` tabindex="-1" autofocus`} role="alert"><p>${refusal(res, error)}</p>${!!reasons.length && html`<ul>${reasons.map((x) => html`<li>${ours(res, x)}</li>`)}</ul>`}${error.code === 'SENSITIVE_CONTENT' && html`<p>${t('常见原因：写了密码、密钥、本机文件路径或整段对话。', 'Usual reasons: a password, a key, a path on your computer or a whole conversation.')}</p>`}${error.message !== CHANGED && html`<p>${t('没有执行。', 'Nothing was done.')}</p>`}</div>${page}`
  }
  const pausedNotice = (res: Response): Html => html`<p class="warn" role="alert">${inLang(res)(STOPPED, problemOf('UNAVAILABLE', STOPPED))}</p>`
  /** The name of an organization at the head of a page. */
  const named = (res: Response, place: Place): Html => html`${place.name}${closingNote(place.closing, tagOf(res))}`
  const inOrg = (res: Response, place: Place): Html => { const name = strong(place.name, tagOf(res)); return html`<p>${inLang(res)(z`组织：${name}`, e`Organization: ${name}`)}</p>${closingNote(place.closing, tagOf(res))}` }
  /** In place of what only another person may do. */
  const alone = (res: Response, owner: boolean, place: Place, invited = 0, plain = false): Html => { const t = inLang(res); return html`<p>${t('现在组织里还没有第二位维护人。', 'This organization has no second maintainer yet.')} ${!!invited && html`<strong>${t(z`已邀请 ${invited} 位维护人，等对方加入。`, many(invited, e`1 maintainer is invited and has not joined yet.`, e`${invited} maintainers are invited and have not joined yet.`))}</strong>`} ${owner ? html`</p><p><a class="button${plain && ' plain'}" href="/do/invite/${place.id}">${t('邀请一位，或把一位成员设为维护人', 'Invite one, or make a member one')}</a>` : t('请所有者邀请一位，或把一位成员设为维护人。', 'Ask an owner to invite one, or to make a member one.')}</p>` }
  const choose = (res: Response, title: string, places: Place[], href: (id: string) => string): void => {
    const t = inLang(res)
    send(res, title, html`<p>${t('你在多个组织里都可以打开这一页。要打开哪一个？', 'You can open this page in several organizations. Which one?')}</p>${places.map((p) => go(res, href(p.id), p.name, ''))}`)
  }
  /** Runs `act`. When it is refused, the page comes back as it is now, with the reason and with what the person had entered. */
  const orAgain = async (req: Request, res: Response, again: (tried: Tried) => Promise<void>, act: () => Promise<void>): Promise<void> => {
    try { return await act() } catch (e) {
      if (!(e instanceof AppError) || ['INTERNAL', 'NOT_FOUND', 'UNAUTHENTICATED'].includes(e.code)) throw e
      res.status(e.status)
      return again({ error: e, was: (name) => field(req, name) })
    }
  }
  const taking = (req: Request) => ({ seen: field(req, 'seen'), once: field(req, 'once') })
  /** The heading of the second page: what will be done, by the name of the operation. */
  const checking = (res: Response, op: string): Html => { const zh = getOp(op)!.title, name = html`${inLang(res)(zh, TITLES[zh] ?? zh)}`; return inLang(res)(z`请核对：${name}`, e`Please check: ${name}`) }
  /** The second page of a step: all of what will be done, with the entries kept in the form. */
  function check(res: Response, me: WebSession, o: { title: Text; action: string; yes: Text; fields: [string, string][]; digest: string; body: Html; /** Something is gone afterwards. */ removes?: boolean | undefined }): void {
    const t = inLang(res)
    send(res, o.title, html`${o.body}<form method="post" action="${o.action}">${csrf(me)}${once()}<input type="hidden" name="seen" value="${o.digest}">${o.fields.map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
      <div class="actions${o.removes ? ' final' : ''}"><button${o.removes && html` class="plain"`} name="step" value="confirm">${o.yes}</button><button class="plain" name="step" value="edit">${t('返回修改', 'Go back and change')}</button></div></form>`)
  }
  const kept = (req: Request, names: (name: string) => boolean): [string, string][] => Object.keys(req.body as Obj).filter(names).map((n) => [n, field(req, n)])
  return { named, inOrg, ours, checking, told, codeName, kindName, statusName, rights, facts, shown, written, said, more, go, quiet, option, tick, words, line, group, wrong, once, refusal, notice, pausedNotice, alone, choose, orAgain, taking, check, kept }
}

export function actPages(env: Env, kit: PageKit): express.Router {
  const r = express.Router(), { send, field, signedIn, posted, csrf } = kit
  const parts = pieces(kit)
  const { named, inOrg, ours, checking, told, codeName, kindName, statusName, rights, facts, shown, written, said, more, go, quiet, option, tick, words, line, group, wrong, once, refusal, notice, pausedNotice, alone, choose, orAgain, taking, check, kept } = parts

  /** One line of the made-up example. */
  const made = (res: Response, of: keyof typeof EXAMPLE): Html => told(res, EXAMPLE[of])

  /** How a question stands, for keepers and for the person who asked. */
  const PENDING: Record<string, readonly [zh: string, en: string]> = { waiting: ['等待处理', 'waiting'], being_looked_at: ['有人正在处理', 'somebody is looking at it'], needs_more: ['等提问的人补充', 'waits for the person who asked'], answered: ['已经答复，还没有方法', 'answered, without a method so far'] }
  const ASKED: Record<string, readonly [zh: string, en: string]> = { ...PENDING, needs_more: ['需要你再看一下', 'needs another look from you'], answered: ['有答复', 'has an answer'] }

  const BECAME: Record<string, readonly [zh: string, en: string]> = {
    returned: ['已退回，改好后可以再提交', 'Sent back. You can improve it and submit it again'], rejected: ['没有被采纳，内容已删除', 'Not taken. Its content was deleted'],
    approved: ['已批准', 'Approved'], stopped: ['现在不能使用', 'It cannot be used now'], taken_over: ['负责人已经确认，现在已经生效', 'Whoever looks after it confirmed it. It is in force now'], proven: ['同事用过，都说有效，现在是“已验证”', 'Colleagues used it and said it worked. It is proven now'],
  }
  const STEPS = { decide: ['接受或退回', 'accept or send back'], check: ['请你检查', 'needs your check'], approve: ['检查通过了，可以批准', 'passed the check, ready to approve'],
    settle: ['都检查完了，还不能定，请你看看', 'everybody has checked it and it is still open, please take a look'], unready: ['检查通过了，但还不能批准，请看看还差什么', 'passed the check but cannot be approved yet, see what is missing'] } as const
  /** After something was decided: the next one that waits here, and only that one. Never a button for all of them. */
  const following = async (res: Response, me: WebSession, org: string, plain = false): Promise<Html | false> => {
    const n = await viewNext(env, me.userId, org), t = inLang(res)
    if (!n) return false
    const name = strong(n.title, tagOf(res))
    return html`<p>${t(z`下一项：${name}`, e`Next: ${name}`)}<br><span class="muted">${apart([kindName(res, n.kind), n.why ? told(res, n.why) : t(STEPS[n.step][0], STEPS[n.step][1])], tagOf(res))}</span></p><p><a class="button${plain && ' plain'}" href="/do/${n.page}">${t(z`继续处理下一项（还有 ${n.count} 项）`, many(n.count, e`Go on to the next one (1 waits)`, e`Go on to the next one (${n.count} wait)`))}</a></p>`
  }

  // ── What waits ────────────────────────────────────────────────────────────────────────────
  const FIRST_FEW = 50, LATELY = { asked: ['留下了问题', 'left a question'], added: ['补充了问题', 'added to a question'], answered: ['答复了问题', 'answered a question'], asked_back: ['追问了问题', 'asked back'], returned: ['退回了提案', 'sent a proposal back'], kept: ['留下了方法', 'kept a method'], shared: ['留下了表格或长文', 'kept a table or long text'], handed_in: ['交给了负责人决定', 'handed something in to be decided'], promised: ['答复了同事', 'answered a colleague'], requested: ['请同事决定', 'asked a colleague'], started: ['让一份内容开始使用', 'put something in use'], settled: ['在两份说法里留下了一份', 'chose which of two stays'], went_back: ['用回了旧版本', 'went back to an earlier version'], past_work: ['改了以前的工作要不要回头看', 'corrected whether earlier work has to be looked at again'] } as const
  /** One thing that waits. `act`: what its button says while it is the first of all. */
  interface Thing { href: string; title: Text; note: Text; act: string; facts?: Html }
  r.get(['/do', '/do/all/:org'], signedIn(async (req, res, me) => {
    const whole = req.params['org'] as string | undefined, { stopped, orgs, invitations: asked } = await viewWaiting(env, me.userId, whole), invitations = whole ? [] : asked, yes = whole ? null : await waitsCard(env, res, me), t = inLang(res), several = orgs.length > 1, told_ = whole ? null : await ownReports(env, res, me)
    // Not caught: without it "nothing is waiting" could be false.
    const team = whole ? undefined : await waitingForTeam(env, me.userId), ofTeam = TEAM[langOf(res)]
    const beside = (...all: (Text | false)[]) => apart(all, tagOf(res)), at = (id: string) => (several ? `/${id}` : ''), of = (o: Waiting, ...all: (Text | false)[]) => beside(several && o.place.name, ...all)
    // In the order of what should be done first, whichever organization it is in. What somebody only looks up stands further down.
    const lists: { o: Waiting; all: Thing[] }[] = [], add = <T>(from: (o: Waiting) => T[], show: (x: T, o: Waiting) => Thing): void => { for (const o of orgs) { const all = from(o); if (all.length) lists.push({ o, all: all.map((x) => show(x, o)) }) } }
    const toCheck = (v: Waiting['checks'][number], o: Waiting): Thing => ({ href: `/do/version/${v.ref}${at(o.place.id)}`, title: v.title, note: of(o, kindName(res, v.kind), v.waited ? t(z`请你检查，作者已经等了 ${v.waited} 天`, many(v.waited, e`needs your check, and its author has waited 1 day`, e`needs your check, and its author has waited ${v.waited} days`)) : t(...STEPS.check)), act: t('开始检查', 'Start the check') })
    const report = (r: Waiting['reports'][number], o: Waiting): Thing => ({ href: `/do/report/${r.id}`, title: r.title ?? r.ref, note: of(o, r.severity === 'critical' ? t('严重问题', 'Critical problem') : r.issue_type !== 'conflict' && t('使用反馈', 'Report from use'), Object.hasOwn(REPORTED, r.issue_type) ? t(...REPORTED[r.issue_type]!) : r.issue_type, day(r.day, tagOf(res))), act: r.issue_type === 'conflict' ? t('决定留哪一份', 'Decide which one stays') : t('处理这份反馈', 'Deal with this report') })
    add((o) => o.reports.filter((r) => r.severity === 'critical'), report)
    // Only this one person can answer it, so it comes before what others could do as well.
    const between = (r: Waiting['sent'][number], o: Waiting): Thing => ({ href: `/do/request/${r.id}`, title: brief(r.text), note: of(o, told(res, saysNews(r)), !!r.by && !r.news && t(z`最晚 ${when(r.by, tagOf(res))}`, e`by ${when(r.by, tagOf(res))}`)), act: r.mine ? t('看看答复', 'See the answer') : t('答复这件事', 'Answer it') })
    add((o) => o.requests, between)
    add((o) => o.sent.filter((r) => r.news), between)
    add((o) => o.held, (v, o) => ({ href: `/do/version/${v.ref}${at(o.place.id)}`, title: v.title, note: of(o, kindName(res, v.kind), t('有同事说它不对，已经暂停', 'a colleague said it is wrong, so it is held')), act: t('看看对不对', 'See whether it is right') }))
    add((o) => o.mine, (p, o) => ({ href: `/do/proposal/${p.id}`, title: p.title, note: of(o, kindName(res, p.kind), told(res, onlyOne(p.against))), act: t('决定留哪一份', 'Decide which one stays') }))
    add((o) => o.checks.filter((v) => v.waited), toCheck)
    add((o) => o.proposals, (p, o) => ({ href: `/do/proposal/${p.id}`, title: p.title, note: of(o, p.change ? t('修改建议', 'Suggested change') : t('新提案', 'New proposal'), kindName(res, p.kind), t(...STEPS.decide)), act: p.change ? t('处理这条修改建议', 'Decide on this change') : t('处理这份提案', 'Decide on this proposal') }))
    add((o) => o.checks.filter((v) => !v.waited), toCheck)
    add((o) => o.approvals, (v, o) => ({ href: `/do/version/${v.ref}${at(o.place.id)}`, title: v.title, note: of(o, kindName(res, v.kind), t(...STEPS.approve)), act: t('打开并批准', 'Open and approve it') }))
    add((o) => o.undecided, (v, o) => ({ href: `/do/version/${v.ref}${at(o.place.id)}`, title: v.title, note: of(o, kindName(res, v.kind), v.open ? t(...STEPS.settle) : t(...STEPS.unready)), act: t('看看还差什么', 'See what is missing') }))
    add((o) => o.questions, (q, o) => ({ href: `/do/question/${q.id}`, title: q.text, note: of(o, t('成员的问题', 'Question of a member'), day(q.day, tagOf(res)), q.status === 'being_looked_at' ? t('由你处理', 'you have taken it') : t('请你答复', 'needs an answer')), act: t('答复这个问题', 'Answer this question') }))
    add((o) => o.asked.filter((q) => q.status === 'needs_more'), (q, o) => ({ href: `/do/question/${q.id}`, title: q.text, note: of(o, t('你留下的问题', 'Questions you left'), t(...ASKED[q.status]!)), act: t('打开我的问题', 'Open my question') }))
    add((o) => o.follow, (f, o) => ({ href: `/do/report/${f.id}`, title: f.changed ?? f.id, note: of(o, t('请你说说后来怎样', 'please say how it went')), act: t('说说后来怎样', 'Say how it went') }))
    add((o) => o.reports.filter((r) => r.severity !== 'critical' && ![...o.held.map((v) => v.ref), ...o.corrected].includes(r.ref.slice(6))), report)
    add((o) => (o.unkept ? [o.unkept] : []), (n, o) => ({ href: `/do/people/${o.place.id}`, title: t(z`${n} 项内容没有人维护`, many(n, e`Nobody looks after 1 item`, e`Nobody looks after ${n} items`)), note: of(o, t('选一位维护人', 'choose somebody')), act: t('去选一位维护人', 'Choose a maintainer') }))
    add((o) => o.failed, (x, o) => ({ href: `/do/version/${x.ref}${at(o.place.id)}`, title: x.title, note: of(o, t('检查有结果了，请你看', 'Checked, for you to look at'), how(t, x.told)), act: t('看检查结果', 'See the result') }))
    const became = (x: Waiting['became'][number], o: Waiting): Thing => ({ href: `/do/proposal/${x.id}`, title: x.title ?? t(z`${day(x.sent, tagOf(res))} 提交的${kindName(res, x.kind)}`, e`${kindName(res, x.kind)} submitted on ${day(x.sent, tagOf(res))}`), note: of(o, t(...BECAME[x.stopped ? 'stopped' : x.became]!), !!x.reason && t(z`理由：${beginning(x.reason)}`, e`Reason: ${beginning(x.reason)}`)), act: t('看看要改什么', 'See what to change') })
    add((o) => o.became.filter((x) => x.became === 'returned'), became)
    // Outside of any organization, before and after those.
    const before: Thing[] = [...(team ? [{ href: '/do/team', title: ofTeam.line(team), note: '', act: ofTeam.act(team) }] : []), ...(yes?.now ? [{ ...yes.now, act: t('打开并确认', 'Open and confirm') }] : []),
      ...invitations.map((i): Thing => ({ href: `/do/join/${i.invitation_id}`, title: i.org_name, note: beside(t('你收到一份邀请', 'You have an invitation'), i.invited_by, i.invited_by_email ?? false), act: t('查看并加入', 'See it and join'), facts: facts([[t('邀请人', 'Invited by'), i.invited_by], [t('邀请人邮箱', 'Address of the inviter'), i.invited_by_email ?? t('没有记录', 'Not recorded')], [t('你的权限', 'Your permissions'), rights(res, i.permissions)], [t('邀请到期', 'Expires'), when(i.expires_at, tagOf(res))]]) }))]
    const after: Thing[] = told_?.turn ? [{ ...told_, act: t('看团队的答复', 'Read what the team says') }] : []
    // Whoever is alone can do one thing about what they sent themselves: find a second person.
    const lonely = (o: Waiting): boolean => o.alone && o.owner && !!o.own.length, stuck = !whole && !before.length && !lists.length && !after.length ? orgs.find((o) => lonely(o) && !o.invited) : undefined
    if (stuck) after.push({ href: `/do/invite/${stuck.place.id}`, title: t('现在组织里还没有第二位维护人。', 'This organization has no second maintainer yet.'), note: of(stuck, t('你提交的内容要由另一位维护人批准。', 'What you submitted has to be approved by another maintainer.')), act: t('邀请一位，或把一位成员设为维护人', 'Invite one, or make a member one') })
    const n = before.length + after.length + lists.reduce((sum, l) => sum + l.all.length, 0), first = whole ? undefined : before[0] ?? lists[0]?.all[0] ?? after[0], card = (x: Thing) => x !== first && go(res, x.href, x.title, x.note)
    /** The first of a long list, and how many there are. */
    const some = (o: Waiting, all: Thing[], show: (x: Thing) => Html | false): Html => html`${(whole ? all : all.slice(0, FIRST_FEW)).map(show)}${!whole && all.length > FIRST_FEW && html`<p>${of(o, t(z`共 ${all.length} 项，这里先列出 ${FIRST_FEW} 项。`, e`${all.length} in all. These are the first ${FIRST_FEW}.`))} <a href="/do/all/${o.place.id}">${t('看全部', 'See all')}</a></p>`}`
    const line = (x: Thing): Html => quiet(res, x.href, x.title, x.note), under = (title: string, from: (o: Waiting) => Thing[], more_?: (o: Waiting) => Html | false): Html | false => { const parts = orgs.map((o) => { const all = from(o); return !!all.length && html`${some(o, all, line)}${more_?.(o)}` }); return parts.some(Boolean) && html`<h2>${title}</h2>${parts}` }
    const mine = orgs.filter((o) => o.owner), feedback = !whole && env.platformFeedback === 'on' && mine.length ? (await viewConnections(env, me.userId)).orgs.filter((o) => o.owner && !o.closing?.over) : [], settings = html`${mine.map((o) => html`<h3>${o.place.name}</h3><div class="actions"><a class="button plain" href="/do/invite/${o.place.id}">${t('邀请成员、调整权限', 'Invite and set permissions')}</a> <a class="button plain" href="/do/people/${o.place.id}">${t('组织成员', 'Organization members')}</a></div>`)}
      ${!!feedback.length && html`<h3>${t('给 A2A.FUN 团队的反馈', 'Feedback for the A2A.FUN team')}</h3>${feedback.map((o) => feedbackSwitch(res, csrf(me), o, 'do'))}`}${told_ && !told_.turn && go(res, told_.href, told_.title, told_.note)}${team === 0 && html`<p class="links"><a href="/do/team">${ofTeam.title}</a></p>`}`
    send(res, t('等你处理的事', 'Waiting for you'), html`${stopped && pausedNotice(res)}${whole && inOrg(res, orgs[0]!.place)}
      ${first && html`<p>${n === 1 ? t('有 1 件事等你处理。', '1 thing waits for you.') : t(z`有 ${n} 件事等你处理，先做这一件。`, many(n, e`1 thing waits for you.`, e`${n} things wait for you. Start with this one.`))}</p><h2>${t('现在要做', 'Do this now')}</h2><div class="preview"><p>${strong(first.title, tagOf(res))}${first.note && html`<br><span class="muted">${first.note}</span>`}</p>${first.facts}<p><a class="button" href="${first.href}">${first.act}</a></p></div>`}
      ${!n && !yes?.later && !(whole && orgs.some((o) => o.closed)) && html`<p>${t('现在没有等你处理的事。', 'Nothing is waiting for you.')}</p>`}${!orgs.length && !invitations.length && html`<p>${t('你还没有加入任何组织。', 'You do not belong to any organization yet.')}</p>${howTo(tagOf(res), !n)}`}
      ${n > (first ? 1 : 0) && html`${first && html`<h2>${t('接下来', 'After that')}</h2>`}${before.map(card)}${lists.map(({ o, all }) => some(o, all, card))}${after.map(card)}`}
      ${orgs.map((o) => html`${!!o.later && html`<p>${of(o, t(z`还有 ${o.later} 个版本你检查过，这里没有逐个看能不能批准。`, many(o.later, e`You checked 1 more version. Whether it can be approved was not looked at here.`, e`You checked ${o.later} more versions. Whether they can be approved was not looked at here.`)))} <a href="/do/all/${o.place.id}">${t('看全部', 'See all')}</a></p>`}
        ${!!o.pending.length && more(of(o, t(z`其他还没有解决的问题（${o.pending.length}）`, e`Other open questions (${o.pending.length})`)), some(o, o.pending.map((q) => ({ href: `/do/question/${q.id}`, title: q.text, note: beside(day(q.day, tagOf(res)), !!PENDING[q.status] && t(...PENDING[q.status]!)), act: '' })), line))}`)}${yes?.later}
      ${orgs.filter((o) => o.empty || o.closed || !whole && o.place.closing).map((o) => html`<section><h2>${o.place.name}</h2>${!whole && closingNote(o.place.closing, tagOf(res))}${o.closed && !o.place.closing?.over && html`<p>${t('组织正在核对成员和授权，暂时只有所有者可以进入。', 'The organization is checking its members and authorizations. For now only owners can enter.')}</p>`}
        ${o.empty && html`<p>${t('这里还没有你可以使用的方法。', 'There is nothing here yet that you may use.')}</p>${firstMethod(tagOf(res))}${more(t('看一个例子', 'See an example'), html`${o.owner && html`<p>${t('可以先放三条：一个常用方法、一个容易犯的错、一个看起来不对但其实允许的例子。', 'Start with three things: a method you use often, a usual mistake, and a case that looks wrong but is allowed.')}</p>`}
          <p class="note"><strong>${made(res, 'label')}</strong></p>${facts([[t('方法', 'Method'), made(res, 'title')], [t('步骤', 'Steps'), made(res, 'steps')], [t('容易犯的错', 'Usual mistake'), made(res, 'usual_mistake')], [t('例外', 'Exception'), made(res, 'exception')]])}`)}${o.owner && html`<p class="links"><a href="/do/invite/${o.place.id}">${t('邀请成员、调整权限', 'Invite and set permissions')}</a></p>`}`}</section>`)}
      ${under(t('你留下的问题', 'Questions you left'), (o) => o.asked.filter((q) => q.status !== 'needs_more').map((q) => ({ href: `/do/question/${q.id}`, title: q.text, note: of(o, day(q.day, tagOf(res)), t(...ASKED[q.status]!)), act: '' })))}
      ${under(t('你请同事决定的事', 'What you asked colleagues'), (o) => o.sent.filter((r) => !r.news).map((r) => between(r, o)))}
      ${under(t('你提交的，等别人处理', 'Yours, waiting for somebody else'), (o) => o.own.map((x) => ({ href: x.id ? `/do/proposal/${x.id}` : `/do/version/${x.ref}${at(o.place.id)}`, title: x.title, note: of(o, x.id ? t('等另一位维护人接受', 'waits for another maintainer to accept it') : x.told ? how(t, x.told) : t('等别人检查并批准', 'waits for others to check and approve it')), act: '' })), (o) => o.alone && o !== stuck && alone(res, o.owner, o.place, o.invited, true))}
      ${under(t('你的提案后来怎样', 'What became of your proposals'), (o) => o.became.filter((x) => x.became !== 'returned').map((x) => became(x, o)))}
      ${!whole && orgs.some((o) => o.lately.length) && more(t('你的智能体最近替你做的', 'What your agents did for you lately'), html`<p>${t('这些是你在对话里说“好”以后，由智能体记录的。有不对的，点进去可以改或收回。', 'Your agents recorded these after you said yes in a conversation. If something is wrong, open it to change it or take it back.')}</p>${orgs.map((o) => o.lately.map((x) => quiet(res, ['asked', 'added', 'answered', 'asked_back'].includes(x.kind) ? `/do/question/${x.id}` : x.kind === 'promised' || x.kind === 'requested' ? `/do/request/${x.id}` : ['started', 'settled', 'went_back', 'past_work', 'shared'].includes(x.kind) ? `/do/version/${x.id}` : `/do/proposal/${x.id}`, x.title, of(o, t(LATELY[x.kind][0], LATELY[x.kind][1]), day(x.at, tagOf(res))))))}`)}
      ${!whole && !!settings.text.trim() && more(t('设置和记录', 'Settings and records'), settings)}`)
  }))

  // ── Inviting, and who may decide ──────────────────────────────────────────────────────────
  const LEVELS: Record<string, { gives: Permission[]; zh: string; en: string }> = {
    member: { gives: ['member'], zh: '可以查找和使用方法，也可以提交自己的方法。', en: 'Finds and uses methods, and can propose their own.' },
    maintainer: { gives: ['member', 'maintainer'], zh: '还可以接受提案、检查和批准。', en: 'Can also accept proposals, check and approve.' },
    owner: { gives: ['member', 'maintainer', 'owner'], zh: '还可以邀请和移除成员、导出组织的资料。', en: 'Can also invite and remove members, and export the organization\'s content.' },
  }
  const levels = (res: Response, name: string, was: string) => Object.entries(LEVELS).map(([k, l]) => option(name, k, ours(res, LABEL[k as Permission]), was, inLang(res)(l.zh, l.en)))
  const given = (level: string, name: string): Permission[] => (Object.hasOwn(LEVELS, level) ? LEVELS[level]!.gives : fail('INVALID', '请选择一种权限。', { field: name }))
  /** The text to pass on. A long press marks all of it, without a script. In a language of its own the English one is there as well, for somebody who reads another. */
  const toPassOn = (res: Response, i: Invitation, plain = true): Html => {
    const t = inLang(res), tag = tagOf(res), { who, org, link } = i, until = when(i.expires, tag), subject = t('邀请你加入 A2A.FUN', 'Invitation to A2A.FUN')
    const mine: Text = inSource(tag) ? t(i.text.zh, i.text.en) : i.email ? t(z`${who} 邀请你加入 A2A.FUN 上的「${org}」。请用 ${i.email} 登录，${until}前有效。打开链接查看并加入：${link}`, e`${who} invited you to join "${org}" on A2A.FUN. Sign in with ${i.email}. Valid until ${until}. Open the link to see it and join: ${link}`)
      : t(z`${who} 邀请你加入 A2A.FUN 上的「${org}」。请用你在 A2A.FUN 的账号登录，${until}前有效。打开链接查看并加入：${link}`, e`${who} invited you to join "${org}" on A2A.FUN. Sign in with your A2A.FUN account. Valid until ${until}. Open the link to see it and join: ${link}`)
    // In the languages of the source the line on how to ask is part of the text already.
    const all: Text = inSource(tag) ? mine : html`${mine}\n${t('想知道有没有事，对智能体说：', 'To hear whether anything needs you, ask your agent:')} ${t('有什么等我处理？', 'What is waiting for me?')}`
    return html`${copyable(res, all, 'person')}
      ${i.email && html`<p><a class="button${plain && ' plain'}" href="mailto:${encodeURIComponent(i.email).replace('%40', '@')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(String(all))}">${t('用我的邮件应用发送', 'Send with my mail app')}</a></p>`}
      ${inSource(tag) ? more(t('英文版（English）', 'Chinese version (中文)'), copyable(res, t(i.text.en, i.text.zh), 'person', tag === 'zh' ? 'en' : 'zh-CN')) : more(NAMES.en, copyable(res, i.text.en, 'person', 'en', 'ltr'))}`
  }
  /** Some apps for chatting open a link in a browser of their own, and some ways of signing in refuse that one. */
  const refusedThere = (res: Response): Html => html`<p class="note">${inLang(res)('如果对方在聊天应用里打开链接时不能登录，请让对方改用手机的浏览器打开这个链接。', 'If they open the link inside a chat app and sign-in is refused, ask them to open it in their phone\'s browser instead.')}</p>`
  async function invitePage(res: Response, me: WebSession, org: string | undefined, tried?: Tried, members = false): Promise<void> {
    const v = await viewInvite(env, me.userId, org), t = inLang(res), title = t('邀请成员、调整权限', 'Invite and set permissions')
    if ('choose' in v) return choose(res, title, v.choose, (id) => `/do/invite/${id}`)
    const was = (name: string, otherwise = '') => tried?.was(name) || otherwise, action = `/do/invite/${v.place.id}`, days = was('days', '3'), address = wrong(res, tried, 'email')
    // Two things can be done here, and one of the two buttons is the one to press: inviting, unless they are at the other already. That one is folded, with nothing chosen: who opens it to look must not raise anybody by one press.
    const other = !!tried && (!!was('member') || !address.why && !was('email'))
    send(res, title, notice(res, tried, html`${inOrg(res, v.place)}
      ${v.alone && html`<p>${t('组织里现在只有你能批准内容，而你不能批准自己提交的内容。请再邀请一位维护人，或把一位成员设为维护人。', 'You are the only one here who can approve content, and nobody can approve their own. Invite one more maintainer, or make a member one.')}</p>`}
      <h2>${t('邀请别人', 'Invite people')}</h2><form method="post" action="${action}">${csrf(me)}
        ${address.why}<label class="field">${t('对方的邮箱', 'Their email address')}<textarea name="email" rows="3" maxlength="4000" autocomplete="off" inputmode="email" required${address.field}>${was('email')}</textarea><small>${t(z`对方要用这个邮箱登录，所以请先问清楚用哪一个。可以一次写几个，每行一个，最多 ${INVITED} 个。`, e`They have to sign in with this address, so ask which one they use. You can enter several, one on each line, up to ${INVITED}.`)}</small></label>
        ${group(t('对方可以做什么', 'What they may do'), html`${levels(res, 'level', was('level', v.alone ? 'maintainer' : 'member'))}`, wrong(res, tried, 'level'))}
        <label class="field">${t('邀请多久有效', 'How long the invitation is valid')}<select name="days">${[3, 7, 30].map((d) => html`<option value="${d}"${String(d) === days && html` selected`}>${t(z`${d} 天`, many(d, e`1 day`, e`${d} days`))}</option>`)}</select></label>
        <div class="actions"><button${other && html` class="plain"`} name="step" value="invite">${t('下一步：核对', 'Next: look it over')}</button></div></form>
      ${!!v.invitations.length && html`<h2>${t('还没有接受的邀请', 'Invitations not accepted yet')}</h2>${refusedThere(res)}${v.invitations.map((i) => html`${facts([[t('邀请对象', 'Person invited'), i.recipient], [t('权限', 'Permissions'), rights(res, i.permissions)], [t('有效期至', 'Valid until'), when(i.expires, tagOf(res))]])}${more(t('要发给对方的文字', 'The text to send them'), toPassOn(res, i))}
        ${more(t('撤销这份邀请…', 'Withdraw this invitation…'), html`<form method="post" action="${action}">${csrf(me)}${once()}<input type="hidden" name="invitation" value="${i.id}"><p>${t('撤销后，对方不能再用它加入。', 'They can no longer join with it.')}</p><div class="actions"><button class="plain" name="step" value="revoke">${t('确定撤销', 'Yes, withdraw')}</button></div></form>`)}`)}`}
      <details${(other || members) && html` open`} id="members"><summary>${t('调整成员权限', 'Change a member\'s permissions')}…</summary>${v.members.length ? html`<form method="post" action="${action}">${csrf(me)}
        ${group(t('选择一位成员', 'Choose a member'), html`${v.members.map((m) => { const now = rights(res, m.permissions); return option('member', m.id, m.alias, was('member'), t(z`现在：${now}`, e`Now: ${now}`)) })}`, wrong(res, tried, 'member'))}${v.more && html`<p class="muted">${t('这里只列出前 100 位成员。', 'Only the first 100 members are listed here.')}</p>`}
        ${group(t('以后可以做什么', 'What they may do from now on'), html`${levels(res, 'new_level', was('new_level'))}`, wrong(res, tried, 'new_level'))}
        <div class="actions"><button${!other && html` class="plain"`} name="step" value="member">${t('下一步：核对', 'Next: look it over')}</button></div></form>` : html`<p>${t('组织里还没有其他成员。请先在上面邀请一位，并选“维护人”。', 'There are no other members yet. Invite somebody above and choose “Maintainer”.')}</p>`}</details>`))
  }
  /** All that is said about them is the same, so they stand on one sheet. It takes mere text, where a mark for the direction would be shown. */
  const inviteSheet = (res: Response, previews: Obj[], hours: number): Obj => {
    const t = inLang(res), n = hours / 24, long = String(Number.isInteger(n) ? t(z`${n} 天`, many(n, e`1 day`, e`${n} days`)) : t(z`${hours} 小时`, many(hours, e`1 hour`, e`${hours} hours`))).replace(/[\u200e\u200f]/g, '')
    const { '有效时间（小时）': _, ...sheet }: Obj = { ...previews[0]!, '邀请对象': previews.length === 1 ? previews[0]!['邀请对象'] : previews.map((x) => x['邀请对象']) }
    return { ...sheet, [t('有效', 'Valid for')]: long }
  }
  /** One person or several, on one page to look over. An address that is wrong is named there and left out. What is confirmed is done together. */
  async function inviting(req: Request, res: Response, me: WebSession, org: string, confirmed: boolean, hours: number): Promise<void> {
    const t = inLang(res), action = `/do/invite/${org}`, permissions = given(field(req, 'level'), 'level'), to = [...new Set(field(req, confirmed ? 'to' : 'email').split(/[\s,;，；、]+/).filter(Boolean).map((x) => x.toLowerCase()))]
    if (to.length > INVITED) return fail('INVALID', `一次最多邀请 ${INVITED} 位。请分几次邀请。`, { field: 'email' })
    const inputs: Obj[] = (to.length ? to : ['']).map((email) => ({ email, permissions, expires_in_hours: hours }))
    if (!confirmed) {
      const { good, bad, previews, digest } = await previewGood(env, me.userId, org, 'invite_member', inputs)
      if (!good.length) throw bad.get(0)!
      return check(res, me, { title: checking(res, 'invite_member'), action, digest, yes: good.length === 1 ? t('确认邀请', 'Yes, invite') : t(z`确认邀请这 ${good.length} 位`, e`Yes, invite these ${good.length}`), fields: [...kept(req, (n) => ['email', 'level', 'days'].includes(n)), ['to', good.map((n) => to[n]).join(' ')]],
        body: html`${!!bad.size && html`<div class="warn" tabindex="-1" autofocus role="alert"><p>${t('这些没有准备，其他的不受影响：', 'These were left out. The others are not affected:')}</p><ul>${[...bad].map(([n, why]) => { const says = refusal(res, why); return html`<li>${t(z`${to[n]}：${says}`, e`${to[n]}: ${says}`)}</li>` })}</ul></div>`}${!!bad.size && html`<h2>${t('会邀请', 'Will be invited')}</h2>`}${shown(res, inviteSheet(res, previews, hours))}` })
    }
    const { done } = await takeStep(env, me.userId, org, 'invite_member', inputs, taking(req)) as { done: Obj[] }
    return invited(res, me, org, done)
  }
  async function invited(res: Response, me: WebSession, org: string, done: Obj[]): Promise<void> {
    const t = inLang(res), one = done.length === 1, ready = await viewInvitations(env, me.userId, org, done.map((d) => d['invitation_id']))
    send(res, one ? t('还差一步：把邀请发给对方', 'One more step: send the invitation') : t('还差一步：把邀请发给每个人', 'One more step: send the invitations'), html`<p>${one ? t('邀请已经准备好。我们不会发送任何消息，请把下面的文字自己发给对方，用邮件或聊天都可以。', 'The invitation is ready. We send nothing ourselves: pass the text below on, by mail or chat.') : t(z`${done.length} 份邀请已经准备好。我们不会发送任何消息，请把下面的文字分别发给对应的人。每份只能由写明的那个邮箱使用。`, many(done.length, e`1 invitation is ready. We send nothing ourselves: pass the text on to the person it is for. It works only for the address it names.`, e`${done.length} invitations are ready. We send nothing ourselves: pass each text on to the person it is for. Each one works only for the address it names.`))}</p>
      ${ready.map((i) => html`${!one && html`<h2>${i.recipient}</h2>`}${toPassOn(res, i, !one)}`)}${refusedThere(res)}
      <p class="quiet"><a href="/do/invite/${org}">${t('再邀请一位', 'Invite another person')}</a></p>`)
  }
  r.get(['/do/invite', '/do/invite/:org'], signedIn(async (req, res, me) => invitePage(res, me, req.params['org'] as string | undefined, undefined, !!req.query['members'])))
  r.post('/do/invite/:org', ...posted(async (req, res, me) => {
    const org = String(req.params['org']), step = field(req, 'step'), t = inLang(res), action = `/do/invite/${org}`
    await orAgain(req, res, (tried) => invitePage(res, me, org, tried), async () => {
      if (step === 'edit') return invitePage(res, me, org, { was: (n) => field(req, n) })
      if (step === 'revoke') { await takeStep(env, me.userId, org, 'revoke_invite', { invitation_id: field(req, 'invitation') }, taking(req)); return res.redirect(303, action) }
      const member = step === 'member' || !!field(req, 'member')
      if (!['invite', 'member', 'confirm'].includes(step)) return fail('INVALID', '请选择要做什么。')
      if (member && !field(req, 'member')) return fail('INVALID', '请选择一位成员。', { field: 'member' })
      const days = Number(field(req, 'days'))
      if (!member) return inviting(req, res, me, org, step === 'confirm', ([3, 7, 30].includes(days) ? days : 3) * 24)
      const input: Obj = { user_id: field(req, 'member'), permissions: given(field(req, 'new_level'), 'new_level') }
      if (step !== 'confirm') {
        const { preview, digest } = await previewStep(env, me.userId, org, 'set_member_permissions', input)
        return check(res, me, { title: checking(res, 'set_member_permissions'), action, digest, yes: t('确认调整', 'Yes, change it'), fields: kept(req, (n) => ['member', 'new_level'].includes(n)), body: shown(res, preview) })
      }
      await takeStep(env, me.userId, org, 'set_member_permissions', input, taking(req))
      send(res, t('已调整', 'Changed'), html`<p>${t('新的权限已经生效，对方的智能体可以继续使用。如果对方用 A2A Companion，请新开会话重新选择组织。', 'The new permissions are in force, and their agents can go on. If they use the A2A Companion, they open a new session and choose the organization again.')}</p>${nothingMore(tagOf(res))}<p class="quiet"><a href="${action}">${t('返回邀请和成员', 'Back to people')}</a></p>`)
    })
  }, LONG_FORM))

  /** What it leads to, below the word for it. */
  const DECIDED: Record<string, readonly [zh: string, en: string]> = { accepted: ['下一步：要有人试用并检查，然后由维护人批准。', 'Next, somebody tries and checks it, and then a maintainer approves it.'], returned: ['对方可以修改后再提交。', 'They can improve it and submit it again.'], rejected: ['内容已经删除，不能恢复。', 'Its content is deleted for good.'] }
  // ── One proposal ──────────────────────────────────────────────────────────────────────────
  /** `done`: this person has just decided, so the page starts with that and with what comes next. */
  async function proposalPage(res: Response, me: WebSession, id: string, tried?: Tried, done = false): Promise<void> {
    const v = await viewProposal(env, me.userId, id), t = inLang(res), p = v.proposal, c = p['content'] as Obj | null; if (v.table) return res.redirect(303, `/do/version/${p['result_ref']}/${v.place.id}`)
    const change = p['purpose'] === 'change', open = p['status'] === 'submitted'
    const missing = (p['not_ready'] ?? []) as Obj[], was = (n: string) => tried?.was(n) ?? '', decided = done && !v.own && (p['status'] !== 'accepted' || v.became?.status === 'candidate') ? DECIDED[p['status'] as string] : undefined, status = String(p['status']), goesOn = !v.own && v.became?.status === 'candidate' && v.became.opens, next = !open && !v.own && await following(res, me, v.place.id, goesOn)
    const opens = !!v.became?.opens && html`<p><a class="button${!goesOn && ' plain'}" href="/do/version/${p['result_ref']}/${v.place.id}">${goesOn ? t('打开这个版本，检查和批准', 'Open this version to check and approve it') : t('打开这个版本', 'Open this version')}</a></p>`
    const because = html`<p>${t(z`处理理由：${said(p['reason'])}`, e`Reason given: ${said(p['reason'])}`)}${p['by_agent'] && html`<br><small class="muted">${t('由智能体代为记录', 'recorded by an agent')}</small>`}</p>`, sentBack = v.own && p['status'] === 'returned'
    /** What only the person who sent it can do about it. It stands before the content. */
    const theirs_ = html`${sentBack && html`${p['reason'] && because}<p class="note">${t('修改以后可以再提交。对你的智能体说：“按退回的理由修改这份提案，再共享给组织”。', 'You can improve it and submit again. Tell your agent: “Change this proposal as the reason says and share it with the organization again”.')}</p><p class="muted">${t('如果已经用别的标题重新提交，或者不想再改了，对你的智能体说：“撤回这份提案”。它就不再列在这里，内容也会删除。', 'If you submitted it again under another title, or do not want to change it any more, tell your agent: “Withdraw this proposal”. Then it is no longer listed, and its content is deleted.')}</p>`}${open && v.own && html`${!!missing.length && html`<p>${told(res, UNFINISHED)}</p>${shown(res, { not_ready: missing })}`}${v.alone ? alone(res, v.owner, v.place) : v.nobody && !missing.length && html`<p>${told(res, NOBODY)}</p>`}`}`
    /** First which of the three, then only what that one takes. None is green beforehand, and the one that deletes never is. */
    const decide = (): Html => {
      const WAYS: [way: string, title: string, leads: string, ask: string][] = [...(missing.length || v.moved ? [] : [['accept', t('接受', 'Accept'), t('接受以后，还要有人检查并批准，同事才能找到它。', 'After you accept it, somebody still has to check and approve it before colleagues can find it.'), t('为什么接受（一句话就可以）', 'Why you accept it (one sentence is enough)')] as [string, string, string, string]]),
        ['return', t('退回修改', 'Send back'), t('对方可以修改后再提交。', 'They can improve it and submit it again.'), t('写给提交人：哪里需要改', 'For the person who sent it: what has to change')], ['reject', t('拒绝并删除内容', 'Reject and delete'), t('内容会删除，不能恢复。', 'Its content will be deleted for good.'), t('写给提交人：为什么拒绝', 'For the person who sent it: why you reject it')]]
      return html`<div class="ways">${group(t('这份要怎么处理？', 'What should happen with this one?'), html`${WAYS.map(([way, title, leads]) => html`<label class="option"><input type="radio" name="way" value="${way}"${was('decision') === way && html` checked`}> ${title}<small>${leads}</small></label>`)}`)}${WAYS.map(([way, title, , ask]) => { const here = was('decision') === way; return html`<div class="way-${way}"><h3>${title}</h3><form method="post">${csrf(me)}${once()}<input type="hidden" name="seen" value="${v.digest}"><input type="hidden" name="version" value="${p['version']}">
          ${way !== 'accept' && change && group(t('主要原因', 'Main reason'), html`${Object.keys(WORDS['reason_code']!).map((k) => option('reason_code', k, codeName(res, WORDS['reason_code']!, k), here ? was('reason_code') : ''))}`, wrong(res, tried, 'reason_code', here))}${words('reason', ask, here ? was('reason') : '', 1000, wrong(res, tried, 'reason', here))}<div class="actions"><button${way === 'reject' && html` class="plain"`} name="decision" value="${way}">${title}</button></div></form></div>` })}</div>`
    }
    const task = open && (v.own ? !missing.length && !v.alone && !v.nobody && t('你不用做什么，等别人处理就好。', 'There is nothing for you to do. It waits for somebody else.') : !v.decides ? t('这条提案由维护人或指定的检查人处理，你不用做什么。', 'A maintainer or the chosen reviewer decides on this. There is nothing for you to do.') : v.moved ? ours(res, v.moved) : missing.length ? t('内容还不完整。看一下还缺什么，然后在最下面退回。', 'It is incomplete. See what is missing, then send it back at the end of the page.') : t('先看完内容，再到最下面决定：接受，或者退回。', 'Read it first, then decide at the end of the page: accept it or send it back.'))
    const shownEarly = v.early && !v.own && html`<p class="quiet">${t('同事已经看得到这条改法，标着还没确认。', 'Colleagues are shown this correction already, marked as not confirmed yet.')}</p>`
    const before = c?.['stops_base'] as { why: string; past_work?: string } | undefined, wrongOne = open && !!before && html`<p class="note">${v.own ? t(z`你写的理由，为什么旧的不对：${said(before.why)}`, e`Why the old one is wrong, as you wrote it: ${said(before.why)}`) : t(z`提交人说旧的不对：${said(before.why)}`, e`Whoever sent this says that the old one is wrong: ${said(before.why)}`)}${v.start === 'confirm' && !v.own && !v.later && html`<br>${before.past_work === 'not_affected' ? ours(res, PAST_WORDS.not_affected) : t('换成新的以后，会提醒用过旧版本的同事。', 'Once the new one is in use, colleagues who used the old one are told.')}`}</p>`
    // Hardly any agent can name the origin, so that it is unknown says nothing about this one in particular. What else speaks against it stands in the open.
    const UNSURE = 'origin_unknown', flags = ((p['flags'] ?? []) as string[]).filter((f) => f !== UNSURE), unsure = ((p['flags'] ?? []) as string[]).filter((f) => f === UNSURE)
    const facts_ = html`
      ${facts([[t('组织', 'Organization'), named(res, v.place)], ...(p['title'] || p['status'] !== 'accepted' ? [[t('标题', 'Title'), strong(p['title'] ?? html`${t('内容已删除', 'The content was deleted')}`, tagOf(res))] as [string, Html]] : []), [t('类型', 'Type'), kindName(res, p['kind'])], [t('提交人', 'Submitted by'), p['submitter'] ?? t('先不显示，让你只看内容来判断', 'Not shown yet, so that you judge the content alone')], [t('可见范围', 'Who can see it'), codeName(res, AUDIENCES, p['audience'] as Audience)], ...(v.chosen ? [[t('谁能看到这一版', 'Who can read this version'), readers(res, v.chosen)], ...(v.chosen.reviewer ? [[t('指定检查人', 'Chosen reviewer'), v.chosen.reviewer]] : [])] as [string, Text][] : []), ...(p['export_allowed'] ? [[t('允许导出', 'Export allowed'), t('是，可以带出组织', 'Yes, it may be taken out of the organization')] as [string, string]] : []), [t('状态', 'Status'), statusName(res, p['status'])]])}
      ${((p['notices'] ?? []) as string[]).map((x) => html`<p class="note">${told(res, x)}</p>`)}${!sentBack && p['reason'] && because}${v.became && html`<p>${v.became.status === 'candidate' ? t('下一步：要有人试用并检查，然后由维护人批准。', 'Next, somebody tries and checks it, and then a maintainer approves it.') : !v.became.usable ? t('现在不要使用这个版本。', 'Do not use this version now.') : v.became.first ? t('同事现在就能用。它是新方法，不需要别人批准。', 'Colleagues can use it now. It is a new method and needs no approval.') : t(z`这个版本现在：${statusName(res, v.became.status)}。`, e`This version now: ${statusName(res, v.became.status)}.`)}</p>${!decided && opens}`}
      ${wrongOne}${shownEarly}${c?.['payload'] && html`${altered(res, change ? p['diff'] ?? [] : [], c['change'])}<h2>${change ? t('修改后的完整内容', 'Everything after the change') : t('完整内容', 'All of the content')}</h2>${content(res, c)}`}
      ${!!(flags.length || p['contradicts']?.length || p['missing_regression_refs']?.length) && html`<h2>${t('请特别留意', 'Look closely at')}</h2>${shown(res, { ...(flags.length ? { flags } : {}), ...(p['contradicts']?.length ? { contradicts: p['contradicts'] } : {}), ...(p['missing_regression_refs']?.length ? { regression_refs: p['missing_regression_refs'] } : {}) })}`}
      ${more(t('技术信息', 'Technical details'), shown(res, { asset_id: p['asset_id'], ...(p['base_revision'] === null ? {} : { base_revision: p['base_revision'] }), license_id: p['license_id'], export_allowed: p['export_allowed'], ...(p['source_ref'] ? { source_ref: p['source_ref'] } : {}), ...(unsure.length ? { flags: unsure } : {}), digest: p['digest'] }))}`
    const all = html`${facts_}
      ${v.start ? html`${v.ends && shown(res, v.ends.shown)}${startForm(res, me, `/do/proposal/${id}`, v.start, p['base_revision'] > 0, v.later, v.ends?.refs)}${!v.own && v.decides && more(t('退回、拒绝，或者先检查再批准…', 'Send back, reject, or have it checked first…'), decide())}` : open && v.own ? html`<p class="warn">${ours(res, OWN_WORK)}</p>` : open && v.decides && html`
        <h2>${t('你的决定', 'Your decision')}</h2>${!!missing.length && html`<p>${t('内容还不完整，不能接受。请退回，并说明要补充什么：', 'It is incomplete and cannot be accepted. Send it back and say what to add:')}</p>${shown(res, { not_ready: missing })}`}${decide()}`}${v.undo && more(t('退回错了？收回…', 'Sent back by mistake? Undo it…'), html`<p>${t('收回以后，它重新等人处理。对方已经看过的理由收不回来。', 'It then waits for a decision again. What they have already read of the reason cannot be called back.')}</p><form method="post">${csrf(me)}${once()}<div class="actions"><button class="plain" name="step" value="undo">${t('收回这次退回', 'Undo it')}</button></div></form>`)}${!decided && next}`
    const swap = v.start === 'confirm' && p['base_revision'] > 0
    send(res, decided ? statusName(res, status) : v.start ? swap ? t(z`把“${strong(p['title'], tagOf(res))}”换成新的吗？`, e`Replace “${strong(p['title'], tagOf(res))}” with the new one?`) : startHead(res, v.start, p['base_revision'] > 0, v.later) : v.own ? t('你的提案', 'Your proposal') : !open ? t('查看提案', 'A proposal') : change ? t('处理修改建议', 'Decide on a suggested change') : t('处理提案', 'Decide on a proposal'), notice(res, tried, decided ? html`<div class="note" role="status"><p>${p['title'] && html`${strong(p['title'], tagOf(res))}<br>`}${t(...decided)}</p></div>${goesOn && opens}${next || !goesOn && nothingMore(tagOf(res))}${more(t('看这份提案', 'See this proposal'), all)}`
      : swap ? html`${v.later && START(res, 'confirm', v.own, true, true)}${wrongOne}${v.ends && shown(res, v.ends.shown)}${altered(res, p['diff'] ?? [], c?.['change'])}${startForm(res, me, `/do/proposal/${id}`, 'confirm', true)}${more(t('看完整内容和其他信息', 'Read all of it and what else there is to know'), html`${!v.later && START(res, 'confirm', v.own, true)}${facts_}`)}${!v.own && v.decides && more(t('退回、拒绝，或者先检查再批准…', 'Send back, reject, or have it checked first…'), decide())}`
      : html`${v.start ? START(res, v.start, v.own, p['base_revision'] > 0, v.later) : task && html`<p>${task}</p>`}${!v.start && theirs_}${all}`))
  }
  /** Everybody who gets to read it once it is accepted: whoever was chosen, and whoever has access to all versions anyway. */
  const readers = (res: Response, c: NonNullable<ProposalView['chosen']>): Html => {
    const t = inLang(res), names = [...c.readers, ...c.standing], also = c.unnamed && t('另外，已有成员可以看这项内容的全部版本，也会看到这一版。', 'Also, some members already have access to all versions of this and will see this one too.')
    return html`${names.length ? inARow(names, tagOf(res)) : t('指定的读者都已离开组织。', 'Everybody who was chosen has left the organization.')}${also && html`<br>${also}`}`
  }
  /** What a change alters and why, before all of it. `base`: the version it is compared with. */
  const altered = (res: Response, diff: Obj[], why: Obj | null | undefined, base?: string | null): Html => {
    const t = inLang(res)
    const one = diff.length === 1 && /(^|\.)statement$/.test(String(diff[0]!['field'])) && typeof diff[0]!['before'] === 'string' && typeof diff[0]!['after'] === 'string' && diff[0]!
    return html`${one ? html`${base && html`<p class="muted">${t(z`和 ${base} 相比`, e`Compared with ${base}`)}</p>`}${shown(res, { before: one['before'], after: one['after'] })}` : !!diff.length && html`<h2>${t('改了什么', 'What changes')}</h2>${base && html`<p class="muted">${t(z`和 ${base} 相比`, e`Compared with ${base}`)}</p>`}${shown(res, { diff })}`}${why && html`<h2>${t('为什么要改', 'Why')}</h2>${shown(res, { change: why })}`}`
  }
  /** All of it, in the open: first what people read, last the notation that only agents need, since something odd could hide there too. */
  const content = (res: Response, c: Obj): Html => {
    const t = inLang(res), details = Object.entries((c['details'] ?? {}) as Obj), readable = Object.fromEntries(details.filter(([k]) => !NOTATION.has(k))), notation = Object.fromEntries(details.filter(([k]) => NOTATION.has(k))), any = (o: Obj) => !!Object.keys(o).length
    return html`${written(res, c['payload'], 'payload')}${any(readable) && html`<h3>${t('补充信息', 'More about it')}</h3>${written(res, readable, 'details')}`}${any(c['applicability'] ?? {}) && html`<h3>${t('适用范围', 'Applies to')}</h3>${written(res, c['applicability'], 'applicability')}`}
      ${any(notation) && html`<h3>${t('给智能体用的格式', 'Formats for agents')}</h3><p class="muted">${t('不熟悉这些写法没有关系。只要留意里面有没有奇怪的内容。', 'You need not know this notation. Just look out for anything odd in it.')}</p>${written(res, notation, 'details')}`}`
  }
  r.get('/do/proposal/:id', signedIn(async (req, res, me) => proposalPage(res, me, String(req.params['id']))))
  r.get('/do/proposal/:id/done', signedIn(async (req, res, me) => proposalPage(res, me, String(req.params['id']), undefined, true)))
  r.post('/do/proposal/:id', ...posted(async (req, res, me) => {
    const id = String(req.params['id'])
    await orAgain(req, res, (tried) => proposalPage(res, me, id, tried), async () => {
      if (field(req, 'step') === 'start') { const { place, ends } = await viewProposal(env, me.userId, id); if ((ends?.refs ?? '') !== field(req, 'ends')) return fail('CONFLICT', CHANGED); const out = await takeStep(env, me.userId, place.id, 'start_use', { submission_id: id }, taking(req)); return inUseNow(res, me, place.id, out) }
      if (field(req, 'step') === 'undo') { const { place } = await viewProposal(env, me.userId, id); await takeStep(env, me.userId, place.id, 'undo_return', { submission_id: id }, taking(req)); return res.redirect(303, `/do/proposal/${id}`) }
      const decision = field(req, 'decision'), code = field(req, 'reason_code'), { place } = await viewProposal(env, me.userId, id)
      if (!['accept', 'return', 'reject'].includes(decision)) return fail('INVALID', '请选择要做什么。')
      const done = await takeStep(env, me.userId, place.id, 'resolve_submission', { submission_id: id, expected_version: Number(field(req, 'version')), decision, reason: field(req, 'reason').trim(), ...(code && decision !== 'accept' ? { reason_code: code } : {}) }, taking(req))
      // Whoever can go on with the check goes there at once, without a page in between that only says so.
      const next = done['ref'] ? await viewVersion(env, me.userId, done['ref'], place.id).catch(() => null) : null
      res.redirect(303, next && 'check' in next && next.check ? `/do/version/${done['ref']}/${place.id}/accepted` : `/do/proposal/${id}/done`)
    })
  }, LONG_FORM))

  // ── One version: the check, then the approval ─────────────────────────────────────────────
  const RESULTS = { pass: ['通过', 'Passed'], fail: ['没通过', 'Failed'], not_run: ['还没有试', 'Not tried yet'] } as const
  /** `verdict` as people say it. The last one also stops the version for good. */
  const VERDICTS: Record<string, { verdict: 'pass' | 'fail'; hard: boolean }> = { pass: { verdict: 'pass', hard: false }, fail: { verdict: 'fail', hard: false }, never: { verdict: 'fail', hard: true } }
  const VERDICT_WORDS: Record<string, (t: InLang) => string> = { pass: (t) => t('通过', 'It passes'), fail: (t) => t('没通过，需要修改', 'It does not pass and needs changes'), never: (t) => t('没通过，而且有绝对不能接受的问题', 'It does not pass, and something in it is unacceptable') }
  /** Two people who name one example alike mean the same one, and a reference that somebody hands out stays as it is. */
  const sampleOf = (name: string): string => { const s = name.normalize('NFKC').trim().replace(/\s+/g, ' '); return /^[A-Za-z0-9:_.-]{3,100}$/.test(s) ? s : `text:${sha256(s.toLowerCase()).slice(0, 40)}` }

  const MET = { pass: ['符合', 'Met'], fail: ['不符合', 'Not met'], not_run: ['没核对', 'Not checked'] } as const
  /** Step one: what somebody says about it who really tried it. */
  function checkFields(res: Response, k: Check, was: (n: string) => string, before: Tried | undefined, late = false): Html {
    const t = inLang(res), again = k.open[0], bad = (name: string) => wrong(res, before, name), tried = (name: string, title: Text, table: Record<string, readonly [string, string]> = RESULTS) => group(title, html`<div class="row">${Object.entries(table).map(([x, [zh, en]]) => option(name, x, t(zh, en), was(name)))}</div>`)
    return html`<p>${again ? t('还有必须通过的用例，需要你也独立试一次。', 'Some cases must pass and need your own independent try as well.') : late ? t('请真正试用一次，再写下你的结论。', 'Really try it once, then give your verdict.') : t('请真正试用一次，再写下你的结论。提交之前，这里不说明别人有没有检查过。', 'Really try it once, then give your verdict. Until you do, this page does not say whether anybody else has checked it.')}</p>
        ${k.general ? html`<input type="hidden" name="rubric" value="${STANDARD.ref}"><h3>${t('按这几条检查', 'Check these points')}</h3><p class="note">${t(z`组织还没有适用的判断标准，所以先用${general(res)}。它${t(STANDARD.note.zh, STANDARD.note.en)}`, e`The organization has no standard yet that fits, so this uses the general review standard. ${t(STANDARD.note.zh, STANDARD.note.en)}`)}</p>${STANDARD.points.map((p, n) => tried(`point:${n + 1}`, html`${n + 1}. ${t(p.zh, p.en)}`, MET))}` : html`
        ${group(t('按哪条标准检查', 'Which standard you judge by'), html`${k.rubrics.map((x) => html`${option('rubric', x.ref, x.title, was('rubric') || (k.rubrics.length === 1 ? x.ref : ''))}${more(t('看这条标准', 'Read this standard'), written(res, x.content, 'payload'))}`)}`, bad('rubric'))}`}
        ${again ? html`<input type="hidden" name="open_sample" value="${again.sample}">${again.ids.map((id) => tried(`open:${id}`, id))}` : line('sample', t('你用哪个真实例子试的', 'Which real example you tried it on'), was('sample'), { max: 100, required: true, note: t('写一个简短的名称，例如“春节片头第 3 版”。不要写客户的私人信息。', 'A short name, such as “New Year opener, version 3”. No private details of customers.'), wrong: bad('sample') })}
        ${!again && !!k.known.length && html`<h3>${t('以前出过错的例子，请也试一次', 'Examples that went wrong before: try these too')}</h3>${k.known.map((x) => tried(`known:${x.ref}`, x.title))}`}
        ${group(t('你的结论', 'Your verdict'), html`${Object.entries(VERDICT_WORDS).map(([x, words_]) => option('verdict', x, words_(t), was('verdict'), x === 'never' ? t('这个版本以后不能再使用，也不能撤销。', 'This version can never be used. This cannot be undone.') : ''))}`, bad('verdict'))}
        ${words('reasons', t('理由：你看到了什么', 'Reasons: what you saw'), was('reasons'), 4000, bad('reasons'))}
        <fieldset><legend>${t('符合就勾选', 'Tick what is true')}</legend>${!late && tick('blind', t('我事先不知道作者是谁，也没有听过别人的评价', 'I did not know who wrote it or what others think of it'), was('blind'))}${tick('holdout', t('制作这份内容时，没有用过我试的这个例子', 'My example was not used when this was made'), was('holdout'))}</fieldset>`
  }
  /** The title of STANDARD, written out so that the catalogues know it. */
  const general = (res: Response): string => inLang(res)('通用检查标准', 'General review standard')
  const canCheck = (k: Check): boolean => k.general || !!k.rubrics.length
  /** The check, and for a maintainer who may do both the approval as well: one form, two parts, one button for the two together and one for the check alone. */
  function checkPart(res: Response, me: WebSession, k: Check, both: Obj | null, steps: boolean, action: string, was: (n: string) => string, tried: Tried | undefined, late = false): Html {
    const t = inLang(res), missing = (both?.['missing'] ?? []) as Obj[], title = html`<h2 id="check">${steps ? t('第一步：你的检查', 'Step 1: your check') : t('你的检查', 'Your check')}</h2>`
    if (!canCheck(k)) return html`${title}<p>${t('要按一条判断标准来检查，但现在没有适用的标准，所以不能登记。', 'A check needs a standard to judge by, and there is none now that fits. So it cannot be recorded.')}</p>${k.why && html`<p>${ours(res, k.why)}</p>`}<p>${t('可以先对你的智能体说：“把我们判断好坏的标准共享给组织”。标准经过检查和批准后，再回到这里。', 'First tell your agent: “Share our standard for good work with the organization”. Come back here once it is checked and approved.')}</p>`
    if (!both || missing.length) return html`${title}<form method="post" action="${action}">${csrf(me)}${checkFields(res, k, was, tried, late)}<div class="actions"><button${late && html` class="plain"`} name="step" value="review">${t('下一步：核对', 'Next: look it over')}</button></div></form>${!!missing.length && html`<h2 id="approve">${t('第二步：批准', 'Step 2: approve')}</h2><p>${t('还不能批准：', 'It cannot be approved yet:')}</p><ul>${missing.map((m) => html`<li>${ours(res, m['text'])}</li>`)}</ul>`}`
    const why = wrong(res, tried, 'reason')
    // The key on a phone's keyboard that sends a form presses its first button. That one only leads to the page for looking it over.
    return html`<form class="both" method="post" action="${action}">${csrf(me)}${once()}<input type="hidden" name="seen" value="${both['digest']}"><button hidden name="step" value="review"></button>${title}${checkFields(res, k, was, tried)}
      <div class="passed"><h2 id="approve">${t('第二步：批准', 'Step 2: approve')}</h2>${shown(res, { ...both['does'], ...(both['notices'].length ? { 注意: both['notices'] } : {}) })}
      ${why.why}<label class="field">${t('为什么批准（可以不写）', 'Why you approve it (optional)')}<textarea name="reason" rows="2" maxlength="1000"${why.field}>${was('reason')}</textarea><small>${t(`不写就记为：${BY_CHECK}`, 'If you leave it empty, your own check is recorded as the reason.')}</small></label>
      <p class="note">${t('“登记我的检查并批准”会把两步一起完成。如果别人的检查提出了问题，就只登记你的检查，先不批准。', '“Record my check and approve” does both steps. If somebody else\'s check raised a problem, only your check is recorded and the approval waits.')}</p></div>
      <div class="actions"><button class="passed" name="step" value="both">${t('登记我的检查并批准', 'Record my check and approve')}</button><button class="plain alone" name="step" value="review">${t('只登记我的检查', 'Only record my check')}</button></div></form>`
  }
  /** After an approval: what those people can do now for whom it is. What only some may open is found by no ordinary agent. */
  const nowOpen = async (res: Response, me: WebSession, ref: string, org: string): Promise<Html> => {
    const v = await viewVersion(env, me.userId, ref, org), t = inLang(res), scope = 'version' in v ? v.version['scope'] : 'org', next = await following(res, me, org), says = scope === 'restricted' ? html`<p>${t('可以打开它的人，现在能在这个网站上看。智能体只能通过 A2A Companion 读取。', 'The people who may open it can now see it on this website. An agent can read it only through the A2A Companion.')}</p><p>${t('我们不会发送通知，请自己把这个地址发给对方：', 'We send no message, so send them this address yourself:')}<br><code>${env.appOrigin}/do/version/${ref}/${org}</code></p>`
      : html`<p>${scope === 'callable' ? t('全员现在能找到它的标题、输入和输出要求，步骤仍只给维护人和审核人。目前还不能使用。', 'Everyone can now find its title and what goes in and comes out. The steps stay with maintainers and reviewers. It cannot be used yet.') : 'plan' in v && v.plan?.starts ? told(res, v.plan.starts) : t('可以看到它的同事，现在就能找到并使用它。', 'Colleagues who may see it can now find and use it.')}</p>`
    // Where they still have to tell somebody themselves, it is not all done.
    return html`${says}${next || scope === 'org' && nothingMore(tagOf(res))}<p class="quiet"><a href="/do/version/${ref}/${org}">${t('打开这个版本', 'Open this version')}</a></p>`
  }
  const BY_CHECK = '我自己检查通过，理由见我的检查。'
  /** Step two. `a` holds what will be approved, or what is still missing. */
  function approvePart(res: Response, me: WebSession, a: NonNullable<Approval>, above: boolean, action: string, tried: Tried | undefined): Html {
    const t = inLang(res)
    if ('missing' in a) return html`<p>${t('还不能批准：', 'It cannot be approved yet:')}</p><ul>${a.missing.map((m) => html`<li>${ours(res, m.text)}</li>`)}</ul>`
    // The content stands above in full, and mostly the checks as well. The digest covers all of it all the same.
    const { 版本: _, 标题: __, 作者: ___, 内容: ____, 补充信息: _____, 独立复验, 复验日期, ...rest } = a.preview
    return html`${!above && html`<h3>${t('别人检查后这样说', 'What others said after checking')}</h3>${(独立复验 as Obj[]).map((o) => html`<div class="preview"><p>${said(o['理由'])}</p></div>`)}`}${shown(res, { ...rest, ...(复验日期 === '没有设置' ? {} : { 复验日期 }) })}<form method="post" action="${action}">${csrf(me)}${once()}<input type="hidden" name="seen" value="${a.digest}">${words('reason', t('为什么批准（一句话就可以）', 'Why you approve it (one sentence is enough)'), tried?.was('reason') ?? '', 1000, wrong(res, tried, 'reason'))}
      <div class="actions"><button name="step" value="approve">${t('批准', 'Approve')}</button></div></form>`
  }
  const FIRST_USE: Record<string, readonly [zh: string, en: string]> = { confirmed: ['由负责人本人确认，没有第二个人检查过', 'Confirmed by whoever looks after it. No second person checked it'], taken_over: ['同事提出，由负责人确认，没有经过独立检查', 'Proposed by a colleague and confirmed by whoever looks after it. Nobody checked it independently'], new: ['新方法，还没有验证', 'New, not yet verified'], proven: ['已验证：同事用过，都说有效', 'Proven: colleagues used it and said it worked'], held: ['已经暂停', 'Held'], ended: ['已经停用', 'No longer in use'] }
  type Way = 'first' | 'confirm' | false
  const START = (res: Response, way: Way, own: boolean, change: boolean, later = false): Html => { const t = inLang(res); return way === 'confirm' ? html`<p>${later && change ? t('这份内容由你负责。你确认后，旧的一直用到新的生效那天，到时自动换成新的。', 'You look after this. After your yes the old one is used until the day on which the new one starts, and is then replaced by itself.') : later ? t('这份内容由你负责。你确认后，到它写明的那天生效。', 'You look after this. After your yes it is in force from the day it names.') : change ? t('这份内容由你负责。你确认后，旧的马上换成新的。', 'You look after this. After your yes the new one takes the place of the old one at once.') : t('这份内容由你负责。你确认后马上生效。', 'You look after this. After your yes it is in force at once.')}</p><p class="muted">${own ? t('同事会看到：由负责人本人确认，没有第二个人检查过。', 'Colleagues see that whoever looks after it confirmed it and that no second person checked it.') : t('同事会看到：同事提出，由负责人确认，没有经过独立检查。', 'Colleagues see that a colleague proposed it, that whoever looks after it confirmed it, and that nobody checked it independently.')}</p>` : html`<p>${t('这是普通方法，不用逐项检查和批准。让同事先用起来，它会标为“新方法”；有人说不对，就自动暂停。', 'This is an ordinary method and needs no check or approval first. Colleagues can use it now, marked as new. If one of them says that it is wrong, it is held at once.')}</p>` }
  /** The one press that puts it in use, below what they read. */
  const startForm = (res: Response, me: WebSession, action: string, way: Way, change: boolean, later = false, ends = ''): Html => html`<p class="${way === 'confirm' ? 'muted' : 'note'}">${way === 'confirm' ? inLang(res)('合同和对客户的承诺不要这样确认，请走检查和批准。', 'Do not do this with contracts or promises to customers: have those checked and approved.') : inLang(res)('价格、合同和公司规定不要这样用，请走检查和批准。', 'Do not do this with prices, contracts or company rules: have those checked and approved.')}</p><form method="post" action="${action}">${csrf(me)}${once()}${!!ends && html`<input type="hidden" name="ends" value="${ends}">`}<div class="actions"><button name="step" value="start">${way !== 'confirm' ? inLang(res)('让同事现在就能用', 'Let colleagues use it now') : change ? inLang(res)('换成新的', 'Use the new one') : later ? inLang(res)('确认，到那天生效', 'Confirm, in force from that day') : inLang(res)('确认，马上生效', 'Confirm and put it in force')}</button></div></form>`
  const startHead = (res: Response, way: Way, change: boolean, later = false): string => way !== 'confirm' ? inLang(res)('让同事先用起来吗？', 'Let colleagues use it now?') : change ? inLang(res)('把旧的换成新的吗？', 'Replace the old one with the new one?') : later ? inLang(res)('让它到那天生效吗？', 'Put this in force from that day?') : inLang(res)('让它马上生效吗？', 'Put this in force?')
  /** Of a rule that another one contradicts: so until it is decided, and where whoever may decide does that. */
  const disputed = (res: Response, d: { issue: string | null }): Html => { const t = inLang(res); return html`<p>${t('另一份内容和它说法不一样。在决定留哪一份以前，同事两份都拿不到。', 'Another one says something else. Until it is decided which one stays, colleagues are given neither.')}</p>${d.issue && html`<p><a class="button" href="/do/report/${d.issue}">${t('决定留哪一份', 'Decide which one stays')}</a></p>`}` }
  /** One that waits although it needs nobody's approval: that is the question here, and the formal way stays folded below. */
  function startPage(res: Response, me: WebSession, ref: string, v: Extract<Awaited<ReturnType<typeof viewVersion>>, { place: unknown }>, tried?: Tried): void {
    const t = inLang(res), x = v.version, action = `/do/version/${ref}/${v.place.id}`
    send(res, startHead(res, v.start, false, v.later), notice(res, tried, html`${START(res, v.start, v.own, false, v.later)}<p>${strong(x['title'], tagOf(res))}</p>${altered(res, v.change?.diff ?? [], v.change?.why, v.change?.base)}${content(res, x)}${startForm(res, me, action, v.start, false, v.later)}
      ${more(t('组织、作者和技术信息', 'Organization, author and technical details'), html`${facts([[t('组织', 'Organization'), named(res, v.place)], [t('类型', 'Type'), kindName(res, x['kind'])], [t('作者', 'Author'), x['author'] ?? t('你检查之后才显示', 'Shown after your check')]])}${shown(res, { ref: x['ref'], license: x['license']?.label, digest: x['digest'] })}`)}
      ${!v.own && html`<p class="quiet"><a href="${action}/check">${t('要正式检查和批准', 'Check and approve it formally instead')}</a></p>`}`))
  }
  const inUseNow = async (res: Response, me: WebSession, org: string, out: Obj): Promise<void> => {
    const t = inLang(res), sure = out['confirmed'] === true, from = out['starts'] as string | undefined
    send(res, from ? t('已经确认', 'It is confirmed') : sure ? t('已经生效', 'It is in force') : t('同事现在就能用了', 'Colleagues can use it now'), html`${!!from && html`<p>${t(z`从 ${from} 起生效。`, e`In force from ${onClock(from, tagOf(res))}.`)}</p>`}<p>${sure ? t('想停用，或者用回上一个版本，对你的智能体说一声就行。', 'To stop it or go back to the version before, just tell your agent.') : t('它标为“新方法”。两位同事用过并且说有效，就变成“已验证”。', 'It is marked as new. Once two colleagues used it and said that it worked, it is proven.')}</p>${alsoSaid(res, out)}${await following(res, me, org) || nothingMore(tagOf(res))}`)
  }
  /** That nobody pressed a button for it: an agent wrote down what the person had said. */
  const byChat = (res: Response, was: boolean): [string, unknown][] => (was ? [[inLang(res)('记录方式', 'How it was recorded'), inLang(res)('由智能体按本人的话记录', 'Written down by an agent as the person had said it')]] : [])
  /** One that works without an approval: it asks something only of whoever has to say whether it goes on. */
  function firstUsePage(res: Response, me: WebSession, ref: string, v: Extract<Awaited<ReturnType<typeof viewVersion>>, { place: unknown }> & { first: NonNullable<unknown> & { state: string; confirmed: boolean; taken: boolean; said: string[]; submission: string | null } }, tried?: Tried): void {
    const t = inLang(res), x = v.version, { plan } = v, { state, said: why, submission, confirmed, taken } = v.first, held = state === 'held', asks = held && (v.own && !confirmed || v.keeper), action = `/do/version/${ref}/${v.place.id}`
    const press = (step: string, text: string, plain = true, more_: Html | false = false): Html => html`<form method="post" action="${action}">${csrf(me)}${once()}${more_}<div class="actions"><button${plain && html` class="plain"`} name="step" value="${step}">${text}</button></div></form>`
    const forGood = t('停用以后，所有人都不能再用它。同事已经看过的收不回来。', 'Then nobody can use it any more. What colleagues already read cannot be called back.')
    const seen = (digest: string): Html => html`<input type="hidden" name="seen" value="${digest}">`
    // With an earlier version to go back to, that comes first: otherwise colleagues have none at all.
    const back = (step: string, digest = ''): Html => (v.back ? html`<p>${t(z`停用后，大家可以用回上一个版本：${strong(v.back.title, tagOf(res))}`, e`Colleagues can then use the version before it again: ${strong(v.back.title, tagOf(res))}`)}</p>${press('go_back', t('停用新版，恢复旧版', 'Stop this one and bring the earlier one back'), true, seen(v.back.seen))}${press(step, t('只停用，不恢复', 'Only stop it, bring nothing back'), true, seen(digest))}` : press(step, t('确定停用', 'Yes, stop it'), true, seen(digest)))
    // Before its day nobody goes by it: nothing stops and nothing comes back, only the plan ends.
    const end = state !== 'ended' && (submission && plan ? more(t('取消这次安排…', 'Call off this plan…'), html`<p>${plan.old ? told(res, '它还没有开始生效。确认后，这次改动取消，现在用的继续用。') : t('取消以后，它到那天也不会生效。', 'Once it is called off, it does not take effect on that day.')}</p>${press('call_off', t('确定取消', 'Yes, call it off'))}`) : submission ? more(held ? t('确实不对，停用它…', 'It is wrong: stop it…') : t('撤回这个方法…', 'Take this method back…'), html`<p>${forGood}</p>${back('take_back')}`)
      : v.stop && more(t('确实不对，停用它…', 'It is wrong: stop it…'), html`<p>${forGood}</p>${back('stop', v.stop)}`))
    send(res, asks && confirmed ? t('有同事说这条不对', 'A colleague says that this is wrong') : asks ? t('有同事说这个方法不对', 'A colleague says that this method is wrong') : confirmed ? t('查看一个版本', 'Version details') : t('查看一个方法', 'See a method'), notice(res, tried, html`${v.dispute && !held && state !== 'ended' ? disputed(res, v.dispute) : html`<p>${asks ? t('它已经暂停，同事现在不会用到它。请看看对不对。', 'It is held, and colleagues are not sent to it now. Please see whether it is right.') : held ? t('有同事说它不对，现在先不要使用。等作者或维护人看过再说。', 'A colleague said that it is wrong. Do not use it for now, until its author or a maintainer has looked.') : state === 'ended' ? confirmed ? t('这一版已经停用，不要再使用。', 'This version has ended. Do not use it any more.') : t('这个方法已经停用，不要再使用。', 'This method has ended. Do not use it any more.') : plan?.starts ? html`${told(res, plan.starts)} ${t('这里没有需要你做的事。', 'There is nothing for you to do here.')}` : !x['usable'] ? x['notice'] ? told(res, x['notice']) : t('这个版本目前不建议使用。', 'This version should not be used at the moment.') : t('同事现在就能用它。这里没有需要你做的事。', 'Colleagues can use it now. There is nothing for you to do here.')}</p>`}${besides(res, x)}
      ${asks && html`<h2>${t('同事说', 'What the colleague says')}</h2>${why.length ? why.map((n) => html`<div class="preview"><p>${said(n)}</p></div>`) : html`<p>${t('没有写原因。', 'No reason was given.')}</p>`}`}
      ${facts([[t('组织', 'Organization'), named(res, v.place)], [t('标题', 'Title'), strong(x['title'], tagOf(res))], [t('类型', 'Type'), kindName(res, x['kind'])], [t('作者', 'Author'), x['author']], [t('状态', 'Status'), t(...FIRST_USE[state !== 'new' ? state : !confirmed ? 'new' : taken ? 'taken_over' : 'confirmed']!)], ...byChat(res, v.inChat)])}
      ${altered(res, v.change?.diff ?? [], v.change?.why, v.change?.base)}${asks ? more(t('看完整内容', 'Read all of the content'), content(res, x)) : html`<h2>${t('完整内容', 'All of the content')}</h2>${content(res, x)}`}
      ${asks && html`${press('go_on', t('没有问题，让它继续使用', 'It is right: let it go on'), false)}${v.own && (x['waiting_change'] ? more(t('同事的改法对，换成它…', 'The correction is right: use it…'), html`<p>${t('请对你的智能体说：', 'Tell your agent:')}</p>${copyable(res, t(z`把 ${x['ref']} 换成同事交来的改法`, e`Change ${x['ref']} to the correction that a colleague handed in`), 'agent')}`) : more(t('要改一下…', 'It needs a change…'), html`<p>${t('请对你的智能体说：', 'Tell your agent:')}</p>${copyable(res, t(z`修改 ${x['ref']}，改好后给我看`, e`Change ${x['ref']} and show it to me`), 'agent')}`))}`}${end}
      ${more(t('技术信息', 'Technical details'), shown(res, { ref: x['ref'], license: x['license']?.label, digest: x['digest'] }))}`))
  }
  /** What agents are told beside the one in force. */
  const besides = (res: Response, x: Obj): Html | false => { const w = x['waiting_change'] as { text: string } | undefined; return !!w && html`<p class="quiet">${inLang(res)(z`同事交来一条改法，还没确认：${said(w.text)}`, e`A colleague handed in a correction, not confirmed yet: ${said(w.text)}`)}</p>` }
  const ROWS = 200, CHANGES = 30
  /** A table or long text that colleagues keep here. What stands in it is the page, and everything else is quiet. */
  async function documentPage(res: Response, me: WebSession, ref: string, v: Extract<Awaited<ReturnType<typeof viewVersion>>, { place: unknown }>, whole: boolean, tried?: Tried): Promise<void> {
    const t = inLang(res), tag = tagOf(res), x = v.version, d = x['document'] as Obj, table = d['form'] === 'table', gone = d['text'] === null, there = table && !gone ? storedTable(d['text']) : null, shownRows = there?.rows.slice(0, whole ? undefined : ROWS) ?? [], left = (there?.rows.length ?? 0) - shownRows.length
    const last = d['last_change'] as { by: string | null; at: string }, { changes, asKept, stop, may } = await viewDocument(env, me.userId, v.place.id, ref, whole ? null : CHANGES), all = `/do/version/${ref}/${v.place.id}?all=1`, who = (by: string | null): Text => by ?? t('已离开的同事', 'somebody who left'), on = day(last.at, tag), size = many(d['rows'] ?? 0, e`1 row`, e`${d['rows'] ?? 0} rows`)
    const press = (step: string, seen: string, text: string): Html => html`<form method="post" action="/do/version/${ref}/${v.place.id}">${csrf(me)}${once()}<input type="hidden" name="seen" value="${seen}"><div class="actions"><button class="plain" name="step" value="${step}">${text}</button></div></form>`
    /** What one change did, in numbers, with the names of the rows where there are few. */
    const did = (c: typeof changes[number]): Text[] => ([[c.altered, (n: number) => (table ? t(z`改了 ${n} 行`, many(n, e`1 row changed`, e`${n} rows changed`)) : t(z`改了 ${n} 处`, many(n, e`1 passage changed`, e`${n} passages changed`)))], [c.added, (n: number) => (table ? t(z`加了 ${n} 行`, many(n, e`1 row added`, e`${n} rows added`)) : t(z`加了 ${n} 段`, many(n, e`1 passage added`, e`${n} passages added`)))], [c.removed, (n: number) => (table ? t(z`删掉 ${n} 行`, many(n, e`1 row removed`, e`${n} rows removed`)) : t(z`删掉 ${n} 段`, many(n, e`1 passage removed`, e`${n} passages removed`)))]] as const)
      .flatMap(([names, says]): Text[] => { const n = says(names.length), few = inARow(names.slice(0, 3).map((x) => theirs(brief(x ?? ''), tag)), tag); return !names.length ? [] : [names.length > 3 || names.includes(null) ? n : t(z`${n}（${few}）`, e`${n} (${few})`)] }).concat(c.head ? [t('改了表头', 'headings changed')] : []).concat(c.kinds === undefined ? [] : [t('任务类型', 'Kind of work'), ...(c.kinds ? [theirs(c.kinds, tag)] : [])])
    const erase = v.owner && !gone && await previewStep(env, me.userId, v.place.id, 'erase_document', { ref })
    send(res, theirs(x['title'], tag), notice(res, tried, html`${!x['usable'] && html`<p class="warn">${x['notice'] ? told(res, x['notice']) : t('这一份目前不建议使用。', 'This one should not be used at the moment.')}</p>`}<p>${theirs(x['payload']?.scope, tag)}</p>
      <p class="quiet">${apart([named(res, v.place), ...(there ? [t(z`表格，${d['rows']} 行`, e`Table, ${size}`)] : []), asKept ? t(z`${who(last.by)} 留下，${on}`, e`Kept by ${who(last.by)}, ${on}`) : t(z`最近由 ${who(last.by)} 改过，${on}`, e`Last changed by ${who(last.by)}, ${on}`)], tag)}</p>
      ${there ? html`${sheet(res, { head: there.head, rows: shownRows })}${left > 0 && html`<p>${t(z`这里是前 ${ROWS} 行，还有 ${left} 行。`, e`These are the first ${ROWS} rows. There are ${left} more.`)} <a href="${all}">${t('全部显示', 'Show all')}</a></p>`}` : !gone && longText(String(d['text']), x['title'])}
      ${!!changes.length && more(t('最近 30 天谁改过什么', 'Who changed what in the last 30 days'), html`<ul class="quiet">${changes.slice(0, whole ? undefined : CHANGES).map((c) => html`<li>${apart([who(c.by), day(c.at, tag), ...did(c)], tag)}</li>`)}</ul>${!whole && changes.length > CHANGES && html`<p><a href="${all}">${t('全部显示', 'Show all')}</a></p>`}`)}
      ${x['usable'] && may && html`<p class="muted">${t('要改里面的内容，对你的智能体说就行，改错了可以退回。', 'To change something in it, just tell your agent. A change can be taken back.')}</p>`}
      ${stop !== null && more(t('不再用这一份，停用它…', 'It is no longer needed: stop it…'), html`<p>${t('停用以后，同事的智能体不再用它。内容还在，但不能再恢复使用，还要用就得重新留一份。', 'Then colleagues’ agents no longer use it. What stands in it stays, but it cannot be put back in use: to use it again, keep it anew.')}</p>${press('stop', stop, t('确定停用', 'Yes, stop it'))}`)}
      ${erase && more(t('彻底删掉里面的内容…', 'Erase what stands in it for good…'), html`<p>${ours(res, String(erase.preview['说明']))}</p>${press('erase', erase.digest, t('确认删掉', 'Yes, erase it'))}`)}
      ${more(t('技术信息', 'Technical details'), shown(res, { ref: x['ref'], license: x['license']?.label }))}`))
  }
  async function versionPage(res: Response, me: WebSession, ref: string, org: string | undefined, tried?: Tried, ahead = false, after = '', formal = false, whole = false): Promise<void> {
    const t = inLang(res), title = t('检查和批准', 'Check and approve'), v = await viewVersion(env, me.userId, ref, org, ahead).catch((err: unknown) => {
      if (err instanceof AppError && ['version_erased', 'version_stopped'].includes(String((err.details as Obj)?.['reason']))) return err; throw err })
    // It can no longer be opened. That is all there is to say, and nothing went wrong.
    if (v instanceof AppError) return send(res, (v.details as Obj)['reason'] === 'version_erased' ? t('内容已经删除', 'The content was erased') : t('查看一个版本', 'Version details'), html`<p>${told(res, v.message)}</p>`)
    if ('choose' in v) return choose(res, title, v.choose, (id) => `/do/version/${ref}/${id}`)
    if (v.version['document']) return documentPage(res, me, ref, v, whole, tried)
    if (v.first) return firstUsePage(res, me, ref, { ...v, first: v.first }, tried)
    if (v.start && !formal && !ahead && !after) return startPage(res, me, ref, v, tried)
    const x = v.version, waits = x['status'] === 'candidate', action = `/do/version/${ref}/${v.place.id}`, was = (n: string) => tried?.was(n) ?? '', opinions = (x['opinions'] ?? []) as Obj[]
    /** Approved, not to be used now, and theirs to look after. */
    const mends = x['status'] === 'verified' && !x['usable'] && v.keeper && !v.dispute && !v.plan?.starts
    const verdict = (o: Obj): Html => { const says = ours(res, { pass: '通过', fail: '未通过', not_run: '未运行' }[o['verdict'] as string] ?? o['verdict']); return o['independent'] !== false ? says : t(z`${says}（仅供参考）`, e`${says} (for reference only)`) }
    const checks = (heading: string, list: Obj[]): Html | false => !!list.length && html`<h2>${heading}</h2>${list.map((o) => facts([...(o['reviewer'] ? [[t('检查人', 'Checked by'), o['reviewer']] as [string, unknown]] : []), ...(o['rubric_ref'] === STANDARD.ref ? [[t('依据', 'Judged by'), general(res)] as [string, unknown]] : []), [t('结论', 'Verdict'), verdict(o)], ...(o['reasons'] ? [[t('理由', 'Reasons'), said(o['reasons'])] as [string, unknown]] : [])]))}`
    // For whoever wrote it, before the content: how its check stands, and then all that was said. A maintainer reads the remarks as well that do not count.
    const mine = v.own && html`${v.told && html`<h2>${t('检查情况', 'How the check stands')}</h2><p class="note">${told(res, v.told.text)}</p>${v.told.next && html`<p>${told(res, v.told.next)}</p>`}`}${checks(t('检查意见', 'Checks so far'), opinions.length ? opinions : v.said)}`
    // Whoever could do both is not told whether others have checked, unless they ask to approve without a check of their own.
    const next = v.did && !v.check && (!v.approval || 'missing' in v.approval) && await following(res, me, v.place.id), recorded = after === 'recorded' && v.did
    const steps = v.both && !ahead, late = v.check && v.shown && !ahead && checkPart(res, me, v.check, null, false, action, was, tried, true), checking = !!v.check && !v.shown && !ahead, ready = !steps && !!v.approval && !('missing' in v.approval), just = recorded || after === 'checked' && !!v.did && waits
    /** Theirs, and nobody else is there to approve it: that is the one thing to do. */
    const lonely = waits && v.own && v.alone && !['failed', 'replaced'].includes(v.told?.status ?? '')
    /** What this page is for, before anything else. It says nothing about what others found before the person has given a check of their own. */
    const task = v.dispute ? disputed(res, v.dispute) : checking ? (!canCheck(v.check!) ? t('这个版本现在还不能检查，原因在下面。', 'This version cannot be checked yet. The reason is below.') : steps && !((v.both as Obj)['missing'] ?? []).length ? t('先真正试用一次，再到下面登记你的检查。没有问题的话，可以同时批准。', 'Really try it once, then record your check below. If all is well, you can approve it at the same time.') : t('先真正试用一次，再到下面登记你的检查。', 'Really try it once, then record your check below.'))
      : ready ? (waits ? t('检查通过了。看完内容，到最下面批准。', 'It passed the check. Read it, then approve it at the end of the page.') : t('这是一个旧版本。需要的话，可以在最下面重新启用。', 'This is an earlier version. If you need it, you can bring it back at the end of the page.'))
      : v.approval ? t('现在还不能批准，还差什么写在最下面。', 'It cannot be approved yet. What is missing stands at the end of the page.')
      : mends ? false : waits && v.own ? !lonely && !v.told?.next && !['failed', 'replaced', 'nobody_can_check'].includes(v.told?.status ?? '') && t('你不用做什么，等别人处理就好。', 'There is nothing for you to do. It waits for somebody else.')
      : waits && v.check ? t('你已经看过别人的意见，所以你再登记的检查只作参考。独立检查要由别人来做。', 'You have read what others said, so a check you record now counts for reference only. An independent one has to come from somebody else.') : waits ? t('你这一步已经完成，接下来由维护人处理。', 'Your part is done. A maintainer takes it from here.') : t('这里没有需要你做的事。', 'There is nothing for you to do here.')
    const helps = mends && html`<h2>${t('可以怎么做', 'What helps')}</h2><p>${t('改正它，请对你的智能体说：', 'To correct it, tell your agent:')}</p>${copyable(res, t(z`给 ${x['ref']} 提一个修改`, e`Suggest a change to ${x['ref']}`), 'agent')}<p>${t('不想再让人用它：', 'To stop anybody from using it:')}</p>${copyable(res, t(z`停用 ${x['ref']}`, e`Stop ${x['ref']}`), 'agent')}
        <p class="muted">${t('重新检查一个已批准的版本，目前需要 Claude Code 或 Codex 里的 A2A Companion。', 'Checking an approved version again needs the A2A Companion in Claude Code or Codex for now.')} <a href="${COMPANION_SETUP}">${t('怎么设置', 'How to set it up')}</a></p>`
    const about = html`${facts([[t('组织', 'Organization'), named(res, v.place)], [t('标题', 'Title'), strong(x['title'], tagOf(res))], [t('类型', 'Type'), kindName(res, x['kind'])], [t('作者', 'Author'), x['author'] ?? t('你检查之后才显示', 'Shown after your check')], [t('状态', 'Status'), statusName(res, x['status'])], ...byChat(res, v.inChat), ...(x['checked_by'] ? [[t('检查依据', 'Standard used'), ours(res, STANDARD_NAME)] as [string, unknown]] : [])])}
      ${!v.own && mine}${v.plan?.starts ? html`<p class="note">${told(res, v.plan.starts)}</p>` : !waits && !x['usable'] && !v.dispute && html`<p class="warn">${mends && WHY_NOT[x['reason']] ? t(...WHY_NOT[x['reason']]!) : x['notice'] ? t(x['notice'], telling(x['notice']) ?? saying(x['notice'])) : t('这个版本目前不建议使用。', 'This version should not be used at the moment.')}</p>`}${helps}${altered(res, v.change?.diff ?? [], v.change?.why, v.change?.base)}<h2>${v.change ? t('修改后的完整内容', 'Everything after the change') : t('完整内容', 'All of the content')}</h2>${content(res, x)}
      ${v.keeper && x['scope'] !== 'org' && html`<p><a href="/do/access/${String(x['ref']).split('@')[0]}/${v.place.id}">${t('谁可以打开它', 'Who may open it')}</a></p>`}${more(t('技术信息', 'Technical details'), shown(res, { ref: x['ref'], ...(x['maintainer'] ? { owner: x['maintainer'] } : {}), license: x['license']?.label, digest: x['digest'] }))}
      ${!v.own && checks(t('检查意见', 'Checks so far'), opinions)}`
    // Nothing left to do here after the check: the content is folded away. As long as they can approve it, or can see what is missing, it stays in sight.
    const over = recorded && !checking && !v.approval
    send(res, just ? t('你的检查已经登记', 'Your check is recorded') : waits && !v.own || v.approval ? title : t('查看一个版本', 'Version details'), notice(res, tried, html`${waits && after === 'accepted' && html`<p class="note" role="status">${t('已接受。现在可以检查和批准。', 'Accepted. You can now check and approve it.')}</p>`}${just && html`<div class="note" role="status"><p>${strong(x['title'], tagOf(res))}<br>${recorded ? task || '' : t('这次没有同时批准，原因在下面。', 'It was not approved at the same time. The reason is below.')}</p></div>${next || over && nothingMore(tagOf(res))}`}${!just && task && (typeof task === 'string' ? html`<p>${task}</p>` : task)}${besides(res, x)}${lonely && alone(res, v.owner, v.place)}${mine}
      ${over ? more(t('看这个版本', 'See this version'), about) : about}
      ${waits && v.own && !['failed', 'replaced'].includes(v.told?.status ?? '') && html`<p class="warn">${ours(res, OWN_WORK)}</p>`}
      ${checking && checkPart(res, me, v.check!, v.both, !!steps, action, was, tried)}
      ${(v.approval || steps) && html`${!steps && html`<h2 id="approve">${waits ? t('批准', 'Approve') : t('重新启用这个旧版本', 'Bring this earlier version back')}</h2>`}${steps ? html`${more(t('不自己检查，只批准…', 'Approve without checking it yourself…'), html`<p>${t('如果已经有别人独立检查通过，你可以直接批准。那样你会看到别人的意见，之后你再登记的检查只作参考，不算独立检查。', 'If somebody else has checked it independently and it passed, you can approve it right away. You will then see what others said, and a check you record afterwards counts for reference only, not as an independent one.')}</p><form method="post" action="${action}">${csrf(me)}<div class="actions"><button class="plain" name="step" value="ahead">${t('看看能不能批准', 'See whether it can be approved')}</button></div></form>`)}` : approvePart(res, me, v.approval!, !!opinions.length || !waits, action, tried)}`}
      ${late && html`<p class="note">${t('你已经看过别人的意见，所以你再登记的检查只作参考。', 'You have read what others said, so a check you record now counts for reference only.')}</p>${more(t('仍然登记我的检查…', 'Record my check all the same…'), late)}`}${!just && next}`))
  }
  // Some apps write the @ of an address as %40. Signing in only leads back to the plain form.
  r.use((req, res, next) => (req.method === 'GET' && /^\/do\/version\/[^/]*%40/i.test(req.path) ? res.redirect(303, req.path.replace(/%40/i, '@')) : next()))
  r.get(['/do/version/:ref', '/do/version/:ref/:org'], signedIn(async (req, res, me) => versionPage(res, me, String(req.params['ref']), req.params['org'] as string | undefined, undefined, false, '', false, req.query['all'] === '1')))
  // Where a step leads that was just taken. The page is the same one, with a line on top.
  r.get(['/do/version/:ref/:org/accepted', '/do/version/:ref/:org/checked', '/do/version/:ref/:org/recorded'], signedIn(async (req, res, me) => versionPage(res, me, String(req.params['ref']), String(req.params['org']), undefined, false, req.path.split('/').at(-1))))
  r.get('/do/version/:ref/:org/check', signedIn(async (req, res, me) => versionPage(res, me, String(req.params['ref']), String(req.params['org']), undefined, false, '', true)))
  r.post('/do/version/:ref/:org', ...posted(async (req, res, me) => {
    const ref = String(req.params['ref']), org = String(req.params['org']), t = inLang(res), action = `/do/version/${ref}/${org}`, step = field(req, 'step')
    await orAgain(req, res, (tried) => versionPage(res, me, ref, org, tried, false, '', step !== 'start'), async () => {
      if (step === 'start') { const out = await takeStep(env, me.userId, org, 'start_use', { ref }, taking(req)); return inUseNow(res, me, org, out) }
      if (step === 'approve') {
        await takeStep(env, me.userId, org, 'approve_version', { ref, reason: field(req, 'reason').trim() }, taking(req))
        return send(res, t('已批准', 'Approved'), await nowOpen(res, me, ref, org))
      }
      if (step === 'go_on') {
        const out = await takeStep(env, me.userId, org, 'resume_held_version', { ref, reason: SEEN_ON_PAGE }, taking(req))
        return send(res, t('它又可以用了', 'It can be used again'), html`<p>${out['confirmed'] ? t('同事又能找到它。', 'Colleagues can find it again.') : t('同事又能找到它。它仍然标为新方法。', 'Colleagues can find it again. It is still marked as new.')}</p>${await following(res, me, org) || nothingMore(tagOf(res))}`)
      }
      if (step === 'go_back') {
        const v = await viewVersion(env, me.userId, ref, org), to = 'choose' in v ? undefined : v.back?.ref
        await takeStep(env, me.userId, org, 'suspend_version', { ref, reason: 'wrong_content', go_back_to: to ?? fail('CONFLICT', '内容已变化，请重新打开后再核对。') }, taking(req))
        return send(res, t('已经用回旧版本', 'The earlier version is back'), html`<p>${t('新版本已经停用，同事现在用的是上一个版本。', 'The newer version is stopped. Colleagues now use the one before it.')}</p>${await following(res, me, org) || nothingMore(tagOf(res))}`)
      }
      if (step === 'call_off') {
        // Once its day has come people go by it, and then this is another question. A second press of the same button gets the same answer.
        const v = await viewVersion(env, me.userId, ref, org); if ('choose' in v || !v.first?.submission || !v.plan && v.first.state !== 'ended') return fail('CONFLICT', CHANGED)
        await takeStep(env, me.userId, org, 'withdraw_submission', { submission_id: v.first.submission }, taking(req))
        return send(res, t('已经取消', 'It is called off'), html`${v.plan?.old && html`<p>${told(res, '原来定好的改动取消，现在用的继续用。')}</p>`}${await following(res, me, org) || nothingMore(tagOf(res))}`)
      }
      if (step === 'erase') {
        await takeStep(env, me.userId, org, 'erase_document', { ref }, taking(req))
        return send(res, ...isErased(res))
      }
      if (step === 'take_back' || step === 'stop') {
        const v = await viewVersion(env, me.userId, ref, org), own = 'choose' in v ? null : v.first?.submission, kept = 'version' in v && !!v.version['document']
        await (kept ? takeStep(env, me.userId, org, 'suspend_version', { ref, reason: 'other' }, taking(req)) : own ? takeStep(env, me.userId, org, 'withdraw_submission', { submission_id: own }, taking(req)) : takeStep(env, me.userId, org, 'suspend_version', { ref, reason: 'wrong_content' }, taking(req)))
        return send(res, t('已经停用', 'It is stopped'), html`<p>${t('同事不会再用到它。', 'Colleagues are no longer sent to it.')}</p>${await following(res, me, org) || nothingMore(tagOf(res))}`)
      }
      if (step === 'ahead') return versionPage(res, me, ref, org, undefined, true)
      if (step === 'edit') return versionPage(res, me, ref, org, { was: (n) => field(req, n) }, false, '', true)
      if (step !== 'review' && step !== 'confirm' && step !== 'both') return fail('INVALID', '请选择要做什么。')
      const verdict = VERDICTS[field(req, 'verdict')] ?? fail('INVALID', '请选择你的结论。', { field: 'verdict' }), openSample = field(req, 'open_sample'), name = field(req, 'sample').trim()
      const results = (prefix: string) => kept(req, (n) => n.startsWith(prefix)).map(([n, result]) => ({ id: n.slice(prefix.length), result }))
      if (!openSample && !name) return fail('INVALID', '请写明你用哪个真实例子试的。', { field: 'sample' })
      const input = {
        target: `asset:${ref}`, sample_digest: openSample || sampleOf(name), rubric_ref: field(req, 'rubric'), verdict: verdict.verdict, hard_failure: verdict.hard, blind: field(req, 'blind') === 'yes', holdout: field(req, 'holdout') === 'yes',
        cases: openSample ? results('open:').map((c) => ({ ...c, must_pass: true })) : [{ id: name, result: verdict.verdict }, ...results('known:')], reasons: field(req, 'reasons').trim(),
      }
      if (input.rubric_ref === STANDARD.ref) input.cases.push(...results('point:').map((c) => ({ ...c, id: pointId(Number(c.id)) })))
      if (step === 'both') {
        const { approved } = await checkAndApprove(env, me.userId, org, { check: input, reason: field(req, 'reason').trim() || BY_CHECK }, taking(req))
        if (!approved) return res.redirect(303, `${action}/checked`)
        return send(res, t('已登记检查并批准', 'Checked and approved'), await nowOpen(res, me, ref, org))
      }
      if (step === 'confirm') {
        await takeStep(env, me.userId, org, 'record_review', input, taking(req))
        return res.redirect(303, `${action}/recorded`)
      }
      const { preview, digest } = await previewStep(env, me.userId, org, 'record_review', input), { 评审对象, 评分规则, 标准内容: _, 用例, 应测样本, 理由, 理由给谁看, 说明, ...rest } = preview, byPoint = (用例 as Obj[]).filter((c) => isPoint(c['编号']))
      check(res, me, {
        title: t('请核对你的检查', 'Please go over your check'), action, digest, yes: t('确认提交', 'Yes, submit'), fields: kept(req, (n) => ['rubric', 'sample', 'open_sample', 'verdict', 'reasons', 'reason', 'blind', 'holdout'].includes(n) || /^(?:open|known|point):/.test(n)),
        body: html`${facts([[t('你检查了', 'You checked'), 评审对象.title], [t('按这条标准', 'By this standard'), typeof 评分规则 === 'string' ? ours(res, 评分规则) : 评分规则.title], ...(openSample ? [] : [[t('用这个例子试的', 'Tried on'), name] as [string, string]]), [t('你的结论', 'Your verdict'), html`<strong>${VERDICT_WORDS[field(req, 'verdict')]!(t)}</strong>`], [t('理由', 'Reasons'), said(理由)], [t('谁能看到理由', 'Who sees your reasons'), ours(res, 理由给谁看)], [t('说明', 'Note'), ours(res, 说明)]])}${!!byPoint.length && html`<ol>${STANDARD.points.map((p, n) => html`<li>${t(p.zh, p.en)} <strong>${ours(res, byPoint.find((c) => c['编号'] === pointId(n + 1))?.['结果'])}</strong></li>`)}</ol>`}${应测样本 && shown(res, { 应测样本 })}${more(t('更多信息', 'More'), shown(res, { ...rest, 用例: (用例 as Obj[]).filter((c) => !isPoint(c['编号'])), 版本: ref }))}`,
      })
    })
  }, LONG_FORM))

  // ── What an agent filled in: look once, press once ────────────────────────────────────────
  /** How this can be settled by one press. `form`: it takes more than what the person said, so the full form opens with that in it. */
  async function howReady(me: WebSession, id: string) {
    const p = await viewPrepared(env, me.userId, id); if (!p) return null
    const { org, said: s } = p, v = await viewVersion(env, me.userId, s.ref, org), form = { p, how: 'form' as const }
    if ('choose' in v || v.own || v.version['status'] !== 'candidate') return form
    const k = v.check
    if (!k) return v.approval && !('missing' in v.approval) ? { p, v, how: 'approve' as const, digest: v.approval.digest, approval: v.approval } : form
    if (v.shown || !s.tried || k.why || k.open.length || k.known.length || !k.general && k.rubrics.length !== 1) return form
    const check = checkSaid(s, k.general ? STANDARD.ref : k.rubrics[0]!.ref, sampleOf)
    if (s.verdict === 'pass' && v.both && !v.both.missing.length) return { p, v, how: 'both' as const, digest: v.both.digest, check }
    return { p, v, how: 'check' as const, digest: (await previewStep(env, me.userId, org, 'record_review', check)).digest, check }
  }
  const filled = filledIn(env, kit, parts, { sheet: inviteSheet, invited, means: (res, p) => { const k = p.includes('owner') ? 'owner' : p.includes('maintainer') ? 'maintainer' : 'member', l = LEVELS[k]!; return html`<strong>${ours(res, LABEL[k])}</strong> ${inLang(res)(l.zh, l.en)}` } })
  async function readyPage(res: Response, me: WebSession, id: string, tried?: Tried): Promise<void> {
    const x = await howReady(me, id), t = inLang(res), lang = tagOf(res)
    if (!x) return res.redirect(303, `/confirm/${id}`)
    const s = x.p.said, link = `/do/version/${s.ref}/${x.p.org}`
    if (x.how === 'form') {
      const told_: Record<string, string> = { sample: s.tried ?? '', reasons: s.saw ?? '', verdict: s.verdict ?? '', reason: s.reason ?? '', ...Object.fromEntries((s.mentioned ?? []).map((m) => [`point:${MENTIONED[m]}`, 'pass'])) }
      return versionPage(res, me, s.ref, x.p.org, { ...tried, was: (n) => told_[n] ?? '' }, false, '', true)
    }
    const { v } = x, k = v.check, rubric = k && !k.general ? k.rubrics[0]! : null, name = strong(v.version['title'], lang), both = x.how === 'both' ? v.both! : null, notices = (x.how === 'approve' ? x.approval.preview['注意'] ?? [] : both?.notices ?? []) as string[]
    const mentioned = (s.mentioned ?? []).map((m) => STANDARD.points[MENTIONED[m] - 1]!), left = k?.general && s.verdict === 'pass' ? Object.values(MENTIONED).filter((n) => !(s.mentioned ?? []).some((m) => MENTIONED[m] === n)).map((n) => STANDARD.points[n - 1]!) : []
    const yes = x.how !== 'check' ? t('批准，大家都能用', 'Approve it for everybody') : s.verdict === 'pass' ? t('登记我的检查：通过', 'Record my check: it passes') : t('登记我的检查：没通过', 'Record my check: it does not pass')
    const mine = !!k && html`<h2>${t('你说的', 'What you said')}</h2><div class="preview"><dl><dt>${t('你试的例子', 'You tried it on')}</dt><dd>${said(s.tried)}</dd><dt>${t('你看到的', 'You saw')}</dt><dd>${said(s.saw)}</dd><dt>${t('你的结论', 'Your verdict')}</dt><dd><strong>${VERDICT_WORDS[s.verdict!]!(t)}</strong></dd>${!!mentioned.length && html`<dt>${t('你还说到', 'You also said')}</dt><dd>${mentioned.map((p) => html`${t(p.zh, p.en)}<br>`)}</dd>`}</dl></div>
      ${!!left.length && html`<p class="muted">${t('你没有提到的，会写“没核对”：', 'What you did not mention is recorded as not checked:')} ${left.map((p) => html`${t(p.zh, p.en)} `)}</p>`}`
    send(res, x.how !== 'check' ? t('批准给大家用吗？', 'Approve it for everybody?') : t('这是你的检查结果吗？', 'Is this your check?'), notice(res, tried, html`<p>${name}</p><p>${t('先看全文，再核对你说的话。没有要填的。', 'Read it all, then see whether your words are right. There is nothing to fill in.')}</p>
      ${altered(res, v.change?.diff ?? [], v.change?.why, v.change?.base)}<h2>${t('完整内容', 'All of the content')}</h2>${content(res, v.version)}${mine}
      ${x.how === 'approve' && html`<h2>${t('别人检查后这样说', 'What others said after checking')}</h2>${((x.approval.preview['独立复验'] ?? []) as Obj[]).map((o) => html`<div class="preview"><p>${said(o['理由'])}</p></div>`)}`}
      ${s.reason && html`<p>${t(z`批准理由：${said(s.reason)}`, e`Reason for approving: ${said(s.reason)}`)}</p>`}${notices.map((n) => html`<p class="note">${ours(res, n)}</p>`)}
      <p class="note">${!k ? t('按下表示：你看过全文，同意大家使用。', 'By pressing you say: you read it all and agree that everybody uses it.') : s.verdict === 'pass' ? t('按下表示：你自己试过，上面的话是你说的；你看过全文，里面没有客户资料，也没有不该共享的内容。没有自己试过，请选“先不处理”。', 'By pressing you say: you tried it yourself and these are your words; you read it all, and it holds no customer data and nothing that should not be shared. If you did not try it yourself, choose “Not now”.') : t('按下表示：你自己试过，上面的话是你说的。作者会看到理由，但看不到你的名字。', 'By pressing you say: you tried it yourself and these are your words. The author sees the reasons, but not your name.')}</p>
      <form method="post">${csrf(me)}<input type="hidden" name="seen" value="${x.digest}"><div class="actions"><button name="step" value="yes">${yes}</button></div></form>
      <form method="post" action="/confirm/${id}">${csrf(me)}<input type="hidden" name="digest" value="${x.p.digest}"><div class="actions"><button class="plain" name="decision" value="deny">${t('先不处理', 'Not now')}</button></div></form>
      ${more(t('组织、作者和技术信息', 'Organization, author and technical details'), html`${facts([[t('组织', 'Organization'), named(res, v.place)], [t('类型', 'Type'), kindName(res, v.version['kind'])], [t('作者', 'Author'), v.version['author'] ?? t('你检查之后才显示', 'Shown after your check')], ...(k ? [[t('按这条标准', 'By this standard'), rubric ? rubric.title : general(res)] as [string, unknown]] : [])])}${rubric && written(res, rubric.content, 'payload')}${shown(res, { ...(both ? both.does : {}), ref: v.version['ref'], digest: v.version['digest'] })}`)}
      ${!!k && html`<p class="quiet"><a href="${link}/check">${t('有出入？自己填写', 'Not quite right? Fill it in yourself')}</a></p>`}`))
  }
  r.get('/do/ready/:id', signedIn(async (req, res, me) => { const id = String(req.params['id']); if (!await filled.page(res, me, id)) await readyPage(res, me, id) }))
  r.post('/do/ready/:id', ...posted(async (req, res, me) => {
    const id = String(req.params['id']), t = inLang(res)
    if (await filled.press(req, res, me, id)) return
    await orAgain(req, res, (tried) => readyPage(res, me, id, tried), async () => {
      const x = await howReady(me, id)
      if (!x || x.how === 'form') return res.redirect(303, x ? `/do/ready/${id}` : `/confirm/${id}`)
      const s = x.p.said, org = x.p.org, seen = { seen: field(req, 'seen'), once: id, prepared: id }, at = `/do/version/${s.ref}/${org}`
      if (x.how === 'check') { await takeStep(env, me.userId, org, 'record_review', x.check, seen); return res.redirect(303, `${at}/recorded`) }
      if (x.how === 'approve') { await takeStep(env, me.userId, org, 'approve_version', { ref: s.ref, reason: s.reason ?? SEEN_ON_PAGE }, seen); return send(res, t('已批准', 'Approved'), await nowOpen(res, me, s.ref, org)) }
      const { approved } = await checkAndApprove(env, me.userId, org, { check: x.check, reason: s.reason ?? BY_CHECK }, seen)
      if (!approved) return res.redirect(303, `${at}/checked`)
      return send(res, t('已批准，大家都能用', 'Approved for everybody'), await nowOpen(res, me, s.ref, org))
    })
  }))
  return r
}
