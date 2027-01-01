/**
 * What two reviewers missed around the yes in the conversation: how to say no, what two rules that contradict each other ask of whom, how a mistake is taken back later, and what is said twice or not at all.
 * Each of these failed before it was repaired.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { put } from './assets-fixtures.ts'
import { rejects, type Session } from '../harness.ts'
import { ann, ask, changed, fact, fresh, keep, kim, lin, made, mei, noPage, not, row, usable, use, w, yes, zhou, type Obj } from './yes.kit.ts'

w.env.orgLearning = 'on'; await w.sql(`UPDATE orgs SET auto_suggest=true, ask_colleagues=true`)
const items = async (s: Session, more: Obj = {}): Promise<Obj[]> => (await s.call('list_waiting', { limit: 50, ...more })).items
const item = async (s: Session, ref: string): Promise<Obj> => (await items(s)).find((x) => x['ref'] === ref)!
const suggest = (s: Session): Promise<Obj> => s.call('suggest_assets', { task_kind: 'nothing_like_it', explicit: true })
const undo = (ref: string, back: string, more: Obj = {}): Obj => ({ ref, reason: 'wrong_content', why: '选错了', go_back_to: back, ...more })
/** A rule approved long ago that ann looks after, and what lin says against it under another title. */
const against = async (keeper = 'ann', said = '加急费 80 元'): Promise<{ old: string; p: Obj }> => { const p = fact('加急费 50 元'), old = await put(w, `against-${made()}@1`, { kind: 'knowledge', keeper, title: p['title'], payload: p['payload'], details: p['details'], about: p['applicability'] }); return { old, p: { ...p, title: `新口径${made()}`, details: { statement: said, source_basis: 'own_word' } } } }

test('a correction in the list says how to say no as well as yes', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), sent = await keep(lin, changed(p, one['ref'], '加急费 80 元')), x = await item(ann, sent['submission_id']), no = x['in_chat'].if_no
  assert.deepEqual(no, { run: 'send_reply', input: { to: 'proposal', id: sent['submission_id'], version: 1 } }); assert.match((await ann.call('list_waiting', { limit: 50 }))['in_chat_how'], /if_no/)
  await yes(ann, no.run, { ...no.input, text: '今年不涨价' }); assert.equal(await item(ann, sent['submission_id']), undefined); assert.equal((await row(one['ref']))['status'], 'verified')
})
test('an answer of a colleague stands in the list, and beside other work no address is given where a word is enough', async () => {
  await fresh(); const asked = await yes(lin, 'ask_colleague', { to: 'zhou', text: '样片 C 你能周五交吗？' }), id = asked['request_id'], r = (await zhou.call('send_reply', { to: 'request', id }))['request']; await yes(zhou, 'send_reply', { to: 'request', id, version: r.version, outcome: 'answered', text: '周四就能交' })
  w.advance(24 * 60); const news = (await suggest(lin))['attention']; assert.ok(news, 'nothing was said'); noPage(news); assert.match(JSON.stringify(news), /my_feedback_receipts/)
  const x = await item(lin, id); assert.equal(x['answer_text'], '周四就能交'); assert.equal(await item(lin, id), undefined, 'told twice'); await not(); w.advance(24 * 60)
})
test('two rules that contradict: whoever proposes one reads the other, and is told how to change that one instead', async () => {
  await fresh(); const { old, p } = await against(), x = await lin.call('prepare_share', p); assert.deepEqual((x['differs_from'] as Obj[]).map((d) => [d['ref'], d['text']]), [[old, '加急费 50 元']]); assert.match(x['next'], /differs_from/)
  const y = await ann.call('prepare_share', p); assert.match(y['next'], /differs_from/); assert.equal((await ann.call('prepare_share', { ...changed(p, old, '加急费 80 元'), replaces_intent_id: y['intent_id'] }))['status'], 'yes_in_chat')
})
test('two rules that contradict: whoever looks after the one in force hears both and settles it with one yes, and nobody is without a rule in between', async () => {
  await fresh(); const { old, p } = await against(); await use(kim, old); const sent = await keep(lin, p), x = await item(ann, sent['submission_id'])
  assert.deepEqual([x['duty'], x['url'], x['in_chat'].run], ['yours', '', 'start_use']); assert.match(x['why'], /说法不同|does not agree/); const v = JSON.stringify(x['in_chat'].choices[0].preview); assert.ok(v.includes('加急费 50 元') && v.includes('加急费 80 元') && v.includes(old), v)
  const done = await yes(ann, 'start_use', { submission_id: sent['submission_id'] }); assert.deepEqual([(await row(old))['status'], (await row(done['ref']))['status'], done['stopped']], ['suspended', 'verified', old]); assert.ok(await usable(kim, done['ref']))
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM issues WHERE issue_type='conflict' AND status<>'closed' AND target_id=$1`, [old.split('@')[0]]))[0]!['n'], 0)
  const told = (await items(kim)).find((y) => y['ref'] === `asset:${old}`)!; assert.equal(told['instead'].ref, done['ref']); assert.match(done['next'], new RegExp(old))
  // The page does this in two steps, and whoever looks after neither of the two is not asked.
  const his = await against('mei'), sent2 = await keep(lin, his.p); assert.equal((await item(ann, sent2['submission_id']))['in_chat'], undefined)
  const other = await against(), again = await keep(lin, other.p); assert.equal((await item(ann, again['submission_id']))['in_chat'].if_no.run, 'send_reply')
  await yes(ann, 'send_reply', { to: 'proposal', id: again['submission_id'], version: 1, text: '还是原来的' }); assert.equal((await row(other.old))['status'], 'verified')
})
test('the wrong one of two was chosen: one sentence takes that back, and who used the first hears once that it holds', async () => {
  await fresh(); const { old: a, p } = await against(); await use(kim, a); const sent = await keep(lin, p), took = await (await w.session('ann', 'claude_code', 'studio')).call('resolve_submission', { submission_id: sent['submission_id'], expected_version: 1, decision: 'accept', reason: '先收下' }) as Obj, b = took['ref'], issue = took['conflicts'][0].issue_ids[0]; await yes(ann, 'resolve_conflict', { issue_ids: [issue], keep_ref: b }); assert.ok((await items(kim)).some((x) => x['ref'] === `asset:${a}`))
  const back = undo(b, a), x = await ask(ann, 'suspend_version', back); assert.match(JSON.stringify(x['preview']), /加急费 50 元/); await yes(ann, 'suspend_version', back)
  assert.deepEqual([(await row(a))['status'], (await row(b))['status']], ['verified', 'suspended']); assert.ok(await usable(kim, a)); const mine = (await items(kim)).filter((y) => y['ref'] === `asset:${a}`); assert.equal(mine.length, 1); assert.match(mine[0]!['why'], /又有效|holds again|in force again/); assert.equal((await items(kim)).filter((y) => y['ref'] === `asset:${a}`).length, 0)
  assert.deepEqual((await ann.call('suspend_version', back))['restored'], a)
  const q = fact(), other = await keep(ann, q); await rejects(ann.call('suspend_version', undo(a, other['ref'])), 'INVALID')
})
test('the old text said again brings it back with the same yes, and never ends the price without a new one', async () => {
  await fresh(); const p = fact('加急费 50 元'), one = await keep(ann, p), two = await keep(ann, changed(p, one['ref'], '加急费 80 元')), three = await keep(ann, changed(p, two['ref'], '加急费 50 元')); assert.equal((await row(three['ref']))['status'], 'verified'); assert.equal((await row(two['ref']))['status'], 'suspended')
  await yes(ann, 'suspend_version', undo(three['ref'], two['ref'])); const four = await keep(ann, changed(p, three['ref'], '加急费 50 元')); assert.equal((await row(four['ref']))['status'], 'verified'); assert.equal((await row(two['ref']))['status'], 'suspended')
  const gone = await ann.call('prepare_share', changed(p, four['ref'], '加急费 50 元')); assert.notEqual(gone['status'], 'yes_in_chat')
})
test('on a later day it is found out which version to go back to', async () => {
  await fresh(); const p = fact(), one = await keep(ann, p), two = await keep(ann, changed(p, one['ref'], '加急费 80 元')); await yes(ann, 'suspend_version', undo(two['ref'], one['ref'])); const three = await keep(ann, changed(p, two['ref'], '加急费 90 元'))
  assert.equal((await ann.call('get_version', { ref: three['ref'] }))['before'], one['ref']); assert.equal((await kim.call('get_version', { ref: three['ref'] }))['before'], undefined)
  const e = await rejects(ann.call('suspend_version', undo(three['ref'], two['ref'])), 'PRECONDITION') as Obj; assert.equal(e['details'].go_back_to, one['ref'])
  const stop = await ann.call('suspend_version', { ref: three['ref'], reason: 'wrong_content' }); assert.match(stop['next'], new RegExp(one['ref'])); await yes(ann, 'suspend_version', undo(three['ref'], one['ref']))
})
test('whoever proposed a correction can find out that it was taken back, and is not told that it was accepted', async () => {
  await fresh(); w.advance(8 * 24 * 60); await suggest(lin).catch(() => 0); w.advance(24 * 60); await fresh(); const p = fact(), one = await keep(ann, p), sent = await keep(lin, changed(p, one['ref'], '加急费 80 元')), two = await yes(ann, 'start_use', { submission_id: sent['submission_id'] }); await yes(ann, 'suspend_version', undo(two['ref'], one['ref'], { why: '今年不涨价' }))
  const s = await lin.call('get_submission', { submission_id: sent['submission_id'] }); assert.match(JSON.stringify(s['ended']), /今年不涨价/); w.advance(24 * 60); assert.equal((await suggest(lin))['attention']?.results, undefined)
})
