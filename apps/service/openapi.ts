import { STATUS } from '#core/errors.ts'
import { confirmationExample, is, obj, str, type Documented } from '#domain/schemas/types.ts'
import { answer as inEnglish } from './answers.ts'
import type { ServiceConfig } from './config.ts'
import { VERSION } from './mcp.ts'
import { titleOf } from './tool-titles.ts'
import { resultSchema } from './tools.ts'

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
const json = (schema: unknown, extra = {}) => ({ content: { 'application/json': { schema, ...extra } } })
const REQUEST_ID = 'req_0123456789abcdef01234567'
const errorResponses = () => Object.fromEntries([...new Set(Object.values(STATUS))].sort().map((s) => [String(s), { $ref: `#/components/responses/E${s}` }]))

/** OpenAPI 3.1 generated from the same registry that MCP uses. */
export function openapi(ops: readonly Documented[], config: ServiceConfig, aliases: Record<string, string>): Record<string, unknown> {
  // The registry has checked that both parts exist. An operation that asks a person shows both calls and both answers.
  const answer = (data: unknown) => ({ value: { data: inEnglish(data), request_id: REQUEST_ID } })
  const operation = (op: Documented, body: unknown, id: string) => ({
    operationId: id, summary: titleOf(op), description: op.description,
    ...(op.write && !op.repeatable ? { parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/Context' }] } : { parameters: [{ $ref: '#/components/parameters/Context' }] }),
    requestBody: { required: true, ...json(body, { examples: { request: { value: { input: op.example!.input } }, ...(op.confirm ? { after_approval: { value: { intent_id: confirmationExample['intent_id'] } } } : {}) } }) },
    responses: { 200: { description: 'OK', ...json(resultSchema(op), { examples: { ...(op.confirm ? { confirmation_required: answer(confirmationExample) } : {}), done: answer(op.example!.data) } }) }, ...errorResponses() },
    'x-a2a': { scope: op.scope, allow: op.allow ?? ['member'], needs_person_approval: !op.confirm ? 'never' : op.confirmSometimes ? 'sometimes' : 'always', needs_trusted_session: !!op.sensitive },
  })
  const envelope = (op: Documented) => ({
    type: 'object', additionalProperties: false,
    properties: { input: op.input, ...(op.confirm ? { intent_id: { type: 'string', description: 'After approval on confirm_url. The stored input runs.' } } : {}) },
  })
  const byName = new Map(ops.map((o) => [o.name, o]))
  return {
    openapi: '3.1.0',
    info: { title: 'A2A.FUN', version: VERSION, description: 'Same operations, authorization and results as the MCP endpoint. Writes need an Idempotency-Key. Operations that need approval first return confirmation_required; repeat with intent_id after the person approves on confirm_url.' },
    servers: [{ url: new URL(config.mcpResource).origin }],
    security: [{ oauth: ['a2a'] }],
    paths: {
      ...Object.fromEntries(ops.map((op) => [`/v1/ops/${op.name}`, { post: operation(op, envelope(op), op.name) }])),
      ...Object.fromEntries(Object.entries(aliases).flatMap(([path, name]) => { const op = byName.get(name); return op ? [[path, { post: operation(op, envelope(op), `${name}_rest`) }]] : [] })),
      '/v1/connectors/{id}/events': { post: {
        operationId: 'receive_connector_event', summary: 'Receipt from a business system / 业务系统回执', description: 'For the authorized business system only. Authenticated by a signature over the exact bytes sent, never by a person\'s token. Send the body uncompressed.', security: [],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: { required: true, ...json({ type: 'object' }) },
        responses: { 202: { description: 'Stored', ...json(obj({ receipt_id: str, status: is('received') }), { example: { receipt_id: 'receipt_demo', status: 'received' } }) }, ...errorResponses() },
      } },
    },
    components: {
      securitySchemes: { oauth: { type: 'oauth2', flows: { authorizationCode: { authorizationUrl: `${config.appOrigin}/oauth/authorize`, tokenUrl: `${config.appOrigin}/oauth/token`, refreshUrl: `${config.appOrigin}/oauth/token`, scopes: { a2a: 'Use A2A.FUN as this person', 'a2a:session': 'Bind each session to one organization (A2A Companion)' } } } } },
      parameters: {
        IdempotencyKey: { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', maxLength: 200 }, description: 'Same key and same content returns the first result. Same key and different content is a conflict.' },
        Context: { name: 'A2A-Context', in: 'header', required: false, schema: { type: 'string' }, description: 'Session handle held by the local adapter. Only for session connections. Never show it to a model.' },
      },
      schemas: { Error: { type: 'object', required: ['code', 'message', 'retryable', 'request_id'], properties: { code: { enum: Object.keys(STATUS) }, message: { type: 'string' }, retryable: { type: 'boolean' }, request_id: { type: 'string' }, details: { type: 'object' } } } },
      responses: Object.fromEntries([...new Set(Object.values(STATUS))].map((s) => {
        const codes = Object.entries(STATUS).filter(([, v]) => v === s).map(([k]) => k)
        return [`E${s}`, { description: codes.join(', '), ...json(ref('Error'), { example: { code: codes[0], message: '…', retryable: s === 429 || s === 503, request_id: REQUEST_ID } }) }]
      })),
    },
  }
}
