/**
 * The packed plugin inside the installed Claude Code. The client is real; the model is a local stand-in
 * that replays fixed steps, so no account is used and nothing is paid. Skipped where it is not installed.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { build } from '../../packages/companion-core/package.mjs'
import { capabilitiesOf, records } from '../../packages/companion-core/src/capabilities.mjs'
import { startStubModel } from '../../packages/companion-core/probe/stub-model.mjs'
import { startStub, openSession, tempDir, contents, CLAUDE } from '../../packages/companion-core/testing/kit.mjs'

const version = /\d+\.\d+\.\d+/.exec(spawnSync('claude', ['--version'], { encoding: 'utf8' }).stdout ?? '')?.[0]
const skip = !version ? 'Claude Code is not installed' : capabilitiesOf('claude_code', version, 'local_cli', records()).known ? false : `Claude Code ${version} has no record for this computer`
const FAIL = 'node check.mjs', a2a = (tool, input = {}) => ({ tool: `mcp__plugin_a2a-companion_a2a__${tool}`, input }), bash = (command) => ({ tool: 'Bash', input: { command, description: 'x' } })

/** Installs the packed plugin the way a person does, into an empty profile. */
function installed(t, service, model) {
  const root = tempDir(t), dist = path.join(root, 'dist'), home = path.join(root, 'home'), project = path.join(root, 'project')
  fs.mkdirSync(home); fs.mkdirSync(project); build(dist)
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, projects: { [project]: { hasTrustDialogAccepted: true } } }))
  const env = { PATH: process.env.PATH, HOME: home, HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ANTHROPIC_API_KEY: 'probe-only-key', ANTHROPIC_BASE_URL: model.url, A2A_NO_BROWSER: '1' }
  const cli = (...args) => { const r = spawnSync('claude', args, { cwd: project, env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout }
  cli('plugin', 'validate', '--strict', path.join(dist, 'a2a-companion'))
  cli('plugin', 'marketplace', 'add', dist)
  cli('plugin', 'install', 'a2a-companion@a2a-fun', '--config', `service_url=${service.origin}/mcp`)
  const data = path.join(home, '.claude/plugins/data/a2a-companion-a2a-fun')
  const talk = (...extra) => new Promise((ok) => { const p = spawn('claude', ['-p', 'go', '--output-format', 'stream-json', '--verbose', '--allowedTools', 'Bash', 'Edit', 'Write', 'mcp__plugin_a2a-companion_a2a', ...extra], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; p.stdout.on('data', (d) => { out += d }); p.on('exit', () => ok(out.split('\n').filter(Boolean).map((l) => JSON.parse(l)))) })
  return { root, home, project, data, cli, talk }
}
const results = (events) => events.flatMap((e) => e.type === 'user' && Array.isArray(e.message.content) ? e.message.content : []).filter((c) => c.type === 'tool_result').map((c) => { const text = Array.isArray(c.content) ? c.content.map((x) => x.text).join('') : c.content; try { return JSON.parse(text) } catch { return text } })

test('installed plugin, fresh profile: nothing is sent, nothing is noticed, no file is written', { skip }, async (t) => {
  const service = await startStub(t), model = await startStubModel([bash(FAIL), bash('echo ok'), a2a('companion_status'), a2a('select_org', { org_id: 'studio' }), { text: 'done' }])
  t.after(model.close)
  const c = installed(t, service, model), r = results(await c.talk())
  assert.equal(r.at(-2).data.workspace, 'personal')
  assert.match(JSON.stringify(r.at(-1)), /LOGIN_REQUIRED/)
  assert.equal(service.requests.length, 0)
  assert.equal(contents(c.data), '')
})

test('installed plugin, signed in and enabled: checks are noticed only in an org session, one local notice, and uninstalling removes everything', { skip }, async (t) => {
  const steps = [], service = await startStub(t), model = await startStubModel(steps)
  t.after(model.close)
  const c = installed(t, service, model)
  fs.writeFileSync(path.join(c.project, 'check.mjs'), 'import fs from "node:fs"\nconsole.log("BAIT-output")\nprocess.exit(fs.existsSync("fixed") ? 0 : 1)\n')
  const person = openSession(t, { home: c.data, project: c.project, service, client: { ...CLAUDE, clientInfo: { ...CLAUDE.clientInfo, version } }, answers: [true] })
  await person.signIn()
  await person.call('companion_enable', { tests: [{ ref: 'unit', command: FAIL }] })
  await person.close()

  const work = [bash(FAIL), { tool: 'Write', input: { file_path: path.join(c.project, 'fixed'), content: 'BAIT-source' } }, bash(FAIL)]
  steps.push(...work, { text: 'done' })
  const before = service.requests.length
  await c.talk()
  assert.equal(service.requests.length, before, 'personal mode')
  assert.ok(!fs.existsSync(path.join(c.data, 'signals')))

  fs.rmSync(path.join(c.project, 'fixed'))
  steps.splice(0, steps.length, a2a('select_org', { org_id: 'studio' }), ...work, a2a('search_assets', { query: '检查' }), { text: 'done' })
  const events = await c.talk(), r = results(events)
  assert.equal(r[0].data.status, 'bound')
  assert.equal(r.at(-1).data.items[0].org, 'studio')
  const [file] = fs.readdirSync(path.join(c.data, 'signals')), signals = JSON.parse(fs.readFileSync(path.join(c.data, 'signals', file), 'utf8'))
  assert.deepEqual(signals.issues.map((i) => [i.test_ref, i.open, i.attempts.map((a) => a.result)]), [['unit', false, ['fail', 'pass']]])
  assert.ok(signals.shown_turn, 'the notice was handed to the client')
  assert.ok(!model.requests.some((q) => q.includes('由失败变为通过')), 'and not to the model')
  assert.ok(!(service.all() + contents(c.data)).includes('BAIT'))
  assert.ok(service.requests.every((q) => !q.body.includes('unit')), 'no check result left the machine')
  assert.equal(service.contexts.size, 0, 'the session handle was closed at the end')

  c.cli('plugin', 'uninstall', 'a2a-companion@a2a-fun')
  assert.ok(!fs.existsSync(c.data) || contents(c.data) === '', 'uninstalling removes local state')
})
