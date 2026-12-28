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
const FILES = ['service-language', 'question-pages', 'one-press', 'filled-in', 'reply']
/** People of the tests wrote the first two. The third is the name that a language gives itself, above an invitation in English. */
const THEIRS = new Set(['Export allowed', 'Look again', 'English'])
/** Put together, or with a value in it, before the catalogue is asked. */
const FINISHED = [/^https:\/\/a2a\.fun\/en\/join$/, /^Submitted\. It is not a version of the organization yet\. ./, /^ · $/,
  /^mei (invited you to join|邀请你加入) /, /^Chinese version \(中文\)$/]      // what is passed on after inviting: these two are taken only in the two languages we write in ourselves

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
    const around = new Map(pages.flatMap((p) => p.outside.map((s) => s.replace(/^[…\s]+|[…\s]+$/g, '')).filter((s) => needs.has(s) && !THEIRS.has(s)).map((s) => [s, p.path] as const)))
    assert.deepEqual([...around], [], 'these stand on a page without having been looked up')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
