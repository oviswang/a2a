/**
 * Stands in for the model provider on 127.0.0.1 so a real client can be driven without an account
 * or a paid call. It replays fixed steps; which step comes next depends only on the request. A step may be a
 * function of the request: what happens in the world before it, or what it repeats from an earlier answer.
 */
import http from 'node:http'

const read = (req) => new Promise((ok) => { const c = []; req.on('data', (d) => c.push(d)).on('end', () => { const t = Buffer.concat(c).toString('utf8'); let j = {}; try { j = JSON.parse(t) } catch { /* not JSON */ } ok({ text: t, json: j }) }) })
const sse = (res, events) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const e of events) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`); res.end() }

const at = async (steps, n, json) => { const s = steps[n] ?? { text: 'done' }; return typeof s === 'function' ? s(json) : s }

async function anthropic({ json }, res, steps) {
  const blocks = (json.messages ?? []).flatMap((m) => Array.isArray(m.content) ? m.content : [])
  const main = (json.tools ?? []).some((t) => t.name === 'Bash'), done = blocks.filter((b) => b.type === 'tool_result').length
  const step = main ? await at(steps, done, json) : { text: 'title' }, id = `toolu_${done}_${Date.now()}`
  const block = step.tool ? { type: 'tool_use', id, name: step.tool, input: {} } : { type: 'text', text: '' }
  sse(res, [
    { type: 'message_start', message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: json.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta: step.tool ? { type: 'input_json_delta', partial_json: JSON.stringify(step.input) } : { type: 'text_delta', text: step.text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: step.tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }, { type: 'message_stop' }])
}
async function openai({ json }, res, steps) {
  // Newer models of this client get their tools as an item of the conversation, and call them from a script (`step.script`).
  const items = json.input ?? [], done = items.filter((i) => ['function_call_output', 'custom_tool_call_output'].includes(i.type)).length, step = json.tools?.length || items.some((i) => i.type === 'additional_tools') ? await at(steps, done, json) : { text: 'title' }
  const id = `resp_${Date.now()}`, item = step.script ? { type: 'custom_tool_call', id: `ctc_${done}`, call_id: `call_${done}_${Date.now()}`, name: 'exec', namespace: 'functions', input: step.script } : step.tool
    ? { type: 'function_call', id: `fc_${done}`, call_id: `call_${done}_${Date.now()}`, name: step.tool, ...(step.namespace ? { namespace: step.namespace } : {}), arguments: JSON.stringify(step.input) }
    : { type: 'message', id: `m_${done}`, role: 'assistant', content: [{ type: 'output_text', text: step.text }] }
  sse(res, [{ type: 'response.created', response: { id } }, { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }])
}

export async function startStubModel(steps) {
  const requests = []
  const server = http.createServer(async (req, res) => {
    const body = await read(req)
    if (req.method === 'POST' && /\/v1\/messages(\?|$)/.test(req.url)) { requests.push(body.text); return anthropic(body, res, steps) }
    if (req.method === 'POST' && /\/responses(\?|$)/.test(req.url)) { requests.push(body.text); return openai(body, res, steps) }
    res.writeHead(404, { 'content-type': 'application/json' }).end('{}')
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => { server.closeAllConnections(); server.close() } }
}
