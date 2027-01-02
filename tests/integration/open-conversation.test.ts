/**
 * Conversations that are open while the service is replaced. A client keeps the tool list it fetched at the beginning, and a strict one, such as the
 * official client library, checks every answer against the output descriptions in it and drops an answer that does not fit, although the work is done.
 * tests/releases holds those descriptions for each release that was live or could have been, see scripts/answer-descriptions.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { validate } from '#core/execute.ts'
import { allOps, getOp } from '#domain/registry.ts'
import { promised, schema } from '#service/answers.ts'
import { session, startTestService } from '#service/testing.ts'
import { toolFor } from '#service/tools.ts'
import { misfits, type Node } from '../fits.ts'
import { world } from '../harness.ts'
import { accept, share } from './assets-fixtures.ts'

const folder = new URL('../releases/', import.meta.url), release = (name: string): Record<string, Node> => JSON.parse(readFileSync(new URL(name, folder), 'utf8'))
const lines = (op: string, ...of: string[]) => of.map((x) => `${op} ${x}`)

/**
 * What cannot be mended from here: the old lists are out there. A strict client that keeps one gets an error instead of these answers until it connects again, see docs/deploy.md.
 * A new line here means that an update breaks one more thing in open conversations. Better give the news in a new field.
 */
const LATER_STATE = lines('commit_share', ...['accepted', 'approved', 'returned', 'rejected', 'withdrawn'].map((s) => `.status may be "${s}"`))      // only when it is asked again after somebody decided
const NOT_TOLD = ['list_submissions .items[].base_revision may be null', 'get_submission .base_revision may be null']                             // a version this person may not see; a number would be untrue
const OLD_WORK = lines('record_follow_up', '.issue_id may be missing', '.status may be missing', ...['no_impact', 'corrected', 'cannot_tell'].map((s) => `.result may be "${s}"`))      // only with use_id, which no old list has
/** Asks for a confirmation since an owner may take over what another looks after. Only sessions of the Companion have it, which hands on no descriptions to the client. */
const ASKS_NOW = lines('assign_maintainer', '.type may be missing', '.id may be missing', '.maintainer may be missing')
/** Since ordinary methods work before anybody approved them. The everyday list has no output schemas, so only clients that keep the full list and check it hold these. */
const FIRST_USE = [...lines('commit_share', '.status may be "in_use"', '.status may be "proven"'), ...['get_version .evidence_level', 'search_assets .items[].evidence_level'].flatMap((k) => ['new_unproven', 'confirmed_by_keeper', 'proven_by_use'].map((x) => `${k} may be "${x}"`)),
  ...lines('prepare_share', '.status may be "yes_in_chat"'), ...lines('propose_change', '.status may be "yes_in_chat"', '.confirm_url may be missing')]
/** The same of the parts of a capability: answered since then, and told only now. */
const PARTS_IN_USE = ['method', 'evidence', 'optional'].flatMap((k) => ['New, not yet verified', 'Confirmed by whoever looks after it', 'Proven by use'].map((s) => `get_capability .items[].${k}[].evidence_level may be "${s}"`))
/** These end something for good and ask the person since then. */
const ASKS_FIRST = [...lines('suspend_version', '.status may be "confirmation_required"', '.ref may be missing'), ...lines('set_connector_state', '.status may be "confirmation_required"', '.connector_id may be missing'), ...lines('mark_contamination', '.arm may be missing', '.contaminated may be missing', '.opportunity_id may be missing')]
/** The same for a question to the maintainers. */
const QUESTION_IN_CHAT = lines('leave_question', '.question_id may be missing', '.status may be "yes_in_chat"')
/** With the one agreement the first call of these two asks for the yes in the conversation and changes nothing. That agreement is given on a page since the same release, and never by an older one, so an open conversation meets it only after that. */
const RULES_IN_CHAT = [...lines('resolve_conflict', '.kept may be missing', '.suspended may be missing', '.usable may be missing'), ...lines('suspend_version', '.status may be "yes_in_chat"')]
/** All but the two of send_reply come only after that agreement. Those two do not depend on it: a colleague asks this person for a decision, which an older release could not hand on. The answer was sent or waits for their yes as it says; only a strict client that keeps the full list from before takes it for an error. */
const SINCE_ONE_PRESS = [...QUESTION_IN_CHAT, ...lines('resolve_conflict', '.kept may be missing'), ...['start_use', 'suspend_version'].flatMap((op) => lines(op, '.ref may be missing', '.status may be "yes_in_chat"')), ...lines('send_reply', '.status may be "to_answer"', '.status may be "sent"')]
/** Only where a share leaves something out that was refused before, so no call that an open conversation made until now meets it. propose_change shares the description and never fills anything in. */
const LEFT_OUT = lines('prepare_share', '.preview.filled_in[] may be any word'), SAME_SHEET = lines('propose_change', '.preview.filled_in[] may be any word')
/** The receipt that text and person_said_yes bring at once. No old list has either. */
const AT_ONCE = ['.fields', '.example', '.next'].map((k) => `prepare_share ${k} may be missing`), RECEIPT = lines('prepare_share', ...['submitted', 'in_use', 'proven', 'accepted', 'approved', 'returned', 'rejected', 'withdrawn', 'already_so', 'already_waiting'].map((s) => `.status may be "${s}"`))
/** Only of a whole table or long text, which no older release could keep: its file, and that nothing is said of how it was checked. */
const TABLE_FILE = [...lines('request_download', '.media_type may be "text/csv"'), ...lines('get_version', '.evidence_level may be missing')]
const REMAINS: Record<string, string[]> = {
  '8d46f07.json': [...SINCE_ONE_PRESS, ...LEFT_OUT, ...SAME_SHEET, ...TABLE_FILE],
  '9719cac.json': [
    // Everyday: words for people that were Chinese, and an approval that was not asked for before.
    ...['method', 'evidence', 'optional'].flatMap((k) => ['To be verified', 'To be reviewed', 'Reviewed'].map((s) => `get_capability .items[].${k}[].evidence_level may be "${s}"`)),
    ...['Draft', 'Accepted, waiting for its independent review', 'Needs more evidence', 'Passed its independent review', 'On hold', 'Retired'].map((s) => `get_my_contributions .versions[].state may be "${s}"`),
    ...lines('accept_invite', '.org_id may be missing', '.org_name may be missing', '.alias may be missing', '.permissions may be missing', '.status may be "confirmation_required"'),
    // Seldom: states that did not exist, and what a reviewer is not told yet.
    ...lines('list_due_reviews', '.items[].kind may be "delivery"', '.items[].due[].since may be missing', ...['review_void', 'part_void', 'rubric_changed'].map((s) => `.items[].due[].code may be "${s}"`)),
    ...lines('get_delivery', '.form may be null', '.digest may be null'), ...LATER_STATE, ...NOT_TOLD,
    // Not in such a conversation: with the kind alone, which the old list does not allow, or with use_id. And only for sessions of the Companion, which hands on no descriptions to the client.
    ...lines('prepare_share', ...['status', 'intent_id', 'confirm_url', 'digest', 'expires_at', 'org', 'preview', 'target_org_id', 'asset_id', 'base_revision', 'ready_for_review', 'superseded_confirmations'].map((k) => `.${k} may be missing`)), ...OLD_WORK,
    ...lines('record_review', '.counts_as may be "Independent review"', '.counts_as may be "Supporting opinion"'), 'record_adaptation_decision .downgraded_because[] may be "rubric_unfit"',
    'discover_candidates .suggestion.fields.payload may be object', ...ASKS_NOW, ...FIRST_USE, ...PARTS_IN_USE, ...ASKS_FIRST, ...RULES_IN_CHAT, ...RECEIPT, ...TABLE_FILE,
  ],
  '12f5421.json': [...LATER_STATE, ...NOT_TOLD, ...OLD_WORK, ...ASKS_NOW, ...FIRST_USE, ...PARTS_IN_USE, ...ASKS_FIRST, ...RULES_IN_CHAT, 'prepare_share .confirm_url may be missing', ...AT_ONCE, ...LEFT_OUT, ...SAME_SHEET, ...TABLE_FILE],
  // That one knew the shorter answers of these two already.
  '319c800.json': [...FIRST_USE, ...ASKS_FIRST, ...RULES_IN_CHAT].filter((x) => !['resolve_conflict .suspended may be missing', 'resolve_conflict .usable may be missing', 'prepare_share .status may be "yes_in_chat"', 'mark_contamination .arm may be missing', 'mark_contamination .contaminated may be missing'].includes(x)).concat('prepare_share .kind may be missing', QUESTION_IN_CHAT, SAME_SHEET, ...TABLE_FILE),
}

for (const name of readdirSync(folder).filter((n) => n.endsWith('.json'))) test(`every answer fits what ${name.replace('.json', '')} told its clients, apart from what is named here`, () => {
  const found = Object.entries(release(name)).flatMap(([op, held]) => { const o = getOp(op); return o ? misfits(schema(o.output) as Node, held).map((s) => `${op} ${s}`) : [`${op} is gone`] })
  assert.deepEqual(found.sort(), [...REMAINS[name] ?? []].sort())
})

const HAN = /\p{Script=Han}/u, isObject = (v: unknown): v is Node => !!v && typeof v === 'object' && !Array.isArray(v)
/** The answer as a later release might give it: other words wherever ours are read by people, and, if `short`, nothing that was not promised. */
function later(v: unknown, exact: Node, told: Node, short: boolean): unknown {
  if (exact['anyOf']) { const i = exact['anyOf'].findIndex((s: Node) => !validate(s, v).length); return later(v, exact['anyOf'][i], told['anyOf'][i], short) }
  if (typeof v === 'string' && HAN.test(JSON.stringify(exact['enum'] ?? exact['const'] ?? ''))) return 'a word nobody has thought of yet'
  if (Array.isArray(v)) return v.map((x) => later(x, exact['items'] ?? {}, told['items'] ?? {}, short))
  if (!isObject(v) || !exact['properties']) return v
  return Object.fromEntries(Object.entries(v).filter(([k]) => !short || told['required']?.includes(k)).map(([k, x]) => [k, later(x, exact['properties'][k] ?? {}, told['properties'][k] ?? {}, short)]))
}

test('from now on a conversation outlives new words for people and fields that are left out, but not another type, identifier or state', () => {
  let words = 0, left = 0
  for (const op of allOps) {
    const told = promised(op.output) as Node, exact = op.output as Node, was = JSON.parse(JSON.stringify(op.example.data)), [now, less] = [later(was, exact, told, false), later(was, exact, told, true)]
    assert.deepEqual(misfits(schema(op.output) as Node, told), [], `${op.name}: what is answered today fits as well`)
    for (const x of [now, less]) assert.deepEqual(validate(told, x), [], `${op.name}: a later answer`)
    words += JSON.stringify(now).split('a word nobody').length - 1; left += +(JSON.stringify(less).length < JSON.stringify(was).length)
    assert.doesNotMatch(JSON.stringify(told, (k, v) => (k === 'description' ? undefined : v)), HAN, op.name)
  }
  assert.ok(words >= 3 && left > 50, `${words} ${left}`)
  // What stays promised.
  const review = promised(getOp('record_review')!.output) as Node, done = review['anyOf'][1], mine = promised(getOp('get_my_contributions')!.output) as Node, state = mine['properties'].versions.items.properties.state
  assert.deepEqual([done.required.includes('review_id'), done.required.includes('verdict'), done.required.includes('counts_as'), done.properties.counts_as.type, done.properties.verdict.enum], [true, true, false, 'string', ['pass', 'fail', 'not_run']])
  assert.match(state.description, /may change.*Draft/); assert.equal(state.enum, undefined)
  const example = getOp('record_review')!.example.data as Node
  for (const wrong of [{ ...example, verdict: 'perhaps' }, { ...example, hard_failure: 'no' }, { ...example, review_id: undefined }]) assert.notDeepEqual(validate(review, JSON.parse(JSON.stringify(wrong))), [])
  assert.deepEqual((toolFor(getOp('record_review')!).outputSchema as Node)['properties'].data, review)
})

test('a strict client that goes on with the list of the live release: everyday work is answered, and what is refused was done all the same and is there after connecting again', async (t) => {
  const w = await world(), s = await startTestService(w); t.after(s.close)
  await w.join('ana', 'studio', ['member', 'maintainer']); const old = release('9719cac.json')
  /** The official library, with the old descriptions in place of today's. */
  const connect = async (user: string, list?: Record<string, Node>, way: 'one' | 'none' | 'session' = 'one') => {
    const { accessToken } = await s.authorize({ user, clientName: 'Codex', ...(way === 'one' ? { singleOrg: 'studio' } : way === 'session' ? { scope: 'a2a a2a:session' } : {}) }), context: Record<string, string> = way === 'session' ? { 'a2a-context': await session(s, user, accessToken, 'studio') } : {}, client = new Client({ name: 'strict', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(`${s.origin}/mcp`), { fetch: async (url, init) => {
      const res = await fetch(url, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${accessToken}`, ...context } })
      if (!list || !String(init?.body).includes('"tools/list"')) return res
      const body = await res.json() as Node
      body['result'].tools = Object.entries(list).map(([name, data]) => ({ name, inputSchema: { type: 'object' }, outputSchema: { type: 'object', required: ['request_id'], properties: { data, request_id: { type: 'string' } } } }))
      return new Response(JSON.stringify(body), { status: res.status, headers: { 'content-type': 'application/json' } })
    } }) as never)
    await client.listTools()
    return async (name: string, args: Node = {}) => { const r = (await client.callTool({ name, arguments: getOp(name)!.write ? { idempotency_key: `k-${Math.random()}`, ...args } : args })).structuredContent as Node; assert.ok('data' in r, JSON.stringify(r)); return r['data'] }
  }
  const lin = await connect('lin', old), ana = await connect('ana', old, 'session'), mei = await w.session('mei', 'claude_code', 'studio')
  assert.ok((await lin('suggest_assets', { task_kind: 'subtitle_check', explicit: true })).cards.length); assert.ok((await lin('search_assets', { query: '字幕' })).items.length)
  assert.equal((await lin('get_version', { ref: 'skill@1' })).status, 'verified'); assert.ok((await lin('report_use', { ref: 'skill@1', purpose: 'internal_production', task_alias: 'open', explicit: true })).use_id)
  const { origin: _, ...mine } = share('skill'), shown = await lin('prepare_share', mine); assert.equal(shown.status, 'confirmation_required')
  await s.approvePage('lin', shown.confirm_url); const { submission_id } = await lin('commit_share', { intent_id: shown.intent_id })
  const { ref } = await accept(mei, submission_id)

  const NOT = /Structured content does not match the tool's output schema/
  await assert.rejects(lin('get_my_contributions'), NOT); await assert.rejects(lin('get_capability', { capability_id: 'subtitle-check', revision: 1 }), NOT)
  const again = await connect('lin'); assert.ok((await again('get_my_contributions')).versions.some((v: Node) => v['ref'] === ref))
  // An invitation is now confirmed on a page first. A new conversation leads there.
  await w.person('kim'); await mei.confirmed('invite_member', { email: 'kim@demo.invalid' }); const kim = await connect('kim', old, 'none'), { invitation_id } = (await kim('list_invites')).invitations[0]
  await assert.rejects(kim('accept_invite', { invitation_id }), NOT); assert.deepEqual(await w.sql(`SELECT 1 FROM memberships WHERE user_id='user_kim'`), [])
  const next = await connect('kim', undefined, 'none'), page = await next('accept_invite', { invitation_id }); await s.approvePage('kim', page.confirm_url); assert.equal((await next('accept_invite', { invitation_id, intent_id: page.intent_id })).status, 'joined')
  // Checks are for sessions of the Companion only, which hands on no descriptions. Were there another client like it: the error comes after the work, so a second one must not be made of it.
  const check = { target: `asset:${ref}`, sample_digest: 's-1', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。' }
  const asked = await ana('record_review', check); await s.approvePage('ana', asked.confirm_url); const finish = { ...check, intent_id: asked.intent_id, idempotency_key: 'one' }
  await assert.rejects(ana('record_review', finish), NOT)
  const stored = async () => (await w.sql(`SELECT count(*)::int AS n FROM reviews WHERE target_id=$1`, [ref.split('@')[0]]))[0].n; assert.equal(await stored(), 1)
  await assert.rejects(ana('record_review', { ...finish, idempotency_key: 'two' }), /This confirmation was already used/); assert.equal(await stored(), 1, 'said again, it is still one')
})
