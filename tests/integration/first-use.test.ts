/** Ordinary methods work at once and are proven by their use: what may start so, what a yes in the conversation is worth, and what one word against it does. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newId } from '#core/util.ts'
import { changeConnection, changeUseFirst } from '#domain/connect.ts'
import { share, world, submit } from './assets-fixtures.ts'
import { rejects, type Session, type World } from '../harness.ts'

const ways = async (): Promise<{ w: World; mei: Session; lin: Session; zhou: Session; kim: Session }> => {
  const w = await world({ useFirst: true }); await w.join('kim', 'studio')
  const on = (n: string) => w.connect(n, 'other', { singleOrg: 'studio' })
  return { w, mei: await on('mei'), lin: await on('lin'), zhou: await on('zhou'), kim: await on('kim') }
}
const piece = (title: string, more = {}) => share('skill', { title, export_allowed: false, details: { ...share('skill')['details'], goal: `做好 ${title}` }, origin: undefined, ...more })
const used = async (s: Session, ref: string): Promise<string> => (await s.call('report_use', { ref, purpose: 'internal_production', task_alias: newId('job'), explicit: true })).use_id
const says = async (s: Session, ref: string, outcome: 'worked' | 'wrong') => s.call('give_feedback', { use_id: await used(s, ref), outcome })
const finds = async (s: Session, ref: string): Promise<string | undefined> => (await s.call('search_assets', { query: '短视频开头', limit: 50 })).items.find((x: { ref: string; usable: boolean }) => x.ref === ref && x.usable)?.evidence_level

const { w, mei, lin, zhou, kim } = await ways()

test('a method works for colleagues as soon as its author said yes, and is never called approved', async () => {
  const p = await lin.call('prepare_share', piece('短视频开头三秒'))
  assert.equal(p.works_at_once, true); assert.match(p.preview.works_at_once, /马上可以使用/)
  await lin.approve(p.intent_id)
  const r = await lin.call('commit_share', { intent_id: p.intent_id })
  assert.equal(r.status, 'in_use'); assert.equal(await finds(zhou, r.ref), 'new_unproven')
  const v = await zhou.call('get_version', { ref: r.ref }); assert.equal(v.usable, true); assert.equal(v.evidence_level, 'new_unproven', 'a code, and no sentence'); assert.equal('notice' in v, false)
  assert.equal((await mei.call('list_submissions', { waiting_for_me: true })).items.length, 0)
})

test('two others who used it prove it; its author, a trial and the same person twice do not', async () => {
  const { ref } = await submit(lin, piece('短视频开头提问'))
  await says(lin, ref, 'worked'); await says(zhou, ref, 'worked')
  assert.equal((await says(zhou, ref, 'worked')).method_now, undefined); assert.equal(await finds(zhou, ref), 'new_unproven')
  assert.equal((await says(kim, ref, 'worked')).method_now, 'proven'); assert.equal(await finds(zhou, ref), 'proven_by_use')
  const own = (await lin.call('list_waiting')).items; assert.deepEqual(own, [])
})

test('one word against it holds it back, its author is told, and only they or a maintainer let it go on', async () => {
  const { ref } = await submit(lin, piece('短视频开头字幕'))
  await says(kim, ref, 'worked')
  assert.equal((await says(zhou, ref, 'wrong')).method_now, 'held')
  assert.equal(await finds(zhou, ref), undefined); assert.equal((await kim.call('get_version', { ref })).usable, false)
  const mine = await lin.call('list_waiting', { view: 'decisions' }); assert.deepEqual(mine.items.map((x: { ref: string }) => x.ref), [ref])
  assert.equal((await mei.call('list_waiting')).items.find((x: { ref: string }) => x.ref === ref).duty, 'can_help')
  assert.equal((await kim.call('list_waiting')).total, 1)      // the version they used
  await rejects(kim.call('resume_held_version', { ref, reason: '没问题' }), 'FORBIDDEN')
  w.advance(1)
  await lin.call('resume_held_version', { ref, reason: '重新试过，没有错' })
  assert.equal(await finds(zhou, ref), 'new_unproven')
  assert.equal((await says(zhou, ref, 'worked')).method_now, undefined)      // what was said before the doubt no longer counts
  assert.equal((await says(kim, ref, 'worked')).method_now, 'proven')
})

test('its author takes it back at any time', async () => {
  const r = await submit(lin, piece('短视频开头音乐'))
  assert.equal((await lin.call('withdraw_submission', { submission_id: r.submission_id })).status, 'withdrawn')
  assert.equal(await finds(zhou, r.ref), undefined)
  await rejects(zhou.call('withdraw_submission', { submission_id: r.submission_id }), 'NOT_FOUND')
})

test('what the organization holds to, a wish for review, a named reviewer and a method of somebody else wait for a maintainer', async () => {
  for (const [n, more] of [{ kind: 'knowledge' }, { review_first: true }, { reviewer_id: 'user_zhou' }].entries()) {
    const p = await lin.call('prepare_share', more.kind ? { ...share('knowledge', { title: `定价 ${n}`, export_allowed: false }) } : piece(`先审核 ${n}`, more))
    assert.equal(p.works_at_once, false)
    await lin.approve(p.intent_id); assert.equal((await lin.call('commit_share', { intent_id: p.intent_id })).status, 'submitted')
  }
  const { ref, asset_id } = await submit(lin, piece('短视频开头对比')); void ref
  assert.equal((await zhou.call('prepare_share', piece('短视频开头对比 改', { asset_id, base_revision: 1 }))).works_at_once, false)
  assert.equal((await lin.call('prepare_share', piece('短视频开头对比 再改', { asset_id, base_revision: 1 }))).works_at_once, true)
})

test('a yes in the conversation counts only where the person agreed to that on a page, only for such a method and only for the text they saw', async () => {
  const early = await lin.call('prepare_share', piece('对话 一'))
  assert.equal(early.status, 'confirmation_required')
  await rejects(lin.call('commit_share', { intent_id: early.intent_id, digest: early.digest, person_said_yes: true }), 'CONFIRMATION_REQUIRED')
  await changeConnection(w.env, 'user_lin', lin.principal.connectionId, 'chat_on')
  const p = await lin.call('prepare_share', piece('对话 二'))
  assert.equal(p.status, 'yes_in_chat'); assert.equal(p.confirm_url, undefined)
  await rejects(lin.call('commit_share', { intent_id: p.intent_id }), 'CONFIRMATION_REQUIRED')
  await rejects(lin.call('commit_share', { intent_id: p.intent_id, person_said_yes: true }), 'INVALID')
  await rejects(lin.call('commit_share', { intent_id: p.intent_id, digest: 'x'.repeat(64), person_said_yes: true }), 'CONFLICT')
  assert.equal((await lin.call('commit_share', { intent_id: p.intent_id, digest: p.digest, person_said_yes: true })).status, 'in_use')
  const rule = await lin.call('prepare_share', share('knowledge', { title: '运费', export_allowed: false }))
  assert.equal(rule.status, 'confirmation_required')
  await rejects(lin.call('commit_share', { intent_id: rule.intent_id, digest: rule.digest, person_said_yes: true }), 'CONFIRMATION_REQUIRED')
  for (let n = 1; n < 10; n++) { const q = await lin.call('prepare_share', piece(`对话 多 ${n}`)); await lin.call('commit_share', { intent_id: q.intent_id, digest: q.digest, person_said_yes: true }) }
  assert.equal((await lin.call('prepare_share', piece('对话 第十一'))).status, 'confirmation_required')
  await changeConnection(w.env, 'user_lin', lin.principal.connectionId, 'chat_off')
  await rejects(changeConnection(w.env, 'user_zhou', lin.principal.connectionId, 'chat_on'), 'NOT_FOUND')
})

test('an owner can have everything reviewed first; what was agreed to before then waits for a maintainer', async () => {
  const p = await zhou.call('prepare_share', piece('先后顺序')); await zhou.approve(p.intent_id)
  await rejects(changeUseFirst(w.env, 'user_lin', 'studio', false), 'FORBIDDEN')
  await changeUseFirst(w.env, 'user_mei', 'studio', false)
  assert.equal((await zhou.call('commit_share', { intent_id: p.intent_id })).status, 'submitted')
  assert.equal((await zhou.call('prepare_share', piece('先后顺序 二'))).works_at_once, false)
})
