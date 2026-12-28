/** What leaving, removal, a new maintainer and closing an organization do, held against what the pages, the agent and the privacy policy say about them. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { leaveHere, viewLeaving } from '#domain/connect.ts'
import { startTestService } from '#service/testing.ts'
import { rejects, world, type World } from '../harness.ts'
import { accept, judgeAll, share, submit } from './assets-fixtures.ts'

const DAY = 24 * 60
const proposals = (w: World) => w.sql(`SELECT submitter_id AS by, status, content IS NULL AS erased FROM submissions WHERE org_id='studio' ORDER BY submitted_at, submission_id`)
const back = async (w: World, id: string, by: string) => { const s = await w.session(by, 'claude_code', 'studio'); const { version } = await s.call('get_submission', { submission_id: id }); await s.confirmed('resolve_submission', { submission_id: id, expected_version: version, decision: 'return', reason: '请补充一个例子。' }).catch(async () => s.call('resolve_submission', { submission_id: id, expected_version: version, decision: 'return', reason: '请补充一个例子。' })) }

test('whoever leaves is told which proposals go with them, and those are withdrawn and erased; an accepted one stays', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'claude_code', 'studio')
  const kept = await accept(mei, (await submit(lin, share('skill', { title: 'ACCEPTED' }))).submission_id)
  await submit(lin, share('knowledge', { title: 'STILL OPEN' })); w.advance(1)
  const { submission_id } = await submit(lin, share('failure', { title: 'SENT BACK' })); await back(w, submission_id, 'mei')
  const out = await w.connect('lin'), asked = await out.call('leave_org', { org_id: 'studio' })
  assert.equal(asked.preview['一起撤回的提案数'], 2); assert.deepEqual(asked.preview['一起撤回的提案'], ['STILL OPEN', 'SENT BACK'])
  assert.match(asked.preview['影响'], /你留下的提问，和你提交的、还没有人接受的提案会撤回，文字会清除/); assert.match(asked.preview['影响'], /反馈、问题记录、回访结果、工作流的检查说明和试用方法的结果也会保留/)
  await out.approve(asked.intent_id); await out.call('leave_org', {}, { intentId: asked.intent_id })
  assert.deepEqual((await proposals(w)).map((p) => [p.status, p.erased]).sort(), [['accepted', true], ['withdrawn', true], ['withdrawn', true]])
  assert.equal((await mei.call('get_version', { ref: kept.ref })).title, 'ACCEPTED'); assert.doesNotMatch(JSON.stringify(await w.sql('SELECT * FROM submissions')), /STILL OPEN|SENT BACK/)
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM audit_log WHERE action='submission.withdrawn'`))[0].n, 2)
})

test('removal withdraws open proposals too and says so before; the text of a hidden one is not told', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'claude_code', 'studio')
  await submit(lin, share('knowledge', { title: 'NOT DECIDED' })); const asked = await mei.call('remove_member', { user_id: 'user_lin' })
  assert.match(asked.preview['说明'], /提问和还没有接受的提案（如有）会一起撤回，文字会清除/); assert.doesNotMatch(JSON.stringify(asked.preview), /NOT DECIDED/)
  await mei.approve(asked.intent_id); await mei.call('remove_member', {}, { intentId: asked.intent_id })
  assert.deepEqual(await proposals(w), [{ by: 'user_lin', status: 'withdrawn', erased: true }])
})

test('somebody decides on a proposal at the moment its author leaves: one of the two comes first, and nothing is left open', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio')
  for (let i = 0; i < 6; i++) {
    const name = `p${i}`; await w.join(name, 'studio'); const p = await w.session(name, 'claude_code', 'studio'), { submission_id } = await submit(p, share('failure', { title: `T${i}` })), { version } = await mei.call('get_submission', { submission_id })
    const asked = await p.call('leave_org', { org_id: 'studio' }); await p.approve(asked.intent_id)
    const [a, b] = await Promise.allSettled([p.call('leave_org', {}, { intentId: asked.intent_id }), mei.call('resolve_submission', { submission_id, expected_version: version, decision: 'accept', reason: '好。' })])
    assert.equal(a.status, 'fulfilled', JSON.stringify(a)); const [s] = await w.sql('SELECT status FROM submissions WHERE submission_id=$1', [submission_id])
    assert.equal(s.status, b.status === 'fulfilled' ? 'accepted' : 'withdrawn')
  }
})

test('a new maintainer is chosen after a confirmation in plain words, and the one before hears of it once', async () => {
  const w = await world(); await w.join('ana', 'studio', ['member', 'maintainer']); await judgeAll(w)
  const mei = await w.session('mei', 'claude_code', 'studio'); await w.sql(`UPDATE assets SET maintainer_id='user_ana' WHERE org_id='studio' AND asset_id='skill'`)
  const asked = await mei.call('assign_maintainer', { type: 'asset', id: 'skill', user_id: 'user_mei' })
  assert.equal(asked.status, 'confirmation_required'); assert.equal(asked.preview['现在的维护人'], 'ana'); assert.equal(asked.preview['以后的维护人'], 'mei')
  assert.match(asked.preview['影响'].join(), /开通它的受限版本的访问权限，包括你看不到的.*原来的维护人会收到提醒/)
  const keeper = async () => (await w.sql(`SELECT maintainer_id FROM assets WHERE org_id='studio' AND asset_id='skill'`))[0].maintainer_id
  const heard = async () => (await (await w.connect('ana', 'claude_code', { singleOrg: 'studio' })).call('whoami')).attention
  assert.equal(await keeper(), 'user_ana', 'nothing before the yes'); await heard(); w.advance(DAY)
  await (await w.session('mei', 'claude_code', 'studio')).confirmed('assign_maintainer', { type: 'asset', id: 'skill', user_id: 'user_mei' }); assert.equal(await keeper(), 'user_mei')
  await w.sql(`UPDATE audit_log SET at=$1 WHERE action='maintainer.assigned'`, [w.clock]); w.advance(1); const told = await heard()
  assert.equal(told?.taken_over, 1, JSON.stringify(told)); assert.match(told.message, /有 1 项你维护的内容已交给别人维护/); assert.doesNotMatch(told.message.split(/[；。]/).find((s: string) => s.includes('交给别人'))!, /mei|skill/)
  w.advance(DAY); assert.equal((await heard())?.taken_over ?? 0, 0)
})

test('closing: only one way is offered for backups, members read until the date and nobody after it, and an owner can still cancel', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), lin = await w.session('lin', 'claude_code', 'studio')
  await rejects(mei.call('request_org_closure', { keep_days: 3, backups: 'delete_with_content' }), 'INVALID')
  const asked = await mei.call('request_org_closure', { keep_days: 3 }); assert.match(asked.preview['备份'], /最多再保留 30 天/); assert.match(asked.preview['说明'], /保留期满后，成员不能再查看/)
  await mei.approve(asked.intent_id); assert.equal((await mei.call('request_org_closure', {}, { intentId: asked.intent_id })).backups, 'expire_normally')
  w.advance(3 * DAY - 200); const read = async (who: string) => (await w.session(who, 'claude_code', 'studio')).call('get_version', { ref: 'skill@1' })
  assert.equal((await read('lin')).ref, 'skill@1'); w.advance(300)
  for (const who of ['lin', 'mei']) assert.match((await rejects(read(who), 'UNAVAILABLE')).message, /保留期已满，内容不能再查看/)
  const again = await w.session('mei', 'claude_code', 'studio'); for (const op of ['list_members', 'search_assets', 'list_submissions', 'list_exports']) await rejects(again.call(op, op === 'search_assets' ? { query: '字幕' } : {}), 'UNAVAILABLE')
  const s = await startTestService(w); try {
    const page = async (who: string, path: string) => { const b = s.browser(who); await b.signedIn(await b.open('/login'), who); return (await b.open(path)).text }
    for (const who of ['lin', 'mei']) { const text = await page(who, '/connections'); assert.match(text, /现在没有人能再查看，还等服务运营方删除/); assert.doesNotMatch(await page(who, '/do'), /暂时只有所有者可以进入/) }
    assert.match(await page('mei', '/do/people/studio'), /保留期已满/); const leave = await page('lin', '/do/leave/studio'); assert.match(leave, /直到组织被删除/); assert.doesNotMatch(leave, /同事照常使用|cancel_org_closure/)
  } finally { await s.close() }
  assert.equal((await again.call('cancel_org_closure')).status, 'open'); assert.equal((await read('lin')).ref, 'skill@1')
})

test('the last owner may go once the organization is being closed, and is told what that means', async () => {
  const w = await world(), c = await w.connect('mei'); await rejects(c.call('leave_org', { org_id: 'studio' }), 'LAST_OWNER')
  await (await w.session('mei', 'claude_code', 'studio')).confirmed('request_org_closure', { keep_days: 30 })
  const asked = await c.call('leave_org', { org_id: 'studio' }); assert.match(asked.preview['注意'].join(), /你是最后一位所有者。你退出后，没有人能再取消注销/)
  await c.approve(asked.intent_id); assert.equal((await c.call('leave_org', {}, { intentId: asked.intent_id })).status, 'left')
  assert.deepEqual(await w.sql(`SELECT status FROM org_closures`), [{ status: 'requested' }]); assert.equal((await (await w.session('lin', 'codex', 'studio')).call('get_version', { ref: 'skill@1' })).ref, 'skill@1')
})

test('the page for leaving names the proposals that go, and offers the way out to the last owner of a closing organization', async () => {
  const w = await world(), s = await startTestService(w); try {
    await submit(await w.session('mei', 'claude_code', 'studio'), share('knowledge', { title: 'MINE AND OPEN' }))
    const b = s.browser('mei'); await b.signedIn(await b.open('/login'), 'mei'); assert.match((await b.open('/do/leave/studio')).text, /最后一位所有者，所以现在不能退出/)
    await (await w.session('mei', 'claude_code', 'studio')).confirmed('request_org_closure', { keep_days: 30 })
    const page = (await b.open('/do/leave/studio')).text; assert.match(page, /还没有接受的提案[\s\S]*MINE AND OPEN/); assert.match(page, /没有人能再取消注销/); assert.match(page, /value="leave"/)
    assert.match(page, /直到组织被删除/); assert.doesNotMatch(page, /同事照常使用/)
  } finally { await s.close() }
})

test('what they told the A2A.FUN team from here is not touched, and that is said only to somebody who told it something', async () => {
  const w = await world(); w.env.platformFeedback = 'on'; const SAID = '你给 A2A.FUN 团队的反馈不受影响，可以另外撤回。以后的答复请到“等你处理的事”看，智能体可能不会再提醒。', lin = await w.session('lin', 'claude_code', 'studio'), heed = async (org: string) => [(await viewLeaving(w.env, 'user_lin', org))!.preview['注意'] ?? []].flat() as string[]
  assert.ok(!(await heed('studio')).includes(SAID)); const { report_id } = await lin.confirmed('send_platform_feedback', { kind: 'idea', text: '虚构的愿望：希望列表可以折叠。' })
  assert.ok((await heed('studio')).includes(SAID)); assert.ok(!(await heed('guild')).includes(SAID), 'nothing was told from there'); assert.doesNotMatch(JSON.stringify((await viewLeaving(w.env, 'user_lin', 'studio'))!.preview), /折叠|report_/)
  // Also while the organization lets only owners in, when nothing else of it is listed.
  await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`); assert.ok((await heed('studio')).includes(SAID)); await w.sql(`UPDATE orgs SET access_paused=false WHERE id='studio'`)
  const out = await w.connect('lin'); await out.call('withdraw_platform_feedback', { report_id }); assert.ok(!(await heed('studio')).includes(SAID), 'nothing is left of it')
  const other = await lin.confirmed('send_platform_feedback', { kind: 'idea', text: '虚构的愿望：希望可以按日期排序。' }); await leaveHere(w.env, 'user_lin', 'studio', (await viewLeaving(w.env, 'user_lin', 'studio'))!.digest)
  assert.equal((await out.call('my_platform_feedback')).reports.find((r: any) => r.report_id === other.report_id).state, 'received')
})

test('the only member closes an organization on its page, sees until when it can be cancelled, cancels and uses it again; nobody else can, and none with others in it', async () => {
  const w = await world(), s = await startTestService(w)
  try {
    const as = async (user: string) => { const b = s.browser(user); await b.signedIn(await b.open('/login'), user); return b }, state = () => w.sql(`SELECT status FROM org_closures WHERE org_id='solo' ORDER BY requested_at`), paused = async () => (await w.sql(`SELECT writes_paused AS w, exports_paused AS e, connectors_paused AS c, auto_suggest AS a FROM orgs WHERE id='solo'`))[0]
    await w.person('sol'); await w.person('eve'); await w.sql(`INSERT INTO orgs(id,name,created_by) VALUES ('solo','Solo studio','user_sol')`); await w.join('sol', 'solo', ['member', 'maintainer', 'owner'])
    const b = await as('sol'), first = await b.open('/do/leave/solo'); assert.match(first.text, /只有你一个人，所以不能直接退出/); assert.match(first.text, /href="\/do\/close\/solo"/); assert.doesNotMatch(first.text, /指定另一位所有者/)
    assert.equal((await b.open('/do/close')).status, 200, 'the address that an agent gives names no organization'); const page = await b.open('/do/close/solo'); assert.doesNotMatch(page.text, /name="days"[^>]* checked/, 'how long is for the owner to say')
    const no = await b.submit(page, { step: 'close' }); assert.equal(no.status, 422); assert.match(no.text, /请选择内容保留多久/); assert.equal((await b.submit(page, { step: 'close', days: '0' })).status, 422)
    const look = await b.submit(page, { step: 'close', days: '30' }); assert.match(look.text, /请核对：注销组织/); assert.match(look.text, /确认后不会马上删除任何内容/); assert.deepEqual(await state(), [], 'only looked at')

    // Somebody joins in between: nothing is closed over their head.
    await w.join('eve', 'solo'); const late = await b.submit(look, { step: 'confirm', days: '30' }); assert.equal(late.status, 422); assert.match(late.text, /组织里还有其他成员，不能在这里注销/); assert.deepEqual(await state(), [])
    const both = await b.open('/do/close/solo'); assert.match(both.text, /还有其他成员/); assert.doesNotMatch(both.text, /name="days"/); assert.match((await b.open('/do/leave/solo')).text, /指定另一位所有者/)
    const eve = await as('eve'), their = await eve.open('/do/close/solo'); assert.equal(their.status, 403); assert.equal((await (await as('zhou')).open('/do/close/solo')).status, 404)
    await w.sql(`UPDATE memberships SET status='removed' WHERE org_id='solo' AND user_id='user_eve'`)

    const again = await b.submit(await b.open('/do/close/solo'), { step: 'close', days: '30' }); assert.equal((await b.submit(again, { step: 'confirm', days: '7' })).status, 409, 'not for another time than was shown')
    const done = await b.submit(await b.submit(await b.open('/do/close/solo'), { step: 'close', days: '30' }), { step: 'confirm', days: '30' }); assert.match(done.text, /已开始注销[^]*内容保留到 2027年1月\d+日/); assert.deepEqual(await state(), [{ status: 'requested' }]); assert.deepEqual(await paused(), { w: true, e: true, c: true, a: false })
    assert.match((await b.open('/connections')).text, /正在注销[^]*href="\/do\/close\/solo">取消注销/); assert.match((await b.open('/do/leave/solo')).text, /value="leave"/, 'now they may simply go')
    const back = await b.submit(await b.open('/do/close/solo'), { step: 'cancel' }); assert.match(back.text, /注销已取消。还差一步：恢复使用/); assert.deepEqual(await state(), [{ status: 'cancelled' }]); assert.equal((await paused()).w, true)
    const on = await b.submit(back, { step: 'resume' }); assert.match(on.text, /已恢复使用/); assert.deepEqual(await paused(), { w: false, e: false, c: false, a: false })
    assert.deepEqual((await w.sql(`SELECT action FROM audit_log WHERE org_id='solo' AND action IN ('request_org_closure','cancel_org_closure','set_org_controls') ORDER BY id`)).map((r) => r.action), ['request_org_closure', 'cancel_org_closure', 'set_org_controls'])
  } finally { await s.close() }
})
