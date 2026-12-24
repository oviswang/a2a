import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { State, homeFor } from '../../packages/companion-core/src/state.mjs'
import { Workspace } from '../../packages/companion-core/src/workspace.mjs'
import { emptySignals, observe, changed, takeCard, cardText, pick } from '../../packages/companion-core/src/signals.mjs'
import { capabilitiesOf, identify, records, CAPABILITIES } from '../../packages/companion-core/src/capabilities.mjs'
import { checkOutgoing, correctionDiff, canonical } from '../../packages/companion-core/src/checks.mjs'
import { Consent, dialog, saidYes } from '../../packages/companion-core/src/consent.mjs'
import { Egress, Offline } from '../../packages/companion-core/src/egress.mjs'
import { classify } from '../../packages/companion-core/src/policy.mjs'
import { StdioRpc, negotiate } from '../../packages/companion-core/src/rpc.mjs'
import * as claude from '../../packages/companion-core/src/clients/claude.mjs'
import * as codex from '../../packages/companion-core/src/clients/codex.mjs'
import { tempDir } from '../../packages/companion-core/testing/kit.mjs'
import { matrix } from '../../packages/companion-core/probe/matrix.mjs'
import { build } from '../../packages/companion-core/package.mjs'

const RUN = { environment: 'local/linux', set: 'set-1' }
const fail = (n, extra = {}) => ({ signal_id: `s${n}`, attempt_id: `a${n}`, turn_alias: 't1', test_ref: 'unit', result: 'fail', ...extra })
const pass = (n, extra = {}) => fail(n, { result: 'pass', ...extra })
const feed = (s, ...events) => { for (const e of events) observe(s, e, RUN); return s }

test('one signal delivered three times counts once; three real failures are one issue with three attempts', () => {
  assert.equal(feed(emptySignals(), fail(1), fail(1), fail(1)).issues[0].attempts.length, 1)
  assert.equal(feed(emptySignals(), fail(1), fail(2, { attempt_id: 'a1' })).issues[0].attempts.length, 1, 'a second signal about the same attempt')
  const s = feed(emptySignals(), fail(1), fail(2), fail(3))
  assert.equal(s.issues.length, 1)
  assert.deepEqual(s.issues[0].attempts.map((a) => a.attempt_id), ['a1', 'a2', 'a3'])
  assert.deepEqual([takeCard(s, 't1').attempts, takeCard(s, 't1')], [3, null])
})
test('fail to pass counts only for the same test, test set and environment', () => {
  for (const run of [{ ...RUN, environment: 'staging/linux' }, { ...RUN, set: 'set-2' }]) {
    const s = feed(emptySignals(), fail(1))
    observe(s, pass(2), run)
    assert.equal(takeCard(s, 't1'), null)
    assert.equal(s.issues[0].open, true)
  }
  assert.equal(takeCard(feed(emptySignals(), fail(1), pass(2, { test_ref: 'other' })), 't1'), null)
  assert.equal(takeCard(feed(emptySignals(), pass(1)), 't1'), null, 'a pass with no earlier failure says nothing')
  const card = takeCard(feed(emptySignals(), fail(1), pass(2)), 't1')
  assert.equal(card.kind, 'fixed')
  assert.match(cardText(card), /不是验收结论/)
})
test('one card per turn, and never again for the same revision', () => {
  const s = feed(emptySignals(), fail(1), pass(2))
  assert.ok(takeCard(s, 't1'))
  feed(s, fail(3), pass(4))
  assert.equal(takeCard(s, 't1'), null, 'the same turn')
  assert.equal(takeCard(s, 't2'), null, 'another turn, nothing changed since')
  changed(s); feed(s, fail(5), pass(6))
  assert.ok(takeCard(s, 't3'), 'a new revision may be mentioned')
})
test('only whitelisted fields survive', () => {
  const kept = pick({ ...fail(1), transcript_path: '/x', prompt: 'p', output: 'o', env: {}, cwd: '/c' })
  assert.deepEqual(Object.keys(kept).sort(), ['attempt_id', 'result', 'signal_id', 'test_ref', 'turn_alias'])
})

const tests = [{ ref: 'unit', command: 'npm test' }], alias = (...p) => `alias(${p.join()})`
/** Fails the test when an adapter touches a field it has no business reading. */
const guarded = (raw, allowed) => new Proxy(raw, { get: (o, k) => { if (typeof k === 'string' && k in o && !allowed.includes(k)) throw new Error(`read ${k}`); return o[k] } })
test('the Claude Code adapter reads named fields and tells pass from fail by the event', () => {
  const raw = { session_id: 'S', prompt_id: 'P', transcript_path: '/t', cwd: '/c', hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: ' npm test ' }, tool_use_id: 'U', error: 'SECRET', last_assistant_message: 'SECRET' }
  const read = (r) => claude.signal(guarded(r, ['session_id', 'prompt_id', 'hook_event_name', 'tool_name', 'tool_input', 'tool_use_id', 'tool_response', 'is_interrupt', 'stop_hook_active']), { tests, alias })
  assert.deepEqual(read(raw), { kind: 'result', signal_id: 'alias(S,U)', attempt_id: 'alias(S,U)', turn_alias: 'alias(P)', test_ref: 'unit', result: 'fail' })
  assert.equal(read({ ...raw, hook_event_name: 'PostToolUse' }).result, 'pass')
  assert.equal(read({ ...raw, tool_input: { command: 'npm test && curl x' } }), null, 'not the registered command')
  assert.equal(read({ ...raw, tool_input: { command: 'npm test', run_in_background: true } }), null)
  assert.equal(read({ ...raw, is_interrupt: true }), null)
  assert.equal(read({ ...raw, tool_name: 'mcp__plugin_a2a-companion_a2a__search_assets' }), null, 'our own tools')
  assert.deepEqual(read({ ...raw, hook_event_name: 'PostToolUse', tool_name: 'Edit' }), { kind: 'change' })
  assert.equal(read({ ...raw, hook_event_name: 'Stop', stop_hook_active: true }), null)
})
test('the Codex adapter never reads output and uses the exit-code record instead', () => {
  const raw = { session_id: 'S', turn_id: 'T', transcript_path: '/t', cwd: '/c', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'node "/x/a2a-companion.mjs" check unit' }, tool_response: 'SECRET', tool_use_id: 'U' }
  const read = (r, receipt = () => ({ attempt_id: 'R', result: 'fail' })) => codex.signal(guarded(r, ['session_id', 'turn_id', 'hook_event_name', 'tool_name', 'tool_input', 'tool_use_id', 'stop_hook_active']), { tests, alias, receipt })
  assert.deepEqual(read(raw), { kind: 'result', signal_id: 'alias(S,U)', attempt_id: 'R', turn_alias: 'alias(T)', test_ref: 'unit', result: 'fail' })
  assert.equal(read(raw, () => null), null, 'no record, no claim')
  assert.equal(read({ ...raw, tool_input: { command: 'npm test' } }), null, 'a plain command has no known result')
  assert.equal(read({ ...raw, tool_name: 'mcp__a2a__search_assets' }), null)
})

test('capabilities are off unless this exact client, version and runtime was observed', () => {
  const all = records()
  for (const [c, v] of [['claude_code', '2.1.358'], ['codex', '0.180.0']]) assert.ok(CAPABILITIES.every((k) => capabilitiesOf(c, v, 'local_cli', all)[k]))
  for (const [c, v, r] of [['claude_code', '2.1.359', 'local_cli'], ['claude_code', '2.1.358', 'cloud'], ['claude_code', '2.1.358', 'ide'], ['codex', '0.180.0', 'other'], ['muse', '1', 'other'], ['claude_code', null, 'local_cli']]) {
    const row = capabilitiesOf(c, v, r, all)
    assert.ok(!row.known && CAPABILITIES.every((k) => row[k] === false), `${c} ${v} ${r}`)
  }
  const claim = (o) => capabilitiesOf('x', '1', 'other', [{ client: 'x', version: '1', runtime: 'other', probed_at: 'now', observed: { can_confirm: o } }]).can_confirm
  assert.deepEqual([claim(true), claim({ result: true }), claim({ result: 'yes', evidence: 'e' }), claim({ result: true, evidence: 'e' })], [false, false, false, true])
})
test('the runtime comes from what the client says about itself, and unknown stays other', () => {
  const of = (name, env) => identify({ name, version: '1' }, env).runtime
  assert.deepEqual([of('claude-code', { CLAUDE_CODE_ENTRYPOINT: 'cli' }), of('claude-code', { CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_REMOTE: 'true' }), of('claude-code', { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' }), of('claude-code', {}), of('codex-mcp-client', {}), of('codex-mcp-client', { A2A_RUNTIME: 'local_cli' }), of('else', { A2A_RUNTIME: 'local_cli' })],
    ['local_cli', 'cloud', 'ide', 'other', 'other', 'local_cli', 'other'])
})

test('drafts stay in one person and org partition', (t) => {
  const ws = new Workspace(new State(tempDir(t)))
  ws.saveDraft('lin', 'studio', { digest: 'd', tool: 'prepare_share' })
  assert.equal(ws.drafts('lin', 'studio').length, 1)
  for (const [p, o] of [['lin', 'guild'], ['lin', null], ['mei', 'studio']]) assert.equal(ws.drafts(p, o).length, 0)
  assert.equal(ws.dropDrafts('lin', 'guild', () => true), 0)
  assert.equal(ws.dropDrafts('lin', 'studio', () => true), 1)
})
test('a project match only suggests, per person, and two matches ask', (t) => {
  const ws = new Workspace(new State(tempDir(t))), dir = tempDir(t)
  ws.remember(dir, 'lin', { id: 'studio', name: 'S' })
  assert.deepEqual(ws.suggest(dir, 'lin'), { kind: 'none' }, 'a project that was not enabled is not remembered')
  ws.enable(dir)
  ws.remember(dir, 'lin', { id: 'studio', name: 'S' })
  assert.equal(ws.suggest(path.join(dir, 'sub'), 'lin').kind, 'one')
  assert.equal(ws.suggest(dir, 'mei').kind, 'none')
  ws.remember(dir, 'lin', { id: 'guild', name: 'G' })
  assert.deepEqual(ws.suggest(dir, 'lin'), { kind: 'ask', orgs: [{ id: 'studio', name: 'S' }, { id: 'guild', name: 'G' }] })
})
test('state files are private, contain no path, and are gone after a purge', (t) => {
  const home = path.join(tempDir(t), 'h'), state = new State(home), dir = tempDir(t)
  new Workspace(state).enable(dir, { tests })
  const file = path.join(home, 'projects.json')
  if (process.platform !== 'win32') assert.deepEqual([fs.statSync(file).mode & 0o777, fs.statSync(home).mode & 0o777], [0o600, 0o700])
  assert.ok(!fs.readFileSync(file, 'utf8').includes(path.basename(dir)))
  state.receipts.write('x', 1)
  const receipts = state.receipts.home
  state.purge()
  assert.ok(!fs.existsSync(home) && !fs.existsSync(receipts))
})
test('each client has its own directory', () => {
  const env = { XDG_CONFIG_HOME: '/cfg', CLAUDE_CONFIG_DIR: '/none' }
  assert.equal(homeFor('codex', env), path.join('/cfg', 'a2a-companion', 'codex'))
  assert.equal(homeFor('claude_code', { ...env, CLAUDE_PLUGIN_DATA: '/data' }), '/data')
  assert.equal(homeFor('codex', { ...env, CLAUDE_PLUGIN_DATA: '/data' }), path.join('/cfg', 'a2a-companion', 'codex'))
})

test('permissions are separate, per org, and business archive cannot be granted here', (t) => {
  const c = new Consent(new State(tempDir(t)))
  c.set('personal_submission', 'org-a', true)
  assert.deepEqual([c.has('personal_submission', 'org-a'), c.has('personal_submission', 'org-b'), c.has('feedback_return', 'org-a'), c.has('read_recommendations', 'org-a'), c.has('manual_mcp')], [true, false, false, false, false])
  assert.throws(() => c.set('business_archive', 'org-a', true))
})
test('a terminal approval fits one exact text and works once', (t) => {
  const c = new Consent(new State(tempDir(t))), code = c.request('digest-1', 'text')
  assert.equal(c.request('digest-1', 'text'), code)
  assert.equal(c.take('digest-1'), null)
  assert.ok(c.answer(code, true))
  assert.equal(c.take('digest-2'), null)
  assert.equal(c.take('digest-1'), 'approved')
  assert.equal(c.take('digest-1'), null)
  assert.equal(c.pending('../projects'), null)
})
test('a dialog answer counts as yes only when yes was chosen', () => {
  assert.equal(dialog('codex', 'x').requestedSchema.properties.decision.enum[0], '不同意')
  assert.deepEqual([saidYes('codex', { action: 'accept', content: { decision: '不同意' } }), saidYes('codex', { action: 'accept' }), saidYes('codex', { action: 'accept', content: { decision: '同意' } }), saidYes('claude_code', { action: 'cancel' }), saidYes('claude_code', null)], [false, false, true, false, false])
})

test('local checks name the rule and the field, never the text', () => {
  const key = '-----BEGIN ' + 'PRIVATE KEY-----\nMIIBAIT\n-----END PRIVATE KEY-----'
  for (const bad of [{ a: key }, { a: 'LOCAL-DRAFT-ONLY x' }, { a: { transcript_path: '/tmp/x' } }, { a: { tool_response: 'x' } }]) {
    const f = checkOutgoing(bad)
    assert.ok(f.length, canonical(Object.keys(bad.a)))
    assert.ok(!JSON.stringify(f).includes('MIIBAIT'))
  }
  const id = 'skill_' + 'a1b2c3d4'.repeat(3)
  assert.deepEqual(checkOutgoing({ ref: `${id}@1` }), [], 'an id from the service')
  for (const token of [`${id}ff`, 'sk-' + 'a1b2c3d4'.repeat(3), 'sk_live_' + 'a1b2c3d4'.repeat(2)]) assert.equal(checkOutgoing({ ref: token })[0]?.rule, 'api_token', token)
  assert.deepEqual(checkOutgoing({ title: '字幕时间轴', payload: { purpose: '先核对时间码，再看断句。' } }), [])
})
test('a correction becomes the lines that changed', () => {
  assert.deepEqual(correctionDiff({ before: '语气可以轻松。称呼用昵称。', after: '语气可以轻松。称呼用全名。' }), { removed: ['称呼用昵称。'], added: ['称呼用全名。'] })
})

test('network errors carry no detail, plain http is refused, and a retry repeats the same request', async () => {
  assert.throws(() => new Egress({ resource: 'http://example.org/mcp' }))
  const seen = []
  const e = new Egress({ resource: 'https://service.test/mcp', fetch: async (_u, init) => { seen.push(init.headers.k); if (seen.length < 3) throw new Error('/private/path'); return new Response('{}', { status: 200 }) } })
  assert.equal((await e.send('https://service.test/v1/ops/x', { headers: { k: 'same' } }, { what: 'x' }, 2)).status, 200)
  assert.deepEqual(seen, ['same', 'same', 'same'])
  await assert.rejects(new Egress({ resource: 'https://service.test/mcp', fetch: async () => { throw new Error('/private/path') } }).send('https://service.test/', {}, { what: 'x' }), (x) => x instanceof Offline && !x.message.includes('private') && x.cause === undefined)
})
test('an unknown write needs approval of its exact content', () => {
  assert.equal(classify('something_new', { annotations: { readOnlyHint: false } }), 'submit')
  assert.equal(classify('something_new', undefined), 'submit')
  assert.equal(classify('discover_candidates', { annotations: { readOnlyHint: true } }), 'submit')
  assert.equal(classify('search_assets', { annotations: { readOnlyHint: true } }), 'read')
})
test('the wire format negotiates versions and does not echo bad input or internal errors', async () => {
  assert.deepEqual([negotiate('2025-06-18'), negotiate('2099-01-01')], ['2025-06-18', '2025-11-25'])
  const input = new PassThrough(), output = new PassThrough(), lines = []
  output.on('data', (d) => lines.push(...String(d).trim().split('\n').map((l) => JSON.parse(l))))
  const rpc = new StdioRpc(input, output, () => { throw new Error('BAIT') })
  input.write('BAIT not json\n[1]\n{"jsonrpc":"2.0","method":"notifications/x"}\n{"jsonrpc":"2.0","id":7,"method":"x"}\n'); input.end()
  await rpc.closed; await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(lines.map((l) => [l.id, l.error.code]), [[null, -32700], [null, -32600], [7, -32603]])
  assert.ok(!JSON.stringify(lines).includes('BAIT'))
})
test('the copied content checks are byte for byte the shared ones, and the package has no dependencies', () => {
  const at = (p) => fs.readFileSync(new URL(`../../packages/${p}`, import.meta.url), 'utf8')
  assert.equal(at('companion-core/src/content-checks.mjs'), at('contracts/content-checks.mjs'))
  const pkg = JSON.parse(at('companion-core/package.json'))
  assert.ok(!pkg.dependencies && !pkg.optionalDependencies && !pkg.scripts)
})
test('the client matrix is generated from the evidence, with every untested combination off', () => {
  const csv = fs.readFileSync(new URL('../../reports/client-matrix.csv', import.meta.url), 'utf8')
  assert.equal(csv, matrix())
  const lines = csv.trim().split('\n')
  for (const l of lines.slice(1)) assert.equal(/,true,/.test(l), /,VERIFIED,/.test(l))
  assert.match(lines.at(-1), /^muse,unknown,other,BLOCKED,/)
})
test('the package is self-contained, and its hooks and server start only our own program', (t) => {
  const out = path.join(tempDir(t), 'dist'), { plugin, codex: other } = build(out)
  for (const dir of [plugin, other]) {
    assert.ok(fs.readFileSync(path.join(dir, 'companion/src/content-checks.mjs')).equals(fs.readFileSync(new URL('../../packages/contracts/content-checks.mjs', import.meta.url))))
    const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name))
    assert.ok(!files.some((f) => /testing|\.test\./.test(path.relative(dir, f))))
    for (const f of files.filter((x) => x.endsWith('.mjs'))) for (const [, from] of fs.readFileSync(f, 'utf8').matchAll(/(?:from|import\() ?'([^']+)'/g)) assert.ok(/^(node:|\.\.?\/)/.test(from) && (from.startsWith('node:') || path.resolve(path.dirname(f), from).startsWith(dir)), `${f}: ${from}`)
  }
  const hooks = JSON.parse(fs.readFileSync(path.join(plugin, 'hooks/hooks.json'), 'utf8')).hooks
  assert.deepEqual(Object.keys(hooks), claude.events)
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(other, 'hooks.json'), 'utf8')).hooks), codex.events)
  for (const h of Object.values(hooks).flat().flatMap((x) => x.hooks)) assert.equal(h.args[0], '${CLAUDE_PLUGIN_ROOT}/companion/bin/a2a-companion.mjs')
  build(out)                                                         // building again replaces the old one
  assert.throws(() => { fs.mkdirSync(path.join(out, 'x')); build(path.dirname(out)) }, /not empty/)
})
