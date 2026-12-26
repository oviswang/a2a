/** What a maintainer changes in the method they look after is decided by somebody else who keeps: found, accepted, checked and approved. Made-up people and content. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { viewWaiting } from '#domain/act.ts'
import { startTestService } from '#service/testing.ts'
import { rejects, world, type Session, type World } from '../harness.ts'
import { accept, applicability, complete, judgeAll, put, share, submit } from './assets-fixtures.ts'
import { main, walk } from './walk.kit.ts'

type Obj = Record<string, any>
const close: (() => Promise<void>)[] = []
after(async () => { for (const c of close) await c() })
let n = 0
const change = (baseline_ref: string, more: Obj = {}): Obj => ({ baseline_ref, ...complete.skill, payload: { ...complete.skill.payload, steps: `先校验起止，再按半开区间比较，写法 ${++n}` }, applicability, origin: { org_id: 'studio' },
  counterexample: { input: '竖屏，两条字幕上下相邻', expected: '提示重叠', observed: '没有提示' }, expected_change: '竖屏的重叠也能找出来', rollback_when: '一周内误报两次', regression_refs: [], rollback_ref: baseline_ref, ...more })
/** mei owns; ana and otto keep; lin only belongs. `keeper` looks after method@1. */
async function studio(keeper: string) {
  const w = await world(); await w.join('ana', 'studio', ['member', 'maintainer']); await w.join('otto', 'studio', ['member', 'maintainer']); await judgeAll(w)
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE org_id='studio' AND status='candidate'; END $$`)
  await put(w, 'method@1', { author: keeper, keeper }); const at = (u: string) => w.session(u, 'claude_code', 'studio')
  return { w, mei: await at('mei'), ana: await at('ana'), otto: await at('otto'), lin: await at('lin') }
}
const listed = async (w: World, u: string) => (await viewWaiting(w.env, `user_${u}`)).orgs.find((o) => o.place.id === 'studio')!
const notice = async (w: World, who: Session): Promise<Obj> => { await w.sql('DELETE FROM attention_told'); return (await who.call('search_assets', { query: '字幕' })).attention ?? {} }
const PASS = { sample_digest: 'sample-1', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。' }

test('the only owner changes the method they look after: another maintainer accepts, checks and approves it, on the pages alone', async () => {
  const { w, mei, otto, lin } = await studio('mei'), s = await startTestService(w); close.push(s.close); const { page, press } = walk(s, 'studio')
  const { submission_id: id } = await submit(mei, change('method@1'), 'propose_change')
  assert.deepEqual((await listed(w, 'ana')).proposals.map((p) => p.id), [id]); assert.equal((await notice(w, otto))['proposals'], 1); assert.deepEqual((await listed(w, 'mei')).proposals, []); assert.deepEqual((await listed(w, 'lin')).proposals, [])
  assert.match(main(await page('mei', `/do/proposal/${id}`)), /这是你自己提交的内容/); await rejects(lin.call('resolve_submission', { submission_id: id, expected_version: 1, decision: 'accept', reason: '我来接受' }), 'NOT_FOUND')
  const accepted = await press('ana', await page('ana', `/do/proposal/${id}`), 'decision', 'accept', { reason: '例子清楚，进入检查' }); assert.match(accepted.url, /\/do\/version\/method@2\/studio\/accepted$/)
  assert.match(main(await press('ana', accepted, 'step', 'both', { rubric: 'judgment@1', sample: '竖屏片头 第 2 版', verdict: 'pass', reasons: '重叠都找到了。', blind: 'yes', holdout: 'yes' })), /可以看到它的同事，现在就能找到并使用它/)
  assert.equal((await w.sql(`SELECT status FROM asset_versions WHERE asset_id='method' AND revision=2`))[0]!['status'], 'verified')
  // What only its maintainer or an owner decides stays with them.
  assert.doesNotMatch(main(await page('ana', '/do/version/method@2')), /\/do\/access\//); await rejects(otto.call('approve_version', { ref: 'method@2', reason: '改日期', revalidate_at: '2027-03-01T00:00:00Z' }), 'FORBIDDEN')
})

test('through an agent the same: the list, the check, the approval, and never by the author', async () => {
  const { w, mei, ana, otto } = await studio('ana'), { submission_id: id } = await submit(ana, change('method@1'), 'propose_change')
  assert.deepEqual((await listed(w, 'mei')).proposals.map((p) => p.id), [id], 'an owner finds it as well'); assert.equal((await notice(w, mei))['proposals'], 1)
  const { ref } = await accept(otto, id); assert.deepEqual((await listed(w, 'otto')).checks.map((x) => x.ref), [ref]); await rejects(ana.confirmed('record_review', { target: `asset:${ref}`, ...PASS }).then((r) => (r.independent ? r : ana.call('approve_version', { ref, reason: '自己批准' }))), 'FORBIDDEN')
  const checked = await otto.confirmed('record_review', { target: `asset:${ref}`, ...PASS }); assert.match(checked.next, /可以打开这里看看是否能批准/)
  assert.deepEqual((await listed(w, 'otto')).approvals.map((x) => x.ref), [ref]); assert.equal((await notice(w, otto))['to_approve'], 1)
  assert.equal((await otto.confirmed('approve_version', { ref, reason: '独立复验通过' })).status, 'verified')
})

test('it widens nothing else: what a member changes, what only some people may see and what names a reviewer stay where they were', async () => {
  const { w, mei, ana, otto, lin } = await studio('ana'), WRONG = '只有这项资产的维护人或指定审核人可以处理。'
  const members = (await submit(lin, change('method@1'), 'propose_change')).submission_id; assert.deepEqual((await listed(w, 'otto')).proposals, []); assert.deepEqual((await listed(w, 'ana')).proposals.map((p) => p.id), [members])
  assert.equal((await rejects(accept(otto, members), 'FORBIDDEN')).message, WRONG); const { ref } = await accept(ana, members); await otto.confirmed('record_review', { target: `asset:${ref}`, ...PASS }); await rejects(otto.call('approve_version', { ref, reason: '代批' }), 'FORBIDDEN'); assert.deepEqual((await listed(w, 'otto')).approvals, [])
  await put(w, 'secret@1', { author: 'ana', keeper: 'ana', scope: 'restricted' })
  const some = (await submit(ana, change('secret@1', { audience: 'restricted', reader_ids: ['user_lin'] }), 'propose_change')).submission_id; assert.deepEqual((await listed(w, 'otto')).proposals, []); assert.deepEqual((await listed(w, 'mei')).proposals, [])
  await rejects(accept(otto, some), 'FORBIDDEN'); const kept = (await accept(mei, some)).ref; await assert.rejects(otto.call('approve_version', { ref: kept, reason: '代批' }))
  await put(w, 'named@1', { author: 'ana', keeper: 'ana' }); const named = (await submit(ana, change('named@1', { reviewer_id: 'user_lin' }), 'propose_change')).submission_id
  assert.deepEqual([(await listed(w, 'lin')).proposals.map((p) => p.id), (await listed(w, 'otto')).proposals], [[named], []])
  // Not only off the list: the other maintainer cannot decide before the named person does, and above all not erase it.
  for (const how of [{}, { decision: 'reject', reason: '不需要', reason_code: 'other' }]) assert.equal((await rejects(accept(otto, named, how), 'FORBIDDEN')).message, WRONG)
  const s = await startTestService(w); close.push(s.close); assert.doesNotMatch(main(await walk(s, 'studio').page('otto', `/do/proposal/${named}`)), /name="decision"/)
  const taken = (await accept(lin, named)).ref; await otto.confirmed('record_review', { target: `asset:${taken}`, ...PASS }); assert.equal((await otto.confirmed('approve_version', { ref: taken, reason: '独立复验通过' })).status, 'verified', 'the approval waits for no name')
  // Whom it named has left: then it is like one that names nobody.
  await put(w, 'left@1', { author: 'ana', keeper: 'ana' }); await w.join('pia', 'studio'); const open = (await submit(ana, change('left@1', { reviewer_id: 'user_pia' }), 'propose_change')).submission_id; await mei.confirmed('remove_member', { user_id: 'user_pia' })
  assert.deepEqual((await listed(w, 'otto')).proposals.map((p) => p.id), [open]); await accept(otto, open)
})

test('opening what only some people may see waits for an owner, who finds it, and never for another maintainer', async () => {
  const { w, mei, ana, otto } = await studio('ana')
  await put(w, 'secret@1', { author: 'lin', keeper: 'ana', scope: 'restricted' }); await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by,created_at) VALUES ('studio','g-ana','secret',1,'user_ana','{read,review}','submission','user_lin',now())`)
  await rejects(otto.call('get_version', { ref: 'secret@1' }), 'NOT_FOUND')
  const id = (await submit(ana, change('secret@1', { audience: 'org' }), 'propose_change')).submission_id
  assert.deepEqual([(await listed(w, 'otto')).proposals, (await listed(w, 'mei')).proposals.map((p) => p.id)], [[], [id]]); assert.equal((await notice(w, mei))['proposals'], 1)
  for (const how of [{}, { decision: 'reject', reason: '不需要', reason_code: 'other' }]) await rejects(accept(otto, id, how), 'FORBIDDEN')
  const { ref } = await accept(mei, id); await otto.confirmed('record_review', { target: `asset:${ref}`, ...PASS }); assert.deepEqual((await listed(w, 'otto')).approvals, []); await rejects(otto.call('approve_version', { ref, reason: '代批' }), 'FORBIDDEN')
  // Nor by a further change on top of the one that is not approved yet.
  await rejects(accept(otto, (await submit(ana, change(ref), 'propose_change')).submission_id), 'FORBIDDEN')
  await mei.confirmed('record_review', { target: `asset:${ref}`, ...PASS }); assert.deepEqual((await listed(w, 'mei')).approvals.map((x) => x.ref), [ref]); assert.equal((await mei.confirmed('approve_version', { ref, reason: '可以给大家看' })).status, 'verified')
})

test('a maintainer who has left looks after nothing any more: what they proposed goes with them, and what was accepted waits for an owner', async () => {
  const { w, mei, otto } = await studio('ana'); await w.join('pia', 'studio', ['member', 'maintainer']); const pia = await w.session('pia', 'claude_code', 'studio')
  await put(w, 'one@1', { author: 'pia', keeper: 'pia' }); await put(w, 'two@1', { author: 'pia', keeper: 'pia' })
  const id = (await submit(pia, change('one@1'), 'propose_change')).submission_id, { ref } = await accept(mei, (await submit(pia, change('two@1'), 'propose_change')).submission_id)
  assert.deepEqual((await listed(w, 'otto')).proposals.map((p) => p.id), [id]); await mei.confirmed('remove_member', { user_id: 'user_pia' })
  assert.deepEqual([(await listed(w, 'otto')).proposals, (await listed(w, 'mei')).proposals], [[], []]); await rejects(accept(mei, id), 'CONFLICT')
  await otto.confirmed('record_review', { target: `asset:${ref}`, ...PASS }); assert.deepEqual((await listed(w, 'otto')).approvals, []); await rejects(otto.call('approve_version', { ref, reason: '代批' }), 'FORBIDDEN'); assert.equal((await mei.confirmed('approve_version', { ref, reason: '独立复验通过' })).status, 'verified')
})

test('what a proposal names is shown only as far as its reader may see it, on the page and to an agent', async () => {
  const { w, mei, ana, lin } = await studio('ana'), KEEPER = '拿不准，就请能看到它们的同事决定，或者退回，请提交人说明。', HIDDEN = '这份提案提到了你看不到的版本，这里不写它们的编号。'
  await put(w, 'secret@1', { author: 'ana', keeper: 'ana', scope: 'restricted', title: '保密做法' }); await put(w, 'broken@1', { author: 'ana', keeper: 'ana', scope: 'restricted', kind: 'failure' }); await put(w, 'spec@1', { author: 'ana', keeper: 'ana', kind: 'knowledge' })
  const id = (await submit(ana, change('method@1', { source_ref: 'secret@1', regression_refs: ['broken@1'], rollback_ref: 'secret@1' }), 'propose_change')).submission_id, seen = async (who: Session, of = id) => { const p = await who.call('get_submission', { submission_id: of }); return [p.source_ref, p.regression_refs, p.rollback_ref, p.notices] }
  assert.deepEqual(await seen(ana), ['secret@1', ['broken@1'], 'secret@1', undefined]); assert.deepEqual(await seen(mei), [null, [], null, [HIDDEN, KEEPER]])
  const s = await startTestService(w); close.push(s.close); const { page, press } = walk(s, 'studio'), at = main(await page('mei', `/do/proposal/${id}`)); assert.doesNotMatch(at, /secret|broken|保密做法/); assert.ok(at.includes(HIDDEN) && at.includes(KEEPER)); assert.ok(!main(await page('ana', `/do/proposal/${id}`)).includes(HIDDEN))
  // An agent in one organization sees less than the person does on the website, so it sends them there.
  const agent = await w.connect('mei', 'other', { singleOrg: 'studio' }), less = await seen(agent); assert.deepEqual(less.slice(0, 3), [null, [], null]); assert.equal(less[3][0], HIDDEN); assert.match(less[3][1], /请本人打开这份提案，在那里决定：http[^ ]*\/do\/proposal\/sub_/)
  // Where it is not kept from them, nothing is left out, nor where it is no version at all. A decision is taken as before.
  const plain = (await submit(ana, change('method@1', { source_ref: 'spec@1' }), 'propose_change')).submission_id; assert.deepEqual(await seen(mei, plain), ['spec@1', [], 'method@1', undefined])
  const words = (await submit(ana, change('method@1', { source_ref: '客户的规格书' }), 'propose_change')).submission_id; assert.deepEqual((await seen(mei, words))[0], '客户的规格书')
  assert.match((await press('mei', await page('mei', `/do/proposal/${id}`), 'decision', 'accept', { reason: '例子清楚' })).url, /method@2/); assert.ok(lin)
})

test('the version that a change builds on is a version too: its number is told only to who may see it, and an agent never says that its person cannot', async () => {
  const { w, mei, ana, otto } = await studio('ana'), HIDDEN = '这份提案提到了你看不到的版本，这里不写它们的编号。'; await put(w, 'secret@1', { author: 'ana', keeper: 'ana', scope: 'restricted', title: '保密做法' })
  const id = (await submit(ana, change('secret@1', { audience: 'org', title: '公开做法' }), 'propose_change')).submission_id, head = async (who: Session) => { const [a, b] = [await who.call('get_submission', { submission_id: id }), (await who.call('list_submissions')).items[0]]; assert.equal(a.base_revision, b.base_revision); return [a.base_revision, a.notices] }
  assert.deepEqual(await head(ana), [1, undefined]); assert.equal((await head(mei))[0], null); assert.deepEqual(await head(otto), [null, [HIDDEN]])
  const s = await startTestService(w); close.push(s.close); const { page } = walk(s, 'studio'), at = async (u: string) => main(await page(u, `/do/proposal/${id}`)); for (const u of ['mei', 'otto']) assert.doesNotMatch(await at(u), /基线版本/); assert.match(await at('ana'), /基线版本<\/dt><dd>1</)
  // The person who sent it sees all of it on the page, so their agent in one organization sends them there.
  const [base, told] = await head(await w.connect('ana', 'other', { singleOrg: 'studio' })); assert.equal(base, null); assert.equal(told[0], HIDDEN); assert.match(told[1], /请本人打开这份提案，在那里查看：http[^ ]*\/do\/proposal\/sub_/)
  // Nor what became of a proposal for some people only: another maintainer read it, and is not one of them.
  const few = (await submit(ana, share('skill', { audience: 'restricted', reader_ids: ['user_lin'] }))).submission_id, { ref } = await accept(mei, few), became = async (who: Session) => { const [a, b] = [await who.call('get_submission', { submission_id: few }), (await who.call('list_submissions', { status: 'accepted' })).items[0]]; assert.equal(a.result_ref, b.result_ref); return a.result_ref }
  assert.deepEqual([await became(ana), await became(mei), await became(otto)], [ref, ref, null])
  // A new one builds on nothing.
  assert.equal((await ana.call('get_submission', { submission_id: (await submit(mei, share('skill'))).submission_id })).base_revision, 0)
})

test('a receipt says that somebody has it on their list only where somebody has', async () => {
  const { w, mei, ana, lin } = await studio('ana'), LISTED = /它会列在对方的“等你处理的事”里/, NOBODY = '现在还没有人能接受它。请由智能体撤回这一份，指定一位能审核它的人，再共享一次。', s = await startTestService(w); close.push(s.close); const { page } = walk(s, 'studio')
  const FEW = { audience: 'restricted', reader_ids: ['user_lin'] }, sent = async (who: Session, input: Obj): Promise<[string, string]> => { const { submission_id, notice, next } = await submit(who, input, 'propose_change'); assert.equal(notice === '已提交给审核人，还没有成为组织版本。', next !== NOBODY); return [submission_id, next] }, waits = async (u: string, id: string) => (await listed(w, u)).proposals.some((p) => p.id === id)
  await put(w, 'few@1', { author: 'ana', keeper: 'ana', scope: 'restricted' }); for (const ref of ['left@1', 'also@1']) await put(w, ref, { author: 'otto', keeper: 'otto' }); await put(w, 'mine@1', { author: 'mei', keeper: 'mei' })
  // Nobody else may review it, so nobody is told of it.
  const [few, alone] = await sent(ana, change('few@1', FEW)); for (const u of ['mei', 'otto', 'lin']) assert.equal(await waits(u, few), false); assert.equal(alone, NOBODY); assert.ok(main(await page('ana', `/do/proposal/${few}`)).includes(NOBODY), 'and on their own page'); assert.equal((await sent(mei, change('mine@1', FEW)))[1], NOBODY, 'an only owner, for some people')
  // An owner who may review it finds it, and then the receipt says so.
  await ana.confirmed('grant_access', { asset_id: 'few', revision: 1, user_id: 'user_mei', actions: ['read', 'review'], purpose: '一起审核' }); const [seen, next] = await sent(ana, change('few@1', FEW)); assert.equal(await waits('mei', seen), true); assert.match(next, LISTED); assert.ok(!main(await page('ana', `/do/proposal/${seen}`)).includes(NOBODY)); assert.equal((await accept(mei, seen)).ref, 'few@2')
  // Whoever looked after it has left: an owner decides, and finds it.
  await mei.confirmed('remove_member', { user_id: 'user_otto' }); const [left, told] = await sent(lin, change('left@1')); assert.equal(await waits('mei', left), true); assert.equal(await waits('ana', left), false); assert.match(told, LISTED); assert.equal((await accept(mei, left)).ref, 'left@2')
  // The owner's own change to it waits for nobody, and the page that sends it does not say that all is done. With somebody named it goes on.
  const agent = await w.connect('mei', 'other', { singleOrg: 'studio' }), c = await agent.call('propose_change', change('also@1')), b = s.browser('mei'); await page('mei', '/do'); const done = main(await b.submit(await b.open(new URL(c.confirm_url).pathname), { decision: 'approve' })); assert.ok(done.includes(NOBODY), done); assert.doesNotMatch(done, /不用再做别的/)
  const [named, then] = await sent(mei, change('also@1', { reviewer_id: 'user_ana' })); assert.equal(await waits('ana', named), true); assert.match(then, LISTED)
})

test('whoever decides on opening what only some people could see is told so where they decide, without a word of it', async () => {
  const { w, mei, ana } = await studio('ana'), OPENS = '以前有一个版本，完整内容只给一部分人看。这个版本会给更多人看。请先确认，里面没有原来不让大家看到的内容。'
  await put(w, 'secret@1', { author: 'ana', keeper: 'ana', scope: 'restricted', title: '保密做法', payload: { inputs: '保密输入', steps: '保密步骤', outputs: '保密输出' } }); await put(w, 'plain@1', { author: 'ana', keeper: 'ana' })
  const s = await startTestService(w); close.push(s.close); const { page, press } = walk(s, 'studio'), told = (p: Obj) => { assert.doesNotMatch(main(p as never), /保密|secret@1/); return main(p as never).includes(OPENS) }
  const open = async (ref: string, more: Obj = {}) => (await submit(ana, change(ref, more), 'propose_change')).submission_id as string, id = await open('secret@1', { audience: 'org', title: '公开做法' })
  assert.equal(told(await page('mei', `/do/proposal/${id}`)), true); assert.ok(!main(await page('ana', `/do/proposal/${id}`)).includes(OPENS), 'its author knows'); assert.equal(told(await page('mei', `/do/proposal/${await open('plain@1')}`)), false)
  const at = await press('mei', await page('mei', `/do/proposal/${id}`), 'decision', 'accept', { reason: '可以公开' }); assert.match(at.url, /secret@2/); assert.ok(main(at).includes(OPENS), 'and before approving, which is what opens it'); assert.doesNotMatch(main(at), /保密/)
  const b = s.browser('mei'); await b.open('/language/en?next=/do'); const en = main(await b.open('/do/version/secret@2/studio')); assert.match(en, /The full content of an earlier version was only for some people\./); assert.match(en, /Roll back to<\/dt><dd>A version you may not see</, 'our own words, in the language of the page'); await b.open('/language/zh?next=/do')
  await mei.confirmed('record_review', { target: 'asset:secret@2', ...PASS }); assert.ok(((await mei.call('approve_version', { ref: 'secret@2', reason: '可以给大家看' })).preview['注意'] ?? []).includes(OPENS)); await mei.confirmed('approve_version', { ref: 'secret@2', reason: '可以给大家看' })
  // Checked and approved in one step, it is the same: what was shown is what counts.
  await put(w, 'other@1', { author: 'ana', keeper: 'ana', scope: 'restricted', title: '保密做法' }); const two = (await accept(mei, await open('other@1', { audience: 'org', title: '公开做法' }))).ref as string, ask = await page('mei', `/do/version/${two}`); assert.equal(told(ask), true)
  assert.match(main(await press('mei', ask, 'step', 'both', { rubric: 'judgment@1', sample: '竖屏片头 第 2 版', verdict: 'pass', reasons: '重叠都找到了。', blind: 'yes', holdout: 'yes' })), /已登记检查并批准/)
  // Open once, it is open: the next change opens nothing.
  assert.equal(main(await page('mei', `/do/proposal/${await open('secret@2')}`)).includes(OPENS), false)
})

test('approved for some people only, or to be found and not read: the page and the agent say what those people can really do', async () => {
  const { w, mei, ana } = await studio('ana'), s = await startTestService(w); close.push(s.close); const { page, press } = walk(s, 'studio'), ALL = /可以看到它的同事，现在就能找到并使用它/
  await put(w, 'few@1', { author: 'ana', keeper: 'ana', scope: 'restricted' }); await put(w, 'title@1', { author: 'ana', keeper: 'ana', scope: 'callable', kind: 'skill' })
  const made = async (ref: string, more: Obj) => (await accept(mei, (await submit(ana, change(ref, more), 'propose_change')).submission_id)).ref as string, few = { audience: 'restricted', reader_ids: ['user_lin', 'user_mei'] }
  const one = await made('few@1', few), check = { rubric: 'judgment@1', sample: '竖屏片头 第 2 版', verdict: 'pass', reasons: '重叠都找到了。', blind: 'yes', holdout: 'yes' }, before = await page('mei', `/do/version/${one}`); assert.match(main(before), /批准后，可以打开它的人能在网站上看。智能体只能通过 A2A Companion 读取/)
  const both = main(await press('mei', before, 'step', 'both', check)); assert.doesNotMatch(both, ALL); assert.match(both, /可以打开它的人，现在能在这个网站上看。智能体只能通过 A2A Companion 读取/); assert.match(both, /<code>http[^<]*\/do\/version\/few@2\/studio<\/code>/)
  const two = await made(one, few); await mei.confirmed('record_review', { target: `asset:${two}`, ...PASS }); const told = await mei.confirmed('approve_version', { ref: two, reason: '独立复验通过' }); assert.match(told.message, /可以打开它的人现在能在网站上看，智能体只能通过 A2A Companion 读取/); assert.doesNotMatch(told.next, /智能体可以找到它/)
  const three = await made('title@1', { audience: 'callable', export_allowed: false }); await mei.confirmed('record_review', { target: `asset:${three}`, ...PASS }); const after = main(await press('mei', await page('mei', `/do/version/${three}`), 'step', 'approve', { reason: '可以' })); assert.doesNotMatch(after, ALL); assert.match(after, /全员现在能找到它的标题、输入和输出要求，步骤仍只给维护人和审核人。目前还不能使用/)
})
