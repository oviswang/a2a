/**
 * R5.2, G1-01/02: an answer about old work is about exactly the corrections that the person named, as they were when they were shown. "Cannot tell" stays open without nagging.
 * Made-up people and content; no model is called.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { newId } from '#core/util.ts'
import { rejects, world, type Session, type World } from '../harness.ts'
import { migrate } from '../../scripts/migrate.ts'
import { startTestService } from '#service/testing.ts'
import { tell } from '#service/answers.ts'
import { inboxSchemas } from '#domain/schemas/inbox.ts'
import { ways } from '../ways.ts'
import { put } from './assets-fixtures.ts'

type Obj = Record<string, any>
const HOUR = 60, DAY = 24 * HOUR, NOTE = '只看过双语轨重叠，没有影响', TIGHT = '行宽已重新量过'
const at = (w: World, user: string, client: 'codex' | 'claude_code' = 'codex', org = 'studio') => w.connect(user, client, { singleOrg: org })
async function studio() {
  const w = await world(); w.env.orgLearning = 'on'; await put(w, 'cut@1', { title: '剪点检查' }); const mei = await at(w, 'mei'), zhou = await at(w, 'zhou'), use_id = await used(zhou)
  return { w, mei, zhou, use_id }
}
const used = async (s: Session, ref = 'cut@1'): Promise<string> => (await s.call('report_use', { explicit: true, ref, purpose: 'internal_production', task_alias: '第七集' })).use_id
const close = (w: World, mei: Session, issue_id: string, changed: string, more: Obj = {}) => mei.call('close_issue', { issue_id, changed, follow_up_by: 'mei', watch_until: new Date(+w.clock + 300 * 86_400_000).toISOString(), ...more })
/** A colleague's report about the version, dealt with: one more correction for everybody who used it. */
async function fix(w: World, mei: Session, issue_type: string, changed: string, more: Obj = {}): Promise<string> {
  const { issue_id } = await mei.call('record_learning_event', { source: 'ci', event_id: newId('e'), target: 'asset:cut@1', issue_type, severity: 'normal', attempt_alias: newId('a') }); w.advance(1); await close(w, mei, issue_id, changed, more); w.advance(1); return issue_id
}
const list = async (s: Session, use_id: string): Promise<Obj> => (await s.call('my_affected_uses')).to_recheck.find((u: Obj) => u['use_id'] === use_id)
const checks = async (s: Session, use_id: string): Promise<Record<string, string>> => Object.fromEntries((await list(s, use_id))['corrections'].map((c: Obj) => [c['issue_id'], c['check']]))
const say = (s: Session, use_id: string, result: string, note = NOTE, more: Obj = {}, opts = {}) => s.call('record_follow_up', { use_id, result, note, ...more }, opts)
const waits = async (s: Session): Promise<Obj[]> => (await s.call('list_waiting', { limit: 50 })).items.filter((x: Obj) => x['kind'] === 'recheck'), groups = async (s: Session) => (await waits(s)).map((x) => x['group'])
const look = async (s: Session): Promise<Obj[]> => { const r = await s.call('list_waiting', { scheduled: true }); assert.equal(r.quiet, !r.items.length); return r.items.filter((x: Obj) => x['kind'] === 'recheck') }
const rows = (w: World) => w.sql('SELECT issue_id, result, note FROM use_rechecks ORDER BY id')
async function refresh(p: Promise<unknown>) { const e = await rejects(p, 'PRECONDITION'); assert.equal(e.details?.['reason'], 'refresh'); assert.match(e.message, /my_affected_uses/); return e }

test('two corrections, one looked at: the answer is about that one, the other stays open and is named', async () => {
  const { w, mei, zhou, use_id } = await studio(), a = await fix(w, mei, 'false_alarm', '加入分轨判断'), b = await fix(w, mei, 'missed', '加入行宽检查')
  const id = await checks(zhou, use_id); assert.notEqual(id[a], id[b]); assert.deepEqual(await checks(zhou, use_id), id, 'the same as long as nothing changed'); assert.deepEqual(await checks(await at(w, 'zhou', 'claude_code'), use_id), id, 'for each agent of this person')
  const done = await say(zhou, use_id, 'no_impact', NOTE, { checks: [id[a]] }); assert.deepEqual([done.answered, done.still_open], [[a], 1])
  assert.deepEqual((await list(zhou, use_id))['corrections'].map((c: Obj) => [c['issue_id'], c['looked_at']?.result ?? null]), [[b, null], [a, 'no_impact']]); assert.deepEqual(await groups(zhou), ['act'])
  const rest = await say(zhou, use_id, 'corrected', TIGHT, { checks: [id[b]] }); assert.deepEqual([rest.answered, rest.still_open], [[b], undefined]); assert.deepEqual(await groups(zhou), [])
})

test('several at once, when each is named; if one of them is not as it was, none is recorded', async () => {
  const { w, mei, zhou, use_id } = await studio(), a = await fix(w, mei, 'false_alarm', '加入分轨判断'), b = await fix(w, mei, 'missed', '加入行宽检查'), id = await checks(zhou, use_id)
  await refresh(say(zhou, use_id, 'no_impact', NOTE, { checks: [id[a], `check_${'0'.repeat(24)}.0`] }))
  assert.deepEqual(await rows(w), [])
  assert.deepEqual((await say(zhou, use_id, 'no_impact', '两项都看过了', { checks: [id[a], id[b]] })).answered.sort(), [a, b].sort()); assert.deepEqual(await groups(zhou), [])
})

test('an old answer sent again as a new request never lands on a later correction; the same request is only answered again', async () => {
  const { w, mei, zhou, use_id } = await studio(), a = await fix(w, mei, 'false_alarm', '加入分轨判断'), id = (await checks(zhou, use_id))[a], key = { idempotencyKey: 'key_recheck_00123456789' }
  const first = await say(zhou, use_id, 'no_impact', NOTE, { checks: [id] }, key), b = await fix(w, mei, 'missed', '加入行宽检查')
  assert.deepEqual(await say(zhou, use_id, 'no_impact', NOTE, { checks: [id] }, key), first)
  assert.deepEqual((await say(zhou, use_id, 'no_impact', NOTE, { checks: [id] })).answered, [a], 'word for word the same is no second answer'); assert.equal((await rows(w)).length, 1)
  await refresh(say(zhou, use_id, 'corrected', NOTE, { checks: [id] })); await refresh(say(zhou, use_id, 'no_impact')); await refresh(say(zhou, use_id, 'corrected', TIGHT))
  assert.deepEqual([(await rows(w)).map((r) => r['issue_id']), await groups(zhou), (await list(zhou, use_id))['corrections'][0].looked_at], [[a], ['act'], null]); assert.ok(b)
  // Another word about the same one, after looking at the list again.
  const now = (await checks(zhou, use_id))[a]; assert.notEqual(now, id); await say(zhou, use_id, 'corrected', '后来还是改了一处', { checks: [now] }); assert.deepEqual((await rows(w)).map((r) => r['result']), ['no_impact', 'corrected'])
})

test('opened again and closed again at the same moment is another correction: neither the old answer nor the old choice counts for it', async () => {
  const { w, mei, zhou, use_id } = await studio(), a = await fix(w, mei, 'false_alarm', '第一次：放宽一帧')
  const id = (await checks(zhou, use_id))[a]; await say(zhou, use_id, 'no_impact', NOTE, { checks: [id] })
  const closed = (await w.sql('SELECT closed_at FROM issues WHERE issue_id=$1', [a]))[0].closed_at; await mei.call('record_follow_up', { issue_id: a, result: 'recurred', note: '第八集又出现了' }); await rejects(say(zhou, use_id, 'no_impact', NOTE, { checks: [id] }), 'PRECONDITION')
  await close(w, mei, a, '第二次：先分轨再比较'); await w.sql('UPDATE issues SET closed_at=$2 WHERE issue_id=$1', [a, closed])
  const [c] = (await list(zhou, use_id))['corrections']; assert.deepEqual([c.changed, c.looked_at], ['第二次：先分轨再比较', null]); assert.notEqual(c.check.split('.')[0], id!.split('.')[0])
  await refresh(say(zhou, use_id, 'no_impact', NOTE, { checks: [id] })); await refresh(say(zhou, use_id, 'no_impact')); assert.equal((await rows(w)).length, 1)
})

test('a client that cannot name a choice is served only where one correction ever existed for that use', async () => {
  const { w, mei, zhou, use_id } = await studio(), a = await fix(w, mei, 'false_alarm', '加入分轨判断')
  assert.deepEqual((await say(zhou, use_id, 'cannot_tell')).answered, [a]); assert.deepEqual((await say(zhou, use_id, 'no_impact', '补看之后没有双语片段')).answered, [a], 'what could not be told can be told later')
  assert.deepEqual((await say(zhou, use_id, 'no_impact', '补看之后没有双语片段')).answered, [a]); assert.equal((await rows(w)).length, 2, 'nothing new was said'); await refresh(say(zhou, use_id, 'corrected'))
  const second = await used(zhou); w.advance(1); await fix(w, mei, 'missed', '加入行宽检查'); await fix(w, mei, 'late', '加入迟到检查'); await refresh(say(zhou, second, 'no_impact')); await refresh(say(zhou, use_id, 'no_impact'))
  assert.equal((await rows(w)).length, 2)
})

test('a choice is good for one person, one use, one organization and one membership', async () => {
  const { w, mei, zhou, use_id } = await studio(), lin = await at(w, 'lin'), hers = await used(lin), other = await used(zhou); w.advance(1); const a = await fix(w, mei, 'false_alarm', '加入分轨判断')
  const id = (await checks(zhou, use_id))[a]!, more = { checks: [id] }
  await rejects(say(lin, use_id, 'no_impact', NOTE, more), 'NOT_FOUND'); await refresh(say(lin, hers, 'no_impact', NOTE, more)); await refresh(say(zhou, other, 'no_impact', NOTE, more)); await rejects(say(await at(w, 'lin', 'codex', 'guild'), use_id, 'no_impact', NOTE, more), 'NOT_FOUND')
  await zhou.confirmed('leave_org', { org_id: 'studio' }); await rejects(say(zhou, use_id, 'no_impact', NOTE, more), 'ORG_NOT_SELECTED')
  await w.sql(`UPDATE memberships SET status='active', ended_at=NULL, epoch=epoch+1 WHERE org_id='studio' AND user_id='user_zhou'`); await refresh(say(await at(w, 'zhou'), use_id, 'no_impact', NOTE, more)); assert.deepEqual(await rows(w), [])
})

test('while nothing may be written the list can be read, and an answer is refused and not kept', async () => {
  const { w, mei, zhou, use_id } = await studio(), a = await fix(w, mei, 'false_alarm', '加入分轨判断'), more = { checks: [(await checks(zhou, use_id))[a]] }
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`); assert.deepEqual(await checks(zhou, use_id), { [a]: more.checks[0] }); await assert.rejects(say(zhou, use_id, 'no_impact', NOTE, more), (e: Obj) => e['details']?.reason === 'org_writes_paused'); assert.deepEqual(await rows(w), [])
  await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`)
  for (const i of [{ checks: [] }, { checks: ['cut@1'] }, { ...more, look_again: '2027-01-05' }]) await rejects(say(zhou, use_id, 'no_impact', NOTE, i), 'INVALID')
  await rejects(zhou.call('record_follow_up', { issue_id: a, result: 'held', note: NOTE, ...more }), 'INVALID'); assert.deepEqual(await rows(w), [])
})

test('two agents of one person at the same moment: one answer counts, the other is asked to look again', async () => {
  const { w, mei, zhou, use_id } = await studio(), other = await at(w, 'zhou', 'claude_code'), a = await fix(w, mei, 'false_alarm', '加入分轨判断'), more = { checks: [(await checks(zhou, use_id))[a]] }
  const both = await Promise.allSettled([say(zhou, use_id, 'no_impact', NOTE, more), say(other, use_id, 'corrected', TIGHT, more)]); assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']); assert.equal((await rows(w)).length, 1)
  await refresh(Promise.reject((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason))
})

test('cannot tell: kept apart, found when asked, never brought up by itself; once it can be told it is over', async () => {
  const { w, mei, zhou, use_id } = await studio(), a = await fix(w, mei, 'false_alarm', '加入分轨判断'); assert.equal((await look(zhou)).length, 1)
  const done = await say(zhou, use_id, 'cannot_tell', '暂时缺少原始字幕', { checks: [(await checks(zhou, use_id))[a]] }); assert.equal(done.look_again, undefined, 'no date is made up')
  const said_at = w.clock, { undecided } = await zhou.call('my_affected_uses'), check = (await checks(zhou, use_id))[a]
  assert.deepEqual(undecided, { total: 1, not_again: 0, items: [{ use_id, check, issue_id: a, task_alias: '第七集', changed: '加入分轨判断', note: '暂时缺少原始字幕', said_at, due: false }] })
  assert.deepEqual((await waits(zhou)).map((x) => [x['group'], x['ref'], /还不能判断/.test(x['why'])]), [['waiting', use_id, true]]); assert.equal((await zhou.call('weekly_summary')).waits.total, 0)
  for (let d = 0; d < 20; d++) { w.advance(DAY); assert.deepEqual(await look(zhou), []) }
  await say(zhou, use_id, 'no_impact', '补到原始字幕，没有双语片段', { checks: [check] }); assert.equal((await zhou.call('my_affected_uses')).undecided, undefined); assert.deepEqual(await waits(zhou), []); w.advance(DAY); assert.deepEqual(await look(zhou), [])
})

test('cannot tell until a day that the person named: told on that day, once, whichever agent asks, also when nobody looked in between', async () => {
  for (const between of [true, false]) {
    const { w, mei, zhou, use_id } = await studio(), other = await at(w, 'zhou', 'claude_code'), a = await fix(w, mei, 'false_alarm', '加入分轨判断'), at_ = async () => ({ checks: [(await checks(zhou, use_id))[a]] }); await look(zhou)
    for (const look_again of ['2026-12-24', '2026-12-01', '2027-02-31', '2029-01-01']) await rejects(say(zhou, use_id, 'cannot_tell', NOTE, { ...await at_(), look_again }), 'INVALID')
    assert.equal((await say(zhou, use_id, 'cannot_tell', '等客户发原始字幕', { ...await at_(), look_again: '2026-12-26' })).look_again, '2026-12-26')
    if (between) { w.advance(DAY); assert.deepEqual([await look(zhou), await groups(zhou)], [[], ['waiting']]); w.advance(DAY) } else w.advance(2 * DAY)
    const told = await look(zhou); assert.deepEqual(told.map((x) => [x['ref'], x['group'], /定的日子/.test(x['why'])]), [[use_id, 'act', true]]); assert.equal((await zhou.call('my_affected_uses')).undecided.items[0].due, true)
    for (let d = 0; d < 10; d++) { w.advance(DAY); assert.deepEqual([await look(zhou), await look(other)], [[], []]) }
    assert.deepEqual(await groups(zhou), ['act'], 'still found when asked')
    // Not yet: another day, and that one is told once as well.
    await say(zhou, use_id, 'cannot_tell', '客户还没有发', { ...await at_(), look_again: '2027-01-10' }); assert.deepEqual(await groups(zhou), ['waiting']); w.advance(10 * DAY); assert.equal((await look(zhou)).length, 1); w.advance(DAY); assert.deepEqual(await look(zhou), [])
    // They will not look again: nothing is told any more, and it still counts as not known.
    await say(zhou, use_id, 'cannot_tell', '片子已经下线，不再看了', { ...await at_(), look_again: 'never' }); w.advance(40 * DAY); assert.deepEqual([await look(zhou), await waits(zhou)], [[], []]); assert.deepEqual((await zhou.call('my_affected_uses')).undecided, { total: 1, not_again: 1, items: [] })
  }
})

test('cannot tell, and then the corrected version can be used: told once; a day far off is kept to although the use is older than half a year', async () => {
  const { w, mei, zhou, use_id } = await studio(); await put(w, 'cut@2', { title: '剪点检查', status: 'candidate' }); const a = await fix(w, mei, 'false_alarm', '加入分轨判断', { fixed_ref: 'asset:cut@2' }), more = { checks: [(await checks(zhou, use_id))[a]] }; await look(zhou)
  await say(zhou, use_id, 'cannot_tell', '想等新版一起比', more); w.advance(DAY); assert.deepEqual(await look(zhou), [])
  await w.sql(`UPDATE asset_versions SET status='verified', verified_at=$1 WHERE asset_id='cut' AND revision=2`, [w.clock]); const told = await look(zhou); assert.deepEqual(told.map((x) => [x['ref'], /改正版/.test(x['why'])]), [[use_id, true]]); w.advance(DAY); assert.deepEqual(await look(zhou), [])
  await say(zhou, use_id, 'cannot_tell', '明年夏天才复播', { checks: [(await checks(zhou, use_id))[a]], look_again: '2027-08-01' }); w.advance(200 * DAY); const again = await at(w, 'zhou'); assert.deepEqual(await look(again), []); assert.equal((await list(again, use_id))['use_id'], use_id)
  w.advance(20 * DAY); assert.equal((await look(again)).length, 1); w.advance(181 * DAY); const last = await at(w, 'zhou'); assert.deepEqual([await look(last), (await last.call('my_affected_uses')).undecided.total], [[], 1], 'told no more, and still not known')
})

test('a second correction is told although the first about the same use was told already', async () => {
  const { w, mei, zhou, use_id } = await studio(), a = await fix(w, mei, 'false_alarm', '加入分轨判断'); assert.equal((await look(zhou)).length, 1); w.advance(DAY); assert.deepEqual(await look(zhou), [])
  await say(zhou, use_id, 'no_impact', NOTE, { checks: [(await checks(zhou, use_id))[a]] }); await fix(w, mei, 'missed', '加入行宽检查'); assert.deepEqual((await look(zhou)).map((x) => /又有新的改正/.test(x['why'])), [true]); w.advance(DAY); assert.deepEqual(await look(zhou), [])
})

test('what an older service recorded for several at once is marked, word for word as it was, and nothing is opened again', async () => {
  const { w, mei, zhou, use_id } = await studio(), a = await fix(w, mei, 'false_alarm', '加入分轨判断'), b = await fix(w, mei, 'missed', '加入行宽检查'), other = await used(zhou); w.advance(1); await fix(w, mei, 'late', '加入迟到检查')
  const old = (use: string, issue: string, at = w.clock) => w.sql(`INSERT INTO use_rechecks(org_id,use_id,issue_id,closed_at,result,note,at) SELECT 'studio',$1,issue_id,closed_at,'no_impact',$3,$4 FROM issues WHERE issue_id=$2`, [use, issue, NOTE, at])
  await old(use_id, a); await old(use_id, b); const by = Object.fromEntries((await list(zhou, use_id))['corrections'].map((c: Obj) => [c['issue_id'], c['looked_at']])); assert.deepEqual([by[a], by[b]], Array(2).fill({ result: 'no_impact', note: NOTE, at: w.clock, scope_unsure: true }))
  assert.deepEqual((await waits(zhou)).length, 2, 'only the third correction waits, for both uses'); const [, , third] = Object.keys(by); assert.ok(third)
  // One of them looked at properly: that one is certain now.
  await say(zhou, use_id, 'no_impact', '这次单独看了行宽', { checks: [(await checks(zhou, use_id))[b]] }); const now = Object.fromEntries((await list(zhou, use_id))['corrections'].map((c: Obj) => [c['issue_id'], c['looked_at']?.scope_unsure])); assert.deepEqual([now[a], now[b]], [true, undefined]); assert.equal((await rows(w)).length, 3); assert.ok(other)
})

test('the audit\'s cases N2, N3 and N9 again, with an exact choice where the old request is refused', async () => {
  const w = await world({ useFirst: true }); w.env.orgLearning = 'on'; await put(w, 'cut@1'); const mei = await at(w, 'mei', 'claude_code'), codex = await at(w, 'zhou'), claude = await at(w, 'zhou', 'claude_code'), note = (id: string, o: unknown) => console.log('FINDING ' + JSON.stringify({ id, o }))
  const deliver = async (n: number): Promise<string> => (await codex.call('report_use', { explicit: true, ref: 'cut@1', purpose: 'internal_production', task_alias: 'subtitle_check', delivery: { project: 'story-in-house', delivery_id: `d-${n}`, revision: 1 } })).use_id
  const report = async (use_id: string, issue_type: string, changed: string) => { const { issue_id } = await codex.call('give_feedback', { use_id, issue_type, note: '第七集出现了这个问题' }); w.advance(1); await close(w, mei, issue_id, changed); w.advance(1); return issue_id as string }
  const old = (use_id: string, result: string, note = NOTE) => codex.call('record_follow_up', { use_id, result, note }), marked = async (use_id: string) => (await list(codex, use_id))['corrections'].filter((c: Obj) => c['looked_at']).length
  const first = await deliver(1), a = await report(first, 'false_alarm', '加入分轨判断'), was = await checks(codex, first); await report(first, 'missed', '加入行宽检查')
  await refresh(old(first, 'no_impact')); assert.deepEqual([await marked(first), (await waits(codex)).length], [0, 1], 'refused: nothing is marked and nothing is gone')
  const two = await say(claude, first, 'no_impact', NOTE, { checks: [(await checks(claude, first))[a]] }), N2 = { before: 1, count: 2, answered: two.answered.length, marked: await marked(first), pending: (await waits(codex)).length }; note('N2', N2); assert.deepEqual(N2, { before: 1, count: 2, answered: 1, marked: 1, pending: 1 })
  await say(codex, first, 'no_impact', NOTE, { checks: [was[a]] }); await refresh(say(codex, first, 'corrected', TIGHT, { checks: [was[a]] })); await refresh(old(first, 'no_impact')); const N9 = { marked: await marked(first), pending: (await waits(codex)).length }; note('N9', N9); assert.deepEqual(N9, { marked: 1, pending: 1 })
  const guess = await deliver(2), b = await report(guess, 'late', '加入迟到检查'); await say(codex, guess, 'cannot_tell', '缺少原始字幕', { checks: [(await checks(codex, guess))[b]] }); const third = (await waits(claude)).filter((x) => x['ref'] === guess); note('N3', { pending: third.length, group: third[0]?.['group'] }); assert.deepEqual(third.map((x) => x['group']), ['waiting'])
})

test('over the wire: what a client gets that names no choice, in its language', async () => {
  const { w, mei, zhou, use_id } = await studio(); await fix(w, mei, 'false_alarm', '加入分轨判断'); const b = await fix(w, mei, 'missed', '加入行宽检查'), s = await startTestService(w)
  try {
    const { accessToken } = await s.authorize({ user: 'zhou', clientName: 'Codex', singleOrg: 'studio' }), ask = (i: Obj) => ways(s).plain(accessToken, 'record_follow_up', { use_id, result: 'no_impact', note: NOTE, ...i })
    const no = (await ask({})).body as Obj; assert.deepEqual([no['code'] ?? no['error']?.code, (no['details'] ?? no['error']?.details)?.reason], ['PRECONDITION', 'refresh']); assert.match(JSON.stringify(no), /Call my_affected_uses again/)
    assert.deepEqual(((await ask({ checks: [(await checks(zhou, use_id))[b]] })).body['data'] as Obj)['answered'], [b])
  } finally { await s.close() }
})

test('leaving erases the day too; 058 cannot be taken back over such an answer, and can without one', async () => {
  const { w, mei, zhou, use_id } = await studio(), a = await fix(w, mei, 'false_alarm', '加入分轨判断'), steps = async () => (await migrate(w.url, 'status')).filter((l) => l.split(' ')[1]! >= '058').length
  await migrate(w.url, 'down', await steps()); await migrate(w.url, 'up')
  await say(zhou, use_id, 'cannot_tell', '临走前的虚构说明', { checks: [(await checks(zhou, use_id))[a]], look_again: '2027-01-05' }); await zhou.confirmed('leave_org', { org_id: 'studio' })
  assert.deepEqual(await w.sql('SELECT result, note, look_again, closing FROM use_rechecks'), [{ result: 'cannot_tell', note: null, look_again: null, closing: 1 }]); await assert.rejects(migrate(w.url, 'down', await steps()), /exact corrections/)
  await w.sql('DELETE FROM use_rechecks'); await migrate(w.url, 'down', await steps()); await migrate(w.url, 'up')
})

// What the review of this part found.
const approve = (w: World) => w.sql(`UPDATE asset_versions SET status='verified', verified_at=$1 WHERE asset_id='cut' AND revision=2`, [w.clock])
async function candidate() { const s = await studio(); await put(s.w, 'cut@2', { title: '剪点检查', status: 'candidate' }); return { ...s, a: await fix(s.w, s.mei, 'false_alarm', '加入分轨判断', { fixed_ref: 'asset:cut@2' }) } }
const undecided = async (s: Session): Promise<Obj | undefined> => (await s.call('my_affected_uses')).undecided

test('looked at again and still the same words: with the choice as it is now that is a new answer, sent again after a lost reply it is not', async () => {
  const { w, zhou, use_id, a } = await candidate(), now = async () => ({ checks: [(await checks(zhou, use_id))[a]] }), words = '缺少原始字幕'
  await say(zhou, use_id, 'cannot_tell', words, await now()); await approve(w); assert.equal((await look(zhou)).length, 1); assert.equal((await undecided(zhou))!['items'][0].due, true)
  w.advance(HOUR); const again = await now(); await say(zhou, use_id, 'cannot_tell', words, again); await say(zhou, use_id, 'cannot_tell', words, again)
  assert.equal((await rows(w)).length, 2); assert.deepEqual((await undecided(zhou))!['items'].map((x: Obj) => [x['said_at'], x['due']]), [[w.clock, false]]); assert.deepEqual(await groups(zhou), ['waiting'], 'put to rest'); w.advance(DAY); assert.deepEqual(await look(zhou), [])
})

test('an older client that says the same about what is due again has looked again', async () => {
  const { w, zhou, use_id } = await candidate(); await say(zhou, use_id, 'cannot_tell'); await say(zhou, use_id, 'cannot_tell'); assert.equal((await rows(w)).length, 1)
  await approve(w); assert.deepEqual(await groups(zhou), ['act']); await say(zhou, use_id, 'cannot_tell'); assert.equal((await rows(w)).length, 2); assert.deepEqual(await groups(zhou), ['waiting'])
})

test('one of several that an older service noted together is certain once it is confirmed alone, also in the same words', async () => {
  const { w, mei, zhou, use_id } = await studio(), a = await fix(w, mei, 'false_alarm', '加入分轨判断'), b = await fix(w, mei, 'missed', '加入行宽检查')
  await w.sql(`INSERT INTO use_rechecks(org_id,use_id,issue_id,closed_at,result,note,at) SELECT 'studio',$1,issue_id,closed_at,'no_impact',$2,$3 FROM issues`, [use_id, NOTE, w.clock])
  await say(zhou, use_id, 'no_impact', NOTE, { checks: [(await checks(zhou, use_id))[b]] }); const now = Object.fromEntries((await list(zhou, use_id))['corrections'].map((c: Obj) => [c['issue_id'], c['looked_at'].scope_unsure])); assert.deepEqual([now[a], now[b]], [true, undefined])
})

test('whether the corrected version could be used belongs to what was shown: approved, stopped or opened again since, the choice is no longer good', async () => {
  const { w, mei, zhou, use_id, a } = await candidate(), now = async () => ({ checks: [(await checks(zhou, use_id))[a]] }), before = await now(); assert.equal((await list(zhou, use_id))['corrections'][0].fixed, null, 'not approved yet, so not shown')
  w.advance(5); await approve(w); await refresh(say(zhou, use_id, 'cannot_tell', '想等新版一起比', before)); assert.deepEqual(await rows(w), [])
  const usable = await now(); assert.equal(usable.checks[0]!.split('.')[0], before.checks[0]!.split('.')[0], 'still the same correction'); await say(zhou, use_id, 'cannot_tell', '想等新版一起比', usable)
  assert.deepEqual((await w.sql('SELECT fix_usable FROM use_rechecks')).map((r) => r['fix_usable']), [true])
  const last = await now(); await w.sql(`UPDATE asset_versions SET status='suspended' WHERE asset_id='cut' AND revision=2`); await refresh(say(zhou, use_id, 'corrected', TIGHT, last)); await refresh(say(zhou, use_id, 'cannot_tell', '想等新版一起比', last))
  const stopped = await now(); await mei.call('record_follow_up', { issue_id: a, result: 'recurred', note: '第八集又出现了' }); await refresh(say(zhou, use_id, 'no_impact', TIGHT, stopped)); assert.equal((await rows(w)).length, 1)
})

test('the day that they named is told on that day, also after the corrected version was told, and the other way round', async () => {
  for (const first of ['fix', 'day', 'both']) {
    const { w, zhou, use_id, a } = await candidate(); await look(zhou); await say(zhou, use_id, 'cannot_tell', '等客户发原始字幕', { checks: [(await checks(zhou, use_id))[a]], look_again: '2026-12-28' })
    const told: [string, boolean, boolean][] = []
    for (let d = 1; d < 20; d++) { w.advance(DAY); if (d === { fix: 1, day: 8, both: 4 }[first]) await approve(w); for (const x of await look(zhou)) told.push([w.clock.toISOString().slice(0, 10), /定的日子/.test(x['why']), /改正版/.test(x['why'])]) }
    assert.deepEqual(told, { fix: [['2026-12-25', false, true], ['2026-12-28', true, true]], day: [['2026-12-28', true, false], ['2027-01-01', true, true]], both: [['2026-12-28', true, true]] }[first])
  }
})

test('opened again before the day: it stays on the list, says so, is told on the day, and can be answered', async () => {
  const { w, mei, zhou, use_id } = await studio(), a = await fix(w, mei, 'false_alarm', '加入分轨判断'); await look(zhou)
  await say(zhou, use_id, 'cannot_tell', '等客户发原始字幕', { checks: [(await checks(zhou, use_id))[a]], look_again: '2026-12-28' }); w.advance(DAY); await mei.call('record_follow_up', { issue_id: a, result: 'recurred', note: '第八集又出现了' })
  const u = (await undecided(zhou))!; assert.deepEqual([u['total'], u['items'][0].reopened, u['items'][0].due, u['items'][0].changed], [1, true, false, '加入分轨判断']); assert.deepEqual((await zhou.call('my_affected_uses')).to_recheck, [], 'there is no correction now'); assert.deepEqual(await groups(zhou), ['waiting'])
  const told: string[] = []; for (let d = 2; d < 15; d++) { w.advance(DAY); for (const x of await look(zhou)) told.push(`${w.clock.toISOString().slice(0, 10)} ${/重新打开/.test(x['why'])}`) } assert.deepEqual(told, ['2026-12-28 true'])
  await refresh(say(zhou, use_id, 'cannot_tell')); await say(zhou, use_id, 'no_impact', '收到字幕，没有双语片段', { checks: [(await undecided(zhou))!['items'][0].check] }); assert.deepEqual([await undecided(zhou), await waits(zhou)], [undefined, []])
  await close(w, mei, a, '先分轨再比较'); assert.deepEqual(await groups(zhou), ['act'], 'the next correction asks again')
})

test('opened and corrected again before the day: the new correction is told at once, and the day all the same unless it was answered', async () => {
  for (const answered of [false, true]) {
    const { w, mei, zhou, use_id } = await studio(), a = await fix(w, mei, 'false_alarm', '加入分轨判断'); await look(zhou); await say(zhou, use_id, 'cannot_tell', '等客户发原始字幕', { checks: [(await checks(zhou, use_id))[a]], look_again: '2026-12-28' })
    w.advance(DAY); await mei.call('record_follow_up', { issue_id: a, result: 'recurred', note: '第八集又出现了' }); await close(w, mei, a, '先分轨再比较'); const [now] = await look(zhou); assert.match(now!['why'], /又有新的改正/)
    if (answered) await say(zhou, use_id, 'no_impact', '用新办法比过了', { checks: [(await checks(zhou, use_id))[a]] })
    const told: string[] = []; for (let d = 2; d < 15; d++) { w.advance(DAY); for (const x of await look(zhou)) told.push(`${w.clock.toISOString().slice(0, 10)} ${/定的日子/.test(x['why'])}`) } assert.deepEqual(told, answered ? [] : ['2026-12-28 true'])
  }
})

test('what they put aside themselves is not said to be with somebody else, and the day is named', async () => {
  const { w, mei, zhou, use_id } = await studio(), a = await fix(w, mei, 'false_alarm', '加入分轨判断'); await say(zhou, use_id, 'cannot_tell', NOTE, { checks: [(await checks(zhou, use_id))[a]], look_again: '2026-12-28' })
  const [x] = await waits(zhou); assert.deepEqual([x!['group'], x!['why']], ['waiting', '你说过还不能判断，定在 2026-12-28 再看']); assert.match(tell(x!['why']) ?? '', /2026-12-28/); assert.match(JSON.stringify(inboxSchemas['list_waiting']!.output), /put aside by themselves/)
})

test('an older client is served where only one correction can concern the use, whatever was closed before it', async () => {
  const { w, mei, zhou } = await studio(); await fix(w, mei, 'late', '加入迟到检查'); w.advance(HOUR); const use_id = await used(zhou); w.advance(1); const a = await fix(w, mei, 'false_alarm', '加入分轨判断')
  assert.equal((await list(zhou, use_id))['corrections'].length, 1); assert.deepEqual((await say(zhou, use_id, 'no_impact')).answered, [a]); await mei.call('record_follow_up', { issue_id: a, result: 'recurred', note: '第八集又出现了' }); await close(w, mei, a, '先分轨再比较'); await refresh(say(zhou, use_id, 'no_impact'))
})

test('a later correction that was answered before the next look is no news about the one still open', async () => {
  const { w, mei, zhou, use_id } = await studio(); await fix(w, mei, 'false_alarm', '加入分轨判断'); assert.equal((await look(zhou)).length, 1)
  const b = await fix(w, mei, 'missed', '加入行宽检查'); await say(zhou, use_id, 'no_impact', TIGHT, { checks: [(await checks(zhou, use_id))[b]] }); w.advance(DAY); assert.deepEqual(await look(zhou), []); assert.deepEqual(await groups(zhou), ['act'])
  await fix(w, mei, 'late', '加入迟到检查'); assert.deepEqual((await look(zhou)).map((x) => /又有新的改正/.test(x['why'])), [true])
})

test('what they could not tell is still not known after half a year, and the corrected version is told then too', async () => {
  const { w, zhou, use_id, a } = await candidate(); await say(zhou, use_id, 'cannot_tell', NOTE, { checks: [(await checks(zhou, use_id))[a]] }); await look(zhou); w.advance(181 * DAY); const later = await at(w, 'zhou')
  assert.deepEqual([(await undecided(later))?.['total'], await groups(later), await look(later)], [1, ['waiting'], []]); await approve(w); assert.equal((await look(later)).length, 1)
  await say(later, use_id, 'cannot_tell', NOTE, { checks: [(await undecided(later))!['items'][0].check], look_again: 'never' }); w.advance(181 * DAY); const last = await at(w, 'zhou'); assert.deepEqual([await undecided(last), await waits(last)], [{ total: 1, not_again: 1, items: [] }, []])
})
