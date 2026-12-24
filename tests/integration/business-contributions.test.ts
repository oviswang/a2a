import test from 'node:test'
import assert from 'node:assert/strict'
import { drainOutbox } from '#domain/worker.ts'
import { separable } from '#domain/business/reuse.ts'
import { rejects, type Session, type World } from '../harness.ts'
import { complete, connect, deliver, EXPERIMENT, register, use, world, type Connector } from './business.kit.ts'

const SKILL = 'skill@1'
/** lin wrote skill@1. Members r1..rN reuse it, mei reviews, zhou never does. */
async function team(n: number) {
  const w = await world(), names = Array.from({ length: n }, (_, i) => `r${i + 1}`)
  for (const name of names) await w.join(name, 'studio')
  const mei = await w.session('mei', 'claude_code', 'studio'), lin = await w.session('lin', 'claude_code', 'studio'), c = await connect(w, mei)
  const people: Record<string, Session> = { lin }
  for (const name of names) people[name] = await w.session(name, 'codex', 'studio')
  await mei.call('register_experiment', EXPERIMENT)
  return { w, names, mei, lin, c, people }
}
/** Moves past the end of the month, runs the monthly job, and opens a fresh session. */
async function newYear(w: World): Promise<Session> {
  w.clock = new Date('2027-01-02T08:00:00Z')
  await w.sql(`UPDATE outbox SET next_at=now() WHERE topic='contributions.publish'`)
  await drainOutbox(w.env)
  assert.deepEqual(await w.sql(`SELECT topic FROM outbox WHERE last_error_code IS NOT NULL`), [])
  return w.session('lin', 'claude_code', 'studio')
}
const mine = async (s: Session, window?: string, ref = SKILL) => (await s.call('get_my_contributions', window ? { window } : {})).versions.find((v: any) => v.ref === ref)
const reuseAll = async (w: World, c: Connector, mei: Session, people: Record<string, Session>, names: string[]) => {
  for (const n of names) await register(mei, n, { user: n })
  for (const n of names) await complete(w, c, people[n]!, mei, n)
}

test('[C22] below the floor, or when queries are repeated and shifted, only the allowed state is shown', async () => {
  const { w, names, mei, lin, c, people } = await team(6)
  await reuseAll(w, c, mei, people, names.slice(0, 4))
  await rejects(lin.call('get_my_contributions', { window: '2026-12' }), 'INVALID')                      // the open month cannot be watched
  for (const slice of [{ user: 'r1' }, { member: 'r1' }, { team: 'a' }, { asset: SKILL }, { window: '2026-W51' }, { window: '2026-11', project: 'story-in-house' }, { from: '2026-12-01' }]) await rejects(lin.call('get_my_contributions', slice), 'INVALID')
  const four = await newYear(w), shown = await mine(four, '2026-12')
  assert.equal((await w.sql('SELECT distinct_reusers FROM contribution_snapshots'))[0].distinct_reusers, 4, 'four people really did reuse it')
  assert.equal(shown.reuse.status, 'not_shown')
  assert.deepEqual(shown.reuse, (await mine(four, '2026-12', 'knowledge@1')).reuse, 'four reusers and none look the same')
  assert.deepEqual(shown.reuse, (await mine(four, '2026-10')).reuse)
  assert.equal(shown.state, '独立验证通过')
  const text = JSON.stringify(await four.call('get_my_contributions', { window: '2026-12' }))
  for (const secret of [...names.map((n) => `"${n}"`), 'user_r', 'piece-', 'clip-', 'story-in-house', 'distinct_reusers', 'zhou', 'mei']) assert.equal(text.includes(secret), false, secret)
  await rejects((await w.session('r1', 'codex', 'studio')).call('get_my_contributions', { user: 'lin' }), 'INVALID')
  assert.equal(await mine(await w.session('r1', 'codex', 'studio')), undefined, 'nobody sees anyone else\'s feedback')

  // At the floor a number appears, and then it is frozen: repeats and later events cannot be differenced.
  await frozenOncePublished()
})
async function frozenOncePublished() {
  const { w, names, mei, c, people } = await team(6)
  await reuseAll(w, c, mei, people, names.slice(0, 5))
  const lin = await newYear(w)
  assert.deepEqual((await mine(lin)).reuse, { status: 'disclosed', successful_reuses: 5 })
  const first = await lin.call('get_my_contributions', { window: '2026-12' })
  await w.sql(`INSERT INTO outbox(org_id,topic,event_key,payload) VALUES ('studio','contributions.publish','again','{"month":"2026-12"}')`)
  await drainOutbox(w.env)
  assert.deepEqual(await lin.call('get_my_contributions', { window: '2026-12' }), first)
  // One person's withdrawal must not turn 5 into 4: the number goes away instead.
  await deliver(w, c, { event_id: 'w-1', delivery_id: 'piece-r1', source_revision: 2, status: 'withdrawn' })
  assert.deepEqual((await mine(lin)).reuse, (await mine(lin, '2026-10')).reuse)
}

test('a number that would mean "everybody" is not shown either', async () => {
  const { w, names, mei, c, people } = await team(5)
  await w.sql(`UPDATE memberships SET status='left' WHERE org_id='studio' AND user_id='user_zhou'`)
  await reuseAll(w, c, mei, people, names)
  await w.sql(`UPDATE memberships SET status='left' WHERE org_id='studio' AND user_id='user_mei'`)
  assert.equal((await mine(await newYear(w))).reuse.status, 'not_shown')
})

test('[C24] only distinct pieces, reused by others, independently reviewed and still accepted are counted', async () => {
  const { w, names, mei, lin, c, people } = await team(6), good = names.slice(0, 5)
  for (const n of names) await register(mei, n, { user: n })
  await register(mei, 'second', { user: 'r1' }); await register(mei, 'helped', { user: 'r2' }); await register(mei, 'withdrawn', { user: 'r3' }); await register(mei, 'self', { user: 'lin' })
  await register(mei, 'same-piece', { user: 'r4' }); await register(mei, 'no-receipt', { user: 'r5' })
  for (const n of good) await complete(w, c, people[n]!, mei, n)
  await complete(w, c, people['r1']!, mei, 'second')
  await deliver(w, c, { event_id: 'ev-r1', delivery_id: 'piece-r1' })                                      // the same receipt again
  await deliver(w, c, { event_id: 'ev-r1-copy', delivery_id: 'piece-r1' })                                 // and under a new id
  await complete(w, c, people['r2']!, mei, 'helped', { result: { author_help: true } })
  await complete(w, c, people['r3']!, mei, 'withdrawn')
  await deliver(w, c, { event_id: 'gone', delivery_id: 'piece-withdrawn', source_revision: 2, status: 'withdrawn' })
  await complete(w, c, lin, mei, 'self')
  await complete(w, c, people['r5']!, mei, 'no-receipt', { receipt: null })
  const again = await use(people['r4']!, { delivery: { project: 'story-in-house', delivery_id: 'piece-r4', revision: 1 } })
  await mei.call('record_result', { experiment_id: 'exp', opportunity_id: 'same-piece', outcome: 'passed', author_help: false, completed_at: w.clock.toISOString(), use_id: again.use_id })
  await use(people['r6']!)                                                                                 // reported a use, delivered nothing
  await people['r6']!.call('report_use', { ref: 'asset:skill@1', purpose: 'internal_review', task_alias: '只看了一遍' })
  const zhou = await w.session('zhou', 'codex', 'studio')                                                  // reads and downloads it, and never reports a use
  assert.equal((await zhou.call('get_version', { ref: SKILL })).ref, SKILL)
  assert.ok((await zhou.call('request_download', { ref: SKILL })).content.length > 0)
  const feedback = await (await newYear(w)).call('get_my_contributions', { window: '2026-12' })
  assert.deepEqual(feedback.versions.find((v: any) => v.ref === SKILL).reuse, { status: 'disclosed', successful_reuses: 6 }, 'five first pieces and one second piece')
  assert.equal((await w.sql('SELECT distinct_reusers FROM contribution_snapshots WHERE asset_id=$1', ['skill']))[0].distinct_reusers, 5)
  assert.equal(/避免|节省|prevented|avoided|saved/.test(JSON.stringify(feedback)), false, 'no claim about mistakes avoided')
})

test('[C23] notices off means none are sent; after leaving, the old session cannot ask either', async () => {
  const run = async (after: (w: World, lin: Session) => Promise<void>) => {
    const { w, names, mei, lin, c, people } = await team(6)
    await w.sql(`UPDATE orgs SET background_notices=true WHERE id='studio'`)
    assert.deepEqual(await lin.call('set_contribution_preferences', { notices: true }), { notices: true, organization_allows_notices: true })
    await after(w, lin)
    await reuseAll(w, c, mei, people, names.slice(0, 5))
    return { w, old: lin }
  }
  const sent = (w: World) => w.sql('SELECT user_id, asset_id FROM contribution_notices')

  const on = await run(async () => {}), reader = await newYear(on.w)
  assert.deepEqual(await sent(on.w), [{ user_id: 'user_lin', asset_id: 'skill' }], 'with both switches on there is something to send')
  assert.equal((await reader.call('get_my_contributions')).notices.length, 1)
  await reader.call('set_contribution_preferences', { notices: false })
  assert.deepEqual([await sent(on.w), (await reader.call('get_my_contributions')).notices], [[], []], 'turning them off clears what waits')

  const off = await run(async (_w, lin) => { await lin.call('set_contribution_preferences', { notices: false }) }), calm = await newYear(off.w)
  assert.deepEqual(await sent(off.w), [])
  assert.equal((await mine(calm)).reuse.status, 'disclosed', 'asking still works')

  // Leaving is another module's operation; this is the state it produces.
  const left = await run(async (w) => { await w.sql(`UPDATE memberships SET status='left', epoch=epoch+1, ended_at=now() WHERE org_id='studio' AND user_id='user_lin'`) })
  await rejects(left.old.call('get_my_contributions'), 'ORG_NOT_SELECTED')
  await rejects(left.old.call('set_contribution_preferences', { notices: true }), 'ORG_NOT_SELECTED')
  left.w.clock = new Date('2027-01-02T08:00:00Z')
  await left.w.sql(`UPDATE outbox SET next_at=now() WHERE topic='contributions.publish'`)
  await drainOutbox(left.w.env)
  assert.equal((await left.w.sql('SELECT disclosed_count FROM contribution_snapshots'))[0].disclosed_count, 5, 'the reuse did happen')
  assert.deepEqual(await sent(left.w), [])
  await rejects(left.old.call('get_my_contributions'), 'ORG_NOT_SELECTED')
})

test('reusing a capability credits the authors of the versions it requires', async () => {
  const { w, names, mei, c, people } = await team(6)
  for (const n of names.slice(0, 5)) await register(mei, n, { user: n, method: 'capability:subtitle-check@1' })
  for (const n of names.slice(0, 5)) await complete(w, c, people[n]!, mei, n, { ref: 'capability:subtitle-check@1' })
  assert.equal((await mine(await newYear(w))).reuse.successful_reuses, 5)
})

test('the numbers of one author cannot be subtracted to find a few people, and a repeated run adds none', async () => {
  const { w, names, mei, c, people } = await team(7), shared = names.slice(0, 5)
  for (const n of names) await register(mei, n, { user: n, method: shared.includes(n) ? 'capability:subtitle-check@1' : 'asset:skill@1' })
  for (const n of shared) await complete(w, c, people[n]!, mei, n, { ref: 'capability:subtitle-check@1' })
  await complete(w, c, people['r6']!, mei, 'r6')                                                           // only the skill, so skill@1 has one more
  const numbers = async (s: Session) => ((await s.call('get_my_contributions')).versions as any[]).filter((v) => v.reuse.status === 'disclosed').map((v) => v.reuse.successful_reuses)
  const lin = await newYear(w), shown = await numbers(lin), stored = await w.sql('SELECT * FROM contribution_snapshots ORDER BY asset_id, revision')
  assert.equal(stored.find((r) => r.asset_id === 'skill').distinct_reusers, 6)
  assert.ok(shown.length > 1); assert.deepEqual([...new Set(shown)], [5], 'only equal numbers side by side')
  assert.equal((await mine(lin)).reuse.status, 'not_shown', '6 next to 5 would single out one person')

  // A version that was not in the frozen month cannot join it later, next to numbers already read.
  await w.sql(`DELETE FROM contribution_snapshots WHERE asset_id='skill'`)
  await w.sql(`INSERT INTO outbox(org_id,topic,event_key,payload) VALUES ('studio','contributions.publish','again','{"month":"2026-12"}')`)
  await drainOutbox(w.env)
  assert.deepEqual(await w.sql('SELECT * FROM contribution_snapshots ORDER BY asset_id, revision'), stored.filter((r) => r.asset_id !== 'skill'))
})

test('counts are shown together only if every group they can isolate is large enough', () => {
  const version = (pieces: Record<string, string[]>) => ({ deliveries: new Map(Object.entries(pieces).map(([p, who]) => [p, new Set(who)])) })
  const many = (tag: string, n: number, who = tag) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${tag}${i}`, [`${who}${i}`]]))
  const a = version({ ...many('a', 5), ...many('b', 5), ...many('c', 5) }), b = version(many('b', 5)), c = version(many('c', 5))
  assert.equal(separable([a, b, c], 5), true)
  assert.equal(separable([version({ ...many('a', 5), extra: ['a0'] }), version(many('a', 5))], 5), false, 'one more piece by the same people is still one person')
  assert.equal(separable([a, version({ ...many('b', 5), ...many('c', 4) })], 5), true)
  // Each pair is fine by itself, but the first minus the other two leaves a single piece.
  const all = version({ ...many('b', 5), ...many('c', 5), last: ['x'] })
  assert.deepEqual([separable([all, b], 5), separable([all, c], 5), separable([all, b, c], 5)], [true, true, false])
})

test('trying out a version under review is not reuse', async () => {
  const { w, names, mei, c, people } = await team(6)
  await w.sql(`UPDATE asset_versions SET status='candidate', verified_at=NULL WHERE org_id='studio' AND asset_id='skill' AND revision=1`)
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) SELECT 'studio','g-'||user_id,'skill',1,user_id,'{read,review}','review','user_mei' FROM memberships WHERE org_id='studio' AND alias LIKE 'r_'`)
  for (const n of names.slice(0, 5)) await register(mei, n, { user: n })
  for (const n of names.slice(0, 5)) await complete(w, c, people[n]!, mei, n, { purpose: 'internal_review' })
  assert.deepEqual([...new Set((await w.sql('SELECT trial FROM uses')).map((u) => u.trial))], [true])
  const [arm] = (await mei.call('pilot_summary', { experiment_id: 'exp' })).arms
  assert.deepEqual([arm.reuse.passed, arm.proven_reuse.passed, arm.not_counted], [0, 0, { trial_use: 5 }])
  await newYear(w)
  assert.deepEqual(await w.sql('SELECT * FROM contribution_snapshots'), [])
})

test('practice data never becomes a contribution', async () => {
  const { w, names, mei, c, people } = await team(6)
  await mei.call('register_experiment', { ...EXPERIMENT, experiment_id: 'practice', synthetic: true, plan: {} })
  for (const n of names.slice(0, 5)) await register(mei, n, { user: n, experiment_id: 'practice' })
  for (const n of names.slice(0, 5)) await complete(w, c, people[n]!, mei, n, { experiment: 'practice' })
  await newYear(w)
  assert.deepEqual(await w.sql('SELECT * FROM contribution_snapshots'), [])
})
