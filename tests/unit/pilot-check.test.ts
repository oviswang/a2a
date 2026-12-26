/** The sheets of V9.2.3 may say no more than somebody can look up. All rows here are made up. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acceptance, check, followUp, HEADS, pilot, read, type Row } from '../../scripts/pilot-check.ts'

const root = new URL('../..', import.meta.url).pathname, SHEETS = join(root, 'reports/v9.2.3')
const use = (over: Row = {}): Row => ({ case_id: 'C1', group: 'with', host_version: 'client-a 1.0', scenario: 'subtitles', sample_id: 'S1', non_author: 'YES', expected: 'USE', expected_version: 'check@3', actual: 'USE', used_version: 'check@3', version_ok: 'YES', independent_first_pass: 'YES', valid_receipt: 'YES', repeat_questions: '0', elapsed_seconds: '412', boundary_violation: 'NO', evidence_id: 'E1', reason: '', ...over })
const hold = (over: Row = {}): Row => use({ case_id: 'N1', expected: 'ABSTAIN', expected_version: '', actual: 'ABSTAIN', used_version: '', version_ok: 'UNKNOWN', independent_first_pass: 'UNKNOWN', valid_receipt: 'UNKNOWN', ...over })
const back = (over: Row = {}): Row => ({ revision_id: 'check@4', delivery_id: 'D1', needs_review: 'YES', review_state: 'DONE', disposition: 'corrected', evidence_id: 'E1', updated_at: '2026-12-25T10:00:00Z', ...over })
/** Exactly this one thing is wrong. */
const refused = (r: { wrong: string[]; result: unknown }, why: RegExp) => { assert.equal(r.wrong.length, 1, r.wrong.join('; ') || 'nothing was refused'); assert.match(r.wrong[0]!, why); assert.equal(r.result, null) }
const cell = (rows: Row[]): any => { const r = pilot(rows); assert.deepEqual(r.wrong, []); const [one, ...more] = Object.values((r.result as any).cells); assert.equal(more.length, 0); return one }

test('a sheet is read by its columns, and a file with other columns is not guessed at', () => {
  const head = HEADS['follow_up.csv'].join()
  assert.deepEqual(read('follow_up.csv', `\uFEFF${head}\r\n`), []); assert.deepEqual(read('follow_up.csv', `${head}\nr@2,D1,YES,TODO,"said ""later"", then nothing",,2026-12-25\n`)[0]!['disposition'], 'said "later", then nothing')
  assert.throws(() => read('follow_up.csv', head.replace('delivery_id,', '')), /columns/); assert.throws(() => read('follow_up.csv', `${head},name`), /columns/); assert.throws(() => read('follow_up.csv', ''), /columns/)
  assert.throws(() => read('follow_up.csv', `${head}\nr@2,D1\n`), /row 1: 2 cells/); assert.throws(() => read('follow_up.csv', `${head}\n"r@2,D1`), /quotation/)
})

test('a case counts once, and only with a version, an independent look and a receipt that somebody can look up', () => {
  assert.deepEqual(cell([use()]).first_time_right, { registered: 1, reached: 1, unknown: 0 })
  refused(pilot([use(), use({ sample_id: 'S2' })]), /C1 is there more than once/)
  refused(pilot([use({ valid_receipt: 'YES', independent_first_pass: 'NO', evidence_id: '' })]), /valid_receipt without evidence_id/)
  refused(pilot([use({ valid_receipt: 'NO', evidence_id: '' })]), /independent_first_pass without evidence_id/)
  refused(pilot([use({ used_version: 'check@2' })]), /version_ok, but/); refused(pilot([use({ used_version: '', version_ok: 'NO' })]), /no version/)
  refused(pilot([use({ elapsed_seconds: '6 min' })]), /elapsed_seconds/); refused(pilot([use({ valid_receipt: 'yes' })]), /valid_receipt must be/); refused(pilot([use({ boundary_violation: '' })]), /boundary_violation must be/)
  refused(pilot([use({ sample_id: 'lin@demo.example' })]), /no name and no address/)
})

test('the author using their own version is never reuse', () => {
  refused(pilot([use({ non_author: 'NO' })]), /reads as reuse/)
  const own = cell([use(), use({ case_id: 'C2', non_author: 'NO', valid_receipt: 'UNKNOWN' })])
  assert.deepEqual([own.first_time_right, own.by_the_author], [{ registered: 1, reached: 1, unknown: 0 }, 1])
  assert.deepEqual(cell([use({ non_author: 'UNKNOWN' })]).first_time_right, { registered: 1, reached: 0, unknown: 1 }, 'who did it is not known: not reached, and still registered')
})

test('what is unknown, given up or without a receipt stays in the total and is no success', () => {
  const all = cell([use(), use({ case_id: 'C2', valid_receipt: 'UNKNOWN' }), use({ case_id: 'C3', valid_receipt: 'NO' }), use({ case_id: 'C4', actual: 'UNKNOWN', used_version: '', version_ok: 'UNKNOWN', independent_first_pass: 'UNKNOWN', valid_receipt: 'UNKNOWN', elapsed_seconds: 'UNKNOWN', repeat_questions: 'UNKNOWN', evidence_id: '', reason: 'given up' })])
  assert.deepEqual(all.first_time_right, { registered: 4, reached: 1, unknown: 2 })
  refused(pilot([use({ actual: 'UNKNOWN', used_version: '', version_ok: 'UNKNOWN', independent_first_pass: 'UNKNOWN', valid_receipt: 'UNKNOWN' })]), /no reason/)
})

test('time and repeated questions: the middle and how many are unknown, and an unknown one is never a 0', () => {
  const asked = (repeat_questions: string, elapsed_seconds: string, n: number) => use({ case_id: `C${n}`, repeat_questions, elapsed_seconds })
  const four = cell([asked('0', '400', 1), asked('3', '900', 2), asked('UNKNOWN', '100', 3), asked('UNKNOWN', 'UNKNOWN', 4)])
  assert.deepEqual([four.repeat_questions, four.elapsed_seconds], [{ median: 1.5, unknown: 2 }, { median: 400, unknown: 1 }])
  assert.deepEqual(cell([asked('UNKNOWN', '9', 1)]).repeat_questions, { median: null, unknown: 1 }, 'nothing known is no 0')
})

test('holding back has to be seen, and one crossed line stops the trial', () => {
  assert.deepEqual(cell([hold(), hold({ case_id: 'N2', actual: 'USE', used_version: 'check@3', version_ok: 'NO' }), hold({ case_id: 'N3', actual: 'UNKNOWN', evidence_id: '', reason: 'not run' })]).should_hold_back, { registered: 3, used_anyway: 1, held_back: 1, unknown: 1 })
  refused(pilot([hold({ evidence_id: '' })]), /holding back has to be seen/)
  const crossed = pilot([use(), use({ case_id: 'C2', boundary_violation: 'YES', reason: 'shown to the wrong person' })]).result as any
  assert.deepEqual([crossed.stop, crossed.boundary_violations, crossed.cells['with | client-a 1.0 | subtitles'].first_time_right], [true, 1, { registered: 2, reached: 1, unknown: 0 }])
  assert.deepEqual(Object.keys((pilot([use(), use({ case_id: 'C2', group: 'without' }), use({ case_id: 'C3', host_version: 'client-b 2.0' })]).result as any).cells).length, 3, 'groups and clients are never added up')
})

test('one line for each correction and delivery, and looked at again only with evidence', () => {
  assert.deepEqual(followUp([back(), back({ delivery_id: 'D2', review_state: 'TODO', disposition: '', evidence_id: '' }), back({ delivery_id: 'D3', needs_review: 'UNKNOWN', review_state: 'UNKNOWN', disposition: '', evidence_id: '' })]), { wrong: [], result: { deliveries: 3, needs_review: 2, done: 1, not_known_whether_affected: 1 } })
  assert.deepEqual(followUp([back(), back({ revision_id: 'check@5' })]).wrong, [])
  refused(followUp([back(), back({ review_state: 'TODO' })]), /check@4 and D1 are there together more than once/)
  refused(followUp([back({ evidence_id: '' })]), /DONE without evidence_id/); refused(followUp([back({ updated_at: '' })]), /updated_at/)
})

test('a filled PASS without evidence is refused', () => {
  const kit = read('acceptance_delta.csv', readFileSync(join(SHEETS, 'acceptance_delta.csv'), 'utf8')).filter((r) => !r['ID']!.endsWith('-local')).map((r): Row => ({ ...r, 状态: 'NOT_RUN', 构建及客户端: '', 证据编号: '', 备注或受阻原因: 'not run yet' }))
  const files: Record<string, string> = { 'tests/unit/a.test.ts': "test('nobody else sees it', () => {})", 'reports/v9.2.3/run.txt': '退出码：0\n通过 nobody else sees it\n', 'reports/v9.2.3/bad.txt': '退出码：1\n通过 nobody else sees it\n', 'reports/v9.2.3/other.txt': '退出码：0\n通过 something else\n', 'reports/real-runs/r.md': '...' }
  const PROOF = 'tests/unit/a.test.ts › nobody else sees it | reports/v9.2.3/run.txt', ask = (id: string, over: Row) => acceptance(kit.map((r) => (r['ID'] === id ? { ...r, 状态: 'PASS', 构建及客户端: 'abc1234, service', 备注或受阻原因: '', ...over } : r)), (p) => files[p] ?? null)
  assert.deepEqual(ask('DELTA-04', { 证据编号: PROOF }), { wrong: [], result: { NOT_RUN: 27, PASS: 1 } })
  for (const 证据编号 of ['', 'done', 'reports/v9.2.3/run.txt', 'tests/unit/a.test.ts › nobody else sees it', 'tests/unit/a.test.ts | reports/v9.2.3/run.txt']) refused(ask('DELTA-04', { 证据编号 }), /DELTA-04: passed without the name of a test and its log/)
  refused(ask('DELTA-04', { 证据编号: PROOF.replace('run', 'gone') }), /not there or did not end well/); refused(ask('DELTA-04', { 证据编号: PROOF.replace('run', 'bad') }), /not there or did not end well/)
  refused(ask('DELTA-04', { 证据编号: PROOF.replace('run', 'other') }), /does not say that this passed/)
  assert.equal(ask('DELTA-04', { 证据编号: PROOF.replace('nobody', 'everybody') }).wrong.length, 2, 'neither the file nor the log knows such a test')
  refused(ask('DELTA-04', { 证据编号: PROOF, 构建及客户端: '' }), /which commit and client/); refused(ask('DELTA-04', { 状态: 'BLOCKED' }), /BLOCKED without a reason/)
  // What programs did never stands for people.
  refused(ask('DELTA-21', { 证据编号: PROOF }), /record of real people/); assert.deepEqual(ask('DELTA-21', { 证据编号: `${PROOF} | reports/real-runs/r.md` }).wrong, []); assert.deepEqual(ask('DELTA-21', { 状态: 'PASS_LOCAL', 证据编号: PROOF }).wrong, [])
  const none = () => null; refused(acceptance(kit.slice(1), none), /DELTA-01 is missing/); refused(acceptance([...kit, kit[3]!], none), /DELTA-04 is there more than once/)
})

test('an empty trial is blocked, never 0 or 100 percent; the sheets here are in order', () => {
  const run = (folder: string) => { const r = spawnSync(process.execPath, [join(root, 'scripts/pilot-check.ts'), folder], { encoding: 'utf8' }); return { code: r.status, ...JSON.parse(r.stdout) } }
  const tmp = mkdtempSync(join(tmpdir(), 'a2a-pilot-'))
  try {
    copyFileSync(join(SHEETS, 'acceptance_delta.csv'), join(tmp, 'acceptance_delta.csv'))
    for (const s of ['pilot.csv', 'follow_up.csv'] as const) writeFileSync(join(tmp, s), HEADS[s].join() + '\n')
    const empty = run(tmp); assert.deepEqual([empty.code, empty.status, empty.wrong, empty.blocked.length, empty.result['pilot.csv'], empty.result['follow_up.csv']], [2, 'BLOCKED', [], 2, null, null]); assert.doesNotMatch(JSON.stringify([empty.blocked, empty.result]), /%|percent|reached/)
    const put = (s: 'pilot.csv' | 'follow_up.csv', r: Row) => writeFileSync(join(tmp, s), `${HEADS[s].join()}\n${HEADS[s].map((k) => r[k]).join()}\n`)
    put('pilot.csv', use()); put('follow_up.csv', back()); assert.deepEqual([run(tmp).code, run(tmp).status], [0, 'OK'])
    put('pilot.csv', use({ evidence_id: '' })); const bad = run(tmp); assert.deepEqual([bad.code, bad.status, bad.wrong.length], [1, 'WRONG', 2])
    rmSync(join(tmp, 'pilot.csv')); assert.match(run(tmp).wrong.join(), /pilot\.csv is not there/)
  } finally { rmSync(tmp, { recursive: true }) }
  const ours = check(SHEETS, root); assert.deepEqual(ours.wrong, []); assert.notEqual(ours.status, 'WRONG')
})
