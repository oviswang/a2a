/** The recurring look that a person's own agent makes: offered once, says only what is new, and nothing when nothing is. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { share, submit, world } from './assets-fixtures.ts'
import { rejects, type Session, type World } from '../harness.ts'

type Obj = Record<string, any>
const on = (w: World, who: string, org = 'studio') => w.connect(who, 'other', { singleOrg: org }), look = (s: Session, more = {}): Promise<Obj> => s.call('list_waiting', { scheduled: true, ...more }), ask = (s: Session, more = {}): Promise<Obj> => s.call('list_waiting', more)
const offer = (s: Session, title: string) => submit(s, share('skill', { title, export_allowed: false, origin: undefined, payload: { ...(share('skill')['payload'] as object), steps: `做法 ${title}` } })), refs = (r: Obj): string[] => r['items'].map((x: Obj) => x['ref'])

test('the first question brings the offer, once and never again, whichever agent asks', async () => {
  const w = await world(), mei = await on(w, 'mei'), other = await on(w, 'mei'), first = await ask(mei)
  assert.match(first['offer'].ask, /每个工作日早上.*没事我不出声/); assert.match(first['offer'].task, /scheduled:true[^]*a call fails, call again and do as just_told says[^]*quiet is true, end without any message[^]*approve, answer, send and change nothing/); assert.match(first['offer'].how, /^Only if you yourself can set up a recurring task[^]*once[^]*Only after a yes[^]*do not mention it again/)
  for (const s of [mei, other]) assert.equal((await ask(s))['offer'], undefined)
  assert.ok((await ask(await on(w, 'zhou')))['offer'], 'each person is asked for themselves')
})
test('a look says what is new and then nothing; what was heard with the offer is not new', async () => {
  const w = await world(), lin = await on(w, 'lin'), mei = await on(w, 'mei'); await offer(lin, '甲'); await ask(mei)
  assert.deepEqual([(await look(mei))['quiet'], (await look(mei))['items']], [true, []])
  const { submission_id: id } = await offer(lin, '乙'), now = await look(mei); assert.deepEqual([now['quiet'], now['total'], refs(now), now['offer']], [false, 1, [id], undefined])
  assert.equal((await look(await on(w, 'mei')))['quiet'], true, 'another of their agents does not say it again'); assert.ok(refs(await ask(mei)).includes(id), 'asked by the person, all of it is there')
  // Gone and back again is new. What waits for others is never told.
  assert.equal((await look(lin))['items'].some((x: Obj) => x['group'] === 'waiting'), false)
  await w.sql(`UPDATE reminders SET seen=ARRAY(SELECT x FROM unnest(seen) x WHERE x NOT LIKE $1) WHERE user_id='user_mei'`, [`proposal:${id}#%`]); assert.deepEqual(refs(await look(mei)), [id])
})
test('set up without an offer: the first look tells all, and no offer follows', async () => {
  const w = await world(), mei = await on(w, 'mei'), all = refs(await ask(await on(w, 'zhou'))), lin = await on(w, 'lin'); await offer(lin, '甲'); await offer(lin, '乙')
  const first = await look(mei, { limit: 1 }); assert.deepEqual([first['items'].length, first['has_more'], first['total'] >= 2], [1, true, true]); assert.equal((await ask(mei))['offer'], undefined); assert.ok(Array.isArray(all))
  await rejects(look(mei, { view: 'decisions' }), 'INVALID')
})
test('a preview that waits for their yes is told once', async () => {
  const w = await world(), lin = await on(w, 'lin'); await ask(lin); await look(lin)
  await lin.call('prepare_share', share('skill', { title: '待确认', export_allowed: false, origin: undefined })); const r = await look(lin); assert.deepEqual([r['quiet'], r['confirmations'].count], [false, 1]); assert.equal((await look(lin))['quiet'], true)
})
test('nobody else may know of it, a kind of client may be left out, and while nothing may be written there is no offer', async () => {
  const w = await world(); w.env.schedulesOffFor = new Set(['codex']); const codex = await w.connect('mei', 'codex', { singleOrg: 'studio' }), mei = await on(w, 'mei')
  assert.equal((await ask(codex))['offer'], undefined); assert.ok((await ask(mei))['offer'], 'and it is not used up there')
  await w.env.db.tx({ user: 'user_lin', org: 'studio' }, async (tx) => assert.deepEqual(await tx.rows('SELECT * FROM reminders'), [])); await assert.rejects(w.env.db.tx({ user: 'user_lin', org: 'studio' }, (tx) => tx.run(`INSERT INTO reminders VALUES ('studio','user_mei','weekly',now())`)), /row-level security/)
})
test('the look back on Friday is offered after the first thing somebody left for the others, once', async () => {
  const w = await world(), lin = await on(w, 'lin'), one = await offer(lin, '甲') as Obj, two = await offer(lin, '乙') as Obj
  assert.match(one['offer'].ask, /每周五/); assert.match(one['offer'].task, /weekly_summary[^]*send nothing before I say yes/); assert.equal(two['offer'], undefined)
})
