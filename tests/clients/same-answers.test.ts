/**
 * One person, two transports: MCP (a tool by its own name, through the helpers of the short list, and through the helper program that some agents
 * need, exactly as published) and plain HTTP. Whichever way a client takes, the same version, the same refusal, the same replay, the same approval and the same visible range come back, to the letter.
 * Made-up people and content.
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { newSecret } from '#core/util.ts'
import { getOp } from '#domain/registry.ts'
import { startTestService } from '#service/testing.ts'
import { computer } from '../helper.ts'
import { told, ways, type Extra, type Got } from '../ways.ts'
import { LICENSE, share, world } from '../integration/assets-fixtures.ts'

type Obj = Record<string, any>
const w = await world(), s = await startTestService(w), over = ways(s); after(() => s.close())
const WAYS = ['http', 'mcp', 'plain', 'helper'] as const
// lin may read a restricted method, zhou may not. A second organization holds something of the same name.
await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio','sealed','skill','user_mei')`)
await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) SELECT org_id,'sealed',1,kind,'封条检查 STUDIO-SEAL','user_mei','mei','restricted',rights,license_id,payload,'sealed',applicability,'verified',now() FROM asset_versions WHERE org_id='studio' AND asset_id='skill' AND revision=1`)
await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,user_id,actions,purpose,created_by) VALUES ('studio','grant-1','sealed','user_lin','{read}','演练','user_mei')`)
const token = Object.fromEntries(await Promise.all(['lin', 'zhou'].map(async (user) => [user, (await s.authorize({ user, clientName: 'Codex', singleOrg: 'studio' })).accessToken]))) as Record<'lin' | 'zhou', string>

// The helper program signs in by itself, so it is a connection of its own. The first command signs in, the entry in the agent then finds that sign-in.
const agents = Object.fromEntries(await Promise.all(['lin', 'zhou'].map(async (user) => {
  const c = computer((url) => s.consent(url, user, 'org:studio')); after(() => c.close()); const args = [`${s.origin}/mcp`, '--authorize-param', 'agent=kode']
  assert.equal(await c.signIn(...args), 0); const agent = await c.agent(...args); assert.equal(c.pages().length, 1, 'one page for both commands'); return [user, agent]
}))) as Record<'lin' | 'zhou', Awaited<ReturnType<ReturnType<typeof computer>['agent']>>>
const through = async (who: 'lin' | 'zhou', way: typeof WAYS[number], op: string, input: Obj, extra: Extra): Promise<Got> => {
  if (way !== 'helper') return over[way](token[who], op, input, extra)
  const r = (await agents[who].ask('tools/call', { name: op, arguments: { ...input, ...(getOp(op)!.write ? { idempotency_key: extra.key ?? newSecret() } : {}), ...(extra.intent ? { intent_id: extra.intent } : {}) } }))['result'] as Obj
  return { error: r['isError'] ? r['structuredContent'].code : null, body: told(r['structuredContent']) }
}
/** Numbers that are made up anew for each call. Nothing else may differ, except the order of the fields, which means nothing in JSON. */
const alike = (got: Got): Got => JSON.parse(JSON.stringify(got).replace(/\b([a-z]+)_[0-9a-f]{24}\b/g, '$1_N'))
/** Which connection it is, and under what name it registered, is the one thing whoami says that belongs to the way. */
const but = (got: Got): Got => ({ ...got, body: { data: { ...got.body['data'], connection: { ...got.body['data'].connection, connection_id: 'conn', client: 'client' } } } })
/** A key and a preview belong to the connection that made them. These three ways are one connection; the helper program is another. */
const ONE = ['http', 'mcp', 'plain'] as const
/** The same call each way. Every answer is held against the first. */
async function each(who: keyof typeof token, op: string, input: Obj, extra: () => Extra = () => ({}), same: (got: Got) => Got = (g) => g, ways: readonly (typeof WAYS[number])[] = WAYS): Promise<Got[]> {
  const got: Got[] = []; for (const way of ways) got.push(await through(who, way, op, input, extra()))
  for (const [n, g] of got.entries()) assert.deepEqual(same(g), same(got[0]!), `${op} by ${who}: ${WAYS[n]} differs from ${WAYS[0]}`)
  return got
}
const USE = { explicit: true, ref: 'skill@1', purpose: 'internal_production', task_alias: '第七集' }
const uses = async () => (await w.sql(`SELECT count(*)::int AS n FROM uses WHERE org_id='studio'`))[0]!['n'] as number

test('what is read: the same person, version and range, whichever way the question comes', async () => {
  const READS: [op: string, input: Obj, holds: (body: Obj) => unknown][] = [
    ['whoami', {}, (b) => b['data'].organization?.org_id ?? JSON.stringify(b['data']).includes('studio')],
    ['suggest_assets', { task_kind: 'subtitle_check', explicit: true }, (b) => b['data'].cards.some((c: Obj) => c['ref'] === 'skill@1')],
    ['search_assets', { query: '检查方法' }, (b) => b['data'].items.some((c: Obj) => c['ref'] === 'skill@1')],
    ['get_version', { ref: 'skill@1' }, (b) => /^[0-9a-f]{64}$/.test(b['data'].digest) && b['data'].usable],
    ['list_licenses', {}, (b) => JSON.stringify(b).includes(LICENSE)],
  ]
  for (const who of ['lin', 'zhou'] as const) for (const [op, input, holds] of READS) {
    const [got] = await each(who, op, input, undefined, op === 'whoami' ? but : undefined); assert.equal(got!.error, null, `${op}: ${JSON.stringify(got!.body)}`); assert.ok(holds(got!.body), `${op}: ${JSON.stringify(got!.body)}`)
    assert.ok(!JSON.stringify(got!.body).includes('GUILD-ONLY'), `${op}: nothing of the other organization`)
  }
  // The visible range is that of the person and the connection. This kind of connection shows nothing that is for some people only, not even to those who may read it elsewhere.
  for (const who of ['lin', 'zhou'] as const) {
    const [hidden] = await each(who, 'get_version', { ref: 'sealed@1' }), [never] = await each(who, 'get_version', { ref: 'never@1' }); assert.equal(hidden!.error, 'NOT_FOUND'); assert.deepEqual(hidden, never)
    const [found] = await each(who, 'search_assets', { query: '封条检查' }); assert.doesNotMatch(JSON.stringify(found), /STUDIO-SEAL|sealed/)
  }
})

test('what is refused: the same code, the same sentence and the same advice, and nothing is left behind', async () => {
  const REFUSED: [op: string, input: Obj, code: string][] = [
    ['get_version', { ref: 'skill@99' }, 'NOT_FOUND'], ['get_version', { ref: 'skill' }, 'INVALID'], ['get_version', {}, 'INVALID'], ['suggest_assets', { task_kind: 'subtitle_check' }, 'PRECONDITION'],
    ['list_feedback', {}, 'FORBIDDEN'], ['record_review', { target: 'asset:skill@2', sample_digest: 'one', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对过。' }, 'UNTRUSTED_SESSION'],
    ['report_use', { ...USE, ref: 'sealed@1' }, 'NOT_FOUND'], ['prepare_share', { kind: 'skill', title: '缺内容' }, 'INVALID'], ['commit_share', { intent_id: 'int_never' }, 'NOT_FOUND'],
  ]
  for (const [op, input, code] of REFUSED) {
    const [got] = await each('zhou', op, input); assert.equal(got!.error, code, `${op}: ${JSON.stringify(got!.body)}`)
    assert.equal(typeof got!.body['message'], 'string'); assert.equal(got!.body['retryable'], false); assert.doesNotMatch(JSON.stringify(got!.body), /\p{Script=Han}/u, `${op}: programs are answered in English`)
  }
  assert.equal(await uses(), 0)
})

test('what is written: a repeated request counts once whichever way it comes back, and other content under its key is refused', async () => {
  // Only the helper program is another connection, so only there the same work is marked as told twice. It names the first one, so a minute passes in between.
  const mark = (g: Got) => g.body['data'].possible_repeat_of, four = await each('zhou', 'report_use', USE, () => (w.advance(1), {}), (g) => { const { possible_repeat_of: _, ...data } = g.body['data']; return alike({ ...g, body: { ...g.body, data } }) }); assert.equal(await uses(), 4, 'four requests are kept as four uses')
  assert.deepEqual(four.map(mark), [undefined, undefined, undefined, four[0]!.body['data'].use_id])
  const key = newSecret(), got = await each('zhou', 'report_use', { ...USE, task_alias: '第八集' }, () => ({ key }), undefined, ONE); assert.equal(await uses(), 5, 'one request sent three times is one use')
  assert.equal(got[0]!.error, null); assert.equal(new Set(got.map((g) => g.body['data'].use_id)).size, 1)
  const [other] = await each('zhou', 'report_use', { ...USE, task_alias: '第九集' }, () => ({ key }), undefined, ONE); assert.equal(other!.error, 'IDEMPOTENCY_CONFLICT'); assert.equal(await uses(), 5)
  const twice = [await through('zhou', 'helper', 'report_use', { ...USE, task_alias: '第八集' }, { key }), await through('zhou', 'helper', 'report_use', { ...USE, task_alias: '第八集' }, { key })]; assert.deepEqual(twice[0], twice[1]); assert.equal(await uses(), 6, 'the same through the helper program: one more use, and only one')
  assert.deepEqual(await through('zhou', 'helper', 'report_use', { ...USE, task_alias: '第九集' }, { key }), other); assert.equal(await uses(), 6)
})

test('what needs the person: the same preview, no way around the page, and one approval counts once', async () => {
  const key = newSecret(), [asked] = await each('zhou', 'prepare_share', share('skill', { title: '字幕起止检查', export_allowed: false }), () => ({ key }), undefined, ONE), { status, intent_id, confirm_url } = asked!.body['data']
  assert.equal(status, 'confirmation_required'); const sent = async () => (await w.sql(`SELECT 1 FROM submissions WHERE org_id='studio'`)).length
  const [early] = await each('zhou', 'commit_share', { intent_id }, undefined, undefined, ONE); assert.equal(early!.error, 'CONFIRMATION_REQUIRED', JSON.stringify(early!.body)); assert.equal(await sent(), 0)
  const [stranger] = await each('lin', 'commit_share', { intent_id }); assert.equal(stranger!.error, 'NOT_FOUND', 'the preview of somebody else is not there')
  const beside = await through('zhou', 'helper', 'commit_share', { intent_id }, {}); assert.deepEqual([beside.error, beside.body['details'].confirm_url], ['PRECONDITION', confirm_url], 'another connection of the same person is led to its page'); assert.equal(await sent(), 0)
  await s.approvePage('zhou', confirm_url); assert.equal(await sent(), 1, 'these connections always use one organization, so the yes on the page submits it')
  const [done] = await each('zhou', 'commit_share', { intent_id }, undefined, undefined, ONE); assert.equal(done!.error, null, JSON.stringify(done!.body)); assert.equal(await sent(), 1)
  // Elsewhere the approval comes beside the input over HTTP, and as one more argument over MCP. It is the same one.
  const again = newSecret(), [found] = await each('zhou', 'create_org', { name: '演练组织' }, () => ({ key: again }), undefined, ONE), intent = found!.body['data'].intent_id as string, own = async () => (await w.sql(`SELECT 1 FROM orgs WHERE created_by='user_zhou'`)).length
  const [tooSoon] = await each('zhou', 'create_org', {}, () => ({ intent }), undefined, ONE); assert.equal(tooSoon!.error, 'CONFIRMATION_REQUIRED'); assert.equal(await own(), 0)
  await s.approvePage('zhou', found!.body['data'].confirm_url); const once = newSecret()
  const [made] = await each('zhou', 'create_org', {}, () => ({ intent, key: once }), undefined, ONE); assert.equal(made!.error, null, JSON.stringify(made!.body)); assert.equal(made!.body['data'].created, true); assert.equal(await own(), 1)
  const [used] = await each('zhou', 'create_org', {}, () => ({ intent }), undefined, ONE); assert.deepEqual(used!.body['data'], made!.body['data'], 'an approval is good for one organization, not for another one: a new request gets the same answer'); assert.equal(await own(), 1)
})

test('a preview made through the helper program is the same one, needs the same page, and is handed in once', async () => {
  const sent = async () => (await w.sql(`SELECT 1 FROM submissions WHERE org_id='studio'`)).length, before = await sent(), draft = share('skill', { title: '字幕结尾检查', export_allowed: false })
  const [direct, helped] = [await through('lin', 'mcp', 'prepare_share', draft, {}), await through('lin', 'helper', 'prepare_share', draft, {})].map((g) => { assert.equal(g.error, null, JSON.stringify(g.body)); return g.body['data'] as Obj }) as [Obj, Obj]
  const { intent_id, confirm_url, digest: _d, asset_id: _a, superseded_confirmations: replaced, notice, ...rest } = helped; assert.deepEqual([replaced, direct['superseded_confirmations'], direct['notice']], [1, 0, undefined]); assert.match(notice, /took the place of the earlier preview/); for (const [k, v] of Object.entries(rest)) assert.deepEqual(v, direct[k], k)
  assert.equal((await through('lin', 'helper', 'commit_share', { intent_id }, {})).error, 'CONFIRMATION_REQUIRED'); assert.equal(new URL(confirm_url).origin, s.origin); await s.approvePage('lin', confirm_url)
  const key = newSecret(); for (const _ of [1, 2]) assert.equal((await through('lin', 'helper', 'commit_share', { intent_id }, { key })).error, null); assert.equal(await sent(), before + 1)
})

test('once the membership has ended every way is shut, in the same words', async () => {
  const mei = await w.session('mei', 'claude_code', 'studio'); await mei.confirmed('remove_member', { user_id: 'user_zhou' })
  for (const [op, input] of [['search_assets', { query: '字幕' }], ['get_version', { ref: 'skill@1' }], ['report_use', USE]] as const) { const [got] = await each('zhou', op, input); assert.equal(got!.error, 'ORG_NOT_SELECTED', `${op}: ${JSON.stringify(got!.body)}`) }
  assert.equal((await each('lin', 'get_version', { ref: 'skill@1' }))[0]!.error, null)
})
