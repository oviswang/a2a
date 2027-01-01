/**
 * The real service on a random loopback port, plus a scripted person with a cookie jar.
 *
 *   const s = await startTestService(w)
 *   const c = await s.authorize({ user: 'lin', clientName: 'Codex', scope: 'a2a', singleOrg: 'studio' })
 *   await s.approvePage('lin', confirmUrl)      // also works for /bind links
 */
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import type { Env, Op } from '#core/types.ts'
import { createApp } from './app.ts'
import { devJwks, type ServiceConfig } from './config.ts'

export interface Page { status: number; url: string; text: string; headers: Headers }
export interface Tokens { accessToken: string; refreshToken: string; clientId: string }
export interface AuthorizeInput { user: string; clientName: string; scope?: string; /** Omit for session mode, or for "no organization" when the scope has no a2a:session. */ singleOrg?: string; /** Agrees to automatic lookup. */ autoLookup?: boolean; /** Leaves the box ticked that a yes in the conversation is enough. */ chat?: boolean }

let jwks: ServiceConfig['jwks'] | undefined

/** A browser as the service sees one: cookies by path, manual redirects, forms submitted as rendered. */
export class Browser {
  readonly origin: string
  readonly #headers: Record<string, string>
  #jar = new Map<string, { value: string; path: string }>()
  constructor(origin: string, headers: Record<string, string> = {}) { this.origin = origin; this.#headers = headers }
  cookies(path: string): string { return [...this.#jar].filter(([, c]) => path === c.path || c.path === '/' || path.startsWith(c.path + '/')).map(([k, c]) => `${k.split('|')[0]}=${c.value}`).join('; ') }

  /** Follows redirects inside the service and stops at the first one that leaves it. */
  async open(url: string, init: { method?: string; body?: URLSearchParams; headers?: Record<string, string> } = {}): Promise<Page> {
    let target = new URL(url, this.origin), { method = 'GET', body } = init
    for (let hop = 0; hop < 12; hop++) {
      const res = await fetch(target, { method, redirect: 'manual', ...(body ? { body } : {}), headers: { cookie: this.cookies(target.pathname), ...(method === 'POST' ? { origin: this.origin } : {}), ...this.#headers, ...init.headers } })
      for (const line of res.headers.getSetCookie()) {
        const [pair = '', ...attrs] = line.split(/;\s*/), eq = pair.indexOf('='), path = attrs.find((a) => /^path=/i.test(a))?.slice(5) ?? '/'
        const gone = attrs.some((a) => /^expires=Thu, 01 Jan 1970/i.test(a)) || eq === pair.length - 1
        if (gone) this.#jar.delete(`${pair.slice(0, eq)}|${path}`); else this.#jar.set(`${pair.slice(0, eq)}|${path}`, { value: pair.slice(eq + 1), path })
      }
      const location = res.headers.get('location')
      if (!location || res.status < 300 || res.status > 399) return { status: res.status, url: target.href, text: await res.text(), headers: res.headers }
      await res.arrayBuffer()
      target = new URL(location, target)
      if (target.origin !== this.origin) return { status: res.status, url: target.href, text: '', headers: res.headers }
      method = 'GET'; body = undefined
    }
    throw new Error('too many redirects')
  }
  /** Submits the first form on the page with its hidden fields. */
  submit(page: Page, fields: Record<string, string>, headers: Record<string, string> = {}): Promise<Page> {
    const [, attrs = '', inner = ''] = /<form([^>]*)>([\s\S]*?)<\/form>/.exec(page.text) ?? assert.fail(`no form on ${new URL(page.url).pathname} (${page.status})`)
    const hidden = [...inner.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1]!, m[2]!] as [string, string])
    return this.open(new URL(/action="([^"]+)"/.exec(attrs)?.[1] ?? page.url, page.url).href, { method: 'POST', body: new URLSearchParams([...hidden.filter(([k]) => !(k in fields)), ...Object.entries(fields)]), headers })
  }
  /** Signs in on the dev page if the service asks for it. */
  async signedIn(page: Page, user: string): Promise<Page> { return new URL(page.url).pathname === '/login' ? this.submit(page, { person: user }) : page }
}

export type TestService = Awaited<ReturnType<typeof startTestService>>
export async function startTestService(world: { env: Env }, options: Partial<ServiceConfig> & { ops?: readonly Op[] } = {}) {
  let handler: Parameters<typeof createServer>[1]
  const server = createServer((req, res) => handler!(req, res))
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, { ops, ...overrides } = options
  const config: ServiceConfig = {
    production: false, databaseUrl: '', port: 0, appOrigin: origin, mcpResource: `${origin}/mcp`, upstream: undefined, objectStore: '', objectKeys: undefined, exportHours: 24, confirmTtlMinutes: 10, downloadTtlMinutes: 5, orgCreation: 'open', maxOrgsPerPerson: 5,
    evalLimits: world.env.evalLimits, storageLimit: 0,
    connectorMasterKey: world.env.connectorMasterKey, cookieKeys: ['test-only-cookie-key'], jwks: jwks ??= devJwks(), devLogin: true, trustProxyHops: 0, accessTokenSeconds: 900,
    limits: { connection: 100_000, org: 100_000, ip: 100_000 }, ...overrides,
  }
  // Prototype-linked, so a test that later replaces w.env.log or advances the clock is still seen here.
  const env: Env = Object.assign(Object.create(world.env), { appOrigin: config.appOrigin, mcpResource: config.mcpResource })
  handler = ops ? createApp(env, config, ops) : createApp(env, config)
  return { ...visitors(origin, config.mcpResource), config, env, close: async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)) } }
}

/** Scripted people and their clients at a running service, over HTTP only. `extra` headers go with every request. */
export function visitors(origin: string, resource = `${origin}/mcp`, extra: Record<string, string> = {}) {
  const browsers = new Map<string, Browser>()
  /** One browser per person, kept for the life of the service. */
  const browser = (user: string) => { let b = browsers.get(user); if (!b) browsers.set(user, b = new Browser(origin, extra)); return b }
  const token = async (params: Record<string, string>, headers: Record<string, string> = {}) => {
    const res = await fetch(`${origin}/oauth/token`, { method: 'POST', headers: { ...extra, ...headers }, body: new URLSearchParams(params) })
    return { status: res.status, body: await res.json() as Record<string, any> }
  }

  const register = async (clientName: string, redirectUri = 'http://127.0.0.1:33418/callback'): Promise<string> => {
    const res = await fetch(`${origin}/oauth/register`, { method: 'POST', headers: { ...extra, 'content-type': 'application/json' }, body: JSON.stringify({ client_name: clientName, redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' }) })
    assert.equal(res.status, 201)
    return (await res.json() as { client_id: string }).client_id
  }
  /** Runs the browser part for an authorization URL and returns where the client would be called back. */
  const consent = async (url: string, user: string, choice: string, decision = 'approve', more: Record<string, string> = {}): Promise<URL> => {
    const b = browser(user), page = await b.signedIn(await b.open(url), user)
    assert.equal(page.status, 200, page.text)
    const done = await b.submit(page, { choice, decision, ...more })
    assert.notEqual(new URL(done.url).origin, origin, `consent did not return to the client: ${done.status} ${done.text}`)
    return new URL(done.url)
  }
  /** Registration, PKCE, sign-in, consent and code exchange, all over HTTP. */
  const authorize = async ({ user, clientName, scope = 'a2a', singleOrg, autoLookup, chat }: AuthorizeInput): Promise<Tokens> => {
    const redirectUri = 'http://127.0.0.1:33418/callback', clientId = await register(clientName, redirectUri), verifier = randomBytes(32).toString('base64url'), state = randomBytes(8).toString('hex')
    const url = `${origin}/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope, state, resource, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') })}`
    const back = await consent(url, user, singleOrg ? `org:${singleOrg}` : scope.split(' ').includes('a2a:session') ? 'session' : 'none', 'approve', { ...(autoLookup ? { decision: 'lookup' } : {}), ...(chat ? { chat: 'yes' } : {}) })
    assert.equal(back.searchParams.get('state'), state)
    const t = await token({ grant_type: 'authorization_code', client_id: clientId, code: back.searchParams.get('code') ?? '', redirect_uri: redirectUri, code_verifier: verifier, resource })
    assert.equal(t.status, 200, JSON.stringify(t.body))
    return { accessToken: t.body['access_token'], refreshToken: t.body['refresh_token'], clientId }
  }
  /** What the person does with a confirm_url or bind link: sign in, read, approve. Returns the resulting page text. */
  const approvePage = async (user: string, url: string, decision = 'approve'): Promise<string> => {
    const b = browser(user), page = await b.signedIn(await b.open(new URL(new URL(url).pathname, origin).href), user)
    assert.equal(page.status, 200, page.text)
    const done = await b.submit(page, { decision })
    assert.equal(done.status, 200, done.text)
    return done.text
  }
  /** One call through POST /v1/ops/:name. */
  const http = async (accessToken: string, op: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}) => {
    const res = await fetch(`${origin}/v1/ops/${op}`, { method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', 'idempotency-key': randomBytes(12).toString('hex'), ...extra, ...headers }, body: JSON.stringify(body) })
    return { status: res.status, headers: res.headers, body: await res.json() as Record<string, any> }
  }
  return { origin, browser, register, consent, authorize, approvePage, token, http }
}

/** What the companion does for a client that may work in several organizations: the person approves one on the bind page, and the result goes into the a2a-context header. */
export async function session(at: ReturnType<typeof visitors>, user: string, accessToken: string, org: string): Promise<string> {
  const verifier = randomBytes(32).toString('base64url'), digest = (x: string) => createHash('sha256').update(x).digest('base64url')
  const ask = async (op: string, input: Record<string, unknown>) => { const r = await at.http(accessToken, op, { input }); if (r.status !== 200) throw new Error(`${op}: ${r.status} ${r.body['code'] ?? ''}`); return r.body['data'] }
  const { approve_url } = await ask('select_org', { org_id: org, challenge: digest(verifier) }), binding_id = new URL(approve_url).pathname.split('/').at(-1)!
  await at.approvePage(user, approve_url); await ask('redeem_context', { binding_id, verifier })
  return digest(`a2a-context:${binding_id}:${verifier}`)
}
