/**
 * Controlled probe of an installed client. The client is real; the model is a local stand-in, the
 * home directory is temporary, and every other network destination is unreachable. A capability
 * counts only if the client was seen doing it here.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { startStubModel } from './stub-model.mjs'
import { ADAPTER, policyOf } from '../src/capabilities.mjs'

const RECORDER = fileURLToPath(new URL('./recorder.mjs', import.meta.url))
const nonce = (p) => `${p}-${randomBytes(5).toString('hex')}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const FAIL = 'node -e "process.exit(3)"', PASS = 'node -e "process.exit(0)"'

const CLIENTS = {
  claude_code: {
    bash: 'Bash', arg: 'command', mcp: (t) => ({ tool: `mcp__plugin_a2a-probe_probe__${t}` }),
    setup({ dir, url, hookArgs, mcpArgs, project }) {
      const plugin = path.join(dir, 'plugin'), h = [{ hooks: [{ type: 'command', command: process.execPath, args: hookArgs, timeout: 20 }] }]
      write(path.join(plugin, '.claude-plugin/plugin.json'), { name: 'a2a-probe', version: '0.0.1', description: 'probe' })
      write(path.join(plugin, 'hooks/hooks.json'), { hooks: { PostToolUse: h, PostToolUseFailure: h, Stop: h } })
      write(path.join(plugin, '.mcp.json'), { mcpServers: { probe: { command: process.execPath, args: mcpArgs } } })
      write(path.join(dir, '.claude.json'), { hasCompletedOnboarding: true, theme: 'dark', customApiKeyResponses: { approved: ['probe-only-key'], rejected: [] }, projects: { [project]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } } })
      const args = ['--plugin-dir', plugin, '--allowedTools', 'Bash', 'mcp__plugin_a2a-probe_probe__echo', 'mcp__plugin_a2a-probe_probe__ask']
      return { env: { ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: 'probe-only-key', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }, print: ['-p', 'PROMPT', ...args], tui: args }
    },
    screens: [], accept: ['Up', 'Enter'], trust: 'plugin loaded with --plugin-dir; folder marked trusted in a temporary profile',
  },
  codex: {
    bash: 'exec_command', arg: 'cmd', mcp: (t) => ({ tool: t, namespace: 'mcp__probe' }),
    setup({ dir, url, hookArgs, mcpArgs, project }) {
      const q = JSON.stringify, h = [{ hooks: [{ type: 'command', command: [process.execPath, ...hookArgs].map((a) => `'${a}'`).join(' '), timeout: 20 }] }]
      write(path.join(dir, 'hooks.json'), { hooks: { PostToolUse: h, Stop: h } })
      fs.writeFileSync(path.join(dir, 'config.toml'), `check_for_update_on_startup = false\nmodel = "probe-model"\nmodel_provider = "probe"\n[model_providers.probe]\nname = "probe"\nbase_url = ${q(`${url}/v1`)}\nwire_api = "responses"\nenv_key = "PROBE_KEY"\n[mcp_servers.probe]\ncommand = ${q(process.execPath)}\nargs = ${q(mcpArgs)}\n[projects.${q(project)}]\ntrust_level = "trusted"\n`)
      return { env: { CODEX_HOME: dir, PROBE_KEY: 'x' }, print: ['exec', '--skip-git-repo-check', '--dangerously-bypass-hook-trust', 'PROMPT'], tui: ['--no-daemon'] }
    },
    // The client itself makes the person review new hooks before any of them can run.
    screens: [[/Hooks need review/, ['Down', 'Enter']]], accept: ['Down', 'Enter'], trust: 'interactive: hooks accepted on the client\'s own review screen; non-interactive: its flag that skips that review; folder marked trusted in a temporary profile',
  },
}
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)) }

export async function probe(client, program, say = () => {}) {
  const c = CLIENTS[client]
  if (!c) throw new Error('no probe for this client')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-probe-'))), project = path.join(root, 'project')
  fs.mkdirSync(project)
  const prompt = nonce('PROMPT'), fragment = nonce('FRAGMENT'), card = nonce('CARD')
  const bash = (command) => ({ tool: c.bash, input: { [c.arg]: command, ...(client === 'claude_code' ? { description: 'probe' } : {}) } })
  const base = [bash(FAIL), bash(PASS), { ...c.mcp('echo'), input: { fragment } }]
  /** One client process with its own profile, log and stand-in model. */
  const prepare = async (name, steps) => {
    const dir = path.join(root, name), log = path.join(root, `${name}.jsonl`), model = await startStubModel(steps)
    fs.mkdirSync(dir); fs.writeFileSync(log, '')
    const s = c.setup({ dir, url: model.url, project, hookArgs: [RECORDER, 'hook', log, card], mcpArgs: [RECORDER, 'mcp', log] })
    const env = { PATH: process.env.PATH, HOME: dir, TERM: 'xterm-256color', HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1', ...s.env }
    return { ...s, env, model, events: () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) }
  }
  const printed = async (name) => {
    const s = await prepare(name, [...base, { text: 'done' }])
    await new Promise((ok) => { const p = spawn(program, s.print.map((a) => a === 'PROMPT' ? prompt : a), { cwd: project, env: s.env, stdio: 'ignore' }); const t = setTimeout(() => p.kill('SIGKILL'), 90_000); p.on('error', ok).on('exit', () => { clearTimeout(t); ok() }) })
    s.model.close()
    return { events: s.events(), requests: s.model.requests }
  }
  const observed = {}
  const saw = (capability, result, evidence) => { observed[capability] = { result: !!result, evidence: result ? evidence : `not observed: ${evidence}` }; say(result ? `通过  ${capability}` : `未证实  ${capability}：${observed[capability].evidence}`) }
  try {
    const version = /\d+\.\d+\.\d+(-[\w.]+)?/.exec(spawnSync(program, ['--version'], { env: { PATH: process.env.PATH, HOME: root, CODEX_HOME: root }, encoding: 'utf8' }).stdout ?? '')?.[0]
    if (!version) throw Object.assign(new Error('client not found'), { code: 'CLIENT_NOT_FOUND' })
    const [a, b] = await Promise.all([printed('one'), printed('two')])
    const of = (r, k, v) => r.events.filter((e) => e[k] === v), call = (r) => of(r, 'mcp', 'call')[0]
    const ids = [a, b].map((r) => ({ pids: new Set(r.events.filter((e) => e.pid).map((e) => e.pid)), sessions: new Set([...of(r, 'mcp', 'call').map((e) => e.session), ...r.events.filter((e) => e.hook).map((e) => e.session)]) }))
    saw('can_bind_context', ids.every((i) => i.pids.size === 1 && i.sessions.size === 1 && ![...i.sessions].includes(null)) && [...ids[0].pids][0] !== [...ids[1].pids][0] && [...ids[0].sessions][0] !== [...ids[1].sessions][0],
      'two sessions started two bridge processes; each saw one session id, equal to the id in its hook events')
    saw('can_read_selected', [a, b].every((r) => call(r)?.arguments.fragment === fragment && Object.keys(call(r).arguments).length === 1 && !call(r).whole.includes(prompt)),
      'the tool call carried the chosen fragment and no part of the prompt')
    saw('can_return_context', [a, b].every((r) => r.requests.some((q) => q.includes(`reply-${call(r)?.pid}-1`))), 'the tool result was in the next model request')
    const tools = (r) => r.events.filter((e) => e.hook && [FAIL, PASS].includes(e.command)).map((e) => `${e.hook}:${e.command === FAIL ? 'fail' : 'pass'}`).join(',')
    const expected = client === 'claude_code' ? 'PostToolUseFailure:fail,PostToolUse:pass' : 'PostToolUse:fail,PostToolUse:pass'
    saw('can_hook_tools', tools(a) === expected && tools(b) === expected, client === 'claude_code' ? 'a failing and a passing command arrived as different events' : 'both commands arrived as PostToolUse without an exit code, so results need the check command')

    const t = await terminal(program, await prepare('tui', [...base.slice(2), { ...c.mcp('ask'), input: { fragment } }, { text: 'done' }]), { project, prompt, fragment, card, screens: c.screens, accept: c.accept })
    saw('can_hook_stop', [a, b].every((r) => of(r, 'hook', 'Stop').length === 1) && t.cardShown && !t.cardInModel, t.reason ?? 'Stop arrived once per turn; the notice was on the person\'s screen and in no model request, including the next turn')
    saw('can_confirm', t.dialog && t.waited && t.yes, t.reason ?? 'the dialog was on screen, nothing was answered before a key was pressed, and choosing yes came back as yes')
    const init = of(a, 'mcp', 'initialize')[0]
    // The bridge compares what the client calls itself, so that is what counts here.
    return { client, version: init?.info?.version ?? version, runtime: 'local_cli', os: `${os.platform()}-${os.arch()}`, adapter: ADAPTER, channel: `${t.reason ? '' : 'interactive terminal and '}non-interactive run`, trust: c.trust, policy: policyOf(client), client_info: init?.info?.name ?? null,
      event_order: a.events.flatMap((e) => e.hook ? [e.hook] : e.mcp === 'call' ? ['(tool call)'] : []), event_fields: [...new Set(a.events.flatMap((e) => e.fields ?? []))].sort(),
      model: 'local stand-in, no account and no paid call', probed_at: new Date().toISOString(), observed }
  } finally {
    // A client that was just closed may write its log once more, which would bring the folder back.
    for (let i = 0; i < 10; i++) { try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* it is writing right now */ } await sleep(300); if (i > 2 && !fs.existsSync(root)) break }
  }
}

/** Drives the interactive client in tmux and presses keys the way a person would. */
async function terminal(program, s, { project, prompt, fragment, card, screens, accept }) {
  const none = (reason) => { s.model.close(); return { dialog: false, cardShown: false, cardInModel: false, reason } }
  if (spawnSync('tmux', ['-V']).status !== 0) return none('needs tmux to observe the interactive client')
  const socket = nonce('a2a'), tmux = (...a) => spawnSync('tmux', ['-L', socket, ...a], { encoding: 'utf8' }).stdout ?? '', q = (x) => `'${String(x).replaceAll("'", "'\\''")}'`
  const screen = () => tmux('capture-pane', '-p', '-t', 'p')
  const until = async (test, seconds) => { for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(300)) if (test()) return true; return false }
  const type = async (text) => { tmux('send-keys', '-t', 'p', '-l', text); await sleep(700); tmux('send-keys', '-t', 'p', 'Enter') }
  try {
    tmux('new-session', '-d', '-s', 'p', '-x', '160', '-y', '50', `cd ${q(project)} && exec env -i ${Object.entries(s.env).map(([k, v]) => `${k}=${q(v)}`).join(' ')} ${[program, ...s.tui].map(q).join(' ')}`)
    for (const [pattern, keys] of screens) if (await until(() => pattern.test(screen()), 15)) for (const k of keys) { await sleep(1500); tmux('send-keys', '-t', 'p', k) }
    if (!await until(() => /^\s*[❯›]/m.test(screen()), 20)) return none('the interactive client did not reach its prompt')
    await sleep(1500)
    await type(prompt)
    const dialog = await until(() => screen().includes(`probe-dialog ${fragment}`), 25)
    await sleep(1500)
    const answer = () => s.events().find((e) => e.mcp === 'answer'), waited = dialog && !answer()
    if (dialog) for (const k of accept) { tmux('send-keys', '-t', 'p', k); await sleep(500) }
    await until(answer, 5)
    const cardShown = await until(() => screen().includes(card), 15)
    await type('next')
    await until(() => s.events().filter((e) => e.hook === 'Stop').length >= 2, 15)
    return { dialog, waited, yes: answer()?.yes, cardShown, cardInModel: s.model.requests.some((r) => r.includes(card)) }
  } finally { tmux('kill-server'); s.model.close() }
}
