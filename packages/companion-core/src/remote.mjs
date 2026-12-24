/** Calls to the service: the tool list, and operations with one idempotency key per call. */
import { randomUUID } from 'node:crypto'
import { sha256url } from './state.mjs'
import { Offline } from './egress.mjs'
import { LoginRequired } from './oauth.mjs'

const RETRIES = 2
export class Remote {
  /** The session handle lives here, in memory only. Nothing returns it. */
  #context = null
  constructor({ egress, login, state }) { this.egress = egress; this.login = login; this.state = state }
  get catalog() { return this.state.read('catalog', []) }
  dropContext() { this.#context = null }

  async #post(url, body, headers, label, retries) {
    let token = await this.login.token()
    for (let again = false; ; again = true) {
      const r = await this.egress.send(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) }, label, retries)
      if (r.status !== 401) return r
      if (again) throw new LoginRequired()
      token = await this.login.token(token)
    }
  }
  /** Tool names and schemas only; the list is the same for everyone. Returns true when it changed. */
  async refreshCatalog() {
    const r = await this.#post(this.egress.resource.href, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, { 'mcp-protocol-version': '2025-06-18' }, { what: '读取工具列表' }, RETRIES)
    const tools = r.body?.result?.tools
    if (!Array.isArray(tools) || JSON.stringify(tools) === JSON.stringify(this.catalog)) return false
    this.state.write('catalog', tools)
    return true
  }
  /** @returns {{ok: boolean, body: object}} the service's own envelope or error */
  async op(name, input, { key = randomUUID(), intentId, org = null, useContext = true } = {}) {
    const body = intentId === undefined ? { input } : { input: {}, intent_id: intentId }
    const r = await this.#post(new URL(`/v1/ops/${encodeURIComponent(name)}`, this.egress.resource).href, body,
      { 'idempotency-key': key, ...(useContext && this.#context ? { 'a2a-context': this.#context } : {}) }, { what: name, org, fields: intentId === undefined ? Object.keys(input) : ['intent_id'] }, RETRIES)
    if (!r.body || typeof r.body !== 'object') throw new Offline()
    return { ok: r.status === 200, body: r.body }
  }
  /** Trades an approved binding for a session handle that both sides derive and neither sends. */
  async redeem(bindingId, verifier) {
    const r = await this.op('redeem_context', { binding_id: bindingId, verifier }, { useContext: false })
    if (r.ok) this.#context = sha256url(`a2a-context:${bindingId}:${verifier}`)
    return r
  }
}
