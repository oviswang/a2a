/** Trusted pages. Together with pages/confirm.ts the only code outside core/ that may import core/trusted.ts. */
import { readFileSync } from 'node:fs'
import express, { type Request, type RequestHandler, type Response } from 'express'
import type { Provider } from 'oidc-provider'
import type { Row } from '#core/db.ts'
import type { Env } from '#core/types.ts'
import { AppError, fail, notFound } from '#core/errors.ts'
import { COPIES_REMAIN, plainName, safeEqual, sameName } from '#core/util.ts'
import { decideBinding, viewBinding, type Decision } from '#core/trusted.ts'
import { changeConnection, CHAT, changeOrgLookup, changeAskColleagues, changeUseFirst, disconnectAll, stopEverywhere, viewChoices, viewConnections, type Choice } from '#domain/connect.ts'
import { changeOrgFeedback } from '#domain/platform.ts'
import { FOUNDER, LABEL, lookingUp, looksItself } from '#ops/identity.ts'
import { viewClosing } from '#domain/act.ts'
import { issueTicket, redeemDownload } from '#domain/downloads.ts'
import { revealConnectorSecret } from '#domain/receipts.ts'
import { agentName, called, isHelper, knownAgent, saidName, through, UNNAMED } from './agents.ts'
import { isLoopback, type ServiceConfig } from './config.ts'
import { beforeYes, closingNote, CSS, day, describe, howTo, html, page, when, strong, STYLE, theirs, type Html } from './html.ts'
import { inLang, tagOf, languages, otherLanguage } from './language.ts'
import { createLogin, DEV_PEOPLE, safeNext, type WebSession } from './login.ts'
import { actPages, type PageKit } from './pages/act.ts'
import { answered, chatCovers, confirmPages, ending, nothingMore, outcome } from './pages/confirm.ts'
import { joinPages } from './pages/join.ts'
import { keepingPages } from './pages/keeping.ts'
import { peoplePages } from './pages/people.ts'
import { feedbackSwitch, platformPages } from './pages/platform.ts'
import { questionPages } from './pages/questions.ts'
import { requestPages } from './pages/requests.ts'
import { inARow, ofOurs, toldApart } from './pages/row.ts'
import { teamPages } from './pages/team.ts'
import { grantConnection, mayUseSessions, SESSION_SCOPE } from './oauth.ts'
import { HttpError, toAppError } from './respond.ts'
import { COMPANION_NAME } from './tools.ts'
import { e, z } from './texts.ts'
import { problemOf, saying } from './words.ts'

/** For a helper program that did not say which agent it serves: somebody who set up their agent does not know this name. */
const helperNote = (res: Response): Html => html`<p class="note">${inLang(res)('这是一个小的辅助程序，有些智能体通过它连接。它没有说明是哪个智能体。', 'This is a small helper program that some agents connect through. It did not say which agent.')}</p>`

/** What someone agrees to with automatic lookup, wherever they can switch it on: the gist in view, every field one tap away. `folded`: the gist is said above it in a line already, so that the button is not pushed out of sight. */
const lookupFacts = (res: Response, folded = false): Html => {
  const t = inLang(res), gist = html`<p class="muted">${t('会发送：这是哪类工作（例如“字幕检查”）、语言等几项简短信息；用了哪个方法时，也登记一次。', 'What is sent: the kind of work (for example "subtitle check"), the language and similar short facts. When it used a method, it records that too.')}<br>
    ${t('不会发送：对话、代码，以及你没有选中的文件。你决定分享时，选中的那段文字会先发到服务生成预览。你确认之前，其他成员看不到；不确认就清除。', 'What is not sent: conversations, code and files you did not choose. When you decide to share something, the text you chose goes to the service for a preview. Other members see nothing of it until you confirm, and it is erased if you do not.')}</p>`
  return html`${!folded && gist}<details><summary>${t('具体会做什么、发送什么', 'Exactly what it does and sends')}</summary>${folded && gist}<div class="facts"><dl><dt>${t('智能体会自己做', 'The agent does by itself')}</dt><dd>${t('开始一项工作时，在当时使用的组织里查找一次有没有合适的方法，写法不一致时再查一次。真正用了某个方法后，登记这次采用。', 'When it starts a piece of work, it checks once whether the organization in use has a method for it, and once more if the names differ. After it has really used one, it records that use.')}</dd>
    <dt>${t('查找时发送', 'Sent to look up')}</dt><dd>${t('任务类别、语言、市场或环境，有时还有所需的许可用途和正在使用的方法版本。', 'The task category, language, market or environment, and sometimes the license purpose needed and the version already in use.')}</dd>
    <dt>${t('登记采用时发送', 'Sent to record a use')}</dt><dd>${t('方法的版本、用途、环境和一个简短的任务名，其中不写客户或项目。', 'The version of the method, the purpose, the environment and a short task name that names no customer or project.')}</dd>
    <dt>${t('怎样关闭', 'How to switch it off')}</dt><dd>${t('在“我的连接”关闭，或对智能体说“不要再自动查找”，立即生效。组织的所有者也可以为整个组织关闭。', 'On “My connections”, or by telling your agent “Stop looking things up by yourself”. It takes effect at once. An owner can also switch it off for the whole organization.')}</dd></dl></div></details>`
}
/** Clients that pass on neither our instructions nor, before a search, our descriptions. Only a hint is shown for a name, so a wrong one does no harm. */
const FORGETFUL = /mistral|\bvibe\b|codebuddy|hermes|kimi/i
const STANDING = 'If the person agreed to automatic lookup in A2A.FUN: at the start of real work, not small talk, call suggest_assets once with a short task category. If something fits, follow it, and call report_use after real use. If nothing fits, say nothing.'

const icon = (name: string): Buffer => readFileSync(new URL(`./icons/${name}`, import.meta.url))
const ICO = icon('favicon.ico'), PNG = icon('icon-512.png'), COPY = readFileSync(new URL('./copy.js', import.meta.url))

/** `inTurn`: a page does what a call by the same person would do, so it waits for the same places, see Turns in limits.ts. */
export function webRoutes(env: Env, provider: Provider, config: ServiceConfig, inTurn: <T>(userId: string, work: () => Promise<T>) => Promise<T>): express.Router {
  const r = express.Router(), login = createLogin(env, config)
  const form = (limit = '16kb') => express.urlencoded({ extended: false, limit })

  const send = (res: Response, title: string | Html, body: Html, o: { status?: number; formAction?: string; next?: string; script?: boolean } = {}) => {
    if (res.locals['copies']) { body = html`${body}<script src="/assets/copy.js" defer></script>`; o = { ...o, script: true } }
    if (o.status) res.status(o.status)
    res.set('Content-Security-Policy', csp(o.formAction, o.script)).type('html').send(page(title, body, tagOf(res), otherLanguage(res.req, tagOf(res), o.next), mine(res)))
  }
  /** Browsers send every line break as two characters, although the field counted one. */
  const field = (req: Request, name: string): string => { const v = (req.body as Record<string, unknown> | undefined)?.[name]; return typeof v === 'string' ? v.replace(/\r\n?/g, '\n') : '' }
  /** Pages for a signed-in person; anyone else goes to sign in first, whether or not the link exists. */
  const signedIn: PageKit['signedIn'] = (fn, out) => async (req, res) => {
    const me = await login.session(req)
    // Signed in as someone else is the usual reason a link is not found, so a refusal says who is signed in.
    if (me) { res.locals['me'] = me; return inTurn(me.userId, () => fn(req, res, me)) }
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
    if (!safeEqual(field(req, 'csrf'), me.csrf)) throw new AppError('FORBIDDEN', '页面已失效，请重新打开后再试。')
    return fn(req, res, me)
  })]
  const csrf = token, notConnected: PageKit['notConnected'] = async (res, me) => !(await viewConnections(env, me.userId)).connections.some((c) => c['ready']) && howTo(tagOf(res))
  const decision = (req: Request): Decision => { const d = field(req, 'decision'); return d === 'approve' || d === 'deny' ? d : fail('INVALID', '请选择同意或拒绝。') }
  const decide = (res: Response, yes: string, removes = false, no = inLang(res)('拒绝', 'Refuse')) => html`<div class="actions${removes ? ' final' : ''}"><button${removes && html` class="plain"`} name="decision" value="approve">${yes}</button><button class="plain" name="decision" value="deny" formnovalidate>${no}</button></div>`

  // The address without a hash is what the pages of earlier versions name. Any other hash is a page from before or after a release: it gets what there is, and nobody keeps that under the wrong name.
  r.get(['/assets/trusted.css', '/assets/trusted.:hash.css'], (req, res) => { res.set('Cache-Control', req.path === STYLE ? 'public, max-age=31536000, immutable' : req.params['hash'] ? 'no-store' : 'public, max-age=3600').type('css').send(CSS) })
  r.get('/language/:lang', languages(config).remember)
  // Clients show one of these next to the connection's name.
  r.get('/favicon.ico', (_req, res) => { res.set('Cache-Control', 'public, max-age=86400').type('image/x-icon').send(ICO) })
  r.get('/assets/icon-512.png', (_req, res) => { res.set('Cache-Control', 'public, max-age=86400').type('png').send(PNG) })
  r.get('/assets/copy.js', (_req, res) => { res.set('Cache-Control', 'public, max-age=3600').type('js').send(COPY) })
  // Whoever types the address of the service, or follows a link from its logs, should not meet an error.
  r.get('/', async (req, res) => {
    const me = await login.session(req), t = inLang(res); res.locals['me'] = me
    send(res, t('在你的智能体里使用 A2A.FUN', 'Use A2A.FUN in your agent'), html`<p>${t('查找和分享，直接对你的智能体说就可以。邀请成员、处理提案、检查和批准，由你本人在这里完成。', 'To find or share something, just ask your agent. Inviting people, deciding on proposals, checking and approving is what you do here yourself.')}</p>
      <div class="facts"><dl><dt>${t('服务地址', 'Service address')}</dt><dd><code>${config.mcpResource}</code></dd></dl></div>
      <p>${t('把这个地址加到你的智能体，再按提示登录。需要你确认时，智能体会给你一个链接。', 'Add this address to your agent, then sign in when it asks you to. When something needs your confirmation, your agent gives you a link.')}</p>${me ? await notConnected(res, me) : html`${beforeYes(tagOf(res))}<p><a class="button" href="/login">${t('登录', 'Sign in')}</a></p>${howTo(tagOf(res))}`}`)
  })
  r.get('/signed-in', signedIn(async (_req, res, me) => { const t = inLang(res); send(res, t('已登录', 'Signed in'), html`<p>${t('可以关闭此页面，回到你的智能体。', 'You can close this page and go back to your agent.')}</p>${await notConnected(res, me)}`) }))

  r.get('/login', async (req, res) => {
    const next = safeNext(req.query['next'])
    if (await login.session(req)) return res.redirect(303, next)
    const go = await login.begin(res, next, req.query['another'] === '1')
    if ('redirect' in go) return res.redirect(303, go.redirect)
    const t = inLang(res)
    send(res, t('选择演示账号', 'Choose a demo account'), html`<p>${t('仅用于本机开发，账号和组织都是虚构的。mei 是“工作室”的所有者，lin 和 zhou 是成员；lin 还是“行业协会”的所有者。', 'For development on this computer only. The accounts and organizations are made up. mei owns the studio; lin and zhou are members. lin also owns the guild.')}</p><form method="post" action="/login"><input type="hidden" name="state" value="${go.devState}">
      <div class="actions">${DEV_PEOPLE.map((p) => html`<button class="plain" name="person" value="${p}">${p}</button>`)}</div></form>`, { next })
  })
  r.post('/login', sameOrigin, form(), async (req, res) => { res.redirect(303, await login.devSignIn(req, res, field(req, 'state'), field(req, 'person'))) })
  r.get('/login/callback', async (req, res) => { res.redirect(303, await login.callback(req, res)) })
  r.post('/logout', ...posted(async (req, res) => { await login.signOut(req, res); delete res.locals['me']; const t = inLang(res), next = safeNext(field(req, 'next')); send(res, t('已退出', 'Signed out'), html`<p>${t('可以关闭此页面。', 'You can close this page.')}</p>${next !== '/signed-in' && html`<p><a href="/login?another=1&next=${encodeURIComponent(next)}">${t('用另一个账号继续', 'Continue with another account')}</a></p>`}`) }))

  const interaction = async (req: Request, res: Response) => {
    try {
      const i = await provider.interactionDetails(req, res)
      if (i.uid === req.params['uid']) return i
    } catch { /* unknown, expired, or started in another browser */ }
    return fail('NOT_FOUND', '这次授权已过期或不属于当前浏览器，请回到你的智能体重新发起。')
  }
  const requestedScopes = (i: { params: Record<string, unknown> }) => new Set(String(i.params['scope'] ?? '').split(' '))

  /** What the person had chosen when it could not be done, and why not. */
  interface Tried { message: AppError; choice: string; name: string; /** It is the name that has to be changed. */ named: boolean; /** Whether they left the tick. */ chat: boolean }
  async function consentPage(res: Response, me: WebSession, i: { uid: string; params: Record<string, unknown> }, tried?: Tried): Promise<void> {
    const client = await provider.Client.find(String(i.params['client_id']))
    if (!client) return notFound()
    const redirect = new URL(String(i.params['redirect_uri'])), local = isLoopback(redirect.hostname), session = requestedScopes(i).has(SESSION_SCOPE) && mayUseSessions(client)
    const { email, orgs, invitations, mayCreate, earlier, last, shared, unsaid } = await viewChoices(env, me.userId, client.clientId, local), name = client.clientName ?? '', lang = tagOf(res), t = inLang(res), agent = i.params['agent'] as string | undefined, named = agentName(agent)
    // Chosen already is only what leaves no question: the one organization somebody belongs to while no invitation is open, or none where there is nothing else.
    const only = session || tried || invitations.length ? undefined : orgs.length === 1 ? `org:${orgs[0]!.id}` : !orgs.length && !mayCreate ? 'none' : undefined
    const option = (value: string, title: string | Html, note: Html | string = '') => html`<label class="option${last !== undefined && value === `org:${last}` ? ' same' : ''}"><input type="radio" name="choice" value="${value}" required${only === value || tried?.choice === value ? html` checked` : ''}> ${title}${note}</label>`
    // Anybody may found an organization with a name that is taken and invite people to it, so equal names are told apart and pointed out.
    const all = [...orgs.map((o) => ({ id: o.id, name: o.name })), ...invitations.map((v) => ({ id: v.org_id, name: v.org_name }))], twin = (id: string, of: string) => all.some((o) => o.id !== id && sameName(o.name, of)), titled = (id: string, of: string) => (twin(id, of) ? toldApart(lang, id, of) : of)
    const idle = (lookup: boolean, owner = false) => !lookup && html`<small>${owner ? t('这个组织还没有开启自动查找。你是所有者，之后可以在“我的连接”开启。', 'Automatic lookup is not on in this organization yet. You are an owner and can switch it on later, on “My connections”.') : t('连接以后马上可以用。只有自动查找要等这个组织的所有者开启后才会生效。', 'This connection works right away. Only automatic lookup waits until an owner of this organization switches it on.')}</small>`
    const before = (on: Date) => html`<small>${t(z`你在 ${day(on, lang)} 同意过自动查找。这次选“只连接，需要时我再让它找”，就会关闭。`, e`You agreed to automatic lookup on ${day(on, lang)}. If you choose “Connect only, ask when needed” this time, it is switched off.`)}</small>`
    const waiting = html`<code>${config.appOrigin}/do</code>`
    const each = session && option('session', t('每次会话单独选择', 'Choose separately for each session'), html`<small>${t('只在你自己刚刚从 A2A Companion 发起连接时选择。它能读取你有权看的受限资料，并执行敏感操作。每个会话绑定一个组织，绑定前会再次请你确认。', 'Choose this only if you yourself just started the connection from A2A Companion. It can read the restricted assets that you may see, and run sensitive operations. Each session is bound to one organization, and you are asked to confirm again before that.')}</small>`), first = COMPANION_NAME.test(name)
    // Somebody who was invited at another address of theirs would otherwise create a second organization or connect without one.
    const uninvited = !invitations.length && (email ? t(z`没有发给 ${email} 的有效邀请。邀请只显示给被邀请的邮箱。如果对方邀请了另一个邮箱，请换那个邮箱登录，或请对方重新邀请。`, e`No open invitation for ${email}. An invitation only shows for the invited address. If another address was invited, sign in with that one or ask to be invited again.`)
      : t('你登录的账号没有已验证的邮箱，所以看不到按邮箱发出的邀请。请换被邀请的邮箱登录。', 'The account you are signed in with has no verified address, so invitations sent to an address do not show. Sign in with the invited address.'))
    // One client keeps one connection of a kind. Where both kinds are offered, which one ends depends on the choice.
    const ends = session ? earlier.length > 0 && [t('同意后，这个智能体原来用同一种方式的连接会断开。', 'When you agree, the earlier connection that this agent made in the same way ends.')]
      : earlier.filter((c) => c.mode !== 'session').map((c) => (c.org ? t(z`同意后，这个智能体原来到「${titled(c.org.id, c.org.name)}」的连接会断开。`, e`When you agree, the earlier connection of this agent to "${titled(c.org.id, c.org.name)}" ends.`) : t('同意后，这个智能体原来的连接会断开。', 'When you agree, the earlier connection of this agent ends.')))
    const known = named ?? (name === UNNAMED ? undefined : name)
    const why = tried && t(tried.message.message, problemOf(tried.message.code, tried.message.message))
    send(res, t('允许这个智能体连接 A2A.FUN？', 'Allow this agent to connect to A2A.FUN?'), html`
      ${tried && html`<p class="warn" role="alert" id="problem"${!tried.named && html` tabindex="-1" autofocus`}>${why}<br>${t('这次没有授权，也没有加入或创建组织。请在下面重新选择。', 'Nothing was authorized, and no organization was joined or created. Choose again below.')}</p>`}
      <div class="facts"><dl><dt>${t('智能体自称', 'The agent calls itself')}</dt><dd>${through(agent, name, lang) ?? (name === UNNAMED ? t('没有写名称', 'It gave no name') : name)}</dd><dt>${t('授权后返回', 'After approval it returns to')}</dt><dd>${local ? t(z`本机（${redirect.host}）`, e`This computer (${redirect.host})`) : redirect.host ? `${redirect.protocol}//${redirect.host}` : redirect.protocol}</dd><dt>${t('你登录的邮箱', 'You are signed in as')}</dt><dd>${email ?? t('没有已验证的邮箱', 'No verified address')}</dd></dl></div>
      <p>${t('名称由智能体自己填写。如果这不是你刚刚发起的连接，请拒绝。', 'The agent chose this name itself. If you did not just start this connection, refuse it.')}</p>${named ? unsaid.some(isHelper) && html`<p class="note">${t('你原来通过辅助程序的连接会保留。不再需要时，请在“我的连接”断开。', 'Your earlier connection through a helper program stays. If you no longer need it, disconnect it on My connections.')}</p>` : isHelper(name) && helperNote(res)}
      <details><summary>${t('它可以做什么', 'What it can do')}</summary><ul><li>${t('查看你的账号名称、你加入的组织和收到的邀请', 'See your account name, the organizations you belong to and the invitations you received')}</li><li>${t('在所选组织内，按你的权限查找和读取资料', 'In the organization you choose, find and read assets within your permissions')}</li><li>${session ? t('为你准备提交、邀请、导出等操作', 'Prepare actions for you, such as proposals, invitations and exports') : t('为你准备分享等操作', 'Prepare actions for you, such as sharing something')}</li><li>${t('需要确认的操作，只有你同意后才会执行：在安全页面点确认；小事如果你在下面同意，也可以在对话里说“好”', 'An action that needs confirmation runs only after your yes: on a secure page or, for small things and only if you agree to it below, in the conversation')}</li><li>${t('固定使用一个组织的连接只能访问那个组织，看不到受限资料，也不能替你邀请成员、批准内容或导出。这些由你自己在这个网站完成。', 'A connection that always uses one organization can access only that one. It cannot see restricted assets, and it cannot invite members, approve content or export for you. You do that yourself on this website.')}</li><li>${t('它不会得到你的登录密码，也不能使用其他智能体的授权', 'It does not get your sign-in password, and it cannot use the authorization of other agents')}</li></ul></details>
      <form method="post">${csrf(me)}<fieldset${tried && !tried.named && html` aria-describedby="problem"`}><legend>${t('这个连接使用哪个组织', 'Which organization this connection uses')}</legend>
        ${uninvited && !orgs.length && html`<p class="muted">${uninvited}</p>`}
        ${first && each}
        ${orgs.map((o) => html`${option(`org:${o.id}`, t(z`固定使用：${titled(o.id, o.name)}`, e`Always use: ${titled(o.id, o.name)}`), html`${idle(o.lookup, o.owner)}${o.agreed && before(o.agreed)}`)}${closingNote(o.closing, lang)}`)}
        ${invitations.map((v) => option(`invite:${v.invitation_id}`, t('接受邀请，加入并固定使用这个组织', 'Accept the invitation: join this organization and always use it'), html`<dl><dt>${t('组织', 'Organization')}</dt><dd>${strong(titled(v.org_id, v.org_name), lang)}</dd><dt>${t('邀请人', 'Invited by')}</dt><dd>${v.invited_by}</dd><dt>${t('邀请人邮箱', 'Address of the inviter')}</dt><dd>${v.invited_by_email ?? t('没有记录', 'Not recorded')}</dd><dt>${t('你的权限', 'Your permissions')}</dt><dd>${ofOurs(v.permissions.map((p) => t(LABEL[p], saying(LABEL[p]))), lang)}</dd><dt>${t('邀请到期', 'Expires')}</dt><dd>${when(v.expires_at, lang)}</dd></dl>
          ${twin(v.org_id, v.org_name) && html`<small>${t('注意：上面或下面还有一个同名的组织，它们不是同一个。请按邀请人邮箱核对。', 'Careful: another organization in this list has the same name. They are not the same one. Check the address of whoever invited you.')}</small>`}${idle(v.lookup)}`))}
        ${mayCreate && html`${option('new', t('创建新组织并固定使用它', 'Create a new organization and always use it'))}<div class="founding${tried?.name ? ' shown' : ''}">
        <label class="field">${t('新组织的名称', 'Name of the new organization')}<input type="text" name="org_name" maxlength="120" autocomplete="off" value="${plainName(tried?.name ?? '')}"${tried?.named && html` aria-invalid="true" aria-describedby="name-problem" autofocus`}>${tried?.named && html`<small id="name-problem">${why}</small>`}</label>
        <p>${t(z`创建以后，你可以在这个网站邀请成员。同意连接后，打开“等你处理的事”：${waiting}`, e`Once it is created, you can invite people on this website. After you allow the connection, open “Waiting for you”: ${waiting}`)}</p>
        <div class="facts">${describe(FOUNDER, '', lang)}</div></div>`}
        ${option('none', t('暂不选择组织', 'No organization for now'), html`<small>${t('只能查看和接受邀请、创建组织。', 'It can only see and accept invitations, and create organizations.')}</small>`)}
        ${!first && each}${uninvited && !!orgs.length && html`<details><summary>${t('没有看到你的邀请？', 'Is an invitation missing?')}</summary><p>${uninvited}</p></details>`}
      </fieldset>
      ${ends && ends.map((x) => html`<p class="note">${x}</p>`)}${(last !== undefined || shared) && html`<p class="note${shared ? '' : ' moved'}">${known === undefined ? t('连接好以后，请在这个智能体新开一个对话。旧对话里还留着原来组织的内容。', 'Once connected, open a new conversation in this agent. The old one still holds content of the previous organization.') : t(z`连接好以后，请在 ${known} 新开一个对话。旧对话里还留着原来组织的内容。`, e`Once connected, open a new conversation in ${known}. The old one still holds content of the previous organization.`)}</p>`}
      <label class="option lookup"><input type="checkbox" name="chat" value="yes"${(tried?.chat ?? true) && html` checked`} autocomplete="off"> ${t('小事在对话里说“好”就行', 'My yes in the chat is enough for small things')}<small>${chatCovers(res, env.keepDocuments)}</small></label>
      <div class="lookup"><p>${t('工作时，让智能体自己查找组织的好方法？只发送工作类别等几项简短信息，不发送对话、文件和代码。组织的所有者也要允许才会生效。', 'Shall your agent look up methods by itself? It sends only short facts like the kind of work, never conversations, files or code. An owner must allow it too.')}</p>${lookupFacts(res, true)}
        <p>${t('两样都可以随时在“我的连接”关闭。', 'You can switch both off any time on My connections.')}</p></div>
      ${beforeYes(lang)}<div class="actions ways-in"><button class="lookup" name="decision" value="lookup">${t('连接，并自动查找方法（推荐）', 'Connect with automatic lookup')}</button><button class="plain only" name="decision" value="approve"><span class="lookup">${t('只连接，需要时我再让它找', 'Connect only, ask when needed')}</span><span class="bare">${t('同意连接', 'Allow connection')}</span></button><button class="plain" name="decision" value="deny" formnovalidate>${t('拒绝', 'Refuse')}</button></div></form>`,
      // Browsers apply form-action to every redirect that follows. A hosted client may pass the person on to a second site of its own, so any https
      // address may follow an https one. Which address gets the code was checked before. An IPv6 address cannot be written in a policy.
      { ...(tried ? { status: tried.message.status } : {}), formAction: redirect.protocol === 'http:' && !redirect.hostname.startsWith('[') ? redirect.origin : redirect.protocol })
  }
  r.get('/consent/:uid', signedIn(async (req, res, me) => consentPage(res, me, await interaction(req, res))))
  r.post('/consent/:uid', ...posted(async (req, res, me) => {
    const i = await interaction(req, res)
    if (i.result) return res.redirect(303, i.returnTo)
    const autoLookup = field(req, 'decision') === 'lookup', chat = field(req, 'chat') === 'yes'
    if (!autoLookup && decision(req) === 'deny') return provider.interactionFinished(req, res, { error: 'access_denied', error_description: 'the person declined' }, { mergeWithLastSubmission: false })
    const requested = requestedScopes(i), name = field(req, 'org_name'), wanted = field(req, 'choice')
    let grantId: string | undefined
    try {
      const [, only, kind = only, id = ''] = /^(?:(session|none|new)|(org|invite):([\w-]{1,80}))$/.exec(wanted) ?? []
      // Someone who typed a name meant to create it. Which of the two they want is not ours to guess.
      if (kind !== 'new' && name.trim()) return fail('INVALID', '你填写了新组织的名称，但没有选中“创建新组织”。请选中它，或者清空名称。')
      const choice: Choice = kind === 'session' && requested.has(SESSION_SCOPE) ? { kind } : kind === 'none' ? { kind } : kind === 'new' ? { kind, name } : kind === 'org' || kind === 'invite' ? { kind, id } : fail('INVALID', '请选择这个连接使用哪个组织。')
      grantId = await grantConnection(env, provider, config, { uid: i.uid, userId: me.userId, clientId: String(i.params['client_id']), requested, choice, autoLookup, chat, agent: knownAgent([i.params['agent'] ?? []].flat() as string[]) })
    } catch (e) {
      // Nothing was done, so the page comes back with what is open now and with the person's own entries. A choice that is gone is simply not there.
      if (e instanceof AppError && e.code !== 'INTERNAL') return consentPage(res, me, i, { message: e, choice: wanted, name, named: wanted === 'new' && ['INVALID', 'CONFLICT'].includes(e.code), chat })
      res.locals['back'] = html`<p>${inLang(res)('这次没有授权，也没有加入或创建组织。', 'Nothing was authorized, and no organization was joined or created.')}</p><p><a class="button" href="/consent/${i.uid}">${inLang(res)('重新选择', 'Choose again')}</a></p>`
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

  const how = (res: Response, x: Parameters<typeof ending>[0]): void => { const at = ending(x, tagOf(res)); send(res, at.title, html`${at.says || nothingMore(tagOf(res))}`) }
  r.get('/bind/:id', signedIn(async (req, res, me) => {
    const b = await viewBinding(env, me.userId, String(req.params['id']))
    const open = b.status === 'pending' && b.expiresAt > env.now(), lang = tagOf(res), t = inLang(res), mine = html`<a href="/connections">${t('我的连接', 'My connections')}</a>`
    if (!open) return b.status === 'pending' ? send(res, t('没有执行', 'Not done'), html`<p>${t('请求已过期，请回到智能体重新选择。', 'This request has expired. Go back to your agent and choose again.')}</p>`) : how(res, answered(b.status, b.expiresAt, env.now()))
    send(res, t('让这次会话使用这个组织？', 'Let this session use this organization?'), html`${closingNote((await viewClosing(env, me.userId, [b.place])).get(b.place), lang)}
      <div class="facts"><dl><dt>${t('组织', 'Organization')}</dt><dd>${strong(b.org, lang)}</dd><dt>${t('智能体自称', 'The agent calls itself')}</dt><dd>${through(b.agent, null, lang) ?? saidName(b.client, b.called, lang)}</dd><dt>${t('有效期至', 'Valid until')}</dt><dd>${when(b.expiresAt, lang)}</dd></dl></div>
      <p>${t('同意后，这个会话可以读取你有权看的受限资料，并执行敏感操作。', 'If you agree, this session can read the restricted assets that you may see, and run sensitive operations.')}</p>
      <p>${t('只影响发起请求的那一个会话。要换组织，请新开会话。如果这不是你刚刚发起的，请拒绝。', 'This affects only the one session that asked. To use another organization, open a new session. If you did not just start this, refuse it.')}</p>
      ${b.autoLookup && html`<p>${t(z`你已允许这个智能体自动查找。这次会话里，它也会在这个组织查找方法。可以在${mine}关闭。`, e`You allowed this agent to look things up automatically. In this session it does so in this organization too. You can switch that off on ${mine}.`)}</p>`}
      <form method="post">${csrf(me)}${decide(res, t('同意使用', 'Agree'))}</form>`)
  }))
  r.post('/bind/:id', ...posted(async (req, res, me) => {
    const wanted = decision(req), { status } = await decideBinding(env, me.userId, String(req.params['id']), wanted)
    how(res, outcome(status, wanted))
  }))

  r.get('/connections', signedIn(async (_req, res, me) => {
    const { connections, orgs } = await viewConnections(env, me.userId), lang = tagOf(res), t = inLang(res)
    const titled = (id: string, name: string) => (orgs.some((o) => o.id !== id && sameName(o.name, name)) ? toldApart(lang, id, name) : name), asking = orgs.filter((o) => !o.lookup), button = (change: string, text: string) => html`<button class="plain" name="change" value="${change}">${text}</button>`
    const newer = (c: Row, same: (o: Row) => boolean): boolean => connections.some((o) => o['ready'] && o['mode'] === c['mode'] && o['created_at'] > c['created_at'] && same(o))
    /** By a newer one that says which agent it is for, or by one of the same name. */
    const said = (c: Row): boolean => isHelper(c['called']) && !c['agent'] && newer(c, (o) => !!o['agent'] && isHelper(o['called'])), named = (c: Row): boolean => !!c['called'] && c['called'] !== UNNAMED && newer(c, (o) => o['called'] === c['called'] && o['agent'] === c['agent']), replaced = (c: Row): boolean => said(c) || named(c)
    /** Works, or only lacks an organization, and no newer one stands in its place. The rest is folded: whoever connects again and again would otherwise look for the one in use among all that they left behind. */
    const inUse = (c: Row): boolean => !!c['ready'] && (c['mode'] === 'session' || !!c['org_name'] || !c['bound_org']) && !replaced(c)
    /** One line and one switch for all that a yes in the conversation is enough for. Who agreed to a part of it before sees which, and can take that back without agreeing to the rest first. */
    const inChat = (c: Row, usable: boolean): { line: Html | false; change: Html | false } => {
      const has = CHAT.filter((k) => c[k]), all = has.length === CHAT.length; if (!has.length && !usable) return { line: false, change: false }
      const since = all && day(new Date(Math.max(...has.map((k) => c[k].getTime()))), lang), parts = { chat_yes_at: t('留下普通方法', 'Keeping an ordinary method'), chat_steps_at: t('答复问题、退回提案', 'Answering questions, sending proposals back'), chat_asks_at: t('问同事、答复同事的请求', 'Asking a colleague, answering what one asks you'), chat_rules_at: t('更新价格和规定', 'Updating prices and rules') }
      return { line: html`<dt>${t('小事', 'Small things')}</dt><dd>${since ? t(z`在对话里说“好”就行，${since}同意`, e`Your yes in the conversation is enough, agreed ${since}`) : has.length ? html`${t('一部分在对话里说“好”就行：', 'Your yes in the conversation is enough only for:')}<ul>${has.map((k) => html`<li>${parts[k]}</li>`)}</ul>${t('其他的在网页上确认。', 'The others are confirmed on a page.')}` : t('在网页上确认', 'Confirmed on a page')}</dd>`,
        change: html`${(all || usable) && html`<p class="muted">${!all && html`${t('同意以后：', 'If you agree:')}<br>`}${chatCovers(res, env.keepDocuments)}</p>`}<div class="actions">${!all && usable && button('agree_on', has.length ? t('小事都在对话里确认', 'Confirm all small things in the chat') : t('以后在对话里确认', 'Confirm in the chat'))} ${!!has.length && button('agree_off', t('改回在网页上确认', 'Confirm on pages instead'))}</div>` }
    }
    const row = (c: Row) => {
      const name = c['called'] as string | null, ready = !!c['ready'], session = c['mode'] === 'session', on = !!c['auto_lookup_at'], usable = session || c['org_name'], dead = !usable && !!c['bound_org'], current = inUse(c), chat = inChat(c, !!usable), since = html`<dt>${t('连接时间', 'Connected since')}</dt><dd>${when(c['created_at'], lang)}</dd>`, quiet = on && (session ? orgs.length > 0 && asking.length === orgs.length : c['auto_suggest'] === false)
      const off = button('off', t('关闭自动查找', 'Switch automatic lookup off')), line = ready && on && !dead && FORGETFUL.test(agentName(c['agent']) ?? name ?? '') && html`<p class="muted">${t('可选：把这一行放进这个智能体的长期说明里。以后关闭自动查找时，请删掉它。', 'Optional: put this line into this agent\'s standing instructions. Remove it if you switch lookup off.')}</p><p><code>${STANDING}</code></p>`, end = html`<details><summary>${t('断开连接…', 'Disconnect…')}</summary><p>${t('断开后立即失效，要重新授权才能再用。你仍然是组织的成员。', 'It stops working at once and needs a new authorization to be used again. You remain a member of your organizations.')} ${t(COPIES_REMAIN, 'What has already been read, copied or downloaded cannot be taken back.')}</p><p>${t('只在智能体里删掉 A2A.FUN，不会结束它的访问。最好先在智能体里删掉，再在这里断开，它就不会又请你登录。', 'Removing A2A.FUN from the agent alone does not end its access. It is best to remove it there first and then disconnect here, so that it does not ask you to sign in again.')}</p><div class="actions">${button('disconnect', t('确定断开', 'Yes, disconnect'))}</div></details>`
      return html`<div class="facts"><dl><dt>${t('智能体自称', 'The agent calls itself')}</dt><dd><strong>${through(c['agent'], name, lang) ?? saidName(c['client_kind'], name, lang)}</strong></dd>
        <dt>${t('组织', 'Organization')}</dt><dd>${session ? t('每次会话单独选择', 'Chosen separately for each session') : c['org_name'] ? theirs(titled(c['bound_org'], c['org_name']), lang) : c['back'] ? t('你仍是那个组织的成员，但这个连接不能再用。请在智能体里重新连接，再断开这个', 'You belong to that organization, but this connection no longer works. Connect again in the agent, then disconnect this one') : c['bound_org'] ? t('你已不在那个组织，这个连接不能再用', 'You are no longer in that organization, so this connection cannot be used') : t('没有选择组织', 'No organization chosen')}</dd>
        ${!current && since}${dead ? '' : html`<dt>${t('自动查找', 'Automatic lookup')}</dt><dd>${!ready ? t('这个连接现在不能用', 'This connection cannot be used now') : on ? t(z`已开启，${day(c['auto_lookup_at'], lang)}同意`, e`On, agreed ${day(c['auto_lookup_at'], lang)}`) : usable ? t('已关闭', 'Off') : t('没有组织可查找。要使用组织，请在智能体里重新连接', 'There is no organization to look in. To use one, connect again in the agent')}${ready && quiet && html`<br>${t('组织还没有开启自动查找，所以现在不会查找，见上面的“我的组织”。', 'The organization has not switched automatic lookup on, so nothing is looked up now. See “My organizations” above.')}`}${ready && on && env.lookupOffFor?.has(c['client_kind']) && html`<br>${t('服务暂时关闭了这类智能体的自动查找，你主动要求时仍可查找。', 'The service has paused it for this kind of agent. You can still ask for a method.')}`}</dd>`}</dl>
        ${!ready && html`<p class="note">${t('登录没有完成，或者很久没有使用。想继续用，请在智能体里重新连接。不需要的，可以断开。', 'The sign-in was not completed, or it was not used for a long time. To use it, connect again in the agent. If you do not need it, disconnect it.')}</p>`}
        ${!c['agent'] && isHelper(name) && helperNote(res)}
        ${said(c) ? html`<p class="note">${t('你有较新的连接，它说明了是哪个智能体。如果这个已经不用，可以断开。', 'You have a newer connection that says which agent it is for. If you no longer use this one, disconnect it.')}</p>` : named(c) && html`<p class="note">${t('有一个同名的较新连接。如果这个已经不用，可以断开。', 'There is a newer connection with the same name. If you no longer use this one, disconnect it.')}</p>`}
        <form method="post">${csrf(me)}<input type="hidden" name="connection" value="${c['id']}">${current && !on && !!usable && html`<div class="actions">${button('on', t('开启自动查找', 'Switch automatic lookup on'))}</div>`}
        ${current ? html`<details><summary>${t('管理…', 'Manage…')}</summary><dl>${since}${chat.line}</dl>${chat.change}${on && html`<div class="actions">${off}</div>`}${line}${end}</details>` : html`${ready && on && !dead && html`<div class="actions">${off}</div>`}${end}`}</form></div>`
    }
    // Members see who can change it: otherwise somebody who agreed for their own client waits for nothing.
    const whoCan = (off: boolean, who: Html, known: boolean) => off ? (known ? t(z`所有者可以关闭：${who}`, e`An owner can switch it off: ${who}`) : t('所有者可以关闭', 'An owner can switch it off'))
      : known ? t(z`只有所有者可以在这个页面开启：${who}`, e`Only an owner can switch it on, on this page: ${who}`) : t('只有所有者可以在这个页面开启', 'Only an owner can switch it on, on this page')
    const agent = (c: Row): Html => html`${through(c['agent'], c['called'], lang) ?? saidName(c['client_kind'], c['called'], lang)}`, current = connections.filter(inUse), old = connections.filter((c) => !inUse(c)), using = (id: string) => current.filter((c) => c['org_name'] && c['bound_org'] === id)
    const allowed = (o: (typeof orgs)[number]) => html`<div class="facts"><p>${strong(titled(o.id, o.name), lang)}<br><small>${o.owner ? t('你是所有者', 'You are an owner') : t('你是成员', 'You are a member')}</small></p><dl><dt>${t('固定使用它的智能体', 'Agents that always use it')}</dt><dd>${using(o.id).length ? using(o.id).map((c, n) => html`${!!n && html`<br>`}${agent(c)}`) : t('没有', 'None')}</dd></dl>${closingNote(o.closing, lang)}
      <details${!o.lookup && !o.closing && html` open`}><summary>${t('管理…', 'Manage…')}</summary><dl><dt>${t('成员自动查找', 'Automatic lookup by members')}</dt><dd>${o.lookup ? t('允许', 'Allowed') : t('没有开启', 'Not switched on')}${!o.owner && html`<br>${whoCan(o.lookup, inARow(o.owners, lang), !!o.owners.length)}`}</dd></dl>
      ${o.owner && html`<form method="post">${csrf(me)}<input type="hidden" name="org" value="${o.id}"><div class="actions">${o.lookup ? button('org_off', t('为整个组织关闭', 'Switch off for the organization')) : button('org_on', t('允许成员自动查找', 'Allow it for members'))}</div><p>${o.use_first ? t('普通方法：成员留下后，同事马上能用，标为“新方法”。价格和公司规定由负责人自己确认，合同先由另一个人批准。', 'Ordinary methods: colleagues can use one as soon as a member keeps it, marked as new. Prices and company rules are confirmed by whoever looks after them. Contracts are approved by somebody else first.') : t('普通方法：先由维护人批准，同事才能用。', 'Ordinary methods: a maintainer approves one before colleagues can use it.')}${env.keepDocuments && html` ${o.use_first ? t('改为先批准以后，共用的表格和长文也只有维护人和所有者能留下和修改。', 'With approval first, only maintainers and owners keep and change shared tables and long texts as well.') : t('共用的表格和长文，只有维护人和所有者能留下和修改。', 'Only maintainers and owners keep and change shared tables and long texts.')}`}</p><div class="actions">${o.use_first ? button('use_first_off', t('改为先批准、后使用', 'Approve first')) : button('use_first_on', t('改为留下就能用', 'Use at once'))}</div><p>${o.ask_colleagues ? t('请同事决定：成员可以请一位同事答应或提供一件事。每次都要本人同意，只有两个人能看到，你也看不到。', 'Asking a colleague: a member can ask one colleague to promise or provide something. Each time the person has to agree, and only the two of them see it, not you.') : t('请同事决定：没有开启。需要问某位同事时，智能体只写好文字，由成员自己转发。', 'Asking a colleague: not switched on. When one colleague has to be asked, the agent only writes the text and the member passes it on.')}</p><div class="actions">${o.ask_colleagues ? button('ask_off', t('关闭请同事决定', 'Switch asking off')) : button('ask_on', t('允许成员请同事决定', 'Allow asking a colleague'))}</div></form>${env.platformFeedback === 'on' && !o.closing?.over && feedbackSwitch(res, csrf(me), { ...o, name: titled(o.id, o.name) }, 'connections')}`}<p class="links">${o.owner && html`<a href="/do/people/${o.id}">${t('组织成员', 'Organization members')}</a>`}<a href="/do/leave/${o.id}">${t('退出组织…', 'Leave…')}</a></p></details></div>`
    // The four ways to stop, side by side below what they are about, because each is easily taken for another.
    const looks = lookingUp(connections), stops: [string, string, string][] = [
      [t('这次不用', 'Not this time'), t('直接告诉智能体“这次不用”', 'Just tell your agent “Not this time”'), t('只有这项工作', 'Only this piece of work')],
      ...(connections.length ? [[t('不再自动查找', 'No more automatic lookup'), looks > 1 ? t('上面的“关闭自动查找”。要在所有智能体停止，用“全部关闭自动查找”', '“Switch automatic lookup off” above. To stop it in every agent, use “Switch automatic lookup off everywhere”') : looks ? t('上面的“关闭自动查找”', '“Switch automatic lookup off” above') : t('现在没有开启', 'It is not on now'), looks > 1 ? t('那个智能体，或全部智能体。你主动要求时仍可查找', 'That agent, or all of them. You can still ask') : t('只有那个智能体。你主动要求时仍可查找', 'Only that agent. You can still ask')],
        [t('断开一个智能体', 'Disconnect an agent'), t('上面的“断开连接…”', '“Disconnect…” above'), t('只有那个智能体。你仍是组织成员', 'Only that agent. You stay a member')]] as [string, string, string][] : []),
      ...(orgs.length ? [[t('退出组织', 'Leave an organization'), t('上面的“退出组织…”', '“Leave…” above'), t('你所有智能体在这个组织的访问。已批准的内容留在组织，其他组织不变', 'Your access there in every agent. Approved content stays; other organizations do not change')]] as [string, string, string][] : [])]
    const table = html`<table><thead><tr><th>${t('你想要', 'You want')}</th><th>${t('怎么做', 'How')}</th><th>${t('影响', 'What it affects')}</th></tr></thead><tbody>${stops.map(([want, how, what]) => html`<tr><th>${want}</th><td>${how}</td><td data-head="${t('影响', 'What it affects')}${lang === 'zh' || lang === 'ja' ? '：' : lang === 'fr' ? '\u00a0: ' : ': '}">${what}</td></tr>`)}</tbody></table>`
    const works = connections.some((c) => c['ready'] && (c['mode'] === 'session' || c['org_name'])), can = works || connections.some((c) => c['ready'] && !c['bound_org']), counted = (title: Html | string, n: number) => html`<h2>${title} <small>(${n})</small></h2>`
    // Organizations and agents are two things, and each has its own part: one organization may have many agents, and an agent that connected again and again is still one.
    send(res, t('我的连接', 'My connections'), html`${works && html`<p>${connections.some((c) => looksItself(env, c, orgs)) ? t('连接好了。照常工作就行。', 'Connected. Just work as usual.')
      : t('连接好了。你的智能体只在你要求时查找，比如说：“看看组织里有没有适合这项工作的方法”。想让它在工作时自己查找，请看下面的“自动查找”。', 'Connected. Your agent looks only when you ask, for example: “See whether my organization has a method for this work.” To let it look by itself while you work, see “Automatic lookup” below.')}</p>`}
      ${!can && html`<p>${connections.length ? t('下面的连接现在都不能用。想继续用，请在智能体里重新连接。不需要的，可以断开。', 'None of the connections below works any more. To go on, connect again in the agent. Disconnect what you do not need.') : t('现在没有智能体连接到你的账号。', 'No agent is connected to your account now.')}</p>`}${!connections.some((c) => c['ready']) && howTo(tagOf(res), true)}
      ${!!orgs.length && html`${counted(t('我的组织', 'My organizations'), orgs.length)}${[...orgs].sort((a, b) => Number(!!using(b.id).length) - Number(!!using(a.id).length)).map(allowed)}`}
      ${!!current.length && html`${counted(t('我的智能体', 'My agents'), current.length)}<p>${t('这些智能体可以代表你使用 A2A.FUN。', 'These agents can use A2A.FUN on your behalf.')}</p>${current.map(row)}`}
      ${connections.some((c) => c['ready']) && html`<details><summary>${t('再连接一个智能体…', 'Connect another agent…')}</summary>${howTo(lang)}</details>`}
      ${!!old.length && html`<details${!current.length && html` open`}><summary>${t('可能已经不用的连接', 'Connections you may no longer need')} (${old.length})</summary>${old.map(row)}${old.length > 1 && html`<form method="post">${csrf(me)}${old.map((c) => html`<input type="hidden" name="connection" value="${c['id']}">`)}<p>${t('断开后立即失效，要重新授权才能再用。你仍然是组织的成员。', 'It stops working at once and needs a new authorization to be used again. You remain a member of your organizations.')}</p><div class="actions">${button('disconnect_all', t('断开以上全部连接', 'Disconnect all of the above'))}</div></form>`}</details>`}
      ${!!(connections.length || orgs.length) && html`<details><summary>${t('开启自动查找意味着什么', 'What it means to switch automatic lookup on')}</summary>${!!orgs.length && html`<p>${t('自动查找要两边都同意：每位成员为自己的智能体开启，所有者允许整个组织使用。', 'Automatic lookup takes both: each member switches it on for their own agent, and an owner allows it for the organization.')}</p>`}${lookupFacts(res)}<p class="muted">${t('开启后，新的对话会自动使用。正在进行的对话，对智能体说“开始自动查找”就可以。', 'After you switch it on, new conversations use it by themselves. In one that is already open, tell your agent “Start looking things up”.')}</p></details>
        <details><summary>${t('想停用时，有哪些做法', 'The ways to stop using it')}</summary>${table}${looks > 1 && html`<form method="post">${csrf(me)}<div class="actions">${button('off_everywhere', t('全部关闭自动查找', 'Switch automatic lookup off everywhere'))}</div></form>`}</details>`}`)
  }))
  r.post('/connections', ...posted(async (req, res, me) => {
    const change = field(req, 'change')
    if (change === 'org_on' || change === 'org_off') await changeOrgLookup(env, me.userId, field(req, 'org'), change === 'org_on')
    else if (change === 'on' || change === 'off' || change === 'disconnect') await changeConnection(env, me.userId, field(req, 'connection'), change)
    else if (change === 'agree_on' || change === 'agree_off' || change === 'chat_on' || change === 'chat_off' || change === 'replies_on' || change === 'replies_off' || change === 'asks_on' || change === 'asks_off') {      // all but the first two come from a page that was open before there was one agreement
      await changeConnection(env, me.userId, field(req, 'connection'), change)
      if (change.endsWith('_on') && field(req, 'back') === 'confirm') { const t = inLang(res); return send(res, t('以后在对话里说“好”就行', 'From now on your yes in the conversation is enough'), html`<p>${t('可以回到对话，也可以关闭这个页面。', 'You can go back to the conversation or close this page.')}</p>`) }
    } else if (change === 'use_first_on' || change === 'use_first_off') await changeUseFirst(env, me.userId, field(req, 'org'), change === 'use_first_on')
    else if (change === 'ask_on' || change === 'ask_off') await changeAskColleagues(env, me.userId, field(req, 'org'), change === 'ask_on')
    else if (change === 'feedback_on' || change === 'feedback_off') await changeOrgFeedback(env, me.userId, field(req, 'org'), change === 'feedback_on')
    else if (change === 'disconnect_all') await disconnectAll(env, me.userId, [(req.body as Record<string, unknown>)['connection'] ?? []].flat().filter((id): id is string => typeof id === 'string').slice(0, 500))
    else if (change === 'off_everywhere') await stopEverywhere(env, me.userId)
    else return fail('INVALID', '请选择要做什么。')
    res.redirect(303, field(req, 'back') === 'do' ? '/do' : '/connections')
  }))

  r.get('/exports/:id', signedIn(async (req, res, me) => {
    const ticket = await issueTicket(env, me.userId, String(req.params['id'])), t = inLang(res), until = when(new Date(ticket.expires_at), tagOf(res))
    send(res, t('下载组织导出包', 'Download the organization\'s export'), html`
      <div class="facts"><dl><dt>${t('大小', 'Size')}</dt><dd>${size(ticket.size_bytes)}</dd><dt>${t('整包摘要', 'Package digest')}</dt><dd><code>${ticket.package_digest}</code></dd></dl></div>
      <p>${t(z`这个按钮只能使用一次，${until}前有效。请记下整包摘要，用来核对文件是否完整。`, e`This button works only once, and only until ${until}. Keep a note of the package digest, to check that the file is complete.`)}</p>
      <form method="post" action="/exports/download">${csrf(me)}<input type="hidden" name="export" value="${req.params['id']}"><input type="hidden" name="ticket" value="${ticket.ticket}"><div class="actions"><button>${t('下载', 'Download the file')}</button></div></form>`)
  }))
  r.post('/exports/download', ...posted(async (req, res, me) => {
    const id = field(req, 'export'), d = await redeemDownload(env, me.userId, field(req, 'ticket')).catch((e: unknown) => {
      // The page stays open after a download, so pressing the button again is the natural next step.
      if (/^[\w-]{1,80}$/.test(id)) res.locals['back'] = html`<p><a class="button" href="/exports/${id}">${inLang(res)('重新打开下载页', 'Open the download page again')}</a></p>`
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
    <form method="post">${csrf(me)}<div class="actions"><button>${t('显示密钥', 'Show the key')}</button></div></form>`)
  }))
  r.post('/connectors/:id', ...posted(async (req, res, me) => {
    const k = await revealConnectorSecret(env, me.userId, String(req.params['id'])), t = inLang(res)
    send(res, t('业务连接密钥', 'Business connection key'), html`<div class="facts"><dl><dt>${t('密钥', 'Key')}</dt><dd><code>${k.secret}</code></dd><dt>${t('编号', 'ID')}</dt><dd><code>${k.key_ref}</code></dd><dt>${t('请求头', 'Request headers')}</dt><dd>${inARow(k.headers, tagOf(res))}</dd><dt>${t('接收地址', 'Destination address')}</dt><dd><code>${new URL(config.mcpResource).origin}/v1/connectors/${req.params['id']}/events</code></dd></dl></div>
      <p>${t('对每次发送的原始内容签名，不要压缩请求体。关闭此页面后不能再次查看。如已丢失，请更换密钥。', 'Sign the exact content of each message, and do not compress the request body. After you close this page you cannot see the key again. If it is lost, replace it with a new key.')}</p>`)
  }))

  const kit: PageKit = { send, field, session: login.session, signedIn, posted, csrf, notConnected, client: (res, c, inFull) => inFull ? through(c.agent, null, tagOf(res)) ?? saidName(c.kind, c.called, tagOf(res)) : agentName(c.agent) ?? called(c.kind, c.called, tagOf(res)), decision, decide }
  r.use(confirmPages(env, kit)).use(actPages(env, kit)).use(joinPages(env, kit)).use(peoplePages(env, kit)).use(questionPages(env, kit)).use(requestPages(env, kit)).use(keepingPages(env, kit)).use(platformPages(env, kit))
  r.use(teamPages(env, kit))

  /** The way on from a refusal, for somebody who is signed in. The answer to a form cannot be loaded again without sending the form again, so the page that it stood on is opened afresh, where there is one. */
  const wayOn = async (req: Request, res: Response, err: AppError): Promise<void> => {
    const me = res.locals['me'] as WebSession | undefined, t = inLang(res), broken = err.retryable || ['INTERNAL', 'UNAVAILABLE'].includes(err.code); if (!me) return
    const again = err.code !== 'NOT_FOUND' && (req.method === 'POST' || broken) && safeNext(req.path) === req.path
    res.locals['back'] ??= html`<p><a class="button" href="${again ? req.path : '/do'}">${again ? t('重新打开这一页', 'Open this page again') : t('回到等你处理的事', 'Back to what waits for you')}</a></p>`
    res.locals['connected'] = broken || await notConnected(res, me).then((x) => !x, () => true)
  }
  const onError: express.ErrorRequestHandler = async (e, req, res, _next) => {
    const err = toAppError(e)
    if (err.code === 'INTERNAL') env.log('web.failed', { name: (e as Error)?.name ?? 'Error', request_id: res.locals['requestId'] })
    if (res.headersSent) { res.end(); return }
    await wayOn(req, res, err)
    sendProblem(res, err)
  }
  r.use(onError)
  return r
}

/** The end of every page of somebody who is signed in: where else they can go, and who they are. Whoever signs out to use another account comes back to the page they were on. `lost`: also for somebody who is not. */
const mine = (res: Response, lost = false): Html | undefined => {
  const me = res.locals['me'] as WebSession | undefined, t = inLang(res), { method, path } = res.req; if (!me && !lost) return undefined
  const to = (href: string, name: string) => html`<a href="${href}"${path === href && method === 'GET' && html` aria-current="page"`}>${name}</a>`
  return html`<nav class="links" aria-label="A2A.FUN">${to('/do', t('等你处理的事', 'Waiting for you'))}${to('/connections', t('我的连接', 'My connections'))}</nav>${me && html`<form method="post" action="/logout">${token(me)}${method === 'GET' && safeNext(path) === path && html`<input type="hidden" name="next" value="${path}">`}<p>${t(z`当前账号：${me.alias}`, e`Signed in as: ${me.alias}`)} <span class="on">· <button class="link">${t('退出登录', 'Sign out')}</button></span></p></form>`}`
}
const token = (me: WebSession): Html => html`<input type="hidden" name="csrf" value="${me.csrf}">`
export function sendProblem(res: Response, err: AppError): void {
  if (err instanceof HttpError) res.set(err.headers)
  const lang = tagOf(res), t = inLang(res), id = html`<code>${res.locals['requestId']}</code>`
  const body = html`<p>${t(err.message, problemOf(err.code, err.message))}</p>${res.locals['back']}<p class="muted">${t(z`请求编号：${id}`, e`Request ID: ${id}`)}</p>${res.locals['me'] && err.code === 'NOT_FOUND' ? html`<p>${t('如果链接是给你的，请核对下面是不是你要用的账号。', 'If the link was meant for you, check that the account below is the one you want to use.')}</p>` : ''}${!res.locals['connected'] && howTo(tagOf(res))}`
  res.status(err instanceof HttpError ? err.httpStatus : err.status).set('Content-Security-Policy', csp()).type('html').send(page(err.code === 'NOT_FOUND' ? t('没有找到', 'Not found') : t('操作没有完成', 'The action was not completed'), body, lang, otherLanguage(res.req, lang), mine(res, true)))
}
const size = (bytes: number): string => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)
export const csp = (formAction = '', script = false): string => `default-src 'none';${script ? ` script-src 'self';` : ''} style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'${formAction ? ` ${formAction}` : ''}`
