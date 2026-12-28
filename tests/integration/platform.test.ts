/** What a person tells the A2A.FUN team (V9.3): nothing goes without a yes to exactly this text, it stays theirs wherever they are, and no operation says a word of it. Made-up people and content. */
import test, { after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { stillPossible } from '#domain/act.ts'
import { asPerson, leaveHere, NO_CONNECTION, viewLeaving } from '#domain/connect.ts'
import { answerReport, changeOrgFeedback, takeBackReport, viewReports, type State } from '#domain/platform.ts'
import { allOps } from '#domain/registry.ts'
import { ownOrgs } from '#ops/identity.ts'
import { drainOutbox } from '#domain/worker.ts'
import { decideConfirmation, viewConfirmation, viewOpen } from '#core/trusted.ts'
import { loadConfig } from '#service/config.ts'
import { envFrom } from '#service/env.ts'
import { sweepExpired } from '#service/jobs.ts'
import { startTestService } from '#service/testing.ts'
import { toolbox } from '#service/tools.ts'
import { verifyExport } from '../../tools/verify-export.mjs'
import { control } from '../../scripts/service-control.ts'
import { rejects, world, type Session } from '../harness.ts'
import { traces as kept } from './assets-fixtures.ts'

type Obj = Record<string, any>
const w = await world(), DAY = 24 * 60, EXAMPLE = '用英文问“会议室钥匙用完放哪里”，查不到中文写的“会议室使用后归还钥匙”。换成中文就能查到。还没有再试。'
w.env.platformFeedback = 'on'
for (const [n, org, p] of [['askja', 'studio', []], ['birk', 'studio', []], ['kim', 'studio', ['maintainer']], ['olga', 'studio', ['owner']], ['sela', 'guild', ['owner']]] as const) await w.join(n, org, ['member', ...p])
await w.join('askja', 'guild')
const at = (n: string, org = 'studio') => w.session(n, 'codex', org)
const [askja, birk, kim, olga] = [await at('askja'), await at('birk'), await at('kim'), await at('olga')]
// Each test on a day of its own: how many somebody may send in a day has a test below.
beforeEach(async () => { w.advance(DAY + 1) })
const fresh = (n: string, org = 'studio') => at(n, org)
let n = 0
const report = (over: Obj = {}): Obj => ({ kind: 'problem', text: `第 ${++n} 份虚构反馈，讲的是第 ${n * 7} 种情况，暗号紫色河马${n}号。`, ...over })
const sent = async (who: Session, over: Obj = {}): Promise<Obj> => { const i = report(over); return { ...i, ...await who.confirmed('send_platform_feedback', i) } }
const rows = (user = 'askja') => w.sql('SELECT * FROM platform_reports WHERE user_id=$1 ORDER BY created_at, report_id', [`user_${user}`])
const count = async (): Promise<number> => (await w.sql('SELECT count(*)::int AS n FROM platform_reports'))[0].n
const traces = (text: string): Promise<string[]> => kept(w, text)
let task = 0
/** The team at work, in the time of this world. A released change was planned before. */
async function says(id: string, what: 'more_needed' | 'planned' | 'declined' | 'released', note: string | null = null): Promise<void> {
  const [r] = await w.sql('SELECT kind, (SELECT what FROM platform_report_events e WHERE e.report_id=r.report_id ORDER BY id DESC LIMIT 1) AS last FROM platform_reports r WHERE report_id=$1', [id])
  if (what === 'released' && r.last !== 'planned') await says(id, 'planned')
  const [{ n }] = await w.sql(`SELECT desk_answer(ARRAY[$1], $2, $3, $4) AS n`, [id, what, note, what === 'planned' ? `2026-W${10 + ++task}-${r.kind === 'security' ? 'S' : ''}1` : null])
  assert.equal(n, 1, what); await w.sql('UPDATE platform_report_events SET at=$2 WHERE report_id=$1 AND id=(SELECT max(id) FROM platform_report_events)', [id, w.clock])
}
const mine = async (who: Session, id: string): Promise<Obj | undefined> => (await who.call('my_platform_feedback')).reports.find((r: Obj) => r['report_id'] === id)
const own = async (user: string, id: string) => (await viewReports(w.env, `user_${user}`)).find((r) => r.id === id)

test('the case it was built for: an invented example is looked at, sent after the yes, answered, and tried again', async () => {
  const s = await fresh('askja'), i = { kind: 'problem', text: EXAMPLE, expected: '用英文也能找到这一条。' }, p = await s.call('send_platform_feedback', i)
  assert.equal(p.status, 'confirmation_required'); assert.deepEqual(p.preview, { 类型: '故障', '内容（原文）': i.text, 应该怎样: i.expected, 智能体类别: 'codex', 组织: '工作室（演示）' })
  assert.deepEqual([await count(), await traces(i.text)], [0, ['confirmations']], 'nothing is sent before the yes')
  await s.approve(p.intent_id); const done = await s.call('send_platform_feedback', {}, { intentId: p.intent_id }), id = done.report_id
  assert.deepEqual(done, { report_id: id, status: 'received', page: 'https://a2a.test/do/platform' })
  const [r] = await rows(); assert.deepEqual([r.report_id, r.user_id, r.from_org, r.kind, r.text, r.expected, r.client_kind, r.again_of, +r.created_at], [id, 'user_askja', 'studio', 'problem', i.text, i.expected, 'codex', null, +w.clock])
  assert.deepEqual(await traces(i.text), ['platform_reports'], 'and it stands nowhere else')
  const line = { report_id: id, day: r.created_at.toISOString().slice(0, 10), kind: 'problem', state: 'received', has_note: false, can_retest: false }; assert.deepEqual(await s.call('my_platform_feedback'), { reports: [line], page: done.page })
  await says(id, 'planned'); assert.equal((await rejects(s.call('retest_platform_feedback', { report_id: id, result: 'works' }), 'PRECONDITION')).message, '还没有上线的改动可以试，所以没有登记。')
  await says(id, 'released', '用英文也能找到了。'); assert.deepEqual(await s.call('my_platform_feedback'), { reports: [{ ...line, state: 'released', has_note: true, can_retest: true }], page: done.page })
  // No answer is no answer: weeks later it is still only live.
  w.advance(30 * DAY); assert.equal((await mine(await fresh('askja'), id))!['state'], 'released')
  const later = await fresh('askja'); for (let k = 0; k < 2; k++) assert.deepEqual(await later.call('retest_platform_feedback', { report_id: id, result: 'works' }), { report_id: id, state: 'works' })
  assert.deepEqual((await own('askja', id))!.lines.map((l) => [l.what, l.note]), [['planned', null], ['released', '用英文也能找到了。'], ['works', null]], 'the same answer twice is one')
  // It broke again: they may say so, which opens it for the team, and then nothing can be tried until the next change.
  assert.deepEqual(await later.call('retest_platform_feedback', { report_id: id, result: 'still_wrong' }), { report_id: id, state: 'still_wrong' }); assert.equal((await w.sql('SELECT needs FROM desk_reports WHERE report_id=$1', [id]))[0].needs, 'again')
  await says(id, 'planned'); assert.equal((await mine(later, id))!['can_retest'], false); await rejects(later.call('retest_platform_feedback', { report_id: id, result: 'still_wrong' }), 'PRECONDITION')
})

test('refusal: without a yes, after a no and after 24 hours nothing is sent, and the text is nowhere any more', async () => {
  const s = await fresh('birk'), was = await count(), [none, no, late] = [await s.call('send_platform_feedback', report({ text: '没有确认的虚构文字，讲的是灰色水獭。' })), await s.call('send_platform_feedback', report({ text: '被拒绝的虚构文字，讲的是黄色狐狸。' })), await s.call('send_platform_feedback', report({ text: '确认以后没人提交的虚构文字，讲的是绿色海豹。' }))]
  await rejects(s.call('send_platform_feedback', {}, { intentId: none.intent_id }), 'CONFIRMATION_REQUIRED')
  await decideConfirmation(w.env, 'user_birk', no.intent_id, 'deny', no.digest); assert.deepEqual(await traces('黄色狐狸'), [], 'a no erases at once'); await rejects(s.call('send_platform_feedback', {}, { intentId: no.intent_id }), 'CONFLICT')
  await s.approve(late.intent_id); w.advance(DAY - 1); await sweepExpired(w.env); assert.deepEqual([await traces('灰色水獭'), await traces('绿色海豹')], [['confirmations'], ['confirmations']], 'a day to look at it')
  w.advance(2); const back = await fresh('birk'); for (const c of [none, late]) await rejects(back.call('send_platform_feedback', {}, { intentId: c.intent_id }), 'CONFIRMATION_REQUIRED')
  await sweepExpired(w.env); assert.deepEqual([await traces('灰色水獭'), await traces('绿色海豹'), await count()], [[], [], was])
  // The page can say for seven days that it was meant for the team, and not for the organization.
  assert.deepEqual((await viewOpen(w.env, 'user_birk')).gone.map((g) => [g.org, g.action, g.why]).sort(), [['studio', 'send_platform_feedback', 'agreed'], ['studio', 'send_platform_feedback', 'late']])
})

test('changed preview: another text needs a new yes, and the old one does not count for it', async () => {
  const s = await fresh('askja'), was = await count(), a = report(), first = await s.call('send_platform_feedback', a); await s.approve(first.intent_id)
  // The same once more is the same confirmation; another kind, expectation or word is another, and ends the first although it was agreed to.
  assert.equal((await s.call('send_platform_feedback', a)).intent_id, first.intent_id); const next = await s.call('send_platform_feedback', { ...a, kind: 'idea' }); assert.notEqual(next.intent_id, first.intent_id)
  await rejects(s.call('send_platform_feedback', {}, { intentId: first.intent_id }), 'CONFLICT'); await rejects(s.call('send_platform_feedback', {}, { intentId: next.intent_id }), 'CONFIRMATION_REQUIRED')
  const third = await s.call('send_platform_feedback', { ...a, kind: 'idea', expected: '应该一次就能做完。' }); assert.notEqual(third.intent_id, next.intent_id); assert.deepEqual(await traces(a['text']), ['confirmations'])
  await rejects(decideConfirmation(w.env, 'user_askja', third.intent_id, 'approve', next.digest), 'CONFLICT'); await rejects(s.call('send_platform_feedback', {}, { intentId: third.intent_id }), 'CONFIRMATION_REQUIRED')
  // A yes to one expectation is none to another, and none to one that goes on from an earlier report.
  const prior = await sent(s), one = { ...a, text: `${a['text']}再说一次。`, expected: '应该是蓝色的。' }; let held = await s.call('send_platform_feedback', one); await s.approve(held.intent_id); assert.equal((await s.call('send_platform_feedback', one)).intent_id, held.intent_id)
  for (const over of [{ expected: '应该是红色的。' }, { again_of: prior['report_id'] }]) { const q = await s.call('send_platform_feedback', { ...one, ...over }); assert.notEqual(q.intent_id, held.intent_id); await rejects(s.call('send_platform_feedback', {}, { intentId: held.intent_id }), 'CONFLICT'); await rejects(s.call('send_platform_feedback', {}, { intentId: q.intent_id }), 'CONFIRMATION_REQUIRED'); await s.approve(q.intent_id); held = q }
  await s.call('withdraw_platform_feedback', { report_id: prior['report_id'] }); await w.sql('DELETE FROM platform_reports WHERE report_id=$1', [prior['report_id']])
  const other = await s.call('send_platform_feedback', report({ replaces_intent_id: third.intent_id })); assert.notEqual((await decideConfirmation(w.env, 'user_askja', third.intent_id, 'approve', third.digest)).status, 'confirmed'); await rejects(s.call('send_platform_feedback', {}, { intentId: third.intent_id }), 'CONFLICT'); assert.equal(await count(), was)
  // What was sent stays, and the agent reads how to take that back, not how to take back a question.
  await s.approve(other.intent_id); await s.call('send_platform_feedback', {}, { intentId: other.intent_id }); const more = await s.call('send_platform_feedback', report({ replaces_intent_id: other.intent_id })); assert.equal(await count(), was + 1)
  assert.match(more.notice, /反馈已经发给 A2A\.FUN 团队。要收回它，请用 withdraw_platform_feedback。/); assert.doesNotMatch(more.notice, /withdraw_question|留给组织/)
  assert.equal((await rejects(s.call('cancel_share', { intent_id: other.intent_id }), 'CONFLICT')).message, '反馈已经发给 A2A.FUN 团队。要收回它，请用 withdraw_platform_feedback。')
  assert.equal((await s.call('cancel_share', { intent_id: more.intent_id })).status, 'cancelled'); await rejects(s.call('send_platform_feedback', {}, { intentId: more.intent_id }), 'CONFLICT')
})

test('what still waits is named to the agent by how it begins, only while it waits', async () => {
  const s = await fresh('birk'), i = report({ text: '还在等的虚构反馈，讲的是蓝色企鹅。' }), p = await s.call('send_platform_feedback', i), line = async () => (await s.call('list_submissions')).previews.find((x: Obj) => x['intent_id'] === p.intent_id)
  assert.deepEqual([(await line()).state, (await line()).title], ['waiting', i['text']]); await s.approve(p.intent_id); await s.call('send_platform_feedback', {}, { intentId: p.intent_id })
  const after = await line(); assert.equal(after?.state, 'done'); assert.doesNotMatch(JSON.stringify(after), /企鹅/)
})

test('switched organization: what was prepared in one is not handed in from another, and no answer anywhere holds a word of it', async () => {
  const here = await fresh('askja'), there = await w.session('askja', 'codex', 'guild', here), i = report({ text: '要在两个组织里找的虚构文字，讲的是橙色鲸鱼。', expected: '应该看到白色长颈鹿。' }), p = await here.call('send_platform_feedback', i)
  await here.approve(p.intent_id); const e = await rejects(there.call('send_platform_feedback', {}, { intentId: p.intent_id }), 'NOT_FOUND'); assert.doesNotMatch(JSON.stringify([e.message, e.details]), /鲸鱼|长颈鹿|studio|工作室/); assert.equal((await w.sql('SELECT count(*)::int AS n FROM platform_reports WHERE text=$1', [i['text']]))[0].n, 0)
  const { report_id: id } = await here.call('send_platform_feedback', {}, { intentId: p.intent_id }); await says(id, 'more_needed', '请给团队看一个有红色骆驼的例子。')
  // In either organization, with either kind of connection, with none chosen, and from every operation that reads without being told what.
  const ways = [here, there, await w.connect('askja', 'other', { singleOrg: 'studio' }), await w.connect('askja', 'other', { singleOrg: 'guild' }), await w.connect('askja', 'claude_code')]
  let asked = 0
  for (const who of ways) {
    assert.equal((await mine(who, id))!['has_note'], true)
    for (const o of allOps.filter((o) => !o.write)) { const got = await who.call(o.name).then((r) => { asked++; return r }, (e: Obj) => [e['message'], e['details']]); assert.doesNotMatch(JSON.stringify(got) ?? '', /鲸鱼|长颈鹿|骆驼/, o.name) }
    const saw = [await who.call('retest_platform_feedback', { report_id: id, result: 'works' }).catch((e: Obj) => [e['message'], e['details']])]; assert.doesNotMatch(JSON.stringify(saw), /鲸鱼|长颈鹿|骆驼/)
  }
  assert.ok(asked > 60, `${asked}`)
  const back = await there.call('withdraw_platform_feedback', { report_id: id }); assert.deepEqual(back, { report_id: id, status: 'withdrawn' })
  for (const word of ['橙色鲸鱼', '白色长颈鹿', '红色骆驼']) assert.deepEqual(await traces(word), [], word)
})

test('repeated submission: two presses, the repeat of the agent and the same words again are one report', async () => {
  const s = await fresh('birk'), i = report(), p = await s.call('send_platform_feedback', i), was = await count(), press = () => decideConfirmation(w.env, 'user_birk', p.intent_id, 'approve', p.digest)
  assert.ok((await Promise.allSettled([press(), press()])).some((r) => r.status === 'fulfilled')); const go = () => s.call('send_platform_feedback', {}, { intentId: p.intent_id, idempotencyKey: 'the-same-key' })
  const both = (await Promise.allSettled([go(), go()])).flatMap((r) => (r.status === 'fulfilled' ? [r.value.report_id] : [])); assert.ok(both.length); assert.equal((await go()).report_id, both[0]); assert.equal(await count(), was + 1)
  for (const text of [i['text'], ` ${i['text']} `, i['text'].replace('暗号', '暗\u200d号')]) assert.equal((await rejects(s.call('send_platform_feedback', { ...i, kind: 'idea', text }), 'CONFLICT')).message, '这份反馈已经发过了。要补充，请写出新的内容。', text)
  // Agreed to twice before either was sent, through two connections that know nothing of each other.
  const j = report(), [a, b] = [await fresh('birk'), await fresh('birk')], one = await a.call('send_platform_feedback', j); await a.approve(one.intent_id); const two = await b.call('send_platform_feedback', j); assert.notEqual(one.intent_id, two.intent_id); await b.approve(two.intent_id)
  const ends = await Promise.allSettled([a.call('send_platform_feedback', {}, { intentId: one.intent_id }), b.call('send_platform_feedback', {}, { intentId: two.intent_id })]); assert.deepEqual(ends.map((r) => r.status).sort(), ['fulfilled', 'rejected'])
  assert.equal(await count(), was + 2); await birkTakesBack(j['text']); assert.equal((await sent(await fresh('birk'), j))['status'], 'received', 'taken back, it may be told again')
})
const birkTakesBack = async (text: string) => { const r = (await rows('birk')).find((x) => x.text === text); await birk.call('withdraw_platform_feedback', { report_id: r.report_id }).catch(async () => (await fresh('birk')).call('withdraw_platform_feedback', { report_id: r.report_id })) }

test('five in 24 hours, from all organizations together, also when they are taken back or handed in at the same moment', async () => {
  const [s, there] = [await fresh('askja'), await fresh('askja', 'guild')], ids = []; for (let k = 0; k < 4; k++) ids.push((await sent(k % 2 ? there : s))['report_id'])
  const last = []; for (let k = 0; k < 3; k++) { const c = await fresh('askja'), p = await c.call('send_platform_feedback', report()); await c.approve(p.intent_id); last.push([c, p.intent_id] as const) }
  const ends = await Promise.allSettled(last.map(([c, intentId]) => c.call('send_platform_feedback', {}, { intentId }))); assert.equal(ends.filter((e) => e.status === 'fulfilled').length, 1)
  const full = await rejects(s.call('send_platform_feedback', report()), 'QUOTA'); assert.equal(full.message, '每人一天最多发送 5 份反馈。')
  await s.call('withdraw_platform_feedback', { report_id: ids[0] }); await rejects(s.call('send_platform_feedback', report()), 'QUOTA'); assert.ok(await (await fresh('birk')).call('send_platform_feedback', report()), 'somebody else has room')
  w.advance(DAY); assert.ok((await sent(await fresh('askja')))['report_id'])
})

test('withdrawal: every word goes at once from tables, answers and what the team sees, and once more says the same', async () => {
  const s = await fresh('askja'), i = await sent(s, { text: '要撤回的虚构反馈，讲的是银色蜥蜴。', expected: '应该有金色蚂蚁。' }), id = i['report_id']; await says(id, 'declined', '团队写的：青铜猫头鹰。')
  assert.match(JSON.stringify(await w.sql('SELECT * FROM desk_reports WHERE report_id=$1', [id])), /银色蜥蜴.*金色蚂蚁|金色蚂蚁.*银色蜥蜴/)
  for (let k = 0; k < 2; k++) assert.deepEqual(await s.call('withdraw_platform_feedback', { report_id: id }), { report_id: id, status: 'withdrawn' })
  for (const word of ['银色蜥蜴', '金色蚂蚁', '青铜猫头鹰']) { assert.deepEqual(await traces(word), [], word); assert.doesNotMatch(JSON.stringify(await w.sql('SELECT * FROM desk_reports')), new RegExp(word)) }
  const line = (await mine(s, id))!; assert.deepEqual([line['state'], line['has_note'], line['can_retest']], ['withdrawn', false, false]); const seen = (await own('askja', id))!; assert.deepEqual([seen.text, seen.expected, seen.withdrawn, seen.canTry, seen.lines.map((l) => l.note)], [null, null, true, false, [null]])
  await rejects(s.call('retest_platform_feedback', { report_id: id, result: 'works' }), 'PRECONDITION'); await rejects(s.call('send_platform_feedback', report({ again_of: id })), 'NOT_FOUND')
})

test('withdrawal: the same words agreed to with another agent end with it, so that no later call sends them again', async () => {
  const s = await fresh('askja'), other = await w.session('askja', 'claude_code', 'guild'), i = report({ text: '两个智能体都写了的虚构反馈，讲的是铂色刺猬。' }), twins: [Session, string][] = []
  for (const x of [s, other]) { const p = await x.call('send_platform_feedback', i); await x.approve(p.intent_id); twins.push([x, p.intent_id]) }
  const apart = await s.call('send_platform_feedback', report({ text: '另一件事，讲的是锡色蜗牛。' }))
  const { report_id: id } = await s.call('send_platform_feedback', {}, { intentId: twins[0]![1] }), again = () => other.call('send_platform_feedback', {}, { intentId: twins[1]![1] })
  assert.equal((await rejects(again(), 'CONFLICT')).message, '这份反馈已经发过了。要补充，请写出新的内容。'); assert.deepEqual((await traces('铂色刺猬')).sort(), ['confirmations', 'platform_reports'])
  const was = await count(); await takeBackReport(w.env, 'user_askja', id); assert.deepEqual(await traces('铂色刺猬'), []); await rejects(again(), 'CONFLICT'); assert.deepEqual([await count(), await traces('铂色刺猬')], [was, []])
  assert.deepEqual(await traces('锡色蜗牛'), ['confirmations'], 'other words go on waiting'); await decideConfirmation(w.env, 'user_askja', apart.intent_id, 'deny', apart.digest)
})
test('withdrawal: a later text that took the place of the same words forgets them, and what was agreed to of it still counts', async () => {
  const other = { text: '改写以后的虚构反馈，讲的是山上的风车。' }
  for (const [n, twoAgents] of [true, false].entries()) {
    if (n) w.advance(DAY + 1)
    const word = `第${n}只铬色犀牛`, a = await fresh('birk'), b = twoAgents ? await w.session('birk', 'claude_code', 'studio') : a, x = report({ text: `要撤回的虚构反馈，讲的是${word}。` }), first = await b.call('send_platform_feedback', x); await b.approve(first.intent_id)
    let id: string, y: Obj
    if (twoAgents) { const p = await a.call('send_platform_feedback', x); await a.approve(p.intent_id); id = (await a.call('send_platform_feedback', {}, { intentId: p.intent_id })).report_id; y = await b.call('send_platform_feedback', report({ ...other, replaces_intent_id: first.intent_id })) }
    else { y = await b.call('send_platform_feedback', report({ ...other, replaces_intent_id: first.intent_id })); id = (await a.confirmed('send_platform_feedback', x)).report_id }
    assert.equal(((await viewConfirmation(w.env, 'user_birk', y['intent_id']))!.preview as Obj)['replaces']?.[0]?.['title'], x['text']); await b.approve(y['intent_id'])
    await takeBackReport(w.env, 'user_birk', id); assert.deepEqual(await traces(word), []); assert.deepEqual(((await viewConfirmation(w.env, 'user_birk', y['intent_id']))!.preview as Obj)['replaces'], [{ title: null, agreed: true }])
    const sentOn = await b.call('send_platform_feedback', {}, { intentId: y['intent_id'] }); assert.equal(sentOn.status, 'received'); await takeBackReport(w.env, 'user_birk', sentOn.report_id)
  }
})
test('withdrawal while a later text takes the place of the same words: it does not keep them', async () => {
  for (let k = 0; k < 8; k++) {
    if (k % 2 === 0) w.advance(DAY + 1)
    const a = await fresh('birk'), b = await w.session('birk', 'claude_code', 'studio'), x = report({ text: `同时撤回的虚构反馈第 ${k} 次，讲的是钴色犀牛。` }), first = await b.call('send_platform_feedback', x); await b.approve(first.intent_id); const { report_id: id } = await a.confirmed('send_platform_feedback', x)
    const [y, back] = await Promise.allSettled([b.call('send_platform_feedback', report({ replaces_intent_id: first.intent_id })), new Promise((r) => setTimeout(r, k)).then(() => takeBackReport(w.env, 'user_birk', id))]); assert.deepEqual([y.status, back.status], ['fulfilled', 'fulfilled']); assert.deepEqual(await traces('钴色犀牛'), [], String(k))
  }
})
test('withdrawal while the same words are handed in with another agent: whichever is first, no word is left and nothing is sent', async () => {
  for (let k = 0; k < 5; k++) {
    if (k === 4) w.advance(DAY + 1)
    const s = await fresh('birk'), other = await w.session('birk', 'claude_code', 'studio'), i = report({ text: `同时进行的虚构反馈第 ${k} 次，讲的是镍色蜥蜴。` }), p = await other.call('send_platform_feedback', i); await other.approve(p.intent_id); const { report_id: id } = await s.confirmed('send_platform_feedback', i), was = await count()
    const [back, late] = await Promise.allSettled([takeBackReport(w.env, 'user_birk', id), other.call('send_platform_feedback', {}, { intentId: p.intent_id })]); assert.deepEqual([back.status, late.status, (late as PromiseRejectedResult).reason.code], ['fulfilled', 'rejected', 'CONFLICT'])
    assert.deepEqual([await traces('镍色蜥蜴'), await count()], [[], was])
  }
})

test('another example was asked for and sent: that is said until it is answered, also over two steps, and no longer once it is taken back', async () => {
  const s = await fresh('askja'), { report_id: id } = await sent(s), state = async () => (await mine(s, id))!['state']; await says(id, 'more_needed', '在哪一页？'); assert.equal(await state(), 'more_needed'); w.advance(1)
  const { report_id: next } = await sent(s, { again_of: id }); assert.equal(await state(), 'example_sent'); await says(next, 'more_needed'); assert.deepEqual([await state(), (await mine(s, next))!['state']], ['example_sent', 'more_needed'], 'the newest one waits for them'); w.advance(1)
  const { report_id: last } = await sent(s, { again_of: next }); await s.call('withdraw_platform_feedback', { report_id: next }); assert.equal(await state(), 'example_sent'); await says(last, 'released'); await s.call('retest_platform_feedback', { report_id: last, result: 'works' }); assert.equal(await state(), 'example_sent')
  await s.call('withdraw_platform_feedback', { report_id: last }); assert.equal(await state(), 'more_needed'); w.advance(1); await sent(s, { again_of: id }); w.advance(1); await says(id, 'declined'); await says(id, 'more_needed'); assert.equal(await state(), 'more_needed', 'asked once more')
})

test('an answer of the team and a withdrawal at the same moment: whichever is first, no word is left', async () => {
  const s = await fresh('birk')
  for (let k = 0; k < 5; k++) {
    const { report_id: id } = await sent(s), [back] = await Promise.allSettled([s.call('withdraw_platform_feedback', { report_id: id }), w.sql(`SELECT desk_answer(ARRAY[$1], 'more_needed', '同时写下的铜色河狸')`, [id])]); assert.equal(back.status, 'fulfilled')
    assert.deepEqual(await traces('铜色河狸'), [])
  }
})

test('the team takes a change back at the moment somebody says that it works: what they say about a change that is not live is not written', async () => {
  const s = await fresh('birk'), { report_id: id } = await sent(s); await says(id, 'released'); const [{ task: t }] = await w.sql('SELECT task FROM desk_reports WHERE report_id=$1', [id]), team = await w.admin.connect()
  try {
    await team.query('BEGIN'); await team.query(`SELECT desk_answer(ARRAY[$1], 'planned', NULL, $2)`, [id, t]); const answer = rejects(s.call('retest_platform_feedback', { report_id: id, result: 'works' }), 'PRECONDITION')
    for (let k = 0; k < 200 && !(await team.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'`)).rowCount; k++) await new Promise((r) => setTimeout(r, 10))
    await team.query('COMMIT'); await answer
  } finally { team.release() }
  assert.equal((await mine(s, id))!['state'], 'planned')
})

test('after leaving, after removal, with every switch off and during a stop: they still see, answer and take back what is theirs', async (t) => {
  const v = await world(); v.env.platformFeedback = 'on'; await v.join('ola', 'studio'); await v.join('ola', 'guild'); const s = await v.session('ola', 'codex', 'studio'), there = await v.session('ola', 'codex', 'guild'), ids: string[] = []
  for (let k = 0; k < 4; k++) { const c = await (k === 3 ? there : s).call('send_platform_feedback', { kind: 'idea', text: `虚构的愿望 ${k}：希望有紫铜色刺猬${k}` }); await v.approve('user_ola', c.intent_id); ids.push((await (k === 3 ? there : s).call('send_platform_feedback', {}, { intentId: c.intent_id })).report_id) }
  await v.sql(`SELECT desk_answer($1, 'planned', NULL, '2026-W52-1')`, [ids]); await v.sql(`SELECT desk_answer($1, 'released', '团队的话：锡色刺猬')`, [ids])
  const all = async (who: Session) => (await who.call('my_platform_feedback')).reports.map((r: Obj) => r['report_id']).sort()
  const page = (await viewLeaving(v.env, 'user_ola', 'studio'))!; await leaveHere(v.env, 'user_ola', 'studio', page.digest); const free = await v.connect('ola', 'other')
  assert.deepEqual(await all(free), [...ids].sort()); assert.deepEqual((await v.sql('SELECT text FROM platform_reports WHERE report_id=ANY($1)', [ids])).filter((r) => r.text === null), [], 'leaving takes nothing of it away')
  assert.equal((await free.call('retest_platform_feedback', { report_id: ids[0], result: 'still_wrong' })).state, 'still_wrong'); await free.call('withdraw_platform_feedback', { report_id: ids[0] })
  await v.sql(`UPDATE memberships SET status='removed' WHERE user_id='user_ola' AND org_id='guild'`); assert.deepEqual(await all(free), [...ids].sort()); await free.call('withdraw_platform_feedback', { report_id: ids[3] })
  // Everything that can be switched off, and then the stop of the whole service.
  delete v.env.platformFeedback; v.env.orgLearning = 'off'; await v.sql('UPDATE orgs SET platform_feedback=false, writes_paused=true, access_paused=true'); await control(v.url, 'stop-writes'); t.after(() => control(v.url, 'resume-writes').catch(() => {}))
  assert.equal((await free.call('retest_platform_feedback', { report_id: ids[1], result: 'works' })).state, 'works'); await answerReport(v.env, 'user_ola', ids[2]!, 'works'); await free.call('withdraw_platform_feedback', { report_id: ids[1] }); await takeBackReport(v.env, 'user_ola', ids[2]!); await takeBackReport(v.env, 'user_ola', ids[2]!)
  assert.deepEqual((await viewReports(v.env, 'user_ola')).map((r) => [r.withdrawn, r.text, r.lines.some((l) => l.note !== null)]), ids.map(() => [true, null, false])); assert.deepEqual([await kept(v, '紫铜色刺猬'), await kept(v, '锡色刺猬')], [[], []])
})

test('either one forbids: the operator or the owner between the preview and the yes, and before', async () => {
  const s = await fresh('askja'), was = await count(), i = report(), p = await s.call('send_platform_feedback', i), closed = { org: '这个组织的所有者不允许从这里向 A2A.FUN 团队反馈，这次没有发送。', all: '向 A2A.FUN 团队反馈的功能目前关闭，这次没有发送。' }
  const refused = async (why: 'org' | 'all') => {
    const reason = why === 'org' ? 'org_platform_feedback_off' : 'platform_feedback_off'
    for (const call of [() => stillPossible(w.env, 'user_askja', 'studio', 'send_platform_feedback', p.intent_id), () => s.call('send_platform_feedback', report())]) { const e = await rejects(call(), 'UNAVAILABLE'); assert.deepEqual([e.message, e.retryable, e.details], [closed[why], false, { reason }]) }
  }
  await stillPossible(w.env, 'user_askja', 'studio', 'send_platform_feedback', p.intent_id)
  await changeOrgFeedback(w.env, 'user_olga', 'studio', false); await refused('org'); assert.ok(await (await fresh('askja', 'guild')).call('send_platform_feedback', report()), 'another organization decides for itself')
  await s.approve(p.intent_id); const go = () => s.call('send_platform_feedback', {}, { intentId: p.intent_id }); assert.equal((await rejects(go(), 'UNAVAILABLE')).message, closed.org)
  await changeOrgFeedback(w.env, 'user_olga', 'studio', true); w.env.platformFeedback = 'off'
  try {
    assert.equal((await rejects(go(), 'UNAVAILABLE')).message, closed.all); assert.equal((await rejects(s.call('send_platform_feedback', report()), 'UNAVAILABLE')).message, closed.all)
    delete w.env.platformFeedback; await rejects(go(), 'UNAVAILABLE')                        // only "on" is on
    // From settings that say nothing about it, the whole way to what the operations get.
    const empty = envFrom(loadConfig({ DATABASE_URL: 'x', DEV_LOGIN: '1' }), w.env.db); assert.notEqual(empty.platformFeedback, 'on'); Object.assign(w.env, { platformFeedback: empty.platformFeedback }); await rejects(go(), 'UNAVAILABLE'); assert.equal(await count(), was)
  } finally { w.env.platformFeedback = 'on' }
  assert.equal((await go()).status, 'received', 'the yes is still there, and nothing was sent behind it')
})

test('the switch of an organization is for its owners alone, is noted without a word more, and is unset until one decides', async () => {
  const of = async (user: string) => (await asPerson(w.env, user, NO_CONNECTION, ownOrgs)).find((o) => o.id === 'guild')?.feedback, [before] = await w.sql(`SELECT platform_feedback AS f FROM orgs WHERE id='guild'`); assert.deepEqual([before.f, await of('user_sela')], [null, null])
  for (const user of ['user_askja', 'user_olga']) { const e = await changeOrgFeedback(w.env, user, 'guild', false).then(() => assert.fail('changed'), (e) => e); assert.ok(['FORBIDDEN', 'NOT_FOUND'].includes(e.code), e.code) }
  assert.equal(await of('user_sela'), null); const lines = () => w.sql(`SELECT actor, object_ref, detail FROM audit_log WHERE org_id='guild' AND action='org.platform_feedback' ORDER BY at, id`)
  await changeOrgFeedback(w.env, 'user_sela', 'guild', false); await changeOrgFeedback(w.env, 'user_sela', 'guild', false); assert.equal(await of('user_sela'), false); await changeOrgFeedback(w.env, 'user_sela', 'guild', true); assert.equal(await of('user_sela'), true)
  assert.deepEqual((await lines()).map((l) => [l.actor, l.object_ref, l.detail]), [['user_sela', 'org:guild', { on: false }], ['user_sela', 'org:guild', { on: true }]])
  assert.ok(allOps.every((o) => !JSON.stringify(o.input).includes('platform_feedback')), 'no operation sets it')
})

test('own receipts only: a colleague, a maintainer and an owner find nothing of it, not even that there is one', async () => {
  const s = await fresh('askja'), i = await sent(s, { text: '谁都不该看到的虚构反馈，讲的是翠绿色犀牛。' }), id = i['report_id']; await says(id, 'released', '写给本人的话：天蓝色骡子'); const nothing = /犀牛|骡子|report_[0-9a-f]{24}/
  for (const who of [await fresh('birk'), await fresh('kim'), await fresh('olga'), await fresh('sela', 'guild')]) {
    assert.equal(await mine(who, id), undefined); const { page, reports } = await who.call('my_platform_feedback'); assert.ok(page && Array.isArray(reports)); assert.ok(!JSON.stringify(reports).includes(id))
    for (const [op, input] of [['retest_platform_feedback', { report_id: id, result: 'works' }], ['withdraw_platform_feedback', { report_id: id }], ['send_platform_feedback', report({ again_of: id })]] as const) {
      const [e, none] = [await rejects(who.call(op, input), 'NOT_FOUND'), await rejects(who.call(op, { ...input, ...('again_of' in input ? { again_of: 'report_none' } : { report_id: 'report_none' }) }), 'NOT_FOUND')]; assert.deepEqual([e.message, e.details], [none.message, none.details], 'the same as for one that does not exist')
    }
    assert.equal((await own(who.user.slice(5), id)), undefined); await rejects(answerReport(w.env, who.user, id, 'works'), 'NOT_FOUND'); await rejects(takeBackReport(w.env, who.user, id), 'NOT_FOUND')
    for (const o of allOps.filter((o) => !o.write && o.name !== 'my_platform_feedback')) assert.doesNotMatch(JSON.stringify(await who.call(o.name).catch((e: Obj) => [e['message'], e['details']])) ?? '', nothing, o.name)
  }
  assert.ok((await own('askja', id))!.text); assert.equal((await own('askja', id))!.state, 'released')
  const o = await fresh('olga'), { export_id } = await o.confirmed('request_export', { scope: 'all' }); await drainOutbox(w.env); assert.equal((await o.call('export_status', { export_id })).status, 'ready')
  const zip = [...w.objects.map.values()].at(-1)!, all = Buffer.from(zip); verifyExport(zip, 'studio'); assert.ok(all.includes('subtitle-check'), 'it can be read as it is'); for (const word of ['翠绿色犀牛', '天蓝色骡子', id, 'platform_report']) assert.ok(!all.includes(word), word)
  // What stands in the log of the organization is that somebody sent something: no number and no word.
  assert.deepEqual((await w.sql(`SELECT DISTINCT object_ref, detail FROM audit_log WHERE action='platform.sent'`)).map((l) => [l.object_ref, l.detail]), [[null, {}]])
  assert.deepEqual((await w.sql(`SELECT count(*)::int AS n FROM audit_log WHERE audit_log::text LIKE '%'||$1||'%' OR audit_log::text ~ '犀牛|骡子|河马'`, [id]))[0].n, 0); assert.ok(!w.logs.some((l) => nothing.test(l) || /河马/.test(l)))
})

test('security: a repeat of such a report, and a repeat of that, are such reports whatever they are called', async () => {
  const s = await fresh('askja'), first = await sent(s, { kind: 'security' }), kind = async (id: string) => (await w.sql('SELECT kind, again_of FROM platform_reports WHERE report_id=$1', [id]))[0]
  const i = report({ kind: 'idea', again_of: first['report_id'] }), p = await s.call('send_platform_feedback', i); assert.deepEqual([p.preview['类型'], p.preview['接着']], ['安全问题', w.clock.toISOString().slice(0, 10)], 'the page says so before the yes')
  await s.approve(p.intent_id); const second = (await s.call('send_platform_feedback', {}, { intentId: p.intent_id })).report_id; assert.deepEqual(await kind(second), { kind: 'security', again_of: first['report_id'] })
  const third = await sent(s, { again_of: second }); assert.equal((await kind(third['report_id'])).kind, 'security'); assert.equal((await mine(s, third['report_id']))!['kind'], 'security')
  const plain = await sent(s), next = await sent(s, { kind: 'security', again_of: plain['report_id'] }); assert.equal((await kind(next['report_id'])).kind, 'security', 'and an ordinary one may turn into one')
  // The earlier one is taken back between the preview and the yes: then nothing says any more what it goes with.
  w.advance(DAY + 1); const t = await fresh('askja'), q = await t.call('send_platform_feedback', report({ again_of: second })); await t.approve(q.intent_id); await t.call('withdraw_platform_feedback', { report_id: second }); await rejects(t.call('send_platform_feedback', {}, { intentId: q.intent_id }), 'NOT_FOUND')
})

test('private information: keys, paths, chats and marks of another organization are refused in both texts, and what may name somebody is only said', async () => {
  const s = await fresh('birk'), was = await count(), secret = ['sk', 'live', 'Zq8Rk2Lm9Xw4Tv7Bn3Hc6Jd'].join('_')
  for (const bad of [`试的时候用了 ${secret} 这个密钥`, '文件在 /home/birk/secret/plan.md 里面', 'User: 帮我查一下\nAssistant: 好的，查到了\nUser: 谢谢', '在 org:hidden-guild 里也一样', '另一个组织的 hidden/skill@3 也找不到'])
    for (const over of [{ text: `虚构的情况\n${bad}` }, { expected: bad }]) { const e = await rejects(s.call('send_platform_feedback', report(over)), 'SENSITIVE_CONTENT'); assert.ok(!JSON.stringify([e.message, e.details]).includes(bad.slice(3, 12)), 'the refusal quotes nothing') }
  assert.equal(await count(), was); assert.deepEqual(await traces(secret), [])
  for (const empty of ['TODO', '待补', 'n/a']) assert.equal((await rejects(s.call('send_platform_feedback', report({ text: empty })), 'INVALID')).message, '请写出发生了什么，或者你希望怎样。', empty)
  const WARNING = '文字里有你或你组织的名字，或内部编号。', told = async (over: Obj) => (await s.call('send_platform_feedback', report(over))).preview['提醒']
  for (const named of ['工作室（演示）里都这样', 'BIRK 试过了', '请写信给 birk@demo.invalid', 'birk看不到它', '看 subtitle-check@2 就知道', '编号是 use_0123456789abcdef01234567']) { assert.equal(await told({ text: `虚构的情况，${named}。${++n}` }), WARNING, named); assert.equal(await told({ expected: named }), WARNING, named) }
  for (const fine of [EXAMPLE, 'The birkenstock example, made up', 'Zubirk is another word', '价格是 3 个 @ 5 元', '有人写 someone@example 也一样']) assert.equal(await told({ text: `${fine} ${++n}` }), undefined, fine)
})

test('the page of the person has the whole text, and only answers about their own', async () => {
  const s = await fresh('kim'), a = await sent(s, { expected: '应该更快。' }); w.advance(1); const b = await sent(s, { kind: 'idea' }); await says(a['report_id'], 'more_needed', '请再给一个例子。')
  const all = await viewReports(w.env, 'user_kim'); assert.deepEqual(all.map((r) => [r.id, r.kind, r.text, r.expected, r.state, r.withdrawn, r.canTry, r.lines.map((l) => [l.what, l.note])]),
    [[b['report_id'], 'idea', b['text'], null, 'received', false, false, []], [a['report_id'], 'problem', a['text'], '应该更快。', 'more_needed', false, false, [['more_needed', '请再给一个例子。']]]])
  await rejects(answerReport(w.env, 'user_kim', a['report_id'], 'works'), 'PRECONDITION'); await says(a['report_id'], 'released'); await answerReport(w.env, 'user_kim', a['report_id'], 'still_wrong'); const states: State[] = (await viewReports(w.env, 'user_kim')).map((r) => r.state); assert.deepEqual(states, ['received', 'still_wrong'])
})

test('more than fifty: the agent gets the newest and hears that there are more', async () => {
  await w.sql(`INSERT INTO platform_reports(report_id,user_id,from_org,kind,text,client_kind,created_at) SELECT 'report_many_'||lpad(i::text,3,'0'),'user_mei','studio','idea','虚构 '||i,'codex',$1::timestamptz-i*interval '1 day' FROM generate_series(1,51) i`, [w.clock])
  const s = await fresh('mei'), got = await s.call('my_platform_feedback'); assert.deepEqual([got.reports.length, got.reports[0].report_id, got.more], [50, 'report_many_001', true]); await s.call('withdraw_platform_feedback', { report_id: 'report_many_051' }); assert.equal((await viewReports(w.env, 'user_mei')).length, 51)
})

test('over HTTP and MCP the sending is an ordinary confirmation, and the switch for questions has no say in it', async () => {
  const was = w.env.orgLearning
  for (const learning of ['on', 'off'] as const) {
    w.env.orgLearning = learning; const s = await startTestService(w)
    try {
      const c = await s.authorize({ user: 'zhou', clientName: 'Codex', singleOrg: 'studio' }), i = report(), key = (k: string) => ({ 'idempotency-key': `${learning}-${k}` }), p = await s.http(c.accessToken, 'send_platform_feedback', { input: i }, key('a'))
      assert.equal(p.status, 200, JSON.stringify(p.body)); assert.equal(p.body['data'].status, 'confirmation_required'); await w.approve('user_zhou', p.body['data'].intent_id)
      const r = await s.http(c.accessToken, 'send_platform_feedback', { input: {}, intent_id: p.body['data'].intent_id }, key('b')); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body['data'].status, 'received'); w.advance(DAY + 1)
    } finally { await s.close() }
  }
  if (was) w.env.orgLearning = was; else delete w.env.orgLearning
})

test('find_tools leads to the sending only while it is on, and to one\'s own always', () => {
  const box = toolbox(allOps, 'https://a2a.test'), says = (learning: boolean, on: boolean) => box.list('short', false, learning, true, on).find((t) => t.name === 'find_tools')!.description!
  assert.match(says(true, true), /something to tell the A2A\.FUN team, /); assert.match(says(false, true), /something to tell the A2A\.FUN team, /); assert.doesNotMatch(says(false, true), /a question to leave/); assert.doesNotMatch(says(true, false), /A2A\.FUN team/); assert.match(says(true, false), /a question to leave/)
  for (const query of ['tell the A2A team that search does not work', 'send_platform_feedback', '', '向 A2A.FUN 团队反馈']) {
    const names = (on: boolean) => { const f = box.find(query ? { query } : {}, true, true, on) as Obj; return [...f['matches'], ...(f['others'] ?? [])].map((x: Obj) => x['name']) }
    assert.ok(names(true).includes('send_platform_feedback'), query); assert.ok(!JSON.stringify(box.find(query ? { query } : {}, true, true, false)).includes('"send_platform_feedback"'), query); if (query !== 'send_platform_feedback') for (const n of ['my_platform_feedback', 'retest_platform_feedback', 'withdraw_platform_feedback']) assert.ok(names(false).includes(n), `${query} ${n}`)
  }
  assert.deepEqual(box.list('full', false, true, true, false).map((t) => t.name), box.full.map((t) => t.name), 'clients keep their list')
})

test('over MCP an agent hears of the sending only while the service has it switched on', async () => {
  const s = await startTestService(w), c = await s.authorize({ user: 'askja', clientName: 'Codex', singleOrg: 'studio' })
  const rpc = async (method: string, params: object) => ((await (await fetch(`${s.origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${c.accessToken}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()) as Obj)['result']
  const told = async () => [(await rpc('tools/list', {})).tools.find((t: Obj) => t['name'] === 'find_tools').description.includes('something to tell the A2A.FUN team'), JSON.stringify((await rpc('tools/call', { name: 'find_tools', arguments: { query: 'tell the A2A team that search does not work' } })).structuredContent).includes('"send_platform_feedback"')]
  try { assert.deepEqual(await told(), [true, true]); w.env.platformFeedback = 'off'; assert.deepEqual(await told(), [false, false]) } finally { w.env.platformFeedback = 'on'; await s.close() }
})
