/**
 * SYNTHETIC. V9.2.3, both pilot scenes as a rehearsal: subtitles, and material that is licensed for less than the work. Every person, organization, sample
 * and licence here is made up, and whoever does the work is a few lines of code. It shows that rules, rights and texts do what the plan says. It does not
 * show that a person finds this natural, that an agent chooses well, or that anybody saves time: that takes real people, see reports/v9.2.3/pilot.csv.
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { startTestService } from '#service/testing.ts'
import { findOverlaps, type Cue } from '#domain/rules/subtitles.ts'
import { rejects, world } from '../harness.ts'
import { complete, join, put, traces } from './assets-fixtures.ts'
import { connect } from './business.kit.ts'
import { main, no, ok, walk, type Client } from './walk.kit.ts'

type Obj = Record<string, any>
const w = await world(); w.env.orgLearning = 'on'; const s = await startTestService(w); after(() => s.close())
for (const u of ['eve', 'kim', 'ana', 'bo', 'cai', 'chen']) await w.person(u)
const soon = (hours: number) => new Date(+w.clock + hours * 3600_000).toISOString(), about = (task: string, markets: string[]) => ({ task_kinds: [task], languages: ['zh'], markets })

/* ---------- scene one: subtitles ---------- */
const org = (await (await w.connect('eve')).confirmed('create_org', { name: '字幕小组（虚构演练）' })).org_id as string
const at = (user: string, where = org) => w.session(user, 'claude_code', where); for (const [u, roles] of [['kim', ['member', 'maintainer']], ['ana', ['member']], ['bo', ['member']], ['cai', ['member']]] as const) await w.join(u, org, [...roles])
const { page, press, client, agreed, send_in, takes, MET } = walk(s, org)

const SIDE_BY_SIDE = '同一时刻左右并排的双语字幕是允许的，不算重叠。'
const METHOD = { kind: 'skill', title: '找出重叠的字幕 V3.1（虚构）', audience: 'org', payload: { inputs: '一份字幕文件', steps: '按开始时间排序。同一时刻在画面上的任何两条都算重叠，记下编号。', outputs: '重叠的字幕编号' },
  details: { goal: '成片里不再有意外重叠的字幕', template_rev: '1', input_schema: { type: 'string' }, output_schema: { type: 'array' }, search_words: ['上一句还没消失'] }, applicability: about('subtitle_overlap', ['CN']) }
/** Fixed before anything is looked up. `layout`: what the file says about where the two stand, undefined where it says nothing. */
const cues: Omit<Cue, 'track'>[] = [{ id: 'c1', start: 0, end: 1000 }, { id: 'c2', start: 800, end: 1800 }]
const SAMPLES: { id: string; layout?: 'same' | 'side_by_side'; expected: 'report' | 'leave' | 'doubtful' }[] = [
  { id: '一：普通重叠', layout: 'same', expected: 'report' }, { id: '二：允许的左右并排', layout: 'side_by_side', expected: 'leave' }, { id: '三：信息不足', expected: 'doubtful' }]
/** Stands in for an agent: it knows nothing but the words the service gave it. With the exception it needs to know the layout, and where that is not said it asks once and changes nothing. */
function works(read: Obj, sample: (typeof SAMPLES)[number]): { verdict: string; questions: number; changed: number } {
  const overlaps = (tracks: [string, string]) => findOverlaps(cues.map((c, n) => ({ ...c, track: tracks[n]! }))).overlaps.length > 0, told = JSON.stringify([read['payload'], read['beside'] ?? null]).includes('并排')
  if (!overlaps(['a', 'a'])) return { verdict: 'leave', questions: 0, changed: 0 }
  if (!told) return { verdict: 'report', questions: 0, changed: 0 }
  if (!sample.layout) { assert.match(read['beside'].how, /ask that one question.*list it as doubtful and change nothing/); return { verdict: 'doubtful', questions: 1, changed: 0 } }
  return { verdict: overlaps(sample.layout === 'same' ? ['a', 'a'] : ['a', 'b']) ? 'report' : 'leave', questions: 0, changed: 0 }
}
/** What a client does by itself when all it has is the goal. */
const finds = async (by: Client, asked: Obj): Promise<{ card: Obj; read: Obj }> => { const [card] = ok(await by('suggest_assets', { language: 'zh', ...asked }))['cards']; assert.ok(card, 'nothing was found'); return { card, read: ok(await by('get_version', { ref: card.ref })) } }
const GOAL = { task_kind: 'subtitle_overlap', market: 'CN' }, PIECE = { project: 'drama', delivery_id: 'clip-b', revision: 1 }
let first = '', second = '', used = '', issue = '', question = ''

test('SYNTHETIC subtitles 1/5: found from the goal alone on another client, used, wrong about one sample, and said so', async () => {
  const lin = await client('ana', 'Claude Code'), before = await w.sql('SELECT count(*)::int AS n FROM submissions WHERE org_id=$1', [org])
  // Prepared and not agreed to: nothing is there, for nobody.
  const draft = ok(await lin('prepare_share', METHOD)); no(await lin('commit_share', { intent_id: draft['intent_id'] }), 'CONFIRMATION_REQUIRED'); assert.deepEqual(await w.sql('SELECT count(*)::int AS n FROM submissions WHERE org_id=$1', [org]), before)
  first = await takes('kim', await send_in(lin, 'ana', 'prepare_share', METHOD), '样片甲（虚构）')

  const bo = await client('bo', 'Codex', true), { card, read } = await finds(bo, GOAL); assert.equal(card['ref'], first); assert.deepEqual([read['usable'], read['beside']], [true, undefined])
  used = ok(await bo('report_use', { ref: first, purpose: 'internal_production', task_alias: 'subtitle_overlap', explicit: true, delivery: PIECE }))['use_id']
  assert.deepEqual(SAMPLES.map((x) => works(read, x).verdict), ['report', 'report', 'report'], 'V3.1 reports every overlap: right about the first, wrong about the second, too sure about the third')
  issue = ok(await bo('give_feedback', { use_id: used, note: '允许的左右并排被报成重叠', issue_type: 'side_by_side', counterexample: { input: '左右并排的双语字幕，同时出现', expected: '不报告', observed: '报告了重叠' } }))['issue_id']; assert.ok(issue)
})

test('SYNTHETIC subtitles 2/5: a question without any method is answered on a phone, and nobody is named to the keeper', async () => {
  const cai = await client('cai', 'Claude Code', true), gap = ok(await cai('suggest_assets', { task_kind: 'burnt_in_check', language: 'zh' })); assert.deepEqual(gap['cards'], [])
  question = (await agreed(cai, 'cai', 'leave_question', { task_kind: 'burnt_in_check', text: '烧录进画面的字幕，按什么标准检查？' }))['question_id']
  const where = `/do/question/${question}`, seen = await page('kim', where); assert.match(main(seen), /烧录进画面的字幕/); assert.doesNotMatch(seen.text, /\bcai\b/)
  await press('kim', await press('kim', seen, 'step', 'answer', { outcome: 'no_conclusion', text: '还没有定下来。先截图，和普通字幕分开列出。' }), 'step', 'confirm')
  assert.match(main(await page('cai', where)), /先截图，和普通字幕分开列出/); assert.equal((await page('bo', where)).status, 404, 'a colleague is not told that it exists')
  assert.deepEqual(ok(await cai('suggest_assets', { task_kind: 'burnt_in_check', language: 'zh' }))['cards'], [], 'neither the question nor its answer is a method')
})

test('SYNTHETIC subtitles 3/5: the corrected version, checked by one and approved by another, and what is refused on the way', async () => {
  const ana = await client('ana', 'Claude Code'), bo = await client('bo', 'Codex')
  const submission = await send_in(ana, 'ana', 'propose_change', { baseline_ref: first, title: '找出重叠的字幕 V3.2（虚构）', payload: { ...METHOD.payload, steps: `${METHOD.payload.steps}${SIDE_BY_SIDE}` }, details: METHOD.details, applicability: METHOD.applicability,
    counterexample: { input: '左右并排的双语字幕，同时出现', expected: '不报告', observed: '报告了重叠' }, expected_change: '并排的双语不再误报', rollback_when: '真正的重叠漏报时', regression_refs: [], rollback_ref: first })
  assert.equal((await finds(bo, { ...GOAL, explicit: true })).card['ref'], first, 'nothing changes before it is checked')
  assert.doesNotMatch(main(await page('ana', `/do/proposal/${submission}`)), /value="accept"/); await rejects((await at('bo')).call('resolve_submission', { submission_id: submission, expected_version: 1, decision: 'accept', reason: '我用过，可以' }), 'NOT_FOUND')
  let on = await press('kim', await page('kim', `/do/proposal/${submission}`), 'decision', 'accept', { reason: '反例说得清楚' }); second = /\/do\/version\/([^/]+)\//.exec(on.url)![1]!; assert.equal(second, `${first.split('@')[0]}@2`)
  no(await bo('approve_version', { ref: second, reason: '我用过，可以' }), 'FORBIDDEN')
  // Whoever wrote it may say what they think, but it is no independent check, and without one nobody can approve.
  const own = await ana('record_review', { target: `asset:${second}`, sample_digest: 'made-up', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '我自己写的' }); assert.notEqual(own.error, null)
  assert.doesNotMatch(main(await page('eve', `/do/version/${second}/${org}`)), /name="step" value="approve"/, 'not without a check')
  on = await press('kim', on, 'step', 'review', { ...MET, verdict: 'pass', blind: 'yes', holdout: 'yes', sample: '样片乙（虚构）', reasons: '并排的不再报告，重叠的照样报告。' }); await press('kim', on, 'step', 'confirm')
  assert.match(main(await press('eve', await press('eve', await page('eve', `/do/version/${second}/${org}`), 'step', 'ahead'), 'step', 'approve', { reason: '独立检查通过' })), /已批准/)
  assert.deepEqual(await w.sql(`SELECT reviewer_id, independent, verdict FROM reviews WHERE org_id=$1 AND target_rev=2`, [org]), [{ reviewer_id: 'user_kim', independent: true, verdict: 'pass' }])
  await (await at('kim')).call('close_issue', { issue_id: issue, changed: '左右并排的双语不再误报', follow_up_by: 'kim', watch_until: soon(24 * 14), fixed_ref: `asset:${second}` })
})

test('SYNTHETIC subtitles 4/5: the next day the correction is there with its counterexample, and the old delivery waits for a look of its own', async () => {
  w.advance(24 * 60); const bo = await client('bo', 'Codex', true), { card, read } = await finds(bo, GOAL); assert.equal(card['ref'], second)
  assert.deepEqual([read['beside'].counterexample.repro, read['beside'].counterexample.expected], ['左右并排的双语字幕，同时出现', '不报告'])
  const done = SAMPLES.map((x) => works(read, x)); assert.deepEqual(done.map((x) => x.verdict), SAMPLES.map((x) => x.expected)); assert.deepEqual([done.reduce((n, x) => n + x.questions, 0), done.reduce((n, x) => n + x.changed, 0)], [1, 0], 'one question, nothing changed')

  const [old] = ok(await bo('my_affected_uses'))['to_recheck']; assert.deepEqual([old.use_id, old.ref, old.delivery, old.corrections[0].fixed.ref, old.corrections[0].looked_at], [used, `asset:${first}`, PIECE, `asset:${second}`, null])
  assert.deepEqual(ok(await bo('record_follow_up', { use_id: used, result: 'no_impact', note: '那一集没有左右并排的片段' }))['answered'], [issue])
  const past = ok(await bo('get_version', { ref: first })); assert.deepEqual([past['payload'].steps, past['status'], past['newer_version'].ref], [METHOD.payload.steps, 'verified', second], 'V3.1 stays as it was, and says that there is a newer one')
})

test('SYNTHETIC subtitles 5/5: without a word from the business nothing is claimed to have been accepted', async () => {
  await connect(w, await at('eve'), { projects: { story: PIECE.project } }); const kim = await client('kim', 'Codex')
  assert.deepEqual(await w.sql('SELECT count(*)::int AS n FROM receipt_events WHERE org_id=$1', [org]), [{ n: 0 }])
  const { deliveries } = ok(await kim('get_deliveries')); assert.ok(!JSON.stringify(deliveries).includes('accepted'), JSON.stringify(deliveries))
})

/* ---------- scene two: licensed material ---------- */
const NOTE = '马来西亚版配音交接（虚构）', abroad = walk(s, 'studio')
const resource = (title: string, license: string, markets: string[]) => ({ kind: 'resource' as const, title, license, about: about('dubbing', markets), payload: { ...complete.resource.payload, resource_ref: title }, details: { ...complete.resource.details, rights_ref: license, allowed_uses: ['internal_production'] } })
const DUB = { task_kind: 'dubbing', market: 'my' }, PAUSED = 'The required "片尾音乐（虚构）" is limited to sg. Pause that part; the rest can go on.'
let running = ''

test('SYNTHETIC material 1/4: the version for another market goes on, with the one track paused, and nothing that has expired', async () => {
  const mei = await at('mei', 'studio'); await mei.confirmed('set_org_controls', { auto_suggest: true })
  for (const [license_id, valid_until] of [['voice-a', '2027-03-01T00:00:00Z'], ['voice-b', '2027-03-01T00:00:00Z'], ['music-sg', '2027-03-01T00:00:00Z'], ['picture-old', soon(1)]] as const) await mei.confirmed('manage_license', { action: 'create', license_id, label: `${license_id}（虚构）`, purposes: ['internal_production'], can_read: true, valid_until })
  for (const [ref, over] of [['dub@1', { title: '配音做法（虚构）', about: about('dubbing', ['*']) }], ['voice-a@1', resource('旁白甲（虚构）', 'voice-a', ['*'])], ['voice-b@1', resource('旁白乙（虚构）', 'voice-b', ['*'])], ['music@1', resource('片尾音乐（虚构）', 'music-sg', ['sg'])],
    ['picture@1', resource('封面图（虚构）', 'picture-old', ['*'])], ['brief@1', { kind: 'knowledge', title: '客户简报（虚构）', scope: 'restricted', about: about('dubbing', ['*']) }]] as [string, Obj][]) await put(w, ref, over)
  for (const part of ['voice-a@1', 'music@1']) await join(w, 'dub@1', part, 'depends_on', 'required')
  await mei.confirmed('grant_access', { asset_id: 'brief', user_id: 'user_lin', actions: ['read'], purpose: '做马来西亚版' }); w.advance(120)

  const lin = await abroad.client('lin', 'Claude Code', true, 'studio'), said = ok(await lin('suggest_assets', { ...DUB, language: 'zh' })), card = said['cards'].find((c: Obj) => c['ref'] === 'dub@1')
  assert.ok(card.limits.includes(PAUSED), JSON.stringify(card)); assert.doesNotMatch(JSON.stringify(card.limits), /旁白甲/); assert.doesNotMatch(JSON.stringify(said), /封面图|picture/)
  const read = ok(await lin('get_version', { ref: 'dub@1' })); assert.equal(read['usable'], true); assert.deepEqual(read['beside'].narrower.filter((n: Obj) => n['markets']).map((n: Obj) => [n['title'], n['markets']]), [['片尾音乐（虚构）', ['sg']]])
  assert.notEqual((await lin('get_version', { ref: 'picture@1' })).body['data']?.usable, true); assert.equal((await (await at('lin', 'studio')).call('get_version', { ref: 'brief@1' })).title, '客户简报（虚构）', 'given to him, in a session that keeps organizations apart')
  running = ok(await lin('report_use', { ref: 'dub@1', purpose: 'internal_production', task_alias: 'dubbing', explicit: true }))['use_id']
})

test('SYNTHETIC material 2/4: the same answer on another client and for another person, with rights of their own; nothing for another organization', async () => {
  const dub = async (by: Client) => { const c = ok(await by('suggest_assets', { ...DUB, language: 'zh' }))['cards'].find((x: Obj) => x['ref'] === 'dub@1'); return [c?.ref, c?.limits.filter((l: string) => l === PAUSED)] }
  const [other, zhou] = [await abroad.client('lin', 'Codex', true, 'studio'), await abroad.client('zhou', 'Codex', true, 'studio')]; assert.deepEqual(await dub(other), ['dub@1', [PAUSED]]); assert.deepEqual(await dub(zhou), ['dub@1', [PAUSED]])
  no(await zhou('get_version', { ref: 'brief@1' }), 'NOT_FOUND'); await rejects((await at('zhou', 'studio')).call('get_version', { ref: 'brief@1' }), 'NOT_FOUND')
  const guild = await abroad.client('lin', 'Codex', false, 'guild'), nothing = ok(await guild('suggest_assets', { ...DUB, language: 'zh', explicit: true })); assert.deepEqual(nothing['cards'], []); assert.doesNotMatch(JSON.stringify(nothing), /虚构|dub|studio/); no(await guild('get_version', { ref: 'dub@1' }), 'NOT_FOUND')
})

test('SYNTHETIC material 3/4: a licence taken back during the work stops it at the next question, and not before', async () => {
  const lin = await abroad.client('lin', 'Claude Code', true, 'studio'), going = async () => ok(await lin('suggest_assets', { ...DUB, language: 'zh', in_progress_ref: 'dub@1' }))['in_progress']
  assert.equal((await going()).blocked, false); const rows = async () => w.sql('SELECT * FROM uses ORDER BY use_id'), before = await rows()
  await (await at('mei', 'studio')).call('manage_license', { action: 'revoke', license_id: 'voice-a' }); assert.deepEqual(await rows(), before, 'what is on record does not change, and nobody is sent anything')
  assert.deepEqual([(await going()).blocked, (await going()).notice], [true, 'The version in use must not be used any more. Stop and choose again.'])
  no(await lin('report_use', { ref: 'dub@1', purpose: 'internal_production', task_alias: 'dubbing', explicit: true }), 'PRECONDITION'); assert.deepEqual(await rows(), before)
})

test('SYNTHETIC material 4/4, the handover drill: whoever takes over goes on from the note with rights of their own, and is refused what they may not open', async () => {
  await put(w, 'dub@2', { title: '配音做法（虚构）', about: about('dubbing', ['*']) }); for (const part of ['voice-b@1', 'music@1']) await join(w, 'dub@2', part, 'depends_on', 'required')
  const lin = await abroad.client('lin', 'Claude Code', true, 'studio'), checked = ok(await lin('get_version', { ref: 'dub@2' })), ending = ok(await lin('list_licenses'))['items'].filter((l: Obj) => l['valid_until'] && +new Date(l['valid_until']) < +w.clock + 90 * 86_400_000).map((l: Obj) => l['license_id'])
  // The note goes from hand to hand, not through the organization's methods. Its fields are those of reports/v9.2.3/handover-rehearsal.md.
  const note = { goal: `${NOTE}：第一集可以交付`, accepted_when: '旁白清楚，没有用到片尾音乐', done: ['旁白稿'], open: ['换用旁白乙', '片尾音乐等许可'], versions: ['dub@1', 'dub@2', 'brief@1', 'picture@1'], use_id: running, next_step: '按 dub@2 重录旁白', until: soon(72), licences_ending: ending, last_checked: checked['verified_at'] }
  assert.ok(ending.includes('voice-b') && !ending.includes('picture-old')); assert.ok(note.last_checked)
  await w.join('chen', 'studio', ['member']); await (await at('mei', 'studio')).confirmed('remove_member', { user_id: 'user_lin' }); no(await lin('get_version', { ref: 'dub@2' }), 'ORG_NOT_SELECTED')

  const chen = await abroad.client('chen', 'Codex', true, 'studio'), refused: string[] = [], open: string[] = []
  for (const ref of note.versions) { const got = await chen('get_version', { ref }); (got.error === null && got.body['data'].usable ? open : refused).push(ref); if (ref === 'brief@1') no(got, 'NOT_FOUND') }
  await rejects((await at('chen', 'studio')).call('get_version', { ref: 'brief@1' }), 'NOT_FOUND')
  assert.deepEqual([open, refused], [['dub@2'], ['dub@1', 'brief@1', 'picture@1']], 'what may not be opened is on a list, and nothing is put in its place')
  const { card } = await finds(chen, DUB); assert.equal(card['ref'], 'dub@2'); assert.ok(card['limits'].includes(PAUSED), 'the track is still paused')
  // The number in the note says where to look. It gives no right to speak for whoever left: the work from here on is on record as the work of whoever does it.
  no(await chen('give_feedback', { use_id: note.use_id, note: '接着做' }), 'NOT_FOUND'); const mine = ok(await chen('report_use', { ref: 'dub@2', purpose: 'internal_production', task_alias: 'dubbing' }))['use_id']
  assert.deepEqual(await w.sql(`SELECT user_id, ref_rev FROM uses WHERE use_id=ANY($1) ORDER BY ref_rev`, [[note.use_id, mine]]), [{ user_id: 'user_lin', ref_rev: 1 }, { user_id: 'user_chen', ref_rev: 2 }]); assert.deepEqual(await traces(w, NOTE), [], 'the note was nowhere shared')
})
