import express, { type Express, type Request } from 'express'
import type { Env, Op } from '#core/types.ts'
import { AppError } from '#core/errors.ts'
import { newId } from '#core/util.ts'
import { allOps } from '#domain/registry.ts'
import { apiRoutes } from './api.ts'
import { bodyReader } from './bodies.ts'
import type { ServiceConfig } from './config.ts'
import { languages } from './language.ts'
import { Limiter, watchRefusals } from './limits.ts'
import { MAX_BATCH, mcpHandler, methodNotAllowed } from './mcp.ts'
import { authenticator, createProvider, oauthRoutes, protectedResourceMetadata, type Caller } from './oauth.ts'
import { HttpError, sendError, toAppError, tooMany } from './respond.ts'
import { UsageMeter } from './usage.ts'
import { csp, sendProblem, webRoutes } from './web.ts'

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

  const byIp = (scope: string) => (req: Request, _res: unknown, next: (e?: unknown) => void) => {
    const wait = limiter.hit(`${scope}:${req.ip}`, config.limits.ip); next(wait ? tooMany(wait) : undefined)
  }
  app.use('/oauth', byIp('oauth')); app.use('/login', byIp('login'))

  app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (_req, res) => { res.json(protectedResourceMetadata(config)) })
  app.use(...oauthRoutes(provider))

  // A person with several connections has twice the budget of one, not one for each.
  const charge = (c: Caller, n = 1) => {
    const wait = limiter.hit(`conn:${c.principal.connectionId}`, config.limits.connection, undefined, n) || limiter.hit(`person:${c.principal.userId}`, config.limits.connection * 2, undefined, n) || (c.org ? limiter.hit(`org:${c.org}`, config.limits.org, undefined, n) : 0)
    if (wait) throw tooMany(wait)
    if (c.org) usage.add(c.org, n)
  }
  const caller = async (req: Request): Promise<Caller> => {
    const from = req.get('origin')
    if (from !== undefined && from !== config.appOrigin) throw new AppError('FORBIDDEN', '不接受来自其他网站的请求。')
    const c = await authenticate(req)
    charge(c)
    return c
  }
  const mcp = mcpHandler(env, ops), bodies = bodyReader(), json = bodies(1024 * 1024, (res) => (res.locals['caller'] as Caller).principal.userId)
  app.post('/mcp', async (req, res, next) => { res.locals['caller'] = await caller(req); next() }, json, (req, res) => {
    const c = res.locals['caller'] as Caller
    // Every message is worked on at the same time and all answers are sent as one.
    if (Array.isArray(req.body) && (req.body.length > MAX_BATCH || req.body.filter((m) => m?.method === 'tools/list').length > 1)) throw new HttpError(413, 'INVALID', '一次发送的消息过多，请分开发送。每次最多十条，其中 tools/list 最多一条。')
    if (Array.isArray(req.body) && req.body.length > 1) charge(c, req.body.length - 1)      // every message of a batch counts
    return mcp(req, res, c.principal)
  })
  app.all('/mcp', async (req, _res, next) => { await caller(req); next() }, methodNotAllowed)
  app.use('/v1/openapi.json', byIp('openapi'))
  app.use(apiRoutes(env, config, ops, bodies, async (req) => (await caller(req)).principal, {
    arrived: (id, ip) => { const wait = limiter.hit(`events-ip:${ip}`, config.limits.connection) || limiter.full(`events:${id}`, config.limits.connection); if (wait) throw tooMany(wait) },
    verified: (id) => { limiter.hit(`events:${id}`, config.limits.connection) },
  }))
  app.use(webRoutes(env, provider, config))

  app.use(() => { throw new AppError('NOT_FOUND', '没有这个页面。') })
  const onError: express.ErrorRequestHandler = (e, req, res, _next) => {
    const err = toAppError(e)
    // execute() logs its own failures; this covers what never reached it.
    if (err.code === 'INTERNAL' && !(e instanceof AppError)) env.log('http.failed', { name: (e as Error)?.name ?? 'Error', request_id: res.locals['requestId'] })
    // Somebody looking at this in a browser gets a page. Programs, which do not ask for one, get JSON.
    if (req.method === 'GET' && !res.headersSent && req.accepts(['json', 'html']) === 'html') sendProblem(res, err)
    else sendError(res, err)
  }
  app.use(onError)
  return app
}
