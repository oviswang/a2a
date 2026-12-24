/** The part of MCP over stdio we need: one JSON message per line, both directions. */
const MAX_LINE = 8 * 1024 * 1024

export const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
export const negotiate = (asked) => PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0]
export class RpcError extends Error { constructor(code, message) { super(message); this.code = code } }

export class StdioRpc {
  #waiting = new Map(); #next = 1
  constructor(input, output, handle) {
    this.output = output
    this.closed = new Promise((done) => {
      const end = () => { for (const w of this.#waiting.values()) w.reject(new RpcError(-32000, 'closed')); done() }
      this.#lines(input, (line) => this.#line(line, handle), end)
    })
  }
  /** Only a newline byte ends a message: node:readline may also split at U+2028 and U+2029, which JSON allows inside text. */
  #lines(input, each, end) {
    let parts = [], size = 0
    const take = (chunk) => { size += chunk.length; if (size <= MAX_LINE) parts.push(chunk); else parts = [] }
    const flush = () => { const line = size > MAX_LINE ? '{' : Buffer.concat(parts).toString('utf8'); parts = []; size = 0; each(line) }
    input.on('data', (data) => {
      let chunk = Buffer.from(data)
      for (let at; (at = chunk.indexOf(10)) >= 0; chunk = chunk.subarray(at + 1)) { take(chunk.subarray(0, at)); flush() }
      take(chunk)
    }).on('end', () => { flush(); end() }).on('close', end).on('error', end)
  }
  #send(message) { this.output.write(JSON.stringify({ jsonrpc: '2.0', ...message }).replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`) + '\n') }
  notify(method, params) { this.#send({ method, ...(params ? { params } : {}) }) }
  /** Asks the client something, e.g. to show the person a dialog. */
  request(method, params) {
    const id = `a2a-${this.#next++}`
    return new Promise((resolve, reject) => { this.#waiting.set(id, { resolve, reject }); this.#send({ id, method, params }) })
  }
  async #line(line, handle) {
    if (!line.trim()) return
    let m
    try { m = JSON.parse(line) } catch { return this.#send({ id: null, error: { code: -32700, message: 'Parse error' } }) }
    if (!m || typeof m !== 'object' || Array.isArray(m)) return this.#send({ id: null, error: { code: -32600, message: 'Invalid request' } })
    if (m.method === undefined) {
      const w = this.#waiting.get(m.id)
      this.#waiting.delete(m.id)
      return m.error ? w?.reject(new RpcError(m.error.code, 'client refused')) : w?.resolve(m.result)
    }
    if (m.id === undefined) { try { await handle(m.method, m.params ?? {}, true) } catch { /* a notification gets no answer */ } return }
    try { this.#send({ id: m.id, result: await handle(m.method, m.params ?? {}, false) }) } catch (e) {
      // The cause may quote arguments, so only our own errors carry their text.
      this.#send({ id: m.id, error: e instanceof RpcError ? { code: e.code, message: e.message } : { code: -32603, message: 'Internal error' } })
    }
  }
}
