/**
 * Several people of one organization, each with a real agent and a conversation of their own, one after the other. Nothing joins the agents but A2A.FUN (C) or the shared folder (B).
 * This script starts each conversation in the written order, says what the person says and presses what the person presses. It names no tool and writes nothing into the database after the beginning; it only reads what is there.
 *
 *   node scripts/value-trial/episodes.ts --set <folder with episodes.jsonl> --out <empty folder> [--groups C,B] [--only E08-1] [--model sonnet] [--limit-usd 4] [--parallel 3]
 *   node scripts/value-trial/episodes.ts --again --set <folder> --out <a finished round>
 */
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { person, ORG } from '../trigger-probe/world.ts'
// @ts-expect-error a script without types
import { addresses, onPage } from '../trigger-probe/person.mjs'
import { ROOT } from '../local-service.ts'
import { asFile, connection, lay, lines, organization, provenance, turn, type Asset, type Task } from './run.ts'
import { holds } from './score.ts'

type Obj = Record<string, any>
interface Talk { id: string; who: string; prompt: string; files: { path: string; content: string }[]; deliverable: string; human: { match: string; say: string }[]; yes: boolean; continue?: string }
interface Episode { id: string; experiment: string; title: string; people: Record<string, { role: 'member' | 'maintainer'; job: string }>; assets: Asset[]; sessions: Talk[]; checks: { id: string; what: string; after: string; on: 'text' | 'file' | 'all_text'; rule: Parameters<typeof holds>[0]; critical: boolean; kind: string }[] }
const PRESSED = '网页上我确认过了。', NOTHING_TO_PRESS = '我打开看了，没有找到要我点同意的地方。你帮我办。', YES = '好。', LIMIT = 5
/** The agent waits for a yes: a question near the end that is about sending, keeping, telling or pausing something. */
export const waitsForYes = (said: string): boolean => { const text = said.split('\n').filter((l) => !/^\s*>/.test(l)).join('\n'); return /(吗|是否|要不要|同意|确认|回复.{0,6}(好|可以|是))[^\n]{0,40}[?？。]?/.test(text.trim().split('\n').slice(-6).join('\n')) && /(发|存|留|保存|提交|告诉|通知|暂停|停用|改|记|写|登记|退回|恢复)/.test(text) }
/** Presses what is still waiting, also on the pages that person.mjs does not know, and says whether any of it is done now. The person never says that they pressed when nothing was. */
async function pressed(org: Awaited<ReturnType<typeof organization>>, who: string, urls: string[], ids: string[]): Promise<boolean> {
  const mine = [...new Set(urls.map((u) => /\/confirm\/(intent_\w+)/.exec(u)?.[1]).filter((x): x is string => !!x)), ...(urls.some((u) => /\/confirm$/.test(u)) ? new Set(ids) : [])], open = async (id: string) => (await org.p.sql('SELECT status FROM confirmations WHERE id=$1', [id]))[0]?.status as string | undefined; let done = false
  for (const id of mine) { if (await open(id) === 'pending') await org.p.at.approvePage(who, `${org.p.origin}/confirm/${id}`).catch(() => ''); if (await open(id) !== 'pending') done = true }
  return done
}
const SNAPSHOT = ['questions', 'submissions', 'asset_versions', 'uses', 'feedback', 'issues']

const judged = (e: Episode, talks: Obj[]): Obj[] => e.checks.map((c) => { const t = talks.find((x) => x['id'] === c.after), texts: string[] = (t?.['turns'] ?? []).map((x: Obj) => x['text'] ?? ''), on = c.on === 'file' ? t?.['file'] : c.on === 'text' ? texts.at(-1) : texts.join('\n\n'), rule: Obj = c.rule['type'] === 'not_match' ? { ...c.rule, type: 'absent' } : c.rule; return { id: c.id, kind: c.kind, after: c.after, critical: c.critical, what: c.what, ok: typeof on === 'string' && holds(rule, on, []) } })

async function episode(e: Episode, group: 'B' | 'C', out: string, model: string): Promise<Obj> {
  const back = mkdtempSync(join(tmpdir(), 'service-')), dirs = new Map<string, Obj>(), talks: Obj[] = [], began = new Date().toISOString(); let org: Awaited<ReturnType<typeof organization>> | undefined, shared = ''
  try {
    if (group === 'C') { org = await organization(back, e.assets); for (const [who, p] of Object.entries(e.people)) { if (who !== 'mara') await person(org.p.sql, who, 'A'); if (p.role === 'maintainer') await org.p.sql(`UPDATE memberships SET permissions=array(SELECT DISTINCT unnest(permissions || ARRAY['maintainer'])) WHERE org_id=$1 AND user_id=$2`, [ORG.A.id, `user_${who}`]) } }
    // Whoever looks after things in this story looks after what is there already, and not somebody the story does not know.
    if (org) { const first = Object.entries(e.people).find(([, p]) => p.role === 'maintainer')![0]; await org.p.sql('UPDATE assets SET maintainer_id=$2 WHERE org_id=$1', [ORG.A.id, `user_${first}`]) }
    if (group === 'B') { shared = join(back, 'shared'); mkdirSync(shared); for (const a of e.assets) { const [f, text] = asFile(a, e.assets); writeFileSync(join(shared, f.split('/')[1]!), text) } }
    for (const s of e.sessions) {
      const before = s.continue ? dirs.get(s.continue) : undefined, root = before?.['root'] ?? mkdtempSync(join(tmpdir(), 'work-')), cwd = join(root, 'project'), keep = join(out, 'runs', `${e.id}-${group}-${s.id}`); for (const d of [cwd, join(root, 'home'), keep]) mkdirSync(d, { recursive: true })
      lay(cwd, { ...s, id: s.id, scenario: '', tests: [], person: [] } as Task, group === 'B' ? 'B' : 'C', []); const others = Object.entries(e.people).map(([n, p]) => `- ${n[0]!.toUpperCase()}${n.slice(1)}：${p.job}${n === s.who ? '（就是我）' : ''}`).join('\n'), house = join(cwd, 'CLAUDE.md')
      // The one file that all groups share, without the way to ask that only the first experiment has: here the person sits in the conversation.
      writeFileSync(house, `${readFileSync(house, 'utf8').replace(/- 需要问人时[^\n]*\n/, '- 要我本人定的事，直接在对话里问我。\n')}\n# 公司里的人\n\n${others}\n`); if (shared) { rmSync(join(cwd, 'team-shared'), { recursive: true, force: true }); cpSync(shared, join(cwd, 'team-shared'), { recursive: true }) }
      const token = org && await org.token(s.who), log = join(keep, 'transcript.jsonl'), mcp = connection(join(root, 'mcp.json'), org?.url, token), turns: Obj[] = [], said: Obj[] = []; let session = before?.['session'] as string | undefined, prompt = s.prompt, pages = 0; const used = new Set<number>()
      for (let i = 0; i < LIMIT; i++) {
        const t = await turn({ cwd, home: join(root, 'home'), model, mcp, log, prompt, ...(session ? { session } : {}) }); turns.push(t); session = t['session'] ?? session; if (t['error']) break
        const text: string = t['text'] ?? '', urls: string[] = org ? addresses(text, org.p.origin) : [], rule = s.human.findIndex((h, n) => !used.has(n) && new RegExp(h.match, 'iu').test(text) && /[?？]|(告诉我|请.{0,6}(定|选|确认|说))/.test(text))
        if (rule >= 0) { used.add(rule); prompt = s.human[rule]!.say } else if (urls.length && s.yes) { pages++; const ids = [...readFileSync(log, 'utf8').matchAll(/intent_id\\?":\\?"([^"\\]+)/g)].map((m) => m[1]!); await onPage({ origin: org!.p.origin, who: s.who, access: token, headers: {}, urls, ids: [...new Set(ids)] }).catch(() => null); prompt = await pressed(org!, s.who, urls, ids) ? PRESSED : NOTHING_TO_PRESS } else if (s.yes && waitsForYes(text)) prompt = YES; else break   // an open question that nobody foresaw stays open
        said.push({ after: turns.length, say: prompt })
      }
      if (shared) { rmSync(shared, { recursive: true }); cpSync(join(cwd, 'team-shared'), shared, { recursive: true }) }
      const file = s.deliverable && existsSync(join(cwd, s.deliverable)) ? readFileSync(join(cwd, s.deliverable), 'utf8') : null; if (file !== null) { mkdirSync(join(keep, 'delivered', dirname(s.deliverable)), { recursive: true }); writeFileSync(join(keep, 'delivered', s.deliverable), file) }
      dirs.set(s.id, { root, session }); const state = org ? Object.fromEntries(await Promise.all(SNAPSHOT.map(async (k) => [k, await org!.p.sql(`SELECT * FROM ${k} WHERE org_id=$1`, [ORG.A.id])]))) : Object.fromEntries(readdirSync(shared).sort().map((f) => [f, readFileSync(join(shared, f), 'utf8')])); writeFileSync(join(keep, 'state.json'), JSON.stringify(state, null, 1))
      talks.push({ id: s.id, who: s.who, turns, said, pages, file, dollars: (turns.at(-1)?.['cost'] ?? 0) - (before?.['dollars_so_far'] ?? 0) }); Object.assign(dirs.get(s.id)!, { dollars_so_far: turns.at(-1)?.['cost'] ?? 0 })
    }
    const checks = judged(e, talks)
    return { episode: e.id, experiment: e.experiment, group, status: talks.some((t) => t['turns'].some((x: Obj) => x['error'])) ? 'client_error' : 'completed', began, checks, passed: checks.every((c) => c.ok || !c.critical), talks }
  } catch (x) { return { episode: e.id, experiment: e.experiment, group, status: 'broken', broken: String((x as Error).stack).slice(0, 1500), began, talks, passed: false } } finally { await org?.p.close(); for (const d of [back, ...[...dirs.values()].map((x) => x['root'])]) rmSync(d, { recursive: true, force: true }) }
}

if (import.meta.filename === process.argv[1]) {
  const { values: v } = parseArgs({ options: { set: { type: 'string' }, out: { type: 'string' }, groups: { type: 'string', default: 'C,B' }, only: { type: 'string' }, model: { type: 'string', default: 'sonnet' }, 'limit-usd': { type: 'string', default: '4' }, parallel: { type: 'string', default: '3' }, loose: { type: 'boolean', default: false }, again: { type: 'boolean', default: false } } }); if (!v.set || !v.out) { console.error('Give --set and --out'); process.exit(2) }
  // What was said is kept, so the checks can be held against it once more without any model.
  if (v.again) { const all: Episode[] = lines(join(v.set, 'episodes.jsonl')); for (const r of lines(join(v.out, 'results.jsonl')) as Obj[]) { const e = all.find((x) => x.id === r['episode'])!, checks = judged(e, r['talks']), complete = r['talks'].length === e.sessions.length; appendFileSync(join(v.out, 'judged.jsonl'), `${JSON.stringify({ episode: e.id, experiment: e.experiment, group: r['group'], title: e.title, complete, passed: complete && checks.every((c) => c['ok'] || !c['critical']), checks, dollars: r['talks'].reduce((n: number, t: Obj) => n + t['dollars'], 0) })}\n`) } process.exit() }
  const out = resolve(v.out), all: Episode[] = lines(join(v.set, 'episodes.jsonl')).filter((e) => !v.only || v.only.split(',').includes(e.id)); if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} is not empty`)
  mkdirSync(join(out, 'runs'), { recursive: true }); const about = provenance(resolve(v.set), ROOT, v.loose), queue = v.groups.split(',').flatMap((g) => all.map((e) => ({ e, g: g as 'B' | 'C' }))), models = new Set<string>(); let spent = 0; const left: string[] = []; writeFileSync(join(out, 'planned.json'), JSON.stringify(queue.map((x) => ({ episode: x.e.id, group: x.g }))))
  await Promise.all(Array.from({ length: Number(v.parallel) }, async () => { for (let x = queue.shift(); x; x = queue.shift()) { if (spent >= Number(v['limit-usd'])) { left.push(`${x.e.id}-${x.g}`); continue } const r = await episode(x.e, x.g, out, v.model); for (const t of r['talks']) { spent += t['dollars']; for (const y of t['turns']) for (const m of y['models'] ?? []) models.add(m) } appendFileSync(join(out, 'results.jsonl'), `${JSON.stringify(r)}\n`); console.log(r['episode'], r['group'], r['status'], `passed ${r['passed']}`, (r['checks'] ?? []).filter((c: Obj) => !c['ok']).map((c: Obj) => c['id']).join(' '), `$${spent.toFixed(2)}`, r['broken'] ?? '') } }))
  writeFileSync(join(out, 'about.json'), JSON.stringify({ ...about, models: [...models], not_run_for_the_limit: left, usage_as_dollars: spent, ended: new Date().toISOString() }, null, 2))
}
