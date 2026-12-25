/** Trusted pages. The only code outside core/ that may import core/trusted.ts. */
import { readFileSync } from 'node:fs'
import express, { type Request, type RequestHandler, type Response } from 'express'
import type { Provider } from 'oidc-provider'
import type { Env } from '#core/types.ts'
import { AppError, fail, notFound } from '#core/errors.ts'
import { safeEqual } from '#core/util.ts'
import { decideBinding, decideConfirmation, listOwnOrgs, viewBinding, viewConfirmation, type Decision } from '#core/trusted.ts'
import { getOp } from '#domain/registry.ts'
import { issueTicket, redeemDownload } from '#domain/downloads.ts'
import { revealConnectorSecret } from '#domain/receipts.ts'
import { isLoopback, type ServiceConfig } from './config.ts'
import { CSS, describe, forPage, html, page, when, type Html } from './html.ts'
import { createLogin, DEV_PEOPLE, safeNext, type WebSession } from './login.ts'
import { grantConnection, mayUseSessions, SESSION_SCOPE, type Choice } from './oauth.ts'
import { HttpError, toAppError } from './respond.ts'

export const CLIENT_NAMES: Record<string, string> = { claude_code: 'Claude Code', codex: 'Codex', muse: 'Muse', cursor: 'Cursor', chatgpt: 'ChatGPT', other: '其他客户端' }
const STATUS_TEXT: Record<string, string> = {
  confirmed: '已确认。请回到你的智能体继续。', approved: '已同意。请回到你的智能体继续。', consumed: '这次确认已经使用过。', redeemed: '这次绑定已经使用过。', denied: '已拒绝，没有执行任何操作。', cancelled: '这次操作已取消。',
}
/** What an answer that was already given means now. An approval nobody used in time can no longer run. */
const answered = (status: string, expiresAt: Date, now: Date): string => (['confirmed', 'approved'].includes(status) && expiresAt <= now ? '你同意过，但没有在有效期内使用，现在已过期，没有执行任何操作。请回到你的智能体重新发起。' : STATUS_TEXT[status]!)
/** Someone who agreed too late must not read that they refused. */
const outcome = (status: string, wanted: Decision): string => (wanted === 'approve' && status === 'denied' ? '没有执行：这个请求已过期或已被拒绝。请回到你的智能体重新发起。' : STATUS_TEXT[status]!)

const icon = (name: string): Buffer => readFileSync(new URL(`./icons/${name}`, import.meta.url))
const ICO = icon('favicon.ico'), PNG = icon('icon-512.png')

export function webRoutes(env: Env, provider: Provider, config: ServiceConfig): express.Router {
  const r = express.Router(), login = createLogin(env, config)
  const form = express.urlencoded({ extended: false, limit: '16kb' })

  const send = (res: Response, title: string, body: Html, o: { status?: number; formAction?: string } = {}) => {
    res.status(o.status ?? 200).set('Content-Security-Policy', csp(o.formAction)).type('html').send(page(title, body))
  }
  const field = (req: Request, name: string): string => { const v = (req.body as Record<string, unknown> | undefined)?.[name]; return typeof v === 'string' ? v : '' }
  /** Pages for a signed-in person; anyone else goes to sign in first, whether or not the link exists. */
  const signedIn = (fn: (req: Request, res: Response, me: WebSession) => Promise<void>): RequestHandler => async (req, res) => {
    const me = await login.session(req)
    // Signed in as someone else is the usual reason a link is not found, so a refusal says who is signed in.
    if (me) { res.locals['account'] = whoami(me); return fn(req, res, me) }
    if (req.method !== 'GET') throw new AppError('UNAUTHENTICATED', '登录已过期，请重新打开链接。')
    res.redirect(303, `/login?next=${encodeURIComponent(safeNext(req.path))}`)
  }
  const sameOrigin: RequestHandler = (req, _res, next) => {
    const origin = req.get('origin')
    next(origin !== undefined && origin !== config.appOrigin ? new AppError('FORBIDDEN', '请求来源不正确，请在原页面操作。') : undefined)
  }
  const posted = (fn: (req: Request, res: Response, me: WebSession) => Promise<void>): RequestHandler[] => [sameOrigin, form, signedIn(async (req, res, me) => {
    if (!safeEqual(field(req, 'csrf'), me.csrf)) throw new AppError('FORBIDDEN', '页面已失效，请刷新后重试。')
    return fn(req, res, me)
  })]
  const csrf = (me: WebSession) => html`<input type="hidden" name="csrf" value="${me.csrf}">`
  const whoami = (me: WebSession) => html`<form method="post" action="/logout">${csrf(me)}<p class="muted">当前账号：${me.alias} · <button class="link">退出</button></p></form>`
  const decision = (req: Request): Decision => { const d = field(req, 'decision'); return d === 'approve' || d === 'deny' ? d : fail('INVALID', '请选择同意或拒绝。') }
  const decide = (yes: string) => html`<div class="actions"><button name="decision" value="approve">${yes}</button><button class="plain" name="decision" value="deny" formnovalidate>拒绝</button></div>`

  r.get('/assets/trusted.css', (_req, res) => { res.set('Cache-Control', 'public, max-age=3600').type('css').send(CSS) })
  // Clients show one of these next to the connection's name.
  r.get('/favicon.ico', (_req, res) => { res.set('Cache-Control', 'public, max-age=86400').type('image/x-icon').send(ICO) })
  r.get('/assets/icon-512.png', (_req, res) => { res.set('Cache-Control', 'public, max-age=86400').type('png').send(PNG) })
  // Whoever types the address of the service, or follows a link from its logs, should not meet an error.
  r.get('/', async (req, res) => {
    const me = await login.session(req)
    send(res, '在你的智能体里使用 A2A.FUN', html`<p>这里只用来登录、授权和确认操作。查找、分享和管理组织，请直接对你的智能体说。</p>
      <div class="facts"><dl><dt>服务地址</dt><dd><code>${config.mcpResource}</code></dd></dl></div>
      <p>把这个地址加到你的智能体，再按提示登录。需要你确认时，智能体会给你一个链接。</p>${me ? whoami(me) : html`<p><a href="/login">登录</a></p>`}`)
  })
  r.get('/signed-in', signedIn(async (_req, res, me) => send(res, '已登录', html`<p>可以关闭此页面，回到你的智能体。</p>${whoami(me)}`)))

  r.get('/login', async (req, res) => {
    const next = safeNext(req.query['next'])
    if (await login.session(req)) return res.redirect(303, next)
    const go = await login.begin(res, next)
    if ('redirect' in go) return res.redirect(303, go.redirect)
    send(res, '选择演示账号', html`<p>仅用于本机开发，账号和组织都是虚构的。mei 是“工作室”的所有者，lin 和 zhou 是成员；lin 还是“行业协会”的所有者。</p><form method="post" action="/login"><input type="hidden" name="state" value="${go.devState}">
      <div class="actions">${DEV_PEOPLE.map((p) => html`<button name="person" value="${p}">${p}</button>`)}</div></form>`)
  })
  r.post('/login', sameOrigin, form, async (req, res) => { res.redirect(303, await login.devSignIn(req, res, field(req, 'state'), field(req, 'person'))) })
  r.get('/login/callback', async (req, res) => { res.redirect(303, await login.callback(req, res)) })
  r.post('/logout', ...posted(async (req, res) => { await login.signOut(req, res); send(res, '已退出', html`<p>可以关闭此页面。</p>`) }))

  const interaction = async (req: Request, res: Response) => {
    try {
      const i = await provider.interactionDetails(req, res)
      if (i.uid === req.params['uid']) return i
    } catch { /* unknown, expired, or started in another browser */ }
    return fail('NOT_FOUND', '这次授权已过期或不属于当前浏览器，请回到客户端重新发起。')
  }
  const requestedScopes = (i: { params: Record<string, unknown> }) => new Set(String(i.params['scope'] ?? '').split(' '))

  r.get('/consent/:uid', signedIn(async (req, res, me) => {
    const i = await interaction(req, res), client = await provider.Client.find(String(i.params['client_id']))
    if (!client) return notFound()
    const orgs = await listOwnOrgs(env, me.userId), session = requestedScopes(i).has(SESSION_SCOPE) && mayUseSessions(client)
    const redirect = new URL(String(i.params['redirect_uri'])), name = client.clientName ?? ''
    const option = (value: string, title: string, note: string, checked = false) => html`<label class="option"><input type="radio" name="choice" value="${value}" required${checked ? html` checked` : ''}> ${title}<small>${note}</small></label>`
    send(res, '允许这个客户端连接 A2A.FUN？', html`
      <div class="facts"><dl><dt>客户端自称</dt><dd>${name}</dd><dt>授权后返回</dt><dd>${isLoopback(redirect.hostname) ? `本机（${redirect.host}）` : redirect.host ? `${redirect.protocol}//${redirect.host}` : redirect.protocol}</dd></dl></div>
      <p>名称由客户端自己填写。如果这不是你刚刚发起的连接，请拒绝。</p>
      <h2>它可以做什么</h2><ul><li>查看你的账号名称、你加入的组织和收到的邀请</li><li>在所选组织内，按你的权限查找和读取资料</li><li>为你准备提交、邀请、导出等操作。需要确认的操作，只有你在安全页面点确认后才会执行</li></ul>
      <p class="muted">它不会得到你的登录密码，也不能使用其他客户端的授权。</p>
      <form method="post">${csrf(me)}<fieldset><legend>这个连接使用哪个组织</legend>
        ${session && option('session', '每次会话单独选择', '只在你自己刚刚从 A2A Companion 发起连接时选择。它能读取你有权看的受限资料，并执行敏感操作。每个会话绑定一个组织，绑定前会再次请你确认。')}
        ${orgs.map((o) => option(`org:${o['id']}`, `固定使用：${o['name']}`, '只能访问这个组织。看不到受限资料，也不能执行敏感操作。'))}
        ${option('none', '暂不选择组织', '只能查看邀请和创建组织。', !session && !orgs.length)}
      </fieldset>${decide('同意连接')}</form>${whoami(me)}`,
      // Browsers apply form-action to the redirect that follows, so the client's own address must be listed.
      { formAction: redirect.protocol === 'https:' || (redirect.protocol === 'http:' && !redirect.hostname.startsWith('[')) ? redirect.origin : redirect.protocol })
  }))
  r.post('/consent/:uid', ...posted(async (req, res, me) => {
    const i = await interaction(req, res)
    if (i.result) return res.redirect(303, i.returnTo)
    if (decision(req) === 'deny') return provider.interactionFinished(req, res, { error: 'access_denied', error_description: 'the person declined' }, { mergeWithLastSubmission: false })
    const requested = requestedScopes(i), value = field(req, 'choice')
    const choice: Choice = value === 'session' && requested.has(SESSION_SCOPE) ? { mode: 'session' } : value === 'none' ? { mode: 'single_org', org: null }
      : value.startsWith('org:') ? { mode: 'single_org', org: value.slice(4) } : fail('INVALID', '请选择这个连接使用哪个组织。')
    if (choice.mode === 'single_org' && choice.org && !(await listOwnOrgs(env, me.userId)).some((o) => o['id'] === choice.org)) return notFound()
    const grantId = await grantConnection(env, provider, config, { uid: i.uid, userId: me.userId, clientId: String(i.params['client_id']), requested, choice })
    if (!grantId) return fail('CONFLICT', '这次授权已经处理过，请回到客户端。')
    return provider.interactionFinished(req, res, { login: { accountId: me.userId, remember: false }, consent: { grantId } }, { mergeWithLastSubmission: false })
  }))

  r.get('/confirm/:id', signedIn(async (req, res, me) => {
    const c = await viewConfirmation(env, me.userId, String(req.params['id']))
    const open = c.status === 'pending' && c.expiresAt > env.now() && !c.stale && !c.paused
    if (!open) return send(res, '确认操作', html`<p>${c.status !== 'pending' ? answered(c.status, c.expiresAt, env.now()) : c.paused ? '组织正在核对成员和授权，暂时只有所有者可以进入，所以这里不显示内容，也不能确认。重新开放后，请回到智能体重新发起。' : c.stale ? '组织内的权限已变化，请回到智能体重新预览。' : '确认已过期，请回到智能体重新预览。'}</p>${whoami(me)}`)
    send(res, '确认操作', html`
      <div class="facts"><dl><dt>操作</dt><dd><strong>${c.action === 'commit_share' ? '提交提案' : getOp(c.action)?.title ?? c.action}</strong></dd><dt>组织</dt><dd>${c.org ?? '不属于任何组织'}</dd><dt>发起客户端</dt><dd>${CLIENT_NAMES[c.client] ?? c.client}</dd>
        <dt>有效期至</dt><dd>${when(c.expiresAt)}</dd><dt>内容摘要</dt><dd><code>${c.digest}</code></dd></dl></div>
      <h2>将要执行的内容</h2><div class="preview">${describe(forPage(c.action, c.preview))}</div>
      <p>请核对全部内容。确认只对这份内容有效一次。</p>
      <form method="post">${csrf(me)}<input type="hidden" name="digest" value="${c.digest}">${decide('确认执行')}</form>${whoami(me)}`)
  }))
  r.post('/confirm/:id', ...posted(async (req, res, me) => {
    const wanted = decision(req), { status } = await decideConfirmation(env, me.userId, String(req.params['id']), wanted, field(req, 'digest'))
    send(res, '确认操作', html`<p>${outcome(status, wanted)}</p>`)
  }))

  r.get('/bind/:id', signedIn(async (req, res, me) => {
    const b = await viewBinding(env, me.userId, String(req.params['id']))
    const open = b.status === 'pending' && b.expiresAt > env.now()
    if (!open) return send(res, '选择组织', html`<p>${b.status === 'pending' ? '请求已过期，请回到智能体重新选择。' : answered(b.status, b.expiresAt, env.now())}</p>${whoami(me)}`)
    send(res, '让这次会话使用这个组织？', html`
      <div class="facts"><dl><dt>组织</dt><dd><strong>${b.org}</strong></dd><dt>发起客户端</dt><dd>${CLIENT_NAMES[b.client] ?? b.client}</dd><dt>有效期至</dt><dd>${when(b.expiresAt)}</dd></dl></div>
      <p>同意后，这个会话可以读取你有权看的受限资料，并执行敏感操作。</p>
      <p>只影响发起请求的那一个会话。要换组织，请新开会话。如果这不是你刚刚发起的，请拒绝。</p>
      <form method="post">${csrf(me)}${decide('同意使用')}</form>${whoami(me)}`)
  }))
  r.post('/bind/:id', ...posted(async (req, res, me) => {
    const wanted = decision(req), { status } = await decideBinding(env, me.userId, String(req.params['id']), wanted)
    send(res, '选择组织', html`<p>${outcome(status, wanted)}</p>`)
  }))

  r.get('/exports/:id', signedIn(async (req, res, me) => {
    const t = await issueTicket(env, me.userId, String(req.params['id']))
    send(res, '下载组织导出包', html`
      <div class="facts"><dl><dt>大小</dt><dd>${size(t.size_bytes)}</dd><dt>整包摘要</dt><dd><code>${t.package_digest}</code></dd></dl></div>
      <p>这个按钮只能使用一次，${when(new Date(t.expires_at))}前有效。请记下整包摘要，用来核对文件是否完整。</p>
      <form method="post" action="/exports/download">${csrf(me)}<input type="hidden" name="export" value="${req.params['id']}"><input type="hidden" name="ticket" value="${t.ticket}"><div class="actions"><button>下载</button></div></form>${whoami(me)}`)
  }))
  r.post('/exports/download', ...posted(async (req, res, me) => {
    const id = field(req, 'export'), d = await redeemDownload(env, me.userId, field(req, 'ticket')).catch((e: unknown) => {
      // The page stays open after a download, so pressing the button again is the natural next step.
      if (/^[\w-]{1,80}$/.test(id)) res.locals['back'] = html`<p><a href="/exports/${id}">重新打开下载页</a></p>`
      throw e
    })
    res.type('application/zip').attachment(d.filename).send(Buffer.from(d.body))
  }))

  // Showing the key is a one-time act, so opening the link must not spend it.
  r.get('/connectors/:id', signedIn(async (req, res, me) => send(res, '查看业务连接密钥', html`
    <div class="facts"><dl><dt>业务连接</dt><dd><code>${req.params['id']}</code></dd></dl></div>
    <p>只有组织所有者可以查看，而且只显示一次。请准备好把它填入业务系统，不要发给智能体。</p>
    <form method="post">${csrf(me)}<div class="actions"><button>显示密钥</button></div></form>${whoami(me)}`)))
  r.post('/connectors/:id', ...posted(async (req, res, me) => {
    const k = await revealConnectorSecret(env, me.userId, String(req.params['id']))
    send(res, '业务连接密钥', html`<div class="facts"><dl><dt>密钥</dt><dd><code>${k.secret}</code></dd><dt>编号</dt><dd><code>${k.key_ref}</code></dd><dt>请求头</dt><dd>${k.headers.join('、')}</dd><dt>接收地址</dt><dd><code>${new URL(config.mcpResource).origin}/v1/connectors/${req.params['id']}/events</code></dd></dl></div>
      <p>对每次发送的原始内容签名，不要压缩请求体。关闭此页面后不能再次查看。如已丢失，请更换密钥。</p>`)
  }))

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
  const body = html`<p>${err.message}</p>${res.locals['back']}<p class="muted">请求编号：<code>${res.locals['requestId']}</code></p>${res.locals['account'] && err.code === 'NOT_FOUND' ? html`<p>如果链接是给你的，请核对下面是不是你要用的账号。</p>` : ''}${res.locals['account']}`
  res.status(err instanceof HttpError ? err.httpStatus : err.status).set('Content-Security-Policy', csp()).type('html').send(page(err.code === 'NOT_FOUND' ? '没有找到' : '操作没有完成', body))
}
const size = (bytes: number): string => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)
export const csp = (formAction = ''): string => `default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'${formAction ? ` ${formAction}` : ''}`
