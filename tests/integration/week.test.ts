/** The week in a few numbers, asked in the conversation; and a check that the workflow leaves to a named member, recorded by somebody else. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newId } from '#core/util.ts'
import { share, submit, world } from './assets-fixtures.ts'
import { type Session } from '../harness.ts'

type Obj = Record<string, any>
const w = await world({ useFirst: true }); await w.join('kim', 'studio')
const on = (n: string) => w.connect(n, 'other', { singleOrg: 'studio' }), [mei, lin, zhou, kim] = [await on('mei'), await on('lin'), await on('zhou'), await on('kim')]
const piece = (title: string, more = {}) => share('skill', { title, export_allowed: false, details: { ...share('skill')['details'], goal: `做好 ${title}` }, origin: undefined, ...more })
const says = async (s: Session, ref: string, outcome: 'worked' | 'wrong') => s.call('give_feedback', { use_id: (await s.call('report_use', { ref, purpose: 'internal_production', task_alias: newId('job'), explicit: true })).use_id, outcome })
const week = async (s: Session): Promise<Obj> => s.call('weekly_summary'), refs = (x: Obj): string[] => x['first'].map((v: Obj) => v['ref'])

test('what is new, what helped and what was stopped, without a word about who', async () => {
  await w.sql(`UPDATE asset_versions SET verified_at=$1 WHERE verified_at IS NOT NULL`, [new Date(w.clock.getTime() - 30 * 86_400_000)])      // the examples are older
  const before = await week(zhou), one = (await submit(lin, piece('标题三种写法'))).ref, two = (await submit(lin, piece('封面留白'))).ref
  await says(lin, one, 'worked'); assert.ok(!refs((await week(zhou)).helped).includes(one), 'its author saying so is not help for a colleague')
  await says(zhou, one, 'worked'); await says(kim, two, 'wrong')
  const now = await week(zhou)
  assert.equal(now['added'].total, before['added'].total + 1, 'the paused one is not offered as new'); assert.deepEqual([refs(now['added']).includes(one), refs(now['helped']), refs(now['stopped'])], [true, [one], [two]])
  assert.deepEqual([now['helped'].first[0].proven, now['quiet'], 'unanswered' in now, 'unanswered' in await week(mei)], [false, false, false, true])
  assert.ok((await week(lin)).waits.first.some((x: Obj) => x['ref'] === two), 'its author is told what to decide')
  assert.doesNotMatch(JSON.stringify([now['added'], now['helped'], now['stopped']]), /user_|林|周|author|by"/)
  await says(kim, one, 'worked'); assert.equal((await week(zhou)).helped.first[0].proven, true)
})

test('after a week it is not new any more, and asking changes nothing', async () => {
  const all = async () => Promise.all(['uses', 'feedback', 'asset_versions', 'attention_told', 'confirmations'].map((t) => w.sql(`SELECT md5(coalesce(string_agg(x::text, ',' ORDER BY x::text), '')) AS h FROM ${t} x`)))
  const was = await all(), then = w.clock; w.clock = new Date(w.clock.getTime() + 8 * 86_400_000)
  const later = await week(kim); assert.deepEqual([later['added'].total, later['helped'].total], [0, 0]); assert.equal(later['stopped'].total, 1, 'what is paused stays until somebody decides')
  w.clock = then; assert.deepEqual(await all(), was)
})

test('what somebody may not see is not in their week', async () => {
  const { id } = (await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at)
    SELECT org_id,asset_id,99,kind,'只给指定的人看',author_id,author_alias,'restricted',rights,license_id,payload,'d99',applicability,'verified',$1 FROM asset_versions WHERE org_id='studio' AND kind='skill' AND status='verified' ORDER BY asset_id LIMIT 1 RETURNING asset_id AS id`, [w.clock]))[0]!
  for (const s of [zhou, kim, mei, lin]) assert.doesNotMatch(JSON.stringify(await week(s)), new RegExp(`${id}@99|只给指定的人看`))
})

test('a step written for a named member stays open when somebody else recorded it', async () => {
  const alias = async (u: string): Promise<string> => (await w.sql(`SELECT alias FROM memberships WHERE org_id='studio' AND user_id=$1`, [u]))[0]!['alias'], named = await alias('user_kim'), other = await alias('user_zhou')
  const flow = (by: string, title: string) => share('workflow', { title, export_allowed: false, origin: undefined, payload: { sequence: '核对，再交付', human_gate: '有人核对', recovery: '重新核对' }, details: { ordered_steps: [{ id: 'look', action: '核对字幕', confirm: '字幕已核对', by }, { id: 'send', action: '交付' }], required_checks: ['look'], resume_point: 'look' } })
  const start = async (by: string) => { const { ref } = await submit(lin, flow(by, `交付流程 ${by}`)), { use_id } = await zhou.call('report_use', { ref, purpose: 'internal_production', task_alias: newId('job'), explicit: true }); return { ref, use_id, at: () => zhou.call('check_workflow', { ref, next_step: 'send', use_id }) } }
  const a = await start(named), step = { use_id: a.use_id, ref: a.ref, step_id: 'look', basis: '抽查三段，没有问题' }
  const r = await zhou.call('record_checkpoint', step); assert.equal(r.still_open.length, 1); assert.match(r.note, new RegExp(`由${named}本人确认，所以还没有完成`))
  const open = await a.at(); assert.equal(open.can_continue, false); assert.deepEqual([open.recorded[0].by, open.recorded[0].instead_of], [other, named])
  assert.equal((await zhou.call('record_checkpoint', step)).still_open.length, 1, 'the same words again do not close it either')
  const own = await kim.call('record_checkpoint', step); assert.deepEqual([own.still_open, /已记下由你确认/.test(own.note)], [[], true]); assert.equal((await a.at()).can_continue, true)
  // A role is a text: nobody here knows who holds it, so whoever uses the workflow confirms it.
  const b = await start('交付负责人'); await zhou.call('record_checkpoint', { ...step, use_id: b.use_id, ref: b.ref }); const done = await b.at(); assert.deepEqual([done.can_continue, 'instead_of' in done.recorded[0]], [true, false])
})
