/** Run by the client under test: `recorder.mjs mcp` as its MCP server, `recorder.mjs hook` as its hook. Notes what arrived. */
import fs from 'node:fs'
import { StdioRpc, RpcError } from '../src/rpc.mjs'
import { dialog, saidYes } from '../src/consent.mjs'
import { identify } from '../src/capabilities.mjs'

const [mode, log, card] = process.argv.slice(2)
const note = (o) => fs.appendFileSync(log, JSON.stringify(o) + '\n')
if (mode === 'hook') {
  let text = ''
  for await (const c of process.stdin) text += c
  const e = JSON.parse(text)
  note({ hook: e.hook_event_name, session: e.session_id, turn: e.prompt_id ?? e.turn_id, tool: e.tool_name, command: e.tool_input?.command, fields: Object.keys(e) })
  if (e.hook_event_name === 'Stop') process.stdout.write(JSON.stringify({ systemMessage: card }))
} else {
  let calls = 0, client
  const session = process.env.CLAUDE_CODE_SESSION_ID ?? null
  const rpc = new StdioRpc(process.stdin, process.stdout, async (method, params) => {
    if (method === 'initialize') { client = params; note({ mcp: 'initialize', pid: process.pid, session, info: params.clientInfo, elicitation: !!params.capabilities?.elicitation, entry: process.env.CLAUDE_CODE_ENTRYPOINT ?? null }); return { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'probe', version: '0' } } }
    if (method === 'tools/list') return { tools: ['echo', 'ask'].map((name) => ({ name, description: 'probe', inputSchema: { type: 'object', properties: { fragment: { type: 'string' } } }, annotations: { readOnlyHint: true } })) }
    if (method === 'tools/call') {
      calls++
      note({ mcp: 'call', pid: process.pid, session: params._meta?.threadId ?? session, tool: params.name, arguments: params.arguments, whole: JSON.stringify(params) })
      if (params.name === 'echo') return { content: [{ type: 'text', text: `reply-${process.pid}-${calls}` }] }
      const kind = identify(client.clientInfo).client, r = await rpc.request('elicitation/create', { ...(client.protocolVersion >= '2025-11-25' ? { mode: 'form' } : {}), ...dialog(kind, `probe-dialog ${params.arguments.fragment}`) }).catch(() => null)
      note({ mcp: 'answer', yes: saidYes(kind, r), action: r?.action ?? null })
      return { content: [{ type: 'text', text: 'answered' }] }
    }
    if (!method.startsWith('notifications/')) throw new RpcError(-32601, 'Method not found')
  })
  await rpc.closed
}
