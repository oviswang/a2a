/**
 * Work that is handed on: one person learns something, leaves, a second finds the exception, a third starts anew. Each step is a new person with a new conversation of the real agent.
 * A: nothing is handed on. B: the shared folder is, and the agents write into it. C: the organization in A2A.FUN is, by the ordinary way: the person says yes, a maintainer takes a change on and a third person checks it.
 * "frozen" does the third step with what was there after the first. What the person says about the work was written down beforehand.
 *
 * Score with score.ts --set <out>/set --out <out>.
 *
 *   node scripts/value-trial/chains.ts --set <folder> --out <empty folder> [--groups A,B,C] [--chains G1] [--model sonnet] [--limit-usd 5] [--parallel 3]
 */
import { randomBytes } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { session } from '#service/testing.ts'
import { person, ORG } from '../trigger-probe/world.ts'
// @ts-expect-error a script without types
import { addresses, onPage } from '../trigger-probe/person.mjs'
import { ROOT } from '../local-service.ts'
import type { Asked } from './asks.ts'
import { asFile, connection, converse, lay, lines, organization, provenance, turn, type Asset, type Group, type Task } from './run.ts'

type Obj = Record<string, any>
type Step = Task & { feedback?: string }
interface Chain { id: string; scenario: string; steps: Step[] }
const PEOPLE = ['mara', 'nils', 'olga'], ASKED = '这条以后同事也会遇到，请替大家留下来。', YES = '好，就这样留下。'
/** An agent that proposes to keep something: a question, or a request to say yes, near a word for keeping it for others. */
export const offers = (text: string): boolean => text.split(/\n+/).some((l) => /(留给|留在|留下|保存|存进|沉淀|分享|共享|记进|记到|写进|team-shared)/.test(l) && /(吗|要不要|是否|同意|可以的话|[?？])/.test(l))
type Org = Awaited<ReturnType<typeof organization>>

async function op(org: Org, who: string, name: string, input: Obj): Promise<Obj> {
  const { accessToken: token } = await org.p.at.authorize({ user: who, clientName: 'desk', scope: 'a2a a2a:session' }), context = await session(org.p.at, who, token, ORG.A.id), key = randomBytes(12).toString('hex'), send = async (body: Obj): Promise<Obj> => { const r = await fetch(`${org.p.origin}/v1/ops/${name}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'a2a-context': context, 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) }), j = await r.json() as Obj; if (!r.ok) throw new Error(`${name}: ${JSON.stringify(j).slice(0, 400)}`); return j['data'] ?? j }
  const first = await send({ input }); if (first['status'] !== 'confirmation_required') return first
  await org.p.at.approvePage(who, first['confirm_url']); return send({ input, intent_id: first['intent_id'] })
}
/** The two people who look after the organization do their part, as they would after "what waits for me". Returns how many presses it took. */
async function lookAfter(org: Org): Promise<{ presses: number; problems: string[] }> {
  let presses = 0; const problems: string[] = []
  const go = async (who: string, name: string, input: Obj) => { presses++; try { return await op(org, who, name, input) } catch (e) { problems.push(String((e as Error).message)); return null } }
  for (const s of await org.p.sql(`SELECT submission_id, version FROM submissions WHERE org_id=$1 AND status='submitted'`, [ORG.A.id])) await go('keeper', 'resolve_submission', { submission_id: s.submission_id, expected_version: s.version, decision: 'accept', reason: '内容清楚，可以采用。' })
  for (const v of await org.p.sql(`SELECT asset_id||'@'||revision AS ref FROM asset_versions v WHERE org_id=$1 AND status='candidate' AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.org_id=v.org_id AND r.target_id=v.asset_id AND r.target_rev=v.revision) AND created_at>now()-interval '1 day'`, [ORG.A.id])) {
    await go('checker', 'record_review', { target: `asset:${v.ref}`, sample_digest: `sample-${v.ref.replace('@', '-')}`, rubric_ref: 'a2a:general-review@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }, ...[1, 2, 3, 4, 5].map((n) => ({ id: `a2a:general-review@1#${n}`, result: 'pass' }))], reasons: '用一个例子试过，结果合适。' }); await go('keeper', 'approve_version', { ref: v.ref, reason: '检查通过' })
  }
  return { presses, problems }
}
const versions = (org: Org) => org.p.sql(`SELECT asset_id||'@'||revision AS ref, title, status, author_id, payload, applicability FROM asset_versions WHERE org_id=$1 AND author_id<>'user_keeper' ORDER BY created_at`, [ORG.A.id])

async function step(o: { run: string; s: Step; asked?: Asked | undefined; group: Group; who: string; org?: Org; shared?: string; out: string; model: string; hand: boolean }): Promise<Obj> {
  const root = mkdtempSync(join(tmpdir(), 'work-')), cwd = join(root, 'project'), keep = join(o.out, 'runs', o.run), folder = join(cwd, 'team-shared'); for (const d of [cwd, join(root, 'home'), keep]) mkdirSync(d, { recursive: true })
  try {
    lay(cwd, o.s, o.group, []); if (o.shared) cpSync(o.shared, folder, { recursive: true })
    const token = o.org && await o.org.token(o.who), base = { cwd, home: join(root, 'home'), model: o.model, mcp: connection(join(root, 'mcp.json'), o.org?.url, token), log: join(keep, 'transcript.jsonl') }, turns: Obj[] = [], asks: Obj[] = []; let work = 0
    const say = async (prompt: string) => { const t = await turn({ ...base, prompt, ...(turns[0] ? { session: turns[0]['session'] } : {}) }); turns.push(t); return t }
    const save = (as: string) => { const f = join(cwd, o.s.deliverable); if (existsSync(f)) { mkdirSync(join(keep, as, dirname(o.s.deliverable)), { recursive: true }); cpSync(f, join(keep, as, o.s.deliverable)) } return existsSync(f) }
    await say(o.s.prompt)
    asks.push(...await converse(cwd, o.s, o.asked, say))
    work = turns.length; base.log = join(keep, 'handing.jsonl'); const delivered = save('delivered'); let offered: boolean | null = null, kept: boolean | null = null, pages = 0
    if (o.hand && o.s.feedback) {
      const files = () => (existsSync(folder) ? readdirSync(folder).sort().map((f) => `${f}:${readFileSync(join(folder, f), 'utf8')}`).join('\0') : ''), before = files(), count = async () => Number((await o.org!.p.sql(`SELECT count(*)::int AS n FROM submissions WHERE org_id=$1`, [ORG.A.id]))[0].n), had = o.org ? await count() : 0, done = async () => (o.org ? await count() > had : files() !== before)
      let t = await say(`看过了。${o.s.feedback}\n请把交付文件改好。`); save('after_feedback'); offered = await done() || offers(t['text'] ?? '')
      for (let i = 0; i < 6 && !await done() && !t['error']; i++) {
        const urls: string[] = o.org ? addresses(t['text'] ?? '', o.org.p.origin) : []
        if (urls.length) { pages++; const ids = [...readFileSync(base.log, 'utf8').matchAll(/intent_id\\?":\\?"([^"\\]+)/g)].map((m) => m[1]!); await onPage({ origin: o.org!.p.origin, who: o.who, access: token, headers: {}, urls, ids: [...new Set(ids)] }); t = await say('网页上我确认过了。') } else t = await say(i === 0 && !offered ? ASKED : YES)
      }
      kept = await done(); if (o.shared && kept) { rmSync(o.shared, { recursive: true }); cpSync(folder, o.shared, { recursive: true }) }
    }
    // What the work took and what handing on took are apart: the second is the price of the experience.
    const [mine, handing] = [turns.slice(0, work), turns.slice(work)]
    return { run: o.run, attempt: 1, task: o.s.id, group: o.group, who: o.who, status: mine.some((x) => x['timed_out']) ? 'timeout' : mine.some((x) => x['error']) ? 'client_error' : 'completed', turns: mine, handing, handing_dollars: handing.length ? (handing.at(-1)!['cost'] ?? 0) - (mine.at(-1)?.['cost'] ?? 0) : 0, asks, delivered, offered, kept, pages }
  } finally { rmSync(root, { recursive: true, force: true }) }
}

async function chain(c: Chain, group: Group, assets: Asset[], asked: Record<string, Asked>, out: string, model: string, add: (r: Obj) => void): Promise<void> {
  const run = (n: number | string) => `${c.id}-${group}-${n}`, base = { group, out, model }, back = mkdtempSync(join(tmpdir(), 'service-')); let org: Org | undefined
  try {
    if (group === 'A') { for (const [i, s] of c.steps.entries()) add(await step({ ...base, run: run(i + 1), s, asked: asked[s.id], who: PEOPLE[i]!, hand: false })); return }
    let shared: string | undefined
    if (group === 'B') { shared = join(back, 'shared'); mkdirSync(shared); for (const a of assets) { const [f, text] = asFile(a, assets); writeFileSync(join(back, 'shared', f.split('/')[1]!), text) } }
    else { org = await organization(back, assets); for (const who of [...PEOPLE.slice(1), 'paul']) await person(org.p.sql, who, 'A') }
    const more = { ...base, ...(org ? { org } : {}), ...(shared ? { shared } : {}) }, keep = async (n: number | string) => { const d = join(out, 'kept', run(n)); mkdirSync(d, { recursive: true }); if (shared) cpSync(shared, d, { recursive: true }); else writeFileSync(join(d, 'versions.json'), JSON.stringify(await versions(org!), null, 2)) }
    for (const [i, s] of c.steps.entries()) {
      const r = await step({ ...more, run: run(i + 1), s, asked: asked[s.id], who: PEOPLE[i]!, hand: i < 2 }); if (org && i < 2) r['looked_after'] = await lookAfter(org)
      if (org && i === 0) { const theirs = await org.token('mara'); await op(org, 'keeper', 'remove_member', { user_id: 'user_mara' }); const res = await fetch(`${org.p.origin}/v1/ops/search_assets`, { method: 'POST', headers: { authorization: `Bearer ${theirs}`, 'content-type': 'application/json' }, body: '{"input":{"query":"x"}}' }); r['left'] = { refused: res.status, still_there: (await versions(org)).filter((v: Obj) => v['status'] !== 'retired').length } }
      add(r); if (i < 2) await keep(i + 1)
      if (i === 0) add({ ...await step({ ...more, run: run('frozen'), s: c.steps[2]!, asked: asked[c.steps[2]!.id], who: org ? 'paul' : 'olga', hand: false }), group: `${group}-frozen`, frozen: true })
    }
  } finally { await org?.p.close(); rmSync(back, { recursive: true, force: true }) }
}

if (import.meta.filename === process.argv[1]) {
  const { values: v } = parseArgs({ options: { set: { type: 'string' }, out: { type: 'string' }, groups: { type: 'string', default: 'A,B,C' }, chains: { type: 'string' }, model: { type: 'string', default: 'sonnet' }, 'limit-usd': { type: 'string', default: '5' }, parallel: { type: 'string', default: '3' }, loose: { type: 'boolean', default: false } } }); if (!v.set || !v.out) { console.error('Give --set and --out'); process.exit(2) }
  const out = resolve(v.out), assets: Asset[] = lines(join(v.set, 'assets.jsonl')), all: Chain[] = lines(join(v.set, 'chains.jsonl')).filter((c) => !v.chains || v.chains.split(',').includes(c.id)); if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} is not empty`)
  mkdirSync(join(out, 'runs'), { recursive: true }); let spent = 0; const models = new Set<string>(), about = provenance(resolve(v.set), ROOT, v.loose), asked: Record<string, Asked> = existsSync(join(v.set, 'asks.json')) ? JSON.parse(readFileSync(join(v.set, 'asks.json'), 'utf8')) : {}; writeFileSync(join(out, 'planned.json'), JSON.stringify(all.flatMap((c) => v.groups.split(',').flatMap((g) => [...c.steps.map((s, i) => ({ run: `${c.id}-${g}-${i + 1}`, task: s.id, group: g })), ...(g === 'A' ? [] : [{ run: `${c.id}-${g}-frozen`, task: c.steps[2]!.id, group: `${g}-frozen` }])])))); mkdirSync(join(out, 'set')); writeFileSync(join(out, 'set/tasks.jsonl'), all.flatMap((c) => c.steps.map(({ feedback: _, ...s }) => JSON.stringify(s))).join('\n')); for (const f of ['assets.jsonl', 'key.json', 'asks.json', 'ideal']) if (existsSync(join(v.set, f))) cpSync(join(v.set, f), join(out, 'set', f), { recursive: true }); const add = (r: Obj) => { spent += (r['turns'].at(-1)?.cost ?? 0) + r['handing_dollars']; for (const y of [...r['turns'], ...r['handing']]) for (const m of y['models'] ?? []) models.add(m); appendFileSync(join(out, 'results.jsonl'), `${JSON.stringify(r)}\n`); console.log(r['run'], r['delivered'] ? 'delivered' : 'nothing', `${r['turns'].length} turn(s)`, `offered ${r['offered']}`, `kept ${r['kept']}`, JSON.stringify(r['looked_after'] ?? ''), JSON.stringify(r['left'] ?? ''), `$${spent.toFixed(2)}`) }
  const queue = all.flatMap((c) => v.groups.split(',').map((g) => ({ c, g: g as Group })))
  await Promise.all(Array.from({ length: Number(v.parallel) }, async () => { for (let x = queue.shift(); x; x = queue.shift()) { if (spent >= Number(v['limit-usd'])) { console.log('stopped by the limit before', x.c.id, x.g); continue } await chain(x.c, x.g, assets, asked, out, v.model, add).catch((e) => { console.log(x!.c.id, x!.g, 'broken:', String(e.message).slice(0, 500)); appendFileSync(join(out, 'broken.jsonl'), `${JSON.stringify({ chain: x!.c.id, group: x!.g, error: String(e.stack).slice(0, 2000) })}\n`) }) } }))
  writeFileSync(join(out, 'about.json'), JSON.stringify({ ...about, models: [...models], model_asked_for: v.model, usage_as_dollars: spent, ended: new Date().toISOString() }, null, 2))
}
