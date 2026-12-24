/** The real bridge and hook processes against the real service and database, with a scripted person in the browser. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { startTestService } from '../../apps/service/testing.ts'
import { world, arrangeRecords, share, submit, accept, markVerified, traces } from '../integration/assets-fixtures.ts'
import { connect, deliver } from '../integration/business.kit.ts'
import { openSession, hook, tempDir, contents, CLAUDE, CODEX, UNKNOWN } from '../../packages/companion-core/testing/kit.mjs'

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
  const done = await s.call('commit_share', { intent_id: p.intent_id })
  assert.equal(done.status, 'submitted')
  assert.deepEqual(await s.call('commit_share', { intent_id: p.intent_id }), done)
})

test('[C03] a local tool fails and the turn ends: no acceptance, no recommendation, no record of any kind', async (t) => {
  const { s, home, project } = await open(t, { answers: yes(1) })
  await s.call('companion_enable', { tests: [{ ref: 'unit', command: 'npm test' }] })
  await s.choose('studio')
  const before = await rows(), send = (e) => hook('claude_code', { session_id: s.session, prompt_id: 'p', cwd: project, ...e }, { home, project })
  for (const n of [1, 2]) await send({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: `u${n}` })
  await send({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'u3' })
  const card = JSON.parse((await send({ hook_event_name: 'Stop' })).out).systemMessage
  assert.match(card, /不是验收结论/)
  assert.deepEqual(grown(before, await rows()), [], 'no table gained a row')
  await s.close()                                                     // the session ends too
  assert.deepEqual(grown(before, await rows()), ['audit_log', 'idempotency'], 'only the closing of the session is on record')
  assert.ok(contents(path.join(home, 'signals')) && !contents(path.join(home, 'signals')).match(/accept|approv|verif|recommend|deliver/i))
})

test('[C10] keeping it personal or cancelling: no new asset or receipt in the org, and the business grant goes on by itself', async (t) => {
  const connector = await connect(w, mei), { s, home } = await open(t, { answers: [true, false, true] })
  await s.choose('studio')
  const before = await rows(), secret = '只属于我的一条做法'
  const p = await s.call('companion_preview', { arguments: { ...EXPERIENCE, title: secret } })
  assert.equal((await s.call('companion_keep_local', { preview_id: p.preview_id })).status, 'kept_local')        // private
  assert.equal((await s.call('prepare_share', { ...EXPERIENCE, title: secret })).status, 'kept_local')           // says no to sending
  const changed = grown(before, await rows())
  assert.deepEqual(changed, [], 'the org saw nothing at all')
  assert.deepEqual(await traces(w, secret), [])
  // Sent for a preview, then turned down on the trusted page.
  const sent = await s.call('prepare_share', { ...EXPERIENCE, title: '改了主意' })
  await service.approvePage('lin', sent.confirm_url, 'deny')
  assert.notEqual((await s.call('commit_share', { intent_id: sent.intent_id })).status, 'submitted')
  const cancelled = await rows()
  for (const table of ['submissions', 'assets', 'asset_versions']) assert.equal(cancelled[table], before[table], table)
  // The business system's own permission is untouched, even after this client signs out completely.
  s.answers.push(true)
  await s.call('companion_forget', { what: 'everything' })
  assert.equal(contents(home), '')
  const receipt = await deliver(w, connector, FIXTURE.delivery)
  assert.ok(receipt)
  assert.deepEqual((await mei.call('get_deliveries', {})).deliveries.map((d) => [d.delivery_id, d.status]), [['d-07', 'accepted']])
  assert.equal((await rows()).submissions, before.submissions)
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
