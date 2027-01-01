/** The real bridge and hook processes against the real service and database, with a scripted person in the browser. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { startTestService } from '../../apps/service/testing.ts'
import { isCompanion } from '../../apps/service/tools.ts'
import { allOps, getOp } from '../../packages/domain/registry.ts'
import { world, arrangeRecords, share, submit, accept, markVerified, traces } from '../integration/assets-fixtures.ts'
import { connect, deliver } from '../integration/business.kit.ts'
import { openSession, hook, tempDir, contents, CLAUDE, CODEX, UNKNOWN } from '../../packages/companion-core/testing/kit.mjs'
import { CONNECTION, Login } from '../../packages/companion-core/src/oauth.mjs'
import { HIDDEN } from '../../packages/companion-core/src/policy.mjs'

const w = await world(), service = await startTestService(w)
after(() => service.close())
await arrangeRecords(w)
const mei = await w.session('mei', 'claude_code', 'studio'), FIXTURE = JSON.parse(fs.readFileSync(new URL('../../reference/fixtures/companion.json', import.meta.url), 'utf8'))
const TRACE = new URL('../../packages/companion-core/testing/fetch-trace.mjs', import.meta.url).href
const yes = (n) => Array(n).fill(true)
const EXPERIENCE = share('skill', { title: '重复提醒的判断', payload: { inputs: '前后两场', steps: FIXTURE.confirmed_summary, outputs: '是否重复' } })

async function open(t, { user = 'lin', choice = 'session', client = CLAUDE, home = tempDir(t), project = tempDir(t), ...o } = {}) {
  const s = openSession(t, { home, project, service, client, ...o })
  assert.equal((await s.signIn(async (url) => fetch(await service.consent(url, user, choice)))).status, 'connected')
  /** The person approves the binding on the trusted page, in their own browser. */
  s.choose = async (org) => { const r = await s.call('select_org', { org_id: org }); if (r.approve_url) await service.approvePage(user, r.approve_url); return s.call('select_org', { org_id: org }) }
  return { s, home, project }
}
/** Row counts of every table, to show what an action did and did not create. */
async function rows() {
  const tables = (await w.sql(`SELECT relname FROM pg_class WHERE relkind='r' AND relnamespace='public'::regnamespace ORDER BY 1`)).map((r) => r.relname)
  return Object.fromEntries(await Promise.all(tables.map(async (n) => [n, (await w.sql(`SELECT count(*)::int AS n FROM "${n}"`))[0].n])))
}
const grown = (a, b) => Object.keys(b).filter((k) => b[k] !== a[k])

for (const [name, client] of [['Claude Code', CLAUDE], ['Codex', CODEX]]) test(`${name}, MCP only: choose a space, find, share and commit against the real service`, async (t) => {
  const { s } = await open(t, { client, answers: yes(2) })
  assert.equal((await s.call('search_assets', { query: '字幕' })).code, 'ORG_NOT_SELECTED')
  assert.equal((await s.choose('studio')).status, 'bound')
  assert.ok(Array.isArray((await s.call('search_assets', { query: '字幕' })).items))
  const p = await s.call('prepare_share', { ...EXPERIENCE, title: `经验 ${name}` })
  assert.equal(p.status, 'confirmation_required', JSON.stringify(p))
  assert.equal((await s.call('commit_share', { intent_id: p.intent_id })).code, 'CONFIRMATION_REQUIRED', 'only the trusted page can confirm')
  await service.approvePage('lin', p.confirm_url)
  const { offer: _once, ...done } = await s.call('commit_share', { intent_id: p.intent_id }) // given to a person the first time only
  assert.equal(done.status, 'submitted')
  assert.deepEqual(await s.call('commit_share', { intent_id: p.intent_id }), done)
})

test('[C03] a local tool fails and the turn ends: no acceptance, no recommendation, no record of any kind', async (t) => {
  const connector = await connect(w, mei), { s, home, project } = await open(t, { answers: yes(1) })
  await s.call('companion_enable', { tests: [{ ref: 'unit', command: 'npm test' }] })
  await s.choose('studio')
  /** Everything that says a piece was accepted or a version is approved or recommended, by content and not only by count. */
  const standing = async () => { const out = {}; for (const [k, sql] of Object.entries({ deliveries: 'SELECT * FROM delivery_current', receipts: 'SELECT * FROM receipt_events', defaults: 'SELECT * FROM defaults', adaptation: 'SELECT * FROM adaptation_state', reviews: 'SELECT * FROM reviews', versions: 'SELECT org_id, asset_id, revision, status, verified_at FROM asset_versions', capabilities: 'SELECT org_id, capability_id, revision, status FROM capability_versions' })) out[k] = (await w.sql(sql)).map((r) => JSON.stringify(r)).sort(); return out }
  const verdicts = await standing()
  const before = await rows(), send = (e) => hook('claude_code', { session_id: s.session, prompt_id: 'p', cwd: project, ...e }, { home, project })
  for (const n of [1, 2]) await send({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: `u${n}` })
  await send({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'u3' })
  const card = JSON.parse((await send({ hook_event_name: 'Stop' })).out).systemMessage
  assert.match(card, /不是验收结论/)
  assert.deepEqual(grown(before, await rows()), [], 'no table gained a row')
  // Nor can this person's sign-in be used to hand in "accepted" as if it were the business system.
  const { access_token } = JSON.parse(fs.readFileSync(path.join(home, 'tokens.json'), 'utf8'))
  const claim = await fetch(`${service.origin}/v1/connectors/${connector.id}/events`, { method: 'POST', headers: { authorization: `Bearer ${access_token}`, 'content-type': 'application/json' }, body: JSON.stringify(FIXTURE.delivery) })
  assert.equal(claim.status, 401)
  assert.deepEqual(grown(before, await rows()), [])
  await s.close()                                                     // the session ends too
  assert.deepEqual(grown(before, await rows()), ['audit_log', 'idempotency'], 'only the closing of the session is on record')
  assert.ok(verdicts.versions.length > 0 && verdicts.reviews.length > 0); assert.deepEqual(await standing(), verdicts, 'and nothing already there changed its standing')
  assert.ok(contents(path.join(home, 'signals')) && !contents(path.join(home, 'signals')).match(/accept|approv|verif|recommend|deliver/i))
})

test('[C10] keeping it personal or cancelling: no new asset or receipt in the org, and the business grant goes on by itself', async (t) => {
  const connector = await connect(w, mei), { s, home } = await open(t, { answers: [false, true] })
  await s.choose('studio')
  const before = await rows(), secret = '只属于我的一条做法', grants = async () => (await mei.call('list_connectors')).connectors, granted = await grants()
  const proposals = async () => [(await s.call('list_submissions', {})).items, (await mei.call('list_submissions')).items], listed = await proposals()
  const p = await s.call('companion_preview', { arguments: { ...EXPERIENCE, title: secret } })
  assert.equal((await s.call('companion_keep_local', { preview_id: p.preview_id })).status, 'kept_local')        // private
  assert.equal((await s.call('prepare_share', { ...EXPERIENCE, title: secret })).status, 'kept_local')           // says no to sending
  const changed = grown(before, await rows())
  assert.deepEqual(changed, [], 'the org saw nothing at all')
  assert.deepEqual(await traces(w, secret), [])
  // Sent for a preview, then turned down on the trusted page.
  const sent = await s.call('prepare_share', { ...EXPERIENCE, title: '改了主意' })
  await service.approvePage('lin', sent.confirm_url, 'deny')
  assert.equal((await s.call('commit_share', { intent_id: sent.intent_id })).code, 'CONFLICT')
  // Approved, and then cancelled before it was handed in.
  s.answers.push(true)
  const dropped = await s.call('prepare_share', { ...EXPERIENCE, title: '批准后又取消' })
  await service.approvePage('lin', dropped.confirm_url)
  assert.equal((await s.call('cancel_share', { intent_id: dropped.intent_id })).status, 'cancelled')
  assert.equal((await s.call('commit_share', { intent_id: dropped.intent_id })).code, 'CONFIRMATION_REQUIRED')
  assert.ok(Array.isArray(listed[0]) && Array.isArray(listed[1])); assert.deepEqual(await proposals(), listed, 'nothing for her to track, nothing for the org to review')
  for (const gone of ['改了主意', '批准后又取消']) assert.deepEqual(await traces(w, gone), [])
  const cancelled = await rows()
  for (const table of ['submissions', 'assets', 'asset_versions']) assert.equal(cancelled[table], before[table], table)
  // The business system's own permission is untouched, even after this client signs out completely.
  s.answers.push(true)
  await s.call('companion_forget', { what: 'everything' })
  assert.equal(contents(home), '')
  assert.deepEqual(await grants(), granted)
  const receipt = await deliver(w, connector, FIXTURE.delivery)
  assert.ok(receipt)
  assert.deepEqual((await mei.call('get_deliveries', {})).deliveries.map((d) => [d.delivery_id, d.status]), [['d-07', 'accepted']])
  assert.equal((await rows()).submissions, before.submissions)
})

test('[N06] a text of placeholders can be kept as a draft on this computer, and the organization gets nothing of it', async (t) => {
  const { s } = await open(t, { answers: [true] }); await s.choose('studio')
  const before = await rows(), unfinished = { ...EXPERIENCE, title: '还没写完的一条', payload: Object.fromEntries(Object.keys(EXPERIENCE.payload).map((k) => [k, '待补'])) }
  const p = await s.call('companion_preview', { arguments: unfinished })
  assert.equal((await s.call('companion_keep_local', { preview_id: p.preview_id })).status, 'kept_local')
  const refused = await s.call('prepare_share', unfinished); assert.equal(refused.code, 'INVALID'); assert.ok(refused.details.missing.every((m) => m.rule === 'placeholder'))
  assert.deepEqual(grown(before, await rows()), [], 'nothing for a checker'); assert.deepEqual(await traces(w, '还没写完的一条'), [])
  assert.deepEqual((await s.call('companion_status')).drafts.map((d) => d.draft_id).length, 1, 'and it is still here')
})

test('[A01] previewing something to share: unselected conversation and LOCAL-DRAFT-ONLY appear in no request and no log', async (t) => {
  const project = tempDir(t), trace = path.join(tempDir(t), 'requests'), unselected = '未选中的会话：客户预算是一百万', draft = 'LOCAL-DRAFT-ONLY 还没想清楚'
  fs.writeFileSync(trace, ''); fs.writeFileSync(path.join(project, 'transcript.jsonl'), JSON.stringify({ content: unselected }))
  const { s, home } = await open(t, { project, env: { NODE_OPTIONS: `--import ${TRACE}`, TRACE_FILE: trace }, answers: yes(9) })
  await s.call('companion_enable', { tests: [{ ref: 'unit', command: 'npm test' }] })
  await s.choose('studio')
  await hook('claude_code', { session_id: s.session, prompt_id: 'p', cwd: project, transcript_path: path.join(project, 'transcript.jsonl'), hook_event_name: 'Stop', last_assistant_message: unselected }, { home, project })
  const blocked = await s.call('companion_preview', { arguments: { ...EXPERIENCE, title: draft } })
  assert.equal(blocked.status, 'blocked')
  assert.equal((await s.call('prepare_share', { ...EXPERIENCE, title: draft })).code, 'SENSITIVE_CONTENT')
  const chosen = { ...EXPERIENCE, title: '只选这一段' }
  assert.deepEqual((await s.call('companion_preview', { arguments: chosen })).content, chosen)
  assert.equal((await s.call('prepare_share', chosen)).status, 'confirmation_required')
  await s.close()
  const sent = fs.readFileSync(trace, 'utf8').trim().split('\n').map((l) => JSON.parse(l)), shared = sent.filter((r) => r.url.endsWith('/prepare_share'))
  assert.deepEqual(shared.map((r) => JSON.parse(r.body)), [{ input: chosen }])
  for (const needle of [unselected, '一百万', 'LOCAL-DRAFT-ONLY', '还没想清楚']) {
    assert.ok(!JSON.stringify(sent).includes(needle))
    assert.ok(![s.err, contents(home), ...w.logs].some((x) => x.includes(needle)))
    assert.deepEqual(await traces(w, needle), [])
  }
})

test('[S04] a client whose sessions are not proven separate gets one org only and never the restricted content', async (t) => {
  const lin = await w.session('lin', 'claude_code', 'studio'), { submission_id: id } = await submit(lin, share('skill', { title: '高敏感做法 甲', audience: 'restricted', reader_ids: ['user_lin'] }))
  const { ref: version } = await accept(mei, id)
  await markVerified(w, version)
  const known = await open(t)
  await known.s.choose('studio')
  assert.ok(JSON.stringify(await known.s.call('get_version', { ref: version })).includes('高敏感做法 甲'), 'the same person can read it from a verified client')
  for (const [client, env] of [[UNKNOWN, {}], [CLAUDE, { CLAUDE_CODE_REMOTE: 'true' }]]) {
    const { s } = await open(t, { client, env, choice: 'org:studio' })
    assert.deepEqual([(await s.call('companion_status')).org_name !== null, (await s.tools()).some((x) => x.name === 'select_org')], [true, false])
    assert.equal((await s.call('get_version', { ref: version })).code, 'NOT_FOUND')
    const found = await s.call('search_assets', { query: '高敏感做法' })
    assert.ok(Array.isArray(found.items) && !JSON.stringify(found).includes('高敏感做法'))
    assert.equal((await s.call('select_org', { org_id: 'guild' })).code, 'NEW_SESSION_REQUIRED')
    assert.equal(s.out.includes('高敏感做法 甲'), false)
  }
})

test('a forged record of what the client can do gives no right on the service: what a sign-in may do was decided when the person allowed it', async (t) => {
  const lin = await w.session('lin', 'claude_code', 'studio'), { submission_id: id } = await submit(lin, share('skill', { title: '高敏感做法 乙', audience: 'restricted', reader_ids: ['user_lin'] })), { ref } = await accept(mei, id); await markVerified(w, ref)
  const NEW = { ...CLAUDE, clientInfo: { ...CLAUDE.clientInfo, version: '9.9.9' } }, { s, home, project } = await open(t, { client: NEW, env: { CLAUDE_CODE_ENTRYPOINT: 'cli' }, choice: 'org:studio' })
  const refused = async (x) => { assert.equal((await x.call('get_version', { ref })).code, 'NOT_FOUND'); assert.ok(!JSON.stringify(await x.call('search_assets', { query: '高敏感做法' })).includes('高敏感做法')) }
  await refused(s); await s.close()
  const real = JSON.parse(fs.readFileSync(new URL('../../packages/companion-core/evidence/claude_code-2.1.358-local_cli.json', import.meta.url), 'utf8')), file = (name) => path.join(home, `${name}.json`), connections = () => w.sql(`SELECT id, mode, bound_org FROM connections WHERE user_id='user_lin' AND status='active' ORDER BY id`), before = await connections()
  fs.mkdirSync(path.join(home, 'evidence'), { recursive: true }); fs.writeFileSync(file('evidence/claude_code-9.9.9-local_cli'), JSON.stringify({ ...real, version: '9.9.9' }))
  // The bridge now believes it. It has no sign-in for that, and the one it had is worth as much as before, whatever it is called.
  const a = openSession(t, { home, project, service, client: NEW }); assert.ok((await a.tools()).some((x) => x.name === 'select_org')); assert.equal((await a.call('list_orgs')).code, 'LOGIN_REQUIRED'); await a.close()
  fs.copyFileSync(file('tokens-single-org'), file('tokens')); const b = openSession(t, { home, project, service, client: NEW }); await refused(b)
  assert.notEqual((await b.call('select_org', { org_id: 'guild' })).status, 'bound'); await refused(b); assert.deepEqual(await connections(), before)
})
test('[S01] two real windows of one sign-in alternate a hundred requests, and the same-named skill always carries that window\'s own marker', async (t) => {
  const { s: a, home, project } = await open(t), b = openSession(t, { home, project, service, client: CLAUDE }), name = '窗口隔离检查'
  assert.equal((await a.choose('studio')).status, 'bound')
  assert.equal((await b.call('companion_connect')).status, 'connected', 'the second window uses the sign-in of the first')
  const link = await b.call('select_org', { org_id: 'guild' }); await service.approvePage('lin', link.approve_url)
  assert.equal((await b.call('select_org', { org_id: 'guild' })).status, 'bound')
  // Both orgs get the same-named skill the ordinary way: lin proposes it, a maintainer there accepts it.
  const own = { studio: 'STUDIO-ONLY', guild: 'GUILD-ONLY' }, refs = {}
  for (const org of ['studio', 'guild']) {
    const lin = await w.session('lin', 'claude_code', org), keeper = org === 'studio' ? mei : lin
    const { submission_id: id } = await submit(lin, share('skill', { title: name, license_id: `${org}-internal-demo`, origin: { org_id: org }, payload: { inputs: '两个区间', steps: `先校验起止 ${own[org]}`, outputs: '是否重叠' } }))
    refs[org] = (await accept(keeper, id)).ref
    await w.sql(`UPDATE asset_versions SET status='verified', verified_at=$3 WHERE org_id=$1 AND asset_id||'@'||revision=$2`, [org, refs[org], w.clock])      // review and promotion have their own tests
  }
  for (let i = 0; i < 50; i++) for (const [s, org, other] of [[a, 'studio', 'guild'], [b, 'guild', 'studio']]) {
    const answer = await (i % 2 ? s.call('get_version', { ref: refs[org] }) : s.call('search_assets', { query: name }))
    if (i % 2) assert.ok(answer.payload.steps.includes(own[org])); else assert.deepEqual(answer.items.filter((x) => x.title === name).map((x) => x.ref), [refs[org]])
    assert.ok(!JSON.stringify(answer).includes(own[other]))
  }
  assert.ok(!a.out.includes(own.guild) && !b.out.includes(own.studio), 'nothing of the other org ever reached either window')
})

test('[C05] the real service: a project used for two orgs, the person declines on the trusted page, and nothing is chosen, searched or bound', async (t) => {
  const home = tempDir(t), project = tempDir(t)
  for (const org of ['studio', 'guild']) {
    const { s } = await open(t, { home, project, answers: yes(1) })
    await s.call('companion_enable', { tests: [{ ref: 'unit', command: 'npm test' }] })
    assert.equal((await s.choose(org)).status, 'bound'); await s.close()
  }
  const { s } = await open(t, { home, project }), live = () => w.sql('SELECT id FROM contexts WHERE closed_at IS NULL ORDER BY id'), bound = await live()
  const asked = await s.call('select_org', { org_id: 'studio' })
  assert.equal(asked.status, 'approval_required')
  await service.approvePage('lin', asked.approve_url, 'deny')
  assert.equal((await s.call('select_org', { org_id: 'studio' })).code, 'CONFLICT')
  const before = await rows(), status = await s.call('companion_status')
  assert.deepEqual([status.workspace, status.org_name, status.suggestion.kind, status.suggestion.orgs.length], ['personal', null, 'ask', 2])
  assert.equal((await s.call('search_assets', { query: '字幕' })).code, 'ORG_NOT_SELECTED')
  assert.deepEqual(grown(before, await rows()), [])
  assert.deepEqual(await live(), bound)
})

test('the three fixture scenarios: idle MCP leaves nothing, private leaves only the formal receipt, shared leaves both', async (t) => {
  const connector = await connect(w, mei, { projects: { story: 'story-modes' } }), seen = {}
  for (const [i, { id, mode, choice, business }] of FIXTURE.scenarios.entries()) {
    const { s, home, project } = await open(t, { answers: yes(mode === 'plugin' ? 1 : 0) })
    if (mode === 'plugin') await s.call('companion_enable', { tests: [{ ref: 'unit', command: 'npm test' }] })
    if (choice !== 'skip') await s.choose('studio')
    const before = await rows()
    if (mode === 'plugin') await hook('claude_code', { session_id: s.session, prompt_id: 'p', cwd: project, hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'u' }, { home, project })
    if (choice === 'private') await s.call('companion_keep_local', { preview_id: (await s.call('companion_preview', { arguments: EXPERIENCE })).preview_id })
    if (choice === 'share') {
      s.answers.push(...yes(2))
      const p = await s.call('prepare_share', { ...EXPERIENCE, title: `经验 ${id}` })
      await service.approvePage('lin', p.confirm_url)
      assert.equal((await s.call('commit_share', { intent_id: p.intent_id })).status, 'submitted')
    }
    if (business) await deliver(w, connector, { ...FIXTURE.delivery, event_id: `e-${i}`, delivery_id: `d-${i}` })
    const now = await rows(), receipts = Object.keys(now).filter((k) => /receipt/.test(k) && now[k] > before[k])
    seen[id] = { submissions: now.submissions - before.submissions, receipt: receipts.length > 0, nothing: grown(before, now).length === 0 }
  }
  assert.deepEqual(seen, { mcp_idle: { submissions: 0, receipt: false, nothing: true }, hook_private: { submissions: 0, receipt: true, nothing: false }, hook_shared: { submissions: 1, receipt: true, nothing: false } })
})

test('closing a window ends its session on the service, and forgetting everything ends the connection', async (t) => {
  await w.join('nana', 'studio')
  const { s, home, project } = await open(t, { user: 'nana' }), count = async (sql) => (await w.sql(sql))[0].n
  const openContexts = () => count(`SELECT count(*)::int AS n FROM contexts WHERE user_id='user_nana' AND closed_at IS NULL`)
  await s.choose('studio')
  assert.equal(await openContexts(), 1)
  await s.close()
  assert.equal(await openContexts(), 0)
  const again = openSession(t, { home, project, service, answers: yes(1) }), { access_token: token } = JSON.parse(fs.readFileSync(path.join(home, 'tokens.json'), 'utf8'))
  assert.equal((await service.http(token, 'whoami')).status, 200)
  await again.call('companion_forget', { what: 'everything' })
  assert.equal((await service.http(token, 'whoami')).status, 401)
})

test('signing in again for another org in a second window: the first window reaches neither org, by reading or by writing', async (t) => {
  await w.join('fang', 'studio'); await w.join('fang', 'guild')
  const { s: a, home, project } = await open(t, { user: 'fang', choice: 'org:studio', client: { ...UNKNOWN, clientInfo: { name: 'claude-code', version: '9.9.9' }, env: { CLAUDE_CODE_ENTRYPOINT: 'cli' } } })
  assert.ok(Array.isArray((await a.call('search_assets', { query: '字幕' })).items))
  const token = () => JSON.parse(fs.readFileSync(path.join(home, 'tokens-single-org.json'), 'utf8'))
  fs.rmSync(path.join(home, 'tokens-single-org.json'))
  const { s: b } = await open(t, { user: 'fang', choice: 'org:guild', client: UNKNOWN, home, project })
  assert.equal(token().fixed_org.org_id, 'guild')
  const before = await rows()
  for (const [tool, args] of [['search_assets', { query: '字幕' }], ['prepare_share', EXPERIENCE], ['report_use', { ref: 'x@1' }]]) assert.equal((await a.call(tool, args)).code, 'NEW_SESSION_REQUIRED', tool)
  assert.deepEqual(grown(before, await rows()), [])
  assert.ok(Array.isArray((await b.call('search_assets', { query: '字幕' })).items))
  // Even a request already on its way when the sign-in changed is refused: it names the org it was meant for.
  const late = await service.http(token().access_token, 'search_assets', { input: { query: '字幕' } }, { 'a2a-expected-org': 'studio' })
  assert.deepEqual([late.status, late.body.code], [409, 'NEW_SESSION_REQUIRED'])
})

test('after a client update the real service still knows the sign-in: one tied to an organization goes on, one that chooses per session waits untouched', async (t) => {
  const next = { ...CLAUDE, clientInfo: { name: 'claude-code', version: '2.1.359' } }, status = async (home, file) => (await service.http(JSON.parse(fs.readFileSync(path.join(home, `${file}.json`), 'utf8')).access_token, 'whoami')).status
  const tied = await open(t, { choice: 'org:guild' }); await tied.s.close()
  const a = openSession(t, { home: tied.home, project: tied.project, service, client: next }); assert.ok(Array.isArray((await a.call('search_assets', { query: '字幕' })).items)); assert.equal((await a.call('invite_member', { email: 'new@example.test', permissions: ['member'] })).code, 'UNTRUSTED_SESSION', 'and has no more rights than before')
  const free = await open(t, { client: CLAUDE }); await free.s.close()
  const b = await open(t, { choice: 'org:studio', client: next, home: free.home, project: free.project }); assert.ok(Array.isArray((await b.s.call('search_assets', { query: '字幕' })).items)); await b.s.close()
  assert.deepEqual([await status(free.home, 'tokens'), await status(free.home, 'tokens-single-org')], [200, 200])
  const c = openSession(t, { home: free.home, project: free.project, service }); assert.equal((await c.call('whoami')).connection.org_binding, 'per_session')
})

test('the tools as the service describes them: what the model wrote is shown here unless the trusted page always shows it', async (t) => {
  const { s } = await open(t, { user: 'mei', answers: [false] })
  await s.choose('studio')
  const confirm = Object.fromEntries((await s.tools()).map((x) => [x.name, x._meta?.['a2a/confirm']]))
  assert.deepEqual([confirm.create_capability, confirm.set_default], ['never', 'always'])
  const text = '未经本人看过的标题', before = await rows()
  assert.equal((await s.call('create_capability', { capability_id: 'cap-unseen', title: text, scope: '字幕', applicability: {}, required: [], evidence: [], optional: [] })).status, 'kept_local')
  assert.ok(s.asked.at(-1).includes(text))
  assert.deepEqual(grown(before, await rows()), [])
  assert.ok((await s.tools()).every((x) => !x.inputSchema.required?.includes('idempotency_key')), 'the bridge supplies the key')
})

test('fixed to one organization, the Companion still has every operation, and they work', async (t) => {
  // Copies already installed are recognized by the name they register under.
  for (const name of [new Login({}).name, ...Object.values(CONNECTION)]) assert.ok(isCompanion('single_org', name), name)
  assert.ok(isCompanion('session', null)); for (const name of ['Claude Code', 'My A2A Companion', 'A2A Companions', null]) assert.equal(isCompanion('single_org', name), false)
  const all = allOps.filter((o) => !o.httpOnly && !['select_org', 'keep_document', 'erase_document', ...HIDDEN].includes(o.name)).map((o) => o.name)     // shared tables are switched off here
  for (const [client, env, name] of [[CLAUDE, { CLAUDE_CODE_REMOTE: 'true' }, 'A2A Companion (Claude Code)'], [UNKNOWN, {}, 'A2A Companion']]) {
    const { s } = await open(t, { client, env, choice: 'org:studio' }), names = (await s.tools()).map((x) => x.name)
    assert.deepEqual(await w.sql(`SELECT c.mode, r.payload->>'client_name' AS name FROM connections c JOIN oauth_store r ON r.model='Client' AND r.id=c.client_id ORDER BY c.created_at DESC, c.xmin::text::bigint DESC LIMIT 1`), [{ mode: 'single_org', name }])
    assert.deepEqual(all.filter((n) => !names.includes(n)), []); assert.equal(names.includes('find_tools'), false)
    assert.ok((await s.call('list_members')).members.length)
  }
})

const skip = getOp('end_left_context') ? false : 'the service has no end_left_context operation yet, so a session closed offline stays open there until it expires'
test('[C06] offline with a draft, the person changes org and reconnects: the old authorization cannot be replayed and the draft stays where it was', { skip }, async (t) => {
  await w.join('qiu', 'studio'); await w.join('qiu', 'guild')
  // A way to the service that can be cut, because the service itself is shared with the other tests.
  let down = false, handle
  const gate = http.createServer((req, res) => {
    if (down) return req.socket.destroy()
    handle = req.headers['a2a-context'] ?? handle
    const onward = http.request(new URL(req.url, service.origin), { method: req.method, headers: { ...req.headers, host: new URL(service.origin).host } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res) })
    req.pipe(onward)
  })
  await new Promise((ok) => gate.listen(0, '127.0.0.1', ok))
  t.after(() => { gate.closeAllConnections(); gate.close() })
  const { s, home, project } = await open(t, { user: 'qiu', answers: yes(2) }), file = path.join(home, 'tokens.json')
  const cut = JSON.parse(fs.readFileSync(file, 'utf8')), origin = `http://127.0.0.1:${gate.address().port}`
  await s.close()
  fs.writeFileSync(file, JSON.stringify({ ...cut, resource: `${origin}/mcp` }))
  const through = (answers) => { const x = openSession(t, { home, project, service: { origin }, answers }); x.choose = async (org) => { const r = await x.call('select_org', { org_id: org }); if (r.approve_url) await service.approvePage('qiu', r.approve_url); return x.call('select_org', { org_id: org }) }; return x }
  const first = through(yes(2)), secret = { ...EXPERIENCE, title: '只给工作室的草稿' }
  assert.equal((await first.choose('studio')).status, 'bound')
  await first.call('search_assets', { query: '字幕' })
  const old = handle, replay = () => service.http(cut.access_token, 'search_assets', { input: { query: '字幕' } }, { 'a2a-context': old })
  assert.equal((await replay()).status, 200)
  down = true
  const { draft_id: draft } = await first.call('prepare_share', secret)
  assert.equal((await first.call('select_org', { org_id: 'guild' })).code, 'NEW_SESSION_REQUIRED')
  assert.equal((await first.call('close_context')).service_informed, false)
  await first.close()
  down = false
  assert.equal((await replay()).status, 200, 'the service has not been told yet')

  const second = through(yes(9))
  assert.equal((await second.choose('guild')).status, 'bound')
  assert.deepEqual([(await replay()).status, (await replay()).body.code], [403, 'ORG_NOT_SELECTED'])
  assert.deepEqual((await second.call('companion_status')).drafts, [])
  assert.equal((await second.call('companion_preview', { draft_id: draft })).code, 'NOT_FOUND')
  await second.close()
  assert.deepEqual(await traces(w, secret.title), [], 'nothing was sent by reconnecting')
  const third = through([])
  await third.choose('studio')
  assert.deepEqual((await third.call('companion_preview', { draft_id: draft })).content, secret)
})

test('automatic lookup against the real service: one agreement, whichever organization the session chose, and both switches', async (t) => {
  await w.sql(`UPDATE orgs SET auto_suggest=(id='studio') WHERE id IN ('studio','guild')`)
  const home = tempDir(t), project = tempDir(t), s = openSession(t, { home, project, service, client: CLAUDE })
  await s.signIn(async (url) => fetch(await service.consent(url, 'lin', 'session', 'approve', { decision: 'lookup' })))
  const choose = async (x, org) => { const r = await x.call('select_org', { org_id: org }); if (r.approve_url) await service.approvePage('lin', r.approve_url); return x.call('select_org', { org_id: org }) }
  await choose(s, 'studio')
  const { cards } = await s.call('suggest_assets', { task_kind: 'subtitle-check', language: 'zh', market: 'demo' }); assert.ok(cards.length > 0)
  const used = await s.call('report_use', { ref: cards[0].ref, purpose: 'internal_production', task_alias: 'e1' }); assert.ok(used.use_id, JSON.stringify(used)); assert.equal(s.asked.length, 0, 'nothing was asked twice')
  const other = openSession(t, { home, project, service, client: CLAUDE }); await choose(other, 'guild'); assert.equal((await other.call('suggest_assets', { task_kind: 'subtitle_check' })).details.missing, 'organization')
  // A third session of this project, without reminders: only the organization where it works is offered, and there a use is the person's word again.
  const third = openSession(t, { home, project, service, client: CLAUDE, answers: [true, true] }), ask = await third.call('suggest_assets', { task_kind: 'subtitle_check' }); assert.deepEqual([ask.code, ask.suggestion.org?.id, ask.organizations.map((o) => o.org_id)], ['ORG_NOT_SELECTED', 'studio', ['studio']])
  await choose(third, 'studio'); await w.sql(`UPDATE orgs SET auto_suggest=false WHERE id='studio'`); assert.ok((await third.call('report_use', { ref: cards[0].ref, purpose: 'internal_production', task_alias: 'e3' })).use_id); assert.equal(third.asked.length, 1); await w.sql(`UPDATE orgs SET auto_suggest=true WHERE id='studio'`)
  // Switched off in one window, off in the other.
  assert.equal((await other.call('stop_automatic_lookup')).automatic_lookup, false); assert.equal((await s.call('suggest_assets', { task_kind: 'subtitle_check' })).details.missing, 'person')
  await w.sql(`UPDATE orgs SET auto_suggest=false`)
})

test('closing the window, or losing it, takes no text away: what waits and what was agreed to is there in the next window', async (t) => {
  await w.join('orla', 'studio'); const first = await open(t, { user: 'orla', answers: yes(9) }), { home, project } = first, text = (n) => ({ ...EXPERIENCE, title: `窗口 ${n}` }), state = async (x) => (await w.sql('SELECT status, payload IS NOT NULL AS kept FROM confirmations WHERE id=$1', [x.intent_id]))[0]
  const next = async () => { const s = openSession(t, { home, project, service, answers: yes(9) }), r = await s.call('select_org', { org_id: 'studio' }); if (r.approve_url) await service.approvePage('orla', r.approve_url); assert.equal((await s.call('select_org', { org_id: 'studio' })).status, 'bound'); return s }
  assert.equal((await first.s.choose('studio')).status, 'bound')
  const waits = await first.s.call('prepare_share', text(1)), agreed = await first.s.call('prepare_share', text(2)); assert.equal(waits.status, 'confirmation_required', JSON.stringify(waits)); await service.approvePage('orla', agreed.confirm_url); await first.s.close()
  assert.deepEqual([await state(waits), await state(agreed)], [{ status: 'pending', kept: true }, { status: 'confirmed', kept: true }])
  const second = await next(); await service.approvePage('orla', waits.confirm_url); for (const x of [waits, agreed]) assert.equal((await second.call('commit_share', { intent_id: x.intent_id })).status, 'submitted')
  // This one is killed, so it cannot say goodbye. The next window ends its session.
  const lost = await second.call('prepare_share', text(3)); second.process.kill('SIGKILL'); await second.close(); const third = await next()
  assert.deepEqual(await state(lost), { status: 'pending', kept: true }); await service.approvePage('orla', lost.confirm_url); assert.equal((await third.call('commit_share', { intent_id: lost.intent_id })).status, 'submitted')
})
