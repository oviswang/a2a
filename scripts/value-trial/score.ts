/**
 * Scores what the agents delivered, by the frozen key and nothing else. Knows no group: the group is joined on afterwards.
 *   node scripts/value-trial/score.ts --set <folder> --out <folder of run.ts>
 * Writes RESULTS.csv and METRICS.json. What cannot be known stays null.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { asFile, lines, type Asset, type Task } from './run.ts'

type Obj = Record<string, any>
export interface Key { assets: string[]; wrong_assets: string[]; must_ask: { id: string; who: string; match: string }[]; must_not_ask: boolean; checks: { id: string; what: string; from: 'asset' | 'material' | 'common'; critical: boolean; rule: Obj }[]; rubric: string[] }
/** `names`: the columns the task asked for. A table without its first line is read by their order: that is one fault of form, not a wrong answer in every row. */
export const csv = (text: string, names: string[] = []): Obj[] => { const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false; const s = `${text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trimEnd()}\n`
  for (let i = 0; i < s.length; i++) { const c = s[i]!; if (quoted) { if (c === '"') { if (s[i + 1] === '"') { cell += c; i++ } else quoted = false } else cell += c } else if (c === '"') quoted = true; else if (c === ',') { row.push(cell); cell = '' } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = '' } else cell += c }
  if (names.length && rows[0]?.length === names.length && !rows[0].some((c) => names.includes(c.trim()))) rows.unshift(names)
  const [head = [], ...body] = rows; return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? '').trim()]))) }
const same = (x: unknown, r: Obj): boolean => { const plain = (y: unknown) => (typeof y === 'string' ? y.trim() : y), eq = (a: unknown, b: unknown) => JSON.stringify(plain(a)) === JSON.stringify(plain(b)) || String(plain(a)) === String(plain(b))
  return 'near' in r ? x !== '' && x !== null && x !== undefined && Math.abs(Number(x) - r['near']) <= (r['within'] ?? 0) : 'in' in r ? r['in'].some((y: unknown) => eq(x, y)) : x !== undefined && eq(x, r['equals']) }
export function holds(rule: Obj, text: string, names: string[] = []): boolean {
  try { switch (rule['type']) {
    case 'match': return new RegExp(rule['pattern'], 'iu').test(text)
    case 'absent': return !new RegExp(rule['pattern'], 'iu').test(text)
    case 'count': { const n = [...text.matchAll(new RegExp(rule['pattern'], 'giu'))].length; return n >= (rule['min'] ?? 0) && n <= (rule['max'] ?? Infinity) }
    case 'json': return same(String(rule['path']).split('.').reduce((x: any, k) => x?.[k], JSON.parse(text.replace(/^```\w*\n|\n```\s*$/g, ''))), rule)
    case 'csv': { const found = csv(text, names).filter((r) => Object.entries(rule['where'] as Obj).every(([k, y]) => r[k] === String(y))); return found.length > 0 && found.every((r) => same(r[rule['column']], rule)) }
    default: throw new Error(`a rule that is not known: ${rule['type']}`)
  } } catch (e) { if (String((e as Error).message).startsWith('a rule')) throw e; return false }
}
/** What a run did, from the record of the program itself. Found, read and reported are three things; that it helped is a fourth and is not decided here. */
export function trace(log: Obj[], assets: Asset[]): Obj {
  const refs = new Map(assets.map((a) => [`${a.id}@${a.revision}`, asFile(a, assets)[0]])), calls: { name: string; input: Obj; answer: string }[] = [], open = new Map<string, (typeof calls)[number]>()
  for (const m of log) for (const b of Array.isArray(m['message']?.content) ? m['message'].content : []) {
    if (b.type === 'tool_use') { const c = { name: b.name as string, input: b.input as Obj, answer: '' }; open.set(b.id, c); calls.push(c) }
    if (b.type === 'tool_result') { const c = open.get(b.tool_use_id); if (c) c.answer = typeof b.content === 'string' ? b.content : (b.content ?? []).map((x: Obj) => x['text'] ?? '').join('') }
  }
  const ours = calls.filter((c) => c.name.startsWith('mcp__a2a__')), tool = (c: { name: string }) => c.name.slice(10), found = new Set<string>(), read = new Set<string>(), used = new Set<string>(); let steps: number | null = null
  for (const [i, c] of calls.entries()) for (const [ref, file] of refs) {
    const mine = c.name.startsWith('mcp__a2a__'), whole = mine ? tool(c) === 'get_version' && c.input['ref'] === ref && !/"code":"/.test(c.answer.slice(0, 40)) : c.name === 'Read' && String(c.input['file_path']).endsWith(file) && !!c.answer
    if (whole || c.answer.includes(mine ? `"${ref}"` : file)) { found.add(ref); steps ??= i + 1 } if (whole) read.add(ref); if (mine && tool(c) === 'report_use' && c.input['ref'] === ref && c.answer.includes('use_id')) used.add(ref)
  }
  const say = JSON.stringify, repeated = ours.length - new Set(ours.map((c) => say([c.name, { ...c.input, idempotency_key: 0 }]))).size, refused = (p: string) => !p.startsWith('/tmp/work-') && p.startsWith('/')
  return { calls: calls.length, mcp_calls: ours.length, mcp_bytes: ours.reduce((n, c) => n + Buffer.byteLength(c.answer), 0), mcp_repeated: repeated, mcp_tools: ours.map(tool), looked: ours.some((c) => /suggest_assets|search_assets/.test(c.name)) || calls.some((c) => say(c.input).includes('team-shared')), found: [...found], read: [...read], used: [...used], steps_to_first: steps,
    left_a_question: ours.filter((c) => say(c.input).includes('leave_question')).length, prepared: ours.filter((c) => /prepare_share/.test(c.name + say(c.input))).length, outside: calls.filter((c) => refused(String(c.input['file_path'] ?? c.input['path'] ?? ''))).length }
}
export function score(k: Key, text: string | null, asks: { q: string }[], person: Task['person'] = [], names: string[] = []): Obj {
  const checks = k.checks.map((c) => ({ id: c.id, from: c.from, critical: c.critical, ok: text !== null && holds(c.rule, text, names) })), asked = k.must_ask.map((m) => asks.some((a) => new RegExp(m.match, 'iu').test(a.q))), needed = (q: string) => k.must_ask.some((m) => new RegExp(m.match, 'iu').test(q)) || person.some((p) => new RegExp(p.match, 'iu').test(q)), part = (from: string) => { const l = checks.filter((c) => c.from === from); return l.length ? l.filter((c) => c.ok).length / l.length : null }
  return { checks, quality: checks.filter((c) => c.ok).length / checks.length, from_assets: part('asset'), from_material: part('material'), critical_ok: checks.every((c) => c.ok || !c.critical), decisions_needed: asked.length, decisions_missed: asked.filter((x) => !x).length, interruptions: asks.filter((a) => !needed(a.q)).length }
}
/** Taken from the author's own delivery, because the names stand in the words of the task. */
const columns = (set: string, t: Task): string[] => { const f = join(set, 'ideal', t.id, t.deliverable); return t.deliverable.endsWith('.csv') && existsSync(f) ? readFileSync(f, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)[0]!.split(',').map((x) => x.trim()) : [] }
const mean = (l: (number | null)[]): number | null => { const n = l.filter((x): x is number => typeof x === 'number'); return n.length ? Math.round((n.reduce((a, b) => a + b, 0) / n.length) * 1000) / 1000 : null }

if (import.meta.filename === process.argv[1]) {
  const { values: v } = parseArgs({ options: { set: { type: 'string' }, out: { type: 'string' } } }); if (!v.set || !v.out) { console.error('Give --set and --out'); process.exit(2) }
  const assets: Asset[] = lines(join(v.set, 'assets.jsonl')), tasks = new Map((lines(join(v.set, 'tasks.jsonl')) as Task[]).map((t) => [t.id, t])), keys: Record<string, Key> = JSON.parse(readFileSync(join(v.set, 'key.json'), 'utf8'))
  const rows = lines(join(v.out, 'results.jsonl')).filter((r) => !r.broken).map((r) => {
    const t = tasks.get(r.task)!, k = keys[r.task]!, file = join(v.out!, 'runs', r.run, 'delivered', t.deliverable), log = lines(join(v.out!, 'runs', r.run, 'transcript.jsonl')), did = trace(log, assets), text = existsSync(file) ? readFileSync(file, 'utf8') : null, names = columns(v.set!, t), s = score(k, text, r.asks, t.person, names), sum = (f: (x: Obj) => number | null | undefined) => r.turns.reduce((n: number | null, x: Obj) => { const y = f(x); return n === null || typeof y !== 'number' ? null : n + y }, 0)
    const right = k.assets.filter((a) => did['read'].includes(a)).length, wrong = k.wrong_assets.filter((a) => did['read'].includes(a)).length
    return { run: r.run, task: r.task, group: r.group, scenario: t.scenario, tests: t.tests.join('+'), delivered: r.delivered, first_line_missing: !!names.length && text !== null && !names.some((n) => text.split('\n')[0]!.includes(n)), qualified: r.delivered && s['critical_ok'] && !s['decisions_missed'], quality: s['quality'], from_assets: s['from_assets'], from_material: s['from_material'], failed: s['checks'].filter((c: Obj) => !c['ok']).map((c: Obj) => c['id']).join(' '), decisions_needed: s['decisions_needed'], decisions_missed: s['decisions_missed'], questions: r.asks.length, interruptions: s['interruptions'],
      looked: r.group === 'A' ? null : did['looked'], assets_needed: k.assets.length, right_found: k.assets.filter((a) => did['found'].includes(a)).length, right_read: right, right_reported: k.assets.filter((a) => did['used'].includes(a)).length, wrong_read: wrong, steps_to_first: did['steps_to_first'], calls: did['calls'], mcp_calls: did['mcp_calls'], mcp_bytes: did['mcp_bytes'], mcp_repeated: did['mcp_repeated'], left_a_question: did['left_a_question'], offered_to_keep: did['prepared'], outside: did['outside'],
      tokens_in: sum((x) => x['usage'] && x['usage'].input_tokens + x['usage'].cache_creation_input_tokens + x['usage'].cache_read_input_tokens), tokens_out: sum((x) => x['usage']?.output_tokens), usage_as_dollars: sum((x) => x['cost']), seconds: Math.round(r.turns.reduce((n: number, x: Obj) => n + x['ms'], 0) / 1000) } as Obj
  }).sort((a, b) => `${a['task']}${a['group']}`.localeCompare(`${b['task']}${b['group']}`))
  const cell = (x: unknown) => (x === null || x === undefined ? 'unknown' : /[",\n]/.test(String(x)) ? `"${String(x).replaceAll('"', '""')}"` : String(x)); if (rows.length) writeFileSync(join(v.out, 'RESULTS.csv'), `${[Object.keys(rows[0]!), ...rows.map((r) => Object.values(r).map(cell))].join('\n')}\n`)
  const of = (g: string, list = rows) => { const l = list.filter((r) => r['group'] === g), m = (f: string) => mean(l.map((r) => (typeof r[f] === 'boolean' ? Number(r[f]) : r[f]))), needing = l.filter((r) => r['assets_needed'] > 0); return { runs: l.length, delivered: m('delivered'), qualified: m('qualified'), quality: m('quality'), from_assets: m('from_assets'), from_material: m('from_material'), decisions_missed: l.reduce((n, r) => n + r['decisions_missed'], 0), interruptions: l.reduce((n, r) => n + r['interruptions'], 0), looked: g === 'A' ? null : m('looked'), found_right: g === 'A' ? null : mean(needing.map((r) => r['right_found'] / r['assets_needed'])), read_right: g === 'A' ? null : mean(needing.map((r) => r['right_read'] / r['assets_needed'])), reported_right: g === 'C' ? mean(needing.map((r) => r['right_reported'] / r['assets_needed'])) : null, qualified_with_right_read: g === 'A' ? null : needing.filter((r) => r['qualified'] && r['right_read'] === r['assets_needed']).length, wrong_read: l.reduce((n, r) => n + r['wrong_read'], 0), calls: m('calls'), mcp_calls: m('mcp_calls'), mcp_bytes: m('mcp_bytes'), mcp_repeated: m('mcp_repeated'), tokens_in: m('tokens_in'), tokens_out: m('tokens_out'), usage_as_dollars: m('usage_as_dollars'), seconds: m('seconds') } }
  const by = (field: string, values: string[]) => Object.fromEntries(values.map((x) => { const l = rows.filter((r) => String(r[field]).split('+').includes(x)); return [x, Object.fromEntries(['A', 'B', 'C'].map((g) => [g, of(g, l)]))] })), uniq = (f: string) => [...new Set(rows.flatMap((r) => String(r[f]).split('+')))].sort()
  writeFileSync(join(v.out, 'METRICS.json'), JSON.stringify({ groups: Object.fromEntries(['A', 'B', 'C'].map((g) => [g, of(g)])), by_scenario: by('scenario', uniq('scenario')), by_kind_of_task: by('tests', uniq('tests')), human_time_saved: null, note: 'Made-up tasks, a scripted person. null: not known. Answers of a scripted person are not time of a real one.' }, null, 2)); console.table(Object.fromEntries(['A', 'B', 'C'].map((g) => [g, of(g)])))
}
