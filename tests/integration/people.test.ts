/** Stopping, leaving, removing and handing over: what each of them ends, and what it leaves alone. Over real HTTP. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world, type Session } from '../harness.ts'
import { startTestService, type Browser, type Page } from '#service/testing.ts'
import { control } from '../../scripts/service-control.ts'
import { accept, approve, judgeAll, share, submit } from './assets-fixtures.ts'

const close: (() => Promise<void>)[] = []
after(async () => { for (const c of close) await c() })
/** mei owns studio, ana and bo keep things there, lin and zhou only belong. lin owns guild, alone. */
async function studio() {
  const w = await world(); for (const n of ['ana', 'bo']) await w.join(n, 'studio', ['member', 'maintainer']); await judgeAll(w)
  const s = await startTestService(w); close.push(s.close)
  const as = async (u: string) => { const b = s.browser(u); await b.signedIn(await b.open('/login'), u); return b }
  const [mei, ana, bo, lin] = [await w.session('mei', 'claude_code', 'studio'), await w.session('ana', 'claude_code', 'studio'), await w.session('bo', 'claude_code', 'studio'), await w.session('lin', 'claude_code', 'studio')]
  return { w, s, as, mei, ana, bo, lin, web: { mei: await as('mei'), ana: await as('ana'), lin: await as('lin') } }
}
const main = (p: Page): string => /<main>([\s\S]*)<\/main>/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a page`)
const hidden = (html: string): [string, string][] => [...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1]!, m[2]!])
const has = (page: Page, button: string) => main(page).includes(`value="${button}"`)
/** Presses one button: the form that holds it, with its hidden fields. */
function press(b: Browser, page: Page, step: string, fields: Record<string, string> = {}): Promise<Page> {
  const form = [...main(page).matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)].find((f) => f[2]!.includes(`name="step" value="${step}"`)) ?? assert.fail(`no button ${step} on ${page.url}: ${main(page)}`)
  return b.open(new URL(/action="([^"]+)"/.exec(form[1]!)?.[1] ?? page.url, page.url).href, { method: 'POST', body: new URLSearchParams([...hidden(form[2]!).filter(([k]) => !(k in fields)), ...Object.entries(fields), ['step', step]]) })
}
const made = async (author: Session, keeper: Session, more = {}): Promise<string> => (await accept(keeper, (await submit(author, share('skill', more))).submission_id)).ref
/** Everything a person has: memberships, live connections, where they look things up by themselves. */
const state = async (w: Awaited<ReturnType<typeof studio>>['w'], user: string) => ({
  in: (await w.sql(`SELECT org_id FROM memberships WHERE user_id=$1 AND status='active' ORDER BY 1`, [user])).map((r) => r.org_id),
  connections: (await w.sql(`SELECT id FROM connections WHERE user_id=$1 AND revoked_at IS NULL ORDER BY 1`, [user])).map((r) => r.id),
  lookup: (await w.sql(`SELECT id FROM connections WHERE user_id=$1 AND revoked_at IS NULL AND auto_lookup_at IS NOT NULL ORDER BY 1`, [user])).map((r) => r.id),
  versions: (await w.sql(`SELECT org_id||':'||asset_id||'@'||revision||':'||status AS v FROM asset_versions ORDER BY 1`)).map((r) => r.v),
})

test('four ways to stop stand side by side, and each leaves the other three alone', async () => {
  const { w, web } = await studio(), a = await w.connect('lin', 'claude_code', { singleOrg: 'studio', autoLookup: true }), b = await w.connect('lin', 'codex', { singleOrg: 'studio', autoLookup: true }), [A, B] = [a.principal.connectionId, b.principal.connectionId]
  const page = await web.lin.open('/connections'), table = /<table>[\s\S]*?<\/table>/.exec(main(page))![0]
  for (const x of ['这次不用', '只有这项工作', '不再自动查找', '断开一个智能体', '你仍是组织成员', '退出组织', '其他组织不变']) assert.ok(table.includes(x), x)
  assert.ok(main(page).indexOf('<table>') > main(page).lastIndexOf('name="connection"'), 'their own agents come first'); assert.match(main(page), /<details><summary>想停用时，有哪些做法<\/summary><table>/); assert.doesNotMatch(table, /下面的/, 'all of it stands above'); for (const org of ['studio', 'guild']) assert.ok(main(page).includes(`href="/do/leave/${org}"`))
  const change = async (what: string, id: string) => { const form = [...main(await web.lin.open('/connections')).matchAll(/<form[^>]*>([\s\S]*?)<\/form>/g)].map((m) => m[1]!).find((f) => f.includes(id) && f.includes(`value="${what}"`)) ?? assert.fail(`${what} ${id}`)
    assert.equal((await web.lin.open('/connections', { method: 'POST', body: new URLSearchParams([...hidden(form), ['change', what]]) })).status, 200) }
  const start = await state(w, 'user_lin'); assert.deepEqual(start.lookup, [A, B].sort())
  // Not this time: nothing is recorded, the agent only does not ask again.
  await change('off', A); const off = await state(w, 'user_lin'); assert.deepEqual(off, { ...start, lookup: [B] })
  await change('disconnect', A); const ended = await state(w, 'user_lin'); assert.deepEqual(ended, { ...off, connections: off.connections.filter((c) => c !== A) })
  const left = await press(web.lin, await web.lin.open('/do/leave/studio'), 'leave'); assert.match(main(left), /你已退出/)
  const gone = await state(w, 'user_lin'); assert.deepEqual([gone.in, gone.versions], [['guild'], start.versions])
  // With nothing in use that looks things up, the table says so instead of pointing at a button that is not there. What was fixed to that organization can only be disconnected.
  const after = main(await web.lin.open('/connections')); assert.match(after, /现在没有开启/); assert.match(after, /你已不在那个组织/); assert.doesNotMatch(after.split('<div class="facts">').find((x) => x.includes(B))!, /<dt>自动查找<\/dt>|name="change" value="off"/)
})

test('leaving in the chat is always asked on the trusted page, and says what stays, what may be downloaded and what they look after', async () => {
  const { w, as, mei, ana, bo } = await studio(), ref = await made(ana, mei, { title: '片头检查' }); await approve(mei, bo, ref)
  await mei.confirmed('assign_maintainer', { type: 'asset', id: ref.split('@')[0]!, user_id: 'user_ana' })
  const plain = await (await w.session('zhou', 'claude_code', 'studio')).call('leave_org', { org_id: 'studio' }); assert.deepEqual([plain.status, plain.preview.由你维护, plain.preview.再次加入, '可先下载的版本数' in plain.preview], ['confirmation_required', 0, '需要新的邀请。', false])
  assert.equal((await w.sql(`SELECT status FROM memberships WHERE org_id='studio' AND user_id='user_zhou'`))[0].status, 'active')
  const asked = await ana.call('leave_org', { org_id: 'studio' }); assert.deepEqual([asked.preview.由你维护, asked.preview.维护的内容, asked.preview.可先下载的版本数], [1, ['片头检查'], 1])
  // What of theirs stays, and what does not, on the page as in the chat.
  for (const text of [plain.preview.影响, main(await (await as('zhou')).open('/do/leave/studio'))]) for (const x of [/继续显示你的名字/, /你发出的反馈、问题记录、回访结果、工作流的检查说明和试用方法的结果也会保留/, /复查旧工作时写的备注会清除/]) assert.match(text, x)
  // The last owner hears it at once, and gets no page to approve on.
  await rejects((await w.connect('mei')).call('leave_org', { org_id: 'studio' }), 'LAST_OWNER')
})

test('the leaving page: a stale one is shown again, a second press and an old link say it is done, strangers find nothing', async () => {
  const { w, s, mei, ana, bo, web } = await studio(), one = await made(ana, mei, { title: '片头检查' }); await approve(mei, bo, one)
  const before = await web.ana.open('/do/leave/studio')
  for (const x of ['已批准的内容留在组织', '其他组织', '需要新的邀请', '可以先下载', `下载 ${one}`]) assert.ok(main(before).includes(x), x); assert.doesNotMatch(main(before), /你的提问/)
  await mei.confirmed('assign_maintainer', { type: 'asset', id: one.split('@')[0]!, user_id: 'user_ana' })
  const again = await press(web.ana, before, 'leave'); assert.equal(again.status, 409); assert.match(main(again), /刚刚有变化/); assert.match(main(again), /由你维护[\s\S]*片头检查/)
  // The operator's stop holds no one back.
  await control(w.url, 'stop-writes'); const done = await press(web.ana, again, 'leave'); await control(w.url, 'resume-writes'); assert.equal(done.status, 200); assert.match(main(done), /你已退出/)
  for (const p of [await press(web.ana, again, 'leave'), await web.ana.open('/do/leave/studio')]) { assert.equal(p.status, 200); assert.match(main(p), /已经结束/); assert.match(main(p), /需要新的邀请/); assert.ok(!has(p, 'leave')) }
  await rejects(ana.call('get_version', { ref: one }), 'ORG_NOT_SELECTED')
  // A colleague goes on with the approved version.
  assert.equal((await bo.call('get_version', { ref: one })).ref, one)
  assert.equal((await web.ana.open('/do/leave/guild')).status, 404); assert.equal((await web.ana.open('/do/leave/no-such')).status, 404)
  // Somebody who opens the address signed out comes back to it.
  const b = s.browser('lin'); for (const to of ['/do/leave/studio', '/do/people/guild', '/do/people']) assert.ok(new URL((await b.signedIn(await b.open(to), 'lin')).url).pathname.startsWith(to), to)
})

test('while an organization is open to its owners only, the leaving page and the chat name nothing of it to anybody else, and say why', async () => {
  const { w, mei, ana, web } = await studio(), one = await made(ana, mei, { title: '片头检查' }); await w.sql(`UPDATE assets SET maintainer_id='user_ana' WHERE org_id='studio' AND asset_id=$1`, [one.split('@')[0]!])
  await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`)
  const page = await web.ana.open('/do/leave/studio'), asked = await (await w.connect('ana', 'codex', { singleOrg: 'studio' })).call('leave_org', { org_id: 'studio' })
  for (const x of [main(page), JSON.stringify(asked.preview)]) { assert.doesNotMatch(x, /片头检查/); assert.match(x, /暂时只有所有者可以进入/) }
  // The page of the chat shows nothing of a closed organization either, but the way out stays open.
  assert.ok(main(await web.ana.open(new URL(asked.confirm_url).pathname)).includes('href="/do/leave/studio"'))
  assert.match(main(await press(web.ana, page, 'leave')), /你已退出/)
})

test('the last owner cannot leave on the page, and is told where to appoint another', async () => {
  const { w, web } = await studio(), p = await web.mei.open('/do/leave/studio')
  assert.ok(!has(p, 'leave')); assert.match(main(p), /最后一位所有者/); assert.ok(main(p).includes('href="/do/invite/studio?members=1#members"'))
  const own = Object.fromEntries(hidden(main(await web.mei.open('/do/people/studio'))))['csrf']!
  assert.equal((await web.mei.open('/do/leave/studio', { method: 'POST', body: new URLSearchParams({ csrf: own, seen: '', step: 'leave' }) })).status, 409)
  assert.equal((await w.sql(`SELECT status FROM memberships WHERE org_id='studio' AND user_id='user_mei'`))[0].status, 'active')
})

test('an owner removes a member on a phone and hands on what they looked after; the successor can approve', async () => {
  const { w, mei, ana, bo, lin, web } = await studio(), one = await made(lin, mei, { title: '片头检查' }), two = await made(lin, mei, { title: '音量检查' }), id = (r: string) => r.split('@')[0]!; await approve(mei, bo, one)
  const secret = await made(lin, mei, { title: '保密做法', audience: 'restricted', reader_ids: ['user_lin'] })
  for (const r of [one, two, secret]) await w.sql(`UPDATE assets SET maintainer_id='user_ana' WHERE org_id='studio' AND asset_id=$1`, [id(r)])
  await w.sql(`UPDATE grants SET status='revoked' WHERE user_id='user_mei' AND asset_id=$1`, [id(secret)]); await rejects(mei.call('get_version', { ref: secret }), 'NOT_FOUND')
  const page = await web.mei.open('/do/people'); assert.equal(page.status, 200); assert.match(main(page), /组织成员/); assert.doesNotMatch(main(page), /没有维护人/)
  assert.equal((await press(web.mei, page, 'remove')).status, 422)
  const check = await press(web.mei, page, 'remove', { member: 'user_ana' }); assert.match(main(check), /由其维护/); assert.match(main(check), /片头检查/); assert.match(main(check), /3/)
  assert.doesNotMatch(main(check), /保密做法/); assert.match(main(check), /未列出名称/)
  const done = await press(web.mei, check, 'confirm'); assert.equal(done.status, 200); assert.match(main(done), /已移除/); assert.match(main(done), /这些内容现在没有维护人/); assert.match(main(done), /另有 1 项你看不到内容/); assert.doesNotMatch(main(done), /保密做法/)
  await rejects(ana.call('get_version', { ref: one }), 'ORG_NOT_SELECTED'); assert.equal((await bo.call('get_version', { ref: one })).ref, one)
  // The owner's notice counts what they can hand on, with the address.
  const told = (await mei.call('search_assets', { query: '片头检查' })).attention; assert.equal(told.without_maintainer, 2); assert.match(told.message, /有 2 项内容没有维护人。可以在这里选择由谁维护：\S+\/do\/people$/)
  assert.equal((await lin.call('search_assets', { query: '片头检查' })).attention?.without_maintainer, undefined)
  assert.equal((await press(web.mei, done, 'assign')).status, 422)
  const next = await press(web.mei, done, 'assign', { all: 'user_mei', [`to:asset:${id(two)}`]: 'user_bo' }); assert.match(main(next), /没有维护人/); assert.match(main(next), /bo/); assert.match(main(next), /mei/)
  // Everything shown is done together, once.
  await w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id='user_bo'`); assert.notEqual((await press(web.mei, next, 'confirm')).status, 200)
  assert.deepEqual((await w.sql(`SELECT DISTINCT maintainer_id FROM assets WHERE asset_id=ANY($1)`, [[id(one), id(two)]])).map((r) => r.maintainer_id), ['user_ana'], 'all of it or nothing')
  await w.sql(`UPDATE memberships SET permissions='{member,maintainer}' WHERE org_id='studio' AND user_id='user_bo'`)
  const fresh = await press(web.mei, await web.mei.open('/do/people/studio'), 'assign', { all: 'user_mei', [`to:asset:${id(two)}`]: 'user_bo' }), end = await press(web.mei, fresh, 'confirm'); assert.equal(end.status, 200, main(end)); assert.match(main(end), /现在由新的维护人维护/); assert.doesNotMatch(main(end), /id="needs"/)
  assert.equal((await press(web.mei, fresh, 'confirm')).status, 200, 'a second tap gets the same answer')
  assert.deepEqual((await w.sql(`SELECT maintainer_id AS m FROM assets WHERE asset_id=ANY($1) ORDER BY 1`, [[id(one), id(two)]])).map((r) => r.m), ['user_bo', 'user_mei'])
  await approve(bo, mei, two)
})

test('a removal looked at before something changed is shown again, and only owners get the page', async () => {
  const { w, mei, lin, web } = await studio(), check = await press(web.mei, await web.mei.open('/do/people/studio'), 'remove', { member: 'user_ana' }), ref = await made(lin, mei, { title: '新的一项' })
  await w.sql(`UPDATE assets SET maintainer_id='user_ana' WHERE org_id='studio' AND asset_id=$1`, [ref.split('@')[0]!])
  assert.equal((await press(web.mei, check, 'confirm')).status, 409); assert.equal((await w.sql(`SELECT status FROM memberships WHERE org_id='studio' AND user_id='user_ana'`))[0].status, 'active')
  assert.equal((await web.lin.open('/do/people/studio')).status, 403); assert.equal((await web.mei.open('/do/people/guild')).status, 404)
  const csrf = Object.fromEntries(hidden(main(await web.lin.open('/do/leave/studio'))))['csrf']!
  for (const step of ['remove', 'confirm']) assert.equal((await web.lin.open('/do/people/studio', { method: 'POST', body: new URLSearchParams({ csrf, step, member: 'user_ana', seen: '', once: 'k' }) })).status, 403)
  await control(w.url, 'stop-writes'); const p = await press(web.mei, await web.mei.open('/do/people/studio'), 'remove', { member: 'user_ana' }), done = await press(web.mei, p, 'confirm'); await control(w.url, 'resume-writes'); assert.match(main(done), /已移除/)
  assert.deepEqual((await w.sql(`SELECT org_id FROM memberships WHERE user_id='user_lin' AND status='active' ORDER BY 1`)).map((r) => r.org_id), ['guild', 'studio'])
})

test('an owner who still has to judge something is not told who wrote it by what a member looks after', async () => {
  const { w, mei, ana, bo, web } = await studio(), ref = await made(ana, bo, { title: '待查做法' }); await w.sql(`UPDATE assets SET maintainer_id='user_ana' WHERE org_id='studio' AND asset_id=$1`, [ref.split('@')[0]!])
  assert.ok((await mei.call('get_version', { ref })).ref); const check = await press(web.mei, await web.mei.open('/do/people/studio'), 'remove', { member: 'user_ana' })
  assert.match(main(check), /由其维护/); assert.doesNotMatch(main(check), /待查做法/); assert.match(main(check), /未列出名称/)
})
