/** What a maintainer changes in the method they look after is decided by somebody else who keeps: found, accepted, checked and approved. Made-up people and content. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { viewWaiting } from '#domain/act.ts'
import { startTestService } from '#service/testing.ts'
import { rejects, world, type Session, type World } from '../harness.ts'
import { accept, applicability, complete, judgeAll, put, submit } from './assets-fixtures.ts'
import { main, walk } from './walk.kit.ts'

type Obj = Record<string, any>
const close: (() => Promise<void>)[] = []
after(async () => { for (const c of close) await c() })
let n = 0
const change = (baseline_ref: string, more: Obj = {}): Obj => ({ baseline_ref, ...complete.skill, payload: { ...complete.skill.payload, steps: `先校验起止，再按半开区间比较，写法 ${++n}` }, applicability, origin: { org_id: 'studio' },
  counterexample: { input: '竖屏，两条字幕上下相邻', expected: '提示重叠', observed: '没有提示' }, expected_change: '竖屏的重叠也能找出来', rollback_when: '一周内误报两次', regression_refs: [], rollback_ref: baseline_ref, ...more })
/** mei owns; ana and otto keep; lin only belongs. `keeper` looks after method@1. */
async function studio(keeper: string) {
  const w = await world(); await w.join('ana', 'studio', ['member', 'maintainer']); await w.join('otto', 'studio', ['member', 'maintainer']); await judgeAll(w)
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE org_id='studio' AND status='candidate'; END $$`)
  await put(w, 'method@1', { author: keeper, keeper }); const at = (u: string) => w.session(u, 'claude_code', 'studio')
  return { w, mei: await at('mei'), ana: await at('ana'), otto: await at('otto'), lin: await at('lin') }
}
const listed = async (w: World, u: string) => (await viewWaiting(w.env, `user_${u}`)).orgs.find((o) => o.place.id === 'studio')!
const notice = async (w: World, who: Session): Promise<Obj> => { await w.sql('DELETE FROM attention_told'); return (await who.call('search_assets', { query: '字幕' })).attention ?? {} }
const PASS = { sample_digest: 'sample-1', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。' }

test('the only owner changes the method they look after: another maintainer accepts, checks and approves it, on the pages alone', async () => {
  const { w, mei, otto, lin } = await studio('mei'), s = await startTestService(w); close.push(s.close); const { page, press } = walk(s, 'studio')
  const { submission_id: id } = await submit(mei, change('method@1'), 'propose_change')
  assert.deepEqual((await listed(w, 'ana')).proposals.map((p) => p.id), [id]); assert.equal((await notice(w, otto))['proposals'], 1); assert.deepEqual((await listed(w, 'mei')).proposals, []); assert.deepEqual((await listed(w, 'lin')).proposals, [])
  assert.match(main(await page('mei', `/do/proposal/${id}`)), /这是你自己提交的内容/); await rejects(lin.call('resolve_submission', { submission_id: id, expected_version: 1, decision: 'accept', reason: '我来接受' }), 'NOT_FOUND')
  const accepted = await press('ana', await page('ana', `/do/proposal/${id}`), 'decision', 'accept', { reason: '例子清楚，进入检查' }); assert.match(accepted.url, /\/do\/version\/method@2\/studio\/accepted$/)
  assert.match(main(await press('ana', accepted, 'step', 'both', { rubric: 'judgment@1', sample: '竖屏片头 第 2 版', verdict: 'pass', reasons: '重叠都找到了。', blind: 'yes', holdout: 'yes' })), /可以看到它的同事，现在就能找到并使用它/)
  assert.equal((await w.sql(`SELECT status FROM asset_versions WHERE asset_id='method' AND revision=2`))[0]!['status'], 'verified')
  // What only its maintainer or an owner decides stays with them.
  assert.doesNotMatch(main(await page('ana', '/do/version/method@2')), /\/do\/access\//); await rejects(otto.call('approve_version', { ref: 'method@2', reason: '改日期', revalidate_at: '2027-03-01T00:00:00Z' }), 'FORBIDDEN')
})

test('through an agent the same: the list, the check, the approval, and never by the author', async () => {
  const { w, mei, ana, otto } = await studio('ana'), { submission_id: id } = await submit(ana, change('method@1'), 'propose_change')
  assert.deepEqual((await listed(w, 'mei')).proposals.map((p) => p.id), [id], 'an owner finds it as well'); assert.equal((await notice(w, mei))['proposals'], 1)
  const { ref } = await accept(otto, id); assert.deepEqual((await listed(w, 'otto')).checks.map((x) => x.ref), [ref]); await rejects(ana.confirmed('record_review', { target: `asset:${ref}`, ...PASS }).then((r) => (r.independent ? r : ana.call('approve_version', { ref, reason: '自己批准' }))), 'FORBIDDEN')
  const checked = await otto.confirmed('record_review', { target: `asset:${ref}`, ...PASS }); assert.match(checked.next, /可以打开这里看看是否能批准/)
  assert.deepEqual((await listed(w, 'otto')).approvals.map((x) => x.ref), [ref]); assert.equal((await notice(w, otto))['to_approve'], 1)
  assert.equal((await otto.confirmed('approve_version', { ref, reason: '独立复验通过' })).status, 'verified')
})

test('it widens nothing else: what a member changes, what only some people may see and what names a reviewer stay where they were', async () => {
  const { w, mei, ana, otto, lin } = await studio('ana'), WRONG = '只有这项资产的维护人或指定审核人可以处理。'
  const members = (await submit(lin, change('method@1'), 'propose_change')).submission_id; assert.deepEqual((await listed(w, 'otto')).proposals, []); assert.deepEqual((await listed(w, 'ana')).proposals.map((p) => p.id), [members])
  assert.equal((await rejects(accept(otto, members), 'FORBIDDEN')).message, WRONG); const { ref } = await accept(ana, members); await otto.confirmed('record_review', { target: `asset:${ref}`, ...PASS }); await rejects(otto.call('approve_version', { ref, reason: '代批' }), 'FORBIDDEN'); assert.deepEqual((await listed(w, 'otto')).approvals, [])
  await put(w, 'secret@1', { author: 'ana', keeper: 'ana', scope: 'restricted' })
  const some = (await submit(ana, change('secret@1', { audience: 'restricted', reader_ids: ['user_lin'] }), 'propose_change')).submission_id; assert.deepEqual((await listed(w, 'otto')).proposals, []); assert.deepEqual((await listed(w, 'mei')).proposals, [])
  await rejects(accept(otto, some), 'FORBIDDEN'); const kept = (await accept(mei, some)).ref; await assert.rejects(otto.call('approve_version', { ref: kept, reason: '代批' }))
  await put(w, 'named@1', { author: 'ana', keeper: 'ana' }); const named = (await submit(ana, change('named@1', { reviewer_id: 'user_lin' }), 'propose_change')).submission_id
  assert.deepEqual([(await listed(w, 'lin')).proposals.map((p) => p.id), (await listed(w, 'otto')).proposals], [[named], []])
})
