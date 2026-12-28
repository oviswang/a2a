/** The pages under /do: a person decides, checks, approves and invites there, by the same rules, and with the same traces, as through a client. */
import { canFillIn, fillIn } from '#core/util.ts'
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { rejects, world, type Session, type World } from '../harness.ts'
import { startTestService, type Browser, type Page } from '#service/testing.ts'
import { viewWaiting } from '#domain/act.ts'
import { control } from '../../scripts/service-control.ts'
import { accept, applicability, complete, judgeAll, markVerified, put, share, submit, traces } from './assets-fixtures.ts'

const close: (() => Promise<void>)[] = []
after(async () => { for (const c of close) await c() })
/** mei owns and keeps, ana keeps, lin and zhou only belong. */
async function studio() {
  const w = await world(); await w.join('ana', 'studio', ['member', 'maintainer']); await judgeAll(w)
  const s = await startTestService(w); close.push(s.close)
  const as = async (u: string) => { const b = s.browser(u); await b.signedIn(await b.open('/login'), u); return b }
  const [mei, ana, lin] = [await w.session('mei', 'claude_code', 'studio'), await w.session('ana', 'claude_code', 'studio'), await w.session('lin', 'claude_code', 'studio')]
  return { w, s, mei, ana, lin, web: { mei: await as('mei'), ana: await as('ana'), lin: await as('lin') }, as }
}
const main = (p: Page): string => /<main>([\s\S]*)<\/main>/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a page`)
/** The number of the request differs every time, and signing out leads back to the address that was asked for. */
const alike = (html: string) => html.replace(/req_[0-9a-f]+/g, '').replace(/name="next" value="[^"]*"/g, '')
const hidden = (html: string): [string, string][] => [...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1]!, m[2]!])
/** Presses one button: the form that holds it, with its hidden fields. */
function press(b: Browser, page: Page, [name, value]: [string, string], fields: Record<string, string> = {}, headers: Record<string, string> = {}): Promise<Page> {
  const form = [...main(page).matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)].find((f) => f[2]!.includes(`name="${name}" value="${value}"`)) ?? assert.fail(`no button ${name}=${value} on ${page.url}: ${main(page)}`)
  const body = new URLSearchParams([...hidden(form[2]!).filter(([k]) => !(k in fields)), ...Object.entries(fields), [name, value]])
  return b.open(new URL(/action="([^"]+)"/.exec(form[1]!)?.[1] ?? page.url, page.url).href, { method: 'POST', body, headers })
}
const has = (page: Page, button: string) => main(page).includes(`value="${button}"`)
const events = async (w: World, action: string) => (await w.sql(`SELECT actor, action, org_id FROM audit_log WHERE action=$1`, [action]))
const status = async (w: World, ref: string) => (await w.sql(`SELECT status FROM asset_versions WHERE org_id='studio' AND asset_id||'@'||revision=$1`, [ref]))[0]!['status']
const CHECK = { rubric: 'judgment@1', sample: '春节片头 第 3 版', verdict: 'pass', reasons: '逐条核对过，重叠都能找出来。', blind: 'yes', holdout: 'yes' }
const candidate = async (from: Session, keeper: Session, more = {}): Promise<string> => (await accept(keeper, (await submit(from, share('skill', { title: '字幕重叠检查', ...more }))).submission_id)).ref

test('from proposal to approval on the pages alone, with the same records as through a client', async () => {
  const { w, lin, web } = await studio(), sent = await submit(lin, share('skill', { title: '字幕重叠检查' })), at = `/do/proposal/${sent.submission_id}`
  assert.match(main(await web.ana.open('/do')), new RegExp(`href="${at}"`))
  let page = await web.ana.open(at); assert.equal(page.status, 200); assert.match(main(page), /先校验起止/); assert.match(main(page), /接受以后/)
  page = await press(web.ana, page, ['decision', 'accept'], { reason: '内容完整，进入检查' }); assert.equal(page.status, 200, main(page))
  // Whoever accepted it and may go on is on the page for that at once.
  assert.match(page.url, /\/accepted$/); assert.match(main(page), /已接受。现在可以检查和批准/); const ref = /\/do\/version\/([^/]+)\/studio\//.exec(page.url)?.[1] ?? assert.fail(page.url); assert.equal(await status(w, ref), 'candidate')

  // One independent maintainer: first the check, and only then the approval.
  assert.match(main(await web.ana.open(at)), /下一步：要有人试用并检查[^]*打开这个版本，检查和批准/)
  page = await web.ana.open(`/do/version/${ref}`); assert.match(main(page), /第一步：你的检查/); assert.match(main(page), /第二步：批准/); assert.equal(has(page, 'approve'), false)
  page = await press(web.ana, page, ['step', 'review'], CHECK); assert.match(main(page), /请核对你的检查|确认提交/); assert.equal((await w.sql(`SELECT 1 FROM reviews WHERE target_id=$1`, [ref.split('@')[0]])).length, 0, 'nothing is written before it is confirmed')
  page = await press(web.ana, page, ['step', 'confirm']); assert.equal(page.status, 200, main(page)); assert.equal(has(page, 'approve'), true); assert.match(main(await web.ana.open('/do')), new RegExp(`/do/version/${ref}"><strong>字幕重叠检查</strong><small>[^<]*可以批准`))
  const [r] = await w.sql(`SELECT reviewer_id, reviewer_kind, independent, verdict, sample_digest FROM reviews WHERE target_id=$1`, [ref.split('@')[0]])
  assert.deepEqual([r!['reviewer_id'], r!['reviewer_kind'], r!['independent'], r!['verdict']], ['user_ana', 'human', true, 'pass']); assert.match(r!['sample_digest'], /^text:[0-9a-f]{40}$/)
  page = await press(web.ana, page, ['step', 'approve'], { reason: '检查通过，可以给大家用' }); assert.match(page.text, /已批准/); assert.equal(await status(w, ref), 'verified')
  for (const action of ['resolve_submission', 'record_review', 'approve_version']) assert.deepEqual(await events(w, action), [{ actor: 'user_ana', action, org_id: 'studio' }], action)
  const left = main(await web.ana.open('/do')); assert.ok(!left.includes(ref) && !left.includes(sent.submission_id))
  // The page of the proposal no longer says that somebody has to check it, for whoever decided and for whoever wrote it.
  for (const b of [web.ana, web.lin]) { const over = main(await b.open(at)); assert.match(over, /这个版本现在：已批准/); assert.match(over, />打开这个版本</); assert.doesNotMatch(over, /下一步|检查和批准/) }
  await w.sql(`UPDATE asset_versions SET status='suspended' WHERE org_id='studio' AND asset_id=$1`, [ref.split('@')[0]]); assert.match(main(await web.lin.open(at)), /这个版本现在：已停用/)
})

test('nobody decides on their own work, whether they press or post', async () => {
  const { w, mei, ana, web } = await studio(), sent = await submit(mei, share('skill', { title: '我自己的方法' })), at = `/do/proposal/${sent.submission_id}`, OWN = /这是你自己提交的内容，要由另一位维护人批准/
  let page = await web.mei.open(at); assert.match(main(page), OWN); assert.equal(has(page, 'accept'), false)
  const other = await web.ana.open(at), form = Object.fromEntries(hidden(main(other))), csrf = Object.fromEntries(hidden(main(await web.mei.open('/do/invite/studio'))))
  page = await web.mei.open(at, { method: 'POST', body: new URLSearchParams({ ...form, ...csrf, decision: 'accept', reason: '我觉得很好' }) }); assert.match(main(page), OWN)
  assert.deepEqual(await w.sql(`SELECT status FROM submissions WHERE submission_id=$1`, [sent.submission_id]), [{ status: 'submitted' }])
  const ref = (await accept(ana, sent.submission_id)).ref as string, v = `/do/version/${ref}/studio`
  page = await web.mei.open(v); assert.match(main(page), OWN); for (const b of ['review', 'approve']) assert.equal(has(page, b), false)
  await web.mei.open(v, { method: 'POST', body: new URLSearchParams({ ...csrf, once: 'page_0123456789', seen: 'x', step: 'approve', reason: '我觉得很好' }) })
  await web.mei.open(v, { method: 'POST', body: new URLSearchParams({ ...csrf, once: 'page_0123456790', seen: 'x', step: 'confirm', ...CHECK }) })
  assert.equal(await status(w, ref), 'candidate'); assert.equal((await w.sql(`SELECT 1 FROM reviews WHERE target_id=$1`, [ref.split('@')[0]])).length, 0)
  assert.match(main(await web.mei.open('/do')), /你提交的，等别人处理/)
})

test('what changed after it was shown is not done, and a second tap does nothing twice', async () => {
  const { w, lin, ana, web } = await studio(), sent = await submit(lin, share('skill', { title: '字幕重叠检查' })), at = `/do/proposal/${sent.submission_id}`
  const old = await web.ana.open(at)
  await w.sql(`UPDATE submissions SET content=jsonb_set(content,'{title}','"换过的标题"'), version=version WHERE submission_id=$1`, [sent.submission_id])
  let page = await press(web.ana, old, ['decision', 'accept'], { reason: '内容完整，进入检查' })
  assert.equal(page.status, 409); assert.match(main(page), /内容刚刚有变化，还没有执行。请重新核对。/); assert.match(main(page), /换过的标题/); assert.match(main(page), /内容完整，进入检查<\/textarea>/, 'what was typed is kept')
  assert.equal((await events(w, 'resolve_submission')).length, 0)
  const body = new URLSearchParams([...hidden(main(page).split('</form>')[0]!), ['decision', 'accept'], ['reason', '内容完整，进入检查']]), [a, b] = await Promise.all([web.ana.open(at, { method: 'POST', body }), web.ana.open(at, { method: 'POST', body })])
  assert.deepEqual([a!.status, b!.status], [200, 200]); assert.equal((await events(w, 'resolve_submission')).length, 1)

  const ref = await candidate(lin, ana); await ana.confirmed('record_review', { target: `asset:${ref}`, sample_digest: 'sample-a', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。' })
  const before = await web.ana.open(`/do/version/${ref}/studio`); await w.join('ben', 'studio', ['member', 'maintainer'])
  const ben = await w.session('ben', 'claude_code', 'studio'); await ben.confirmed('record_review', { target: `asset:${ref}`, sample_digest: 'sample-b', rubric_ref: 'judgment@1', verdict: 'fail', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c2', result: 'fail' }], reasons: '第二条没有找出来。' })
  page = await press(web.ana, before, ['step', 'approve'], { reason: '检查通过' }); assert.notEqual(page.status, 200); assert.equal(await status(w, ref), 'candidate')
})

test('only an owner invites and appoints; the invitation can be passed on in both languages', async () => {
  const { w, web, s } = await studio(), ACTION = '/do/invite/studio'
  let page = await web.ana.open('/do/invite'); assert.equal(page.status, 403); assert.equal(has(page, 'invite'), false)
  const csrf = Object.fromEntries(hidden(main(await web.ana.open('/connections')) + '<input type="hidden" name="x" value="y">'))
  page = await web.ana.open(ACTION, { method: 'POST', body: new URLSearchParams({ ...csrf, step: 'invite', email: 'eve@demo.invalid', level: 'owner', days: '3' }) }); assert.equal(page.status, 403)
  assert.equal((await w.sql(`SELECT 1 FROM invitations WHERE org_id='studio' AND status='pending'`)).length, 0)

  page = await web.mei.open('/do/invite'); assert.equal(new URL(page.url).pathname, '/do/invite')
  page = await press(web.mei, page, ['step', 'invite'], { email: 'eve@demo.invalid', level: 'maintainer', days: '7' }); assert.match(main(page), /eve@demo\.invalid/); assert.equal((await w.sql(`SELECT 1 FROM invitations WHERE org_id='studio'`)).length, 0)
  page = await press(web.mei, page, ['step', 'confirm']); assert.match(main(page), /我们不会发送任何消息/)
  assert.match(main(page), /mei 邀请你加入 A2A\.FUN 上的「[^」]+」。请用 eve@demo\.invalid 登录，[^，]+前有效。打开链接查看并加入：http:\/\/127\.0\.0\.1:\d+\/do\/join\/inv_\w+</); assert.match(main(page), /mei invited you to join [^<]+Sign in with eve@demo\.invalid\. Valid until [^<]+Open the link to see it and join: http:\/\/127\.0\.0\.1:\d+\/do\/join\/inv_\w+</)
  assert.match(main(page), /href="mailto:eve@demo\.invalid\?subject=/)
  const [i] = await w.sql(`SELECT target_email, permissions FROM invitations WHERE org_id='studio'`); assert.deepEqual(i, { target_email: 'eve@demo.invalid', permissions: ['member', 'maintainer'] })
  // It is still there later, and can be withdrawn.
  page = await web.mei.open(ACTION); assert.match(main(page), /打开链接查看并加入：http:\/\/127\.0\.0\.1:\d+\/do\/join\/inv_/)
  await press(web.mei, page, ['step', 'revoke']); assert.equal((await w.sql(`SELECT status FROM invitations WHERE org_id='studio'`))[0]!['status'], 'revoked')

  // Appointing somebody who is here already. That is a matter of their rights; who looks after one item is another one, on another page and under another name.
  page = await web.mei.open(ACTION); assert.match(main(page), /<details id="members"><summary>调整成员权限…</); assert.match(page.text, /<title>邀请成员、调整权限/); assert.doesNotMatch(main(page) + main(await web.mei.open('/do/people')), /指定(新的)?维护人/); page = await press(web.mei, page, ['step', 'member'], { member: 'user_lin', new_level: 'maintainer' }); page = await press(web.mei, page, ['step', 'confirm']); assert.match(page.text, /已调整/)
  assert.deepEqual((await w.sql(`SELECT permissions FROM memberships WHERE org_id='studio' AND user_id='user_lin'`))[0]!['permissions'].sort(), ['maintainer', 'member'])
  for (const action of ['invite_member', 'revoke_invite', 'set_member_permissions']) assert.deepEqual(await events(w, action), [{ actor: 'user_mei', action, org_id: 'studio' }], action)
  assert.ok(!w.logs.join('').includes('eve@demo.invalid')); assert.ok(s)
})

test('members without that task see no button, and strangers see nothing at all', async () => {
  const { w, lin, ana, web, as } = await studio(), sent = await submit(ana, share('skill', { title: '只有维护人处理' })), at = `/do/proposal/${sent.submission_id}`
  assert.equal(main(await web.lin.open('/do')).includes(sent.submission_id), false)
  const seen = await web.lin.open(at), gone = await web.lin.open('/do/proposal/sub_nothing'); assert.equal(seen.status, 404); assert.equal(alike(main(seen)), alike(main(gone)))
  const csrf = Object.fromEntries(hidden((await web.ana.open(at)).text)); assert.ok(csrf['csrf'])
  const post = await web.lin.open(at, { method: 'POST', body: new URLSearchParams({ ...csrf, decision: 'accept', reason: '我来接受' }) }); assert.notEqual(post.status, 200); assert.equal((await events(w, 'resolve_submission')).length, 0)
  const ref = await candidate(ana, await w.session('mei', 'claude_code', 'studio')); await w.person('bob'); const bob = await as('bob')
  for (const path of [`/do/version/${ref}`, `/do/version/${ref}/studio`, at, '/do/invite/studio']) { const p = await bob.open(path); assert.equal(p.status, 404, path); assert.ok(!p.text.includes('字幕重叠检查')) }
  // A member who was asked to check may do that, but never approve.
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g-lin',$1,1,'user_lin','{read,review}','review','user_mei')`, [ref.split('@')[0]])
  const p = await web.lin.open(`/do/version/${ref}/studio`); assert.equal(has(p, 'review'), true); assert.equal(has(p, 'approve'), false); assert.doesNotMatch(main(p), /第二步/)
  await rejects(lin.call('approve_version', { ref, reason: '可以' }), 'FORBIDDEN')
})

test('before one\'s own check, neither the author nor that others have checked can be read or inferred', async () => {
  const { w, lin, mei, ana, web } = await studio(), ref = await candidate(lin, mei), at = `/do/version/${ref}/studio`
  const plain = (p: Page) => main(p).replace(/name="(csrf|once|seen)" value="[^"]*"/g, '')
  const quiet = [plain(await web.ana.open(at)), plain(await web.ana.open('/do'))]; assert.match(quiet[0]!, /你检查之后才显示/); assert.ok(!quiet[0]!.includes('>lin<'))
  await w.join('zed', 'studio', ['member', 'maintainer']); const zhou = await w.session('zed', 'claude_code', 'studio')
  await zhou.confirmed('record_review', { target: `asset:${ref}`, sample_digest: 'sample-z', rubric_ref: 'judgment@1', verdict: 'fail', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'z1', result: 'fail', must_pass: true }], reasons: '周的理由不能提前看到。' })
  const after_ = [plain(await web.ana.open(at)), plain(await web.ana.open('/do'))]; for (const t of after_) for (const x of ['周的理由', '>zed<', 'sample-z', '>lin<']) assert.ok(!t.includes(x), x)
  assert.equal(after_[1], quiet[1], 'the list says the same'); assert.equal(after_[0], quiet[0], 'and so does the page')
  // Asked to approve all the same, it says what the operation says: only what is missing, and nothing of a failed check.
  const ahead = plain(await press(web.mei, await web.mei.open(at), ['step', 'ahead'])); assert.match(ahead, /不说明他人是否评审过/); assert.ok(!ahead.includes('周的理由'))
  assert.ok(ana)
})

test('a maintainer approves what somebody else has checked, without a check of their own', async () => {
  const { w, lin, ana, web } = await studio(), ref = await candidate(lin, ana), at = `/do/version/${ref}/studio`
  await ana.confirmed('record_review', { target: `asset:${ref}`, sample_digest: 'sample-a', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。' })
  const first = await web.mei.open(at); assert.ok(!main(first).includes('逐条核对，内容可用')); assert.equal(has(first, 'approve'), false)
  const ready = await press(web.mei, first, ['step', 'ahead']); assert.match(main(ready), /逐条核对，内容可用/)
  assert.equal((await press(web.mei, ready, ['step', 'approve'], { reason: '安娜检查过了' })).status, 200); assert.equal(await status(w, ref), 'verified')
})

test('whoever read what others said first can no longer give an independent check, on the page or through an agent', async () => {
  const { w, lin, ana, mei, web } = await studio(); await w.join('zed', 'studio', ['member', 'maintainer']); const zed = await w.session('zed', 'claude_code', 'studio')
  const PASS = { verdict: 'pass', cases: [{ id: 'z1', result: 'pass' }] }, ref = await candidate(lin, ana), at = `/do/version/${ref}/studio`, of = async (id: string) => (await reviews(w, ref)).filter((r) => r['reviewer_id'] === id).map((r) => [r['independent'], r['blind'], r['verdict']])
  await ana.confirmed('record_review', said(ref, PASS))
  // Opening the page shows nothing of it, so it takes nothing away. Asking to approve without a check does.
  const first = await web.mei.open(at); assert.match(main(first), /之后你再登记的检查只作参考/); await press(web.mei, first, ['step', 'ahead'])
  const again = await web.mei.open(at); assert.equal(has(again, 'both'), false); assert.equal(has(again, 'approve'), true); assert.match(main(again), /你已经看过别人的意见[^]*只作参考/)
  // A form that was open before is refused as one step and says so as the check alone.
  const old = await press(web.mei, first, ['step', 'both'], CHECK); assert.equal(old.status, 409); assert.deepEqual(await of('user_mei'), [])
  const look = await press(web.mei, first, ['step', 'review'], CHECK); assert.match(main(look), /你已经看过别人的意见，所以这次检查只作参考/); await press(web.mei, look, ['step', 'confirm']); assert.deepEqual(await of('user_mei'), [[false, false, 'pass']])
  // Through an agent, the preview of the approval is where the opinions are read. A second check does not wash it off.
  await mei.confirmed('assign_maintainer', { type: 'asset', id: ref.split('@')[0], user_id: 'user_zed' })
  assert.equal((await zed.call('approve_version', { ref, reason: '安娜检查过了' })).status, 'confirmation_required')
  for (const sample_digest of ['sample-y', 'sample-z']) { const r = await zed.confirmed('record_review', said(ref, { ...PASS, sample_digest })); assert.deepEqual([r.independent, r.counts_as], [false, '辅助意见']); assert.match(r.next, /批准/) }
  assert.deepEqual(await of('user_zed'), [[false, false, 'pass'], [false, false, 'pass']]); assert.equal((await zed.confirmed('approve_version', { ref, reason: '安娜检查过了' })).status, 'verified')
  // Where there was nothing to read, asking to approve takes nothing away.
  const next = await candidate(lin, zed); await rejects(zed.call('approve_version', { ref: next, reason: '看看' }), 'NOT_READY'); assert.equal((await zed.confirmed('record_review', said(next, PASS))).independent, true)
})

test('a check covers what must pass and what went wrong before, and says what to do when there is no standard', async () => {
  const { w, lin, ana, web } = await studio(), ref = await candidate(lin, await w.session('mei', 'claude_code', 'studio')), at = `/do/version/${ref}/studio`
  let page = await press(web.mei, await web.mei.open(at), ['step', 'review'], CHECK); page = await press(web.mei, page, ['step', 'confirm']); assert.equal(has(page, 'approve'), true, main(page))
  // Afterwards somebody names a case that must pass. It takes two people on that very example, so mei is asked for it, and approving waits.
  await ana.confirmed('record_review', { target: `asset:${ref}`, sample_digest: 'sample-hard', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'overlap-at-cut', result: 'pass', must_pass: true }], reasons: '转场处也能找出来。' })
  page = await web.mei.open(at); assert.match(main(page), /open:overlap-at-cut/); assert.equal(has(page, 'approve'), false)
  const not = await press(web.mei, page, ['step', 'review'], { rubric: 'judgment@1', verdict: 'pass', reasons: '转场处的重叠也找出来了。', 'open:overlap-at-cut': 'not_run' }); assert.equal(not.status, 422); assert.match(main(not), /只能记为未运行/); assert.match(main(not), /转场处的重叠也找出来了。<\/textarea>/)
  page = await press(web.mei, not, ['step', 'review'], { rubric: 'judgment@1', verdict: 'pass', reasons: '转场处的重叠也找出来了。', 'open:overlap-at-cut': 'pass', blind: 'yes', holdout: 'yes' }); page = await press(web.mei, page, ['step', 'confirm']); assert.equal(has(page, 'approve'), true, main(page))
  const [second] = await w.sql(`SELECT sample_digest FROM reviews WHERE reviewer_id='user_mei' AND target_id=$1 ORDER BY created_at DESC, review_id LIMIT 1`, [ref.split('@')[0]]); assert.equal(second!['sample_digest'], 'sample-hard')

  await w.sql(`UPDATE asset_versions SET status='suspended' WHERE org_id='studio' AND asset_id='judgment'`); const other = await candidate(lin, ana, { title: '另一个方法' })
  page = await web.ana.open(`/do/version/${other}/studio`); assert.match(main(page), /现在没有适用的标准/); assert.match(main(page), /已经为这类工作批准过自己的判断标准/); assert.equal(has(page, 'review'), false)
})

const reviews = (w: World, ref: string) => w.sql(`SELECT reviewer_id, verdict, independent, blind, rubric_ref, cases FROM reviews WHERE target_id=$1 ORDER BY created_at, review_id`, [ref.split('@')[0]])
const said = (ref: string, over = {}) => ({ target: `asset:${ref}`, sample_digest: 'sample-z', rubric_ref: 'judgment@1', verdict: 'fail', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'z1', result: 'fail' }], reasons: '有一处重叠没有找出来。', ...over })

test('a maintainer who wrote none of it records a check and approves with one button, as two steps in the records', async () => {
  const { w, lin, mei, ana, web } = await studio(), ref = await candidate(lin, mei), at = `/do/version/${ref}/studio`
  let page = await web.mei.open(at); assert.equal(has(page, 'both'), true); assert.match(main(page), /第二步：批准[^]*可见范围[^]*组织内全体成员[^]*登记我的检查并批准[^]*只登记我的检查/)
  // Not a pass, nothing tried, or nothing said: neither step is taken, and the entries stay.
  for (const [over, why] of [[{ verdict: 'fail' }, /只有检查通过，才能同时批准/], [{ sample: '' }, /哪个真实例子/], [{ reasons: '5/5' }, /不能只写分数/]] as const) {
    const no = await press(web.mei, page, ['step', 'both'], { ...CHECK, ...over }); assert.notEqual(no.status, 200); assert.match(main(no), why); assert.deepEqual([(await reviews(w, ref)).length, await status(w, ref)], [0, 'candidate'])
    if (!('reasons' in over)) assert.match(main(no), /逐条核对过，重叠都能找出来。<\/textarea>/)
    page = no
  }
  const form = main(page).split('</form>').find((f) => f.includes('value="both"'))!, body = new URLSearchParams([...hidden(form), ...Object.entries(CHECK), ['step', 'both']])
  const [a, b] = await Promise.all([1, 2].map(() => web.mei.open(at, { method: 'POST', body }))); assert.deepEqual([a!.status, b!.status], [200, 200], main(a!)); assert.match(main(a!), /已登记检查并批准/)
  assert.equal(await status(w, ref), 'verified'); assert.equal((await reviews(w, ref)).length, 1); for (const x of ['record_review', 'approve_version', 'review.recorded', 'version.approved']) assert.equal((await events(w, x)).length, 1, x)
  assert.ok(ana)
  // The author gets no such button, and posting it by hand does nothing.
  const own = await candidate(mei, ana), csrf = Object.fromEntries(hidden(main(await web.mei.open('/do/invite/studio')))); assert.equal(has(await web.mei.open(`/do/version/${own}/studio`), 'both'), false)
  await web.mei.open(`/do/version/${own}/studio`, { method: 'POST', body: new URLSearchParams({ ...csrf, once: 'page_0123456789', seen: 'x', step: 'both', ...CHECK }) }); assert.deepEqual([(await reviews(w, own)).length, await status(w, own)], [0, 'candidate'])
})

test('what the page could say beforehand stops both steps, and so does anything that goes wrong between them', async () => {
  const { w, lin, mei, web } = await studio(), [part, ref] = [await candidate(lin, mei, { title: '一个部分' }), await candidate(lin, mei)], at = `/do/version/${ref}/studio`, old = await web.mei.open(at)
  await mei.call('link_assets', { src: `asset:${ref}`, dst: `asset:${part}`, relation: 'depends_on', requirement: 'required', basis: '步骤里用到它' })
  let page = await press(web.mei, old, ['step', 'both'], CHECK); assert.equal(page.status, 409); assert.match(main(page), /内容刚刚有变化/); assert.equal(has(page, 'both'), false); assert.match(main(page), /还不能批准：[^]*它依赖的资料还没有批准/); assert.equal((await reviews(w, ref)).length, 0)
  const free = await candidate(lin, mei, { title: '不依赖别的' }), to = `/do/version/${free}/studio`
  await w.sql(`CREATE FUNCTION broken() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'broken'; END $$`); await w.sql(`CREATE TRIGGER broken BEFORE UPDATE ON asset_versions FOR EACH ROW EXECUTE FUNCTION broken()`)
  page = await press(web.mei, await web.mei.open(to), ['step', 'both'], CHECK); assert.equal(page.status, 500); assert.equal((await reviews(w, free)).length, 0, 'the check did not stay behind alone'); await w.sql('DROP TRIGGER broken ON asset_versions')
  const ready = await web.mei.open(to); await control(w.url, 'stop-writes'); assert.equal((await press(web.mei, ready, ['step', 'both'], CHECK)).status, 503); await control(w.url, 'resume-writes')
  assert.equal((await press(web.mei, ready, ['step', 'both'], CHECK)).status, 200); assert.equal(await status(w, free), 'verified')
})

test('the one button gives away nothing of what others said, and an objection keeps the approval waiting, not the check', async () => {
  const { w, lin, mei, web } = await studio(); await w.join('zed', 'studio', ['member', 'maintainer']); const zed = await w.session('zed', 'claude_code', 'studio'), plain = (p: Page) => main(p).replace(/name="(csrf|once|seen)" value="[^"]*"/g, '')
  for (const [over, waits] of [[{}, true], [{ hard_failure: true }, true], [{ cases: [{ id: 'z1', result: 'pass', must_pass: true }], verdict: 'pass' }, true], [{ cases: [{ id: 'z1', result: 'pass' }], verdict: 'pass' }, false]] as const) {
    const ref = await candidate(lin, mei), at = `/do/version/${ref}/studio`, quiet = await web.mei.open(at), seen = (p: Page) => /name="seen" value="([^"]+)"/.exec(main(p))![1]
    await zed.confirmed('record_review', said(ref, over)); const now = await web.mei.open(at); assert.equal(plain(now), plain(quiet)); assert.equal(seen(now), seen(quiet))
    const done = await press(web.mei, now, ['step', 'both'], CHECK); assert.equal(done.status, 200, main(done)); assert.equal((await reviews(w, ref)).filter((r) => r['reviewer_id'] === 'user_mei' && r['verdict'] === 'pass').length, 1, 'the check stands as it was given')
    assert.equal(await status(w, ref), waits ? 'candidate' : 'verified'); if (waits) { assert.match(done.url, /\/checked$/); assert.match(main(done), /<h1>你的检查已经登记<\/h1>[^]*这次没有同时批准/); assert.match(main(done), /还不能批准|必须通过的用例/) }
  }
  assert.equal((await events(w, 'version.approved')).length, 1)
})

test('reading on these pages does not use up what an agent would mention', async () => {
  const { w, lin, mei, web } = await studio(), ref = await candidate(lin, mei); await web.mei.open(`/do/version/${ref}/studio`); await web.mei.open('/do')
  assert.equal((await w.sql('SELECT 1 FROM attention_told')).length, 0); assert.equal((await mei.call('search_assets', { query: '没有这个' })).attention.to_check, 1)
})

test('an approved version that must not be used now says why, and tells whoever looks after it what helps', async () => {
  const { w, web } = await studio(); await put(w, 'cut@1', { keeper: 'ana' }); const seen = async (u: 'ana' | 'lin') => main(await web[u].open('/do/version/cut@1/studio'))
  assert.match(await seen('ana'), /这里没有需要你做的事/)
  await w.sql(`UPDATE asset_versions SET revalidate_at=$1 WHERE org_id='studio' AND asset_id='cut'`, [new Date(+w.clock - 1000)])
  const keeper = await seen('ana'); assert.match(keeper, /它到了复验日期，要重新检查。/); assert.doesNotMatch(keeper, /这个版本目前不建议使用。|这里没有需要你做的事/)
  assert.match(keeper, /给 cut@1 提一个修改/); assert.match(keeper, /停用 cut@1/); assert.match(keeper, /重新检查一个已批准的版本，目前需要 Claude Code 或 Codex 里的 A2A Companion/); assert.match(keeper, /oviswang\/a2a\/tree\/main\/adapters/)
  const reader = await seen('lin'); assert.match(reader, /请先联系维护人/, 'what get_version says'); assert.match(reader, /这里没有需要你做的事/); assert.doesNotMatch(reader, /提一个修改/)
  // In English as well, whatever the reason is.
  await web.lin.open('/language/en?next=/do'); const why = async () => /<p class="warn">([^<]*)</.exec(await seen('lin'))![1]!; assert.match(await why(), /Contact its maintainer first/)
  await w.sql(`UPDATE asset_versions SET revalidate_at=NULL WHERE org_id='studio' AND asset_id='cut'`); await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,severity,confirmed_at) VALUES ('studio','i-1','asset','cut',1,'wrong_result','critical',now())`); assert.doesNotMatch(await why(), /\p{Script=Han}/u)
})

test('the page of a proposal does not call its version approved once it must not be used, and leads there only who can open it', async () => {
  const { w, ana, lin, web } = await studio(), { submission_id: id } = await submit(lin, share('skill', { title: '后来停下' })), { ref } = await accept(ana, id), seen = async (u: 'ana' | 'lin') => main(await web[u].open(`/do/proposal/${id}`)), asset = ref.split('@')[0]; await markVerified(w, ref)
  assert.match(await seen('ana'), /这个版本现在：已批准。/); assert.match(await seen('ana'), /打开这个版本/); const NOT = /现在不要使用这个版本。/
  // Something serious was found against it: it can still be opened, and says why there.
  await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,severity,confirmed_at) VALUES ('studio','i-2','asset',$1,1,'wrong_result','critical',now())`, [asset])
  for (const u of ['ana', 'lin'] as const) { assert.match(await seen(u), NOT); assert.doesNotMatch(await seen(u), /已批准/); assert.match(await seen(u), /打开这个版本/) } await w.sql(`DELETE FROM issues WHERE issue_id='i-2'`)
  // Its license was withdrawn: nobody can open it.
  await w.sql(`UPDATE licenses SET status='revoked' WHERE org_id='studio' AND license_id=(SELECT license_id FROM asset_versions WHERE asset_id=$1)`, [asset]); assert.match(await seen('ana'), NOT); assert.doesNotMatch(await seen('ana'), /打开这个版本/)
  await web.ana.open('/language/en?next=/do'); assert.match(await seen('ana'), /Do not use this version now\./)
})

test('a suggested change: what changes and why comes first, sending it back names a reason, and its known failures are asked for', async () => {
  const { w, lin, web } = await studio(), change = { baseline_ref: 'skill@1', ...complete.skill, payload: { ...complete.skill.payload, steps: '先校验起止，再按半开区间比较' }, applicability, origin: { org_id: 'studio' }, counterexample: { input: '[0,1000) 与 [1000,1800)', expected: '不重叠', observed: '提示重叠' }, expected_change: '相邻不再误报', regression_refs: ['failure@1'], rollback_ref: 'skill@1', rollback_when: '一周内误报两次' }
  const first = await submit(lin, change, 'propose_change'), at = `/do/proposal/${first.submission_id}`; let page = await web.mei.open(at)
  assert.match(main(page), /改了什么[^]*半开区间[^]*为什么要改[^]*相邻不再误报[^]*修改后的完整内容/)
  page = await press(web.mei, page, ['decision', 'return'], { reason: '请补上第二个例子' }); assert.equal(page.status, 422); assert.match(main(page), /name="way" value="return" checked/); assert.match(main(page), /请补上第二个例子<\/textarea>/)
  page = await press(web.mei, page, ['decision', 'return'], { reason: '请补上第二个例子', reason_code: /name="reason_code" value="(\w+)"/.exec(main(page))![1]! }); assert.equal(page.status, 200); assert.match(main(page), /已退回/)
  const second = await submit(lin, { ...change, expected_change: '相邻的不再误报' }, 'propose_change'); page = await press(web.mei, await web.mei.open(`/do/proposal/${second.submission_id}`), ['decision', 'accept'], { reason: '例子清楚，进入检查' })
  const ref = /\/do\/version\/([^/]+)\/studio\//.exec(page.url)![1]!; page = await web.mei.open(`/do/version/${ref}/studio`); assert.match(main(page), /以前出过错的例子[^]*name="known:failure@1"/)
  // Whoever checks it sees what is new and why, before all of it, and nothing of who wrote it.
  assert.match(main(page), /你检查之后才显示[^]*改了什么[^]*和 skill@1 相比[^]*先校验起止，再比较[^]*半开区间[^]*为什么要改[^]*一周内误报两次[^]*相邻的不再误报[^]*修改后的完整内容/)
  // A version before it that this person may not read is neither shown nor named, and somebody who only uses methods is not shown the reasons.
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET scope='restricted' WHERE org_id='studio' AND asset_id='skill' AND revision=1; DELETE FROM grants WHERE org_id='studio' AND asset_id='skill' AND user_id='user_ana'; END $$`)
  const closed = main(await web.ana.open(`/do/version/${ref}/studio`)); assert.ok(!closed.includes('改了什么') && !closed.includes('skill@1') && !closed.includes('先校验起止，再比较')); assert.match(closed, /为什么要改[^]*相邻的不再误报/)
  page = await press(web.mei, page, ['step', 'review'], { ...CHECK, 'known:failure@1': 'pass' }); page = await press(web.mei, page, ['step', 'confirm']); assert.equal(has(page, 'approve'), true, main(page))
  const [r] = await w.sql(`SELECT cases FROM reviews WHERE reviewer_id='user_mei' AND target_id='skill' ORDER BY created_at DESC LIMIT 1`); assert.deepEqual(r!['cases'].map((c: any) => [c.id, c.result]), [['春节片头 第 3 版', 'pass'], ['failure@1', 'pass']])
})

test('one number in several organizations: the person chooses, and sees only that one', async () => {
  const { w, lin, web } = await studio(); await w.join('ana', 'guild', ['member', 'maintainer']); const both = await w.sql(`SELECT asset_id||'@'||revision AS ref FROM asset_versions WHERE status='verified' GROUP BY 1 HAVING count(DISTINCT org_id)>1 LIMIT 1`)
  const ref = both[0]?.['ref'] ?? assert.fail('the demo organizations share a number'), page = await web.ana.open(`/do/version/${ref}`); assert.match(main(page), /要打开哪一个/); assert.ok(main(page).includes(`/do/version/${ref}/studio"`) && main(page).includes(`/do/version/${ref}/guild"`))
  assert.equal((await web.ana.open(`/do/version/${ref}/studio`)).status, 200); assert.ok(lin)
})

test('during a stop the pages can be read and nothing is written, but an invitation can still be withdrawn', async () => {
  const { w, lin, web, mei } = await studio(), sent = await submit(lin, share('skill')), at = `/do/proposal/${sent.submission_id}`
  await mei.confirmed('invite_member', { email: 'eve@demo.invalid' }); const ready = await web.ana.open(at), people = await web.mei.open('/do/invite/studio')
  await control(w.url, 'stop-writes')
  const page = await press(web.ana, ready, ['decision', 'accept'], { reason: '内容完整，进入检查' }); assert.equal(page.status, 503); assert.equal((await events(w, 'resolve_submission')).length, 0)
  assert.equal((await web.ana.open('/do')).status, 200); assert.match(main(await web.ana.open('/do')), /role="alert"/)
  assert.equal((await press(web.mei, people, ['step', 'invite'], { email: 'x@demo.invalid', level: 'member', days: '3' })).status, 503)
  await press(web.mei, people, ['step', 'revoke']); assert.equal((await w.sql(`SELECT status FROM invitations WHERE org_id='studio'`))[0]!['status'], 'revoked')
  await control(w.url, 'resume-writes'); assert.equal((await press(web.ana, ready, ['decision', 'accept'], { reason: '内容完整，进入检查' })).status, 200)
})

test('foreign sites cannot post here, nothing is cached or framed, and what is written stays out of addresses and logs', async () => {
  const { w, lin, web, s } = await studio(), sent = await submit(lin, share('skill', { title: '绝密标题甲' })), at = `/do/proposal/${sent.submission_id}`, page = await web.ana.open(at)
  assert.equal((await press(web.ana, page, ['decision', 'accept'], { reason: '内容完整' }, { origin: 'https://evil.example' })).status, 403)
  assert.equal((await press(web.ana, page, ['decision', 'accept'], { reason: '内容完整', csrf: 'x' })).status, 403); assert.equal((await events(w, 'resolve_submission')).length, 0)
  for (const p of ['/do', at, '/do/invite']) { const r = await web.mei.open(p); assert.equal(r.headers.get('cache-control'), 'no-store', p); assert.match(r.headers.get('content-security-policy')!, /default-src 'none'/); assert.match(r.headers.get('content-security-policy')!, /frame-ancestors 'none'/); assert.doesNotMatch(r.text, /<script|onclick=/) }
  const back = await press(web.ana, page, ['decision', 'return'], { reason: '退回理由乙不进日志' }); assert.equal(back.status, 200); assert.equal(new URL(back.url).pathname, `${at}/done`); assert.equal(new URL(back.url).search, '')
  for (const x of ['绝密标题甲', '退回理由乙不进日志']) assert.ok(!(await traces(w, x)).includes('logs'), x)
  // Signing in first leads back to exactly the page an agent named, also when the @ came encoded.
  const fresh = s.browser('ana2'), ref = await candidate(lin, await w.session('ana', 'claude_code', 'studio')), asked = await fresh.open(`/do/version/${ref.replace('@', '%40')}`); assert.equal(new URL(asked.url).pathname, '/login')
  assert.equal(new URL((await fresh.signedIn(asked, 'ana')).url).pathname, `/do/version/${ref}`)
})

test('an agent gets the address of the page and nothing else happens; what has no page still names the Companion', async () => {
  const { w, s, lin, ana } = await studio(), ref = await candidate(lin, ana), auth = await s.authorize({ user: 'mei', clientName: 'Chat', singleOrg: 'studio' }), o = s.origin
  const say = async (op: string, input: object) => { const r = await s.http(auth.accessToken, op, { input }); assert.equal(r.body['code'], 'UNTRUSTED_SESSION', JSON.stringify(r.body)); return [r.body['message'], (r.body['details'] as any)?.page] }
  for (const [op, input, path] of [['invite_member', { email: 'eve@demo.invalid' }, '/do/invite'], ['set_member_permissions', { user_id: 'user_lin', permissions: ['member', 'maintainer'] }, '/do/invite'], ['remove_member', { user_id: 'user_lin' }, '/do/people'], ['assign_maintainer', { type: 'asset', id: 'skill', user_id: 'user_ana' }, '/do/people'], ['approve_version', { ref, reason: '好' }, `/do/version/${ref}`],
    ['record_review', { target: `asset:${ref}` }, `/do/version/${ref}`], ['resolve_submission', { submission_id: 'sub_1', expected_version: 1, decision: 'accept', reason: '好' }, '/do/proposal/sub_1'], ['resolve_submission', { submission_id: '../x y' }, '/do']] as const)
    assert.deepEqual(await say(op, input), [canFillIn(op) ? fillIn(op, `${o}${path}`).en : `This needs the person themselves. Give them this address and stop: ${o}${path}`, `${o}${path}`], op)
  assert.match((await say('create_capability', { capability_id: 'x' }))[0], /Companion/); assert.equal((await say('record_review', { target: 'capability:subtitle-check@2' }))[1], undefined)
  assert.equal((await w.sql(`SELECT 1 FROM confirmations WHERE action IN ('invite_member','approve_version')`)).length, 0)
})

test('the page lists exactly what the notice counts, for everybody', async () => {
  const { w, mei, ana, lin } = await studio(), sent = await submit(lin, share('skill', { title: '还没有处理' })), check = (s: Session, ref: string) => s.confirmed('record_review', { target: `asset:${ref}`, sample_digest: 'sample-a', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。' })
  const [judged, open, mine, needs] = [await candidate(lin, mei, { title: '检查过' }), await candidate(lin, mei, { title: '没检查' }), await candidate(ana, mei, { title: '安娜写的' }), await candidate(lin, mei, { title: '用到安娜的一部分' })]
  await check(mei, judged); await check(ana, judged)
  // Whoever wrote a part of something cannot check the whole independently, so it does not wait for their check.
  await mei.call('link_assets', { src: `asset:${needs}`, dst: `asset:${mine}`, relation: 'depends_on', requirement: 'required', basis: '步骤里用到它' })
  // An older candidate, once a newer version is approved, waits for nobody.
  await w.sql(`INSERT INTO asset_versions SELECT (v).* FROM (SELECT jsonb_populate_record(v, '{"revision":2,"status":"verified","submission_id":null}') AS v FROM asset_versions v WHERE v.org_id='studio' AND v.asset_id=$1) x`, [open.split('@')[0]])
  for (const user of ['mei', 'ana', 'lin', 'zhou']) {
    const page = (await viewWaiting(w.env, `user_${user}`)).orgs.find((o) => o.place.id === 'studio')!; await w.sql('DELETE FROM attention_told')
    const told = (await (await w.session(user, 'claude_code', 'studio')).call('search_assets', { query: '字幕' })).attention ?? {}
    assert.deepEqual([page.proposals.length, page.checks.length, page.approvals.length], [told.proposals ?? 0, told.to_check ?? 0, told.to_approve ?? 0], user)
    if (user === 'mei') assert.deepEqual([page.proposals.map((p) => p.id), page.checks.some((x) => x.ref === open), page.checks.some((x) => x.ref === needs), page.approvals.map((x) => x.ref)], [[sent.submission_id], false, true, [judged]])
    if (user === 'ana') assert.deepEqual([page.checks.some((x) => x.ref === needs), page.own.map((x) => x.ref)], [false, [mine]])
  }
})

test('a long list says how many there are and offers the rest, and the notice counts all of them', async () => {
  const { w, s, lin, ana, web } = await studio(), sent = await submit(lin, share('skill', { title: '样片 0' })), ref = await candidate(lin, await w.session('mei', 'claude_code', 'studio')), [id] = ref.split('@'), of = (html: string, what: string) => [...html.matchAll(new RegExp(`class="(?:go|button)" href="/do/${what}/`, 'g'))].length
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica;
    INSERT INTO submissions SELECT (jsonb_populate_record(s, jsonb_build_object('submission_id','sub_copy'||n,'asset_id','copy'||n,'confirmation_id','copy'||n))).* FROM submissions s, generate_series(1,55) n WHERE s.submission_id='${sent.submission_id}';
    INSERT INTO assets SELECT (jsonb_populate_record(a, jsonb_build_object('asset_id','more'||n))).* FROM assets a, generate_series(1,60) n WHERE a.org_id='studio' AND a.asset_id='${id}';
    INSERT INTO asset_versions SELECT (jsonb_populate_record(v, jsonb_build_object('asset_id','more'||n,'submission_id','more'||n,'title','更多 '||n))).* FROM asset_versions v, generate_series(1,60) n WHERE v.org_id='studio' AND v.asset_id='${id}'; END $$`)
  const told = (await ana.call('search_assets', { query: '没有这个' })).attention, some = main(await web.ana.open('/do')), all = await web.ana.open('/do/all/studio')
  assert.equal(told.proposals, 56); assert.ok(told.to_check > 60); assert.deepEqual([of(some, 'proposal'), of(some, 'version')], [50, 50])
  assert.match(some, /共 56 项，这里先列出 50 项。[^]*href="\/do\/all\/studio"/); assert.match(some, new RegExp(`共 ${told.to_check} 项，这里先列出 50 项`)); assert.deepEqual([of(main(all), 'proposal'), of(main(all), 'version'), main(all).includes('先列出')], [56, told.to_check, false])
  // Those who sent them see theirs in the same way. Somebody from outside gets nothing.
  assert.match(main(await web.lin.open('/do')), /共 \d+ 项，这里先列出 50 项/); assert.equal((await web.ana.open('/do/all/guild')).status, 404); assert.ok(!main(await web.mei.open('/do/all/studio')).includes('先列出'))
  const phone = s.browser('another phone'), back = await phone.signedIn(await phone.open('/do/all/studio'), 'ana'); assert.equal(new URL(back.url).pathname, '/do/all/studio')
})

test('no operation can reach what stands behind these pages', () => {
  const files = globSync('packages/domain/**/*.ts').filter((f) => !/domain\/(act|connect|keeping)\.ts$|core\/trusted\.ts$/.test(f)); assert.ok(files.length > 50)
  for (const f of files) assert.doesNotMatch(readFileSync(f, 'utf8'), /from '[^']*\/(act|keeping)\.ts'/, f)
})

/** What can be pressed in green without unfolding anything. */
const green = (p: Page): string[] => { let t = main(p), n; do { n = t; t = t.replace(/<details(?: class="[^"]*")?>(?:(?!<details)[^])*?<\/details>/g, '') } while (t !== n)
  // Of the answers to one question only the form of the chosen one is in sight, and with none chosen no form at all.
  if (t.includes('<div class="ways">')) { const way = /name="way" value="(\w+)" checked/.exec(t)?.[1]; t = t.replace(/<div class="way-(\w+)">[^]*?<\/form><\/div>/g, (all, w) => (w === way ? all : '')) }
  if (/<form class="both"/.test(t) && !/name="verdict"[^>]* checked/.test(t)) t = t.replace(/<div class="actions">[^]*?<\/div>/g, '')
  return [...t.matchAll(/<button(?![^>]*(?:class="(?:plain|link)[ "]| hidden))[^>]*>([^<]*)<|<a class="button" [^>]*>([^<]*)</g)].map((m) => m[1] ?? m[2]!) }

test('every page has one green button for what to do now, and none where nothing is left to do', async () => {
  const { w, mei, ana, lin, web, as } = await studio(), DO = '/do'; w.env.platformFeedback = 'on'; const is = (p: Page, h1: string, ...buttons: string[]) => { assert.deepEqual([/<h1>([^<]*)</.exec(main(p))![1], green(p)], [h1, buttons], main(p)); return p }
  // Nothing waits: one line, and the settings are folded away.
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE org_id='studio' AND status='candidate'; END $$`)
  assert.match(main(is(await web.mei.open(DO), '等你处理的事')), /现在没有等你处理的事。[^]*<details><summary>设置和记录<\/summary>[^]*邀请成员、调整权限[^]*组织成员[^]*value="feedback_off"/); assert.doesNotMatch(main(await web.mei.open(DO)), /feedback_on/)
  assert.doesNotMatch(main(is(await (await as('zhou')).open(DO), '等你处理的事')), /设置和记录/)
  // One thing on top with its button, what else waits below it as plain cards, and what waits for others small at the end.
  const [first, second] = [await submit(lin, share('skill', { title: '第一份' })), (w.advance(1), await submit(lin, share('skill', { title: '第二份' })))], at = `/do/proposal/${first.submission_id}`; await submit(ana, share('skill', { title: '安娜自己的' }))
  const list = main(is(await web.ana.open(DO), '等你处理的事', '处理这份提案')); assert.match(list, new RegExp(`有 2 件事等你处理，先做这一件。[^]*现在要做[^]*第一份[^]*class="button" href="${at}"[^]*接下来[^]*class="go" href="/do/proposal/${second.submission_id}"[^]*你提交的，等别人处理[^]*<p class="quiet"><a [^>]*>安娜自己的<`))
  assert.match(main(is(await web.lin.open(at), '你的提案')), /你不用做什么/)
  let page = is(await web.ana.open(at), '处理提案'); assert.match(main(page), /^\s*<h1>[^<]*<\/h1><p>先看完内容，再到最下面决定：接受，或者退回。<\/p>/)
  // Sending it back was refused: that is where they are now.
  is(await press(web.ana, page, ['decision', 'return'], { reason: 'password=hunter2hunter2' }), '处理提案', '退回修改')
  page = is(await press(web.ana, page, ['decision', 'return'], { reason: '请补上例子' }), '已退回', '继续处理下一项（还有 1 项）'); is(await web.ana.open(at), '查看提案', '继续处理下一项（还有 1 项）')
  page = is(await press(web.ana, await web.ana.open(`/do/proposal/${second.submission_id}`), ['decision', 'accept'], { reason: '清楚' }), '检查和批准'); const look = is(await press(web.ana, page, ['step', 'review'], CHECK), '请核对你的检查', '确认提交')
  is(await press(web.ana, look, ['step', 'confirm']), '你的检查已经登记', '批准'); const ref = /version\/([^/]+)\//.exec(page.url)![1]!
  const done = is(await press(web.ana, await web.ana.open(`/do/version/${ref}/studio`), ['step', 'approve'], { reason: '好用' }), '已批准'); assert.match(main(done), /不用再做别的，可以关闭这个页面。/); is(await web.lin.open(`/do/version/${ref}/studio`), '查看一个版本')
  // A check alone that ends it: the content is folded away.
  const third = await candidate(lin, mei, { title: '第三份' }), judged = is(await press(web.ana, await press(web.ana, await web.ana.open(`/do/version/${third}/studio`), ['step', 'review'], { ...CHECK, verdict: 'fail' }), ['step', 'confirm']), '你的检查已经登记'); assert.match(main(judged), /看这个版本|还不能批准/)
  // Inviting and changing rights are two things on one page. The green one is that at which they are.
  page = is(await web.mei.open('/do/invite/studio'), '邀请成员、调整权限', '下一步：核对'); assert.match(main(page), /<button name="step" value="invite">[^]*<button class="plain" name="step" value="member">/); assert.match(main(await press(web.mei, page, ['step', 'member'])), /<button class="plain" name="step" value="invite">[^]*<button name="step" value="member">/)
  for (const n of [1, 2]) { const asked = await press(web.mei, page, ['step', 'invite'], { email: Array.from({ length: n }, (_, i) => `p${n}${i}@demo.invalid`).join('\n'), level: 'member' }); is(await press(web.mei, asked, ['step', 'confirm']), n === 1 ? '还差一步：把邀请发给对方' : '还差一步：把邀请发给每个人', ...(n === 1 ? ['用我的邮件应用发送'] : [])) }
  assert.deepEqual(green(await web.mei.open('/do/invite/studio')), ['下一步：核对']); assert.deepEqual(green(await web.mei.open('/do/people/studio')), []); assert.deepEqual(green(await web.mei.open('/do/leave/studio')), ['指定另一位所有者']); assert.deepEqual(green(await web.lin.open('/do/leave/studio')), [], 'what takes something away is not green')
  // Whoever has no agent that works, or belongs nowhere, has one thing to do: connect.
  assert.deepEqual(green(await (await as('zhou')).open('/connections')), ['怎么加入和连接'])
})

test('an owner who is alone is offered a second person only while nothing else waits', async () => {
  const { w, mei, web } = await studio(); await w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id='user_ana'`); await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE org_id='studio' AND status='candidate'; END $$`)
  await submit(mei, share('skill', { title: '只有我自己' })); assert.deepEqual(green(await web.mei.open('/do')), ['邀请一位，或把一位成员设为维护人']); await submit(await w.session('lin', 'claude_code', 'studio'), share('skill', { title: '林的' }))
  const page = await web.mei.open('/do'); assert.deepEqual(green(page), ['处理这份提案']); assert.match(main(page), /你提交的，等别人处理[^]*class="button plain" href="\/do\/invite\/studio"/)
})

test('the first line is true for whoever reads it: what is stuck, what is only for reference and what is held back', async () => {
  const { w, mei, ana, lin, web, as } = await studio(), first = (p: Page) => /^\s*<h1>[^]*?<div class="facts">/.exec(main(p))?.[0] ?? assert.fail(main(p))
  // Sent back: the reason and what to do come before the content.
  const sent = await submit(lin, share('skill', { title: '林的' })), at = `/do/proposal/${sent.submission_id}`; assert.match(first(await web.lin.open(at)), /你不用做什么，等别人处理就好。/)
  // Incomplete, which only an old one can be: nobody can accept it, so waiting is the wrong advice.
  const { content } = (await w.sql(`SELECT content FROM submissions WHERE submission_id=$1`, [sent.submission_id]))[0] as { content: { payload: Record<string, unknown> } }, { steps: _, ...rest } = content.payload
  const store = (c: object) => w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE submissions SET content='${JSON.stringify(c).replaceAll("'", "''")}' WHERE submission_id='${sent.submission_id}'; END $$`)
  await store({ ...content, payload: rest }); const stuck = await web.lin.open(at); assert.match(first(stuck), /内容还不完整，维护人还不能接受/); assert.doesNotMatch(main(stuck), /你不用做什么/)
  const keeper = await web.ana.open(at); assert.match(main(keeper), /内容还不完整，不能接受/); assert.doesNotMatch(main(keeper), /name="way" value="accept"|name="decision" value="accept"/); await store(content)
  await press(web.ana, await web.ana.open(at), ['decision', 'return'], { reason: '请补上例子' }); assert.match(first(await web.lin.open(at)), /请补上例子/)
  const ref = await candidate(lin, mei), page = `/do/version/${ref}/studio`;   const own = await web.lin.open(page); assert.match(first(own), /你不用做什么，等别人处理就好。/); assert.ok(ana)
  // Whoever has read what others said, and has not checked, has done nothing yet and is not told that they have.
  await w.sql(`INSERT INTO audit_log(org_id,actor,action,object_ref,detail) VALUES ('studio','user_ana','asset.read',$1,'{"opinions":true}')`, [ref]); assert.match(first(await web.ana.open(page)), /你已经看过别人的意见，所以你再登记的检查只作参考。独立检查要由别人来做。/); assert.doesNotMatch(main(await web.ana.open(page)), /你这一步已经完成/)
  // Where only owners may enter at the moment, everything of the organization says so, and not that nothing waits.
  await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`); try { for (const path of ['/do', '/do/all/studio']) { const p = main(await (await as('zhou')).open(path)); assert.match(p, /组织正在核对成员和授权，暂时只有所有者可以进入。/, path); if (path !== '/do') assert.doesNotMatch(p, /现在没有等你处理的事/) } } finally { await w.sql(`UPDATE orgs SET access_paused=false WHERE id='studio'`) }
})

test('an organization with one maintainer says at the top of their own proposal that a second one is needed', async () => {
  const { w, mei, web } = await studio(); await w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id='user_ana'`); const sent = await submit(mei, share('skill', { title: '只有我自己' })), p = main(await web.mei.open(`/do/proposal/${sent.submission_id}`))
  assert.doesNotMatch(p, /你不用做什么/); assert.ok(p.indexOf('href="/do/invite/studio') > 0 && p.indexOf('href="/do/invite/studio') < p.indexOf('<div class="facts">'))
})

test('a form that came too late has a link that opens the page afresh, and says nothing of connecting to whoever is connected', async () => {
  const { w, s, lin, web } = await studio(), sent = await submit(lin, share('skill', { title: '林的' })), at = `/do/proposal/${sent.submission_id}`; await s.authorize({ user: 'ana', clientName: 'Some Agent', singleOrg: 'studio' })
  const page = await web.ana.open(at), late = await web.ana.open(at, { method: 'POST', body: new URLSearchParams({ csrf: 'x', decision: 'accept', reason: '好' }) }); assert.equal(late.status, 403); assert.match(main(late), /页面已失效，请重新打开后再试。/); assert.deepEqual(green(late), ['重新打开这一页']); assert.match(main(late), new RegExp(`class="button" href="${at}"`)); assert.doesNotMatch(main(late), /怎么加入和连接/); assert.ok(page && w)
  assert.deepEqual(green(await web.ana.open('/do/proposal/none')), ['回到等你处理的事']); const out = await s.browser('zhou').open('/logout', { method: 'POST', body: new URLSearchParams() }); assert.deepEqual(green(out), []); assert.match(main(out), /怎么加入和连接/)
})
