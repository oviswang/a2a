import express, { type Express, type Request } from 'express'
import type { Env, Op } from '#core/types.ts'
import { within } from '#core/db.ts'
import { AppError, BUSY } from '#core/errors.ts'
import { newId } from '#core/util.ts'
import { allOps } from '#domain/registry.ts'
import { apiRoutes, lookupOf } from './api.ts'
import { bodyReader, eventReader, strangers } from './bodies.ts'
import type { ServiceConfig } from './config.ts'
import { languages } from './language.ts'
import { Limiter, network, Turns, watchRefusals } from './limits.ts'
import { MAX_BATCH, mcpHandler, methodNotAllowed } from './mcp.ts'
import { authenticator, createProvider, oauthRoutes, protectedResourceMetadata, refusal, type Caller } from './oauth.ts'
import { HttpError, sendError, toAppError, tooMany } from './respond.ts'
import { UsageMeter } from './usage.ts'
import { csp, sendProblem, webRoutes } from './web.ts'

/** The longest somebody waits to learn whether their token is good. Usually that takes milliseconds. */
const TOKEN_CHECK_MS = 10_000
const inBrowser = (req: Request): boolean => ['GET', 'POST'].includes(req.method) && req.accepts(['json', 'html']) === 'html'
/** Everything the service answers over HTTP. `env.appOrigin` must equal `config.appOrigin`. */
export function createApp(base: Env, config: ServiceConfig, ops: readonly Op[] = allOps, usage = new UsageMeter(base)): Express {
  const env = watchRefusals(base)
  if (env.appOrigin !== config.appOrigin) throw new Error('env.appOrigin and config.appOrigin differ')
  const app = express(), provider = createProvider(env, config), authenticate = authenticator(env, provider, config), limiter = new Limiter()
  const origin = new URL(config.appOrigin), hosts = new Set([origin.host, new URL(config.mcpResource).host])
  app.disable('x-powered-by'); app.disable('etag'); app.set('query parser', 'simple'); app.set('trust proxy', config.trustProxyHops)

  app.use((_req, res, next) => {
    res.locals['requestId'] = newId('req')
    res.set({
      'X-Request-Id': res.locals['requestId'], 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store', 'Content-Security-Policy': csp(),
      // not no-referrer: that would turn the Origin header of our own forms into "null"
      'Referrer-Policy': 'same-origin', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Cross-Origin-Opener-Policy': 'same-origin',
      ...(origin.protocol === 'https:' ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
    })
    next()
  })
  app.use(languages(config).choose)
  app.get('/healthz', (_req, res) => { res.json({ ok: true }) })
  app.get('/readyz', async (_req, res) => {
    try { await env.db.tx({}, (tx) => tx.rows('SELECT 1 FROM orgs LIMIT 0')); res.json({ ok: true }) } catch { res.status(503).json({ ok: false }) }
  })

  // A page on another site must not reach us through a name it controls (DNS rebinding).
  app.use((req, _res, next) => {
    if (!hosts.has(req.headers.host ?? '')) return next(new HttpError(421, 'FORBIDDEN', '请求的主机名不正确。'))
    // From here on, URLs are built from configuration, never from what a proxy or client claims.
    delete req.headers['x-forwarded-host']; delete req.headers['forwarded']
    req.headers['x-forwarded-proto'] = origin.protocol.slice(0, -1)
    next()
  })

  /** Refuses, and leaves one line a minute for whoever reached a limit: which limit, and the organization if there is one. */
  const note = (limit: string, key: string, org: string | null) => { if (!limiter.hit(`told:${key}`, 1)) env.log('limit.reached', { limit, org_id: org }) }
  const over = (wait: number, limit: string, key: string, org: string | null = null): never => { note(limit, key, org); throw tooMany(wait) }
  // One line a minute as well when nothing in the whole service is free: that is no caller's doing, and the operator is told.
  const turns = new Turns((key) => {
    if (key !== 'all') note('turns', `turns:${key}`, key.startsWith('org:') ? key.slice(4) : null)
    else if (!limiter.hit('told:busy', 1)) env.log('service.busy')
  })
  const byIp = (scope: string, share = 1) => (req: Request, _res: unknown, next: (e?: unknown) => void) => {
    const key = `${scope}:${network(req.ip)}`, wait = limiter.hit(key, Math.ceil(config.limits.ip * share)); if (wait) over(wait, scope, key); next()
  }
  // Hosted clients such as ChatGPT and Claude do this part for all their people from a few addresses of their own. So their traffic does
  // not share one budget with browsers, only a refused exchange counts like a guess, and what succeeds has room for thousands of them.
  const exchange = byIp('token', 5), register = byIp('register', 1 / 4), other = byIp('oauth')
  app.use('/oauth', (req, res, next) => {
    if (req.path === '/register') return register(req, res, next)
    if (req.path !== '/token' && req.path !== '/revoke') return other(req, res, next)
    const key = `token-refused:${network(req.ip)}`, wait = limiter.full(key, config.limits.ip)
    if (wait) over(wait, 'token-refused', key)
    res.on('finish', () => { if (res.statusCode >= 400 && res.statusCode !== 429) limiter.hit(key, config.limits.ip) })
    return exchange(req, res, next)
  })
  /** The longest form there is, and how much of forms one address and everybody may have here at once. */
  const FORM = 64 * 1024, forms = (scope: string): express.RequestHandler => {
    const hold = strangers(40 * FORM)
    return async (req, res, next) => { if (!['GET', 'HEAD'].includes(req.method)) await hold(req, res, FORM, [[`${scope}:${network(req.ip)}`, 4 * FORM]]); next() }
  }
  app.use('/oauth', forms('oauth'))
  // In the words of OAuth, or clients take the refusal for the end of their connection and send the person to sign in again.
  const wait: express.ErrorRequestHandler = (e, _req, res, next) => {
    if (!(e instanceof HttpError) || ![429, 503].includes(e.httpStatus)) return next(e)
    res.set(e.headers).status(e.httpStatus).json({ error: 'temporarily_unavailable', error_description: 'Too many requests. Try again later.' })
  }
  app.use('/oauth/token', wait)
  app.use('/login', byIp('login'))

  app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (_req, res) => { res.json(protectedResourceMetadata(config)) })
  app.use(...oauthRoutes(provider, config))

  const charge = (c: Caller, n = 1) => {
    // In this order: what is refused for one connection or person does not use up what their organization has left. A person with
    // several connections or organizations has twice the budget of one connection, not one for each.
    for (const [limit, id, most] of [['connection', c.principal.connectionId, config.limits.connection], ['person', c.principal.userId, config.limits.connection * 2], ['organization', c.org, config.limits.org]] as const) {
      const key = `${limit}:${id}`, wait = id ? limiter.hit(key, most, undefined, n) : 0
      if (wait) over(wait, limit, key, c.org)
    }
    if (c.org) usage.add(c.org, n)
  }
  const inTurn = <T>(c: Caller, work: () => Promise<T>, latest?: number): Promise<T> => c.unserved ? Promise.reject(tooMany(5)) : turns.run([`person:${c.principal.userId}`, ...(c.org ? [`org:${c.org}`] : [])], work, latest)
  const ours = (req: Request): void => { const from = req.get('origin'); if (from !== undefined && from !== config.appOrigin) throw new AppError('FORBIDDEN', '不接受来自其他网站的请求。') }
  const caller = async (req: Request): Promise<Caller> => {
    const since = Date.now(); ours(req)
    // Looking up a token costs a query, so guessing them is limited by address. Three times the usual, because people behind one address
    // whose tokens ran out are refused once before they renew them.
    const key = `bad-token:${network(req.ip)}`, most = config.limits.ip * 3, wait = limiter.full(key, most)
    if (wait) over(wait, 'bad-token', key)
    // Somebody's work may wait for the answer, so a database that went silent is not waited for.
    const c = await within(authenticate(req), since + TOKEN_CHECK_MS).catch((e: unknown) => { if ((e as { code?: string }).code === '57014') throw new AppError('UNAVAILABLE', BUSY); if (req.headers.authorization && e instanceof HttpError && e.httpStatus === 401) limiter.hit(key, most); throw e })
    charge(c)
    return { ...c, since }
  }
  const mcp = mcpHandler(env, ops, inTurn), bodies = bodyReader(), byName = new Map(ops.map((o) => [o.name, o]))
  const json = bodies(1024 * 1024, (res) => (res.locals['caller'] as Caller).principal.userId, (req, res) => (req.body?.method === 'tools/call' ? lookupOf(res, byName.get(req.body.params?.name), req.body.params?.arguments) : undefined))
  app.post('/mcp', async (req, res, next) => { res.locals['caller'] = await caller(req); next() }, json, (req, res) => {
    const c = res.locals['caller'] as Caller
    // Every message is worked on at the same time and all answers are sent as one.
    if (Array.isArray(req.body) && (req.body.length > MAX_BATCH || req.body.filter((m) => m?.method === 'tools/list').length > 1)) throw new HttpError(413, 'INVALID', '一次发送的消息过多，请分开发送。每次最多十条，其中 tools/list 最多一条。')
    if (Array.isArray(req.body) && req.body.length > 1) charge(c, req.body.length - 1)      // every message of a batch counts
    return mcp(req, res, c)
  })
  // Somebody left out the end of the address. The answer leads to the right one. A client that has signed in already would only do so again and again.
  app.post('/', (req) => {
    ours(req)
    const message = `服务地址是 ${config.mcpResource} 。`
    throw req.headers.authorization ? new AppError('NOT_FOUND', message) : refusal(config, 401, message)
  })
  app.all('/mcp', async (req, res, next) => {
    try { await caller(req) } catch (e) {
      if (!(e instanceof HttpError && e.httpStatus === 401 && inBrowser(req))) throw e
      // Somebody opened the address of the service to see what is there. The start page says what to do with it.
      res.set(e.headers).status(401); req.url = '/'; return next('route')
    }
    next()
  }, methodNotAllowed)
  app.use('/v1/openapi.json', byIp('openapi'))
  app.use(apiRoutes(env, config, ops, bodies, caller, inTurn, {
    arrived: (id, ip) => { const wait = limiter.hit(`events-ip:${network(ip)}`, config.limits.connection) || limiter.full(`events:${id}`, config.limits.connection); if (wait) throw tooMany(wait) },
    ...eventReader(), from: (req) => network(req.ip),
    inTurn: (org, work) => { usage.add(org, 0); return turns.run([`org:${org}`], work) },
    verified: (id) => { limiter.hit(`events:${id}`, config.limits.connection) },
  }))
  app.use(byIp('pages', 3), forms('pages'), webRoutes(env, provider, config, (userId, work) => turns.run([`person:${userId}`], work)))

  app.use(() => { throw new AppError('NOT_FOUND', '没有这个页面。') })
  const onError: express.ErrorRequestHandler = (e, req, res, _next) => {
    const err = toAppError(e)
    // execute() logs its own failures; this covers what never reached it.
    if (err.code === 'INTERNAL' && !(e instanceof AppError)) env.log('http.failed', { name: (e as Error)?.name ?? 'Error', request_id: res.locals['requestId'] })
    // Somebody looking at this in a browser gets a page. Programs, which do not ask for one, get JSON.
    if (!res.headersSent && inBrowser(req)) sendProblem(res, err)
    else sendError(res, err)
  }
  app.use(onError)
  return app
}
