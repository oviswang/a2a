/**
 * What one ordinary task costs an agent that does what the first lines tell it, and nothing they do not: how many calls, how many characters in and out, and through which way in.
 * A direct connection, the Companion alone, and both in one client, against the real service with made-up methods. "No Companion possible" is the direct connection alone, or the helper program, which tests/clients/ways-together.test.mjs shows to be the same.
 * No model: whether a real agent follows the text is not measured here.
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { startTestService } from '../../apps/service/testing.ts'
import { INSTRUCTIONS as SERVICE } from '../../apps/service/mcp.ts'
import { newSecret } from '../../packages/domain/core/util.ts'
import { getOp } from '../../packages/domain/registry.ts'
import { world, put } from '../integration/assets-fixtures.ts'
import { BESIDE, INSTRUCTIONS } from '../../packages/companion-core/src/bridge.mjs'
import { openSession, tempDir, CLAUDE } from '../../packages/companion-core/testing/kit.mjs'

const w = await world(), service = await startTestService(w); after(() => service.close())
await w.sql(`UPDATE orgs SET auto_suggest=true`)
const SHOPS = [...'东南西北'].flatMap((a) => [...'山河湖桥林'].flatMap((b) => ['一', '二'].map((c) => `${a}${b}${c}店`)))
for (const [n, shop] of SHOPS.entries()) await put(w, `menu${n}@1`, { title: `菜单板书写（${shop}）`, about: { task_kinds: ['menu_board'], languages: ['zh'], markets: [n % 2 ? 'SG' : 'TH'] } })
await put(w, 'bill@1', { title: '账单核对', payload: { inputs: '账单和订单', steps: '先核对单号，再逐行核对数量和单价', outputs: '可以付款，或者哪一行不同' }, about: { task_kinds: ['bill_check'], languages: ['zh'], markets: ['demo'] } })
const uses = async () => (await w.sql(`SELECT count(*)::int AS n FROM uses WHERE org_id='studio'`))[0].n
/** Long enough for the sentence about one lookup, short enough for the few clients that hand on only the beginning. */
const first = (text) => text.split('\n')[0]

/** One way in. `spent` keeps every call: the tool, and the characters sent and received. */
function counting(hello, list, call) {
  const spent = []
  return { hello, list, spent, call: async (op, input = {}) => {
    const args = { ...input, ...(getOp(op)?.write ? { idempotency_key: newSecret() } : {}) }, r = await call(op, args), text = r.content[0].text
    spent.push([op, JSON.stringify(args).length, text.length]); return r.structuredContent.data ?? r.structuredContent
  } }
}
async function direct({ auto = true, org = 'studio', user = 'lin' } = {}) {
  const { accessToken } = await service.authorize({ user, clientName: 'Codex', ...(org ? { singleOrg: org } : {}), autoLookup: auto })
  const rpc = async (method, params = {}) => { const r = await fetch(`${service.origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); return (await r.json()).result }
  const hello = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agent', version: '1' } })
  return counting(hello.instructions, JSON.stringify((await rpc('tools/list')).tools).length, (name, args) => rpc('tools/call', { name, arguments: args }))
}
async function companion(t, { auto = true, beside = false, choice = 'org:studio', answers = [] } = {}) {
  const home = tempDir(t), project = tempDir(t)
  if (beside) fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { a2a: { type: 'http', url: `${service.origin}/mcp` } } }))
  const s = openSession(t, { home, project, service, client: CLAUDE }); await s.signIn(async (url) => fetch(await service.consent(url, 'lin', choice, 'approve', auto ? { decision: 'lookup' } : {})))
  await s.close(); const next = openSession(t, { home, project, service, client: CLAUDE, answers })
  const c = counting((await next.ready).result.instructions, JSON.stringify(await next.tools()).length, (name, args) => next.raw(name, args)); c.asked = next.asked; return c
}

/** The task as an agent goes through it: the kind of work it knows, what it can add when the answer names a condition, and which title is right. */
const TASKS = {
  'nothing fits': { ask: { task_kind: 'violin_tuning', language: 'zh' } },
  'one fits': { ask: { task_kind: 'subtitle_check', language: 'zh' }, right: 'skill@1' },
  'too many': { ask: { task_kind: 'menu_board', language: 'zh' }, right: 'menu23@1', title: '菜单板书写（西河二店）' },
  'long work': { ask: { task_kind: 'subtitle_check', language: 'zh' }, right: 'skill@1', long: true },
}
async function work(x, { ask, right, title, long }) {
  const from = x.spent.length, a = await x.call('suggest_assets', ask), named = a.titles?.items.find((i) => title && i.includes(title))
  const ref = a.cards.find((c) => c.ref === right)?.ref ?? named?.split(' ')[0]
  if (ref) {
    assert.equal(ref, right); assert.ok((await x.call('get_version', { ref })).digest)
    if (long) { const again = await x.call('suggest_assets', { ...ask, in_progress_ref: ref }); assert.equal(again.in_progress.blocked, false); assert.ok(!again.cards.some((c) => c.ref === ref), 'what is being used is not proposed a second time') }
    assert.ok((await x.call('report_use', { ref, purpose: 'internal_production', task_alias: 'e7' })).use_id)
  } else assert.equal(right, undefined, JSON.stringify(a))
  const mine = x.spent.slice(from); return { calls: mine.map(([op]) => op), sent: mine.reduce((n, c) => n + c[1], 0), got: mine.reduce((n, c) => n + c[2], 0) }
}
/** Who looks something up by itself, going by the first line of each: what the texts say, not what an agent does. */
const BY_ITSELF = /At the start of real work, not small talk, call suggest_assets once/, ELSE_HERE = /do it there, never here too\. Otherwise.*call suggest_assets here once/
const looking = (d, c) => [d && BY_ITSELF.test(first(d.hello)) && d, c && (d ? ELSE_HERE.test(first(c.hello)) && !BY_ITSELF.test(first(d.hello)) : BY_ITSELF.test(first(c.hello))) && c].filter(Boolean)
const CALLS = { 'nothing fits': ['suggest_assets'], 'one fits': ['suggest_assets', 'get_version', 'report_use'], 'too many': ['suggest_assets', 'get_version', 'report_use'], 'long work': ['suggest_assets', 'get_version', 'suggest_assets', 'report_use'] }

/** Characters received, about a fifth above what it was when this was written, with short made-up methods: a sign that something was added to every answer. */
const MOST = { 'nothing fits': 2_500, 'one fits': 4_100, 'too many': 4_900, 'long work': 5_900 }

for (const [name, make] of Object.entries({
  'a direct connection': async () => [await direct(), null], 'the Companion': async (t) => [null, await companion(t)], 'both in one client': async (t) => [await direct(), await companion(t, { beside: true })],
})) test(`one ordinary task through ${name}: one lookup, at most one use, and no question`, async (t) => {
  const [d, c] = await make(t), who = looking(d, c); assert.equal(who.length, 1, 'exactly one way looks things up')
  t.diagnostic(`standing: instructions ${[d, c].filter(Boolean).map((x) => x.hello.length).join(' + ')}, tool list ${[d, c].filter(Boolean).map((x) => x.list).join(' + ')} characters`)
  for (const [task, what] of Object.entries(TASKS)) {
    const before = await uses(), r = await work(who[0], what); t.diagnostic(`${task}: ${r.calls.length} calls (${r.calls.join(', ')}), ${r.sent} characters sent, ${r.got} received`)
    assert.deepEqual(r.calls, CALLS[task], task); assert.equal(await uses(), before + (what.right ? 1 : 0), task)
    assert.ok(r.got < MOST[task], `${task}: ${r.got}`)
  }
  assert.equal([d, c].filter(Boolean).reduce((n, x) => n + x.spent.length, 0), who[0].spent.length, 'the other one was not touched'); assert.deepEqual(c?.asked ?? [], [])
})
/**
 * How often the person has to answer until something is kept: in the chat or on this computer, and on the page. `knows`: the agent used the method that is there, and so compares with it before it offers anything, as the rule says.
 * Otherwise only the preview tells of it, after the person has said yes once.
 */
async function keep(x, { knows, adds }) {
  const v = await x.call('get_version', { ref: 'bill@1' }), from = x.asked?.length ?? 0, text = { title: v.title, payload: adds ? { ...v.payload, steps: `${v.payload.steps}。超过一万的再打电话确认账号` } : v.payload, details: v.details, applicability: v.applicability }; let chat = 0, pages = 0
  // In the chat where nothing asks on this computer: there the Companion shows the text itself.
  const send = async (input) => { if (!x.asked) chat++; return x.call('prepare_share', { kind: 'skill', audience: 'org', ...input }) }, grown = { ...text, asset_id: 'bill', base_revision: 1 }
  if (knows && !adds) return 0
  let p = await send(knows ? grown : text)
  if (!knows) { assert.equal(p.already_there?.ref, 'bill@1', JSON.stringify(p)); p = adds ? await send({ ...grown, base_revision: p.already_there.base_revision, replaces_intent_id: p.intent_id }) : (await x.call('cancel_share', { intent_id: p.intent_id }), null) }
  if (p) { assert.equal(p.status, 'confirmation_required', JSON.stringify(p)); assert.equal(p.already_there, undefined); assert.equal(p.asset_id, 'bill'); pages++; await x.call('cancel_share', { intent_id: p.intent_id }) }
  return chat + pages + (x.asked?.length ?? 0) - from
}
for (const [name, make] of Object.entries({ 'a direct connection': () => direct(), 'the Companion': (t) => companion(t, { answers: [true, true, true, true, true, true] }) })) test(`what is there already costs the person no question through ${name} when the agent used it, an addition is shown once, and where only the preview knows of it one question more`, async (t) => {
  const x = await make(t), n = {}; for (const [what, how] of Object.entries({ 'nothing new': { knows: true }, 'an addition': { knows: true, adds: true }, 'nothing new, not looked at before': {}, 'an addition, not looked at before': { adds: true } })) { n[what] = await keep(x, how); t.diagnostic(`${what}: ${n[what]} answers of the person`) }
  assert.deepEqual(Object.values(n), [0, 2, 1, 3])
})
test('with automatic lookup off, or without an organization, an ordinary task costs no call', async (t) => {
  const d = await direct({ auto: false }), c = await companion(t, { auto: false, beside: true }); assert.deepEqual(looking(d, c), []); assert.equal(d.hello, SERVICE.ask); assert.equal(c.hello, BESIDE.ask)
  assert.match(first(d.hello), /do not look anything up by yourself and do not bring it up/); assert.match(first(c.hello), /Go by what that one says .* never do it with these tools/)
  await w.person('nina'); const n = await direct({ org: null, user: 'nina' }); assert.equal(n.hello, SERVICE.none); assert.deepEqual(looking(n, null), []); assert.equal((await n.call('suggest_assets', { task_kind: 'subtitle_check' })).code, 'ORG_NOT_SELECTED', 'nothing is chosen for the person')
  // The person chooses for each session: they are asked once, and whoever does not answer is not asked again.
  const s = await companion(t, { choice: 'session' }); assert.equal(s.hello, INSTRUCTIONS.auto); const [one, two] = [await s.call('suggest_assets', { task_kind: 'subtitle_check' }), await s.call('suggest_assets', { task_kind: 'subtitle_check' })]
  assert.equal(one.code, 'ORG_NOT_SELECTED'); assert.equal(two.code, 'ORG_NOT_SELECTED'); assert.notEqual(one.message, two.message); assert.match(two.message, /不要再问，直接继续工作/)
})
