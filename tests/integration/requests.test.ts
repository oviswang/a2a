/** A request to one colleague: what only this one person can promise or has. Nothing leaves without a yes, only the two of them ever read it, and whoever asked hears how it ended. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { changeAskColleagues, changeConnection, leaveHere, viewLeaving } from '#domain/connect.ts'
import { previewStep, takeStep, viewReply, viewRequest, viewWaiting } from '#domain/act.ts'
import { rejects, type Session } from '../harness.ts'
import { office, price, type Obj } from './office.kit.ts'

const { w, on, amy, mei, lin, yang, someone } = await office()
const DAY = 24 * 60, connOf = (s: Session): string => s.principal.connectionId
const agrees = (s: Session, change: 'asks_on' | 'asks_off' | 'replies_on' | 'replies_off' = 'asks_on') => changeConnection(w.env, s.user, connOf(s), change)
const row = async (id: string): Promise<Obj> => (await w.sql('SELECT * FROM requests WHERE request_id=$1', [id]))[0]!
const chain = async (id: string): Promise<string[]> => (await w.sql('SELECT action, actor_id FROM request_events WHERE request_id=$1 ORDER BY id', [id])).map((e) => `${e.action} ${e.actor_id.slice(5)}`)
const count = async (): Promise<number> => (await w.sql('SELECT count(*)::int AS n FROM requests'))[0].n
/** One press on the page. */
const asks = async (s: Session, input: Obj): Promise<string> => { const p = await s.call('ask_colleague', input); assert.equal(p.status, 'confirmation_required', JSON.stringify(p)); await s.approve(p.intent_id); return (await s.call('ask_colleague', {}, { intentId: p.intent_id })).request_id }
/** The receiver says what to answer, sees it in the conversation and says yes. */
const answers = async (s: Session, id: string, input: Obj): Promise<Obj> => { const i = { to: 'request', id, version: (await row(id))['version'], ...input }, p = await s.call('send_reply', i); assert.equal(p.status, 'yes_in_chat', JSON.stringify(p)); return s.call('send_reply', { ...i, digest: p.digest, person_said_yes: true }) }
const agreeing = async (s: Session): Promise<Session> => { await agrees(s); return s }
const waits = async (s: Session, kind: string): Promise<Obj[]> => (await s.call('list_waiting', { limit: 50 })).items.filter((x: Obj) => x['kind'] === kind)
const mine = async (s: Session, id: string): Promise<Obj | undefined> => ((await s.call('my_feedback_receipts')).requests ?? []).find((x: Obj) => x['request_id'] === id)

test('until an owner switches it on nothing is stored or sent: there is only a draft to pass on', async () => {
  const r = await lin.call('ask_colleague', { to: 'yang', text: '周五之前能把片头素材给我吗？' })
  assert.equal(r.status, 'not_sent'); assert.deepEqual(r.draft, { to: 'yang', text: '周五之前能把片头素材给我吗？' }); assert.equal(await count(), 0)
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM confirmations WHERE action='ask_colleague'`))[0].n, 0)
  await rejects(changeAskColleagues(w.env, lin.user, 'studio', true), 'FORBIDDEN'); await rejects(changeAskColleagues(w.env, amy.user, 'studio', true), 'FORBIDDEN')
  await changeAskColleagues(w.env, mei.user, 'studio', true)
  await agrees(yang); await agrees(amy)
})

test('one press sends exactly what was shown to one person, who hears it as theirs to decide', async () => {
  const text = '样片 B 的旁白，你周五能录好吗？', by = '2026-12-26', p = await lin.call('ask_colleague', { to: 'yang', text, answer_by: by })
  assert.equal(p.status, 'confirmation_required'); assert.equal(p.preview['发给'], 'yang'); assert.equal(p.preview['请对方决定的事（原文）'], text); assert.match(p.preview['谁能看到'], /只有/); assert.match(p.preview['说明'], /你的名字/); assert.match(p.preview['最晚答复'], /12-26|12月26/)
  assert.equal(await count(), 0); await rejects(lin.call('ask_colleague', {}, { intentId: p.intent_id }), 'CONFIRMATION_REQUIRED')
  await lin.approve(p.intent_id); const done = await lin.call('ask_colleague', {}, { intentId: p.intent_id }), id = done.request_id
  assert.equal(done.status, 'sent'); assert.equal((await row(id))['by_chat'], false)
  const [it] = await waits(yang, 'request'); assert.deepEqual([it!['ref'], it!['group'], it!['duty'], it!['title']], [id, 'decide', 'yours', text]); assert.match(it!['why'], /^lin /); assert.equal(new Date(it!['by']).toISOString(), new Date('2026-12-26T15:59:00.000Z').toISOString()); assert.match(it!['url'], new RegExp(`/do/request/${id}$`))
  // Nobody else: neither the maintainer nor the owner, and no export or search.
  for (const s of [amy, mei, await someone()]) { assert.deepEqual(await waits(s, 'request'), []); await rejects(s.call('send_reply', { to: 'request', id }), 'NOT_FOUND'); await assert.rejects(viewRequest(w.env, s.user, id), { code: 'NOT_FOUND' }) }
  assert.equal(JSON.stringify(await amy.call('list_questions', {})).includes('旁白'), false); assert.equal(JSON.stringify(await amy.call('search_assets', { query: '样片 B 的旁白' })).includes('周五'), false)
  // Reading it is a step of its own and is kept.
  assert.deepEqual(await chain(id), ['asked lin'])
  const read = await yang.call('send_reply', { to: 'request', id }); assert.equal(read.status, 'to_answer'); assert.deepEqual([read.request.from, read.request.text, read.request.version], ['lin', text, 1]); assert.match(read.next, /本人/)
  await yang.call('send_reply', { to: 'request', id }); assert.deepEqual(await chain(id), ['asked lin', 'read yang'])
  assert.deepEqual((await waits(lin, 'own_request')).map((x) => [x['ref'], x['group']]), [[id, 'waiting']])
  // Never without their own yes, and only what they saw.
  const i = { to: 'request', id, version: 1, outcome: 'agreed', text: '可以，周五下午给你。' }, q = await yang.call('send_reply', i); assert.equal(q.status, 'yes_in_chat'); assert.equal((await row(id))['status'], 'waiting')
  await rejects(yang.call('send_reply', { ...i, person_said_yes: true }), 'CONFLICT'); await rejects(yang.call('send_reply', { ...i, text: '不行', person_said_yes: true, digest: q.digest }), 'CONFLICT'); assert.equal((await row(id))['status'], 'waiting')
  await yang.call('send_reply', { ...i, person_said_yes: true, digest: q.digest }); assert.deepEqual([(await row(id))['status'], (await row(id))['by_chat']], ['agreed', true]); assert.deepEqual(await waits(yang, 'request'), [])
  // The asker hears it until they looked, and it is said to be for this alone.
  const [heard] = await waits(lin, 'own_request'); assert.equal(heard!['group'], 'act'); assert.match(heard!['why'], /yang 同意/)
  const m = (await mine(lin, id))!; assert.deepEqual([m['status'], m['answer'], m['with'], m['by_agent']], ['agreed', '可以，周五下午给你。', 'yang', true]); assert.match(m['message'], /只对这件事/)
  assert.deepEqual(await waits(lin, 'own_request'), []); assert.deepEqual(await chain(id), ['asked lin', 'read yang', 'answered yang', 'heard lin'])
})

test('a yes in the conversation is enough only where they agreed to that for asking, and only for the text they saw', async () => {
  const input = { to: 'yang', text: '片尾名单里要写你的名字吗？' }
  await agrees(lin, 'replies_on'); assert.equal((await lin.call('ask_colleague', input)).status, 'confirmation_required', 'agreeing to answers in the chat said nothing of this')
  await agrees(lin); const p = await lin.call('ask_colleague', input), before = await count(); assert.equal(p.status, 'yes_in_chat')
  await rejects(lin.call('ask_colleague', { ...input, person_said_yes: true }), 'CONFLICT'); await rejects(lin.call('ask_colleague', { ...input, text: '别的事', person_said_yes: true, digest: p.digest }), 'CONFLICT'); assert.equal(await count(), before)
  const done = await lin.call('ask_colleague', { ...input, person_said_yes: true, digest: p.digest }); assert.equal(done.status, 'sent'); assert.equal(await count(), before + 1)
  // The same matter of the same person is not sent twice: it is pointed at.
  const again = await rejects(lin.call('ask_colleague', { to: 'user_yang', text: ' 片尾名单里要写你的名字吗？ ' }), 'CONFLICT'); assert.equal((again.details as Obj)['request_id'], done.request_id)
  await agrees(lin, 'asks_off'); assert.equal((await lin.call('ask_colleague', { to: 'amy', text: '能借我一下提词器吗？' })).status, 'confirmation_required')
})

test('the sheet that somebody agrees to before a leave or a removal names the requests, and says that answers stay', async () => {
  const kim = await someone(), max = await someone(), id = await asks(max, { to: kim.user, text: '这张图你同意用吗？' }), preview = async () => (await viewLeaving(w.env, kim.user, 'studio'))!.preview as Obj
  assert.doesNotMatch(JSON.stringify(await preview()), /请同事决定|答复/); await answers(await agreeing(kim), id, { outcome: 'agreed' }); assert.deepEqual((await preview())['注意'], ['你对同事请你决定的事的答复，会留给对方。'])
  const owner = await w.session('mei', 'codex', 'studio'), sheet = async (s: Session) => (await owner.call('remove_member', { user_id: s.user })).preview, a = await sheet(kim), b = await sheet(max); assert.match(a['注意'], /请同事决定的事（如有）/); assert.equal(a['注意'], b['注意'], 'whether there are any is not told')
})

test('nobody by that name, oneself, somebody who left or belongs elsewhere: the same refusal, which names nobody', async () => {
  await w.join('gone', 'studio'); await w.sql(`UPDATE memberships SET status='left', ended_at=now() WHERE user_id='user_gone'`); await w.join('elsewhere', 'guild')
  const said = new Set<string>()
  for (const to of ['nobody', 'gone', 'user_gone', 'elsewhere', 'user_elsewhere', '%']) { const e = await rejects(lin.call('ask_colleague', { to, text: '能帮我看一下这个吗？' }), 'NOT_FOUND'); said.add(e.message + JSON.stringify(e.details ?? null)) }
  assert.equal(said.size, 1); assert.doesNotMatch([...said][0]!, /yang|amy|mei/)
  await w.sql(`UPDATE memberships SET alias='Yang' WHERE org_id='studio' AND user_id='user_amy'`)
  try { const e = await rejects(lin.call('ask_colleague', { to: 'yang', text: '能帮我看一下这个吗？' }), 'NOT_FOUND'); assert.ok(said.has(e.message + JSON.stringify(e.details ?? null)), 'two of one name are not guessed between') } finally { await w.sql(`UPDATE memberships SET alias='amy' WHERE org_id='studio' AND user_id='user_amy'`) }
  await rejects(lin.call('ask_colleague', { to: 'lin', text: '能帮我看一下这个吗？' }), 'INVALID')
  for (const text of ['密码是 hunter2-abcdef，帮我登录 sk-live-51H8abcdefghijklmnop', '待定']) await lin.call('ask_colleague', { to: 'yang', text }).then(() => assert.fail('taken'), () => {})
  for (const answer_by of ['2026-12-01', '2028-12-01', '2026-02-31']) await rejects(lin.call('ask_colleague', { to: 'yang', text: '能帮我看一下这个吗？', answer_by }), 'INVALID')
})

test('declined, answered in words, or named somebody else: nothing is passed on, and each comes back', async () => {
  const kim = await someone(), a = await asks(kim, { to: 'yang', text: '能把镜头三重拍一次吗？' }), b = await asks(kim, { to: 'yang', text: '外景地的钥匙在哪里？' }), c = await asks(kim, { to: 'yang', text: '客户的付款日期能改吗？' })
  await answers(yang, a, { outcome: 'declined', text: '这周没有时间。' }); await rejects(yang.call('send_reply', { to: 'request', id: b, version: 1, outcome: 'answered' }), 'INVALID'); await answers(yang, b, { outcome: 'answered', text: '在前台第二个抽屉。' })
  await rejects(yang.call('send_reply', { to: 'request', id: c, version: 1, outcome: 'other_person' }), 'INVALID'); await rejects(yang.call('send_reply', { to: 'request', id: c, version: 1, outcome: 'other_person', name: 'nobody' }), 'NOT_FOUND'); await answers(yang, c, { outcome: 'other_person', name: 'amy' })
  assert.deepEqual(await waits(amy, 'request'), []); assert.deepEqual(await Promise.all([a, b, c].map(async (id) => (await mine(kim, id))!['status'])), ['declined', 'answered', 'other_person'])
  const m = (await mine(kim, c))!; assert.equal(m['name'], 'amy'); assert.match(m['message'], /没有转/)
})

test('no answer by the date is told once, the receiver may still answer, and the last day is given to the recurring look', async () => {
  const kim = await someone(), id = await asks(kim, { to: 'yang', text: '周日的场地你能去看一下吗？', answer_by: '2026-12-27' }), look = async (s: Session): Promise<Obj[]> => (await s.call('list_waiting', { scheduled: true })).items.filter((x: Obj) => x['ref'] === id)
  assert.equal((await look(yang)).length, 1); w.advance(DAY / 2 + 60); assert.equal((await look(yang)).length, 0)
  w.advance(2 * DAY); assert.deepEqual((await look(yang)).map((x) => x['still_open']), [true], 'told again on its last day')
  assert.equal((await waits(kim, 'own_request'))[0]!['group'], 'waiting'); w.advance(DAY)
  const [late] = await waits(kim, 'own_request'); assert.equal(late!['group'], 'act'); assert.match(late!['why'], /没有答复/)
  assert.equal((await mine(kim, id))!['status'], 'overdue'); assert.deepEqual((await waits(kim, 'own_request')).map((x) => x['group']), ['waiting'])
  await answers(yang, id, { outcome: 'agreed' }); assert.equal((await waits(kim, 'own_request'))[0]!['group'], 'act'); assert.equal((await mine(kim, id))!['status'], 'agreed')
})

test('a change of mind: a new version, and only the one who asked hears it again', async () => {
  const kim = await someone(), id = await asks(kim, { to: 'yang', text: '元旦你能值班吗？' }); await answers(yang, id, { outcome: 'agreed' }); await mine(kim, id)
  // Whoever answered finds it where they look up their own.
  const own = (await mine(yang, id))!; assert.deepEqual([own['you'], own['with'], own['status'], own['version']], ['were_asked', kim.user.slice(5), 'agreed', 2])
  await answers(yang, id, { outcome: 'declined', text: '家里有事，去不了了。' })
  const [x] = await waits(kim, 'own_request'); assert.equal(x!['group'], 'act'); assert.match(x!['why'], /改了答复/); assert.deepEqual([(await mine(kim, id))!['status'], (await mine(kim, id))!['answer']], ['declined', '家里有事，去不了了。'])
  assert.deepEqual(await waits(lin, 'own_request').then((l) => l.filter((y) => y['ref'] === id)), []); assert.deepEqual(await chain(id), [`asked ${kim.user.slice(5)}`, 'read yang', 'answered yang', `heard ${kim.user.slice(5)}`, 'changed yang', `heard ${kim.user.slice(5)}`])
  // An older version says nothing any more.
  await rejects(yang.call('send_reply', { to: 'request', id, version: 2, outcome: 'agreed' }), 'CONFLICT')
})

test('taken back at any time, also while writes are paused: every word is gone at both, and so is what was being answered', async () => {
  const kim = await someone(), zoe = await someone(), id = await asks(kim, { to: zoe.user, text: '我的秘密计划要不要告诉他？', task_kind: 'secret_plan' }), open = await zoe.call('send_reply', { to: 'request', id, version: 1, outcome: 'agreed', text: '可以告诉他。' }); assert.equal(open.status, 'confirmation_required')
  await rejects(zoe.call('withdraw_question', { question_id: id }), 'NOT_FOUND')
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`); try { assert.deepEqual(await kim.call('withdraw_question', { question_id: id }), { question_id: id, status: 'withdrawn' }) } finally { await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`) }
  assert.deepEqual(await waits(zoe, 'request'), []); assert.equal(await mine(kim, id), undefined); const r = await row(id); assert.deepEqual([r['status'], r['text'], r['answer'], r['task_kind']], ['withdrawn', null, null, null])
  assert.equal(await viewReply(w.env, zoe.user, open.intent_id), null); for (const t of ['requests', 'request_events', 'confirmations', 'audit_log', 'idempotency']) assert.equal((await w.sql(`SELECT count(*)::int AS n FROM ${t} x WHERE x::text LIKE '%秘密计划%' OR x::text LIKE '%可以告诉他%'`))[0].n, 0, t)
})

test('how many: three open to one person, five in all, ten a day', async () => {
  const kim = await someone(), to = [await someone(), await someone(), await someone()].map((s) => s.user)
  for (const n of [1, 2, 3]) await asks(kim, { to: to[0], text: `第 ${n} 件事，你能答应吗？` })
  await rejects(kim.call('ask_colleague', { to: to[0], text: '第 4 件事，你能答应吗？' }), 'QUOTA'); await asks(kim, { to: to[1], text: '第 5 件事，你能答应吗？' }); await asks(kim, { to: to[2], text: '第 6 件事，你能答应吗？' })
  await rejects(kim.call('ask_colleague', { to: to[2], text: '第 7 件事，你能答应吗？' }), 'QUOTA')
  await w.sql(`UPDATE requests SET status='withdrawn', text=NULL, task_kind=NULL WHERE asker_id=$1`, [kim.user])
  for (const n of [1, 2, 3, 4, 5]) { const id = await asks(kim, { to: to[n % 3], text: `又一件事 ${n}，可以吗？` }); await kim.call('withdraw_question', { question_id: id }) }
  await rejects(kim.call('ask_colleague', { to: to[0], text: '最后一件事，可以吗？' }), 'QUOTA')
})

test('whoever leaves, or leaves and comes back, has nothing to do with it any more', async () => {
  const kim = await someone(), zoe = await someone(), max = await someone(), open = await asks(kim, { to: zoe.user, text: '这份海报你能负责吗？' }), other = await asks(max, { to: kim.user, text: '你的旧稿还在吗？' }), leave = async (s: Session): Promise<Obj> => { const v = (await viewLeaving(w.env, s.user, 'studio'))!; await leaveHere(w.env, s.user, 'studio', v.digest); return v }
  await leave(zoe); const [x] = await waits(kim, 'own_request'); assert.equal(x!['group'], 'act'); assert.match(x!['why'], /不在组织/); assert.equal((await mine(kim, open))!['status'], 'gone'); assert.deepEqual(await waits(kim, 'own_request'), [])
  await w.sql(`UPDATE memberships SET status='active', ended_at=NULL, joined_at=now(), epoch=epoch+1 WHERE user_id=$1`, [zoe.user]); const back = await on(zoe.user.slice(5)); assert.deepEqual(await waits(back, 'request'), []); await rejects(back.call('send_reply', { to: 'request', id: open }), 'NOT_FOUND'); assert.equal((await mine(kim, open))!['status'], 'gone')
  // One's own go with the one who leaves, who is told so before.
  { const v = await leave(kim); assert.deepEqual([v['questions'], v['requests'], v['preview']['一起撤回的提问数'], v['preview']['你离开时一起撤回的、请同事决定的事数']], [[], ['这份海报你能负责吗？'], undefined, 1], 'under its own name, not as a question') } assert.deepEqual([(await row(open))['status'], (await row(open))['text']], ['withdrawn', null]); assert.equal((await mine(max, other))!['status'], 'gone')
})

test('the write stop, the pause, and ORG_LEARNING hold for it, and one switch ends new ones while the open ones can still be answered', async () => {
  const kim = await someone(), id = await asks(kim, { to: 'yang', text: '音乐的授权你办好了吗？' }), input = { to: 'yang', text: '还有一件事，你能答应吗？' }
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`); try { await rejects(kim.call('ask_colleague', input), 'UNAVAILABLE'); await rejects(yang.call('send_reply', { to: 'request', id, version: 1, outcome: 'agreed' }), 'UNAVAILABLE') } finally { await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`) }
  w.env.orgLearning = 'off'; try { await rejects(kim.call('ask_colleague', input), 'UNAVAILABLE'); await rejects(yang.call('send_reply', { to: 'request', id, version: 1, outcome: 'agreed' }), 'UNAVAILABLE'); assert.deepEqual(await waits(yang, 'request'), []) } finally { w.env.orgLearning = 'on' }
  const pending = await kim.call('ask_colleague', input); await changeAskColleagues(w.env, mei.user, 'studio', false)
  try { await kim.approve(pending.intent_id); await rejects(kim.call('ask_colleague', {}, { intentId: pending.intent_id }), 'PRECONDITION'); await answers(yang, id, { outcome: 'answered', text: '办好了。' }) } finally { await changeAskColleagues(w.env, mei.user, 'studio', true) }
})

test('what is approved already comes before the question, and so does what they asked the same person before', async () => {
  const kim = await someone(), kind = 'studio_rent_question', p = await amy.call('prepare_share', price(kind, '场地费每天 800 元。')); await amy.approve(p.intent_id); await amy.call('commit_share', { intent_id: p.intent_id })
  const r = await kim.call('ask_colleague', { to: 'yang', text: '场地费一天多少？', task_kind: kind }); assert.equal(r.before_sending.method.title, `${kind} 的费用`); assert.match(r.before_sending.how, /one sentence/)
  const id = await asks(kim, { to: 'yang', text: '你能陪我去看场地吗？' }), next = await kim.call('ask_colleague', { to: 'yang', text: '明天看场地，你来吗？' }); assert.deepEqual(next.before_sending.asked_before.map((x: Obj) => x['request_id']), [id])
})

test('one press on the page answers it, and the page of the waiting things names both sides', async () => {
  const kim = await someone(), zoe = await someone(), id = await asks(kim, { to: zoe.user, text: '你能当这场的场记吗？' }), i = { request_id: id, version: 1, outcome: 'agreed' }
  assert.deepEqual((await viewWaiting(w.env, zoe.user, 'studio')).orgs[0]!.requests.map((x) => x.id), [id]); assert.deepEqual((await viewWaiting(w.env, kim.user, 'studio')).orgs[0]!.sent.map((x) => x.id), [id])
  const v = await viewRequest(w.env, zoe.user, id); assert.equal(v.you, 'were_asked'); const { digest } = await previewStep(w.env, zoe.user, 'studio', 'answer_request', i)
  await takeStep(w.env, zoe.user, 'studio', 'answer_request', i, { seen: digest, once: `page-${id}` }); assert.equal((await row(id))['by_chat'], false)
  const u = await viewRequest(w.env, kim.user, id); assert.deepEqual([u.you, u.request.status], ['asked', 'agreed']); assert.deepEqual(await waits(kim, 'own_request'), [])
  // What an agent dictated is pressed on a page of its own.
  const p = await zoe.call('send_reply', { to: 'request', id, version: 2, outcome: 'declined' }); assert.equal(p.status, 'confirmation_required'); assert.equal((await viewReply(w.env, zoe.user, p.intent_id))!.step, 'answer_request')
  await rejects(zoe.call('answer_request', { ...i, version: 2 }), 'UNTRUSTED_SESSION')
})

test('it is mentioned once in passing, to each of the two, as a count and without a word of it', async () => {
  const kim = await someone(), zoe = await someone(), id = await asks(kim, { to: zoe.user, text: '灯光师的电话你有吗？' }), passing = async (s: Session): Promise<Obj> => (await s.call('suggest_assets', { task_kind: 'studio_nothing_here' })).attention
  await w.sql('DELETE FROM attention_told WHERE user_id=ANY($1)', [[kim.user, zoe.user]])
  const a = await zoe.call('suggest_assets', { task_kind: 'studio_nothing_here', explicit: true }); assert.equal(a.attention.requests, 1); assert.deepEqual(a.attention.refs, [id]); assert.match(a.attention.message, new RegExp(`/do/request/${id}$`)); assert.doesNotMatch(JSON.stringify(a), /灯光师/)
  assert.equal(await passing(zoe), undefined); await answers(await agreeing(zoe), id, { outcome: 'declined' })
  const b = await kim.call('suggest_assets', { task_kind: 'studio_nothing_here', explicit: true }); assert.equal(b.attention.request_replies, 1); assert.deepEqual(b.attention.refs, [id])
})

/** A price that its keeper puts in force. */
const inForce = async (kind: string, more: Obj = {}): Promise<string> => { const p = await amy.call('prepare_share', price(kind, '场地费每天 800 元。', more)); await amy.approve(p.intent_id); return (await amy.call('commit_share', { intent_id: p.intent_id })).ref }

test('a method that came into force between the preview and the yes stops the request once and is named, by chat and by press', async () => {
  const kim = await someone(), kind = 'came_meanwhile', input = { to: 'yang', text: '场地费一天是多少？', task_kind: kind }, pressed = await kim.call('ask_colleague', input); await agrees(kim)
  const seen = await kim.call('ask_colleague', input), before = await count(); assert.equal(seen.status, 'yes_in_chat'); assert.equal(seen.before_sending, undefined); const ref = await inForce(kind)
  const e = await rejects(kim.call('ask_colleague', { ...input, digest: seen.digest, person_said_yes: true }), 'CONFLICT'); assert.deepEqual((e.details as Obj)['method'], { ref, title: `${kind} 的费用` }); assert.match(e.message, new RegExp(`${kind} 的费用`))
  // Nor does anything go out after a press.
  await kim.approve(pressed.intent_id)
  const f = await rejects(kim.call('ask_colleague', {}, { intentId: pressed.intent_id }), 'CONFLICT'); assert.deepEqual((f.details as Obj)['method'], { ref, title: `${kind} 的费用` }); assert.equal(await count(), before)
  // Told of it, the person may still ask, in both ways.
  const again = await kim.call('ask_colleague', input); assert.equal(again.before_sending.method.ref, ref); const done = await kim.call('ask_colleague', { ...input, digest: again.digest, person_said_yes: true }); assert.equal(done.status, 'sent')
  await kim.call('withdraw_question', { question_id: done.request_id }); await agrees(kim, 'asks_off'); assert.ok(await asks(kim, input))
})

test('a method for one language only: the agent hears that telling the language may lead to it', async () => {
  const kim = await someone(), kind = 'only_ja_price', input = { to: 'yang', text: '这个多少钱？', task_kind: kind }; await inForce(kind, { applicability: { task_kinds: [kind], markets: ['*'], languages: ['ja'] } })
  const p = await kim.call('ask_colleague', input); assert.deepEqual(p.before_sending.tell_first, ['language']); assert.equal(p.before_sending.method, undefined); assert.match(p.before_sending.how, /language/)
  assert.equal((await kim.call('ask_colleague', { ...input, language: 'ja' })).before_sending.method.title, `${kind} 的费用`); assert.equal((await kim.call('ask_colleague', { ...input, language: 'fr' })).before_sending, undefined)
  // A name or the code of a country finds nothing, and nobody would hear that a method settles it. So it is refused as for a question, switched on or not.
  const wrong = async () => { for (const [language, right] of [['Japanese', /语言代码/], ['日语', /语言代码/], ['jp', /“ja”/], ['nonsense words', /语言代码/]] as const) assert.match((await rejects(kim.call('ask_colleague', { ...input, language }), 'INVALID')).message, right) }
  await wrong(); await w.sql('UPDATE orgs SET ask_colleagues=false'); try { await wrong() } finally { await w.sql('UPDATE orgs SET ask_colleagues=true') }
})

test('agreeing to answer questions in the chat, which said nothing of requests, does not answer a request without a press', async () => {
  const kim = await someone(), zoe = await someone(), id = await asks(kim, { to: zoe.user, text: '你能接下这个项目吗？' }), i = { to: 'request', id, version: 1, outcome: 'agreed' }
  await agrees(zoe, 'replies_on'); assert.equal((await zoe.call('send_reply', i)).status, 'confirmation_required'); assert.equal((await zoe.call('send_reply', { ...i, person_said_yes: true, digest: 'x' })).status, 'confirmation_required'); assert.equal((await row(id))['status'], 'waiting')
  await agrees(zoe, 'replies_off'); await agrees(zoe); await answers(zoe, id, { outcome: 'agreed' }); assert.equal((await row(id))['status'], 'agreed')
})

test('with more than fifty requests an old one that has news is shown, and none counts as heard that was not', async () => {
  const kim = await someone(), old = await asks(kim, { to: 'yang', text: '最早的一件事，你能答应吗？' })
  await w.sql(`INSERT INTO requests(org_id,request_id,asker_id,asker_since,to_id,to_since,text,created_at,status,answered_at,version,asker_heard) SELECT org_id,'request_many'||n,asker_id,asker_since,to_id,to_since,'另一件事 '||n,created_at+n*interval '1 minute','agreed',created_at,2,8 FROM requests, generate_series(1,55) n WHERE request_id=$1`, [old])
  await answers(yang, old, { outcome: 'declined' }); const first = (await kim.call('my_feedback_receipts')).requests as Obj[]
  assert.equal(first.length, 50); assert.equal(first[0]!['request_id'], old); assert.equal(first[0]!['status'], 'declined')
  // All have news: what did not fit is still news.
  await w.sql('UPDATE requests SET asker_heard=0 WHERE asker_id=$1', [kim.user]); await kim.call('my_feedback_receipts'); assert.equal((await w.sql('SELECT count(*)::int AS n FROM requests WHERE asker_id=$1 AND asker_heard=0', [kim.user]))[0].n, 6)
  assert.equal((await waits(kim, 'own_request')).filter((x) => x['group'] === 'act').length, 6)
})

test('a yes in the chat is used up: after it was taken back, or after two days, the same yes sends nothing', async () => {
  const kim = await someone(), input = { to: 'yang', text: '你能替我开这个会吗？' }; await agrees(kim)
  const p = await kim.call('ask_colleague', input), yes = { ...input, digest: p.digest, person_said_yes: true }, id = (await kim.call('ask_colleague', yes)).request_id; await kim.call('withdraw_question', { question_id: id }); const before = await count()
  await rejects(kim.call('ask_colleague', yes), 'CONFLICT'); assert.equal(await count(), before)
  const q = await kim.call('ask_colleague', input); w.advance(12 * 60); const other = { ...input, text: '另一个会你能去吗？' }, r = await kim.call('ask_colleague', other)
  assert.equal((await kim.call('ask_colleague', { ...input, digest: q.digest, person_said_yes: true })).status, 'sent', 'a night later it still holds')
  w.advance(2 * DAY); await rejects(kim.call('ask_colleague', { ...other, digest: r.digest, person_said_yes: true }), 'CONFLICT')
})

test('two previews of the same matter, sent at the same moment, reach the colleague once', async () => {
  for (const n of [1, 2, 3]) {
    const kim = await someone(), zoe = await someone(), input = { to: zoe.user, text: `同一件事 ${n}，你能答应吗？` }, two = [await kim.call('ask_colleague', input), await kim.call('ask_colleague', input)]; for (const p of two) await kim.approve(p.intent_id)
    const done = await Promise.allSettled(two.map((p) => kim.call('ask_colleague', {}, { intentId: p.intent_id }))); assert.deepEqual(done.map((d) => d.status).sort(), ['fulfilled', 'rejected']); assert.equal((await waits(zoe, 'request')).length, 1)
  }
})

test('the same words again: not while the first is open or was asked these days, later yes, with the answer of then and its date', async () => {
  const kim = await someone(), input = { to: 'yang', text: '这周的旁白你能录吗？', answer_by: '2027-02-20' }, id = await asks(kim, input), asked = (await row(id))['created_at'].toISOString()
  const open = await rejects(kim.call('ask_colleague', input), 'CONFLICT'); assert.deepEqual(open.details, { request_id: id, status: 'waiting', asked_at: asked, answer_by: '2027-02-20T15:59:00.000Z' }); assert.match(open.message, /撤回/)
  await answers(yang, id, { outcome: 'agreed' }); w.advance(DAY); const soon = await rejects(kim.call('ask_colleague', input), 'CONFLICT'); assert.equal((soon.details as Obj)['asked_at'], asked); assert.match(soon.message, /那一次/)
  w.advance(39 * DAY); const p = await kim.call('ask_colleague', input); assert.equal(p.status, 'confirmation_required'); assert.deepEqual(p.before_sending.asked_before, [{ request_id: id, status: 'agreed', asked_at: asked }]); assert.match(p.before_sending.how, /that time/); assert.ok(await asks(kim, input))
})

test('that the receiver has read it is kept however they read it, once, and never after their answer', async () => {
  const kim = await someone(), zoe = await someone(), me = (s: Session) => s.user.slice(5), a = await asks(kim, { to: zoe.user, text: '第一件事，你能答应吗？' }), b = await asks(kim, { to: zoe.user, text: '第二件事，你能答应吗？' })
  await waits(zoe, 'request'); assert.deepEqual(await chain(a), [`asked ${me(kim)}`]); await agrees(zoe); await answers(zoe, b, { outcome: 'agreed' }); assert.deepEqual(await chain(b), [`asked ${me(kim)}`, `read ${me(zoe)}`, `answered ${me(zoe)}`])
  await mine(kim, a); assert.deepEqual(await chain(a), [`asked ${me(kim)}`]); await mine(zoe, a); await mine(zoe, a); assert.deepEqual(await chain(a), [`asked ${me(kim)}`, `read ${me(zoe)}`])
})

test('while writes are paused the request can still be read, and only read', async () => {
  const kim = await someone(), id = await asks(kim, { to: 'yang', text: '暂停的时候也能看到这件事吗？' }), read = { to: 'request', id }
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`)
  try {
    const r = await yang.call('send_reply', read); assert.equal(r.status, 'to_answer'); assert.equal(r.request.text, '暂停的时候也能看到这件事吗？')
    for (const more of [{ outcome: 'agreed' }, { version: 1, outcome: 'agreed' }, { text: 'x' }, { person_said_yes: true, digest: 'x', version: 1, outcome: 'agreed' }]) await rejects(yang.call('send_reply', { ...read, ...more }), 'UNAVAILABLE')
    await rejects(kim.call('send_reply', read), 'NOT_FOUND'); await rejects(yang.call('send_reply', { to: 'question', id }), 'UNAVAILABLE')
  } finally { await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`) }
  // Neither does the operator's stop keep anybody from reading, and then not even that they read it is written down.
  const other = await asks(kim, { to: 'yang', text: '停写的时候也能看到这件事吗？' }); await w.sql('INSERT INTO write_stops DEFAULT VALUES')
  try { assert.equal((await yang.call('send_reply', { to: 'request', id: other })).status, 'to_answer'); await rejects(yang.call('send_reply', { to: 'request', id: other, version: 1, outcome: 'agreed' }), 'UNAVAILABLE') } finally { await w.sql('UPDATE write_stops SET resumed_at=now()') }
  assert.equal((await chain(other)).length, 1); assert.deepEqual((await chain(id)).at(-1), 'read yang')
  // What was filled in before the pause does not slip through beside a call that only reads.
  const zoe = await someone(), to = await asks(kim, { to: zoe.user, text: '暂停之前准备好的，可以吗？' }), p = await zoe.call('send_reply', { to: 'request', id: to, version: 1, outcome: 'agreed' })
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`); try { await rejects(zoe.call('send_reply', { to: 'request', id: to }, { intentId: p.intent_id }), 'UNAVAILABLE') } finally { await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`) }
})

test('the very same answer again is no change, so whoever asked hears nothing', async () => {
  const kim = await someone(), id = await asks(kim, { to: 'yang', text: '你能来彩排吗？' }), i = { outcome: 'agreed', text: '能。' }; await answers(yang, id, i); await mine(kim, id)
  const r = await answers(yang, id, i); assert.deepEqual([r['status'], r['request'].version, r['request'].outcome], ['sent', 2, 'agreed']); assert.deepEqual(await waits(kim, 'own_request'), []); assert.equal((await chain(id)).filter((x) => x.startsWith('changed')).length, 0)
  await answers(yang, id, { ...i, text: '能，但要晚到。' }); assert.match((await waits(kim, 'own_request'))[0]!['why'], /改了答复/)
})
