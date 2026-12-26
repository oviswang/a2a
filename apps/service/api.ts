/** HTTP adapter: the same operations as MCP, for clients and connectors that speak plain HTTP. */
import express, { type Request, type Response } from 'express'
import type { Env, Op, Principal } from '#core/types.ts'
import { execute } from '#core/execute.ts'
import { AppError, fail } from '#core/errors.ts'
import { ingestReceipt } from '#domain/receipts.ts'
import type { bodyReader } from './bodies.ts'
import type { ServiceConfig } from './config.ts'
import { openapi } from './openapi.ts'

/** Friendly paths for operations; body and headers are the same as /v1/ops/:name. */
export const ALIASES: Record<string, string> = { '/v1/connectors': 'create_connector', '/v1/imports/preview': 'import_preview', '/v1/imports/commit': 'import_commit' }

export function apiRoutes(env: Env, config: ServiceConfig, ops: readonly Op[], bodies: ReturnType<typeof bodyReader>, principalOf: (req: Request) => Promise<Principal>, events: { arrived(id: string, ip: string): void; verified(id: string): void }): express.Router {
  const r = express.Router(), byName = new Map(ops.map((o) => [o.name, o]))
  const person = (res: Response) => (res.locals['principal'] as Principal).userId, body = bodies(1024 * 1024, person)
  // Raw imports are larger; the operation itself enforces rows, fields and formats.
  const importBody = bodies(6 * 1024 * 1024, person)
  const parse: express.RequestHandler = (req, res, next) => (/import/.test(req.path) ? importBody : body)(req, res, next)

  const run = async (req: Request, res: Response, op: Op | undefined) => {
    const principal = res.locals['principal'] as Principal
    if (!op) return fail('NOT_FOUND', '没有这个操作。')
    const b = req.body as unknown
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some((k) => k !== 'input' && k !== 'intent_id')) return fail('INVALID', '请求体只能包含 input 和 intent_id。')
    const { input, intent_id: intentId } = b as { input?: unknown; intent_id?: unknown }
    if (intentId !== undefined && (typeof intentId !== 'string' || !op.confirm)) return fail('INVALID', 'intent_id 不适用。')
    res.json(await execute(env, principal, op, input ?? {}, { requestId: res.locals['requestId'], idempotencyKey: req.get('idempotency-key'), intentId: intentId as string | undefined }))
  }
  // Authenticate before reading the body, so strangers cannot make us parse megabytes.
  const authenticated: express.RequestHandler = async (req, res, next) => { res.locals['principal'] = await principalOf(req); next() }

  // The same for everybody until the next start, so it is written out once.
  let description: Buffer | undefined
  r.get('/v1/openapi.json', (_req, res) => { res.set('Cache-Control', 'public, max-age=300').type('json').send(description ??= Buffer.from(JSON.stringify(openapi(ops, config, ALIASES)))) })
  // The signature covers the bytes as sent, so a compressed body is refused rather than unpacked for a stranger.
  r.post('/v1/connectors/:id/events', (req, _res, next) => { events.arrived(String(req.params['id']), req.ip ?? ''); next() }, express.raw({ type: () => true, limit: '16kb', inflate: false }), async (req, res) => {
    const headers = Object.fromEntries(Object.entries(req.headers).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v]] : [])))
    const out = await ingestReceipt(env, { connectorId: String(req.params['id']), headers, rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0) })
    // These answers come before the signature is accepted, or do not depend on it. Counting them would let a stranger use up the connector's limit.
    if (![401, 413, 503].includes(out.status)) events.verified(String(req.params['id']))
    res.status(out.status).json(out.status < 400 ? out.body : { ...out.body, request_id: res.locals['requestId'] })
  })
  r.post('/v1/ops/:name', authenticated, parse, (req, res) => run(req, res, byName.get(String(req.params['name']))))
  for (const [path, name] of Object.entries(ALIASES)) r.post(path, authenticated, parse, (req, res) => run(req, res, byName.get(name)))
  r.use('/v1', () => { throw new AppError('NOT_FOUND', '没有这个接口。') })
  return r
}
