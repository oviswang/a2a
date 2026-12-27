/** The OAuth authorization server, and what an access token proves about a request. */
import { Provider, errors, interactionPolicy, type Configuration } from 'oidc-provider'
import type { Request, RequestHandler } from 'express'
import express from 'express'
import type { ClientKind, Env, Principal } from '#core/types.ts'
import { fail } from '#core/errors.ts'
import { joinPage, safeEqual, sha256 } from '#core/util.ts'
import { openConnection, takeOver, type Choice } from '#domain/connect.ts'
import { knownAgent, UNNAMED } from './agents.ts'
import { isLoopback, type ServiceConfig } from './config.ts'
import { html, page } from './html.ts'
import { inLang, tagOf, otherLanguage } from './language.ts'
import { DAY, GRANT_SECONDS, keepClient, keepGrant, oauthAdapter } from './oauth-store.ts'
import { HttpError } from './respond.ts'
import { e, z } from './texts.ts'

export const SCOPE = 'a2a'
/** Asked for by the local Companion, which keeps one session handle per window. */
export const SESSION_SCOPE = 'a2a:session'
/**
 * The Companion always calls back to this machine. A hosted client cannot, so it never gets session mode, which opens
 * restricted content and sensitive operations. Another program on the person's own machine could still pose as it.
 */
export const mayUseSessions = (client: { redirectUris?: readonly string[] | undefined }): boolean => !!client.redirectUris?.length && client.redirectUris.every((u) => { const p = URL.parse(u); return p?.protocol === 'http:' && isLoopback(p.hostname) })
/** How a client may prove itself at the token and revocation endpoints. Whatever it uses, PKCE is required as well. */
/** How long a client has to fetch its tokens after the person agreed. Not longer: whoever sees the code in that time could use it. */
const CODE_SECONDS = 60
const CLIENT_AUTH = ['none', 'client_secret_basic', 'client_secret_post'] as const

export function createProvider(env: Env, config: ServiceConfig): Provider {
  const policy = interactionPolicy.base()
  policy.get('consent')!.checks.add(new interactionPolicy.Check('every_time', 'each authorization is a separate connection', 'interaction_required',
    (ctx) => !ctx.oidc.result?.consent))
  const secure = config.appOrigin.startsWith('https:')
  const cookie = { httpOnly: true, sameSite: 'lax' as const, signed: true, secure }

  const provider = new Provider(config.appOrigin, {
    adapter: oauthAdapter(env.db),
    jwks: config.jwks as unknown as NonNullable<Configuration['jwks']>,
    clientAuthMethods: [...CLIENT_AUTH],
    clientDefaults: { grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
    responseTypes: ['code'],
    // Which agent a helper program serves, see agents.ts. oauthRoutes() lets only known ones through.
    extraParams: ['agent'],
    // The second barrier behind clientMetadata(): holds however a registration got here, and nothing a client names is ever fetched.
    extraClientMetadata: { properties: ['redirect_uris'], validator: (_ctx, _key, uris) => { callbacks(uris) } },
    fetch: () => Promise.reject(new Error('outbound requests are off')),
    scopes: ['openid', 'offline_access', SCOPE, SESSION_SCOPE],
    clockTolerance: 0,
    cookies: { keys: config.cookieKeys, short: cookie, long: cookie },
    routes: { authorization: '/oauth/authorize', token: '/oauth/token', jwks: '/oauth/jwks', registration: '/oauth/register', revocation: '/oauth/revoke' },
    pkce: { required: () => true },
    interactions: { policy, url: (_ctx, i) => `/consent/${i.uid}` },
    ttl: { AccessToken: config.accessTokenSeconds, AuthorizationCode: CODE_SECONDS, RefreshToken: 30 * DAY, Grant: GRANT_SECONDS, Interaction: 900, Session: 900, IdToken: 900 },
    // A connection lives and dies by its own grant, not by the browser that approved it.
    expiresWithSession: () => false,
    loadExistingGrant: async (ctx) => { const id = ctx.oidc.result?.consent?.grantId; return id ? ctx.oidc.provider.Grant.find(id) : undefined },
    issueRefreshToken: async (_ctx, client) => client.grantTypeAllowed('refresh_token'),
    rotateRefreshToken: () => true,
    // Runs before every code exchange and refresh, so a revoked connection cannot mint new tokens.
    findAccount: async (_ctx, sub, token) => {
      const grantId = (token as { grantId?: string } | undefined)?.grantId
      if (grantId && !(await activeConnection(env, grantId, sub))) return undefined
      return { accountId: sub, claims: () => ({ sub }) }
    },
    renderError: (ctx, out) => {
      ctx.type = 'html'
      ctx.body = failed(ctx.res, ctx, out.error, ctx.query['agent'])
    },
    features: {
      devInteractions: { enabled: false }, userinfo: { enabled: false }, rpInitiatedLogout: { enabled: false }, dPoP: { enabled: false },
      pushedAuthorizationRequests: { enabled: false }, registration: { enabled: true, issueRegistrationAccessToken: false }, revocation: { enabled: true },
      resourceIndicators: {
        enabled: true,
        defaultResource: (_ctx, _client, oneOf) => oneOf ?? config.mcpResource,
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx, resource) => {
          if (resource !== config.mcpResource) throw new errors.InvalidTarget()
          return { scope: `${SCOPE} ${SESSION_SCOPE}`, audience: config.mcpResource, accessTokenFormat: 'opaque', accessTokenTTL: config.accessTokenSeconds }
        },
      },
    },
  })
  // Some clients ask for every scope listed here. The session scope is for the Companion alone, which knows it by name.
  provider.use(async (ctx, next) => { await next(); if (ctx.oidc?.route === 'discovery') Object.assign(ctx.body as object, { scopes_supported: ['openid', 'offline_access', SCOPE], response_modes_supported: RESPONSE_MODES, revocation_endpoint_auth_methods_supported: CLIENT_AUTH }) })
  // Whatever was wrong with a code, the same words: helper programs print them to somebody who was not told how long they had.
  provider.use(async (ctx, next) => {
    await next()
    const { route, params } = ctx.oidc ?? {}, body = ctx.body as Record<string, unknown> | undefined
    if (route === 'token' && params?.['grant_type'] === 'authorization_code' && body?.['error'] === 'invalid_grant') body['error_description'] = `This sign-in cannot be finished. It works once, and only within ${CODE_SECONDS} seconds after you agreed in the browser. Start the connection again.`
  })
  // The new tokens are already stored, so failing here must not cost the client its answer. The next renewal tries again.
  provider.use(async (ctx, next) => {
    await next()
    const { route, params, entities } = ctx.oidc ?? {}, grant = entities?.Grant
    if (route === 'token' && ctx.status === 200 && params?.['grant_type'] === 'refresh_token' && grant?.jti) await keepGrant(env.db, grant.jti, grant.clientId!).catch((e: Error) => env.log('oauth.not_extended', { name: e.name }))
  })
  // Only now somebody holds the new connection, so only now it takes the place of the earlier one: a sign-in finished in a forgotten tab reaches nobody.
  provider.use(async (ctx, next) => {
    await next()
    const { route, params, entities } = ctx.oidc ?? {}, grant = entities?.Grant
    if (route === 'token' && ctx.status === 200 && params?.['grant_type'] === 'authorization_code' && grant?.jti) await takeOver(env, grant.accountId!, grant.jti).catch((e: Error) => env.log('oauth.not_taken_over', { name: e.name }))
  })
  // The store keeps only a hash of the secret, see oauth-store.ts.
  provider.Client.prototype.compareClientSecret = function (given) { return safeEqual(this.clientSecret ?? '', sha256(given)) }
  provider.proxy = true       // app.ts replaces the forwarding headers with the configured origin first
  // Without a listener the framework prints the whole error, and what it quotes is not ours to know.
  ;(provider as NodeJS.EventEmitter).on('error', (e: Error) => env.log('oauth.request_failed', { name: e.name }))
  provider.on('server_error', (_ctx, e) => env.log('oauth.server_error', { name: e.name }))
  return provider
}

// form_post needs a page that runs a script and posts elsewhere, which our own page policy forbids.
const RESPONSE_MODES = ['query', 'fragment']
/** `agent`: what a helper program said of itself, see agents.ts. It keeps its registration in a folder of its own, where adding the entry again does not reach. */
function failed(res: object, req: Pick<Request, 'method' | 'path'>, code: string, agent?: unknown): string {
  const t = inLang(res), gone = code === 'invalid_client', helper = gone && typeof agent === 'string' && !!knownAgent([agent])
  return page(t('无法完成授权', 'The authorization could not be completed'), html`<p>${gone ? t('这个入口太旧了。请在你的智能体里删掉 A2A.FUN，再重新添加。如果是管理员配置的，请管理员这样做。', 'This entry is too old. Remove A2A.FUN from your agent and add it again. If an administrator set it up, ask them to do that.') : t('请回到你的智能体重新发起连接。', 'Go back to your agent and start the connection again.')}</p>${helper && html`<p>${t('还是不行，就删除你的主文件夹里的 .mcp-auth 文件夹，再重新开始。所有用这个辅助程序的服务都会因此退出登录。', 'If that does not help, delete the folder .mcp-auth in your home folder and start again. This signs you out of every service that uses this helper program.')}</p>`}<p class="muted">${t(z`错误代码：${html`<code>${code}</code>`}`, e`Error code: ${html`<code>${code}</code>`}`)}</p><p class="links"><a href="${joinPage(tagOf(res))}">${t('怎么加入和连接', 'How to join and connect')}</a></p>`, tagOf(res), otherLanguage(req, tagOf(res)))
}

// The provider's own router ignores letter case and a trailing slash. Only these exact paths reach it, so nothing passes the checks below by a variant.
const OAUTH_PATH = /^\/(oauth\/(authorize(\/[\w-]{1,80})?|token|jwks|register|revoke)|\.well-known\/(oauth-authorization-server|openid-configuration))$/

export function oauthRoutes(provider: Provider, config: ServiceConfig): RequestHandler[] {
  const callback = provider.callback()
  const json = express.json({ limit: '16kb' }), form = express.urlencoded({ extended: false, limit: '56kb' })
  /** People type the address with a slash at the end. It is the same service, and tokens name only the one address. */
  const typed = `${config.mcpResource}/`
  /** Repeating what it once asked for must not cost a client its connection. Only these two are dropped, and only if they were never granted. */
  const granted = async (body: Record<string, unknown>): Promise<void> => {
    const { grant_type: type, refresh_token: token, scope } = body, asked = typeof scope === 'string' ? scope.split(' ') : [], extra = ['openid', 'offline_access']
    if (type !== 'refresh_token' || typeof token !== 'string' || !asked.some((s) => extra.includes(s))) return
    const has = (await provider.RefreshToken.find(token))?.scopes, left = asked.filter((s) => !extra.includes(s) || has?.has(s))
    if (left.length) body['scope'] = left.join(' '); else delete body['scope']
  }
  return [
    (req, res, next) => {
      if (req.method !== 'POST' || req.path !== '/oauth/token') return next()
      form(req, res, (e) => {
        if (e) return void res.status(400).json({ error: 'invalid_request', error_description: 'failed to parse the request body' })
        const body = req.body as Record<string, unknown> | undefined
        if (!body) return next()
        if (body['resource'] === typed) body['resource'] = config.mcpResource
        granted(body).then(() => next(), next)
      })
    },
    (req, res, next) => { if (req.method === 'POST' && req.path === '/oauth/register') json(req, res, (e) => { if (e) return next(e); try { req.body = clientMetadata(req.body); next() } catch (x) { sendOAuthError(res, x) } }); else next() },
    (req, res, next) => {
      if (!OAUTH_PATH.test(req.path)) return next()
      const refuse = (status: number, code: string) => { res.status(status).type('html').send(failed(res, req, code, req.query['agent'])) }
      if (/%00/.test(req.url)) return refuse(400, 'invalid_request')
      // Never let a remembered login of one person approve something for another.
      if (req.headers.cookie) req.headers.cookie = req.headers.cookie.split(/;\s*/).filter((c) => !/^_session(\.sig)?=/.test(c)).join('; ')
      if (req.path === '/oauth/authorize') {
        if (req.method !== 'GET') return refuse(405, 'invalid_request')          // a form post would arrive unchecked
        const u = new URL(req.url, 'http://x')
        if (u.searchParams.getAll('response_mode').some((m) => !RESPONSE_MODES.includes(m))) return refuse(400, 'unsupported_response_mode')
        const scopes = new Set((u.searchParams.get('scope') ?? '').split(' ').filter(Boolean))
        const slash = u.searchParams.get('resource') === typed && u.searchParams.getAll('resource').length === 1
        if (!scopes.has(SCOPE)) u.searchParams.set('scope', [...scopes, SCOPE].join(' '))
        if (slash) u.searchParams.set('resource', config.mcpResource)
        const said = u.searchParams.getAll('agent'), strange = !!said.length && !knownAgent(said)
        if (strange) u.searchParams.delete('agent')
        if (slash || strange || !scopes.has(SCOPE)) req.url = req.originalUrl = u.pathname + u.search
      }
      void callback(req, res)
    },
  ]
}

function sendOAuthError(res: Parameters<RequestHandler>[1], e: unknown) {
  res.status(400).json({ error: e instanceof errors.OIDCProviderError ? e.error : 'invalid_client_metadata', error_description: e instanceof errors.InvalidClientMetadata ? e.error_description : 'redirect_uris must be https, loopback http, or a private-use scheme' })
}

/** Where a client may be called back. Throws for anything that would send a code over plain http to another machine. */
function callbacks(uris: unknown): URL[] {
  if (!Array.isArray(uris) || !uris.length || uris.length > 10) throw new errors.InvalidRedirectUri()
  return uris.map((u) => {
    const p = typeof u === 'string' && u.length <= 500 && !/[\p{Cc}\p{Cs}]/u.test(u) ? URL.parse(u) : null
    if (!p || (p.protocol === 'http:' && !isLoopback(p.hostname))) throw new errors.InvalidRedirectUri()
    return p
  })
}
/** Only the metadata we use. The answer to a registration states what was kept, as RFC 7591 asks. */
function clientMetadata(body: unknown): Record<string, unknown> {
  const b = (body ?? {}) as Record<string, unknown>, uris = b['redirect_uris']
  // Half a surrogate pair cannot be stored, so none is accepted and shortening never makes one.
  const name = typeof b['client_name'] === 'string' ? [...b['client_name'].replace(/[\p{Cc}\p{Cs}]/gu, ' ').trim()].slice(0, 80).join('') : ''
  // Silence means client_secret_basic in RFC 7591, but a server may choose, and it says so in its answer. We choose public: most MCP
  // clients run on the person's own machine, where a secret proves nothing. Anything we cannot check is refused, never weakened.
  const method = CLIENT_AUTH.find((m) => m === (b['token_endpoint_auth_method'] || 'none'))
  if (!method) throw new errors.InvalidClientMetadata(`token_endpoint_auth_method must be one of ${CLIENT_AUTH.join(', ')}`)
  // One address of a program on the person's machine makes it native, which allows its own scheme and any port on loopback (RFC 8252).
  // Desktop clients register such an address together with an https one. https on loopback is only possible for the other type.
  const to = callbacks(uris), native = to.some((u) => u.protocol !== 'https:') && !to.some((u) => u.protocol === 'https:' && isLoopback(u.hostname))
  return {
    redirect_uris: uris, application_type: native ? 'native' : 'web', token_endpoint_auth_method: method,
    client_name: name || UNNAMED,
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
  }
}

export function protectedResourceMetadata(config: ServiceConfig) {
  return { resource: config.mcpResource, authorization_servers: [config.appOrigin], scopes_supported: [SCOPE], bearer_methods_supported: ['header'], resource_name: 'A2A.FUN' }
}

/** Display metadata only. Nothing may depend on it: clients choose their own names. */
export function clientKind(name: string): ClientKind {
  const known: [RegExp, ClientKind][] = [[/claude[ _-]?code/i, 'claude_code'], [/codex/i, 'codex'], [/cursor/i, 'cursor'], [/chatgpt|openai/i, 'chatgpt'], [/\bmuse([ _-]?code)?\b/i, 'muse']]
  return known.find(([re]) => re.test(name))?.[1] ?? 'other'
}

/** Records one approved authorization as one connection. Returns undefined when this request was already answered. */
export async function grantConnection(env: Env, provider: Provider, config: ServiceConfig, a: { uid: string; userId: string; clientId: string; requested: Set<string>; choice: Choice; autoLookup: boolean; kept?: boolean; agent?: string | undefined }): Promise<string | undefined> {
  const { userId, clientId, choice } = a, client = await provider.Client.find(clientId), session = choice.kind === 'session'
  if (!client) return fail('NOT_FOUND', '智能体的登记不存在，请重新发起连接。')
  if (session && !mayUseSessions(client)) return fail('INVALID', '请选择这个连接使用哪个组织。')
  const scopes = session ? [SCOPE, SESSION_SCOPE] : [SCOPE]
  await env.db.tx({}, (tx) => keepClient(tx, clientId))

  const grant = new provider.Grant({ accountId: userId, clientId })
  grant.addOIDCScope([...scopes, ...['openid', 'offline_access'].filter((s) => a.requested.has(s))].join(' '))
  grant.addResourceScope(config.mcpResource, scopes.join(' '))
  if (!session && a.requested.has(SESSION_SCOPE)) { grant.rejectOIDCScope(SESSION_SCOPE); grant.rejectResourceScope(config.mcpResource, SESSION_SCOPE) }
  const grantId = await grant.save()
  let opened = false
  try { opened = await openConnection(env, userId, { ...a, clientKind: clientKind(client.clientName ?? ''), grantId, scopes }) }
  // Without a connection a grant is worth nothing, see activeConnection(). Failing to remove it must not hide why there is none.
  finally { if (!opened) await grant.destroy().catch(() => {}) }
  return opened ? grantId : undefined
}

async function activeConnection(env: Env, grantId: string, userId: string) {
  const c = await env.db.tx({}, (tx) => tx.one('SELECT id, user_id, client_id, mode, bound_org, bound_membership_epoch, epoch, status FROM find_connection_by_grant($1)', [grantId]))
  return c?.['id'] && c['status'] === 'active' && c['user_id'] === userId ? c : undefined
}

export interface Caller { principal: Principal; /** When the request came in, as Date.now() gives it. */ since?: number; /** There was no place for this one, so nothing of it is done. */ unserved?: boolean; /** Whose request budget this uses: only an org the caller can still work in. The pipeline decides authorization again. */ org: string | null }

/** Says where a client finds out how to sign in. */
export const refusal = (config: ServiceConfig, status: 401 | 403, message: string, error?: string): HttpError => new HttpError(status, status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN', message,
  { 'WWW-Authenticate': `Bearer ${error ? `error="${error}", ` : ''}scope="${SCOPE}", resource_metadata="${new URL(config.mcpResource).origin}/.well-known/oauth-protected-resource/mcp"` })

export function authenticator(env: Env, provider: Provider, config: ServiceConfig) {
  const refuse = (status: 401 | 403, message: string, error?: string): never => { throw refusal(config, status, message, error) }
  return async (req: Request): Promise<Caller> => {
    if ('access_token' in req.query) refuse(401, '令牌不能放在网址里，请使用 Authorization 头。', 'invalid_request')
    const header = req.headers.authorization
    if (!header) return refuse(401, '请先授权连接。')
    const value = /^Bearer ([\w~+/.-]{20,200}=*)$/i.exec(header)?.[1]
    const token = value ? await provider.AccessToken.find(value) : undefined
    if (!token || token.isExpired || token.aud !== config.mcpResource || !token.grantId || !token.accountId) return refuse(401, '授权无效或已过期，请重新授权。', 'invalid_token')
    const conn = await activeConnection(env, token.grantId, token.accountId)
    if (!conn || conn['client_id'] !== token.clientId) return refuse(401, '此连接已撤销，请重新授权。', 'invalid_token')
    if (!token.scopes.has(SCOPE) || (conn['mode'] === 'session' && !token.scopes.has(SESSION_SCOPE))) return refuse(403, '授权范围不足，请重新授权。', 'insufficient_scope')

    const contextToken = req.get('a2a-context')
    const principal: Principal = { userId: token.accountId, connectionId: conn['id'], ...(contextToken === undefined ? {} : { contextToken }) }
    // Ignoring it would let the caller believe it is working in one org while the connection is bound to another.
    if (contextToken !== undefined && conn['mode'] !== 'session') return fail('ORG_NOT_SELECTED', '这个连接固定使用一个组织，不接受会话句柄。')
    // `live`: still open and still a member. Someone removed must not be able to use up the budget of those who remain.
    const bound = await env.db.tx({ user: token.accountId }, (tx) => conn['mode'] === 'session'
      ? tx.one(`SELECT c.org_id AS org, c.closed_at IS NULL AND c.expires_at>$3 AND c.connection_epoch=$4 AND m.status='active' AND m.epoch=c.membership_epoch AS live
          FROM contexts c JOIN memberships m USING (org_id, user_id) WHERE c.token_hash=$1 AND c.connection_id=$2`, [sha256(contextToken ?? ''), conn['id'], env.now(), conn['epoch']])
      : tx.one(`SELECT org_id AS org, status='active' AND epoch=$3 AS live FROM memberships WHERE org_id=$1 AND user_id=$2`, [conn['bound_org'], token.accountId, conn['bound_membership_epoch']]))
    // The local adapter says which org its window was opened for. After signing in again the token may belong to another.
    const expected = req.get('a2a-expected-org')
    if (expected !== undefined && expected !== bound?.['org']) return fail('NEW_SESSION_REQUIRED', '当前授权对应的组织已改变。请新开会话再继续，没有执行任何操作。')
    return { principal, org: bound?.['live'] ? bound['org'] : null }
  }
}
