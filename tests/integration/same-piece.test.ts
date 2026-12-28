/** A later text of the same thing ends the earlier one that was not handed in, also when the person had said yes to it (A03, N07), and everybody concerned is told. Different things never touch each other. Made-up people and content. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world, type Session } from '../harness.ts'
import { startTestService, type Page } from '#service/testing.ts'
import { previewStep } from '#domain/act.ts'
import { complete, put, share } from './assets-fixtures.ts'

type Obj = Record<string, any>
const w = await world(), s = await startTestService(w); after(() => s.close())
w.env.orgLearning = 'on'
/** Through the Companion, where a yes waits until the agent hands it in. */
const by = async (n: string) => { await w.join(n, 'studio'); return w.session(n, 'claude_code', 'studio') }
const fixed = async (n: string) => { await w.join(n, 'studio'); return w.connect(n, 'other', { singleOrg: 'studio' }) }
const skill = (title: string, more: Obj = {}) => share('skill', { title, export_allowed: false, ...more }), steps = (x: string): Obj => ({ payload: { ...complete.skill.payload, steps: x } })
const row = async (c: Obj) => (await w.sql('SELECT status, payload, preview FROM confirmations WHERE id=$1', [c['intent_id']]))[0], status = async (c: Obj): Promise<string> => (await row(c)).status
const sent = async (n: string) => (await w.sql(`SELECT count(*)::int AS n FROM submissions WHERE submitter_id=$1`, [`user_${n}`]))[0].n as number
const agreed = async (who: Session, c: Obj) => { await who.approve(c['intent_id']); return c }
const main = (p: Page): string => (/<main>([\s\S]*?)(?:<form method="post" action="\/logout">|<\/main>)/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a page`))
const words = (html: string): string => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '), path = (c: Obj) => new URL(c['confirm_url']).pathname, own = (c: Obj) => `${c['intent_id']}.${c['digest']}`
const open = async (user: string, where = '/confirm') => { const b = s.browser(user), page = await b.signedIn(await b.open(where), user); return { b, page, text: main(page) } }
const YES = /本人确认过的前一份已由这一份代替，那次确认已作废，没有提交。本人要核对并确认这一份。/, ERASED = { status: 'cancelled', payload: null, preview: null }, HOME = '工作室（演示）'

test('different things never touch each other: agreed to or waiting, under other titles, of other methods and beside a question', async () => {
  const ana = await by('ana'); for (const id of ['basea', 'baseb']) await put(w, `${id}@1`, { title: `BASE ${id}` })
  const change = (id: string, x: string) => ana.call('propose_change', { ...((({ kind: _, ...rest }) => rest)(skill(`CHANGE ${id}`, steps(x)))), baseline_ref: `${id}@1`, counterexample: { input: '竖屏双语', expected: '不报重叠', observed: '报了重叠' }, expected_change: '并排不算重叠', rollback_when: '一周内误报两次', regression_refs: [], rollback_ref: `${id}@1` })
  const one = await agreed(ana, await ana.call('prepare_share', skill('ONE'))), two = await ana.call('prepare_share', skill('TWO')), q = await agreed(ana, await ana.call('leave_question', { text: 'ONE', task_kind: 'burn_in_check' })), a = await agreed(ana, await change('basea', '先看轨道')), b = await change('baseb', '先看时间'), more = await ana.call('leave_question', { text: '竖屏怎么检查？', task_kind: 'burn_in_check' })
  for (const c of [two, a, b]) { assert.equal(c['superseded_confirmations'], 0); assert.equal(c['notice'], undefined) }
  assert.deepEqual(await Promise.all([one, two, q, a, b, more].map(status)), ['confirmed', 'pending', 'confirmed', 'confirmed', 'pending', 'pending'])
  // Another change of the same method takes the place of the first, although the person had agreed to it, and only of that one.
  const again = await change('basea', '先看轨道，再看时间'); assert.equal(again.superseded_confirmations, 1); assert.match(again.notice, YES); assert.deepEqual(await Promise.all([one, two, q, a, b, more].map(status)), ['confirmed', 'pending', 'confirmed', 'cancelled', 'pending', 'pending'])
  await rejects(ana.call('commit_share', { intent_id: a['intent_id'] }), 'CONFIRMATION_REQUIRED')
  // A change of a method and a new one under one title and kind count as the same text, first sent the wrong way: rather one yes too many than an old version that goes out. Both are told.
  const fresh = await agreed(ana, await ana.call('prepare_share', skill('CHANGE basec'))); await put(w, 'basec@1', { title: 'BASE basec' }); const instead = await change('basec', '先看画面'); assert.equal(await status(fresh), 'cancelled'); assert.match(instead.notice, YES); assert.deepEqual(instead.preview.replaces, [{ title: 'CHANGE basec', agreed: true }]); await ana.call('cancel_share', { intent_id: instead.intent_id })
  for (const c of [two, b, again]) await ana.approve(c.intent_id); for (const c of [one, two, b, again]) assert.equal((await ana.call('commit_share', { intent_id: c['intent_id'] })).status, 'submitted'); assert.equal(await sent('ana'), 4)
  assert.equal((await ana.call('leave_question', {}, { intentId: q['intent_id'] })).status, 'waiting')
})

test('the same call once more stays one: it takes the place of the one that waits, and a yes to exactly this text still counts', async () => {
  const bea = await by('bea'), first = await bea.call('prepare_share', skill('AGAIN')), second = await bea.call('prepare_share', skill('AGAIN')); assert.deepEqual([await status(first), await status(second)], ['cancelled', 'pending'])
  await bea.approve(second.intent_id); const third = await bea.call('prepare_share', skill('AGAIN'))
  assert.deepEqual([third.intent_id, third.digest, third.asset_id, third.confirm_url, third.superseded_confirmations, third.notice], [second.intent_id, second.digest, second.asset_id, second.confirm_url, 0, undefined]); assert.match(third.next, /本人已经确认过内容完全相同的这一份，不用再确认。请直接调用 commit_share/); assert.equal(third.preview.title, 'AGAIN')
  assert.equal(await status(second), 'confirmed'); assert.equal((await bea.call('commit_share', { intent_id: third.intent_id })).status, 'submitted'); assert.equal(await sent('bea'), 1)
  // Every field counts: whoever may export it, who may see it, who reviews it.
  for (const [n, more] of [{ export_allowed: true }, { audience: 'restricted', reader_ids: ['user_zhou'] }, { reviewer_id: 'user_mei' }, { applicability: { task_kinds: ['subtitle_check'], languages: ['zh', 'en'], markets: ['CN'] } }, { source_ref: 'spec 3' }].entries()) {
    const was = await agreed(bea, await bea.call('prepare_share', skill(`FIELD ${n}`))), now = await bea.call('prepare_share', skill(`FIELD ${n}`, more)); assert.notEqual(now.intent_id, was['intent_id']); assert.equal(await status(was), 'cancelled', JSON.stringify(more))
  }
  const ask = { text: '片头要留多少秒？', task_kind: 'intro_check' }, q = await agreed(bea, await bea.call('leave_question', ask)), same = await bea.call('leave_question', ask); assert.equal(same.intent_id, q['intent_id']); assert.match(same.next, /不用再确认。请带 intent_id 再调用一次/); assert.equal((await bea.call('leave_question', {}, { intentId: q['intent_id'] })).status, 'waiting')
})

test('exactly the text that was agreed to, prepared once more, ends nothing else; one that it names ends, and agent and person hear what is true', async () => {
  const lea = await by('lea'), one = await lea.call('prepare_share', skill('BOTH')), two = await lea.call('prepare_share', share('knowledge', { title: 'BOTH' })); for (const c of [one, two]) await agreed(lea, c)
  const again = await lea.call('prepare_share', skill('BOTH')); assert.deepEqual([again.intent_id, again.superseded_confirmations, again.notice, await status(one), await status(two)], [one['intent_id'], 0, undefined, 'confirmed', 'confirmed']); assert.match(again.next, /请直接调用 commit_share/)
  // Named, the other one ends. The yes to this one counts as before, so nobody is asked to check it again.
  const x = await agreed(lea, await lea.call('prepare_share', skill('X 1'))), y = await agreed(lea, await lea.call('prepare_share', skill('X 2'))), z = await lea.call('prepare_share', skill('X 3')), was = (await row(x)).payload
  const named = await lea.call('prepare_share', skill('X 1', { replaces_intent_id: y['intent_id'] })); assert.deepEqual([named.intent_id, named.digest, named.superseded_confirmations, await status(x), await row(y)], [x['intent_id'], x['digest'], 1, 'confirmed', ERASED])
  assert.match(named.notice, /指明的那一份已作废，没有提交，本人对它的确认也不再有效。请告诉本人。/); assert.doesNotMatch(named.notice, /本人要核对/); assert.deepEqual(named.preview.replaces, [{ title: 'X 2', agreed: true }]); assert.deepEqual((await row(x)).payload, was, 'what was agreed to stays as it was')
  const waits = await lea.call('prepare_share', skill('X 1', { replaces_intent_id: z.intent_id })); assert.match(waits.notice, /指明的那一份已取消，不能再确认。/); assert.equal(await status(z), 'cancelled')
  for (const where of ['/confirm', path(x)]) { const { b, text } = await open('lea', where); assert.match(words(text), /这一份代替前一份：“X 2”（你确认过）、“X 3”。 前一份没有提交，已经清除，那次确认不再有效。/, where); await b.open('/language/zh?next=/signed-in') }
  // Changed after that, the new one still tells of a yes that ended when the person had no reason to look.
  const changed = await lea.call('prepare_share', skill('X 1', steps('改过的步骤'))); assert.deepEqual(changed.preview.replaces, [{ title: 'X 2', agreed: true }, { title: 'X 1', agreed: true }]); await lea.approve(changed.intent_id)
  for (const c of [one, two, changed]) assert.equal((await lea.call('commit_share', { intent_id: c['intent_id'] })).status, 'submitted'); assert.equal(await sent('lea'), 3)
  const ask = (text: string, more: Obj = {}) => lea.call('leave_question', { text, task_kind: 'intro_check', ...more }), p = await agreed(lea, await ask('片头要留多少秒？')), q = await agreed(lea, await ask('片尾要留多少秒？')), r = await ask('片头要留多少秒？', { replaces_intent_id: q['intent_id'] })
  assert.deepEqual([r.intent_id, await status(p), await status(q)], [p['intent_id'], 'confirmed', 'cancelled']); assert.match(r.notice, /已作废/); assert.doesNotMatch(r.notice, /本人要核对/); assert.equal((await lea.call('leave_question', {}, { intentId: p['intent_id'] })).status, 'waiting')
})

test('a new title that names nothing: agent and person hear that the text agreed to before is still there and goes out as it was', async () => {
  const moe = await by('moe'), old = await agreed(moe, await moe.call('prepare_share', skill('字幕检查'))), other = await moe.call('prepare_share', skill('WAITS')); assert.deepEqual(other.agreed_not_submitted, [{ intent_id: old['intent_id'], title: '字幕检查' }])
  await w.join('moe', 'guild'); const there = await w.session('moe', 'claude_code', 'guild'); await agreed(there, await there.call('prepare_share', skill('ELSEWHERE', { license_id: 'guild-internal-demo', origin: undefined }))); await agreed(moe, await moe.call('leave_question', { text: '片头要留多少秒？', task_kind: 'intro_check' }))
  const mine = skill('Subtitle check', { audience: 'restricted', reader_ids: ['user_zhou'] }), now = await moe.call('prepare_share', mine, { idempotencyKey: 'renamed' }); assert.equal(await status(old), 'confirmed', 'nothing is guessed'); assert.equal(now.notice, undefined)
  assert.deepEqual(now.agreed_not_submitted, [{ intent_id: old['intent_id'], title: '字幕检查' }], 'of this organization and kind, and only what was agreed to'); assert.match(now.next, /本人确认过、还没有提交的其他内容列在 agreed_not_submitted。如果这一份是其中一份的修改，请用 replaces_intent_id 指明那一份，重新准备一次；不指明，那一份仍会按原样提交。/)
  // The title is erased with the text, so no copy of it stays with the answer that is kept for a retry.
  assert.deepEqual((await moe.call('prepare_share', mine, { idempotencyKey: 'renamed' })).agreed_not_submitted, [{ intent_id: old['intent_id'], title: null }]); assert.deepEqual(await w.sql(`SELECT 1 FROM idempotency WHERE actor='user_moe' AND response::text LIKE '%字幕检查%'`), [])
  const said = /你同意过、还没有提交的： “字幕检查”。 它会按你同意过的样子提交。如果这一份是它的修改，请先收回对它的同意。 去收回/, { b, page, text } = await open('moe', path(now)); assert.match(words(text), said); assert.doesNotMatch(text, /ELSEWHERE|片头/)
  await b.open('/language/en?next=/signed-in'); assert.match(words(main(await b.open(path(now)))), /You said yes to this, and it is not handed in yet: “字幕检查”\. It goes out as you agreed to it\. If this one changes it, take back your yes to it first\. Take it back/); await b.open('/language/zh?next=/signed-in')
  assert.match(words(main(await b.submit(page, { decision: 'approve' }))), said, 'after the yes as well')
  // Named after all, the old one ends, and nothing more is said of it.
  const good = await moe.call('prepare_share', { ...mine, replaces_intent_id: old['intent_id'] }); assert.equal(good.intent_id, now.intent_id); assert.equal(await status(old), 'cancelled'); assert.equal(good.agreed_not_submitted, undefined); assert.doesNotMatch(good.next, /agreed_not_submitted/); assert.doesNotMatch((await open('moe', path(now))).text, /你同意过、还没有提交/)
  const q = await moe.call('leave_question', { text: '片头留几秒？', task_kind: 'intro_check' }); assert.deepEqual(q.agreed_not_submitted.map((x: Obj) => x['title']), ['片头要留多少秒？']); assert.match(q.next, /^请本人打开 confirm_url，核对全部内容并确认。确认后带 intent_id 再调用一次。.*agreed_not_submitted/)
})

test('a corrected kind: a yes to the wrong one is void, and one that only waits stands beside the new one, with a word on how to end it', async () => {
  const cal = await by('cal'), wrong = await agreed(cal, await cal.call('prepare_share', share('knowledge', { title: 'KIND' }))), right = await cal.call('prepare_share', skill('KIND')); assert.equal(await status(wrong), 'cancelled'); assert.match(right.notice, YES)
  const other = await cal.call('prepare_share', share('knowledge', { title: 'KIND' })); assert.deepEqual([await status(right), other.superseded_confirmations, other.notice], ['pending', 0, undefined]); assert.ok(other.next.includes(`同样标题、类型不同的一份还在等本人确认（${right.intent_id}）`), other.next); assert.match(other.next, /更正类型，请用 cancel_share 取消那一份/)
  const named = await cal.call('prepare_share', share('decision', { title: 'KIND', replaces_intent_id: other.intent_id })); assert.deepEqual([await status(other), await status(right)], ['cancelled', 'pending'])
  await cal.call('cancel_share', { intent_id: right.intent_id }); await cal.approve(named.intent_id); assert.equal((await cal.call('commit_share', { intent_id: named.intent_id })).status, 'submitted')
})

test('a question: a corrected one names the earlier one, the same words for other people are the same question, and other questions stay', async () => {
  const dan = await by('dan'), ask = (text: string, more: Obj = {}) => dan.call('leave_question', { text, task_kind: 'intro_check', ...more }), rest = await agreed(dan, await ask('片尾要留多少秒？')), typo = await agreed(dan, await ask('片头要留多少少秒？'))
  const good = await ask('片头要留多少秒？', { replaces_intent_id: typo['intent_id'] }); assert.deepEqual(await row(typo), ERASED); assert.match(good.notice, YES); assert.match((await rejects(dan.call('leave_question', {}, { intentId: typo['intent_id'] }), 'CONFLICT')).message, /更新的一份代替/)
  await dan.approve(good.intent_id); const wider = await ask('片头要留多少秒？', { audience: 'owners' }); assert.equal(await status(good), 'cancelled'); assert.match(wider.notice, YES); assert.match(words((await open('dan', path(wider))).text), /这一份代替前一份：“片头要留多少秒？”/)
  assert.equal(await status(rest), 'confirmed'); await dan.approve(wider.intent_id); for (const c of [rest, wider]) assert.equal((await dan.call('leave_question', {}, { intentId: c['intent_id'] })).status, 'waiting')
  // Only looking at the page for adding something ends nothing that an agent prepared.
  const { question_id } = (await w.sql(`SELECT question_id FROM questions WHERE asker_id='user_dan' LIMIT 1`))[0], more = { text: '补充：竖屏的。', question_id }, waits = await dan.call('leave_question', more); await previewStep(w.env, 'user_dan', 'studio', 'leave_question', more); assert.equal(await status(waits), 'pending')
  // Two things to add are two things.
  const next = await dan.call('leave_question', { text: '补充：双语的。', question_id }); assert.deepEqual([await status(waits), await status(next)], ['pending', 'pending'])
})

test('the page and the list say what the new one took the place of, the old link leads on to it, and an old tick hands in nothing', async () => {
  const eli = await by('eli'), old = await agreed(eli, await eli.call('prepare_share', skill('OLD TITLE'))), first = await open('eli'); assert.match(first.text, /你已同意，等智能体提交[\s\S]*OLD TITLE/)
  const now = await eli.call('prepare_share', skill('NEW TITLE', { replaces_intent_id: old['intent_id'], audience: 'restricted', reader_ids: ['user_zhou'] })); assert.deepEqual(now.preview.replaces, [{ title: 'OLD TITLE', agreed: true }])
  const { b, page, text } = await open('eli'); assert.doesNotMatch(text, /你已同意，等智能体提交/); assert.match(text, /1 项等你确认|逐份打开/)
  const [summary, inside] = text.split('<details class="text" open>')[1]!.split('</summary>') as [string, string]; assert.match(summary, /代替你确认过的前一份/, 'seen without opening it'); const said = /这一份代替前一份：“OLD TITLE”（你确认过）。 前一份没有提交，已经清除，那次确认不再有效。/; assert.match(words(inside), said)
  const single = await b.open(path(now)); assert.match(words(main(single)), said); assert.ok(words(main(single)).search(said) < words(main(single)).indexOf('标题'), 'before the text itself')
  const gone = main(await b.open(path(old))); assert.match(words(gone), /已由更新的一份代替，没有提交/); assert.ok(gone.includes(`href="${path(now)}"`)); assert.doesNotMatch(gone, /重新准备/)
  const press = await b.open('/confirm', { method: 'POST', body: new URLSearchParams([['csrf', /name="csrf" value="([^"]+)"/.exec(page.text)![1]!], ['yes', own(old)]]) }); assert.match(words(main(press)), /更新的一份代替/); assert.equal(await sent('eli'), 0); assert.equal(await status(now), 'pending')
  await b.open('/language/en?next=/signed-in'); try { for (const where of ['/confirm', path(now), path(old)]) { const en = main(await b.open(where)).replace(/<div class="preview">[\s\S]*?<\/div>/g, '').replaceAll(HOME, ''); assert.match(en, /takes the place of|newer one/); assert.doesNotMatch(en, /\p{Script=Han}/u, where) } } finally { await b.open('/language/zh?next=/signed-in') }
  // Once the new one is handed in, the old link still does not say that it ran out of time.
  await eli.approve(now.intent_id); await eli.call('commit_share', { intent_id: now.intent_id }); assert.match(words(main(await b.open(path(old)))), /已经取消，或者已由更新的一份代替/); assert.equal(await sent('eli'), 1)
})

test('the agent hears where to go on, from whatever it does with the old one, also over several steps', async () => {
  const fay = await by('fay'), a = await fay.call('prepare_share', skill('CHAIN'), { idempotencyKey: 'k' }); await fay.approve(a.intent_id); const b = await agreed(fay, await fay.call('prepare_share', skill('CHAIN', steps('第二版的步骤')))), c = await fay.call('prepare_share', skill('CHAIN 3', { replaces_intent_id: b['intent_id'] }))
  for (const old of [a, b]) { const e = await rejects(fay.call('commit_share', { intent_id: old['intent_id'] }), 'CONFIRMATION_REQUIRED'); assert.match(e.message, /已由更新的一份代替，没有提交/); assert.equal(e.details!['confirm_url'], c.confirm_url) }
  const list = (await fay.call('list_submissions')).previews as Obj[], at = (x: Obj) => list.find((p) => p['intent_id'] === x['intent_id'])!; assert.deepEqual([a, b, c].map((x) => [at(x)['state'], at(x)['replaced_by']]), [['cancelled', c.intent_id], ['cancelled', c.intent_id], ['waiting', undefined]])
  // A retry of the network does not bring the first one back, and does not send the person to its page.
  const late = await fay.call('prepare_share', skill('CHAIN'), { idempotencyKey: 'k' }); assert.deepEqual([late.intent_id, late.preview], [a.intent_id, null]); assert.match(late.next, /已经取消，或者已由更新的一份代替/); assert.equal(await status(c), 'pending')
  // Taken back altogether: the agent is told that nothing of it was handed in, not the yes before it either.
  await fay.call('cancel_share', { intent_id: c.intent_id }); assert.equal(await sent('fay'), 0)
  const d = await agreed(fay, await fay.call('prepare_share', skill('LAST'))), e = await fay.call('prepare_share', skill('LAST', steps('另一版的步骤'))); assert.equal(await status(d), 'cancelled'); assert.match((await fay.call('cancel_share', { intent_id: e.intent_id })).notice, /它代替的、本人确认过的那一份也没有提交/)
})

test('fixed to one organization the yes sends at once: what was sent stays sent, and naming it says how to take it back', async () => {
  const gil = await fixed('gil'), a = await gil.call('prepare_share', skill('SENT')), { b, page } = await open('gil', path(a)); await b.submit(page, { decision: 'approve' }); assert.equal(await sent('gil'), 1); const id = (await w.sql(`SELECT submission_id FROM submissions WHERE submitter_id='user_gil'`))[0].submission_id
  const plain = await gil.call('prepare_share', skill('SENT', steps('改过的步骤'))); assert.equal(plain.superseded_confirmations, 0); assert.equal((await gil.call('commit_share', { intent_id: a.intent_id })).status, 'submitted')
  const named = await gil.call('prepare_share', skill('SENT', { ...steps('又改过的步骤'), replaces_intent_id: a.intent_id })); assert.equal(await status(plain), 'cancelled'); assert.ok(named.notice.includes(`已经提交，保持不变（${id}）`), named.notice); assert.match(named.notice, /withdraw_submission/); assert.equal((await w.sql(`SELECT status FROM submissions WHERE submission_id=$1`, [id]))[0].status, 'submitted')
  // The page is open while the agent prepares a changed one: pressing yes hands in nothing, and leads on.
  const old = await b.open(path(named)), now = await gil.call('prepare_share', skill('SENT', steps('第四版的步骤'))), done = main(await b.submit(old, { decision: 'approve' })); assert.match(words(done), /更新的一份代替/); assert.equal(await sent('gil'), 1); assert.equal(await status(now), 'pending')
})

test('a name that leads nowhere, or to somebody else, ends nothing and says so; so does a new one that is refused', async () => {
  const hal = await by('hal'), ivy = await by('ivy'), hers = await agreed(ivy, await ivy.call('prepare_share', skill('HERS'))), his = await agreed(hal, await hal.call('prepare_share', skill('HIS')))
  const said: string[] = []; for (const [n, id] of [hers['intent_id'], 'intent_never'].entries()) { const c = await hal.call('prepare_share', skill(`NOWHERE ${n}`, { replaces_intent_id: id })); said.push(c.notice); assert.equal(c.superseded_confirmations, 0) }
  assert.equal(said[0], said[1], 'nothing tells one from the other'); assert.match(said[0]!, /replaces_intent_id 没有指向一份还没提交的预览，所以没有代替任何内容。/); assert.equal(await status(hers), 'confirmed')
  await rejects(hal.call('prepare_share', skill('HIS', steps('待补'))), 'INVALID'); await rejects(hal.call('prepare_share', skill('HIS', { audience: 'restricted' })), 'INVALID'); assert.equal(await status(his), 'confirmed')
  const byTitle = await hal.call('prepare_share', skill('NOWHERE 1', { ...steps('改过的步骤'), replaces_intent_id: 'intent_typo' })); assert.equal(byTitle.superseded_confirmations, 1); assert.match(byTitle.notice, /已由这一份替换，不能再确认。replaces_intent_id 没有指向一份还没提交的预览。$/, 'one half does not deny the other')
  // One of another organization is not reached from here.
  await w.join('hal', 'guild'); const there = await w.session('hal', 'claude_code', 'guild'), far = await agreed(there, await there.call('prepare_share', skill('HIS', { license_id: 'guild-internal-demo', origin: undefined }))); assert.equal(await status(his), 'confirmed'); await hal.call('prepare_share', skill('HIS', { ...steps('改过的步骤'), replaces_intent_id: far['intent_id'] })); assert.deepEqual([await status(his), await status(far)], ['cancelled', 'confirmed'])
})

test('the same thing revised in another agent of the same person: the old yes is void there too, and that agent hears it', async () => {
  const jan = await by('jan'), other = await w.session('jan', 'codex', 'studio'), a = await agreed(jan, await jan.call('prepare_share', skill('MOVED'))), b = await other.call('prepare_share', skill('MOVED', { audience: 'restricted', reader_ids: ['user_zhou'] })); assert.equal(await status(a), 'cancelled'); assert.match(b.notice, YES)
  assert.match((await rejects(jan.call('commit_share', { intent_id: a['intent_id'] }), 'CONFIRMATION_REQUIRED')).message, /更新的一份代替/)
  // The very same text there changes nothing that the person said yes to, and the agent learns that one is enough.
  const c = await agreed(jan, await jan.call('prepare_share', skill('TWICE'))), d = await other.call('prepare_share', skill('TWICE')); assert.equal(await status(c), 'confirmed'); assert.notEqual(d.intent_id, c['intent_id']); assert.match(d.notice, /另一个智能体里已经确认过内容完全相同的一份/)
})

test('at the same moment: a yes never sends what has been replaced, of two new ones one is left, and no more than twenty wait', async () => {
  const kai = await fixed('kai'), { b } = await open('kai'); for (let i = 0; i < 6; i++) {
    const a = await kai.call('prepare_share', skill(`RACE ${i}`)), page = await b.open(path(a)), before = await sent('kai'), [, now] = await Promise.all([b.submit(page, { decision: 'approve' }), kai.call('prepare_share', skill(`RACE ${i}`, steps('改过的步骤')))]), n = await sent('kai') - before
    assert.equal(await status(a), n ? 'consumed' : 'cancelled'); assert.equal(now.superseded_confirmations, n ? 0 : 1); await kai.call('cancel_share', { intent_id: now.intent_id })
  }
  const two = await Promise.all([1, 2, 3, 4].map((x) => kai.call('prepare_share', skill('AT ONCE', steps(`第 ${x} 版的步骤`))))), left = (await Promise.all(two.map(status))).filter((x) => x === 'pending'); assert.equal(left.length, 1)
  const many = await Promise.allSettled(Array.from({ length: 26 }, (_, i) => kai.call('prepare_share', skill(`MANY ${i}`)))); assert.equal(many.filter((x) => x.status === 'fulfilled').length, 19)
})
