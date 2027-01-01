/** What every operation that takes an entry does with a whole table that colleagues share. It works as for anything else, or refuses in one plain sentence; nothing said about the whole takes three hundred rows from everybody for one cell. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AppError } from '#core/errors.ts'
import { answer } from '#service/answers.ts'
import { put } from './assets-fixtures.ts'
import { ann as annChat, fact, fresh, kim, lin, mei as meiChat, type Obj, use, w, yes, zhou } from './yes.kit.ts'
import type { Session } from '../harness.ts'
w.env.keepDocuments = true

const mei = await w.session('mei', 'claude_code', 'studio'), ann = await w.session('ann', 'claude_code', 'studio'), WHOLE = /整张表或长文不整份评审/, ROWS = /一行一行地改/, SAMPLE = 'sha256:' + 'a'.repeat(64)
let n = 0
const table = async (): Promise<string> => { await fresh(); return (await lin.call('keep_document', { title: `价目表${++n}`, about: '报价时查单价', task_kinds: ['price_quote'], text: '品名,单价\n木火车,68\n木卡车,75\n', rows: 2, person_said_yes: true })).ref }
const usable = async (ref: string): Promise<boolean> => (await kim.call('get_version', { ref }).catch(() => ({ usable: false }))).usable
const refused = async (p: Promise<unknown>, code: string, says: RegExp): Promise<void> => { const e = await p.then(() => assert.fail('not refused'), (x: unknown) => x as AppError); assert.equal(e.code, code, e.message); assert.match(e.message, says) }
const review = (s: Session, ref: string, verdict: string) => s.call('record_review', { target: `asset:${ref}`, sample_digest: SAMPLE, rubric_ref: 'price-std@1', verdict, hard_failure: false, blind: false, holdout: false, cases: [{ id: 'c1', result: verdict }], reasons: '看过' })
const link = (src: string, dst: string, relation: string, requirement = 'optional') => mei.call('link_assets', { src: `asset:${src}`, dst: `asset:${dst}`, relation, requirement, basis: '照表报价' })
const ANY = { task_kinds: ['*'], languages: ['*'], markets: ['*'] }

test('nobody marks a whole table as contradicted, reviews it or sets a date for it, and it goes on', async () => {
  await put(w, 'price-std@1', { kind: 'judgment', title: '价目标准', about: ANY }); const ref = await table(), other = await table(), p = fact('木火车 70 元'), f = await put(w, 'toy-price@1', { kind: 'knowledge', title: '木火车报价', payload: p['payload'], details: p['details'], about: ANY })
  for (const [a, b] of [[ref, f], [f, ref], [ref, other]] as const) await refused(link(a, b, 'contradicted_by', 'evidence'), 'INVALID', WHOLE)
  for (const v of ['pass', 'fail']) await refused(review(ann, ref, v), 'INVALID', WHOLE)
  await refused(mei.call('approve_version', { ref: `asset:${ref}`, reason: '每月看', revalidate_at: '2027-06-01T00:00:00Z' }), 'INVALID', WHOLE); await refused(mei.call('approve_version', { ref: `asset:${ref}`, reason: '看过' }), 'PRECONDITION', /只能批准候选版本/)
  assert.deepEqual([await usable(ref), await usable(other), await usable(f)], [true, true, true]); assert.deepEqual((await mei.call('list_issues', {})).issues, []); assert.deepEqual(await w.sql('SELECT 1 FROM links WHERE relation=\'contradicted_by\' AND (src_id LIKE \'doc%\' OR dst_id LIKE \'doc%\')'), [])
  // With the switch off nobody is sent to a tool that is not there.
  w.env.keepDocuments = false; const e = await link(ref, f, 'contradicted_by', 'evidence').then(() => assert.fail('not refused'), (x: unknown) => x as AppError); w.env.keepDocuments = true; assert.doesNotMatch(JSON.stringify([e.message, e.details]), /document|整张表/)
})

test('it may be linked as something a method is used with, and needs', async () => {
  const ref = await table(), way = await put(w, 'quote-way@1', { kind: 'skill', title: '报价步骤', about: { ...ANY, task_kinds: ['price_quote'] } }); await link(way, ref, 'governed_by'); await link(way, ref, 'depends_on'); await link(ref, await table(), 'supersedes', 'evidence')
  await refused(link(way, ref, 'validated_by', 'evidence'), 'INVALID', /这种关系不能指向/); await refused(link(way, ref, 'uses_resource'), 'INVALID', /这种关系不能指向/)
  for (const [id, more] of [['quote-a', { required: ['quote-way@1'], optional: [ref] }], ['quote-b', { required: [ref] }]] as const) { await mei.call('create_capability', { capability_id: id, title: '报价', scope: '报价时', applicability: { task_kinds: ['price_quote'], languages: ['zh'], markets: ['demo'] }, ...more }); assert.match(JSON.stringify(await mei.call('get_capability', { capability_id: id, revision: 1 })), new RegExp(ref)) }
  const a = await mei.call('list_affected', { ref: `asset:${ref}` }); assert.deepEqual(a.blocking, [{ ref: 'capability:quote-b@1' }]); assert.ok(a.review.some((x: Obj) => x['ref'] === `asset:${way}`)); assert.equal(await usable(ref), true)
})

test('rights, keeper, uses and feedback are as for anything else, and one word of somebody holds nothing back', async () => {
  const ref = await table(), id = ref.split('@')[0]!
  await mei.confirmed('grant_access', { asset_id: id, user_id: 'user_zhou', actions: ['read'], purpose: 'internal_production' }); assert.equal((await mei.call('list_access', { asset_id: id })).grants.length, 1); await mei.call('revoke_access', { asset_id: id, user_id: 'user_zhou' }); assert.equal(await usable(ref), true, 'it is for everybody all the same')
  assert.equal((await mei.confirmed('assign_maintainer', { type: 'asset', id, user_id: 'user_ann' })).maintainer, 'ann')
  const u = await use(zhou, ref); await refused(zhou.call('record_checkpoint', { use_id: u['use_id'], ref, step_id: 'a', basis: 'x' }), 'INVALID', /这不是一条流程/); await refused(zhou.call('check_workflow', { ref, next_step: 'a' }), 'INVALID', /这不是一条流程/)
  const said = answer(await zhou.call('give_feedback', { use_id: u['use_id'], outcome: 'wrong', note: '木火车的价不对', issue_type: 'critical_failure' })) as Obj; assert.match(said['notice'], /keep_document/); assert.equal(await usable(ref), true); assert.equal((await mei.call('list_feedback', { ref: `asset:${ref}` })).feedback.length, 1)
  const q = await yes(zhou, 'leave_question', { text: '单价含税吗？', about_ref: ref, task_kind: 'price_quote' }); assert.equal((await mei.confirmed('handle_question', { question_id: q['question_id'], version: 1, action: 'answer', outcome: 'already_answered', ref, text: '看这张表' })).status, 'answered')
})

test('a maintainer who calls a fault critical holds it back until that is settled', async () => {
  const ref = await table(), event = (severity: string) => mei.call('record_learning_event', { source: 'manual', event_id: `${severity}-1`, target: `asset:${ref}`, issue_type: 'content_error', severity, attempt_alias: 'a1', evidence: { expected: '70', observed: '68' } })
  await event('normal'); assert.equal(await usable(ref), true); await event('critical'); assert.equal(await usable(ref), false); assert.ok(!((await zhou.call('suggest_assets', { task_kind: 'price_quote', explicit: true })).documents ?? []).some((d: Obj) => d['ref'] === ref))
  for (const i of (await mei.call('list_issues', { target: `asset:${ref}` })).issues) await mei.call('close_issue', { issue_id: i.issue_id, changed: '改了那一格', follow_up_by: 'mei', watch_until: '2027-02-01T00:00:00Z' }); assert.equal(await usable(ref), true)
})

test('a new version, a proposal and another form are refused, and a stop is for good', async () => {
  const ref = await table(), [asset_id] = ref.split('@'), p = fact('木火车 70 元')
  await refused(lin.call('prepare_share', { ...p, asset_id, base_revision: 1 }), 'INVALID', ROWS)
  await refused(zhou.call('propose_change', { baseline_ref: ref, title: '价目', payload: p['payload'], details: p['details'], applicability: p['applicability'], counterexample: { input: '木火车', expected: '70', observed: '68' }, expected_change: '改价', rollback_when: '又不对', regression_refs: ['failure@1'], rollback_ref: ref }), 'INVALID', ROWS)
  await refused(meiChat.call('prepare_approval', { ref, tried: '看了一遍价目表', saw: '和供应商的单子一样', verdict: 'pass' }), 'PRECONDITION', /现在不等检查或批准/); await refused(zhou.call('request_download', { ref, format: 'skill_md' }), 'INVALID', /只有技能/)
  assert.equal((await lin.call('start_use', { ref })).status, 'in_use'); assert.equal((await mei.call('resume_held_version', { ref, reason: '没有停' })).status, 'in_use')
  await refused(annChat.call('suspend_version', { ref, reason: 'wrong_content', go_back_to: await table() }), 'INVALID', /同一项内容的旧版本/)
  assert.equal((await lin.call('suspend_version', { ref, reason: 'wrong_content', why: '换了一张' })).status, 'suspended'); await refused(mei.call('resume_held_version', { ref, reason: '还要用' }), 'CONFLICT', /不在使用中/); await refused(lin.call('keep_document', { ref, edits: [{ old: '木火车,68', new: '木火车,70' }], person_said_yes: true }), 'CONFLICT', /已经停用/); await refused(zhou.call('get_version', { ref }), 'NOT_FOUND', /./)
})
