/** A question to the maintainers with a yes in the conversation, where the person agreed to that. Made-up people and content. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { startTestService } from '#service/testing.ts'
import { rejects, world } from '../harness.ts'
import { readerOf } from './every-page.kit.ts'

type Obj = Record<string, any>
const w = await world(); w.env.orgLearning = 'on'; await w.join('ann', 'studio'); await w.join('kim', 'studio')
const ann = await w.connect('ann', 'codex', { singleOrg: 'studio' }), kim = await w.connect('kim', 'codex', { singleOrg: 'studio' }), mei = await w.session('mei', 'claude_code', 'studio')
const agreed = (on = true) => w.sql(`UPDATE connections SET chat_yes_at=$1, chat_steps_at=$1, chat_asks_at=$1, chat_rules_at=$1 WHERE user_id='user_ann'`, [on ? w.env.now() : null])
const count = async (): Promise<number> => (await w.sql('SELECT 1 FROM questions')).length, yes = (x: Obj, s: Obj): Obj => ({ ...x, digest: s['digest'], person_said_yes: true })
/** As if nothing had been asked before: the number a day is another matter. */
const fresh = async (): Promise<void> => { await agreed(); await w.sql('DELETE FROM question_events'); await w.sql('DELETE FROM questions'); await w.sql(`DELETE FROM confirmations`) }
const q = (text: string, more: Obj = {}): Obj => ({ task_kind: 'odd_kind', language: 'zh', text, ...more })

test('a question goes with one yes to exactly what was shown, and no page is opened', async () => {
  await agreed(); const i = q('片头要不要留黑场？'), s = await ann.call('leave_question', i); assert.equal(s['status'], 'yes_in_chat'); assert.equal(s['confirm_url'], undefined); assert.equal(s['preview']['问题（原文）'], i['text']); assert.match(s['preview']['谁能看到'], /维护人、所有者/); assert.ok(s['preview']['说明'].some((x: string) => x.includes('不显示你的名字')))
  assert.equal(await count(), 0); assert.equal((await w.sql('SELECT 1 FROM confirmations')).length, 0, 'nothing is kept before the yes')
  for (const other of [{ ...i, text: '片头要不要留三秒黑场？' }, { ...i, audience: 'owners' }]) await rejects(ann.call('leave_question', yes(other, s)), 'CONFLICT')
  await rejects(ann.call('leave_question', { ...i, digest: 'made-up', person_said_yes: true }), 'CONFLICT'); await rejects(ann.call('leave_question', { ...i, person_said_yes: true }), 'CONFLICT'); assert.equal(await count(), 0)
  const done = await ann.call('leave_question', yes(i, s)); assert.equal(done['status'], 'waiting'); assert.equal(await count(), 1)
  const again = await ann.call('leave_question', yes(i, s)); assert.equal(again['question_id'], done['question_id'], 'sent again after a lost reply'); assert.equal(await count(), 1)
  const seen = (await mei.call('list_questions', {}))['questions'][0]; assert.equal(seen.entries[0].text, i['text']); assert.equal(seen.entries[0].by_agent, undefined, 'who agreed to that can be read elsewhere with a name'); assert.doesNotMatch(JSON.stringify(seen), /ann/); assert.equal((await ann.call('my_feedback_receipts', {}))['questions'][0].entries[0].by_agent, true)
  assert.equal((await ann.call('withdraw_question', { question_id: done['question_id'] }))['status'], 'withdrawn')
})
test('an addition takes its own yes, and not one from before somebody dealt with the question', async () => {
  const i = q('字幕离边多远？'), { question_id: id } = await ann.call('leave_question', yes(i, await ann.call('leave_question', i))), add = { question_id: id, text: '说的是竖屏。' }, s = await ann.call('leave_question', add)
  assert.equal(s['preview']['你原来的问题'], i['text']); const v = (await mei.call('list_questions', {}))['questions'][0].version
  await mei.call('handle_question', { question_id: id, version: v, action: 'claim' })
  await rejects(ann.call('leave_question', yes(add, s)), 'CONFLICT'); const now = await ann.call('leave_question', add); assert.equal((await ann.call('leave_question', yes(add, now)))['question_id'], id)
  await ann.call('withdraw_question', { question_id: id })
})
test('their own open question is named before the yes, without a page in the words', async () => {
  const i = q('片尾放多久？'), { question_id: id } = await ann.call('leave_question', yes(i, await ann.call('leave_question', i))), s = await ann.call('leave_question', q('片尾要不要音乐？'))
  assert.equal(s['before_sending'].your_open_question, id); assert.doesNotMatch(s['before_sending'].how, /confirm_url/); await ann.call('withdraw_question', { question_id: id })
})
test('without the agreement it stays on the page, and a yes that is claimed changes nothing', async () => {
  const was = await count(), i = q('要不要加水印？'), s = await kim.call('leave_question', { ...i, digest: 'x', person_said_yes: true }); assert.equal(s['status'], 'confirmation_required'); assert.equal(await count(), was)
  await agreed(); const shown = await ann.call('leave_question', i); await agreed(false); assert.equal((await ann.call('leave_question', yes(i, shown)))['status'], 'confirmation_required'); assert.equal(await count(), was)
  await agreed(); assert.equal((await ann.call('leave_question', q('改过的说法', { replaces_intent_id: (await kim.call('leave_question', q('别的')))['intent_id'] })).catch((e: Obj) => e))['status'] === 'yes_in_chat', false, 'a correction of a page stays there')
})
test('questions do not use up what may be answered in a day, and the daily number holds for them', async () => {
  await agreed(); for (let n = 0; n < 12; n++) { const i = q(`第 ${n} 个虚构问题，关于颜色`), s = await ann.call('leave_question', i).catch((e: Obj) => e); if (s['code']) { assert.equal(s['code'], 'QUOTA'); return } const { question_id } = await ann.call('leave_question', yes(i, s)); await ann.call('withdraw_question', { question_id }) }
  assert.fail('no limit')
})

test('one yes is used once: what it sent stays away after it was taken back, erased or answered', async () => {
  for (const after of ['withdraw', 'erase', 'answer']) {
    await fresh(); const i = q(`这一句要能收回：${after}`), s = await ann.call('leave_question', i), { question_id: id } = await ann.call('leave_question', yes(i, s)), was = await count(), version = 1
    if (after === 'withdraw') await ann.call('withdraw_question', { question_id: id })
    else await mei.confirmed('handle_question', { question_id: id, version, ...(after === 'erase' ? { action: 'erase' } : { action: 'answer', outcome: 'no_conclusion', text: '现在还没有结论，先按老办法。' }) })
    if (after === 'withdraw') await rejects(ann.call('leave_question', yes(i, s)), 'CONFLICT')
    else { const e = await ann.call('leave_question', yes(i, s)); assert.deepEqual([e['question_id'], e['status']], [id, after === 'erase' ? 'needs_more' : 'answered']) }
    assert.equal(await count(), was, after); const texts = (await ann.call('my_feedback_receipts', {}))['questions'] ?? []; assert.equal(texts.length, after === 'withdraw' ? 0 : 1); if (after === 'erase') assert.equal(texts[0].entries[0].text, null)
    // Asked anew, it is shown anew and needs its own yes.
    const anew = await ann.call('leave_question', i); assert.notEqual(anew['digest'], s['digest']); if (after === 'withdraw') assert.notEqual((await ann.call('leave_question', yes(i, anew)))['question_id'], id)
  }
})
test('sent again after a lost reply: an addition and the last one of the limit are there once', async () => {
  await fresh(); const i = q('第一个，关于字体'), { question_id: id } = await ann.call('leave_question', yes(i, await ann.call('leave_question', i))), add = { question_id: id, text: '说的是横屏。' }, s = await ann.call('leave_question', add)
  for (let n = 0; n < 2; n++) assert.equal((await ann.call('leave_question', yes(add, s)))['question_id'], id); assert.equal((await ann.call('my_feedback_receipts', {}))['questions'].find((x: Obj) => x['question_id'] === id).entries.filter((e: Obj) => e['text'] === add.text).length, 1)
  for (let n = 2; n < 5; n++) { const j = q(`第 ${n} 个，关于字体`); await ann.call('leave_question', yes(j, await ann.call('leave_question', j))) }
  const five = q('第五个，关于字体'), t = await ann.call('leave_question', five), done = await ann.call('leave_question', yes(five, t)); assert.equal((await ann.call('leave_question', yes(five, t)))['question_id'], done['question_id']); await rejects(ann.call('leave_question', q('第六个，关于字体')), 'QUOTA')
})
test('the same words about another language are another question, and the yes to them is carried out', async () => {
  await fresh(); const i = q('这一句怎么断行？'), one = await ann.call('leave_question', yes(i, await ann.call('leave_question', i))), j = { ...i, language: 'ja', market: 'jp' }, two = await ann.call('leave_question', yes(j, await ann.call('leave_question', j)))
  assert.notEqual(two['question_id'], one['question_id']); assert.deepEqual((await w.sql('SELECT language, market FROM questions WHERE question_id=$1', [two['question_id']]))[0], { language: 'ja', market: 'jp' })
})
test('one that waits on the page, or was agreed to there, is not ended without a word', async () => {
  await fresh(); await agreed(false); const i = q('片头几秒合适？'), page = await ann.call('leave_question', i); await agreed()
  const next = await ann.call('leave_question', { ...i, audience: 'owners' }); assert.equal(next['status'], 'confirmation_required', 'it takes the place of the other one where that stands'); assert.ok(next['notice']); assert.notEqual(next['intent_id'], page['intent_id'])
  await ann.approve(next['intent_id']); const still = await ann.call('leave_question', { ...i, audience: 'owners' }); assert.equal(still['intent_id'], next['intent_id'], 'agreed to already')
  const other = await ann.call('leave_question', q('另一件事：背景音乐多响？')); assert.equal(other['status'], 'yes_in_chat'); assert.deepEqual(other['agreed_not_submitted'].map((x: Obj) => x['intent_id']), [next['intent_id']]); await ann.call('leave_question', {}, { intentId: next['intent_id'] })
})
test('a pause of writing that comes while the yes waits is not passed over, nor that the agreement was taken away', async () => {
  for (const [what, code] of [[`UPDATE orgs SET writes_paused=true WHERE id='studio'`, 'UNAVAILABLE'], [`UPDATE connections SET chat_rules_at=NULL WHERE user_id='user_ann'`, 'CONFLICT']] as const) {
    await fresh(); const i = q('等锁的时候会怎样？'), s = await ann.call('leave_question', i), was = await count(); let go!: () => void, held!: () => void; const there = new Promise<void>((r) => { held = r })
    const lock = w.env.db.tx({}, async (tx) => { await tx.lock('questions:studio'); held(); await new Promise<void>((r) => { go = r }) }); await there
    const sent = ann.call('leave_question', yes(i, s)).then(() => null, (e: Obj) => e); await new Promise((r) => setTimeout(r, 150)); await w.sql(what); go(); await lock
    const e = await sent; assert.ok(e, what); assert.equal(e['code'], code, e['message']); assert.equal(await count(), was); await w.sql('UPDATE orgs SET writes_paused=false')
  }
})
test('whoever asked with a yes finds it among what their agents did, and the page opens', async () => {
  await fresh(); const i = q('海报上的字要多大？'), { question_id: id } = await ann.call('leave_question', yes(i, await ann.call('leave_question', i))), add = { question_id: id, text: '是给手机看的。' }; await ann.call('leave_question', yes(add, await ann.call('leave_question', add)))
  const s = await startTestService(w); try { for (const [lang, words] of [['zh', ['留下了问题', '补充了问题']], ['en', ['left a question', 'added to a question']]] as const) { const r = await readerOf(s, lang)('ann'), p = await r.open('/do'); assert.equal(p.status, 200); for (const x of words) assert.ok(p.text.includes(x), x); assert.ok(p.text.includes(`/do/question/${id}`)) } } finally { await s.close() }
})

test('several of one kind, shown and agreed to together, are all sent, also when another one is taken back in between', async () => {
  await fresh(); const other = { ...q('一件别的事，先问着'), task_kind: 'poster_layout' }, { question_id: old } = await ann.call('leave_question', yes(other, await ann.call('leave_question', other)))
  const three = ['第一句配什么音？', '第二句配什么音？', '第三句配什么音？'].map((x) => q(x)), seen = []; for (const i of three) seen.push(await ann.call('leave_question', i)); await ann.call('withdraw_question', { question_id: old })
  const ids = []; for (const [n, i] of three.entries()) ids.push((await ann.call('leave_question', yes(i, seen[n]!)))['question_id']); assert.equal(new Set(ids).size, 3)
})
test('sent again after somebody asked back, or after the person added to it: it is the same question, and there once', async () => {
  for (const between of ['ask', 'add']) {
    await fresh(); const i = q(`断线以后再说一次：${between}`), s = await ann.call('leave_question', i), { question_id: id } = await ann.call('leave_question', yes(i, s)), first = { question_id: id, text: '第一次补充。' }
    if (between === 'ask') await mei.confirmed('handle_question', { question_id: id, version: 1, action: 'ask', text: '是哪一种片子？' })
    else for (const add of [first, { question_id: id, text: '第二次补充。' }]) { const t = await ann.call('leave_question', add); await ann.call('leave_question', yes(add, t)); if (add === first) Object.assign(first, { was: t }) }
    const back = await ann.call('leave_question', yes(i, s)); assert.deepEqual([back['question_id'], back['status']], [id, between === 'ask' ? 'needs_more' : 'waiting']); assert.equal((await ann.call('my_feedback_receipts', {}))['questions'].length, 1)
    if (between === 'add') { const { was, ...add } = first as Obj; assert.equal((await ann.call('leave_question', yes(add, was)))['question_id'], id); assert.equal((await ann.call('my_feedback_receipts', {}))['questions'][0].entries.length, 3) }
  }
})
