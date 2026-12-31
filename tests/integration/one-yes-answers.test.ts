/** One yes that puts a rule in force and answers the question behind it: either both happen or neither, only the one named is answered, and nothing is closed because it looks alike. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { complete, put, share, submit, traces } from './assets-fixtures.ts'
import { rejects, type Session } from '../harness.ts'
import { leaveHere, viewLeaving } from '#domain/connect.ts'
import { stillPossible } from '#domain/act.ts'
import { startTestService } from '#service/testing.ts'
import { main, readerOf } from './every-page.kit.ts'
import { about, next, office, price, type Obj } from './office.kit.ts'

const { w, on, amy, mei, desk, someone, leaves, adds, answer, receipt, row, answers, finds, versions } = await office()
let n = 0
const kind = (): string => `fee_${n += 1}`
const to = (question_id: string, version = 1): Obj => ({ answers: { question_id, version } })
const both = async (s: Session, p: Obj, id: string): Promise<Obj> => submit(s, { ...p, ...to(id, (await row(id))['version']) })
/** Neither of the two happened. */
async function nothing(s: Session, intent: string, id: string, before: number): Promise<void> {
  const e = await s.call('commit_share', { intent_id: intent }).then(() => assert.fail('it was carried out'), (x) => x); assert.equal(e.code, 'CONFIRMATION_REQUIRED', e.message); assert.match(e.message, /重新预览/)
  assert.equal(await versions(), before); assert.equal((await answers(id)).filter((x) => x['outcome'] === 'already_answered').length, 0)
}

test('one press puts the price in force and answers that question, and the next colleague finds it without asking', async () => {
  const lin = await someone(), yang = await someone()
  const k = kind(), id = await leaves(lin, k, '急单另外收多少？'), p = await amy.call('prepare_share', { ...price(k, '急单另收 80 元'), ...to(id) })
  assert.equal(p.works_at_once, true); const a = p.preview.answers; assert.deepEqual(a.question, ['急单另外收多少？']); assert.equal(a.question_id, id); assert.match(a.sent_to, /答复只发给提出这个问题的人/); assert.match(a.says, new RegExp(`${k} 的费用`)); assert.match(a.becomes, /一直有效/)
  assert.ok(!JSON.stringify(p).includes(lin.user.slice(5)), 'who asked is not told'); await amy.approve(p.intent_id)
  const done = await amy.call('commit_share', { intent_id: p.intent_id }); assert.equal(done.confirmed_by, 'you'); assert.deepEqual(done.answered.question_ids, [id]); assert.equal(done.open_questions, undefined)
  const mine = await receipt(lin, id); assert.equal(mine['status'], 'answered'); assert.equal(mine['ref'], done.ref); assert.deepEqual(await finds(yang, k), [done.ref])
  const again = await amy.call('commit_share', { intent_id: p.intent_id }); assert.deepEqual([again.submission_id, again.ref, again.answered], [done.submission_id, done.ref, done.answered]); assert.equal((await answers(id)).length, 1); assert.equal((await row(id))['settled'], true)
  assert.deepEqual((await w.sql(`SELECT content FROM submissions WHERE submission_id=$1`, [done.submission_id])).filter((s) => JSON.stringify(s).includes('急单另外收多少')), [], 'the words of the question are not kept with the rule')
})
test('two calls at the same moment do it once', async () => {
  const lin = await someone()
  const k = kind(), id = await leaves(lin, k, '同时确认会怎样？'), p = await amy.call('prepare_share', { ...price(k, '另收 80 元'), ...to(id) }), before = await versions(); await amy.approve(p.intent_id)
  const [a, b] = await Promise.all([amy.call('commit_share', { intent_id: p.intent_id }), amy.call('commit_share', { intent_id: p.intent_id })]); assert.equal(a.ref, b.ref); assert.deepEqual(a.answered, b.answered); assert.equal(await versions(), before + 1); assert.equal((await answers(id)).length, 1)
})
test('their yes in the conversation does both for an ordinary method, and says that an agent recorded it', async () => {
  const lin = await someone()
  const k = kind(), id = await leaves(lin, k, '这种断行怎么做？'), p = share('skill', { title: `${k} 断行`, export_allowed: false, origin: undefined, applicability: about(k) }), only = async (sql: string) => w.sql(`UPDATE connections SET ${sql} WHERE id=$1`, [amy.principal.connectionId])
  await only('chat_yes_at=now()'); assert.equal((await amy.call('prepare_share', { ...p, ...to(id) })).status, 'confirmation_required', 'they agreed to keep methods in the conversation, not to answer there')
  await only('chat_steps_at=now()'); const x = await amy.call('prepare_share', { ...p, ...to(id) }); assert.equal(x.status, 'yes_in_chat'); assert.deepEqual(x.preview.answers.question, ['这种断行怎么做？'])
  const done = await amy.call('commit_share', { intent_id: x.intent_id, digest: x.digest, person_said_yes: true }); assert.equal(done.status, 'in_use'); assert.deepEqual(done.answered.question_ids, [id]); assert.equal((await answers(id))[0]!['by_chat'], true)
  const e = (await receipt(lin, id))['entries'].at(-1); assert.equal(e.by_agent, true); await only('chat_yes_at=NULL, chat_steps_at=NULL')
})
test('only what is in force with this yes can answer, and only for whoever may deal with the question', async () => {
  const lin = await someone(), yang = await someone()
  const k = kind(), id = await leaves(lin, k, '违约金怎么算？'), before = await versions(), no = async (s: Session, p: Obj, code: Parameters<typeof rejects>[1], says: RegExp) => assert.match((await rejects(s.call('prepare_share', p), code)).message, says)
  await no(amy, { ...price(k, '违约金 20%', { review_first: true }), ...to(id) }, 'PRECONDITION', /以后再.*答复/)
  await no(amy, { ...share('decision', { export_allowed: false, origin: undefined, applicability: about(k) }), ...to(id) }, 'PRECONDITION', /以后再.*答复/)
  await no(yang, { ...share('skill', { export_allowed: false, origin: undefined, applicability: about(k) }), ...to(id) }, 'FORBIDDEN', /维护人或所有者/)
  const own = await leaves(amy, k, '我自己也想知道'), e = await rejects(amy.call('prepare_share', { ...price(k, '另收 80 元'), ...to(own) }), 'NOT_FOUND'), never = await rejects(amy.call('prepare_share', { ...price(k, '另收 80 元'), ...to('question_none') }), 'NOT_FOUND'); assert.equal(e.message, never.message)
  const owners = await leaves(lin, k, '只问所有者', { audience: 'owners' }); await rejects(amy.call('prepare_share', { ...price(k, '另收 80 元'), ...to(owners) }), 'NOT_FOUND')
  const fr = await leaves(lin, k, '法语的怎么收？', { language: 'fr' }); await no(amy, { ...price(k, '另收 80 元', { applicability: about(k, { languages: ['zh'] }) }), ...to(fr) }, 'PRECONDITION', /语言 fr/)
  await rejects(amy.call('prepare_share', { ...price(k, '另收 80 元'), ...to(id, 7) }), 'CONFLICT'); assert.equal(await versions(), before)
})
test('a rule that starts later, or has ended, is refused before the yes, with the way that is left', async () => {
  const lin = await someone(), k = kind(), id = await leaves(lin, k, '明年怎么收费？'), later = price(k, '另收 90 元'), before = await versions()
  const no = async (p: Obj, says: RegExp) => assert.match((await rejects(amy.call('prepare_share', { ...p, ...to(id) }), 'PRECONDITION')).message, says)
  await no({ ...later, payload: { ...later['payload'], valid_from: '2027-06-01T00:00:00+08:00' } }, /起才生效.*send_reply/); await no({ ...later, details: { ...later['details'], valid_until: '2026-12-01T00:00:00Z' } }, /有效期.*已经/)
  assert.equal(await versions(), before); assert.equal((await submit(amy, { ...later, payload: { ...later['payload'], valid_from: '2027-06-01T00:00:00+08:00' } })).status, 'in_use', 'alone it is kept as before')
  // It ran out between the preview and the yes: the question did not change, and nobody is told that it did.
  const p = await amy.call('prepare_share', { ...price(kind(), '另收 91 元', { details: { statement: '另收 91 元', source_basis: 'own_word', valid_until: new Date(w.clock.getTime() + 60_000).toISOString() } }), ...to(id) }); await amy.approve(p.intent_id); w.advance(2)
  const e = await rejects(amy.call('commit_share', { intent_id: p.intent_id }), 'CONFIRMATION_REQUIRED'); assert.match(e.message, /去掉 answers/); assert.doesNotMatch(e.message, /问题或你的权限/); assert.equal((await answers(id)).length, 0)
})
test('the version before cannot answer with a preview of ours, so going back begins with ending those', async () => {
  const lin = await someone(), k = kind(), id = await leaves(lin, k, '退回旧版以前要清掉的话'), p = await amy.call('prepare_share', { ...price(k, '另收 80 元'), ...to(id) }), plain = await amy.call('prepare_share', price(kind(), '另收 70 元')); await amy.approve(p.intent_id)
  const sql = /```sql\n-- end previews that answer a question\n([^`]*)```/.exec(readFileSync(new URL('../../docs/deploy.md', import.meta.url), 'utf8'))![1]!, out = await w.admin.query(sql) as unknown as { command: string; rowCount: number }[]
  assert.ok(out.find((r) => r.command === 'UPDATE')!.rowCount >= 1); assert.deepEqual((await traces(w, '退回旧版以前要清掉的话')).filter((t) => t === 'confirmations'), []); const state = async (i: string) => (await w.sql('SELECT status, payload IS NULL AS gone FROM confirmations WHERE id=$1', [i]))[0]
  assert.deepEqual(await state(p.intent_id), { status: 'cancelled', gone: true }); assert.deepEqual(await state(plain.intent_id), { status: 'pending', gone: false }); await assert.rejects(amy.call('commit_share', { intent_id: p.intent_id })); assert.equal((await row(id))['status'], 'waiting')
})
test('asked again after the question was taken back, the receipt does not go on to other questions', async () => {
  const lin = await someone(), yang = await someone(), k = kind(), id = await leaves(lin, k, '怎么收？'); await leaves(yang, k, '别人的，怎么收？'); const p = await amy.call('prepare_share', { ...price(k, '另收 80 元'), ...to(id) }); await amy.approve(p.intent_id); await amy.call('commit_share', { intent_id: p.intent_id })
  await lin.call('withdraw_question', { question_id: id }); const again = await amy.call('commit_share', { intent_id: p.intent_id }); assert.equal(again.answered, undefined); assert.equal(again.open_questions, undefined)
})
test('what happened to the question since then stops both, and the rule is not in force either', async () => {
  const lin = await someone()
  const start = async () => { const k = kind(), id = await leaves(lin, k, '这件事怎么收费？'), p = await amy.call('prepare_share', { ...price(k, '另收 80 元'), ...to(id) }); return { k, id, p, yes: () => amy.approve(p.intent_id) } }
  { const x = await start(); await x.yes(); await adds(lin, x.id, '补充：周末也算'); await nothing(amy, x.p.intent_id, x.id, await versions()) }
  { const x = await start(); await x.yes(); await (await desk(mei)).call('handle_question', { question_id: x.id, version: 1, action: 'claim' }); await nothing(amy, x.p.intent_id, x.id, await versions()) }
  { const x = await start(); await x.yes(); await answer(mei, x.id, 1, { outcome: 'no_conclusion', text: '还没有定' }); await nothing(amy, x.p.intent_id, x.id, await versions()) }
  { const x = await start(); await x.yes(); await lin.call('withdraw_question', { question_id: x.id }); await nothing(amy, x.p.intent_id, x.id, await versions()) }
  { const x = await start(); await x.yes(); await w.sql(`UPDATE orgs SET use_first=false WHERE id='studio'`); try { await nothing(amy, x.p.intent_id, x.id, await versions()) } finally { await w.sql(`UPDATE orgs SET use_first=true WHERE id='studio'`) } }
  { const x = await start(); await adds(lin, x.id, '补充：周末也算'); assert.match((await rejects(stillPossible(w.env, amy.user, 'studio', 'commit_share', x.p.intent_id), 'CONFIRMATION_REQUIRED')).message, /重新预览/, 'the page asks this before it takes the yes') }
  { const x = await start(); await x.yes(); await w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id='user_amy'`)
    try { const before = await versions(); await assert.rejects(amy.call('commit_share', { intent_id: x.p.intent_id })); assert.equal(await versions(), before); assert.equal((await answers(x.id)).length, 0) } finally { await w.sql(`UPDATE memberships SET permissions='{member,maintainer}' WHERE org_id='studio' AND user_id='user_amy'`) } }
})
test('a question that is taken back leaves no word in the preview that quoted it', async () => {
  const lin = await someone()
  const k = kind(), id = await leaves(lin, k, '这句虚构的话要全部清除'); await amy.call('prepare_share', { ...price(k, '另收 80 元'), ...to(id) }); assert.ok((await traces(w, '这句虚构的话要全部清除')).includes('confirmations'))
  await lin.call('withdraw_question', { question_id: id }); assert.deepEqual(await traces(w, '这句虚构的话要全部清除'), [])
})
test('nor in what is kept to answer a repeated call with, where the yes was to be said in the conversation: taken back, erased, or the asker gone', async () => {
  const only = async (sql: string) => w.sql(`UPDATE connections SET ${sql} WHERE id=$1`, [amy.principal.connectionId]); await only('chat_yes_at=now(), chat_steps_at=now()')
  const ends: Record<string, (s: Session, id: string) => Promise<unknown>> = {
    撤回: (s, id) => s.call('withdraw_question', { question_id: id }), 清除: async (_, id) => (await desk(mei)).confirmed('handle_question', { question_id: id, version: 1, action: 'erase' }),
    离开: async (s) => leaveHere(w.env, s.user, 'studio', (await viewLeaving(w.env, s.user, 'studio'))!.digest),
  }
  for (const [how, end] of Object.entries(ends)) {
    const lin = await someone(), k = kind(), words = `${how}以后不能再出现的虚构的话`, id = await leaves(lin, k, words), key = { idempotencyKey: `again-${how}` }
    const p = { ...share('skill', { title: `${k} 断行`, export_allowed: false, origin: undefined, applicability: about(k) }), ...to(id) }, x = await amy.call('prepare_share', p, key); assert.equal(x.status, 'yes_in_chat')
    assert.deepEqual(await traces(w, words), ['confirmations', 'question_events'], 'the preview is kept in one place'); const same = await amy.call('prepare_share', p, key); assert.equal(same.intent_id, x.intent_id); assert.deepEqual(same.preview, x.preview, 'and read from there')
    await end(lin, id); assert.deepEqual(await traces(w, words), [], how); assert.doesNotMatch(JSON.stringify(await amy.call('prepare_share', p, key).catch((e: Error) => e.message)), new RegExp(words))
  }
  // One's own text as well, once they do not want to share it.
  const own = '自己写的、后来不想留下的话', p = share('skill', { title: own, export_allowed: false, origin: undefined, applicability: about(kind()) }), x = await amy.call('prepare_share', p); assert.equal(x.status, 'yes_in_chat'); await amy.call('cancel_share', { intent_id: x.intent_id }); assert.deepEqual(await traces(w, own), [])
  await only('chat_yes_at=NULL, chat_steps_at=NULL')
})
test('a preview that is being used at the moment when its question is taken back is erased as soon as it is free', async () => {
  const lin = await someone(), k = kind(), words = '正在确认时撤回的虚构的话', id = await leaves(lin, k, words), p = await amy.call('prepare_share', { ...price(k, '另收 80 元'), ...to(id) }), busy = await w.admin.connect()
  try {
    await busy.query('BEGIN'); await busy.query('SELECT 1 FROM confirmations WHERE id=$1 FOR UPDATE', [p.intent_id])
    const gone = lin.call('withdraw_question', { question_id: id }); while ((await row(id))['status'] !== 'withdrawn') await new Promise((r) => setTimeout(r, 20))
    await busy.query('ROLLBACK'); await gone; assert.deepEqual(await traces(w, words), [])
  } finally { busy.release() }
})
test('a plain share closes nothing, and only tells whoever keeps the rules that such questions are open', async () => {
  const lin = await someone(), yang = await someone()
  const k = kind(), id = await leaves(lin, k, '普通单怎么收？'), fr = await leaves(lin, k, '法语单怎么收？', { language: 'fr' }), other = await leaves(lin, `${k}_x`, '别的事怎么收？')
  const done = await submit(amy, price(k, '另收 80 元', { applicability: about(k, { languages: ['zh'] }) })); assert.equal(done.answered, undefined); assert.deepEqual(done.open_questions.question_ids, [id]); assert.match(done.open_questions.how, /send_reply/); assert.doesNotMatch(JSON.stringify(done), /普通单怎么收/)
  for (const x of [id, fr, other]) assert.equal((await row(x))['status'], 'waiting')
  const k2 = kind(); await leaves(lin, k2, '断行怎么做？'); assert.equal((await submit(yang, share('skill', { title: `${k2} 断行`, export_allowed: false, origin: undefined, applicability: about(k2) }))).open_questions, undefined, 'a member is not told that somebody asked')
})
test('a keeper learns beside the preview that such a question is open, so that one yes settles both', async () => {
  const lin = await someone(), yang = await someone(), k = kind(), id = await leaves(lin, k, '普通单怎么收？'); await leaves(lin, k, '法语单怎么收？', { language: 'fr' })
  const text = price(k, '另收 80 元', { applicability: about(k, { languages: ['zh'] }) }), p = await amy.call('prepare_share', text)
  assert.deepEqual(p.open_questions.question_ids, [id]); assert.match(p.open_questions.how, /list_questions[^]*preview again with answers[^]*before/); assert.doesNotMatch(JSON.stringify(p), /普通单怎么收/)
  const both = await amy.call('prepare_share', { ...text, ...to(id), replaces_intent_id: p.intent_id }); assert.equal(both.open_questions, undefined, 'it is answered with this one')
  // Not to a member, and not where this yes puts nothing in force: then it could not answer anything.
  assert.equal((await yang.call('prepare_share', share('skill', { title: `${k} 收费`, export_allowed: false, origin: undefined, applicability: about(k) }))).open_questions, undefined)
  assert.equal((await amy.call('prepare_share', { ...text, title: '要先审批的', review_first: true })).open_questions, undefined)
})
test('only the question named is answered; the same words from somebody else stay open', async () => {
  const lin = await someone(), yang = await someone()
  const k = kind(), a = await leaves(lin, k, '同样的话：怎么收？'), b = await leaves(yang, k, '同样的话：怎么收？'), done = await both(amy, price(k, '另收 80 元'), a)
  assert.deepEqual(done['answered'].question_ids, [a]); assert.equal((await row(b))['status'], 'waiting'); const p = await amy.call('prepare_share', { ...next(price(k, ''), done['ref'], '另收 95 元'), ...to(a, (await row(a))['version']) }); assert.ok(p.preview.answers, 'an answer may be changed in the same way'); await amy.call('cancel_share', { intent_id: p.intent_id })
})
test('those dealt with together are all answered, and each asker hears only of their own', async () => {
  const lin = await someone(), yang = await someone()
  const k = kind(), a = await leaves(lin, k, '甲的话：怎么收？'), b = await leaves(yang, k, '乙的话：怎么收？'); await (await desk(amy)).confirmed('handle_question', { question_id: a, version: 1, action: 'merge', with_question_id: b, text: '同一件事' })
  const p = await amy.call('prepare_share', { ...price(k, '另收 80 元'), ...to(a, (await row(a))['version']) }); assert.deepEqual(p.preview.answers.together, ['乙的话：怎么收？']); await amy.approve(p.intent_id); await amy.call('commit_share', { intent_id: p.intent_id })
  for (const [s, id, others] of [[lin, a, b], [yang, b, a]] as const) { const all = await s.call('my_feedback_receipts'); assert.equal((await receipt(s, id))['status'], 'answered'); assert.ok(!JSON.stringify(all).includes(others)) }
})
test('a correction of an approved method can answer as well, by propose_change', async () => {
  const lin = await someone()
  const k = kind(), ref = await put(w, `${k.replace('_', '-')}@1`, { kind: 'skill', keeper: 'amy', title: `${k} 做法`, about: about(k) }), id = await leaves(lin, k, '这一步错了吗？')
  const c = { baseline_ref: ref, payload: { ...complete.skill.payload, steps: '先看起点，再看终点' }, details: complete.skill.details, counterexample: { input: '相邻两段', expected: '不重叠', observed: '重叠' }, expected_change: '改正比较方法', rollback_when: '又出现误报', regression_refs: [], rollback_ref: ref }
  const p = await amy.call('propose_change', { ...c, ...to(id) }); assert.ok(p.preview.answers); await amy.approve(p.intent_id); const done = await amy.call('commit_share', { intent_id: p.intent_id }); assert.equal((await receipt(lin, id))['ref'], done.ref)
})
test('the page shows the question beside the rule, asks once, and one press does both', async () => {
  const lin = await someone()
  const s = await startTestService(w)
  try {
    for (const [lang, title, only] of [['zh', '让它马上生效，并答复这个问题吗？', '答复只发给提出这个问题的人'], ['en', 'Put this in force and answer the question?', 'The answer goes only to the person who asked']] as const) {
      const k = kind(), id = await leaves(lin, k, '页面上的问题：怎么收？'), p = await amy.call('prepare_share', { ...price(k, '另收 80 元'), ...to(id) }), reader = await readerOf(s, lang)('amy'), page = await reader.open(`/confirm/${p.intent_id}`), text = main(page)
      assert.ok(text.includes(`<h1>${title}</h1>`), text.match(/<h1>.*?<\/h1>/)?.[0]); assert.ok(text.includes('页面上的问题：怎么收？')); assert.ok(text.includes(only)); assert.equal([...text.matchAll(/<button(?![^>]*class="[^"]*(?:plain|link))[^>]*>/g)].length, 1)
      const done = main(await reader.submit(page, { decision: 'approve' })); assert.match(done, lang === 'zh' ? /已经答复/ : /answered/); assert.equal((await row(id))['status'], 'answered')
    }
  } finally { await s.close() }
})
test('another agent of the same person cannot use the preview', async () => {
  const lin = await someone()
  const k = kind(), id = await leaves(lin, k, '换一个连接会怎样？'), p = await amy.call('prepare_share', { ...price(k, '另收 80 元'), ...to(id) }); await amy.approve(p.intent_id); await assert.rejects((await on('amy')).call('commit_share', { intent_id: p.intent_id })); assert.equal((await row(id))['status'], 'waiting')
})
test('while learning is switched off nothing is answered this way, before the preview and after it, and plain sharing goes on', async () => {
  const lin = await someone(), k = kind(), id = await leaves(lin, k, '关掉以后呢？'), p = await amy.call('prepare_share', { ...price(k, '另收 80 元'), ...to(id) }), was = await versions(); await amy.approve(p.intent_id).catch(() => null)
  w.env.orgLearning = 'off'
  try {
    await rejects(amy.call('commit_share', { intent_id: p.intent_id }), 'UNAVAILABLE'); assert.equal(await versions(), was); assert.equal((await row(id))['status'], 'waiting')
    await rejects(amy.call('prepare_share', { ...price(k, '另收 80 元'), ...to(id) }), 'UNAVAILABLE'); assert.equal((await submit(amy, price(k, '另收 80 元'))).open_questions, undefined)
  } finally { w.env.orgLearning = 'on' }
})
