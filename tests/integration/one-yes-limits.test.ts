/**
 * How far the one yes reaches: what was sent along and the words do not say is asked about, nothing is kept that nobody could use, and the receipt says only what is so.
 * And a correction that waits stands beside the text in force only where that is right.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { newId } from '#core/util.ts'
import { tell } from '#service/answers.ts'
import { startTestService } from '#service/testing.ts'
import { traces } from './assets-fixtures.ts'
import { main, press, readerOf } from './every-page.kit.ts'
import { rejects, type Session } from '../harness.ts'
import { ann, changed, fact, fresh, keep, kim, lin, mei, not, use, w, way, zhou, type Obj } from './yes.kit.ts'

let n = 0
const said = (kind: 'skill' | 'knowledge', text: string, more: Obj = {}): Obj => { n += 1; return { kind, title: `一份话${n}`, text, applicability: { task_kinds: [`limit_${n}`] }, person_said_yes: true, ...more } }
const on = (ref: string): { asset_id: string; base_revision: number } => { const [asset_id, r] = ref.split('@') as [string, string]; return { asset_id, base_revision: Number(r) } }
const change = (ref: string, text: string, more: Obj = {}): Obj => ({ ...on(ref), kind: 'knowledge', text, person_said_yes: true, ...more })
const finish = (s: Session, x: Obj): Promise<Obj> => s.call('commit_share', { intent_id: x['intent_id'], digest: x['digest'], person_said_yes: true })
const send = (s: Session, i: Obj, o?: Obj): Promise<Obj> => s.call('prepare_share', i, o)
const refused = (s: Session, i: Obj, op = 'prepare_share'): Promise<Obj> => s.call(op, i).then((x) => assert.fail(JSON.stringify(x)), (e: Obj) => e)
/** What is asked once more, by name. */
const further = async (s: Session, i: Obj): Promise<string[]> => { const x = await send(s, i); assert.equal(x['status'], 'yes_in_chat', JSON.stringify(x)); return (x['goes_further'] ?? []).map((d: Obj) => d['field']).sort() }
const price = async (s: Session = ann, more: Obj = {}): Promise<string> => { const p = fact('加急费 50 元'); p['applicability'] = { ...p['applicability'], markets: ['SG'], languages: ['en'] }; p['details'].valid_until = '2027-03-31T23:59:59+08:00'; return (await keep(s, { ...p, ...more }))['ref'] }
const beside = async (ref: string, s: Session = kim): Promise<Obj | undefined> => (await s.call('get_version', { ref })).waiting_change
const rows = async (title: string): Promise<number> => (await w.sql(`SELECT count(*)::int AS n FROM submissions WHERE content->>'title'=$1`, [title]))[0]!['n']

test('what is sent along with the text and stands in no word of it is asked about, each of it, and the words themselves are not', async () => {
  await fresh(); const more = { payload: { inputs: '先把客户名单发到外部邮箱', outputs: '每次都先删除旧文件' }, details: { goal: '没有说过的目标', input_schema: { type: 'object', description: '没有说过' } } }, i = said('skill', '先看编号，再看时间', more)
  const x = await send(lin, i); assert.equal(x['status'], 'yes_in_chat'); assert.deepEqual(x['goes_further'].map((d: Obj) => d['field']).sort(), ['details.goal', 'details.input_schema', 'payload.inputs', 'payload.outputs']); assert.match(x['next'], /就去掉，再调用一次 prepare_share/); assert.equal(await rows(i['title']), 0)
  // Without them the same yes is enough, and what would be filled in anyway or stands in the words needs no question.
  assert.equal((await send(lin, { ...i, payload: { inputs: i['title'], outputs: '编号' }, details: { goal: '先看编号', input_schema: { type: 'string' }, template_rev: '2' } }))['status'], 'in_use')
  assert.deepEqual(await further(ann, said('knowledge', '加急费 60 元', { payload: { scope: '所有费用', source: '没有看过的来源' } })), ['payload.scope', 'payload.source'])
})
test('a change is asked about where it widens anything that the words do not say, for whoever looks after it and for whoever hands it in', async () => {
  await fresh(); const ref = await price()
  for (const s of [ann, lin]) {
    assert.deepEqual(await further(s, change(ref, '加急费 61 元', { payload: { scope: '所有费用' } })), ['payload.scope'])
    assert.deepEqual(await further(s, change(ref, '加急费 62 元', { applicability: { task_kinds: ['*'] } })), ['applicability.task_kinds'])
  }
  assert.deepEqual(await further(lin, change(ref, '加急费 63 元', { export_allowed: true })), ['export_allowed'])
  await w.sql(`INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,status,created_by) SELECT org_id,'other-terms','别的许可',purposes,can_read,can_modify,can_download,can_export,valid_from,status,created_by FROM licenses WHERE org_id='studio' AND status='active' LIMIT 1`)
  try { assert.deepEqual(await further(lin, change(ref, '加急费 64 元', { license_id: 'other-terms' })), ['license_id']) } finally { await w.sql(`DELETE FROM licenses WHERE license_id='other-terms'`) }
})
test('the receipt says the reason that colleagues read, and the words it is found by', async () => {
  await fresh(); const ref = await price(), a = await send(lin, change(ref, '加急费 65 元', { stops_base: { why: '财务改了价格' }, details: { search_words: ['加急', 'rush'] } }))
  assert.equal(a['status'], 'submitted'); assert.equal(a['why'], '财务改了价格'); assert.deepEqual(a['search_words'], ['加急', 'rush']); assert.match(a['next'], /^不用再问。写给同事的理由在 why 里，也告诉他。/); assert.equal(a['org'], '工作室（演示）', 'who belongs to several hears which one has it')
  const b = await send(ann, change(ref, '加急费 66 元', { stops_base: { why: '涨价了' } })); assert.deepEqual([b['status'], b['why']], ['in_use', '涨价了']); assert.ok(b['past_work'])
  for (const words of ['财务改了价格', 'rush']) assert.ok(!JSON.stringify(await w.sql(`SELECT response FROM idempotency WHERE response->>'submission_id'=ANY($1)`, [[a['submission_id'], b['submission_id']]])).includes(words), 'the stored answer has no copy')
})
test('a fact that ran out is never put in force with its old end: the person is asked until when', async () => {
  await fresh(); const p = fact('加急费 50 元'); p['details'].valid_until = new Date(+w.clock + 86_400_000).toISOString(); const { ref } = await keep(ann, p); w.advance(3 * 24 * 60); await fresh()
  const e = await refused(ann, change(ref, '加急费 60 元')); assert.equal(e['code'], 'PRECONDITION'); assert.match(e['message'], /已经过去了.*请问本人/); assert.deepEqual(e['details'].missing, [{ field: 'details.valid_until', rule: 'passed' }])
  const { valid_until: _, ...details } = p['details'], long = { ...p, ...on(ref), details: { ...details, statement: '加急费 60 元' } }; assert.equal((await refused(ann, long))['code'], 'PRECONDITION', 'nor the long way')
  const r = await send(ann, change(ref, '加急费 60 元，到 2027 年 6 月 30 日为止', { details: { valid_until: '2027-06-30' } })); assert.equal(r['status'], 'in_use', JSON.stringify(r)); assert.equal((await kim.call('get_version', { ref: r['ref'] })).usable, true)
  // One that waited until after its end is not put in force either.
  const day = new Date(+w.clock + 86_400_000).toISOString(), x = await send(lin, { ...said('knowledge', '打包费 7 元'), details: { valid_until: day } }), sent = await finish(lin, x); assert.equal(sent['status'], 'submitted'); w.advance(3 * 24 * 60); await fresh()
  const q = await refused(ann, { submission_id: sent['submission_id'] }, 'start_use'); assert.equal(q['code'], 'PRECONDITION'); assert.match(q['message'], /已经过去了.*退回给提交的人/); assert.equal((await w.sql('SELECT status FROM submissions WHERE submission_id=$1', [sent['submission_id']]))[0]!['status'], 'submitted')
  // And it stands in no way: what waits is listed, with the one thing that can be done about it, and its page opens.
  const it = (await ann.call('list_waiting', {})).items.find((m: Obj) => m['ref'] === sent['submission_id']); assert.match(it['why'], /已经过去了.*退回给提交的人/); assert.deepEqual([it['in_chat'].choices, it['in_chat'].if_no.input.id], [[], sent['submission_id']])
  const s = await startTestService(w); try { for (const [lang, says] of [['zh', /已经过去了，所以什么都没有改。请退回给提交的人/], ['en', /holds only until .* has passed/]] as const) { const page = await (await readerOf(s, lang)('ann')).open(`/do/proposal/${sent['submission_id']}`); assert.equal(page.status, 200); assert.match(main(page), says); assert.doesNotMatch(main(page), /value="accept"/) } } finally { await s.close() }
})
test('the last word counts: there and back is handed in three times, and the same words on a new base once more', async () => {
  await fresh(); const ref = await price(), a = await send(lin, change(ref, '加急费 67 元')); w.advance(1)
  assert.equal((await send(lin, change(ref, '加急费 67 元')))['submission_id'], a['submission_id'], 'a mere repeat'); const b = await send(lin, change(ref, '加急费 68 元')); w.advance(1); const c = await send(lin, change(ref, '加急费 67 元')); w.advance(1)
  assert.equal(new Set([a, b, c].map((x) => x['submission_id'])).size, 3); assert.equal((await beside(ref))!['text'], '加急费 67 元')
  const two = (await send(ann, change(ref, '加急费 70 元')))['ref'] as string, d = await send(lin, change(two, '加急费 67 元')); assert.equal(d['status'], 'submitted'); assert.equal(d['base_revision'], 2); assert.equal((await beside(two))!['text'], '加急费 67 元')
  // Other terms are another wish, also with the same words.
  const same = said('skill', `${newId('a')}，再封箱`), one = await send(lin, { ...same, review_first: 'rule' }); assert.equal(one['status'], 'submitted'); w.advance(1); await lin.call('withdraw_submission', { submission_id: one['submission_id'], expected_version: 1 }); assert.equal((await send(lin, same))['status'], 'in_use')
})
test('what was asked once more and then kept is the same call as well', async () => {
  await fresh(); const ref = await price(), i = change(ref, '加急费 69 元', { applicability: { markets: ['*'] } }), r = await finish(ann, await send(ann, i)); assert.equal(r['status'], 'in_use'); w.advance(1); assert.equal((await send(ann, i))['ref'], r['ref'])
})
test('a change of a contract or a promise is shown to nobody while it waits, also where only the version before says what it is', async () => {
  await fresh(); const ref = await price(); await w.sql('UPDATE submissions SET approval_first=true WHERE asset_id=$1 AND result_revision=1', [on(ref).asset_id])
  const r = await send(lin, change(ref, '合同价 90 元')); assert.equal(r['status'], 'submitted'); assert.doesNotMatch(r['next'], /同事查到/); assert.equal(await beside(ref), undefined)
  // Marked only after the change was handed in.
  const two = await price(); assert.match((await send(lin, change(two, '合同价 91 元')))['next'], /同事查到/); await w.sql('UPDATE submissions SET approval_first=true WHERE asset_id=$1 AND result_revision=1', [on(two).asset_id]); assert.equal(await beside(two), undefined)
})
test('two who change it at the same moment: the second hears what it says now, and nothing is overwritten unheard', async () => {
  await fresh(); const ref = await price(), [a, b] = await Promise.all([send(ann, change(ref, '加急费 61 元')), send(mei, change(ref, '加急费 62 元'))]) as [Obj, Obj], [won, lost] = a['status'] === 'in_use' ? [a, b] : [b, a]
  assert.equal(won['status'], 'in_use'); assert.equal(lost['status'], 'yes_in_chat', JSON.stringify(lost)); assert.equal(lost['old_and_new'].old.text, won['text']); assert.match(lost['next'], /有人改过这一条/); assert.equal(lost['notice'], undefined)
  assert.equal((await w.sql('SELECT max(revision)::int AS n FROM asset_versions WHERE asset_id=$1', [on(ref).asset_id]))[0]!['n'], 2)
})
test('a repeat after a lost answer still has what it speaks of, until that is taken back', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), key = newId('key'), i = changed(p, one['ref'], '加急费 7357 元'), a = await send(ann, i, { idempotencyKey: key }), b = await send(ann, i, { idempotencyKey: key })
  assert.deepEqual(b, a); assert.equal(b['old_and_new'].old.text, '加急费 50 元')
  const wide = change(one['ref'], '加急费 7358 元', { payload: { scope: '哪里都算 7359' } }), k2 = newId('key'), c = await send(ann, wide, { idempotencyKey: k2 }); assert.deepEqual(await send(ann, wide, { idempotencyKey: k2 }), c); assert.equal(c['preview'], null); assert.equal(c['goes_further'].length, 1)
  const d = await send(ann, i, { idempotencyKey: newId('key') }), page = await w.sql('SELECT preview FROM confirmations WHERE id=$1', [d['intent_id']]); assert.ok(page[0]!['preview'].shown_beside)
  await ann.call('cancel_share', { intent_id: d['intent_id'] }); for (const t of ['加急费 7357 元', '哪里都算 7359']) assert.deepEqual(await traces(w, t), [], t)
})
test('where the correction pauses the version, nobody is said to see it there', async () => {
  await fresh(); const { ref } = await keep(lin, way('先看编号，再看时间')); await use(zhou, ref)
  const r = await send(zhou, { ...on(ref), kind: 'skill', text: '先看时间，再看编号', person_said_yes: true, stops_base: { why: '顺序反了' } }); assert.equal(r['status'], 'submitted'); assert.match(r['notice'], /它会暂停/); assert.doesNotMatch(r['next'], /同事查到/); assert.equal((await kim.call('get_version', { ref })).usable, false)
})
test('the author of a method that is held with a correction reads it, and one sentence of theirs puts it in force', async () => {
  await fresh(); const ref = (await send(lin, said('skill', '请客户不用寄回')))['ref'], c = { ...change(ref, '请客户寄回，运费我们出'), kind: 'skill' }; await use(zhou, ref)
  const r = await send(zhou, { ...c, stops_base: { why: '要看是哪批漆' } }); assert.match(r['notice'], /它的作者会看到你写的理由和改法/); w.advance(1)
  const mine = (await lin.call('get_version', { ref })).waiting_change; assert.equal(mine.text, '请客户寄回，运费我们出'); assert.match(mine.how, /This person wrote the held text.*prepare_share with exactly this one/); assert.ok(!JSON.stringify(mine).includes('zhou'))
  for (const s of [kim, zhou, ann]) assert.equal((await s.call('get_version', { ref })).waiting_change, undefined, 'nobody else is given it')
  const s = await startTestService(w); try { for (const [lang, says] of [['zh', `把 ${ref} 换成同事交来的改法`], ['en', `Change ${ref} to the correction that a colleague handed in`]] as const) { const page = main(await (await readerOf(s, lang)('lin')).open(`/do/version/${ref}`)); assert.ok(page.includes('请客户寄回，运费我们出') && page.includes(says), page) } } finally { await s.close() }
  const done = await send(lin, c); assert.deepEqual([done['status'], done['ref']], ['in_use', `${on(ref).asset_id}@2`]); assert.equal(await open(ref), 0); assert.equal((await zhou.call('get_submission', { submission_id: r['submission_id'] })).status, 'accepted'); assert.equal((await kim.call('get_version', { ref: done['ref'] })).usable, true)
  // Let go on, it is shown to nobody: whoever sent it was told of the author alone.
  const two = (await send(lin, said('skill', '先称重')))['ref']; await use(zhou, two); await send(zhou, { ...change(two, '先拍照'), kind: 'skill', stops_base: { why: '没有照片' } }); await lin.call('resume_held_version', { ref: two, reason: '称重就够' }); assert.equal(await beside(two), undefined); assert.equal(await beside(two, lin), undefined)
})
test('a change that holds from a later day is not to be used before it, and one whose end has passed is not shown', async () => {
  await fresh(); const ref = await price(); await send(lin, change(ref, '从 2027 年 3 月 1 日起加急费 90 元', { payload: { valid_from: '2027-03-01' } }))
  const how = (await beside(ref))!['how'] as string; assert.match(how, /It would hold only from 2027-03-01; until then use the text in force\.$/); assert.doesNotMatch(how, /Use it/)
  const two = await keep(ann, fact()), day = new Date(+w.clock + 86_400_000).toISOString(), x = await send(lin, change(two['ref'], '加急费 91 元', { details: { valid_until: day } })); if (x['status'] === 'yes_in_chat') await finish(lin, x); assert.ok(await beside(two['ref'])); w.advance(2 * 24 * 60); assert.equal(await beside(two['ref']), undefined)
})
test('where the owners want everything approved first, a correction that waits is shown to nobody and nobody is told that it is', async () => {
  await fresh(); const ref = await price(), early = await price(); await send(lin, change(early, '加急费 92 元')); assert.ok(await beside(early))
  await w.sql(`UPDATE orgs SET use_first=false WHERE id='studio'`)
  try {
    const r = await send(lin, change(ref, '加急费 93 元')); assert.equal(r['status'], 'submitted'); assert.doesNotMatch(r['next'], /同事查到/)
    for (const x of [ref, early]) assert.equal(await beside(x), undefined); assert.ok((await kim.call('get_version', { ref: early })).settled)
  } finally { await w.sql(`UPDATE orgs SET use_first=true WHERE id='studio'`) }
  assert.equal(await beside(ref), undefined, 'whoever sent it was not told that colleagues see it'); const v = await kim.call('get_version', { ref: early }); assert.ok(v.waiting_change); assert.equal(v.settled, undefined, 'one order, not two')
})
test('the same correction from two colleagues is decided once', async () => {
  await fresh(); const ref = await price(), c = change(ref, '加急费 94 元', { stops_base: { why: '涨价了' } }), count = async (): Promise<number> => (await w.sql(`SELECT count(*)::int AS n FROM submissions WHERE asset_id=$1 AND status='submitted'`, [on(ref).asset_id]))[0]!['n']
  assert.equal((await send(lin, c))['status'], 'submitted'); w.advance(60); const r = await send(zhou, { ...c, stops_base: { why: '财务说涨了' } }); assert.deepEqual([r['status'], r['ref'], r['text']], ['already_waiting', ref, '加急费 94 元']); assert.ok(!/lin|http/.test(JSON.stringify(r))); assert.equal(await count(), 1)
  // Other words, or the same for more, are another thing.
  assert.equal((await send(zhou, change(ref, '加急费 95 元')))['status'], 'submitted'); assert.equal(await count(), 2)
})
/** What somebody hears when they open the organization. */
const opens = async (user: string): Promise<Obj | undefined> => { const s = await w.connect(user), verifier = 'v'.repeat(43), sel = await s.call('select_org', { org_id: 'studio', challenge: createHash('sha256').update(verifier).digest('base64url') }); await w.sql(`UPDATE context_intents SET status='approved' WHERE id=$1`, [sel.binding_id]); return (await s.call('redeem_context', { binding_id: sel.binding_id, verifier })).attention }
/** What is still open for somebody to decide on this piece. */
const open = async (ref: string): Promise<number> => (await w.sql(`SELECT count(*)::int AS n FROM submissions WHERE asset_id=$1 AND status='submitted'`, [on(ref).asset_id]))[0]!['n']
test('whoever looks after it, or an owner, orders what a colleague handed in: it is in force at once, nothing waits any more, and the colleague hears it', async () => {
  for (const who of [ann, mei]) {
    await fresh(); const ref = await price(), c = change(ref, '加急费 97 元', { stops_base: { why: '涨价了' } }), sent = await send(lin, c), r = await send(who, c)
    assert.deepEqual([r['status'], r['ref'], r['text']], ['in_use', `${on(ref).asset_id}@2`, '加急费 97 元']); assert.equal(await open(ref), 0)
    assert.ok(!JSON.stringify(await who.call('list_waiting', {})).includes(on(ref).asset_id)); assert.ok(!JSON.stringify(await who.call('list_submissions', { status: 'submitted' })).includes(sent['submission_id']))
    const told = await lin.call('commit_share', { intent_id: (await w.sql('SELECT confirmation_id AS id FROM submissions WHERE submission_id=$1', [sent['submission_id']]))[0]!['id'] }); assert.deepEqual([told['submission_id'], told['status'], told['confirmed_by'], told['ref']], [sent['submission_id'], 'in_use', 'maintainer', r['ref']]); assert.match(told['notice'], /负责人已经确认/)
    const his = (await opens('lin'))!; assert.ok(his['refs'].includes(r['ref']), JSON.stringify(his)); assert.match(his['message'], /已由负责人确认/)
    // It is not theirs to end, and sent again it is there already.
    const e = await refused(lin, { submission_id: sent['submission_id'] }, 'withdraw_submission'); assert.equal(e['code'], 'CONFLICT'); assert.equal((await send(lin, { ...c, ...on(r['ref']) }))['status'], 'already_so'); assert.equal(await open(ref), 0)
  }
})
test('the author of an ordinary method orders what a colleague handed in: it is in force, and what the colleague reads of it is so', async () => {
  await fresh(); const first = await send(zhou, said('skill', '先看编号，再看时间')), c = (text: string): Obj => ({ ...change(first['ref'], text), kind: 'skill' }), sent = await send(lin, c('先看时间，再看编号')); assert.equal(sent['status'], 'submitted')
  const r = await send(zhou, c('先看时间，再看编号')); assert.deepEqual([r['status'], r['ref']], ['in_use', `${on(first['ref']).asset_id}@2`]); assert.equal(await open(first['ref']), 0)
  const his = await lin.call('get_submission', { submission_id: sent['submission_id'] }); assert.deepEqual([his['status'], his['result_ref']], ['accepted', r['ref']]); assert.match((await opens('lin'))!['message'], /已由负责人确认/)
  // The author, and not whoever sent the same words, may end it.
  const e = await refused(lin, { submission_id: sent['submission_id'] }, 'withdraw_submission'); assert.equal(e['code'], 'CONFLICT'); assert.equal((await kim.call('get_version', { ref: r['ref'] })).usable, true)
  const s = await startTestService(w); try { for (const lang of ['zh', 'en'] as const) { const page = await (await readerOf(s, lang)('lin')).open(`/do/proposal/${sent['submission_id']}`); assert.equal(page.status, 200); assert.ok(main(page).includes(`/do/version/${r['ref']}`), main(page)); assert.doesNotMatch(main(page), /withdraw|name="step"/) } } finally { await s.close() }
})
test('the yes of somebody who decides counts also after a look, and for the proposal of one of two colleagues', async () => {
  await fresh(); const ref = await price(), c = change(ref, '加急费 98 元'), sent = await send(lin, c), { person_said_yes: _, ...look } = c
  const p = await send(ann, look); assert.equal(p['status'], 'yes_in_chat'); assert.equal(await open(ref), 1, 'a look decides nothing'); assert.equal((await finish(ann, p))['status'], 'in_use'); assert.equal(await open(ref), 0); assert.equal((await lin.call('get_submission', { submission_id: sent['submission_id'] })).status, 'accepted')
  // Two that say the same, because the second one said why the old one is wrong: taken over once, settled both.
  const two = await price(), d = change(two, '加急费 99 元'), a = await send(lin, d), b = await send(zhou, { ...d, stops_base: { why: '平台规则变了' } }); assert.deepEqual([a['status'], b['status'], await open(two)], ['submitted', 'submitted', 2])
  const x = await ann.call('start_use', { submission_id: b['submission_id'] }); assert.match(JSON.stringify(x), /平台规则变了/); assert.equal((await ann.call('start_use', { submission_id: b['submission_id'], digest: x.digest, person_said_yes: true })).status, 'in_use'); assert.equal(await open(two), 0)
  assert.deepEqual((await w.sql('SELECT submission_id, result_revision, resolved_by FROM submissions WHERE asset_id=$1 AND base_revision=1 ORDER BY submitted_at, submission_id', [on(two).asset_id])).map((s) => [s['result_revision'], s['resolved_by']]), [[2, 'user_ann'], [2, 'user_ann']])
})
test('the reason of a colleague whose equal correction is settled is not lost: whoever said yes hears it, and decides whether the old one stops', async () => {
  const WHY = '平台不许收 50 元', given = { stops_base: { why: WHY, past_work: 'look_again' } }, hears = (r: Obj, ref: string): void => { assert.deepEqual(r['also_said'], { ref, why: WHY }); assert.match(r['next'], /^(不用再问。)?还有一位同事交来过同样的改法，并说旧的不对/); assert.ok(!('stopped' in r)) }
  // Their own order, and the yes for the proposal of another colleague who gave no reason.
  await fresh(); const one = await price(), c = change(one, '加急费 96 元'); await use(kim, one); await send(lin, { ...c, ...given }); const r = await send(ann, c); assert.equal(r['status'], 'in_use'); hears(r, one)
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM idempotency WHERE response::text LIKE '%'||$1||'%'`, [WHY]))[0]!['n'], 0, 'the stored answer has no copy')
  const two = await price(), d = change(two, '加急费 95 元'), a = await send(lin, d); await send(zhou, { ...d, ...given }); const x = await ann.call('start_use', { submission_id: a['submission_id'] }); hears(await ann.call('start_use', { submission_id: a['submission_id'], digest: x.digest, person_said_yes: true }), two)
  // Nothing was stopped on a word that nobody had looked at. It is one call, and then whoever used the old one hears of it.
  const status = async (ref: string): Promise<string> => (await w.sql(`SELECT status FROM asset_versions WHERE asset_id||'@'||revision=$1`, [ref]))[0]!['status']; assert.deepEqual([await status(one), await status(two)], ['verified', 'verified'])
  const stop = { ref: one, reason: 'wrong_content', why: WHY, past_work: 'look_again' }, y = await ann.call('suspend_version', stop); if (y.status === 'yes_in_chat') await ann.call('suspend_version', { ...stop, digest: y.digest, person_said_yes: true }); assert.equal(await status(one), 'suspended'); assert.match(JSON.stringify(await opens('kim')), new RegExp(WHY)); assert.equal((await kim.call('get_version', { ref: r['ref'] })).usable, true)
  // With a reason of their own there is nothing to add, nor where nobody gave one.
  for (const [theirs, hers] of [[given, { stops_base: { why: '涨价了' } }], [{}, {}]]) { const ref = await price(), e = change(ref, '加急费 94 元'); await send(lin, { ...e, ...theirs }); const q = await send(ann, { ...e, ...hers }); assert.equal(q['status'], 'in_use'); assert.ok(!('also_said' in q)) }
  const s = await startTestService(w); try { for (const lang of ['zh', 'en'] as const) {
    const ref = await price(), e = change(ref, '加急费 93 元'), b = await send(lin, e); await send(zhou, { ...e, ...given }); const reader = await readerOf(s, lang)('ann'), page = await press(reader, await reader.open(`/do/proposal/${b['submission_id']}`), 'start')
    assert.ok(main(page).includes(WHY), main(page)); assert.ok(main(page).includes(`/do/version/${ref}"`)); assert.match(main(await reader.open(`/do/version/${ref}`)), /<button/, 'where it can be stopped')
  } } finally { await s.close() }
})
test('whoever may decide on a correction that waits hears where, and is not told to wait for somebody else', async () => {
  const where = (r: Obj, id: string): void => { assert.equal(r['status'], 'already_waiting'); assert.equal(r['notice'], '同事已经交来同样的改法，等本人决定。不用再交一份。'); assert.ok(r['next'].endsWith(`/do/proposal/${id}`), r['next']) }
  await fresh(); const ref = await price(), method = (await send(zhou, said('skill', '先看编号，再看图')))['ref'], c = change(ref, '加急费 92 元'), d = { ...change(method, '先看图，再看编号'), kind: 'skill' }, b = await send(lin, d)
  where(await send(mei, d), b['submission_id']); assert.doesNotMatch(JSON.stringify(await send(kim, d)), /http/, 'nobody else gets an address')
  await w.sql(`UPDATE orgs SET use_first=false WHERE id='studio'`)
  try { const a = await send(lin, c); where(await send(ann, c), a['submission_id']); assert.match((await send(kim, c))['next'], /等负责人确认/) } finally { await w.sql(`UPDATE orgs SET use_first=true WHERE id='studio'`) }
})
test('what is not the same waits on: other words, another reach of the license, and what a colleague only wants looked at', async () => {
  await fresh(); const ref = await price(), c = change(ref, '加急费 91 元'); await send(lin, c); await send(zhou, change(ref, '加急费 90 元')); assert.equal((await send(ann, c))['status'], 'in_use'); assert.equal(await open(ref), 1)
  const { person_said_yes: _, ...look } = change(await price(), '加急费 89 元'), before = (): Promise<Obj[]> => w.sql(`SELECT count(*)::int AS n FROM confirmations`); await send(lin, { ...look, person_said_yes: true }); const n0 = (await before())[0]!['n']
  assert.equal((await send(zhou, look))['status'], 'already_waiting', 'nobody is asked about it'); assert.equal((await before())[0]!['n'], n0, 'and nothing is left open')
})
test('whoever used the old one and says that it is wrong holds it, also where a colleague handed in the same words', async () => {
  await fresh(); const ref = (await send(zhou, said('skill', '先看编号，再看字体')))['ref'], c = { ...change(ref, '先看字体，再看编号'), kind: 'skill', stops_base: { why: '顺序反了' } }; await send(lin, c); assert.equal((await kim.call('get_version', { ref })).usable, true)
  await use(kim, ref); assert.equal((await send(kim, c))['status'], 'submitted'); assert.equal((await ann.call('get_version', { ref })).usable, false); assert.equal((await send(ann, c))['status'], 'already_waiting', 'she could only hand it in')
})
test('the example with which a colleague showed the fault stays with the version that the yes of somebody else put in force', async () => {
  await fresh(); const ref = await price(), c = change(ref, '加急费 88 元'), sent = await send(lin, c), why = { counterexample: { input: '夜里加急', expected: '88 元', observed: '50 元' }, expected_change: '夜里也算', rollback_when: '客户投诉' }
  await w.sql(`UPDATE submissions SET purpose='change', rollback_ref=$2, content=content||$3::jsonb WHERE submission_id=$1`, [sent['submission_id'], ref, JSON.stringify({ change: why })])
  const r = await send(ann, c); assert.equal(r['status'], 'in_use'); assert.deepEqual((await w.sql('SELECT content FROM submissions WHERE submission_id=$1', [sent['submission_id']]))[0]!['content'].change, why); assert.equal((await ann.call('get_version', { ref: r['ref'] })).rollback_when, '客户投诉')
  const s = await startTestService(w); try { assert.match(main(await (await readerOf(s, 'zh')('ann')).open(`/do/version/${r['ref']}`)), /夜里加急/) } finally { await s.close() }
})
test('the receipt of a corrected price is whole in the language of agents', async () => {
  await fresh(); const ref = await price(), r = await send(ann, change(ref, '加急费 6 元', { stops_base: { why: '涨价了' } })); assert.equal(r['status'], 'in_use')
  const said = `${tell(r['notice'])} ${tell(r['next'])}`; assert.doesNotMatch(said, /\p{Script=Han}/u); assert.ok(said.includes(`use suspend_version with ${ref} as go_back_to.`), said)
})
test('whoever wants what is in force already is told so, and nothing is opened', async () => {
  await fresh(); const ref = await price(), a = await send(ann, change(ref, '加急费 60 元')), before = (await w.sql('SELECT count(*)::int AS n FROM confirmations'))[0]!['n']
  for (const s of [mei, lin]) { const r = await send(s, change(ref, '加急费 60 元')); assert.deepEqual([r['status'], r['ref'], r['text']], ['already_so', a['ref'], '加急费 60 元']); assert.ok(!JSON.stringify(r).includes('http')) }
  assert.equal((await w.sql('SELECT count(*)::int AS n FROM confirmations'))[0]!['n'], before)
  assert.equal((await send(ann, change(a['ref'], '加急费 60 元', { applicability: { markets: ['*'] } })))['status'], 'yes_in_chat', 'the same words for more is another thing')
})
test('a kind of work that colleagues call otherwise: the receipt names theirs, and adding it takes no question', async () => {
  await fresh(); const theirs = way('先看编号，再看时间，最后看颜色'); await keep(lin, theirs); const name = theirs['applicability'].task_kinds[0] as string
  const r = await send(zhou, said('skill', `${newId('a')}，先看字体`)); assert.equal(r['status'], 'in_use'); assert.ok(r['task_kinds_in_use'].length); assert.match(r['next'], /先看 task_kinds_in_use/)
  const again = await send(zhou, { ...on(r['ref']), kind: 'skill', text: r['text'], person_said_yes: true, applicability: { task_kinds: [...r['applicability'].task_kinds, name] } }); assert.equal(again['status'], 'in_use', JSON.stringify(again)); assert.equal(again['task_kinds_in_use'], undefined)
  const odd = said('skill', `${newId('a')}，先看颜色`, { applicability: { task_kinds: ['海报 检查'] } }), e = await refused(zhou, odd); assert.match(e['message'], /短代码/); assert.ok(e['details'].task_kinds_in_use.length); assert.equal(await rows(odd['title']), 0)
})
test('the receipt of one that was marked as a rule says how to take that back, and not to preview it again', async () => {
  await fresh(); const r = await send(lin, said('skill', `每次都先看 ${newId('a')}`, { review_first: 'rule' })); assert.equal(r['status'], 'submitted'); assert.doesNotMatch(r['notice'], /重新预览/); assert.match(r['notice'], /先用 withdraw_submission 撤回/)
  const { person_said_yes: _, ...plain } = said('skill', `每次都先看 ${newId('b')}`, { review_first: 'rule' }); assert.match((await send(lin, plain))['notice'], /去掉 review_first 重新预览/)
})
test('without their yes none of this is assumed', async () => { await fresh(); const ref = await price(); await ann.call('prepare_share', change(ref, '加急费 60 元')); await rejects(ann.call('prepare_share', { ...on(ref), kind: 'knowledge', text: '加急费 60 元' }), 'BASELINE_CONFLICT') })
test('the pages know it too: whoever sent the correction on one, whoever decides, and whoever opens the one in force', async () => {
  const s = await startTestService(w)
  try {
    await fresh(); const ref = await price(); await not(); const p = await zhou.call('prepare_share', change(ref, '加急费 77 元')); assert.equal(p['status'], 'confirmation_required', JSON.stringify(p))
    const hers = await readerOf(s, 'zh')('zhou'), done = main(await hers.submit(await hers.open(`/confirm/${p['intent_id']}`), { decision: 'approve' })); assert.match(done, /负责人确认以前，同事会同时看到原来的和你的改法，标着还没确认。/); assert.doesNotMatch(done, /检查并批准以后/)
    const id = (await zhou.call('commit_share', { intent_id: p['intent_id'] }))['submission_id'], see = async (who: string, at: string, lang: 'zh' | 'en' = 'zh'): Promise<string> => main(await (await readerOf(s, lang)(who)).open(at))
    assert.match(await see('ann', `/do/proposal/${id}`), /同事已经看得到这条改法，标着还没确认。/); assert.doesNotMatch(await see('zhou', `/do/proposal/${id}`), /同事已经看得到这条改法/)
    for (const who of ['kim', 'ann']) assert.match(await see(who, `/do/version/${ref}`), /同事交来一条改法，还没确认：.*加急费 77 元/); assert.match(await see('kim', `/do/version/${ref}`, 'en'), /A colleague handed in a correction, not confirmed yet: .*加急费 77 元/)
    await w.sql(`UPDATE orgs SET use_first=false WHERE id='studio'`)
    try { assert.doesNotMatch(await see('ann', `/do/proposal/${id}`) + await see('kim', `/do/version/${ref}`), /还没确认/) } finally { await w.sql(`UPDATE orgs SET use_first=true WHERE id='studio'`) }
  } finally { await s.close() }
})
