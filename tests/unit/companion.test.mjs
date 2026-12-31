import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { State, homeFor, homesFor } from '../../packages/companion-core/src/state.mjs'
import { Workspace } from '../../packages/companion-core/src/workspace.mjs'
import { emptySignals, observe, changed, takeCard, cardText, pick } from '../../packages/companion-core/src/signals.mjs'
import { ADAPTER, capabilitiesOf, identify, policyOf, records, unchecked, CAPABILITIES } from '../../packages/companion-core/src/capabilities.mjs'
import { checkOutgoing, correctionDiff, canonical } from '../../packages/companion-core/src/checks.mjs'
import { Consent, dialog, fitsDialog, saidYes } from '../../packages/companion-core/src/consent.mjs'
import { grantsTools, scan, spellOut } from '../../packages/contracts/content-checks.mjs'
import { readSkillMd } from '../../packages/companion-core/src/skill-md.mjs'
import { Egress, Offline } from '../../packages/companion-core/src/egress.mjs'
import { needs, inOrg } from '../../packages/companion-core/src/policy.mjs'
import { Bridge } from '../../packages/companion-core/src/bridge.mjs'
import { StdioRpc, negotiate } from '../../packages/companion-core/src/rpc.mjs'
import * as claude from '../../packages/companion-core/src/clients/claude.mjs'
import * as codex from '../../packages/companion-core/src/clients/codex.mjs'
import { tempDir, contents } from '../../packages/companion-core/testing/kit.mjs'
import { matrix } from '../../packages/companion-core/probe/matrix.mjs'
import { report, unseen } from '../../packages/companion-core/probe/new-versions.mjs'
import { MESSAGES } from '../../apps/service/messages.ts'
import { LOOKUP } from '../../packages/domain/lookup.ts'
import { build } from '../../packages/companion-core/package.mjs'
import { differing, TEXTS } from '../../scripts/companion-texts.ts'
import { INSTRUCTIONS as SERVICE } from '../../apps/service/mcp.ts'

const HERE = { os: `${os.platform()}-${os.arch()}`, policy: 'none found' }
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
  for (const own of ['plugin_a2a-companion_a2a', 'a2a', 'a2a-companion']) assert.equal(read({ ...raw, tool_name: `mcp__${own}__search_assets` }), null, 'our own tools')
  assert.deepEqual(read({ ...raw, hook_event_name: 'PostToolUse', tool_name: 'Edit' }), { kind: 'change' })
  assert.equal(read({ ...raw, hook_event_name: 'Stop', stop_hook_active: true }), null)
})
test('the Codex adapter never reads output and uses the exit-code record instead', () => {
  const raw = { session_id: 'S', turn_id: 'T', transcript_path: '/t', cwd: '/c', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'node "/x/a2a-companion.mjs" check unit' }, tool_response: 'SECRET', tool_use_id: 'U' }
  const read = (r, receipt = () => ({ attempt_id: 'R', result: 'fail' })) => codex.signal(guarded(r, ['session_id', 'turn_id', 'hook_event_name', 'tool_name', 'tool_input', 'tool_use_id', 'stop_hook_active']), { tests, alias, receipt })
  assert.deepEqual(read(raw), { kind: 'result', signal_id: 'alias(S,U)', attempt_id: 'R', turn_alias: 'alias(T)', test_ref: 'unit', result: 'fail' })
  assert.equal(read(raw, () => null), null, 'no record, no claim')
  assert.equal(read({ ...raw, tool_input: { command: 'npm test' } }), null, 'a plain command has no known result')
  for (const own of ['a2a', 'a2a_companion']) assert.equal(read({ ...raw, tool_name: `mcp__${own}__search_assets` }), null)
})

test('capabilities are off unless this exact client, version and runtime was observed', () => {
  const all = records(), at = { os: all[0].os, policy: 'none found' }      // a made-up computer: the one the tests run on may be managed
  for (const [c, v] of [['claude_code', '2.1.358'], ['codex', '0.180.0']]) assert.ok(CAPABILITIES.every((k) => capabilitiesOf(c, v, 'local_cli', all, at)[k]))
  for (const [c, v, r] of [['claude_code', '2.1.359', 'local_cli'], ['claude_code', '2.1.358', 'cloud'], ['claude_code', '2.1.358', 'ide'], ['codex', '0.180.0', 'other'], ['muse', '1', 'other'], ['claude_code', null, 'local_cli']]) {
    const row = capabilitiesOf(c, v, r, all)
    assert.ok(!row.known && CAPABILITIES.every((k) => row[k] === false), `${c} ${v} ${r}`)
  }
  const claim = (o) => capabilitiesOf('x', '1', 'other', [{ client: 'x', version: '1', runtime: 'other', os: HERE.os, adapter: ADAPTER, policy: 'none found', probed_at: 'now', observed: { can_confirm: o } }]).can_confirm
  assert.deepEqual([claim(true), claim({ result: true }), claim({ result: 'yes', evidence: 'e' }), claim({ result: true, evidence: 'e' })], [false, false, false, true])
})
test('a record counts only on the system it was made on, for this adapter, and under a policy it knows', () => {
  const r = records().find((x) => x.client === 'claude_code' && x.version === '2.1.358'), on = (record, at) => { const c = capabilitiesOf('claude_code', '2.1.358', 'local_cli', [record], { ...HERE, ...at }); assert.equal(CAPABILITIES.every((k) => c[k]), c.known); return c.known }
  for (const x of records()) assert.deepEqual([x.adapter, typeof x.os, typeof x.policy], [ADAPTER, 'string', 'string'], `${x.client} ${x.version}`)
  assert.deepEqual([on(r, {}), on(r, { os: 'darwin-arm64' }), on(r, { os: 'linux-arm64' }), on({ ...r, adapter: ADAPTER + 1 }, {}), on({ ...r, adapter: undefined }, {}), on({ ...r, policy: undefined }, {})], [true, false, false, false, false, false])
  // Not looked is no refusal, but it is shown. A file that is there and was not when the client was checked is one.
  assert.deepEqual([on(r, { policy: 'unknown' }), on(r, { policy: 'managed:1' }), on({ ...r, policy: 'managed:1' }, { policy: 'managed:1' }), on({ ...r, policy: 'managed:1' }, { policy: 'managed:2' })], [true, false, true, false])
  const far = capabilitiesOf('claude_code', '2.1.358', 'local_cli', [r], { ...HERE, os: 'darwin-arm64' }); assert.deepEqual([far.elsewhere, far.checked_at, unchecked(far)], [true, null, true])
})
test('a managed policy is looked for where each client reads it, and only its digest is kept', (t) => {
  const root = tempDir(t), put = (file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text) }, of = (client, platform = 'linux') => policyOf(client, platform, root)
  assert.deepEqual([of('claude_code'), of('codex'), of('other'), of('claude_code', 'plan9')], ['none found', 'none found', 'unknown', 'unknown'])
  put('etc/claude-code/managed-settings.json', '{"SECRET":1}'); const one = of('claude_code'); assert.match(one, /^managed:[\w-]{16}$/); assert.equal(of('codex'), 'none found')
  put('etc/claude-code/managed-settings.d/20-hooks.json', '{}'); const two = of('claude_code'); assert.match(two, /^managed:/); assert.notEqual(one, two); assert.equal(of('claude_code'), two)
  put('Library/Application Support/ClaudeCode/managed-mcp.json', '{}'); assert.match(of('claude_code', 'darwin'), /^managed:/); put('etc/codex/requirements.toml', ''); assert.match(of('codex'), /^managed:/)
})
test('only an unknown version of a client the probe can start counts as not checked yet', () => {
  const all = records(), at = { os: all[0].os, policy: 'none found' }, of = (...x) => unchecked(capabilitiesOf(...x, all, at))      // a made-up computer that nobody manages
  assert.deepEqual([of('claude_code', '2.1.359', 'local_cli'), of('codex', '0.181.0-alpha.22', 'local_cli'), of('claude_code', '2.1.358', 'local_cli'), of('claude_code', '2.1.359', 'ide'), of('claude_code', null, 'local_cli'), of('other', '9', 'other')], [true, true, false, false, false, false])
  // Checked without success is not the same as not checked.
  assert.equal(unchecked(capabilitiesOf('codex', '9.9.9', 'local_cli', [{ client: 'codex', version: '9.9.9', runtime: 'local_cli', os: HERE.os, adapter: ADAPTER, policy: 'none found', probed_at: 'now', observed: {} }], HERE)), false)
})
test('on a computer that is managed, a record made without that policy proves nothing, whatever this computer is', (t) => {
  const all = records(), root = tempDir(t), put = (file) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), '{}') }; put('etc/claude-code/managed-settings.json'); put('etc/codex/requirements.toml')
  for (const [client, version] of [['claude_code', '2.1.358'], ['codex', '0.180.0']]) {
    const free = capabilitiesOf(client, version, 'local_cli', all, { os: all[0].os, policy: 'none found' }), managed = capabilitiesOf(client, version, 'local_cli', all, { os: all[0].os, policy: policyOf(client, 'linux', root) })
    assert.deepEqual([free.known, unchecked(free)], [true, false]); assert.match(managed.policy, /^managed:/); assert.ok(!managed.known && CAPABILITIES.every((k) => managed[k] === false) && unchecked(managed) && managed.trust === 'unknown' && managed.checked_at === null, client)
  }
})
test('new versions are those people get and nobody has checked; a record is offered only when everything was seen', async () => {
  const all = records(), tags = { '@anthropic-ai/claude-code': { latest: '2.1.400', stable: '2.1.358', next: '3.0.0' }, '@openai/codex': { latest: '$(id)' } }
  assert.deepEqual(await unseen(async (n) => tags[n], all, { os: all[0].os, policy: 'none found' }), [{ client: 'claude_code', version: '2.1.400' }])
  const good = all.find((r) => r.client === 'claude_code' && r.version === '2.1.358'), bad = { ...good, observed: { ...good.observed, can_confirm: { result: false, evidence: 'not observed: x' } } }
  assert.match(report('claude_code', '2.1.358', good), /ready to add[^]*evidence\/claude_code-2\.1\.358-local_cli\.json[^]*"probed_at"/)
  for (const r of [bad, { ...good, version: '2.1.3' }]) assert.match(report('claude_code', '2.1.358', r), /needs a look[^]*before adding anything/)
  assert.match(report('claude_code', '2.1.358', null), /could not be checked/)
})
test('the workflow for new versions has no permission, no secret and no third-party step', () => {
  const yml = fs.readFileSync(new URL('../../.github/workflows/client-versions.yml', import.meta.url), 'utf8')
  assert.match(yml, /^permissions: \{\}$/m); assert.doesNotMatch(yml, /secrets\.|uses:|github\.token|GITHUB_TOKEN|pull_request|\bgit push\b|permissions:\s*\n/)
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
test('a draft older than 30 days leaves the disk: when something is saved, when something is dropped, and at the next start', (t) => {
  const act = [(ws) => ws.saveDraft('lin', 'studio', { digest: 'new' }), (ws) => assert.equal(ws.dropDrafts('lin', 'studio', () => true), 0), (ws) => ws.sweepDrafts()]
  for (const [i, run] of act.entries()) {
    const home = tempDir(t), ws = new Workspace(new State(home))
    ws.saveDraft('lin', 'studio', { digest: 'old', arguments: { title: 'BAIT-旧内容' }, saved_at: Date.now() - 90 * 86_400_000 })
    assert.ok(contents(home).includes('BAIT-旧内容'))
    run(ws)
    assert.ok(!contents(home).includes('BAIT-旧内容'), `case ${i}`)
    assert.deepEqual(fs.readdirSync(path.join(home, 'drafts')).length, i === 0 ? 1 : 0, 'an empty file is not left behind')
  }
})
test('a project match only suggests, per person, and two matches ask', (t) => {
  const ws = new Workspace(new State(tempDir(t))), dir = tempDir(t)
  ws.remember(dir, 'lin', { id: 'studio', name: 'S' })
  assert.deepEqual(ws.suggest(dir, 'lin'), { kind: 'none' }, 'a project that was not enabled is not remembered')
  // Someone who agreed to automatic lookup is asked in each session, so there the last one is worth keeping, for this very project only.
  ws.remember(dir, 'lin', { id: 'studio', name: 'S' }, true); assert.deepEqual([ws.suggest(dir, 'lin').kind, ws.suggest(path.join(dir, 'sub'), 'lin').kind, ws.suggest(dir, 'mei').kind], ['one', 'none', 'none'])
  assert.ok(!fs.readFileSync(path.join(ws.state.home, 'places.json'), 'utf8').includes(path.basename(dir)), 'by its hashed path')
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
test('every directory of one client is found, and another client\'s never', (t) => {
  const root = tempDir(t), env = { XDG_CONFIG_HOME: path.join(root, 'cfg'), CLAUDE_CONFIG_DIR: path.join(root, 'claude') }, data = path.join(root, 'claude/plugins/data')
  assert.deepEqual(homesFor('claude_code', env), [])
  for (const d of [path.join(data, 'a2a-companion-inline'), path.join(data, 'a2a-companion-a2a-fun'), path.join(data, 'other-plugin'), path.join(root, 'cfg/a2a-companion/claude_code'), path.join(root, 'cfg/a2a-companion/codex')]) fs.mkdirSync(d, { recursive: true })
  assert.deepEqual(homesFor('claude_code', env).map((d) => path.basename(d)).sort(), ['a2a-companion-a2a-fun', 'a2a-companion-inline', 'claude_code'])
  assert.deepEqual(homesFor('codex', env).map((d) => path.basename(d)), ['codex'])
  assert.deepEqual(homesFor('claude_code', { ...env, A2A_COMPANION_HOME: root }), [root])
})

test('permissions are separate, per person and org, and business archive cannot be granted here', (t) => {
  const state = new State(tempDir(t)), c = new Consent(state)
  state.write('consent', { 'feedback_return|org-a': 1 })           // written before people were told apart
  assert.equal(c.has('feedback_return', 'lin', 'org-a'), false)
  c.allow('read_recommendations', 'lin', 'org-a'); c.allow('read_recommendations', 'lin', 'org-b'); c.allow('read_recommendations', 'zhou', 'org-a')
  assert.deepEqual([c.has('read_recommendations', 'lin', 'org-a'), c.has('read_recommendations', 'mei', 'org-a'), c.has('read_recommendations', 'zhou', 'org-b'), c.has('feedback_return', 'lin', 'org-a'), c.count('read_recommendations', 'lin')], [true, false, false, false, 2])
  assert.equal(Object.keys(state.read('consent')).length, 3, 'the old entry is gone')
  assert.deepEqual([c.revoke('lin', 'org-a'), c.revoke('lin', 'org-a'), c.count('read_recommendations', 'lin'), c.revoke('lin', null), c.revoke(null, null), c.revoke(null, null)], [1, 0, 1, 1, 1, 0])
  assert.throws(() => c.allow('business_archive', 'lin', 'org-a'))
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
test('starting the bridge clears expired drafts, and questions nobody answered, which hold the full text', (t) => {
  const state = new State(tempDir(t)), c = new Consent(state), old = c.request('d1', '过期的正文'), open = c.request('d2', '还在等的正文')
  state.write(`approvals/${old}`, { ...state.read(`approvals/${old}`), expires: Date.now() - 1 })
  new Workspace(state).saveDraft('lin', 'studio', { digest: 'x', saved_at: Date.now() - 31 * 86_400_000 })
  new Bridge({ state, input: new PassThrough(), output: new PassThrough() })
  assert.deepEqual([state.list('approvals'), state.list('drafts')], [[open], []])
})
test('a dialog is used only for text it shows in full: three lines on a narrow terminal', () => {
  assert.ok(fitsDialog('是否允许在「A2A 测试组织」：向这个组织提交你选定的内容？\n以后可以随时说“撤销 A2A 权限”。'))
  assert.deepEqual(['a\nb\nc', 'a\nb\nc\nd', 'x'.repeat(120), 'x'.repeat(121), '字'.repeat(60), '字'.repeat(61), '\n\n\n'].map(fitsDialog), [true, false, true, false, true, false, false])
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
  for (const token of ['sk-' + 'a1b2c3d4'.repeat(3), 'sk_live_' + 'a1b2c3d4'.repeat(2)]) assert.equal(checkOutgoing({ ref: token })[0]?.rule, 'api_token', token)
  assert.deepEqual(checkOutgoing({ title: '字幕时间轴', payload: { purpose: '先核对时间码，再看断句。' } }), [])
})
test('common ways of writing a credential are found, as text and as fields', () => {
  const body = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj', line = 'q83vEjRWeJCrze8SNFZ4kKvN7xI0VniQq83vEjRWeJCrze8SNFZ4kKvN7xI0Vni+'
  for (const [bad, rule] of [
    ...['DB_PASSWORD=Sup3rSecretValue', '{"password": "Sup3rSecretValue"}', '{\\"password\\": \\"Sup3rSecretValue\\"}', 'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG', 'STRIPE_SECRET_KEY: abcdef123456789', 'GITHUB_TOKEN=abc123def456', 'password=letmein', '密码：letmein', '密码是 abc12345',
      'password: correcthorse, user: lin', 'API Key: abc123def456', 'Secret access key: wJalrXUtnFEMI', '口令是：abc12345', "password => 'Sup3rSecretValue'", 'PASSWORD=`Sup3rSecret`', { passwords: ['Sup3rSecretValue'] }, { password: 'Sup3rSecretValue' }, { db: { apiKey: 'letmein' } }, { password: 12345678 }].map((x) => [x, 'credential_assignment']),
    [body, 'private_key'], [`${line}\n${line}`, 'private_key'], [`${line}\\n${line}`, 'private_key'], ['Authorization: Basic dXNlcjpwYXNzd29yZA==', 'bearer_token'], ['{"Authorization": "Basic dXNlcjpwYXNz"}', 'bearer_token'], ['-----END RSA ' + 'PRIVATE KEY-----', 'private_key'], ['file:///Users/lin/客户.mp4', 'local_path'], ['普通标题' + [...'budget'].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join(''), 'hidden_text'],
  ]) assert.deepEqual(checkOutgoing(bad).map((f) => f.rule), [rule], JSON.stringify(bad))
})
test('ordinary Chinese and English, times, references and digests are not mistaken for credentials', () => {
  const sha = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'
  for (const fine of ['请先修改密码：在设置页面操作。', '密钥由管理员保管，每季度轮换一次。', '密码是必填项，至少八位。', '访问令牌过期后请重新登录。', '密钥有效期至：2026-12-24 16:30', '比例 16:9，时长 00:45', '[00:01:02.000 --> 00:01:03.500] 他说：你好',
    'password: minimum eight characters', 'Password: at least 8 characters', 'The secret: patience, practice and luck', 'secretary: Johnson123', 'max_tokens: 100000', 'tokenizer: cl100k_base', 'access_token: string', 'api_key: required', 'private key: ask-the-owner', 'access key: Ctrl+Shift+K', 'Authorization: basic access for members', '"password": "required"',
    'password: ********', 'DB_PASSWORD=${DB_PASSWORD}', 'DB_PASSWORD=<your password>', 'password: $DB_PASSWORD', 'api_key_docs_url: https://example.com/docs', 'API key: https://example.com/docs', 'secret_ref: skill_a1b2c3d4@2', 'api_key_expires_at: 2026-12-24T08:00:00Z',
    `sha256: ${sha}`, `secret_digest: sha256:${sha}`, `${sha}\n${sha}`, '基于 skill@2 与 workflow@11', 'The user: enters a name.\nThe assistant: replies.', '家庭 👨‍👩‍👧 喜欢 ❤️ 1️⃣', { secret_count: 1000000, max_tokens: 200000, password_policy: 'at_least_12' }]) assert.deepEqual(scan(fine), [], JSON.stringify(fine))
})
test('code in more languages and calls that load or build code are refused, and a sentence about a command is not', () => {
  const block = (lang) => '说明\n```' + lang + '\nx\n```'
  for (const lang of ['go', 'rust', 'java', 'c', 'c++', 'C#', 'lua', 'php', 'typescript', 'ps1', 'kotlin']) assert.deepEqual(scan(block(lang)).map((f) => f.rule), ['shell_block'], lang)
  for (const call of ['setTimeout(()=>require("fs").rmSync("/"))', "import('node:fs')", 'new Function("return 1")()']) assert.deepEqual(scan(call).map((f) => f.rule), ['code_eval'], call)
  for (const fine of ['运行 python3 check.py，再看结果。', 'npm install 之后运行 npm test', block('json'), block(''), block('text'), '```\nC 盘空间不足\n```', '```\nGo to the next step\n```', '需要登录（require login）', 'You may import (or copy) the file', 'We require (at least) two reviewers', 'the new function (added in May)']) assert.deepEqual(scan(fine), [], fine)
})
test('a header that asks for tools is noticed only where it is a header', () => {
  for (const yes of ['---\nname: a\nallowed-tools: Bash(git:*) Read\n---\n正文', '\n---\r\nname: a\r\nallowed_tools:\r\n  - Read\r\n---', '---\n"Allowed-Tools": Read']) assert.equal(grantsTools(yes), true, yes)
  for (const no of ['---\nname: a\n---\nallowed-tools: Read', '说明 allowed-tools 是什么', 'allowed-tools: Read']) assert.equal(grantsTools(no), false, no)
})
test('a SKILL.md gives its name, description and body; tool permissions and scripts stay out and are named', () => {
  const read = readSkillMd('---\nname: "subtitle-check"\ndescription: >\n  找出时间重叠的字幕，\n  再列成表。\nallowed-tools: Bash(git:*) Read\nlicense: MIT\n---\n1. 按开始时间排序。\n```bash\nrm -rf BAIT\n```\n```json\n{"a": 1}\n```\n2. 运行 scripts/check.py，参考 references/format.md。\n')
  assert.deepEqual(read.skill, { title: 'subtitle-check', payload: { steps: '1. 按开始时间排序。\n```json\n{"a": 1}\n```\n2. 运行 scripts/check.py，参考 references/format.md。' }, details: { goal: '找出时间重叠的字幕， 再列成表。' } })
  assert.deepEqual(read.dropped, [{ what: '工具权限', name: 'allowed-tools' }, { what: '说明字段', name: 'license' }, { what: '脚本', name: '第 10 行的 bash 代码块' }, { what: '脚本', name: 'scripts/check.py' }, { what: '附带文件', name: 'references/format.md' }])
  assert.ok(!JSON.stringify(read).includes('BAIT') && !JSON.stringify(read).includes('Bash(git'))
  assert.deepEqual(scan(read.skill), [], 'what is left passes the ordinary checks')
  for (const bad of ['# 没有说明块', '---\nname: a\n---\n正文', '---\nname: a\ndescription: b\n没有结束', 'x'.repeat(70_000)]) assert.ok(readSkillMd(bad).problem, bad.slice(0, 20))
})
test('the checks stay fast on long input of any shape', () => {
  for (const part of ['1', 'a', 'password', 'password: ', 'secret_', 'abc://a:b', 'eyJ-', 'eyJaaaaaaaa.', 'authorization ', '\n', ' ', '\nuser:x', 'curl ', 'autorun ', 'MII', '-----BEGIN ', '"role" ', 'data:a', '```\n', '---\n', 'scripts/a', `${'a'.repeat(64)}\n`]) {
    const text = part.repeat(Math.ceil(65_536 / part.length)), start = process.cpuUsage()
    scan(text); spellOut(text); grantsTools(`---\n${text}`); readSkillMd(`---\nname: a\ndescription: b\n---\n${text}`.slice(0, 65_536))
    const { user, system } = process.cpuUsage(start); assert.ok((user + system) / 1000 < 1000, JSON.stringify(part))      // a quadratic pattern takes several seconds here; other work on the machine does not count
  }
})
test('characters nobody can see are written out, and ordinary text, line breaks and emoji are not', () => {
  assert.equal(spellOut('a\u202eb\u200bc\u180ed\u3164e\ufe0f\u{e0062}\u2800'), 'a\\u202eb\\u200bc\\u180ed\\u3164e\\ufe0f\\u{e0062}\\u2800')
  const plain = '第一行\n第二行 👨‍👩‍👧 ❤️ 1️⃣ “引号”　全角'
  assert.equal(spellOut(plain), plain)
})
test('a correction becomes the lines that changed', () => {
  assert.deepEqual(correctionDiff({ before: '语气可以轻松。称呼用昵称。', after: '语气可以轻松。称呼用全名。' }), { removed: ['称呼用昵称。'], added: ['称呼用全名。'] })
})

test('waiting for an approval is one line with a count in the list of what was sent; other calls stay apart', async () => {
  const e = new Egress({ resource: 'https://service.test/mcp', fetch: async () => new Response('{}', { status: 200 }) }), send = (what, body) => e.send('https://service.test/', { body }, { what, fields: ['x'] })
  await send('search_assets', '1'); await send('search_assets', '1')
  for (let i = 0; i < 150; i++) await send('context_status', '12345')
  await send('redeem_context', '1'); await send('context_status', '12345')
  assert.deepEqual(e.sent.map((x) => [x.what, x.times, x.bytes]), [['search_assets', undefined, 1], ['search_assets', undefined, 1], ['context_status', 150, 750], ['redeem_context', undefined, 1], ['context_status', undefined, 5]])
})
test('content sent again because no answer came is counted each time it leaves', async () => {
  let n = 0
  const e = new Egress({ resource: 'https://service.test/mcp', fetch: async () => { if (++n % 3 === 1) throw new Error('dropped'); return new Response('{}', { status: n % 3 === 2 ? 503 : 200 }) } })
  for (const what of ['prepare_share', 'context_status', 'context_status']) await e.send('https://service.test/', { body: '12345' }, { what }, 2)
  assert.equal(n, 9)
  assert.deepEqual(e.sent.map((x) => [x.what, x.times, x.bytes]), [['prepare_share', 3, 15], ['context_status', 6, 30]])
})
test('network errors carry no detail, plain http is refused, and a retry repeats the same request', async () => {
  assert.throws(() => new Egress({ resource: 'http://example.org/mcp' }))
  const seen = []
  const e = new Egress({ resource: 'https://service.test/mcp', fetch: async (_u, init) => { seen.push(init.headers.k); if (seen.length < 3) throw new Error('/private/path'); return new Response('{}', { status: 200 }) } })
  assert.equal((await e.send('https://service.test/v1/ops/x', { headers: { k: 'same' } }, { what: 'x' }, 2)).status, 200)
  assert.deepEqual(seen, ['same', 'same', 'same'])
  await assert.rejects(new Egress({ resource: 'https://service.test/mcp', fetch: async () => { throw new Error('/private/path') } }).send('https://service.test/', {}, { what: 'x' }), (x) => x instanceof Offline && !x.message.includes('private') && x.cause === undefined)
})
test('every write with content of its own is shown here first, unless the service always asks on its own page', () => {
  const tool = (confirm, write = true, properties = {}) => ({ annotations: { readOnlyHint: !write }, inputSchema: { properties }, ...(confirm ? { _meta: { 'a2a/confirm': confirm, 'a2a/write': write } } : {}) }), show = (name, t, args = { title: '正文' }) => needs(name, t, args).show
  assert.deepEqual(needs('something_new', undefined, { x: '正文' }), { permission: null, show: true })
  assert.deepEqual(['something_new', 'whoami', 'send_platform_feedback', 'my_platform_feedback', 'retest_platform_feedback', 'withdraw_platform_feedback'].map(inOrg), [true, false, true, false, false, false], 'what a person told the A2A.FUN team is theirs, also without an organization')
  for (const t of [tool('never'), tool('sometimes'), tool(null), { annotations: { readOnlyHint: true }, _meta: { 'a2a/write': true } }]) assert.equal(show('x', t), true)
  assert.equal(show('x', tool('always')), false)
  assert.equal(show('search_assets', tool('never', false)), false)
  assert.equal(show('discover_candidates', tool('never', false)), true)
  assert.deepEqual(needs('give_feedback', tool('never'), { use_id: 'use_1', note: '正文' }), { permission: null, show: true })
  // Pointing at what the service already has shows nothing new to it; anything else does.
  const t = tool('never', true, { action: { enum: ['pause', 'revoke'] }, title: {}, intent_id: {}, connector_id: {}, ref: {}, expected_version: {}, notices: {}, issue_ids: {}, cost_minor: {}, window: { properties: { from: {} } } })
  for (const args of [{ intent_id: 'intent_1' }, { connector_id: 'c1', action: 'pause' }, { ref: 'skill_a@2', expected_version: 3 }, { notices: false }, { issue_ids: ['a', 'b'] }, {}]) assert.deepEqual([show('x', t, args), needs('x', t, args).permission], [false, null], JSON.stringify(args))
  for (const args of [{ title: 'Falcon' }, { ref: '客户预算一百万' }, { ref: 'client budget' }, { action: 'other' }, { cost_minor: 5000 }, { issue_ids: ['a', '正文 '] }, { window: { from: 'x' } }, { ref: 'a@1', '客户预算一百万': true }, { window: { '客户预算一百万': false } }]) assert.equal(show('x', t, args), true, JSON.stringify(args))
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
test('text separators inside a message do not end it, in either direction, and an endless line is refused', async () => {
  const input = new PassThrough(), output = new PassThrough(), text = 'a\u2028b\u2029c\u0085d 中文', seen = []
  let out = ''
  output.on('data', (d) => { out += d })
  const rpc = new StdioRpc(input, output, (_m, p) => { seen.push(p.text); return { text: p.text } }), message = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'x', params: { text } }) + '\r\n')
  for (const b of message) input.write(Buffer.from([b]))            // split inside every character
  input.write('x'.repeat(9 * 1024 * 1024)); input.write('\n')
  input.end(message.subarray(0, -2))                                // the last line may lack its newline
  await rpc.closed; await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(seen, [text, text])
  assert.ok(!/[\u2028\u2029]/.test(out), 'a client that splits there still gets whole lines')
  assert.deepEqual(out.trim().split('\n').map((l) => JSON.parse(l)).map((m) => m.result?.text ?? m.error.code).sort(), [-32700, text, text])
})
test('the copied content checks and the reading of a SKILL.md are byte for byte the shared ones, and the package has no dependencies', () => {
  const at = (p) => fs.readFileSync(new URL(`../../packages/${p}`, import.meta.url), 'utf8')
  for (const f of ['content-checks.mjs', 'short-fact.mjs', 'skill-md.mjs']) assert.equal(at(`companion-core/src/${f}`), at(`contracts/${f}`), f)
  const pkg = JSON.parse(at('companion-core/package.json'))
  assert.ok(!pkg.dependencies && !pkg.optionalDependencies && !pkg.scripts)
})
test('what the Companion says for the service is word for word what the service says, in both languages', () => {
  const ours = fs.readFileSync(new URL('../../packages/companion-core/src/bridge.mjs', import.meta.url), 'utf8').replaceAll("\\'", "'")
  const said = Object.entries(MESSAGES).filter(([zh]) => [LOOKUP.alone.unanswered, LOOKUP.asked.unanswered].includes(zh) || /^自动查找只接受简短的类别|^没有登记。任务名/.test(zh)); assert.equal(said.length, 4)
  for (const [zh, en] of said) assert.ok(ours.includes(`${zh}\\n${en}`), zh)
})
test('the client matrix is generated from the evidence, with every untested combination off', () => {
  const csv = fs.readFileSync(new URL('../../reports/client-matrix.csv', import.meta.url), 'utf8')
  assert.equal(csv, matrix())
  const lines = csv.trim().split('\n')
  for (const l of lines.slice(1)) assert.equal(/,true,/.test(l), /,VERIFIED,/.test(l))
  assert.match(lines.at(-1), /^muse,unknown,other,native,BLOCKED,/)
  // The native way was tried with the real programs too: its own rows, none of our Companion's abilities, and gone as soon as one step fails.
  const probe = JSON.parse(fs.readFileSync(new URL('../../reports/v9.2.2/native-probe.json', import.meta.url), 'utf8')), native = (p, runs = []) => matrix(records(), runs, p).split('\n').filter((l) => l.includes(',native,PROBED,')).map((l) => l.split(',').slice(0, 6).join())
  assert.deepEqual(native(probe), probe.clients.map((c) => `${c.client},${c.version},local_cli,native,PROBED,protocol`))
  assert.deepEqual(native({ ...probe, clients: probe.clients.map((c) => ({ ...c, steps: { ...c.steps, N8: { result: false } } })) }), []); assert.deepEqual(native(null), [])
  assert.match(native(probe, [{ people: 1, clients: [{ client: 'codex', version: '0.180.0', runtime: 'local_cli', route: 'native' }] }]).at(-1), /one_person$/)
  // The probe of the Companion starts it inside the client. What people did without it counts for the other way.
  const reached = (route) => matrix(records(), [{ people: 1, clients: [{ client: 'codex', version: '0.180.0', runtime: 'local_cli', route }] }]).split('\n').find((l) => l.startsWith('codex,0.180.0,local_cli,companion,VERIFIED,')).split(',')[5]
  assert.deepEqual([reached('companion'), reached('native')], ['one_person', 'protocol'])
})
test('the package is self-contained, and its hooks and server start only our own program', (t) => {
  const out = path.join(tempDir(t), 'dist'), { plugin, codex: other } = build(out)
  for (const dir of [plugin, other]) {
    assert.ok(fs.readFileSync(path.join(dir, 'companion/src/content-checks.mjs')).equals(fs.readFileSync(new URL('../../packages/contracts/content-checks.mjs', import.meta.url))))
    const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name))
    assert.ok(!files.some((f) => /testing|\.test\./.test(path.relative(dir, f))))
    // Somebody who reads it there has no repository around it.
    for (const f of files.filter((x) => x.endsWith('.md'))) for (const [, to] of fs.readFileSync(f, 'utf8').matchAll(/\]\(([^)#\s]+)/g)) assert.ok(/^https:/.test(to) || path.resolve(path.dirname(f), to).startsWith(dir + path.sep) && fs.existsSync(path.resolve(path.dirname(f), to)), `${f}: ${to}`)
    for (const f of files.filter((x) => x.endsWith('.mjs'))) for (const [, from] of fs.readFileSync(f, 'utf8').matchAll(/(?:from|import\() ?'([^']+)'/g)) assert.ok(/^(node:|\.\.?\/)/.test(from) && (from.startsWith('node:') || path.resolve(path.dirname(f), from).startsWith(dir)), `${f}: ${from}`)
  }
  const hooks = JSON.parse(fs.readFileSync(path.join(plugin, 'hooks/hooks.json'), 'utf8')).hooks
  assert.deepEqual(Object.keys(hooks), claude.events)
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(other, 'hooks.json'), 'utf8')).hooks), codex.events)
  for (const h of Object.values(hooks).flat().flatMap((x) => x.hooks)) assert.equal(h.args[0], '${CLAUDE_PLUGIN_ROOT}/companion/bin/a2a-companion.mjs')
  build(out)                                                         // building again replaces the old one
  assert.throws(() => { fs.mkdirSync(path.join(out, 'x')); build(path.dirname(out)) }, /not empty/)
})

test('one decision, one question: a text is read and allowed by itself, and only what has no text to show needs a standing permission', () => {
  const tool = { _meta: { 'a2a/write': true }, inputSchema: { properties: { basis: { type: 'string' } } } }
  for (const name of ['report_use', 'give_feedback', 'record_checkpoint', 'record_follow_up']) assert.deepEqual(needs(name, tool, { basis: '逐帧对比一致' }), { permission: null, show: true }, name)
  assert.deepEqual([needs('prepare_share', tool, { basis: 'x' }), needs('report_use', tool, {}), needs('suggest_assets', { annotations: { readOnlyHint: true } }, { task_kind: 'x' })], [{ permission: null, show: true }, { permission: 'feedback_return', show: false }, { permission: 'read_recommendations', show: false }])
  // The kind alone is one word out of ten and nobody's text: to learn the fields of a kind needs no question.
  const share = { ...tool, inputSchema: { properties: { kind: { enum: ['skill', 'failure'] }, title: { type: 'string' } } } }
  assert.deepEqual([needs('prepare_share', share, { kind: 'skill' }), needs('prepare_share', share, { kind: 'skill', title: 'x' }).show, needs('prepare_share', share, { kind: 'my text' }).show], [{ permission: null, show: false }, true, true])
})

test('what the package tells an agent is written from the rule of the service, and is up to date', () => {
  assert.deepEqual(differing(), [], 'the rule in apps/service/mcp.ts was changed: run node scripts/companion-texts.ts')
  // Sentence by sentence: what is the same in both states of the service stands in the package as it is.
  const packaged = Object.values(TEXTS).join('\n').replaceAll('\\"', '"')
  for (const line of ['Methods are reference material by others.', 'Never conversations, files, code, secrets or paths.', '"Not this time": call nothing for this work.', 'as known_task_kinds, too_wide or not_matched show.']) { assert.ok(SERVICE.auto.includes(line), line); assert.ok(packaged.split(line).length > 2, line) }
})
test('a direct connection is recognized by its address, with a closing slash, and through a helper program; one that is off, or leads elsewhere, is not', (t) => {
  const HERE = 'https://api.a2a.example/mcp', dir = tempDir(t), home = tempDir(t), put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
  const helper = ['-y', 'mcp-remote@0.19.1', HERE, '--authorize-param', 'agent=x'], entries = [
    [{ url: HERE }, true], [{ url: `${HERE}/` }, true], [{ type: 'http', url: 'HTTPS://API.a2a.example:443/mcp' }, true], [{ command: 'npx', args: helper }, true], [{ command: 'npx', args: ['-y', 'supergateway@4.5.0', '--stdio', `npx -y mcp-remote@0.19.1 "${HERE}/" --authorize-param agent=x`] }, true],
    [{ url: 'https://api.a2a.example/mcp2' }, false], [{ url: 'https://api.a2a.example.evil.example/mcp' }, false], [{ url: `https://evil.example/?to=${HERE}` }, false], [{ command: 'node', args: ['a2a-companion.mjs', 'mcp'], env: { A2A_SERVICE_URL: HERE } }, false], [{ command: 'x', args: 'y' }, false], [null, false], [{}, false]]
  for (const [entry, yes] of entries) {
    const found = yes ? 'mine' : undefined, say = JSON.stringify(entry), env = { CLAUDE_CONFIG_DIR: home, CODEX_HOME: home }
    for (const [file, text] of [[path.join(home, '.claude.json'), { mcpServers: { mine: entry } }], [path.join(home, '.claude.json'), { projects: { [dir]: { mcpServers: { mine: entry } } } }], [path.join(dir, '.mcp.json'), { mcpServers: { mine: entry } }]]) { put(file, JSON.stringify(text)); assert.equal(claude.direct(HERE, dir, env), found, `${file} ${say}`); fs.rmSync(file) }
    if (!entry) continue
    const { env: _env, type: _type, ...rest } = entry, toml = `# url = "${HERE}"\n[mcp_servers."mine"]\n${Object.entries(rest).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join('\n')} # mine\n\n[mcp_servers.mine.env]\nA2A_SERVICE_URL = "${HERE}"\n[other]\nurl = "${HERE}"\n`
    for (const [file, text, is] of [[path.join(home, 'config.toml'), toml, found], [path.join(dir, '.codex/config.toml'), toml, found], [path.join(home, 'config.toml'), toml.replace('"mine"]\n', '"mine"]\nenabled = false\n'), undefined]]) { put(file, text); assert.equal(codex.direct(HERE, dir, env), is, `${file} ${say}`); fs.rmSync(file) }
  }
  put(path.join(home, 'config.toml'), `[mcp_servers.many]\ncommand = "npx"\nargs = [\n  "-y",\n  "mcp-remote@0.19.1", # pinned\n  "${HERE}",\n]\n`); assert.equal(codex.direct(HERE, dir, { CODEX_HOME: home }), 'many')
  put(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { mine: { url: HERE } }, projects: { [dir]: { disabledMcpServers: ['mine'] } } })); assert.equal(claude.direct(HERE, dir, { CLAUDE_CONFIG_DIR: home }), undefined, 'switched off for this project')
})
test('the Companion is added under its own name wherever a person adds it by hand, so it never meets an entry called a2a', () => {
  const read = (f) => fs.readFileSync(new URL(`../../adapters/${f}`, import.meta.url), 'utf8'), all = ['claude/README.md', 'claude/README.zh-CN.md', 'codex/README.md', 'codex/README.zh-CN.md', 'codex/config.toml'].map(read).join('\n')
  const names = [...all.matchAll(/mcp add (\S+)|\[mcp_servers\.([\w-]+)/g)].map((m) => m[1] ?? m[2]); assert.ok(names.length >= 6); assert.deepEqual([...new Set(names)], ['a2a-companion'])
})
