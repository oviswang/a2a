/** Calls to the service: the tool list, and operations with one idempotency key per call. */
import { createHash, randomUUID } from 'node:crypto'
import { tell } from './lang.mjs'
import { alive, sha256url } from './state.mjs'
import { Offline } from './egress.mjs'
import { LoginChanged, LoginRequired } from './oauth.mjs'

const RETRIES = 2
/** The service did not get to answer, or failed on its own side: the content may or may not have arrived. */
export const failing = (body) => body.retryable || body.code === 'INTERNAL'
const SESSION_HOURS = 24                                              // longer than the service keeps any session
export class Remote {
  /** The session handle lives here, in memory only. Nothing returns it. */
  #context = null
  constructor({ egress, login, state }) { this.egress = egress; this.login = login; this.state = state }
  get catalog() { return this.state.read('catalog', []) }

  /** `loginId` is the sign-in the caller relies on. Windows share the token file, so it is compared with the token about to be used. */
  async #post(url, body, headers, label, retries, loginId) {
    let token = await this.login.token()
    for (let again = false; ; again = true) {
      if (loginId) {
        const now = this.login.tokens
        if (!now) throw new LoginRequired()
        if (now.client_id !== loginId) throw new LoginChanged()
      }
      const r = await this.egress.send(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) }, label, retries)
      if (r.status !== 401) return r
      if (again) throw new LoginRequired()
      token = await this.login.token(token)
    }
  }
  /** Tool names and schemas only; the list is the same for everyone. Returns true when it changed. */
  async refreshCatalog() {
    const r = await this.#post(this.egress.resource.href, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, { 'mcp-protocol-version': '2025-06-18' }, { what: tell('读取工具列表', 'reading the list of tools') }, RETRIES)
    const tools = r.body?.result?.tools
    if (!Array.isArray(tools) || JSON.stringify(tools) === JSON.stringify(this.catalog)) return false
    this.state.write('catalog', tools)
    return true
  }
  /**
   * @param {{id: string, name: string, login: string}} [o.org] the org this content is meant for; the service refuses any other
   * @returns {{ok: boolean, body: object}} the service's own envelope or error
   */
  async op(name, input, { key = randomUUID(), intentId, org = null, useContext = true, retries = RETRIES } = {}) {
    const body = intentId === undefined ? { input } : { input: {}, intent_id: intentId }
    const r = await this.#post(new URL(`/v1/ops/${encodeURIComponent(name)}`, this.egress.resource).href, body,
      { 'idempotency-key': key, ...(org ? { 'a2a-expected-org': org.id } : {}), ...(useContext && this.#context ? { 'a2a-context': this.#context } : {}) },
      { what: name, org: org?.name ?? null, fields: intentId === undefined ? Object.keys(input) : ['intent_id'] }, retries, org?.login)
    if (!r.body || typeof r.body !== 'object') throw new Offline()
    return { ok: r.status === 200, body: r.body }
  }

  /** Asks the service who just signed in and keeps it with the sign-in, together with an org they tied it to. */
  async whoami() {
    const signedIn = this.login.tokens?.client_id, r = await this.op('whoami', {}, { useContext: false })
    if (!r.ok) throw new LoginRequired()
    const { user_id: id, alias, connection } = r.body.data, f = connection?.org_binding === 'fixed' ? connection.fixed_org : null
    const fixed_org = f && { ...f, name: await this.nameOf(f.org_id, f.name) }
    if (this.login.tokens?.client_id !== signedIn) throw new LoginRequired()          // another window signed in meanwhile
    this.login.save({ ...this.login.tokens, person: { id, alias }, fixed_org })
    this.#noteLookup(connection)
  }

  // ── Automatic lookup: agreed to on the trusted page, so the service holds the truth ─────

  get #lookupFile() { return `lookup-${this.login.file}` }
  /** What was last heard for this sign-in, for texts shown without the network. `stop` is a withdrawal the service has not heard of yet. */
  get lookup() { const l = this.state.read(this.#lookupFile); return l && l.login === this.login.tokens?.client_id ? l : null }
  #noteLookup(connection) {
    const login = this.login.tokens?.client_id
    return this.state.update(this.#lookupFile, null, (l) => (l?.login === login && l.stop ? l : { login, agreed: connection?.automatic_lookup?.agreed === true }))
  }
  /** Asked anew before each use, because the person, an owner or the operator (`paused`, for one kind of client) may have switched it off elsewhere. Says nothing about the work. */
  async mayLookUp(org) {
    if (this.lookup?.stop && !(await this.stopLookup()).ok) return { agreed: false, allowed: false }
    const r = await this.op('whoami', {}, { org }), says = r.body.data?.connection
    if (!r.ok && failing(r.body)) throw new Offline()              // that is not a no
    return { agreed: r.ok && this.#noteLookup(says).agreed, allowed: r.ok && says.automatic_lookup?.allowed_by_org === true, paused: r.ok && says.automatic_lookup?.paused === true }
  }
  /** Off here at once, whether or not the service can be told now. `everywhere`: in all connections of the person, kept until the service has heard it. */
  async stopLookup(quiet = false, everywhere = false) {
    const login = this.login.tokens?.client_id, all = everywhere || this.lookup?.everywhere ? { everywhere: true } : {}
    this.state.write(this.#lookupFile, { login, agreed: false, stop: true, ...all })
    this.state.remove('places')                                    // kept only for the question that automatic lookup asks
    if (quiet) return { ok: false }
    const r = await this.op('stop_automatic_lookup', all, { useContext: false })
    if (r.ok) this.state.write(this.#lookupFile, { login, agreed: false })
    return r
  }
  /** Names are not unique. When two of this person's orgs share one, the end of the id tells them apart. */
  async nameOf(id, name) {
    const r = await this.op('list_orgs', {}, { useContext: false }).catch(() => null)
    return r?.body.data?.organizations?.some((o) => o.name === name && o.org_id !== id) ? tell(`${name}（${id.slice(-6)}）`, `${name} (${id.slice(-6)})`) : name
  }

  // ── The session with one org ───────────────────────────────────────────────────────────

  dropContext() { this.#context = null }
  /**
   * Sessions not yet known to be closed, by a digest of their handle. The digest opens nothing: it only
   * lets a later window tell the service to end a session whose own window could not.
   */
  #open(change) { this.state.update('sessions', {}, (all) => { change(all); return Object.keys(all).length ? all : null }) }
  /** Trades an approved binding for a session handle that both sides derive and neither sends. */
  async redeem(bindingId, verifier) {
    const handle = sha256url(`a2a-context:${bindingId}:${verifier}`), client_id = this.login.tokens?.client_id
    // Noted before asking, so an answer that never arrives still leaves something to close.
    this.#open((all) => { all[digest(handle)] = { pid: process.pid, client_id, at: Date.now() } })
    const r = await this.op('redeem_context', { binding_id: bindingId, verifier }, { useContext: false })
    if (r.ok) this.#context = handle
    else this.#open((all) => { delete all[digest(handle)] })
    return r
  }
  /** The handle is gone from here whatever happens. @returns {Promise<boolean>} whether the service ended it too */
  async close(org) {
    const handle = this.#context
    if (!handle) return true
    const told = await this.op('close_context', {}, { org }).then((r) => r.ok || r.body.code === 'ORG_NOT_SELECTED', () => false)
    this.#context = null
    if (!told) { this.#open((all) => { if (all[digest(handle)]) all[digest(handle)].pid = 0 }); return false }
    this.#open((all) => { delete all[digest(handle)] })
    return true
  }
  /** Ends sessions of this sign-in whose window is gone. Called before anything else is sent, so one failure ends the attempt until the next call. */
  async closeLeft() {
    const all = this.state.read('sessions'), client = this.login.tokens?.client_id
    if (!all || !client) return
    for (const [id, s] of Object.entries(all)) {
      if (s.pid && alive(s.pid) && s.at > Date.now() - SESSION_HOURS * 3_600_000) continue
      // Signing in again already revoked the older sign-in together with its sessions.
      const done = s.client_id !== client || await this.op('end_left_context', { handle_digest: id }, { useContext: false, retries: 0 }).then((r) => r.ok, () => false)
      if (done || s.at < Date.now() - SESSION_HOURS * 3_600_000) this.#open((now) => { delete now[id] })
      if (!done) return
    }
  }
}
const digest = (handle) => createHash('sha256').update(handle).digest('hex')
