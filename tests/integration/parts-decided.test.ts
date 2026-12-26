/** What is approved along with a capability is decided by the rules for approving it by itself: by somebody who may decide on it and wrote none of it. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world, type Session, type World } from '../harness.ts'
import type { AppError } from '#core/errors.ts'
import { put } from './assets-fixtures.ts'

const TASK = 'subtitle_check', about = { task_kinds: [TASK], languages: ['zh'], markets: ['demo'] }
const change = (over: Record<string, unknown> = {}) => ({ capability_id: 'cut-check', task_scope: TASK, env_id: 'env-a', action: 'promote', to_revision: 1, expected_generation: 0, reason: '已经独立检查。', ...over })
const reasons = (e: AppError) => e.details!['reasons'] as { code: string; text: string }[]
const status = async (w: World, ref: string) => (await w.sql(`SELECT status FROM asset_versions WHERE org_id='studio' AND asset_id||'@'||revision=$1`, [ref]))[0]!['status']
/** ana maintains a capability that needs `ref`; kim, who wrote nothing, has checked all of it. */
async function needs(ref: string, over: Record<string, unknown> = {}, before?: (w: World) => Promise<unknown>) {
  const w = await world(); await w.join('ana', 'studio', ['member', 'maintainer']); await w.join('bo', 'studio', ['member', 'maintainer']); await w.join('kim', 'studio', ['member', 'maintainer'])
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio','env-a','p','m','r1','claude_code','1.0','t','c','reported','env-a','user_mei')`)
  await before?.(w); await put(w, ref, { status: 'candidate', about, title: '剪辑检查', ...over })
  const s = (u: string) => w.session(u, 'claude_code', 'studio'), ana = await s('ana'), kim = await s('kim')
  await ana.call('create_capability', { capability_id: 'cut-check', title: '剪辑能力', scope: '单轨', applicability: about, required: [ref] })
  const check = (rev = 1) => kim.confirmed('record_review', { target: `capability:cut-check@${rev}`, env_id: 'env-a', sample_digest: 'sample-one', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。' })
  await check()
  return { w, ana, kim, check, mei: await s('mei'), bo: await s('bo') }
}
const alone = (keeper: Session, reviewer: Session, ref: string) => reviewer.confirmed('record_review', { target: `asset:${ref}`, sample_digest: 'sample-part', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。' }).then(() => keeper.confirmed('approve_version', { ref, reason: '独立复验通过' }))

test('a part that somebody else maintains is not approved by way of a capability', async () => {
  const { w, ana, kim, mei } = await needs('cut@1')
  await rejects(ana.call('approve_version', { ref: 'cut@1', reason: '通过' }), 'FORBIDDEN')
  const refused = reasons(await rejects(ana.call('set_default', change()), 'NOT_READY'))
  assert.deepEqual(refused.map((r) => r.code), ['part_not_yours']); assert.match(refused[0]!.text, /cut@1/, 'it names the part')
  assert.equal(await status(w, 'cut@1'), 'candidate')
  await alone(mei, kim, 'cut@1')
  await ana.confirmed('set_default', change()); assert.equal(await status(w, 'cut@1'), 'verified')
})

test('nobody approves a part they wrote by recommending what needs it, also after an independent check', async () => {
  const { w, ana, bo, kim } = await needs('cut@1', { author: 'ana', keeper: 'ana' })
  const refused = reasons(await rejects(ana.call('set_default', change()), 'NOT_READY'))
  assert.deepEqual(refused.map((r) => r.code), ['own_part']); assert.match(refused[0]!.text, /cut@1/)
  assert.equal(await status(w, 'cut@1'), 'candidate')
  await alone(bo, kim, 'cut@1')
  await ana.confirmed('set_default', change())
})

test('an owner is asked about a part that opens what was limited before, and told who wrote and who maintains it', async () => {
  const { w, mei } = await needs('cut@2', {}, (x) => put(x, 'cut@1', { about, scope: 'restricted', title: '剪辑检查' }))
  await w.sql(`UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE org_id='studio' AND user_id='user_mei'`)
  const { preview } = await (await w.session('mei', 'claude_code', 'studio')).call('set_default', change())
  assert.deepEqual(preview['同时批准的资料'], [{ title: '剪辑检查', ref: 'cut@2', 作者: 'lin', 维护人: 'mei' }])
  assert.match(JSON.stringify(preview['注意']), /以前有一个版本，完整内容只给一部分人看/)
  assert(mei)
})

test('whether a part may be decided is asked again when the approval takes effect', async () => {
  const { w, ana } = await needs('cut@1', { keeper: 'ana' })
  const asked = await ana.call('set_default', change()); await ana.approve(asked.intent_id)
  await w.sql(`UPDATE assets SET maintainer_id='user_mei' WHERE org_id='studio' AND asset_id='cut'`)
  assert.deepEqual(reasons(await rejects(ana.call('set_default', {}, { intentId: asked.intent_id }), 'NOT_READY')).map((r) => r.code), ['part_not_yours'])
  assert.equal(await status(w, 'cut@1'), 'candidate')
})

test('going back to an older version approves nothing either that the person may not approve', async () => {
  const { w, ana, check } = await needs('cut@1', { keeper: 'ana' })
  await ana.confirmed('set_default', change())
  await put(w, 'cut@2', { status: 'candidate', about, keeper: 'ana' })
  await ana.call('publish_capability_version', { capability_id: 'cut-check', title: '剪辑能力', scope: '单轨', applicability: about, required: ['cut@2'], base_revision: 1 }); await check(2)
  await ana.confirmed('set_default', change({ to_revision: 2, expected_generation: 1 }))
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='candidate', verified_at=NULL WHERE org_id='studio' AND asset_id='cut' AND revision=1; UPDATE assets SET maintainer_id='user_mei' WHERE org_id='studio' AND asset_id='cut'; END $$`)
  const out = await ana.confirmed('set_default', change({ action: 'rollback', expected_generation: 2 }))
  assert.equal(out.rolled_back, false); assert.deepEqual(out.reasons.map((r: { code: string }) => r.code), ['part_not_yours'])
  assert.equal(await status(w, 'cut@1'), 'candidate')
})
