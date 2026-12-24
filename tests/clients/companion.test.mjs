/** The real bridge and hook processes against a stub service that keeps every byte it receives. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { startStub, openSession, hook, run, tempDir, contents, until, CLAUDE, CODEX, UNKNOWN } from '../../packages/companion-core/testing/kit.mjs'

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
    const { s, service } = await signedIn(t, client, { answers: yes(2) })
    await s.call('select_org', { org_id: 'studio' })
    assert.deepEqual((await s.call('search_assets', { query: '重复提醒' })).items, [{ ref: 'asset:a@1', org: 'studio' }])
    const p = await s.call('prepare_share', SHARE)
    assert.equal(p.status, 'confirmation_required')
    assert.equal((await s.call('commit_share', { intent_id: p.intent_id })).status, 'submitted')
    assert.deepEqual(service.proposals, [{ org: 'studio', ...SHARE }])
    const status = await s.call('companion_status')
    assert.match(status.reminders, /未启用.*手动/)
    assert.equal(status.permissions.project_discovery.allowed, false)
    assert.ok(!/已启用|正在留意|自动发现/.test(JSON.stringify(status)))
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
  const { s } = await signedIn(t, CLAUDE, { service, home, project }), before = service.requests.length
  const status = await s.call('companion_status')
  assert.deepEqual([status.workspace, status.org_name, status.suggestion.kind, status.suggestion.orgs.map((o) => o.name)], ['personal', null, 'ask', ['Studio', 'Guild']])
  for (const [tool, args] of [['search_assets', { query: 'x' }], ['suggest_assets', { task_kind: 'x' }], ['prepare_share', SHARE]]) {
    const r = await s.call(tool, args)
    assert.deepEqual([r.code, r.workspace, r.suggestion.kind], ['ORG_NOT_SELECTED', 'personal', 'ask'])
  }
  await s.close()
  assert.equal(service.requests.length, before)
})

test('[C06] an offline draft survives switching org and reconnecting, unsent, in its own partition, and the old authorization is dead', async (t) => {
  const { s, service, home, project } = await signedIn(t, CLAUDE, { answers: yes(2) })
  await s.call('select_org', { org_id: 'studio' })
  const oldContext = [...service.contexts.keys()][0]
  service.down = true
  const r = await s.call('prepare_share', SHARE)
  assert.equal(r.code, 'OFFLINE')
  assert.ok(r.draft_id)
  assert.equal((await s.call('select_org', { org_id: 'guild' })).code, 'NEW_SESSION_REQUIRED')
  service.down = false
  await s.call('close_context')
  await s.close()
  assert.ok(!service.contexts.has(oldContext), 'the old handle was closed')

  const other = (await signedIn(t, CLAUDE, { service, home, project, answers: yes(9) })).s
  await other.call('select_org', { org_id: 'guild' })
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
  assert.deepEqual(opened.filter((p) => !p.startsWith(home) && !p.startsWith(core) && !/\/a2a-[\w-]{24}\//.test(p)), [])
  assert.deepEqual(lines.filter(([w]) => w === 'spawn'), [])
  assert.ok(!contents(home).includes(bait) && !service.all().includes(bait) && !s.out.includes(bait))
  assert.ok(!service.all().includes('称呼'), 'a local preview is not sent')
})

test('[N04] the person refuses remote duplicate checking: no original or summary in network, reports, logs or queues', async (t) => {
  const original = 'BAIT 原文：第三集里他已经知道真相', summary = '先区分动作是否完成，再判断角色是否知情'
  for (const answers of [[true, false], [false]]) {                 // refuses this summary, or the permission itself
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
  for (const text of [key, key.slice(0, 50), chat, 'LOCAL-DRAFT-ONLY 未完成']) {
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
test('without a verified dialog the person decides in their own terminal, and a cloud session cannot send at all', async (t) => {
  const service = await startStub(t, { fixedOrg: 'studio' }), { s, home, project } = await signedIn(t, UNKNOWN, { service })
  const r = await s.call('prepare_share', SHARE)
  assert.equal(r.code, 'LOCAL_APPROVAL_REQUIRED')
  assert.match(r.command, /allow [0-9a-f]{10} --client other/)
  assert.deepEqual(s.asked, [])
  const code = /allow (\w+)/.exec(r.command)[1]
  assert.equal((await run(['allow', code, '--client', 'other'], { home, cwd: project, input: '同意\n' })).code, 3, 'not a terminal')
  assert.equal((await run(['resume', '--client', 'other'], { home, cwd: project })).code, 3)
  assert.equal(service.proposals.length, 0)
  const cloud = (await signedIn(t, CLAUDE, { service, env: { CLAUDE_CODE_REMOTE: 'true' } })).s
  assert.equal((await cloud.call('prepare_share', SHARE)).code, 'CONFIRMATION_REQUIRED')
  assert.equal(service.proposals.length, 0)
})
test('permissions are asked one at a time and refusing one sends nothing', async (t) => {
  const { s, service } = await signedIn(t, CLAUDE, { answers: [false, true, true] })
  await s.call('select_org', { org_id: 'studio' })
  const before = service.requests.length
  assert.equal((await s.call('suggest_assets', { task_kind: 'x' })).code, 'NOT_ALLOWED')
  assert.equal(service.requests.length, before)
  await s.call('suggest_assets', { task_kind: 'x' }); await s.call('report_use', { ref: 'asset:a@1' }); await s.call('suggest_assets', { task_kind: 'x' })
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
  const { s } = await signedIn(t, CLAUDE, { answers: [true, false] })
  await s.call('select_org', { org_id: 'studio' })
  await s.call('prepare_share', { title: 'a\u202eb\u200bc\u009b1m', payload: {} })
  assert.ok(s.asked[1].includes('a\\u202eb\\u200bc\\u009b1m'))
  assert.ok(!/[\u202e\u200b\u009b]/.test(s.asked[1]))
})
