/** The page where a person confirms: on a connection fixed to one organization their yes carries it out, at once and once. Over real HTTP. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world } from '../harness.ts'
import { startTestService, type Browser, type Page } from '#service/testing.ts'
import { BUSY, fail } from '#core/errors.ts'
import { getOp } from '#domain/registry.ts'
import { refused } from '#service/answers.ts'
import { complete, share } from './assets-fixtures.ts'

const w = await world(), s = await startTestService(w); after(() => s.close())
w.env.orgLearning = 'on'          // leaving a question belongs to it; one test below switches it off in between
const main = (p: Page): string => /<main>([\s\S]*?)(?:<form method="post" action="\/logout">|<\/main>)/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a page`)
const path = (c: { confirm_url: string }) => new URL(c.confirm_url).pathname
const at = async (user: string, c: { confirm_url: string }, b: Browser = s.browser(user)) => { const p = await b.signedIn(await b.open(path(c)), user); assert.equal(p.status, 200, p.text); return { b, page: p, yes: () => b.submit(p, { decision: 'approve' }) } }
const status = async (c: { intent_id: string }) => (await w.sql('SELECT status FROM confirmations WHERE id=$1', [c.intent_id]))[0].status
/** Its time is over while the page is still open. */
const over = (c: { intent_id: string }) => w.sql('UPDATE confirmations SET expires_at=$2 WHERE id=$1', [c.intent_id, new Date(+w.clock - 1000)])
const n = async (sql: string) => (await w.sql(`SELECT count(*)::int AS n FROM ${sql}`))[0].n as number
const OVER = /不用再做别的，可以关闭这个页面/, ASK = { text: '竖屏字幕压到人脸时怎么处理？', task_kind: 'subtitle_check' }
/** Somebody new to the studio with a connection that always uses it. */
const fixed = async (user: string, org = 'studio') => { await w.join(user, org); return w.connect(user, 'other', { singleOrg: org }) }

test('sharing: the yes on the page submits it, the page says so, and the agent that repeats the call gets the same receipt', async () => {
  const ana = await fixed('ana'), c = await ana.call('prepare_share', share('skill')); assert.match(c.next, /在那里确认就提交了/); assert.doesNotMatch(c.next, /确认后再调用/)
  const { b, yes } = await at('ana', c), done = await yes(); assert.equal(done.status, 200)
  assert.match(main(done), /^<h1>已提交给组织<\/h1>/, 'the heading says what happened'); assert.match(main(done), /检查并批准以后，其他成员才能使用。/, 'and it is not theirs yet'); assert.match(main(done), OVER); assert.doesNotMatch(main(done), /请回到你的智能体继续|class="button/)
  assert.match(main(done), /<p class="quiet"><a href="\/do\/proposal\/sub_\w+">看进展<\/a>/)
  // Nobody is sent a message, and the agent that would pass this on may never ask again.
  assert.match(main(done), /它会列在对方的“等你处理的事”里，不用另外通知。想提醒对方，也可以自己发这个地址，那样对方会知道这份内容是你提交的：<a href="(http[^"]*\/do\/proposal\/sub_\w+)">\1<\/a>/)
  const [sub] = await w.sql(`SELECT submission_id, status, confirm_seconds FROM submissions WHERE submitter_id='user_ana'`); assert.equal(sub.status, 'submitted'); assert.equal(await status(c), 'consumed')
  assert.deepEqual([(await ana.call('commit_share', { intent_id: c.intent_id })).submission_id, (await ana.call('commit_share', { intent_id: c.intent_id })).submission_id], [sub.submission_id, sub.submission_id])
  const again = await b.open(path(c)); assert.match(main(again), /已提交给组织/); assert.doesNotMatch(main(again), /已经使用过|name="decision"/)
  assert.equal(await n(`submissions WHERE submitter_id='user_ana'`), 1); assert.equal(await n(`audit_log WHERE actor='user_ana' AND action='submission.created'`), 1)
})

test('leaving a question, leaving, joining and founding are done on the page as well, and a repeat with intent_id answers the same', async () => {
  const bo = await fixed('bo'), nobody = await w.connect(((await w.person('cai')), 'cai'), 'other', {}); await w.sql(`UPDATE connections SET mode='single_org' WHERE id=$1`, [nobody.principal.connectionId])
  const run = async (user: string, who: typeof bo, op: string, input: object, says: RegExp) => {
    const c = await who.call(op, input); assert.match(c.next, /在那里确认就会直接执行/); await rejects(who.call(op, {}, { intentId: c.intent_id }), 'CONFIRMATION_REQUIRED')
    const { b, yes } = await at(user, c), done = main(await yes()); assert.match(done, says); assert.match(done, /可以关闭这个页面|也可以关闭这个页面/); assert.match(main(await b.open(path(c))), says)
    const first = await who.call(op, {}, { intentId: c.intent_id }); assert.deepEqual(await who.call(op, {}, { intentId: c.intent_id }), first); return { done, first }
  }
  const q = await run('bo', bo, 'leave_question', ASK, /问题已留给组织/); assert.equal(await n('questions'), 1); assert.equal(q.first.question_id, (await w.sql('SELECT question_id FROM questions'))[0].question_id)
  const org = await run('cai', nobody, 'create_org', { name: '一格画面' }, /组织已创建/); assert.equal(await n(`orgs WHERE created_by='user_cai'`), 1); assert.match(org.done, /重新连接/); assert.doesNotMatch(org.done, /不用再做别的/, 'connecting again is still to do'); assert.equal(org.first.created, true)
  const mei = await w.session('mei', 'claude_code', 'studio'), inv = await mei.confirmed('invite_member', { email: 'cai@demo.invalid' })
  const joined = await run('cai', nobody, 'accept_invite', { invitation_id: inv.invitation_id }, /你已加入这个组织/); assert.equal(joined.first.in_use, true); assert.doesNotMatch(joined.done, /重新连接/); assert.match(joined.done, /SKILL\.md/)
  // The agent that is told how to use it may never call again, so the page says it, in the words of the page behind an invitation.
  assert.match(joined.done, /智能体只在你要求时查找，比如说：“看看组织里有没有适合这项工作的方法”。\s*<a href="\/connections">让它在工作时自己查找</); assert.doesNotMatch(org.done, /只在你要求时查找/)
  // Alone in an organization of one's own: whom it waits for, in English too.
  const solo = await w.connect('cai', 'other', { singleOrg: org.first.org_id }), own = await at('cai', await solo.call('prepare_share', { ...share('skill'), license_id: 'org-internal', export_allowed: false, origin: undefined })); await own.b.open('/language/en?next=/signed-in')
  const alone = main(await own.yes()); assert.match(alone, /Submitted to the organization for review/); assert.match(alone, /another maintainer/); assert.doesNotMatch(alone, /\p{Script=Han}/u)
  // A connection that uses another organization keeps it, and the page says what to do.
  const second = await (await w.session('lin', 'claude_code', 'guild')).confirmed('invite_member', { email: 'bo@demo.invalid' }), more = await run('bo', bo, 'accept_invite', { invitation_id: second.invitation_id }, /你已加入这个组织/); assert.equal(more.first.in_use, undefined); assert.match(more.done, /要在这个智能体里使用它，请重新连接/)
  const left = await run('bo', bo, 'leave_org', { org_id: 'studio' }, /你已退出这个组织/); assert.equal(left.first.status, 'left'); assert.equal(await n(`memberships WHERE org_id='studio' AND user_id='user_bo' AND status='active'`), 0)
})

test('pressed twice, and in two tabs at the same moment: it is done once and every page says so', async () => {
  const dan = await fixed('dan'), c = await dan.call('prepare_share', share('skill', { title: '两次点按' })), one = await at('dan', c), two = await at('dan', c, one.b)
  const all = await Promise.all([one.yes(), two.yes(), one.yes(), dan.call('commit_share', { intent_id: c.intent_id }).then(() => null, (e) => (assert.equal(e.code, 'CONFIRMATION_REQUIRED'), null))])
  for (const p of all) if (p) { assert.equal(p.status, 200, p.text); assert.match(main(p), /已提交给组织/) }
  assert.equal(await n(`submissions WHERE submitter_id='user_dan'`), 1)
  // The tab that was still open, afterwards: neither yes nor no changes anything any more.
  for (const decision of ['approve', 'deny']) assert.match(main(await two.b.submit(two.page, { decision })), /已提交给组织/)
  const q = await dan.call('leave_question', ASK), a = await at('dan', q), before = await n('questions'); await Promise.all([a.yes(), a.yes(), dan.call('leave_question', {}, { intentId: q.intent_id }).catch(() => null)]); assert.equal(await n('questions'), before + 1)
})

test('the agent repeats the call between the yes and what the page does with it: it is done once, and every answer is the same receipt', async () => {
  const ned = await fixed('ned'), c = await ned.call('leave_question', ASK), { yes } = await at('ned', c), before = await n('questions'), tx = w.env.db.tx; let first: any
  // The agent is let in as soon as the yes is kept, before the page goes on.
  w.env.db.tx = async (scope: any, run: any, limit?: any) => { const out: any = await tx.call(w.env.db, scope, run, limit); if (out?.status === 'confirmed') { w.env.db.tx = tx; first = await ned.call('leave_question', {}, { intentId: c.intent_id }) } return out }
  try { assert.match(main(await yes()), /问题已留给组织/) } finally { w.env.db.tx = tx }
  assert.equal(first.status, 'waiting'); assert.deepEqual(await ned.call('leave_question', {}, { intentId: c.intent_id }), first); assert.equal(await n('questions'), before + 1)
})

test('what goes wrong at that moment stands on the page in plain words and nothing is done: it can be tried again, or taken back, while the yes is valid', async () => {
  const eva = await fixed('eva'), before = await n('questions'), op = getOp('leave_question')!, run = op.handler, busy = async (p: Awaited<ReturnType<typeof at>>) => { op.handler = () => fail('UNAVAILABLE', BUSY); try { return await p.yes() } finally { op.handler = run } }
  const c = await eva.call('leave_question', ASK), p = await at('eva', c), no = await busy(p)
  assert.equal(no.status, 503); assert.match(main(no), /没有执行/); assert.match(main(no), /再试一次/); assert.doesNotMatch(main(no), /已完成|已留给组织|重新准备/); assert.equal(await n('questions'), before)
  const again = await p.b.open(path(c)); assert.match(main(again), /你已确认，但还没有执行/); assert.match(main(await p.b.submit(again, { decision: 'approve' })), /问题已留给组织/); assert.equal(await n('questions'), before + 1)
  // The no after it counts, on the page with the reason and on the one from before: the agent cannot carry it out any more, and the text is gone.
  for (const from of ['after', 'before']) {
    const d = await eva.call('leave_question', ASK), q = await at('eva', d), failed = await busy(q); assert.match(main(failed), /value="deny"/)
    assert.match(main(await q.b.submit(from === 'after' ? failed : q.page, { decision: 'deny' })), /已拒绝，没有执行任何操作/); await rejects(eva.call('leave_question', {}, { intentId: d.intent_id }), 'CONFLICT'); assert.equal(await n('questions'), before + 1)
    assert.deepEqual(await w.sql('SELECT status, payload, preview FROM confirmations WHERE id=$1', [d.intent_id]), [{ status: 'denied', payload: null, preview: null }]); assert.match(main(await q.b.open(path(d))), /已拒绝/)
  }
  // In English too.
  const e = await eva.call('leave_question', ASK), r = await at('eva', e); await busy(r); await r.b.open('/language/en?next=/signed-in'); const en = main(await r.b.open(path(e))); assert.match(en, /You confirmed it, but it has not been carried out/); assert.match(en, /value="deny"/); assert.ok(en.includes(`<strong>${ASK.text}</strong>`), 'which one it is'); assert.doesNotMatch(en.replace(ASK.text, ''), /\p{Script=Han}/u)
})

test('what cannot be tried again is over: the page says to prepare it again, and then nobody can carry out the old yes', async () => {
  const kim = await fixed('kim'), before = await n('questions'), c = await kim.call('leave_question', ASK), p = await at('kim', c)
  try { w.env.orgLearning = 'off'; const no = await p.yes(); assert.equal(no.status, 503); assert.match(main(no), /没有执行/); assert.match(main(no), /重新准备/); assert.doesNotMatch(main(no), /name="decision"/) } finally { w.env.orgLearning = 'on' }
  await rejects(kim.call('leave_question', {}, { intentId: c.intent_id }), 'CONFLICT'); assert.equal(await n('questions'), before); assert.deepEqual(await w.sql('SELECT status, payload, preview FROM confirmations WHERE id=$1', [c.intent_id]), [{ status: 'cancelled', payload: null, preview: null }])
  const later = main(await p.b.open(path(c))); assert.match(later, /没有执行任何操作/); assert.match(later, /重新准备/); assert.doesNotMatch(later, /已拒绝|name="decision"/, 'they did not refuse it')
  // Somebody named as the reviewer left meanwhile: the reason is said, and only preparing it again helps.
  await w.join('fay', 'studio'); const d = await kim.call('prepare_share', share('skill', { title: '指定审核', reviewer_id: 'user_fay' })), q = await at('kim', d)
  await w.sql(`UPDATE memberships SET status='removed' WHERE user_id='user_fay'`); const gone = await q.yes(); assert.ok(gone.status >= 400); assert.match(main(gone), /没有执行/); assert.doesNotMatch(main(gone), /name="decision"/); assert.match(main(gone), /重新准备/); assert.equal(await n(`submissions WHERE submitter_id='user_kim'`), 0)
  await rejects(kim.call('commit_share', { intent_id: d.intent_id }), 'CONFIRMATION_REQUIRED')
  // Agreed to too late: afterwards it does not say that they refused.
  const l = await kim.call('leave_question', ASK), late = await at('kim', l); await over(l); await late.yes(); assert.doesNotMatch(main(await late.b.open(path(l))), /已拒绝/)
})

test('what is not complete in another way than that something is missing is sent, and the page and the receipt say that it cannot be accepted like that', async () => {
  const una = await fixed('una'), c = await una.call('prepare_share', share('success', { title: '还差一处', details: { ...complete.success.details, environment_ref: 'env-unknown' } })), { b, yes } = await at('una', c), done = main(await yes()), SAYS = /内容还不完整，维护人还不能接受。请由智能体撤回这一份，补齐后再共享一次。/
  assert.match(done, SAYS); assert.doesNotMatch(done, /决定是否接受|不用再做别的/); const receipt = await una.call('commit_share', { intent_id: c.intent_id }); assert.match(receipt.next, SAYS); assert.equal(receipt.status, 'submitted')
  // The page of the proposal says the same, with what is missing, and so in English.
  const own = async () => main(await b.open(`/do/proposal/${receipt.submission_id}`)); assert.match(await own(), SAYS); await b.open('/language/en?next=/signed-in'); assert.match(await own(), /is not complete, so a maintainer cannot accept it yet/)
})

test('rights changed before the yes: the agent hears what the page says, and for a share which call prepares it again', async () => {
  const ivo = await fixed('ivo'), say = async (c: { intent_id: string }, op: string, share = op === 'commit_share') => rejects(share ? ivo.call(op, { intent_id: c.intent_id }) : ivo.call(op, {}, { intentId: c.intent_id }), 'CONFIRMATION_REQUIRED')
  const q = await ivo.call('leave_question', ASK), c = await ivo.call('prepare_share', share('skill', { title: '先准备好' })), AGAIN = '授权已变化，请重新预览并确认。'
  assert.equal((await say(q, 'leave_question')).message, '请先在安全页面核对并确认。'); await w.sql(`UPDATE orgs SET rights_epoch=rights_epoch+1 WHERE id='studio'`)
  assert.match(main((await at('ivo', q)).page), /组织内的权限已变化，请回到智能体重新预览/); for (const [x, op] of [[q, 'leave_question'], [c, 'commit_share']] as const) { const e = await say(x, op); assert.equal(e.message, AGAIN); assert.equal(e.details, undefined, 'no address that leads nowhere') }
  // commit_share cannot be called without intent_id, so it is not told to be.
  const late = await ivo.call('prepare_share', share('skill', { title: '太晚了' })); w.advance(24 * 60 + 1); const over = await say(late, 'commit_share')
  for (const m of [AGAIN, over.message]) assert.match(refused('CONFIRMATION_REQUIRED', m).message, /For a share, call prepare_share or propose_change again/)
})

test('too late, no longer a member, rights changed, organization closed, connection ended, somebody else signed in: nothing is done', async () => {
  const gus = await fixed('gus'), hal = await fixed('hal'), ask = () => gus.call('leave_question', ASK), before = await n('questions'), same = async (p: Page, says: RegExp) => { assert.match(main(p), says); assert.doesNotMatch(main(p), /已留给组织/); assert.equal(await n('questions'), before) }
  const old = await ask(), late = await at('gus', old); await over(old); await same(await late.yes(), /没有执行/)
  const other = await at('gus', await ask()), b = s.browser('hal'), own = await b.signedIn(await b.open('/connections'), 'hal'), csrf = /name="csrf" value="([^"]+)"/.exec(own.text)![1]!
  assert.equal((await b.submit({ ...other.page }, { decision: 'approve' })).status, 403); assert.equal((await b.submit({ ...other.page }, { decision: 'approve', csrf })).status, 404); assert.equal(await n('questions'), before)
  await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`); await same(await other.yes(), /暂时只有所有者可以进入/); await w.sql(`UPDATE orgs SET access_paused=false WHERE id='studio'`)
  const narrowed = await at('gus', await ask()); await (await w.session('mei', 'claude_code', 'studio')).confirmed('set_member_permissions', { user_id: 'user_gus', permissions: ['member', 'maintainer'] }); await same(await narrowed.yes(), /没有执行/)
  const cut = await at('gus', await ask()); await gus.call('revoke_connection', {}).catch(async () => w.sql(`UPDATE connections SET status='revoked', epoch=epoch+1 WHERE id=$1`, [gus.principal.connectionId])); await same(await cut.yes(), /已断开|没有执行/)
  const c = await hal.call('leave_question', ASK), out = await at('hal', c); await (await w.session('mei', 'claude_code', 'studio')).confirmed('remove_member', { user_id: 'user_hal' }); await same(await out.yes(), /没有执行/)
})

test('through the Companion nothing changes: the page records the yes and the agent carries it out', async () => {
  await w.join('ivy', 'studio'); const ivy = await w.session('ivy', 'claude_code', 'studio'), c = await ivy.call('leave_question', ASK), before = await n('questions'); assert.equal(c.next, undefined)
  const done = main(await (await at('ivy', c)).yes()); assert.match(done, /^<h1>已确认<\/h1><p>请回到你的智能体继续。<\/p>/); assert.doesNotMatch(done, /不用再做别的/, 'the agent still has to do it'); assert.ok(done.includes(`href="${path(c)}">还没有执行，可以收回同意<`)); assert.equal(await n('questions'), before)
  assert.equal((await ivy.call('leave_question', {}, { intentId: c.intent_id })).status, 'waiting'); assert.equal(await n('questions'), before + 1); await rejects(ivy.call('leave_question', {}, { intentId: c.intent_id }), 'CONFLICT')
  assert.match((await ivy.call('prepare_share', share('skill', { title: '另一份' }))).next, /确认后再调用 commit_share/)
})

test('what is shared stands first, nothing empty stands in its way, and all a person has to judge is in view before the button', async () => {
  const kai = await fixed('kai'), view = async (c: any) => { const page = main((await at('kai', c)).page), cut = page.indexOf('<details'); return { page, seen: page.slice(0, cut), folded: page.slice(cut, page.indexOf('</details>')) } }
  const c = await kai.call('prepare_share', share('skill', { title: '先看正文', origin: undefined })), { page, seen, folded } = await view(c), order = ['<dt>标题<', '<dt>正文<', '<dt>步骤<', '<dt>适用范围<', '<dt>提交到<', '<dt>可见范围<', '<dt>谁能看到你的名字<', '<dt>允许导出<', '<dt>许可<'].map((x) => seen.indexOf(x))
  assert.ok(order.every((n) => n > 0), String(order)); assert.deepEqual(order, order.toSorted((a, b) => a - b)); assert.ok(page.indexOf('<details') < page.indexOf('name="decision"'))
  for (const none of ['指定检查人', '能阅读的人', '还缺少', '与之矛盾的版本', '内容相同的版本', '相似内容', '基线版本', '所依据的版本']) assert.ok(!page.includes(`<dt>${none}</dt>`), none)
  // The long number, the notation and where the text comes from are one tap away, and not dropped.
  for (const x of [c.digest, '核对码', '无法核实内容来自哪个组织', '输入格式']) assert.deepEqual([seen.includes(x), folded.includes(x)], [false, true], x)
  assert.deepEqual([c.preview.reviewer, c.preview.flags, c.preview.readers], [null, ['origin_unknown'], 'org'], 'the preview itself is as it was')
  // For chosen people, and unfinished: who they are and what is missing stay in view.
  await w.join('lea', 'studio'); const some = await view(await (await w.session('kai', 'claude_code', 'studio')).call('prepare_share', share('skill', { title: '只给一个人', audience: 'restricted', reader_ids: ['user_lea'], reviewer_id: 'user_lea', details: { ...complete.skill.details, search_words: ['字幕\u2060'] } }))); for (const x of ['<dt>能阅读的人</dt><dd><ul><li>lea', '<dt>指定检查人</dt><dd>lea', '<dt>还缺少</dt>', '内容不完整，审核前需要补齐']) assert.ok(some.seen.includes(x), x)
  // A change: why, then what differs, then the whole text. The version it changes is not called similar.
  const changing = await kai.call('prepare_share', share('skill', { asset_id: 'skill', base_revision: 1, title: '字幕重叠检查，改过' })), { seen: change } = await view(changing); assert.ok(changing.preview.similar.some((x: any) => x.ref === 'skill@1')); assert.ok(changing.preview.hints.includes('basis_missing')); assert.match(change, /<dt>基线版本<\/dt><dd>skill@1/); assert.ok(change.indexOf('<dt>差异<') > 0 && change.indexOf('<dt>差异<') < change.indexOf('<dt>正文<')); assert.doesNotMatch(change.split('<dt>相似内容<')[1]?.split('<dt>基线版本<')[0] ?? '', /skill@/); assert.doesNotMatch(change, /没有写明依据哪一份固定版本/)
})

test('where a person confirms their own new text, the page says that it is here already and who can see it; nowhere else', async () => {
  const lou = await fixed('lou'), HERE = /这份内容已经到达 A2A\.FUN，组织里只有你能看到。不确认，过了有效期就清除。/
  const q = await lou.call('leave_question', ASK); assert.doesNotMatch(JSON.stringify(q.preview), /已到达/); assert.match(main((await at('lou', q)).page), HERE); assert.match(main((await at('lou', await lou.call('prepare_share', share('skill', { title: '已经到达' })))).page), HERE)
  for (const c of [await lou.call('leave_org', { org_id: 'studio' }), await lou.call('create_org', { name: '新的' })]) assert.doesNotMatch(main((await at('lou', c)).page), HERE)
})
