/** A standard is revised and the method is not: one reading tells what it was checked by, what holds now, and never passes off an old verdict as today's. Made-up people and content. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { startTestService } from '#service/testing.ts'
import { sha256 } from '#core/util.ts'
import { estimateHigh } from '#domain/assets/common.ts'
import { accept, applicability, complete, join, put, submit, world } from './assets-fixtures.ts'
import { walk, type Client } from './walk.kit.ts'

type Obj = Record<string, any>
const w = await world(); delete w.env.orgLearning; const s = await startTestService(w); after(() => s.close())
const zhou = await w.session('zhou', 'codex', 'studio'), mei = await w.session('mei', 'codex', 'studio'), lin = await w.session('lin', 'claude_code', 'studio')
const day = (n: number): Date => new Date(+w.clock - n * 86_400_000), read = async (ref: string, who = zhou): Promise<Obj> => (await who.call('get_version', { ref })) as Obj
const ALLOWED = '双语分列左右两侧，允许。', FORBIDDEN = '双语分列左右两侧，也要报告。', VERDICT = '不报告'
const standard = (rubric: string, at: number, more: Obj = {}) => ({ kind: 'judgment', title: '重叠的标准', payload: { rubric, pass_example: '首尾相接', fail_example: '同一行叠在一起' }, at: day(at), ...more })
const failure = (at: number, more: Obj = {}) => ({ kind: 'failure', title: '分列被误报', payload: { repro: '左右各一条，同时出现 1 秒', expected: VERDICT, observed: '报告了重叠' }, at: day(at), ...more })
const linked = (src: string, dst: string, relation = 'governed_by', requirement = 'evidence') => join(w, src, dst, relation, requirement, day(30))
/** An independent pass, put there directly: the test is about what is read afterwards. */
const checked = (ref: string, rubric: string) => w.sql(`INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,blind,holdout,cases,reasons) VALUES ('studio',$1,'asset',$2,$3,$1,$4,'user_mei','human',true,'pass',true,true,'[]','符合')`, [`r-${ref}-${rubric}`, ...ref.split('@'), rubric])
/** Method x@1 checked by std-x@1, with one known case, all approved before the standard moved on. */
async function place(x: string, about: Obj = applicability) {
  await put(w, `${x}@1`, { at: day(20), about }); await put(w, `std-${x}@1`, standard(ALLOWED, 19, { about })); await put(w, `case-${x}@1`, failure(18, { about }))
  await linked(`${x}@1`, `case-${x}@1`, 'contradicted_by'); await checked(`${x}@1`, `std-${x}@1`)
}
const revise = (x: string, more: Obj = {}, rubric = FORBIDDEN) => put(w, `std-${x}@2`, standard(rubric, 10, more))
const bare = (v: Obj, x: string): string => JSON.stringify(v).replaceAll(`-${x}@`, '-_@').replaceAll(`"${x}@`, '"_@').replaceAll(`${x} 的做法`, '_').replaceAll(/"digest":"\w+"/g, '')
const verdictFree = (b: Obj): void => { assert.equal(b['counterexample'], undefined, 'an old verdict is not given as what holds'); assert.doesNotMatch(JSON.stringify(b), new RegExp(VERDICT)) }

test('A: the standard has not moved on: nothing is added, and a case approved after a revision is given as it is', async () => {
  await place('a'); const { beside } = await read('a@1')
  assert.deepEqual(Object.keys(beside), ['counterexample', 'acceptance', 'how']); assert.equal(beside.counterexample.expected, VERDICT); assert.equal(beside.acceptance.ref, 'std-a@1'); assert.doesNotMatch(beside.how, /standard_versions|earlier_case/)
  await put(w, 'later@1', { at: day(5) }); await put(w, 'std-later@1', standard(ALLOWED, 19)); await put(w, 'std-later@2', standard(ALLOWED, 10)); await put(w, 'case-later@1', failure(4)); await linked('later@1', 'case-later@1', 'contradicted_by'); await checked('later@1', 'std-later@2')
  const now = (await read('later@1')).beside; assert.deepEqual(Object.keys(now), ['counterexample', 'acceptance', 'how']); assert.equal(now.how, beside.how)
})

test('B: revised and not checked again: both versions are told apart, nobody says it passed the new one, and the old verdict is history', async () => {
  await place('b'); await revise('b'); const { beside, usable } = await read('b@1')
  assert.equal(usable, true, 'the other steps go on'); assert.equal(beside.acceptance.ref, 'std-b@1')
  assert.deepEqual(beside.standard_versions, { checked_by: 'std-b@1', newest: 'std-b@2' }); verdictFree(beside); assert.deepEqual(beside.earlier_case, { ref: 'case-b@1', title: '分列被误报' })
  assert.match(beside.how, /doubtful/); assert.equal((await read('case-b@1')).payload.expected, VERDICT, 'the record stays as it was')
})

test('C: checked again by the new version: that is the standard, nothing is open about it, and the old verdict does not come back with it', async () => {
  await place('c'); await revise('c'); await checked('c@1', 'std-c@2'); const { beside } = await read('c@1')
  assert.equal(beside.acceptance.ref, 'std-c@2'); assert.equal(beside.acceptance.rubric, FORBIDDEN); assert.equal(beside.standard_versions, undefined); verdictFree(beside); assert.equal(beside.earlier_case.ref, 'case-c@1')
})

test('D: a link to the old version hides no check by the new one, whatever the link requires', async () => {
  for (const [x, requirement, shown] of [['d-note', 'evidence', 2], ['d-need', 'required', 1]] as const) {
    await place(x); await linked(`${x}@1`, `std-${x}@1`, 'governed_by', requirement); await revise(x); await checked(`${x}@1`, `std-${x}@2`); const { beside } = await read(`${x}@1`)
    assert.deepEqual(beside.standard_versions, { checked_by: `std-${x}@2`, linked_to: `std-${x}@1`, newest: `std-${x}@2` }, x); assert.equal(beside.acceptance.ref, `std-${x}@${shown}`); verdictFree(beside)
    assert.deepEqual((await w.sql(`SELECT dst_rev, requirement FROM links WHERE src_id=$1 AND relation='governed_by'`, [x])).map((r) => [r.dst_rev, r.requirement]), [[1, requirement]], 'the link is left alone')
  }
})

test('E and I: a case checked by the new version comes back whole, also as a new version or beside the old one, and then nothing is open', async () => {
  await place('e'); await revise('e'); await checked('e@1', 'std-e@2'); await checked('case-e@1', 'std-e@2'); const same = (await read('e@1')).beside
  assert.equal(same.counterexample.expected, VERDICT); assert.deepEqual(Object.keys(same), ['counterexample', 'acceptance', 'how'])
  await place('i'); await revise('i'); await checked('i@1', 'std-i@2')
  await put(w, 'case-i@2', failure(9, { payload: { repro: '左右各一条，同时出现 1 秒', expected: '报告', observed: '没有报告' } })); await linked('i@1', 'case-i@2', 'contradicted_by'); await checked('case-i@2', 'std-i@2')
  const next = (await read('i@1')).beside; assert.deepEqual([next.counterexample.ref, next.counterexample.expected], ['case-i@2', '报告']); assert.deepEqual(Object.keys(next), ['counterexample', 'acceptance', 'how'])
  // An old critical one does not push a confirmed one out, and one approved late but checked by the old text is old.
  await place('late'); await revise('late'); await checked('late@1', 'std-late@2'); await put(w, 'case-old@1', failure(3)); await linked('late@1', 'case-old@1', 'contradicted_by'); await checked('case-old@1', 'std-late@1'); verdictFree((await read('late@1')).beside)
  await put(w, 'case-good@1', failure(17, { title: '已按新版确认' })); await linked('late@1', 'case-good@1', 'contradicted_by'); await checked('case-good@1', 'std-late@2'); assert.equal((await read('late@1')).beside.counterexample.ref, 'case-good@1')
})

test('F: a newer version this person may not use leaves no trace, in any of the ways there are', async () => {
  await w.sql(`INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,created_by) VALUES ('studio','inner','只供复核','{internal_review}',true,true,true,true,'2026-12-01T00:00:00Z','user_mei') ON CONFLICT DO NOTHING`)
  await place('plain'); const nothing = bare(await read('plain@1'), 'plain')
  await put(w, 'stopped@1', { status: 'suspended' })
  const ways: Record<string, Obj> = { waiting: { status: 'candidate' }, restricted: { scope: 'restricted' }, licence: { license: 'inner' }, disputed: {}, partless: {}, ended: { details: { ...complete.judgment.details, valid_until: '2026-12-02T00:00:00+08:00' } } }
  for (const [x, more] of Object.entries(ways)) {
    await place(x); await revise(x, more)
    if (x === 'disputed') await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,trait,severity) VALUES ('studio','std-disputed','asset','std-disputed',2,'conflict','x','normal')`)
    if (x === 'partless') await linked('std-partless@2', 'stopped@1', 'depends_on', 'required')
    assert.equal(bare(await read(`${x}@1`), x), nothing, x)
  }
  // Whoever was given the restricted one is told, and no longer once that ends.
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g-std','std-restricted',2,'user_mei','{read}','演练','user_mei')`)
  assert.equal((await read('restricted@1', mei)).beside.standard_versions.newest, 'std-restricted@2'); assert.equal(bare(await read('restricted@1'), 'restricted'), nothing)
  await w.sql(`UPDATE grants SET status='revoked' WHERE grant_id='g-std'`); assert.equal((await read('restricted@1', mei)).beside.standard_versions, undefined, 'the same session')
  // Nor does it show in the case: one approved after what the reader sees, and checked by what they do not see, is given as it was.
  await place('unseen'); await put(w, 'unseen@2', { at: day(9) }); await revise('unseen'); await put(w, 'std-unseen@3', standard(ALLOWED, 2, { scope: 'restricted' })); await put(w, 'case-new@1', failure(8)); await linked('unseen@2', 'case-new@1', 'contradicted_by'); await checked('unseen@2', 'std-unseen@2')
  const was = await read('unseen@2'); assert.equal(was['beside'].counterexample.ref, 'case-new@1'); await checked('case-new@1', 'std-unseen@3'); await checked('unseen@2', 'std-unseen@3'); assert.deepEqual((await read('unseen@2')).beside, was['beside'])
  // A stopped newer version keeps the old one away as before; another organization's standard of the same name is not this one's.
  await place('halted'); await revise('halted'); await w.sql(`UPDATE asset_versions SET status='suspended' WHERE asset_id='std-halted' AND revision=2`); const halted = (await read('halted@1')).beside; assert.deepEqual([halted.acceptance, halted.standard_versions], [undefined, undefined])
  await place('far'); await put(w, 'std-far@2', standard(FORBIDDEN, 10, { org: 'guild', license: 'guild-internal-demo', keeper: 'lin' })); assert.equal(bare(await read('far@1'), 'far'), nothing)
})

test('G: a version for elsewhere is not mentioned, one for less says for what, and a change of wording is not called a change of the rule', async () => {
  const about = { ...applicability, markets: ['CN', 'SG'] }
  for (const x of ['g-else', 'g-less', 'g-words', 'g-other']) await place(x, about)
  await place('g-open', { ...applicability, markets: [] }); await revise('g-open', { about: { ...applicability, markets: ['CN'] } })
  await revise('g-else', { about: { ...about, markets: ['US'] } }); await revise('g-less', { about: { ...about, markets: ['CN'] } }); await revise('g-words', { about }, `${ALLOWED}（改了标点）`); await put(w, 'us-rule@1', standard(FORBIDDEN, 5, { about: { ...about, markets: ['US'] } }))
  const none = (await read('g-else@1')).beside; assert.equal(none.standard_versions, undefined); assert.equal(none.counterexample.expected, VERDICT); assert.equal((await read('g-other@1')).beside.standard_versions, undefined)
  for (const x of ['g-less', 'g-open']) assert.deepEqual((await read(`${x}@1`)).beside.standard_versions, { checked_by: `std-${x}@1`, newest: `std-${x}@2`, newest_only_for: { markets: ['CN'] } }, x)
  const { beside } = await read('g-words@1'); assert.deepEqual(beside.standard_versions, { checked_by: 'std-g-words@1', newest: 'std-g-words@2' }); assert.match(beside.how, /may only differ in wording/)
  assert.deepEqual((await zhou.call('list_waiting', { view: 'all' }) as Obj)['items'].filter((i: Obj) => JSON.stringify(i).includes('std-')), [], 'nobody is sent anything')
})

test('H: long texts give way whole, the limits and the versions stay, within the size', async () => {
  const last = '例外：标明双语并排的不算。', long = `${'同一条轨道上的两条不得同时显示。'.repeat(18)}${last}`, wide = { task_kinds: ['subtitle_check'], languages: ['zh', 'en'], markets: ['CN', 'SG'] }
  await put(w, 'h@1', { at: day(20), about: wide }); await put(w, 'std-h@1', standard(long, 19, { about: wide })); await put(w, 'std-h@2', standard(long, 10, { about: { ...wide, markets: ['CN'] } })); await checked('h@1', 'std-h@1')
  await put(w, 'case-h@1', failure(18, { about: wide, payload: { repro: '左右各一条字幕。'.repeat(40), expected: VERDICT, observed: '报告' } })); await linked('h@1', 'case-h@1', 'contradicted_by')
  for (const n of [1, 2, 3]) { await put(w, `part-h${n}@1`, { kind: 'knowledge', title: `第 ${n} 份交付规格`, about: { ...wide, markets: ['SG'] } }); await linked('h@1', `part-h${n}@1`, 'depends_on', 'required') }
  const { beside } = await read('h@1'); assert.ok(estimateHigh(JSON.stringify(beside)) <= 600, String(estimateHigh(JSON.stringify(beside))))
  assert.deepEqual(beside.standard_versions, { checked_by: 'std-h@1', newest: 'std-h@2', newest_only_for: { markets: ['CN'] } }); assert.ok(beside.narrower.length >= 1); assert.equal(beside.acceptance.ref, 'std-h@1'); assert.ok((beside.acceptance.rubric ?? last).endsWith(last)); verdictFree(beside)
})

test('a standard past its date still leads to the one that replaced it, and the case a proposal brought is history as well', async () => {
  await place('due'); await revise('due'); await w.sql(`UPDATE asset_versions SET revalidate_at=$1 WHERE asset_id='std-due' AND revision=1`, [day(1)]); const due = (await read('due@1')).beside
  assert.equal(due.acceptance, undefined); assert.deepEqual(due.standard_versions, { checked_by: 'std-due@1', newest: 'std-due@2' }); verdictFree(due)
  await put(w, 'prop@1', { at: day(20) }); await put(w, 'std-prop@1', standard(ALLOWED, 19)); const { submission_id } = await submit(lin, { baseline_ref: 'prop@1', payload: { ...complete.skill.payload, steps: '先看轨道' }, details: complete.skill.details, counterexample: { input: '左右各一条', expected: VERDICT, observed: '报告' }, expected_change: '不再误报', rollback_when: '漏报时', regression_refs: [], rollback_ref: 'prop@1' }, 'propose_change')
  const { ref } = await accept(mei, submission_id); await w.sql(`UPDATE asset_versions SET status='verified', verified_at=$2 WHERE asset_id||'@'||revision=$1`, [ref, w.clock]); await checked(ref, 'std-prop@1'); assert.equal((await read(ref)).beside.counterexample.expected, VERDICT)
  await put(w, 'std-prop@2', standard(FORBIDDEN, 0, { at: new Date(+w.clock + 1000) })); w.advance(1); await checked(ref, 'std-prop@2'); const now = (await read(ref)).beside; assert.equal(now.acceptance.ref, 'std-prop@2'); verdictFree(now); assert.equal(now.earlier_case.ref, ref)
})

test('J: the whole way over an ordinary connection: members on two clients get the same, before and after the check, whenever the old link was made', async () => {
  for (const u of ['eve', 'kim', 'ana', 'bo', 'cai']) await w.person(u)
  const org = (await (await w.connect('eve')).confirmed('create_org', { name: '字幕小组（虚构）' })).org_id as string
  for (const u of ['kim', 'ana', 'bo', 'cai']) await w.join(u, org, u === 'kim' ? ['member', 'maintainer'] : ['member'])
  const k = walk(s, org), at = (u: string) => w.session(u, 'claude_code', org), about = { task_kinds: ['subtitle_overlap'], languages: ['zh'], markets: ['CN'] }, data = async (p: ReturnType<Client>): Promise<Obj> => { const g = await p; assert.equal(g.error, null, JSON.stringify(g.body)); return g.body['data'] as Obj }
  const pass = async (ref: string, rubric: string) => (await at('kim')).confirmed('record_review', { target: `asset:${ref}`, sample_digest: `sample-${sha256(ref + rubric).slice(0, 12)}`, rubric_ref: rubric, verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: (rubric.startsWith('a2a:') ? [...[1, 2, 3, 4, 5].map((n) => `${rubric}#${n}`), '样片'] : ['例一', ...known]).map((id) => ({ id, result: 'pass' })), reasons: '逐条核对过，符合标准。' })
  const known: string[] = [], take = async (submission_id: string, rubric?: string) => { const { ref } = await (await at('kim')).call('resolve_submission', { submission_id, expected_version: 1, decision: 'accept', reason: '写清楚了' }) as Obj; await pass(ref, rubric ?? ref); await (await at('eve')).confirmed('approve_version', { ref, reason: '独立检查通过' }); w.advance(1); return ref as string }
  const ana = await k.client('ana', 'Claude Code'), bo = await k.client('bo', 'Codex', true), cai = await k.client('cai', 'Claude Code', true), kim = await k.client('kim', 'Codex')
  const share = (body: Obj) => k.send_in(ana, 'ana', 'prepare_share', { audience: 'org', applicability: about, ...body }), rule = (rubric: string, pass_ref: string, fail_ref: string) => ({ kind: 'judgment', title: '重叠的标准（虚构）', payload: { rubric, pass_example: '首尾相接', fail_example: '同一行叠在一起' }, details: { rubric_rev: 'v1', reasons: ['观众能不能读完'], pass_ref, fail_ref } })
  const link = async (src: string, dst: string) => (await at('kim')).call('link_assets', { src: `asset:${src}`, dst: `asset:${dst}`, relation: 'governed_by', requirement: 'evidence', basis: '按这份标准验收' })
  const make = async (title: string, rubric: string) => take(await share({ kind: 'skill', title, payload: { inputs: '一份字幕文件', steps: `${title}：按开始时间排序，逐条比较。`, outputs: '编号' }, details: complete.skill.details }), rubric)
  const failed = (title: string, about: string[]) => ({ kind: 'failure', title, payload: { repro: `${about.join(' ')} 左右各一条，同时出现 1 秒`, expected: VERDICT, observed: '报告了重叠' }, details: { expected: VERDICT, observed: '报告了重叠', severity: 'normal', reproducer_ref: about[0] } }), general = 'a2a:general-review@1'
  const sample = await make('样例方法', general), j1 = await take(await share(rule(ALLOWED, sample, await take(await share(failed('样例失败（虚构）', [sample])), general))))
  const [never, early, late] = [await make('甲方法', j1), await make('乙方法', j1), await make('丙方法', j1)], f = await take(await share(failed('分列被误报（虚构）', [never, early, late])), j1); known.push(f)
  await link(early, j1)
  const body = rule(FORBIDDEN, never, f), sub = await k.send_in(ana, 'ana', 'propose_change', { baseline_ref: j1, payload: body.payload, details: { ...body.details, rubric_rev: 'v2' }, counterexample: { input: '左右各一条', expected: '报告', observed: VERDICT }, expected_change: '分列也报告', rollback_when: '误报太多时', regression_refs: [], rollback_ref: j1 }), j2 = await take(sub)
  assert.equal(j2, j1.replace('@1', '@2')); await link(late, j1)
  const seen = async (m: string) => { const [x, y] = [await data(bo('get_version', { ref: m })), await data(cai('get_version', { ref: m }))]; assert.deepEqual(x['beside'], y['beside']); assert.equal(x['usable'], true); return x['beside'] as Obj }
  const cards = (await data(bo('suggest_assets', { task_kind: 'subtitle_overlap', language: 'zh', market: 'CN' })))['cards'].map((c: Obj) => c['ref']); assert.ok([never, early, late].some((m) => cards.includes(m)), JSON.stringify(cards))
  const due = async () => (await data(kim('list_due_reviews')))['items'].filter((i: Obj) => i['due'].some((x: Obj) => x['code'] === 'rubric_changed')).map((i: Obj) => i['ref']).sort(), waits = async () => JSON.stringify([(await data(kim('list_waiting', { view: 'all' })))['items'], (await data(bo('list_waiting', { view: 'all' })))['items']]), quiet = await waits()
  assert.deepEqual(await due(), [f, never, early, late].sort(), 'the case is due as well: checking it is what brings its verdict back')
  for (const m of [never, early, late]) { const b = await seen(m); assert.deepEqual(b['standard_versions'], { checked_by: j1, ...(m === never ? {} : { linked_to: j1 }), newest: j2 }); verdictFree(b) }
  for (const m of [never, early, late]) await pass(m, j2)
  const after = await seen(never); assert.equal(after['acceptance'].ref, j2); assert.equal(after['standard_versions'], undefined); verdictFree(after)
  for (const m of [early, late]) { const b = await seen(m); assert.deepEqual(b['standard_versions'], { checked_by: j2, linked_to: j1, newest: j2 }); assert.equal(b['acceptance'].ref, j2); verdictFree(b) }
  assert.deepEqual((await due()).filter((r: string) => [never, early, late].includes(r)), []); await seen(never); assert.equal(await waits(), quiet, 'reading and checking put nothing on anybody\'s list')
})
