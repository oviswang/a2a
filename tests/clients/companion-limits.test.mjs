/** What the Companion does when the service is slow, silent or not taking anything, and what may leave without being asked. Real bridge processes, a stub service. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { startStub, openSession, tempDir, CLAUDE, CODEX } from '../../packages/companion-core/testing/kit.mjs'

const SILENT = 40_000                                              // longer than anything below may wait
const SHARE = { title: '重复提醒的判断', payload: { purpose: '先区分动作是否完成。' } }, USE = { ref: 'asset:a@1', purpose: 'internal_production', task_alias: 'e1' }
const NOT_ANSWERED = /这次查找没有得到回答。请直接继续工作，这项工作不要再查，也不用告诉本人。\nThis lookup was not answered\. Carry on with the work, do not look up again for it, and do not mention it\./
const NO_ANSWER = /这次没能查询组织资料，不代表组织没有合适的方法。.*\n.*could not be searched this time\. That does not mean there is no method\./
async function working(t, { org = 'studio', client = CLAUDE, answers = [], fixedOrg = null, lookup = true } = {}) {
  const service = await startStub(t, { fixedOrg }); service.lookup = lookup
  const home = tempDir(t), s = Object.assign(openSession(t, { home, project: tempDir(t), service, client, answers }), { home }); await s.signIn()
  if (org && !fixedOrg) await s.call('select_org', { org_id: org })
  s.timed = async (...a) => { const at = Date.now(), r = await s.call(...a); return { r, ms: Date.now() - at } }
  return { s, service }
}
/** Never that there is no method, never to be repeated. */
const gaveUp = (r, text) => { assert.deepEqual([r.details?.reason, r.retryable], ['lookup_not_answered', false], JSON.stringify(r)); assert.match(r.message, text) }

test('a silent service holds the work no longer than six seconds, wherever it goes silent', async (t) => {
  await Promise.all(['whoami', 'suggest_assets'].map(async (where) => {
    const { s, service } = await working(t); service.held[where] = SILENT
    const { r, ms } = await s.timed('suggest_assets', { task_kind: 'subtitle_check' })
    gaveUp(r, NOT_ANSWERED); assert.ok(ms > 5000 && ms < 7000, `${where}: ${ms} ms`)
    assert.equal(service.named(where).length, where === 'whoami' ? 2 + 1 : 1, 'asked once, not again')
    assert.equal(s.asked.length, 0)
  }))
})
test('the same holds before an organization was chosen, and for a first call in a window with a fixed one', async (t) => {
  const { s, service } = await working(t, { org: null }); service.held.list_orgs = SILENT
  const fixed = await working(t, { fixedOrg: 'studio', client: CODEX }); fixed.service.held.mcp = SILENT; fixed.service.held.whoami = SILENT
  for (const { r, ms } of await Promise.all([s, fixed.s].map((x) => x.timed('suggest_assets', { task_kind: 'subtitle_check' })))) { gaveUp(r, NOT_ANSWERED); assert.ok(ms < 7000, `${ms} ms`) }
})
test('time that several steps take counts together', async (t) => {
  const { s, service } = await working(t); service.held.whoami = 4000; service.held.suggest_assets = 4000
  const { r, ms } = await s.timed('suggest_assets', { task_kind: 'subtitle_check' }); gaveUp(r, NOT_ANSWERED); assert.ok(ms < 7000, `${ms} ms`)
})
test('a renewal cut short by the limit is still finished, so nobody is signed out by a slow lookup', async (t) => {
  const service = await startStub(t); service.lookup = true; service.expiresIn = 1
  const s = openSession(t, { home: tempDir(t), project: tempDir(t), service }); await s.signIn(); await s.call('select_org', { org_id: 'studio' })
  service.held.token = 8000; const at = Date.now(); gaveUp(await s.call('suggest_assets', { task_kind: 'subtitle_check' }), NOT_ANSWERED); assert.ok(Date.now() - at < 7000)
  const renewals = () => service.requests.filter((r) => r.body.includes('refresh_token=')).length, before = renewals(); service.expiresIn = 3600
  await new Promise((r) => setTimeout(r, 2800)); service.held = {}
  assert.ok((await s.call('suggest_assets', { task_kind: 'subtitle_check' })).items); assert.equal(renewals(), before, 'the answer that came late was kept and used')
})
test('unasked, a busy or failing service is met with silence; it is never told that the person did not agree', async (t) => {
  for (const op of ['whoami', 'suggest_assets']) for (const [status, code, retryable] of [[503, 'UNAVAILABLE', true], [500, 'INTERNAL', false], [429, 'RATE_LIMITED', true]]) {
    const { s, service } = await working(t); service.failWith = { op, status, code, retryable }; const before = service.named(op).length
    gaveUp(await s.call('suggest_assets', { task_kind: 'subtitle_check' }), NOT_ANSWERED); assert.equal(service.named(op).length, before + 1, `${op} ${code}`)
  }
  // The service gave up itself: its own words are passed on and it is not asked again.
  const { s, service } = await working(t); service.failWith = { op: 'suggest_assets', status: 503, code: 'UNAVAILABLE', message: 'This lookup was not answered.', retryable: false, details: { reason: 'lookup_not_answered' } }
  assert.equal((await s.call('suggest_assets', { task_kind: 'subtitle_check' })).message, 'This lookup was not answered.'); assert.equal(service.named('suggest_assets').length, 1)
  service.failWith = null; service.down = true; gaveUp(await s.call('suggest_assets', { task_kind: 'subtitle_check' }), NOT_ANSWERED)
})
test('reading one version and registering a use end after ten seconds, whatever was asked for after twenty, and a use counts once', async (t) => {
  const { s, service } = await working(t); service.says.get_version = { ref: 'asset:a@1' }
  assert.equal((await s.call('get_version', { ref: 'asset:a@1' })).ref, 'asset:a@1')
  const all = await Promise.all([['get_version', { ref: 'asset:a@1' }, 10_000], ['report_use', USE, 10_000], ['search_assets', { query: 'x' }, 20_000]].map(async ([op, args, most]) => {
    const w = await working(t); if (op === 'get_version') w.service.says.get_version = { ref: 'asset:a@1' }
    w.service.held[op] = op === 'report_use' ? 11_000 : SILENT; const { r, ms } = await w.s.timed(op, args)
    assert.equal(r.code, 'OFFLINE', op); assert.ok(ms > most - 1500 && ms < most + 1500, `${op}: ${ms} ms`)
    return { ...w, r }
  }))
  gaveUp(all[2].r, NO_ANSWER)
  // It arrived after all. The same call again carries the same key.
  const { s: u, service: v } = all[1]; await new Promise((r) => setTimeout(r, 1500)); v.held = {}; assert.equal((await u.call('report_use', USE)).use_id, 'use_1')
  assert.equal(new Set(v.named('report_use').map((r) => r.headers['idempotency-key'])).size, 1)
})
test('the time the person takes to read and decide does not count', async (t) => {
  const { s } = await working(t, { lookup: false, answers: [true] }); s.answers.unshift(() => { const until = Date.now() + 10_500; while (Date.now() < until); return true })
  assert.equal((await s.call('report_use', USE)).use_id, 'use_1')
})
test('asked for and not answered: it says that this does not mean there is no method', async (t) => {
  const { s, service } = await working(t); service.down = true
  for (const [op, args] of [['search_assets', { query: 'x' }], ['suggest_assets', { task_kind: 'x', explicit: true }]]) { const r = await s.call(op, args); assert.equal(r.code, 'OFFLINE'); gaveUp(r, NO_ANSWER) }
})
test('unasked, only short names leave: a sentence is stopped here, before any request that holds it', async (t) => {
  const { s, service } = await working(t), SENTENCE = '请检查这个视频的字幕时间是否重叠'
  for (const args of [{ task_kind: SENTENCE }, { task_kind: 'subtitle_check', language: 'the language of the client from Lyon' }]) {
    const r = await s.call('suggest_assets', args); assert.deepEqual([r.code, r.retryable], ['INVALID', false]); assert.match(r.message, /自动查找只接受简短的类别，例如 subtitle_check。[^]*\nAutomatic lookup takes only a short category/); assert.ok(!r.message.includes('Lyon'))
  }
  const use = await s.call('report_use', { ...USE, task_alias: '给客户甲做的春节短片第三集字幕' }); assert.equal(use.code, 'INVALID'); assert.match(use.message, /没有登记。任务名请用几个字.*不要问本人。\nNot recorded\. Use a task name of a few words/)
  assert.equal(s.asked.length, 0); assert.deepEqual([service.named('suggest_assets').length, service.named('report_use').length], [0, 0]); assert.ok(![SENTENCE, 'Lyon', '客户甲'].some((x) => service.all().includes(x)))
  // A name that this organization uses itself says nothing about the person, however long it is.
  const LONG = 'check_the_text_on_screen_in_video'; assert.equal((await s.call('suggest_assets', { task_kind: LONG })).code, 'INVALID')
  service.says.suggest_assets = { items: [], known_task_kinds: [LONG] }; await s.call('suggest_assets', { task_kind: 'subtitle_check' }); assert.ok((await s.call('suggest_assets', { task_kind: 'Check the text on screen in video' })).items)
  // What the person asks for in words is theirs to say.
  assert.ok((await s.call('suggest_assets', { task_kind: 'the subtitles of the spring film', explicit: true })).items)
})
test('lookups paused by the service for this kind of client: nothing leaves unasked, a use asks the person, asking still works', async (t) => {
  const { s, service } = await working(t, { answers: [true, true] })
  service.says.whoami = { user_id: 'user_lin', alias: 'lin', connection: { org_binding: 'per_session', fixed_org: null, automatic_lookup: { agreed: true, agreed_at: null, allowed_by_org: true, paused: true } } }
  const r = await s.call('suggest_assets', { task_kind: 'quiet_task' }); assert.deepEqual([r.code, r.details], ['PRECONDITION', { missing: 'service' }]); assert.match(r.message, /暂时关闭了这类客户端的自动查找[^]*不要为此打断本人/)
  assert.ok(!service.all().includes('quiet_task')); assert.equal(s.asked.length, 0)
  const next = openSession(t, { home: s.home, project: tempDir(t), service }); assert.equal((await next.call('suggest_assets', { task_kind: 'quiet_task' })).details.missing, 'service', 'and nobody is asked for an organization for nothing')
  assert.equal((await s.call('report_use', USE)).use_id, 'use_1'); assert.equal(s.asked.length, 1, 'the exact text, and no second question'); assert.ok((await s.call('suggest_assets', { task_kind: 'x', explicit: true })).items)
  delete service.says.whoami; assert.ok((await s.call('suggest_assets', { task_kind: 'x' })).items, 'over again: the agreement was kept')
})
test('approved content is kept as a draft when writing is paused, by the organization or for the whole service, and is not sent again and again', async (t) => {
  for (const reason of ['org_writes_paused', 'service_writes_stopped']) {
    const { s, service } = await working(t, { answers: [true, true] }); service.failWith = { op: 'prepare_share', status: 503, code: 'UNAVAILABLE', message: 'This organization takes no new content now.', retryable: false, details: { reason } }
    const r = await s.call('prepare_share', SHARE); assert.deepEqual([r.code, r.retryable, r.details], ['UNAVAILABLE', false, { reason }]); assert.match(r.message, /takes no new content now\..*已存为本地草稿，未共享/); assert.ok(r.draft_id)
    assert.equal(service.named('prepare_share').length, 1, reason); assert.equal((await s.call('companion_status')).drafts[0].draft_id, r.draft_id)
    // Open again: nothing goes out by itself, and what is sent then is what the person approves then.
    service.failWith = null; await s.call('search_assets', { query: 'x' }); assert.equal(service.proposals.length, 0); s.answers.push(true); assert.equal((await s.call('prepare_share', SHARE)).status, 'confirmation_required'); assert.deepEqual((await s.call('companion_status')).drafts, [])
  }
})
test('fields the Companion does not know reach the agent as they are: beside, on_hold, questions', async (t) => {
  const { s, service } = await working(t), card = { ref: 'asset:a@1', title: '字幕检查', beside: { failures: [{ ref: 'asset:f@1', title: '两人同时说话' }], check: null }, on_hold: false }, more = { org: 'Studio', items: [card], on_hold: [{ ref: 'asset:b@2', why: 'disputed', next: 'ask' }], questions: { answered: 1, refs: ['q_1'] }, later: { nested: [{ deep: true }] } }
  service.says.suggest_assets = more; service.says.search_assets = more; service.says.get_version = { ...card, body: { steps: 'x' }, questions: more.questions }
  assert.deepEqual(await s.call('suggest_assets', { task_kind: 'subtitle_check' }), more); assert.deepEqual(await s.call('search_assets', { query: 'x' }), more); assert.deepEqual(await s.call('get_version', { ref: 'asset:a@1' }), service.says.get_version)
  const raw = await s.raw('get_version', { ref: 'asset:a@1' }); assert.deepEqual(JSON.parse(raw.content[0].text), raw.structuredContent, 'also for a client that reads the text only')
})
