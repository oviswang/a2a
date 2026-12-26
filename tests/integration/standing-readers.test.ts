/** Who may read every version of a limited method reads the next one too, so whoever sends it is told before they agree: with names if they decide on access, else that there is somebody. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { rejects } from '../harness.ts'
import { accept, share, submit, world } from './assets-fixtures.ts'

async function limited() {
  const w = await world(), s = (u: string) => w.session(u, 'claude_code', 'studio')
  await w.join('ana', 'studio'); await w.join('kim', 'studio'); await w.join('bo', 'studio')
  const lin = await s('lin'), mei = await s('mei')
  const { ref } = await accept(mei, (await submit(lin, share('skill', { title: '限定方法', audience: 'restricted', reader_ids: ['user_zhou'] }))).submission_id), asset_id = ref.split('@')[0]!
  const give = (user: string, more: object = {}) => mei.confirmed('grant_access', { asset_id, user_id: `user_${user}`, actions: ['read'], purpose: '制作', ...more })
  const next = (more: object = {}) => share('skill', { title: '限定方法二', asset_id, base_revision: 1, audience: 'restricted', reader_ids: ['user_zhou'], ...more })
  return { w, s, lin, mei, asset_id, give, next }
}

test('a preview names everybody who gets the new version, also through access to all versions', async () => {
  const { w, s, lin, mei, asset_id, give, next } = await limited()
  await give('ana'); await give('kim', { revision: 1 }); await give('bo', { actions: ['download'] })
  const p = await mei.call('prepare_share', next())
  assert.deepEqual(p.preview.readers, ['zhou', 'ana'], 'not somebody who has one version only, nor who may not read')
  assert.match(p.notice, /ana/); assert.equal(p.preview.visible_during_review, '你和维护人')
  const { ref } = await accept(mei, (await submit(lin, next())).submission_id)
  await w.sql(`UPDATE asset_versions SET status='verified', verified_at=now() WHERE org_id='studio' AND asset_id=$1 AND revision=2`, [asset_id])
  const reads = async (u: string) => (await s(u)).call('get_version', { ref }).then((v) => v.title, () => null)
  assert.deepEqual([await reads('zhou'), await reads('ana'), await reads('kim'), await reads('bo')], ['限定方法二', '限定方法二', null, null])
})

test('somebody who was given all versions after the preview is shown before it is sent', async () => {
  const { lin, give, next } = await limited(), p = await lin.call('prepare_share', next())
  assert.deepEqual(p.preview.readers, ['zhou']); assert.doesNotMatch(p.notice ?? '', /全部版本/)
  await lin.approve(p.intent_id); await give('ana')
  await rejects(lin.call('commit_share', { intent_id: p.intent_id }), 'CONFIRMATION_REQUIRED')
  const again = await lin.call('prepare_share', next()); assert.deepEqual(again.preview.readers, ['zhou'], 'who else has access is for those who decide on it')
  assert.match(again.preview.visible_during_review, /已有成员可以看这项内容的全部版本，也会看到这一版/); assert.match(again.notice, /全部版本/); assert.doesNotMatch(JSON.stringify(again), /\bana\b/)
  await lin.approve(again.intent_id); assert.equal((await lin.call('commit_share', { intent_id: again.intent_id })).status, 'submitted')
})

test('a version for everybody names no readers', async () => {
  const { lin, mei, asset_id, give, next } = await limited()
  await give('ana'); assert(lin)
  const p = await mei.call('prepare_share', next({ audience: 'org', reader_ids: [] })); assert.equal(p.preview.readers, 'org'); assert.equal(p.asset_id, asset_id)
})
