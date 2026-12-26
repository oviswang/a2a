/**
 * ORG_LEARNING=off, the operator's switch for what organization learning adds: it stops new work and nothing else. The operations it is for come
 * later, so stand-ins take their places: one that is new work altogether, one with some inputs only, one that takes something back, one that reads.
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { execute } from '#core/execute.ts'
import { defineOp, type Op } from '#core/types.ts'
import { newId } from '#core/util.ts'
import { previewStep, previewSteps, takeStep } from '#domain/act.ts'
import { allOps, describeOps, getOp } from '#domain/registry.ts'
import { startTestService } from '#service/testing.ts'
import { sweepExpired } from '../../apps/service/jobs.ts'
import { rejects, world, type Session } from '../harness.ts'
import { ways } from '../ways.ts'

/** What belongs to the switch today: true for an operation that is new work altogether, 'some' for one that is with some inputs. A package that adds one puts it here too. */
const NEW_WORK: Record<string, true | 'some'> = { leave_question: true, handle_question: 'some', record_follow_up: 'some', give_feedback: 'some' }

const text = { type: 'string', maxLength: 200 }, output = { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'string' } } }, doc = { output, example: { input: {}, data: { id: 'q-1' } } }
const input = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, properties, required: Object.keys(properties) })
const [title, reads] = [getOp('prepare_share')!.title, getOp('list_issues')!.title]
const done: unknown[] = [], act = async (_: unknown, i: unknown) => { done.push(i); return { id: 'q-1' } }
const [leave, handle, takeBack, list] = describeOps([
  defineOp<any, any>({ name: 'stand_in_leave', title, description: 'Leaves a zebra note for the organization.', input: input({ text }), scope: 'org', write: true, orgLearning: true, confirm: async (_, i) => ({ preview: { 原文: i.text } }), handler: act }),
  defineOp<any, any>({ name: 'stand_in_handle', title, description: 'Handles a zebra note.', input: input({ action: text }), scope: 'org', write: true, allow: ['maintainer'], sensitive: true, page: () => 'people', orgLearning: (i) => i['action'] !== 'erase', confirm: async (_, i) => ({ preview: { 原文: i.action } }), handler: act }),
  defineOp<any, any>({ name: 'stand_in_withdraw', title, description: 'Takes back a zebra note.', input: input({}), scope: 'org', write: true, allowWhenPaused: true, handler: act }),
  defineOp<any, any>({ name: 'stand_in_list', title: reads, description: 'Lists every zebra note.', input: input({}), scope: 'org', write: false, handler: act }),
], { stand_in_leave: doc, stand_in_handle: doc, stand_in_withdraw: doc, stand_in_list: doc }, { adds: ['stand_in_leave'], changes: ['stand_in_handle'], removes: ['stand_in_withdraw'] }) as Op[] as [Op, Op, Op, Op]

const w = await world(); delete w.env.orgLearning
const s = await startTestService(w, { ops: [...allOps, leave, handle, takeBack, list] }); after(() => s.close())
await w.join('ana', 'studio', ['member', 'maintainer'])
const [lin, ana] = [await w.session('lin', 'claude_code', 'studio'), await w.session('ana', 'claude_code', 'studio')]
const run = (who: Session, op: Op, given: unknown = {}, intentId?: string) => execute(w.env, who.principal, op, given, { idempotencyKey: newId('key'), intentId }).then((r) => r.data)
const off = async (work: () => Promise<unknown>) => { w.env.orgLearning = 'off'; try { await work() } finally { delete w.env.orgLearning } }
const refused = async (p: Promise<unknown>) => { const e = await rejects(p, 'UNAVAILABLE'); assert.deepEqual([e.message, e.retryable, e.details], ['这项功能目前关闭，这次没有执行。', false, { reason: 'org_learning_off' }]) }
const ran = async (work: () => Promise<unknown>): Promise<number> => { const n = done.length; await work(); return done.length - n }
const kept = async () => w.sql(`SELECT (SELECT count(*) FROM confirmations)::int AS previews, (SELECT count(*) FROM audit_log)::int AS lines, (SELECT count(*) FROM idempotency)::int AS keys`)

test('what belongs to the switch is this list and nothing else', () => {
  assert.deepEqual(Object.fromEntries(allOps.filter((o) => o.orgLearning).map((o) => [o.name, o.orgLearning === true ? true : 'some'])), NEW_WORK)
  // Joining, looking up, sharing and everything that reads, takes back or exports works as it did.
  for (const n of ['accept_invite', 'suggest_assets', 'search_assets', 'get_version', 'report_use', 'prepare_share', 'commit_share', 'cancel_share', 'withdraw_submission', 'my_feedback_receipts', 'request_export', 'leave_org', 'revoke_access']) assert.equal(getOp(n)!.orgLearning, undefined, n)
})

test('off: new work is refused and leaves nothing behind; reading and taking back go on; on again, all of it works', async () => {
  assert.equal(await ran(async () => { const c = await run(lin, leave, { text: '虚构的问题' }); await lin.approve(c.intent_id); await run(lin, leave, {}, c.intent_id) }), 1, 'on unless it is said')
  await off(async () => {
    const was = await kept(); await refused(run(lin, leave, { text: '虚构的问题' })); await refused(run(ana, handle, { action: 'claim' })); assert.deepEqual(await kept(), was)
    assert.equal(await ran(async () => { await run(lin, takeBack); await run(lin, list); const c = await run(ana, handle, { action: 'erase' }); await ana.approve(c.intent_id); await run(ana, handle, {}, c.intent_id) }), 3)
    // Whoever may not do it hears that, as always, and an ordinary connection is not sent to a page that would refuse it.
    await rejects(run(lin, handle, { action: 'claim' }), 'FORBIDDEN'); const plain = await w.connect('ana', 'codex', { singleOrg: 'studio' })
    await refused(run(plain, handle, { action: 'claim' })); await rejects(run(plain, handle, { action: 'erase' }), 'UNTRUSTED_SESSION')
    // It has its own reason beside the pause of the organization, and does not open what that holds back.
    await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`)
    try { await refused(run(lin, leave, { text: 'x' })); await run(lin, takeBack); assert.equal((await rejects(run(ana, handle, { action: 'erase' }), 'UNAVAILABLE')).details!['reason'], 'org_writes_paused') } finally { await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`) }
  })
  assert.equal((await run(ana, handle, { action: 'claim' })).status, 'confirmation_required')
})

test('off: what a person approved before is not carried out, whatever is sent along, and its text is erased when its time is over', async () => {
  const asked = [await run(lin, leave, { text: '开关之前的虚构原文' }), await run(ana, handle, { action: 'claim' })] as const; await lin.approve(asked[0].intent_id); await ana.approve(asked[1].intent_id)
  const texts = async () => (await w.sql('SELECT payload FROM confirmations WHERE id=ANY($1) AND payload IS NOT NULL', [asked.map((c) => c.intent_id)])).length
  await off(async () => {
    assert.equal(await ran(async () => { await refused(run(lin, leave, {}, asked[0].intent_id)); for (const given of [{}, { action: 'erase' }, { action: 'claim' }]) await refused(run(ana, handle, given, asked[1].intent_id)) }), 0)
    await sweepExpired(w.env); assert.equal(await texts(), 2, 'a refusal takes nothing away: switched on again in time, the approval still holds')
  })
  assert.equal(await ran(() => run(ana, handle, {}, asked[1].intent_id)), 1)
  await off(async () => { w.advance(11); await sweepExpired(w.env); assert.equal(await texts(), 0) })
})

test('an ordinary connection that sends an intent along is still told the page for this very item', async () => {
  const plain = await w.connect('ana', 'codex', { singleOrg: 'studio' })
  for (const intent of [undefined, 'intent_of_nobody']) assert.equal((await rejects(run(plain, getOp('approve_version')! as Op, { ref: 'skill@1', reason: 'x' }, intent), 'UNTRUSTED_SESSION')).details!['page'], 'https://a2a.test/do/version/skill@1')
})

test("off: the person's own pages refuse the same step in the same words, in both languages", async () => {
  // What the pages of questions do then is in question-pages.test.ts. Here another step is lent to the switch.
  const op = getOp('assign_maintainer')! as Op, given = { type: 'asset', id: 'subtitle-check', user_id: 'user_ana' }, once = () => ({ seen: 'x', once: newId('once') })
  const b = s.browser('mei'); await b.signedIn(await b.open('/login'), 'mei')
  const form = async (lang: string) => {
    const page = await b.open('/do/people', { headers: { 'accept-language': lang } }), csrf = /name="csrf" value="([^"]+)"/.exec(page.text)?.[1] ?? assert.fail('no form')
    return b.open('/do/people/studio', { method: 'POST', headers: { 'accept-language': lang }, body: new URLSearchParams({ csrf, step: 'assign', 'to:asset:subtitle-check': 'user_ana' }) })
  }
  op.orgLearning = true
  try {
    const code = async (p: Promise<unknown>) => p.then(() => null, (e) => [e.code, e.details?.reason ?? null]), told = ['UNAVAILABLE', 'org_learning_off']
    const all = async () => [await code(previewStep(w.env, 'user_mei', 'studio', 'assign_maintainer', given)), await code(previewSteps(w.env, 'user_mei', 'studio', 'assign_maintainer', [given])), await code(takeStep(w.env, 'user_mei', 'studio', 'assign_maintainer', given, once()))]
    assert.ok((await all()).every((x) => x?.[1] !== 'org_learning_off'))
    await off(async () => {
      assert.deepEqual(await all(), [told, told, told])
      const [zh, en] = [await form('zh-CN'), await form('en')]; assert.match(zh.text, /这项功能目前关闭，这次没有执行。/); assert.match(en.text, /This is switched off at the moment\. This call did nothing\./)
    })
  } finally { delete op.orgLearning }
})

test('over HTTP and MCP: the tool lists stay as they are, the call says that it is switched off, and find_tools does not lead there', async () => {
  const c = await s.authorize({ user: 'lin', clientName: 'Codex', singleOrg: 'studio' }), way = ways(s)
  const rpc = async (method: string, params: object) => (await (await fetch(`${s.origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${c.accessToken}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json() as any).result
  const names = async () => (await rpc('tools/list', {})).tools.map((t: any) => t.name) as string[], find = async (query?: string) => (await rpc('tools/call', { name: 'find_tools', arguments: { ...(query ? { query } : {}) } })).structuredContent.data
  const offers = async () => /a question to leave/.test((await rpc('tools/list', {})).tools.find((t: any) => t.name === 'find_tools')?.description)
  const shown = async () => { const [some, exact] = [await find('zebra note'), await find('stand_in_leave')]; return { some: some.matches.map((m: any) => m.name).sort(), exact: exact.matches[0].name, anywhere: JSON.stringify([await find(), some, exact]).includes('stand_in_leave') } }
  const call = { http: () => s.http(c.accessToken, 'stand_in_leave', { input: { text: 'x' } }, { 'idempotency-key': newId('key') }), mcp: () => rpc('tools/call', { name: 'stand_in_leave', arguments: { text: 'x', idempotency_key: newId('key') } }),
    plain: () => rpc('tools/call', { name: 'run_change_tool', arguments: { tool: 'stand_in_leave', arguments_json: JSON.stringify({ text: 'x', idempotency_key: newId('key') }) } }) }
  try {
    for (const list of ['short', 'full'] as const) {
      w.env.toolList = list; const listed = await names(), usual = (await way.mcp(c.accessToken, 'search_assets', { query: '字幕' })).body
      assert.equal(listed.includes('stand_in_leave'), list === 'full'); assert.deepEqual(await shown(), { some: ['stand_in_handle', 'stand_in_leave', 'stand_in_withdraw'], exact: 'stand_in_leave', anywhere: true })
      assert.equal((await call.mcp()).structuredContent.data.status, 'confirmation_required'); assert.equal(await offers(), list === 'short')
      await off(async () => {
        assert.deepEqual(await names(), listed, 'clients keep the list'); assert.equal(await offers(), false, 'no word of what it would not lead to'); const now = await shown()
        assert.deepEqual([now.some, now.anywhere], [['stand_in_handle', 'stand_in_list', 'stand_in_withdraw'], false]); assert.notEqual(now.exact, 'stand_in_leave')
        const answers = [(await call.http()).body, (await call.mcp()).structuredContent, (await call.plain()).structuredContent]
        for (const a of answers) assert.deepEqual([a.code, a.message, a.retryable, a.details], ['UNAVAILABLE', 'This is switched off at the moment. This call did nothing.', false, { reason: 'org_learning_off' }])
        assert.deepEqual((await way.mcp(c.accessToken, 'search_assets', { query: '字幕' })).body, usual)
      })
    }
  } finally { delete w.env.toolList }
})
