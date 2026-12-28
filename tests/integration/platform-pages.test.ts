/** What a person tells the team of A2A.FUN, on the pages: the yes on a page of its own, who is named as its reader, what became of it, and the owner's switch. Made-up people and texts. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { startTestService, type Browser, type Page } from '#service/testing.ts'
import { safeNext } from '#service/login.ts'
import { control } from '../../scripts/service-control.ts'
import { world, type Session, type World } from '../harness.ts'
import { main as whole, press } from './every-page.kit.ts'

const TEAM = 'A2A.FUN 团队', HOME = '工作室（演示）', TEXT = '我想找方法，页面却一直空着。\n重新打开也一样。', QUESTION = { text: '竖屏字幕压到人脸时怎么处理？', task_kind: 'subtitle_check' }
const close: (() => Promise<void>)[] = []
after(async () => { for (const c of close) await c() })
async function studio(on: World['env']['platformFeedback'] = 'on') {
  const w = await world(); w.env.orgLearning = 'on'; w.env.platformFeedback = on
  const s = await startTestService(w); close.push(s.close)
  const as = async (u: string, lang = 'zh') => { const b = s.browser(`${u} ${lang}`); await b.open(`/language/${lang}?next=/`); await b.signedIn(await b.open('/signed-in'), u); return b }
  return { w, s, as, fixed: (u: string) => w.connect(u, 'claude_code', { singleOrg: 'studio' }) }
}
/** Without the line that says who is signed in. */
const main = (p: Page): string => whole(p).replace(/<form method="post" action="\/logout">[^]*$/, '')
const tell = (who: Session, text = TEXT, over: object = {}) => who.call('send_platform_feedback', { kind: 'problem', text, ...over })
const sent = async (who: Session, text = TEXT, over: object = {}): Promise<string> => (await who.confirmed('send_platform_feedback', { kind: 'problem', text, ...over })).report_id
const at = (c: { intent_id: string }) => `/confirm/${c.intent_id}`
const count = async (w: World, from: string) => (await w.sql(`SELECT count(*)::int AS n FROM ${from}`))[0].n as number
const team = (w: World, id: string, what: string, note: string | null = null, task: string | null = null) => w.sql('SELECT desk_answer(ARRAY[$1],$2,$3,$4)', [id, what, note, task])
const list = (b: Browser, page: Page, name: string, values: string[]) => b.open('/confirm', { method: 'POST', body: new URLSearchParams([['csrf', /name="csrf" value="([^"]+)"/.exec(page.text)![1]!], ...values.map((v): [string, string] => [name, v])]) })
/** The one of several reports that holds these words, with the form in it. */
const about = (p: Page, words: string): string => [...main(p).matchAll(/<details class="text"[^]*?<\/details>/g)].map((m) => m[0]).find((x) => x.includes(words)) ?? assert.fail(`${words} is not on ${main(p)}`)
const pressAt = (b: Browser, p: Page, words: string, step: string, headers: Record<string, string> = {}, csrf?: string) => b.open('/do/platform', { method: 'POST', headers, body: new URLSearchParams({ csrf: csrf ?? /name="csrf" value="([^"]+)"/.exec(p.text)![1]!, report: /name="report" value="([^"]+)"/.exec(about(p, words))![1]!, step }) })

test('two decisions: a question and a report wait side by side, and no press sends both', async () => {
  const { w, as, fixed } = await studio(), lin = await fixed('lin'), question = await lin.call('leave_question', QUESTION), report = await tell(lin), b = await as('lin'), page = await b.open('/confirm')
  const own = (c: any) => `${c.intent_id}.${c.digest}`
  assert.ok(page.text.includes(`name="yes" value="${own(question)}"`)); assert.ok(!page.text.includes(own(report)), 'neither a tick nor a button for it'); assert.match(main(page), /要单独打开确认的/); assert.ok(main(page).includes(`href="${at(report)}"`))
  const [form, others] = main(page).split('要单独打开确认的') as [string, string]; assert.match(form, /打勾的会送到/); assert.ok(!form.includes('重新打开也一样') && !form.includes(TEAM)); assert.ok(others.includes(`向 ${TEAM}反馈`) && !others.includes(HOME), others)
  // Made by hand, beside a real one.
  const after = await list(b, page, 'yes', [own(question), own(report)]); assert.match(main(after), /这一项要在它自己的页面确认/); assert.equal(await count(w, 'questions'), 1); assert.equal(await count(w, 'platform_reports'), 0)
  assert.equal((await w.sql('SELECT status FROM confirmations WHERE id=$1', [report.intent_id]))[0].status, 'pending')
  // Its own page sends it and nothing else.
  const more = await lin.call('leave_question', { ...QUESTION, text: 'Wie lang darf eine Zeile sein?' }); const done = await b.submit(await b.open(at(report)), { decision: 'approve' })
  assert.match(main(done), /<h1>已发给 A2A\.FUN 团队<\/h1>/); assert.match(main(done), /href="\/do\/platform">看进展或撤回</); assert.equal(await count(w, 'platform_reports'), 1); assert.equal(await count(w, 'questions'), 1); assert.equal((await w.sql('SELECT status FROM confirmations WHERE id=$1', [more.intent_id]))[0].status, 'pending')
  assert.match(main(await b.submit(await b.open(at(more)), { decision: 'approve' })), /问题已留给组织/, 'a question still says so')
})

test('its page has the text first, then four lines that name the team, and technical details folded', async () => {
  const { as, fixed } = await studio(), mei = await fixed('mei'), first = await sent(mei), c = await tell(mei, `在${HOME}里又试了一次，还是空的。`, { kind: 'idea', expected: '应该列出方法。', again_of: first }), zh = main(await (await as('mei')).open(at(c)))
  const order = ['<h1>请你确认：向 A2A.FUN 团队反馈</h1>', '想法', '又试了一次', '应该怎样', '应该列出方法', '接着你 2026年12月24日 的那份反馈', '送到 A2A.FUN 团队，不是你的组织', '会带上智能体的类别：Claude Code。', '请确认里面没有客户、同事和公司内部的内容。', '文字里有你或你组织的名字，或内部编号。', '也不把它交给 AI 服务', '团队要等你确认后才收到', '<summary>技术信息', '确认，发给 A2A.FUN 团队']
  assert.deepEqual(order.map((x) => zh.indexOf(x)).filter((x) => x < 0), [], zh); assert.deepEqual(order.map((x) => zh.indexOf(x)), order.map((x) => zh.indexOf(x)).sort((a, b) => a - b))
  assert.doesNotMatch(zh, /<dt>组织<\/dt>|组织里只有你能看到|送到：|不随组织导出|谁能看到/); assert.match(zh, /<details><summary>技术信息/)
  const en = main(await (await as('mei', 'en')).open(at(c))); for (const x of ['<h1>Please confirm: Tell the A2A.FUN team</h1>', 'Goes with your feedback of 24 December 2026', 'Goes to the A2A.FUN team, not to your organization', 'The kind of agent goes along: Claude Code.', 'Confirm and send it to the A2A.FUN team']) assert.ok(en.includes(x), `${x}\n${en}`)
  assert.doesNotMatch(main(await (await as('mei')).open(at(await tell(mei, '没有名字的一句话。')))), /文字里有你或你组织的名字/)
})

/** Every sentence and row about a report that names the organization has to deny that it reads it. */
const namesOnlyToDeny = (html: string, where: string) => { for (const s of html.replace(/<\/?(?:strong|bdi|span|small|a)\b[^>]*>/g, '').replace(/<[^>]*>/g, '\n').split('\n').filter((x) => x.includes(HOME) || /the organization has|留给组织|送到：|提交给组织/.test(x))) assert.match(s, /不是你的组织/, `${where}: ${s}`) }

test('nowhere is the organization named as its reader: waiting, agreed to, in the way, handed in late, refused and taken back', async () => {
  const { w, as } = await studio(), lin = await w.session('lin', 'codex', 'studio'), b = await as('lin'), look = async (path: string, name: string, ...must: RegExp[]) => { const p = await b.open(path); namesOnlyToDeny(main(p), name); for (const m of must) assert.match(main(p), m, `${name}: ${main(p)}`); return p }
  const c = await tell(lin); await look('/confirm', 'list', /向 A2A\.FUN 团队反馈/); await look('/do', 'what waits', /1 项等你确认/)
  // Through the Companion the yes is kept, stands on the list with a way back, and is never a tick.
  const kept = await b.submit(await look(at(c), 'its page'), { decision: 'approve' }); namesOnlyToDeny(main(kept), 'agreed'); const page = await look('/confirm', 'list with it agreed to', /给 A2A\.FUN 团队的反馈/, /收回同意，立即清除/)
  namesOnlyToDeny(main(await b.open(at(c))), 'its page, agreed to')
  const back = await list(b, page, 'refuse', [`${c.intent_id}.${c.digest}`]); namesOnlyToDeny(main(back), 'taken back'); assert.match(main(back), /已收回同意，没有提交，内容已清除/); assert.equal(await count(w, 'platform_reports'), 0)
  // The organization is paused: the text stays and nobody says that the organization would take it.
  const d = await tell(lin, '第二句，也是虚构的。'), open = await b.open(at(d)); await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`); const paused = await b.submit(open, { decision: 'approve' }); await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`)
  assert.match(main(paused), /组织不再暂停以后，再回到这里确认/); assert.doesNotMatch(main(paused), /恢复接收/)
  // Rights that changed, and what ran out of time.
  await w.sql(`UPDATE orgs SET rights_epoch=rights_epoch+1 WHERE id='studio'`); await look('/confirm', 'can no longer be confirmed', /不能再确认的/); w.advance(25 * 60)
  const later = await as('lin'), gone = main(await later.open('/confirm')); namesOnlyToDeny(gone, 'not handed in'); assert.match(gone, /给 A2A\.FUN 团队的反馈/)
  // A question that ran out still names the organization, for that is where it was to go.
  await (await w.session('zhou', 'codex', 'studio')).call('leave_question', QUESTION); w.advance(25 * 60); assert.ok(main(await (await as('zhou')).open('/confirm')).includes(HOME))
})

test('a report that is pressed twice is there once, and a refused one leaves nothing', async () => {
  const { w, as, fixed } = await studio(), lin = await fixed('lin'), b = await as('lin'), c = await tell(lin), page = await b.open(at(c))
  await b.submit(page, { decision: 'approve' }); assert.match(main(await b.submit(page, { decision: 'approve' })), /已发给 A2A\.FUN 团队/); assert.match(main(await b.open(at(c))), /已发给 A2A\.FUN 团队/); assert.equal(await count(w, 'platform_reports'), 1)
  const no = await tell(lin, '这一句不发送。'); await b.submit(await b.open(at(no)), { decision: 'deny' }); assert.equal(await count(w, 'platform_reports'), 1); assert.equal((await w.sql('SELECT preview FROM confirmations WHERE id=$1', [no.intent_id]))[0].preview, null)
  // The organization forbids it between the preview and the yes.
  const late = await tell(lin, '这一句来不及。'), open = await b.open(at(late)); await w.sql(`UPDATE orgs SET platform_feedback=false WHERE id='studio'`); assert.match(main(await b.submit(open, { decision: 'approve' })), /所有者不允许/); assert.equal(await count(w, 'platform_reports'), 1)
})

test('/do/platform: the own reports of every organization with what became of them, never those of a colleague, and still there after leaving', async () => {
  const { w, s, as, fixed } = await studio(); await w.join('ana', 'studio'); const ana = await fixed('ana'), lin = await fixed('lin'), zhou = await w.connect('zhou', 'codex', { singleOrg: 'studio' })
  const old = await sent(ana, '旧的一句，<b>带标记</b>。', { expected: '<i>应该好看</i>' }); w.advance(60); await sent(ana, '新的一句。'); await sent(lin, '同事写的一句。')
  await team(w, old, 'more_needed', '请再说一次 <script>x</script>')
  // The way in leads through signing in and back.
  const phone = s.browser('a phone'); let page = await phone.signedIn(await phone.open('/do/platform'), 'ana'); assert.equal(new URL(page.url).pathname, '/do/platform'); assert.match(page.text, /<title>我给 A2A\.FUN 团队的反馈 · A2A\.FUN<\/title>/)
  assert.ok(!page.text.includes('同事写的') && !main(page).includes(HOME)); assert.ok(main(page).indexOf('旧的一句') < main(page).indexOf('新的一句'), 'what waits for them first, then the newest'); assert.match(main(page), /<h1>[^<]*<\/h1><p>有 1 份反馈等你看一下。<\/p>/); assert.deepEqual([...main(page).matchAll(/<details class="text"( open)?>/g)].map((m) => !!m[1]), [true, false]); assert.doesNotMatch(main(page), /<b>带|<i>应该|<script|<textarea/)
  assert.match(about(page, '新的一句'), /已收到，还没有答复/); const x = about(page, '旧的一句'); for (const m of [/&#60;b&#62;带标记/, /应该怎样/, /故障/, /还需要一个例子。请让你的智能体再说一次/, /团队的说明/, /请再说一次 &#60;script&#62;/, /撤回，清除文字/, /2026年12月24日/]) assert.match(x, m); assert.doesNotMatch(x, /现在好了|还是不对/, 'there is nothing to try yet')
  assert.ok(!main(await (await as('zhou')).open('/do/platform')).includes('一句')); assert.match(main(await (await as('zhou')).open('/do/platform')), /你还没有给 A2A\.FUN 团队写过反馈/); void zhou
  // Gone from the organization, everything of it is still there, on /do as well, and can be taken back.
  await w.sql(`UPDATE memberships SET status='removed', epoch=epoch+1 WHERE user_id='user_ana' AND org_id='studio'`); w.env.platformFeedback = 'off'
  const b = await as('ana'); assert.match(main(await b.open('/do')), /href="\/do\/platform"/); page = await b.open('/do/platform'); page = await pressAt(b, page, '新的一句', 'withdraw'); assert.equal(new URL(page.url).pathname, '/do/platform')
  assert.ok(!page.text.includes('新的一句')); assert.match(about(page, '文字已清除'), /已撤回，这里的文字已清除。备份里最多还保留 30 天。/); assert.doesNotMatch(about(page, '文字已清除'), /<button/); assert.equal(await count(w, `platform_reports WHERE text LIKE '%新的%'`), 0)
  assert.doesNotMatch(main(await (await as('lin', 'en')).open('/do/platform')).replaceAll('同事写的一句。', ''), /\p{Script=Han}/u)
})

test('trying again: only once it is live, one press one line, from this page alone, and nobody answers for another', async () => {
  const { w, as, fixed } = await studio(), lin = await fixed('lin'), id = await sent(lin), b = await as('lin'), events = async () => (await w.sql('SELECT what FROM platform_report_events WHERE report_id=$1 ORDER BY id', [id])).map((e) => e.what)
  let page = await b.open('/do/platform'); assert.match(main(await pressAt(b, page, '一直空着', 'works')), /还没有上线的改动可以试，所以没有登记。/); assert.deepEqual(await events(), [])
  await team(w, id, 'planned', null, '2026-W52-1'); assert.match(main(await b.open('/do/platform')), /正在处理/); await team(w, id, 'released', '按钮已经在页面上方。')
  page = await b.open('/do/platform'); assert.match(about(page, '一直空着'), /已上线。请新开一个对话[^]*按钮已经在页面上方[^]*现在好了[^]*还是不对/); assert.match(main(await b.open('/do')), /已上线。[^]*href="\/do\/platform"/); assert.doesNotMatch(main(page), /<button name/, 'neither answer is the green one')
  const token = /name="csrf" value="([^"]+)"/.exec(page.text)![1]!
  for (const refused of [await pressAt(b, page, '一直空着', 'works', { origin: 'https://evil.invalid' }), await pressAt(b, page, '一直空着', 'works', {}, 'x'), await pressAt(b, page, '一直空着', 'released')]) assert.ok(refused.status >= 400, String(refused.status))
  const zhou = await as('zhou'), foreign = await zhou.open('/do/platform', { method: 'POST', body: new URLSearchParams({ csrf: /name="csrf" value="([^"]+)"/.exec((await zhou.open('/do/platform')).text)![1]!, report: id, step: 'withdraw' }) }); assert.equal(foreign.status, 404); assert.deepEqual(await events(), ['planned', 'released'])
  await pressAt(b, page, '一直空着', 'still_wrong'); page = await pressAt(b, page, '一直空着', 'still_wrong'); assert.deepEqual(await events(), ['planned', 'released', 'still_wrong']); assert.match(main(page), /你说还是不对，已重新打开/); assert.doesNotMatch(about(page, '一直空着'), /value="still_wrong"/)
  page = await pressAt(b, page, '一直空着', 'works'); assert.match(main(page), /你说已经好了/); await pressAt(b, page, '一直空着', 'withdraw'); assert.equal((await b.open('/do/platform', { method: 'POST', body: new URLSearchParams({ csrf: token, report: id, step: 'withdraw' }) })).status, 200, 'once more says the same')
  assert.equal((await w.sql('SELECT count(note)::int AS n FROM platform_report_events'))[0].n, 0)
})

test('/do names the report that waits for its author, also where another one changed later', async () => {
  const { w, as, fixed } = await studio(), lin = await fixed('lin'), b = await as('lin'), first = await sent(lin, 'Der Knopf fehlt.'), second = await sent(lin, 'Die Liste ist leer.'), line = async () => main(await b.open('/do'))
  await team(w, first, 'planned', null, '2026-W52-1'); await team(w, first, 'released'); await team(w, second, 'planned', null, '2026-W52-2'); assert.match(await line(), /已上线。/)
  await pressAt(b, await b.open('/do/platform'), 'Der Knopf', 'still_wrong'); await team(w, first, 'more_needed'); await team(w, second, 'released'); await pressAt(b, await b.open('/do/platform'), 'Die Liste', 'works'); assert.match(await line(), /还需要一个例子/)
  await pressAt(b, await b.open('/do/platform'), 'Der Knopf', 'withdraw'); assert.match(await line(), /你说已经好了/)
})

test('taking back is folded away from the two answers, and says first that nothing brings the text back', async () => {
  const { w, as, fixed } = await studio(), id = await sent(await fixed('lin')), b = await as('lin'); await team(w, id, 'planned', null, '2026-W52-1'); await team(w, id, 'released')
  const forms = [...about(await b.open('/do/platform'), '一直空着').matchAll(/<form[^]*?<\/form>/g)].map((m) => m[0]); assert.deepEqual(forms.map((f) => [...f.matchAll(/value="(works|still_wrong|withdraw)"/g)].map((m) => m[1]).join()), ['works,still_wrong', 'withdraw'])
  assert.match(about(await b.open('/do/platform'), '一直空着'), /<details><summary>撤回这份反馈…<\/summary><form[^]*文字会全部清除，不能恢复。[^]*value="withdraw"/)
})

test('whoever belongs to no organization reads that another example can only be sent from one', async () => {
  const { w, as, fixed } = await studio(), id = await sent(await fixed('lin')), b = await as('lin'); await team(w, id, 'more_needed'); assert.match(main(await b.open('/do')), /请让你的智能体再说一次/)
  await w.sql(`UPDATE memberships SET status='removed', epoch=epoch+1 WHERE user_id='user_lin'`); for (const at of ['/do', '/do/platform']) assert.match(main(await b.open(at)), /还需要一个例子。你现在不在任何组织里，加入一个组织以后才能发送/); assert.match(main(await (await as('lin', 'en')).open('/do')), /only send one after you join one/)
})

test('an owner decides on /do or beside automatic lookup; nobody else is asked, and nobody while the service has it switched off', async () => {
  const { w, as } = await studio(), CARD = /成员可以从 <strong>工作室（演示）<\/strong> 向 A2A\.FUN 团队反馈。每一份都要本人先看过全文并确认。你的组织收不到这些文字。/, stored = async () => (await w.sql(`SELECT platform_feedback AS f FROM orgs WHERE id='studio'`))[0].f
  const m = await as('mei'), l = await as('zhou'), choose = (b: Browser, page: Page, change: string) => { const form = [...main(page).matchAll(/<form[^>]*>[^]*?<\/form>/g)].map((x) => x[0]).find((f) => f.includes(`value="${change}"`)) ?? assert.fail(change); return b.open('/connections', { method: 'POST', body: new URLSearchParams([...[...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((x): [string, string] => [x[1]!, x[2]!]), ['change', change]]) }) }
  assert.doesNotMatch(main(await l.open('/do')), CARD); assert.doesNotMatch(main(await l.open('/connections')), /feedback_o/)
  w.env.platformFeedback = 'off'; assert.doesNotMatch(main(await m.open('/do')), CARD); assert.doesNotMatch(main(await m.open('/connections')), /feedback_o/); w.env.platformFeedback = 'on'
  const offered = (p: Page) => [...main(p).matchAll(/name="org" value="studio">[^]*?<\/form>/g)].flatMap((f) => [...f[0].matchAll(/value="(feedback_o\w+)"/g)].map((x) => x[1])); let page = await m.open('/do'); assert.match(main(page), CARD); assert.deepEqual(offered(page), ['feedback_off']); page = await choose(m, page, 'feedback_off'); assert.equal(new URL(page.url).pathname, '/do'); assert.equal(await stored(), false); assert.match(main(page), /成员现在不能从 <strong>工作室（演示）<\/strong> 向/); assert.deepEqual(offered(page), ['feedback_on'], 'how it stands, and the one button that changes it')
  page = await m.open('/connections'); assert.match(main(page), /成员现在不能从/); assert.doesNotMatch(main(page), /value="feedback_off"/); page = await choose(m, page, 'feedback_on'); assert.equal(new URL(page.url).pathname, '/connections'); assert.equal(await stored(), true); assert.match(main(page), CARD); assert.doesNotMatch(main(page), /value="feedback_on"/)
  const forged = await l.open('/connections', { method: 'POST', body: new URLSearchParams({ csrf: /name="csrf" value="([^"]+)"/.exec((await l.open('/connections')).text)![1]!, org: 'studio', change: 'feedback_off' }) }); assert.equal(forged.status, 403); assert.equal(await stored(), true)
})

test('while all writing is stopped a report waits, and what was sent can still be read and taken back', async () => {
  const { w, as, fixed } = await studio(), lin = await fixed('lin'); await sent(lin); const c = await tell(lin, '另一句虚构的话。'), b = await as('lin'), open = await b.open(at(c))
  await control(w.url, 'stop-writes'); try { assert.equal((await b.submit(open, { decision: 'approve' })).status, 503); await pressAt(b, await b.open('/do/platform'), '一直空着', 'withdraw') } finally { await control(w.url, 'resume-writes') }
  assert.equal(await count(w, 'platform_reports'), 1); assert.equal(await count(w, 'platform_reports WHERE text IS NOT NULL'), 0)
})

test('a sign-in leads back to /do/platform and knows no page of the team', () => {
  assert.equal(safeNext('/do/platform'), '/do/platform'); for (const x of ['/do/platform/x', '/do/team', '//do/platform']) assert.equal(safeNext(x), '/signed-in', x)
})

test('the privacy policy says both ways what the pages say, and for how long: the times are those of the service', async () => {
  const [en, zh] = readFileSync(new URL('../../site/privacy/index.html', import.meta.url), 'utf8').split('<article id="zh"').map((x) => x.replace(/\s+/g, ' ')) as [string, string]
  const about = [/<h2>When you tell the A2A\.FUN team something<\/h2>.*?(?=<h2>)/.exec(en)?.[0] ?? '', /<h2>向 A2A\.FUN 团队反馈时<\/h2>.*?(?=<h2>)/.exec(zh)?.[0] ?? ''] as const
  for (const x of [/arrives here at once/, /only after your yes/, /at most 24 hours/, /Your organization does not get it/, /only to improve A2A\.FUN/, /do not give it to an AI service/, /no name and no organization/, /several texts come from one person or organization or from several/, /which account and which organization/, /not anonymous/, /does not copy your text/, /do go to an AI service/, /our public code/, /not\.<\/li>/, /only the name of the event/, /365 days at most, and for 180 days/, /deleted after 30 days/, /Leaving an organization does not take it back/, /Deleting your account deletes it/]) assert.match(about[0], x)
  for (const x of [/先到达这里/, /确认以后，团队才收到/, /最多 24 小时后清除/, /你的组织收不到/, /只用这段文字来改进/, /不把它交给 AI 服务/, /不显示名字，也不显示组织/, /同一个人或组织，还是来自几个/, /哪个账号和哪个组织/, /不是匿名的/, /不把你的文字从服务里复制出去/, /会交给帮我们工作的 AI 服务/, /公开的代码/, /改动不会清除/, /只有事件名称/, /最多保留 365 天/, /保留 180 天/, /30 天后删除/, /退出组织不会撤回它/, /删除账号时会一起删除/]) assert.match(about[1], x)
  // The same times in the service.
  const { w, fixed } = await studio(), lin = await fixed('lin'), day = 24 * 60, c = await tell(lin); assert.equal((+new Date(c.expires_at) - +w.clock) / 60_000, day)
  const [kept, gone, no, back] = [await sent(lin, '一。这句是虚构的。'), await sent(lin, '二。这句是虚构的。'), await sent(lin, '三。这句是虚构的。'), await sent(lin, '四。这句是虚构的。')]; await lin.call('withdraw_platform_feedback', { report_id: back }); await team(w, no, 'declined'); await w.sql(`UPDATE platform_report_events SET at=$1`, [w.clock]); await w.sql(`UPDATE platform_reports SET created_at=created_at - interval '200 days' WHERE report_id=$1`, [gone])
  const left = async (days: number) => { await w.sql('SELECT clean_platform_reports($1)', [new Date(+w.clock + days * day * 60_000)]); return (await w.sql('SELECT report_id AS id FROM platform_reports')).map((x) => x.id).sort() }
  assert.deepEqual(await left(29), [kept, gone, no, back].sort()); assert.deepEqual(await left(31), [kept, gone, no].sort()); assert.deepEqual(await left(166), [kept, no].sort()); assert.deepEqual(await left(181), [kept]); assert.deepEqual(await left(364), [kept]); assert.deepEqual(await left(366), [])
})
