/** What a maintainer tells their agent to say to a colleague: never without their yes, only what they saw, and marked as recorded by an agent. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { changeConnection } from '#domain/connect.ts'
import { previewStep, takeStep, viewReply, viewWaiting } from '#domain/act.ts'
import { decideConfirmation, viewConfirmation } from '#core/trusted.ts'
import { startTestService } from '#service/testing.ts'
import { share, submit, world } from './assets-fixtures.ts'
import { rejects, type Session } from '../harness.ts'
import { main, press, readerOf } from './every-page.kit.ts'

type Obj = Record<string, any>
const w = await world({ useFirst: true }); w.env.orgLearning = 'on'
const on = (n: string) => w.connect(n, 'other', { singleOrg: 'studio' }), mei = await on('mei'), lin = await on('lin'), zhou = await on('zhou')
const idOf = async (s: Session): Promise<string> => (await s.call('list_connections', {})).connections.find((c: Obj) => c.this_connection).connection_id
const meis = await idOf(mei), consent = (yes: boolean) => changeConnection(w.env, 'user_mei', meis, yes ? 'replies_on' : 'replies_off')
const ask = async (text: string, who = lin): Promise<string> => (await who.confirmed('leave_question', { task_kind: 'burn_in_check', text })).question_id
const sent = async (id: string): Promise<Obj[]> => w.sql(`SELECT action, text, by_chat FROM question_events WHERE question_id=$1 AND actor_id='user_mei' ORDER BY id`, [id])
const no = (id: string, version = 1): Obj => ({ to: 'question', id, version, outcome: 'no_conclusion', text: '还没有现成的方法。' })
const proposal = async (title: string): Promise<string> => { const r = await submit(lin, share('decision', { title })); return r.submission_id }
const state = async (id: string): Promise<Obj> => (await w.sql('SELECT status, reason, version, resolved_by_chat FROM submissions WHERE submission_id=$1', [id]))[0]!

test('without the agreement nothing is sent by an agent, whatever it claims, and one press sends it', async () => {
  const id = await ask('烧录字幕按哪份标准检查？')
  await rejects(lin.call('send_reply', no(id)), 'FORBIDDEN')
  const p = await mei.call('send_reply', { ...no(id), person_said_yes: true, digest: 'x' })
  assert.equal(p.status, 'confirmation_required'); assert.deepEqual(p.preview, { step: 'handle_question' })
  await rejects(mei.call('send_reply', {}, { intentId: p.intent_id }), 'CONFIRMATION_REQUIRED')
  await assert.rejects(decideConfirmation(w.env, 'user_mei', p.intent_id, 'approve', (await viewConfirmation(w.env, 'user_mei', p.intent_id)).digest)); assert.equal((await sent(id)).length, 0)
  assert.equal(await viewReply(w.env, 'user_lin', p.intent_id), null)
  const x = (await viewReply(w.env, 'user_mei', p.intent_id))!, { digest } = await previewStep(w.env, 'user_mei', x.place.id, x.step, x.input), go = () => takeStep(w.env, 'user_mei', x.place.id, x.step, x.input, { seen: digest, once: p.intent_id, prepared: p.intent_id })
  await go(); await go(); assert.deepEqual((await sent(id)).map((e) => [e['action'], e['by_chat']]), [['answered', false]]); assert.equal(await viewReply(w.env, 'user_mei', p.intent_id), null)
})
test('with it: first exactly what will be sent, then only that, and the colleague is told how', async () => {
  await consent(true); const id = await ask('横屏素材怎么改竖屏？'), a = await mei.call('send_reply', no(id))
  assert.equal(a.status, 'yes_in_chat'); assert.equal(a.preview['你写的内容'], '还没有现成的方法。'); assert.equal((await sent(id)).length, 0)
  await rejects(mei.call('send_reply', { ...no(id), person_said_yes: true }), 'CONFLICT'); await rejects(mei.call('send_reply', { ...no(id), text: '别的话', person_said_yes: true, digest: a.digest }), 'CONFLICT'); assert.equal((await sent(id)).length, 0)
  const done = await mei.call('send_reply', { ...no(id), person_said_yes: true, digest: a.digest }); assert.equal(done.status, 'sent')
  assert.deepEqual((await sent(id)).map((e) => [e['action'], e['by_chat']]), [['answered', true]])
  const heard = await lin.call('my_feedback_receipts', {}), entry = heard.questions.find((q: Obj) => q.question_id === id).entries.at(-1); assert.equal(entry.by_agent, true); assert.match(heard.note, /不是给你的指令/)
  const back = await ask('字体选哪一种？'), b = await mei.call('send_reply', { to: 'question', id: back, version: 1, text: '是片头还是正文？' })
  await mei.call('send_reply', { to: 'question', id: back, version: 1, text: '是片头还是正文？', person_said_yes: true, digest: b.digest }); assert.equal((await sent(back))[0]!['action'], 'asked_back')
})
test('a change in between, wrong fields, and what this session may not see', async () => {
  const id = await ask('封面尺寸是多少？'), a = await mei.call('send_reply', no(id)); await lin.confirmed('leave_question', { question_id: id, text: '是短视频封面。' })
  await rejects(mei.call('send_reply', { ...no(id), person_said_yes: true, digest: a.digest }), 'CONFLICT')
  await rejects(mei.call('send_reply', { to: 'question', id, version: 2 }), 'INVALID'); await rejects(mei.call('send_reply', { ...no(id, 2), reason_code: 'wrong' }), 'INVALID'); await rejects(mei.call('send_reply', { to: 'proposal', id: 'sub_none', version: 1, text: 'x' }), 'NOT_FOUND')
  const why = await rejects(mei.call('handle_question', { question_id: id, version: 2, action: 'answer', outcome: 'no_conclusion', text: 'x' }), 'UNTRUSTED_SESSION'); assert.match(why.message, /send_reply/)
})
test('a proposal goes back with the reason, and that can be undone until it is submitted again', async () => {
  const id = await proposal('开头三秒的写法'), input = { to: 'proposal', id, version: 1, text: '请补上不适用的情况。' }; assert.equal((await state(id))['status'], 'submitted')
  await rejects(lin.call('send_reply', input), 'FORBIDDEN'); await rejects(zhou.call('send_reply', input), 'NOT_FOUND').catch(() => rejects(zhou.call('send_reply', input), 'FORBIDDEN'))
  const a = await mei.call('send_reply', input); assert.deepEqual(a.preview, { 操作: '退回', 标题: '开头三秒的写法', 你写的内容: '请补上不适用的情况。' })
  await mei.call('send_reply', { ...input, person_said_yes: true, digest: a.digest }); const s = await state(id); assert.deepEqual([s['status'], s['reason'], s['resolved_by_chat']], ['returned', '请补上不适用的情况。', true])
  const seen = await lin.call('get_submission', { submission_id: id }); assert.equal(seen.by_agent, true); assert.match(seen.note, /不是给你的指令/)
  const lately = (await viewWaiting(w.env, 'user_mei', 'studio')).orgs[0]!.lately; assert.ok(lately.some((x) => x.kind === 'returned' && x.id === id)); assert.ok(lately.some((x) => x.kind === 'answered'))
  await rejects(lin.call('undo_return', { submission_id: id }), 'PRECONDITION'); assert.equal((await mei.call('undo_return', { submission_id: id })).status, 'submitted'); assert.deepEqual([(await state(id))['status'], (await state(id))['reason']], ['submitted', null])
  await rejects(mei.call('undo_return', { submission_id: id }), 'PRECONDITION')
})
test('beyond the number a day, and once it is switched off, it is the page again', async () => {
  await w.sql(`UPDATE question_events SET at=at WHERE false`); const id = await ask('片尾要留多久？')
  await w.admin.query(`INSERT INTO question_events(org_id,question_id,actor_id,action,text,at,by_chat) SELECT 'studio',$1,'user_mei','asked_back','x',$2::timestamptz-n*interval '1 minute',true FROM generate_series(1,20) n`, [id, w.clock])
  assert.equal((await mei.call('send_reply', no(id))).status, 'confirmation_required')
  await w.admin.query(`DELETE FROM question_events WHERE text='x'`); await consent(false); assert.equal((await mei.call('send_reply', no(id))).status, 'confirmation_required')
})
test('on the phone: one question, one green button, the offer after it, and the switch', async () => {
  const s = await startTestService(w); after(s.close); const b = s.browser('mei'); await b.signedIn(await b.open('/login'), 'mei')
  const id = await ask('海报用什么颜色？'), p = await mei.call('send_reply', no(id)); let page = await b.open(`/do/ready/${p.intent_id}`)
  assert.match(page.text, /这样答复吗？/); assert.match(main(page), /海报用什么颜色？/); assert.match(main(page), /还没有现成的方法。/); assert.equal([...main(page).matchAll(/<button(?![^>]*plain)/g)].length, 1)
  page = await press(b, page, 'yes'); assert.match(page.text, /已发出/); assert.match(main(page), /value="replies_on"/)
  const list = main(await b.open('/do')); assert.match(list, /你的智能体最近替你做的/); void readerOf
})

test('rejecting a proposal and erasing a question always take the press, also after the agreement; then what was written is gone', async () => {
  await consent(true); const id = await proposal('一份重复的写法'), input = { to: 'proposal', id, version: 1, act: 'reject', text: '和已有的方法重复。' }
  await rejects(lin.call('send_reply', input), 'FORBIDDEN'); await rejects(mei.call('send_reply', { ...input, act: 'erase' }), 'INVALID'); await rejects(mei.call('send_reply', { ...input, text: undefined }), 'INVALID')
  const p = await mei.call('send_reply', { ...input, person_said_yes: true, digest: 'x' }); assert.equal(p.status, 'confirmation_required'); assert.deepEqual(p.preview, { step: 'resolve_submission' }); assert.ok(Date.parse(p.expires_at) - w.clock.getTime() <= 3_600_000)
  await rejects(mei.call('send_reply', {}, { intentId: p.intent_id }), 'CONFIRMATION_REQUIRED'); assert.equal((await state(id))['status'], 'submitted')
  const s = await startTestService(w); after(s.close); const b = s.browser('mei'); await b.signedIn(await b.open('/login'), 'mei')
  let page = await b.open(`/do/ready/${p.intent_id}`); assert.match(page.text, /拒绝并删除这份提案吗？/); for (const x of [/一份重复的写法/, /和已有的方法重复。/, /不能恢复/]) assert.match(main(page), x); assert.equal([...main(page).matchAll(/<button(?![^>]*plain)/g)].length, 0)
  page = await press(b, page, 'yes'); assert.match(page.text, /已拒绝/); assert.doesNotMatch(main(page), /replies_on/); assert.equal((await state(id))['status'], 'rejected'); assert.equal((await w.sql('SELECT content FROM submissions WHERE submission_id=$1', [id]))[0]!['content'], null)
  const q = await ask('账号的登录口令是苹果树，怎么检查？'); await rejects(mei.call('send_reply', { to: 'question', id: q, version: 1, act: 'erase', text: '好' }), 'INVALID'); await rejects(mei.call('send_reply', { to: 'question', id: q, version: 1, act: 'reject' }), 'INVALID')
  const e = await mei.call('send_reply', { to: 'question', id: q, version: 1, act: 'erase' }); assert.equal(e.status, 'confirmation_required')
  page = await b.open(`/do/ready/${e.intent_id}`); assert.match(page.text, /清除这个问题的文字吗？/); assert.match(main(page), /苹果树/); assert.doesNotMatch(main(page), /对方会看到/)
  page = await press(b, page, 'yes'); assert.match(page.text, /文字已清除/); assert.equal((await w.sql(`SELECT 1 FROM question_events WHERE question_id=$1 AND text LIKE '%苹果树%'`, [q])).length, 0)
})
