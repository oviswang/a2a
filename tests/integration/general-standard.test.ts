/** The general review standard of the service: it lets two people approve a first method, and is no way around a standard of the organization, a case that must pass or independence. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world, type Session, type World } from '../harness.ts'
import type { AppError } from '#core/errors.ts'
import { STANDARD } from '#domain/capabilities/standard.ts'
import { accept, share, submit } from './assets-fixtures.ts'

const point = (n: number, result = 'pass', more = {}) => ({ id: `${STANDARD.ref}#${n}`, result, ...more }), ALL = [1, 2, 3, 4, 5].map((n) => point(n))
/** eve founded an organization, bo keeps it with her. Nothing is in it. */
async function fresh(...others: string[]) {
  const w = await world(); await w.person('eve'); const org = (await (await w.connect('eve')).confirmed('create_org', { name: '新工作室' })).org_id as string
  for (const u of ['bo', ...others]) await w.join(u, org, ['member', 'maintainer'])
  const as = (u: string) => w.session(u, 'claude_code', org), license = (await w.sql('SELECT license_id FROM licenses WHERE org_id=$1', [org]))[0]!['license_id'] as string
  const mine = (kind: Parameters<typeof share>[0], more = {}) => share(kind, { license_id: license, origin: { org_id: org }, export_allowed: false, ...more })
  return { w, org, eve: await as('eve'), bo: await as('bo'), as, mine }
}
type Fresh = Awaited<ReturnType<typeof fresh>>
const review = (target: string, over = {}) => ({ target: `asset:${target}`, sample_digest: 'text:first', rubric_ref: STANDARD.ref, verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: '春节片头', result: 'pass' }, ...ALL], reasons: '照着做了一遍，结果和说明一致。', ...over })
const add = async (from: Session, keeper: Session, input: object): Promise<string> => (await accept(keeper, (await submit(from, input)).submission_id)).ref
const codes = (e: AppError) => (e.details!['reasons'] as { code: string }[]).map((r) => r.code)
const state = async (w: World, org: string, ref: string) => (await w.sql(`SELECT status FROM asset_versions WHERE org_id=$1 AND asset_id||'@'||revision=$2`, [org, ref]))[0]!['status']
/** The organization's own standard, approved: bo writes it, eve checks it by its own text. */
async function own({ bo, eve, mine }: Fresh, applicability: object, example: string): Promise<string> {
  const bad = await add(bo, eve, mine('skill', { title: '反面例子' })), ref = await add(bo, eve, mine('judgment', { title: '我们的标准', applicability, details: { rubric_rev: 'v1', reasons: ['观众会提前知道答案'], pass_ref: example, fail_ref: bad } }))
  await eve.confirmed('record_review', review(ref, { rubric_ref: ref, cases: [{ id: 'c1', result: 'pass' }] })); await eve.confirmed('approve_version', { ref, reason: '标准清楚' }); return ref
}

test('two people approve the first method of an empty organization, and everybody can see by what it was checked', async () => {
  const { w, org, eve, bo, mine } = await fresh(), ref = await add(eve, bo, mine('skill'))
  // Whoever wrote it cannot check it independently, and nobody can approve without a check.
  assert.equal((await eve.confirmed('record_review', review(ref))).independent, false); assert.ok(codes(await rejects(bo.call('approve_version', { ref, reason: '好' }), 'NOT_READY')).length)
  await rejects(eve.call('approve_version', { ref, reason: '好' }), 'FORBIDDEN')
  const asked = await bo.call('record_review', review(ref)), text = JSON.stringify(asked.preview)
  assert.match(text, /由 A2A\.FUN 提供，不是组织自己的标准/); for (const p of STANDARD.points) assert.ok(text.includes(p.zh))
  await bo.approve(asked.intent_id); assert.equal((await bo.call('record_review', {}, { intentId: asked.intent_id })).independent, true)
  assert.equal((await bo.call('get_version', { ref })).checked_by, undefined, 'not of something that waits')
  const ready = await bo.call('approve_version', { ref, reason: '检查通过' }); assert.match(JSON.stringify(ready.preview), /由 A2A\.FUN 提供/); await bo.approve(ready.intent_id); await bo.call('approve_version', {}, { intentId: ready.intent_id })
  assert.equal(await state(w, org, ref), 'verified'); assert.equal((await eve.call('get_version', { ref })).checked_by.ref, STANDARD.ref)
  // It is no asset: not found, not counted, not readable.
  for (const s of [eve, bo]) { assert.equal((await s.call('search_assets', { query: '通用检查标准' })).items.length, 0); await rejects(s.call('get_version', { ref: STANDARD.ref }), 'INVALID') }
  assert.equal((await w.sql('SELECT count(*)::int AS n FROM asset_versions WHERE org_id=$1', [org]))[0]!['n'], 1)
})

test('a point nobody looked at is recorded as not run, and a pass needs a real example, no failed point, and nothing private', async () => {
  const f = await fresh(), { w, org, eve, bo, mine } = f, ref = await add(eve, bo, mine('skill')), refused = (over: object) => rejects(bo.call('record_review', review(ref, over)), 'INVALID')
  await refused({ cases: [{ id: 'c1', result: 'pass' }] }); await refused({ cases: ALL }); await refused({ cases: [{ id: 'c1', result: 'not_run' }, ...ALL] }); await refused({ cases: [{ id: 'c1', result: 'pass' }, ...ALL.slice(0, 3)] })
  await refused({ cases: [{ id: 'c1', result: 'pass' }, ...ALL.slice(0, 4), point(5, 'fail')] }); await refused({ cases: [{ id: 'c1', result: 'pass' }, ...ALL, point(6)] })
  await bo.confirmed('record_review', review(ref, { cases: [{ id: 'c1', result: 'pass' }, point(3), point(4)] }))
  const [r] = await w.sql(`SELECT cases FROM reviews WHERE org_id=$1 AND reviewer_id='user_bo'`, [org]); assert.deepEqual(r!['cases'].map((c: any) => c.result), ['pass', 'pass', 'pass', 'not_run', 'not_run', 'not_run'])
  // Something private in it stops it for good, however the reviewer worded the verdict.
  const other = await add(eve, bo, mine('skill', { title: '另一个' })), asked = await bo.call('record_review', review(other, { verdict: 'fail', cases: [{ id: 'c1', result: 'pass' }, point(4, 'fail')], reasons: '里面写了客户的名字。' })); assert.match(JSON.stringify(asked.preview), /不能撤销，只能提交新版本/)
  await bo.approve(asked.intent_id); assert.equal((await bo.call('record_review', {}, { intentId: asked.intent_id })).hard_failure, true); await rejects(bo.call('approve_version', { ref: other, reason: '好' }), 'NOT_READY')
})

test('it opens no way around what must pass: such a case still takes two people on the same example, also when it is a point', async () => {
  for (const id of ['转场', point(2).id]) {
    const { w, org, eve, bo, as, mine } = await fresh('kim'), kim = await as('kim'), ref = await add(eve, bo, mine('skill')), must = [{ id: 'c1', result: 'pass' }, ...ALL.filter((c) => c.id !== id), { id, result: 'pass', must_pass: true }]
    await bo.confirmed('record_review', review(ref, { cases: must })); await rejects(bo.call('approve_version', { ref, reason: '好' }), 'NOT_READY')
    await kim.confirmed('record_review', review(ref, { sample_digest: 'text:other' })); await rejects(bo.call('approve_version', { ref, reason: '好' }), 'NOT_READY')
    await kim.confirmed('record_review', review(ref, { cases: must })); await bo.confirmed('approve_version', { ref, reason: '两个人都试过' }); assert.equal(await state(w, org, ref), 'verified')
  }
})

test('it gives way to a standard of the organization, also after that was stopped, and what it measured before stays valid', async () => {
  const f = await fresh(), { w, org, eve, bo, mine } = f, first = await add(eve, bo, mine('skill')), use = (ref: string) => bo.call('record_review', review(ref))
  await bo.confirmed('record_review', review(first))
  const elsewhere = await own(f, { task_kinds: ['end_card_check'], languages: ['zh'], markets: ['demo'] }, first); assert.equal((await use(first)).status, 'confirmation_required', 'one for other work changes nothing')
  const asked = await use(first); await bo.approve(asked.intent_id)
  const rule = await own(f, { task_kinds: ['Subtitle-Check'], languages: ['zh'], markets: ['demo'] }, first)
  await rejects(bo.call('record_review', {}, { intentId: asked.intent_id }), 'PRECONDITION'); await rejects(use(first), 'PRECONDITION')
  await bo.confirmed('approve_version', { ref: first, reason: '早先检查过' }); assert.equal(await state(w, org, first), 'verified')
  assert.equal((await eve.call('search_assets', { query: '示例 skill' })).items[0].usable, true); assert.equal((await eve.call('list_due_reviews')).items.length, 0)
  // Another language, a stopped standard, or work that names no task at all: the way on is a better standard, never the general one.
  const later = await add(eve, bo, mine('skill', { title: '英文版', applicability: { task_kinds: ['subtitle_check'], languages: ['en'], markets: ['demo'] } })); await rejects(use(later), 'PRECONDITION')
  await eve.call('suspend_version', { ref: rule, reason: 'wrong_content' }); await rejects(use(later), 'PRECONDITION')
  const all = await add(eve, bo, mine('skill', { title: '到处都用', applicability: { task_kinds: ['*'], languages: ['*'], markets: ['*'] } })); await rejects(use(all), 'PRECONDITION')
  assert.ok(elsewhere)
})

test('a standard that only some may see is not given away, and neither judgments nor capabilities are measured by the general one', async () => {
  const f = await fresh('kim'), { w, org, eve, bo, as, mine } = f, kim = await as('kim'), ref = await add(eve, bo, mine('skill'))
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ($1,'secret-rule','judgment','user_eve')`, [org])
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) SELECT $1,'secret-rule',1,'judgment','机密标准','user_eve','eve','restricted','r',license_id,'{}','d','{}','verified',now() FROM licenses WHERE org_id=$1`, [org])
  await w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id=$1 AND user_id='user_kim'`, [org]); await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ($1,'g-kim',$2,1,'user_kim','{read,review}','review','user_eve')`, [org, ref.split('@')[0]])
  assert.equal((await kim.call('record_review', review(ref))).status, 'confirmation_required')
  const bad = await add(bo, eve, mine('skill', { title: '反面例子' })), rule = await add(bo, eve, mine('judgment', { title: '草稿', details: { rubric_rev: 'v1', reasons: ['观众会提前知道答案'], pass_ref: ref, fail_ref: bad } })); await rejects(eve.call('record_review', review(rule)), 'PRECONDITION')
  const s = await world(), mei = await s.session('mei', 'claude_code', 'studio'), before = await s.sql('SELECT count(*)::int AS n FROM reviews')
  await rejects(mei.call('record_review', { ...review('x@1'), target: 'capability:subtitle-check@2' }), 'PRECONDITION'); assert.deepEqual(await s.sql('SELECT count(*)::int AS n FROM reviews'), before)
  const faults = await s.env.db.tx({ org: 'studio', user: 'user_mei' }, (tx) => tx.rows(`SELECT target_type||':'||target_id AS of, fault FROM rubric_faults(ARRAY['asset','asset','asset','capability'],ARRAY['skill','judgment','nothing','subtitle-check'],ARRAY[1,1,1,2],array_fill($1::text,ARRAY[4])) ORDER BY 1`, [STANDARD.ref]))
  assert.deepEqual(faults, ['asset:judgment', 'asset:nothing', 'capability:subtitle-check'].map((of) => ({ of, fault: 'not_a_judgment' })))
})
