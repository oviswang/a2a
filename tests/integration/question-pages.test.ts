/** Questions and reports on the phone (V9.2.3, L3): the pages /do/question and /do/report, what /do lists of them, and what the notice says. Made-up people and content. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { viewWaiting } from '#domain/act.ts'
import { CSS, day } from '#service/html.ts'
import { startTestService, type Browser, type Page } from '#service/testing.ts'
import { control } from '../../scripts/service-control.ts'
import { rejects, world, type Session, type World } from '../harness.ts'
import { getOp } from '#domain/registry.ts'
import { put } from './assets-fixtures.ts'

type Obj = Record<string, any>
const close: (() => Promise<void>)[] = []
after(async () => { for (const c of close) await c() })
/** mei owns and keeps, ana and otto keep, lin and zhou only belong. */
async function studio() {
  const w = await world(); w.env.orgLearning = 'on'; await w.join('ana', 'studio', ['member', 'maintainer']); await w.join('otto', 'studio', ['member', 'maintainer'])
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE org_id='studio' AND status='candidate'; END $$`)      // nothing else waits
  const s = await startTestService(w); close.push(s.close)
  const as = async (u: string, headers?: Record<string, string>) => { const b = s.browser(u + (headers ? ' abroad' : '')); await b.signedIn(await b.open('/login'), u); return b }, at = (u: string) => w.session(u, 'claude_code', 'studio')
  return { w, s, as, at, mei: await at('mei'), ana: await at('ana'), otto: await at('otto'), lin: await at('lin'), zhou: await at('zhou') }
}
const main = (p: Page): string => /<main>([\s\S]*)<\/main>/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a page`)
const hidden = (html: string): [string, string][] => [...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1]!, m[2]!])
const formOf = (page: Page, value: string): string => [...main(page).matchAll(/<form[^>]*>[\s\S]*?<\/form>/g)].map((m) => m[0]).find((f) => f.includes(`name="step" value="${value}"`)) ?? assert.fail(`no button ${value} on ${page.url}: ${main(page)}`)
/** Presses one button: the form that holds it, with its hidden fields. */
function press(b: Browser, page: Page, value: string, fields: Obj = {}): Promise<Page> {
  const form = formOf(page, value), body = new URLSearchParams([...hidden(form).filter(([k]) => !(k in fields)), ...Object.entries(fields), ['step', value]])
  return b.open(new URL(/<form[^>]*action="([^"]+)"/.exec(form)?.[1] ?? page.url, page.url).href, { method: 'POST', body })
}
const has = (page: Page, value: string) => main(page).includes(`name="step" value="${value}"`)
const ask = async (who: Session, text: string, over: Obj = {}): Promise<string> => (await who.confirmed('leave_question', { task_kind: 'burn_in_check', text, ...over })).question_id
const notice = async (w: World, who: Session, fresh = true): Promise<Obj | undefined> => { if (fresh) await w.sql('DELETE FROM attention_told'); return (await who.call('search_assets', { query: '字幕' })).attention }
const lines = (w: World, id: string) => w.sql(`SELECT action, actor_id FROM question_events WHERE question_id=$1 ORDER BY id`, [id])
const ASKED = '烧录进画面的字幕，按哪份标准检查重叠？'

test('from the notice to an answer on a phone, and the person who asked reads it there', async () => {
  const { w, s, ana, lin, as } = await studio(), id = await ask(lin, ASKED), at = `/do/question/${id}`
  const told = (await notice(w, ana))!; assert.deepEqual([told.questions, told.refs, told.message], [1, [id], `1 个问题等你处理。可以在这里处理：https://a2a.test${at}`]); assert.ok(!JSON.stringify(told).includes('烧录'))
  assert.equal(await notice(w, ana, false), undefined, 'once in 20 hours')
  // The address leads through signing in to the question.
  const phone = s.browser('a phone'); let page = await phone.signedIn(await phone.open(at), 'ana'); assert.equal(new URL(page.url).pathname, at)
  assert.ok(main(page).includes(ASKED)); assert.match(main(page), /burn_in_check/); assert.match(main(page), /<small class="muted">\d{4}年\d{1,2}月\d{1,2}日<\/small>/); assert.doesNotMatch(main(page), /\d{4}-\d\d-\d\d/, 'a day as on every page'); assert.ok(main(page).indexOf('就不会重复处理') < main(page).indexOf('value="claim"'), 'what the button does stands above it'); assert.doesNotMatch(page.text, /\blin\b/); assert.match(main(page), /每位提问人都会看到同一段答复。不要写明还有谁问过。/)
  page = await press(phone, page, 'answer', { outcome: 'already_answered', ref: 'skill@1', text: '第三步就是重叠检查。' }); assert.equal(page.status, 200, main(page)); assert.match(main(page), /第三步就是重叠检查/)
  const [above, below] = main(page).split('<summary>技术信息</summary>'); assert.match(above!, /已有方法/); assert.doesNotMatch(above!, /skill@1/); assert.match(below!, /skill@1/, 'its number tells a person nothing')
  assert.equal((await lines(w, id)).length, 1, 'nothing is written before it is confirmed')
  page = await press(phone, page, 'confirm'); assert.equal(new URL(page.url).pathname, at); assert.deepEqual((await lines(w, id)).at(-1), { action: 'answered', actor_id: 'user_ana' })
  assert.ok(!main(await phone.open('/do')).includes(id), 'dealt with')

  const news = (await notice(w, lin))!; assert.deepEqual([news.replies, news.message], [1, `你留下的问题有了答复。可以在这里查看：https://a2a.test${at}`]); assert.ok(!('questions' in news))
  const mine = await as('lin'); page = await mine.open(at); assert.match(main(page), /第三步就是重叠检查/); assert.match(main(page), /已有方法/); assert.doesNotMatch(page.text, /\bana\b|user_ana/); assert.match(main(page), /href="\/do\/version\/skill@1\/studio"/)
  assert.match(main(await mine.open('/do')), new RegExp(`href="${at}"`)); assert.equal(await notice(w, lin, false), undefined)
  // It is said once: a day later the same answer is no news.
  w.advance(21 * 60); assert.equal('replies' in (await notice(w, await w.session('lin', 'claude_code', 'studio'), false) ?? {}), false)
  // Nor is what keepers do among themselves with an answered one.
  const again = await w.session('ana', 'claude_code', 'studio'), version = (await w.sql('SELECT version FROM questions WHERE question_id=$1', [id]))[0]!['version']; await again.call('handle_question', { question_id: id, version, action: 'split' }); assert.equal((await lines(w, id)).at(-1)!['action'], 'split')
  w.advance(21 * 60); assert.equal('replies' in (await notice(w, await w.session('lin', 'claude_code', 'studio'), false) ?? {}), false)
})

test('taking, giving back, asking back and answering what was asked back', async () => {
  const { w, lin, ana, as, at } = await studio(), id = await ask(lin, ASKED), path = `/do/question/${id}`, [kept, asked, other] = [await as('ana'), await as('lin'), await as('otto')]
  let page = await press(kept, await kept.open(path), 'claim'); assert.equal(new URL(page.url).pathname, path); assert.match(main(page), /这个问题由你处理/)
  // Somebody else sees that it is taken, can only erase, and is not told that it waits for them.
  const seen = await other.open(path); assert.match(main(seen), /另一位维护人正在处理/); assert.doesNotMatch(main(seen), /\bana\b/); for (const step of ['claim', 'release', 'ask', 'answer']) assert.equal(has(seen, step), false, step); assert.equal(has(seen, 'erase'), true)
  assert.equal((await notice(w, await at('otto')))?.questions, undefined); assert.equal((await notice(w, ana))!.questions, 1)
  page = await press(kept, page, 'release'); assert.equal(has(page, 'claim'), true); assert.equal((await notice(w, await at('otto')))!.questions, 1)
  page = await press(kept, page, 'ask', { text: '是硬字幕还是软字幕？' }); assert.match(main(page), /是硬字幕还是软字幕/); page = await press(kept, page, 'confirm')
  assert.match(main(page), /等提问的人补充/); assert.equal((await notice(w, ana))?.questions, undefined, 'it is the other person\'s turn'); assert.match(main(await kept.open('/do')), new RegExp(path), 'and is still to be found')
  const news = (await notice(w, lin))!; assert.deepEqual([news.replies, news.message], [1, `你留下的问题需要你再看一下。可以在这里查看：https://a2a.test${path}`])
  let own = await asked.open(path); assert.match(main(own), /是硬字幕还是软字幕/)
  own = await press(asked, own, 'add', { text: '硬字幕，压在画面里。' }); assert.match(main(own), /硬字幕，压在画面里/); assert.match(main(own), /不显示你的名字/); own = await press(asked, own, 'confirm'); assert.equal(new URL(own.url).pathname, path)
  assert.deepEqual((await lines(w, id)).at(-1), { action: 'added', actor_id: 'user_lin' }); assert.equal((await notice(w, ana))!.questions, 1); assert.match(main(await kept.open(path)), /硬字幕，压在画面里/)
  // Whoever knows the answer without a method for it is told how it becomes one.
  assert.match(main(await kept.open(path)), /要让答案成为方法，请对你的智能体说一声，让它分享。批准以后，再到这里选“已经有方法”/)
  // An answer that did not help opens it again.
  await press(kept, await press(kept, await kept.open(path), 'answer', { outcome: 'no_conclusion', text: '还没有人试过。' }), 'confirm')
  own = await asked.open(path); assert.match(main(own), /目前还没有现成的方法/); assert.match(main(own), /还没有人试过/); assert.match(main(own), /还没解决/); await press(asked, await press(asked, own, 'add', { text: '片头的也算吗？' }), 'confirm'); assert.equal((await w.sql('SELECT status FROM questions WHERE question_id=$1', [id]))[0]!['status'], 'waiting')
})

test('a page that is no longer true changes nothing, and neither does a second tap', async () => {
  const { w, lin, ana, as } = await studio(), id = await ask(lin, ASKED), path = `/do/question/${id}`, [a, o, l] = [await as('ana'), await as('otto'), await as('lin')]
  const early = await o.open(path), claim = await a.open(path); await press(a, claim, 'claim'); await press(a, claim, 'claim'); assert.equal((await lines(w, id)).filter((e) => e['action'] === 'claimed').length, 1, 'the same key twice')
  const late = await press(o, early, 'claim'); assert.equal(late.status, 409); assert.match(main(late), /另一位维护人刚刚接手了这个问题/); assert.match(main(late), /没有执行/)
  // The text changed between looking and pressing, and between the second page and the confirmation.
  const form = await a.open(path); await lin.confirmed('leave_question', { question_id: id, text: '补一句：只问竖屏。' })
  const moved = await press(a, form, 'answer', { outcome: 'no_conclusion', text: '没有人试过。' }); assert.equal(moved.status, 409); assert.match(main(moved), /这个问题刚刚有变化/); assert.match(main(moved), /补一句：只问竖屏/); assert.ok(main(moved).includes('没有人试过。'), 'what was typed stays')
  const ready = await press(a, await a.open(path), 'answer', { outcome: 'no_conclusion', text: '没有人试过。' }); await lin.confirmed('leave_question', { question_id: id, text: '再补一句。' })
  assert.equal((await press(a, ready, 'confirm')).status, 409); assert.equal((await lines(w, id)).some((e) => e['action'] === 'answered'), false)
  const again = await press(a, await a.open(path), 'answer', { outcome: 'no_conclusion', text: '没有人试过。' }), twice = await Promise.all([press(a, again, 'confirm'), press(a, again, 'confirm')]); assert.deepEqual(twice.map((p) => p.status), [200, 200]); assert.equal((await lines(w, id)).filter((e) => e['action'] === 'answered').length, 1)
  // Whoever adds something while an answer arrives reads the answer first: adding would open it again.
  const second = await ask(lin, '片头要检查吗？'), at = `/do/question/${second}`, open = await l.open(at), q = (await ana.call('list_questions')).questions.find((x: Obj) => x['question_id'] === second)
  const written = await press(l, open, 'add', { text: '只问竖屏的。' }); await ana.confirmed('handle_question', { question_id: second, version: q.version, action: 'answer', outcome: 'already_answered', ref: 'skill@1' })
  for (const p of [await press(l, open, 'add', { text: '只问竖屏的。' }), await press(l, written, 'confirm')]) { assert.equal(p.status, 409); assert.match(main(p), /已有方法/) }
  assert.equal((await lines(w, second)).some((e) => e['action'] === 'added'), false)
})

test('nobody else learns that a question exists, nor a keeper that their own is with others', async () => {
  const { w, s, ana, lin, mei, as } = await studio(); await w.join('sela', 'guild', ['member', 'maintainer', 'owner'])
  const id = await ask(lin, ASKED), owners = await ask(lin, '只给所有者看的问题', { audience: 'owners' }), [a, z, m] = [await as('ana'), await as('zhou'), await as('mei')], sela = await as('sela')
  const none = (p: Page) => main(p).replace(/req_[0-9a-f]+/g, '').replace(/name="next" value="[^"]*"/g, ''), unknown = async (b: Browser) => none(await b.open('/do/question/question_none'))
  for (const [who, b, path] of [['a colleague', z, id], ['another organization', sela, id], ['a maintainer', a, owners]] as const) { const p = await b.open(`/do/question/${path}`); assert.equal(p.status, 404, who); assert.equal(none(p), await unknown(b), who) }
  const post = async (b: Browser, path: string, fields: Obj) => b.open(`/do/question/${path}`, { method: 'POST', body: new URLSearchParams({ csrf: hidden((await b.open('/do')).text).find(([k]) => k === 'csrf')![1], once: 'page_0123456789', seen: 'x', version: '1', text: '虚构', outcome: 'no_conclusion', ...fields }) }), steps = ['claim', 'release', 'split', 'erase', 'answer', 'ask', 'add', 'withdraw']
  for (const org of ['studio', 'guild', '']) for (const step of steps) for (const fields of [{ step, org }, { step: 'confirm', do: step, org }]) { assert.equal((await post(z, id, fields)).status, 404, `${step} ${org}`); assert.equal((await post(a, owners, fields)).status, 404, `${step} ${org}`) }
  // Whoever asked cannot deal with it, a keeper neither, whatever is posted.
  const alone = await ask(ana, '安娜自己的问题', { task_kind: 'other' }), before_ = (await lines(w, id)).length; for (const step of ['claim', 'erase', 'answer', 'ask']) for (const [b, path] of [[await as('lin'), id], [a, alone]] as const) { await post(b, path, { step, org: 'studio' }); await post(b, path, { step: 'confirm', do: step, org: 'studio' }) }
  assert.deepEqual([(await lines(w, id)).length, (await lines(w, alone)).length], [before_, 1]); await ana.call('withdraw_question', { question_id: alone })
  assert.ok(!main(await a.open('/do')).includes(owners)); assert.ok(main(await m.open('/do')).includes(owners)); assert.equal((await notice(w, ana))!.questions, 1)
  // ana asks the same herself, and mei joins the two: from then on both are gone for ana, and her own page says nothing of it.
  const own = await ask(ana, '硬字幕怎么查重叠？'), path = `/do/question/${own}`, before = none(await a.open(path)); assert.match(before, /硬字幕怎么查重叠/); assert.ok(main(await a.open('/do')).includes(own)); assert.equal((await notice(w, ana))!.questions, 1, 'her own does not wait for her')
  const asOther = await m.open(`/do/question/${id}`); assert.match(main(asOther), /可能是同一个问题/); assert.ok(main(asOther).includes('硬字幕怎么查重叠'))
  const joined = await press(m, await press(m, asOther, 'merge', { with: own, text: '问的是同一件事' }), 'confirm'); assert.match(main(joined), /一起处理/); assert.equal(joined.status, 200)
  assert.equal((await a.open(`/do/question/${id}`)).status, 404); assert.equal((await notice(w, ana))?.questions, undefined); assert.doesNotMatch(main(await a.open('/do')), new RegExp(id))
  const now = none(await a.open(path)); assert.match(now, /有人正在处理/); assert.doesNotMatch(now, /一起|合并|同一|别人|烧录/); assert.match(before, /已交给组织处理/)
  // Taken apart again on the page: each asker still has their own.
  await press(m, await m.open(`/do/question/${id}`), 'split'); assert.equal((await a.open(`/do/question/${id}`)).status, 200); assert.ok(mei); assert.ok(s)
})

test('days instead of moments, and no hint of who or how many asked', async () => {
  const { w, lin, zhou, ana, as } = await studio(), [first, second] = [await ask(lin, ASKED), await ask(zhou, '硬字幕怎么查重叠？')], a = await as('ana')
  const q = (id: string) => ana.call('list_questions').then((r) => r.questions.find((x: Obj) => x['question_id'] === id)); await ana.confirmed('handle_question', { question_id: first, version: (await q(first)).version, action: 'merge', with_question_id: second, text: '同一件事' })
  const page = main(await a.open(`/do/question/${first}`)); assert.match(page, new RegExp(day(w.env.now()))); assert.doesNotMatch(page, /\d\d:\d\d/); assert.doesNotMatch(page, /\blin\b|\bzhou\b|user_/)
  const list = main(await a.open('/do')); assert.equal([...list.matchAll(/href="\/do\/question\//g)].length, 1, 'dealt with together, listed once'); assert.equal((await notice(w, ana))!.questions, 1)
  await press(a, await press(a, await a.open(`/do/question/${first}`), 'answer', { outcome: 'already_answered', ref: 'skill@1' }), 'confirm')
  for (const [u, id] of [['lin', first], ['zhou', second]] as const) { const p = main(await (await as(u)).open(`/do/question/${id}`)); assert.match(p, /已有方法/); assert.doesNotMatch(p, /一起|合并|同一件事|别人/) }
})

test('a secret is erased by any keeper, and the question is taken back by its person at any time, both on a second page', async () => {
  const { w, lin, ana, as } = await studio(), id = await ask(lin, ASKED), path = `/do/question/${id}`, [a, o, l] = [await as('ana'), await as('otto'), await as('lin')]; await press(a, await a.open(path), 'claim')
  let page = await press(o, await o.open(path), 'erase'); assert.match(main(page), /不能恢复/); page = await press(o, page, 'confirm'); assert.ok(!main(page).includes(ASKED)); assert.equal((await w.sql('SELECT 1 FROM question_events WHERE text IS NOT NULL')).length, 0)
  assert.match((await notice(w, lin))!.message, /需要你再看一下/); page = await l.open(path); assert.match(main(page), /维护人清除了文字/)
  const own = await press(l, page, 'withdraw'); assert.equal((await w.sql('SELECT status FROM questions'))[0]!['status'], 'needs_more', 'only asked so far'); assert.match(main(own), /请核对/)
  // Whatever happens meanwhile does not keep anybody from taking it back, nor does a pause.
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`); page = await press(l, own, 'confirm'); assert.equal(page.status, 200, main(page)); assert.match(main(page), /已经撤回/); assert.match(main(await press(l, own, 'confirm')), /已经撤回/, 'a second tap'); assert.equal((await l.open(path)).status, 404); assert.equal((await a.open(path)).status, 404)
  assert.ok(ana)
})

test('what somebody wrote stays text, and an organization that is closed for now shows no question', async () => {
  const { w, lin, ana, as } = await studio(), id = await ask(lin, '<img src=x onerror=alert(1)> 字幕"><b>怎么查'), at = `/do/question/${id}`, [a, l, m] = [await as('ana'), await as('lin'), await as('mei')]
  for (const [b, p] of [[a, at], [l, at], [a, '/do'], [l, '/do']] as const) { const page = main(await b.open(p)); assert.doesNotMatch(page, /<img|<b>怎/); assert.match(page, /&#60;img|&lt;img/) }
  await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`); for (const b of [a, l]) { const p = await b.open(at); assert.equal(p.status, 503); assert.ok(!main(p).includes('怎么查')); assert.ok(!main(await b.open('/do')).includes(id)) } assert.equal((await m.open(at)).status, 200, 'owners still enter'); assert.ok(ana)
})

test('switched off: no count and no form, while reading, taking back, erasing and giving back go on', async () => {
  const { w, lin, ana, as } = await studio(), id = await ask(lin, ASKED), answered = await ask(lin, '片头要检查吗？'), path = `/do/question/${id}`, [a, l] = [await as('ana'), await as('lin')]
  await press(a, await a.open(path), 'claim'); const form = await a.open(path), add = await l.open(path); await ana.confirmed('handle_question', { question_id: answered, version: 1, action: 'answer', outcome: 'already_answered', ref: 'skill@1' })
  w.env.orgLearning = 'off'
  assert.deepEqual([await notice(w, ana), await notice(w, lin)].map((n) => [n?.questions, n?.replies]), [[undefined, undefined], [undefined, undefined]])
  let page = await a.open(path); assert.ok(main(page).includes(ASKED)); for (const step of ['claim', 'ask', 'answer', 'merge', 'split']) assert.equal(has(page, step), false, step)
  for (const [b, p, step] of [[a, form, 'ask'], [l, add, 'add']] as const) { const r = await press(b, p, step, { text: '虚构的一句' }); assert.equal(r.status, 503); assert.match(main(r), /这项功能目前关闭/) }
  assert.match(main(await a.open('/do')), new RegExp(path), 'still to be found'); assert.doesNotMatch(main(await a.open('/do')), /请你答复/)
  page = await press(a, page, 'release'); assert.equal((await w.sql('SELECT status FROM questions WHERE question_id=$1', [id]))[0]!['status'], 'waiting'); page = await press(a, await press(a, page, 'erase'), 'confirm'); assert.ok(!main(page).includes(ASKED))
  const own = await l.open(path); assert.equal(has(own, 'add'), false); assert.match(main(await press(l, await press(l, own, 'withdraw'), 'confirm')), /已经撤回/); assert.match(main(await l.open(`/do/question/${answered}`)), /已有方法/)
})

test('a keeper who is alone reads that their own question has nobody to answer it, and it goes to nobody else', async () => {
  const w = await world(); w.env.orgLearning = 'on'; const s = await startTestService(w); close.push(s.close); const mei = await w.session('mei', 'claude_code', 'studio'), id = await ask(mei, ASKED), b = s.browser('mei'); await b.signedIn(await b.open('/login'), 'mei')
  const page = main(await b.open(`/do/question/${id}`)); assert.match(page, /现在组织里还没有第二位维护人/); assert.match(page, /href="\/do\/invite\/studio"/); assert.doesNotMatch(page, /value="answer"/)
  assert.equal((await notice(w, mei))?.questions, undefined); const lin = s.browser('lin'); await lin.signedIn(await lin.open('/login'), 'lin'); assert.equal((await lin.open(`/do/question/${id}`)).status, 404)
})

test('an agent on an ordinary connection gets the address of the question, not the step', async () => {
  const { s, lin } = await studio(), id = await ask(lin, ASKED), { accessToken } = await s.authorize({ user: 'ana', clientName: 'Chat', singleOrg: 'studio' })
  const to = async (input: Obj) => (await s.http(accessToken, 'handle_question', { input })).body as Obj
  assert.equal((await to({ question_id: id, version: 1, action: 'claim' }))['details'].page, `${s.origin}/do/question/${id}`); assert.equal((await to({ question_id: '../x y', version: 1, action: 'claim' }))['details'].page, `${s.origin}/do`)
})

test('reports about what somebody maintains stand on /do and open one page, and a follow-up that is due is recorded there', async () => {
  const { w, lin, ana, as, at } = await studio(), [m, a, l, o] = [await as('mei'), await as('ana'), await as('lin'), await as('otto')]
  await w.sql(`UPDATE assets SET maintainer_id='user_ana' WHERE org_id='studio' AND asset_id='skill'`)
  const { use_id } = await lin.call('report_use', { explicit: true, ref: 'asset:skill@1', purpose: 'internal_production', task_alias: '第七集检查' }), fb = await lin.call('give_feedback', { use_id, note: '竖屏时两条字幕叠在一起，没有提示。', issue_type: 'missed_overlap' })
  const id = fb.issue_id as string, path = `/do/report/${id}`; assert.match(main(await a.open('/do')), new RegExp(`href="${path}"`)); assert.match(main(await m.open('/do')), new RegExp(`href="${path}"`), 'an owner answers for everything')
  for (const b of [l, o]) assert.ok(!main(await b.open('/do')).includes(path)); for (const b of [l, o]) assert.equal((await b.open(path)).status, 404, 'neither the reporter nor somebody who does not maintain it')
  let page = await a.open(path); assert.match(main(page), /竖屏时两条字幕叠在一起/); assert.match(main(page), /missed_overlap/); assert.match(main(page), /href="\/do\/version\/skill@1\/studio"/); assert.doesNotMatch(page.text, /\blin\b|user_lin/); assert.equal(has(page, 'follow'), false)
  const until = new Date(w.env.now().getTime() + 3_600_000).toISOString(); await ana.call('close_issue', { issue_id: id, changed: '第三步加上竖屏检查', follow_up_by: 'lin', watch_until: until })
  assert.ok(!main(await a.open('/do')).includes(path)); page = await l.open(path); assert.equal(page.status, 200, 'they agreed to look'); assert.equal(has(page, 'follow'), false, 'not before the watch ends')
  w.advance(61); const told = (await notice(w, await w.session('lin', 'claude_code', 'studio')))!; assert.deepEqual([told.follow_ups, told.message], [1, `1 个已关闭的问题等你回访。可以在这里处理：https://a2a.test${path}`])
  assert.match(main(await l.open('/do')), new RegExp(`href="${path}"`)); page = await l.open(path); assert.match(main(page), /第三步加上竖屏检查/)
  const incomplete = await press(l, page, 'follow', { note: '看了三条竖屏' }); assert.equal(incomplete.status, 422); assert.ok(main(incomplete).includes('看了三条竖屏'))
  const done = await press(l, page, 'follow', { result: 'held', note: '看了三条竖屏，都有提示。' }); assert.equal(done.status, 200, main(done)); await press(l, page, 'follow', { result: 'held', note: '看了三条竖屏，都有提示。' })
  assert.equal((await w.sql(`SELECT 1 FROM audit_log WHERE action='issue.followed_up'`)).length, 1); assert.equal((await press(l, page, 'follow', { result: 'recurred', note: '又出现了，竖屏。', once: 'page_0123456789' })).status, 409); assert.ok(!main(await l.open('/do')).includes(path))
  // Reported again before anybody looked: it is open, so there is nothing to follow up. Closed another way since the page was drawn: that is shown first.
  const again = await at('lin'), next = (await again.call('give_feedback', { use_id, note: '第二种问题：斜体字幕漏检。', issue_type: 'missed_italics' })).issue_id as string, keeper = await at('ana'), soon = () => new Date(w.env.now().getTime() + 3_600_000).toISOString(), shut = (changed: string) => keeper.call('close_issue', { issue_id: next, changed, follow_up_by: 'lin', watch_until: soon() })
  await shut('斜体也检查了'); w.advance(61); const drawn = await l.open(`/do/report/${next}`); assert.equal(has(drawn, 'follow'), true); await again.call('record_learning_event', { source: 'ci', event_id: 'italics-2', target: 'asset:skill@1', issue_type: 'missed_italics', severity: 'normal', attempt_alias: 'italics-2' })
  assert.equal(has(await l.open(`/do/report/${next}`), 'follow'), false); assert.match(main(await a.open(`/do/report/${next}`)), /关闭后又出现/); await shut('换了一种检查方法'); w.advance(61)
  const late = await press(l, drawn, 'follow', { result: 'held', note: '看了三条，都有提示。' }); assert.equal(late.status, 409); assert.match(main(late), /换了一种检查方法/); assert.equal((await w.sql(`SELECT follow_up_result FROM issues WHERE issue_id=$1`, [next]))[0]!['follow_up_result'], null)
  // Methods of several parts and how they are delivered have reports too.
  await w.sql(`INSERT INTO delivery_versions(org_id,delivery_variant_id,revision,capability_id,capability_revision,form,est_tokens,digest,created_by) VALUES ('studio','short',1,'subtitle-check',1,'compact',10,'x','user_mei')`); await w.sql(`UPDATE capabilities SET maintainer_id='user_ana' WHERE org_id='studio' AND capability_id='subtitle-check'`)
  const owner = await at('mei'); for (const target of ['capability:subtitle-check@1', 'delivery:short@1']) { const { issue_id } = await owner.call('record_learning_event', { source: 'ci', event_id: target.replace(/[@:]/g, '-'), target, issue_type: 'missed_overlap', severity: 'critical', attempt_alias: target.replace(/[@:]/g, '-') }), p = main(await m.open(`/do/report/${issue_id}`)); assert.match(p, /程度<\/dt><dd>严重/); assert.ok(p.includes(`给 ${target} 提一个修改`)); for (const b of [m, a]) assert.ok(main(await b.open('/do')).includes(issue_id), target); assert.equal((await a.open(`/do/report/${issue_id}`)).status, 200, target); assert.equal((await o.open(`/do/report/${issue_id}`)).status, 404) }
})

test('the page lists what the notice counts, in one sentence, and several things lead to the list', async () => {
  const { w, ana, mei, lin, zhou, as } = await studio(); await ask(lin, ASKED); await ask(zhou, '片头要检查吗？', { task_kind: 'opener' })
  for (const [u, who] of [['ana', ana], ['mei', mei], ['lin', lin]] as const) { const page = (await viewWaiting(w.env, `user_${u}`)).orgs.find((x) => x.place.id === 'studio')!, told = await notice(w, who) ?? {}; assert.equal(page.questions.length, told['questions'] ?? 0, u) }
  const both = (await notice(w, ana))!; assert.match(both.message, /2 个问题等你处理。可以在这里处理：https:\/\/a2a\.test\/do$/)
  assert.match(main(await (await as('ana')).open('/do')), /片头要检查吗|opener/); await control(w.url, 'stop-writes'); try { assert.match(main(await (await as('ana')).open('/do')), /烧录进画面的字幕/) } finally { await control(w.url, 'resume-writes') }
  await rejects(lin.call('handle_question', { question_id: 'question_none', version: 1, action: 'claim' }), 'FORBIDDEN')
})

test('in English every word of ours is English, and what people wrote stays', async () => {
  const { w, s, ana, lin } = await studio(), id = await ask(lin, 'Which standard covers burnt-in subtitles?'), HAN = /\p{Script=Han}/u; await ask(ana, 'A question of a maintainer'); await w.sql(`UPDATE orgs SET name=CASE id WHEN 'studio' THEN 'Small Hours Studio' ELSE 'Guild' END`); await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET title='Title '||asset_id; END $$`)
  const as = async (u: string) => { const b = s.browser(`${u} in English`); await b.open('/language/en'); await b.signedIn(await b.open('/login'), u); return b }, [a, l] = [await as('ana'), await as('lin')], en = (p: Page): Page => { assert.doesNotMatch(main(p).replace(/中文/g, ''), HAN, p.url); return p }, at = `/do/question/${id}`
  en(await a.open('/do')); en(await a.open(at)); en(await press(a, await a.open(at), 'claim'))
  for (const f of [{ outcome: 'already_answered', ref: 'skill@1', text: 'Step 3.' }, { outcome: 'condition_corrected', text: 'Vertical video too.' }, { outcome: 'conflict', text: 'Two rules differ.' }, { outcome: 'no_conclusion', text: 'Nobody tried.' }, { outcome: 'decided', text: 'Yes, this once.' }]) assert.match(main(en(await press(a, await a.open(at), 'answer', f))), /everybody|Whoever/i)
  for (const f of [{ outcome: 'other_name', ref: 'skill@1', name: 'zebra crossing' }, { outcome: 'already_answered' }, {}]) assert.ok(en(await press(a, await a.open(at), 'answer', f)).status >= 400)
  en(await press(a, await a.open(at), 'erase')); en(await press(a, await press(a, await a.open(at), 'ask', { text: 'Which format?' }), 'confirm'))
  en(await l.open(at)); en(await press(l, await l.open(at), 'add', { text: 'Vertical.' })); en(await press(l, await press(l, await l.open(at), 'withdraw'), 'confirm')); en(await l.open('/do'))
  const told = (await (async () => { await w.sql('DELETE FROM attention_told'); await ask(lin, 'Another one?'); const c = await s.authorize({ user: 'ana', clientName: 'Codex', singleOrg: 'studio' }); return s.http(c.accessToken, 'search_assets', { input: { query: 'x' } }) })()).body as Obj; assert.match(JSON.stringify(told), /Questions waiting for you: 1\. You can/); assert.doesNotMatch(told['data'].attention.message, HAN)
})

test('an answer whose method was stopped since says the same thing everywhere, and never that there is one', async () => {
  const { w, lin, ana, mei, as } = await studio(), id = await ask(lin, ASKED), path = `/do/question/${id}`, l = await as('lin')
  await ana.confirmed('handle_question', { question_id: id, version: 1, action: 'answer', outcome: 'already_answered', ref: 'skill@1', text: '第三步就是重叠检查。' }); assert.match(main(await l.open(path)), /已经有方法/)
  const offered = async () => (await (await as('ana')).open(path)).text.includes('（skill@1）</option>'); assert.equal(await offered(), true)
  await mei.confirmed('suspend_version', { ref: 'skill@1', reason: 'critical_failure' })
  assert.equal(await offered(), false, 'nobody can answer with it'); const page = main(await l.open(path)); assert.doesNotMatch(page, /已经有方法|文字已清除/); assert.match(page, /当时的答复是“[^”]+”（第 1 版），现在已经不再有效。需要的话，可以再问一次。/, 'where it stands'); assert.match(page, /<strong>当时的答复<\/strong><br>这是当时的答复，现在已经不再有效。<br><span class="said">第三步就是重叠检查。/, 'and what was answered, never without that')
  const [q] = (await (await w.session('lin', 'claude_code', 'studio')).call('my_feedback_receipts')).questions; assert.deepEqual([q.ref, q.instead, q.entries.at(-1).outcome, q.entries.at(-1).text], [null, undefined, 'already_answered', '第三步就是重叠检查。'], 'what was decided then is kept; the message says that it no longer holds')
})

test('whoever still has to check a version does not read on /do that somebody reported it', async () => {
  const { w, otto, as } = await studio(); await put(w, 'draft@1', { status: 'candidate', keeper: 'ana' }); await put(w, 'cut@1', { keeper: 'ana' })
  const report = async (target: string) => (await otto.call('record_learning_event', { source: 'ci', event_id: target.replace(/\W/g, '-'), target: `asset:${target}`, issue_type: 'missed_overlap', severity: 'critical', attempt_alias: 'x' })).issue_id as string
  const draft = await report('draft@1'), used = await report('cut@1'), list = async () => main(await (await as('ana')).open('/do')); let page = await list()
  assert.ok(page.includes('/do/version/draft@1')); assert.ok(page.includes(used)); assert.ok(!page.includes(draft))
  await w.sql(`INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,reasons) VALUES ('studio','rev-ana','asset','draft',1,'s','judgment@1','user_ana','human',true,'pass','看过了')`); page = await list(); assert.ok(page.includes(draft), 'their own check is given')
  // The rights end while the method still names them: no reports then, and none of an organization that is closed for now.
  const a = await as('ana'); await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`); const shut = await a.open(`/do/report/${used}`); assert.equal(shut.status, 503); assert.ok(!main(shut).includes('missed_overlap')); await w.sql(`UPDATE orgs SET access_paused=false WHERE id='studio'`)
  await w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id='user_ana'`); assert.ok(!main(await a.open('/do')).includes('/do/report/')); assert.equal((await a.open(`/do/report/${used}`)).status, 404)
})

test('switched off, both pages say that nothing can be added or answered now', async () => {
  const { w, lin, ana, as } = await studio(), id = await ask(lin, ASKED), path = `/do/question/${id}`; await ana.confirmed('handle_question', { question_id: id, version: 1, action: 'ask', text: '是硬字幕吗？' })
  const read = async () => [main(await (await as('lin')).open(path)), main(await (await as('ana')).open(path))].map((p) => /目前关闭/.test(p)); assert.deepEqual(await read(), [false, false]); w.env.orgLearning = 'off'; assert.deepEqual(await read(), [true, true])
})

test('answered between two looks of one page: the page says that something changed, and nothing breaks', async () => {
  const { w, lin, as } = await studio(), id = await ask(lin, ASKED), path = `/do/question/${id}`, a = await as('ana'), between = async (change: () => Promise<unknown>) => {
    const o = getOp('list_questions')!, was = o.handler; let once = true
    o.handler = async (c, i) => { if (once) { once = false; await change() } return was(c, i) }
    try { return await a.open(path) } finally { o.handler = was }
  }
  const p = await between(() => w.sql(`UPDATE questions SET status='answered', settled=true WHERE question_id=$1`, [id])); assert.deepEqual([p.status, /内容刚刚有变化/.test(p.text)], [409, true]); assert.equal((await a.open(path)).status, 200)
})

test('an answer is sent with what the chosen outcome takes, whatever else was filled in before', async () => {
  const { w, lin, as } = await studio(), a = await as('ana')
  for (const [fields, sent] of [[{ outcome: 'other_name', ref: 'skill@1', name: '重叠', text: '不会显示的说明' }, ['重叠', null]], [{ outcome: 'already_answered', ref: 'skill@1', name: '重叠', text: '看第二步' }, [null, '看第二步']], [{ outcome: 'condition_corrected', ref: 'skill@1', name: '重叠' }, [null, null]], [{ outcome: 'no_conclusion', ref: 'skill@1', name: '重叠', text: '还没有' }, [null, '还没有']]] as const) {
    const id = await ask(lin, `Which rule covers ${fields.outcome}?`), look = await press(a, await a.open(`/do/question/${id}`), 'answer', fields); assert.equal(look.status, 200, main(look))
    if (!sent[0]) assert.doesNotMatch(main(look), /重叠/); if (!sent[1]) assert.doesNotMatch(main(look), /不会显示的说明/)
    const done = await press(a, look, 'confirm'); assert.equal(done.status, 200, main(done)); const [e] = await w.sql(`SELECT * FROM question_events WHERE question_id=$1 ORDER BY id DESC LIMIT 1`, [id]); if (sent[1]) assert.match(JSON.stringify(e), new RegExp(sent[1])); else assert.doesNotMatch(JSON.stringify(e), /不会显示的说明/)
  }
  // What is missing for the chosen one is still asked for.
  const id = await ask(lin, 'Which rule covers names?'), no = await press(a, await a.open(`/do/question/${id}`), 'answer', { outcome: 'other_name', ref: 'skill@1', text: 'x' }); assert.equal(no.status, 422); assert.match(main(no), /name="name"[^>]*aria-invalid/)
})

test('a keeper is asked first whether there is a method: four forms, one in sight, and every state has one thing to do', async () => {
  const { w, lin, ana, as } = await studio(), id = await ask(lin, ASKED), path = `/do/question/${id}`, [a, l] = [await as('ana'), await as('lin')], green = (p: Page) => [...main(p).replace(/<details[^]*?<\/details>/g, '').matchAll(/<button name="step" value="(\w+)">|<a class="button" href="([^"]+)"/g)].map((m) => m[1] ?? m[2])
  let page = await a.open(path); const ways = /<div class="ways">[^]*/.exec(main(page))![0]
  assert.match(main(page), /<h1>请答复这个问题<\/h1>/); assert.match(ways, /<legend>有现成的方法吗？<\/legend>/); assert.deepEqual([...ways.matchAll(/name="way" value="(\w+)"( checked)?>/g)].map((m) => [m[1], m[2]]), [['yes', undefined], ['no', undefined], ['once', undefined], ['ask', undefined]])
  // Each answer has its own form with its own green button and its name, so that a browser without :has can do everything as well.
  assert.deepEqual([...ways.matchAll(/<div class="way-(\w+)"><h3>([^<]+)<\/h3><form/g)].map((m) => [m[1], m[2]]), [['yes', '已经有方法'], ['no', '还没有方法'], ['once', '没有方法，只决定这一件事'], ['ask', '问题还不清楚，先追问']]); assert.deepEqual(green(page), ['answer', 'answer', 'answer', 'ask'])
  for (const x of ['yes', 'no', 'once', 'ask']) assert.ok(CSS.includes(`.ways:not(:has([name=way][value=${x}]:checked)) .way-${x}`), x)
  const part = (x: string) => new RegExp(`<div class="way-${x}">([^]*?)</form>`).exec(ways)![1]!; assert.deepEqual([...part('yes').matchAll(/name="outcome" value="(\w+)"/g)].map((m) => m[1]), ['already_answered', 'other_name', 'condition_corrected']); assert.deepEqual([...part('no').matchAll(/name="outcome" value="(\w+)"/g)].map((m) => m[1]), ['no_conclusion', 'conflict']); assert.doesNotMatch(part('no'), /name="ref"/); assert.doesNotMatch(part('ask'), /outcome|name="ref"/)
  // What came back, refused or to be changed, is the one in sight.
  const shown = (p: Page) => /name="way" value="(\w+)" checked/.exec(main(p))?.[1]; page = await press(a, await a.open(path), 'answer', { outcome: 'conflict', text: '' }); assert.equal(shown(page), 'no'); assert.match(main(page), /value="conflict" required checked/); assert.equal(shown(await press(a, await press(a, await a.open(path), 'ask', { text: '哪一集？' }), 'edit')), 'ask'); assert.equal(shown(await press(a, await press(a, await a.open(path), 'answer', { outcome: 'already_answered', ref: 'skill@1' }), 'edit')), 'yes')
  // Asked back: it is the other person's turn, so the forms are folded for one and the only green button is the other's.
  page = await press(a, await press(a, await a.open(path), 'ask', { text: '哪一集？' }), 'confirm'); assert.deepEqual(green(page), []); assert.match(main(page), /不用再做别的，可以关闭这个页面。/); assert.match(main(page), /<details><summary>现在就答复…<\/summary><div class="ways">/)
  page = await l.open(path); assert.match(main(page), /<h1>请补充你的问题<\/h1>/); assert.deepEqual(green(page), ['add']); page = await press(l, await press(l, page, 'add', { text: '第七集。' }), 'confirm'); assert.deepEqual(green(page), []); assert.match(main(page), /不用再做别的/)
  page = await press(a, await press(a, await a.open(path), 'answer', { outcome: 'already_answered', ref: 'skill@1' }), 'confirm'); assert.deepEqual(green(page), []); assert.match(main(page), /不用再做别的/); assert.match(main(page), /<details><summary>改一下答复…/); assert.deepEqual(green(await l.open(path)), ['/do/version/skill@1/studio']); assert.ok(w && ana)
})
