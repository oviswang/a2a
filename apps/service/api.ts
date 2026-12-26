/** HTTP adapter: the same operations as MCP, for clients and connectors that speak plain HTTP. */
import express, { type Request, type Response } from 'express'
import type { Env, Op, Result } from '#core/types.ts'
import { execute, unanswered, type CallOptions } from '#core/execute.ts'
import { AppError, fail } from '#core/errors.ts'
import { ingestReceipt, type OrgTurn } from '#domain/receipts.ts'
import { answer, refused } from './answers.ts'
import type { bodyReader, eventReader, Lookup } from './bodies.ts'
import type { ServiceConfig } from './config.ts'
import type { Caller } from './oauth.ts'
import { openapi } from './openapi.ts'

/** Friendly paths for operations; body and headers are the same as /v1/ops/:name. */
export const ALIASES: Record<string, string> = { '/v1/connectors': 'create_connector', '/v1/imports/preview': 'import_preview', '/v1/imports/commit': 'import_commit' }

/** Runs work when it is the turn of the caller and their organization, see Turns in limits.ts. */
export type InTurn = <T>(c: Caller, work: () => Promise<T>, latest?: number) => Promise<T>
/** One operation when its turn comes, the same for both transports. The time a lookup may take began with the request, and a line that is full or slow is no answer either. */
export async function runInTurn(inTurn: InTurn, env: Env, c: Caller, op: Op, input: Record<string, unknown>, opts: CallOptions): Promise<Result> {
  const all = op.lookup?.(input)?.all, until = all === undefined ? undefined : (c.since ?? Date.now()) + all; let began = false
  try {
    return await inTurn(c, () => { began = true; return execute(env, c.principal, op, input, { ...opts, until }) }, until)
  } catch (e) {
    const none = began ? undefined : unanswered(op, input); if (!none) throw e
    env.log('op.failed', { op: op.name, code: none.code, request_id: opts.requestId ?? null }); throw none       // execute() logs what began
  }
}
/** For bodies.ts: how long this call may wait for a place, if it is a lookup. One that finds none ends in runInTurn(), like any other that nobody answered. */
export function lookupOf(res: Response, op: Op | undefined, input: unknown): Lookup | undefined {
  const c = res.locals['caller'] as Caller, l = op?.lookup?.((input ?? {}) as Record<string, unknown>)
  return l && { latest: l.all === undefined ? Infinity : (c.since ?? Date.now()) + l.all, unserved: () => { res.locals['caller'] = { ...c, unserved: true } satisfies Caller } }
}

export function apiRoutes(env: Env, config: ServiceConfig, ops: readonly Op[], bodies: ReturnType<typeof bodyReader>, callerOf: (req: Request) => Promise<Caller>, inTurn: InTurn, events: ReturnType<typeof eventReader> & { arrived(id: string, ip: string): void; from(req: Request): string; inTurn: OrgTurn; verified(id: string): void }): express.Router {
  const r = express.Router(), byName = new Map(ops.map((o) => [o.name, o]))
  const person = (res: Response) => (res.locals['caller'] as Caller).principal.userId, body = bodies(1024 * 1024, person, (req, res) => lookupOf(res, byName.get(String(req.params['name'])), (req.body as { input?: unknown } | undefined)?.input))
  // Raw imports are larger; the operation itself enforces rows, fields and formats.
  const importBody = bodies(6 * 1024 * 1024, person)
  const parse: express.RequestHandler = (req, res, next) => (/import/.test(req.path) ? importBody : body)(req, res, next)

  const run = async (req: Request, res: Response, op: Op | undefined) => {
    const c = res.locals['caller'] as Caller
    if (!op) return fail('NOT_FOUND', '没有这个操作。')
    const b = req.body as unknown
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some((k) => k !== 'input' && k !== 'intent_id')) return fail('INVALID', '请求体只能包含 input 和 intent_id。')
    const { input, intent_id: intentId } = b as { input?: unknown; intent_id?: unknown }
    if (intentId !== undefined && (typeof intentId !== 'string' || !op.confirm)) return fail('INVALID', 'intent_id 不适用。')
    const result = await runInTurn(inTurn, env, c, op, (input ?? {}) as Record<string, unknown>, { requestId: res.locals['requestId'], idempotencyKey: req.get('idempotency-key'), intentId: intentId as string | undefined })
    res.json({ ...result, data: answer(result.data) })
  }
  // Authenticate before reading the body, so strangers cannot make us parse megabytes.
  const authenticated: express.RequestHandler = async (req, res, next) => { res.locals['caller'] = await callerOf(req); next() }

  // The same for everybody until the next start, so it is written out once.
  let description: Buffer | undefined
  r.get('/v1/openapi.json', (_req, res) => { res.set('Cache-Control', 'public, max-age=300').type('json').send(description ??= Buffer.from(JSON.stringify(openapi(ops, config, ALIASES)))) })
  // The signature covers the bytes as sent, so a compressed body is refused rather than unpacked for a stranger. Nothing is read for a connection that does not exist.
  r.post('/v1/connectors/:id/events', async (req, res) => {
    const id = String(req.params['id']); events.arrived(id, req.ip ?? ''); events.refuse(req)
    const headers = Object.fromEntries(Object.entries(req.headers).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v]] : [])))
    const out = await ingestReceipt(env, { connectorId: id, headers, rawBody: () => events.read(req, res, id, events.from(req)) }, events.inTurn)
    // These answers come before the signature is accepted, or do not depend on it. Counting them would let a stranger use up the connector's limit.
    if (![401, 413, 503].includes(out.status)) events.verified(id)
    res.status(out.status).json(out.status < 400 ? out.body : { ...out.body, ...refused('INVALID', String(out.body['message'])), request_id: res.locals['requestId'] })
  })
  r.post('/v1/ops/:name', authenticated, parse, (req, res) => run(req, res, byName.get(String(req.params['name']))))
  for (const [path, name] of Object.entries(ALIASES)) r.post(path, authenticated, parse, (req, res) => run(req, res, byName.get(name)))
  r.use('/v1', () => { throw new AppError('NOT_FOUND', '没有这个接口。') })
  return r
}
