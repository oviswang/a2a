import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { audit, BACKEND, DEMOS, MODULES } from '../../scripts/audit.ts'
import { merged, shardOf, type Part } from '../../scripts/acceptance-cases.ts'
import { VERSION } from '#service/mcp.ts'
import { csv as levelsCsv, current, levelOf, levels, LEVELS, realRuns, type Run } from '../../scripts/evidence-levels.ts'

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
const files = (readdirSync(join(root, 'reports'), { recursive: true, withFileTypes: true })).filter((f) => f.isFile() && /\.\w+$/.test(f.name)).map((f) => relative(join(root, 'reports'), join(f.parentPath, f.name))).map((f) => `reports/${f}`)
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

test('evidence levels follow from the records, and no report says more or less than they do', () => {
  const rows = current(), runs = realRuns(), rank = (l: string) => LEVELS.indexOf(l), config = JSON.parse(text('config/evidence-levels.json'))
  assert.equal(text('reports/evidence-levels.csv'), levelsCsv(rows), 'run make evidence-levels')
  assert.deepEqual(Object.keys(config.levels), LEVELS); for (const r of rows) assert.ok(rank(r.level) >= 0 && (!r.evidence || r.evidence.split(' ').every((p) => existsSync(join(root, p)))), r.id)
  const cases = rows.filter((r) => r.kind === 'case'), clients = rows.filter((r) => r.kind === 'client'), status = new Map(table('acceptance-latest.csv').map((r) => [r['id'], r['status']]))
  assert.deepEqual(cases.map((r) => r.id), [...stageOf.keys()])

  // A case is blocked exactly as long as it is not proven as far as it needs, and what is only tried by programs has been run. Whether it passes today is for the acceptance report to say.
  assert.deepEqual(Object.keys(config.blocked_cases).sort(), [...blocked].sort())
  for (const r of cases) { assert.equal(rank(r.level) < rank(r.needs), blocked.includes(r.id), r.id); if (status.get(r.id) !== 'FAIL') assert.equal(status.get(r.id), blocked.includes(r.id) ? 'BLOCKED' : 'PASS', r.id) }

  // Every record has its text and the other way round; they agree on how many people there were and name only what exists.
  const texts = files.filter((f) => /^reports\/real-runs\/.*\.md$/.test(f)); assert.deepEqual(runs.map((r) => r.record).sort(), texts.sort())
  for (const r of runs) {
    const body = text(r.record), codes = new Set([...body.matchAll(/\bP\d+\b/g)].map((m) => m[0]))
    assert.match(body, /^## 这份记录不能说明什么$/m); if (r.people === 1) { assert.match(body, /一位真人/); assert.equal(r.handover, false) } else assert.ok(codes.size >= r.people, `${r.record} names ${r.people} people by code, such as P1`)
    assert.ok(['made_up', 'authorized'].includes(r.content)); if (r.content === 'made_up') assert.match(body, /虚构/); if (r.business_receipt) assert.ok(existsSync(join(root, r.business_receipt)))
    for (const c of r.clients) { assert.ok(clients.some((x) => x.id === c.agent && x.route === c.route), `${c.agent} ${c.route}`); if (c.version) assert.ok(body.includes(c.version), `${r.record} names ${c.version}`) }
    for (const [id, how] of Object.entries(r.cases)) assert.ok(stageOf.has(id) && ['whole', 'part'].includes(how), id)
  }
  // The directory on the website shows the native way, so it calls tested what a person used that way, and nothing else.
  const agents = JSON.parse(text('site/agents.json')).agents as { id: string; state: string }[]
  assert.deepEqual(agents.filter((a) => a.state === 'tested').map((a) => a.id), clients.filter((r) => r.route === 'native' && rank(r.level) >= rank('one_person')).map((r) => r.id))
  for (const r of table('client-matrix.csv')) if (!['VERIFIED', 'PROBED'].includes(r['status']!)) assert.ok(rank(r['evidence_level']!) < rank('protocol'), `${r['client']} ${r['runtime']}`); else assert.ok(rank(r['evidence_level']!) >= rank('protocol'))

  // The decision, the handover and the pilot say where the records stand today.
  const best = Math.max(-1, ...runs.map((r) => rank(levelOf(r)))), decision = text('reports/decision.md'), handoff = text('reports/handoff.md'), pilot = text('reports/S4.md')
  if (runs.length) for (const body of [decision, handoff, pilot]) { assert.doesNotMatch(body, /没有任何真人/); assert.ok(runs.some((r) => body.includes(r.record))) }
  assert.match(decision, /reports\/evidence-levels\.csv/)
  assert.equal(/没有两位真人之间的交接/.test(decision), best < rank('two_people')); assert.equal(/\*\*还没有真人完成过交接。\*\*/.test(handoff), best < rank('two_people')); if (best < rank('business')) assert.doesNotMatch(decision, /^结论：扩大试点$/m)
})

test('a record of real people proves only what it is: working side by side is no handover, made-up content no business', () => {
  const run = (over: Partial<Run> = {}): Run => ({ record: 'reports/real-runs/x.md', people: 2, handover: true, content: 'authorized', independent_review: true, business_receipt: 'reports/receipts.csv', clients: [{ agent: 'a', route: 'native' }], cases: { L01: 'whole', N28: 'part' }, ...over })
  assert.deepEqual([run(), run({ business_receipt: null }), run({ independent_review: false }), run({ content: 'made_up' }), run({ handover: false }), run({ people: 1 }), run({ people: 0 })].map(levelOf), ['business', 'two_people', 'two_people', 'two_people', 'one_person', 'one_person', 'none'])
  const of = (runs: Run[], native: { client: string }[] = []) => Object.fromEntries(levels({ native, agents: [{ id: 'a', state: 'documented' }, { id: 'b', state: 'none' }, { id: 'codex-cli', state: 'documented' }], probed: [{ client: 'codex' }], plan: ['A01', 'L01', 'N28'], blocked: { L01: { level: 'protocol', needs: 'two_people' }, N28: { level: 'instructions', needs: 'two_people' } }, runs }).map((r) => [r.route === 'companion' ? `${r.id} companion` : r.id, [r.level, r.partly]]))
  assert.deepEqual(of([]), { a: ['instructions', ''], b: ['none', ''], 'codex-cli': ['instructions', ''], 'codex-cli companion': ['protocol', ''], A01: ['protocol', ''], L01: ['protocol', ''], N28: ['instructions', ''] })
  assert.deepEqual(of([run({ people: 1 })]), { ...of([]), a: ['one_person', ''], L01: ['one_person', ''], N28: ['instructions', 'one_person'] }, 'one person settles neither case')
  assert.deepEqual(of([run({ content: 'made_up' })]), { ...of([]), a: ['two_people', ''], L01: ['two_people', ''], N28: ['instructions', 'two_people'] }, 'a part never settles a case')
  assert.deepEqual(of([run({ people: 1, cases: {}, clients: [{ agent: 'a', route: 'companion' }] })]), { ...of([]), 'a companion': ['one_person', ''] }, 'what a person did with the Companion says nothing about the native way')
  assert.deepEqual(of([], [{ client: 'codex' }]), { ...of([]), 'codex-cli': ['protocol', ''] }, 'the real program without our Companion, tried by a program, raises that way to protocol and no further')
})

test('the version that the service names is the one that the newest reports are about', () => {
  const newest = files.flatMap((f) => /^reports\/v(\d+\.\d+\.\d+)\//.exec(f)?.[1] ?? []).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1)
  assert.equal(VERSION, newest)
})

test('the sheets of V9.2.2 are whole, and no row claims more than its evidence', () => {
  const dir = 'reports/v9.2.2', sheet = (name: string) => csv(text(`${dir}/${name}`).replace('\ufeff', '')), head = (name: string) => text(`${dir}/${name}`).replace('\ufeff', '').split('\n')[0]!.trim(), rank = (l: string) => LEVELS.indexOf(l), runs = realRuns()
  const cited = (s: string) => [...s.matchAll(/(?<![\w./-])(?:reports|tests|packages|apps|docs|scripts|config|connectors|adapters|site)\/[\w./-]*\w/g)].map((m) => m[0]!)
  // These need people, accounts, stores, other computers or a business system. Made-up people never settle them, and a real record has to reach as far as the row asks.
  const NEEDS: Record<string, string> = { ...Object.fromEntries(['AC03', 'AC08', 'AC15', 'AC16', 'AC21', 'AC30', 'AC40', 'AC41', 'AC42', 'AC43', 'AC46', 'AC48', 'AC49', 'AC51', 'AC54'].map((id) => [id, 'one_person'])), AC36: 'two_people', ...Object.fromEntries(['AC35', 'AC37', 'AC38', 'AC44', 'AC56'].map((id) => [id, 'business'])) }
  const honest = (id: string, status: string, evidence: string) => {
    assert.ok(['PASS', 'PASS_LOCAL', 'PARTLY', 'NOT_RUN', 'BLOCKED'].includes(status) && evidence, `${id}: ${status}`)
    for (const p of cited(evidence)) assert.ok(existsSync(join(root, p)), `${id} cites ${p}`)
    if (status === 'PASS') assert.ok(runs.some((r) => evidence.includes(r.record) && rank(levelOf(r)) >= rank(NEEDS[id] ?? 'one_person')), `${id}: PASS without a record of people that reaches so far`)
    if (status === 'PASS_LOCAL') assert.ok(!NEEDS[id], `${id} cannot be settled by programs`)
    if (['PASS_LOCAL', 'PARTLY'].includes(status)) { assert.ok(cited(evidence).length && /\b[0-9a-f]{7,40}\b/.test(evidence), `${id}: a result names its test and its commit`); assert.match(evidence, /虚构/, id) }
    if (status === 'PARTLY') assert.match(evidence, /还缺/, id)
  }
  assert.equal(head('acceptance.csv'), '编号,任务,适用范围,操作,通过条件,客户端版本与环境,状态,脱敏证据或受阻原因,负责人')
  const all = sheet('acceptance.csv'); assert.deepEqual(all.map((r) => r['编号']), Array.from({ length: 56 }, (_, i) => `AC${String(i + 1).padStart(2, '0')}`))
  const each = sheet('acceptance-by-client.csv'); assert.equal(head('acceptance-by-client.csv'), head('acceptance.csv'))
  for (const r of [...all, ...each]) { for (const [k, v] of Object.entries(r)) assert.ok(v, `${r['编号']}: ${k}`); honest(r['编号']!, r['状态']!, r['脱敏证据或受阻原因']!) }
  // What has to be shown for each client is kept for each client, and no answer for one stands for the other.
  for (const id of ['AC03', 'AC08', 'AC15', 'AC16', 'AC40', 'AC46']) for (const client of ['Claude Code', 'Codex']) assert.equal(each.filter((r) => r['编号'] === id && r['客户端版本与环境']!.startsWith(`${client} `)).length, 1, `${id} ${client}`)

  const assets = sheet('assets.csv'); assert.equal(head('assets.csv'), '资产,示例,操作,预期,状态,证据')
  assert.deepEqual(assets.map((r) => `${r['资产']} ${r['操作']}`), Array.from({ length: 10 }, (_, i) => ['写入', '查找', '非作者使用', '撤权', '导出'].map((a) => `D${String(i + 1).padStart(2, '0')} ${a}`)).flat())
  for (const r of assets) { for (const v of Object.values(r)) assert.ok(v); honest(`${r['资产']} ${r['操作']}`, r['状态']!, r['证据']!) }

  // Every way to connect that is in the code has a row, and nothing is preferred over anything without two results on record.
  const ways = sheet('adaptation.csv'), of = (name: RegExp) => ways.filter((r) => name.test(r['宿主及版本']!))
  assert.equal(head('adaptation.csv'), '宿主及版本,系统及运行环境,具体受阻动作,当前 MCP 实测证据,客户端支持,组织许可,本人授权,资产许可,共用层能否解决,最小候选改动,新增权限与数据,预定成功标准,对照组结果,候选组结果,决定与原因,维护人,回退步骤')
  for (const [code, name] of [['adapters/claude', /^Claude Code .*原生/], ['adapters/codex', /^Codex .*原生/], ['apps/service/tools.ts', /^精简工具目录/], ['packages/companion-core', /^个人端/], ['adapters/claude/hooks', /^本机提醒/], ['scripts/helper-probe.ts', /^辅助程序 mcp-remote/]] as const) if (existsSync(join(root, code))) assert.equal(of(name).length, 1, code)
  assert.equal(of(/插件.*Skill/).length, 1, 'what was weighed and not built')
  for (const r of ways) {
    for (const [k, v] of Object.entries(r)) assert.ok(v, `${r['宿主及版本']}: ${k}`)
    const results = [r['对照组结果']!, r['候选组结果']!], proven = results.every((v) => cited(v).length > 0)
    for (const v of results) assert.ok(/^(NOT_RUN|BLOCKED)/.test(v) || cited(v).length, `${r['宿主及版本']}: a result needs its record`)
    for (const v of Object.values(r)) for (const p of cited(v)) assert.ok(existsSync(join(root, p)), p)
    if (!proven) assert.doesNotMatch(r['决定与原因']!, /更好|胜出|优于|(?<!不)推广|改为默认|默认启用/, r['宿主及版本'])
  }
  // Tasks of real people only, so there is none as long as no two people worked.
  assert.equal(head('first_task.csv'), '匿名试点编号,测试环境和客户端版本,原生或单项候选,预登记任务编号,是否为非作者,主动查询或授权自动,首次正确读取秒,首次独立验收通过秒,其中等待评审秒,必要确认次数,重复询问次数,是否正确触发,首条是否命中,实际采用版本,独立评审状态,回执有效性,有效复用结果,失败阶段或受阻原因,脱敏证据编号')
  if (!runs.some((r) => r.people >= 2)) assert.deepEqual(sheet('first_task.csv'), [])
  const guide = text(`${dir}/trial-guide.md`)
  for (const said of ['上一句还没消失，下一句就出现了，检查这版成片。', 'The last line has not disappeared when the next one shows up. Check this cut.', '不记录聊天内容', '马上停', '至少 10 位新人']) assert.ok(guide.includes(said), said)
})

test('the parts of a run make one report only if they are of one commit, one set of versions, and ran every file once', () => {
  const all = ['a', 'b', 'c', 'd', 'e'].map((file, n) => ({ file, size: 10 * (n + 1) })), names = all.map((f) => f.file), split = [1, 2, 3].map((i) => shardOf(all, i, 3))
  assert.deepEqual(split.flat().sort(), names); assert.deepEqual(shardOf([...all].reverse(), 2, 3), split[1]); assert.ok(split.every((f) => f.length)); for (const [i, of] of [[0, 3], [4, 3], [1.5, 3], [NaN, NaN]] as const) assert.throws(() => shardOf(all, i, of), /no such part/)
  const part = (i: number, over = {}): Part => ({ shard: { i, of: 3 }, files: split[i - 1]!, at: `2026-12-25T10:0${i}:00Z`, versions: { commit: 'x' } as Part['versions'], tests: split[i - 1]!.map((file) => ({ ok: true, file, name: `[A01] ${file}` })), crashed: [], failures: [], skipped: [`${i}: why`], ...over })
  const one = merged([part(1), part(2), part(3)], names); assert.deepEqual([one.tests.length, one.at, one.skipped.length], [5, '2026-12-25T10:03:00Z', 3])
  assert.throws(() => merged([part(1), part(3)], names), /not run exactly once/); assert.throws(() => merged([part(1), part(2), part(2), part(3)], names), /not run exactly once/); assert.throws(() => merged([], names), /no part/)
  assert.throws(() => merged([part(1), part(2, { versions: { commit: 'y' } }), part(3)], names), /another commit/); assert.throws(() => merged([part(1), part(2), part(3, { files: [...split[2]!, 'gone'] })], names), /gone/)
})

test('the workflows ask for no more than they need: pinned actions, no secret, no write, no deployment', () => {
  const dir = '.github/workflows', all = readdirSync(join(root, dir)).map((f) => [f, text(`${dir}/${f}`)] as const); assert.ok(all.length >= 3)
  for (const [f, body] of all) {
    for (const [, action] of body.matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)) assert.match(action!, /^[\w-]+\/[\w-]+@[0-9a-f]{40}$/, `${f}: ${action} is not pinned to a commit`)
    assert.match(body, /^permissions:( \{\}|\n {2}contents: read)$/m, f); assert.equal(body.match(/^\s*permissions:/gm)!.length, 1, f)
    assert.doesNotMatch(body, /secrets\.|: write\b|write-all|pull_request_target|git push/, f)
    assert.equal(body.match(/^ {4}timeout-minutes:/gm)?.length, body.match(/^ {4}runs-on:/gm)!.length, `${f}: every job ends by itself`)
    // Text that somebody else chose, such as a branch name, never becomes part of a script.
    for (const [expression] of body.matchAll(/\$\{\{[^}]*\}\}/g)) assert.doesNotMatch(expression, /head_ref|\.title|\.body|\.message|ref_name|head\.ref/, f)
  }
  const checks = text(`${dir}/checks.yml`), driver = JSON.parse(text('.github/browser/package.json')).dependencies.playwright as string
  assert.equal(JSON.parse(text('.github/browser/package-lock.json')).packages['node_modules/playwright'].version, driver); assert.ok(text('CONTRIBUTING.md').includes(`playwright@${driver}`), 'people and the runner use the same browser')
  for (const line of checks.match(/npm (ci|i|install)\b.*/g)!) assert.match(line, /^npm ci --ignore-scripts/)
  assert.doesNotMatch(checks, /acceptance\.ts(?! --(shard|merge))/, 'the run never writes into reports/')
})
