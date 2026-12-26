/** The page tests once more, with every text that a page looks up put between marks: whatever stands outside of them would stay English for every other reader. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { texts } from '../../scripts/texts.ts'
import { ROOT } from '../source.ts'

/** These open nearly every page in English. The others mostly read Chinese, which has no catalogue. */
const FILES = ['service-language', 'question-pages']
/** People of the tests wrote these. */
const THEIRS = new Set(['Export allowed', 'Look again'])
/** Still read from a table by the page itself, not through t(…). Each is taken off once its page asks the catalogue. */
const AROUND = new Set(['Another agent', 'Confirmed. Go back to your agent to continue.', 'Agreed. Go back to your agent to continue.', 'Refused. Nothing was done.', 'This confirmation was already used.', 'Not done: this one was cancelled, or a newer one has taken its place.',
  'Not done: this request has expired or was refused. Go back to your agent and start again.', 'You agreed, but it was not used in time. It has now expired and nothing was done. Go back to your agent and start again.',
  'Submitted to the organization for review. Other members can use it once it has been checked and approved.'])
/** Put together, or with a value in it, before the catalogue is asked. */
const FINISHED = [/^https:\/\/a2a\.fun\/en\/join$/, /^\d+ (?:not )?done$/, /^“Switch automatic lookup off” below$/, /^(?:You|Whoever asked), maintainers and owners$/, /^Submitted\. It is not a version of the organization yet\. ./, /^(?:There is (?:a|no) method|It is found under|The conditions of a method|The evidence contradicts).*…$/, /^Change it as the reasons say and propose/]

test('every text of a page comes through the catalogues, and the reader knows each of them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'marked-')), log = join(dir, 'pages')
  try {
    const { NODE_TEST_CONTEXT: _, ...env } = process.env, child = spawn(process.execPath, ['--import', './tests/marked.ts', '--test', '--test-reporter=spec', '--test-concurrency=2', ...FILES.map((f) => `tests/integration/${f}.test.ts`)], { cwd: ROOT, env: { ...env, MARKED_LOG: log }, stdio: ['ignore', 'pipe', 'pipe'] })
    let said = ''; for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { said = (said + d).slice(-20_000) })
    const code = await new Promise((done) => child.on('close', done)); assert.equal(code, 0, said)
    const { needs, untagged } = texts(), pages = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { path: string; outside: string[]; keys: string[] }); assert.ok(pages.length > 100, String(pages.length))
    const early = [...FINISHED, ...[...untagged.values()].flat().filter((s) => (s.replaceAll('{}', '').match(/\p{L}/gu) ?? []).length > 3).map((s) => new RegExp(`^${s.split('{}').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^]*')}$`))]
    const keys = new Set(pages.flatMap((p) => p.keys)); assert.ok([...keys].filter((k) => needs.has(k)).length > 500)
    assert.deepEqual([...keys].filter((k) => !needs.has(k) && !early.some((re) => re.test(k))), [], 'scripts/texts.ts does not find these')
    const around = new Map(pages.flatMap((p) => p.outside.map((s) => s.replace(/^[…\s]+|[…\s]+$/g, '')).filter((s) => needs.has(s) && !THEIRS.has(s) && !AROUND.has(s)).map((s) => [s, p.path] as const)))
    assert.deepEqual([...around], [], 'these stand on a page without having been looked up')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
