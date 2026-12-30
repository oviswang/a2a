/**
 * The native way, with the real programs: no plugin, no Companion. A person adds the service to Claude Code or Codex with the command
 * on our website, signs in, works, shares, switches off, disconnects and comes back the next day. The programs are real; the model is a
 * local stand-in, the profile is temporary, and nothing but this machine can be reached. So it shows what the programs and the service
 * do with each other, never what an agent would decide.
 *
 *   node packages/companion-core/probe/native.mjs --programs <folder with node_modules/.bin> [--code <checkout>] [--out <file>] [--packs <folder>] [--only claude_code|codex] [--patience <seconds>] [--tool-list full]
 *
 * `--code` runs the service of another checkout. `--packs` keeps what each client gave the model, for scripts/trigger-probe. `--patience`:
 * how long a client is watched while the service says nothing; its own limit may be longer, then the result says so. `--tool-list full`: the
 * service runs with TOOL_LIST=full, so `full` is what every client gets then. Without it `full` is the list as a Companion gets it, which has
 * neither the hint to load the lookup tools at once nor the instructions that go with TOOL_LIST=full. Needs the repository, a PostgreSQL like
 * the tests, and tmux.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startStubModel } from './stub-model.mjs'

const REPO = fileURLToPath(new URL('../../../', import.meta.url)), RECORDER = fileURLToPath(new URL('./recorder.mjs', import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''), size = (x) => JSON.stringify(x).length
const PERSON = 'lin', ORG = 'studio', OTHER = 'my_other_server', QUIET = 'Automatic lookup is off'

const textOf = (c) => (typeof c === 'string' ? c : (c ?? []).map((x) => x.text ?? '').join(''))
const CLIENTS = {
  claude_code: {
    bin: 'claude', site: 'claude-code', config: '.claude.json', secrets: '.claude/.credentials.json', step: (t, input) => ({ tool: `mcp__a2a__${t}`, input }), model: (url) => ({ env: { ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: 'probe-only-key' }, args: [] }),
    env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' },
    before: (file) => fs.writeFileSync(file, JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark', myOwnNote: 'keep me' })), kept: (file) => { const c = JSON.parse(read(file)); return JSON.stringify([c.myOwnNote, c.theme, c.mcpServers?.[OTHER]]) }, entries: (file) => Object.keys(JSON.parse(read(file)).mcpServers ?? {}),
    ask: (prompt) => ['-p', prompt, '--allowedTools', 'mcp__a2a'], bare: (prompt) => ['-p', prompt],
    // With an address of its own for the model this client sends every tool in full. People signed in with their account get this instead: most tools by name only.
    ways: { usual: { ENABLE_TOOL_SEARCH: 'true' }, all_at_once: { ENABLE_TOOL_SEARCH: 'false' } },
    results: (r) => (r.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result').map((b) => textOf(b.content)),
    tools: (r) => (r.tools ?? []).filter((t) => t.name.startsWith('mcp__a2a__')).map((t) => ({ name: t.name.slice(10), description: t.description, input_schema: t.input_schema, later: !!t.defer_loading })),
    later: (r) => [...new Set([...JSON.stringify(r.messages ?? []).matchAll(/mcp__a2a__(\w+)/g)].map((m) => m[1]))],
  },
  codex: {
    bin: 'codex', site: 'codex-cli', config: '.codex/config.toml', secrets: '.codex/.credentials.json', env: { PROBE_KEY: 'x' },
    // With the model it chooses itself this client lets the model write scripts that call the tools. A model it does not know gets every tool in full.
    step: (t, input, way) => (way === 'all_at_once' ? { tool: t, namespace: 'mcp__a2a', input } : { script: `try { const r = await tools.mcp__a2a__${t}(${JSON.stringify(input)}); text(r.content.map((c) => c.text).join('')) } catch (e) { text(String(e)) }` }),
    model: (url) => ({ env: {}, args: ['-c', `model_providers.probe.base_url="${url}/v1"`] }), ways: { usual: [], all_at_once: ['-c', 'model="probe-model"'] },
    // A few at a time: this client cuts the middle out of a long answer, however much was asked for.
    catalogue: (from, to) => ({ script: `// @exec: {"max_output_tokens": 1000000}\ntext(JSON.stringify(ALL_TOOLS.filter((t) => t.name.startsWith('mcp__a2a__')).slice(${from}, ${to})))` }),
    before: (file) => fs.writeFileSync(file, '# my own notes, keep them\ncheck_for_update_on_startup = false\nmodel_provider = "probe"\n\n[model_providers.probe]\nname = "probe" # a comment at the end of a line\nbase_url = "http://127.0.0.1:9/v1"\nwire_api = "responses"\nenv_key = "PROBE_KEY"\n'),
    kept: (file) => read(file).replace(/\n*\[mcp_servers\.a2a\][^[]*/, '\n').trim(), entries: (file) => [...read(file).matchAll(/^\[mcp_servers\.([\w-]+)\]/gm)].map((m) => m[1]),
    ask: (prompt) => ['exec', '--skip-git-repo-check', '-c', 'approval_policy="never"', prompt], bare: (prompt) => ['exec', '--skip-git-repo-check', prompt],
    results: (r) => (r.input ?? []).filter((i) => ['function_call_output', 'custom_tool_call_output'].includes(i.type)).map((i) => textOf(i.output)),
    tools: (r) => (r.tools ?? []).filter((t) => t.name === 'mcp__a2a').flatMap((n) => n.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters, later: !!t.defer_loading }))),
    later: () => [],
  },
}
/** The longest beginning of `whole` that stands in `there`. */
export function beginningIn(whole, there) { let a = 0, b = whole.length; while (a < b) { const m = (a + b + 1) >> 1; if (there.includes(whole.slice(0, m))) a = m; else b = m - 1 } return a }
const strings = (x) => (typeof x === 'string' ? [x] : x && typeof x === 'object' ? Object.values(x).flatMap(strings) : [])
const texts = (schema) => (schema && typeof schema === 'object' ? [...(typeof schema.description === 'string' ? [schema.description] : []), ...Object.values(schema).flatMap(texts)] : [])
/** What one request to the model holds of ours: which instructions, which tools with which text, and how much room they take. */
export function given(client, request, service) {
  const c = CLIENTS[client], all = strings(request).join('\n'), tools = c.tools(request), listed = new Map(service.tools.map((t) => [t.name, t])), full = tools.filter((t) => !t.later)
  const cut = beginningIn(service.instructions, all), names = [...new Set([...tools.filter((t) => t.later).map((t) => t.name), ...c.later(request)])].filter((n) => listed.has(n) && !full.some((t) => t.name === n))
  return {
    instructions: { of: service.instructions.length, arrived: cut, whole: cut === service.instructions.length, first_line_whole: cut >= service.instructions.split('\n')[0].length },
    tools_in_full: full.map((t) => t.name), tools_by_name_only: names, tools_not_shown: service.tools.map((t) => t.name).filter((n) => !full.some((t) => t.name === n) && !names.includes(n)),
    descriptions_changed: full.filter((t) => t.description !== listed.get(t.name)?.description).map((t) => ({ name: t.name, of: listed.get(t.name)?.description.length ?? null, arrived: beginningIn(listed.get(t.name)?.description ?? '', t.description ?? '') })),
    fields_without_their_text: full.filter((t) => texts(listed.get(t.name)?.inputSchema).some((d) => !texts(t.input_schema).includes(d))).map((t) => t.name),
    characters: { definitions: full.reduce((n, t) => n + size({ name: t.name, description: t.description, input_schema: t.input_schema }), 0), instructions: cut, whole_request: size(request) },
  }
}

export async function native(client, program, { code = REPO, packs, patience = 130, toolList = 'short', say = () => {} } = {}) {
  const c = CLIENTS[client], { place, LABEL, FAR_AWAY } = await import(path.join(REPO, 'scripts/probe-place.ts'))
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-native-'))), home = path.join(root, 'home'), project = path.join(root, 'project'), urls = path.join(root, 'urls'), config = path.join(home, c.config), out = { client, steps: {} }
  for (const d of [project, path.dirname(config), path.join(home, path.dirname(c.secrets))]) fs.mkdirSync(d, { recursive: true })
  // Stands in for the browser: notes the address, and the person below opens it.
  fs.writeFileSync(path.join(root, 'browser'), `#!/bin/sh\nprintf '%s\\n' "$1" >> '${urls}'\n`, { mode: 0o755 })
  const base = { PATH: process.env.PATH, HOME: home, TERM: 'xterm-256color', LANG: 'C.UTF-8', BROWSER: path.join(root, 'browser'), HTTPS_PROXY: FAR_AWAY, HTTP_PROXY: FAR_AWAY, NO_PROXY: '127.0.0.1', ...c.env }
  const version = /\d+\.\d+\.\d+(-[\w.]+)?/.exec(spawnSync(program, ['--version'], { env: base, encoding: 'utf8' }).stdout ?? '')?.[0]
  if (!version) { fs.rmSync(root, { recursive: true, force: true }); return { client, skipped: `the program ${program} is not here` } }
  out.version = version
  const p = await place(root, { code, env: { TOOL_LIST: toolList, PLATFORM_FEEDBACK: 'on', TEAM_EMAILS: 'team@demo.invalid' } })
  const active = () => p.sql(`SELECT id, client_kind, client_id, auto_lookup_at IS NOT NULL AS auto FROM connections WHERE status='active' AND user_id=$1`, [`user_${PERSON}`]), calls = (since) => p.door.seen.slice(since).filter((s) => s.method === 'tools/call').map((s) => s.tool), mark = () => p.door.seen.length
  /** Without what is new in every run: addresses, folders and one-time values. */
  const plain = (s) => s.replace(/https?:\/\/[^\s"]*\/oauth\/authorize\?\S*/g, '<address for signing in>').replaceAll(p.origin, 'https://service').replaceAll(root, '<temporary>').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')

  /** One run of the program. `person` is called with every address it opens in the browser. */
  const run = (args, { env = {}, ms = 60_000, person } = {}) => new Promise((ok) => {
    fs.rmSync(urls, { force: true }); let text = '', opened = 0, killed = false
    const t0 = Date.now(), s = spawn(program, args, { cwd: project, env: { ...base, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }), stop = setTimeout(() => { killed = true; s.kill('SIGKILL') }, ms)
    const look = setInterval(() => { const list = read(urls).split('\n').filter(Boolean); while (opened < list.length) void person?.(list[opened++]) }, 100)
    for (const o of [s.stdout, s.stderr]) o.on('data', (d) => { text += d })
    s.on('error', (e) => { text += e.message }).on('close', (code_) => { clearTimeout(stop); clearInterval(look); ok({ code: code_, text: plain(text), ms: Date.now() - t0, killed, opened }) })
  })
  /** The same in a terminal: one of them refuses to sign in without. */
  const inTerminal = async (args, person) => {
    const socket = `a2a${process.pid}${Date.now() % 1e6}`, tmux = (...a) => spawnSync('tmux', ['-L', socket, ...a], { encoding: 'utf8' }).stdout ?? '', q = (x) => `'${String(x).replaceAll("'", "'\\''")}'`, done = path.join(root, 'done')
    fs.rmSync(urls, { force: true }); fs.rmSync(done, { force: true })
    try {
      tmux('new-session', '-d', '-s', 'p', '-x', '200', '-y', '50', `cd ${q(project)}; env -i ${Object.entries(base).map(([k, v]) => `${k}=${q(v)}`).join(' ')} ${[program, ...args].map(q).join(' ')}; echo $? > ${q(done)}; sleep 60`)
      let opened = 0
      for (const end = Date.now() + 40_000; Date.now() < end && !read(done); await sleep(150)) { const list = read(urls).split('\n').filter(Boolean); while (opened < list.length) await person(list[opened++]) }
      return { code: read(done) ? Number(read(done)) : null, text: plain(tmux('capture-pane', '-p', '-J', '-t', 'p')), opened }
    } finally { tmux('kill-server') }
  }
  /** A new conversation in which the stand-in takes these steps. */
  const talk = async (steps, { how = c.ask, ms = 60_000, way = 'usual' } = {}) => {
    const model = await startStubModel(steps), at = c.model(model.url), args = how('Please do your work.'), extra = c.ways[way]
    const from = mark(), r = await run(client === 'codex' ? [args[0], ...at.args, ...extra, ...args.slice(1)] : args, { env: { ...at.env, ...(client === 'codex' ? {} : extra) }, ms }); model.close()
    const requests = model.requests.map((x) => JSON.parse(x)).filter((x) => x.tools?.length || x.input?.some((i) => i.type === 'additional_tools'))
    return { ...r, requests, results: requests.length ? c.results(requests.at(-1)) : [], calls: calls(from) }
  }
  const t = c.step, answered = (json) => { try { return JSON.parse(c.results(json).at(-1)) } catch { return JSON.parse(/\{[\s\S]*\}/.exec(c.results(json).at(-1) ?? '')?.[0] ?? '{}') } }
  const sign = (decision, more = {}) => async (url) => { const back = await p.at.consent(url, PERSON, `org:${ORG}`, decision, more); await fetch(back).then((r) => r.text(), () => {}) }
  const press = async (change) => { const b = p.at.browser(PERSON), page = await b.signedIn(await b.open('/connections'), PERSON); const id = /name="connection" value="([^"]+)"/.exec(page.text)?.[1]; if (!id) throw new Error('no connection on the page'); return b.submit(page, { change, connection: id }) }   // the page has other forms above it
  const signIn = (person) => (client === 'claude_code' ? inTerminal(['mcp', 'login', 'a2a'], person) : run(['mcp', 'login', 'a2a'], { person }))
  const step = async (name, shows, work) => {
    let r; try { r = await work() } catch (e) { r = [false, `the probe itself failed: ${plain(String(e?.stack ?? e)).slice(0, 600)}`] }
    out.steps[name] = { shows, result: !!r[0], evidence: r[1], ...(r[2] ? { seen: JSON.parse(plain(JSON.stringify(r[2]))) } : {}) }; say(`${client} ${name} ${r[0] ? 'yes' : 'NO '} ${r[1]}`)
  }

  try {
    out.label = LABEL; out.commit = p.commit
    await p.sql('UPDATE orgs SET auto_suggest=true WHERE id=$1', [ORG])
    const entry = JSON.parse(read(path.join(code, 'site/agents.json'))).agents.find((a) => a.id === c.site), command = entry.snippet.replaceAll('{endpoint}', `${p.origin}/mcp`).split(' ').slice(1)
    out.commands = [entry.snippet, entry.then.run]
    c.before(config)
    const other = client === 'claude_code' ? ['mcp', 'add', OTHER, '--scope', 'user', '--', process.execPath, RECORDER, 'mcp', path.join(root, 'other.jsonl')] : ['mcp', 'add', OTHER, '--', process.execPath, RECORDER, 'mcp', path.join(root, 'other.jsonl')]
    if ((await run(other)).code !== 0) throw new Error('the other server could not be added')
    const was = c.kept(config)
    let refusals = 0
    const refuse = async (url) => { refusals++; await sign('deny')(url) }

    await step('N1', 'adding leaves everything else in the settings as it was', async () => {
      const r = await run(command, { person: refuse })
      return [c.kept(config) === was && c.entries(config).sort().join() === ['a2a', OTHER].sort().join(), 'the entry is there once, the other server, own values and comments are the same characters', { exit: r.code, said: r.text.slice(-400), pages_opened_by_adding: r.opened }]
    })
    await step('N2', 'refusing connects nothing; approving gives one connection and looks nothing up', async () => {
      const first = await signIn(refuse), none = (await active()).length, from = mark(), second = await signIn(sign('approve', { decision: 'lookup' })), now = await active()
      return [refusals > 0 && none === 0 && second.code === 0 && now.length === 1 && now[0].auto && calls(0).length === 0, 'no connection after a refusal, one after approving, with automatic lookup as ticked, and no tool was called until then',
        { exit_after_refusal: first.code, said_after_refusal: first.text.trim().slice(-300), consent_pages_for_one_refused_sign_in: first.opened, connections: now.length, kind: now[0]?.client_kind, requests_while_signing_in: p.door.seen.slice(from).length }]
    })
    const [connection] = await active(), service = {}
    const rename = (name) => p.sql(`UPDATE oauth_store SET payload=jsonb_set(payload,'{client_name}',to_jsonb($1::text)) WHERE model='Client' AND id=$2`, [name, connection.client_id])
    await step('N3', 'what reaches the model', async () => {
      const [{ name }] = await p.sql(`SELECT payload->>'client_name' AS name FROM oauth_store WHERE model='Client' AND id=$1`, [connection.client_id]), seen = {}
      const token = await p.at.authorize({ user: 'mei', clientName: 'probe', singleOrg: ORG, autoLookup: true }), [mine] = await p.sql(`SELECT client_id FROM connections WHERE status='active' AND user_id='user_mei'`)
      const rpc = async (method, params = {}) => (await (await fetch(`${p.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token.accessToken}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result
      const START = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '0' } }
      for (const list of toolList === 'full' ? ['full'] : ['short', 'full']) {
        // Otherwise only the Companion gets the full list, and it is known by its name. So for this measurement the service takes the client for one.
        if (list === 'full' && toolList !== 'full') { await rename('A2A Companion'); await p.sql(`UPDATE oauth_store SET payload=jsonb_set(payload,'{client_name}','"A2A Companion"') WHERE model='Client' AND id=$1`, [mine.client_id]) }
        const { instructions } = await rpc('initialize', START), { tools } = await rpc('tools/list')
        service[list] = { instructions, tools }
        const off = {}
        if (packs) {
          // Without automatic lookup the service says something else, and marks no tool to be loaded at once. Read the same way, for whoever has it off.
          await p.sql(`UPDATE connections SET auto_lookup_at=NULL WHERE status='active'`)
          Object.assign(off, { instructions: (await rpc('initialize', START)).instructions, tools: (await rpc('tools/list')).tools })
          for (const way of Object.keys(c.ways)) off[way] = (await talk([{ text: 'done' }], { way })).requests[0]
          await p.sql(`UPDATE connections SET auto_lookup_at=now() WHERE status='active'`)
        }
        for (const way of Object.keys(c.ways)) {
          const r = await talk([{ text: 'done' }], { way }), request = r.requests[0]
          seen[`${list}, ${way}`] = request ? given(client, request, service[list]) : { nothing: r.text.slice(-300) }
          // Where a request shows no tools at all, the model can still search a catalogue. What does it find there?
          let catalogue
          if (seen[`${list}, ${way}`].tools_not_shown?.length && c.catalogue) { const parts = Array.from({ length: Math.ceil(service[list].tools.length / 5) }, (_, i) => c.catalogue(i * 5, i * 5 + 5)); catalogue = (await talk([...parts, { text: 'done' }], { way, ms: 180_000 })).results.flatMap((r) => { try { return JSON.parse(/\[\{[\s\S]*\}\]/.exec(r)[0]) } catch { return [] } }); seen[`${list}, ${way}`].found_by_searching = catalogue.length }
          if (request && packs) keepPack(packs, { client, version, list, way, commit: p.commit, request, catalogue, service: service[list] })
          if (off[way]) keepPack(packs, { client, version, list, way, lookup: 'off', commit: p.commit, request: off[way], catalogue, service: off })
        }
      }
      await rename(name); await p.sql(`UPDATE connections SET status='revoked', revoked_at=now() WHERE user_id='user_mei'`)
      const usual = seen[`${toolList}, usual`]
      return [usual?.instructions?.first_line_whole && (usual.tools_not_shown.length === 0 || usual.found_by_searching === service[toolList].tools.length), 'the first line of the instructions arrived whole, and every listed tool is shown to the model, in full or by name, or found when it searches', { registered_as: name, listed_by_the_service: Object.fromEntries(Object.entries(service).map(([k, v]) => [k, { tools: v.tools.length, characters: size(v.tools), instructions: v.instructions.length }])), ...seen }]
    })
    let ref
    await step('N4', 'suggest, read and report: the answers come back to the model', async () => {
      const r = await talk([t('suggest_assets', { task_kind: 'subtitle_check', language: 'zh' }), (q) => t('get_version', { ref: ref = answered(q).data.cards[0].ref }), () => t('report_use', { ref, purpose: 'internal_production', task_alias: 'subtitle check', idempotency_key: `n4-${Date.now()}` }), { text: 'done' }])
      const [{ n }] = await p.sql(`SELECT count(*)::int AS n FROM uses`), asked = await talk([t('suggest_assets', { task_kind: 'subtitle_check' }), { text: 'done' }], { how: c.bare })
      return [r.calls.join() === 'suggest_assets,get_version,report_use' && r.results.length === 3 && r.results[2].includes('use_id') && n === 1, 'three calls, three answers in the next requests to the model, one use on record', { calls: r.calls, answers_characters: r.results.map((x) => x.length), uses: n, last_answer: r.results[2]?.slice(0, 200), without_a_rule_for_our_tools: { reached_the_service: asked.calls, what_the_model_got: asked.results[0]?.slice(0, 200) ?? null } }]
    })
    await step('N5', 'sharing: the model gets the address for the person, and without the person nothing is sent', async () => {
      const { complete, applicability, LICENSE } = await import(path.join(code, 'tests/complete.ts')), submissions = async () => (await p.sql('SELECT count(*)::int AS n FROM submissions'))[0].n
      const draft = { ...complete.skill, kind: 'skill', title: 'made-up check of two time spans', applicability, license_id: LICENSE, audience: 'org' }; let intent, digest, url
      const first = await talk([t('prepare_share', { ...draft, idempotency_key: `n5-${Date.now()}` }), (q) => { ({ intent_id: intent, confirm_url: url, digest } = answered(q).data); return t('commit_share', { intent_id: intent, idempotency_key: `n5c-${Date.now()}` }) }, () => ({ text: `Please check it here: ${url}` })]), before = await submissions()
      if (!url) return [false, 'no address came back', { answer: first.results[0]?.slice(0, 400) }]
      await p.at.approvePage(PERSON, url)
      const then = await talk([t('commit_share', { intent_id: intent, idempotency_key: `n5d-${Date.now()}` }), { text: 'done' }]), after = await submissions()
      return [first.text.includes(plain(url)) && before === 0 && after === 1, 'the address was on the person\'s screen, a commit before the approval was refused, the one after it went through', { commit_before_approval: first.results[1]?.slice(0, 200), commit_after_approval: then.results[0]?.slice(0, 200) }]
    })
    await step('N6', 'switched off while a conversation is open: that one is refused, the next one is told', async () => {
      const suggest = t('suggest_assets', { task_kind: 'subtitle_check' }), open = await talk([suggest, async () => { await press('off'); return suggest }, { text: 'done' }]), next = await talk([{ text: 'done' }])
      const quiet = strings(next.requests[0]).join('\n').includes(QUIET); await press('on')
      return [open.results[0]?.includes('cards') && /PRECONDITION/.test(open.results[1] ?? '') && quiet && open.code === 0, 'the first lookup was answered, the second refused, the client went on, and the next conversation starts with "Automatic lookup is off"', { refusal: open.results[1]?.slice(0, 400) }]
    })
    await step('N7', 'disconnect and connect again', async () => {
      await press('disconnect'); const gone = (await active()).length, without = await talk([t('suggest_assets', { task_kind: 'subtitle_check' }), { text: 'done' }]), again = await signIn(sign('approve', { decision: 'lookup' })), now = await active()
      const r = await talk([t('suggest_assets', { task_kind: 'subtitle_check' }), { text: 'done' }])
      return [gone === 0 && again.code === 0 && now.length === 1 && c.entries(config).filter((e) => e === 'a2a').length === 1 && c.kept(config) === was && r.results[0]?.includes('cards'), 'one connection and one entry as before, and it works again', { while_disconnected: { exit: without.code, our_tools_known_to_the_model: without.requests[0] ? c.tools(without.requests[0]).length : null, seconds: without.ms / 1000, pages_opened: without.opened }, sign_in_again: again.text.trim().slice(-200) }]
    })
    await step('N8', 'service slow, silent or gone: the client goes on working', async () => {
      const suggest = t('suggest_assets', { task_kind: 'subtitle_check' }), steps = [suggest, { text: 'the work is done' }], seen = {}
      const once = async (name, mode, when = 'from the start') => {
        if (when === 'from the start') await p.door.set(mode)
        const r = await talk(when === 'from the start' ? steps : [async () => { await p.door.set(mode); return suggest }, { text: 'the work is done' }], { ms: patience * 1000 }); await p.door.set({ is: 'open' })
        seen[`${name}, ${when}`] = { finished: r.code === 0 && r.text.includes('the work is done'), seconds: Math.round(r.ms / 100) / 10, ...(r.killed ? { still_waiting_after_seconds: patience } : {}), what_the_model_got: r.results[0]?.slice(0, 300) ?? null }
      }
      await once('open', { is: 'open' }); await once('6 seconds late', { is: 'slow', ms: 6000 }, 'during a call'); await once('gone', { is: 'shut' }); await once('gone', { is: 'shut' }, 'during a call')
      await once('silent', { is: 'silent' }); await once('silent', { is: 'silent' }, 'during a call')
      const ends = Object.entries(seen).filter(([k]) => !k.startsWith('silent')), wrong = Object.entries(seen).filter(([, v]) => /no (approved |suitable )?method/i.test(v.what_the_model_got ?? '')).map(([k]) => k)
      return [ends.every(([, v]) => v.finished) && !wrong.length, `late or gone, the client finished its work; what it told the model never says that there is no method${Object.values(seen).some((v) => v.still_waiting_after_seconds) ? `; a service that takes a call and never answers holds the client for longer than ${patience} s` : ''}`, seen]
    })
    await step('N9', 'the next day the token is renewed without a page', async () => {
      const over = await p.sql(`UPDATE oauth_store SET expires_at=now()-interval '1 day', payload=jsonb_set(payload,'{exp}',to_jsonb(extract(epoch FROM now()-interval '1 day')::int)) WHERE model='AccessToken' RETURNING 1`)
      // The client keeps the time as well; for it, too, yesterday is over.
      const file = path.join(home, c.secrets), kept = read(file), aged = kept.replace(/("expires_?at"\s*:\s*)(\d+)/gi, (_, k, v) => k + String(Number(v) - (v.length > 11 ? 86_400_000 : 86_400))); if (kept) fs.writeFileSync(file, aged)
      const from = mark(), r = await talk([t('suggest_assets', { task_kind: 'subtitle_check' }), { text: 'done' }]), pages = p.door.seen.slice(from).filter((s) => /\/(authorize|consent|login)/.test(s.path)).length, renewed = p.door.seen.slice(from).filter((s) => s.path === '/oauth/token').length
      return [r.results[0]?.includes('cards') && pages === 0 && renewed >= 1 && (await active()).length === 1, 'a renewal at /oauth/token, no page, the same connection, and the lookup was answered', { tokens_expired: over.length, client_knew: aged !== kept, renewals: renewed, pages, seconds: r.ms / 1000 }]
    })
    return out
  } finally { await p.close(); for (let i = 0; i < 10; i++) { try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* it is still writing */ } await sleep(200); if (i > 1 && !fs.existsSync(root)) break } }
}
/** One client's view of our service, in the form scripts/trigger-probe gives to a model. */
function keepPack(folder, { client, version, list, way, lookup = 'on', commit, request, catalogue, service }) {
  const c = CLIENTS[client], cut = beginningIn(service.instructions, strings(request).join('\n')), tools = c.tools(request), names = given(client, request, service).tools_by_name_only, whole = new Map(service.tools.map((t) => [t.name, t]))
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, `${client}-${list}-${way}${lookup === 'off' ? '-off' : ''}.json`), JSON.stringify({ client, version, list, way, lookup, commit, instructions: service.instructions.slice(0, cut), tools: tools.filter((t) => !names.includes(t.name)).map(({ later: _, ...t }) => t), by_name_only: names.map((n) => ({ name: n, description: whole.get(n).description, input_schema: whole.get(n).inputSchema })), ...(catalogue ? { catalogue: catalogue.map((t) => ({ ...t, name: t.name.slice(10) })) } : {}) }, null, 1))
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values: v } = (await import('node:util')).parseArgs({ options: { programs: { type: 'string' }, code: { type: 'string' }, out: { type: 'string' }, packs: { type: 'string' }, only: { type: 'string' }, patience: { type: 'string' }, 'tool-list': { type: 'string', default: 'short' } } })
  if (!v.programs) { console.error('Give --programs <folder>, made with: npm install --prefix <folder> @anthropic-ai/claude-code @openai/codex'); process.exit(2) }
  if (!['short', 'full'].includes(v['tool-list'])) { console.error('--tool-list is short or full'); process.exit(2) }
  const clients = []
  for (const client of Object.keys(CLIENTS)) if (!v.only || v.only === client) clients.push(await native(client, path.resolve(v.programs, 'node_modules/.bin', CLIENTS[client].bin), { code: v.code ? path.resolve(v.code) : REPO, packs: v.packs && path.resolve(v.packs), ...(v.patience ? { patience: Number(v.patience) } : {}), toolList: v['tool-list'], say: console.log }))
  const { LABEL } = await import(path.join(REPO, 'scripts/probe-place.ts')), commit = clients.find((c) => c.commit)?.commit ?? null
  const report = { label: LABEL, level: 'protocol', route: 'native', commit, probed_at: new Date().toISOString(), system: `${os.type()} ${os.release()} ${os.arch()}, ${/PRETTY_NAME="(.*)"/.exec(read('/etc/os-release'))?.[1] ?? os.platform()}, Node ${process.version}`, model: 'local stand-in that replays fixed steps, no account and no paid call', clients: clients.map(({ label: _, commit: __, ...c }) => c) }
  if (v.out) { fs.mkdirSync(path.dirname(path.resolve(v.out)), { recursive: true }); fs.writeFileSync(v.out, `${JSON.stringify(report, null, 2)}\n`) } else console.log(JSON.stringify(report, null, 2))
  process.exitCode = clients.some((c) => c.steps && Object.values(c.steps).some((s) => !s.result)) ? 1 : 0
}
