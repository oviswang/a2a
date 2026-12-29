/** The client is updated to a version the Companion has not been checked with: real bridge processes against the stub service. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { State } from '../../packages/companion-core/src/state.mjs'
import { INSTRUCTIONS } from '../../packages/companion-core/src/bridge.mjs'
import { startStub, openSession, run, tempDir, contents, place, CLAUDE, CODEX } from '../../packages/companion-core/testing/kit.mjs'

const SHARE = { title: '重复提醒的判断', payload: { purpose: '先区分动作是否完成。' } }
async function signedIn(t, client = CLAUDE, { service } = {}) {
  service ??= await startStub(t)
  const home = tempDir(t), project = tempDir(t), s = openSession(t, { home, project, service, client })
  await s.signIn()
  return { s, service, home, project }
}
const at = (version, base = CLAUDE) => ({ ...base, clientInfo: { ...base.clientInfo, version } })
/** What the probe leaves behind once a version was checked. */
const checked = (home, version) => { const r = JSON.parse(fs.readFileSync(new URL('../../packages/companion-core/evidence/claude_code-2.1.358-local_cli.json', import.meta.url), 'utf8')); new State(home).write(`evidence/claude_code-${version}-local_cli`, { ...r, version }) }
const kept = (home) => fs.readFileSync(path.join(home, 'tokens.json'), 'utf8')

test('a client update keeps the sign-in: said once, nothing is sent meanwhile, and once checked it works again without signing in', async (t) => {
  const service = await startStub(t); service.lookup = true
  const { s, home, project } = await signedIn(t, CLAUDE, { service }); await s.close()
  const before = kept(home), requests = service.requests.length, new359 = at('2.1.359')
  const a = openSession(t, { home, project, service, client: new359 }); assert.equal((await a.ready).result.instructions, INSTRUCTIONS.updated); assert.ok(!(await a.tools()).some((x) => x.name === 'select_org'), 'an unknown version is not treated as checked')
  const status = await a.call('companion_status'), { message, note } = status.client_update
  assert.match(note, /Tell the person this once/); assert.match(message, /你的 Claude Code 更新到了 2\.1\.359.*暂时不能每次会话选择组织。你的登录还在。.*\nClaude Code was updated to 2\.1\.359\..*Your sign-in is kept\./)
  for (const line of message.split('\n')) assert.ok(line.endsWith(`a2a-companion.mjs" probe --client claude_code --home "${home}"`), line)
  // Whoever asks later hears it again; the agent is not told to bring it up again.
  assert.match((await a.call('companion_status')).client_update.note, /was told/)
  for (const [tool, args] of [['suggest_assets', { task_kind: 'quiet_task' }], ['search_assets', { query: 'x' }], ['whoami', {}], ['prepare_share', SHARE]]) { const r = await a.call(tool, args); assert.deepEqual([r.code, r.client_update], ['CLIENT_NOT_CHECKED', undefined], tool); assert.match(r.message, /登录还在，没有发送任何内容[^]*The sign-in is kept and nothing was sent/) }
  assert.equal(service.requests.length, requests, 'nothing left this machine'); await a.close()
  const b = openSession(t, { home, project, service, client: new359 }); assert.equal((await b.ready).result.instructions, INSTRUCTIONS.ask); assert.equal((await b.call('search_assets', { query: 'x' })).client_update, undefined); await b.close()
  assert.equal(kept(home), before)
  // Back to the version that was checked, and on to the new one after the check: the same sign-in.
  const old = openSession(t, { home, project, service }); assert.equal((await old.call('select_org', { org_id: 'studio' })).status, 'bound'); await old.close()
  checked(home, '2.1.359')
  const c = openSession(t, { home, project, service, client: new359 }); assert.equal((await c.ready).result.instructions, INSTRUCTIONS.auto); assert.equal((await c.call('select_org', { org_id: 'studio' })).status, 'bound'); assert.ok((await c.call('suggest_assets', { task_kind: 'x' })).items); assert.equal((await c.call('companion_status')).client_update, undefined)
  assert.equal(service.clients.length, 1, 'no second sign-in')
  // The next unknown version is a new one, and is said again.
  const d = openSession(t, { home, project, service, client: at('2.1.360') }); assert.match((await d.call('search_assets', { query: 'x' })).client_update.message, /2\.1\.360/)
})
test('the message about the update comes with one answer only, whichever window gives it', async (t) => {
  const { s, home, project, service } = await signedIn(t, CODEX); await s.close()
  const windows = Array.from({ length: 4 }, () => openSession(t, { home, project, service, client: at('0.181.0-alpha.22', CODEX) }))
  const answers = (await Promise.all(windows.flatMap((w) => [w.call('search_assets', { query: 'x' }), w.call('whoami')]))).filter((r) => r.client_update)
  assert.equal(answers.length, 1); assert.match(answers[0].client_update.message, /你的 Codex 更新到了 0\.181\.0-alpha\.22，/); assert.equal(answers[0].code, 'CLIENT_NOT_CHECKED')
  // Nobody is told of an update who was never signed in, or whose client is not one the probe can check.
  const fresh = openSession(t, { home: tempDir(t), project, service, client: at('2.1.359') }), r = await fresh.call('whoami'); assert.deepEqual([r.code, r.client_update], ['LOGIN_REQUIRED', undefined]); assert.match((await fresh.call('companion_status')).isolation, /probe --client claude_code/)
  const cloud = openSession(t, { home, project, service, client: CLAUDE, env: { CLAUDE_CODE_REMOTE: 'true' } }); assert.equal((await cloud.call('whoami')).client_update, undefined)
})
test('choosing one fixed organization until the version is checked: automatic lookup is off for it, and the earlier sign-in stays as it is', async (t) => {
  const service = await startStub(t); service.lookup = true
  const { s, home, project } = await signedIn(t, CLAUDE, { service }); await s.close()
  const before = kept(home); service.fixedOrg = 'guild'; service.lookup = false
  const a = openSession(t, { home, project, service, client: at('2.1.359') }), start = await a.call('companion_connect'); assert.match(start.note, /自动查找先关闭，直到你在授权页面上为这个连接同意[^]*Automatic lookup is off until you agree to it for this connection/)
  await service.consent(start.login_url); const on = await a.call('companion_connect'); assert.deepEqual([on.status, on.org_name, on.automatic_lookup], ['connected', 'Guild', undefined])
  assert.equal(service.clients.at(-1).scope, 'a2a offline_access'); assert.equal((await a.call('search_assets', { query: 'x' })).items[0].org, 'guild'); assert.equal((await a.call('suggest_assets', { task_kind: 'x' })).details.missing, 'person')
  assert.equal(kept(home), before); assert.deepEqual(service.revoked, []); await a.close()
  service.fixedOrg = null; checked(home, '2.1.359')
  const b = openSession(t, { home, project, service, client: at('2.1.359') }); assert.equal((await b.call('select_org', { org_id: 'studio' })).status, 'bound'); assert.equal((await b.call('search_assets', { query: 'x' })).items[0].org, 'studio'); assert.equal(service.clients.length, 2)
})
test('someone who had tied the sign-in to one organization notices nothing of an update', async (t) => {
  const service = await startStub(t, { fixedOrg: 'studio' }); service.lookup = true; service.expiresIn = 1
  const { s, home, project } = await signedIn(t, CLAUDE, { service }); assert.equal((await s.call('search_assets', { query: 'x' })).items[0].org, 'studio'); await s.close()
  const a = openSession(t, { home, project, service, client: at('2.1.359') }); assert.equal((await a.ready).result.instructions, INSTRUCTIONS.auto)
  assert.ok((await a.call('suggest_assets', { task_kind: 'x' })).items); assert.equal((await a.call('companion_status')).client_update, undefined); await a.close()
  assert.ok(!fs.existsSync(path.join(home, 'tokens-single-org.json')), 'renewed where it is'); assert.equal(service.clients.length, 1)
  // Signed out and in again in this version it is a sign-in of its own, not one that claims to choose per session.
  service.refresh.clear(); service.tokens.clear(); const b = openSession(t, { home, project, service, client: at('2.1.359') }); assert.equal((await b.call('whoami')).code, 'LOGIN_REQUIRED'); assert.equal((await b.signIn()).status, 'connected')
  assert.deepEqual([fs.existsSync(path.join(home, 'tokens-single-org.json')), fs.existsSync(path.join(home, 'tokens.json')), service.clients.at(-1).scope], [true, false, 'a2a offline_access'])
})
test('switching automatic lookup off after an update also holds for the sign-in that waits', async (t) => {
  for (const [way, args, down] of [['stop_automatic_lookup', {}, false], ['companion_forget', { what: 'permissions' }, false], ['stop_automatic_lookup', {}, true]]) {
    const service = await startStub(t); service.lookup = true
    const { s, home, project } = await signedIn(t, CLAUDE, { service }); await s.close()
    const a = openSession(t, { home, project, service, client: at('2.1.359') }); service.down = down; const off = await a.call(way, args)
    if (way === 'companion_forget') assert.deepEqual([off.status, off.automatic_lookup.service_informed], ['revoked', true]); else assert.equal(off.automatic_lookup, false)
    assert.equal(service.lookup, down); await a.close(); service.down = false; checked(home, '2.1.359')
    const b = openSession(t, { home, project, service, client: at('2.1.359') }); assert.equal((await b.ready).result.instructions, INSTRUCTIONS.ask); await b.call('select_org', { org_id: 'studio' }); assert.equal((await b.call('suggest_assets', { task_kind: 'x' })).details.missing, 'person'); assert.equal(service.lookup, false)
  }
})
test('the check says what came of it, writes only where it was told to, and an unusable program changes nothing', async (t) => {
  const elsewhere = tempDir(t), home = tempDir(t), dir = tempDir(t), fake = path.join(dir, 'claude'), args = (program) => ['probe', program, '--client', 'claude_code', '--home', home]
  const none = await run(args(path.join(dir, 'nothing')), { home: elsewhere, cwd: dir }); assert.equal(none.code, 1); assert.match(none.err, /没有找到[^]*was not found/); assert.equal(contents(home), '')
  // It starts, but never opens our server: nothing is proven. Without tmux the interactive part ends at once.
  fs.writeFileSync(fake, '#!/bin/sh\necho "2.1.359-beta.1 (Claude Code)"\n', { mode: 0o755 })
  const r = await run(args(fake), { home: elsewhere, cwd: dir, env: { PATH: dir } }); assert.equal(r.code, 0, r.err); assert.match(r.out, /未证实 {2}can_confirm：.*tmux/); assert.match(r.out, /已检查 2\.1\.359-beta\.1：没能证实[^]*could not be proven/)
  assert.deepEqual([new State(home).list('evidence'), new State(elsewhere).list('evidence')], [['claude_code-2.1.359-beta.1-local_cli'], []])
})

// ── Records count only where they were made ─────────────────────────────────────────────────
test('another system, or a policy file the record does not know: choosing pauses, the sign-in is kept, and one sentence says what to do', async (t) => {
  for (const [why, env] of [['another architecture', { A2A_TEST_ARCH: 'riscv64' }], ['a managed policy', { A2A_TEST_POLICY: '{"allowManagedHooksOnly":true}' }]]) {
    const service = await startStub(t); service.lookup = true
    const { s, home, project } = await signedIn(t, CLAUDE, { service }); assert.match((await s.call('companion_status')).check.checked_on, /^2026-\d\d-\d\d$/); await s.close()
    const before = kept(home), requests = service.requests.length, a = openSession(t, { home, project, service, env: place(env) })
    assert.equal((await a.ready).result.instructions, INSTRUCTIONS.updated, why); assert.ok(!(await a.tools()).some((x) => x.name === 'select_org'), why)
    const first = await a.call('suggest_assets', { task_kind: 'quiet_task' }); assert.equal(first.code, 'CLIENT_NOT_CHECKED'); const [zh, en] = first.client_update.message.split('\n')
    assert.ok(zh.startsWith('你的 Claude Code 2.1.358 还没有在这台电脑的系统上检查过，所以暂时不能每次会话选择组织。你的登录还在。运行这条命令检查：'), zh); assert.ok(en.startsWith('Claude Code 2.1.358 has not been checked on this kind of computer, so choosing an organization per session is paused. Your sign-in is kept. Run this to check: '), en)
    for (const line of [zh, en]) assert.ok(line.endsWith(`a2a-companion.mjs" probe --client claude_code --home "${home}"`), line)
    const again = await a.call('whoami'); assert.deepEqual([again.code, again.client_update], ['CLIENT_NOT_CHECKED', undefined], 'said once')
    const status = await a.call('companion_status'); assert.equal(status.check.checked_on, null); assert.equal(status.check.policy, env.A2A_TEST_POLICY ? 'managed' : 'none found')
    assert.deepEqual([service.requests.length, kept(home)], [requests, before], why); await a.close()
    // Where it was checked nothing was noticed, and it goes on.
    const b = openSession(t, { home, project, service }); assert.equal((await b.call('select_org', { org_id: 'studio' })).status, 'bound'); assert.equal((await b.call('companion_status')).client_update, undefined)
  }
})
test('a record made on this computer opens it again; one from an earlier adapter, or without saying where, does not', async (t) => {
  const { s, service, home, project } = await signedIn(t); await s.close(); const env = place({ A2A_TEST_ARCH: 'riscv64' }), name = 'evidence/claude_code-2.1.358-local_cli'
  const shipped = JSON.parse(fs.readFileSync(new URL('../../packages/companion-core/evidence/claude_code-2.1.358-local_cli.json', import.meta.url), 'utf8')), here = { ...shipped, os: 'linux-riscv64' }, state = new State(home)
  const works = async () => { const w = openSession(t, { home, project, service, env }), r = await w.call('select_org', { org_id: 'studio' }); await w.close(); return r.status === 'bound' }
  const { adapter: _a, ...noAdapter } = here, { os: _o, ...noSystem } = here, { policy: _p, ...noPolicy } = here
  for (const [record, ok] of [[here, true], [{ ...here, adapter: here.adapter - 1 }, false], [noAdapter, false], [noSystem, false], [noPolicy, false], [here, true]]) { state.write(name, record); assert.equal(await works(), ok, JSON.stringify([record.os, record.adapter, record.policy])) }
})
test('someone who had tied the sign-in to one organization notices nothing on any computer', async (t) => {
  const service = await startStub(t, { fixedOrg: 'studio' }); service.lookup = true; const { s, home, project } = await signedIn(t, CLAUDE, { service }); await s.close()
  const a = openSession(t, { home, project, service, env: place({ A2A_TEST_ARCH: 'riscv64', A2A_TEST_POLICY: '{}' }) }); assert.ok((await a.call('suggest_assets', { task_kind: 'x' })).items); assert.equal((await a.call('companion_status')).client_update, undefined); assert.equal(service.clients.length, 1)
})

for (const [client, name, version] of [[CLAUDE, 'claude_code', '2.1.358'], [CODEX, 'codex', '0.180.0']]) test(`${name}, the same version with and without rules of an organization: without, it may choose; with rules the record does not know, it may not, and says what helps`, async (t) => {
  const { s, service, home, project } = await signedIn(t, client), free = await s.call('companion_status'), before = kept(home)
  assert.deepEqual([free.check.policy, free.client_update, (await s.call('select_org', { org_id: 'studio' })).status], ['none found', undefined, 'bound']); await s.close()
  const requests = service.requests.length, a = openSession(t, { home, project, service, client, answers: [true, true], env: { A2A_TEST_POLICY: 'made_up = true' } })
  // What it may do.
  assert.ok(!(await a.tools()).some((x) => x.name === 'select_org')); assert.equal((await a.call('select_org', { org_id: 'studio' })).status, undefined)
  for (const [tool, args] of [['suggest_assets', { task_kind: 'x', explicit: true }], ['prepare_share', SHARE]]) assert.equal((await a.call(tool, args)).code, 'CLIENT_NOT_CHECKED', tool)
  assert.deepEqual([service.requests.length, a.asked, kept(home)], [requests, [], before], 'nothing was sent, no answer of the person could open it, the sign-in is kept')
  // What the person reads.
  const status = await a.call('companion_status'); assert.deepEqual([status.check.policy, status.check.checked_on], ['managed', null]); const text = status.client_update.message
  assert.ok(text.includes(version)); for (const line of text.split('\n')) assert.ok(line.endsWith(`probe --client ${name} --home "${home}"`), line); assert.doesNotMatch(text, /made_up|requirements|managed-settings/)
})
