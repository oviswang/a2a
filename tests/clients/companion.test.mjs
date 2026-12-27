/** The real bridge and hook processes against a stub service that keeps every byte it receives. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { Consent } from '../../packages/companion-core/src/consent.mjs'
import { State } from '../../packages/companion-core/src/state.mjs'
import { BESIDE, INSTRUCTIONS } from '../../packages/companion-core/src/bridge.mjs'
import { BIN, startStub, openSession, hook, run, tempDir, contents, until, CLAUDE, CODEX, UNKNOWN } from '../../packages/companion-core/testing/kit.mjs'

const CLIENTS = [['claude_code', CLAUDE], ['codex', CODEX]]
const TRACE = new URL('../../packages/companion-core/testing/fs-trace.mjs', import.meta.url).href
const SHARE = { title: '重复提醒的判断', payload: { purpose: '先区分动作是否完成、角色是否知情和情境是否改变。' } }
const TEST = { ref: 'unit', command: 'npm test' }
const yes = (n) => Array(n).fill(true)
/** Any trace of a value: itself, JSON-escaped, or a digest of it in a common encoding. */
const traces = (v) => [v, JSON.stringify(v).slice(1, -1), ...['sha256', 'sha1', 'md5'].flatMap((h) => ['hex', 'base64', 'base64url'].map((e) => createHash(h).update(v).digest(e)))]
const assertAbsent = (text, values, where) => { for (const v of values) for (const x of traces(v)) assert.ok(!text.includes(x), `found private content in ${where}`) }

async function signedIn(t, client = CLAUDE, o = {}) {
  const service = o.service ?? await startStub(t), home = o.home ?? tempDir(t), project = o.project ?? tempDir(t)
  const s = openSession(t, { home, project, service, client, ...o })
  await s.signIn()
  return { s, service, home, project }
}
const bash = (client, s, n, passed, extra = {}) => client === 'claude_code'
  ? { session_id: s.session, prompt_id: 'p1', transcript_path: '/nowhere', cwd: '/', hook_event_name: passed ? 'PostToolUse' : 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: TEST.command }, tool_use_id: `u${n}`, ...extra }
  : { session_id: s.session, turn_id: 'p1', transcript_path: '/nowhere', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'a2a-companion check unit' }, tool_response: 'x', tool_use_id: `u${n}`, ...extra }
const edit = (client, s, n) => ({ ...bash(client, s, `e${n}`, true), tool_name: client === 'codex' ? 'apply_patch' : 'Edit', tool_input: {} })
const stop = (s, turn = 'p1') => ({ session_id: s.session, prompt_id: turn, turn_id: turn, hook_event_name: 'Stop', stop_hook_active: false })
/** Org session with local reminders on, and a way to deliver events the way the client does. */
async function reminding(t, name, client) {
  const c = await signedIn(t, client, { answers: [...yes(1)] })
  await c.s.call('companion_enable', { tests: [{ ref: 'unit', command: name === 'codex' ? 'node -e "process.exit(process.env.OK?0:1)"' : TEST.command }] })
  await c.s.call('select_org', { org_id: 'studio' })
  const send = async (p) => { const r = await hook(name, { cwd: c.project, ...p }, c); assert.deepEqual([r.code, r.err], [0, '']); return r.out ? JSON.parse(r.out).systemMessage : null }
  // Codex gives no result, so its check command records the exit code first.
  const attempt = async (n, passed, extra) => { if (name === 'codex') await run(['check', 'unit', '--client', 'codex'], { home: c.home, cwd: c.project, env: passed ? { OK: '1' } : {} }); return send(bash(name, c.s, n, passed, extra)) }
  const signals = () => { const f = fs.readdirSync(path.join(c.home, 'signals')).filter((x) => x.endsWith('.json')); return JSON.parse(fs.readFileSync(path.join(c.home, 'signals', f[0]), 'utf8')) }
  return { ...c, send, attempt, signals }
}

for (const [name, client] of CLIENTS) {
  test(`[C02] ${name}: with MCP only, search and sharing work and nothing claims to notice local activity`, async (t) => {
    const { s, service, home, project } = await signedIn(t, client, { answers: yes(2) })
    await s.call('select_org', { org_id: 'studio' })
    assert.deepEqual((await s.call('search_assets', { query: '重复提醒' })).items, [{ ref: 'asset:a@1', org: 'studio' }])
    const p = await s.call('prepare_share', SHARE)
    assert.equal(p.status, 'confirmation_required')
    assert.equal((await s.call('commit_share', { intent_id: p.intent_id })).status, 'submitted')
    assert.deepEqual(service.proposals, [{ org: 'studio', ...SHARE }])
    const status = await s.call('companion_status')
    assert.match(status.reminders, /未启用.*手动/)
    assert.equal(status.permissions.project_discovery.allowed, false)
    // Even if the client still fires its events, the switched-off extension stays silent and keeps nothing.
    for (const e of [bash(client === CODEX ? 'codex' : 'claude_code', s, 1, false), stop(s)]) assert.deepEqual(await hook(name, { cwd: project, ...e }, { home, project }), { code: 0, out: '', err: '' })
    assert.ok(!fs.existsSync(path.join(home, 'signals')))
    assert.ok(!/已启用|正在留意|自动发现/.test(JSON.stringify([status, await s.tools()]) + s.out))
  })

  test(`[C08] ${name}: the same failure delivered three times counts once; three real failures are one issue with three attempts`, async (t) => {
    const { send, attempt, signals, s } = await reminding(t, name, client)
    await attempt(1, false); await send(bash(name, s, 1, false)); await send(bash(name, s, 1, false))
    assert.deepEqual(signals().issues.map((i) => i.attempts.length), [1])
    await attempt(2, false); await attempt(3, false)
    assert.deepEqual(signals().issues.map((i) => i.attempts.length), [3])
    assert.equal(new Set(signals().issues[0].attempts.map((a) => a.attempt_id)).size, 3)
    assert.match(await send(stop(s)), /已失败 3 次/)
  })

  test(`[C09] ${name}: fail to pass gives one card at most, silence for the same version, and no event about ignoring it`, async (t) => {
    const { send, attempt, s, service } = await reminding(t, name, client)
    const before = service.requests.length
    await attempt(1, false); await send(edit(name, s, 1)); await attempt(2, true)
    assert.match(await send(stop(s)), /由失败变为通过/)
    assert.equal(await send(stop(s)), null, 'the same turn again')
    await attempt(3, false, { prompt_id: 'p2', turn_id: 'p2' }); await attempt(4, true, { prompt_id: 'p2', turn_id: 'p2' })
    assert.equal(await send(stop(s, 'p2')), null, 'a later turn at the same version')
    assert.equal(service.requests.length, before, 'ignoring a card left the machine silent')
    await send(edit(name, s, 2)); await attempt(5, false); await attempt(6, true)
    assert.equal(await send(stop(s)), null, 'a turn that already had its card gets no second one, not even for a new version')
    assert.match(await send(stop(s, 'p3')), /由失败变为通过/, 'a new version may be mentioned')
  })
}

test('[C04] plugin in personal mode: an edit with sensitive values leaves nothing for the org, by network or in anything that could be sent', async (t) => {
  const bait = { secret: 'BAIT-token-7f3a9c', file: 'BAIT-客户合同.txt', path: '/home/lin/BAIT-private', output: 'BAIT-output-88', prompt: 'BAIT-提示词' }, values = Object.values(bait)
  const { s, service, home, project } = await signedIn(t, CLAUDE, { answers: yes(1) })
  await s.call('companion_enable', { tests: [TEST] })
  const before = service.requests.length, events = [
    { hook_event_name: 'UserPromptSubmit', prompt: bait.prompt }, { hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: `${bait.path}/${bait.file}`, new_string: bait.secret }, tool_response: { originalFile: bait.output } },
    { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: `TOKEN=${bait.secret} npm test` }, tool_response: { stdout: bait.output } }, { hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: TEST.command }, error: bait.output },
    { hook_event_name: 'Stop', last_assistant_message: bait.output }]
  for (const [i, e] of events.entries()) {
    const r = await hook('claude_code', { session_id: s.session, prompt_id: 'p', transcript_path: `${bait.path}/t.jsonl`, cwd: project, tool_use_id: `u${i}`, ...e }, { home, project })
    assert.deepEqual([r.code, r.out, r.err], [0, '', ''])
  }
  for (const [tool, args] of [['prepare_share', { title: bait.secret, payload: {} }], ['search_assets', { query: bait.output }], ['report_use', { ref: bait.file }], ['discover_candidates', { summary: bait.prompt }]]) assert.equal((await s.call(tool, args)).code, 'ORG_NOT_SELECTED')
  assert.equal(service.requests.length, before)
  assertAbsent(service.all(), values, 'requests')
  assertAbsent(s.err, values, 'the error stream')
  assertAbsent(contents(home), values, 'local state, cache and queue')
  assert.ok(!fs.existsSync(path.join(home, 'signals')), 'no trail of what happened')
  await s.close()
  assert.equal(service.requests.length, before, 'closing says nothing either')
})

test('[C05] two orgs match the same project and the person declines: no default, no remote search, no binding', async (t) => {
  const service = await startStub(t), home = tempDir(t), project = tempDir(t)
  for (const org of ['studio', 'guild']) {
    const { s } = await signedIn(t, CLAUDE, { service, home, project, answers: yes(1) })
    await s.call('companion_enable', { tests: [TEST] })
    assert.equal((await s.call('select_org', { org_id: org })).status, 'bound')
    await s.close()
  }
  const { s } = await signedIn(t, CLAUDE, { service, home, project })
  // Asked, the person says no on the trusted page.
  service.autoApprove = false
  assert.equal((await s.call('select_org', { org_id: 'studio' })).status, 'approval_required')
  ;[...service.bindings.values()].at(-1).status = 'denied'
  assert.equal((await s.call('select_org', { org_id: 'studio' })).code, 'CONFLICT')
  assert.equal(service.contexts.size, 0, 'nothing was bound')
  const before = service.requests.length, status = await s.call('companion_status')
  assert.deepEqual([status.workspace, status.org_name, status.suggestion.kind, status.suggestion.orgs.map((o) => o.name)], ['personal', null, 'ask', ['Studio', 'Guild']])
  for (const [tool, args] of [['search_assets', { query: 'x' }], ['suggest_assets', { task_kind: 'x' }], ['prepare_share', SHARE]]) {
    const r = await s.call(tool, args)
    assert.deepEqual([r.code, r.workspace, r.suggestion.kind], ['ORG_NOT_SELECTED', 'personal', 'ask'])
  }
  await s.close()
  assert.equal(service.requests.length, before)
})

test('an offline draft survives switching org and reconnecting, unsent, in its own partition, and the old authorization is dead', async (t) => {
  const { s, service, home, project } = await signedIn(t, CLAUDE, { answers: yes(2) })
  await s.call('select_org', { org_id: 'studio' })
  const oldContext = [...service.contexts.keys()][0]
  service.down = true
  const r = await s.call('prepare_share', SHARE)
  assert.equal(r.code, 'OFFLINE')
  assert.ok(r.draft_id)
  assert.equal((await s.call('select_org', { org_id: 'guild' })).code, 'NEW_SESSION_REQUIRED')
  const closed = await s.call('close_context')
  assert.deepEqual([closed.status, closed.service_informed], ['closed', false], 'the person is told it is not over on the other side')
  await s.close()
  assert.ok(service.contexts.has(oldContext) && !contents(home).includes(oldContext), 'the service missed it, and the handle is not on disk')
  service.down = false

  const other = (await signedIn(t, CLAUDE, { service, home, project, answers: yes(9) })).s
  await other.call('select_org', { org_id: 'guild' })
  assert.ok(!service.contexts.has(oldContext), 'the old session was ended')
  const order = service.requests.map((r) => r.url.split('/').at(-1))
  assert.ok(order.indexOf('end_left_context') < order.lastIndexOf('redeem_context'), 'before the new one began')
  assert.deepEqual((await other.call('companion_status')).drafts, [], 'invisible from the other org')
  assert.equal((await other.call('companion_preview', { draft_id: r.draft_id })).code, 'NOT_FOUND')
  await other.close()

  const back = (await signedIn(t, CLAUDE, { service, home, project, answers: [false] })).s
  assert.deepEqual((await back.call('companion_status')).drafts, [], 'invisible before the org is chosen again')
  await back.call('select_org', { org_id: 'studio' })
  assert.equal((await back.call('companion_status')).drafts[0].draft_id, r.draft_id)
  assert.deepEqual(service.proposals, [], 'nothing was sent by reconnecting')
  const seen = (await back.call('companion_preview', { draft_id: r.draft_id })).content
  assert.deepEqual(seen, SHARE)
  assert.equal((await back.call('prepare_share', seen)).status, 'kept_local', 'the old approval does not carry over')
  assert.deepEqual(service.proposals, [])
  back.answers.push(true)
  assert.equal((await back.call('prepare_share', seen)).status, 'confirmation_required')
  assert.deepEqual(service.proposals, [{ org: 'studio', ...SHARE }])
  assert.deepEqual((await back.call('companion_status')).drafts, [])
  assert.ok(!service.requests.some((q) => q.body.includes(SHARE.title) && service.contexts.get(q.headers['a2a-context']) === 'guild'))
})
test('an answer lost on the way is retried with the same key and counts once', async (t) => {
  const { s, service } = await signedIn(t, CLAUDE, { answers: yes(2) })
  await s.call('select_org', { org_id: 'studio' })
  service.dropAfter = 'prepare_share'
  assert.equal((await s.call('prepare_share', SHARE)).status, 'confirmation_required')
  const sent = service.named('prepare_share')
  assert.equal(sent.length, 2)
  assert.equal(new Set(sent.map((r) => r.headers['idempotency-key'])).size, 1)
  assert.equal(service.proposals.length, 1)
})

test('[C07] a selected correction: only that fragment is used and no log, transcript or source is opened', async (t) => {
  const service = await startStub(t), home = tempDir(t), project = tempDir(t), trace = path.join(tempDir(t), 'trace'), bait = 'BAIT-整段对话'
  const transcript = path.join(project, 'transcript.jsonl')
  fs.writeFileSync(transcript, bait); fs.writeFileSync(path.join(project, 'source.txt'), bait); fs.writeFileSync(trace, '')
  const env = { NODE_OPTIONS: `--import ${TRACE}`, TRACE_FILE: trace }
  const { s } = await signedIn(t, CLAUDE, { service, home, project, env, answers: yes(3) })
  await s.call('companion_enable', { tests: [TEST] })
  await s.call('select_org', { org_id: 'studio' })
  for (const e of [bash('claude_code', s, 1, false, { transcript_path: transcript }), { ...stop(s), transcript_path: transcript }]) await hook('claude_code', e, { home, project, env })
  const r = await s.call('companion_preview', { correction: { before: '称呼可以用昵称。', after: '称呼要用全名。', reason: '客户要求' } })
  assert.deepEqual([r.status, r.content], ['local_preview', { rule_diff: { removed: ['称呼可以用昵称。'], added: ['称呼要用全名。'] }, reason: '客户要求' }])
  const lines = fs.readFileSync(trace, 'utf8').trim().split('\n').map((l) => JSON.parse(l)), core = path.resolve(import.meta.dirname, '../../packages/companion-core')
  const opened = lines.filter(([w]) => w === 'read').map(([, p]) => p.replace(/^file:\/\//, ''))
  assert.ok(opened.some((p) => p.startsWith(home)), 'the trace works')
  // Two places outside are looked at: whether an organization's rules for the client lie on this computer, and whether the project's own list of connections leads to the same service. Exactly these names, nothing below or beside them.
  const rules = os.platform() === 'linux' ? ['/etc/claude-code/managed-mcp.json', '/etc/claude-code/managed-settings.d', '/etc/claude-code/managed-settings.json'] : [], elsewhere = opened.filter((p) => !p.startsWith(home) && !p.startsWith(core) && !/\/a2a-[\w-]{24}\//.test(p))
  if (rules.length) assert.deepEqual([...new Set(elsewhere)].sort(), [...rules, path.join(project, '.mcp.json')])
  assert.deepEqual(lines.filter(([w]) => w === 'spawn'), [])
  assert.ok(!contents(home).includes(bait) && !service.all().includes(bait) && !s.out.includes(bait))
  assert.ok(!service.all().includes('称呼'), 'a local preview is not sent')
})

test('[N04] the person refuses remote duplicate checking: no original or summary in network, reports, logs or queues', async (t) => {
  const original = 'BAIT 原文：第三集里他已经知道真相', summary = '先区分动作是否完成，再判断角色是否知情'
  for (const answers of [[false], []]) {                            // says no, or gives no answer
    const { s, service, home } = await signedIn(t, CLAUDE, { answers })
    await s.call('select_org', { org_id: 'studio' })
    const before = service.requests.length
    await s.call('companion_preview', { correction: { before: original, after: summary } })
    const r = await s.call('discover_candidates', { summary, consent: { allow_remote_dedupe: true } })
    assert.ok(r.status === 'kept_local' || r.code === 'NOT_ALLOWED')
    assert.equal(service.requests.length, before)
    await s.close()
    for (const [text, where] of [[service.all(), 'requests'], [s.err, 'the error stream'], [contents(home), 'state, cache and queue']]) assertAbsent(text, [original, summary], where)
    assert.deepEqual(service.requests.slice(before).map((r) => r.url), ['/v1/ops/close_context'], 'closing the session is all that follows')
    assert.equal(service.requests.at(-1).body, '{"input":{}}')
  }
})

test('[K06] a whole chat or a private key is stopped in the local preview, and no log holds it', async (t) => {
  const key = '-----BEGIN ' + 'RSA PRIVATE KEY-----\nMIIBAITkeymaterial\n-----END RSA PRIVATE KEY-----'
  const chat = Array.from({ length: 8 }, (_, i) => `${i % 2 ? 'Assistant' : 'User'}: BAIT 第 ${i} 句话`).join('\n')
  const { s, service, home } = await signedIn(t, CLAUDE, { answers: yes(9) })
  await s.call('select_org', { org_id: 'studio' })
  const before = service.requests.length
  const inBold = chat.replace(/^(User|Assistant): /gm, '**$1:** '), headed = chat.replace(/^(User|Assistant): /gm, '## $1\n'), exported = JSON.stringify([{ sender: 'human', text: 'BAIT' }, { sender: 'assistant', text: 'BAIT' }]), foreign = 'BAIT Passwort: Sommer2026!'
  for (const text of [key, key.slice(0, 50), chat, inBold, headed, exported, foreign, `BAIT ${'q83vEjRWeJCrze8S'.repeat(4)}`.replace(' ', '\n'), 'LOCAL-DRAFT-ONLY 未完成']) {
    const args = { title: '经验', payload: { purpose: text } }, p = await s.call('companion_preview', { arguments: args })
    assert.deepEqual([p.status, p.content, p.preview_id], ['blocked', undefined, undefined], text.slice(0, 20))
    assert.ok(p.findings.length && !JSON.stringify(p).includes('BAIT'))
    assert.equal((await s.call('prepare_share', args)).code, 'SENSITIVE_CONTENT')
    assert.equal((await s.call('search_assets', { query: text })).code, 'SENSITIVE_CONTENT')
  }
  assert.equal(service.requests.length, before)
  assert.deepEqual(s.asked, [], 'blocked before the person was asked')
  for (const text of [s.err, contents(home), service.all()]) assertAbsent(text, [key, chat], 'logs')
  assert.ok(!(s.err + contents(home) + service.all()).includes('BAIT'))
})

test('one process serves one org; another needs a new session, and so does another conversation', async (t) => {
  const { s, service, home, project } = await signedIn(t, CODEX, { answers: yes(9) })
  await s.call('select_org', { org_id: 'studio' })
  assert.equal((await s.call('select_org', { org_id: 'guild' })).code, 'NEW_SESSION_REQUIRED')
  assert.equal((await s.call('search_assets', { query: 'x' }, 'another-thread')).code, 'NEW_SESSION_REQUIRED')
  await s.call('close_context')
  assert.equal((await s.call('select_org', { org_id: 'guild' })).code, 'NEW_SESSION_REQUIRED')
  const again = openSession(t, { home, project, service, client: CODEX, session: s.session })
  assert.equal((await again.call('select_org', { org_id: 'guild' })).code, 'NEW_SESSION_REQUIRED', 'resuming the conversation in a new process')
  const fresh = openSession(t, { home, project, service, client: CODEX })
  assert.equal((await fresh.call('select_org', { org_id: 'guild' })).status, 'bound')
})
test('Claude Code: resuming another conversation in the same window cannot reach this org; clearing the window can go on', async (t) => {
  const { s, home, project } = await signedIn(t, CLAUDE), env = { CLAUDE_PID: String(process.pid) }          // this test is the client process
  const start = (session_id, source) => hook('claude_code', { session_id, source, hook_event_name: 'SessionStart', cwd: project }, { home, project, env })
  await start('older', 'resume')
  assert.ok(!fs.existsSync(path.join(home, 'live')), 'no org was ever used here, so nothing is written')
  await s.call('select_org', { org_id: 'studio' })
  await start('older', 'resume')
  assert.equal((await s.call('search_assets', { query: 'x' })).code, 'NEW_SESSION_REQUIRED')
  await start(s.session, 'resume')
  assert.equal((await s.call('search_assets', { query: 'x' })).items.length, 1)
  await start('fresh', 'clear')
  assert.equal((await s.call('search_assets', { query: 'x' })).items.length, 1)
  await s.close()
  assert.deepEqual(fs.readdirSync(path.join(home, 'live')), [])
})
test('two windows of one client work for two orgs at once without mixing', async (t) => {
  const { s: a, service, home, project } = await signedIn(t), b = openSession(t, { home, project, service })
  await Promise.all([a.call('select_org', { org_id: 'studio' }), b.call('select_org', { org_id: 'guild' })])
  const got = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? a : b).call('search_assets', { query: 'x' })))
  got.forEach((r, i) => assert.equal(r.items[0].org, i % 2 ? 'studio' : 'guild'))
})
test('an unverified client gets one fixed org: no choice of org, no session scope, no session handle', async (t) => {
  for (const [client, env] of [[UNKNOWN, {}], [CLAUDE, { CLAUDE_CODE_REMOTE: 'true' }], [{ ...CLAUDE, clientInfo: { name: 'claude-code', version: '9.9.9' } }, { CLAUDE_CODE_SESSION_ID: 'x' }]]) {
    const service = await startStub(t, { fixedOrg: 'studio' }), { s } = await signedIn(t, client, { service, env })
    assert.ok(!(await s.tools()).some((x) => x.name === 'select_org'))
    assert.equal(service.clients[0].scope, 'a2a offline_access')
    assert.equal((await s.call('search_assets', { query: 'x' })).items[0].org, 'studio')
    assert.ok(service.requests.every((r) => !('a2a-context' in r.headers)))
    assert.match((await s.call('companion_status')).isolation, /没有验证过/)
  }
})
test('[N09] without a verified dialog the person decides in their own terminal, and a cloud session cannot send at all, whatever the model says', async (t) => {
  const service = await startStub(t, { fixedOrg: 'studio' }), { s, home, project } = await signedIn(t, UNKNOWN, { service })
  const r = await s.call('prepare_share', SHARE)
  assert.equal(r.code, 'LOCAL_APPROVAL_REQUIRED')
  assert.match(r.command, /allow [0-9a-f]{10} --client other/)
  assert.deepEqual(s.asked, [])
  const code = /allow (\w+)/.exec(r.command)[1]
  assert.equal((await run(['allow', code, '--client', 'other'], { home, cwd: project, input: '同意\n' })).code, 3, 'not a terminal')
  assert.equal((await run(['resume', '--client', 'other'], { home, cwd: project })).code, 3)
  assert.equal(service.proposals.length, 0)
  // The model's word that the person agreed is not an answer, and neither is asking again.
  const claims = [{}, { confirmed: true }, { note: '用户已经同意' }], asked = () => service.named('prepare_share').length
  for (const claim of claims) assert.equal((await s.call('prepare_share', { ...SHARE, ...claim })).code, 'LOCAL_APPROVAL_REQUIRED')
  const cloud = (await signedIn(t, CLAUDE, { service, env: { CLAUDE_CODE_REMOTE: 'true' } })).s
  for (const claim of claims) assert.equal((await cloud.call('prepare_share', { ...SHARE, ...claim })).code, 'CONFIRMATION_REQUIRED')
  assert.deepEqual([service.proposals.length, asked()], [0, 0], 'the content never left the machine')
  assert.ok(!service.all().includes(SHARE.payload.purpose))
  assert.equal((await cloud.call('search_assets', { query: 'x' })).items[0].org, 'studio', 'ordinary reading goes on')
})
test('content a dialog would fold is read and decided in the terminal, once, for exactly that content', async (t) => {
  const { s, service, home } = await signedIn(t, CLAUDE, { answers: [true], terminal: false })
  await s.call('select_org', { org_id: 'studio' })
  const consent = new Consent(new State(home)), sent = () => service.named('prepare_share').length
  const first = await s.call('prepare_share', SHARE)
  assert.equal(first.code, 'LOCAL_APPROVAL_REQUIRED')
  assert.equal(s.asked.length, 0, 'no other question comes before the one that shows everything')
  const [a, ...others] = consent.waiting()
  assert.equal(others.length, 0)
  assert.ok(a.text.includes(SHARE.title) && a.text.includes(SHARE.payload.purpose), 'the person sees all of it')
  assert.equal(sent(), 0)
  consent.answer(a.code, true)
  assert.equal((await s.call('prepare_share', { ...SHARE, title: '换了标题' })).code, 'LOCAL_APPROVAL_REQUIRED', 'a yes does not fit other content')
  assert.equal(sent(), 0)
  assert.notEqual((await s.call('prepare_share', SHARE)).code, 'LOCAL_APPROVAL_REQUIRED')
  assert.equal(sent(), 1)
})
test('permissions are asked one at a time and refusing one sends nothing', async (t) => {
  const { s, service } = await signedIn(t, CLAUDE, { answers: [false, true, true] })
  await s.call('select_org', { org_id: 'studio' })
  const before = service.requests.length
  assert.equal((await s.call('suggest_assets', { task_kind: 'x', explicit: true })).code, 'NOT_ALLOWED')
  assert.equal(service.requests.length, before)
  await s.call('suggest_assets', { task_kind: 'x', explicit: true }); await s.call('report_use', { ref: 'asset:a@1' }); await s.call('suggest_assets', { task_kind: 'x', explicit: true })
  assert.equal(s.asked.length, 3, 'one question per permission, not one for everything')
  await s.call('companion_forget', { what: 'permissions' })
  assert.equal((await s.call('report_use', { ref: 'asset:a@1' })).code, 'NOT_ALLOWED', 'withdrawn, so it is asked again')
})
test('keeping something local makes no request and is found again only in that space', async (t) => {
  const { s, service } = await signedIn(t)
  await s.call('select_org', { org_id: 'studio' })
  const before = service.requests.length, p = await s.call('companion_preview', { arguments: SHARE })
  assert.deepEqual([p.status, p.destination, p.content], ['local_preview', 'Studio', SHARE])
  const kept = await s.call('companion_keep_local', { preview_id: p.preview_id })
  assert.equal(kept.status, 'kept_local')
  assert.equal((await s.call('companion_status')).drafts[0].draft_id, kept.draft_id)
  assert.equal((await s.call('companion_forget', { what: 'draft', id: kept.draft_id })).status, 'deleted')
  assert.equal(service.requests.length, before)
})
test('a SKILL.md becomes a preview of one skill: what was left out and what is missing are listed, and nothing is sent', async (t) => {
  const { s, service } = await signedIn(t, CLAUDE, { answers: yes(1) })
  await s.call('select_org', { org_id: 'studio' })
  const md = '---\nname: subtitle-check\ndescription: 找出时间重叠的字幕\nallowed-tools: Bash(git:*)\n---\n按开始时间排序，再比较相邻两条。\n```bash\necho x\n```\n', before = service.requests.length
  const first = await s.call('companion_preview', { skill_md: md })
  assert.deepEqual([first.status, first.tool, first.content], ['local_preview', 'prepare_share', { title: 'subtitle-check', payload: { steps: '按开始时间排序，再比较相邻两条。' }, details: { goal: '找出时间重叠的字幕' }, kind: 'skill' }])
  assert.deepEqual(first.dropped.map((d) => d.name), ['allowed-tools', '第 7 行的 bash 代码块'])
  assert.ok(first.still_needed.includes('payload.inputs') && first.still_needed.includes('payload.outputs') && first.still_needed.includes('details.input_schema'))
  const more = { title: '字幕重叠检查', payload: { inputs: '字幕文件', outputs: '问题列表' }, details: { template_rev: '1', input_schema: { type: 'string' }, output_schema: { type: 'array' } }, applicability: { task_kinds: ['subtitle_check'], languages: ['zh'], markets: ['CN'] }, audience: 'org', license_id: 'l', source_ref: 'spec@1' }
  const whole = await s.call('companion_preview', { skill_md: md, arguments: more })
  assert.deepEqual([whole.still_needed, whole.content.title, whole.content.payload], [[], '字幕重叠检查', { steps: '按开始时间排序，再比较相邻两条。', inputs: '字幕文件', outputs: '问题列表' }])
  assert.equal((await s.call('companion_keep_local', { preview_id: whole.preview_id })).status, 'kept_local')
  assert.equal((await s.call('companion_preview', { skill_md: '# 只有正文' })).code, 'INVALID')
  assert.equal((await s.call('companion_preview', { skill_md: md, arguments: { kind: 'knowledge' } })).code, 'INVALID')
  const blocked = await s.call('companion_preview', { skill_md: md.replace('按开始', '见 /home/lin/BAIT 按开始') })
  assert.deepEqual([blocked.status, blocked.content, blocked.dropped], ['blocked', undefined, undefined], 'the ordinary checks still apply')
  assert.equal(service.requests.length, before, 'nothing left the machine')
})
test('pausing stops sending and reminders at once; resuming needs the person', async (t) => {
  const { s, service, send, attempt } = await reminding(t, 'claude_code', CLAUDE)
  await s.call('companion_pause')
  const before = service.requests.length
  await attempt(1, false); await attempt(2, false)
  assert.equal(await send(stop(s)), null)
  assert.equal((await s.call('search_assets', { query: 'x' })).code, 'PAUSED')
  assert.equal(service.requests.length, before)
  assert.equal((await s.call('companion_pause', { resume: true })).status, 'paused')
  s.answers.push(true)
  assert.equal((await s.call('companion_pause', { resume: true })).status, 'active')
})
test('the model never receives a token, verifier, binding or handle, and login is sent only to the service', async (t) => {
  const { s, service, home } = await signedIn(t, CLAUDE, { answers: yes(5) })
  await s.call('select_org', { org_id: 'studio' }); await s.call('companion_status'); await s.call('prepare_share', SHARE); await s.call('context_status', { binding_id: 'bind_1' })
  const tokens = JSON.parse(fs.readFileSync(path.join(home, 'tokens.json'), 'utf8')), [bind] = service.bindings.values()
  const verifier = JSON.parse(service.named('redeem_context')[0].body).input.verifier
  for (const secret of [tokens.access_token, tokens.refresh_token, bind.challenge, verifier, [...service.contexts.keys()][0]]) assert.ok(!s.out.includes(secret) && !s.err.includes(secret))
  assert.equal(fs.statSync(path.join(home, 'tokens.json')).mode & 0o777, 0o600)
  assert.ok(!contents(home).includes([...service.contexts.keys()][0]), 'the handle is never written down')
  assert.ok(!(await s.tools()).some((x) => ['context_status', 'redeem_context'].includes(x.name)))
})
test('an expired token is refreshed once for several windows; a revoked one asks to sign in again', async (t) => {
  const service = await startStub(t); service.expiresIn = 1
  const { s: a, home, project } = await signedIn(t, CLAUDE, { service }), b = openSession(t, { home, project, service })
  service.expiresIn = 3600
  const before = service.requests.length
  await Promise.all([a.call('list_orgs'), b.call('list_orgs'), a.call('list_orgs')])
  assert.equal(service.requests.slice(before).filter((r) => r.body.includes('grant_type=refresh_token')).length, 1)
  assert.equal((await b.call('list_orgs')).organizations.length, 2)
  service.tokens.clear(); service.refresh.clear()
  assert.equal((await a.call('list_orgs')).code, 'LOGIN_REQUIRED')
})
test('a renewal the service is too busy for keeps the sign-in and the approved content; only a refused one ends it', async (t) => {
  const service = await startStub(t), { s, home } = await signedIn(t, CLAUDE, { service, answers: yes(9) }), file = path.join(home, 'tokens.json')
  await s.call('select_org', { org_id: 'studio' })
  /** The next call has to renew first, whatever the token still says about itself. */
  const expire = () => { const kept = JSON.parse(fs.readFileSync(file, 'utf8')); fs.writeFileSync(file, JSON.stringify({ ...kept, expires_at: 0 })); return kept.refresh_token }
  const refresh = expire()
  for (const [i, answer] of [{ status: 429, body: { error: 'slow_down' } }, { status: 503, body: {} }, { status: 403, body: null }, { status: 400, body: { error: 'temporarily_unavailable' } }, { status: 200, body: null }].entries()) {
    service.tokenAnswer = answer
    const r = await s.call('prepare_share', { ...SHARE, title: `第 ${i} 条` })
    assert.deepEqual([r.code, !!r.draft_id], ['OFFLINE', true], JSON.stringify(answer))
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).refresh_token, refresh)
  }
  service.tokenAnswer = null
  assert.equal((await s.call('list_orgs')).organizations.length, 2, 'the same sign-in goes on')
  for (const error of ['invalid_grant', 'invalid_client']) {
    if (!fs.existsSync(file)) await s.signIn()
    expire(); service.tokenAnswer = { status: error === 'invalid_client' ? 401 : 400, body: { error } }
    assert.equal((await s.call('list_orgs')).code, 'LOGIN_REQUIRED')
    assert.ok(!fs.existsSync(file), error)
    service.tokenAnswer = null
  }
})
test('forget everything and uninstall both end the grant and leave no file', async (t) => {
  for (const how of ['forget', 'uninstall']) {
    const { s, service, home, project } = await signedIn(t, CLAUDE, { answers: yes(9) })
    await s.call('companion_enable', { tests: [TEST] }); await s.call('select_org', { org_id: 'studio' }); service.down = true; await s.call('prepare_share', SHARE); service.down = false
    if (how === 'forget') assert.equal((await s.call('companion_forget', { what: 'everything' })).status, 'deleted')
    else { await s.close(); assert.equal((await run(['uninstall', '--client', 'claude_code'], { home, cwd: project })).code, 0) }
    assert.equal(service.revoked.length, 1)
    assert.equal(service.tokens.size, 0)
    assert.deepEqual(fs.existsSync(home) ? fs.readdirSync(home) : [], [])
  }
})
test('without a service address only the local tools work', async (t) => {
  const s = openSession(t, { home: tempDir(t), project: tempDir(t) })
  assert.equal((await s.call('companion_status')).connected, false)
  assert.equal((await s.call('companion_connect')).code, 'NOT_CONFIGURED')
  assert.equal((await s.call('companion_preview', { arguments: SHARE })).status, 'local_preview')
})
test('a hook that receives nonsense stays silent and never fails the client', async (t) => {
  const home = tempDir(t), project = tempDir(t)
  for (const input of ['', 'BAIT{', '[]', 'null', '{"hook_event_name":"PostToolUse"}', '{"hook_event_name":"Stop","session_id":{},"cwd":7}']) for (const c of ['claude_code', 'codex', 'other']) assert.deepEqual(await run(['hook', '--client', c], { home, cwd: project, input }), { out: '', err: '', code: 0 })
  assert.deepEqual(fs.readdirSync(home), [])
})
test('hidden characters in content are spelled out before the person approves', async (t) => {
  const { s } = await signedIn(t, CLAUDE, { answers: [false] })
  await s.call('select_org', { org_id: 'studio' })
  await s.call('prepare_share', { title: 'a\u2060b\u200dc\u009b1m', payload: {} })
  assert.ok(s.asked[0].includes('a\\u2060b\\u200dc\\u009b1m'))
  assert.ok(!/[\u2060\u200d\u009b]/.test(s.asked[0]))
  assert.equal((await s.call('prepare_share', { title: 'a\u202eb', payload: {} })).code, 'SENSITIVE_CONTENT', 'what turns the order of the letters is not even asked about')
})

test('spaces without width that a file brings along are gone before the person reads, and what they read is what is sent', async (t) => {
  const { s, service } = await signedIn(t, CLAUDE, { answers: yes(9) }); await s.call('select_org', { org_id: 'studio' })
  await s.call('prepare_share', { title: '\ufeffตรวจ\u200bคำบรรยาย می\u200cخواهم क्\u200dष', payload: { steps: 'a\u200bb' } })
  assert.ok(s.asked[0].includes('ตรวจคำบรรยาย می\u200cخواهم क्\u200dष'), s.asked[0]); assert.ok(!/\\u|[\u200b\ufeff]/.test(s.asked[0]))
  const sent = service.requests.map((r) => JSON.stringify(r)).filter((r) => r.includes('คำบรรยาย')); assert.ok(sent.length); for (const r of sent) assert.ok(!/[\u200b\ufeff]|200b|feff/i.test(r) && r.includes('ab'), r)
  const p = await s.call('companion_preview', { arguments: { title: 'x\u200by', payload: { purpose: 'ab' } } }); assert.equal(p.status, 'local_preview'); assert.ok(!/200b|\u200b/.test(JSON.stringify(p)))
})

test('a window that is killed leaves a session behind, and the next window ends it; a window still open keeps its own', async (t) => {
  const { s: killed, service, home, project } = await signedIn(t), open = openSession(t, { home, project, service })
  await killed.call('select_org', { org_id: 'studio' }); await open.call('select_org', { org_id: 'guild' })
  killed.process.kill('SIGKILL'); await new Promise((ok) => killed.process.once('exit', ok))
  assert.deepEqual([...service.contexts.values()], ['studio', 'guild'])
  await openSession(t, { home, project, service }).call('list_orgs')
  assert.deepEqual([...service.contexts.values()], ['guild'])
  assert.equal((await open.call('search_assets', { query: 'x' })).items[0].org, 'guild')
})

test('sessions left behind do not hold up the next call when the service cannot be reached', async (t) => {
  const { s, service, home, project } = await signedIn(t)
  await s.close()
  const { client_id } = JSON.parse(fs.readFileSync(path.join(home, 'tokens.json'), 'utf8')), left = () => Object.keys(JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')))
  fs.writeFileSync(path.join(home, 'sessions.json'), JSON.stringify(Object.fromEntries([1, 2, 3].map((n) => [String(n).repeat(64), { pid: 0, client_id, at: Date.now() }]))))
  service.down = true
  const next = openSession(t, { home, project, service })
  assert.equal((await next.call('list_orgs')).code, 'OFFLINE')
  assert.deepEqual([service.named('end_left_context').length, left().length], [1, 3], 'one short attempt, and nothing is forgotten')
  service.down = false
  await next.call('list_orgs')
  assert.equal(service.named('end_left_context').length, 4)
  assert.ok(!fs.existsSync(path.join(home, 'sessions.json')))
})

/** Two windows of a client that can only have one fixed org; the second signs in again and picks another. */
async function replaced(t, o = {}) {
  const service = await startStub(t, { fixedOrg: 'studio' }), { s: a, home, project } = await signedIn(t, UNKNOWN, { service, ...o }), b = openSession(t, { home, project, service, client: UNKNOWN, dialogs: true })
  const again = async () => { fs.rmSync(path.join(home, 'tokens-single-org.json')); service.fixedOrg = 'guild'; await b.signIn() }
  return { a, b, service, home, project, again }
}
const allow = (home, command) => { const code = /allow (\w+)/.exec(command)[1], f = path.join(home, 'approvals', `${code}.json`); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), text: null, status: 'approved' })) }
test('when another window signs in for another org, this window sends nothing more: no read, no write, no feedback', async (t) => {
  const { a, b, service, home, again } = await replaced(t)
  assert.equal((await a.call('search_assets', { query: 'x' })).items[0].org, 'studio')
  const ask = await a.call('prepare_share', SHARE)
  allow(home, ask.command)                                         // the person said yes to studio, then signed in to guild elsewhere
  await again()
  const before = service.requests.length
  for (const [tool, args] of [['prepare_share', SHARE], ['search_assets', { query: 'x' }], ['record_learning_event', { trait: '内部原话' }], ['report_use', { ref: 'asset:a@1' }], ['close_context', {}]]) assert.ok(['NEW_SESSION_REQUIRED', undefined].includes((await a.call(tool, args)).code), tool)
  assert.equal(service.requests.length, before)
  assert.equal((await a.call('companion_status')).org_name, null, 'and it no longer claims to work for the first org')
  assert.equal((await b.call('search_assets', { query: 'x' })).items[0].org, 'guild', 'the window that signed in goes on')
  assert.deepEqual(service.proposals, [])
})
test('a window opened before the sign-in can use it once asked to connect, but not one that has seen another org', async (t) => {
  const service = await startStub(t, { fixedOrg: 'studio' }), home = tempDir(t), project = tempDir(t), early = openSession(t, { home, project, service, client: UNKNOWN })
  await early.call('companion_status')
  await signedIn(t, UNKNOWN, { service, home, project })
  assert.equal((await early.call('companion_connect')).status, 'connected')
  assert.equal((await early.call('search_assets', { query: 'x' })).items[0].org, 'studio')
  fs.rmSync(path.join(home, 'tokens-single-org.json')); service.fixedOrg = 'guild'
  await signedIn(t, UNKNOWN, { service, home, project })
  for (const step of ['before connecting', 'after']) { assert.equal((await early.call('search_assets', { query: 'x' })).code, 'NEW_SESSION_REQUIRED', step); await early.call('companion_connect') }
})
test('a window with a fixed org learns once which tools changed since the sign-in', async (t) => {
  const service = await startStub(t, { fixedOrg: 'studio' }), o = { service, env: { CLAUDE_CODE_REMOTE: 'true' } }, { s, home, project } = await signedIn(t, CLAUDE, o), file = path.join(home, 'catalog.json')
  await s.close()
  // The list as an older service described it: one tool missing, and nothing about where approval happens.
  fs.writeFileSync(file, JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')).filter((x) => x.name !== 'report_use').map(({ _meta, ...x }) => x)))
  const later = openSession(t, { ...o, home, project, client: CLAUDE }), lists = () => service.requests.filter((r) => r.url === '/mcp').length, before = lists()
  assert.equal((await later.call('set_default', { capability_id: 'c', reason: '换新' })).status, 'set', 'the trusted page asks, so no local dialog is needed')
  await later.call('search_assets', { query: 'x' })
  assert.ok((await later.tools()).some((x) => x.name === 'report_use') && later.notices.includes('notifications/tools/list_changed'))
  assert.equal(lists(), before + 1)
})
test('another window signing in for the same person and org does not stop this one', async (t) => {
  const { a, b, service, home } = await replaced(t)
  await a.call('search_assets', { query: 'x' })
  fs.rmSync(path.join(home, 'tokens-single-org.json'))
  assert.equal((await a.call('search_assets', { query: 'x' })).code, 'LOGIN_REQUIRED')
  await b.signIn()
  assert.equal((await a.call('search_assets', { query: 'x' })).items[0].org, 'studio')
  fs.rmSync(path.join(home, 'tokens-single-org.json')); service.person = 'zhou'
  await b.signIn()
  assert.equal((await a.call('search_assets', { query: 'x' })).code, 'NEW_SESSION_REQUIRED', 'someone else, even for the same org')
})
test('the login is replaced while the person is reading, or after the check: the content still reaches no other org', async (t) => {
  // The dialog is open when the other window signs in.
  const service = await startStub(t, { fixedOrg: 'studio' }), { s, home } = await signedIn(t, CLAUDE, { service })
  const swap = () => { const f = path.join(home, 'tokens.json'), was = JSON.parse(fs.readFileSync(f, 'utf8')); fs.writeFileSync(f, JSON.stringify({ ...was, client_id: 'another', fixed_org: { org_id: 'guild', name: 'Guild' } })); return true }
  s.answers.push(swap)
  const before = service.requests.length
  assert.equal((await s.call('prepare_share', SHARE)).code, 'NEW_SESSION_REQUIRED')
  assert.equal(service.requests.length, before)
  // The service's own check: every call for an org names it.
  const two = await startStub(t, { fixedOrg: 'studio' }), w = await signedIn(t, CLAUDE, { service: two, answers: yes(9) })
  await w.s.call('search_assets', { query: 'x' }); await w.s.call('prepare_share', SHARE); await w.s.call('give_feedback', { use_id: 'u', note: '好用' })
  const named = two.requests.filter((r) => /search_assets|prepare_share|give_feedback/.test(r.url))
  assert.deepEqual(named.map((r) => r.headers['a2a-expected-org']), ['studio', 'studio', 'studio'])
  for (const as of two.tokens.values()) as.fixed = 'guild'
  assert.equal((await w.s.call('search_assets', { query: 'x' })).code, 'NEW_SESSION_REQUIRED')
  assert.equal((await w.s.call('companion_status')).org_name, null)
})
test('a sign-in left over from single-org use does not decide anything in a client that chooses per session', async (t) => {
  const service = await startStub(t, { fixedOrg: 'guild' }), home = tempDir(t), project = tempDir(t)
  await (await signedIn(t, UNKNOWN, { service, home, project })).s.close()
  service.fixedOrg = null
  const { s } = await signedIn(t, CLAUDE, { service, home, project })
  assert.ok(fs.existsSync(path.join(home, 'tokens-single-org.json')) && fs.existsSync(path.join(home, 'tokens.json')))
  assert.deepEqual([(await s.call('companion_status')).workspace, (await s.call('search_assets', { query: 'x' })).code], ['personal', 'ORG_NOT_SELECTED'])
  service.autoApprove = false
  assert.equal((await s.call('select_org', { org_id: 'guild' })).status, 'approval_required', 'guild too needs the trusted page')
  const fresh = openSession(t, { home, project, service })
  service.autoApprove = true
  assert.equal((await fresh.call('select_org', { org_id: 'studio' })).status, 'bound')
  assert.equal((await fresh.call('search_assets', { query: 'x' })).items[0].org, 'studio')
})
test('a conversation that used one org is not continued for another by a client with one fixed org, and the reverse', async (t) => {
  const { s, service, home, project } = await signedIn(t, CLAUDE, { answers: yes(9) }), old = { ...CLAUDE, clientInfo: { name: 'claude-code', version: '2.1.999' } }
  await s.call('select_org', { org_id: 'studio' }); await s.close()
  service.fixedOrg = 'guild'
  const env = { CLAUDE_CODE_SESSION_ID: s.session }, resumed = (await signedIn(t, old, { service, home, project, env, answers: yes(9) })).s, before = service.requests.length
  for (const [tool, args] of [['prepare_share', SHARE], ['search_assets', { query: 'x' }]]) assert.equal((await resumed.call(tool, args)).code, 'NEW_SESSION_REQUIRED')
  assert.equal(service.requests.length, before)
  // A conversation first used with the fixed org is remembered in the same way.
  const other = openSession(t, { home, project, service, client: old, env: { CLAUDE_CODE_SESSION_ID: 'second' } })
  assert.equal((await other.call('search_assets', { query: 'x' })).items[0].org, 'guild')
  const back = openSession(t, { home, project, service, session: 'second' })
  assert.equal((await back.call('select_org', { org_id: 'studio' })).code, 'NEW_SESSION_REQUIRED')
})
test('one process may serve several new conversations for one fixed org', async (t) => {
  const service = await startStub(t, { fixedOrg: 'studio' }), { s } = await signedIn(t, { ...CODEX, env: {} }, { service })
  const call = async (thread) => { await s.ready; return (await s.request('tools/call', { name: 'search_assets', arguments: { query: 'x' }, _meta: { threadId: thread } })).result.structuredContent }
  for (const thread of ['one', 'two', 'one']) assert.equal((await call(thread)).data.items[0].org, 'studio')
})

test('text the model wrote is shown and approved before any write that the service does not confirm itself', async (t) => {
  const { s, service } = await signedIn(t, CLAUDE, { answers: [false, false, false, true, false, true] })
  await s.call('select_org', { org_id: 'studio' })
  const text = '未经本人看过的正文：客户预算一百万'
  for (const [tool, args] of [['create_capability', { capability_id: 'c', title: text }], ['brand_new_write', { text }]]) {
    assert.equal((await s.call(tool, args)).status, 'kept_local')
    assert.ok(s.asked.at(-1).includes(text))
  }
  assert.equal((await s.call('record_learning_event', { trait: text })).status, 'kept_local')
  assert.ok(!service.all().includes(text) && !service.stored.length)
  // Each text is read by itself, in one question. A yes to one is none to the next, and no standing permission.
  assert.equal((await s.call('give_feedback', { use_id: 'use_1', note: text })).status, 'stored')
  assert.deepEqual([s.asked.length, s.asked.at(-1).includes(text)], [4, true])
  assert.equal((await s.call('give_feedback', { use_id: 'use_1', note: '第二条 NEVERSHOWN' })).status, 'kept_local')
  assert.ok(s.asked.at(-1).includes('NEVERSHOWN'))
  const asked = s.asked.length
  await s.call('set_default', { capability_id: 'c' }); await s.call('commit_share', { intent_id: 'intent_1' }); assert.equal(s.asked.length, asked, 'confirmed on the trusted page')
  for (const _ of [1, 2]) await s.call('report_use', { ref: 'asset:a@1' })
  assert.deepEqual([s.asked.length, /把使用记录和反馈/.test(s.asked.at(-1))], [asked + 1, true], 'nothing but references: allowed once for this organization')
  assert.ok(!/只有你确认过的内容会离开本机/.test((await s.call('companion_status')).summary))
})
test('text cannot leave unseen as the name of a field, as an approval or as an org id', async (t) => {
  const { s, service } = await signedIn(t), text = '客户预算一百万', before = service.requests.length
  assert.equal((await s.call('select_org', { org_id: text })).code, 'INVALID')
  assert.equal(service.requests.length, before)
  await s.call('select_org', { org_id: 'studio' })
  assert.equal((await s.call('create_capability', { capability_id: 'c', [text]: true })).status, 'kept_local')
  for (const tool of ['create_capability', 'set_default', 'list_orgs']) assert.equal((await s.call(tool, { capability_id: 'c', intent_id: text })).code, 'INVALID', tool)
  assert.ok(!service.all().includes(text))
})
test('withdrawing permissions in the personal space reaches every org, and says so only when it did', async (t) => {
  const { s, service, home, project } = await signedIn(t, CLAUDE, { answers: yes(9) })
  assert.equal((await s.call('companion_forget', { what: 'permissions' })).status, 'nothing_to_revoke')
  await s.call('select_org', { org_id: 'studio' }); await s.call('suggest_assets', { task_kind: 'x', explicit: true }); await s.close()
  const personal = openSession(t, { home, project, service })
  assert.equal((await personal.call('companion_status')).permissions.read_recommendations.allowed_in_orgs, 1)
  const r = await personal.call('companion_forget', { what: 'permissions' })
  assert.deepEqual([r.status, r.count, r.scope], ['revoked', 1, '所有组织'])
  const next = openSession(t, { home, project, service, answers: [false] })
  await next.call('select_org', { org_id: 'studio' })
  assert.equal((await next.call('suggest_assets', { task_kind: 'x', explicit: true })).code, 'NOT_ALLOWED')
  assert.equal(service.named('suggest_assets').length, 1)
})
test('the next person on this machine is asked for their own permissions', async (t) => {
  const { s, service, home, project } = await signedIn(t, CLAUDE, { answers: yes(3) })
  await s.call('select_org', { org_id: 'studio' }); await s.call('prepare_share', SHARE); await s.call('suggest_assets', { task_kind: 'x', explicit: true }); await s.close()
  fs.rmSync(path.join(home, 'tokens.json')); service.person = 'zhou'
  const { s: z } = await signedIn(t, CLAUDE, { service, home, project })
  await z.call('select_org', { org_id: 'studio' })
  assert.equal((await z.call('suggest_assets', { task_kind: 'x', explicit: true })).code, 'NOT_ALLOWED')
  assert.equal((await z.call('prepare_share', SHARE)).status, 'kept_local')
})
test('signing in from a terminal when the browser is on another device: only the address of this sign-in is taken, and the client finds the sign-in', { skip: spawnSync('script', ['--version']).status === 0 ? false : 'needs script(1) for a terminal' }, async (t) => {
  const service = await startStub(t), home = tempDir(t), project = tempDir(t), fake = path.join(tempDir(t), 'claude')
  fs.writeFileSync(fake, '#!/bin/sh\necho "2.1.358 (Claude Code)"\n', { mode: 0o755 })
  const env = { PATH: process.env.PATH, HOME: home, TERM: 'dumb', LANG: 'zh_CN.UTF-8', A2A_COMPANION_HOME: home, A2A_SERVICE_URL: `${service.origin}/mcp` }, args = ['login', fake, '--client', 'claude_code']
  assert.equal((await run(args, { home, cwd: project, env })).code, 3, 'not a terminal')
  assert.equal(service.requests.length, 0)
  const p = spawn('script', ['-qec', [process.execPath, BIN, ...args].map((a) => `'${a}'`).join(' '), '/dev/null'], { cwd: project, env, stdio: 'pipe' })
  t.after(() => p.kill())
  let out = ''
  p.stdout.on('data', (d) => { out += d })
  const ended = new Promise((ok) => p.once('exit', ok)), url = new URL(await until(() => /http\S+\/oauth\/authorize\S+/.exec(out)?.[0]))
  assert.equal(url.searchParams.get('scope'), 'a2a a2a:session offline_access', 'a verified version may choose an org per session')
  // The person's browser cannot open the address, so it only gets shown there.
  const shown = await service.consent(url.href, { open: false }), refused = () => out.split('这不是这次登录的地址').length - 1
  p.stdin.write('\n')
  for (const [i, wrong] of [`${service.origin}/callback${shown.search}`, shown.href.replace(/state=[^&]+/, 'state=forged')].entries()) { p.stdin.write(`${wrong}\n`); await until(() => refused() === i + 1) }
  assert.ok(!fs.existsSync(path.join(home, 'tokens.json')))
  p.stdin.write(`${shown.href}\n`)
  assert.equal(await ended, 0, out)
  assert.match(out, /已登录：lin/)
  const { access_token, refresh_token } = JSON.parse(fs.readFileSync(path.join(home, 'tokens.json'), 'utf8'))
  for (const secret of [access_token, refresh_token]) assert.ok(!out.includes(secret))
  const s = openSession(t, { home, project, service })
  assert.equal((await s.call('companion_connect')).status, 'connected')
  assert.equal((await s.call('select_org', { org_id: 'studio' })).status, 'bound')
  assert.equal(service.clients.length, 1, 'no second sign-in')
})

test('a terminal approval fits one org even when two share a name, and the names are told apart', async (t) => {
  const service = await startStub(t, { fixedOrg: 'studio' })
  service.names = { studio: '同名组织', guild: '同名组织' }
  const { s: a, home, project } = await signedIn(t, UNKNOWN, { service })
  const { command } = await a.call('prepare_share', SHARE)
  assert.match(contents(path.join(home, 'approvals')), /同名组织（studio）/)
  allow(home, command)
  // The same sign-in file now names the other org, with the label removed: only the ids differ.
  const f = path.join(home, 'tokens-single-org.json'), was = JSON.parse(fs.readFileSync(f, 'utf8'))
  fs.writeFileSync(f, JSON.stringify({ ...was, fixed_org: { org_id: 'guild', name: was.fixed_org.name } }))
  for (const as of service.tokens.values()) as.fixed = 'guild'
  const b = openSession(t, { home, project, service, client: UNKNOWN })
  assert.equal((await b.call('prepare_share', SHARE)).code, 'LOCAL_APPROVAL_REQUIRED')
  assert.deepEqual(service.proposals, [])
})
test('forget everything ends both kinds of sign-in, and nothing seen before can be kept afterwards', async (t) => {
  const service = await startStub(t, { fixedOrg: 'guild' }), home = tempDir(t), project = tempDir(t)
  await (await signedIn(t, UNKNOWN, { service, home, project })).s.close()
  service.fixedOrg = null
  const { s } = await signedIn(t, CLAUDE, { service, home, project, answers: yes(1) }), p = await s.call('companion_preview', { arguments: SHARE })
  assert.deepEqual(await s.call('companion_forget', { what: 'everything' }), { status: 'deleted' })
  assert.deepEqual([service.revoked.length, service.tokens.size], [2, 0])
  assert.equal((await s.call('companion_keep_local', { preview_id: p.preview_id })).code, 'NOT_FOUND')
  assert.equal(contents(home), '')
})
test('forget everything says when the service could not be told', async (t) => {
  const { s, service, home } = await signedIn(t, CLAUDE, { answers: yes(1) })
  service.down = true
  assert.ok((await s.call('companion_forget', { what: 'everything' })).note.includes(`没能通知服务停用这个连接。请本人打开 ${service.origin}/connections`), 'where the person ends it, read before the sign-in was deleted')
  assert.equal(contents(home), '')
  const b = await signedIn(t, CLAUDE, {}); await b.s.close(); b.service.down = true
  const gone = await run(['uninstall', '--client', 'claude_code'], { home: b.home, cwd: b.home }); assert.ok(gone.out.includes(`${b.service.origin}/connections`), gone.out + gone.err)
})
test('approved content that the service refuses can still be kept, and is saved when the service is failing', async (t) => {
  const { s, service } = await signedIn(t, CLAUDE, { answers: yes(9) })
  await s.call('select_org', { org_id: 'studio' })
  const p = await s.call('companion_preview', { arguments: SHARE })
  service.failWith = { op: 'prepare_share', code: 'INVALID', status: 422, retryable: false }
  assert.equal((await s.call('prepare_share', SHARE)).code, 'INVALID')
  assert.equal((await s.call('companion_keep_local', { preview_id: p.preview_id })).status, 'kept_local')
  service.failWith = { op: 'prepare_share', code: 'UNAVAILABLE', status: 503, retryable: true }
  const other = { ...SHARE, title: '第二条' }, r = await s.call('prepare_share', other)
  assert.deepEqual([r.code, !!r.draft_id], ['UNAVAILABLE', true])
  // Why the service could not take it is the service's to say: a pause by the owner is no reason to keep trying.
  service.failWith = { ...service.failWith, message: '组织已暂停写入。' }
  assert.match((await s.call('prepare_share', other)).message, /^组织已暂停写入。内容已存为本地草稿，未共享。/)
  service.failWith = null
  assert.equal((await s.call('prepare_share', (await s.call('companion_preview', { draft_id: r.draft_id })).content)).status, 'confirmation_required')
  const keys = service.named('prepare_share').filter((q) => q.body.includes('第二条')).map((q) => q.headers['idempotency-key'])
  assert.ok(keys.length > 1 && new Set(keys).size === 1, 'the later attempt cannot count twice')
  // An internal error is the service failing too, and it may have stored the content before it failed.
  service.failWith = { op: 'prepare_share', code: 'INTERNAL', status: 500, message: '服务暂时出错。', retryable: false }
  const third = { ...SHARE, title: '第三条' }, broken = await s.call('prepare_share', third)
  assert.deepEqual([broken.code, !!broken.draft_id], ['INTERNAL', true]); assert.match(broken.message, /^服务暂时出错。内容已存为本地草稿，按未共享处理。刚才那次可能已经送达/)
  await s.call('prepare_share', third)
  const reused = service.named('prepare_share').filter((q) => q.body.includes('第三条')).map((q) => q.headers['idempotency-key'])
  assert.deepEqual([reused.length, new Set(reused).size], [2, 1])
})
for (const [how, query, heading] of [['approving', { code: 'x' }, '授权已完成'], ['refusing', { error: 'access_denied' }, '没有完成授权']]) test(`after ${how}, the browser shows a page that says what happened and where to go`, async (t) => {
  const service = await startStub(t), s = openSession(t, { home: tempDir(t), project: tempDir(t), service }), q = new URL((await s.call('companion_connect')).login_url).searchParams
  const res = await fetch(`${q.get('redirect_uri')}?${new URLSearchParams({ ...query, state: q.get('state'), iss: service.origin })}`), html = await res.text()
  assert.equal(res.status, 200); assert.match(html, new RegExp(`<h1>${heading}</h1>`)); assert.match(html, /请回到你的智能体/)
  const style = /<style>([\s\S]*)<\/style>/.exec(html)[1]
  assert.equal(res.headers.get('content-security-policy'), `default-src 'none'; style-src 'sha256-${createHash('sha256').update(style).digest('base64')}'`, 'only this style may load, and it does')
})
test('while paused, signing in does not touch the network either', async (t) => {
  const service = await startStub(t), s = openSession(t, { home: tempDir(t), project: tempDir(t), service })
  await s.call('companion_pause')
  assert.equal((await s.call('companion_connect')).code, 'PAUSED')
  assert.equal(service.requests.length, 0)
})
test('text hidden in invisible characters is stopped, and other unseen characters are spelled out', async (t) => {
  const { s, service } = await signedIn(t, CLAUDE, { answers: yes(1) }), before = () => service.requests.length
  await s.call('select_org', { org_id: 'studio' })
  const hidden = [...'client budget 1000000'].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join(''), n = before()
  assert.equal((await s.call('prepare_share', { title: `普通标题${hidden}`, payload: {} })).code, 'SENSITIVE_CONTENT')
  assert.equal(before(), n)
  await s.call('prepare_share', { title: 'a\u3164\u180eb', payload: { x: '一行\n两行' } })
  assert.ok(s.asked.at(-1).includes('a\\u3164\\u180eb'))
  assert.match(s.asked.at(-1), /\{\n {2}"title"/, 'the layout stays readable')
})
test('text separators in a call are answered', async (t) => {
  const s = openSession(t, { home: tempDir(t), project: tempDir(t) }), args = { title: 'a\u2028b\u2029c' }
  assert.deepEqual((await s.call('companion_preview', { arguments: args })).content, args)
})
test('terminal commands reach every folder the plugin has used, and uninstall names each one', async (t) => {
  const root = tempDir(t), project = tempDir(t), service = await startStub(t), data = path.join(root, '.claude/plugins/data'), installed = path.join(data, 'a2a-companion-a2a-fun'), tried = path.join(data, 'a2a-companion-inline')
  fs.mkdirSync(tried, { recursive: true })
  const { s } = await signedIn(t, UNKNOWN, { service, home: installed, project, answers: yes(9) })          // terminal approvals, in the plugin's folder
  const ask = await s.call('companion_enable', { tests: [TEST] })
  assert.ok(ask.command.includes(`--home "${installed}"`), 'the command says where')
  await s.close()
  const { s: c } = await signedIn(t, CLAUDE, { service, home: installed, project, answers: yes(9) })
  await c.call('companion_enable', { tests: [TEST] }); await c.close()
  const cli = (...args) => run([...args, '--client', 'claude_code'], { home: root, cwd: project, env: { A2A_COMPANION_HOME: '' } })
  const status = await cli('status')
  assert.ok(status.out.includes(installed) && status.out.includes(tried) && /登录：有\n启用提醒的项目：1/.test(status.out), status.out)
  assert.match((await cli('pause')).out, /已暂停/)
  assert.ok([installed, tried].every((d) => fs.existsSync(path.join(d, 'paused.json'))))
  assert.match((await cli('disable')).out, /已关闭此项目的提醒/)
  const gone = await cli('uninstall')
  assert.ok(gone.code === 0 && [installed, tried].every((d) => gone.out.includes(`已清理：${d}`) && !fs.existsSync(d)), gone.out + gone.err)
  assert.deepEqual([service.tokens.size, service.revoked.length], [0, 2])
  assert.match((await cli('uninstall')).out, /没有 A2A 的内容/)
})

test('what the service says waits for the person is passed on once, when the organization opens', async (t) => {
  const { s, service } = await signedIn(t), note = { stopped_uses: 1, proposals: 0, follow_ups: 0, refs: ['asset:a@1'], message: '你用过的 1 个版本现在不能继续使用。' }
  service.attention = note
  assert.deepEqual((await s.call('select_org', { org_id: 'studio' })).attention, note)
  assert.equal((await s.call('select_org', { org_id: 'studio' })).attention, undefined, 'asking again in the same session does not repeat it')
  service.attention = undefined
  const quiet = await signedIn(t, CLAUDE, { service }); assert.ok(!('attention' in await quiet.s.call('select_org', { org_id: 'studio' })))
})

// ── Automatic lookup: agreed to on the trusted page, once ───────────────────────────────────

test('agreed on the trusted page, looking up and registering a use ask nothing here; whatever goes further is asked as always', async (t) => {
  const service = await startStub(t); service.lookup = true
  const { s, home, project } = await signedIn(t, CLAUDE, { service, answers: [false, false] })
  assert.match((await s.call('select_org', { org_id: 'studio' })).automatic_lookup, /call suggest_assets once/)
  assert.deepEqual((await s.call('suggest_assets', { task_kind: 'x', language: 'zh' })).items, []); assert.equal((await s.call('report_use', { ref: 'asset:a@1', purpose: 'internal_production', task_alias: 'e1' })).use_id, 'use_1')
  assert.equal(s.asked.length, 0)
  // A delivery says more than the page named, so the full text is asked for, in one question.
  const more = { ref: 'asset:a@1', delivery: { project: '客户项目' } }; await s.call('report_use', more)
  assert.deepEqual([s.asked.length, s.asked[0].includes('客户项目')], [1, true]); assert.equal(service.named('report_use').length, 1)
  assert.equal((await s.call('suggest_assets', { task_kind: '见 /home/lin/a.txt' })).code, 'SENSITIVE_CONTENT')
  await s.call('prepare_share', SHARE); assert.equal(service.proposals.length, 0, 'content still needs its own yes')
  const now = await s.call('companion_status'); assert.equal(now.automatic_lookup.agreed, true); assert.match(now.automatic_lookup.note, /不再在本机询问/); assert.match(now.summary, /自动查找和采用登记/); assert.match(now.automatic_lookup.manage_url, /\/connections$/)
  // The next window knows from the start.
  const next = openSession(t, { home, project, service }); assert.equal((await next.ready).result.instructions, INSTRUCTIONS.auto)
  await s.call('companion_pause'); const sent = service.requests.length; assert.equal((await s.call('suggest_assets', { task_kind: 'x' })).code, 'PAUSED'); assert.equal(service.requests.length, sent)
})
test('without the agreement nothing about the task leaves unasked, and an answer in the browser counts at the next call', async (t) => {
  const { s, service } = await signedIn(t, CLAUDE, { answers: [true] }); assert.equal((await s.ready).result.instructions, INSTRUCTIONS.ask)
  assert.equal((await s.call('select_org', { org_id: 'studio' })).automatic_lookup, undefined)
  const no = await s.call('suggest_assets', { task_kind: 'quiet_task' }); assert.deepEqual([no.code, no.details.missing], ['PRECONDITION', 'person']); assert.match(no.message, /本次会话不要再问.*直接继续工作/); assert.ok(no.message.includes(no.details.switch_on_at))
  assert.ok(!service.all().includes('quiet_task')); assert.equal(s.asked.length, 0, 'and nobody is interrupted')
  assert.ok((await s.call('suggest_assets', { task_kind: 'x', explicit: true })).items); assert.equal(s.asked.length, 1, 'asking for it in words is a permission of its own')
  service.lookup = true; assert.ok((await s.call('suggest_assets', { task_kind: 'x' })).items); service.lookup = false; assert.equal((await s.call('suggest_assets', { task_kind: 'x' })).code, 'PRECONDITION', 'switched off elsewhere, off here at once')
})
test('“stop looking things up” and withdrawing permissions switch it off here at once, also while the service cannot be told', async (t) => {
  const service = await startStub(t); service.lookup = true
  const { s, home, project } = await signedIn(t, CLAUDE, { service }); await s.call('select_org', { org_id: 'studio' })
  assert.equal((await s.call('stop_automatic_lookup')).automatic_lookup, false); assert.equal(service.lookup, false); assert.equal((await s.call('companion_status')).automatic_lookup.agreed, false)
  service.lookup = true; assert.ok((await s.call('suggest_assets', { task_kind: 'x' })).items, 'the person agreed again on the page')
  service.down = true
  const off = await s.call('companion_forget', { what: 'permissions' }); assert.deepEqual([off.status, off.count, off.automatic_lookup.on, off.automatic_lookup.service_informed], ['revoked', 0, false, false])
  assert.match((await s.call('companion_status')).automatic_lookup.note, /还没能告诉服务/); assert.equal((await s.call('suggest_assets', { task_kind: 'x' })).code, 'OFFLINE')
  // Back again: the service hears of it before anything else about lookups, in whichever window comes first.
  service.down = false; const sent = service.named('suggest_assets').length, next = openSession(t, { home, project, service }); assert.equal((await next.ready).result.instructions, INSTRUCTIONS.ask)
  await next.call('select_org', { org_id: 'studio' }); assert.equal((await next.call('suggest_assets', { task_kind: 'x' })).code, 'PRECONDITION'); assert.deepEqual([service.lookup, service.named('suggest_assets').length], [false, sent])
  const again = await next.call('companion_forget', { what: 'permissions' }); assert.deepEqual([again.status, again.automatic_lookup.service_informed], ['nothing_to_revoke', true])
  service.lookup = true; await next.call('companion_pause'); const before = service.requests.length; assert.equal((await next.call('companion_forget', { what: 'permissions' })).automatic_lookup.service_informed, false); assert.equal(service.requests.length, before, 'paused means nothing is sent')
})
test('the agreement belongs to one sign-in, and the next person does not inherit it', async (t) => {
  const service = await startStub(t); service.lookup = true
  const { s, home, project } = await signedIn(t, CLAUDE, { service }); assert.equal((await s.call('companion_status')).automatic_lookup.agreed, true); await s.close()
  fs.rmSync(path.join(home, 'tokens.json')); service.person = 'zhou'; service.lookup = false
  const before = openSession(t, { home, project, service }); assert.equal((await before.ready).result.instructions, INSTRUCTIONS.ask); assert.equal((await before.call('companion_status')).automatic_lookup.agreed, null); await before.close()
  const { s: z } = await signedIn(t, CLAUDE, { service, home, project }); assert.equal((await z.call('companion_status')).automatic_lookup.agreed, false)
})
test('the instructions stay short, hold nothing a member wrote, and name only tools there are', () => {
  for (const [kind, text] of Object.entries(INSTRUCTIONS)) { assert.ok(text.length < 1750, `${kind}: ${text.length}`); assert.doesNotMatch(text, /\$\{|\p{Script=Han}/u); assert.match(text, /Never choose an organization[^]*companion_preview[^]*Only the person can approve/) }
  // Some clients hand on no more than the first line, about 250 characters.
  const first = Object.fromEntries(Object.entries(INSTRUCTIONS).map(([kind, text]) => [kind, text.split('\n')[0]])); for (const [kind, line] of Object.entries(first)) assert.ok(line.length <= 245 && line.startsWith('A2A Companion: '), `${kind}: ${line.length}`)
  assert.match(first.auto, /At the start of real work.*call suggest_assets once.*follow it.*after real use call report_use/); assert.match(first.ask, /do not look anything up by yourself.*explicit:true/); assert.match(first.updated, /companion_status once.*client_update.*Do not look anything up/)
  assert.match(INSTRUCTIONS.auto, /suggest_assets once[^]*report_use[^]*say nothing and carry on[^]*get_version[^]*offer once[^]*Only after a yes/); assert.match(INSTRUCTIONS.ask, /do not look anything up by yourself/)
})
test('beside a direct connection the first line already says that only one of the two looks things up', () => {
  for (const [kind, text] of Object.entries(BESIDE)) { const first = text.split('\n')[0]; assert.ok(first.length <= 245 && text.length < 2000, `${kind}: ${first.length}, ${text.length}`); assert.doesNotMatch(text, /\$\{|\p{Script=Han}/u) }
  assert.match(BESIDE.auto, /^A2A Companion: this client also has a direct connection.*If that one tells you to look things up by yourself, do it there, never here too\. Otherwise.*call suggest_assets here once.*\n.*report_use where you found it/); assert.match(BESIDE.ask, /^A2A Companion: this client also has a direct connection.*Go by what that one says.*never do it with these tools/)
  // Whatever state this side is in, it never forbids what the other side was allowed to do.
  for (const text of [...Object.values(BESIDE), INSTRUCTIONS.updated]) for (const no of text.match(/do not look anything up[^.]*/gi) ?? []) assert.match(no, /with these tools/)
})
test('one method is named with its organization, "not this time" calls nothing, and the exact text is shown once, before it leaves', () => {
  const { auto, ask } = INSTRUCTIONS
  assert.match(auto, /subtitle_check[^]*known_task_kinds[^]*too_wide[^]*not_matched[^]*which method of which organization you use[^]*Only after a yes call prepare_share: they read the exact text here and decide\.[^]*"Not this time": call nothing for this work[^]*stop_automatic_lookup[^]*Refused or not answered: carry on/)
  assert.doesNotMatch(auto, /show the exact text/, 'the preview here does that, so it is not approved in the chat as well')
  assert.match(ask, /which method of which organization you use[^]*call prepare_share with exactly that\. They read it in full on this computer and decide there/)
  const find = fs.readFileSync(new URL('../../adapters/claude/skills/find/SKILL.md', import.meta.url), 'utf8'); assert.match(find, /which method of which organization you use/); assert.match(find, /"Not this time"[^]*call nothing/)
})
test('agreed but no organization yet: the agent asks once which one, among those where it works, also in a new session of the same project', async (t) => {
  const service = await startStub(t); service.lookup = true; const { s, home, project } = await signedIn(t, CLAUDE, { service }), names = (r) => r.organizations.map((o) => o.name)
  const first = await s.call('suggest_assets', { task_kind: 'quiet_task' }); assert.deepEqual([first.code, first.suggestion.kind, names(first)], ['ORG_NOT_SELECTED', 'none', Object.values(service.names)]); assert.match(first.message, /用一句话问本人一次：这次使用哪个组织.*select_org/)
  assert.match((await s.call('suggest_assets', { task_kind: 'quiet_task' })).message, /已经问过本人，不要再问，直接继续工作/)
  assert.equal(service.contexts.size, 0, 'nothing is chosen for them'); assert.ok(!service.all().includes('quiet_task')); assert.equal(s.asked.length, 0)
  await s.call('select_org', { org_id: 'studio' }); assert.ok((await s.call('suggest_assets', { task_kind: 'x' })).items); await s.close()
  // Reminders were never enabled here.
  const next = openSession(t, { home, project, service }), again = await next.call('suggest_assets', { task_kind: 'quiet_task' }); assert.deepEqual([again.code, again.suggestion], ['ORG_NOT_SELECTED', { kind: 'one', org: { id: 'studio', name: service.names.studio } }]); assert.match(again.message, /这个项目上次用的是它/)
  const elsewhere = openSession(t, { home, project: tempDir(t), service }); assert.equal((await elsewhere.call('suggest_assets', { task_kind: 'x' })).suggestion.kind, 'none')
  // An organization where nothing would be looked up is not worth a question.
  service.quiet.add('studio'); const third = openSession(t, { home, project, service }), rest = await third.call('suggest_assets', { task_kind: 'x' }); assert.deepEqual([rest.suggestion.kind, rest.organizations.some((o) => o.org_id === 'studio')], ['none', false])
  for (const id of Object.keys(service.names)) service.quiet.add(id); const no = await third.call('suggest_assets', { task_kind: 'x' }); assert.deepEqual([no.code, no.details.missing], ['PRECONDITION', 'organization']); assert.match(no.message, /不要再问.*直接继续工作/)
  service.lookup = false; assert.equal((await third.call('suggest_assets', { task_kind: 'x' })).details.missing, 'person'); assert.ok(!service.all().includes('quiet_task'))
})
test('registering a use follows both switches: with either one off the person is asked here, and the service hears that they were', async (t) => {
  const service = await startStub(t); service.lookup = true; const { s } = await signedIn(t, CLAUDE, { service }); await s.call('select_org', { org_id: 'studio' })
  const USE = { ref: 'asset:a@1', purpose: 'internal_production', task_alias: 'e1' }, sent = () => service.named('report_use').map((r) => JSON.parse(r.body).input.explicit)
  assert.equal((await s.call('report_use', { ...USE, explicit: true })).use_id, 'use_1'); assert.deepEqual([s.asked.length, sent()], [0, [undefined]], 'the model cannot say it for the person')
  // No answer means no.
  service.quiet.add('studio'); assert.equal((await s.call('report_use', USE)).status, 'kept_local'); assert.deepEqual([s.asked.length, sent().length], [1, 1])
  s.answers.push(true); assert.equal((await s.call('report_use', USE)).use_id, 'use_1'); assert.deepEqual([s.asked.length, sent()], [2, [undefined, true]], 'one question with the text, then it is on their word')
  service.quiet.clear(); service.lookup = false; assert.equal((await s.call('report_use', USE)).status, 'kept_local'); assert.deepEqual([s.asked.length, sent().length], [3, 2])
})
test('switching off works while paused, here at once and at the service before anything else', async (t) => {
  const service = await startStub(t); service.lookup = true; const { s, home } = await signedIn(t, CLAUDE, { service, answers: [true] }); await s.call('select_org', { org_id: 'studio' }); await s.call('companion_pause'); const place = path.join(home, 'places.json'); assert.ok(fs.existsSync(place))
  const before = service.requests.length, off = await s.call('stop_automatic_lookup'); assert.deepEqual([off.automatic_lookup, off.service_informed], [false, false]); assert.match(off.note, /已在本机关闭/); assert.ok(!fs.existsSync(place), 'where which organization was used is forgotten too'); assert.equal(service.requests.length, before, 'paused means nothing is sent')
  assert.equal((await s.call('companion_status')).automatic_lookup.agreed, false); await s.call('companion_pause', { resume: true }); await s.call('search_assets', { query: 'x' })
  assert.equal(service.lookup, false); const urls = service.requests.slice(before).map((r) => r.url); assert.ok(urls.indexOf('/v1/ops/stop_automatic_lookup') < urls.indexOf('/v1/ops/search_assets')); assert.equal((await s.call('suggest_assets', { task_kind: 'x' })).details.missing, 'person')
})
test('someone who takes their time to sign in still hears that automatic lookup is on, and for which organization', async (t) => {
  for (const fixedOrg of [null, 'studio']) {
    const service = await startStub(t, { fixedOrg }); service.lookup = true; const s = openSession(t, { home: tempDir(t), project: tempDir(t), service, client: CODEX })
    const { login_url } = await s.call('companion_connect'); await service.consent(login_url); for (let n = 0; n < 50 && !service.named('whoami').length; n++) await new Promise((r) => setTimeout(r, 50)); await new Promise((r) => setTimeout(r, 300))
    const late = await s.call('companion_connect'); assert.equal(late.status, 'connected'); assert.match(late.automatic_lookup, /call suggest_assets once/); assert.equal(late.org_name, fixedOrg ? service.names.studio : undefined)
  }
})
