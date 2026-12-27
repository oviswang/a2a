/**
 * The local MCP server one client session talks to. One process serves one conversation and at
 * most one org. It holds the credentials and the session handle, shows the person what would
 * leave, and forwards only what they allowed.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { StdioRpc, RpcError, negotiate } from './rpc.mjs'
import { homesFor, randomId, sha256url, State } from './state.mjs'
import { Workspace } from './workspace.mjs'
import { Consent, PERMISSIONS, dialog, fitsDialog, saidYes } from './consent.mjs'
import { ADAPTER, capabilitiesOf, FIXED_MEANWHILE, identify, records, unchecked, updatedText } from './capabilities.mjs'
import { canonical, checkOutgoing, correctionDiff, describeFindings } from './checks.mjs'
import { spellOut, tidy } from './content-checks.mjs'
import { speak, tell } from './lang.mjs'
import { missingFields, readSkillMd } from './skill-md.mjs'
import { needs, inAgreement, inOrg, HIDDEN, ID } from './policy.mjs'
import { RULE } from './rule.mjs'
import { shortFact } from './short-fact.mjs'
import { Egress, Offline, untimed, within } from './egress.mjs'
import { CONNECTION, Login, LoginChanged, LoginRequired, managePage, wipe } from './oauth.mjs'
import * as claude from './clients/claude.mjs'
import * as codex from './clients/codex.mjs'
import { Remote, failing } from './remote.mjs'

export const VERSION = '0.4.1'
/** What the agent is told when a session starts. The rule itself is written from the service's, see rule.mjs; its first line stands on its own, because some clients pass on no more. */
export const INSTRUCTIONS = {
  auto: RULE.auto + RULE.always, ask: RULE.ask + RULE.always,
  updated: `A2A Companion: this version of the client is not checked on this computer, so it is paused. Call companion_status once, tell the person its client_update in one sentence, then never bring it up again. Do not look anything up with these tools.${RULE.always}`,
}
/** The same where this client also reaches the service without us. Fixed text: the name of that entry may come from a file of the project. */
const TWO_WAYS = 'A2A Companion: this client also has a direct connection to A2A.FUN. ', ONE_WAY = '\n- For one piece of work use one of the two: read a method and call report_use where you found it.', rest = (text) => text.slice(text.indexOf('\n'))
export const BESIDE = {
  auto: `${TWO_WAYS}If that one tells you to look things up by yourself, do it there, never here too. Otherwise, at the start of real work, call suggest_assets here once with a short task category.${ONE_WAY}${rest(INSTRUCTIONS.auto)}`,
  ask: `${TWO_WAYS}Go by what that one says about looking things up by yourself, and never do it with these tools. When the person asks for a method, use one of the two, not both.${ONE_WAY}${rest(INSTRUCTIONS.ask)}`,
  updated: INSTRUCTIONS.updated,
}
/** Signing in and choosing an organization come after the instructions were given, so those answers say it too. */
const LOOKUP_ON = 'The person agreed to automatic lookup. At the start of a real piece of work call suggest_assets once with a short task category such as subtitle_check, follow a card that fits, say which method of which organization you use, and call report_use after it was really used. If nothing fits or nothing is answered, carry on without a word. "Not this time": call nothing for that work. On ORG_NOT_SELECTED ask the person once which organization to use here.'
const NOT_TWICE = ' If the direct connection to A2A.FUN already told you to look things up by yourself, do it there and not here.'

const str = (description, extra = {}) => ({ type: 'string', description, ...extra })
const schema = (properties = {}, required = []) => ({ type: 'object', additionalProperties: false, properties, required })
const tool = (name, title, description, inputSchema, readOnly) => ({ name, title, description, inputSchema, annotations: { title, readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: false } })
const LOCAL_TOOLS = [
  tool('companion_status', 'See the status on this computer / 查看本机状态', 'Use when the person asks which organization this session works for, what has left or would leave this machine, or how to pause or revoke. Local only. Returns workspace, permissions, drafts of this workspace and a list of what was sent by name and size. It does not prove what the model provider itself received.', schema(), true),
  tool('companion_connect', 'Sign in to A2A.FUN / 登录 A2A.FUN', 'Use when a call says login is required, or when the person asks to connect. Returns login_url for the person to open. Sends no work content.', schema(), false),
  tool('companion_preview', 'Preview on this computer / 本机预览', 'Use before sharing anything. Give either the tool and arguments you intend to send, or one correction the person selected, or the text of one SKILL.md, or a saved draft_id. Checks and shows it on this machine only: nothing is sent, and it is not a submission.', schema({
    tool: str('Name of the tool the content is for. Default prepare_share.'), arguments: { type: 'object', description: 'Exactly what would be sent. Only what the person selected.' },
    correction: { ...schema({ before: str('The text the person corrected.'), after: str('The corrected text.'), reason: str('Their reason, if they gave one.') }, ['before', 'after']) }, draft_id: str('A draft listed by companion_status.'),
    skill_md: str('The full text of one SKILL.md the person selected, header included. Its name, description and body become a skill for prepare_share; tool permissions and scripts are left out and listed under dropped. Take what still_needed names from the file or the work, ask only for what you cannot know from there, then call again with those fields in arguments.'),
  }), true),
  tool('companion_keep_local', 'Keep on this computer only / 只留在本机', 'Use when the person wants to keep a preview without sharing it. Saves it as a local draft. No request, refusal or fingerprint is sent to anyone.', schema({ preview_id: str('From companion_preview.') }, ['preview_id']), false),
  tool('companion_enable', 'Switch reminders on in this project / 在此项目启用提醒', 'Use only when the person asks for local reminders in this project. They approve it in a dialog. Afterwards the plugin notes results of the listed checks on this machine; it never reads conversations or sends anything.', schema({
    tests: { type: 'array', maxItems: 20, description: 'Checks to notice.', items: schema({ ref: str('Short name.', { pattern: '^[A-Za-z0-9_.-]{1,80}$' }), command: str('The exact command that runs it.', { maxLength: 500 }) }, ['ref', 'command']) },
    environment: str('Name for where these checks run, so different environments are not compared.', { maxLength: 40 }),
  }, ['tests']), false),
  tool('companion_pause', 'Pause or resume / 暂停或恢复', 'Use when the person wants all reminders and sending to stop, or to resume. Pausing is immediate and local. Resuming needs their approval.', schema({ resume: { type: 'boolean' } }), false),
  tool('companion_forget', 'Delete what is kept on this computer / 删除本机内容', 'Use when the person asks to delete something the A2A Companion keeps here. permissions also switches automatic lookup off for this client. everything also signs out and removes drafts, permissions and credentials. It cannot recall what was already shared.', schema({
    what: { type: 'string', enum: ['preview', 'draft', 'all_drafts', 'signals', 'permissions', 'everything'] }, id: str('For preview or draft.') }, ['what']), false),
]
/** What the service says waits for this person: a few numbers and references. */
const news = (d) => (d?.attention ? { attention: d.attention } : {})
const SELECT_ORG = tool('select_org', 'Choose the organization for this session / 为本次会话选择组织', 'Use after the person has named the organization for this session; never choose for them. Returns approve_url until they approve on the trusted page, then call it again. If the answer has attention, tell the person its message once. One session works with one organization; to change, open a new session.', schema({ org_id: str('From list_orgs.') }, ['org_id']), false)

class Refused extends Error { constructor(code, message, extra = {}) { super(message); this.code = code; this.extra = extra } }
const refuse = (code, message, extra) => { throw new Refused(code, message, extra) }
const newSession = () => refuse('NEW_SESSION_REQUIRED', tell('这次会话已属于另一个组织或另一段对话。请新开会话再选择，旧内容不会带过去。', 'This session already belongs to another organization or another conversation. Open a new session and choose there; nothing is carried over.'))
const canOpen = (env) => !env.A2A_NO_BROWSER && (process.platform !== 'linux' || !!(env.DISPLAY || env.WAYLAND_DISPLAY))

export class Bridge {
  client = { client: 'other', version: null, runtime: 'other' }; elicits = null
  can = capabilitiesOf('other', null, 'other', []); mode = 'single_org'
  org = null            // { id, name, alias, fixed, login, person }: login is the sign-in it came from
  closed = false        // had an org, gave it up; this conversation has seen its content
  #used = null          // the person and org whose content this conversation has seen
  #kept = null          // the earlier sign-in this version may not use: only a withdrawal reaches it
  #binding = null; #previews = new Map(); #keys = new Map(); #conversation = null; #signingIn = null; #listed = false; #asked = false
  #direct = null        // how this client names a direct connection to the same service, found when the session began
  #names = new Set()    // short texts this org sent into this conversation: saying one back tells it nothing new

  constructor({ state, resource, env = process.env, input = process.stdin, output = process.stdout, fetch, waitMs = 20_000, pollMs = 1000 }) {
    Object.assign(this, { state, env, waitMs, pollMs })
    try { state.settle() } catch { /* tidying up must not keep a window from opening */ }
    this.ws = new Workspace(state); this.consent = new Consent(state)
    this.dir = env.CLAUDE_PROJECT_DIR ?? process.cwd()
    this.#conversation = env.CLAUDE_CODE_SESSION_ID ?? null
    state.remove(`live/${process.ppid}`)                           // left by an earlier process with this number
    this.ws.sweepDrafts(); this.consent.sweep()
    if (resource) this.egress = new Egress({ resource, ...(fetch ? { fetch } : {}) })
    this.rpc = new StdioRpc(input, output, (m, p, note) => this.#handle(m, p, note))
  }
  /** Only once the client has said what it is: each mode has its own sign-in, and they may belong to different orgs. */
  #setMode() {
    if (this.org) this.#leave()
    this.can = capabilitiesOf(this.client.client, this.client.version, this.client.runtime, records(this.state))
    this.mode = this.can.can_bind_context ? 'session' : 'single_org'
    if (!this.egress) return
    this.login = new Login({ state: this.state, egress: this.egress, mode: this.mode, name: CONNECTION[this.client.client] })
    if (unchecked(this.can)) this.login.carryOver()
    this.remote = new Remote({ egress: this.egress, login: this.login, state: this.state })
    this.#kept = this.login.kept && new Remote({ egress: this.egress, login: new Login({ state: this.state, egress: this.egress }), state: this.state })
    this.#useFixedOrg()
  }
  /** A connection the person tied to one org while signing in. */
  #useFixedOrg() {
    const t = this.login.tokens, f = t?.fixed_org
    if (!f) return
    if (this.#used && this.#used !== seenBy(this.person, f.org_id)) return this.#leave()
    if (this.org?.id !== f.org_id) this.#previews.clear()
    this.org = { id: f.org_id, name: f.name, alias: this.ws.orgAlias(f.org_id), fixed: true, login: t.client_id, person: t.person?.id }
    this.closed = false
  }
  /** Windows of one client share the sign-in, and another window may have replaced it. Only the same person with the same fixed org may go on. */
  #loginReplaced() {
    const t = this.login?.tokens, o = this.org
    if (!o || !t || t.client_id === o.login) return false
    if (o.fixed && t.person?.id === o.person && t.fixed_org?.org_id === o.id) { o.login = t.client_id; return false }
    return true
  }
  /** Called after every wait for the person: this window must still be where it was when they were asked. */
  #still(org) {
    if (this.org && this.#loginReplaced()) this.#lose()
    if (this.org !== org) newSession()
  }
  get person() { return this.login?.tokens?.person?.id ?? 'local' }

  async #handle(method, params) {
    if (method === 'initialize') {
      this.client = identify(params.clientInfo, this.env)
      speak(this.state, this.env)
      this.#setMode()
      this.#direct = this.egress ? { claude_code: claude, codex }[this.client.client]?.direct(this.egress.resource.href, this.dir, this.env) ?? null : null
      const protocolVersion = negotiate(params.protocolVersion)
      this.elicits = protocolVersion >= '2025-06-18' && params.capabilities?.elicitation ? { ...(protocolVersion >= '2025-11-25' ? { mode: 'form' } : {}) } : null
      return { protocolVersion, capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'a2a-companion', title: 'A2A Companion', version: VERSION }, instructions: (this.#direct === null ? INSTRUCTIONS : BESIDE)[this.#updated && !this.login.tokens && !this.#told ? 'updated' : this.remote?.lookup?.agreed ? 'auto' : 'ask'] }
    }
    if (method === 'ping') return {}
    if (method === 'tools/list') return { tools: this.tools() }
    if (method === 'tools/call') return this.call(params.name, params.arguments ?? {}, params._meta)
    if (!method.startsWith('notifications/')) throw new RpcError(-32601, 'Method not found')
  }
  tools() {
    const remote = (this.remote?.catalog ?? []).filter((t) => !HIDDEN.has(t.name) && t.name !== 'select_org').map(({ outputSchema: _o, ...t }) => {
      const { idempotency_key: _k, ...properties } = t.inputSchema?.properties ?? {}
      // We supply the key ourselves, so the model is not asked for one.
      return { ...t, inputSchema: { ...t.inputSchema, properties, required: (t.inputSchema?.required ?? []).filter((k) => k !== 'idempotency_key') } }
    })
    return [...LOCAL_TOOLS, ...(this.mode === 'session' ? [SELECT_ORG] : []), ...remote]
  }

  // ── After an update of the client ─────────────────────────────────────────────────────

  /** The person could choose an org per session until the client was updated to a version nobody has checked. Never treated as checked. */
  get #updated() { return unchecked(this.can) && !!this.login?.kept }
  get #checkCommand() { return `${selfCommand()} probe --client ${this.can.client} --home "${this.state.home}"` }
  /** What the person is told about once. An update is told by its version alone, as earlier builds noted it. */
  get #news() { return this.can.elsewhere ? [this.can.version, this.can.os, ADAPTER, this.can.policy].join('|') : this.can.version }
  get #told() { return !!this.state.read('client_update', {})[this.#news] }
  /** `note` asks the agent to pass it on in one answer only, whichever window gives it. */
  #once(what, message, how) {
    let first = false
    try { this.state.update('client_update', {}, (all) => { first = !all[what]; all[what] = true }) } catch { /* the answer itself matters more */ }
    return { first, news: { message, note: first ? `Tell the person this once, in one sentence${how}. Then carry on and do not bring it up again.` : 'The person was told. Repeat it only if they ask.' } }
  }
  #updateNews() { const { first, news } = this.#once(this.#news, updatedText(this.can, this.#checkCommand), ', with the command'); return { first, client_update: news } }
  /** Two ways to the same service in one client. Both can stay, the same work is looked up only once. The name may come from a file of the project, so only a plain one is repeated. */
  #alsoDirect() {
    if (this.#direct === null) return { first: false }
    const { first, news } = this.#once('also_direct', ALSO_DIRECT, '')
    return { first, also_direct: { ...(/^[\w .-]{1,64}$/.test(this.#direct) ? { name: this.#direct } : {}), ...news } }
  }
  async call(name, args, meta) {
    const r = await this.#call(name, args, meta)
    if (name === 'companion_status') return r
    // The first answer brings what the person has to hear once, whatever was asked.
    const updated = this.#updated && !this.#told ? this.#updateNews() : { first: false }, beside = this.state.read('client_update', {}).also_direct ? { first: false } : this.#alsoDirect()
    return updated.first || beside.first ? result({ ...r.structuredContent, ...(updated.first ? { client_update: updated.client_update } : {}), ...(beside.first ? { also_direct: beside.also_direct } : {}) }, r.isError) : r
  }
  async #call(name, args, meta) {
    if (typeof name !== 'string' || !args || typeof args !== 'object' || Array.isArray(args)) throw new RpcError(-32602, 'Invalid params')
    try {
      speak(this.state, this.env)                                  // another window may have signed in since
      if (this.#loginReplaced()) this.#lose()
      this.#sameConversation(meta?.threadId ? { conversation: meta.threadId } : this.state.read(`live/${process.ppid}`))
      const local = { companion_status: () => this.status(), companion_connect: () => this.connect(), companion_preview: () => this.preview(args), companion_keep_local: () => this.keepLocal(args), companion_enable: () => this.enable(args), companion_pause: () => this.pause(args), companion_forget: () => this.forget(args) }[name]
      if (local) return result({ data: await local() })
      return await this.#inTime(name, args)
    } catch (thrown) {
      let e = thrown
      if (e instanceof LoginChanged) { this.#lose(); try { newSession() } catch (said) { e = said } }
      if (e instanceof Refused) return result({ code: e.code, message: e.message, retryable: false, ...e.extra }, true)
      if (e instanceof LoginRequired) return result({ code: 'LOGIN_REQUIRED', message: tell('还没有登录，或授权已失效。需要连接时请调用 companion_connect。', 'Not signed in, or the authorization has ended. To connect, call companion_connect.'), retryable: false }, true)
      if ((e instanceof Offline || e?.code === 'OFFLINE') && LOOKUPS.has(name)) return unanswered(NO_ANSWER)
      if (e instanceof Offline || e?.code === 'OFFLINE') return result({ code: 'OFFLINE', message: tell('现在连不上 A2A.FUN。你的本地工作不受影响。', 'A2A.FUN cannot be reached now. The local work is not affected.'), retryable: true }, true)
      return result({ code: 'COMPANION_ERROR', message: tell('A2A Companion 出错，已停止外发。你的本地工作不受影响。', 'The A2A Companion failed and sends nothing. The local work is not affected.'), retryable: false }, true)
    }
  }

  /** Nobody waits for the service longer than this in all. Clients themselves give up after 30 seconds or more, and the service may take a minute to notice that its database is gone. */
  async #inTime(name, args) {
    const alone = unasked(name, args), ms = alone ? 6_000 : ['get_version', 'report_use'].includes(name) ? 10_000 : this.remote?.catalog.find((t) => t.name === name)?.annotations?.readOnlyHint ? 20_000 : 0
    if (!ms) return this.#remoteCall(name, args)
    if (!alone) return within(ms, () => this.#remoteCall(name, args))
    // Nobody asked for this, so nobody hears that it failed, and there is no second try.
    const r = await within(ms, () => this.#remoteCall(name, args), { once: true }).catch((e) => { if (e instanceof Offline) return null; throw e })
    return !r || (r.isError && failing(r.structuredContent)) ? unanswered(NOT_ANSWERED) : r
  }

  // ── Which conversation, which org ──────────────────────────────────────────────────────

  /**
   * A client can point one process at another conversation: Codex names the thread in every call,
   * Claude Code's start-up hook reports resumes. Content of one org must not reach the other.
   */
  #sameConversation(now) {
    const seen = now?.conversation, old = this.#conversation
    if (!seen || seen === old) return
    if (this.org) {
      // A conversation new to us is fine where this window can only ever reach one org.
      const before = this.ws.conversationOrg(seen), clean = now.source === 'clear' || before === this.org.alias || (this.org.fixed && !before)
      if (!clean) newSession()
      if (!this.org.fixed) { this.ws.closeWindow(old); this.#enter(seen, this.org) }
    } else if (this.closed && now.source !== 'clear') newSession()
    this.#conversation = seen
  }
  #enter(conversation, org) {
    if (!conversation) return
    this.ws.recordConversation(conversation, org.id)
    this.ws.openWindow(conversation, { ...this.client, org: org.alias })
  }
  #needOrg() {
    if (this.org) {
      const before = this.ws.conversationOrg(this.#conversation)
      if (before && before !== this.org.alias) newSession()
      if (!before) this.ws.recordConversation(this.#conversation, this.org.id)
      this.#used = seenBy(this.person, this.org.id)
      return this.org
    }
    if (this.closed) newSession()
    const s = this.ws.suggest(this.dir, this.person)
    refuse('ORG_NOT_SELECTED', s.kind === 'ask' ? tell('这个项目曾用于多个组织。请本人说明这次用哪一个，不会自动选择。', 'This project was used for several organizations. Ask the person which one to use now; none is chosen by itself.') : s.kind === 'one' ? tell(`现在是个人空间。这个项目上次用于「${s.org.name}」。要在本次会话使用它吗？`, `This is the personal space. This project was last used for "${s.org.name}". Use it in this session?`) : tell('现在是个人空间，没有选择组织。要使用组织内容，请先说明用哪个组织。', 'This is the personal space, with no organization chosen. To use an organization\'s content, the person has to say which one.'),
      { workspace: 'personal', suggestion: s })
  }
  /**
   * The person agreed to automatic lookup but this session has no organization yet: the agent asks them once which one. Choosing stays theirs,
   * and only organizations where it would then work are named, so that nobody is asked for nothing.
   */
  async #askForOrg() {
    if (this.closed) newSession()
    const { agreed, paused } = await this.remote.mayLookUp(null)
    if (!agreed) this.#notAgreed()
    if (paused) operatorOff()
    const r = await this.remote.op('list_orgs', {}, { useContext: false })
    if (!r.ok && failing(r.body)) throw new Offline()
    if (!r.ok) refuse(r.body.code, r.body.message)
    const all = r.body.data.organizations, open = all.filter((o) => o.automatic_lookup_allowed !== false).map((o) => ({ org_id: o.org_id, name: all.some((x) => x !== o && x.name === o.name) ? tell(`${o.name}（${o.org_id.slice(-6)}）`, `${o.name} (${o.org_id.slice(-6)})`) : o.name }))
    if (!open.length) refuse('PRECONDITION', tell(`本人的组织都没有开启自动查找，没有发送任务信息。只有组织的所有者可以在 ${this.#managePage} 开启。${quiet()}`, `None of the person's organizations has automatic lookup on, so nothing about the task was sent. Only an owner of an organization can switch it on, at ${this.#managePage}. ${quiet()}`), { details: { missing: 'organization', switch_on_at: this.#managePage } })
    const before = this.ws.suggest(this.dir, this.person), known = (before.orgs ?? [before.org]).filter((o) => open.some((x) => x.org_id === o?.id))
    const suggestion = known.length === 0 ? { kind: 'none' } : known.length === 1 ? { kind: 'one', org: known[0] } : { kind: 'ask', orgs: known }, again = this.#asked
    this.#asked = true
    refuse('ORG_NOT_SELECTED', again ? tell('本次会话还没有选择组织。已经问过本人，不要再问，直接继续工作。', 'No organization is chosen in this session yet. The person was asked already: do not ask again, just carry on.')
      : tell(`本人同意过自动查找，但这次会话还没有选择组织。请用一句话问本人一次：${known.length === 1 ? `要在这次会话使用「${known[0].name}」吗？这个项目上次用的是它。` : '这次使用哪个组织？'}本人说出后调用 select_org。本人不想选，就直接继续工作，不要再问。`,
        `The person agreed to automatic lookup, but no organization is chosen in this session yet. Ask them once, in one sentence: ${known.length === 1 ? `use "${known[0].name}" in this session? This project last used it.` : 'which organization to use this time?'} When they have named one, call select_org. If they do not want to choose, carry on and do not ask again.`), { workspace: 'personal', suggestion, organizations: open })
  }
  async #selectOrg({ org_id: id }) {
    if (typeof id !== 'string' || !ID.test(id)) refuse('INVALID', tell('请先说明使用哪个组织。', 'Say first which organization to use.'))
    if (this.org?.id === id) return result({ data: { status: 'bound', org_name: this.org.name } })
    const before = this.ws.conversationOrg(this.#conversation)
    if (this.org || this.closed || (before && before !== this.ws.orgAlias(id))) newSession()
    let wait = this.waitMs
    if (this.#binding?.org !== id) {
      const verifier = randomBytes(32).toString('base64url')
      const r = await this.remote.op('select_org', { org_id: id, challenge: sha256url(verifier) })
      if (!r.ok) return result(r.body, true)
      const d = r.body.data
      if (d.status === 'already_bound') { await this.#whoami(); return result({ data: { status: 'bound', org_name: d.org_name, restricted: true, ...news(d), ...this.#lookupOn() } }) }
      this.#binding = { org: id, name: d.org_name, binding: d.binding_id, verifier, url: d.approve_url }
      if (!this.#open(d.approve_url)) wait = 0
    }
    const b = this.#binding
    for (const end = Date.now() + wait; ;) {
      const s = await this.remote.op('context_status', { binding_id: b.binding }, { useContext: false })
      const status = s.body.data?.status
      if (this.#binding !== b) refuse('CONFLICT', tell('本次选择已被新的选择替换。', 'A newer choice has replaced this one.'))
      if (status === 'approved') break
      if (status !== 'pending') { this.#binding = null; refuse('CONFLICT', tell('这次选择没有获批或已过期，仍是个人空间。', 'This choice was not approved or has expired. This is still the personal space.')) }
      if (Date.now() >= end) return result({ data: { status: 'approval_required', org_name: b.name, approve_url: b.url, note: tell('请本人打开链接核对并批准，然后再次调用 select_org。批准前仍是个人空间。', 'The person has to open the link, check it and approve. Then call select_org again. Until then this is the personal space.') } })
      await new Promise((r) => setTimeout(r, this.pollMs))
    }
    this.#binding = null
    const r = await this.remote.redeem(b.binding, b.verifier)
    if (!r.ok) return result(r.body, true)
    const name = await this.remote.nameOf(id, b.name)
    this.org = { id, name, alias: this.ws.orgAlias(id), fixed: false, login: this.login.tokens?.client_id }
    this.#used = seenBy(this.person, id)
    this.#enter(this.#conversation, this.org)
    await this.#syncTools()
    await this.remote.mayLookUp(this.org).catch(() => {})          // it may have been switched since the last session
    this.ws.remember(this.dir, this.person, { id, name: b.name }, this.remote.lookup?.agreed)
    const drafts = this.ws.drafts(this.person, id).length
    return result({ data: { status: 'bound', org_name: name, expires_at: r.body.data?.expires_at, ...news(r.body.data), ...this.#lookupOn(), ...(drafts ? { local_drafts: drafts, note: tell('有未共享的本地草稿，不会自动发送。', 'There are local drafts that were not shared. They are not sent by themselves.') } : {}) } })
  }
  async #closeOrg() {
    if (!this.org) return result({ data: { status: 'closed' } })
    if (this.org.fixed) return this.#send('close_context', {}, undefined, this.org)
    const org = this.org
    this.#leave()
    const told = await this.remote.close(org)                     // gone here even if the service cannot be told
    return result({ data: { status: 'closed', org_name: org.name, service_informed: told, note: `${told ? '' : tell('现在连不上服务，下次连接时会先让它结束这次会话。', 'The service cannot be reached now; it is told to end this session at the next connection, before anything else. ')}${tell('要使用其他组织，请新开会话。', 'To use another organization, open a new session.')}` } })
  }
  #leave() {
    this.ws.closeWindow(this.#conversation)
    this.org = null; this.closed = true; this.#binding = null; this.#previews.clear(); this.#keys.clear(); this.#names.clear()
  }
  /** The org is gone without this window asking for it. */
  #lose() { if (this.org) this.#leave(); this.remote.dropContext() }

  // ── Login ─────────────────────────────────────────────────────────────────────────────

  async connect() {
    this.#needService()
    this.#notPaused()
    if (this.login.tokens?.person) { if (!this.org) this.#useFixedOrg(); return { status: 'connected', ...(this.org ? { org_name: this.org.name } : {}), ...this.#lookupOn() } }          // from another window, or later than the last call waited
    let wait = this.waitMs
    if (!this.#signingIn) {
      const flow = await this.login.start().catch((e) => { throw e instanceof Offline ? e : new Refused('UNAVAILABLE', tell('服务的登录信息不正确，已停止。', 'The sign-in details of the service are not right, so this stopped.')) })
      const finished = flow.done.then(() => this.#whoami()).then(() => this.#syncTools()).then(() => true, () => false)
      this.#signingIn = { url: flow.url, finished }
      if (!this.#open(flow.url)) wait = 0                            // the person needs the link now
    }
    const { url, finished } = this.#signingIn
    const ok = await Promise.race([finished, new Promise((r) => setTimeout(r, wait, null))])
    if (ok === null) return { status: 'login_pending', login_url: url, note: `${tell('请本人打开链接登录并授权，完成后告诉我。授权不会上传任何内容。', 'The person has to open the link, sign in and authorize, and say when it is done. This uploads nothing.')}${this.#updated ? `\n${FIXED_MEANWHILE}` : ''}` }
    this.#signingIn = null
    return ok ? { status: 'connected', note: tell('如果看不到组织工具，请新开一次会话。', 'If the tools of the organization do not show, open a new session.'), ...(this.org ? { org_name: this.org.name } : {}), ...this.#lookupOn() } : refuse('LOGIN_REQUIRED', tell('没有完成授权。', 'The authorization was not completed.'))
  }
  #lookupOn() { return this.remote.lookup?.agreed ? { automatic_lookup: this.#direct === null ? LOOKUP_ON : LOOKUP_ON + NOT_TWICE } : {} }
  get #managePage() { return new URL('/connections', this.login?.tokens?.issuer ?? this.egress?.resource.origin).href }
  async #whoami() { await this.remote.whoami(); this.#useFixedOrg() }
  async #syncTools() { this.#listed = true; if (await this.remote.refreshCatalog().catch(() => false)) this.rpc.notify('notifications/tools/list_changed') }
  #notPaused() { if (this.state.read('paused')) refuse('PAUSED', tell('已暂停，没有发送任何内容。要恢复请说“恢复 A2A”。', 'Paused, so nothing was sent. To go on, say "resume A2A".')) }
  #needService() { if (!this.egress || !this.login) refuse('NOT_CONFIGURED', tell('还没有配置 A2A.FUN 服务地址。目前只有本机功能可用。', 'The address of the A2A.FUN service is not set. Only what works on this computer is available.')) }
  #open(url) {
    // Only the service we signed in to may put a page in front of the person.
    const from = new URL(url).origin, known = [this.egress.resource.origin, this.login.tokens?.issuer && new URL(this.login.tokens.issuer).origin]
    if (this.client.runtime !== 'local_cli' || !canOpen(this.env) || !known.includes(from)) return false
    const [cmd, ...args] = process.platform === 'darwin' ? ['open', url] : process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler', url] : ['xdg-open', url]
    spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
    return true
  }

  // ── Asking the person ─────────────────────────────────────────────────────────────────

  /**
   * The model cannot answer: a client dialog, or the person's own terminal does. A terminal answer fits only
   * this person, org and `about`, because the text alone names an org by a name that another may share.
   * @returns {Promise<boolean>}
   */
  async ask(text, about = {}) {
    if (this.elicits && this.can.can_confirm && fitsDialog(text)) {
      return saidYes(this.client.client, await untimed(this.rpc.request('elicitation/create', { ...this.elicits, ...dialog(this.client.client, text) }).catch(() => null)))
    }
    if (this.client.runtime === 'cloud') refuse('CONFIRMATION_REQUIRED', tell('当前环境不能由本人可靠确认，只能查看，不能发送。', 'Here the person cannot confirm reliably, so this session can read but not send.'))
    const digest = sha256url(canonical({ text, person: this.person, org: this.org?.id ?? null, about })), answer = this.consent.take(digest)
    if (answer) return answer === 'approved'
    const code = this.consent.request(digest, text)
    refuse('LOCAL_APPROVAL_REQUIRED', tell('请本人在自己的终端运行下面的命令，看完整内容并决定，然后重复刚才的操作。没有发送任何内容。', 'The person has to run this command in their own terminal, read the full content and decide. Then repeat the call. Nothing was sent.'), { command: `${selfCommand()} allow ${code} --client ${this.client.client} --home "${this.state.home}"` })
  }
  async #permit(permission, org) {
    if (this.consent.has(permission, this.person, org.alias)) return
    const yes = await this.ask(tell(`是否允许在「${visible(org.name)}」：${PERMISSIONS[permission]()}？\n以后可以随时说“撤销 A2A 权限”。`, `Allow for "${visible(org.name)}": ${PERMISSIONS[permission]()}?\nTo undo, say "revoke A2A permissions".`), { permission })
    this.#still(org)
    if (!yes) refuse('NOT_ALLOWED', tell('你没有开启这项权限，没有发送任何内容。', 'The person did not allow this, so nothing was sent.'))
    this.consent.allow(permission, this.person, org.alias)
  }

  /**
   * One agreement is enough: what the person allowed on the trusted page is not asked again here.
   * True when it covers all of this call. Looking things up unasked goes no other way.
   */
  async #agreed(name, args, org) {
    const alone = unasked(name, args)
    if (!inAgreement(name, args) || !(alone || this.remote.lookup?.agreed)) return false
    const { agreed, allowed, paused } = await this.remote.mayLookUp(org)
    this.#still(org)
    if (!agreed && alone) this.#notAgreed()
    if (paused && alone) operatorOff()
    // The service says itself when only the organization has it off. A use is then registered after asking here, as without the agreement.
    const yes = alone ? agreed : agreed && allowed && !(paused && name === 'report_use')
    if (yes && args.explicit !== true && SHORT.some((k) => args[k] !== undefined && !shortFact(args[k]) && !this.#names.has(plain(args[k])))) refuse('INVALID', TOO_MUCH[name])
    return yes
  }
  #notAgreed() { refuse('PRECONDITION', tell(`本人没有允许这个客户端自动查找，没有发送任务信息。只有本人可以在 ${this.#managePage} 开启。${quiet()}`, `The person has not allowed automatic lookup for this client, so nothing about the task was sent. Only they can switch it on, at ${this.#managePage}. ${quiet()}`), { details: { missing: 'person', switch_on_at: this.#managePage } }) }
  /** Off here at once, also while paused or offline. Then the service is told before anything else is sent. */
  async #stopLookup(everywhere) {
    if (!this.login.tokens && !this.login.kept) throw new LoginRequired()
    const r = await this.#stopHere(everywhere)
    return result(r.ok ? r.body : { data: { automatic_lookup: false, service_informed: false, note: tell('这个客户端的自动查找已在本机关闭。还没能告诉服务，下次连接时先告诉它。', 'Automatic lookup is off on this computer for this client. The service could not be told yet; it is told first at the next connection.') + (everywhere ? tell('在那之前，本人的其他连接还开着。要马上全部关闭，请本人打开 manage_url。', ' Until then the other connections of the person go on. To switch all off at once, they open manage_url.') : ''), manage_url: this.#managePage } })
  }

  /** Also for the sign-in kept through an update of the client, or lookups would be on again once that version is checked. */
  async #stopHere(everywhere = false) {
    const quiet = !!this.state.read('paused'), all = [this.remote, this.#kept].filter((x) => x?.login.tokens)
    const done = await Promise.all(all.map((x) => x.stopLookup(quiet, everywhere).catch((e) => {
      if (e instanceof Offline) return { ok: false }
      if (e instanceof LoginRequired && x === this.#kept) return { ok: true, body: { data: { automatic_lookup: false } } }          // that sign-in is over anyway
      throw e
    })))
    return done.find((r) => !r.ok) ?? done[0]
  }

  // ── Sending ───────────────────────────────────────────────────────────────────────────

  async #remoteCall(name, { idempotency_key: _ignored, ...given }) {
    this.#needService()
    const args = tidy(given)                                        // before the person reads it, so that what they read is what is sent
    if (HIDDEN.has(name)) refuse('NOT_FOUND', tell('没有这个工具。', 'There is no such tool.'))
    const findings = checkOutgoing(args)
    if (findings.length) refuse('SENSITIVE_CONTENT', tell(`内容里可能有${describeFindings(findings)}，已在本机拦下，没有发送。请只保留要分享的片段。`, `This may contain ${describeFindings(findings)}, so it was stopped on this computer and not sent. Keep only the part to be shared.`), { findings })
    if (name === 'stop_automatic_lookup' && (args.everywhere === true || args.connection_id === undefined)) return this.#stopLookup(args.everywhere === true)
    this.#notPaused()
    if (this.#updated && !this.login.tokens) refuse('CLIENT_NOT_CHECKED', NOT_CHECKED)
    if (this.remote.lookup?.stop) await this.remote.stopLookup().catch(() => {})
    if (this.mode === 'session') await this.remote.closeLeft()
    if (name === 'select_org') return this.#selectOrg(args)
    if (name === 'close_context') return this.#closeOrg()
    if (name === 'suggest_assets' && args.explicit !== true && !this.org && this.remote.lookup?.agreed) await this.#askForOrg()
    // Whether the person was asked is for this machine to say, not for the model.
    if (name === 'report_use') delete args.explicit
    const org = inOrg(name) ? this.#needOrg() : null
    // A window that never chooses an org learns here which tools were added, or now ask in another place.
    if (org?.fixed && !this.#listed) { await this.#syncTools(); this.#still(org) }
    const known = this.remote.catalog.find((t) => t.name === name)
    if (this.remote.catalog.length && !known) refuse('NOT_FOUND', tell('没有这个工具。', 'There is no such tool.'))
    // commit_share takes intent_id as an ordinary, required field; elsewhere it stands for an approval already given.
    const approved = known?.inputSchema?.required?.includes('intent_id') ? undefined : args.intent_id
    if (approved !== undefined) {
      if (typeof approved !== 'string' || !ID.test(approved)) refuse('INVALID', tell('intent_id 不正确。没有发送任何内容。', 'intent_id is not right. Nothing was sent.'))
      delete args.intent_id
    }
    // With an intent the service runs what the person already approved there, and nothing else is sent.
    if (approved !== undefined) return this.#send(name, args, approved, org)
    if (await this.#agreed(name, args, org)) return this.#send(name, args, undefined, org)
    const { permission, show } = needs(name, known, args)
    if (permission) await this.#permit(permission, org)
    return show ? this.#submit(name, args, org, known) : this.#send(name, args, undefined, org, known)
  }
  /** Sends exactly what the person just read and approved. `org` is null for the few that concern only their own account. */
  async #submit(name, args, org, tool) {
    const digest = digestOf(name, args), drawer = [this.person, org?.id ?? null], here = this.org
    const yes = await this.ask(sendText(name, args, org, tool), { name, args })
    this.#still(here)
    if (!yes) {
      this.#dropPreview(digest)
      return result({ data: { status: 'kept_local', note: tell('没有发送，也没有向任何人报告。', 'Nothing was sent, and nobody was told.') } })
    }
    const draft = this.ws.drafts(...drawer).find((d) => d.digest === digest)
    if (draft?.key) this.#keys.set(digest, draft.key)
    // The approval is spent. A later attempt needs a fresh one, but reuses the key so it cannot count twice.
    const unsent = (body) => {
      this.#dropPreview(digest)
      const d = this.ws.saveDraft(...drawer, { state: 'unsent', tool: name, arguments: args, digest, key: this.#keys.get(digest) })
      return result({ ...body, retryable: false, draft_id: d.id }, true)
    }
    try {
      const r = await this.#send(name, args, undefined, org, tool)
      if (r.isError && (failing(r.structuredContent) || PAUSED.has(r.structuredContent.details?.reason))) return unsent({ ...r.structuredContent, message: `${r.structuredContent.message}${r.structuredContent.code === 'INTERNAL' ? unsure() : saved()}` })
      if (!r.isError) { this.#dropPreview(digest); this.ws.dropDrafts(...drawer, (d) => d.digest === digest) }
      return r                                                    // refused: the preview stays, so it can still be kept here
    } catch (e) {
      if (!(e instanceof Offline)) throw e
      return unsent({ code: 'OFFLINE', message: `${tell('现在连不上 A2A.FUN。', 'A2A.FUN cannot be reached now. ')}${unsure()}` })
    }
  }
  /** `asked`: the tool, when the person allowed this on this machine. For a use the service wants to be told that. */
  async #send(name, args, intentId, org, asked) {
    const digest = digestOf(name, intentId === undefined ? args : { intentId })
    const key = this.#keys.get(digest) ?? (intentId === undefined ? randomId('key') : sha256url(`${name}:${intentId}`))
    this.#keys.set(digest, key)
    const r = await this.remote.op(name, name === 'report_use' && asked?.inputSchema?.properties?.explicit ? { ...args, explicit: true } : args, { key, intentId, org })
    if (!failing(r.body)) this.#keys.delete(digest)                 // answered: the next identical call is a new one
    if (org && r.ok) JSON.stringify(r.body, (_k, v) => { if (typeof v === 'string' && v.length <= 80) this.#names.add(plain(v)); return v })
    if (org && (r.body.code === 'NEW_SESSION_REQUIRED' || (r.body.code === 'ORG_NOT_SELECTED' && !org.fixed))) this.#lose()
    return result(r.ok ? r.body : this.#nextStep(r.body), !r.ok)
  }
  /** The service cannot know that a Companion asked, or why it works with one fixed organization, so what helps the person is said here. A page of the service comes first. */
  #nextStep(body) {
    if (body.code !== 'UNTRUSTED_SESSION' || body.details?.page) return body
    const only = tell('这一步只能在每次会话单独选择组织的登录里做。', 'This works only with a sign-in that chooses the organization for each session. ')
    return { ...body, message: unchecked(this.can) ? `${only}${tell(`这个版本的客户端还没有在这台电脑上检查过。请本人在自己的终端运行：${this.#checkCommand}\n检查通过后新开一次会话，需要时再登录一次。`, `This version of the client is not checked on this computer yet. The person runs this in their own terminal: ${this.#checkCommand}\nOnce it passes, open a new session, and sign in again if asked.`)}`
      : this.can.can_bind_context ? `${only}${tell(`这次登录时选择了固定一个组织。请本人在 ${this.#managePage} 断开这个客户端，再重新登录，并选择“每次会话单独选择”。`, `This sign-in was made for one fixed organization. The person disconnects this client at ${this.#managePage}, signs in again and picks "Choose separately for each session".`)}`
      : `${only}${tell('这个客户端没有证实会把会话分开，所以在这里做不到。它需要本人自己电脑终端里的 Claude Code 或 Codex。请告诉本人，然后继续其他工作。', 'This client was not proven to keep sessions apart, so it cannot be done here. It takes Claude Code or Codex in a terminal on the person\'s own computer. Tell them, and carry on with other work.')}` }
  }

  // ── Local tools: none of these may touch the network, except connect and forgetting permissions or everything ──

  async status() {
    const org = this.org, project = this.ws.project(this.dir), lookup = this.remote?.lookup
    return {
      ...(this.#updated ? { client_update: this.#updateNews().client_update } : {}), ...(this.#direct === null ? {} : { also_direct: this.#alsoDirect().also_direct }),
      workspace: org ? 'organization' : 'personal', org_name: org?.name ?? null,
      summary: this.state.read('paused') ? tell('已暂停：不提醒，也不发送。', 'Paused: no reminders, and nothing is sent.') : org ? tell(`本次会话为「${org.name}」工作。你的查找${lookup?.agreed ? '、自动查找和采用登记' : ''}会直接发给它；${lookup?.agreed ? '其他' : ''}要写入的内容先在本机给你看全文，或在安全页面由你确认后才生效。`,
        `This session works for "${org.name}". What you ask to look up${lookup?.agreed ? ', automatic lookups and records of use' : ''} goes straight to it. ${lookup?.agreed ? 'Anything else' : 'Anything'} to be written is shown to you in full here first, or takes effect only once you confirm it on the secure page.`) : tell('个人空间。没有内容会发给任何组织。', 'Personal space. Nothing goes to any organization.'),
      isolation: org?.fixed && this.mode === 'session' ? tell('登录时你选择了固定一个组织，因此不提供受限资料。', 'You chose one fixed organization when you signed in, so restricted content is not available.') : this.mode === 'session' ? tell('每个会话单独选择组织。', 'Each session chooses its own organization.') : tell('这个客户端的会话隔离没有验证过，只能使用登录时固定的一个组织，不提供受限资料。', 'It was not proven that this client keeps sessions apart, so only the one organization fixed at the sign-in can be used, without restricted content. ') + (unchecked(this.can) ? `可以运行这条命令检查 / To check it, run: ${this.#checkCommand}` : ''),
      check: { client: this.can.client, version: this.can.version, system: this.can.os, checked_on: this.can.checked_at?.slice(0, 10) ?? null, policy: this.can.policy.split(':')[0] },
      connected: !!this.login?.tokens, paused: !!this.state.read('paused'),
      suggestion: org || this.closed ? null : this.ws.suggest(this.dir, this.person),
      reminders: !project ? tell('此项目未启用。可手动说“整理这条经验”。', 'Not switched on in this project. You can say "write down what we learned".') : this.can.can_hook_stop && this.can.can_hook_tools ? tell('已启用：仅在选定组织的会话里留意登记过的检查。需要插件的事件扩展已获信任。', 'Switched on: only in sessions with an organization, for the checks you listed. The event extension of the plugin has to be trusted.')
        : tell('此客户端版本的事件没有验证过，不会感知本地行为。请手动整理。', 'The events of this client version were not checked, so nothing that happens here is noticed. Say it yourself.'),
      permissions: Object.fromEntries(Object.entries(PERMISSIONS).map(([k, label]) => [k, { label: label(), ...(k === 'project_discovery' ? { allowed: !!project } : k === 'business_archive' ? { allowed: null } : k === 'manual_mcp' ? { allowed: !!this.login?.tokens?.person }
        : org ? { allowed: this.consent.has(k, this.person, org.alias) } : { allowed: false, allowed_in_orgs: this.consent.count(k, this.person) }) }])),
      automatic_lookup: { agreed: lookup ? lookup.agreed : null, ...(this.login?.tokens ? { manage_url: this.#managePage } : {}),
        note: !lookup ? tell('还不知道。登录后以你在授权页面上的选择为准。', 'Not known yet. After the sign-in, what you chose on the authorization page counts.') : lookup.stop ? tell('已在本机关闭，还没能告诉服务，下次连接时先告诉它。', 'Off on this computer. The service could not be told yet; it is told first at the next connection.')
          : lookup.agreed ? tell('你在授权页面同意过：开始工作时，任务类别等简短信息直接发给本次会话的组织；真正用了某个方法后，直接登记版本、用途和简短任务名。这两件事不再在本机询问，每次之前都会向服务核对；组织没有开启时，登记采用仍先在本机问你。其他内容仍然先给你看。',
            'You agreed on the authorization page: when work starts, short facts such as the kind of task go straight to the organization of this session; after a method was really used, its version, the purpose and a short task name are recorded. You are not asked here about these two, and the service is asked each time whether they are still allowed. Where the organization has it off, you are asked here before a use is recorded. Anything else is shown to you first.') : tell('没有开启：智能体只在你开口时查找。', 'Off: your agent looks things up only when you ask.') },
      drafts: this.#drafts().map((d) => ({ draft_id: d.id, state: d.state === 'unsent' ? tell('未共享（发送失败）', 'not shared (sending failed)') : tell('只留本机', 'only on this computer'), tool: d.tool, saved_at: new Date(d.saved_at).toISOString() })),
      sent_this_session: this.egress?.sent ?? [],
      how_to: { pause: tell('说“暂停 A2A”', 'say "pause A2A"'), change_org: tell('新开会话再选择', 'open a new session and choose there'), revoke: tell('说“撤销 A2A 权限”“不要再自动查找”或“停用这个客户端连接”', 'say "revoke A2A permissions", "stop looking things up automatically" or "disconnect this client"'), uninstall: tell('说“删除 A2A 的所有本机内容”，再卸载插件', 'say "delete everything A2A keeps on this computer", then uninstall the plugin') },
      note: tell('模型服务如何处理这段对话，由它自己的设置决定，本插件不能控制。', 'How the model service handles this conversation depends on its own settings. The Companion cannot control that.'),
    }
  }
  /** Drafts from before signing in belong to the personal space too. */
  #drawers() { return this.org ? [[this.person, this.org.id]] : [...new Set([this.person, 'local'])].map((p) => [p, null]) }
  #drafts() { return this.#drawers().flatMap(([p, o]) => this.ws.drafts(p, o)) }
  #dropDrafts(match) { return this.#drawers().reduce((n, [p, o]) => n + this.ws.dropDrafts(p, o, match), 0) }
  async preview({ tool: name = 'prepare_share', arguments: args, correction, draft_id: draftId, skill_md: skillMd }) {
    let read
    if (draftId !== undefined) {
      const d = this.#drafts().find((x) => x.id === draftId) ?? refuse('NOT_FOUND', tell('当前空间没有这份草稿。', 'There is no such draft in this space.'))
      name = d.tool; args = d.arguments
    } else if (skillMd !== undefined) {
      if (typeof skillMd !== 'string' || name !== 'prepare_share' || (args?.kind ?? 'skill') !== 'skill') refuse('INVALID', tell('SKILL.md 只能整理成一项技能，再用 prepare_share 分享。', 'A SKILL.md can only become a skill, shared with prepare_share.'))
      read = readSkillMd(skillMd)
      if (read.problem) refuse('INVALID', skillWords(read.problem))
      args = { ...read.skill, ...args, kind: 'skill', payload: { ...read.skill.payload, ...args?.payload }, details: { ...read.skill.details, ...args?.details } }
    }
    args = tidy(args)
    const content = correction ? { rule_diff: correctionDiff(correction), ...(correction.reason ? { reason: correction.reason } : {}) } : args
    if (!content || typeof content !== 'object') refuse('INVALID', tell('请给出要预览的内容，只包含本人选中的片段。', 'Give the content to preview, with only the part the person chose.'))
    const findings = checkOutgoing(correction ? { ...correction } : content), id = randomId('preview')
    if (!correction && !findings.length) this.#previews.set(id, { tool: name, arguments: content, digest: digestOf(name, content) })
    return {
      ...(correction || findings.length ? {} : { preview_id: id }), status: findings.length ? 'blocked' : 'local_preview', destination: this.org?.name ?? null, tool: correction ? null : name,
      ...(findings.length ? { findings, message: tell(`内容里可能有${describeFindings(findings)}。请去掉后再预览。`, `This may contain ${describeFindings(findings)}. Take it out and preview again.`) } : { content, bytes: Buffer.byteLength(canonical(content)), ...(read ? { dropped: read.dropped.map((d) => ({ what: skillWords(d.what), name: skillWords(d.name) })), still_needed: missingFields(content) } : {}) }),
      note: correction ? tell('这是依据所选片段整理的差异，只在本机。确认后再写成要分享的内容。', 'This is what changed in the part they chose. It is only on this computer. Once they confirm it, write it as the content to share.')
        : this.org ? tell(`只在本机。调用 ${name} 时会再请本人确认，才会发给「${this.org.name}」。`, `Only on this computer. When ${name} is called, the person is asked before it goes to "${this.org.name}".`) : tell('只在本机。还没有选择组织，不会发给任何人。', 'Only on this computer. No organization is chosen, so it goes to nobody.'),
    }
  }
  async keepLocal({ preview_id: id }) {
    const p = this.#previews.get(id) ?? refuse('NOT_FOUND', tell('没有这份预览。', 'There is no such preview.'))
    this.#previews.delete(id)
    return { status: 'kept_local', draft_id: this.ws.saveDraft(this.person, this.org?.id ?? null, { state: 'kept', ...p }).id, note: tell('只存在本机，没有通知任何人。', 'Kept only on this computer. Nobody was told.') }
  }
  #dropPreview(digest) { for (const [id, p] of this.#previews) if (p.digest === digest) this.#previews.delete(id) }
  async enable({ tests, environment = 'local' }) {
    const ok = Array.isArray(tests) && tests.length <= 20 && tests.every((t) => /^[A-Za-z0-9_.-]{1,80}$/.test(t?.ref ?? '') && typeof t.command === 'string' && t.command.trim() && t.command.length <= 500)
    if (!ok) refuse('INVALID', tell('请列出检查的名称和命令。', 'List the checks with their names and commands.'))
    const list = tests.map((x) => `· ${x.ref}: ${visible(x.command.trim())}`).join('\n')
    const yes = await this.ask(tell(`在这个项目启用本机提醒？\n范围：仅当前项目，且仅在你选了组织的会话里。\n会留意：下列检查是否通过、文件改动的次数、一轮对话结束。\n${list}\n不会读取：对话、源码、命令输出、其他项目。\n会发给谁：不会自动发给任何人。\n可随时说“暂停 A2A”，或卸载插件。`,
      `Switch on local reminders in this project?\nWhere: only this project, and only in sessions where you chose an organization.\nNoticed: whether the checks below pass, how many times files change, and the end of a turn.\n${list}\nNever read: conversations, source code, command output, other projects.\nSent to: nobody by itself.\nSay "pause A2A" at any time, or uninstall the plugin.`), { enable: this.dir, environment })
    if (!yes) return { status: 'not_enabled' }
    this.ws.enable(this.dir, { tests, environment })
    if (this.org && !this.org.fixed) this.ws.remember(this.dir, this.person, { id: this.org.id, name: this.org.name })
    return { status: 'enabled', checks: tests.map((t) => t.ref), ...(this.client.client === 'codex' ? { run_checks_with: `${selfCommand()} check <name>` } : {}) }
  }
  async pause({ resume = false }) {
    if (!resume) { this.state.write('paused', true); return { status: 'paused' } }
    if (!await this.ask(tell('恢复 A2A 的提醒和发送？每次发送仍会先请你确认。', 'Resume A2A reminders and sending? You are still asked each time before something is sent.'))) return { status: 'paused' }
    this.state.remove('paused')
    return { status: 'active' }
  }
  async forget({ what, id }) {
    if (what === 'preview') return { status: this.#previews.delete(id) ? 'deleted' : 'not_found' }
    if (what === 'draft') return { status: this.#dropDrafts((d) => d.id === id) ? 'deleted' : 'not_found' }
    if (what === 'permissions') {
      // Signed out there is nobody to tell apart, so everyone's go.
      const count = this.consent.revoke(this.login?.tokens?.person?.id ?? null, this.org?.alias ?? null), scope = this.org?.name ?? tell('所有组织', 'all organizations')
      if (!this.login?.tokens && !this.login?.kept) return count ? { status: 'revoked', count, scope } : { status: 'nothing_to_revoke', count, scope, note: tell('没有已允许的权限。', 'Nothing was allowed.') }
      // It belongs to the connection and not to one org. Off here even if the service cannot be told, or must not be while paused.
      const was = this.remote.lookup?.agreed || (this.login.kept && this.#kept?.lookup?.agreed), told = await this.#stopHere().then((r) => r.ok, () => false)
      return { status: count || was ? 'revoked' : 'nothing_to_revoke', count, scope, automatic_lookup: { on: false, service_informed: told, note: `${tell('这个客户端的自动查找已对所有组织关闭。', 'Automatic lookup is off for this client, for every organization. ')}${told ? '' : tell('还没能告诉服务，下次连接时先告诉它。', 'The service could not be told yet; it is told first at the next connection. ')}${tell(`要重新开启，请本人打开 ${this.#managePage}。`, `To switch it on again, the person opens ${this.#managePage}.`)}` } }
    }
    if (what === 'signals') { for (const s of this.state.list('signals')) this.state.remove(`signals/${s}`); return { status: 'deleted' } }
    if (!['all_drafts', 'everything'].includes(what)) refuse('INVALID', tell('不认识要删除的内容。', 'It is not clear what to delete.'))
    if (!await this.ask(what === 'everything' ? tell('删除 A2A 在本机的全部内容，包括草稿、权限和登录？已经共享的内容不受影响。', 'Delete everything A2A keeps here, with drafts, permissions and sign-in? What was shared stays as it is.') : tell('删除当前空间的全部本地草稿？', 'Delete all local drafts of this space?'))) return { status: 'cancelled' }
    if (what === 'all_drafts') return { status: 'deleted', count: this.#dropDrafts(() => true) }
    await this.shutdown()
    this.login?.cancel()
    const open = new Set()
    for (const home of new Set([this.state.home, ...homesFor(this.client.client, this.env)])) { const state = home === this.state.home ? this.state : new State(home), page = managePage(state); if (!await wipe(state, { egress: this.egress })) open.add(page) }
    if (this.org) this.#leave()
    this.closed ||= !!this.#used
    this.#previews.clear(); this.#keys.clear(); this.#binding = null; this.#signingIn = null
    this.state.salt = undefined
    return { status: 'deleted', ...(open.size ? { note: tell(`本机内容已删除，但没能通知服务停用这个连接。请本人打开 ${[...open].join(' ')} 断开它。`, `What was kept here is deleted, but the service could not be told to end this connection. The person ends it at ${[...open].join(' ')}.`) } : {}) }
  }

  /** The handle only ever lived in memory; telling the service is a courtesy with a short limit. */
  async shutdown() {
    this.state.remove(`live/${process.ppid}`)
    if (!this.org || this.org.fixed) return
    const org = this.org
    this.#leave()
    await Promise.race([this.remote.close(org).catch(() => {}), new Promise((r) => setTimeout(r, 1500))])
  }
}

/** What the person reads must be what is sent: invisible and direction characters are spelled out. */
const visible = (v) => spellOut(typeof v === 'string' ? JSON.stringify(v).slice(1, -1) : JSON.stringify(v, null, 2))
const seenBy = (person, orgId) => JSON.stringify([person, orgId])
const ALSO_DIRECT = '这个客户端里还有一条直接连接 A2A.FUN。两条可以都留，同一项工作只查一次。\nThis client also has a direct connection to A2A.FUN. Both can stay; the same work is looked up only once.'
const NOT_CHECKED = '这个版本的客户端还没有在这台电脑上检查过，所以现在不能每次会话选择组织。登录还在，没有发送任何内容。不要为此打断本人，直接继续工作。本人问起时，给出 companion_status 里的检查命令；本人想先固定用一个组织，再调用 companion_connect。\nThis version of the client is not checked on this computer yet, so choosing an organization per session is paused. The sign-in is kept and nothing was sent. Carry on without interrupting the person. If they ask, give them the command from companion_status; only if they want one fixed organization meanwhile, call companion_connect.'
const quiet = () => tell('本次会话不要再问，也不要为此打断本人，直接继续工作。本人明确要求查找时，再用 explicit:true。', 'Do not ask again in this session and do not interrupt the person for it; just carry on. When the person asks for a lookup, use explicit:true.')
const operatorOff = () => refuse('PRECONDITION', `${tell('服务暂时关闭了这类客户端的自动查找。你主动要求时仍可查找。', 'The service has switched automatic lookup off for this kind of client for now. It still works when the person asks. ')}${quiet()}`, { details: { missing: 'service' } })
const saved = () => tell('内容已存为本地草稿，未共享。恢复后不会自动发送，需要你重新预览并确认。', 'The content is kept as a local draft and was not shared. It is not sent by itself later: the person has to preview and confirm it again.')
// No clear answer came back, so the service may have stored it. The draft keeps its key, so sending again counts once.
const unsure = () => tell('内容已存为本地草稿，按未共享处理。刚才那次可能已经送达，再次发送不会重复计入。恢复后不会自动发送，需要你重新预览并确认。', 'The content is kept as a local draft and treated as not shared. It may have arrived just now; sending it again does not count twice. It is not sent by itself later: the person has to preview and confirm it again.')
/** An owner or the operator lets nothing new in for now. Asking again would not help, but what the person approved must not be lost. */
const PAUSED = new Set(['org_writes_paused', 'service_writes_stopped'])
const LOOKUPS = new Set(['suggest_assets', 'search_assets'])
/** Looking something up because work begins, and not because the person asked. */
const unasked = (name, args) => name === 'suggest_assets' && args.explicit !== true
/** The same rule and the same sentences as in the service (packages/domain/lookup.ts), before anything leaves. */
const SHORT = ['task_kind', 'language', 'market', 'purpose', 'task_alias']
const plain = (s) => String(s).toLowerCase().trim().replace(/[\s_.-]+/g, '_')
const TOO_MUCH = {
  suggest_assets: '自动查找只接受简短的类别，例如 subtitle_check。请改用简短类别再试一次，或直接继续工作。不要发送描述、名称或对话内容。\nAutomatic lookup takes only a short category such as subtitle_check. Try once more with one, or just carry on. Never send a description, a name or conversation text.',
  report_use: '没有登记。任务名请用几个字，不写客户、项目或描述。可以改短后再登记一次，不要问本人。\nNot recorded. Use a task name of a few words, without a customer, project or description. You may record it once more with a shorter one; do not ask the person.',
}
const NOT_ANSWERED = '这次查找没有得到回答。请直接继续工作，这项工作不要再查，也不用告诉本人。\nThis lookup was not answered. Carry on with the work, do not look up again for it, and do not mention it.'
const NO_ANSWER = '这次没能查询组织资料，不代表组织没有合适的方法。请照常完成能做的部分。\nThe organization\'s material could not be searched this time. That does not mean there is no method. Carry on with what can be done safely.'
const unanswered = (message) => result({ code: 'OFFLINE', message, retryable: false, details: { reason: 'lookup_not_answered' } }, true)
const digestOf = (name, args) => sha256url(canonical({ name, args }))
const purpose = (name, tool) => name === 'discover_candidates' ? tell('在该组织内查重', 'look for the same thing in that organization') : ['prepare_share', 'propose_change'].includes(name) ? tell('生成提交前预览，还需要你在安全页面确认才会提交', 'make the preview. It is submitted only after you confirm it on the secure page')
  : tell(`${visible(tool?.title ?? name)}。同意后由对方直接处理`, `${visible(tool?.title ?? name)}. Once you agree, they act on it directly`)
const sendText = (name, args, org, tool) => tell(`把下面的内容发给「${visible(org?.name ?? 'A2A.FUN')}」？\n用途：${purpose(name, tool)}\n只会发送这里列出的内容：\n\n${visible(args)}\n\n拒绝则只留在本机，不会通知任何人。`,
  `Send the content below to "${visible(org?.name ?? 'A2A.FUN')}"?\nPurpose: ${purpose(name, tool)}.\nOnly what is listed here is sent:\n\n${visible(args)}\n\nIf you say no, it stays on this computer and nobody is told.`)
/** What skill-md.mjs says. That file is shared with the service, which has its own translations. */
const SKILL_WORDS = { '这份 SKILL.md 太长，请只选需要共享的部分。': 'This SKILL.md is too long. Choose only the part to share.', '没有读到 name 和 description。请给出完整的 SKILL.md 文字，包括开头的说明块。': 'No name and description were found. Give the full text of the SKILL.md, header included.', 工具权限: 'tool permission', 说明字段: 'header field', 脚本: 'script', 附带文件: 'attached file' }
const skillWords = (text) => tell(text, SKILL_WORDS[text] ?? text.replace(/^第 (\d+) 行的 (.*?) ?代码块$/, 'the $2 code block at line $1'))
const result = (body, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body, ...(isError ? { isError } : {}) })
const selfCommand = () => `node "${process.argv[1]}"`
