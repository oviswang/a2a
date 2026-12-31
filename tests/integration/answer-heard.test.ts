/** What becomes of an answer: the asker hears it once, keeps what was decided then, and reads what holds now. And one decision that is for this one matter only. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { put, submit } from './assets-fixtures.ts'
import { rejects, type Session } from '../harness.ts'
import { takeStep, viewQuestion } from '#domain/act.ts'
import { newId } from '#core/util.ts'
import { startTestService } from '#service/testing.ts'
import { main, readerOf } from './every-page.kit.ts'
import { about, next, office, price, type Obj } from './office.kit.ts'

const { w, on, amy, mei, desk, someone, leaves, adds, answer, receipt, row, answers, heard, finds } = await office()
let n = 0
const kind = (): string => `rate_${n += 1}`
/** A question that was answered with a price kept for it. */
async function asked(lin: Session, more: Obj = {}, over: Obj = {}): Promise<{ k: string; id: string; p: Obj; ref: string }> {
  const k = kind(), id = await leaves(lin, k, `${k} 收多少？`, more), p = price(k, '80 元', over), { ref } = await submit(amy, p); await answer(amy, id, 1, { outcome: 'already_answered', ref }); return { k, id, p, ref }
}

test('a decision for this one matter is read as that, and is no rule', async () => {
  const lin = await someone(), yang = await someone()
  const k = kind(), id = await leaves(lin, k, '这位客户的定金能免吗？'); await rejects(answer(amy, id, 1, { outcome: 'decided' }), 'INVALID'); await rejects(answer(amy, id, 1, { outcome: 'decided', text: '可以免', ref: 'x@1' }), 'INVALID')
  const d = await desk(amy), p = await d.call('handle_question', { question_id: id, version: 1, action: 'answer', outcome: 'decided', text: '这一次可以免定金' }); assert.match(p.preview['结果'], /只适用于这件事/); await amy.approve(p.intent_id); await d.call('handle_question', {}, { intentId: p.intent_id })
  const mine = await receipt(lin, id); assert.equal(mine['message'], '维护人对这件事的决定：这一次可以免定金。只适用于这件事，不是组织规定。'); assert.equal(mine['ref'], null); assert.equal(mine['entries'].at(-1).outcome, 'decided')
  assert.equal((await row(id))['settled'], true); assert.ok(!(await amy.call('list_questions')).questions.some((q: Obj) => q['question_id'] === id)); assert.deepEqual(await finds(yang, k), []); assert.deepEqual((await yang.call('search_assets', { query: '免定金' })).items, [])
  assert.ok((await amy.call('list_questions', { status: 'answered' })).questions.some((q: Obj) => q['question_id'] === id))
})
test('it can be said in the conversation, and on the page', async () => {
  const lin = await someone()
  const id = await leaves(lin, kind(), '这次能晚一天交吗？'); await w.sql('UPDATE connections SET chat_steps_at=now() WHERE id=$1', [amy.principal.connectionId])
  const r = { to: 'question', id, version: 1, outcome: 'decided', text: '可以晚一天' }, p = await amy.call('send_reply', r); assert.equal(p.status, 'yes_in_chat'); assert.match(p.preview['结果'], /不是组织规定/); assert.equal((await amy.call('send_reply', { ...r, digest: p.digest, person_said_yes: true })).status, 'sent'); assert.match((await receipt(lin, id))['message'], /可以晚一天/)
})
test('the asker hears an answer until they looked, and nobody else hears anything', async () => {
  const lin = await someone(), yang = await someone()
  const { id } = await asked(lin), [x] = await heard(lin); assert.deepEqual([x!['ref'], x!['group'], x!['duty']], [id, 'act', 'yours']); assert.match(x!['url'], new RegExp(`question/${id}`)); assert.doesNotMatch(JSON.stringify(x), /amy/i); assert.deepEqual(await heard(yang), []); assert.deepEqual(await heard(amy), [])
  assert.equal((await heard(lin)).length, 1, 'asking what waits is not reading it'); w.advance(1); await receipt(lin, id); assert.deepEqual(await heard(lin), [])
  w.advance(1); await answer(amy, id, (await row(id))['version'], { outcome: 'no_conclusion', text: '重新讨论后，还没有定' }); assert.deepEqual((await heard(lin)).map((q) => q['ref']), [id], 'a changed answer'); w.advance(1); await viewQuestion(w.env, lin.user, id); assert.deepEqual(await heard(lin), [], 'the page counts as well')
})
test('the recurring look tells an answer once, and again when it changed', async () => {
  const lin = await someone()
  const s = await on(lin.user.slice(5)), look = async () => (await s.call('list_waiting', { scheduled: true })).items.filter((x: Obj) => x['kind'] === 'own_answer'); await look(); w.advance(1)
  const { id, p, ref } = await asked(lin); w.advance(1); assert.deepEqual((await look()).map((x: Obj) => x['ref']), [id]); w.advance(1); assert.deepEqual(await look(), []); w.advance(1); await submit(amy, next(p, ref, '95 元')); w.advance(1); assert.deepEqual((await look()).map((x: Obj) => x['ref']), [id]); await receipt(lin, id)
})
test('80 becomes 95: what was decided then stays, and what holds now stands beside it', async () => {
  const lin = await someone()
  const { k, id, p, ref } = await asked(lin); w.advance(1); await receipt(lin, id); w.advance(1); const two = await submit(amy, next(p, ref, '95 元')); assert.deepEqual((await heard(lin)).map((x) => x['ref']), [id])
  const mine = await receipt(lin, id); assert.equal(mine['status'], 'answered'); assert.equal(mine['ref'], null); assert.deepEqual(mine['instead'], { ref: two.ref, title: `${k} 的费用` }); assert.match(mine['message'], /当时的答复.*不再有效.*现在请用/); assert.equal(mine['entries'].at(-1).outcome, 'already_answered'); assert.deepEqual(await heard(lin), [])
  w.advance(1); const three = await submit(amy, next(p, two.ref, '99 元')); assert.deepEqual((await heard(lin)).map((x) => x['ref']), [id], 'a second correction is told as well'); w.advance(1); assert.equal((await lin.call('get_version', { ref: three.ref })).usable, true); assert.deepEqual(await heard(lin), [], 'whoever read the new one knows')
  assert.equal((await receipt(lin, id))['instead'].ref, three.ref); assert.equal((await answers(id)).length, 1, 'nothing was written over the old answer'); assert.equal((await answers(id))[0]!['ref'], ref)
})
test('nothing is said twice to whoever used the old one', async () => {
  const lin = await someone()
  const { id, p, ref } = await asked(lin); await lin.call('report_use', { ref, purpose: 'internal_production', task_alias: 'demo-price', explicit: true }); w.advance(1); await receipt(lin, id); w.advance(1); await submit(amy, next(p, ref, '95 元'))
  const all = (await lin.call('list_waiting')).items.filter((x: Obj) => [id, `asset:${ref}`].includes(x['ref'])); assert.deepEqual(all.map((x: Obj) => x['kind']), ['stopped_use']); await receipt(lin, id)
})
test('a newer version that nobody stopped the old one for is named as well', async () => {
  const lin = await someone()
  const k = kind(), id = await leaves(lin, k, '怎么收？'), ref = await put(w, `${k.replace('_', '-')}@1`, { about: about(k) }); await answer(mei, id, 1, { outcome: 'already_answered', ref }); w.advance(1); await receipt(lin, id); w.advance(1)
  await put(w, `${k.replace('_', '-')}@2`, { about: about(k) }); const [x] = await heard(lin); assert.equal(x?.['ref'], id); const mine = await receipt(lin, id); assert.equal(mine['ref'], ref); assert.equal(mine['instead'].ref, `${k.replace('_', '-')}@2`); assert.match(mine['message'], /后来有了新版本/)
})
test('one that does not hold for what was asked is not named, and they may ask again', async () => {
  const lin = await someone()
  const { id, p, ref } = await asked(lin, { language: 'fr' }); w.advance(1); await submit(amy, next(p, ref, '95 元', { applicability: { ...p['applicability'], languages: ['zh'] } }))
  const mine = await receipt(lin, id); assert.equal(mine['instead'], undefined); assert.equal(mine['ref'], null); assert.match(mine['message'], /不再有效.*再问/)
})
test('after a leak, or where they may not read the new one, no more is told than before', async () => {
  const lin = await someone()
  const leak = await asked(lin); w.advance(1); await receipt(lin, leak.id); w.advance(1); await (await desk(amy)).call('suspend_version', { ref: leak.ref, reason: 'leaked_content' }); assert.deepEqual(await heard(lin), []); const mine = await receipt(lin, leak.id); assert.equal(mine['message'], '已处理，目前没有你能查看的方法。'); assert.equal(mine['instead'], undefined); assert.equal(mine['entries'].at(-1).outcome, undefined)
  const shut = await asked(lin); await w.sql(`UPDATE asset_versions SET status='suspended' WHERE asset_id=$1`, [shut.ref.split('@')[0]]); await w.sql(`INSERT INTO version_stops(org_id,asset_id,revision,actor,reason,why,swapped,at) VALUES ('studio',$1,1,'user_amy','wrong_content','费用改了',true,$2)`, [shut.ref.split('@')[0], w.clock]); await put(w, `${shut.ref.split('@')[0]}@2`, { kind: 'knowledge', scope: 'restricted', title: '只给几个人看的新价格', author: 'amy' })
  const x = await receipt(lin, shut.id); assert.equal(x['instead'], undefined); assert.doesNotMatch(JSON.stringify(x), /只给几个人看/)
})
test('a change that somebody else proposed counts once it is confirmed, also after its author has left', async () => {
  const lin = await someone(), yang = await someone()
  const { id, p, ref } = await asked(lin); w.advance(1); await receipt(lin, id); w.advance(1); const s = await submit(yang, next(p, ref, '88 元')); assert.equal(s.status, 'submitted'); assert.deepEqual(await heard(lin), [])
  const r = await takeStep(w.env, 'user_amy', 'studio', 'start_use', { submission_id: s.submission_id }, { seen: '', once: newId('once') }); assert.deepEqual((await heard(lin)).map((x) => x['ref']), [id]); await w.sql(`UPDATE memberships SET status='left', ended_at=now() WHERE org_id='studio' AND user_id=$1`, [yang.user])
  assert.equal((await receipt(lin, id))['instead'].ref, r['ref']); await w.sql(`UPDATE memberships SET status='active', ended_at=NULL WHERE org_id='studio' AND user_id=$1`, [yang.user])
})
test('taken back, nothing is heard any more, and the same name with another meaning is no replacement', async () => {
  const lin = await someone()
  const a = await asked(lin); await lin.call('withdraw_question', { question_id: a.id }); assert.deepEqual(await heard(lin), [])
  const b = await asked(lin); w.advance(1); await receipt(lin, b.id); w.advance(1); await submit(amy, price(b.k, '另一种费用', { title: `${b.k} 的费用（押金）`, payload: { ...b.p['payload'], scope: '押金，不是加急费' } })); assert.equal((await receipt(lin, b.id))['instead'], undefined); assert.deepEqual(await heard(lin), [])
})
test('an answer that did not help opens it again, and the same request twice closes nothing twice', async () => {
  const lin = await someone()
  const { id, ref } = await asked(lin); w.advance(1); await receipt(lin, id); await adds(lin, id, '周末也是这个价吗？'); assert.equal((await row(id))['status'], 'waiting'); const v = (await row(id))['version'], d = await desk(amy), p = await d.call('handle_question', { question_id: id, version: v, action: 'answer', outcome: 'already_answered', ref })
  await amy.approve(p.intent_id); const again = { intentId: p.intent_id, idempotencyKey: 'once-more' }; await d.call('handle_question', {}, again); await d.call('handle_question', {}, again); assert.equal((await answers(id)).length, 2); await rejects(answer(amy, id, v, { outcome: 'already_answered', ref }), 'CONFLICT')
})
test('both pages say it in either language: a decision for one matter, and the one to use now', async () => {
  const lin = await someone(), s = await startTestService(w)
  try {
    for (const [lang, once, now, then] of [['zh', '只适用于这件事，不是组织规定。', '打开现在有效的方法', '当时的答复'], ['en', 'It is only for this matter and no rule of the organization.', 'Open the method that holds now', 'The answer of then']] as const) {
      const read = readerOf(s, lang), keeper = await read('amy'), own = await read(lin.user.slice(5)), id = await leaves(lin, kind(), '这次能晚一天交吗？', { language: 'zh', market: 'SG' }), at = `/do/question/${id}`
      const form = await keeper.open(at); assert.match(main(form), />SG</); const hidden = Object.fromEntries([...main(form).split('<div class="way-once">')[1]!.split('</form>')[0]!.matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]))
      const check = await keeper.submit(form, { ...hidden, text: 'OK 88', step: 'answer' }), done = await keeper.submit(check, { step: 'confirm' }); assert.ok(main(done).includes('OK 88')); assert.equal((await row(id))['settled'], true)
      assert.equal((await heard(lin)).length, 1); w.advance(1); const mine = main(await own.open(at)); assert.ok(mine.includes(once), mine); assert.ok(mine.includes('OK 88')); assert.deepEqual(await heard(lin), [])
      const a = await asked(lin); w.advance(1); const two = await submit(amy, next(a.p, a.ref, '95 元')), page = main(await own.open(`/do/question/${a.id}`)); assert.ok(page.includes(`<a class="button" href="/do/version/${two.ref}/studio">${now}</a>`), page); assert.ok(page.includes(then)); for (const q of [id, a.id]) await lin.call('withdraw_question', { question_id: q })
    }
  } finally { await s.close() }
})
