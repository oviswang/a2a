/**
 * A house for whole histories: separate people, each with a client of their own over the real MCP path (everyday tools, find_tools, run_change_tool), and a second organization that nothing may reach. Contains no tests.
 * SCRIPT-DRIVEN: what an agent decides stands in the script. This shows what the service does with it, not that a model would decide so. People, words and work are made up.
 */
import assert from 'node:assert/strict'
import { after } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startTestService } from '#service/testing.ts'
import { validate } from '#core/execute.ts'
import { getOp } from '#domain/registry.ts'
import { schema } from '#service/answers.ts'
import { closed, world } from '../harness.ts'
import { main, press } from './every-page.kit.ts'
import { approve, judgeAll, share } from './assets-fixtures.ts'
import { about, price, type Obj } from './office.kit.ts'
export { about, price, type Obj }

export const DAY = 24 * 60
/** An ordinary method, and a fact that somebody answers for. */
export const way = (kind: string, title: string, steps: string, more: Obj = {}): Obj => ({ ...share('skill', { title, export_allowed: false, origin: undefined, applicability: about(kind) }), payload: { ...share('skill')['payload'], steps }, ...more })
/** The next version of either, in place of `ref`. `why`: the one before was wrong, and ends with it. */
export const then = (p: Obj, ref: string, now: string, why?: string, more: Obj = {}): Obj => { const [asset_id, rev] = ref.split('@'); return { ...p, asset_id, base_revision: Number(rev), ...(p['kind'] === 'skill' ? { payload: { ...p['payload'], steps: now } } : { details: { ...p['details'], statement: now } }), ...(why ? { stops_base: { why } } : {}), ...more } }
/** What was made in one piece of work: which version the agent took by itself, the words it followed, and the use on record. */
export interface Made { ref: string; made: string; use_id: string; delivery: string; cards: number }

export async function house() {
  const w = await world({ useFirst: true }); w.env.orgLearning = 'on'; await w.sql('UPDATE orgs SET auto_suggest=true, ask_colleagues=true')
  for (const n of ['yang', 'xin']) await w.join(n, 'studio'); await w.join('amy', 'studio', ['member', 'maintainer']); await w.join('ada', 'guild')
  const s = await startTestService(w), all: Person[] = []; after(s.close)
  /** What the whole history cost all of them together. `presses`: how often somebody had to read a page and press. The daily look is counted apart, with what it told. */
  const cost = { calls: 0, characters_back: 0, presses: 0, morning_looks: 0, told_by_them: 0 }
  async function person(user: string, org = 'studio', clientName = 'Codex') {
    const { accessToken } = await s.authorize({ user, clientName, singleOrg: org, autoLookup: true }), client = new Client({ name: `agent-of-${user}`, version: '1' }), web = s.browser(user), passing: string[] = []
    await client.connect(new StreamableHTTPClientTransport(new URL(`${s.origin}/mcp`), { requestInit: { headers: { authorization: `Bearer ${accessToken}` } } }) as never)
    const listed = (await client.listTools()).tools.map((t) => t.name)
    const raw = async (name: string, args: Obj = {}): Promise<Obj> => {
      const o = getOp(name)!, given = { ...(o.write ? { idempotency_key: `k-${Math.random()}` } : {}), ...args }
      const r = await client.callTool(listed.includes(name) ? { name, arguments: given } : { name: o.write ? 'run_change_tool' : 'run_read_tool', arguments: { tool: name, arguments_json: JSON.stringify(given) } }), c = r.structuredContent as Obj
      if (args['scheduled']) { cost.morning_looks++; cost.told_by_them += c['data']?.items.length ?? 0 } else { cost.calls++; cost.characters_back += JSON.stringify(c).length } if (c['data']?.attention) passing.push(c['data'].attention.message)
      if (!r.isError) assert.deepEqual(validate(closed(schema(o.output) as Obj), c['data']), [], name)
      return c
    }
    const call = async (name: string, args: Obj = {}): Promise<Obj> => { const c = await raw(name, args); assert.ok('data' in c, `${user} ${name}: ${JSON.stringify(c)}`); return c['data'] }
    /** One press on the page behind a confirm_url. */
    const presses = async (url: string) => { cost.presses++; const page = await web.signedIn(await web.open(url.replace(s.origin, '')), user); return page.text.includes('name="step" value="yes"') ? press(web, page, 'yes') : web.submit(page, { decision: 'approve' }) }
    /** The agent prepares it, the person reads the page and presses once, the agent goes on as `next` says. Without a page it is done at once. */
    const yes = async (name: string, args: Obj): Promise<Obj> => { const p = await call(name, args); if (p['status'] !== 'confirmation_required') return p; await presses(p['confirm_url']); return name === 'send_reply' ? p : call(name === 'prepare_share' ? 'commit_share' : name, { intent_id: p['intent_id'] }) }
    /** The agent starts a piece of work: it looks once by the category, reads the best card whole and does what that says. Nothing here names a method, so what is made shows what was really found. */
    const works = async (task_kind: string, piece: string, more: Obj = {}): Promise<Made | null> => {
      w.advance(1); const { cards } = await call('suggest_assets', { task_kind, ...more }); if (!cards.length) return null
      const v = await call('get_version', { ref: cards[0].ref }); assert.equal(v['usable'], true); const made = (v['details']?.statement ?? v['payload'].steps) as string
      const { use_id } = await call('report_use', { ref: v['ref'], purpose: 'internal_production', task_alias: task_kind, explicit: true, delivery: { project: 'story', delivery_id: piece, revision: 1 } }); w.advance(1)
      return { ref: v['ref'], made, use_id, delivery: piece, cards: cards.length }
    }
    const waits = async (kind?: string): Promise<Obj[]> => (await call('list_waiting', { limit: 50 }))['items'].filter((x: Obj) => !kind || x['kind'] === kind)
    /** The morning look that the person set up: only what is new. */
    const look = async (): Promise<string[]> => (await call('list_waiting', { scheduled: true }))['items'].map((x: Obj) => `${x['kind']}: ${x['why']}`)
    /** Answers for finished work, one use at a time, by the check that belongs to it. */
    const looksBack = async (use_id: string, result: string, more: Obj = {}): Promise<Obj> => { const a = await call('my_affected_uses', { use_id }), check = a['uses'][0]?.own_uses[0].check ?? a['to_recheck'][0]?.corrections[0].check; return call('record_follow_up', { use_id, result, note: '已经对照过', checks: [check], ...more }) }
    const receipt = async (id: string): Promise<Obj> => { const r = await call('my_feedback_receipts'); return [...r['questions'] ?? [], ...r['requests'] ?? []].find((x: Obj) => (x['question_id'] ?? x['request_id']) === id) ?? assert.fail(`${user} has no receipt of ${id}`) }
    await web.signedIn(await web.open('/login'), user)
    /** A decision on a page that is not a yes to a preview: a proposal, a held method. */
    const decides = async (path: string, step: string, fields: Obj = {}): Promise<string> => { cost.presses++; return main(await press(web, await web.signedIn(await web.open(path), user), step, fields)) }
    const me = { decides, web, user, org, passing, raw, call, presses, yes, works, waits, look, looksBack, receipt, page: async (path: string) => main(await web.signedIn(await web.open(path), user)) }; all.push(me); return me
  }
  const people = { mei: await person('mei'), amy: await person('amy'), lin: await person('lin'), zhou: await person('zhou'), yang: await person('yang'), ada: await person('ada', 'guild') }
  /** So many mornings: what each person's own agent tells them, day by day. Whoever hears nothing is not in it. */
  const mornings = async (days: number): Promise<Record<string, string[]>> => {
    const heard: Record<string, string[]> = {}
    for (let d = 0; d < days; d++) { for (const p of all) for (const x of await p.look()) (heard[`${p.user}${p.org === 'studio' ? '' : `/${p.org}`}`] ??= []).push(x); w.advance(DAY) }
    return heard
  }
  /** From the records, not from what anybody says: who used this version for which delivery while nobody had stopped it. */
  const usedForWork = async (ref: string): Promise<string[]> => (await w.sql(`SELECT u.user_id, u.delivery_id FROM uses u WHERE u.org_id='studio' AND u.ref_id||'@'||u.ref_rev=$1 AND NOT u.trial AND NOT EXISTS (SELECT 1 FROM version_stops z WHERE z.org_id=u.org_id AND z.asset_id=u.ref_id AND z.revision=u.ref_rev AND z.at<=u.created_at) ORDER BY u.created_at, u.use_id`, [ref])).map((u) => `${u.user_id.slice(5)} ${u.delivery_id}`)
  const stoppedBy = async (ref: string): Promise<string[]> => (await w.sql(`SELECT actor, reason FROM version_stops WHERE org_id='studio' AND asset_id||'@'||revision=$1 ORDER BY id`, [ref])).map((z) => `${z.actor.slice(5)} ${z.reason}`)
  /** What still takes others: a colleague checks it independently, and whoever looks after it approves. Two people, one press each, in sessions of their own. */
  const checked = async (ref: string, keeper: string, checker: string): Promise<void> => { await judgeAll(w); await approve(await w.session(keeper, 'claude_code', 'studio'), await w.session(checker, 'codex', 'studio'), ref); cost.presses += 2 }
  const TABLES = ['uses', 'questions', 'question_events', 'requests', 'request_events', 'submissions', 'asset_versions', 'version_stops', 'use_rechecks', 'feedback', 'issues'], guild = async (): Promise<string> => (await Promise.all(TABLES.map(async (t) => `${t} ${(await w.sql(`SELECT count(*)::int AS n FROM ${t} WHERE org_id='guild'`))[0].n}`))).join(), before = await guild()
  /** Nothing of the history is in the other organization, and its member hears and finds nothing. */
  const staysHere = async (task_kind: string): Promise<void> => { assert.equal(await guild(), before); assert.deepEqual([await people.ada.waits(), (await people.ada.call('suggest_assets', { task_kind }))['cards'], people.ada.passing], [[], [], []]) }
  const told = (name: string, more: Obj = {}): void => console.log('MEASURED ' + JSON.stringify({ driven_by: 'script', history: name, ...cost, ...more }))
  /** Who has left, or has no agent open any more. */
  const gone = (p: { user: string }): void => { all.splice(all.findIndex((x) => x.user === p.user), 1) }
  await mornings(1); Object.assign(cost, { calls: 0, characters_back: 0, presses: 0, morning_looks: 0, told_by_them: 0 })      // what the invented organization had waiting before anything happened
  return { w, s, person, ...people, gone, mornings, usedForWork, checked, stoppedBy, staysHere, told, cost, all }
}
type Person = { user: string; org: string; look: () => Promise<string[]> }
export type House = Awaited<ReturnType<typeof house>>
/** Only the kinds of what was heard, for whoever heard anything. */
export const kinds = (heard: Record<string, string[]>): Record<string, string[]> => Object.fromEntries(Object.entries(heard).sort().map(([n, l]) => [n, l.map((x) => x.split(':')[0]!)]))
/** What a card or an answer of the lookup named. */
export const refs = (a: Obj): string[] => a['cards'].map((c: Obj) => c['ref'])
