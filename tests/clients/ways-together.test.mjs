/**
 * Every way in beside every other one, against the real service: a direct connection, the helper program that some agents need (exactly as published),
 * and the Companion as its own process. Made-up people and content. The answers of the direct ways among themselves are in same-answers.test.ts.
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { startTestService, visitors } from '../../apps/service/testing.ts'
import { INSTRUCTIONS as SERVICE } from '../../apps/service/mcp.ts'
import { allOps, getOp } from '../../packages/domain/registry.ts'
import { newSecret } from '../../packages/domain/core/util.ts'
import { world, share } from '../integration/assets-fixtures.ts'
import { computer, HELPER } from '../helper.ts'
import { told, ways } from '../ways.ts'
import { BESIDE, INSTRUCTIONS } from '../../packages/companion-core/src/bridge.mjs'
import { openSession, tempDir, CLAUDE, UNKNOWN } from '../../packages/companion-core/testing/kit.mjs'

const w = await world(), service = await startTestService(w), over = ways(service); after(() => service.close())
await w.sql(`UPDATE orgs SET auto_suggest=true`)
const ROOT = new URL('../../', import.meta.url).pathname, USE = { ref: 'skill@1', purpose: 'internal_production', task_alias: 'e7' }, TASK = { task_kind: 'subtitle_check' }
const uses = async (user = 'lin') => (await w.sql(`SELECT count(*)::int AS n FROM uses WHERE org_id='studio' AND user_id=$1`, [`user_${user}`]))[0].n

/** Each way returns the same small thing: what the agent is told, the tools, one call, and who it is. `at` is the service as the person reaches it. */
async function direct(user = 'lin', { auto = false, at = service, name = 'Codex' } = {}) {
  const { accessToken } = await at.authorize({ user, clientName: name, singleOrg: 'studio', autoLookup: auto })
  const rpc = async (method, params = {}) => { const r = await fetch(`${at.origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); return (await r.json()).result }
  return door(await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agent', version: '1' } }), rpc)
}
const door = (hello, rpc) => ({
  hello, tools: async () => (await rpc('tools/list')).tools,
  call: async (op, input = {}) => { const { structuredContent: b } = await rpc('tools/call', { name: op, arguments: { ...input, ...(getOp(op)?.write ? { idempotency_key: newSecret() } : {}) } }); return b.data ?? told(b) },
})
const label = ['--authorize-param', 'agent=kode']
async function helped(t, user = 'lin', { auto = false, at = service } = {}) {
  const c = computer((url) => at.consent(url, user, 'org:studio', 'approve', auto ? { decision: 'lookup' } : {})); t.after(() => c.close())
  assert.equal(await c.signIn(`${at.origin}/mcp`, ...label), 0); const agent = await c.agent(`${at.origin}/mcp`, ...label); assert.equal(c.pages().length, 1)
  return door(agent.hello, async (method, params) => (await agent.ask(method, params)).result)
}
/** `choice` is what the person picks at the sign-in. `beside`: a direct connection in the same client. */
async function companion(t, user = 'lin', { auto = false, at = service, choice = 'org:studio', client = CLAUDE, beside = false, home = tempDir(t), project = tempDir(t), ...o } = {}) {
  if (beside) fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { a2a: { type: 'http', url: `${at.origin}/mcp` } } }))
  const s = openSession(t, { home, project, service: at, client, ...o }); assert.equal((await s.signIn(async (url) => fetch(await at.consent(url, user, choice, 'approve', auto ? { decision: 'lookup' } : {})))).status, 'connected')
  s.choose = async (org) => { const r = await s.call('select_org', { org_id: org }); if (r.approve_url) await at.approvePage(user, r.approve_url); return s.call('select_org', { org_id: org }) }
  /** A new session of the same client, as after closing the window. */
  s.next = (more = {}) => openSession(t, { home, project, service: at, client, ...more })
  return s
}
const REST = ({ also_direct: _a, ...r }) => r

test('[1] the Companion gives the same answers, refusals and pages as a direct connection', async (t) => {
  const d = await direct('zhou', { auto: true }), c = await companion(t, 'zhou', { auto: true, client: UNKNOWN, answers: Array(9).fill(true), terminal: true })
  const itself = ({ connection: { connection_id: _i, client: _c, automatic_lookup: { agreed_at: _g, ...lookup }, ...connection }, ...me }) => ({ ...me, connection: { ...connection, lookup } })
  assert.deepEqual(itself(await c.call('whoami')), itself(await d.call('whoami')))
  for (const [op, input] of [['suggest_assets', { ...TASK, explicit: true }], ['suggest_assets', TASK], ['suggest_assets', { task_kind: 'nothing_like_it' }], ['search_assets', { query: '检查方法' }], ['get_version', { ref: 'skill@1' }], ['list_licenses', {}],
    ['get_version', { ref: 'skill@99' }], ['get_version', {}], ['list_feedback', {}], ['report_use', { ...USE, ref: 'never@1' }], ['commit_share', { intent_id: 'int_never' }]]) assert.deepEqual(told(await c.call(op, input)), await d.call(op, input), `${op} ${JSON.stringify(input)}`)
  const before = await uses('zhou'), [a, b] = [await d.call('report_use', USE), await c.call('report_use', USE)]; assert.equal(await uses('zhou'), before + 2); assert.deepEqual({ ...b, use_id: 0 }, { ...a, use_id: 0, possible_repeat_of: a.use_id }, 'the same work reported through both: kept, and marked'); assert.equal(c.asked.length, 0, 'agreed to on the page, so not asked here')
  // One question here with the exact text, then the same page as everywhere.
  const draft = share('skill', { title: '字幕对齐检查', export_allowed: false }), p = await c.call('prepare_share', draft); assert.equal(p.status, 'confirmation_required', JSON.stringify(p)); assert.equal(c.asked.length, 1); assert.ok(c.asked[0].includes('字幕对齐检查'))
  assert.equal(new URL(p.confirm_url).origin, service.origin); assert.equal((await c.call('commit_share', { intent_id: p.intent_id })).code, 'CONFIRMATION_REQUIRED', 'the answer on this computer is not the one on the page'); await service.approvePage('zhou', p.confirm_url); assert.equal((await c.call('commit_share', { intent_id: p.intent_id })).status, 'submitted'); assert.equal(c.asked.length, 1)
  for (const x of [d, c]) { const r = await x.call('stop_automatic_lookup'); assert.equal(r.automatic_lookup, false); assert.equal((await x.call('suggest_assets', TASK)).code, 'PRECONDITION') }
})

test('[2] through the helper program an agent is offered exactly the same: the same instructions and tools, field by field', async (t) => {
  assert.equal(HELPER, '0.19.1', 'another version of the helper has to pass everything here, and the warnings npm shows for it, before the site names it')
  for (const auto of [true, false]) {
    const d = await direct('lin', { auto }), h = await helped(t, 'lin', { auto }); assert.equal(d.hello.instructions, SERVICE[auto ? 'auto' : 'ask'])
    const { serverInfo, instructions, capabilities } = d.hello; assert.deepEqual({ serverInfo: h.hello.serverInfo, instructions: h.hello.instructions, tools: h.hello.capabilities.tools }, { serverInfo, instructions, tools: capabilities.tools })
    const [a, b] = [await d.tools(), await h.tools()]; assert.equal(a.length, 16); assert.deepEqual(b, a)
  }
})
test('[2] wherever the site or a page of ours names a version of the helper program, it is the one tested here', () => {
  const said = ['site/agents.json', 'README.md', 'README.zh-CN.md', 'adapters/codex/README.md', 'adapters/claude/README.md'].flatMap((f) => [...fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(/mcp-remote@([\w.-]+)/g)].map((m) => [f, m[1]]))
  assert.ok(said.length); for (const [file, version] of said) assert.equal(version, HELPER, file)
})

test('[4] a direct connection and the Companion in one client: one lookup, one use, and the person is told once', async (t) => {
  // An agent that does what it is told, and nothing it was not told: it reads the first lines only, as some clients hand on no more.
  const BY_ITSELF = /At the start of real work, not small talk, call suggest_assets once/, one = (text) => text.split('\n')[0]
  for (const [there, here, where] of [[true, true, 'direct'], [false, true, 'companion'], [true, false, 'direct'], [false, false, null]]) {
    const d = await direct('lin', { auto: there }), c = await companion(t, 'lin', { auto: here, client: CLAUDE, beside: true }), s = c.next(), hello = (await s.ready).result.instructions, name = `direct ${there}, Companion ${here}`
    assert.equal(hello, here ? BESIDE.auto : BESIDE.ask, name); const does = BY_ITSELF.test(one(d.hello.instructions)), ifNot = /If that one tells you to look things up by yourself, do it there, never here too\. Otherwise.*call suggest_assets here once/.test(one(hello)), looking = [does && d, !does && ifNot && s].filter(Boolean)
    assert.deepEqual(looking, where === 'direct' ? [d] : where ? [s] : [], name); const before = await uses(); for (const x of looking) { const r = await x.call('suggest_assets', TASK); assert.ok(r.cards?.some((k) => k.ref === 'skill@1'), JSON.stringify(r)); assert.ok((await x.call('report_use', USE)).use_id) }
    assert.equal(await uses(), before + (where ? 1 : 0), name)
    const news = async (x) => (await x.raw('whoami')).structuredContent.also_direct; assert.equal(await news(s), undefined, 'the first answer of the window before said it'); await s.close(); await c.close()
  }
  const c = openSession(t, { ...(() => { const home = tempDir(t); fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { a2a: { url: `${service.origin}/mcp` } } })); return { home, project: tempDir(t) } })(), service }), first = (await c.raw('companion_connect')).structuredContent.also_direct
  assert.match(first.note, /Tell the person this once/); assert.equal((await c.raw('companion_connect')).structuredContent.also_direct, undefined)
})

test('[6] "everywhere" said to the Companion stops every connection, also when it could not tell the service at once; without the word only its own', async (t) => {
  const d = await direct('lin', { auto: true, name: 'Another Agent' }), c = await companion(t, 'lin', { auto: true }), looks = async (x) => (await x.call('suggest_assets', TASK)).code ?? 'yes'
  assert.deepEqual([await looks(d), await looks(c)], ['yes', 'yes'])
  const one = await c.call('stop_automatic_lookup'); assert.ok(one.others_on >= 1); assert.match(one.note, /everywhere:true/); assert.deepEqual([await looks(d), await looks(c)], ['yes', 'PRECONDITION'])
  const all = await c.call('stop_automatic_lookup', { everywhere: true }); assert.deepEqual([all.others_on, all.note, await looks(d)], [0, undefined, 'PRECONDITION'])
  // Paused: nothing leaves this computer, so the others go on until then, and it says so. What was asked for is not forgotten.
  const [e, late] = [await direct('lin', { auto: true, name: 'Another Agent' }), await companion(t, 'lin', { auto: true, answers: [true] })]; await late.call('companion_pause')
  const off = await late.call('stop_automatic_lookup', { everywhere: true }); assert.equal(off.service_informed, false); assert.match(off.note, /(其他连接|other connections)[^]*manage_url/); assert.equal(await looks(e), 'yes')
  await late.call('stop_automatic_lookup'); await late.call('companion_pause', { resume: true }); await late.call('search_assets', { query: 'x' }); assert.deepEqual([await looks(e), await looks(late)], ['PRECONDITION', 'PRECONDITION'])
})
test('[8] from one way to another and back: a new page each time, lookup off until it is ticked there, the old connection stays visible, and so does the history', async (t) => {
  const make = { direct: (o) => direct('mei', o), helper: (o) => helped(t, 'mei', o), companion: (o) => companion(t, 'mei', { client: UNKNOWN, ...o }) }
  for (const [from, to] of [['helper', 'direct'], ['companion', 'direct'], ['direct', 'helper'], ['direct', 'companion']]) {
    const name = `${from} to ${to}`, active = async () => (await w.sql(`SELECT id FROM connections WHERE user_id='user_mei' AND status='active'`)).map((r) => r.id), before = await uses('mei'), a = await make[from]({ auto: true }), old = (await a.call('whoami')).connection.connection_id
    assert.ok((await a.call('suggest_assets', TASK)).cards, name); assert.ok((await a.call('report_use', USE)).use_id, name)
    // The page is opened and submitted as it comes: nothing is ticked beforehand.
    const b = await make[to]({}), now = (await b.call('whoami')).connection; assert.notEqual(now.connection_id, old); assert.equal(now.automatic_lookup.agreed, false, name); assert.equal((await b.call('suggest_assets', TASK)).code, 'PRECONDITION', name)
    assert.ok((await active()).includes(old) && (await active()).includes(now.connection_id), name); const page = (await service.browser('mei').open('/connections')).text; for (const id of [old, now.connection_id]) assert.ok(page.includes(id), `${name}: ${id} is on My connections`)
    assert.ok((await a.call('suggest_assets', TASK)).cards, `${name}: the old one goes on until it is disconnected`)
    await w.session('mei', 'claude_code', 'studio').then((x) => x.call('revoke_connection', { connection_id: old })); assert.ok(!(await active()).includes(old)); assert.equal(await uses('mei'), before + 1, `${name}: what was used stays on record`)
    assert.ok((await b.call('get_version', { ref: 'skill@1' })).digest, `${name}: the new one is not touched by that`)
  }
})

test('[14] what only the person may do: every way gets a page or one plain sentence, and nobody who uses the Companion is told to install it', async (t) => {
  // erase_document is not listed here: shared tables are switched off.
  const all = allOps.filter((o) => o.sensitive && !o.httpOnly && o.name !== 'erase_document'), shut = all.filter((o) => w.env.orgLearning === 'off' && (o.orgLearning === true || o.orgLearning?.({}))).map((o) => o.name), only = all.map((o) => o.name).filter((n) => !shut.includes(n)), INSTALL = /install|adapters|安装说明|github\.com/i; assert.ok(only.length > 20)
  const { accessToken } = await service.authorize({ user: 'mei', clientName: 'Codex', singleOrg: 'studio' }), h = await helped(t, 'mei'), sentences = new Set(), paged = []
  // With ORG_LEARNING=off what it adds is closed for everybody, before anything else is asked.
  for (const op of shut) for (const g of [...await Promise.all(['http', 'mcp', 'plain'].map(async (way) => (await over[way](accessToken, op, {}, { key: newSecret() })).body)), await h.call(op)]) assert.equal(g.code, 'UNAVAILABLE', op)
  for (const op of only) {
    const got = [...await Promise.all(['http', 'mcp', 'plain'].map(async (way) => (await over[way](accessToken, op, {}, { key: newSecret() })).body)), await h.call(op)]
    for (const g of got) { assert.equal(g.code, 'UNTRUSTED_SESSION', `${op}: ${JSON.stringify(g)}`); assert.deepEqual(g, got[0], op) }
    if (got[0].details?.page) { assert.equal(new URL(got[0].details.page).origin, service.origin, op); paged.push(op) } else sentences.add(got[0].message)
  }
  assert.ok(paged.length > 5); assert.ok(sentences.size <= 1, 'one sentence for all that has no page')
  // Three people who already have the Companion: a version nobody checked, a checked one signed in for one organization, and a client that cannot do it.
  for (const [client, helps, env] of [[{ ...CLAUDE, clientInfo: { name: 'claude-code', version: '2.1.999' } }, /probe --client claude_code/], [CLAUDE, /\/connections[^]*(每次会话单独选择|Choose separately for each session)/], [UNKNOWN, /Claude Code[^]*Codex/], [CLAUDE, /Claude Code[^]*Codex/, { CLAUDE_CODE_REMOTE: 'true' }]]) for (const LANG of ['zh_CN.UTF-8', 'en_US.UTF-8']) {
    const c = await companion(t, 'mei', { client, env: { ...env, LANG }, answers: Array(99).fill(true), terminal: true }), who = `${client.clientInfo.version} ${LANG}`
    for (const op of only) {
      const g = await c.call(op); assert.equal(g.code, 'UNTRUSTED_SESSION', `${who} ${op}: ${JSON.stringify(g)}`); assert.doesNotMatch(g.message, INSTALL, `${who} ${op}`)
      if (paged.includes(op)) assert.equal(new URL(g.details.page).origin, service.origin, op); else { assert.match(g.message, helps, `${who} ${op}`); if (LANG.startsWith('en')) assert.doesNotMatch(g.message, /\p{Script=Han}/u) }
    }
    // Also where the operation itself is open to all and only this content is not.
    const g = await c.call('prepare_share', share('skill', { title: '只给两个人', audience: 'restricted', reader_ids: ['user_lin'], export_allowed: false })); assert.doesNotMatch(g.message, INSTALL)
    // In the cloud nobody can be asked reliably, so nothing is sent from there at all, and it says that.
    if (env) assert.match(g.message, LANG.startsWith('zh') ? /只能查看，不能发送/ : /can read but not send/); else { assert.equal(g.code, 'UNTRUSTED_SESSION', JSON.stringify(g)); assert.match(g.message, helps) }
    await c.close()
  }
})

/** The service behind one address, before and after an update of it. */
async function updating(t, ops) {
  let now; const gate = http.createServer((req, res) => { const on = http.request(new URL(req.url, now.origin), { method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res) }); on.on('error', () => res.destroy()); req.pipe(on) })
  await new Promise((ok) => gate.listen(0, '127.0.0.1', ok)); const origin = `http://127.0.0.1:${gate.address().port}`, own = { appOrigin: origin, mcpResource: `${origin}/mcp` }; t.after(() => { gate.closeAllConnections(); gate.close() })
  const before = now = await startTestService(w, own); t.after(() => before.close()); const later = await startTestService(w, { ...own, ops }); t.after(() => later.close())
  return { at: visitors(origin), update: () => { now = later } }
}
test('[15] a new tool, a changed description and a retired field reach every way in the next session, without a step by the person', async (t) => {
  const NEW = 'read_the_weather', RULE = 'Changed today: look once, then carry on.', old = getOp('suggest_assets'), { market: _retired, ...properties } = old.input.properties
  const ops = [...allOps.map((o) => (o === old ? { ...old, description: RULE, input: { ...old.input, properties } } : o)), { ...getOp('list_licenses'), name: NEW, title: '查看天气', description: 'Made up for this test: the weather in the studio.', handler: async () => ({ licenses: [] }) }]
  const { at, update } = await updating(t, ops), was = [await direct('lin', { at }), await helped(t, 'lin', { at })], c = await companion(t, 'lin', { at, choice: 'session', answers: Array(9).fill(true) }); await c.choose('studio')
  const hint = (x, name) => x.find((y) => y.name === name); for (const x of [...was, c]) assert.ok(hint(await x.tools(), 'suggest_assets').inputSchema.properties.market); assert.ok(!hint(await c.tools(), NEW))
  update()
  // A session that is still open is answered plainly, not with an error of ours.
  assert.equal((await c.call('suggest_assets', { ...TASK, market: 'demo', explicit: true })).code, 'INVALID'); assert.ok((await c.call('suggest_assets', { ...TASK, explicit: true })).cards); await c.close()
  for (const x of was) { const s = hint(await x.tools(), 'suggest_assets'); assert.ok(s.description.startsWith(RULE)); assert.equal(s.inputSchema.properties.market, undefined); assert.ok(JSON.stringify(await x.call('find_tools', { query: 'weather' })).includes(NEW)); assert.ok(!(await x.call('run_read_tool', { tool: NEW, arguments_json: '{}' })).code) }
  const next = c.next({ answers: Array(9).fill(true) }); next.choose = async () => { const r = await next.call('select_org', { org_id: 'studio' }); if (r.approve_url) await at.approvePage('lin', r.approve_url); return next.call('select_org', { org_id: 'studio' }) }; assert.equal((await next.choose()).status, 'bound')
  assert.ok(next.notices.includes('notifications/tools/list_changed')); const s = hint(await next.tools(), 'suggest_assets'); assert.ok(s.description.startsWith(RULE)); assert.equal(s.inputSchema.properties.market, undefined); assert.ok(hint(await next.tools(), NEW)); assert.ok(!(await next.call(NEW)).code)
})
/** The builds people may still have: the one before this, and the one before that. */
const git = (...args) => spawnSync('git', ['-C', ROOT, ...args], { maxBuffer: 1 << 28 })
for (const [version, commit] of [['0.3.0', 'b90bcd7'], ['0.2.0', '335881c']]) test(`[15] the Companion ${version} against the service of today: it works, and says plainly what to do where it cannot`, { skip: git('cat-file', '-e', `${commit}^{commit}`).status === 0 ? false : `needs the history of the repository with ${commit}` }, async (t) => {
  const dir = tempDir(t); assert.equal(spawnSync('tar', ['-x', '-C', dir], { input: git('archive', commit, 'packages/companion-core', 'packages/contracts', 'adapters').stdout }).status, 0)
  const bin = path.join(dir, 'packages/companion-core/bin/a2a-companion.mjs'), c = await companion(t, 'lin', { auto: true, choice: 'session', bin, answers: Array(9).fill(true) }); assert.match((await c.ready).result.serverInfo.version, new RegExp(version)); assert.equal((await c.choose('studio')).status, 'bound')
  const before = await uses(); assert.ok((await c.call('suggest_assets', TASK)).cards); assert.ok((await c.call('report_use', USE)).use_id); assert.equal(await uses(), before + 1)
  const p = await c.call('prepare_share', share('skill', { title: `来自 ${version}`, export_allowed: false })); assert.equal(p.status, 'confirmation_required', JSON.stringify(p)); await service.approvePage('lin', p.confirm_url); assert.equal((await c.call('commit_share', { intent_id: p.intent_id })).status, 'submitted'); assert.equal((await c.call('stop_automatic_lookup')).automatic_lookup, false)
  // Fixed to one organization it cannot do what needs a session of its own. The service cannot see why, so it points to where that is said.
  const fixed = await companion(t, 'mei', { client: { ...CLAUDE, clientInfo: { name: 'claude-code', version: '2.1.999' } }, bin }), no = await fixed.call('list_access', {}); assert.equal(no.code, 'UNTRUSTED_SESSION'); assert.ok(no.details?.page || /Already using the A2A Companion\? Do not install it again: companion_status/.test(no.message), no.message); assert.match(JSON.stringify(await fixed.call('companion_status')), /probe --client claude_code/)
})
