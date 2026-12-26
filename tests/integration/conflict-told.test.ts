/** A rule in dispute says so to everybody who may read it, and stops no more than what depends on it. Made-up people and content. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { rejects } from '../harness.ts'
import { applicability, complete, join, judgeAll, put, world } from './assets-fixtures.ts'

type Obj = Record<string, any>
const w = await world(); delete w.env.orgLearning; await judgeAll(w); after(() => { delete w.env.orgLearning })
const [mei, zhou] = [await w.session('mei', 'codex', 'studio'), await w.session('zhou', 'codex', 'studio')]
const DISPUTED = '这条依据有争议，正在等维护人裁定。受影响的步骤先停下，其他检查可以继续，不要自行选一边。', GENERAL = '这个版本目前不建议使用，请先联系维护人。', STOP = '正在使用的版本已不能继续使用，请停下并重新选择。'
const filed = (kind: string, more: Obj = {}) => ({ about: { ...applicability, task_kinds: [kind], ...more } })
const suggest = (task_kind: string, more: Obj = {}, who = zhou): Promise<Obj> => who.call('suggest_assets', { task_kind, explicit: true, ...more })
const read = (ref: string, who = zhou): Promise<Obj> => who.call('get_version', { ref })
const against = (a: string, b: string): Promise<Obj> => mei.call('link_assets', { src: `asset:${a}`, dst: `asset:${b}`, relation: 'contradicted_by', requirement: 'evidence', basis: '两份说法不同' })

test('a rule in dispute is told to whoever looks for this kind of work, reads it or works by it, and the rest of the method stays readable', async () => {
  await put(w, 'rate-a@1', { kind: 'knowledge', title: '帧率规格甲', ...filed('export') }); await put(w, 'rate-b@1', { kind: 'knowledge', title: '帧率规格乙', ...filed('other_kind') })
  await put(w, 'export@1', { title: '导出方法', ...filed('export') }); await join(w, 'export@1', 'rate-a@1', 'depends_on', 'required'); await put(w, 'close@1', filed('export_check'))
  assert.equal((await suggest('export')).on_hold, undefined)
  await against('rate-a@1', 'rate-b@1')
  const found = await suggest('export')
  assert.deepEqual([found.cards, found.on_hold, found.notice, found.known_task_kinds, found.not_matched], [[], [{ ref: 'export@1', title: '导出方法' }, { ref: 'rate-a@1', title: '帧率规格甲' }], DISPUTED, undefined, undefined])
  for (const ref of ['export@1', 'rate-a@1']) { const v = await read(ref); assert.deepEqual([v.usable, v.notice, v.reason, v.beside], [false, DISPUTED, undefined, undefined]); assert.ok(Object.keys(v.payload).length) }
  assert.deepEqual((await zhou.call('search_assets', { ref: 'rate-a@1' })).items.map((x: Obj) => [x['usable'], x['notice']]), [[false, DISPUTED]])
  assert.deepEqual((await suggest('close_kind', { in_progress_ref: 'export@1' })).in_progress, { ref: 'export@1', blocked: true, notice: DISPUTED })
  const under_way = await suggest('export', { in_progress_ref: 'export@1' }); assert.deepEqual([under_way.in_progress.notice, under_way.on_hold.map((x: Obj) => x['ref'])], [DISPUTED, ['rate-a@1']], 'not said twice')
  // Something else that may be used is offered next to it, and a lookup it does not fit does not hear of it.
  await put(w, 'copy@1', filed('export')); const both = await suggest('export'); assert.deepEqual([both.cards.map((c: Obj) => c['ref']), both.on_hold.length, both.known_task_kinds], [['copy@1'], 2, undefined])
  const far = await suggest('export', { market: 'elsewhere' }); assert.deepEqual([far.on_hold, far.notice === DISPUTED], [undefined, false])
  // A person who works on without asking is told as well; nobody is asked anything.
  const [{ issue_id }] = await w.sql(`SELECT issue_id FROM issues WHERE issue_type='conflict' AND target_id='rate-a'`); await mei.call('resolve_conflict', { issue_ids: [issue_id], keep_ref: 'rate-a@1', reason: '以甲为准' })
  const again = await suggest('export'); assert.deepEqual([again.on_hold, again.cards.length], [undefined, 3])
})

test('who may not read the rule hears nothing of it, and a method that something else stops is not said to wait for a ruling', async () => {
  await put(w, 'inner-a@1', { kind: 'knowledge', title: '内部规格甲', scope: 'restricted', ...filed('inner') }); await put(w, 'inner-b@1', { kind: 'knowledge', scope: 'restricted', ...filed('inner') })
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) SELECT 'studio','g-'||n,'inner-'||n,1,'user_mei','{read}','演练','user_mei' FROM unnest('{a,b}'::text[]) n`)
  await put(w, 'inside@1', filed('inner')); await join(w, 'inside@1', 'inner-a@1', 'depends_on', 'required')
  const shut = async () => { const v = await read('inside@1'), s = await suggest('inner'); return [v.usable, v.notice, s.on_hold, s.notice, s.titles, s.known_task_kinds] }, was = await shut()
  await against('inner-a@1', 'inner-b@1')
  assert.deepEqual(await shut(), was); assert.deepEqual([...was.slice(0, 4), was[5]], [false, GENERAL, undefined, undefined, undefined]); assert.ok(was[4].items.length && !JSON.stringify(was[4]).includes('inside@1') && !JSON.stringify(was[4]).includes('inner-a')); await rejects(read('inner-a@1'), 'NOT_FOUND')
  assert.equal((await suggest('inner', { in_progress_ref: 'inside@1' })).in_progress.notice, STOP); assert.equal((await read('inside@1', mei)).notice, DISPUTED)
  // Two things stop this one. And a rule that was stopped is stopped, whatever else is said of it.
  for (const n of ['one', 'two']) await put(w, `${n}@1`, { kind: 'knowledge', ...filed('double') }); await put(w, 'gone@1', { kind: 'knowledge', status: 'suspended', ...filed('double') }); await against('one@1', 'two@1')
  await put(w, 'double@1', filed('double')); for (const p of ['one@1', 'gone@1']) await join(w, 'double@1', p, 'depends_on', 'required')
  assert.equal((await read('double@1')).notice, GENERAL); assert.deepEqual((await suggest('double')).on_hold.map((x: Obj) => x['ref']), ['one@1', 'two@1'])
  await put(w, 'due@1', { kind: 'knowledge', ...filed('other_kind') }); await w.sql(`UPDATE asset_versions SET revalidate_at='2026-01-01' WHERE asset_id='due'`); await put(w, 'both@1', filed('double')); for (const p of ['one@1', 'due@1']) await join(w, 'both@1', p, 'depends_on', 'required')
  assert.equal((await read('both@1')).notice, GENERAL, 'the other part is approved and may be read, and still has to be looked at again')
  await put(w, 'after@1', filed('double')); await join(w, 'after@1', 'one@1', 'depends_on', 'required'); assert.equal((await read('after@1')).notice, DISPUTED)
  await w.sql(`UPDATE asset_versions SET status='suspended' WHERE asset_id='one'`)
  assert.equal((await read('after@1')).notice, GENERAL); assert.notEqual((await read('one@1', mei)).notice, DISPUTED); assert.deepEqual((await suggest('double')).on_hold.map((x: Obj) => x['ref']), ['two@1'])
})

test('switched off, the lookup is what it was; that a rule is in dispute is still said where it is read', async () => {
  w.env.orgLearning = 'off'
  try {
    const s = await suggest('double'); assert.equal('on_hold' in s, false); assert.ok(s.titles.items.length); assert.notEqual(s.notice, DISPUTED); assert.equal((await read('two@1')).notice, DISPUTED)
  } finally { delete w.env.orgLearning }
})

test('while the newest version of a rule is in dispute, the one before it is not offered in its place', async () => {
  for (const ref of ['turn@1', 'turn@2', 'other-turn@1']) await put(w, ref, { kind: 'knowledge', ...filed(ref.startsWith('turn') ? 'turn' : 'elsewhere') }); await against('turn@2', 'other-turn@1')
  const s = await suggest('turn'); assert.deepEqual([s.cards, s.on_hold.map((x: Obj) => x['ref'])], [[], ['turn@2']])
})

test('two standards, or a standard and a fact, that contradict each other stop until a maintainer settles it; what a stopped standard measured no longer counts', async () => {
  for (const n of ['look-a', 'look-b']) await put(w, `${n}@1`, { kind: 'judgment', title: n, payload: { ...complete.judgment.payload, rubric: `标准 ${n}` }, ...filed('look') }); await put(w, 'fact@1', { kind: 'knowledge', ...filed('look') })
  await put(w, 'shown@1', filed('look')); await w.sql(`INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,blind,holdout,cases,reasons) VALUES ('studio','by-look','asset','shown',1,'s','look-a@1','user_mei','human',true,'pass',true,true,'[]','结果可用')`)
  assert.equal((await read('shown@1')).evidence_level, 'independent_human_review')
  const said = await against('look-a@1', 'look-b@1'); assert.deepEqual([said.conflicts.length, said.conflicts[0].with], [1, 'look-b@1'])
  const both = await read('look-a@1', mei); assert.deepEqual([both.usable, both.notice, both.conflicts[0].other.ref, both.conflicts[0].other.statement], [false, DISPUTED, 'look-b@1', '标准 look-b'])
  const settled = await mei.call('resolve_conflict', { issue_ids: said.conflicts[0].issue_ids, keep_ref: 'look-b@1', reason: '以乙为准' })
  assert.deepEqual([settled.kept, settled.suspended, settled.usable, settled.notice], ['look-b@1', ['look-a@1'], true, '已停用的标准不再作数：用它做过的检查不再计入，受影响的版本要按有效的标准重新检查。'])
  assert.notEqual((await read('shown@1')).evidence_level, 'independent_human_review')
  assert.equal((await against('fact@1', 'look-b@1')).conflicts[0].with, 'look-b@1'); assert.deepEqual((await suggest('look')).on_hold.length, 2)
  // Said of a method, it is a relation and nothing more: the standard goes on.
  await put(w, 'look-c@1', { kind: 'judgment', ...filed('look') }); assert.equal((await against('shown@1', 'look-c@1')).conflicts, undefined); assert.equal((await read('look-c@1')).usable, true)
})

test('a card says which required part does not hold for the market or language that was named', async () => {
  await put(w, 'cards@1', { about: { task_kinds: ['title_card'], languages: ['*'], markets: ['*'] } }); await put(w, 'sg@1', { kind: 'knowledge', title: '新加坡规格', about: { task_kinds: ['x'], languages: ['zh', 'en'], markets: ['sg'] } }); await put(w, 'all@1', { kind: 'knowledge', about: {} })
  for (const p of ['sg@1', 'all@1']) await join(w, 'cards@1', p, 'depends_on', 'required')
  const limits = async (more: Obj) => (await suggest('title_card', more)).cards[0].limits.filter((x: string) => x.includes('这部分先停下'))
  assert.deepEqual(await limits({ market: 'my' }), ['需要的“新加坡规格”仅限sg。这部分先停下，其余可以继续。']); assert.deepEqual(await limits({ market: 'my', language: 'ja' }), ['需要的“新加坡规格”仅限zh、en、sg。这部分先停下，其余可以继续。'])
  for (const more of [{}, { market: 'SG', language: 'zh-CN' }]) assert.deepEqual(await limits(more), [])
})
