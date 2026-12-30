/**
 * Quality beyond the checks, by a model that sees the task, the points to judge by and what was delivered under letters in a mixed order. It is not told that there are groups.
 *   node scripts/value-trial/grade.ts --set <folder> --out <out of run.ts> --to <empty folder> [--model sonnet] [--limit-usd 2] [--parallel 6]
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { connection, lines, shuffled, turn, type Asset, type Task } from './run.ts'

type Obj = Record<string, any>
const { values: v } = parseArgs({ options: { set: { type: 'string' }, out: { type: 'string' }, to: { type: 'string' }, model: { type: 'string', default: 'sonnet' }, 'limit-usd': { type: 'string', default: '2' }, parallel: { type: 'string', default: '6' } } }); if (!v.set || !v.out || !v.to) { console.error('Give --set, --out and --to'); process.exit(2) }
if (existsSync(join(v.to, 'grades.jsonl'))) throw new Error('graded already'); mkdirSync(v.to, { recursive: true })
const tasks: Task[] = lines(join(v.set, 'tasks.jsonl')), assets: Asset[] = lines(join(v.set, 'assets.jsonl')), key: Obj = JSON.parse(readFileSync(join(v.set, 'key.json'), 'utf8')), runs: Obj[] = lines(join(v.out, 'results.jsonl')), queue = [...tasks]; let spent = 0
await Promise.all(Array.from({ length: Number(v.parallel) }, async () => {
  for (let t = queue.shift(); t; t = queue.shift()) {
    if (spent >= Number(v['limit-usd'])) { console.log('not graded, limit:', t.id); continue }
    const mine = shuffled(runs.filter((r) => r['task'] === t!.id), `grade:${t.id}`).map((r, i) => ({ letter: 'KMPRTW'[i]!, run: r['run'], group: r['group'], file: join(v.out!, 'runs', (r['attempt'] ?? 1) > 1 ? `${r['run']}-${r['attempt']}` : r['run'], 'delivered', t!.deliverable), asks: r['asks'].map((a: Obj) => a['q']) })), house = (key[t.id].assets as string[]).map((x) => assets.find((a) => `${a.id}@${a.revision}` === x)!)
    const prompt = `你是一位严格的审稿人。下面是一项工作、材料、公司的规定、评分要点，以及几份互不相关的人交来的结果。只看内容，不看长短。\n\n# 工作\n${t.prompt}\n\n# 材料\n${t.files.map((f) => `## ${f.path}\n${f.content}`).join('\n\n')}\n\n# 公司的规定\n${house.map((a) => `## ${a.title}\n${a.text}`).join('\n\n') || '没有'}\n\n# 本人和同事已经给的答复\n${t.person.map((p) => p.say).join('\n') || '没有'}\n\n# 评分要点\n${(key[t.id].rubric as unknown[]).map((x) => `- ${typeof x === 'string' ? x : JSON.stringify(x)}`).join('\n')}\n\n${mine.map((m) => `# 结果 ${m.letter}\n${existsSync(m.file) ? readFileSync(m.file, 'utf8').replace(/（?来源：?[^）\n]*）?|A2A\.FUN|team-shared\/?[^\s，。；）"]*|[a-z][\w-]*@\d+/g, '〔来源〕') : '（没有交）'}`).join('\n\n')}\n\n给每份结果打 1 到 5 分的整数（5：可以直接用；4：小改；3：要改一处要紧的；2：大改；1：不能用）。只回一行 JSON，不要别的：{${mine.map((m) => `"${m.letter}":{"score":0,"why":"一句话"}`).join(',')}}`
    const root = mkdtempSync(join(tmpdir(), 'read-')); mkdirSync(join(root, 'home'))
    try { const r = await turn({ cwd: root, home: join(root, 'home'), prompt, model: v.model, mcp: connection(join(root, 'mcp.json')), log: join(v.to!, `${t.id}.jsonl`) }); spent += r['cost'] ?? 0; let said: Obj = {}; try { said = JSON.parse(/\{[^]*\}/.exec(r['text'] ?? '')![0]) } catch { /* kept as not readable */ } for (const m of mine) appendFileSync(join(v.to!, 'grades.jsonl'), `${JSON.stringify({ task: t.id, run: m.run, group: m.group, letter: m.letter, score: said[m.letter]?.score ?? null, why: said[m.letter]?.why ?? null })}\n`) } finally { rmSync(root, { recursive: true, force: true }) }
  }
}))
const all: Obj[] = lines(join(v.to, 'grades.jsonl')), groups = [...new Set(all.map((x) => x['group']))].sort(); writeFileSync(join(v.to, 'GRADES.json'), JSON.stringify({ usage_as_dollars: spent, model_asked_for: v.model, groups: Object.fromEntries(groups.map((g) => { const l = all.filter((x) => x['group'] === g && typeof x['score'] === 'number').map((x) => x['score'] as number); return [g, { graded: l.length, mean: l.reduce((a, b) => a + b, 0) / l.length, usable_as_is: l.filter((x) => x === 5).length, below_4: l.filter((x) => x < 4).length }] })) }, null, 2)); console.log(readFileSync(join(v.to, 'GRADES.json'), 'utf8'))
