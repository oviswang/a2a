/** The recurring look leaves nothing out: more than fits comes with the next look, what a colleague changes is told again, and an answer that got lost can be fetched once more. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { put, share, submit, world } from './assets-fixtures.ts'
import { rejects, type Session, type World } from '../harness.ts'

type Obj = Record<string, any>
const on = (w: World, who: string) => w.connect(who, 'other', { singleOrg: 'studio' }), look = (s: Session, more = {}): Promise<Obj> => s.call('list_waiting', { scheduled: true, ...more }), refs = (r: Obj): string[] => r['items'].map((x: Obj) => x['ref'])
const propose = async (s: Session, title: string, reviewer?: string): Promise<string> => (await submit(s, share('skill', { title, export_allowed: false, origin: undefined, ...(reviewer ? { reviewer_id: `user_${reviewer}` } : {}), payload: { ...(share('skill')['payload'] as object), steps: `做法 ${title}` } }))).submission_id
/** As many as somebody would have to send in days, put there directly. */
const many = async (w: World, like: string, n: number): Promise<string[]> => (await w.sql(`INSERT INTO submissions SELECT (jsonb_populate_record(s, jsonb_build_object('submission_id','sub-many-'||i,'confirmation_id','many-'||i))).* FROM submissions s, generate_series(2,$2::int) i WHERE s.submission_id=$1 RETURNING submission_id`, [like, n])).map((r) => r.submission_id)

test('two, twenty-one and fifty-one named decisions, with room for one, twenty and fifty: all of them come, each once', async () => {
  for (const [n, limit] of [[2, 1], [21, undefined], [51, 50]] as const) {
    const w = await world(), lin = await on(w, 'lin'), mei = await on(w, 'mei'), room = limit ? { limit } : {}; await look(mei, { limit: 50 })
    const first = await propose(lin, '第一份', 'mei'), all = [first, ...await many(w, first, n)], a = await look(mei, room); assert.deepEqual([a['total'], a['items'].length, a['has_more'], !!a['rest']], [n, limit ?? 20, true, true])
    // Another of their agents, or a service that was started anew: what is left is in the database only.
    const b = await look(await on(w, 'mei'), room); assert.deepEqual([refs(b).length, b['has_more'], b['just_told']], [n - (limit ?? 20), false, undefined])
    assert.deepEqual([...refs(a), ...refs(b)].sort(), all.sort()); assert.equal((await look(mei, room))['quiet'], true)
  }
})
test('two agents that look at the same moment tell everything between them and nothing twice; what is theirs to decide comes first', async () => {
  const w = await world(), lin = await on(w, 'lin'), one = await on(w, 'mei'), two = await on(w, 'mei'); await look(one, { limit: 50 })
  const helps = await propose(lin, '谁都可以看'), named = [await propose(lin, '点名一', 'mei'), await propose(lin, '点名二', 'mei')]
  const [a, b] = await Promise.all([look(one, { limit: 1 }), look(two, { limit: 1 })]), c = await look(one, { limit: 1 }); assert.deepEqual([...refs(a!), ...refs(b!)].sort(), named.sort()); assert.deepEqual(refs(c), [helps])
})
test('an answer that got lost can be fetched again by the agent that asked, for ten minutes, and is not told twice otherwise', async () => {
  const w = await world(), lin = await on(w, 'lin'), mei = await on(w, 'mei'); await look(mei, { limit: 50 }); const id = await propose(lin, '甲', 'mei'); assert.deepEqual(refs(await look(mei)), [id])
  const next = await look(mei); assert.deepEqual([next['quiet'], next['items'], next['just_told'].count], [true, [], 1]); assert.match(next['just_told'].how, /Only if that answer did not arrive/)
  const cursor = next['just_told'].cursor; assert.deepEqual([refs(await look(mei, { cursor })), refs(await look(mei, { cursor }))], [[id], [id]])
  const other = await on(w, 'mei'); assert.equal((await look(other))['just_told'], undefined); await rejects(look(other, { cursor }), 'INVALID'); await rejects(look(mei, { cursor: '1' }), 'INVALID')
  // What may no longer be seen is not in it either.
  await w.sql(`UPDATE submissions SET status='withdrawn', content=NULL WHERE submission_id=$1`, [id]); assert.deepEqual(refs(await look(mei, { cursor })), [])
  w.clock = new Date(+w.clock + 11 * 60_000); assert.equal((await look(mei))['just_told'], undefined); await rejects(look(mei, { cursor }), 'INVALID')
})
test('a lost answer can still be fetched when the next one already has something new', async () => {
  const w = await world(), lin = await on(w, 'lin'), mei = await on(w, 'mei'); await look(mei, { limit: 50 }); const one = await propose(lin, '甲', 'mei'); await look(mei); w.advance(1); const two = await propose(lin, '乙', 'mei'), next = await look(mei)
  assert.deepEqual([refs(next), next['just_told'].count], [[two], 1]); assert.deepEqual(refs(await look(mei, { cursor: next['just_told'].cursor })), [one]); w.advance(1); assert.deepEqual(refs(await look(mei, { cursor: (await look(mei))['just_told'].cursor })), [two])
})
test('what the asker adds is told once to whoever deals with it, their own steps are not, and a second question of a maintainer reaches the asker', async () => {
  const w = await world(); w.env.orgLearning = 'on'; await w.join('lori', 'studio'); const mei = await on(w, 'mei'), page = await w.session('mei', 'codex', 'studio'), s = await on(w, 'lori'); await look(mei, { limit: 50 }); await look(s, { limit: 50 })
  const { question_id: id } = await s.confirmed('leave_question', { task_kind: 'cover_review', text: '请复核周三排期是否适用。' }) as Obj; assert.deepEqual(refs(await look(mei)), [id])
  const version = async () => (await w.sql('SELECT version FROM questions WHERE question_id=$1', [id]))[0].version
  await page.call('handle_question', { question_id: id, version: await version(), action: 'claim' }); assert.equal((await look(mei))['quiet'], true, 'they took it themselves')
  await s.confirmed('leave_question', { question_id: id, text: '排期变更为周四，原先的周三作废。' }); const told = await look(mei); assert.deepEqual([refs(told), told['items'][0].duty], [[id], 'yours']); assert.match(told['items'][0].why, /又补充了内容/); assert.ok(!JSON.stringify(told).includes('周四'), 'only that there is something'); assert.equal((await look(mei))['quiet'], true)
  await page.confirmed('handle_question', { question_id: id, version: await version(), action: 'ask', text: '哪个平台？' }); assert.deepEqual(refs(await look(s)), [id]); assert.equal((await look(s))['quiet'], true); assert.equal((await look(mei))['quiet'], true)
  await s.confirmed('leave_question', { question_id: id, text: '抖音。' }); assert.deepEqual(refs(await look(mei)), [id]); await page.confirmed('handle_question', { question_id: id, version: await version(), action: 'ask', text: '横屏还是竖屏？' })
  const again = await look(s); assert.deepEqual(refs(again), [id], 'asked twice between two looks'); assert.match(again['items'][0].why, /又有话要问/)
  assert.ok(!(await w.sql(`SELECT seen FROM reminders`)).some((r) => /周|抖音|屏/.test(JSON.stringify(r))), 'no text is kept')
})
test('what becomes theirs to decide is told, by the way it really happens: the maintainer hands the method over', async () => {
  const w = await world(); await w.join('kit', 'studio', ['member', 'maintainer']); await w.join('boss', 'studio', ['member', 'owner']); await put(w, 'cut@1', { keeper: 'mei' }); const lin = await on(w, 'lin'), kit = await on(w, 'kit'), id = await propose(lin, '改剪辑')
  await w.sql(`UPDATE submissions SET asset_id='cut', base_revision=1, purpose='change' WHERE submission_id=$1`, [id]); const before = await look(kit, { limit: 50 }), was = before['items'].find((x: Obj) => x['ref'] === id)
  await (await w.session('boss', 'codex', 'studio')).confirmed('assign_maintainer', { type: 'asset', id: 'cut', user_id: 'user_kit' }); const now = await look(kit), it = now['items'].find((x: Obj) => x['ref'] === id)
  assert.deepEqual([was?.group ?? null, it?.group, it?.duty, now['quiet']], [was ? 'act' : null, 'decide', 'yours', false]); assert.equal((await look(kit))['quiet'], true)
})
test('what the first full list showed is not told again, a later preview is; what an older service kept still counts', async () => {
  const w = await world(), mei = await on(w, 'mei'), lin = await on(w, 'lin'), prepare = (title: string) => mei.call('prepare_share', share('skill', { title, export_allowed: false, origin: undefined })); await prepare('待确认')
  assert.equal((await mei.call('list_waiting', {}) as Obj)['confirmations'].count, 1); assert.equal((await look(mei))['quiet'], true); await prepare('另一份'); assert.equal((await look(mei))['confirmations'].count, 1); assert.equal((await look(mei))['quiet'], true)
  const id = await propose(lin, '甲'); await w.sql(`UPDATE reminders SET seen=(SELECT array_agg(split_part(x,'#',1)) FROM unnest(seen) x WHERE x NOT LIKE 'last|%')||$1::text WHERE user_id='user_mei'`, [`proposal:${id}`]); assert.equal((await look(mei))['quiet'], true)
})
test('somebody who left and came back starts anew, and one who left hears nothing', async () => {
  const w = await world(); await w.join('ivy', 'studio', ['member', 'maintainer']); const lin = await on(w, 'lin'), ivy = await on(w, 'ivy'), id = await propose(lin, '甲'); assert.ok(refs(await look(ivy, { limit: 50 })).includes(id)); assert.equal((await look(ivy))['quiet'], true)
  await w.sql(`UPDATE memberships SET status='removed', epoch=epoch+1, ended_at=$1 WHERE user_id='user_ivy' AND org_id='studio'`, [w.clock]); await assert.rejects(look(ivy)); w.clock = new Date(+w.clock + 60_000)
  await w.sql(`UPDATE memberships SET status='active', epoch=epoch+1, joined_at=$1, ended_at=NULL WHERE user_id='user_ivy' AND org_id='studio'`, [w.clock]); const back = await on(w, 'ivy'); assert.ok(refs(await look(back, { limit: 50 })).includes(id)); assert.equal((await look(back))['quiet'], true)
})
test('what is theirs to decide and still open is told again after three days, then once a week, after what is new, and never once it is done', async () => {
  const w = await world(), lin = await on(w, 'lin'), mei = await on(w, 'mei'), day = (n: number) => { w.clock = new Date(+w.clock + n * 86_400_000) }; await w.join('kit', 'studio', ['member', 'maintainer']); await look(mei, { limit: 50 })
  const mine = await propose(lin, '点名的', 'mei'), anybody = await propose(lin, '谁都可以看'); assert.deepEqual(refs(await look(mei)), [mine, anybody]); day(2); assert.equal((await look(mei))['quiet'], true)
  day(1); const next = await propose(lin, '新来的', 'mei'), third = await look(await on(w, 'mei')); assert.deepEqual(third['items'].map((x: Obj) => [x['ref'], x['still_open'] ?? null]), [[next, null], [mine, true]], 'by another agent, and what anybody could do is not repeated'); assert.equal((await look(mei))['quiet'], true)
  day(3); assert.deepEqual(refs(await look(mei)), [next]); day(3); assert.equal((await look(mei))['quiet'], true); day(1); const week = await look(mei, { limit: 1 }); assert.deepEqual([refs(week), week['has_more']], [[mine], false])
  await w.sql(`UPDATE submissions SET status='withdrawn', content=NULL WHERE submission_id=ANY($1)`, [[mine, next]]); day(30); assert.ok(!refs(await look(mei)).some((r) => [mine, next].includes(r)))
})
test('what an older service kept as told gets its time now, so that an open decision comes again', async () => {
  const w = await world(), lin = await on(w, 'lin'), mei = await on(w, 'mei'); await look(mei, { limit: 50 }); const id = await propose(lin, '甲', 'mei'); await look(mei)
  for (const kept of [`proposal:${id}`, `proposal:${id}#d0`]) { await w.sql(`UPDATE reminders SET seen=ARRAY[$1::text] WHERE user_id='user_mei'`, [kept]); assert.equal((await look(mei))['quiet'], true, kept); w.clock = new Date(+w.clock + 3 * 86_400_000); assert.deepEqual(refs(await look(mei)), [id], kept) }
})
test('two pages of the same millisecond, both lost: each is fetched by its own name, also one after the other', async () => {
  const w = await world(), lin = await on(w, 'lin'), mei = await on(w, 'mei'); await look(mei, { limit: 50 }); const one = await propose(lin, '甲', 'mei'), two = await propose(lin, '乙', 'mei')
  const a = refs(await look(mei, { limit: 1 })), b = refs(await look(mei, { limit: 1 })); assert.deepEqual([...a, ...b].sort(), [one, two].sort())
  const next = await look(mei), told = next['just_told']; assert.deepEqual([next['quiet'], next['items'], told.count, told.earlier.map((x: Obj) => x['count'])], [true, [], 1, [1]]); assert.match(told.how, /Only if that answer did not arrive[^]*before you decide to say nothing[^]*earlier/)
  assert.deepEqual(refs(await look(mei, { cursor: told.cursor })), b); assert.deepEqual(refs(await look(mei, { cursor: told.earlier[0].cursor })), a)
  const after = (await look(mei))['just_told']; assert.deepEqual([after.cursor, after.earlier], [told.cursor, undefined])
})
test('two looks of the same agent at once: each answer has a name of its own', async () => {
  const w = await world(), lin = await on(w, 'lin'), mei = await on(w, 'mei'); await look(mei, { limit: 50 }); for (const t of ['甲', '乙']) await propose(lin, t, 'mei')
  const both = (await Promise.all([look(mei, { limit: 1 }), look(mei, { limit: 1 })])).map(refs), { cursor, earlier } = (await look(mei))['just_told'], again = [refs(await look(mei, { cursor: earlier[0].cursor })), refs(await look(mei, { cursor }))]
  assert.deepEqual(again.flat().sort(), both.flat().sort()); assert.equal(new Set(both.flat()).size, 2)
})
test('the name of an answer is good for that connection, that person, that organization and this membership; otherwise it is said what to do instead', async () => {
  const w = await world(); await w.join('ivy', 'studio', ['member', 'maintainer']); await w.sql(`INSERT INTO orgs(id,name,created_by) VALUES ('annex','另一个组织','user_mei')`); await w.join('mei', 'annex', ['member', 'maintainer']); const lin = await on(w, 'lin'), mei = await on(w, 'mei'); await look(mei, { limit: 50 }); await propose(lin, '甲', 'mei'); await look(mei); const { cursor } = (await look(mei))['just_told']
  const refused = async (s: Session, c = cursor) => { await assert.rejects(look(s, { cursor: c }), (e: any) => e.code === 'INVALID' && /不带 scheduled 和 cursor/.test(e.message)) }
  await refused(await on(w, 'mei')); await refused(await on(w, 'ivy')); await refused(await w.connect('mei', 'other', { singleOrg: 'annex' })); await refused(mei, String(+w.clock)); assert.equal((await look(mei, { cursor }))['items'].length, 1)
  // Somebody who left and came back on the same connection: what was told before is gone, also its name.
  await w.sql(`UPDATE memberships SET joined_at=joined_at+interval '1 minute' WHERE user_id='user_mei' AND org_id='studio'`); await refused(mei)
  await look(mei, { limit: 50 }); const now = (await look(mei))['just_told'].cursor; assert.notEqual(now, cursor); w.advance(11); await refused(mei, now)
})
test('a right that was taken away meanwhile: what was told is not given once more', async () => {
  const w = await world(), lin = await on(w, 'lin'); await w.join('kit', 'studio', ['member', 'maintainer']); const kit = await on(w, 'kit'); await look(kit, { limit: 50 }); const id = await propose(lin, '谁都可以看'); assert.deepEqual(refs(await look(kit)), [id]); const { cursor } = (await look(kit))['just_told']
  await w.sql(`UPDATE memberships SET permissions=ARRAY['member'] WHERE user_id='user_kit' AND org_id='studio'`); assert.deepEqual(refs(await look(kit, { cursor })), [])
})
test('told by one agent only: the next morning the other one says it too, once, and as something that is still open', async () => {
  const w = await world(), lin = await on(w, 'lin'), codex = await on(w, 'mei'), claude = await on(w, 'mei'); await look(codex, { limit: 50 }); const id = await propose(lin, '今天要定的', 'mei'), help = await propose(lin, '谁都可以看'); assert.deepEqual(refs(await look(codex)), [id, help])
  w.advance(11); assert.equal((await look(claude))['quiet'], true); w.advance(23 * 60); const morning = await look(claude); assert.deepEqual(morning['items'].map((x: Obj) => [x['ref'], x['still_open']]), [[id, true]])
  for (let i = 0; i < 3; i++) { assert.equal((await look(codex))['quiet'], true); assert.equal((await look(claude))['quiet'], true); w.advance(13 * 60) }
})
test('an answer fetched again is the answer that was lost: all of it, whatever the limit, and still open where it said so', async () => {
  const w = await world(), lin = await on(w, 'lin'), a = await on(w, 'mei'), b = await on(w, 'mei'); await look(a, { limit: 50 }); for (const t of ['甲', '乙', '丙']) await propose(lin, t, 'mei'); const ids = refs(await look(a)); assert.equal(ids.length, 3); w.advance(24 * 60)
  const what = (r: Obj) => r['items'].map((x: Obj) => [x['ref'], x['still_open'] ?? null]), first = await look(b); assert.deepEqual(what(first).sort(), ids.map((id) => [id, true]).sort()); await propose(lin, '丁', 'mei'); await look(b)
  const again = await look(b, { cursor: (await look(b))['just_told'].earlier[0].cursor, limit: 1 }); assert.deepEqual([what(again), again['has_more'], again['rest']], [what(first), false, undefined])
})
test('three new decisions, room for one, the first answer lost: fetching it does not end the round, and the next look without the cursor brings the last one', async () => {
  const w = await world(), lin = await on(w, 'lin'), mei = await on(w, 'mei'); await look(mei, { limit: 50 }); const ids: string[] = []; for (const t of ['甲', '乙', '丙']) ids.push(await propose(lin, t, 'mei'))
  const lost = refs(await look(mei, { limit: 1 })), next = await look(mei, { limit: 1 }), cursor = next['just_told'].cursor, again = await look(mei, { cursor, limit: 1 }); assert.deepEqual([refs(again), again['has_more']], [lost, true]); assert.match(again['rest'], /scheduled:true and without a cursor/)
  // Done meanwhile, so nothing of that answer is left: still no reason to be silent.
  await w.sql(`UPDATE submissions SET status='withdrawn', content=NULL WHERE submission_id=$1`, lost); const gone = await look(mei, { cursor }); assert.deepEqual([gone['items'], gone['quiet'], gone['has_more']], [[], false, true])
  const last = await look(mei, { limit: 1 }); assert.deepEqual([[...lost, ...refs(next), ...refs(last)].sort(), last['has_more']], [ids.sort(), false]); const done = await look(mei, { cursor }); assert.deepEqual([done['quiet'], done['has_more'], done['rest']], [true, false, undefined])
})
test('a report turned critical after an answer that was lost: fetched again it is not said to be just still open, also when the other agent has told it', async () => {
  const w = await world(); await put(w, 'cut@1', { keeper: 'mei' }); const a = await on(w, 'mei'), b = await on(w, 'mei'); await look(a, { limit: 50 }); await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,trait,severity) VALUES ('studio','clash','asset','cut',1,'conflict','pair','normal')`)
  const open = (r: Obj) => r['items'].filter((x: Obj) => x['ref'] === 'clash').map((x: Obj) => x['still_open'] ?? null); assert.deepEqual(open(await look(a)), [null]); w.advance(24 * 60); assert.deepEqual(open(await look(b)), [true]); const { cursor } = (await look(b))['just_told']; assert.deepEqual(open(await look(b, { cursor })), [true])
  await w.sql(`UPDATE issues SET severity='critical' WHERE issue_id='clash'`); assert.deepEqual(open(await look(b, { cursor })), [null]); assert.deepEqual(open(await look(a)), [null]); assert.deepEqual(open(await look(b, { cursor })), [null]); assert.equal((await look(b))['quiet'], true)
})
