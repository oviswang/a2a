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

/** Stops a version, with the yes on the page where one is needed. */
async function stops(s: Session, i: Obj): Promise<void> { const d = await desk(s), r = await d.call('suspend_version', i); if (r.status === 'confirmation_required') { await s.approve(r.intent_id); await d.call('suspend_version', {}, { intentId: r.intent_id }) } }

test('a decision for this one matter is read as that, and is no rule', async () => {
  const lin = await someone(), yang = await someone()
  const k = kind(), id = await leaves(lin, k, '这位客户的定金能免吗？'); await rejects(answer(amy, id, 1, { outcome: 'decided' }), 'INVALID'); await rejects(answer(amy, id, 1, { outcome: 'decided', text: '可以免', ref: 'x@1' }), 'INVALID')
  const d = await desk(amy), p = await d.call('handle_question', { question_id: id, version: 1, action: 'answer', outcome: 'decided', text: '这一次可以免定金' }); assert.match(p.preview['结果'], /只适用于这件事/); await amy.approve(p.intent_id); await d.call('handle_question', {}, { intentId: p.intent_id })
  const mine = await receipt(lin, id); assert.equal(mine['message'], '维护人对这件事的决定：这一次可以免定金。只适用于这件事，不是组织规定。'); assert.equal(mine['ref'], null); assert.equal(mine['entries'].at(-1).outcome, 'decided')
  assert.equal((await row(id))['settled'], true); assert.ok(!(await amy.call('list_questions')).questions.some((q: Obj) => q['question_id'] === id)); assert.deepEqual(await finds(yang, k), []); assert.deepEqual((await yang.call('search_assets', { query: '免定金' })).items, [])
  assert.ok((await amy.call('list_questions', { status: 'answered' })).questions.some((q: Obj) => q['question_id'] === id))
})
test('such a decision is kept in a form that the version before can show as well', async () => {
  const lin = await someone(), id = await leaves(lin, kind(), '这一单能晚付吗？'); await answer(amy, id, 1, { outcome: 'decided', text: '可以晚付三天' })
  const [e] = await answers(id); assert.equal(e!['outcome'], 'no_conclusion'); assert.equal(e!['this_matter_only'], true); assert.equal(e!['text'], '可以晚付三天')
  await assert.rejects(w.admin.query(`INSERT INTO question_events(org_id,question_id,actor_id,action,outcome,at) VALUES ('studio',$1,'user_amy','answered','decided',now())`, [id]), /outcome_check/)
  const other = await leaves(lin, kind(), '另一件呢？'); await answer(amy, other, 1, { outcome: 'no_conclusion', text: '还没有定' }); assert.equal((await answers(other))[0]!['this_matter_only'], false); assert.equal((await receipt(lin, other))['message'], '目前还没有现成的方法。')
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
  const mine = await receipt(lin, id); assert.equal(mine['status'], 'answered'); assert.equal(mine['ref'], null); assert.deepEqual(mine['instead'], { ref: two.ref, title: `${k} 的费用`, says: '95 元' }); assert.match(mine['message'], /当时的答复.*不再有效.*现在请用/); assert.equal(mine['entries'].at(-1).outcome, 'already_answered'); assert.deepEqual(await heard(lin), [])
  w.advance(1); const three = await submit(amy, next(p, two.ref, '99 元')); assert.deepEqual((await heard(lin)).map((x) => x['ref']), [id], 'a second correction is told as well'); w.advance(1); assert.equal((await lin.call('get_version', { ref: three.ref })).usable, true); assert.deepEqual(await heard(lin), [], 'whoever read the new one knows')
  assert.equal((await receipt(lin, id))['instead'].ref, three.ref); assert.equal((await answers(id)).length, 1, 'nothing was written over the old answer'); assert.equal((await answers(id))[0]!['ref'], ref)
})
test('the receipt names the version of then and the one of now, and one yes keeps what was confirmed then', async () => {
  const lin = await someone(), k = kind(), id = await leaves(lin, k, '急单另收多少？'), p = price(k, '急单另收 80 元'), one = await submit(amy, { ...p, answers: { question_id: id, version: 1 } })
  const first = await receipt(lin, id); assert.equal(first['entries'].at(-1).text, '急单另收 80 元'); assert.equal(first['entries'].at(-1).note, undefined); assert.equal(first['answered_with'], undefined, 'it is the one in ref'); w.advance(1)
  const two = await submit(amy, next(p, one.ref, '急单另收 95 元')), mine = await receipt(lin, id)
  assert.equal(mine['message'], `当时的答复是“${k} 的费用”（第 1 版），现在已经不再有效。现在请用“${k} 的费用”（第 2 版）。`); assert.equal(mine['answered_with'], one.ref); assert.equal(mine['instead'].ref, two.ref); assert.equal(mine['ref'], null)
  assert.equal(mine['entries'].at(-1).text, '急单另收 80 元'); assert.match(mine['entries'].at(-1).note, /不再有效/, 'never the old figure without saying so')
  // Answered anew, the first answer stays among what was said, and still says that it is over.
  w.advance(1); await answer(amy, id, (await row(id))['version'], { outcome: 'already_answered', ref: two.ref }); const [, then, now] = (await receipt(lin, id))['entries']; assert.equal(then.text, '急单另收 80 元'); assert.match(then.note, /不再有效/); assert.equal(now.note, undefined)
  await lin.call('withdraw_question', { question_id: id }); assert.deepEqual((await answers(id)).map((x) => x['text']), [null, null])
})
test('what was confirmed then is not kept in sight after a leak, nor after a question of rights', async () => {
  const lin = await someone()
  for (const reason of ['leaked_content', 'rights_problem']) {
    const k = kind(), id = await leaves(lin, k, '急单另收多少？'), one = await submit(amy, { ...price(k, '急单另收 81 元'), answers: { question_id: id, version: 1 } }); w.advance(1); await (await desk(amy)).call('suspend_version', { ref: one.ref, reason })
    const mine = await receipt(lin, id); assert.doesNotMatch(JSON.stringify(mine), /81 元|当时/); assert.equal(mine['answered_with'], undefined); assert.equal(mine['message'], '已处理，目前没有你能查看的方法。'); await lin.call('withdraw_question', { question_id: id })
  }
})
test('whoever was sent to the new one hears it when that one ends as well', async () => {
  const lin = await someone(), stop = (ref: string) => stops(amy, { ref, reason: 'wrong_content', why: '又错了' })
  const a = await asked(lin); w.advance(1); await receipt(lin, a.id); w.advance(1); const two = await submit(amy, next(a.p, a.ref, '95 元')); w.advance(1); assert.equal((await receipt(lin, a.id))['instead'].ref, two.ref); assert.deepEqual(await heard(lin), [])
  w.advance(1); await stop(two.ref); assert.deepEqual((await heard(lin)).map((x) => x['ref']), [a.id]); const mine = await receipt(lin, a.id); assert.equal(mine['instead'], undefined); assert.match(mine['message'], /不再有效.*再问/); assert.deepEqual(await heard(lin), [], 'once')
  // The one of then was never stopped, only set aside, because the newer one was wrong.
  const k = kind(), name = k.replace('_', '-'), id = await leaves(lin, k, '怎么收？'), ref = await put(w, `${name}@1`, { about: about(k) }); await answer(amy, id, 1, { outcome: 'already_answered', ref, text: '照第三步' }); w.advance(1); await receipt(lin, id); w.advance(1)
  await put(w, `${name}@2`, { about: about(k) }); await w.sql(`UPDATE asset_versions SET verified_at=$2 WHERE asset_id=$1 AND revision=2`, [name, w.clock]); assert.equal((await receipt(lin, id))['instead'].ref, `${name}@2`); w.advance(1); await stop(`${name}@2`)
  assert.deepEqual((await heard(lin)).map((x) => x['ref']), [id]); const then = await receipt(lin, id); assert.match(then['message'], /当时的答复.*第 1 版.*不再有效/); assert.equal(then['answered_with'], ref); assert.equal(then['entries'].at(-1).text, '照第三步'); assert.match(then['entries'].at(-1).note, /不再有效/); assert.deepEqual(await heard(lin), [])
})
test('they hear it as well when the version of then is brought back', async () => {
  const lin = await someone(), k = kind(), name = k.replace('_', '-'), id = await leaves(lin, k, '怎么收？'), ref = await put(w, `${name}@1`, { about: about(k), keeper: 'mei' }); await answer(amy, id, 1, { outcome: 'already_answered', ref }); w.advance(1); await receipt(lin, id); w.advance(1)
  await put(w, `${name}@2`, { about: about(k), keeper: 'mei' }); await w.sql(`UPDATE asset_versions SET verified_at=$2 WHERE asset_id=$1 AND revision=2`, [name, w.clock]); await receipt(lin, id); w.advance(1); await stops(mei, { ref: `${name}@2`, reason: 'wrong_content', why: '新版错了', go_back_to: ref })
  assert.deepEqual((await heard(lin)).map((x) => x['ref']), [id]); const mine = await receipt(lin, id); assert.equal(mine['ref'], ref); assert.equal(mine['instead'], undefined); assert.match(mine['message'], /已经停用.*请用这一版/); assert.deepEqual(await heard(lin), [])
})
test('the limits told are those of the version they are sent to', async () => {
  const lin = await someone(), a = await asked(lin); w.advance(1); await receipt(lin, a.id); w.advance(1); await submit(amy, next(a.p, a.ref, '95 元', { applicability: { ...a.p['applicability'], languages: ['ja'], markets: ['JP'] } }))
  const mine = await receipt(lin, a.id); assert.ok(mine['instead']); assert.deepEqual(mine['limits'], ['仅限语言：ja', '仅限市场：JP'])
  const s = await startTestService(w); try { const own = await readerOf(s, 'zh')(lin.user.slice(5)), page = main(await own.open(`/do/question/${a.id}`)); assert.match(page, /仅限语言：/); assert.match(page, /ja/); assert.match(page, /第 1 版/) } finally { await s.close() }
})
test('an answer that comes while they are reading stays unread', async () => {
  const lin = await someone(), { id } = await asked(lin), other = await w.admin.connect(); w.advance(1); let reads: Promise<Obj>
  try { await other.query('BEGIN'); await other.query(`UPDATE questions SET version=version+1, asker_read_at=NULL WHERE question_id=$1`, [id]); reads = receipt(lin, id); await new Promise((r) => setTimeout(r, 400)); await other.query('COMMIT') } finally { other.release() }
  await reads!; assert.equal((await row(id))['asker_read_at'], null)
})
test('nothing is said twice to whoever used the old one', async () => {
  const lin = await someone()
  const { id, p, ref } = await asked(lin); await lin.call('report_use', { ref, purpose: 'internal_production', task_alias: 'demo-price', explicit: true }); w.advance(1); await receipt(lin, id); w.advance(1); await submit(amy, next(p, ref, '95 元'))
  const all = (await lin.call('list_waiting')).items.filter((x: Obj) => [id, `asset:${ref}`].includes(x['ref'])); assert.deepEqual(all.map((x: Obj) => x['kind']), ['stopped_use']); await receipt(lin, id)
})
test('a newer version that nobody stopped the old one for is named as well', async () => {
  const lin = await someone()
  const k = kind(), id = await leaves(lin, k, '怎么收？'), ref = await put(w, `${k.replace('_', '-')}@1`, { about: about(k) }); await answer(mei, id, 1, { outcome: 'already_answered', ref }); w.advance(1); await receipt(lin, id); w.advance(1)
  await put(w, `${k.replace('_', '-')}@2`, { about: about(k) }); assert.deepEqual(await heard(lin), [], 'a better way is found by whoever looks, and is no reminder'); const mine = await receipt(lin, id); assert.equal(mine['ref'], ref); assert.equal(mine['instead'].ref, `${k.replace('_', '-')}@2`); assert.match(mine['message'], /后来有了新版本/)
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

/** Somebody used it and says that it is wrong, which pauses it. */
const doubts = async (s: Session, ref: string): Promise<void> => { const u = await s.call('report_use', { ref, purpose: 'internal_production', task_alias: newId('job'), explicit: true }); assert.equal((await s.call('give_feedback', { use_id: u.use_id, outcome: 'wrong' })).method_now, 'held') }
const refsHeard = async (s: Session): Promise<string[]> => (await heard(s)).map((x) => x['ref']), listed = async (s: Session, id: string): Promise<Obj> => (await s.call('list_questions', { status: 'answered', task_kind: (await row(id))['task_kind'] })).questions.find((q: Obj) => q['question_id'] === id)
const PAUSED = /暂停，等负责人看过/, OVER = '这是当时的答复，现在已经不再有效。'

test('a keeper reads what was copied from a version only while they may read it, and their own words stay', async () => {
  const lin = await someone(), at = '2020-01-01T00:00:00Z'; await w.sql(`INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,created_by) SELECT org_id,'for-a-while','for a while',purposes,can_read,can_modify,can_download,can_export,$1,created_by FROM licenses WHERE org_id='studio' ORDER BY license_id LIMIT 1`, [at])
  const k = kind(), id = await leaves(lin, k, '急单另收多少？'), more = { license_id: 'for-a-while' }, one = await submit(amy, { ...price(k, '急单另收 83 元', more), answers: { question_id: id, version: 1 } })
  const b = kind(), own = await leaves(lin, b, '周末呢？'), two = await submit(amy, price(b, '周末另收 84 元', more)); await answer(amy, own, 1, { outcome: 'already_answered', ref: two.ref, text: '照这个算' })
  for (const s of [amy, mei]) { assert.equal((await listed(s, id))['entries'].at(-1).text, '急单另收 83 元'); assert.equal((await listed(s, id))['entries'].at(-1).note, undefined) }
  await (await desk(mei)).call('manage_license', { action: 'revoke', license_id: 'for-a-while' }); await rejects(amy.call('get_version', { ref: one.ref }), 'NOT_FOUND')
  for (const s of [amy, mei]) {
    const e = (await listed(s, id))['entries'].at(-1); assert.equal(e.text, null); assert.equal(e.ref, one.ref); assert.equal(e.note, OVER); assert.doesNotMatch(JSON.stringify(await listed(s, id)), /83 元/); assert.doesNotMatch(JSON.stringify(await viewQuestion(w.env, s.user, id)), /83 元/)
    assert.equal((await listed(s, own))['entries'].at(-1).text, '照这个算', 'their own words are not from the version')
  }
  assert.doesNotMatch(JSON.stringify(await receipt(lin, id)), /83 元/); assert.equal((await answers(id))[0]!['from_version'], true); assert.equal((await answers(own))[0]!['from_version'], false)
})
test('a replaced or paused figure is noted for keepers as well, and on their page', async () => {
  const lin = await someone(), k = kind(), id = await leaves(lin, k, '急单另收多少？'), p = price(k, '急单另收 80 元'), one = await submit(amy, { ...p, answers: { question_id: id, version: 1 } })
  await doubts(await someone(), one.ref); assert.match((await listed(amy, id))['entries'].at(-1).note, PAUSED); assert.equal((await listed(amy, id))['entries'].at(-1).text, '急单另收 80 元')
  await submit(amy, next(p, one.ref, '急单另收 95 元')); const e = (await listed(amy, id))['entries'].at(-1); assert.equal(e.text, '急单另收 80 元'); assert.equal(e.note, OVER)
  const bare = await asked(lin), after = await submit(amy, next(bare.p, bare.ref, '95 元')); assert.ok(after.ref); assert.equal((await listed(mei, bare.id))['entries'].at(-1).note, OVER)
  const s = await startTestService(w); try { const keeper = await readerOf(s, 'zh')('amy'); for (const q of [id, bare.id]) assert.ok(main(await keeper.open(`/do/question/${q}`)).includes(OVER)); assert.ok(main(await (await readerOf(s, 'en')('amy')).open(`/do/question/${id}`)).includes('It no longer holds.')) } finally { await s.close() }
})
test('the newest version that holds for what was asked is named, not the newest of all', async () => {
  const lin = await someone(), a = await asked(lin, { language: 'fr' }); w.advance(1); const two = await submit(amy, next(a.p, a.ref, '95 元')); w.advance(1); assert.equal((await receipt(lin, a.id))['instead'].ref, two.ref); w.advance(1)
  const { stops_base: _, ...ja } = next(a.p, two.ref, '99 元', { applicability: about(a.k, { languages: ['ja'] }) }); await submit(amy, ja); assert.deepEqual(await finds(lin, a.k, { language: 'fr' }), [two.ref]); assert.deepEqual(await heard(lin), [], 'nothing changed for them')
  const mine = await receipt(lin, a.id); assert.equal(mine['instead']?.ref, two.ref); assert.match(mine['message'], /现在请用.*第 2 版/)
  // Once a later one is stopped, the lookup offers none of those before it, whatever it was for. So they hear that theirs has ended.
  w.advance(1); await stops(amy, { ref: two.ref.replace(/@.*/, '@3'), reason: 'wrong_content', why: '日语的不对' }); assert.deepEqual(await finds(lin, a.k, { language: 'fr' }), []); assert.deepEqual(await refsHeard(lin), [a.id]); const then = await receipt(lin, a.id); assert.equal(then['instead'], undefined); assert.match(then['message'], /不再有效.*再问一次/)
})
test('a pause of the version they were sent to is told as a pause, and so is its end', async () => {
  const lin = await someone(), yang = await someone(), a = await asked(lin); w.advance(1); const two = await submit(amy, next(a.p, a.ref, '95 元')); w.advance(1); await receipt(lin, a.id); w.advance(1)
  await doubts(yang, two.ref); const [x] = await heard(lin); assert.equal(x?.['ref'], a.id); assert.match(x!['why'], PAUSED); const mine = await receipt(lin, a.id)
  assert.match(mine['message'], /当时的答复是.*第 1 版.*不再有效.*第 2 版.*暂停，等负责人看过/); assert.doesNotMatch(mine['message'], /再问一次/); assert.equal(mine['instead'], undefined); assert.deepEqual(await heard(lin), [], 'once')
  w.advance(1); await amy.call('resume_held_version', { ref: two.ref, reason: '核对过了，没有错' }); assert.deepEqual(await refsHeard(lin), [a.id]); assert.equal((await receipt(lin, a.id))['instead'].ref, two.ref); assert.deepEqual(await heard(lin), [])
})
test('whoever only got the answer hears of its pause as well, and when it may be used again', async () => {
  const lin = await someone(), yang = await someone(), a = await asked(lin); w.advance(1); await receipt(lin, a.id); w.advance(1); const s = await on(lin.user.slice(5)), look = async () => (await s.call('list_waiting', { scheduled: true })).items.filter((x: Obj) => x['kind'] === 'own_answer'); await look(); w.advance(1)
  await doubts(yang, a.ref); const [x] = await look(); assert.equal(x?.['ref'], a.id); assert.match(x['why'], PAUSED); assert.doesNotMatch(JSON.stringify(x), new RegExp(yang.user))
  const mine = await receipt(lin, a.id); assert.equal(mine['message'], `当时的答复是“${a.k} 的费用”（第 1 版），现在暂停，等负责人看过。请先不要使用。`); assert.equal(mine['ref'], null); assert.equal(mine['answered_with'], a.ref); assert.equal(mine['entries'].at(-1).note, '这是当时的答复，现在暂停，等负责人看过。')
  w.advance(1); await amy.call('resume_held_version', { ref: a.ref, reason: '核对过了，没有错' }); const [y] = await look(); assert.equal(y?.['ref'], a.id); assert.match(y['why'], /暂停过，现在又可以使用/); const now = await receipt(lin, a.id); assert.equal(now['ref'], a.ref); assert.equal(now['entries'].at(-1).note, undefined); assert.deepEqual(await heard(lin), [])
  // Paused and then corrected: the pause is over, and the new one is named.
  w.advance(1); await doubts(yang, a.ref); await receipt(lin, a.id); w.advance(1); const two = await submit(amy, next(a.p, a.ref, '95 元')); assert.deepEqual(await refsHeard(lin), [a.id]); assert.equal((await receipt(lin, a.id))['instead'].ref, two.ref)
})
test('a later version that is paused leaves the one of then in use, and that is said', async () => {
  const lin = await someone(), yang = await someone(), a = await asked(lin); w.advance(1); await receipt(lin, a.id); w.advance(1); const { stops_base: _, ...p } = next(a.p, a.ref, '95 元'), two = await submit(amy, p); assert.equal((await receipt(lin, a.id))['instead'].ref, two.ref); w.advance(1)
  await doubts(yang, two.ref); assert.deepEqual(await finds(lin, a.k), [a.ref], 'as the lookup does'); assert.deepEqual(await refsHeard(lin), [a.id]); const mine = await receipt(lin, a.id); assert.equal(mine['ref'], a.ref); assert.equal(mine['instead'], undefined); assert.match(mine['message'], /第 1 版.*仍然可以使用。后来的版本暂停，等负责人看过/); assert.deepEqual(await heard(lin), [])
})
test('one that runs out by its date is told as one that no longer holds, whether it was the answer or came later', async () => {
  const lin = await someone(), soon = (p: Obj): Obj => ({ ...p, details: { ...p['details'], valid_until: new Date(w.clock.getTime() + 10 * 60_000).toISOString() } })
  const a = await asked(lin); w.advance(1); const two = await submit(amy, soon(next(a.p, a.ref, '95 元'))); w.advance(1); assert.equal((await receipt(lin, a.id))['instead'].ref, two.ref); assert.deepEqual(await heard(lin), []); w.advance(15)
  assert.deepEqual(await refsHeard(lin), [a.id]); const mine = await receipt(lin, a.id); assert.equal(mine['instead'], undefined); assert.match(mine['message'], /不再有效.*再问一次/); assert.deepEqual(await heard(lin), [], 'once')
  const k = kind(), id = await leaves(lin, k, '急单另收多少？'), one = await submit(amy, { ...soon(price(k, '急单另收 86 元')), answers: { question_id: id, version: 1 } }); w.advance(1); await receipt(lin, id); w.advance(15)
  assert.deepEqual(await refsHeard(lin), [id]); const then = await receipt(lin, id); assert.match(then['message'], /第 1 版.*不再有效.*再问一次/); assert.equal(then['answered_with'], one.ref); assert.equal(then['entries'].at(-1).note, OVER)
})
test('a pause after a leak in a newer version tells nothing of that leak', async () => {
  const lin = await someone(), yang = await someone(), a = await asked(lin); w.advance(1); await receipt(lin, a.id); w.advance(1); const { stops_base: _, ...p } = next(a.p, a.ref, '95 元'), two = await submit(amy, p); await doubts(yang, a.ref); w.advance(1); await receipt(lin, a.id); w.advance(1)
  await (await desk(amy)).call('suspend_version', { ref: two.ref, reason: 'leaked_content' }); assert.deepEqual(await heard(lin), []); assert.equal((await receipt(lin, a.id))['message'], '已处理，目前没有你能查看的方法。')
})
test('one for others that is paused is no news to them', async () => {
  const lin = await someone(), yang = await someone(), a = await asked(lin, { language: 'fr' }); w.advance(1); await receipt(lin, a.id); w.advance(1); const { stops_base: _, ...p } = next(a.p, a.ref, '99 元', { applicability: about(a.k, { languages: ['ja'] }) }), two = await submit(amy, p)
  await doubts(yang, two.ref); assert.deepEqual(await heard(lin), []); const mine = await receipt(lin, a.id); assert.equal(mine['ref'], a.ref); assert.match(mine['message'], /^已有方法/)
})
