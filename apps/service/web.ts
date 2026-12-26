/** Trusted pages. The only code outside core/ that may import core/trusted.ts. */
import { readFileSync } from 'node:fs'
import express, { type Request, type RequestHandler, type Response } from 'express'
import type { Provider } from 'oidc-provider'
import type { Row } from '#core/db.ts'
import type { Env } from '#core/types.ts'
import { AppError, fail, notFound } from '#core/errors.ts'
import { execute, pageKey } from '#core/execute.ts'
import { goesOn, refuseWhenStopped, STOPPED, writesStopped } from '#core/stop.ts'
import { COPIES_REMAIN, JOIN_PAGE, plainName, safeEqual, sameName, tail } from '#core/util.ts'
import { decideBinding, decideConfirmation, endConfirmation, viewBinding, viewConfirmation, type Decision } from '#core/trusted.ts'
import { getOp } from '#domain/registry.ts'
import { NOBODY, UNFINISHED } from '#domain/assets/share.ts'
import { changeConnection, changeOrgLookup, stopEverywhere, viewChoices, viewConnections, type Choice } from '#domain/connect.ts'
import { FOUNDER, LABEL, lookingUp, looksItself } from '#ops/identity.ts'
import { issueTicket, redeemDownload } from '#domain/downloads.ts'
import { revealConnectorSecret } from '#domain/receipts.ts'
import { tell } from './answers.ts'
import { agentName, isHelper, knownAgent, through, UNNAMED } from './agents.ts'
import { isLoopback, type ServiceConfig } from './config.ts'
import { askYourself, closingNote, CSS, day, describe, firstMethod, forPage, html, inParts, page, when, type Html } from './html.ts'
import { inLang, langOf, languages, otherLanguage } from './language.ts'
import { createLogin, DEV_PEOPLE, safeNext, type WebSession } from './login.ts'
import { actPages, type PageKit } from './pages/act.ts'
import { joinPages } from './pages/join.ts'
import { keepingPages } from './pages/keeping.ts'
import { peoplePages } from './pages/people.ts'
import { questionPages } from './pages/questions.ts'
import { grantConnection, mayUseSessions, SESSION_SCOPE } from './oauth.ts'
import { HttpError, toAppError } from './respond.ts'
import { COMPANION_NAME } from './tools.ts'
import { problem, say, TITLES, type Lang } from './words.ts'

export const CLIENT_NAMES: Record<string, string> = { claude_code: 'Claude Code', codex: 'Codex', muse: 'Muse', cursor: 'Cursor', chatgpt: 'ChatGPT', other: '其他智能体' }
/** The name it registered under, on every page. Its kind only where it gave none: two products are called Muse, and Claude is one of the others. */
const itself = (kind: string, lang: Lang, called: string | null): string => (called && called !== UNNAMED ? called : lang === 'en' && kind === 'other' ? 'Another agent' : CLIENT_NAMES[kind] ?? kind)
/** For a helper program that did not say which agent it serves: somebody who set up their agent does not know this name. */
const helperNote = (res: Response): Html => html`<p class="note">${inLang(res)('这是一个小的辅助程序，有些智能体通过它连接。它没有说明是哪个智能体。', 'This is a small helper program that some agents connect through. It did not say which agent.')}</p>`
const STATUS_TEXT: Record<string, Record<Lang, string>> = {
  confirmed: { zh: '已确认。请回到你的智能体继续。', en: 'Confirmed. Go back to your agent to continue.' }, approved: { zh: '已同意。请回到你的智能体继续。', en: 'Agreed. Go back to your agent to continue.' },
  consumed: { zh: '这次确认已经使用过。', en: 'This confirmation was already used.' }, redeemed: { zh: '这次绑定已经使用过。', en: 'This session binding was already used.' },
  denied: { zh: '已拒绝，没有执行任何操作。', en: 'Refused. Nothing was done.' }, cancelled: { zh: '这次操作已过期或已取消，没有执行任何操作，内容已清除。需要的话，请让你的智能体重新准备。', en: 'This action has expired or was cancelled. Nothing was done and its content was erased. If you still want it, ask your agent to prepare it again.' },
}
/** Where a person confirms new text of their own, which had to be sent here to be shown. */
const OWN_TEXT = ['commit_share', 'leave_question']
/** What a page says that has carried something out itself, for every operation that a connection fixed to one organization can ask to have confirmed. */
const DONE: Record<string, Record<Lang, string>> = {
  commit_share: { zh: '已提交给组织审核。检查并批准以后，其他成员才能使用。', en: 'Submitted to the organization for review. Other members can use it once it has been checked and approved.' }, leave_question: { zh: '问题已留给组织。', en: 'The organization has your question.' },
  leave_org: { zh: '你已退出这个组织。', en: 'You have left this organization.' }, accept_invite: { zh: '你已加入这个组织。', en: 'You have joined this organization.' }, create_org: { zh: '组织已创建。', en: 'The organization has been created.' },
}
const TOO_LATE = { zh: '你同意过，但没有在有效期内使用，现在已过期，没有执行任何操作。请回到你的智能体重新发起。', en: 'You agreed, but it was not used in time. It has now expired and nothing was done. Go back to your agent and start again.' }
const NOT_DONE = { zh: '没有执行：这个请求已过期或已被拒绝。请回到你的智能体重新发起。', en: 'Not done: this request has expired or was refused. Go back to your agent and start again.' }
/** What an answer that was already given means now. An approval nobody used in time can no longer run. */
const answered = (status: string, expiresAt: Date, now: Date, lang: Lang): string => (['confirmed', 'approved'].includes(status) && expiresAt <= now ? TOO_LATE : STATUS_TEXT[status]!)[lang]
/** Someone who agreed too late must not read that they refused. */
const outcome = (status: string, wanted: Decision, lang: Lang): string => (wanted === 'approve' && ['denied', 'cancelled'].includes(status) ? NOT_DONE : STATUS_TEXT[status]!)[lang]

const LOOK_UP = { zh: '工作时自动查找这个组织的方法', en: 'Look up this organization\'s methods automatically while working' }
/** What someone agrees to with automatic lookup, wherever they can switch it on: the gist in view, every field one tap away. */
const lookupFacts = (res: Response): Html => {
  const t = inLang(res)
  return html`<p class="muted">${t('会发送：这是哪类工作（例如“字幕检查”）、语言等几项简短信息；用了哪个方法时，也登记一次。', 'What is sent: the kind of work (for example "subtitle check"), the language and similar short facts. When it used a method, it records that too.')}<br>
    ${t('不会发送：对话、文件和代码。你决定分享时，选中的那段文字会先发到服务生成预览。你确认之前，其他成员看不到；不确认就清除。', 'What is not sent: conversations, files and code. When you decide to share something, the text you chose goes to the service for a preview. Other members see nothing of it until you confirm, and it is erased if you do not.')}</p>
    <details><summary>${t('具体会做什么、发送什么', 'Exactly what it does and sends')}</summary><div class="facts"><dl><dt>${t('智能体会自己做', 'The agent does by itself')}</dt><dd>${t('开始一项工作时，在当时使用的组织里查找一次有没有已批准的方法，写法不一致时再查一次。真正用了某个方法后，登记这次采用。', 'When it starts a piece of work, it checks once whether the organization in use has an approved method for it, and once more if the names differ. After it has really used one, it records that use.')}</dd>
    <dt>${t('查找时发送', 'Sent to look up')}</dt><dd>${t('任务类别、语言、市场或环境，有时还有所需的许可用途和正在使用的方法版本。', 'The task category, language, market or environment, and sometimes the license purpose needed and the version already in use.')}</dd>
    <dt>${t('登记采用时发送', 'Sent to record a use')}</dt><dd>${t('方法的版本、用途、环境和一个简短的任务名，其中不写客户或项目。', 'The version of the method, the purpose, the environment and a short task name that names no customer or project.')}</dd>
    <dt>${t('怎样关闭', 'How to switch it off')}</dt><dd>${t('在“我的连接”关闭，或对智能体说“不要再自动查找”，立即生效。组织的所有者也可以为整个组织关闭。', 'On “My connections”, or by telling your agent “Stop looking things up by yourself”. It takes effect at once. An owner can also switch it off for the whole organization.')}</dd></dl></div></details>`
}
/** Clients that pass on neither our instructions nor, before a search, our descriptions. Only a hint is shown for a name, so a wrong one does no harm. */
const FORGETFUL = /mistral|\bvibe\b|codebuddy|hermes|kimi/i
const STANDING = 'If the person agreed to automatic lookup in A2A.FUN: at the start of real work, not small talk, call suggest_assets once with a short task category. If something fits, follow it, and call report_use after real use. If nothing fits, say nothing.'

const icon = (name: string): Buffer => readFileSync(new URL(`./icons/${name}`, import.meta.url))
const ICO = icon('favicon.ico'), PNG = icon('icon-512.png')

/** `inTurn`: a page does what a call by the same person would do, so it waits for the same places, see Turns in limits.ts. */
export function webRoutes(env: Env, provider: Provider, config: ServiceConfig, inTurn: <T>(userId: string, work: () => Promise<T>) => Promise<T>): express.Router {
  const r = express.Router(), login = createLogin(env, config)
  const form = (limit = '16kb') => express.urlencoded({ extended: false, limit })

  const send = (res: Response, title: string, body: Html, o: { status?: number; formAction?: string; next?: string } = {}) => {
    if (o.status) res.status(o.status)
    res.set('Content-Security-Policy', csp(o.formAction)).type('html').send(page(title, body, langOf(res), otherLanguage(res.req, langOf(res), o.next)))
  }
  /** Browsers send every line break as two characters, although the field counted one. */
  const field = (req: Request, name: string): string => { const v = (req.body as Record<string, unknown> | undefined)?.[name]; return typeof v === 'string' ? v.replace(/\r\n?/g, '\n') : '' }
  /** Pages for a signed-in person; anyone else goes to sign in first, whether or not the link exists. */
  const signedIn: PageKit['signedIn'] = (fn, out) => async (req, res) => {
    const me = await login.session(req)
    // Signed in as someone else is the usual reason a link is not found, so a refusal says who is signed in.
    if (me) { res.locals['account'] = whoami(res, me); return inTurn(me.userId, () => fn(req, res, me)) }
    const next = safeNext(req.path)
    if (out && next === req.path) return out(req, res)
    if (req.method !== 'GET') {
      if (next === req.path) res.locals['back'] = html`<p><a class="button" href="/login?next=${encodeURIComponent(next)}">${inLang(res)('重新登录，回到这一页', 'Sign in again and return to this page')}</a></p>`
      throw new AppError('UNAUTHENTICATED', '登录已过期，请重新打开链接。')
    }
    res.redirect(303, `/login?next=${encodeURIComponent(next)}`)
  }
  const sameOrigin: RequestHandler = (req, _res, next) => {
    const origin = req.get('origin')
    next(origin !== undefined && origin !== config.appOrigin ? new AppError('FORBIDDEN', '请求来源不正确，请在原页面操作。') : undefined)
  }
  const posted = (fn: (req: Request, res: Response, me: WebSession) => Promise<void>, limit?: string): RequestHandler[] => [sameOrigin, form(limit), signedIn(async (req, res, me) => {
    if (!safeEqual(field(req, 'csrf'), me.csrf)) throw new AppError('FORBIDDEN', '页面已失效，请刷新后重试。')
    return fn(req, res, me)
  })]
  const csrf = (me: WebSession) => html`<input type="hidden" name="csrf" value="${me.csrf}">`
  /** Whoever signs out to use another account comes back to the page they were on. */
  const whoami = (res: Response, me: WebSession) => { const t = inLang(res), { method, path } = res.req; return html`<form method="post" action="/logout">${csrf(me)}${method === 'GET' && safeNext(path) === path && html`<input type="hidden" name="next" value="${path}">`}<p class="muted">${t('当前账号：', 'Signed in as: ')}${me.alias} · <button class="link">${t('退出登录', 'Sign out')}</button></p></form>` }
  /** Where a person can go from a page that has nothing more to ask. */
  const ways = (res: Response) => { const t = inLang(res); return html`<p class="links"><a href="/do">${t('等你处理的事', 'Waiting for you')}</a><a href="/connections">${t('我的连接', 'My connections')}</a><a href="${t(JOIN_PAGE.zh, JOIN_PAGE.en)}">${t('怎么加入和连接', 'How to join and connect')}</a></p>` }
  const decision = (req: Request): Decision => { const d = field(req, 'decision'); return d === 'approve' || d === 'deny' ? d : fail('INVALID', '请选择同意或拒绝。') }
  const decide = (res: Response, yes: string) => html`<div class="actions"><button name="decision" value="approve">${yes}</button><button class="plain" name="decision" value="deny" formnovalidate>${inLang(res)('拒绝', 'Refuse')}</button></div>`

  r.get('/assets/trusted.css', (_req, res) => { res.set('Cache-Control', 'public, max-age=3600').type('css').send(CSS) })
  r.get('/language/:lang', languages(config).remember)
  // Clients show one of these next to the connection's name.
  r.get('/favicon.ico', (_req, res) => { res.set('Cache-Control', 'public, max-age=86400').type('image/x-icon').send(ICO) })
  r.get('/assets/icon-512.png', (_req, res) => { res.set('Cache-Control', 'public, max-age=86400').type('png').send(PNG) })
  // Whoever types the address of the service, or follows a link from its logs, should not meet an error.
  r.get('/', async (req, res) => {
    const me = await login.session(req), t = inLang(res)
    send(res, t('在你的智能体里使用 A2A.FUN', 'Use A2A.FUN in your agent'), html`<p>${t('查找和分享，直接对你的智能体说就可以。邀请成员、处理提案、检查和批准，由你本人在这里完成。', 'To find or share something, just ask your agent. Inviting people, deciding on proposals, checking and approving is what you do here yourself.')}</p>
      <div class="facts"><dl><dt>${t('服务地址', 'Service address')}</dt><dd><code>${config.mcpResource}</code></dd></dl></div>
      <p>${t('把这个地址加到你的智能体，再按提示登录。需要你确认时，智能体会给你一个链接。', 'Add this address to your agent, then sign in when it asks you to. When something needs your confirmation, your agent gives you a link.')}</p>${me ? html`${ways(res)}${whoami(res, me)}` : html`<p><a href="/login">${t('登录', 'Sign in')}</a></p>`}`)
  })
  r.get('/signed-in', signedIn(async (_req, res, me) => { const t = inLang(res); send(res, t('已登录', 'Signed in'), html`<p>${t('可以关闭此页面，回到你的智能体。', 'You can close this page and go back to your agent.')}</p>${ways(res)}${whoami(res, me)}`) }))

  r.get('/login', async (req, res) => {
    const next = safeNext(req.query['next'])
    if (await login.session(req)) return res.redirect(303, next)
    const go = await login.begin(res, next, req.query['another'] === '1')
    if ('redirect' in go) return res.redirect(303, go.redirect)
    const t = inLang(res)
    send(res, t('选择演示账号', 'Choose a demo account'), html`<p>${t('仅用于本机开发，账号和组织都是虚构的。mei 是“工作室”的所有者，lin 和 zhou 是成员；lin 还是“行业协会”的所有者。', 'For development on this computer only. The accounts and organizations are made up. mei owns the studio; lin and zhou are members. lin also owns the guild.')}</p><form method="post" action="/login"><input type="hidden" name="state" value="${go.devState}">
      <div class="actions">${DEV_PEOPLE.map((p) => html`<button name="person" value="${p}">${p}</button>`)}</div></form>`, { next })
  })
  r.post('/login', sameOrigin, form(), async (req, res) => { res.redirect(303, await login.devSignIn(req, res, field(req, 'state'), field(req, 'person'))) })
  r.get('/login/callback', async (req, res) => { res.redirect(303, await login.callback(req, res)) })
  r.post('/logout', ...posted(async (req, res) => { await login.signOut(req, res); const t = inLang(res), next = safeNext(field(req, 'next')); send(res, t('已退出', 'Signed out'), html`<p>${t('可以关闭此页面。', 'You can close this page.')}</p>${next !== '/signed-in' && html`<p><a href="/login?another=1&next=${encodeURIComponent(next)}">${t('用另一个账号继续', 'Continue with another account')}</a></p>`}`) }))

  const interaction = async (req: Request, res: Response) => {
    try {
      const i = await provider.interactionDetails(req, res)
      if (i.uid === req.params['uid']) return i
    } catch { /* unknown, expired, or started in another browser */ }
    return fail('NOT_FOUND', '这次授权已过期或不属于当前浏览器，请回到你的智能体重新发起。')
  }
  const requestedScopes = (i: { params: Record<string, unknown> }) => new Set(String(i.params['scope'] ?? '').split(' '))

  /** What the person had chosen when it could not be done, and why not. */
  interface Tried { message: AppError; choice: string; name: string; lookup: boolean; /** That answer was given beside an earlier agreement. */ kept: boolean }
  async function consentPage(res: Response, me: WebSession, i: { uid: string; params: Record<string, unknown> }, tried?: Tried): Promise<void> {
    const client = await provider.Client.find(String(i.params['client_id']))
    if (!client) return notFound()
    const redirect = new URL(String(i.params['redirect_uri'])), local = isLoopback(redirect.hostname), session = requestedScopes(i).has(SESSION_SCOPE) && mayUseSessions(client)
    const { email, orgs, invitations, mayCreate, earlier, last, shared, unsaid } = await viewChoices(env, me.userId, client.clientId, local), name = client.clientName ?? '', lang = langOf(res), t = inLang(res), agent = i.params['agent'] as string | undefined, named = agentName(agent)
    // Chosen already is only what leaves no question: the one organization somebody belongs to while no invitation is open, or none where there is nothing else.
    const only = session || tried || invitations.length ? undefined : orgs.length === 1 ? `org:${orgs[0]!.id}` : !orgs.length && !mayCreate ? 'none' : undefined
    const option = (value: string, title: string, note: Html | string = '', kept = false) => html`<label class="option${kept ? ' kept' : ''}${last !== undefined && value === `org:${last}` ? ' same' : ''}"><input type="radio" name="choice" value="${value}" required${only === value || tried?.choice === value ? html` checked` : ''}> ${title}${note}</label>`
    // Anybody may found an organization with a name that is taken and invite people to it, so equal names are told apart and pointed out.
    const all = [...orgs.map((o) => ({ id: o.id, name: o.name })), ...invitations.map((v) => ({ id: v.org_id, name: v.org_name }))], twin = (id: string, of: string) => all.some((o) => o.id !== id && sameName(o.name, of)), titled = (id: string, of: string) => (twin(id, of) ? `${of}（${tail(id)}）` : of)
    const idle = (lookup: boolean, owner = false) => !lookup && html`<small>${owner ? t('这个组织还没有开启自动查找。你是所有者，之后可以在“我的连接”开启。', 'Automatic lookup is not on in this organization yet. You are an owner and can switch it on later, on “My connections”.') : t('这个组织还没有开启自动查找，要等所有者开启后才会生效。', 'Automatic lookup is not on in this organization yet. It has no effect until an owner switches it on.')}</small>`
    const again = (o: (typeof orgs)[number], on: Date) => html`<label class="option again"><input type="hidden" name="asked_again:${o.id}" value="yes"><input type="checkbox" name="keep_lookup:${o.id}" value="yes"${tried?.choice === `org:${o.id}` && !tried.lookup ? '' : html` checked`}> ${t(LOOK_UP.zh, LOOK_UP.en)}<small>${t(`你在 ${day(on, lang)} 同意过，这次继续有效。不想继续，请取消勾选。之后也随时可以在“我的连接”关闭。`, `You agreed on ${day(on, lang)}, and this stays on. Untick it if you no longer want it. You can also switch it off any time later on My connections.`)}</small></label>`
    const each = session && option('session', t('每次会话单独选择', 'Choose separately for each session'), html`<small>${t('只在你自己刚刚从 A2A Companion 发起连接时选择。它能读取你有权看的受限资料，并执行敏感操作。每个会话绑定一个组织，绑定前会再次请你确认。', 'Choose this only if you yourself just started the connection from A2A Companion. It can read the restricted assets that you may see, and run sensitive operations. Each session is bound to one organization, and you are asked to confirm again before that.')}</small>`), first = COMPANION_NAME.test(name)
    // Somebody who was invited at another address of theirs would otherwise create a second organization or connect without one.
    const uninvited = !invitations.length && (email ? t(`没有发给 ${email} 的有效邀请。邀请只显示给被邀请的邮箱。如果对方邀请了另一个邮箱，请换那个邮箱登录，或请对方重新邀请。`, `No open invitation for ${email}. An invitation only shows for the invited address. If another address was invited, sign in with that one or ask to be invited again.`)
      : t('你登录的账号没有已验证的邮箱，所以看不到按邮箱发出的邀请。请换被邀请的邮箱登录。', 'The account you are signed in with has no verified address, so invitations sent to an address do not show. Sign in with the invited address.'))
    // One client keeps one connection of a kind. Where both kinds are offered, which one ends depends on the choice.
    const ends = session ? earlier.length > 0 && [t('同意后，这个智能体原来用同一种方式的连接会断开。', 'When you agree, the earlier connection of this agent of the same kind ends.')]
      : earlier.filter((c) => c.mode !== 'session').map((c) => (c.org ? t(`同意后，这个智能体原来到「${titled(c.org.id, c.org.name)}」的连接会断开。`, `When you agree, the earlier connection of this agent to "${titled(c.org.id, c.org.name)}" ends.`) : t('同意后，这个智能体原来的连接会断开。', 'When you agree, the earlier connection of this agent ends.')))
    const known = named ?? (name === UNNAMED ? t('这个智能体', 'this agent') : name)
    const keptChoice = orgs.some((o) => o.agreed && tried?.choice === `org:${o.id}`)
    send(res, t('允许这个智能体连接 A2A.FUN？', 'Allow this agent to connect to A2A.FUN?'), html`
      ${tried && html`<p class="warn" role="alert">${t(tried.message.message, problem(tried.message.code, tried.message.message))}<br>${t('这次没有授权，也没有加入或创建组织。请在下面重新选择。', 'Nothing was authorized, and no organization was joined or created. Choose again below.')}</p>`}
      <div class="facts"><dl><dt>${t('智能体自称', 'The agent calls itself')}</dt><dd>${through(agent, name, lang) ?? (name === UNNAMED ? t('没有写名称', 'It gave no name') : name)}</dd><dt>${t('授权后返回', 'After approval it returns to')}</dt><dd>${local ? t(`本机（${redirect.host}）`, `This computer (${redirect.host})`) : redirect.host ? `${redirect.protocol}//${redirect.host}` : redirect.protocol}</dd><dt>${t('你登录的邮箱', 'You are signed in as')}</dt><dd>${email ?? t('没有已验证的邮箱', 'No verified address')}</dd></dl></div>
      <p>${t('名称由智能体自己填写。如果这不是你刚刚发起的连接，请拒绝。', 'The agent chose this name itself. If you did not just start this connection, refuse it.')}</p>${named ? unsaid.some(isHelper) && html`<p class="note">${t('你原来通过辅助程序的连接会保留。不再需要时，请在“我的连接”断开。', 'Your earlier connection through a helper program stays. If you no longer need it, disconnect it on My connections.')}</p>` : isHelper(name) && helperNote(res)}
      <details><summary>${t('它可以做什么', 'What it can do')}</summary><ul><li>${t('查看你的账号名称、你加入的组织和收到的邀请', 'See your account name, the organizations you belong to and the invitations you received')}</li><li>${t('在所选组织内，按你的权限查找和读取资料', 'In the organization you choose, find and read assets within your permissions')}</li><li>${session ? t('为你准备提交、邀请、导出等操作。需要确认的操作，只有你在安全页面点确认后才会执行', 'Prepare actions for you, such as proposals, invitations and exports. An action that needs confirmation runs only after you confirm it on a secure page') : t('为你准备分享等操作。需要确认的操作，只有你在安全页面点确认后才会执行', 'Prepare actions for you, such as sharing something. An action that needs confirmation runs only after you confirm it on a secure page')}</li><li>${t('固定使用一个组织的连接只能访问那个组织，看不到受限资料，也不能替你邀请成员、批准内容或导出。这些由你自己在这个网站完成。', 'A connection that always uses one organization can access only that one. It cannot see restricted assets, and it cannot invite members, approve content or export for you. You do that yourself on this website.')}</li><li>${t('它不会得到你的登录密码，也不能使用其他智能体的授权', 'It does not get your sign-in password, and it cannot use the authorization of other agents')}</li></ul></details>
      <form method="post">${csrf(me)}<fieldset><legend>${t('这个连接使用哪个组织', 'Which organization this connection uses')}</legend>
        ${uninvited && !orgs.length && html`<p class="muted">${uninvited}</p>`}
        ${first && each}
        ${orgs.map((o) => html`${option(`org:${o.id}`, `${t('固定使用：', 'Always use: ')}${titled(o.id, o.name)}`, idle(o.lookup, o.owner) || '', !!o.agreed)}${o.agreed && again(o, o.agreed)}`)}
        ${invitations.map((v) => option(`invite:${v.invitation_id}`, t('接受邀请，加入并固定使用这个组织', 'Accept the invitation: join this organization and always use it'), html`<dl><dt>${t('组织', 'Organization')}</dt><dd><strong>${titled(v.org_id, v.org_name)}</strong></dd><dt>${t('邀请人', 'Invited by')}</dt><dd>${v.invited_by}</dd><dt>${t('邀请人邮箱', 'Address of the inviter')}</dt><dd>${v.invited_by_email ?? t('没有记录', 'Not recorded')}</dd><dt>${t('你的权限', 'Your permissions')}</dt><dd>${v.permissions.map((p) => t(LABEL[p], say(LABEL[p]))).join(t('、', ', '))}</dd><dt>${t('邀请到期', 'Expires')}</dt><dd>${when(v.expires_at, lang)}</dd></dl>
          ${twin(v.org_id, v.org_name) && html`<small>${t('注意：上面或下面还有一个同名的组织，它们不是同一个。请按邀请人邮箱核对。', 'Careful: another organization in this list has the same name. They are not the same one. Check the address of whoever invited you.')}</small>`}${idle(v.lookup)}`))}
        ${mayCreate && html`${option('new', t('创建新组织并固定使用它', 'Create a new organization and always use it'))}<div class="founding${tried?.name ? ' shown' : ''}">
        <p><input type="text" name="org_name" maxlength="120" autocomplete="off" value="${plainName(tried?.name ?? '')}" aria-label="${t('新组织的名称', 'Name of the new organization')}" placeholder="${t('新组织的名称', 'Name of the new organization')}"></p>
        <p>${t('创建以后，你可以在这个网站邀请成员。同意连接后，打开“等你处理的事”：', 'Once it is created, you can invite people on this website. After you allow the connection, open “Waiting for you”: ')}<code>${config.appOrigin}/do</code></p>
        <div class="facts">${describe(FOUNDER, '', lang)}</div></div>`}
        ${option('none', t('暂不选择组织', 'No organization for now'), html`<small>${t('只能查看和接受邀请、创建组织。', 'It can only see and accept invitations, and create organizations.')}</small>`)}
        ${!first && each}${uninvited && !!orgs.length && html`<details><summary>${t('没有看到你的邀请？', 'Is an invitation missing?')}</summary><p>${uninvited}</p></details>`}
      </fieldset>
      ${ends && ends.map((x) => html`<p class="note">${x}</p>`)}${(last !== undefined || shared) && html`<p class="note${shared ? '' : ' moved'}">${t(`连接好以后，请在 ${known} 新开一个对话。旧对话里还留着原来组织的内容。`, `Once connected, open a new conversation in ${known}. The old one still holds content of the previous organization.`)}</p>`}
      <label class="option lookup"><input type="checkbox" name="auto_lookup" value="yes"${tried?.lookup && !tried.kept && !keptChoice ? html` checked` : ''}> ${t(LOOK_UP.zh, LOOK_UP.en)}<small>${t('想让智能体在工作时自己查找组织的方法，就勾选这一项。组织的所有者也要允许才会生效。随时可以在“我的连接”关闭。', 'Tick this if you want your agent to look up your organization\'s methods while you work. An owner of the organization must allow it too. You can switch it off any time on My connections.')}</small></label>${lookupFacts(res)}
      ${decide(res, t('同意连接', 'Allow connection'))}</form>${whoami(res, me)}`,
      // Browsers apply form-action to every redirect that follows. A hosted client may pass the person on to a second site of its own, so any https
      // address may follow an https one. Which address gets the code was checked before. An IPv6 address cannot be written in a policy.
      { ...(tried ? { status: tried.message.status } : {}), formAction: redirect.protocol === 'http:' && !redirect.hostname.startsWith('[') ? redirect.origin : redirect.protocol })
  }
  r.get('/consent/:uid', signedIn(async (req, res, me) => consentPage(res, me, await interaction(req, res))))
  r.post('/consent/:uid', ...posted(async (req, res, me) => {
    const i = await interaction(req, res)
    if (i.result) return res.redirect(303, i.returnTo)
    if (decision(req) === 'deny') return provider.interactionFinished(req, res, { error: 'access_denied', error_description: 'the person declined' }, { mergeWithLastSubmission: false })
    const requested = requestedScopes(i), name = field(req, 'org_name'), wanted = field(req, 'choice')
    let grantId: string | undefined, autoLookup = field(req, 'auto_lookup') === 'yes', kept = false
    try {
      const [, only, kind = only, id = ''] = /^(?:(session|none|new)|(org|invite):([\w-]{1,80}))$/.exec(wanted) ?? []
      // Where the page showed an earlier agreement, the box beside it counts and not the general one, which was hidden.
      if (kind === 'org' && field(req, `asked_again:${id}`)) { kept = true; autoLookup = field(req, `keep_lookup:${id}`) === 'yes' }
      // Someone who typed a name meant to create it. Which of the two they want is not ours to guess.
      if (kind !== 'new' && name.trim()) return fail('INVALID', '你填写了新组织的名称，但没有选中“创建新组织”。请选中它，或者清空名称。')
      const choice: Choice = kind === 'session' && requested.has(SESSION_SCOPE) ? { kind } : kind === 'none' ? { kind } : kind === 'new' ? { kind, name } : kind === 'org' || kind === 'invite' ? { kind, id } : fail('INVALID', '请选择这个连接使用哪个组织。')
      grantId = await grantConnection(env, provider, config, { uid: i.uid, userId: me.userId, clientId: String(i.params['client_id']), requested, choice, autoLookup, kept, agent: knownAgent([i.params['agent'] ?? []].flat() as string[]) })
    } catch (e) {
      // Nothing was done, so the page comes back with what is open now and with the person's own entries. A choice that is gone is simply not there.
      if (e instanceof AppError && e.code !== 'INTERNAL') return consentPage(res, me, i, { message: e, choice: wanted, name, lookup: autoLookup, kept })
      res.locals['back'] = html`<p>${inLang(res)('这次没有授权，也没有加入或创建组织。', 'Nothing was authorized, and no organization was joined or created.')}<a href="/consent/${i.uid}">${inLang(res)('重新选择', ' Choose again')}</a></p>`
      throw e
    }
    if (!grantId) {
      // Two quick taps on the button: the browser shows only the answer to the second, so that one has to lead back to the client as well.
      for (let n = 0; n < 40; n++) {
        const first = await interaction(req, res).catch(() => undefined)
        if (!first) break
        if (first.result) return res.redirect(303, first.returnTo)
        await new Promise((done) => setTimeout(done, 50))
      }
      return fail('CONFLICT', '这次授权已经处理过，请回到你的智能体。')
    }
    return provider.interactionFinished(req, res, { login: { accountId: me.userId, remember: false }, consent: { grantId } }, { mergeWithLastSubmission: false })
  }))

  // Narrowing a license or pausing something runs without being asked about, so what waits here for an approval would open something.
  const ONLY_TO_OPEN = new Set(['manage_license', 'set_org_controls'])
  /** Whether the operator's stop holds back what this confirmation is for. An operation we do not know waits as well. */
  const heldBack = (action: string): boolean => { const op = getOp(action); return !op || !goesOn(op) || ONLY_TO_OPEN.has(action) }
  type Confirming = Awaited<ReturnType<typeof viewConfirmation>>
  /** Carried out here. `first`: just now, with the operation's own answer, which speaks of the person to an agent. */
  const doneHere = (res: Response, me: WebSession, c: Confirming, first?: Row): void => {
    const t = inLang(res), lang = langOf(res), joined = ['create_org', 'accept_invite'].includes(c.action), connect = !!first && joined && !first['in_use'], wait = c.action === 'commit_share' ? (first?.['next'] ?? first?.['notice']) as string | undefined : undefined, unfinished = wait === UNFINISHED || wait === NOBODY, alone = !!wait && !first?.['next']
    send(res, t('已完成', 'Done'), html`<p class="note" role="status"><strong>${(DONE[c.action] ?? { zh: '已经执行。', en: 'It has been carried out.' })[lang]}</strong></p>${first && joined && html`<p>${!connect ? askYourself(lang) : t('要在这个智能体里使用它，请重新连接 A2A.FUN，并在授权页面上选择它。', 'To use it in this agent, connect A2A.FUN again and choose it on the page that opens.')}</p>`}${wait && html`<p>${t(wait, (tell(wait) ?? wait).replace('The person can', 'You can'))}</p>`}${first && joined && firstMethod(lang)}
      <p>${connect || unfinished || alone ? '' : t('不用再做别的。', 'Nothing more to do here. ')}${t('可以回到对话，也可以关闭这个页面。', 'You can go back to the conversation or close this page.')}</p>${ways(res)}${whoami(res, me)}`)
  }
  /** Whether the same yes may still work a little later. */
  const passing = (why: AppError): boolean => why.retryable || why.code === 'INTERNAL'
  /** Agreed to but not done. Where trying again may help, the yes stays valid until it expires, here and for the agent, or until it is taken back here. */
  const notDone = (res: Response, me: WebSession, c: Confirming, why?: AppError): void => {
    const t = inLang(res), again = !why || passing(why)
    send(res, t('没有执行', 'Not done'), html`<p class="warn" role="alert">${why ? html`${t('没有执行：', 'Nothing was done: ')}${t(why.message, problem(why.code, why.message))}` : t('你已确认，但还没有执行。', 'You confirmed it, but it has not been carried out.')}</p>
      ${again ? html`<form method="post">${csrf(me)}${decide(res, why ? t('再试一次', 'Try again') : t('现在执行', 'Do it now'))}</form>` : html`<p>${t('需要的话，请让你的智能体重新准备。', 'If you still want it, ask your agent to prepare it again.')}</p>`}${whoami(res, me)}`, { status: why?.status ?? 200 })
  }
  r.get('/confirm/:id', signedIn(async (req, res, me) => {
    const c = await viewConfirmation(env, me.userId, String(req.params['id']))
    if (c.atOnce && c.status === 'consumed') return doneHere(res, me, c)
    if (c.atOnce && c.status === 'confirmed' && c.expiresAt > env.now()) return notDone(res, me, c)
    const open = c.status === 'pending' && c.expiresAt > env.now() && !c.stale && !c.paused, lang = langOf(res), t = inLang(res), title = t('确认操作', 'Confirm an action')
    if (!open) return send(res, title, html`<p>${c.status !== 'pending' ? answered(c.status, c.expiresAt, env.now(), lang) : c.paused && c.leaving ? html`${t('组织正在核对成员和授权，暂时只有所有者可以进入，所以这里不显示内容。你仍然可以退出。', 'The organization is checking its members and authorizations. For now only owners can enter, so the content is not shown here. You can still leave.')} <a href="/do/leave/${c.leaving}">${t('退出组织…', 'Leave…')}</a>` : c.paused ? t('组织正在核对成员和授权，暂时只有所有者可以进入，所以这里不显示内容，也不能确认。重新开放后，请回到智能体重新发起。', 'The organization is checking its members and authorizations. For now only owners can enter, so the content is not shown here and cannot be confirmed. Once it is open again, go back to your agent and start again.')
      : c.stale ? t('组织内的权限已变化，请回到智能体重新预览。', 'Permissions in the organization have changed. Go back to your agent and preview again.') : t('确认已过期，请回到智能体重新预览。', 'This confirmation has expired. Go back to your agent and preview again.')}</p>${whoami(res, me)}`)
    if (heldBack(c.action) && await env.db.tx({}, writesStopped)) return send(res, title, html`<p class="warn" role="alert">${t(STOPPED, problem('UNAVAILABLE', STOPPED))}</p>${whoami(res, me)}`, { status: 503 })
    const operation = c.action === 'commit_share' ? '提交提案' : getOp(c.action)?.title ?? c.action
    const { main, technical, open: unfolded } = inParts(c.action, forPage(c.action, c.preview, lang))
    send(res, title, html`
      <div class="facts"><dl><dt>${t('操作', 'Action')}</dt><dd><strong>${t(operation, TITLES[operation] ?? operation)}</strong></dd>${!(c.org === null && c.preview && '组织' in c.preview) && html`<dt>${t('组织', 'Organization')}</dt><dd>${c.org ?? t('不属于任何组织', 'Does not belong to any organization')}</dd>`}<dt>${t('智能体自称', 'The agent calls itself')}</dt><dd>${through(c.agent, null, lang) ?? itself(c.client, lang, c.called)}</dd>
        <dt>${t('有效期至', 'Valid until')}</dt><dd>${when(c.expiresAt, lang)}</dd></dl></div>
      <h2>${t('将要执行的内容', 'What will be done')}</h2><div class="preview">${describe(main, '', lang)}</div><details${unfolded && html` open`}><summary>${t('技术信息', 'Technical details')}</summary><div class="preview">${technical && describe({ details: technical }, '', lang)}<dl><dt>${t('核对码', 'Check code')}</dt><dd><code>${c.digest}</code></dd></dl></div></details>
      ${OWN_TEXT.includes(c.action) && html`<p>${t('这份内容已经到达 A2A.FUN，组织里只有你能看到。不确认，过了有效期就清除。', 'This content has already reached A2A.FUN. In the organization only you can see it. If you do not confirm, it is erased when the time above runs out.')}</p>`}
      <p>${t('请核对全部内容。确认只对这份内容有效一次。', 'Check all of it. Your confirmation is valid once, and only for this content.')}</p>
      <form method="post">${csrf(me)}<input type="hidden" name="digest" value="${c.digest}">${decide(res, t('确认执行', 'Confirm and run'))}</form>${whoami(res, me)}`)
  }))
  r.post('/confirm/:id', ...posted(async (req, res, me) => {
    const wanted = decision(req), id = String(req.params['id'])
    const c = await viewConfirmation(env, me.userId, id), { action } = c
    if (wanted === 'approve' && heldBack(action)) await env.db.tx({}, refuseWhenStopped)
    const { status } = await decideConfirmation(env, me.userId, id, wanted, field(req, 'digest'))
    if (c.atOnce && status === 'consumed') return doneHere(res, me, c)
    if (c.atOnce && status === 'confirmed') {
      // Under what holds at this moment. The same key for every press: a second one waits for the first and gets its answer.
      const share = action === 'commit_share', out = await execute(env, { userId: me.userId, connectionId: c.connection }, getOp(action)!, share ? { intent_id: id } : {}, { idempotencyKey: pageKey(id), ...(share ? {} : { intentId: id }) }).catch(toAppError)
      if (!(out instanceof AppError)) return doneHere(res, me, c, out.data)
      return !passing(out) && await endConfirmation(env, me.userId, id) === 'consumed' ? doneHere(res, me, c) : notDone(res, me, c, out)
    }
    send(res, inLang(res)('确认操作', 'Confirm an action'), html`<p>${outcome(status, wanted, langOf(res))}</p>${status === 'confirmed' && ['create_org', 'accept_invite'].includes(action) && firstMethod(langOf(res))}${ways(res)}${whoami(res, me)}`)
  }))

  r.get('/bind/:id', signedIn(async (req, res, me) => {
    const b = await viewBinding(env, me.userId, String(req.params['id']))
    const open = b.status === 'pending' && b.expiresAt > env.now(), lang = langOf(res), t = inLang(res)
    if (!open) return send(res, t('选择组织', 'Choose an organization'), html`<p>${b.status === 'pending' ? t('请求已过期，请回到智能体重新选择。', 'This request has expired. Go back to your agent and choose again.') : answered(b.status, b.expiresAt, env.now(), lang)}</p>${whoami(res, me)}`)
    send(res, t('让这次会话使用这个组织？', 'Let this session use this organization?'), html`
      <div class="facts"><dl><dt>${t('组织', 'Organization')}</dt><dd><strong>${b.org}</strong></dd><dt>${t('智能体自称', 'The agent calls itself')}</dt><dd>${through(b.agent, null, lang) ?? itself(b.client, lang, b.called)}</dd><dt>${t('有效期至', 'Valid until')}</dt><dd>${when(b.expiresAt, lang)}</dd></dl></div>
      <p>${t('同意后，这个会话可以读取你有权看的受限资料，并执行敏感操作。', 'If you agree, this session can read the restricted assets that you may see, and run sensitive operations.')}</p>
      <p>${t('只影响发起请求的那一个会话。要换组织，请新开会话。如果这不是你刚刚发起的，请拒绝。', 'This affects only the one session that asked. To use another organization, open a new session. If you did not just start this, refuse it.')}</p>
      ${b.autoLookup && html`<p>${t('你已允许这个智能体自动查找。这次会话里，它也会在这个组织查找已批准的方法。可以在', 'You allowed this agent to look things up automatically. In this session it does so in this organization too. You can switch that off on ')}<a href="/connections">${t('我的连接', 'My connections')}</a>${t('关闭。', '.')}</p>`}
      <form method="post">${csrf(me)}${decide(res, t('同意使用', 'Agree'))}</form>${whoami(res, me)}`)
  }))
  r.post('/bind/:id', ...posted(async (req, res, me) => {
    const wanted = decision(req), { status } = await decideBinding(env, me.userId, String(req.params['id']), wanted)
    send(res, inLang(res)('选择组织', 'Choose an organization'), html`<p>${outcome(status, wanted, langOf(res))}</p>`)
  }))

  r.get('/connections', signedIn(async (_req, res, me) => {
    const { connections, orgs } = await viewConnections(env, me.userId), lang = langOf(res), t = inLang(res)
    const titled = (id: string, name: string) => (orgs.some((o) => o.id !== id && sameName(o.name, name)) ? `${name}（${tail(id)}）` : name), asking = orgs.filter((o) => !o.lookup), button = (change: string, text: string) => html`<button class="plain" name="change" value="${change}">${text}</button>`
    const newer = (c: Row, same: (o: Row) => boolean): boolean => connections.some((o) => o['ready'] && o['mode'] === c['mode'] && o['created_at'] > c['created_at'] && same(o))
    const row = (c: Row) => {
      const name = c['called'] as string | null, ready = !!c['ready'], session = c['mode'] === 'session', on = !!c['auto_lookup_at'], usable = session || c['org_name'], dead = !usable && !!c['bound_org'], quiet = on && (session ? orgs.length > 0 && asking.length === orgs.length : c['auto_suggest'] === false)
      return html`<div class="facts"><dl><dt>${t('组织', 'Organization')}</dt><dd><strong>${session ? t('每次会话单独选择', 'Chosen separately for each session') : c['org_name'] ? titled(c['bound_org'], c['org_name']) : c['back'] ? t('你仍是那个组织的成员，但这个连接不能再用。请在智能体里重新连接，再断开这个', 'You belong to that organization, but this connection no longer works. Connect again in the agent, then disconnect this one') : c['bound_org'] ? t('你已不在那个组织，这个连接不能再用', 'You are no longer in that organization, so this connection cannot be used') : t('没有选择组织', 'None')}</strong></dd>
        <dt>${t('智能体自称', 'The agent calls itself')}</dt><dd>${through(c['agent'], name, lang) ?? itself(c['client_kind'], lang, name)}</dd>
        <dt>${t('连接时间', 'Connected since')}</dt><dd>${when(c['created_at'], lang)}</dd>
        ${dead ? '' : html`<dt>${t('自动查找', 'Automatic lookup')}</dt><dd>${!ready ? t('这个连接现在不能用', 'This connection cannot be used now') : on ? t(`已开启，${day(c['auto_lookup_at'], lang)}同意`, `On, agreed ${day(c['auto_lookup_at'], lang)}`) : usable ? t('已关闭', 'Off') : t('没有组织可查找。要使用组织，请在智能体里重新连接', 'There is no organization to look in. To use one, connect again in the agent')}${ready && quiet && t('。组织还没有开启自动查找，所以现在不会查找，见下面的“我的组织”', '. The organization has not switched automatic lookup on, so nothing is looked up now. See “My organizations” below')}${ready && on && env.lookupOffFor?.has(c['client_kind']) && t('。服务暂时关闭了这类智能体的自动查找，你主动要求时仍可查找', '. It is paused for this kind of agent. You can still ask for a method')}</dd>`}</dl>
        ${!ready && html`<p class="note">${t('登录没有完成，或者很久没有使用。想继续用，请在智能体里重新连接。不需要的，可以断开。', 'The sign-in was not completed, or it was not used for a long time. To use it, connect again in the agent. If you do not need it, disconnect it.')}</p>`}
        ${!c['agent'] && isHelper(name) && helperNote(res)}
        ${newer(c, (o) => isHelper(name) && !c['agent'] && !!o['agent'] && isHelper(o['called'])) ? html`<p class="note">${t('你有较新的连接，它说明了是哪个智能体。如果这个已经不用，可以断开。', 'You have a newer connection that says which agent it is for. If you no longer use this one, disconnect it.')}</p>` : name && name !== UNNAMED && newer(c, (o) => o['called'] === name && o['agent'] === c['agent']) && html`<p class="note">${t('有一个同名的较新连接。如果这个已经不用，可以断开。', 'There is a newer connection with the same name. If you no longer use this one, disconnect it.')}</p>`}
        <form method="post">${csrf(me)}<input type="hidden" name="connection" value="${c['id']}">${!ready || dead ? '' : on ? html`<div class="actions">${button('off', t('关闭自动查找', 'Switch automatic lookup off'))}</div>` : !!usable && html`<div class="actions">${button('on', t('开启自动查找', 'Switch automatic lookup on'))}</div>`}
        ${ready && on && !dead && FORGETFUL.test(agentName(c['agent']) ?? name ?? '') && html`<p class="muted">${t('可选：把这一行放进这个智能体的长期说明里。以后关闭自动查找时，请删掉它。', 'Optional: put this line into this agent\'s standing instructions. Remove it if you switch lookup off.')}</p><p><code>${STANDING}</code></p>`}
        <details><summary>${t('断开连接…', 'Disconnect…')}</summary><p>${t('断开后立即失效，要重新授权才能再用。你仍然是组织的成员。', 'It stops working at once and needs a new authorization to be used again. You remain a member of your organizations.')} ${t(COPIES_REMAIN, 'What has already been read, copied or downloaded cannot be recalled.')}</p><p>${t('只在智能体里删掉 A2A.FUN，不会结束它的访问。最好先在智能体里删掉，再在这里断开，它就不会又请你登录。', 'Removing A2A.FUN from the agent alone does not end its access. It is best to remove it there first and then disconnect here, so that it does not ask you to sign in again.')}</p><div class="actions">${button('disconnect', t('确定断开', 'Yes, disconnect'))}</div></details></form></div>`
    }
    // Members see who can change it: otherwise somebody who agreed for their own client waits for nothing.
    const allowed = (o: (typeof orgs)[number]) => html`<div class="facts"><dl><dt>${t('组织', 'Organization')}</dt><dd><strong>${titled(o.id, o.name)}</strong></dd><dt>${t('成员自动查找', 'Automatic lookup by members')}</dt><dd>${o.lookup ? t('允许', 'Allowed') : t('没有开启', 'Not switched on')}${!o.owner && (o.lookup ? t('。所有者可以关闭', '. An owner can switch it off') : t('。只有所有者可以在这个页面开启', '. Only an owner can switch it on, on this page'))}${!!o.owners.length && t('：', ': ')}${o.owners.join(t('、', ', '))}</dd></dl>${closingNote(o.closing, lang)}
      ${o.owner && html`<form method="post">${csrf(me)}<input type="hidden" name="org" value="${o.id}"><div class="actions">${o.lookup ? button('org_off', t('为整个组织关闭', 'Switch off for the organization')) : button('org_on', t('允许成员自动查找', 'Allow it for members'))}</div></form>`}<p class="links">${o.owner && html`<a href="/do/people/${o.id}">${t('组织成员', 'Organization members')}</a>`}<a href="/do/leave/${o.id}">${t('退出组织…', 'Leave…')}</a></p></div>`
    // The four ways to stop, side by side, because each is easily taken for another.
    const looks = lookingUp(connections), stops: [string, string, string][] = [
      [t('这次不用', 'Not this time'), t('直接告诉智能体“这次不用”', 'Just tell your agent'), t('只有这项工作', 'Only this piece of work')],
      ...(connections.length ? [[t('不再自动查找', 'No more automatic lookup'), looks ? t(`下面的〔关闭自动查找〕${looks > 1 ? '。要在所有智能体停止，用〔全部关闭自动查找〕' : ''}`, `“Switch automatic lookup off” below${looks > 1 ? '. To stop it in every agent, use “Switch automatic lookup off everywhere”' : ''}`) : t('现在没有开启', 'It is not on now'), looks > 1 ? t('那个智能体，或全部智能体。你主动要求时仍可查找', 'That agent, or all of them. You can still ask') : t('只有那个智能体。你主动要求时仍可查找', 'Only that agent. You can still ask')],
        [t('断开一个智能体', 'Disconnect an agent'), t('下面的〔断开连接〕', '“Disconnect” below'), t('只有那个智能体。你仍是组织成员', 'Only that agent. You stay a member')]] as [string, string, string][] : []),
      ...(orgs.length ? [[t('退出组织', 'Leave an organization'), t('下面的〔退出组织…〕', '“Leave…” below'), t('你所有智能体在这个组织的访问。已批准的内容留在组织，其他组织不变', 'Your access there in every agent. Approved content stays; other organizations do not change')]] as [string, string, string][] : [])]
    const table = html`<table><thead><tr><th>${t('你想要', 'You want')}</th><th>${t('怎么做', 'How')}</th><th>${t('影响', 'What it affects')}</th></tr></thead><tbody>${stops.map(([want, how, what]) => html`<tr><th>${want}</th><td>${how}</td><td>${what}</td></tr>`)}</tbody></table>`
    send(res, t('我的连接', 'My connections'), html`<p>${connections.some((c) => c['ready'] && (c['mode'] === 'session' || c['org_name'])) && html`${connections.some((c) => looksItself(env, c, orgs)) ? t('连接好了。照常工作就行。', 'Connected. Just work as usual.')
      : t('连接好了。你的智能体只在你要求时查找，比如说：“看看组织里有没有适合这项工作的方法”。想让它在工作时自己查找，请看下面的“自动查找”。', 'Connected. Your agent looks only when you ask, for example: “See whether my organization has a method for this work.” To let it look by itself while you work, see “Automatic lookup” below.')}<br>`}${connections.some((c) => c['ready'] && (c['mode'] === 'session' || c['org_name'] || !c['bound_org'])) ? t('这些智能体可以代表你使用 A2A.FUN。', 'These agents can use A2A.FUN on your behalf.') : connections.length ? t('下面的连接现在都不能用。想继续用，请在智能体里重新连接。不需要的，可以断开。', 'None of the connections below works any more. To go on, connect again in the agent. Disconnect what you do not need.') : t('现在没有智能体连接到你的账号。', 'No agent is connected to your account now.')}</p>${!!(connections.length || orgs.length) && table}${looks > 1 && html`<form method="post">${csrf(me)}<div class="actions">${button('off_everywhere', t('全部关闭自动查找', 'Switch automatic lookup off everywhere'))}</div></form>`}
      ${connections.map(row)}${!!connections.length && html`<h2>${t('开启自动查找意味着什么', 'What it means to switch automatic lookup on')}</h2>${lookupFacts(res)}<p class="muted">${t('开启后，新的对话会自动使用。正在进行的对话，对智能体说“开始自动查找”就可以。', 'After you switch it on, new conversations use it by themselves. In one that is already open, tell your agent “Start looking things up”.')}</p>`}
      ${!!orgs.length && html`<h2>${t('我的组织', 'My organizations')}</h2><p>${t('自动查找要两边都同意：每位成员为自己的智能体开启，所有者允许整个组织使用。', 'Automatic lookup takes both: each member switches it on for their own agent, and an owner allows it for the organization.')}</p>${orgs.map(allowed)}`}${ways(res)}${whoami(res, me)}`)
  }))
  r.post('/connections', ...posted(async (req, res, me) => {
    const change = field(req, 'change')
    if (change === 'org_on' || change === 'org_off') await changeOrgLookup(env, me.userId, field(req, 'org'), change === 'org_on')
    else if (change === 'on' || change === 'off' || change === 'disconnect') await changeConnection(env, me.userId, field(req, 'connection'), change)
    else if (change === 'off_everywhere') await stopEverywhere(env, me.userId)
    else return fail('INVALID', '请选择要做什么。')
    res.redirect(303, '/connections')
  }))

  r.get('/exports/:id', signedIn(async (req, res, me) => {
    const ticket = await issueTicket(env, me.userId, String(req.params['id'])), t = inLang(res), until = when(new Date(ticket.expires_at), langOf(res))
    send(res, t('下载组织导出包', 'Download the organization\'s export'), html`
      <div class="facts"><dl><dt>${t('大小', 'Size')}</dt><dd>${size(ticket.size_bytes)}</dd><dt>${t('整包摘要', 'Package digest')}</dt><dd><code>${ticket.package_digest}</code></dd></dl></div>
      <p>${t(`这个按钮只能使用一次，${until}前有效。请记下整包摘要，用来核对文件是否完整。`, `This button works only once, and only until ${until}. Keep a note of the package digest, to check that the file is complete.`)}</p>
      <form method="post" action="/exports/download">${csrf(me)}<input type="hidden" name="export" value="${req.params['id']}"><input type="hidden" name="ticket" value="${ticket.ticket}"><div class="actions"><button>${t('下载', 'Download')}</button></div></form>${whoami(res, me)}`)
  }))
  r.post('/exports/download', ...posted(async (req, res, me) => {
    const id = field(req, 'export'), d = await redeemDownload(env, me.userId, field(req, 'ticket')).catch((e: unknown) => {
      // The page stays open after a download, so pressing the button again is the natural next step.
      if (/^[\w-]{1,80}$/.test(id)) res.locals['back'] = html`<p><a href="/exports/${id}">${inLang(res)('重新打开下载页', 'Open the download page again')}</a></p>`
      throw e
    })
    res.type('application/zip').attachment(d.filename).send(Buffer.from(d.body))
  }))

  // Showing the key is a one-time act, so opening the link must not spend it.
  r.get('/connectors/:id', signedIn(async (req, res, me) => {
    const t = inLang(res)
    send(res, t('查看业务连接密钥', 'See the key of a business connection'), html`
    <div class="facts"><dl><dt>${t('业务连接', 'Business connection')}</dt><dd><code>${req.params['id']}</code></dd></dl></div>
    <p>${t('只有组织所有者可以查看，而且只显示一次。请准备好把它填入业务系统，不要发给智能体。', 'Only an owner of the organization can see it, and it is shown only once. Be ready to enter it in the business system. Do not send it to an agent.')}</p>
    <form method="post">${csrf(me)}<div class="actions"><button>${t('显示密钥', 'Show the key')}</button></div></form>${whoami(res, me)}`)
  }))
  r.post('/connectors/:id', ...posted(async (req, res, me) => {
    const k = await revealConnectorSecret(env, me.userId, String(req.params['id'])), t = inLang(res)
    send(res, t('业务连接密钥', 'Business connection key'), html`<div class="facts"><dl><dt>${t('密钥', 'Key')}</dt><dd><code>${k.secret}</code></dd><dt>${t('编号', 'ID')}</dt><dd><code>${k.key_ref}</code></dd><dt>${t('请求头', 'Request headers')}</dt><dd>${k.headers.join(t('、', ', '))}</dd><dt>${t('接收地址', 'Address to send to')}</dt><dd><code>${new URL(config.mcpResource).origin}/v1/connectors/${req.params['id']}/events</code></dd></dl></div>
      <p>${t('对每次发送的原始内容签名，不要压缩请求体。关闭此页面后不能再次查看。如已丢失，请更换密钥。', 'Sign the exact content of each message, and do not compress the request body. After you close this page you cannot see the key again. If it is lost, replace it with a new key.')}</p>`)
  }))

  const kit: PageKit = { send, field, signedIn, posted, csrf, whoami, ways, client: (res, c) => agentName(c.agent) ?? itself(c.kind, langOf(res), c.called) }
  r.use(actPages(env, kit)).use(joinPages(env, kit)).use(peoplePages(env, kit)).use(questionPages(env, kit)).use(keepingPages(env, kit))

  const onError: express.ErrorRequestHandler = (e, _req, res, _next) => {
    const err = toAppError(e)
    if (err.code === 'INTERNAL') env.log('web.failed', { name: (e as Error)?.name ?? 'Error', request_id: res.locals['requestId'] })
    if (res.headersSent) { res.end(); return }
    sendProblem(res, err)
  }
  r.use(onError)
  return r
}

export function sendProblem(res: Response, err: AppError): void {
  if (err instanceof HttpError) res.set(err.headers)
  const lang = langOf(res), t = inLang(res)
  const body = html`<p>${t(err.message, problem(err.code, err.message))}</p>${res.locals['back']}<p class="muted">${t('请求编号：', 'Request ID: ')}<code>${res.locals['requestId']}</code></p>${res.locals['account'] && err.code === 'NOT_FOUND' ? html`<p>${t('如果链接是给你的，请核对下面是不是你要用的账号。', 'If the link was meant for you, check that the account below is the one you want to use.')}</p>` : ''}${res.locals['account']}`
  res.status(err instanceof HttpError ? err.httpStatus : err.status).set('Content-Security-Policy', csp()).type('html').send(page(err.code === 'NOT_FOUND' ? t('没有找到', 'Not found') : t('操作没有完成', 'The action was not completed'), body, lang, otherLanguage(res.req, lang)))
}
const size = (bytes: number): string => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)
export const csp = (formAction = ''): string => `default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'${formAction ? ` ${formAction}` : ''}`
