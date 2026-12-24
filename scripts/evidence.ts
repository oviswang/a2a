/**
 * node scripts/evidence.ts   Runs again the command recorded at the top of each reports/evidence/*.txt and rewrites the file.
 * Two are left alone: audit-start describes the repository before this project, offline-demo only uses reference/.
 * Commit first, so that the files name a plain commit.
 */
import { execFileSync, spawn } from 'node:child_process'
import { globSync, readFileSync, writeFileSync } from 'node:fs'

process.chdir(new URL('..', import.meta.url).pathname)
process.env['TEST_DATABASE_URL'] ??= execFileSync('bash', ['scripts/pg-local.sh', 'start'], { encoding: 'utf8' }).trim()
const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8' }).trim()
const commit = `提交 ${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain', '--', '.', ':!reports') ? '，另有未提交改动' : ''}`
const NOTE = '说明：只列出带验收编号的测试和未通过的测试，合计包含全部测试。'

/** Test lines without timings; everything else as printed, without colours, make's echo and machine paths. */
const tidy = (out: string, idsOnly: boolean) => out.replace(/\x1b\[[0-9;]*m/g, '').replaceAll(process.cwd(), '.').split('\n')
  .filter((l) => l.trim() && !/^(node|python3|bash|make|\t| {2,}at )/.test(l))
  .map((l) => l.replace(/^\s*✔ /, '通过 ').replace(/^\s*✖ /, '未通过 ').replace(/^✓ /, '通过 ').replace(/^ℹ /, '').replace(/ \([\d.]+ms\)$/, ''))
  .filter((l) => !/^(suites|todo|duration_ms) /.test(l) && !(idsOnly && /^通过 (?!\[)/.test(l))).join('\n')

let failed = 0
for (const file of globSync('reports/evidence/*.txt').sort()) {
  if (/(audit-start|offline-demo)\.txt$/.test(file)) continue
  const old = readFileSync(file, 'utf8'), command = /^命令：(.+)$/m.exec(old)![1]!, idsOnly = old.includes(NOTE), environment = /^环境：(.+)；提交/m.exec(old)![1]!, at = new Date().toISOString().replace(/\.\d+/, '')
  let out = ''
  const code = await new Promise<number | null>((done) => {
    const p = spawn('bash', ['-c', command], { env: { ...process.env, NODE_OPTIONS: '--test-reporter=spec' } })
    p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { out += d }); p.on('close', done)
  })
  if (code) failed++
  writeFileSync(file, `命令：${command}\n时间：${at}\n环境：${environment}；${commit}\n退出码：${code}\n${idsOnly ? NOTE + '\n' : ''}\n${tidy(out, idsOnly)}\n`)
  console.log(`${code ? 'FAIL' : 'ok'} ${file}`)
}
process.exit(failed ? 1 : 0)
