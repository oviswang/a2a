/** The day of the person who wrote issue 1, from the first two pieces to the next morning: the agent over MCP, the person on the pages. Made-up people and content. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { startTestService, type Page } from '#service/testing.ts'
import { sweepExpired } from '#service/jobs.ts'
import { world } from '../harness.ts'
import { complete, share } from './assets-fixtures.ts'
import { main, no, ok, walk, type Client } from './walk.kit.ts'

type Obj = Record<string, any>
const w = await world(), s = await startTestService(w); after(() => s.close())
w.env.orgLearning = 'on'
const { page, press, client, MET } = walk(s, 'studio'), MINE = { ...MET, rubric: 'judgment@1', verdict: 'pass', blind: 'yes', holdout: 'yes', reasons: '重叠都找到了。' }
const known = (title: string, more: Obj = {}) => share('knowledge', { title, export_allowed: false, ...more })
const HERE = { license_id: 'org-internal', origin: undefined }
const own = (c: Obj) => `${c['intent_id']}.${c['digest']}`, words = (p: Page): string => main(p).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
const states = async (by: Client): Promise<Obj> => Object.fromEntries((ok(await by('list_submissions'))['previews'] as Obj[]).map((p) => [p['intent_id'], p['state']]))
/** The ticks that the person sets on the page they are on, and the button of that group; or the button at one text. */
const hand_in = (user: string, on: Page, name: 'yes' | 'refuse', these: Obj[]): Promise<Page> => {
  for (const c of these) assert.ok(on.text.includes(`name="${name}" value="${own(c)}"`), `${c['intent_id']} is not offered`)
  return s.browser(user).open('/confirm', { method: 'POST', body: new URLSearchParams([['csrf', /name="csrf" value="([^"]+)"/.exec(on.text)![1]!], ...these.map((c): [string, string] => [name, own(c)])]) })
}

test('two pieces, one forgotten, the tab lost, the next morning: nothing is lost, and person and agent know at every step how it stands', async () => {
  await w.join('ana', 'studio'); const agent = await client('ana', 'Claude Code')
  // Something is missing: the agent learns it before anybody is asked.
  const { statement: _, ...part } = complete.knowledge.details as Obj, short = no(await agent('prepare_share', known('ONE', { details: part })), 'INVALID'); assert.match(JSON.stringify(short), /details\.statement/); assert.doesNotMatch(JSON.stringify(short), /\/confirm/); assert.deepEqual(await states(agent), {})
  const one = ok(await agent('prepare_share', known('ONE'))), two = ok(await agent('prepare_share', known('TWO'))), address = /https?:\/\/\S+\/confirm(?=\s|$)/.exec(two['next'])?.[0] ?? assert.fail(two['next'])
  const first = await page('ana', new URL(address).pathname); assert.match(first.text, /ONE[\s\S]*TWO/)
  const said = await hand_in('ana', first, 'yes', [one]); assert.match(words(said), /1 项完成/); assert.match(words(said), /还有 1 项等你确认/); assert.doesNotMatch(words(said), /不用再做别的/); assert.match(main(said), /^\s*<h1>还有 1 项等你确认<\/h1>/, 'the first words do not say that all is done')
  assert.match(one['next'], /nothing more is needed/); assert.doesNotMatch(two['next'], /nothing more is needed/)
  assert.deepEqual(await states(agent), { [one['intent_id']]: 'submitted', [two['intent_id']]: 'waiting' }); assert.equal(ok(await agent('commit_share', { intent_id: one['intent_id'] }))['status'], 'submitted')
  assert.match(JSON.stringify(no(await agent('commit_share', { intent_id: two['intent_id'] }), 'CONFIRMATION_REQUIRED')), new RegExp(`/confirm/${two['intent_id']}`), 'that one says itself that it still waits, and where')
  // The next morning, with the tab gone and signed out meanwhile: found from the list.
  w.advance(16 * 60); await sweepExpired(w.env); const list = await page('ana', '/do'); assert.match(main(list), /<strong>1 项等你确认<\/strong><br><span class="muted">TWO<\/span><\/p><p><a class="button" href="\/confirm">/)
  const morning = await page('ana', '/confirm'), refused = await hand_in('ana', morning, 'refuse', [two]); assert.match(words(refused), /1 项已拒绝/); assert.match(words(refused), /不用再做别的，可以关闭这个页面/); assert.match(main(refused), /^\s*<h1>已拒绝<\/h1>/)
  const again = await client('ana', 'Claude Code'); assert.deepEqual(await states(again), {}, 'a new connection did not prepare them')
  // What came of the first one is said once on the page, whatever stage it is at, and to the agent that asks.
  await w.join('ben', 'studio', ['member', 'maintainer']); const id = (await w.sql(`SELECT submission_id FROM submissions WHERE submitter_id='user_ana'`))[0].submission_id as string, accepted = await press('ben', await page('ben', `/do/proposal/${id}`), 'decision', 'accept', { reason: '写得清楚' }); assert.match(words(accepted), /你的检查/)
  const mine = main(await page('ana', '/do')); assert.equal(mine.split('>ONE<').length - 1, 1, 'accepted and waiting for the others: one line, not two'); assert.doesNotMatch(mine, /TWO/)
})

test('three questions and a share from one agent, two organizations: everything on one page, and one press hands in what was ticked there', async () => {
  await w.join('cid', 'studio'); await w.join('cid', 'guild'); const here = await client('cid', 'Codex'), there = await client('cid', 'Claude Code', false, 'guild')
  const ask = async (n: number) => ok(await here('leave_question', { task_kind: 'burn_in_check', text: `虚构问题 ${n}：烧录字幕怎么检查？` })), q = [await ask(1), await ask(2), await ask(3)], NO_MORE = /nothing more is needed/, far = ok(await there('prepare_share', known('FAR', { origin: undefined, license_id: 'guild-internal-demo' })))
  assert.match(q[0]!['next'], NO_MORE); assert.doesNotMatch(q[1]!['next'], NO_MORE); assert.match(q[1]!['next'], /Their yes there carries it out at once\..*only this one address/)
  const all = await page('cid', '/confirm'); for (const c of [...q, far]) assert.ok(all.text.includes(own(c)))
  assert.match(words(await hand_in('cid', all, 'yes', [q[0]!, q[2]!])), /还有 2 项等你确认.*2 项完成/); assert.deepEqual(await states(here), { [q[0]!['intent_id']]: 'done', [q[1]!['intent_id']]: 'waiting', [q[2]!['intent_id']]: 'done' }); assert.deepEqual(await states(there), { [far['intent_id']]: 'waiting' })
})

test('an owner who is alone finds the way to a second person as a link: on the preview, after the yes on either page, and it opens', async () => {
  await w.person('dot'); const org = (await (await w.connect('dot')).confirmed('create_org', { name: '只有一个人' })).org_id as string, agent = await client('dot', 'Claude Code', false, org), one = ok(await agent('prepare_share', known('ALONE', HERE))), two = ok(await agent('prepare_share', known('ALONE TOO', HERE)))
  assert.match(one['notice'], /no second one yet.*\/do\/invite$/); const LINK = /<a href="([^"]*\/do\/invite)">/
  const single = await page('dot', new URL(one['confirm_url']).pathname); assert.match(main(single), LINK)
  const after1 = await press('dot', single, 'decision', 'approve'), after2 = await hand_in('dot', await page('dot', '/confirm'), 'yes', [two])
  for (const p of [after1, after2]) { const at = LINK.exec(main(p))?.[1] ?? assert.fail(words(p)); assert.match(main(await page('dot', new URL(at).pathname)), /邀请/) }
})

test('through the Companion the page keeps the yes and says who goes on, and the agent submits it; approved, the author hears it once', async () => {
  await w.join('eva', 'studio'); await w.join('gil', 'studio', ['member', 'maintainer']); const eva = await w.session('eva', 'claude_code', 'studio'), c = await eva.call('prepare_share', share('skill', { title: 'KEPT' })), done = await hand_in('eva', await page('eva', '/confirm'), 'yes', [c])
  assert.match(words(done), /1 项已确认/); assert.match(words(done), /请回到你的智能体继续/); const receipt = await eva.call('commit_share', { intent_id: c.intent_id }); assert.equal(receipt.status, 'submitted')
  await press('gil', await press('gil', await page('gil', `/do/proposal/${receipt.submission_id}`), 'decision', 'accept', { reason: '写得清楚' }), 'step', 'both', { ...MINE, sample: '第二期样片' }); const now = await eva.call('commit_share', { intent_id: c.intent_id }); assert.equal(now.status, 'approved')
  const mine = main(await page('eva', '/do')); assert.match(mine, /你的提案后来怎样/); assert.equal(mine.split('>KEPT<').length - 1, 1)
})

test('while an organization is being closed the pages that ask for a yes say so with the date, not only that permissions changed', async () => {
  await w.person('fay'); const org = (await (await w.connect('fay')).confirmed('create_org', { name: '要关的小组' })).org_id as string; await w.join('gus', org)
  const owner = await w.session('fay', 'claude_code', org), agent = await w.connect('gus', 'other', { singleOrg: org }), c = await agent.call('prepare_share', known('LATE', HERE)), bound = async () => `/bind/${(await (await w.connect('gus')).call('select_org', { org_id: org, challenge: 'A'.repeat(43) })).binding_id}`
  const CLOSING = /这个组织正在注销。成员可以查看内容到 2027年1月/, paths = async () => [new URL(c.confirm_url).pathname, '/confirm', new URL((await agent.call('leave_org', { org_id: org })).confirm_url).pathname, await bound()]
  for (const p of await paths()) assert.doesNotMatch(words(await page('gus', p)), /正在注销/, p)
  await owner.confirmed('request_org_closure', { keep_days: 30, backups: 'expire_normally' })
  for (const p of await paths()) assert.match(words(await page('gus', p)), CLOSING, p)
  // Whoever connects an agent just then sees it where they choose.
  const id = await s.register('Codex'), chosen = await page('gus', `/oauth/authorize?${new URLSearchParams({ client_id: id, redirect_uri: 'http://127.0.0.1:33418/callback', response_type: 'code', scope: 'a2a', state: 'x', resource: `${s.origin}/mcp`, code_challenge_method: 'S256', code_challenge: 'A'.repeat(43) })}`); assert.match(words(chosen), CLOSING)
})
