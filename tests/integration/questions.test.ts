/** Questions without a method (V9.2.3, L2): a person has one left for the organization, keepers deal with it, and nobody hears who asked. Made-up people and content. */
import test, { after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { viewLeaving } from '#domain/connect.ts'
import { drainOutbox } from '#domain/worker.ts'
import { verifyExport } from '../../tools/verify-export.mjs'
import { startTestService } from '#service/testing.ts'
import { sweepExpired } from '../../apps/service/jobs.ts'
import { rejects, world, type Session, type World } from '../harness.ts'
import { applicability, complete, LICENSE, traces as kept } from './assets-fixtures.ts'
import { sha256 } from '#core/util.ts'
import { migrate } from '../../scripts/migrate.ts'

type Obj = Record<string, any>
const w = await world(), s = await startTestService(w); after(() => s.close())
w.env.orgLearning = 'on'                                       // what the switch stops is in org-learning-switch.test.ts
for (const [n, p] of [['askja', []], ['birk', []], ['kim', ['maintainer']], ['otto', ['maintainer']], ['olga', ['owner']]] as const) await w.join(n, 'studio', ['member', ...p])
await w.join('sela', 'guild', ['member', 'maintainer', 'owner'])
const at = (n: string, org = 'studio', client: 'codex' | 'claude_code' = 'codex') => w.session(n, client, org)
const [askja, birk, kim, otto, olga, sela] = [await at('askja'), await at('birk'), await at('kim', 'studio', 'claude_code'), await at('otto'), await at('olga'), await at('sela', 'guild')]

async function method(id: string, over: Obj = {}, org = 'studio', on: World = w): Promise<string> {
  const v = { title: `${id} 的做法`, status: 'verified', scope: 'org', words: [], revision: 1, ...over }
  await on.sql('INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [org, id, 'skill', 'user_mei'])
  await on.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,export_allowed,payload,digest,applicability,status,verified_at) VALUES ($1,$2,$3,'skill',$4,'user_mei','mei',$5,'r',$6,true,$7,$8,$9,$10,$11)`,
    [org, id, v.revision, v.title, v.scope, LICENSE, complete.skill.payload, sha256(org + id + v.revision), { ...applicability, task_kinds: [id] }, v.status, v.status === 'candidate' ? null : on.clock])
  await on.sql('INSERT INTO asset_details(org_id,asset_id,revision,details) VALUES ($1,$2,$3,$4)', [org, id, v.revision, { ...complete.skill.details, search_words: v.words }])
  return `${id}@${v.revision}`
}
const BURN = await method('burn-in', { title: '烧录字幕检查', words: ['hardsub check'] }), HIDDEN = await method('closed', { title: '内部封条', scope: 'restricted' }), WAITING = await method('later', { status: 'candidate' })

// Each test on a day of its own: what somebody may leave in a day has a test of its own below.
beforeEach(() => w.sql(`UPDATE question_events SET at=at-interval '2 days'`))
let n = 0
/** Each with its own kind of work, so that tests do not meet. */
const ask = (over: Obj = {}): Obj => ({ task_kind: `kind_${++n}`, text: `第 ${n} 个虚构问题：压制字幕怎么检查`, ...over })
const left = async (who: Session, over: Obj = {}): Promise<Obj> => { const i = ask(over), r = await who.confirmed('leave_question', i); return { ...i, ...r } }
const listed = async (who: Session, id: string, input: Obj = {}): Promise<Obj | undefined> => (await who.call('list_questions', input)).questions.find((q: Obj) => q['question_id'] === id)
const handle = async (who: Session, id: string, input: Obj): Promise<any> => { const q = await listed(who, id) ?? await listed(who, id, { status: 'answered' }) ?? assert.fail('not listed'), i = { question_id: id, version: q['version'], ...input }; return ['claim', 'release', 'split'].includes(input['action']) ? who.call('handle_question', i) : who.confirmed('handle_question', i) }
const mine = async (who: Session, id: string): Promise<Obj | undefined> => (await who.call('my_feedback_receipts')).questions?.find((q: Obj) => q['question_id'] === id)
const traces = (text: string): Promise<string[]> => kept(w, text)

test('a member who never used a method leaves a question, a maintainer in another client answers it, and the member reads the answer', async () => {
  const i = ask({ text: '烧录进画面的字幕，按哪份标准检查重叠？' }), p = await askja.call('leave_question', i)
  assert.equal(p.status, 'confirmation_required')
  assert.deepEqual([p.preview['任务类型'], p.preview['问题（原文）'], p.preview['组织'], p.preview['谁能看到']], [i.task_kind, i.text, p.org, '你和这个组织的维护人、所有者'])
  assert.deepEqual(p.preview['说明'], ['不显示你的名字，但组织人少或内容有线索时，别人可能猜到是你。你可以随时撤回，文字会清除。'])
  assert.deepEqual(await traces(i.text), ['confirmations'], 'nothing is kept or shown before the person agreed'); assert.equal((await kim.call('list_questions', { task_kind: i.task_kind })).questions.length, 0)
  await askja.approve(p.intent_id); const got = await askja.call('leave_question', {}, { intentId: p.intent_id })
  assert.deepEqual([Object.keys(got).sort(), got.status, got.message], [['message', 'question_id', 'status'], 'waiting', '已交给组织处理。这不代表已有答案，也不会自动变成方法。'])
  assert.deepEqual(await traces(i.text), ['question_events'], 'the preview is gone and no answer kept for a repeated call holds the text')
  await rejects(askja.call('leave_question', {}, { intentId: p.intent_id }), 'CONFLICT'); assert.equal((await w.sql('SELECT 1 FROM questions WHERE task_kind=$1', [i.task_kind])).length, 1, 'one confirmation gives one question')
  const q = (await listed(kim, got.question_id))!; assert.deepEqual([q['entries'][0].text, q['status'], q['taken'], q['about_ref']], [i.text, 'waiting', null, null]); assert.ok(!JSON.stringify(await kim.call('list_questions')).includes('askja'))
  assert.equal((await handle(kim, got.question_id, { action: 'claim' })).status, 'being_looked_at'); assert.equal((await mine(askja, got.question_id))!['status'], 'being_looked_at')
  assert.equal((await handle(kim, got.question_id, { action: 'answer', outcome: 'already_answered', ref: BURN })).status, 'answered')
  const r = (await mine(askja, got.question_id))!; assert.deepEqual([r['status'], r['message'], r['ref']], ['answered', '已有方法：烧录字幕检查', BURN]); assert.ok(!/kim|case|version/.test(JSON.stringify(r)))
  assert.equal(await listed(kim, got.question_id), undefined, 'dealt with'); assert.ok(await listed(kim, got.question_id, { status: 'answered' }))
})

test('what must not be sent is refused before anything is stored, and again nothing goes without the person', async () => {
  const none = async () => (await w.sql('SELECT (SELECT count(*) FROM questions)::int AS q, (SELECT count(*) FROM confirmations)::int AS c'))[0], was = await none()
  await rejects(askja.call('leave_question', ask({ text: 'key AKIAIOSFODNN7EXAMPLE 怎么用' })), 'SENSITIVE_CONTENT'); await rejects(askja.call('leave_question', ask({ text: 'User: hi\nAssistant: hello\nUser: how do I check' })), 'SENSITIVE_CONTENT')
  await rejects(askja.call('leave_question', ask({ text: '按 org:guild 的做法检查' })), 'SENSITIVE_CONTENT'); await rejects(askja.call('leave_question', ask({ text: 'x'.repeat(1001) })), 'INVALID'); await rejects(askja.call('leave_question', { text: '没有任务类型' }), 'INVALID')
  // The kind of work is text too, and a place holder is no question.
  await rejects(askja.call('leave_question', ask({ task_kind: 'AKIAIOSFODNN7EXAMPLE' })), 'SENSITIVE_CONTENT'); await rejects(askja.call('leave_question', ask({ text: 'TODO' })), 'INVALID')
  const words = async (ref: string) => (await rejects(askja.call('leave_question', ask({ about_ref: ref })), 'NOT_FOUND')).message; const never = await words('never@1')
  for (const ref of [HIDDEN, WAITING, 'burn-in@9']) assert.equal(await words(ref), never, ref)
  assert.deepEqual(await none(), was)
  const p = await askja.call('leave_question', ask({ about_ref: BURN })); assert.match(JSON.stringify(p.preview['相关版本']), /burn-in@1.*烧录字幕检查|烧录字幕检查.*burn-in@1/)
  await rejects(askja.call('leave_question', {}, { intentId: p.intent_id }), 'CONFIRMATION_REQUIRED'); assert.equal((await none()).q, was.q)
  const { material_erased } = await askja.call('cancel_share', { intent_id: p.intent_id }); assert.equal(material_erased, true); await rejects(askja.call('leave_question', {}, { intentId: p.intent_id }), 'CONFLICT')
})

test('nor may whoever deals with it send a secret or a place holder, in a text or in another wording', async () => {
  const id = (await left(askja))['question_id'], was = await listed(kim, id)
  for (const x of [{ action: 'ask', text: 'AKIAIOSFODNN7EXAMPLE 是什么' }, { action: 'answer', outcome: 'other_name', ref: BURN, name: 'AKIAIOSFODNN7EXAMPLE' }, { action: 'answer', outcome: 'no_conclusion', text: '按 org:guild 的做法' }]) await rejects(kim.call('handle_question', { question_id: id, version: was!['version'], ...x }), 'SENSITIVE_CONTENT')
  await rejects(kim.call('handle_question', { question_id: id, version: was!['version'], action: 'ask', text: 'TODO' }), 'INVALID'); assert.deepEqual(await listed(kim, id), was); assert.deepEqual(await traces('AKIAIOSFODNN7EXAMPLE'), []); await askja.call('withdraw_question', { question_id: id })
})

test('the same question for another audience ends the one before, and another audience or another organization needs its own approval', async () => {
  const i = ask(), first = await askja.call('leave_question', i); await askja.approve(first.intent_id)
  const second = await askja.call('leave_question', { ...i, audience: 'owners' }); assert.equal(second.preview['谁能看到'], '你和这个组织的所有者')
  await rejects(askja.call('leave_question', {}, { intentId: second.intent_id }), 'CONFIRMATION_REQUIRED'); await rejects(askja.call('leave_question', {}, { intentId: first.intent_id }), 'CONFLICT'); assert.equal((await w.sql('SELECT payload, preview FROM confirmations WHERE id=$1', [first.intent_id]))[0].payload, null)
  await w.join('askja', 'guild'); const there = await at('askja', 'guild'); await askja.approve(second.intent_id); await rejects(there.call('leave_question', {}, { intentId: second.intent_id }), 'PRECONDITION')
  const other = await there.call('leave_question', ask()); assert.equal(other.status, 'confirmation_required'); const { question_id } = await askja.call('leave_question', {}, { intentId: second.intent_id }); await there.call('cancel_share', { intent_id: other.intent_id })
  assert.equal(await listed(kim, question_id), undefined, 'maintainers do not see one for owners'); assert.ok(await listed(olga, question_id))
  assert.equal((await rejects(kim.call('handle_question', { question_id, version: 1, action: 'claim' }), 'NOT_FOUND')).message, (await rejects(kim.call('handle_question', { question_id: 'question-never', version: 1, action: 'claim' }), 'NOT_FOUND')).message)
  await askja.call('withdraw_question', { question_id })
})

test('leaving one and opening the next preview at the same moment: neither waits for the other in vain, and what was agreed to is left', async () => {
  const b = await at('askja'); for (let k = 0; k < 8; k++) {
    const p = await askja.call('leave_question', ask()); await askja.approve(p.intent_id); const [one] = await Promise.allSettled([askja.call('leave_question', {}, { intentId: p.intent_id }), b.call('leave_question', ask())])
    assert.ok(one.status === 'fulfilled', one.status === 'rejected' ? one.reason.message : ''); await askja.call('withdraw_question', { question_id: one.value.question_id })
    await w.sql(`UPDATE question_events SET at=at-interval '2 days'`)
  }
})

test('cancelling after it was left says how to take the question back, not a proposal', async () => {
  const p = await askja.call('leave_question', ask()); await askja.approve(p.intent_id); const { question_id } = await askja.call('leave_question', {}, { intentId: p.intent_id })
  const e = await rejects(askja.call('cancel_share', { intent_id: p.intent_id }), 'CONFLICT'); assert.equal(e.message, '问题已经留给组织。要撤回，请用 withdraw_question。'); assert.equal((await askja.call('withdraw_question', { question_id })).status, 'withdrawn')
})

test('of two maintainers at once exactly one takes it, and a claim ends with the role', async () => {
  const { question_id } = await left(askja), version = (await listed(kim, question_id))!['version'], both = await Promise.allSettled([kim, otto].map((k) => k.call('handle_question', { question_id, version, action: 'claim' })))
  const [won, lost] = both[0]!.status === 'fulfilled' ? [kim, otto] : [otto, kim], no = both.find((x) => x.status === 'rejected') as PromiseRejectedResult; assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1)
  const TAKEN = '另一位维护人刚刚接手了这个问题。你可以处理下一个，或等他放回。'; assert.deepEqual([no.reason.code, no.reason.message], ['CONFLICT', TAKEN])
  assert.deepEqual([(await listed(won, question_id))!['taken'], (await listed(lost, question_id))!['taken']], ['by_you', 'by_another'])
  for (const x of [{ action: 'claim' }, { action: 'release' }, { action: 'ask', text: '哪种字幕？' }]) assert.equal((await rejects(handle(lost, question_id, x), 'CONFLICT')).message, TAKEN)
  await handle(won, question_id, { action: 'release' }); assert.equal((await handle(lost, question_id, { action: 'claim' })).status, 'being_looked_at')
  await w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id=$1`, [lost.user])
  try { assert.equal((await listed(won, question_id))!['taken'], null); await handle(won, question_id, { action: 'claim' }) } finally { await w.sql(`UPDATE memberships SET permissions='{member,maintainer}' WHERE org_id='studio' AND user_id=$1`, [lost.user]) }
  await rejects(won.call('handle_question', { question_id, version, action: 'release' }), 'CONFLICT'); await askja.call('withdraw_question', { question_id })
})

test('members, the asker and other organizations cannot deal with it, and an answer is only given with the approval of a person', async () => {
  const { question_id } = await left(kim), claim = { question_id, version: 1, action: 'claim' }                 // a maintainer may ask as well
  await rejects(askja.call('list_questions'), 'FORBIDDEN'); await rejects(askja.call('handle_question', claim), 'FORBIDDEN'); await rejects(sela.call('handle_question', claim), 'NOT_FOUND')
  await rejects(kim.call('handle_question', claim), 'NOT_FOUND'); assert.equal(await listed(kim, question_id), undefined, 'never their own'); for (const x of [otto, birk, sela]) await rejects(x.call('withdraw_question', { question_id }), 'NOT_FOUND')
  await rejects((await w.connect('otto', 'codex', { singleOrg: 'studio' })).call('handle_question', claim), 'UNTRUSTED_SESSION')
  const p = await otto.call('handle_question', { question_id, version: 1, action: 'answer', outcome: 'no_conclusion', text: '还没有人试过。' }); assert.equal(p.status, 'confirmation_required')
  assert.equal(p.preview['说明'], '提问的人和能看到这个问题的维护人、所有者会看到你写的内容。请不要写客户资料，也不要提到别人看不到的方法。'); assert.equal((await mine(kim, question_id))!['status'], 'waiting')
  await otto.approve(p.intent_id); await kim.call('withdraw_question', { question_id }); await rejects(otto.call('handle_question', {}, { intentId: p.intent_id }), 'CONFLICT')
})

test('asked back, added to, answered and opened again: only this one question, with its history', async () => {
  const q = await left(askja), id = q['question_id'], same = await left(birk, { task_kind: q['task_kind'] })
  await handle(kim, id, { action: 'merge', with_question_id: same['question_id'], text: '同一件事' })
  assert.equal((await handle(kim, id, { action: 'ask', text: '是烧进画面的还是外挂的？' })).status, 'needs_more'); let r = (await mine(askja, id))!
  assert.deepEqual([r['status'], r['entries'].map((e: Obj) => [e['by'], e['what'], e['text']])], ['needs_more', [['you', 'asked', q['text']], ['maintainer', 'asked_back', '是烧进画面的还是外挂的？']]])
  assert.equal((await mine(birk, same['question_id']))!['status'], 'being_looked_at', 'only one of them was asked back')
  await rejects(askja.call('leave_question', { question_id: id, text: '补充', task_kind: 'something_else' }), 'INVALID')
  const more = await askja.call('leave_question', { question_id: id, text: '是烧进画面的。' }); assert.deepEqual([more.preview['问题（原文）'], more.preview['你原来的问题']], ['是烧进画面的。', q['text']]); await askja.approve(more.intent_id)
  assert.equal((await askja.call('leave_question', {}, { intentId: more.intent_id })).status, 'being_looked_at')
  await handle(kim, id, { action: 'answer', outcome: 'conflict', text: '两份规格不一致。' }); assert.deepEqual([(await mine(birk, same['question_id']))!['message'], (await mine(askja, id))!['message']], ['依据互相矛盾，先保留疑点。', '依据互相矛盾，先保留疑点。'])
  assert.equal((await listed(otto, id))!['status'], 'answered', 'without a method it stays on the list'); await handle(kim, id, { action: 'answer', outcome: 'already_answered', ref: BURN }); assert.equal(await listed(otto, id), undefined)
  // It did not help this one asker. The other one has their answer and hears nothing.
  const again = await askja.confirmed('leave_question', { question_id: id, text: '还是不行，竖排字幕没有写。' }); assert.equal(again.status, 'waiting'); assert.equal((await mine(birk, same['question_id']))!['status'], 'answered')
  const back = (await listed(otto, id))!; assert.deepEqual([back['taken'], back['together_with'], back['entries'].at(-1).text], [null, [], '还是不行，竖排字幕没有写。']); assert.ok(back['entries'].some((e: Obj) => e['outcome'] === 'conflict'), 'earlier answers stay')
  for (const x of [[askja, id], [birk, same['question_id']]] as const) await x[0].call('withdraw_question', { question_id: x[1] })
})

test('merging and taking apart: same audience, kind and version only; each asker sees their own text and the answer', async () => {
  const a = await left(askja, { about_ref: BURN }), like = { task_kind: a['task_kind'], about_ref: BURN }, b = await left(birk, { ...like, task_kind: a['task_kind'].toUpperCase() }), own = await left(otto, like), [x, y] = [a['question_id'], b['question_id']]
  const others = [await left(birk, { ...like, audience: 'owners' }), await left(birk, { ...like, task_kind: 'another_kind' }), await left(askja, { task_kind: a['task_kind'] })]
  assert.deepEqual((await listed(kim, x))!['same_kind'].sort(), [y, own['question_id']].sort()); assert.deepEqual((await listed(otto, x))!['same_kind'], [y], 'their own is left out')
  for (const o of others) await rejects(handle(olga, x, { action: 'merge', with_question_id: o['question_id'], text: '看起来一样' }), 'PRECONDITION')
  await rejects(handle(kim, x, { action: 'merge', with_question_id: y }), 'INVALID'); await rejects(handle(kim, x, { action: 'merge', with_question_id: x, text: '同一个' }), 'INVALID'); await rejects(handle(otto, x, { action: 'merge', with_question_id: own['question_id'], text: '我的' }), 'NOT_FOUND')
  await handle(kim, x, { action: 'merge', with_question_id: y, text: '两个人问的是同一条' }); assert.deepEqual((await listed(kim, x))!['together_with'], [y])
  const seen = async () => JSON.stringify([await askja.call('my_feedback_receipts'), await birk.call('my_feedback_receipts')]); assert.ok(!/两个人|merge|together|case_|birk|askja|same_kind/.test(await seen()))
  await handle(kim, x, { action: 'split' }); assert.deepEqual((await listed(kim, x))!['together_with'], []); await handle(kim, x, { action: 'answer', outcome: 'no_conclusion', text: '还没有人试过竖排。' })
  assert.deepEqual([(await mine(askja, x))!['status'], (await mine(birk, y))!['status']], ['answered', 'being_looked_at']); assert.ok(!/split|taken_apart/.test(await seen()))
  // Changed after the preview was opened: the answer is not given to something nobody looked at.
  const p = await kim.call('handle_question', { question_id: y, version: (await listed(kim, y))!['version'], action: 'answer', outcome: 'no_conclusion', text: '还没有结论' }); await kim.approve(p.intent_id)
  await birk.confirmed('leave_question', { question_id: y, text: '补充一句' }); await rejects(kim.call('handle_question', {}, { intentId: p.intent_id }), 'CONFLICT')
  for (const [who, q] of [[askja, a], [birk, b], [otto, own], [birk, others[0]], [birk, others[1]], [askja, others[2]]] as [Session, Obj][]) await who.call('withdraw_question', { question_id: q['question_id'] })
})

test('a maintainer whose own question is in a group hears of none of it, so that whatever they take or answer does not leave out the one that is theirs', async () => {
  const a = await left(askja), own = await left(kim, { task_kind: a['task_kind'] }), [x, k] = [a['question_id'], own['question_id']]
  await handle(otto, x, { action: 'merge', with_question_id: k, text: '同一件事' }); await handle(otto, x, { action: 'release' })
  assert.equal(await listed(kim, x), undefined); await rejects(kim.call('handle_question', { question_id: x, version: (await listed(otto, x))!['version'], action: 'claim' }), 'NOT_FOUND')
  for (const id of [x, k]) assert.equal((await listed(olga, id))!['taken'], null)
  await handle(otto, x, { action: 'answer', outcome: 'no_conclusion', text: '还没有人试过。' }); assert.deepEqual([(await mine(askja, x))!['status'], (await mine(kim, k))!['status']], ['answered', 'answered']); assert.equal(await listed(kim, x), undefined)
  await kim.call('withdraw_question', { question_id: k }); assert.ok(await listed(kim, x), 'theirs is gone, so the rest is work like any other'); await askja.call('withdraw_question', { question_id: x })
})

test('those who deal with questions read the day and not the moment, which could be held against what somebody did just then', async () => {
  const q = await left(askja), id = q['question_id']; await w.sql(`UPDATE questions SET created_at='2026-12-24T07:41:13.527Z' WHERE question_id=$1`, [id])
  const seen = JSON.stringify((await listed(kim, id))!); assert.doesNotMatch(seen, /\d:\d/); assert.equal((await listed(kim, id))!['asked_at'], '2026-12-24')
  // The day is that of every page, UTC+8: this evening in London is the next day.
  await w.sql(`UPDATE questions SET created_at='2026-12-24T16:30:00Z' WHERE question_id=$1`, [id]); await w.sql(`UPDATE question_events SET at='2026-12-24T16:30:00Z' WHERE question_id=$1`, [id])
  const late = (await listed(kim, id))!; assert.deepEqual([late['asked_at'], late['entries'][0].at], ['2026-12-25', '2026-12-25']); await w.sql(`UPDATE questions SET created_at='2026-12-24T07:41:13.527Z' WHERE question_id=$1`, [id])
  assert.match(new Date((await mine(askja, id))!['asked_at']).toISOString(), /07:41:13/, 'the person themselves')
  // Nor from the place where the next page starts.
  const many: string[] = []; for (const [n, name] of ['a', 'b', 'c', 'd', 'e'].entries()) { await w.join(`page${name}`, 'studio'); const p = await at(`page${name}`); for (let k = 0; k < 5; k++) many.push((await left(p, { task_kind: `many_${n}_${k}` }))['question_id']) }
  const first = await kim.raw('list_questions'), next = await kim.raw('list_questions', { cursor: first.next_cursor }); assert.doesNotMatch(Buffer.from(first.next_cursor!, 'base64url').toString(), /\d:\d/)
  const all = [...first.data.questions, ...next.data.questions].map((x: Obj) => x['question_id']); assert.equal(new Set(all).size, all.length); assert.ok([id, ...many].every((x) => all.includes(x)), 'every one of them on some page')
  await w.sql(`UPDATE questions SET status='withdrawn' WHERE question_id=ANY($1)`, [[id, ...many]])
})

test('an answer names an approved method of the whole organization or none, in the same words whatever is behind it', async () => {
  const q = await left(askja), id = q['question_id'], say = (x: Obj) => handle(kim, id, { action: 'answer', ...x }), no = async (x: Obj) => (await rejects(say(x), 'PRECONDITION')).message
  const never = await no({ outcome: 'already_answered', ref: 'never@1' }); for (const ref of [HIDDEN, WAITING, 'closed@7']) for (const outcome of ['already_answered', 'condition_corrected']) assert.equal(await no({ outcome, ref }), never, ref)
  const other = await left(birk), h = await handle.bind(null, kim, other['question_id']); assert.equal((await rejects(h({ action: 'answer', outcome: 'already_answered', ref: HIDDEN }), 'PRECONDITION')).message, never, 'whoever asked')
  for (const x of [{ outcome: 'already_answered' }, { outcome: 'other_name', ref: BURN }, { outcome: 'conflict' }, { outcome: 'no_conclusion', ref: BURN, text: 'x' }, {}]) await rejects(say(x), 'INVALID')
  // Another wording has to lead there, and the keeper sees what else it leads to.
  assert.match(await no({ outcome: 'other_name', ref: BURN, name: '橘色灯塔' }), /还找不到/)
  await method('soft-sub', { title: 'hardsub 之外的外挂字幕' })
  const p = await kim.call('handle_question', { question_id: id, version: (await listed(kim, id))!['version'], action: 'answer', outcome: 'other_name', ref: BURN, name: 'hardsub' }); assert.match(JSON.stringify(p.preview['也会找到']), /soft-sub@1/); await kim.approve(p.intent_id); await kim.call('handle_question', {}, { intentId: p.intent_id })
  assert.equal((await mine(askja, id))!['message'], '用“hardsub”也能找到“烧录字幕检查”。')
  // A correction on its way is not named: members cannot see proposals.
  await h({ action: 'answer', outcome: 'condition_corrected' }); assert.equal((await mine(birk, other['question_id']))!['message'], '修订已提出，还没有批准。'); assert.ok(await listed(kim, other['question_id']), 'still open')
  // What may be read is looked at each time.
  await w.sql(`UPDATE asset_versions SET status='suspended' WHERE asset_id='burn-in'`)
  try { const r = (await mine(askja, id))!; assert.deepEqual([r['message'], r['ref']], ['已处理，目前没有你能查看的方法。', null]); assert.ok(!/烧录字幕检查|burn-in|hardsub/.test(JSON.stringify([r['message'], r['ref'], r['entries']]))) } finally { await w.sql(`UPDATE asset_versions SET status='verified' WHERE asset_id='burn-in'`) }
  await birk.call('withdraw_question', { question_id: other['question_id'] })
})

test('what a maintainer may see opens nothing more to them: another person\'s question, a method only some have, one that is not offered, one that waits', async () => {
  const q = await left(askja, { about_ref: BURN }), id = q['question_id'], say = (ref: string) => rejects(handle(kim, id, { action: 'answer', outcome: 'already_answered', ref }), 'PRECONDITION')
  await rejects(kim.call('leave_question', { question_id: id, text: '替别人补充的一句话' }), 'NOT_FOUND'); assert.equal((await mine(askja, id))!['entries'].length, 1); assert.deepEqual((await viewLeaving(w.env, 'user_kim', 'studio'))!.questions, [], 'and it does not leave with them')
  await rejects(kim.call('leave_question', ask({ about_ref: WAITING })), 'NOT_FOUND'); assert.deepEqual((await rejects(birk.call('leave_question', ask({ about_ref: HIDDEN })), 'NOT_FOUND')).message, (await rejects(birk.call('leave_question', ask({ about_ref: 'never@1' })), 'NOT_FOUND')).message)
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g-kim','closed',1,'user_kim','{read}','演练','user_mei')`); assert.equal((await kim.call('get_version', { ref: HIDDEN })).usable, true)
  const never = (await say('never@1')).message; assert.equal((await say(HIDDEN)).message, never); await rejects(kim.call('leave_question', ask({ about_ref: HIDDEN })), 'NOT_FOUND')
  // Usable where it is in use, and no longer offered, because the newer version was stopped.
  const old = await method('steady'); await method('steady', { revision: 2, status: 'candidate' }); await w.sql(`UPDATE asset_versions SET status='verified', verified_at=$1 WHERE asset_id='steady' AND revision=2`, [w.clock]); await w.sql(`UPDATE asset_versions SET status='suspended' WHERE asset_id='steady' AND revision=2`)
  assert.equal((await say(old)).message, never)
  // What the question was about is named only while the whole organization sees it.
  assert.equal((await mine(askja, id))!['about_ref'], BURN); await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET scope='restricted' WHERE asset_id='burn-in'; END $$`)
  try { assert.equal((await mine(askja, id))!['about_ref'], null) } finally { await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET scope='org' WHERE asset_id='burn-in'; END $$`) }
  // Settled is settled, and two that are together already are not put together again.
  const two = (await left(birk, { task_kind: q['task_kind'], about_ref: BURN }))['question_id']; await handle(kim, id, { action: 'merge', with_question_id: two, text: '同一件事' }); await rejects(handle(kim, id, { action: 'merge', with_question_id: two, text: '同一件事' }), 'CONFLICT')
  await handle(kim, id, { action: 'answer', outcome: 'already_answered', ref: BURN }); for (const x of [{ action: 'claim' }, { action: 'ask', text: '还想问一句' }]) assert.equal((await rejects(handle(kim, id, x), 'CONFLICT')).message, '这个问题已经答复。')
  await askja.call('withdraw_question', { question_id: id }); await birk.call('withdraw_question', { question_id: two })
})

test('withdrawn: the text is in no table, no listing, no open preview and no log, and that works while writing is paused', async () => {
  const q = await left(askja, { text: '绿色风筝：竖排字幕怎么检查', task_kind: '绿色风筝任务' }), id = q['question_id']; await handle(kim, id, { action: 'ask', text: '绿色风筝指什么？' })
  const p = await otto.call('list_questions'); assert.ok(JSON.stringify(p).includes('绿色风筝')); const open = await kim.call('handle_question', { question_id: id, version: (await listed(kim, id))!['version'], action: 'answer', outcome: 'no_conclusion', text: '还没有结论' }), adding = await askja.call('leave_question', { question_id: id, text: '绿色风筝是片名' })
  assert.ok(JSON.stringify(open.preview).includes('绿色风筝')); assert.deepEqual(await traces('绿色风筝'), ['confirmations', 'question_events', 'questions'])
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`); try { assert.deepEqual(await askja.call('withdraw_question', { question_id: id }), { question_id: id, status: 'withdrawn' }); await askja.call('withdraw_question', { question_id: id }) } finally { await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`) }
  assert.deepEqual(await traces('绿色风筝'), []); assert.equal(await listed(kim, id), undefined); assert.equal(await mine(askja, id), undefined); for (const [who, op, x] of [[kim, 'handle_question', open], [askja, 'leave_question', adding]] as const) await rejects(who.call(op, {}, { intentId: x.intent_id }), 'CONFLICT')
  await rejects(kim.call('handle_question', { question_id: id, version: 9, action: 'claim' }), 'NOT_FOUND'); await rejects(askja.call('leave_question', { question_id: id, text: '再问' }), 'NOT_FOUND')
})

test('a maintainer erases a text that should not be here; the asker is told to write it again', async () => {
  const q = await left(askja, { text: '紫色河马的客户资料' }), id = q['question_id'], adding = await askja.call('leave_question', { question_id: id, text: '补充一句' }); assert.ok(JSON.stringify(adding.preview).includes('紫色河马')); const r = await handle(kim, id, { action: 'erase' }); assert.equal(r.status, 'needs_more'); assert.deepEqual(await traces('紫色河马'), [])
  const got = (await mine(askja, id))!; assert.deepEqual([got['status'], got['message'], got['entries'][0].text], ['needs_more', '维护人清除了文字，里面可能有不该提交的内容。仍想问的话，请重新写。', null])
  assert.equal((await askja.confirmed('leave_question', { question_id: id, text: '不带客户资料，再问一次' })).status, 'waiting'); await askja.call('withdraw_question', { question_id: id })
  // After an answer the method in it stays, and only the words go.
  const late = (await left(askja, { text: '紫色河马又来了' }))['question_id']; await handle(kim, late, { action: 'answer', outcome: 'already_answered', ref: BURN, text: '紫色河马也适用' }); await handle(kim, late, { action: 'erase' })
  assert.deepEqual(await traces('紫色河马'), []); const kept = (await mine(askja, late))!; assert.deepEqual([kept['status'], kept['message'], kept['ref']], ['answered', '已有方法：烧录字幕检查', BURN]); await askja.call('withdraw_question', { question_id: late })
})

test('limits: 5 open, 3 additions without an answer, 10 a day; each for one person only', async () => {
  await w.join('greta', 'studio'); const greta = await at('greta'), ids: string[] = []
  const early = await greta.call('leave_question', ask()); await greta.call('cancel_share', { intent_id: early.intent_id })
  for (let k = 0; k < 5; k++) ids.push((await left(greta))['question_id']); assert.match((await rejects(greta.call('leave_question', ask()), 'QUOTA')).message, /5/)
  await left(birk); for (let k = 0; k < 3; k++) await greta.confirmed('leave_question', { question_id: ids[0], text: `补充 ${k}` }); assert.match((await rejects(greta.call('leave_question', { question_id: ids[0], text: '补充' }), 'QUOTA')).message, /3/)
  await handle(kim, ids[0]!, { action: 'ask', text: '是哪一集？' }); await greta.confirmed('leave_question', { question_id: ids[0], text: '第七集' })
  await greta.call('withdraw_question', { question_id: ids[1] }); await left(greta); assert.match((await rejects(greta.call('leave_question', { question_id: ids[2], text: '补充' }), 'QUOTA')).message, /10/, 'taking back does not win new ones')
  w.advance(24 * 60 + 1); const g = await at('greta'); await g.confirmed('leave_question', { question_id: ids[2], text: '第二天的补充' })
  w.clock = new Date('2026-12-24T08:00:00Z')
})

test('nobody else to take it: said before it is left, and shown to no one more', async () => {
  const v = await world(); v.env.orgLearning = 'on'; await v.join('solo', 'guild', ['member', 'maintainer', 'owner']); await v.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='guild' AND user_id<>'user_solo'`); const solo = await v.session('solo', 'codex', 'guild')
  const p = await solo.call('leave_question', ask()); assert.ok(p.preview['说明'].includes('现在没有可以处理它的人。它会一直等着，不会给更多人看。')); await solo.approve(p.intent_id); assert.equal((await solo.call('leave_question', {}, { intentId: p.intent_id })).status, 'waiting')
  assert.equal((await solo.call('list_questions')).questions.length, 0)
  await assert.rejects(migrate(v.url, 'down', (await migrate(v.url, 'status')).filter((l) => l.split(' ')[1]! >= '044').length), /members have left questions/); assert.equal((await v.sql('SELECT 1 FROM questions')).length, 1)
})

test('leaving takes the open and answered questions along and says so before; removal does the same without telling the owner of any', async () => {
  await w.join('ragna', 'studio'); await w.join('rolf', 'studio'); await w.join('silent', 'studio')
  const ragna = await at('ragna'), q = await left(ragna, { text: '黄色潜水艇：配音稿谁来核对' }); await left(ragna, { audience: 'owners', text: '黄色潜水艇二' })
  const b = s.browser('ragna'); await b.signedIn(await b.open('/login'), 'ragna'); const page = await b.open('/do/leave/studio'); assert.match(page.text, /你的提问[\s\S]*黄色潜水艇：配音稿谁来核对/); assert.match((await b.open('/do/leave/studio', { headers: { 'accept-language': 'en' } })).text, /Your questions|你的提问/)
  const chat = await ragna.call('leave_org', { org_id: 'studio' }); assert.equal(chat.preview['一起撤回的提问数'], 2); assert.ok(!JSON.stringify(chat.preview).includes('黄色潜水艇'))
  // One that is left or withdrawn meanwhile changes what the page showed.
  const digest = async () => (await viewLeaving(w.env, 'user_ragna', 'studio'))!.digest, was = await digest(); await handle(kim, q['question_id'], { action: 'claim' }); assert.equal(await digest(), was, 'a maintainer who takes one changes nothing that was shown, and holds nobody up')
  const third = await left(ragna, { text: '黄色潜水艇：第三集' }), then = await digest(); assert.notEqual(then, was); await ragna.call('withdraw_question', { question_id: third['question_id'] }); assert.equal(await digest(), was)
  // Closed to all but owners for now: the page shows them nothing of it, and that includes their own words.
  await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`); try { assert.deepEqual((await viewLeaving(w.env, 'user_ragna', 'studio'))!.questions, []) } finally { await w.sql(`UPDATE orgs SET access_paused=false WHERE id='studio'`) }
  await ragna.approve(chat.intent_id); await ragna.call('leave_org', {}, { intentId: chat.intent_id }); assert.deepEqual(await traces('黄色潜水艇'), []); assert.equal(await listed(kim, q['question_id']), undefined)
  const rolf = await at('rolf'), r = await left(rolf, { text: '红色蜗牛：谁批准片头' }), remove = async (who: string) => olga.call('remove_member', { user_id: `user_${who}` }), [with_, without] = [await remove('rolf'), await remove('silent')]
  assert.deepEqual({ ...with_.preview, 移除成员: 'silent' }, without.preview, 'the owner is not told whether there are any'); assert.equal(with_.preview['说明'], '其留下的提问和还没有接受的提案（如有）会一起撤回，文字会清除。')
  await olga.approve(with_.intent_id); await olga.call('remove_member', {}, { intentId: with_.intent_id }); assert.deepEqual(await traces('红色蜗牛'), []); assert.equal((await w.sql('SELECT status FROM questions WHERE question_id=$1', [r['question_id']]))[0].status, 'withdrawn')
  assert.equal((await viewLeaving(w.env, 'user_silent', 'studio'))!.questions.length, 0)
})

test('questions count as no use, are in no search, and an export leaves them out and says so once', async () => {
  const figures = async () => JSON.stringify([await olga.call('get_org_usage'), await w.sql('SELECT count(*) FROM uses'), await w.sql('SELECT count(*) FROM feedback'), await w.sql('SELECT count(*) FROM learning_events'), await w.sql(`SELECT count(*) FROM audit_log WHERE action IN ('asset.searched','asset.read')`), await askja.call('get_my_contributions')]), was = await figures()
  const q = await left(askja, { text: '蓝色企鹅怎么交付', task_kind: 'penguin_delivery' }); await handle(kim, q['question_id'], { action: 'answer', outcome: 'other_name', ref: BURN, name: 'hardsub' }); assert.equal(await figures(), was)
  assert.ok(!JSON.stringify([await birk.call('search_assets', { query: '蓝色企鹅' }), await birk.call('suggest_assets', { task_kind: 'penguin_delivery', explicit: true }), await birk.call('search_assets', { query: 'zzz', task_kind: 'penguin' })]).includes('penguin_delivery'))
  const p = await olga.call('request_export', { scope: 'all' }); assert.match(JSON.stringify(p.preview), /"question_private":1\b/); await olga.approve(p.intent_id); const { export_id } = await olga.call('request_export', {}, { intentId: p.intent_id }); await drainOutbox(w.env)
  assert.equal((await olga.call('export_status', { export_id })).status, 'ready'); const zip = [...w.objects.map.values()].at(-1)!; assert.ok(!Buffer.from(zip).includes('蓝色企鹅')); verifyExport(zip, 'studio')
  await askja.call('withdraw_question', { question_id: q['question_id'] })
})

test('a preview nobody confirms is erased when its time is over', async () => {
  await askja.call('leave_question', ask({ text: '银色骆驼没有确认' })); assert.deepEqual(await traces('银色骆驼'), ['confirmations']); const was = w.clock; w.advance(11); await sweepExpired(w.env); assert.deepEqual(await traces('银色骆驼'), ['confirmations'], 'it waits for a day'); w.advance(24 * 60); await sweepExpired(w.env); assert.deepEqual(await traces('银色骆驼'), []); w.clock = was
})

test('over HTTP the words of ours are English and those of a person stay as they are', async () => {
  const c = await s.authorize({ user: 'birk', clientName: 'Codex', singleOrg: 'studio' }), key = () => ({ 'idempotency-key': `k-${++n}` }), text = '竖排字幕按什么标准？'
  const p = (await s.http(c.accessToken, 'leave_question', { input: ask({ text }) }, key())).body.data; assert.deepEqual([p.preview['Question (exact text)'], p.preview['Who can see it']], [text, 'You and the maintainers and owners of this organization']); assert.ok(!/\p{Script=Han}/u.test(JSON.stringify(p.preview).replaceAll(text, '').replace(p.org, '').replace(p.preview.Organization, '')), JSON.stringify(p.preview))
  await w.approve('user_birk', p.intent_id); const done = (await s.http(c.accessToken, 'leave_question', { input: {}, intent_id: p.intent_id }, key())).body.data; assert.equal(done.message, 'The organization has it now. That is not an answer yet, and it does not become a method by itself.')
  const found = (await s.http(c.accessToken, 'my_feedback_receipts', { input: {} })).body.data.questions.find((q: Obj) => q['question_id'] === done.question_id); assert.deepEqual([found.entries[0].text, found.message], [text, done.message])
})

test('an ordinary client with the short list: finds the way, the person confirms on the page, and the question is there once', async () => {
  const c = await s.authorize({ user: 'askja', clientName: 'Codex', singleOrg: 'studio' }), text = '海报上的数字要不要也做成金色？', key = `mcp-${++n}`
  const rpc = async (method: string, params: object) => ((await (await fetch(`${s.origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${c.accessToken}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()) as Obj)['result']
  const tool = async (name: string, args: object) => (await rpc('tools/call', { name, arguments: args })).structuredContent.data, change = (args: object) => tool('run_change_tool', { tool: 'leave_question', arguments_json: JSON.stringify(args) })
  w.env.toolList = 'short'
  try {
    const listed = (await rpc('tools/list', {})).tools.map((t: Obj) => t['name']); assert.ok(listed.includes('find_tools') && !listed.includes('leave_question'))
    const [way] = (await tool('find_tools', { query: 'leave a question for the maintainers' })).matches; assert.deepEqual([way.name, way.run_with], ['leave_question', 'run_change_tool'])
    const asked = await change({ ...ask({ text }), idempotency_key: key }), there = async () => (await w.sql('SELECT 1 FROM question_events WHERE text=$1', [text])).length
    assert.equal(asked.status, 'confirmation_required'); assert.equal(await there(), 0)
    await s.approvePage('askja', asked.confirm_url)
    const done = await change({ intent_id: asked.intent_id, idempotency_key: `mcp-${++n}` }); assert.equal(done.status, 'waiting'); assert.equal(await there(), 1)
    const mine = (await tool('run_read_tool', { tool: 'my_feedback_receipts' })).questions; assert.ok(mine.some((q: Obj) => q['question_id'] === done.question_id && q['entries'][0].text === text))
  } finally { delete w.env.toolList }
})
