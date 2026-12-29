/**
 * One method, several standards: each is followed by itself, in what a member reads and in what a maintainer has to look at again. Made-up people and content.
 * The tests up to the last one put reviews there directly; the last goes the whole way over an ordinary connection.
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { startTestService } from '#service/testing.ts'
import { sha256 } from '#core/util.ts'
import { estimateHigh } from '#domain/assets/common.ts'
import { rejects } from '../harness.ts'
import { applicability, complete, join, put, world } from './assets-fixtures.ts'
import { walk, type Client } from './walk.kit.ts'

type Obj = Record<string, any>
const w = await world(); delete w.env.orgLearning; const s = await startTestService(w); after(() => s.close())
const zhou = await w.session('zhou', 'codex', 'studio'), lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'codex', 'studio'), guild = await w.session('lin', 'codex', 'guild')
const day = (n: number): Date => new Date(+w.clock - n * 86_400_000), beside = async (x: string, who = zhou): Promise<Obj> => ((await who.call('get_version', { ref: `${x}@1` })) as Obj)['beside'], VERDICT = '不报告'
const standard = (title: string, rubric: string, at: number, more: Obj = {}) => ({ kind: 'judgment', title, payload: { rubric, pass_example: '合格的例子', fail_example: '不合格的例子' }, at: day(at), ...more })
const linked = (src: string, dst: string, relation = 'governed_by', requirement = 'evidence') => join(w, src, dst, relation, requirement, day(40))
let n = 0
const checked = (ref: string, rubric: string, by = 'mei') => w.sql(`INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,blind,holdout,cases,reasons) VALUES ('studio',$1,'asset',$2,$3,$1,$4,$5,'human',true,'pass',true,true,'[]','符合')`, [`r-${++n}`, ...ref.split('@'), rubric, `user_${by}`])
/** Method x@1 with one known case, and standard A of it. */
async function place(x: string, about: Obj = applicability) {
  await put(w, `${x}@1`, { at: day(20), about }); await put(w, `a-${x}@1`, standard('重叠', '左右分列，允许。', 19, { about })); await checked(`${x}@1`, `a-${x}@1`)
  await put(w, `case-${x}@1`, { kind: 'failure', title: '分列被误报', payload: { repro: '左右各一条', expected: VERDICT, observed: '报告了' }, at: day(18), about }); await linked(`${x}@1`, `case-${x}@1`, 'contradicted_by')
}
const newA = (x: string, more: Obj = {}) => put(w, `a-${x}@2`, standard('重叠', '左右分列，也要报告。', 10, more))
const addB = async (x: string, at: number, more: Obj = {}) => { await put(w, `b-${x}@1`, standard('字号', '字号至少 24。', at, more)); await checked(`${x}@1`, `b-${x}@1`) }
/** What the maintainer has to look at for this method: one entry for each standard. */
const due = async (x: string, who = mei): Promise<string[][]> => ((await who.call('list_due_reviews')) as Obj)['items'].filter((i: Obj) => i['ref'] === `${x}@1`).flatMap((i: Obj) => i['due'].filter((d: Obj) => d['code'] === 'rubric_changed').map((d: Obj) => d['rubrics']))
/** Every standard named, in the version it stands at now, and the ones still open. */
const named = (b: Obj): string[] => [b['standard_versions']?.newest ?? b['acceptance']?.ref, ...(b['other_standards'] ?? []).map((o: Obj) => o['newest'] ?? o['ref'])].filter(Boolean).sort()
const open = (b: Obj): string[] => [b['standard_versions'], ...(b['other_standards'] ?? [])].filter((o: Obj | undefined) => o?.['newest']).map((o: Obj) => o['newest']).sort()
const historic = (b: Obj): void => { assert.equal(b['counterexample'], undefined); assert.doesNotMatch(JSON.stringify(b), new RegExp(VERDICT)); assert.ok(b['earlier_case']) }

for (const [when, at] of [['before the first A', 25], ['between the two', 15], ['after the second', 5]] as const) test(`A is revised, B holds and is from ${when}: A is found by both, and B vouches for nothing of A`, async () => {
  const x = `order-${at}`; await place(x); await addB(x, at)
  const was = await beside(x); assert.deepEqual(named(was), [`a-${x}@1`, `b-${x}@1`]); assert.deepEqual(open(was), []); assert.equal(was['counterexample'].expected, VERDICT); assert.deepEqual(await due(x), [])
  await newA(x); const now = await beside(x)
  assert.deepEqual(now['standard_versions'], { checked_by: `a-${x}@1`, newest: `a-${x}@2` }); assert.deepEqual(now['other_standards'], [{ title: '字号', ref: `b-${x}@1` }]); historic(now); assert.deepEqual(await due(x), [[`a-${x}@1`]]); assert.match(now['how'], /says nothing about another/)
  // B once more, by somebody else, answers nothing about A. Nor does B when it checks the case itself.
  await checked(`${x}@1`, `b-${x}@1`, 'zhou'); await checked(`case-${x}@1`, `b-${x}@1`); assert.deepEqual(await beside(x), now); assert.deepEqual(await due(x), [[`a-${x}@1`]])
  await checked(`${x}@1`, `a-${x}@2`); const done = await beside(x); assert.deepEqual(open(done), []); assert.deepEqual(named(done), [`a-${x}@2`, `b-${x}@1`]); historic(done); assert.deepEqual(await due(x), [])
  await checked(`case-${x}@1`, `a-${x}@2`); const back = await beside(x); assert.equal(back['counterexample'].expected, VERDICT); assert.equal(back['earlier_case'], undefined)
})

test('B comes only after A was revised: it takes nothing off the list, and only A checked again does', async () => {
  await place('late'); await newA('late'); assert.deepEqual(await due('late'), [['a-late@1']]); await addB('late', 5)
  assert.deepEqual(open(await beside('late')), ['a-late@2']); historic(await beside('late')); assert.deepEqual(await due('late'), [['a-late@1']])
  await checked('late@1', 'a-late@2'); assert.deepEqual(open(await beside('late')), []); historic(await beside('late')); assert.deepEqual(await due('late'), [])
})

test('both are revised: each is one entry, the one checked again goes alone, and nothing is there twice', async () => {
  await place('both'); await addB('both', 15); await checked('both@1', 'b-both@1', 'zhou'); await newA('both'); await put(w, 'b-both@2', standard('字号', '字号至少 28。', 8))
  assert.deepEqual(open(await beside('both')), ['a-both@2', 'b-both@2']); assert.deepEqual(await due('both'), [['a-both@1'], ['b-both@1']])
  await checked('both@1', 'a-both@2'); assert.deepEqual(open(await beside('both')), ['b-both@2']); assert.deepEqual(await due('both'), [['b-both@1']]); historic(await beside('both'))
  // The case needs both: one of them is not enough.
  await checked('case-both@1', 'a-both@2'); historic(await beside('both')); await checked('both@1', 'b-both@2'); await checked('case-both@1', 'b-both@2')
  const done = await beside('both'); assert.deepEqual(open(done), []); assert.equal(done['counterexample'].expected, VERDICT); assert.deepEqual(await due('both'), [])
})

test('several checks by one standard are one standard, a pinned version stays the text shown, and a general check replaces none', async () => {
  await place('many'); await newA('many'); await checked('many@1', 'a-many@1', 'zhou'); assert.deepEqual(await due('many'), [['a-many@1']]); assert.equal((await beside('many'))['other_standards'], undefined)
  await checked('many@1', 'a2a:general-review@1'); assert.deepEqual(await due('many'), [['a-many@1']]); assert.deepEqual(open(await beside('many')), ['a-many@2'])
  await place('pinned'); await linked('pinned@1', 'a-pinned@1', 'governed_by', 'required'); await addB('pinned', 5); await newA('pinned'); await checked('pinned@1', 'a-pinned@2'); const b = await beside('pinned')
  assert.equal(b['acceptance'].ref, 'a-pinned@1'); assert.deepEqual(b['standard_versions'], { checked_by: 'a-pinned@2', linked_to: 'a-pinned@1', newest: 'a-pinned@2' }); assert.deepEqual(b['other_standards'], [{ title: '字号', ref: 'b-pinned@1' }])
})

test('a revision for another market opens nothing, for a member or a maintainer; one for part of the markets says which', async () => {
  const about = { ...applicability, markets: ['CN', 'SG'] }; await place('else', about); await addB('else', 5, { about }); await newA('else', { about: { ...about, markets: ['US'] } })
  const b = await beside('else'); assert.deepEqual([open(b), b['counterexample'].expected, await due('else')], [[], VERDICT, []])
  await place('part', about); await addB('part', 5, { about }); await newA('part', { about: { ...about, markets: ['CN'] } }); assert.deepEqual((await beside('part'))['standard_versions'], { checked_by: 'a-part@1', newest: 'a-part@2', newest_only_for: { markets: ['CN'] } }); assert.deepEqual(await due('part'), [['a-part@1']], 'the maintainer is told whenever a member is')
})

test('a standard this person may not read changes nothing they see, not even a number; whoever may is told, until that ends', async () => {
  await place('quiet'); await addB('quiet', 15); const was = await beside('quiet')
  await put(w, 'c-quiet@1', standard('只给几个人看的标准', '秘密的要求', 14, { scope: 'restricted' })); await checked('quiet@1', 'c-quiet@1'); assert.deepEqual(await beside('quiet'), was)
  await put(w, 'c-quiet@2', standard('只给几个人看的标准', '新的秘密要求', 5, { scope: 'restricted' })); assert.deepEqual(await beside('quiet'), was)
  // The list of a maintainer who may not read it says that a standard changed for this method, as it did before, and names none.
  assert.doesNotMatch(JSON.stringify(await mei.call('list_due_reviews')), /c-quiet|秘密/); assert.deepEqual(await due('quiet', zhou), [])
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,user_id,actions,purpose,created_by) VALUES ('studio','g-c','c-quiet','user_zhou','{read}','演练','user_mei')`)
  assert.deepEqual(open(await beside('quiet')), ['c-quiet@2']); await w.sql(`UPDATE grants SET status='revoked' WHERE grant_id='g-c'`); assert.deepEqual(await beside('quiet'), was)
  await place('halt'); await addB('halt', 15); await newA('halt', { status: 'candidate' }); assert.deepEqual([open(await beside('halt')), await due('halt')], [[], []]); await w.sql(`UPDATE asset_versions SET status='suspended', verified_at=$1 WHERE asset_id='a-halt' AND revision=2`, [day(2)])
  assert.deepEqual([named(await beside('halt')), await due('halt')], [['b-halt@1'], []])
})

test('more standards than fit: the open ones first, how many are missing is said, and nothing is over the size', async () => {
  const long = { ...applicability, markets: ['CN', 'SG'] }; await place('full', long); await newA('full', { about: { ...long, markets: ['CN'] } })
  for (let i = 0; i < 24; i++) { await put(w, `rule-${i}@1`, standard(`第 ${i} 份标准，标题写得比较长一些`, '要求', 17, { about: long })); await checked('full@1', `rule-${i}@1`) }
  for (const i of [3, 7]) await put(w, `rule-${i}@2`, standard(`第 ${i} 份标准，标题写得比较长一些`, '新的要求', 6, { about: long }))
  const b = await beside('full'); assert.ok(estimateHigh(JSON.stringify(b)) <= 600, String(estimateHigh(JSON.stringify(b)))); assert.deepEqual(open(b), ['a-full@2', 'rule-3@2', 'rule-7@2'])
  assert.deepEqual([b['standard_versions'], ...b['other_standards']].find((o: Obj) => o['newest'] === 'a-full@2').newest_only_for, { markets: ['CN'] }); assert.equal(b['other_standards'].length + b['standards_left_out'], 24); assert.match(b['how'], /standards_left_out/); assert.equal((await due('full')).length, 3)
})

test('somebody who checked it and left, and what another organization has, change nothing', async () => {
  await place('gone'); await w.join('ada', 'studio', ['member']); await put(w, 'b-gone@1', standard('字号', '字号至少 24。', 15)); await checked('gone@1', 'b-gone@1', 'ada'); await newA('gone'); const was = [await beside('gone'), await due('gone')]
  await w.sql(`UPDATE memberships SET status='removed' WHERE org_id='studio' AND user_id='user_ada'`); assert.deepEqual([await beside('gone'), await due('gone')], was); assert.deepEqual(was[1], [['a-gone@1']])
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM reviews WHERE org_id<>'studio' AND rubric_ref LIKE '%-gone@%'`))[0]?.['n'], 0); await rejects(guild.call('get_version', { ref: 'gone@1' }), 'NOT_FOUND'); assert.doesNotMatch(JSON.stringify(await guild.call('list_due_reviews')), /gone/)
})

test('maintainers are told how an old case comes back, members are not, and nothing is put on anybody\'s list of decisions', async () => {
  await place('back'); await newA('back'); assert.match((await beside('back', mei))['earlier_case'].to_restore, /record_review/); assert.deepEqual((await beside('back'))['earlier_case'], { ref: 'case-back@1', title: '分列被误报' })
  await put(w, 'own@1', { at: day(20) }); await put(w, 'a-own@1', standard('重叠', '允许。', 19)); await checked('own@1', 'a-own@1')
  await w.sql(`UPDATE asset_versions SET submission_id=NULL WHERE asset_id='own'`)
  for (const who of [lin, zhou]) assert.deepEqual(((await who.call('list_waiting', { view: 'decisions' })) as Obj)['items'].filter((i: Obj) => /back|both/.test(JSON.stringify(i))), [])
  const texts = await beside('back', mei); assert.ok(estimateHigh(JSON.stringify(texts)) <= 600)
})

for (const first of ['type size first', 'overlap first'] as const) test(`the whole way over an ordinary connection, ${first}: members on two clients and the maintainer are never told less because of the order`, async () => {
  const tag = first === 'overlap first' ? 'o' : 't', user = (u: string) => `${u}${tag}`; for (const u of ['eve', 'kim', 'ana', 'bo', 'cai']) await w.person(user(u))
  const org = (await (await w.connect(user('eve'))).confirmed('create_org', { name: `字幕小组 ${tag}（虚构）` })).org_id as string; for (const u of ['kim', 'ana', 'bo', 'cai']) await w.join(user(u), org, u === 'kim' ? ['member', 'maintainer'] : ['member'])
  const k = walk(s, org), at = (u: string) => w.session(user(u), 'claude_code', org), about = { task_kinds: ['subtitle_overlap'], languages: ['zh'], markets: ['CN'] }, data = async (p: ReturnType<Client>): Promise<Obj> => { const g = await p; assert.equal(g.error, null, JSON.stringify(g.body)); return g.body['data'] as Obj }
  const pass = async (ref: string, rubric: string, cases: string[] = []) => (await at('kim')).confirmed('record_review', { target: `asset:${ref}`, sample_digest: `sample-${sha256(ref + rubric).slice(0, 12)}`, rubric_ref: rubric, verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [...(rubric.startsWith('a2a:') ? [1, 2, 3, 4, 5].map((i) => `${rubric}#${i}`) : []), '样片', ...cases].map((id) => ({ id, result: 'pass' })), reasons: '逐条核对过，符合标准。' })
  const take = async (submission_id: string, rubric?: string) => { const { ref } = await (await at('kim')).call('resolve_submission', { submission_id, expected_version: 1, decision: 'accept', reason: '写清楚了' }) as Obj; await pass(ref, rubric ?? ref); await (await at('eve')).confirmed('approve_version', { ref, reason: '独立检查通过' }); w.advance(1); return ref as string }
  const ana = await k.client(user('ana'), 'Claude Code'), bo = await k.client(user('bo'), 'Codex', true), cai = await k.client(user('cai'), 'Claude Code', true), kim = await k.client(user('kim'), 'Codex'), share = (body: Obj) => k.send_in(ana, user('ana'), 'prepare_share', { audience: 'org', applicability: about, ...body }), general = 'a2a:general-review@1'
  const m = await take(await share({ kind: 'skill', title: '查字幕（虚构）', payload: { inputs: '字幕', steps: '按开始时间排序，逐条比较。', outputs: '编号' }, details: complete.skill.details }), general)
  const f = await take(await share({ kind: 'failure', title: '分列被误报（虚构）', payload: { repro: `${m} 左右各一条`, expected: VERDICT, observed: '报告了' }, details: { expected: VERDICT, observed: '报告了', severity: 'normal', reproducer_ref: m } }), general)
  const rule = (title: string, rubric: string, rev = 'v1') => ({ title, payload: { rubric, pass_example: '合格', fail_example: '不合格' }, details: { rubric_rev: rev, reasons: ['看得清'], pass_ref: m, fail_ref: f } })
  const overlap = await take(await share({ kind: 'judgment', ...rule('重叠（虚构）', '左右分列，允许。') })); await pass(m, overlap, [f])
  const size = async () => { const ref = await take(await share({ kind: 'judgment', ...rule('字号（虚构）', '字号至少 24。') })); await pass(m, ref, [f]); return ref }
  const revise = async () => take(await k.send_in(ana, user('ana'), 'propose_change', { baseline_ref: overlap, ...(({ title: _, ...r }) => r)(rule('', '左右分列，也要报告。', 'v2')), counterexample: { input: '分列', expected: '报告', observed: '允许' }, expected_change: '分列也报告', rollback_when: '误报太多时', regression_refs: [], rollback_ref: overlap }))
  const look = async () => { const [x, y] = [await data(bo('get_version', { ref: m })), await data(cai('get_version', { ref: m }))]; assert.deepEqual(x['beside'], y['beside']); assert.equal(x['usable'], true); return x['beside'] as Obj }
  const list = async () => (await data(kim('list_due_reviews')))['items'].filter((i: Obj) => i['ref'] === m).flatMap((i: Obj) => i['due'].map((d: Obj) => d['rubrics']))
  const waits = async () => JSON.stringify([await data(bo('list_waiting', { view: 'all' })), await data(kim('list_waiting', { view: 'decisions' }))].map((v) => v['items'])), snap = async (stage: string) => { const b = await look(), l = await list(); if (process.env['SNAPSHOTS']) console.log(`SNAPSHOT|${first}|${stage}|${JSON.stringify({ 普通成员: b, 维护人待复验: l }).replaceAll(m, '方法@1').replaceAll(f, '反例@1').replaceAll(overlap, '重叠@1').replaceAll(overlap.replace('@1', '@2'), '重叠@2').replaceAll(typ || '-none-', '字号@1')}`); return { b, l } }
  let typ = ''; if (tag === 't') typ = await size()
  const quiet = await waits(), was = await snap('改版前'); assert.deepEqual([open(was.b), was.l, was.b['counterexample'].expected], [[], [], VERDICT])
  const next = await revise(); let now = await snap('改版后'); assert.deepEqual([open(now.b), now.l], [[next], [[overlap]]]); historic(now.b)
  if (tag === 'o') { typ = await size(); now = await snap('补上另一份标准，重叠未复验'); assert.deepEqual([open(now.b), now.l], [[next], [[overlap]]]); historic(now.b) } else { await pass(m, typ, ['再看一次']).catch(() => 0); now = await snap('只再查另一份标准'); assert.deepEqual([open(now.b), now.l], [[next], [[overlap]]]); historic(now.b) }
  assert.ok(named(now.b).includes(typ)); await pass(m, next, [f]); now = await snap('全部复验，反例未复验'); assert.deepEqual([open(now.b), now.l, named(now.b)], [[], [], [next, typ].sort()]); historic(now.b)
  await pass(f, next); now = await snap('反例也复验'); assert.equal(now.b['counterexample'].expected, VERDICT); assert.equal(await waits(), quiet, 'no decision and no message for anybody')
})
