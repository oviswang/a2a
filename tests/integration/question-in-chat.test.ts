/** A question to the maintainers with a yes in the conversation, where the person agreed to that. Made-up people and content. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world } from '../harness.ts'

type Obj = Record<string, any>
const w = await world(); w.env.orgLearning = 'on'; await w.join('ann', 'studio'); await w.join('kim', 'studio')
const ann = await w.connect('ann', 'codex', { singleOrg: 'studio' }), kim = await w.connect('kim', 'codex', { singleOrg: 'studio' }), mei = await w.session('mei', 'claude_code', 'studio')
const agreed = (on = true) => w.sql(`UPDATE connections SET chat_yes_at=$1, chat_steps_at=$1, chat_asks_at=$1, chat_rules_at=$1 WHERE user_id='user_ann'`, [on ? w.env.now() : null])
const count = async (): Promise<number> => (await w.sql('SELECT 1 FROM questions')).length, yes = (x: Obj, s: Obj): Obj => ({ ...x, digest: s['digest'], person_said_yes: true })
const q = (text: string, more: Obj = {}): Obj => ({ task_kind: 'odd_kind', language: 'zh', text, ...more })

test('a question goes with one yes to exactly what was shown, and no page is opened', async () => {
  await agreed(); const i = q('片头要不要留黑场？'), s = await ann.call('leave_question', i); assert.equal(s['status'], 'yes_in_chat'); assert.equal(s['confirm_url'], undefined); assert.equal(s['preview']['问题（原文）'], i['text']); assert.match(s['preview']['谁能看到'], /维护人、所有者/); assert.ok(s['preview']['说明'].some((x: string) => x.includes('不显示你的名字')))
  assert.equal(await count(), 0); assert.equal((await w.sql('SELECT 1 FROM confirmations')).length, 0, 'nothing is kept before the yes')
  for (const other of [{ ...i, text: '片头要不要留三秒黑场？' }, { ...i, audience: 'owners' }]) await rejects(ann.call('leave_question', yes(other, s)), 'CONFLICT')
  await rejects(ann.call('leave_question', { ...i, digest: 'made-up', person_said_yes: true }), 'CONFLICT'); await rejects(ann.call('leave_question', { ...i, person_said_yes: true }), 'CONFLICT'); assert.equal(await count(), 0)
  const done = await ann.call('leave_question', yes(i, s)); assert.equal(done['status'], 'waiting'); assert.equal(await count(), 1)
  const again = await ann.call('leave_question', yes(i, s)); assert.equal(again['question_id'], done['question_id'], 'sent again after a lost reply'); assert.equal(await count(), 1)
  const seen = (await mei.call('list_questions', {}))['questions'][0]; assert.equal(seen.entries[0].text, i['text']); assert.equal(seen.entries[0].by_agent, true); assert.doesNotMatch(JSON.stringify(seen), /ann/)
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
