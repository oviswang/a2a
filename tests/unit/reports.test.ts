import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { audit, BACKEND, DEMOS, MODULES } from '../../scripts/audit.ts'

const root = fileURLToPath(new URL('../..', import.meta.url)), text = (p: string) => readFileSync(join(root, p), 'utf8')
const dir = mkdtempSync(join(tmpdir(), 'a2a-reports-')); after(() => rmSync(dir, { recursive: true, force: true }))
/** RFC 4180, enough for our own files. */
function csv(source: string): Record<string, string>[] {
  const lines: string[][] = [[]]; let cell = '', quoted = false
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!
    if (quoted) { if (c !== '"') cell += c; else if (source[i + 1] === '"') { cell += '"'; i++ } else quoted = false }
    else if (c === '"') quoted = true
    else if (c === ',' || c === '\n') { lines.at(-1)!.push(cell); cell = ''; if (c === '\n') lines.push([]) }
    else cell += c
  }
  const [head = [], ...rows] = lines.filter((l) => l.length)
  for (const r of rows) assert.equal(r.length, head.length, r.join())
  return rows.map((r) => Object.fromEntries(r.map((v, i) => [head[i]!, v])))
}
const table = (name: string) => csv(text(`reports/${name}`))
const files = (readdirSync(join(root, 'reports'), { recursive: true, encoding: 'utf8' })).filter((f) => /\.\w+$/.test(f)).map((f) => `reports/${f}`)
const STAGES = ['S0', 'S1', 'S2', 'S3', 'S4'], blocked = Object.keys(JSON.parse(text('config/blocked.json'))), stageOf = new Map(csv(text('reference/acceptance/plan.csv')).map((r) => [r['id']!, r['stage']!]))

test('[N01] auditing a directory that only holds documents leaves the production backend 待核实 and lists the demo checks apart', () => {
  mkdirSync(join(dir, 'docs'))
  writeFileSync(join(dir, 'README.md'), '# A2A.FUN\n生产后端已上线，六个模块全部完成。\n'); writeFileSync(join(dir, 'docs/plan.md'), 'packages/domain/assets 已实现\n')
  const alone = audit(dir)
  cpSync(join(root, 'reference'), join(dir, 'reference'), { recursive: true })                            // the task book's own package: documents, samples and offline programs
  const rows = audit(dir), modules = rows.filter((r) => r.section === '模块'), demos = rows.filter((r) => r.section === '演示检查')
  // What the documents claim changes nothing: no module exists, and the backend is an open question, neither present nor absent.
  assert.deepEqual(modules.map((r) => [r.module, r.status]), [...Object.keys(MODULES).map((m) => [m, '未实现']), [BACKEND, '待核实']])
  // The offline programs really run and pass, and still say nothing about a module.
  assert.deepEqual(demos.map((r) => [r.module, r.status]), Object.keys(DEMOS).map((d) => [d, '离线通过']))
  assert.deepEqual(modules, alone.filter((r) => r.section === '模块')); assert.ok(alone.filter((r) => r.section === '演示检查').every((r) => r.status === '未运行'))
  const out = spawnSync(process.execPath, [join(root, 'scripts/audit.ts'), dir], { encoding: 'utf8' })
  assert.equal(out.status, 0); assert.deepEqual(csv(out.stdout), rows.map((r) => ({ ...r })))
  // A demo that fails is reported as such, again without touching the modules; code that exists is still unproven, and so is the backend.
  writeFileSync(join(dir, 'reference/acceptance/companion_demo.py'), 'raise SystemExit(1)\n'); mkdirSync(join(dir, 'site')); writeFileSync(join(dir, 'site/index.html'), 'x')
  const later = Object.fromEntries(audit(dir).map((r) => [r.module, r.status]))
  assert.deepEqual([later['个人端示例'], later['个人端'], later['站点'], later[BACKEND]], ['离线失败', '未实现', '未核实', '待核实'])

  // The filed report says the same about where this repository started.
  const gap = table('gap.csv')
  assert.deepEqual(gap.filter((r) => r['section'] === '模块').map((r) => [r['module'], r['start_status']]), modules.map((r) => [r.module, r.status]))
  assert.deepEqual(gap.filter((r) => r['section'] === '演示检查').map((r) => r['module']), Object.keys(DEMOS))
  assert.equal(gap.find((r) => r['module'] === BACKEND)!['status'], '未核实')
})

test('gap.csv is complete, and a module with a blocked case is never called finished', () => {
  const gap = table('gap.csv'), statuses = ['已实现', '部分', '未实现', '未核实']
  for (const r of gap) {
    for (const [k, v] of Object.entries(r)) assert.notEqual(v, '', `${r['module']}: ${k}`)
    assert.match(r['person_days_remaining_estimate']!, /^\d+(\.\d+)?$/); assert.equal(r['owner'], '待指定')
    if (r['section'] === '模块') { assert.ok(statuses.includes(r['status']!), r['module']); assert.doesNotMatch(r['evidence']!, /offline-demo/, 'a demo is no evidence for a module') }
  }
  const of = (m: string) => gap.find((r) => r['module'] === m)!['status']
  if (blocked.includes('C01') || blocked.includes('L01')) assert.equal(of('个人端'), '部分')
  if (blocked.includes('L03')) assert.equal(of('试点统计'), '部分')
  assert.match(text('reports/baseline.md'), /person_days_remaining_estimate/); assert.match(text('reports/baseline.md'), /都是估算/)
})

test('every path a report cites exists, and every cited log ended well', () => {
  for (const f of files.filter((f) => !/acceptance/.test(f) && !f.includes('/evidence/'))) {
    const cited = new Set([...text(f).matchAll(/(?<![\w./-])(?:reports|tests|packages|apps|docs|scripts|config|connectors|adapters|tools|db|site|reference)\/[\w./-]*\w/g)].map((m) => m[0]))
    for (const p of cited) {
      assert.ok(existsSync(join(root, p)), `${f} cites ${p}`)
      if (p.startsWith('reports/evidence/')) assert.match(text(p), /^退出码：0$/m, `${p}, cited by ${f}`)
    }
  }
  // "log.txt（C02、C05）" means that those cases passed in that log.
  let claims = 0
  for (const f of files.filter((f) => f.endsWith('.md'))) for (const [, log, ids] of text(f).matchAll(/`(reports\/evidence\/[\w-]+\.txt)`（([^）]*)）/g))
    for (const [id] of ids!.matchAll(/[A-Z]\d\d/g)) { claims++; assert.match(text(log!), new RegExp(`^通过 .*\\[${id}\\]`, 'm'), `${f}: ${id} in ${log}`) }
  assert.ok(claims > 15)
  for (const s of STAGES) assert.match(text(`reports/${s}.md`), /reports\/evidence\/[\w-]+\.txt/, `${s} cites evidence`)
})

test('no stage is called signed off without a real record, a reviewer and every case of its stage', () => {
  let earlier = true
  for (const s of STAGES) {
    const body = text(`reports/${s}.md`), status = [...body.matchAll(/^签收状态：(.+)$/gm)].map((m) => m[1])
    for (const part of ['改了什么', '证据', '测试命令', '迁移与回退', '下一步']) assert.match(body, new RegExp(`^## ${part}$`, 'm'), `${s}: ${part}`)
    assert.match(body, /migrate\.ts/); assert.match(body, /^复核人：.+$/m); assert.match(body, /虚构数据/)
    assert.equal(status.length, 1)
    if (status[0] === '未签收') { earlier = false; assert.match(body, /^## 没有签收的原因$/m); continue }
    assert.equal(status[0], '已签收'); assert.ok(earlier, `${s} depends on an earlier stage`)
    assert.deepEqual(blocked.filter((id) => stageOf.get(id) === s), [], `${s} still has blocked cases`)
    assert.doesNotMatch(body, /^复核人：待指定/m); assert.ok(existsSync(join(root, /^真实证据：(reports\/\S+)$/m.exec(body)?.[1] ?? '没有真实证据')))
  }
  if (blocked.includes('L01')) { assert.equal(earlier, false); assert.match(text('reports/S1.md'), /没有两位真人.+双端记录，所以 S1 不能签收/) }
  for (const f of files.filter((f) => f.endsWith('.md') && !/S\d\.md$/.test(f))) assert.doesNotMatch(text(f), /已签收/, f)
})

test('nothing made up is presented as real: receipts, trials, competitors and the decision', () => {
  const receipts = table('receipts.csv'); assert.ok(receipts.length)
  for (const r of receipts) assert.deepEqual([r['synthetic'], r['environment'], r['reviewer']], ['synthetic', '本机虚构数据', '待指定'])

  const trials = table('experiments.csv')                                                               // the header is checked against the task book
  assert.equal(text('reports/experiments.csv').split('\n')[0], 'plan,arm,work_alias,task,env,attempt,asset_refs,adjudication,hard_failure,minutes,review_minutes,maintenance_minutes,cost_minor,currency,status,evidence_ref')
  for (const r of trials) assert.ok(r['evidence_ref'] && existsSync(join(root, r['evidence_ref'])), 'a trial row needs its own record')
  if (!trials.length) for (const f of ['reports/S4.md', 'reports/decision.md']) assert.match(text(f), /没有运行过(任何)?真实试验/)

  const products = table('competitors.csv')
  assert.deepEqual(products.map((r) => r['product']).sort(), ['HQ', 'Notion', 'TeamShared', 'Tessl', '现有文档流程'].sort())
  for (const r of products) {
    assert.ok(['BLOCKED', 'NOT_RUN'].includes(r['status']!) || r['evidence'] !== '无', `${r['product']}: a result needs evidence`)
    assert.ok(r['blocked_reason']); assert.doesNotMatch(Object.values(r).join(), /缺少.{0,4}功能|不支持|没有.{0,6}功能/)
  }
  const decision = text('reports/decision.md'), chosen = [...decision.matchAll(/^结论：(.+)$/gm)].map((m) => m[1]!)
  assert.equal(chosen.length, 1); assert.ok(['暂停', '追加一次验证', '缩小范围', '扩大试点'].includes(chosen[0]!))
  const kinds = [...decision.matchAll(/^\| (D\d\d) .+$/gm)]; assert.equal(new Set(kinds.map((m) => m[1])).size, 10)
  if (blocked.includes('L01')) { assert.notEqual(chosen[0], '扩大试点'); for (const [row] of kinds) assert.match(row, /\| 无 \|$/) }
  for (const f of ['egress', 'handoff', 'rollback']) {
    const rows = text(`reports/${f}.md`).split('\n').filter((l) => l.startsWith('| ')), head = rows.find((l) => l.includes('复核人 |'))!.split('|').length
    assert.match(rows.find((l) => l.includes('复核人 |'))!, /环境.*证据/)
    const listed = rows.filter((l) => l.split('|').length === head && !l.includes('复核人 |')); assert.ok(listed.length > 5)
    for (const l of listed) assert.match(l, /\| 待指定 \|$/, `${f}: reviewers are named by people, not by us`)
  }
})

test('reports hold no address, secret, machine path or connection string', () => {
  const FORBIDDEN: Record<string, RegExp> = {
    email: /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, private_key: /-----BEGIN/, token: /\b(sk|ghp|gho|github_pat|xox[bap]|AKIA|re)[-_][\w-]{16,}|\bAKIA[A-Z0-9]{12,}|\beyJ[\w-]{10,}\./, assigned: /\b(password|secret|api_?key)\s*[=:]\s*[^\s<]{6,}/i,
    connection: /\b(postgres(ql)?|redis|mysql):\/\//, machine_path: /(^|[\s"'(])\/(home|root|Users|tmp|var)\//m,
  }
  for (const [rule, bad] of Object.entries({ email: 'lin@demo.example', private_key: '-----BEGIN PRIVATE', token: `ghp_${'a'.repeat(36)}`, assigned: 'password=hunter22', connection: 'postgresql://x', machine_path: 'at /home/lin/a' })) assert.match(bad, FORBIDDEN[rule]!)
  assert.ok(files.length > 20)
  for (const f of files) for (const [rule, re] of Object.entries(FORBIDDEN)) assert.doesNotMatch(text(f), re, `${f}: ${rule}`)
})
