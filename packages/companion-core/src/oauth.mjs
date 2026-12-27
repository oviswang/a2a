/**
 * Signs this one client in: dynamic registration, authorization code with PKCE S256, and a
 * one-shot listener on 127.0.0.1. Tokens stay in one 0600 file and are never shown to a model.
 */
import http from 'node:http'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { asked, tell } from './lang.mjs'
import { sha256url } from './state.mjs'
import { Egress, Offline, serviceUrl, toTheEnd } from './egress.mjs'

// Without a2a:session the person picks one fixed org while signing in, and the service treats it as restricted.
export const SCOPE = { session: 'a2a a2a:session', single_org: 'a2a' }
export const FILE = { session: 'tokens', single_org: 'tokens-single-org' }
/** What the person sees this client called on the service's pages. */
export const CONNECTION = { claude_code: 'A2A Companion (Claude Code)', codex: 'A2A Companion (Codex)' }
/** Another window signed in again, possibly for another org or as someone else. */
export class LoginChanged extends Error { constructor() { super('login changed'); this.code = 'LOGIN_CHANGED' } }
export class LoginRequired extends Error { constructor() { super('login required'); this.code = 'LOGIN_REQUIRED' } }
const secret = () => randomBytes(32).toString('base64url')
const form = (o) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(o).toString() })
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y) }

/** Looks like the service's own pages (apps/service/html.ts), so the person sees where they are. */
const CSS = `body{margin:0;background:#101110;color:#fafaf7;font:16px/1.65 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
header{padding:20px 24px;border-bottom:1px solid #34372f;font-weight:800;letter-spacing:.02em;color:#cafa70}
main{max-width:720px;margin:0 auto;padding:32px 24px 64px}
h1{font-size:26px;line-height:1.3;margin:0 0 20px}
p{margin:0}`
const page = (lang, title, text) => `<!doctype html><html lang="${lang}"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · A2A.FUN</title><style>${CSS}</style><header>A2A.FUN</header><main><h1>${title}</h1><p>${text}</p></main></html>`

export class Login {
  #flow = null
  constructor({ state, egress, mode = 'session', name = 'A2A Companion' }) {
    this.state = state; this.egress = egress; this.mode = mode; this.name = name
    this.file = FILE[mode]
  }
  get tokens() { return this.#read(this.file) }
  /** The sign-in that chooses an org per session. It stays as it is, unused, while this version of the client may not use it. */
  get kept() { return this.file === FILE.single_org ? this.#read(FILE.session) : null }
  /** One the person tied to a single org there gives the same rights in every version, so an update of the client does not interrupt it. */
  carryOver() { if (!this.tokens && this.kept?.fixed_org) this.file = FILE.session }
  #read(file) { const t = this.state.read(file); return t?.resource === this.egress.resource.href ? t : null }
  save(t) { this.state.write(this.file, t) }

  async #json(url, what) {
    const r = await this.egress.send(url, { headers: { accept: 'application/json' } }, { what })
    if (r.status !== 200 || !r.body) throw new Error('discovery failed')
    return r.body
  }
  async #discover() {
    const { resource } = this.egress
    const meta = await this.#json(`${resource.origin}/.well-known/oauth-protected-resource${resource.pathname}`, tell('读取登录地址', 'reading the sign-in addresses'))
    if (meta.resource !== resource.href) throw new Error('resource mismatch')
    const issuer = serviceUrl(meta.authorization_servers?.[0])
    const server = await this.#json(`${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname.replace(/\/$/, '')}`, tell('读取登录地址', 'reading the sign-in addresses'))
    if (serviceUrl(server.issuer).href !== issuer.href || !server.code_challenge_methods_supported?.includes('S256')) throw new Error('issuer mismatch')
    for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) serviceUrl(server[k])
    return server
  }

  /** Starts sign-in, or returns the one already waiting. `done` settles when the browser comes back. */
  async start() {
    if (this.#flow) return this.#flow
    const server = await this.#discover(), state = secret(), verifier = secret()
    const listener = http.createServer()
    await new Promise((ok, no) => listener.once('error', no).listen(0, '127.0.0.1', ok))
    const redirect = `http://127.0.0.1:${listener.address().port}/callback`, scope = `${SCOPE[this.mode]} offline_access`
    try {
      const reg = await this.egress.send(server.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({
        client_name: this.name, application_type: 'native', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', scope }) }, { what: tell('登记客户端', 'registering this client') })
      const clientId = reg.body?.client_id
      if (!clientId) throw new Error('registration failed')
      const url = new URL(server.authorization_endpoint)
      for (const [k, v] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: redirect, scope, state, code_challenge: sha256url(verifier), code_challenge_method: 'S256', resource: this.egress.resource.href, prompt: 'consent' })) url.searchParams.set(k, v)
      const done = this.#callback(listener, { state, issuer: server.issuer }).then(async ({ code, language }) => {
        const r = await this.egress.send(server.token_endpoint, form({ grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: clientId, code_verifier: verifier, resource: this.egress.resource.href }), { what: tell('完成登录', 'finishing the sign-in') })
        const old = this.tokens
        this.file = FILE[this.mode]
        this.#keep(r, { ...(language ? { language } : {}), client_id: clientId, issuer: server.issuer, token_endpoint: server.token_endpoint, revocation_endpoint: server.revocation_endpoint })
        await this.#revoke(old)                                   // signing in again replaces this client's connection
      }).finally(() => { this.#flow = null; listener.close(); listener.closeAllConnections?.() })
      done.catch(() => {})
      return (this.#flow = { url: url.href, redirect, done, cancel: () => listener.emit('cancel') })
    } catch (e) { listener.close(); throw e }
  }
  #callback(listener, expect) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('login timed out')), 10 * 60_000)
      timer.unref()
      listener.on('cancel', () => { clearTimeout(timer); reject(new Error('cancelled')) })
      listener.on('request', (req, res) => {
        const u = new URL(req.url, 'http://127.0.0.1'), q = u.searchParams
        // A stray or forged request must not end the wait for the real one.
        if (req.method !== 'GET' || u.pathname !== '/callback' || !same(q.get('state') ?? '', expect.state) || (q.has('iss') && q.get('iss') !== expect.issuer)) { res.writeHead(400).end(); return }
        const code = q.get('code')
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'none'; style-src 'sha256-${createHash('sha256').update(CSS).digest('base64')}'`, connection: 'close' })
        const language = asked(req.headers['accept-language'])           // the page is in it, and so is what the person reads here from now on
        res.end(language === 'en' ? page('en', ...(code ? ['You are signed in', 'Go back to your agent. You can close this page.'] : ['You did not sign in', 'Nothing was connected and none of your work was sent. Go back to your agent; if you want to connect, ask it to sign in to A2A.FUN again. You can close this page.']))
          : page('zh-CN', ...(code ? ['授权已完成', '请回到你的智能体继续。这个页面可以关闭。'] : ['没有完成授权', '没有连接，也没有上传任何工作内容。请回到你的智能体；想连接时，让它重新登录 A2A.FUN。这个页面可以关闭。'])))
        clearTimeout(timer)
        code ? resolve({ code, language }) : reject(new Error('denied'))
      })
    })
  }
  #keep(r, kept) {
    if (r.status !== 200 || !r.body?.access_token) throw new LoginRequired()
    this.save({ ...kept, resource: this.egress.resource.href, access_token: r.body.access_token, refresh_token: r.body.refresh_token ?? kept.refresh_token ?? null, expires_at: Date.now() + (r.body.expires_in ?? 600) * 1000 })
  }

  /** A usable access token. `stale` is one the service just refused. */
  async token(stale) {
    const usable = (t) => t && t.access_token !== stale && t.expires_at > Date.now() + 30_000
    if (usable(this.tokens)) return this.tokens.access_token
    if (!this.tokens?.refresh_token) throw new LoginRequired()
    // Windows of one client share this file, and a refresh token works once. Used up without its answer kept here, it would end the sign-in.
    return toTheEnd(() => this.state.withLock(this.file, async () => {
      const t = this.tokens
      if (usable(t)) return t.access_token
      if (!t?.refresh_token) throw new LoginRequired()
      const r = await this.egress.send(t.token_endpoint, form({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: t.client_id, resource: t.resource }), { what: tell('续期登录', 'renewing the sign-in') })
      // Only this answer means the sign-in is over. A busy service or a proxy in between says nothing about it.
      if ([400, 401].includes(r.status) && ['invalid_grant', 'invalid_client'].includes(r.body?.error)) { this.state.remove(this.file); throw new LoginRequired() }
      if (r.status !== 200 || !r.body?.access_token) throw new Offline()
      this.#keep(r, t)
      return this.tokens.access_token
    }))
  }
  cancel() { this.#flow?.cancel() }
  /** Ends this client's authorization. Local copies go first. @returns {Promise<boolean>} whether the service knows */
  async logout() {
    this.cancel()
    const t = this.tokens
    this.state.remove(this.file)
    return this.#revoke(t)
  }
  async #revoke(t) {
    if (!t?.refresh_token || !t.revocation_endpoint) return false
    return this.egress.send(t.revocation_endpoint, form({ token: t.refresh_token, token_type_hint: 'refresh_token', client_id: t.client_id }), { what: tell('撤销授权', 'ending the authorization') }).then((r) => r.status === 200, () => false)
  }
}

/** Signs out both kinds of login kept in one directory, then empties it. @returns {Promise<boolean>} whether the service knows */
/** Where the person ends the connection of this folder themselves. Read before the folder is cleared. */
export const managePage = (state) => { const t = Object.values(FILE).map((f) => state.read(f)).find((x) => x?.resource); return t && new URL('/connections', t.issuer ?? t.resource).href }
export async function wipe(state, { egress, keepDrafts = false } = {}) {
  let told = true
  for (const mode of ['session', 'single_org']) {
    const t = state.read(FILE[mode])
    if (!t) continue
    const reach = egress?.resource.href === t.resource ? egress : new Egress({ resource: t.resource, timeoutMs: 5000 })
    told = await new Login({ state, egress: reach, mode }).logout() && told
  }
  state.purge({ keepDrafts })
  return told
}
