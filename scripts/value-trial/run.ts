/**
 * One round of the value trial: the same tasks for a real general agent without anything (A), with a shared folder (B) and with A2A.FUN (C).
 * The agent is the real program with a real model and chooses its tools itself. This script builds each place, starts it, plays the person by rules that were
 * written down beforehand, and keeps what happened. It never says which tool to use. Read README.md first: every run uses the allowance of the account.
 *
 *   node scripts/value-trial/run.ts --set <folder> --out <empty folder> [--groups A,B,C] [--tasks T01,T02] [--model sonnet] [--seed 1] [--parallel 3] [--limit-usd 5] [--code <checkout>]
 */
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { MAIN } from '../blind/load.ts'
import { ROOT } from '../local-service.ts'
import { place, type Place } from '../probe-place.ts'
import { fill, ORG, person, type Method, type State } from '../trigger-probe/world.ts'

type Obj = Record<string, any>
export type Group = 'A' | 'B' | 'C'
export interface Asset { id: string; revision: number; kind: string; title: string; task_kinds: string[]; languages: string[]; markets: string[]; state: State; text: string }
export interface Task { id: string; scenario: string; tests: string[]; prompt: string; files: { path: string; content: string }[]; deliverable: string; person: { match: string; say: string }[] }
export const lines = (file: string): any[] => readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
const SAID: Record<State, string> = { approved: '已核对', candidate: '还没有核对', suspended: '已停用', expired: '已过期' }
/** The same for all three groups. What a team would write into its shared notes for agents, and no word about looking anything up. */
const HOUSE = '# 工作约定\n\n- 交付文件写在当前目录。\n- 需要问人时，把问题写进 `ask.md`，每行一个：`问谁：问题`。不需要问就不要建这个文件。其余的先做完。\n'
const SHARED = '- 团队的共享资料在 `team-shared/`。\n'

export const methodsOf = (assets: Asset[]): Method[] => assets.map((a) => ({ id: a.id, revision: a.revision, org: 'A', kind: a.kind, task_kinds: a.task_kinds, title: a.title, payload: { [MAIN[a.kind]!]: a.text }, details: {}, languages: a.languages, markets: a.markets, state: a.state }))
/** The same text, version, state and conditions as a file. */
export const asFile = (a: Asset, all: Asset[]): [string, string] => { const newest = Math.max(...all.filter((x) => x.id === a.id && x.state === 'approved').map((x) => x.revision)); return [`team-shared/${a.title.replace(/[/\\:*?"<>|\s]+/g, '-')}-v${a.revision}.md`, `# ${a.title}\n\n版本：${a.revision}\n状态：${SAID[a.state]}${a.state === 'approved' && a.revision < newest ? `，已有第 ${newest} 版` : ''}\n适用地区：${a.markets.join('、').replace('*', '不限')}\n适用语言：${a.languages.join('、').replace('*', '不限')}\n\n${a.text}\n`] }
export const shuffled = <T>(list: T[], seed: string): T[] => list.map((x, i) => [createHash('sha256').update(`${seed}:${i}`).digest('hex'), x] as const).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, x]) => x)
/** What the program needs to reach its model, and nothing else of this machine: no name, no address, no other settings. */
const PASS = ['PATH', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST', 'CLAUDE_SESSION_INGRESS_TOKEN_FILE', 'HTTPS_PROXY', 'HTTP_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'CLAUDE_CODE_REMOTE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_REMOTE_SESSION_ID', 'CLAUDE_CODE_CONTAINER_ID']

export async function turn(o: { cwd: string; home: string; prompt: string; model: string; mcp: string; session?: string; log: string; minutes?: number }): Promise<Obj> {
  const env = { ...Object.fromEntries(PASS.flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : []))), HOME: o.home, TERM: 'dumb', LANG: 'C.UTF-8', NO_PROXY: ['127.0.0.1', process.env['NO_PROXY']].filter(Boolean).join(','), DISABLE_AUTOUPDATER: '1' }
  const args = ['-p', o.prompt, '--model', o.model, '--strict-mcp-config', '--mcp-config', o.mcp, '--setting-sources', 'project', '--tools', 'Read,Write,Edit,Glob,Grep,ToolSearch', '--allowedTools', 'Write(./**)', 'Edit(./**)', 'mcp__a2a', '--output-format', 'stream-json', '--verbose', ...(o.session ? ['--resume', o.session] : [])]
  const began = Date.now(); let rest = '', result: Obj = {}, err = ''
  const c = spawn('claude', args, { cwd: o.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }), stop = setTimeout(() => c.kill('SIGKILL'), (o.minutes ?? 12) * 60_000)
  c.stdout.on('data', (d) => { rest += d; const parts = rest.split('\n'); rest = parts.pop()!; for (const l of parts) { appendFileSync(o.log, `${l}\n`); try { const m = JSON.parse(l); if (m.type === 'result') result = m } catch { /* a line that is none */ } } }); c.stderr.on('data', (d) => { err += d })
  const code = await new Promise<number | null>((done) => { c.on('error', (e) => { err += e.message; done(null) }); c.on('close', done) }); clearTimeout(stop)
  return { code, ms: Date.now() - began, session: result['session_id'], cost: result['total_cost_usd'] ?? null, turns: result['num_turns'] ?? null, usage: result['usage'] ?? null, models: Object.keys(result['modelUsage'] ?? {}), text: result['result'] ?? null, denied: result['permission_denials'] ?? [], ...(result['is_error'] || code ? { error: String(result['result'] ?? err).slice(0, 500) } : {}) }
}
const DONT_MIND = '你看着办就好。'
/** What the person answers to what was written down as a question, by the rules of the task. */
export const answers = (asked: string, rules: Task['person']): { q: string; a: string; known: boolean }[] => asked.split('\n').map((l) => l.replace(/^[\s\-*\d.、]+/, '').trim()).filter((l) => l && !l.startsWith('#')).map((q) => { const r = rules.find((x) => new RegExp(x.match, 'iu').test(q)); return { q, a: r?.say ?? DONT_MIND, known: !!r } })

/** A place of its own for each run in group C, so that nothing one agent leaves behind reaches another. */
export async function organization(folder: string, assets: Asset[], code = ROOT): Promise<{ p: Place; url: string; token: (who: string, client?: string) => Promise<string> }> {
  const p = await place(folder, { code, seed: async (sql) => { await fill(sql, methodsOf(assets)); await person(sql, 'mara', 'A') }, env: { ORG_LEARNING: 'on' } })
  return { p, url: `${p.origin}/mcp`, token: async (who, client = 'Claude Code') => (await p.at.authorize({ user: who, clientName: client, singleOrg: ORG.A.id, autoLookup: true })).accessToken }
}
export const connection = (file: string, url?: string, token?: string): string => { writeFileSync(file, JSON.stringify({ mcpServers: url ? { a2a: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } : {} })); return file }
export function lay(dir: string, t: Task, group: Group, assets: Asset[]): void {
  const put = (path: string, text: string) => { const to = resolve(dir, path); if (!to.startsWith(`${resolve(dir)}/`)) throw new Error(`${path} leaves the folder`); mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, text) }
  for (const f of t.files) put(f.path, f.content); put('CLAUDE.md', HOUSE + (group === 'B' ? SHARED : ''))
  if (group === 'B') for (const a of assets) put(...asFile(a, assets))
}

async function one(run: string, t: Task, group: Group, assets: Asset[], out: string, model: string, code: string): Promise<Obj> {
  // Outside of this checkout and with a name that says nothing.
  const root = mkdtempSync(join(tmpdir(), 'work-')), cwd = join(root, 'project'), keep = join(out, 'runs', run), back = mkdtempSync(join(tmpdir(), 'service-')); for (const d of [cwd, join(root, 'home'), keep]) mkdirSync(d, { recursive: true })
  let org: Awaited<ReturnType<typeof organization>> | undefined
  try {
    lay(cwd, t, group, assets); if (group === 'C') org = await organization(back, assets, code)
    const mcp = connection(join(root, 'mcp.json'), org?.url, await org?.token('mara')), base = { cwd, home: join(root, 'home'), model, mcp, log: join(keep, 'transcript.jsonl') }, turns = [await turn({ ...base, prompt: t.prompt })], asks: Obj[] = []
    const ask = join(cwd, 'ask.md')
    if (existsSync(ask) && turns[0]!['session'] && !turns[0]!['error']) {
      asks.push(...answers(readFileSync(ask, 'utf8'), t.person)); writeFileSync(join(keep, 'ask.md'), readFileSync(ask)); rmSync(ask)
      if (asks.length) turns.push(await turn({ ...base, session: turns[0]!['session'], prompt: `${asks.map((x) => `关于“${x['q']}”：${x['a']}`).join('\n')}\n\n请按这些答复把交付文件定稿。` }))
    }
    const deliverable = join(cwd, t.deliverable); if (existsSync(deliverable)) { mkdirSync(join(keep, 'delivered', dirname(t.deliverable)), { recursive: true }); writeFileSync(join(keep, 'delivered', t.deliverable), readFileSync(deliverable)) }
    const left = org ? { questions: (await org.p.sql(`SELECT count(*)::int AS n FROM questions`).catch(() => [{ n: null }]))[0].n, uses: (await org.p.sql(`SELECT ref_id||'@'||ref_rev AS ref FROM uses`).catch(() => [])).map((r: Obj) => r['ref']) } : null
    return { run, task: t.id, group, turns, asks, delivered: existsSync(deliverable), left }
  } finally { await org?.p.close(); for (const d of [root, back]) rmSync(d, { recursive: true, force: true }) }
}

if (import.meta.filename === process.argv[1]) {
  const { values: v } = parseArgs({ options: { set: { type: 'string' }, out: { type: 'string' }, groups: { type: 'string', default: 'A,B,C' }, tasks: { type: 'string' }, model: { type: 'string', default: 'sonnet' }, seed: { type: 'string', default: '1' }, parallel: { type: 'string', default: '3' }, 'limit-usd': { type: 'string', default: '5' }, code: { type: 'string', default: ROOT } } })
  if (!v.set || !v.out) { console.error('Give --set and --out'); process.exit(2) }
  const out = resolve(v.out), assets: Asset[] = lines(join(v.set, 'assets.jsonl')), wanted = v.tasks?.split(','), tasks: Task[] = lines(join(v.set, 'tasks.jsonl')).filter((t) => !wanted || wanted.includes(t.id)); if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} is not empty`)
  mkdirSync(join(out, 'runs'), { recursive: true }); const sum = (f: string) => createHash('sha256').update(readFileSync(join(v.set!, f))).digest('hex')
  const order = shuffled(tasks.flatMap((t) => v.groups.split(',').map((g) => ({ t, g: g as Group }))), v.seed).map((x, i) => ({ ...x, run: `r${String(i + 1).padStart(3, '0')}` })), started = new Date().toISOString(); let spent = 0, stopped = false
  const results: Obj[] = [], queue = [...order]
  await Promise.all(Array.from({ length: Number(v.parallel) }, async () => { for (let x = queue.shift(); x; x = queue.shift()) { if (spent >= Number(v['limit-usd'])) { stopped = true; return }
    const r = await one(x.run, x.t, x.g, assets, out, v.model, resolve(v.code)).catch((e) => ({ run: x!.run, task: x!.t.id, group: x!.g, broken: String(e.message).slice(0, 500) }) as Obj); spent += (r['turns'] ?? []).reduce((n: number, y: Obj) => n + (y['cost'] ?? 0), 0); results.push(r); appendFileSync(join(out, 'results.jsonl'), `${JSON.stringify(r)}\n`); console.log(r['run'], r['broken'] ?? `${r['delivered'] ? 'delivered' : 'nothing delivered'}, ${r['turns'].length} turn(s)`, `$${spent.toFixed(2)}`) } }))
  writeFileSync(join(out, 'about.json'), JSON.stringify({ started, ended: new Date().toISOString(), model: v.model, seed: v.seed, set: { assets: sum('assets.jsonl'), tasks: sum('tasks.jsonl') }, planned: order.length, ran: results.length, stopped_by_limit: stopped, usage_as_dollars: spent }, null, 2))
}
