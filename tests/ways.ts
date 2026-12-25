/** Calls as clients send them, over the wire: MCP with every tool by its name, MCP as an ordinary client has it, and HTTP. Contains no tests. */
import { newSecret } from '#core/util.ts'
import { getOp } from '#domain/registry.ts'
import type { TestService } from '#service/testing.ts'
import { EVERYDAY } from '#service/tools.ts'

type Obj = Record<string, any>
export interface Got { error: string | null; body: Obj }
/** The whole answer without the number of the request, which is new each time. */
export const told = ({ request_id: _, ...body }: Obj): Obj => body
/** `key` and `intent` are sent the way each transport wants them. A write gets a fresh key unless one is given. */
export interface Extra { key?: string; intent?: string; handle?: string }

export function ways(s: TestService) {
  const tool = async (token: string, name: string, args: Obj, handle?: string): Promise<Got> => {
    const res = await fetch(`${s.origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, ...(handle ? { 'a2a-context': handle } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
    const answer = await res.json() as Obj, body = answer['result']?.structuredContent ?? answer
    return { error: answer['result'] && !answer['result'].isError ? null : body['code'] ?? 'BROKEN', body: told(body) }
  }
  const whole = (op: string, input: Obj, { key = newSecret(), intent }: Extra) => ({ ...input, ...(getOp(op)!.write ? { idempotency_key: key } : {}), ...(intent ? { intent_id: intent } : {}) })
  return {
    http: async (token: string, op: string, input: Obj = {}, { key, intent, handle }: Extra = {}): Promise<Got> => {
      const r = await s.http(token, op, { input, ...(intent ? { intent_id: intent } : {}) }, { ...(key ? { 'idempotency-key': key } : {}), ...(handle ? { 'a2a-context': handle } : {}) })
      return { error: r.status === 200 ? null : r.body['code'], body: told(r.body) }
    },
    mcp: (token: string, op: string, input: Obj = {}, extra: Extra = {}): Promise<Got> => tool(token, op, whole(op, input, extra), extra.handle),
    /** The everyday tools by name, everything else through run_read_tool and run_change_tool. */
    plain: (token: string, op: string, input: Obj = {}, extra: Extra = {}): Promise<Got> => {
      const args = whole(op, input, extra)
      return (EVERYDAY as readonly string[]).includes(op) ? tool(token, op, args) : tool(token, getOp(op)!.write ? 'run_change_tool' : 'run_read_tool', { tool: op, arguments_json: JSON.stringify(args) })
    },
  }
}
