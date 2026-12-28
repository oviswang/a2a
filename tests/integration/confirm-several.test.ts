/** Several things that wait for one person's yes: one page has them all, each is agreed to by its own tick, and the agent can see how each stands. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world } from '../harness.ts'
import { startTestService, type Browser, type Page } from '#service/testing.ts'
import { sweepExpired } from '#service/jobs.ts'
import { getOp } from '#domain/registry.ts'
import { BUSY, fail } from '#core/errors.ts'
import { control } from '../../scripts/service-control.ts'
import { sha256 } from '#core/util.ts'
import { share } from './assets-fixtures.ts'
import { takeOver } from '#domain/connect.ts'

const w = await world(), s = await startTestService(w); after(() => s.close())
w.env.orgLearning = 'on'
type Asked = { intent_id: string; digest: string; confirm_url: string; [more: string]: any }
const main = (p: Page): string => /<main>([\s\S]*?)(?:<form method="post" action="\/logout">|<\/main>)/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a page`)
const path = (c: Asked) => new URL(c.confirm_url).pathname
const open = async (user: string, where = '/confirm', b: Browser = s.browser(user)) => { const page = await b.signedIn(await b.open(where), user); return { b, page } }
const fixed = async (user: string, org = 'studio') => { await w.join(user, org); return w.connect(user, 'other', { singleOrg: org }) }
const known = (title: string, more = {}) => share('knowledge', { title, export_allowed: false, ...more })
const HOME = '工作室（演示）', ASK = { text: '竖屏字幕压到人脸时怎么处理？', task_kind: 'subtitle_check' }
const n = async (sql: string) => (await w.sql(`SELECT count(*)::int AS n FROM ${sql}`))[0].n as number, sent = (user: string) => n(`submissions WHERE submitter_id='user_${user}'`)
const states = async (who: any) => Object.fromEntries((await who.call('list_submissions')).previews.map((p: any) => [p.intent_id, p.state]))
const row = async (c: Asked) => (await w.sql('SELECT status, payload, preview FROM confirmations WHERE id=$1', [c.intent_id]))[0]
const own = (c: Asked) => `${c.intent_id}.${c.digest}`
/** What a browser would send for ticks in a group, or for a button at one text. Only what the page itself offers can be sent like this. */
const press = (b: Browser, page: Page, name: 'yes' | 'refuse', values: string[], checked = true) => {
  if (checked) for (const v of values) assert.ok(page.text.includes(`name="${name}" value="${v}"`), `${name} ${v} is not on the page`)
  return b.open('/confirm', { method: 'POST', body: new URLSearchParams([['csrf' as string, /name="csrf" value="([^"]+)"/.exec(page.text)![1]!], ...values.map((v): [string, string] => [name, v])]) })
}
const english = async (b: Browser, where: string) => { await b.open('/language/en?next=/signed-in'); const p = main(await b.open(where)); await b.open('/language/zh?next=/signed-in'); return p }
const failing = async <T>(name: string, how: () => never, work: () => Promise<T>): Promise<T> => { const op = getOp(name)!, run = op.handler; op.handler = how; try { return await work() } finally { op.handler = run } }

test('the case of issue 1: two pieces stand on one page, each in full with its own tick, and are handed in once', async () => {
  const ana = await fixed('ana'), one = await ana.call('prepare_share', known('ONE')), two = await ana.call('prepare_share', known('TWO', { export_allowed: true }))
  assert.doesNotMatch(one.next, /也在等/); assert.match(two.next, /还有 1 份也在等本人确认/); assert.ok(two.next.includes(`${w.env.appOrigin}/confirm`)); assert.ok(!two.next.includes(one.intent_id))
  const { b, page } = await open('ana'), text = main(page), folded = text.split(/<details class="text"(?: open)?>/).slice(1); assert.equal(folded.length, 2)
  // Folded: title, who can see it, export and until when. Below the whole text, and nowhere else, its tick.
  for (const [i, c, title, may] of [[0, one, 'ONE', '不允许导出'], [1, two, 'TWO', '允许导出']] as const) {
    const [summary, inside] = folded[i]!.split('</summary>', 2) as [string, string], whole = folded[i]!, tick = whole.indexOf(`<input type="checkbox" name="yes" value="${own(c)}"`)
    assert.ok(summary.includes(title)); assert.match(summary, /组织内全体成员/); assert.ok(summary.includes(` ${may}`)); assert.match(summary, /前有效/); assert.doesNotMatch(summary, /<input|<button/); assert.ok(inside)
    assert.ok(whole.indexOf('<dt>正文<') > 0 && whole.indexOf('<dt>正文<') < tick && whole.indexOf(c.digest) < tick, 'the tick stands under the full text'); assert.match(whole.slice(whole.lastIndexOf('<p', tick), tick), new RegExp(`送到：<strong>[^<]+</strong> · 谁能看到：组织内全体成员 · ${may}`))
  }
  assert.deepEqual([...text.matchAll(/<details class="text"( open)?>/g)].map((m) => !!m[1]), [true, false], 'the first is open, so that whoever presses at once has seen what there is to tick'); assert.doesNotMatch(text, / checked>|全选|<script/); assert.equal([...text.matchAll(/type="checkbox"/g)].length, 2); assert.match(text, /autocomplete="off"/, 'a browser that comes back does not tick what is folded')
  // One yes at a time is one submission; the other still waits.
  const first = main(await press(b, page, 'yes', [own(one)])); assert.match(first, /ONE/); assert.match(first, /已提交给组织。/); assert.match(first, /还有 1 项等你确认/); assert.equal(await sent('ana'), 1); assert.deepEqual(await states(ana), { [one.intent_id]: 'submitted', [two.intent_id]: 'waiting' })
  assert.doesNotMatch(first, /不用再做别的|关闭这个页面/); assert.ok(first.includes(own(two)), 'it goes on from there')
  const last = main(await press(b, page, 'yes', [own(two)])); assert.match(last, /TWO/); assert.match(last, /不用再做别的，可以关闭这个页面/); assert.equal(await sent('ana'), 2)
})

test('ticked together: each is decided and carried out by itself, one failure holds back no other, and the page names every one', async () => {
  const bea = await fixed('bea'); await w.join('fay', 'studio')
  const a = await bea.call('prepare_share', known('FINE')), gone = await bea.call('prepare_share', known('NO REVIEWER', { reviewer_id: 'user_fay' })), q = await bea.call('leave_question', ASK), late = await bea.call('prepare_share', known('TOO LATE')), rest = await bea.call('prepare_share', known('NOT TICKED'))
  const { b, page } = await open('bea'); await w.sql(`UPDATE memberships SET status='removed' WHERE user_id='user_fay'`); await w.sql(`UPDATE confirmations SET expires_at=$2 WHERE id=$1`, [late.intent_id, new Date(+w.clock - 1000)])
  const all = [a, gone, q, late].map(own), done = await press(b, page, 'yes', all), text = main(done); assert.equal(done.status, 200)
  const said = (title: string, p = text) => new RegExp(`<strong>[^<]*${title}[^<]*</strong>([\\s\\S]*?)</div>`).exec(p)?.[1] ?? assert.fail(`${title} is not named`)
  assert.match(said('FINE'), /已提交给组织。/); assert.match(said('NO REVIEWER'), /没有执行/); assert.match(said('NO REVIEWER'), /重新准备/); assert.match(said('竖屏字幕'), /问题已留给组织/); assert.match(said('TOO LATE'), /没有执行.*过期/); assert.match(text, /2 项完成，2 项没有完成/)
  assert.equal(await sent('bea'), 1); assert.equal(await n(`questions WHERE asker_id='user_bea'`), 1); assert.match(text, /还有 1 项等你确认/); assert.ok(text.includes(own(rest))); for (const x of all) assert.ok(!text.includes(x), 'what is over cannot be ticked again')
  // The page loaded again, and pressed in two tabs at once: nothing happens twice, and the page still says how it went.
  const again = await Promise.all([1, 2].map(() => press(b, page, 'yes', all))); for (const p of again) { assert.equal(p.status, 200); assert.match(said('FINE', main(p)), /已提交给组织。/); assert.match(main(p), /2 项完成，2 项没有完成/) }
  assert.equal(await sent('bea'), 1); assert.equal(await n(`questions WHERE asker_id='user_bea'`), 1)
  await b.open('/language/en?next=/signed-in'); const en = main(await press(b, page, 'yes', [own(gone), own(rest)])); assert.match(en, /1 done, 1 not done/); assert.doesNotMatch(en.replaceAll(HOME, ''), /\p{Script=Han}/u)
})

test('what may work a little later is kept: the page says so and where, and the others are done', async () => {
  const cal = await fixed('cal'), a = await cal.call('prepare_share', known('BUSY')), q = await cal.call('leave_question', ASK), { b, page } = await open('cal')
  const text = main(await failing('commit_share', () => fail('UNAVAILABLE', BUSY), () => press(b, page, 'yes', [own(a), own(q)])))
  assert.match(text, /1 项完成，1 项没有完成/); assert.match(text, /还有 1 项等你确认/); assert.match(text, /你已确认，还没有执行/); assert.ok(text.includes(`href="${path(a)}"`)); assert.deepEqual(await states(cal), { [a.intent_id]: 'agreed', [q.intent_id]: 'done' })
  assert.match(main(await b.submit(await b.open(path(a)), { decision: 'approve' })), /已提交给组织/); assert.equal(await sent('cal'), 1)
})

test('nothing is agreed to by accident: not what arrived meanwhile, not another text, not without a tick, and not for somebody else', async () => {
  const dan = await fixed('dan'), a = await dan.call('prepare_share', known('SEEN')), { b, page } = await open('dan'), z = await dan.call('prepare_share', known('ARRIVED LATER'))
  const none = await press(b, page, 'yes', []); assert.equal(none.status, 422); assert.match(main(none), /没有打勾/); assert.equal(await sent('dan'), 0)
  assert.match(main(await press(b, page, 'yes', [`${a.intent_id}.${z.digest}`], false)), /没有执行.*内容已变化/); assert.equal(await sent('dan'), 0)
  const mei = await open('mei'); assert.doesNotMatch(main(mei.page), /SEEN|ARRIVED/); assert.match(main(await press(mei.b, mei.page, 'yes', [own(a)], false)), /没有找到/); assert.equal(await sent('dan'), 0)
  assert.equal((await b.open('/confirm', { method: 'POST', body: new URLSearchParams({ yes: own(a) }) })).status, 403)
  // The browser of the person agrees to what it shows, and to nothing else.
  assert.match(main(await press(b, page, 'yes', [own(a)])), /ARRIVED LATER/); assert.deepEqual(await states(dan), { [a.intent_id]: 'submitted', [z.intent_id]: 'waiting' })
  for (const odd of ['x', `${z.intent_id}`, `${z.intent_id}.`, '.']) await press(b, page, 'yes', [odd], false); assert.equal(await sent('dan'), 1)
  assert.equal((await press(b, page, 'yes', Array.from({ length: 21 }, (_, i) => `intent_${i}.x`), false)).status, 422)
})

test('only texts of one\'s own have a tick: whatever else waits is a line that leads to its own page', async () => {
  const eli = await fixed('eli'), a = await eli.call('prepare_share', known('MINE')), out = await eli.call('leave_org', { org_id: 'studio' }), { b, page } = await open('eli'), text = main(page)
  assert.ok(text.includes(`href="${path(out)}"`)); assert.match(text, new RegExp(`<strong>退出组织</strong><small>${HOME} · `), 'and which organization it is about'); assert.ok(!text.includes(own(out))); assert.equal([...text.matchAll(/type="checkbox"/g)].length, 1)
  const forced = main(await press(b, page, 'yes', [own(out)], false)); assert.match(forced, /它自己的页面/); assert.equal(await n(`memberships WHERE user_id='user_eli' AND status='active'`), 1); assert.equal((await row(out)).status, 'pending')
  // The page after the yes to the bigger one says that the text still waits.
  await press(b, page, 'yes', [own(a)]); assert.match(main(await b.open('/confirm')), /还有别的等你确认|退出组织/)
})

test('a group for each organization and connection, named, in one form with one button, and what goes where is said right above it', async () => {
  const flo = await fixed('flo'); await w.join('flo', 'guild'); const far = await w.connect('flo', 'codex', { singleOrg: 'guild' }), a = await flo.call('prepare_share', known('HERE')), b2 = await flo.call('prepare_share', known('HERE TOO', { export_allowed: true })), z = await far.call('prepare_share', known('THERE', { origin: undefined, license_id: 'guild-internal-demo' }))
  assert.doesNotMatch(z.next, /也在等/, 'an agent in one organization is not told of another')
  const { page } = await open('flo'), names = Object.fromEntries((await w.sql(`SELECT id, name FROM orgs WHERE id IN ('studio','guild')`)).map((o) => [o.id, o.name])), groups = main(page).split('<section class="group">').slice(1).map((g) => g.split('</section>')[0]!); assert.equal(groups.length, 2)
  const [here, there] = groups as [string, string]; assert.ok(here.includes(`<h2>${names['studio']}</h2>`) && there.includes(`<h2>${names['guild']}</h2>`)); assert.ok(here.includes(own(a)) && here.includes(own(b2)) && !here.includes(own(z)) && there.includes(own(z)))
  const form = /<form method="post" action="\/confirm" autocomplete="off">([\s\S]*?)<\/form>/.exec(main(page))![1]!; for (const g of groups) assert.ok(form.includes(g)); assert.equal([...form.matchAll(/<button(?! class="plain" form="refuse")/g)].length, 1)
  const above = form.slice(form.lastIndexOf('</details>')); for (const id of ['studio', 'guild']) assert.ok(above.includes(`<strong>${names[id]}</strong>`)); assert.ok(above.indexOf(names['guild']!) > above.indexOf(names['studio']!)); assert.match(above, /组织内全体成员 · 不允许导出/); assert.match(above, /组织内全体成员 · 允许导出/)
})

test('refusing one is a button at that text: it is erased at once, and the others stay as they are', async () => {
  const gil = await fixed('gil'), a = await gil.call('prepare_share', known('NO THANKS')), z = await gil.call('prepare_share', known('MAYBE')), { b, page } = await open('gil')
  const text = main(await press(b, page, 'refuse', [own(a)])); assert.match(text, /NO THANKS/); assert.match(text, /已拒绝/); assert.match(text, /还有 1 项等你确认/); assert.deepEqual(await row(a), { status: 'denied', payload: null, preview: null }); assert.equal((await row(z)).status, 'pending'); assert.equal(await sent('gil'), 0)
  // Pressing Enter on a tick uses the first button of its form, so refusing belongs to another form.
  assert.match(page.text, /<form id="refuse" method="post" action="\/confirm">/); assert.match(main(await press(b, page, 'yes', [own(a)])), /没有执行/); assert.equal(await sent('gil'), 0)
})

test('a lost link is found again: first on /do, across organizations, and only for its own person', async () => {
  const hal = await fixed('hal'), c = await hal.call('prepare_share', known('LOST')), { b, page } = await open('hal', '/do'), text = main(page)
  assert.match(text, /^\s*<h1>[^<]*<\/h1>\s*(?:<p>[^<]*<\/p>)?\s*<h2>[^<]*<\/h2><div class="preview"><p><strong>1 项等你确认<\/strong>[^]*?LOST[^]*?<a class="button" href="\/confirm">/); assert.match(text, /LOST/); assert.doesNotMatch(text, /现在没有等你处理的事/); assert.doesNotMatch(main((await open('mei', '/do')).page), /LOST/)
  assert.match(await english(b, '/do'), /1 waits for your yes/); const en = await english(b, '/confirm'); assert.match(en, /LOST/); assert.doesNotMatch(en.replace(/<div class="preview">[\s\S]*?<\/div>/g, '').replaceAll(HOME, ''), /\p{Script=Han}/u)
  // Every single page leads there too, and so does what comes after it.
  const z = await hal.call('prepare_share', known('ANOTHER')), one = await b.open(path(c)); assert.match(main(one), /另外还有 1 项等你确认[\s\S]*href="\/confirm"/); assert.doesNotMatch(main(one), /ANOTHER/)
  const no = main(await b.submit(one, { decision: 'deny' })); assert.match(no, /已拒绝/); assert.ok(no.includes(`<a class="button" href="${path(z)}">继续确认下一项（还有 1 项）</a>`), 'straight on to it'); assert.doesNotMatch(no, /不用再做别的/); const alone = await b.open(path(z)); assert.match(main(alone), /href="\/confirm"/); assert.doesNotMatch(main(alone), /另外还有/)
  assert.match(main(await b.submit(alone, { decision: 'approve' })), /不用再做别的，可以关闭这个页面/); assert.match(main(await b.open('/confirm')), /现在没有等你确认的内容/); assert.match(main(await b.open('/do')), /现在没有等你处理的事/)
  // Whoever is not signed in comes back to it.
  assert.equal(new URL((await s.browser('hal-elsewhere').open('/confirm')).url).searchParams.get('next'), '/confirm')
})

test('one line right above the button of the single page says where it goes, who can see it and whether it may be exported', async () => {
  const ike = await fixed('ike'), view = async (c: Asked) => { const t = main((await open('ike', path(c))).page), at = t.indexOf('<form method="post"'); return t.slice(t.lastIndexOf('<p', at), at) }
  assert.match(await view(await ike.call('prepare_share', known('LINE'))), /送到：<strong>[^<]+<\/strong> · 谁能看到：组织内全体成员 · 不允许导出/); assert.match(await view(await ike.call('leave_question', ASK)), /送到：<strong>[^<]+<\/strong> · 谁能看到：你和这个组织的维护人、所有者 · 不随组织导出/)
  assert.doesNotMatch(await view(await ike.call('leave_org', { org_id: 'studio' })), /送到/)
  await w.join('lea', 'studio'); const some = await (await w.session('ike', 'claude_code', 'studio')).call('prepare_share', known('SOME', { audience: 'restricted', reader_ids: ['user_lea'] })); assert.match(await view(some), /仅限获准的人：lea · 不允许导出/)
})

test('a day for a text of one\'s own, a question too, ten minutes for everything else; what ends is erased', async () => {
  const jon = await fixed('jon'), min = (c: any) => (Date.parse(c.expires_at) - +w.clock) / 60_000, c = await jon.call('prepare_share', known('DAY')), q = await jon.call('leave_question', ASK), leave = await jon.call('leave_org', { org_id: 'studio' }), mei = await w.session('mei', 'claude_code', 'studio')
  assert.deepEqual([min(c), min(q), min(leave), min(await mei.call('invite_member', { email: 'neu@demo.invalid' }))], [1440, 1440, 10, 10])
  w.advance(9 * 60); await sweepExpired(w.env); const { b, page } = await open('jon'); assert.match(main(await press(b, page, 'yes', [own(c), own(q)])), /2 项完成/); assert.equal((await w.sql(`SELECT confirm_seconds FROM submissions WHERE submitter_id='user_jon'`))[0].confirm_seconds, 9 * 3600)
  const d = await jon.call('prepare_share', known('GONE')); w.advance(24 * 60 + 1); await sweepExpired(w.env); assert.deepEqual(await row(d), { status: 'cancelled', payload: null, preview: null }); assert.equal((await states(jon))[d.intent_id], 'expired')
})

test('through the Companion the yes is only kept: the page says that the agent goes on, and never says so for what can no longer be submitted', async () => {
  await w.join('kim', 'studio'); await w.join('gus', 'studio'); const kim = await w.session('kim', 'claude_code', 'studio'), mei = await w.session('mei', 'claude_code', 'studio'), a = await kim.call('prepare_share', known('KEPT')), q = await kim.call('leave_question', ASK); assert.match(q.next, /还有 1 份也在等本人确认/)
  const { b, page } = await open('kim'), text = main(await press(b, page, 'yes', [own(a)])); assert.match(text, /KEPT/); assert.match(text, /已确认。请回到你的智能体继续/); assert.doesNotMatch(text, /已提交给组织。/); assert.equal(await sent('kim'), 0); assert.deepEqual(await states(kim), { [a.intent_id]: 'agreed', [q.intent_id]: 'waiting' })
  assert.equal((await kim.call('commit_share', { intent_id: a.intent_id })).status, 'submitted')
  // Rights change while the pages are open: the person is not told "confirmed", on neither page, and nothing is kept as agreed to.
  const c = await kim.call('prepare_share', known('NARROWED')), single = await b.open(path(c)), list = await b.open('/confirm'); await mei.confirmed('remove_member', { user_id: 'user_gus' })
  for (const p of [await b.submit(single, { decision: 'approve' }), await press(b, list, 'yes', [own(c)])]) { assert.match(main(p), /没有执行.*权限已变化/); assert.doesNotMatch(main(p), /已确认/) }
  assert.equal((await row(c)).status, 'pending'); await rejects(kim.call('commit_share', { intent_id: c.intent_id }), 'CONFIRMATION_REQUIRED')
  // Nor when something else in the way came up meanwhile that the submission would be refused for.
  await w.join('una', 'studio'); const named = await kim.call('prepare_share', known('NAMED', { reviewer_id: 'user_una' })), own1 = await b.open(path(named)), all = await b.open('/confirm'); await w.sql(`UPDATE memberships SET status='removed' WHERE user_id='user_una'`)
  for (const p of [await b.submit(own1, { decision: 'approve' }), await press(b, all, 'yes', [own(named)])]) { assert.match(main(p), /没有执行/); assert.doesNotMatch(main(p), /已确认/) }
  assert.equal((await row(named)).status, 'pending'); assert.equal(await sent('kim'), 1)
})

test('what rights changes made unusable hides nothing that can be agreed to, is not counted, and can be erased by the person', async () => {
  const max = await fixed('max'), old = await max.call('prepare_share', known('OLD')); await w.sql(`UPDATE orgs SET rights_epoch=rights_epoch+1 WHERE id='studio'`)
  const { b, page: before } = await open('max', '/do'); assert.match(main(before), /href="\/confirm"[\s\S]*1 项不能再确认/)
  const live = await max.call('prepare_share', known('LIVE')); assert.doesNotMatch(live.next, /也在等/); const text = main(await b.open('/confirm')); assert.ok(text.includes(own(live))); assert.ok(!text.includes(own(old))); assert.doesNotMatch(text, /OLD/, 'they may no longer be allowed to read it'); assert.match(text, /不能再确认/); assert.ok(text.includes(`href="${path(old)}"`))
  const dead = await b.open(path(old)); assert.match(main(dead), /清除这份内容/); assert.doesNotMatch(main(dead), /value="approve"/); await b.submit(dead, { decision: 'deny' }); assert.deepEqual(await row(old), { status: 'denied', payload: null, preview: null })
  // The same while only owners can enter.
  await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`)
  try { assert.doesNotMatch(main(await b.open('/confirm')), /LIVE|type="checkbox"/); assert.doesNotMatch(main(await b.open('/do')), /LIVE/); const shut = await b.open(path(live)); assert.match(main(shut), /暂时只有所有者可以进入/); await b.submit(shut, { decision: 'deny' }) } finally { await w.sql(`UPDATE orgs SET access_paused=false WHERE id='studio'`) }
  assert.deepEqual(await row(live), { status: 'denied', payload: null, preview: null })
})

test('while the operator has stopped all writes there is nothing to tick, and refusing still works', async () => {
  const ned = await fixed('ned'), a = await ned.call('prepare_share', known('STOPPED')), { b, page } = await open('ned')
  await control(w.url, 'stop-writes')
  try {
    const text = main(await b.open('/confirm')); assert.match(text, /已暂停整个服务的写入/); assert.doesNotMatch(text, /type="checkbox"/)
    assert.match(main(await press(b, page, 'yes', [own(a)])), /没有执行.*已暂停整个服务的写入/); assert.equal((await row(a)).status, 'pending')
    assert.match(main(await press(b, page, 'refuse', [own(a)])), /已拒绝/)
  } finally { await control(w.url, 'resume-writes') }
  assert.equal(await sent('ned'), 0)
})

test('no more than twenty texts wait in one place: the next is not kept, and there is room again after one is decided', async () => {
  const ola = await fixed('ola'), all: Asked[] = []; for (let i = 0; i < 20; i++) all.push(await ola.call('prepare_share', known(`M${i}`)))
  assert.match(all[19]!['next'], /还有 19 份/); const over = await rejects(ola.call('prepare_share', known('ONE TOO MANY')), 'PRECONDITION'); assert.match(over.message, /20 份/)
  const { b, page } = await open('ola'); assert.equal([...main(page).matchAll(/type="checkbox"/g)].length, 20); assert.doesNotMatch(main(page), /ONE TOO MANY/)
  // Replacing one that waits needs no room.
  await ola.call('prepare_share', known('M3', { replaces_intent_id: all[3]!.intent_id }))
  const text = main(await press(b, page, 'yes', all.filter((_, i) => i !== 3).map(own))); assert.match(text, /19 项完成/); assert.equal(await sent('ola'), 19); await ola.call('prepare_share', known('ROOM AGAIN'))
})

test('what the person refused stays refused for the agent, however late it asks and with whatever key', async () => {
  const pam = await fixed('pam'), c = await pam.call('prepare_share', known('NO'), { idempotencyKey: 'k' }), q = await pam.call('leave_question', ASK), { b, page } = await open('pam'); for (const x of [c, q]) await press(b, page, 'refuse', [own(x)])
  for (const later of [0, 24 * 60 + 1]) {
    w.advance(later); await sweepExpired(w.env); assert.match((await rejects(pam.call('commit_share', { intent_id: c.intent_id }), 'CONFLICT')).message, /本人拒绝/); assert.match((await rejects(pam.call('leave_question', {}, { intentId: q.intent_id }), 'CONFLICT')).message, /本人拒绝/)
    assert.match((await rejects(pam.call('prepare_share', known('NO'), { idempotencyKey: 'k' }), 'CONFLICT')).message, /本人拒绝/)
  }
})

test('every instruction after the end can be followed literally: the call it names works, also with the key the client kept', async () => {
  const ray = await fixed('ray'), i = known('LATE'), c = await ray.call('prepare_share', i, { idempotencyKey: 'k' }); w.advance(24 * 60 + 1)
  for (const swept of [false, true]) { if (swept) await sweepExpired(w.env); assert.match((await rejects(ray.call('commit_share', { intent_id: c.intent_id }), 'CONFIRMATION_REQUIRED')).message, /重新预览/) }
  const [x, y] = await Promise.all([ray.call('prepare_share', i, { idempotencyKey: 'k' }), ray.call('prepare_share', i, { idempotencyKey: 'k' })]); assert.notEqual(x.intent_id, c.intent_id); assert.equal(x.intent_id, y.intent_id, 'made once'); assert.ok(Date.parse(x.expires_at) > +w.clock); assert.ok(x.preview ?? y.preview)
  // Taken back is not too late: a retry of the network does not bring the text back.
  await ray.call('cancel_share', { intent_id: x.intent_id }); assert.equal((await ray.call('prepare_share', i, { idempotencyKey: 'k' })).preview, null)
})

test('the agent sees only what its own connection prepared, how it stands, and never a text', async () => {
  const sam = await fixed('sam'), other = await w.connect('sam', 'codex', { singleOrg: 'studio' }), c = await sam.call('prepare_share', known('OURS')), leave = await sam.call('leave_org', { org_id: 'studio' }); assert.deepEqual((await other.call('list_submissions')).previews, [])
  const all = (await sam.call('list_submissions')).previews, p = all.find((x: any) => x.intent_id === c.intent_id); assert.deepEqual([p.title, p.confirm_url, p.state, p.action], ['OURS', c.confirm_url, 'waiting', 'commit_share']); assert.ok(!all.some((x: any) => x.intent_id === leave.intent_id && x.state !== 'waiting'))
  assert.ok(!JSON.stringify(all).includes(JSON.stringify(known('OURS').payload).slice(5, 30))); assert.equal(await sent('sam'), 0, 'asking commits nothing')
  assert.equal('previews' in await sam.call('list_submissions', { waiting_for_me: true }), false)
  const { b, page } = await open('sam'); await press(b, page, 'yes', [own(c)]); const [d] = (await sam.call('list_submissions')).previews.filter((x: any) => x.intent_id === c.intent_id); assert.deepEqual([d.state, d.submission_id, d.confirm_url, d.title], ['submitted', (await w.sql(`SELECT submission_id FROM submissions WHERE submitter_id='user_sam'`))[0].submission_id, undefined, null])
})

test('alone in an organization, as the owner of the issue may be: the pages do not say that nothing is left to do', async () => {
  await w.person('kay'); const kay = await w.connect('kay', 'other', {}), org = (await kay.confirmed('create_org', { name: '一个人' })).org_id, solo = await w.connect('kay', 'other', { singleOrg: org }), one = () => solo.call('prepare_share', known('SOLO', { license_id: 'org-internal', origin: undefined }))
  const c = await one(), { b, page } = await open('kay', path(c)), z = main(await b.submit(page, { decision: 'approve' })), d = await one(), list = await b.open('/confirm')
  for (const done of [z, main(await press(b, list, 'yes', [own(d)]))]) { assert.match(done, /还没有第二位/); assert.match(done, /\/do\/invite/); assert.doesNotMatch(done, /不用再做别的/) }
})

// ── What is left when a window closes, a day ends or rights change ──────────────────────────

const pages = async (user: string) => { const b = (await open(user)).b; return { b, confirm: main(await b.open('/confirm')), todo: main(await b.open('/do')) } }

test('closing a window, on purpose or found closed later, ends no text of the person\'s own, whether it waits or was agreed to: any window of the same agent goes on', async () => {
  await w.join('cleo', 'studio', ['member', 'owner']); const cleo = await w.connect('cleo', 'claude_code'), first = await w.session('cleo', 'claude_code', 'studio', cleo), a = await first.call('prepare_share', known('WAITS')), q = await first.call('leave_question', ASK), yes = await first.call('prepare_share', known('AGREED')), other = await first.call('invite_member', { email: 'neu@demo.invalid' })
  await first.approve(yes.intent_id); await first.call('close_context')
  assert.deepEqual([(await row(a)).status, (await row(q)).status, (await row(yes)).status], ['pending', 'pending', 'confirmed']); assert.ok((await row(a)).payload); assert.deepEqual(await row(other), { status: 'cancelled', payload: null, preview: null }, 'whatever else it asked for ends with it')
  const { b, page } = await open('cleo'); assert.match(main(page), /WAITS/); await press(b, page, 'yes', [own(a)])
  const second = await w.session('cleo', 'claude_code', 'studio', cleo); for (const c of [a, yes]) assert.equal((await second.call('commit_share', { intent_id: c.intent_id })).status, 'submitted')
  // A window that could not say goodbye is ended by the next one.
  const late = await second.call('prepare_share', known('KILLED')), more = await second.call('invite_member', { email: 'neu@demo.invalid' }); await cleo.call('end_left_context', { handle_digest: sha256(second.principal.contextToken!) })
  assert.equal((await row(late)).status, 'pending'); assert.equal((await row(more)).status, 'cancelled'); assert.equal((await row(q)).status, 'pending')
  // Ending the connection still erases all of it.
  await cleo.call('revoke_connection', { connection_id: cleo.principal.connectionId }); for (const c of [late, q]) assert.deepEqual(await row(c), { status: 'cancelled', payload: null, preview: null })
})

test('a connection fixed to one organization: close_context ends none of its texts either', async () => {
  const cora = await fixed('cora'), a = await cora.call('prepare_share', known('STAYS')); assert.equal((await cora.call('close_context')).status, 'fixed_binding')
  assert.equal((await row(a)).status, 'pending'); assert.match((await pages('cora')).confirm, /STAYS/)
})

test('what the person agreed to and the agent still has to hand in stands on their pages, not counted as waiting for them, and can be taken back there', async () => {
  await w.join('dora', 'studio'); const dora = await w.session('dora', 'claude_code', 'studio'), a = await dora.call('prepare_share', known('FIRST YES')), z = await dora.call('prepare_share', known('SECOND YES')), { b, page } = await open('dora')
  const done = main(await press(b, page, 'yes', [own(a), own(z)])); assert.match(done, /2 项已确认/); assert.match(done, /你已同意，等智能体提交/)
  const { confirm, todo } = await pages('dora'), part = confirm.slice(confirm.indexOf('你已同意，等智能体提交')); for (const c of [a, z]) assert.ok(part.includes(`name="refuse" value="${own(c)}"`))
  assert.match(part, /FIRST YES[\s\S]*工作室（演示）[\s\S]*前有效/); assert.match(confirm, /提交我已经同意的内容/); assert.doesNotMatch(confirm, /项等你确认|type="checkbox"/); assert.match(todo, /2 项你已同意，等智能体提交/); assert.match(todo, /FIRST YES/); assert.doesNotMatch(todo, /项等你确认|现在没有等你处理的事/)
  assert.doesNotMatch((await english(b, '/confirm')).replaceAll(HOME, ''), /\p{Script=Han}/u)
  // On the list, and on the page of its own.
  assert.match(main(await press(b, await b.open('/confirm'), 'refuse', [own(a)])), /FIRST YES[\s\S]*已收回同意，没有提交，内容已清除/); assert.deepEqual(await row(a), { status: 'denied', payload: null, preview: null })
  const single = await b.open(path(z)); assert.match(main(single), /<h1>已确认<\/h1><p>请回到你的智能体继续/); assert.match(main(single), /SECOND YES/); assert.doesNotMatch(main(single), /value="approve"/); assert.match(main(await b.submit(single, { decision: 'deny' })), /已收回同意/); assert.equal((await row(z)).status, 'denied')
  for (const c of [a, z]) assert.match((await rejects(dora.call('commit_share', { intent_id: c.intent_id }), 'CONFLICT')).message, /本人拒绝/); assert.equal(await sent('dora'), 0); assert.match((await pages('dora')).todo, /现在没有等你处理的事/)
  // The agent was faster: then the page says so.
  const c = await dora.call('prepare_share', known('FASTER')); await press(b, await b.open('/confirm'), 'yes', [own(c)]); const old = await b.open('/confirm'); await dora.call('commit_share', { intent_id: c.intent_id }); assert.match(main(await press(b, old, 'refuse', [own(c)])), /已提交给组织。/)
})

test('a change of something that the person may read only for a while waits no longer than that, on the page and for the agent', async () => {
  await w.join('edda', 'studio'); const edda = await w.session('edda', 'claude_code', 'studio'), { put } = await import('./assets-fixtures.ts')
  await put(w, 'secretm@1', { scope: 'restricted', author: 'mei', keeper: 'mei', title: 'BASE', payload: { ...share('skill')['payload'], steps: 'BASE-SECRET-TEXT' } })
  const grant = (minutes: number | null) => w.sql(`INSERT INTO grants(org_id,grant_id,user_id,asset_id,actions,purpose,valid_until,created_by) VALUES ('studio',$1,'user_edda','secretm','{read}','x',$2,'user_mei')`, [`g-${minutes}`, minutes === null ? null : new Date(+w.clock + minutes * 60_000)])
  const change = (key: string) => edda.call('propose_change', { baseline_ref: 'secretm@1', payload: { ...share('skill')['payload'], steps: '先校验起止时间，再逐条比较重叠' }, details: share('skill')['details'], origin: { org_id: 'studio' }, counterexample: { input: '竖屏双语', expected: '不报重叠', observed: '报了重叠' }, expected_change: '并排不算重叠', rollback_when: '一周内误报两次', regression_refs: [], rollback_ref: 'secretm@1', reader_ids: ['user_edda'] }, { idempotencyKey: key })
  await grant(60); const c = await change('k'), left = (Date.parse(c.expires_at) - +w.clock) / 60_000; assert.equal(left, 60); const { b, page } = await open('edda', path(c)); assert.match(main(page), /BASE-SECRET-TEXT/)
  w.advance(120); for (const at of ['/confirm', path(c), '/do']) assert.doesNotMatch(main(await b.open(at)), /BASE-SECRET-TEXT/, at); await rejects(change('k'), 'NOT_FOUND')
  await grant(null); assert.equal((Date.parse((await change('k2')).expires_at) - +w.clock) / 60_000, 1440, 'who may read it for good has the whole day')
})

test('words that the agent wrote never stand folded away above a tick, in any language; plain types may', async () => {
  const fran = await fixed('fran'), skill = (title: string, input_schema: object) => fran.call('prepare_share', share('skill', { title, export_allowed: false, details: { ...share('skill')['details'], input_schema } })), folded = async (c: Asked) => { const { page } = await open('fran', path(c)); return !/<details open><summary>技术信息/.test(main(page)) }
  for (const [i, s] of [{ type: 'string', description: '客户金沙酒店，报价四万八千元，联系人王经理' }, { type: 'string', title: 'Ask Mr Wang' }, { type: 'object', properties: { 'Ask Mr Wang': { type: 'string' } } }, { type: 'string', enum: ['Sands', 'Hilton'] }, { type: 'string', default: 'call Wang' }, { type: 'object', properties: { file: { type: 'string', examples: ['Sands offer'] } } }].entries()) assert.equal(await folded(await skill(`WORDS ${i}`, s)), false, JSON.stringify(s))
  for (const [i, s] of [{ type: 'string' }, { type: 'object', required: ['file'], properties: { file: { type: 'string' }, lines: { type: 'array', items: { type: 'number' } } }, additionalProperties: false }].entries()) assert.equal(await folded(await skill(`PLAIN ${i}`, s)), true, JSON.stringify(s))
})

test('while the organization takes nothing new, a yes is not kept and the text stays: it is handed in later, with a yes of its own', async () => {
  const gina = await fixed('gina'), a = await gina.call('prepare_share', known('PAUSED ONE')), z = await gina.call('prepare_share', known('PAUSED TWO')), { b, page } = await open('gina'), single = await b.open(path(z)); await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`)
  try { for (const p of [await press(b, page, 'yes', [own(a)]), await b.submit(single, { decision: 'approve' })]) { assert.match(main(p), /现在不接收新内容/); assert.match(main(p), /内容还在等你确认/); assert.doesNotMatch(main(p), /重新准备/) } } finally { await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`) }
  for (const c of [a, z]) { assert.equal((await row(c)).status, 'pending'); assert.ok((await row(c)).payload) } assert.equal(await sent('gina'), 0)
  assert.match(main(await press(b, await b.open('/confirm'), 'yes', [own(a), own(z)])), /2 项完成/); assert.equal(await sent('gina'), 2)
})

test('however many other things wait, a text of one\'s own is never pushed off the page', async () => {
  const hugo = await fixed('hugo'); await w.sql(`INSERT INTO confirmations(id,user_id,connection_id,connection_epoch,action,payload,preview,digest,expires_at,created_at) SELECT 'crowd'||i,'user_hugo',$1,1,'create_org','{}','{}','d',$2,now()-interval '1 hour' FROM generate_series(1,205) i`, [hugo.principal.connectionId, new Date(+w.clock + 600_000)])
  const c = await hugo.call('prepare_share', known('STILL HERE')); assert.ok((await pages('hugo')).confirm.includes(own(c)))
})

test('a page that is pressed again names what was handed in only while the person still belongs there', async () => {
  const ivan = await fixed('ivan'), a = await ivan.call('prepare_share', known('IVAN TITLE')), { b, page } = await open('ivan'); await press(b, page, 'yes', [own(a)]); assert.match(main(await press(b, page, 'yes', [own(a)])), /IVAN TITLE/)
  await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`); try { assert.doesNotMatch(main(await press(b, page, 'yes', [own(a)])), /IVAN TITLE/) } finally { await w.sql(`UPDATE orgs SET access_paused=false WHERE id='studio'`) }
  await (await w.session('mei', 'claude_code', 'studio')).confirmed('remove_member', { user_id: 'user_ivan' }); assert.doesNotMatch(main(await press(b, page, 'yes', [own(a)])), /IVAN TITLE/)
})

test('a text that ran out of time is not gone without a word: the pages say so for a week, and the agent hears it once', async () => {
  const jana = await fixed('jana'), a = await jana.call('prepare_share', known('IN TIME')), z = await jana.call('prepare_share', known('FORGOTTEN')), no = await jana.call('prepare_share', known('REFUSED')), off = await jana.call('prepare_share', known('CANCELLED')), first = await open('jana')
  await press(first.b, first.page, 'yes', [own(a)]); await press(first.b, first.page, 'refuse', [own(no)]); await jana.call('cancel_share', { intent_id: off.intent_id }); await jana.call('prepare_share', known('AGAIN')); await jana.call('prepare_share', known('AGAIN'))
  assert.doesNotMatch((await pages('jana')).confirm, /没有提交的/); w.advance(25 * 60)
  for (const swept of [false, true]) {
    if (swept) await sweepExpired(w.env); const { b, confirm, todo } = await pages('jana'); assert.match(confirm, /没有提交的/); assert.equal([...confirm.matchAll(/到期前没有确认/g)].length, 2, 'the forgotten one and the last AGAIN: not what was refused, cancelled or replaced'); assert.ok(confirm.includes(HOME)); assert.match(confirm, /\d+月\d+日/); assert.match(confirm, /请让你的智能体重新准备/)
    assert.match(todo, /2 份内容没有提交，已经清除/); assert.doesNotMatch(todo, /项等你确认/); assert.doesNotMatch((await english(b, '/confirm')).replaceAll(HOME, ''), /\p{Script=Han}/u); assert.match(await english(b, '/do'), /2 texts were not handed in/)
    assert.doesNotMatch((await pages('mei')).confirm, /没有提交的/)
  }
  const heard = (await jana.call('whoami')).attention; assert.equal(heard.not_handed_in, 2); assert.match(heard.message, /2 份准备好的内容没有提交/); assert.equal((await jana.call('whoami')).attention, undefined); w.advance(21 * 60); assert.equal((await jana.call('whoami')).attention?.not_handed_in, undefined, 'said once')
  const was = await states(jana); assert.equal(was[z.intent_id] ?? 'expired', 'expired'); w.advance(7 * 24 * 60); const later = await pages('jana'); assert.doesNotMatch(later.confirm + later.todo, /没有提交的|没有提交，已经清除/)
})

test('agreed to and never handed in, or ended by a change of rights: the line and the old link say which it was, and what was cancelled stays cancelled', async () => {
  await w.join('kara', 'studio'); const kara = await w.session('kara', 'claude_code', 'studio'), a = await kara.call('prepare_share', known('YES IN VAIN')), off = await kara.call('prepare_share', known('TAKEN BACK')), { b, page } = await open('kara'); await press(b, page, 'yes', [own(a)]); await kara.call('cancel_share', { intent_id: off.intent_id })
  w.advance(25 * 60); await sweepExpired(w.env); assert.match((await pages('kara')).confirm, /你同意过，但智能体没有在到期前提交/); assert.match(main((await open('kara', path(a))).page), /你同意过，但没有在有效期内使用/)
  const again = await w.session('kara', 'claude_code', 'studio'); assert.deepEqual((await again.call('list_submissions')).previews, [], 'another connection')
  await w.join('lars', 'studio'); const lars = await w.connect('lars', 'other', { singleOrg: 'studio' }), c = await lars.call('prepare_share', known('BEFORE THE PROMOTION')), d = await lars.call('prepare_share', known('CANCELLED BEFORE')); await lars.call('cancel_share', { intent_id: d.intent_id }); await (await w.session('mei', 'claude_code', 'studio')).confirmed('set_member_permissions', { user_id: 'user_lars', permissions: ['member', 'maintainer'] })
  const l = await pages('lars'); assert.match(l.confirm, /你的权限变了/); assert.equal([...l.confirm.matchAll(/你的权限变了/g)].length, 1); assert.match(l.todo, /1 份内容没有提交，已经清除/); assert.match(main(await l.b.open(path(c))), /你的权限变了/); assert.equal((await lars.call('whoami')).attention.not_handed_in, 1); assert.deepEqual(await row(c), { status: 'cancelled', payload: null, preview: null })
  assert.deepEqual(await states(lars), { [c.intent_id]: 'cancelled', [d.intent_id]: 'cancelled' }); w.advance(25 * 60); assert.equal((await states(lars))[d.intent_id] ?? 'cancelled', 'cancelled')
})

test('one press hands in every tick, whichever agent prepared it and wherever it goes, and the page says where right above', async () => {
  const mona = await fixed('mona'), second = await w.connect('mona', 'other', { singleOrg: 'studio' }); await w.join('mona', 'guild'); const far = await w.connect('mona', 'codex', { singleOrg: 'guild' })
  const all = [await mona.call('prepare_share', known('A1')), await mona.call('prepare_share', known('A2')), await second.call('prepare_share', known('B1')), await far.call('prepare_share', known('C1', { origin: undefined, license_id: 'guild-internal-demo' }))], { b, page } = await open('mona'), text = main(page)
  assert.equal([...text.matchAll(/确认打勾的/g)].length, 1); const form = /<form method="post" action="\/confirm" autocomplete="off">([\s\S]*?)<\/form>/.exec(text)![1]!; for (const c of all) assert.ok(form.includes(own(c)))
  assert.match(main(await press(b, page, 'yes', all.map(own))), /4 项完成/); assert.equal(await sent('mona'), 4); assert.equal(await n(`submissions WHERE submitter_id='user_mona' AND org_id='guild'`), 1)
  // More than anybody reads in one go: the oldest come first, and the others are counted.
  for (let i = 0; i < 12; i++) { await mona.call('prepare_share', known(`X${i}`)); await second.call('prepare_share', known(`Y${i}`)) } const many = main(await b.open('/confirm')); assert.equal([...many.matchAll(/type="checkbox"/g)].length, 20); assert.match(many, /其余 4 份/); assert.match(many, /24 项等你确认|先列出 20 份/)
})

test('refusing one says what became of the ticks at the others', async () => {
  const nora = await fixed('nora'), a = await nora.call('prepare_share', known('NOT THIS')), z = await nora.call('prepare_share', known('THIS ONE')), { b, page } = await open('nora')
  assert.match(main(await press(b, page, 'refuse', [own(a)])), /其他的都没有提交。刚才打过勾的，请重新打勾/); assert.match(main(await press(b, await b.open('/confirm'), 'refuse', [own(z)])), /不用再做别的，可以关闭这个页面/); assert.doesNotMatch(main(await b.open('/confirm')), /重新打勾/)
})

test('erasing what can no longer be confirmed is no refusal: the agent may prepare it again', async () => {
  const otis = await fixed('otis'), a = await otis.call('prepare_share', known('STALE')); await w.sql(`UPDATE orgs SET rights_epoch=rights_epoch+1 WHERE id='studio'`); const { b, page } = await open('otis', path(a)), done = main(await b.submit(page, { decision: 'erase' }))
  assert.match(done, /已清除/); assert.match(done, /请让你的智能体重新准备/); assert.doesNotMatch(done, /拒绝/); assert.deepEqual(await row(a), { status: 'cancelled', payload: null, preview: null }); assert.equal((await states(otis))[a.intent_id], 'cancelled'); await rejects(otis.call('commit_share', { intent_id: a.intent_id }), 'CONFIRMATION_REQUIRED')
  assert.doesNotMatch(main(await b.open('/confirm')), /没有提交的/, 'they know, they did it themselves')
})

test('the agent can tell waiting questions apart, and the same one asked twice waits once', async () => {
  const pia = await fixed('pia'), long = `${'片头要留多少秒？'.repeat(12)}`, a = await pia.call('leave_question', ASK), z = await pia.call('leave_question', { ...ASK, text: long }), again = await pia.call('leave_question', ASK)
  const list = (await pia.call('list_submissions')).previews, title = (c: Asked) => list.find((x: any) => x.intent_id === c.intent_id); assert.equal(title(again).title, ASK.text); assert.equal([...title(z).title].length, 61); assert.equal(title(a).state, 'cancelled'); assert.equal([...(await pages('pia')).confirm.matchAll(/type="checkbox"/g)].length, 2)
})

test('a tick at a text that the agent has replaced since is answered with just that, and the new one stands below', async () => {
  const quin = await fixed('quin'), a = await quin.call('prepare_share', known('SWAPPED')), { b, page } = await open('quin'), z = await quin.call('prepare_share', known('SWAPPED')), text = main(await press(b, page, 'yes', [own(a)]))
  assert.match(text, /没有执行：这一份已经取消，或者已由更新的一份代替/); assert.doesNotMatch(text, /已过期或已被拒绝/); assert.ok(text.includes(own(z))); assert.equal(await sent('quin'), 0)
  // Whatever is pressed on the old page, it leads to the new one: nobody is told to have it prepared again.
  for (const decision of ['deny', 'erase', 'approve']) { const u = await fixed(`rob${decision}`), old = await u.call('prepare_share', known('BEFORE')), { b, page } = await open(`rob${decision}`, path(old)), now = await u.call('prepare_share', known('AFTER', { replaces_intent_id: old.intent_id })), done = main(await b.submit(page, { decision })); assert.ok(done.includes(`<a class="button" href="${path(now)}">`), decision); assert.doesNotMatch(done, /请让你的智能体重新准备|不用再做别的/); assert.equal((await states(u))[now.intent_id], 'waiting') }
})

test('an agent that connects again ends what waited with its old connection, and the page says so; disconnecting it oneself needs no telling', async () => {
  const rhea = await fixed('rhea'), a = await rhea.call('prepare_share', known('OLD CONNECTION')), next = await w.connect('rhea', 'other', { singleOrg: 'studio' }); await w.sql(`UPDATE connections SET grant_id='g-rhea' WHERE id=$1`, [next.principal.connectionId]); await takeOver(w.env, 'user_rhea', 'g-rhea')
  assert.deepEqual(await row(a), { status: 'cancelled', payload: null, preview: null }); assert.match((await pages('rhea')).confirm, /智能体重新连接了/); assert.match((await rejects(next.call('commit_share', { intent_id: a.intent_id }), 'CONFIRMATION_REQUIRED')).message, /重新预览/)
  await next.call('prepare_share', known('ENDED BY HAND')); await next.call('revoke_connection', { connection_id: next.principal.connectionId }); assert.equal([...(await pages('rhea')).confirm.matchAll(/<li>/g)].length, 1)
})

/** The filled buttons of a page: what to do now. */
const green = (html: string): string[] => [...html.matchAll(/<(?:button(?![^>]*class="(?:plain|link)")[^>]*|a class="button")[^>]*>([^<]*)</g)].map((m) => m[1]!)
const heading = (html: string): string => /<h1>(.*?)<\/h1>/.exec(html)![1]!

test('every page about one of them has one thing to do: the heading says what happened, and one button leads straight to the next', async () => {
  const nia = await fixed('nia'), ask = (text: string) => nia.call('leave_question', { text, task_kind: 'subtitle_check' }), out = await nia.call('leave_org', { org_id: 'studio' }), a = await nia.call('prepare_share', known('N1')), q = await ask('第一个问题？'), z = await ask('第二个问题？')
  // Several texts can be agreed to by one press, so the way on is the list; the last of them opens by itself.
  const { b, page } = await open('nia', path(a)); assert.match(heading(main(page)), /^请你确认：提交/); assert.deepEqual(green(main(page)), ['确认执行'])
  const one = main(await b.submit(page, { decision: 'approve' })); assert.equal(heading(one), '已提交给组织'); assert.deepEqual(green(one), ['继续确认下一项（还有 3 项）']); assert.ok(one.includes('class="button" href="/confirm"')); assert.doesNotMatch(one, /不用再做别的|没有别的/); assert.match(one, /想提醒对方/)
  assert.equal(heading(main(await b.open('/confirm'))), '3 项等你确认'); assert.deepEqual(green(main(await b.open('/confirm'))), ['确认打勾的'])
  const two = main(await b.submit(await b.open(path(q)), { decision: 'approve' })); assert.equal(heading(two), '问题已留给组织'); assert.deepEqual(green(two), ['继续确认下一项（还有 2 项）']); assert.match(two, /class="button" href="\/confirm\/intent_\w+"/); assert.match(two, /<p class="quiet"><a href="\/do\/question\/question_\w+">看进展或撤回<\/a>/)
  // Pressed in the list: what is left is the heading, and what happened stands right below.
  const list = await b.open('/confirm'), three = main(await press(b, list, 'yes', [own(z)])); assert.equal(heading(three), '还有 1 项等你确认'); assert.match(three, /1 项完成/); assert.deepEqual(green(three), ['打开，核对后确认']); assert.ok(three.includes(`class="button" href="${path(out)}"`)); assert.doesNotMatch(three, /不用再做别的/)
  const no = main(await b.submit(await b.open(path(out)), { decision: 'deny' })); assert.equal(heading(no), '已拒绝，没有执行任何操作'); assert.deepEqual(green(no), []); assert.match(no, /不用再做别的，可以关闭这个页面/)
  for (const c of [a, q, out]) { const again = main(await b.open(path(c))); assert.deepEqual(green(again), []); assert.match(again, /不用再做别的，可以关闭这个页面/) }
  const none = main(await b.open('/confirm')); assert.equal(heading(none), '现在没有等你确认的内容'); assert.deepEqual(green(none), []); assert.match(none, /可以关闭此页面/)
})

test('what did not work, ran out or was replaced has at most one filled button too, and never says that nothing is left where something is', async () => {
  const oren = await fixed('oren'), ask = (text: string) => oren.call('leave_question', { text, task_kind: 'subtitle_check' }), a = await ask('甲？'), z = await ask('乙？'), { b, page } = await open('oren', path(a)), failed = main(await failing('leave_question', () => fail('UNAVAILABLE', BUSY), () => b.submit(page, { decision: 'approve' })))
  assert.equal(heading(failed), '没有执行'); assert.deepEqual(green(failed), ['再试一次']); assert.ok(failed.includes(`class="button plain" href="${path(z)}"`), 'the other one stays in reach')
  const kept = main(await b.open(path(a))); assert.equal(heading(kept), '你已确认，但还没有执行'); assert.deepEqual(green(kept), ['现在执行']); assert.match(kept, /甲？/)
  const list = main(await b.open('/confirm')); assert.deepEqual(green(list), ['确认打勾的']); assert.match(list, /你已确认，还没有执行/)
  await control(w.url, 'stop-writes'); try { for (const at of ['/confirm', path(z)]) { const stopped = main(await b.open(at)); assert.deepEqual(green(stopped), [], at); assert.match(stopped, /已暂停整个服务的写入/) } } finally { await control(w.url, 'resume-writes') }
  await w.sql(`UPDATE orgs SET rights_epoch=rights_epoch+1 WHERE id='studio'`); const stale = main(await b.open(path(z))); assert.equal(heading(stale), '这一项现在不能确认'); assert.match(stale, /class="plain" name="decision" value="erase"/)
  const erased = main(await b.submit(await b.open(path(z)), { decision: 'erase' })); assert.equal(heading(erased), '已清除'); assert.match(erased, /请让你的智能体重新准备/); assert.doesNotMatch(erased, /不用再做别的/)
  const old = await oren.call('prepare_share', known('OLDER')), now = await oren.call('prepare_share', known('NEWER', { replaces_intent_id: old.intent_id })), gone = main(await b.open(path(old))); assert.equal(heading(gone), '没有执行'); assert.equal(green(gone)[0], '打开更新的一份'); assert.equal(green(gone).length, 1); assert.ok(gone.includes(`href="${path(now)}"`))
})
