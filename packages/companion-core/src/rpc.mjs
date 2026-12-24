/** The part of MCP over stdio we need: one JSON message per line, both directions. */
import readline from 'node:readline'

export const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
export const negotiate = (asked) => PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0]
export class RpcError extends Error { constructor(code, message) { super(message); this.code = code } }

export class StdioRpc {
  #waiting = new Map(); #next = 1
  constructor(input, output, handle) {
    this.output = output
    this.closed = new Promise((done) => readline.createInterface({ input, crlfDelay: Infinity }).on('line', (line) => this.#line(line, handle)).on('close', () => { for (const w of this.#waiting.values()) w.reject(new RpcError(-32000, 'closed')); done() }))
  }
  #send(message) { this.output.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n') }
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
