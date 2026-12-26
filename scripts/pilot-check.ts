/**
 * Checks the three sheets of V9.2.3 and counts what they allow to be counted. Reads them and nothing else; it writes nothing.
 *   node scripts/pilot-check.ts [folder]        reports/v9.2.3 unless said. One folder holds one trial of one organization.
 * Ends with 0 when all is in order, 1 when a sheet says more than it may, and 2 (BLOCKED) as long as a trial sheet has no row. An empty sheet is no result:
 * neither 0 nor 100 percent. Every registered case stays in the total; what is unknown counts as not reached and is listed by itself.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseCsv } from '#domain/business/imports.ts'

export const HEADS = {
  'pilot.csv': 'case_id,group,host_version,scenario,sample_id,non_author,expected,expected_version,actual,used_version,version_ok,independent_first_pass,valid_receipt,repeat_questions,elapsed_seconds,boundary_violation,evidence_id,reason'.split(','),
  'follow_up.csv': 'revision_id,delivery_id,needs_review,review_state,disposition,evidence_id,updated_at'.split(','),
  'acceptance_delta.csv': 'ID,工作项,优先级,操作,通过条件,状态,构建及客户端,证据编号,备注或受阻原因'.split(','),
}
export type Sheet = keyof typeof HEADS
export type Row = Record<string, string>

/** Throws where the file is no table of these columns: guessing would move a value into another column. */
export function read(sheet: Sheet, text: string): Row[] {
  const lines = parseCsv(text)
  if (!lines) throw new Error(`${sheet}: a quotation mark is out of place`)
  const [head = [], ...rows] = lines, want = HEADS[sheet]
  if (head.join() !== want.join()) throw new Error(`${sheet}: the columns are not ${want.join()}`)
  return rows.map((r, n) => { if (r.length !== want.length) throw new Error(`${sheet}, row ${n + 1}: ${r.length} cells instead of ${want.length}`); return Object.fromEntries(want.map((k, i) => [k, r[i]!.trim()])) })
}

const SAID = ['YES', 'NO', 'UNKNOWN']
/** Codes and numbers only. A name, an address or a sentence has no place in a key. */
const CODE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,119}$/, person = (v: string) => /@[\w-]+\.[a-z]{2,}/i.test(v)
const twice = (keys: string[]): string[] => [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))]

export function pilot(rows: Row[]): { wrong: string[]; result: unknown } {
  const wrong = twice(rows.map((r) => r['case_id']!)).map((k) => `case ${k} is there more than once`)
  const right = (r: Row) => ['version_ok', 'independent_first_pass', 'valid_receipt'].every((k) => r[k] === 'YES')
  for (const r of rows) {
    const not = (why: string) => wrong.push(`case ${r['case_id'] || '(no number)'}: ${why}`), one = (k: string, of: string[]) => { if (!of.includes(r[k]!)) not(`${k} must be ${of.join(', ')}`) }
    for (const k of ['case_id', 'group', 'host_version', 'scenario', 'sample_id']) if (!r[k]) not(`${k} is missing`)
    if (!CODE.test(r['case_id']!) || Object.values(r).some(person)) not('codes only, no name and no address')
    one('expected', ['USE', 'ABSTAIN']); one('actual', ['USE', 'ABSTAIN', 'UNKNOWN']); for (const k of ['non_author', 'version_ok', 'independent_first_pass', 'valid_receipt', 'boundary_violation']) one(k, SAID)
    for (const k of ['repeat_questions', 'elapsed_seconds']) if (r[k] !== 'UNKNOWN' && !/^\d+(\.\d+)?$/.test(r[k]!)) not(`${k} must be a number or UNKNOWN`)
    if (r['expected'] === 'USE' && !r['expected_version']) not('the version expected was not fixed beforehand')
    if (r['actual'] === 'USE' && !r['used_version']) not('used, but no version')
    if (r['version_ok'] === 'YES' && (r['actual'] !== 'USE' || r['used_version'] !== r['expected_version'])) not('version_ok, but this version was not used')
    if (r['non_author'] === 'NO' && right(r)) not('the author used their own version; with three times YES that reads as reuse by somebody else')
    // What nobody can look up is not known.
    for (const k of ['valid_receipt', 'independent_first_pass']) if (r[k] === 'YES' && !r['evidence_id']) not(`${k} without evidence_id`)
    if (r['actual'] === 'ABSTAIN' && !r['evidence_id']) not('holding back has to be seen as well: evidence_id, or actual UNKNOWN')
    if ((r['actual'] === 'UNKNOWN' || r['boundary_violation'] === 'YES') && !r['reason']) not('no reason given')
  }
  if (!rows.length || wrong.length) return { wrong, result: null }
  // By group, client and scenario apart. Only work by somebody who did not write the version can show reuse; the author's own is counted by itself.
  const cells = new Map<string, Row[]>(); for (const r of rows) { const k = `${r['group']} | ${r['host_version']} | ${r['scenario']}`; cells.set(k, [...cells.get(k) ?? [], r]) }
  const n = (rs: Row[], f: (r: Row) => boolean) => rs.filter(f).length, safe = (r: Row) => r['boundary_violation'] === 'NO'
  /** The middle of what is known; what is not known is counted by itself, never as 0. */
  const middle = (rs: Row[], k: string) => { const v = rs.map((r) => r[k]!).filter((x) => x !== 'UNKNOWN').map(Number).sort((a, b) => a - b), at = v.length / 2; return { median: v.length ? (v[Math.ceil(at) - 1]! + v[Math.floor(at)]!) / 2 : null, unknown: rs.length - v.length } }
  return { wrong, result: {
    registered: rows.length, boundary_violations: n(rows, (r) => r['boundary_violation'] === 'YES'), stop: rows.some((r) => r['boundary_violation'] === 'YES'),
    cells: Object.fromEntries([...cells].sort().map(([k, rs]) => {
      const use = rs.filter((r) => r['expected'] === 'USE'), others = use.filter((r) => r['non_author'] !== 'NO'), hold = rs.filter((r) => r['expected'] === 'ABSTAIN')
      return [k, {
        first_time_right: { registered: others.length, reached: n(others, (r) => r['non_author'] === 'YES' && right(r) && safe(r)), unknown: n(others, (r) => ['actual', 'non_author', 'version_ok', 'independent_first_pass', 'valid_receipt', 'boundary_violation'].some((x) => r[x] === 'UNKNOWN')) },
        by_the_author: use.length - others.length,
        should_hold_back: { registered: hold.length, used_anyway: n(hold, (r) => r['actual'] === 'USE'), held_back: n(hold, (r) => r['actual'] === 'ABSTAIN' && safe(r)), unknown: n(hold, (r) => r['actual'] === 'UNKNOWN' || r['boundary_violation'] === 'UNKNOWN') },
        repeat_questions: middle(rs, 'repeat_questions'), elapsed_seconds: middle(rs, 'elapsed_seconds'),
      }]
    })),
  } }
}

export function followUp(rows: Row[]): { wrong: string[]; result: unknown } {
  const wrong = twice(rows.map((r) => `${r['revision_id']} and ${r['delivery_id']}`)).map((k) => `${k} are there together more than once`)
  for (const r of rows) {
    const not = (why: string) => wrong.push(`${r['revision_id'] || '(no revision)'}, ${r['delivery_id'] || '(no delivery)'}: ${why}`)
    for (const k of ['revision_id', 'delivery_id']) if (!CODE.test(r[k]!)) not(`${k} must be a code`)
    if (Object.values(r).some(person)) not('no address')
    if (!SAID.includes(r['needs_review']!)) not(`needs_review must be ${SAID.join(', ')}`)
    if (!['TODO', 'DONE', 'UNKNOWN'].includes(r['review_state']!)) not('review_state must be TODO, DONE, UNKNOWN')
    // Reading the notice is no look at the work, and what the person says is no evidence.
    if (r['review_state'] === 'DONE' && (!r['evidence_id'] || !r['disposition'])) not('DONE without evidence_id and disposition')
    if (!r['updated_at'] || Number.isNaN(Date.parse(r['updated_at']))) not('updated_at must be a date')
  }
  const due = rows.filter((r) => r['needs_review'] === 'YES')
  return { wrong, result: !rows.length || wrong.length ? null : { deliveries: rows.length, needs_review: due.length, done: due.filter((r) => r['review_state'] === 'DONE').length, not_known_whether_affected: rows.filter((r) => r['needs_review'] === 'UNKNOWN').length } }
}

/** Rows that only real people can pass. A rehearsal of one is a row of its own, DELTA-11-local, and never more than PASS_LOCAL. */
const REAL = ['11', '12', '21', '22', '27', '28'].map((n) => `DELTA-${n}`)
/** `there` reads a file of the repository, or gives null. */
export function acceptance(rows: Row[], there: (path: string) => string | null): { wrong: string[]; result: unknown } {
  const ids = rows.map((r) => r['ID']!), wrong = twice(ids).map((k) => `${k} is there more than once`), count: Record<string, number> = {}
  for (let n = 1; n <= 28; n++) { const id = `DELTA-${String(n).padStart(2, '0')}`; if (!ids.includes(id)) wrong.push(`${id} is missing`) }
  for (const r of rows) {
    const id = r['ID']!, state = r['状态']!, proof = r['证据编号']!, not = (why: string) => wrong.push(`${id}: ${why}`), local = id.endsWith('-local')
    if (!/^DELTA-(0[1-9]|1\d|2[0-8])(-local)?$/.test(id)) not('no such row')
    count[state] = (count[state] ?? 0) + 1
    if (!['PASS', 'PASS_LOCAL', 'FAIL', 'BLOCKED', 'NOT_RUN'].includes(state)) not('the state must be PASS, PASS_LOCAL, FAIL, BLOCKED or NOT_RUN')
    if (['FAIL', 'BLOCKED', 'NOT_RUN'].includes(state) && !r['备注或受阻原因']) not(`${state} without a reason`)
    if (!state.startsWith('PASS')) continue
    if (local && state === 'PASS') not('a rehearsal is PASS_LOCAL at most')
    if (!r['构建及客户端']) not('passed, but on which commit and client?')
    // "tests/a.test.ts › name of the test | reports/evidence/a.txt": the test exists under that name, and the log says that it passed.
    const parts = proof.split(' | '), log = parts.find((p) => /^reports\/.*\.txt$/.test(p)), tests = parts.filter((p) => p.startsWith('tests/')).map((p) => p.split(' › ')), said = log ? there(log) : null
    if (!log || !tests.length || tests.some(([, name]) => !name)) not('passed without the name of a test and its log')
    else if (!said || !/^退出码：0$/m.test(said)) not(`${log} is not there or did not end well`)
    else for (const [file, name] of tests) {
      if (!there(file!)?.includes(name!)) not(`${file} has no test called ${name}`)
      if (!said.split('\n').some((l) => l.startsWith('通过 ') && l.includes(name!))) not(`${log} does not say that this passed: ${name}`)
    }
    if (state === 'PASS' && REAL.includes(id) && !parts.some((p) => p.startsWith('reports/real-runs/') && there(p))) not('needs a record of real people; what programs did is PASS_LOCAL')
  }
  return { wrong, result: wrong.length ? null : count }
}

export function check(folder: string, root: string): { status: 'OK' | 'WRONG' | 'BLOCKED'; wrong: string[]; blocked: string[]; result: Record<string, unknown> } {
  const wrong: string[] = [], blocked: string[] = [], result: Record<string, unknown> = {}, there = (p: string) => { const at = resolve(root, p); return at.startsWith(root) && existsSync(at) ? readFileSync(at, 'utf8') : null }
  for (const [sheet, by] of [['pilot.csv', pilot], ['follow_up.csv', followUp], ['acceptance_delta.csv', (rows: Row[]) => acceptance(rows, there)]] as const) {
    try {
      const rows = read(sheet, readFileSync(join(folder, sheet), 'utf8')), r = by(rows)
      wrong.push(...r.wrong.map((x) => `${sheet}: ${x}`)); result[sheet] = r.result
      if (!rows.length) blocked.push(`${sheet} has no row yet, so there is nothing to say`)
    } catch (e) { wrong.push((e as NodeJS.ErrnoException).code === 'ENOENT' ? `${sheet} is not there` : (e as Error).message); result[sheet] = null }
  }
  return { status: wrong.length ? 'WRONG' : blocked.length ? 'BLOCKED' : 'OK', wrong, blocked, result }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url)), r = check(resolve(process.argv[2] ?? join(root, 'reports/v9.2.3')), root)
  console.log(JSON.stringify(r, null, 2)); process.exitCode = { OK: 0, WRONG: 1, BLOCKED: 2 }[r.status]
}
