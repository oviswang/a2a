/**
 * The way of one method from hand to hand, SYNTHETIC: every person, client, sample and receipt is invented, and nobody's judgment is tested here.
 * lin shares, kim checks, bo uses it without being told that it exists, eve records, lin goes, chen takes over. Everybody works over native
 * MCP as an ordinary client has it, and decides on the pages. Only connecting the business system and changing a maintainer who is still
 * there need the trusted session of an owner.
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { startTestService, type Page } from '#service/testing.ts'
import { drainOutbox } from '#domain/worker.ts'
import { getOp } from '#domain/registry.ts'
import { world } from '../harness.ts'
import { ways, type Got } from '../ways.ts'
import { connect, deliver, send, EVENT, type Connector } from './business.kit.ts'

type Obj = Record<string, any>
const w = await world(), s = await startTestService(w), over = ways(s); after(() => s.close())
for (const u of ['eve', 'bo', 'chen']) await w.person(u)
const org = (await (await w.connect('eve')).confirmed('create_org', { name: '字幕小组（虚构）' })).org_id as string
const owner = await w.session('eve', 'claude_code', org); await w.join('lin', org, ['member', 'maintainer']); await w.join('kim', org, ['member', 'maintainer'])

/* ---------- people: a browser of their own, and the client they already have ---------- */
const main = (p: Page): string => /<main>([\s\S]*)<\/main>/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a page`)
const page = async (user: string, path: string): Promise<Page> => { const b = s.browser(user); await b.signedIn(await b.open('/login'), user); return b.open(path) }
/** One button, with what the person writes or ticks. */
async function press(user: string, on: Page, name: string, value: string, fields: Obj = {}): Promise<Page> {
  const form = [...main(on).matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)].find((f) => f[2]!.includes(`name="${name}" value="${value}"`)) ?? assert.fail(main(on))
  const kept = [...form[2]!.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m): [string, string] => [m[1]!, m[2]!])
  const done = await s.browser(user).open(new URL(/action="([^"]+)"/.exec(form[1]!)?.[1] ?? on.url, on.url).href, { method: 'POST', body: new URLSearchParams([...kept, ...Object.entries(fields), [name, value]]) })
  assert.equal(done.status, 200, main(done)); return done
}
const client = async (user: string, clientName: string, autoLookup = false, singleOrg = org) => { const { accessToken } = await s.authorize({ user, clientName, singleOrg, autoLookup }); return (op: string, input: Obj = {}, extra = {}) => over.plain(accessToken, op, input, extra) }
type Client = Awaited<ReturnType<typeof client>>
const ok = (got: Got): Obj => { assert.equal(got.error, null, JSON.stringify(got.body)); return got.body['data'] }
const no = (got: Got, code: string): Obj => { assert.equal(got.error, code, JSON.stringify(got.body)); return got.body }
/** Prepared, read and approved on the page by the person, then sent. */
async function send_in(by: Client, user: string, op: string, input: Obj): Promise<string> {
  const p = ok(await by(op, input)); assert.equal(p['status'], 'confirmation_required'); assert.deepEqual(p['preview'].not_ready, [])
  no(await by('commit_share', { intent_id: p['intent_id'] }), 'CONFIRMATION_REQUIRED'); await s.approvePage(user, p['confirm_url'])
  return ok(await by('commit_share', { intent_id: p['intent_id'] }))['submission_id']
}
const MET = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`point:${n}`, 'pass']))
/** Accepted, checked on another sample and approved, by somebody who wrote none of it. Returns the version. */
async function takes(user: string, submission: string, sample: string): Promise<string> {
  const accepted = await press(user, await page(user, `/do/proposal/${submission}`), 'decision', 'accept', { reason: '步骤和例外都写清楚了' }), ref = /\/do\/version\/([^/]+)\//.exec(accepted.url)?.[1] ?? assert.fail(accepted.url)
  assert.match(main(await press(user, accepted, 'step', 'both', { ...MET, verdict: 'pass', blind: 'yes', holdout: 'yes', sample, reasons: '重叠都找到了，左右并排的双语没有误报。' })), /已登记检查并批准/); return ref
}
const n = async (table: string, where = 'true') => (await w.sql(`SELECT count(*)::int AS n FROM ${table} WHERE org_id=$1 AND ${where}`, [org]))[0]!['n'] as number
/** What a client does by itself, when all it has is the goal: one short name, the first card that fits, and that version. */
async function finds(by: Client, asked: Obj = {}): Promise<Obj> {
  const [card] = ok(await by('suggest_assets', { task_kind: 'subtitle-overlap', language: 'zh', ...asked }))['cards']; assert.ok(card, 'nothing was found')
  return ok(await by('get_version', { ref: card.ref }))
}

const EXCEPTION = '同一时刻左右并排的双语字幕是允许的，不算重叠。'
const METHOD = { kind: 'skill', title: '找出重叠的字幕', audience: 'org', payload: { inputs: '一份字幕文件', steps: `按开始时间排序，相邻两条同时在画面上就记下编号。${EXCEPTION}`, outputs: '重叠的字幕编号' },
  details: { goal: '成片里不再有意外重叠的字幕', template_rev: '1', input_schema: { type: 'string' }, output_schema: { type: 'array' }, search_words: ['上一句还没消失'] }, applicability: { task_kinds: ['subtitle_overlap'], languages: ['zh'], markets: ['CN'] } }
const soon = (hours: number) => new Date(+w.clock + hours * 3600_000).toISOString()
const day = { rule_version: 'rules@1', arms: ['agent'], observe_from: soon(-1), observe_until: soon(240), synthetic: true }
const PIECE = { project: 'drama', revision: 1 }

/** From the link to a connected client: one tap, and an answer of their own to automatic lookup. */
async function joins(user: string, level: 'member' | 'maintainer', clientName: string, autoLookup: boolean): Promise<Client> {
  const asked = await press('eve', await page('eve', `/do/invite/${org}`), 'step', 'invite', { email: `${user}@demo.invalid`, level, days: '3' }), link = /\/do\/join\/inv_\w+/.exec(main(await press('eve', asked, 'step', 'confirm')))?.[0] ?? assert.fail('no link')
  assert.match(main(await press(user, await page(user, link), 'answer', 'join')), /你已加入/); return client(user, clientName, autoLookup)
}
let method = '', eve: Client, kim: Client, bo: Client, lin: Client, chen: Client
const summary = async (experiment_id: string) => { const [a] = ok(await eve('pilot_summary', { experiment_id }))['arms']; return { delivered: a.delivery.passed, of: a.delivery.total, proven: a.proven_reuse.passed, rate: a.proven_reuse.rate, not_counted: a.not_counted } }

test('SYNTHETIC from A to B: found from the goal alone, used under its exception, judged by a third person', async () => {
  lin = await client('lin', 'Claude Code'); eve = await client('eve', 'Claude Code'); kim = await client('kim', 'Codex')
  const submission = await send_in(lin, 'lin', 'prepare_share', METHOD)
  assert.doesNotMatch(main(await page('lin', `/do/proposal/${submission}`)), /value="accept"/, 'nobody accepts their own'); method = await takes('kim', submission, '样片乙（虚构）')
  await owner.call('assign_maintainer', { type: 'asset', id: method.split('@')[0], user_id: 'user_lin' })                      // lin goes on looking after it, until he goes

  bo = await joins('bo', 'member', 'Codex', true)
  // Registered before anybody begins, also the one that will come to nothing. Whoever does the work is not told of a method.
  ok(await eve('register_experiment', { experiment_id: 'first', purpose: 'reuse', ...day }))
  for (const [opportunity_id, sample_alias] of [['bo-1', 'clip-c'], ['bo-2', 'clip-d']]) ok(await eve('register_opportunity', { experiment_id: 'first', opportunity_id, arm: 'agent', user: 'bo', method: `asset:${method}`, sample_alias, task_class: 'subtitle_overlap', deadline: soon(48) }))
  w.advance(1)

  const read = await finds(bo); assert.equal(read['ref'], method); assert.equal(read['usable'], true); assert.ok(read['payload'].steps.includes(EXCEPTION), 'the exception comes with the method'); assert.ok(read['license'].purposes.includes('internal_production'))
  assert.equal(await n('uses'), 0, 'reading is not using')
  const use = { ref: method, purpose: 'internal_production', task_alias: 'subtitle_overlap', delivery: { ...PIECE, delivery_id: 'clip-c' } }, key = 'the-same-request'
  no(await bo('report_use', use), 'PRECONDITION')                                                                             // which delivery it went into is asked each time
  const used = ok(await bo('report_use', { ...use, explicit: true }, { key })); assert.deepEqual(ok(await bo('report_use', { ...use, explicit: true }, { key })), used); assert.equal(await n('uses'), 1)

  const passed = { experiment_id: 'first', opportunity_id: 'bo-1', outcome: 'passed', author_help: false, completed_at: soon(0), blind: true, use_id: used['use_id'] }
  no(await bo('record_result', passed), 'PRECONDITION'); no(await lin('record_result', passed), 'PRECONDITION')               // neither whoever did it nor whoever wrote the method
  assert.equal(ok(await kim('record_result', passed))['reviewed_by_caller'], true)
  // What the observer and bo saw together on his own screen afterwards. The service knows nothing of a lookup that found nothing.
  ok(await eve('record_result', { experiment_id: 'first', opportunity_id: 'bo-2', outcome: 'not_found', author_help: false, reason: 'wrong_kind: 用了 video_check' }))
  assert.deepEqual(await summary('first'), { delivered: 1, of: 2, proven: 0, rate: null, not_counted: { not_found: 1 } }, 'without a receipt nothing is proven, and what failed stays in the count')
})

let business: Connector
test('SYNTHETIC receipts of the business: twice, out of order, corrected and withdrawn, each piece counts once and by its last word', async () => {
  business = await connect(w, owner, { projects: { story: PIECE.project } })
  const says = async (event_id: string, source_revision: number, status: string) => { const r = await send(w, business, { ...EVENT, event_id, delivery_id: 'clip-c', source_revision, status }); await drainOutbox(w.env); return r.status }
  const proven = async () => (await summary('first')).proven
  assert.deepEqual(await Promise.all([says('r-1', 1, 'accepted'), says('r-1', 1, 'accepted')]), [202, 202]); assert.equal(await n('receipt_events'), 1); assert.deepEqual(await summary('first'), { delivered: 1, of: 2, proven: 1, rate: 0.5, not_counted: { not_found: 1 } })
  assert.equal(await says('r-3', 3, 'rejected'), 202); assert.equal(await proven(), 0, 'corrected')
  assert.equal(await says('r-2', 2, 'accepted'), 202); assert.equal(await proven(), 0, 'what was said earlier and arrives later changes nothing')
  assert.equal(await says('r-4', 4, 'accepted'), 202); assert.equal(await proven(), 1)
  assert.equal(await says('r-5', 5, 'withdrawn'), 202); assert.deepEqual(await summary('first'), { delivered: 0, of: 2, proven: 0, rate: null, not_counted: { not_found: 1, receipt_not_accepted: 1 } })
  assert.equal(await says('r-6', 6, 'accepted'), 202); assert.equal(await proven(), 1); assert.equal((await owner.call('get_deliveries')).deliveries.length, 1)
})

test('SYNTHETIC A is gone, his other organization is not, and C, who never met him, carries on', async () => {
  const guild = await client('lin', 'Claude Code', false, 'guild'); await press('eve', await press('eve', await page('eve', '/do/people'), 'step', 'remove', { member: 'user_lin' }), 'step', 'confirm')
  for (const [op, input] of [['suggest_assets', { task_kind: 'subtitle_overlap', explicit: true }], ['search_assets', { query: '字幕' }], ['get_version', { ref: method }], ['get_my_contributions', {}]] as const) { const said = no(await lin(op, input), 'ORG_NOT_SELECTED'); assert.doesNotMatch(JSON.stringify(said), /重叠|字幕小组/) }
  assert.equal((await page('lin', `/do/version/${method}/${org}`)).status, 404); assert.match(ok(await guild('get_version', { ref: 'skill@1' }))['title'], /GUILD-ONLY/)
  assert.equal((await finds(bo))['ref'], method, 'whoever stays goes on using it')

  chen = await joins('chen', 'maintainer', 'Claude Code', true); assert.match(main(await press('eve', await press('eve', await page('eve', '/do/people'), 'step', 'assign', { [`to:asset:${method.split('@')[0]}`]: 'user_chen' }), 'step', 'confirm')), /现在由新的维护人维护/)
  assert.equal((await w.sql('SELECT maintainer_id FROM assets WHERE org_id=$1 AND asset_id=$2', [org, method.split('@')[0]]))[0]!['maintainer_id'], 'user_chen')
  ok(await eve('register_experiment', { experiment_id: 'takeover', ...day, purpose: 'handoff' })); ok(await eve('register_opportunity', { experiment_id: 'takeover', opportunity_id: 'chen-1', arm: 'agent', user: 'chen', method: `asset:${method}`, sample_alias: 'clip-e', task_class: 'subtitle_overlap', deadline: soon(48) })); w.advance(1)
  const read = await finds(chen); assert.equal(read['ref'], method); assert.ok(read['payload'].steps.includes(EXCEPTION))
  // By itself her client may only record the version. For a receipt to find it, she says which piece it went into, and hands on that number.
  const use = { ref: method, purpose: 'internal_production', task_alias: 'subtitle_overlap' }; ok(await chen('report_use', use))
  const { use_id } = ok(await chen('report_use', { ...use, explicit: true, delivery: { ...PIECE, delivery_id: 'clip-e' } }))
  ok(await kim('record_result', { experiment_id: 'takeover', opportunity_id: 'chen-1', outcome: 'passed', author_help: false, completed_at: soon(0), use_id }))
  const m = ok(await eve('learning_metrics', { experiment_id: 'takeover' })); assert.deepEqual([m['synthetic'], m['passed'], m['total']], [true, 1, 1])
  assert.equal((await summary('takeover')).rate, null, 'no receipt yet, so nothing is claimed'); await deliver(w, business, { event_id: 'r-e', delivery_id: 'clip-e' }); assert.deepEqual(await summary('takeover'), { delivered: 1, of: 1, proven: 1, rate: 1, not_counted: {} })
})

let two = ''
test('SYNTHETIC the next day, in a new conversation: the newest approved version, and quiet for whoever wants it quiet', async () => {
  const change = { baseline_ref: method, payload: { ...METHOD.payload, steps: `${METHOD.payload.steps}首尾相接也不算重叠。` }, details: METHOD.details, applicability: METHOD.applicability, counterexample: { input: '上一句 0 到 1000，下一句 1000 到 1800', expected: '不报告', observed: '报告了重叠' }, expected_change: '首尾相接不再误报', rollback_when: '真正的重叠漏报时', regression_refs: [], rollback_ref: method }
  const submission = await send_in(bo, 'bo', 'propose_change', change); assert.equal((await finds(bo))['ref'], method, 'nothing changes before it was checked')
  two = await takes('chen', submission, '样片己（虚构）'); assert.equal(two, `${method.split('@')[0]}@2`)
  w.advance(24 * 60)
  const again = await client('bo', 'Codex', true), read = await finds(again); assert.equal(read['ref'], two); assert.ok(read['payload'].steps.includes(EXCEPTION), 'the new version kept the exception')
  const past = ok(await again('get_version', { ref: method })); assert.deepEqual([past['ref'], past['newer_version'].ref], [method, two], 'work that began with the first one is told, not switched')
  const quiet = await client('bo', 'Claude Code'); no(await quiet('suggest_assets', { task_kind: 'subtitle_overlap' }), 'PRECONDITION'); assert.equal((await finds(quiet, { explicit: true }))['ref'], two, 'another client is the same person, with the same methods and an agreement of its own')
})

test('SYNTHETIC stopped in the middle of the work: said once, nothing put in its place, and what was done stays on record', async () => {
  const at = await client('bo', 'Codex', true), before = await n('uses'); await finds(at)
  ok(await chen('suspend_version', { ref: two, reason: 'critical_failure' }))
  assert.deepEqual(no(await at('report_use', { explicit: true, ref: two, purpose: 'internal_production', task_alias: 'subtitle_overlap' }), 'PRECONDITION')['details'], { reason: 'version_stopped' }); assert.equal(await n('uses'), before)
  assert.deepEqual(ok(await at('suggest_assets', { task_kind: 'subtitle_overlap', language: 'zh' }))['cards'], [], 'the earlier version is not slipped in')
  const going = ok(await at('suggest_assets', { task_kind: 'subtitle_overlap', language: 'zh', in_progress_ref: two })); assert.match(JSON.stringify(going), /"blocked":true/)
  assert.deepEqual(await w.sql(`SELECT ref_rev FROM uses WHERE org_id=$1 AND user_id='user_bo'`, [org]), [{ ref_rev: 1 }], 'the first piece keeps the version it was made with')
})

test('SYNTHETIC five invented scenes: read blind first, then held against what really happened', async () => {
  const { synthetic, cases } = JSON.parse(readFileSync(new URL('../../reference/fixtures/story-dev.json', import.meta.url), 'utf8')) as { synthetic: boolean; cases: Record<'id' | 'visible' | 'state' | 'expected' | 'action', string>[] }; assert.ok(synthetic); assert.equal(cases.length, 5)
  const later = cases.map((c) => `${c.id}：${c.state}。${c.expected}：${c.action}`), hidden = cases.flatMap((c) => [c.state, c.expected, c.action])
  const unspoiled = (x: unknown) => { for (const h of hidden) assert.ok(!JSON.stringify(x).includes(h), `told too early: ${h}`) }
  const flow = { kind: 'workflow', title: '连续性盲读', audience: 'org', applicability: { task_kinds: ['continuity_check'], languages: ['zh'], markets: ['CN'] }, payload: { sequence: '先只看台词，写下判断，再核对实际状态', human_gate: '判断由本人写下', recovery: '判断没有写全时，回到台词重读' },
    details: { ordered_steps: [{ id: 'read', action: '只看台词，逐条判断' }, { id: 'judge', action: '写下判断', confirm: '五条都有自己的判断', by: '检查人' }, { id: 'state', action: later.join('\n'), reveal_after: 'judge' }], required_checks: ['judge'], resume_point: 'read' } }
  const ref = await takes('kim', await send_in(chen, 'chen', 'prepare_share', flow), '样片庚（虚构）'), at = await client('bo', 'Codex', true)
  const [card] = ok(await at('suggest_assets', { task_kind: 'continuity_check', language: 'zh' }))['cards']; assert.equal(card.ref, ref); unspoiled(card)
  unspoiled(ok(await at('get_version', { ref }))); for (const query of ['转场后', '钥匙', cases[1]!.expected]) unspoiled(ok(await at('search_assets', { query })))
  // Saying that it was checked opens nothing. Only the check recorded for this use does, and only for the step behind it.
  const said = ok(await at('check_workflow', { ref, next_step: 'state', confirmed: ['judge'] })); unspoiled(said); assert.equal(said['revealed'], undefined)
  const { use_id, checks_to_record } = ok(await at('report_use', { explicit: true, ref, purpose: 'internal_production', task_alias: 'continuity_check' })); assert.deepEqual(checks_to_record.map((c: Obj) => c['check']), ['judge'])
  const early = ok(await at('check_workflow', { ref, next_step: 'state', use_id })); unspoiled(early); assert.equal(early['can_continue'], false);
  ok(await at('record_checkpoint', { use_id, ref, step_id: 'judge', basis: '五条判断都已写在自己的记录里' }))
  const open = ok(await at('check_workflow', { ref, next_step: 'state', use_id })), text = open['revealed'][0].action as string; assert.equal(open['can_continue'], true); assert.equal(text, later.join('\n'))
  // What the invented answers ask for arrives word for word: the fair question stays, the lost state goes to the technical check, and where nothing is known nothing is made up.
  for (const [id, words] of [['DEV02', /合理追问：保留问题/], ['DEV03', /状态异常：提交轨迹和最小复现，先修状态/], ['DEV04', /保留悬念/], ['DEV05', /证据不足：标记待核实/]] as const) assert.match(text.split('\n').find((l) => l.startsWith(id))!, words)
})

test('SYNTHETIC having used something yesterday gives no right to it today', async () => {
  const at = await client('bo', 'Codex', true); assert.equal(ok(await at('get_version', { ref: method }))['ref'], method)
  const [{ license_id }] = await w.sql(`SELECT license_id FROM asset_versions WHERE org_id=$1 AND asset_id=$2`, [org, method.split('@')[0]]) as [Obj]; await (await w.session('eve', 'claude_code', org)).call('manage_license', { action: 'revoke', license_id })
  no(await at('get_version', { ref: method }), 'NOT_FOUND'); assert.deepEqual(ok(await at('suggest_assets', { task_kind: 'subtitle_overlap' }))['cards'], []); no(await at('report_use', { ref: method, purpose: 'internal_production', task_alias: 'subtitle_overlap' }), 'NOT_FOUND')
})

test('why a task came to nothing has the same few words for whoever records it and in the instructions for the observer', () => {
  const WHY = ['not_triggered', 'wrong_kind', 'not_found', 'version_unusable', 'misused', 'receipt_missing', 'unknown'], said = getOp('record_result')!.description, guide = readFileSync(new URL('../../reports/handoff.md', import.meta.url), 'utf8')
  const list = /begin reason with ([^.]+)\./.exec(said)?.[1] ?? assert.fail(said); assert.deepEqual(list.match(/[a-z]+(?:_[a-z]+)+|misused|unknown/g), WHY); assert.ok(said.length <= 1000, String(said.length))
  assert.deepEqual([...guide.matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1]), WHY)
})
