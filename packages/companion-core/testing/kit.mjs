/** For tests only: a client that speaks MCP to the real bridge process, and a stub service that keeps every byte it receives. */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Consent } from '../src/consent.mjs'
import { State } from '../src/state.mjs'

export const BIN = fileURLToPath(new URL('../bin/a2a-companion.mjs', import.meta.url))
/** Point this at an older Node to test the bridge on it. */
const NODE = process.env.A2A_TEST_NODE ?? process.execPath
const sha = (s) => createHash('sha256').update(s).digest('base64url')
/** The people in these tests read Chinese, unless a test says otherwise. */
const CHINESE = 'zh_CN.UTF-8'
export const CLAUDE = { clientInfo: { name: 'claude-code', version: '2.1.358' }, env: { CLAUDE_CODE_ENTRYPOINT: 'cli' }, protocolVersion: '2025-11-25' }
export const CODEX = { clientInfo: { name: 'codex-mcp-client', version: '0.180.0' }, env: { A2A_RUNTIME: 'local_cli' }, protocolVersion: '2025-06-18' }
export const UNKNOWN = { clientInfo: { name: 'some-client', version: '9' }, env: {}, protocolVersion: '2025-06-18' }

export const tempDir = (t, name = 'a2a-companion-test-') => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), name))); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d }
/** Every file under a directory, as one string, to look for something that must not be there. */
export const contents = (dir) => { try { return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => fs.readFileSync(path.join(e.parentPath ?? e.path, e.name), 'utf8')).join('\n') } catch { return '' } }

const T = (name, properties, required, readOnlyHint, confirm = 'never') => ({ name, title: name, description: name, inputSchema: { type: 'object', additionalProperties: false, properties, required }, outputSchema: { type: 'object' }, annotations: { readOnlyHint }, _meta: { 'a2a/confirm': confirm, 'a2a/write': !readOnlyHint } })
const S = { type: 'string' }
const TOOLS = [
  T('whoami', {}, [], true), T('list_orgs', {}, [], true), T('select_org', { org_id: S, challenge: S, idempotency_key: S }, ['org_id', 'challenge'], false), T('context_status', { binding_id: S }, ['binding_id'], true),
  T('close_context', { idempotency_key: S }, [], false), T('search_assets', { query: S }, [], true), T('get_version', { ref: S }, ['ref'], true), T('suggest_assets', { task_kind: S, language: S, env_id: S, explicit: { type: 'boolean' } }, ['task_kind'], true), T('stop_automatic_lookup', { connection_id: S, idempotency_key: S }, [], false), T('discover_candidates', { summary: S }, ['summary'], true),
  T('prepare_share', { title: S, payload: { type: 'object' }, idempotency_key: S }, ['title', 'payload'], false), T('commit_share', { intent_id: S, idempotency_key: S }, ['intent_id'], false),
  T('set_default', { capability_id: S, intent_id: S, idempotency_key: S }, ['capability_id'], false, 'always'), T('report_use', { ref: S, purpose: S, task_alias: S, delivery: { type: 'object' }, explicit: { type: 'boolean' }, idempotency_key: S }, ['ref'], false), T('give_feedback', { use_id: S, note: S }, ['use_id', 'note'], false), T('create_capability', { capability_id: S, title: S }, ['capability_id'], false), T('record_learning_event', { trait: S }, ['trait'], false), T('brand_new_write', { text: S }, [], false),
]
const ORGS = { studio: 'Studio', guild: 'Guild' }

/** Behaves like apps/service as far as the bridge can see. `requests` holds method, url, headers and body as received; `fixedOrg` applies to the next sign-in, `lookup` is the person's agreement to automatic lookup, `quiet` holds the organizations that do not allow it, `held` how long an operation (or `/oauth/token`) takes in ms, `says` an answer of an operation as it is. */
export async function startStub(t, { fixedOrg = null } = {}) {
  const s = { requests: [], down: false, dropAfter: null, bindings: new Map(), contexts: new Map(), tokens: new Map(), refresh: new Map(), clients: [], proposals: [], stored: [], results: new Map(), autoApprove: true, revoked: [], names: { ...ORGS }, person: 'lin', failWith: null, tokenAnswer: null, fixedOrg, lookup: false, quiet: new Set(), held: {}, says: {} }
  const issue = (as = { fixed: s.fixedOrg, person: s.person }) => { const a = randomBytes(12).toString('hex'), r = randomBytes(12).toString('hex'); s.tokens.set(a, as); s.refresh.set(r, a); return { access_token: a, refresh_token: r, token_type: 'Bearer', expires_in: s.expiresIn ?? 3600 } }
  const codes = new Map()
  const ops = {
    whoami: (_i, _c, org, { fixed, person }) => ({ user_id: `user_${person}`, alias: person, connection: { ...(fixed ? { org_binding: 'fixed', fixed_org: { org_id: fixed, name: s.names[fixed] } } : { org_binding: 'per_session', fixed_org: null }), automatic_lookup: { agreed: s.lookup, agreed_at: null, allowed_by_org: org ? !s.quiet.has(org) : null } } }),
    stop_automatic_lookup: () => { s.lookup = false; return { automatic_lookup: false } },
    list_orgs: () => ({ organizations: Object.entries(s.names).map(([org_id, name]) => ({ org_id, name, automatic_lookup_allowed: !s.quiet.has(org_id) })) }),
    select_org: (i) => { const id = `bind_${s.bindings.size + 1}`; s.bindings.set(id, { ...i, status: s.autoApprove ? 'approved' : 'pending' }); return { status: 'approval_required', binding_id: id, org_name: s.names[i.org_id], approve_url: `${s.origin}/bind/${id}`, expires_at: 'x' } },
    context_status: (i) => ({ status: s.bindings.get(i.binding_id)?.status ?? 'expired' }),
    redeem_context: (i) => { const b = s.bindings.get(i.binding_id); if (sha(i.verifier) !== b.challenge) throw 'CONFLICT'; s.contexts.set(sha(`a2a-context:${i.binding_id}:${i.verifier}`), b.org_id); return { org_id: b.org_id, org_name: s.names[b.org_id], expires_at: 'x', ...(s.attention ? { attention: s.attention } : {}) } },
    close_context: (_, c) => { s.contexts.delete(c); return { status: 'closed' } },
    end_left_context: (i) => { for (const c of s.contexts.keys()) if (createHash('sha256').update(c).digest('hex') === i.handle_digest) s.contexts.delete(c); return { status: 'closed' } },
    search_assets: (_, c, org) => ({ items: [{ ref: 'asset:a@1', org }] }), suggest_assets: () => ({ items: [] }), discover_candidates: () => ({ similar: [] }),
    prepare_share: (i, _, org) => { s.proposals.push({ org, ...i }); return { status: 'confirmation_required', intent_id: `intent_${s.proposals.length}`, confirm_url: `${s.origin}/confirm/x` } },
    commit_share: (i) => ({ status: 'submitted', submission_id: `sub_${i.intent_id}` }), set_default: () => ({ status: 'set' }), report_use: (i, _c, org) => { if (!i.explicit && !(s.lookup && !s.quiet.has(org))) throw 'PRECONDITION'; return { use_id: 'use_1' } }, brand_new_write: () => ({}),
    ...Object.fromEntries(['give_feedback', 'create_capability', 'record_learning_event'].map((n) => [n, (i, _, org) => { s.stored.push({ op: n, org, ...i }); return { status: 'stored' } }])),
  }
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks).toString('utf8')
    s.requests.push({ method: req.method, url: req.url, headers: req.headers, body })
    if (s.down) return req.socket.destroy()
    const wait = s.held[req.url.split('/').at(-1)]
    if (wait) await new Promise((r) => setTimeout(r, wait))
    const url = new URL(req.url, s.origin), json = (o, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(o))
    if (url.pathname === '/.well-known/oauth-protected-resource/mcp') return json({ resource: `${s.origin}/mcp`, authorization_servers: [s.origin] })
    if (url.pathname === '/.well-known/oauth-authorization-server') return json({ issuer: s.origin, authorization_endpoint: `${s.origin}/oauth/authorize`, token_endpoint: `${s.origin}/oauth/token`, registration_endpoint: `${s.origin}/oauth/register`, revocation_endpoint: `${s.origin}/oauth/revoke`, code_challenge_methods_supported: ['S256'] })
    if (url.pathname === '/oauth/register') { s.clients.push(JSON.parse(body)); return json({ client_id: `c${s.clients.length}` }, 201) }
    if (url.pathname === '/oauth/revoke') { const r = new URLSearchParams(body).get('token'); s.tokens.delete(s.refresh.get(r)); s.refresh.delete(r); s.revoked.push(r); return json({}) }
    if (url.pathname === '/oauth/token') {
      if (s.tokenAnswer) return json(s.tokenAnswer.body, s.tokenAnswer.status)
      const f = new URLSearchParams(body)
      if (f.get('grant_type') === 'refresh_token') { const a = s.refresh.get(f.get('refresh_token')); if (!a) return json({ error: 'invalid_grant' }, 400); s.refresh.delete(f.get('refresh_token')); const as = s.tokens.get(a); s.tokens.delete(a); return json(issue(as)) }
      const c = codes.get(f.get('code'))
      return c && sha(f.get('code_verifier')) === c.challenge && f.get('redirect_uri') === c.redirect ? json(issue()) : json({ error: 'invalid_grant' }, 400)
    }
    const who = s.tokens.get(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1])
    if (!who) return json({ code: 'UNAUTHENTICATED', message: 'x', retryable: false }, 401)
    if (url.pathname === '/mcp') return json({ jsonrpc: '2.0', id: JSON.parse(body).id, result: { tools: TOOLS } })
    const name = url.pathname.slice('/v1/ops/'.length), { input, intent_id: intent } = JSON.parse(body), context = req.headers['a2a-context'], org = who.fixed ?? s.contexts.get(context), key = `${name}:${req.headers['idempotency-key']}`
    if (!ops[name] && !s.says[name]) return json({ code: 'NOT_FOUND', message: 'x', retryable: false }, 404)
    const personal = ['whoami', 'list_orgs', 'select_org', 'context_status', 'redeem_context', 'end_left_context', 'stop_automatic_lookup'].includes(name)
    if (!personal && !org) return json({ code: 'ORG_NOT_SELECTED', message: 'x', retryable: false }, 409)
    if (!personal && ![undefined, org].includes(req.headers['a2a-expected-org'])) return json({ code: 'NEW_SESSION_REQUIRED', message: 'x', retryable: false }, 409)
    if (s.failWith?.op === name) return json({ code: s.failWith.code, message: s.failWith.message ?? 'x', retryable: s.failWith.retryable, ...(s.failWith.details ? { details: s.failWith.details } : {}) }, s.failWith.status)
    let data
    try { data = s.results.get(key) ?? s.says[name] ?? ops[name](intent ? { approved: intent } : input, context, org, who) } catch (code) { return json({ code, message: 'x', retryable: false }, 409) }
    s.results.set(key, data)
    if (s.dropAfter === name) { s.dropAfter = null; return req.socket.destroy() }          // done, but the answer is lost
    json({ data, request_id: 'r' })
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  s.origin = `http://127.0.0.1:${server.address().port}`
  /** The person signing in: opens the link and is sent back to the bridge's listener. With `open: false` their browser is on another device, and only the address comes back. `language` is what that browser asks for. */
  s.consent = async (loginUrl, { open = true, language } = {}) => {
    const q = new URL(loginUrl).searchParams, code = randomBytes(8).toString('hex')
    codes.set(code, { challenge: q.get('code_challenge'), redirect: q.get('redirect_uri') })
    const back = new URL(`${q.get('redirect_uri')}?${new URLSearchParams({ code, state: q.get('state'), iss: s.origin })}`)
    return open ? fetch(back, language ? { headers: { 'accept-language': language } } : {}) : back
  }
  s.all = () => s.requests.map((r) => `${r.method} ${r.url}\n${JSON.stringify(r.headers)}\n${r.body}`).join('\n\n')
  s.named = (name) => s.requests.filter((r) => r.url === `/v1/ops/${name}`)
  t.after(() => { server.closeAllConnections(); server.close() })
  return s
}

/** One client session; `bin` runs another build. `answers` decides each dialog in order: true, false, or a function of its text. */
export function openSession(t, { home, project, service, client = CLAUDE, session = randomBytes(8).toString('hex'), answers = [], dialogs = true, terminal = dialogs && client !== UNKNOWN, env = {}, bin = BIN }) {
  const p = spawn(NODE, [bin, 'mcp', '--client', client === CODEX ? 'codex' : client === CLAUDE ? 'claude_code' : 'other'], { cwd: project, stdio: 'pipe', env: {
    PATH: process.env.PATH, HOME: home, TMPDIR: home, LANG: CHINESE, A2A_COMPANION_HOME: home, A2A_NO_BROWSER: '1', ...(service ? { A2A_SERVICE_URL: `${service.origin}/mcp` } : {}), ...client.env,
    ...(client === CLAUDE ? { CLAUDE_CODE_SESSION_ID: session, CLAUDE_PROJECT_DIR: project } : {}), ...place(env) } })
  const s = { session, asked: [], out: '', err: '', notices: [], process: p, answers }, waiting = new Map()
  p.stderr.on('data', (d) => { s.err += d })
  readline.createInterface({ input: p.stdout }).on('line', (line) => {
    s.out += line + '\n'
    const m = JSON.parse(line)
    if (m.method === 'elicitation/create') {
      s.asked.push(m.params.message)
      const a = s.answers.shift() ?? false, yes = typeof a === 'function' ? a(m.params.message) : a, codex = client === CODEX
      return p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: codex ? { action: 'accept', content: { decision: m.params.requestedSchema.properties.decision.enum[yes ? 1 : 0] } } : { action: yes ? 'accept' : 'decline' } }) + '\n')
    }
    if (m.method) return s.notices.push(m.method)
    waiting.get(m.id)?.(m); waiting.delete(m.id)
  })
  let id = 0
  s.request = (method, params) => new Promise((ok) => { waiting.set(++id, ok); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n') })
  s.ready = s.request('initialize', { protocolVersion: client.protocolVersion, capabilities: dialogs ? { elicitation: { form: {} } } : {}, clientInfo: client.clientInfo })
  const send = async (name, args, thread) => { await s.ready; return (await s.request('tools/call', { name, arguments: args, ...(client === CODEX ? { _meta: { threadId: thread } } : {}) })).result }
  /** `answers` also decides what is too long for a dialog: the person reads it in their terminal, and the client repeats the call. */
  s.raw = async (name, args = {}, thread = session) => {
    const r = await send(name, args, thread), command = r?.structuredContent?.code === 'LOCAL_APPROVAL_REQUIRED' && terminal ? r.structuredContent.command : null
    if (!command) return r
    const consent = new Consent(new State(/--home "(.+)"/.exec(command)[1])), { code, text } = consent.pending(/allow (\w+)/.exec(command)[1]), a = s.answers.shift() ?? false
    s.asked.push(text)
    consent.answer(code, !!(typeof a === 'function' ? await a(text) : a))
    return send(name, args, thread)
  }
  s.call = async (...a) => { const r = (await s.raw(...a)).structuredContent; return r.data ?? r }
  s.tools = async () => { await s.ready; return (await s.request('tools/list', {})).result.tools }
  /** The person's part of signing in and choosing a space, on the service's own pages. */
  s.signIn = async (consent = service.consent) => { const { login_url: url } = await s.call('companion_connect'); if (url) await consent(url); return s.call('companion_connect') }
  s.close = () => new Promise((ok) => { if (p.exitCode !== null) return ok(); p.once('exit', ok); p.stdin.end() })
  // Without this a process that died would leave the test waiting for an answer.
  p.once('exit', () => { for (const answer of waiting.values()) answer({ result: { structuredContent: { code: 'PROCESS_ENDED', message: s.err } } }); waiting.clear() })
  t.after(() => p.kill())
  return s
}
/** Every process under test runs on a made-up computer without an organization's rules, unless `env` says otherwise: what this one has must not decide a test. See place.mjs. */
const PLACE = `--import ${new URL('./place.mjs', import.meta.url).href}`
export const place = (env) => ({ ...env, NODE_OPTIONS: env.NODE_OPTIONS?.includes(PLACE) ? env.NODE_OPTIONS : [PLACE, env.NODE_OPTIONS].filter(Boolean).join(' ') })
export const until = async (test, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) { const v = await test(); if (v) return v } throw new Error('timed out waiting') }

export function run(args, { home, cwd, input = '', env = {} }) {
  return new Promise((ok) => {
    const p = spawn(NODE, [BIN, ...args], { cwd, stdio: 'pipe', env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, LANG: CHINESE, A2A_COMPANION_HOME: home, ...place(env) } }), r = { out: '', err: '' }
    p.stdout.on('data', (d) => { r.out += d }); p.stderr.on('data', (d) => { r.err += d }); p.on('exit', (code) => ok({ ...r, code }))
    p.stdin.on('error', () => {}).end(input)
  })
}
/** Delivers one documented hook payload to the real hook command. */
export const hook = (client, payload, { home, project, env = {} }) => run(['hook', '--client', client], { home, cwd: project, input: JSON.stringify(payload), env: client === 'claude_code' ? { CLAUDE_PROJECT_DIR: project, ...env } : env })
