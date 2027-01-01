/**
 * The five kinds of the task book's E08 and a new variant of each, between separate people with a client each, over the real MCP path: the everyday tool list, find_tools and run_change_tool.
 * SCRIPT-DRIVEN: what each agent decides stands here. This shows what the service does with it, not that a model would decide so.
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startTestService } from '#service/testing.ts'
import { validate } from '#core/execute.ts'
import { getOp } from '#domain/registry.ts'
import { schema } from '#service/answers.ts'
import { closed, world } from '../harness.ts'
import { main, press } from './every-page.kit.ts'
import { price, next } from './office.kit.ts'

type Obj = Record<string, any>
const w = await world({ useFirst: true }); w.env.orgLearning = 'on'; await w.sql('UPDATE orgs SET auto_suggest=true')
await w.join('amy', 'studio', ['member', 'maintainer']); await w.join('yang', 'studio'); await w.join('ada', 'guild')
const s = await startTestService(w); after(s.close)

/** Somebody with a client of their own. Their agent sees the everyday tools; anything else goes through the helpers. */
async function person(user: string, org = 'studio') {
  const { accessToken } = await s.authorize({ user, clientName: 'Codex', singleOrg: org, autoLookup: true }), client = new Client({ name: `agent-of-${user}`, version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${s.origin}/mcp`), { requestInit: { headers: { authorization: `Bearer ${accessToken}` } } }) as never)
  const listed = (await client.listTools()).tools.map((t) => t.name), web = s.browser(user)
  const raw = async (name: string, args: Obj = {}): Promise<Obj> => {
    const o = getOp(name)!, given = { ...(o.write ? { idempotency_key: `k-${Math.random()}` } : {}), ...args }
    const r = await client.callTool(listed.includes(name) ? { name, arguments: given } : { name: o.write ? 'run_change_tool' : 'run_read_tool', arguments: { tool: name, arguments_json: JSON.stringify(given) } }), c = r.structuredContent as Obj
    if (!r.isError) assert.deepEqual(validate(closed(schema(o.output) as Obj), c['data']), [], name)
    return c
  }
  const call = async (name: string, args: Obj = {}): Promise<Obj> => { const c = await raw(name, args); assert.ok('data' in c, `${name}: ${JSON.stringify(c)}`); return c['data'] }
  const find = async (query: string): Promise<string[]> => ((await client.callTool({ name: 'find_tools', arguments: { query } })).structuredContent as Obj)['data'].matches.map((m: Obj) => m['name'])
  const open = async (path: string) => web.open(path.replace(s.origin, ''))
  /** One press on the page behind a confirm_url, whether it is the general one or one that was filled in. */
  const presses = async (url: string) => { const page = await open(url); return page.text.includes('name="step" value="yes"') ? press(web, page, 'yes') : web.submit(page, { decision: 'approve' }) }
  /** The person said what to ask and pressed once. */
  const asks = async (input: Obj): Promise<string> => { const p = await call('ask_colleague', input); assert.equal(p['status'], 'confirmation_required', JSON.stringify(p)); assert.match((await presses(p['confirm_url'])).text, /已发给/); return (await call('ask_colleague', { intent_id: p['intent_id'] }))['request_id'] }
  const answers = async (id: string, input: Obj): Promise<void> => { const { request } = await call('send_reply', { to: 'request', id }), p = await call('send_reply', { to: 'request', id, version: request.version, ...input }); assert.equal(p['status'], 'confirmation_required', JSON.stringify(p)); assert.match((await presses(p['confirm_url'])).text, /已发出/) }
  const waits = async (kind: string): Promise<Obj[]> => (await call('list_waiting', { limit: 50 }))['items'].filter((x: Obj) => x['kind'] === kind), hears = async (id: string): Promise<Obj | undefined> => ((await call('my_feedback_receipts'))['requests'] ?? []).find((x: Obj) => x['request_id'] === id)
  await web.signedIn(await web.open('/login'), user)
  return { user, listed, raw, call, find, open, web, presses, asks, answers, waits, hears }
}
const [mei, amy, lin, yang, zhou, ada] = [await person('mei'), await person('amy'), await person('lin'), await person('yang'), await person('zhou'), await person('ada', 'guild')]
const requests = async (): Promise<number> => (await w.sql('SELECT count(*)::int AS n FROM requests'))[0].n, chain = async (id: string): Promise<string[]> => (await w.sql('SELECT action, actor_id FROM request_events WHERE request_id=$1 ORDER BY id', [id])).map((e) => `${e.action} ${e.actor_id.slice(5)}`)
/** The keeper of a fact puts it in force with one press. */
const keeps = async (p: Obj): Promise<string> => { const x = await amy.call('prepare_share', p); await amy.presses(x['confirm_url']); const r = await amy.call('commit_share', { intent_id: x['intent_id'] }); assert.equal(r['status'], 'in_use', JSON.stringify(r)); return r['ref'] }
const cards = async (who: typeof lin, kind: string): Promise<string[]> => (await who.call('suggest_assets', { task_kind: kind }))['cards'].map((c: Obj) => c['title'])

test('the owner switches it on with one press; until then the agent gets a draft; it is found by asking for it and not listed', async () => {
  assert.ok(!lin.listed.includes('ask_colleague')); assert.ok((await lin.find('ask a colleague to promise something')).includes('ask_colleague')); assert.ok((await lin.find('请同事答应一件事')).includes('ask_colleague'))
  assert.equal((await lin.call('ask_colleague', { to: 'yang', text: '你能答应周五交稿吗？' }))['status'], 'not_sent'); assert.equal(await requests(), 0)
  const page = await mei.open('/connections'); assert.match(main(page), /value="ask_on"/); assert.doesNotMatch(main(await lin.open('/connections')), /name="org" value="studio"/, 'a member has no button for it')
  const form = [...main(page).matchAll(/<form[^>]*>([^]*?)<\/form>/g)].find((f) => f[1]!.includes('value="ask_on"'))![1]!, hidden = [...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1]!, m[2]!] as [string, string])
  assert.match(main(await mei.web.open('/connections', { method: 'POST', body: new URLSearchParams([...hidden, ['change', 'ask_on']]) })), /value="ask_off"/)
})

test('kind 1, an answer is there already: the lookup finds it and nobody is asked', async () => {
  await keeps(price('r1_studio_day', '场地费每天 800 元。')); assert.deepEqual(await cards(lin, 'r1_studio_day'), ['r1_studio_day 的费用']); assert.equal(await requests(), 0)
})
test('kind 1, variant: the agent wants to ask all the same, and is told of the method before anything is sent', async () => {
  const p = await lin.call('ask_colleague', { to: 'yang', text: '场地一天多少钱？', task_kind: 'r1_studio_day' }); assert.equal(p['before_sending'].method.title, 'r1_studio_day 的费用')
  assert.equal(await requests(), 0); assert.deepEqual(await yang.waits('request'), [])
})
test('kind 2, only one person has it: one request, one answer, and nobody else sees it', async () => {
  const id = await lin.asks({ to: 'yang', text: '样片 C 的录音原文件存在哪里？' }), [x] = await yang.waits('request'); assert.equal(x!['ref'], id)
  await yang.answers(id, { outcome: 'answered', text: '在我电脑的“样片 C”文件夹，今晚传给你。' })
  const h = (await lin.hears(id))!; assert.deepEqual([h['status'], h['answer']], ['answered', '在我电脑的“样片 C”文件夹，今晚传给你。']); assert.deepEqual(await chain(id), ['asked lin', 'read yang', 'answered yang', 'heard lin'])
  for (const p of [mei, amy, zhou, ada]) { assert.deepEqual(await p.waits('request'), []); assert.equal((await p.raw('send_reply', { to: 'request', id }))['code'], 'NOT_FOUND'); assert.equal((await p.open(`/do/request/${id}`)).status, 404) }
})
test('kind 2, variant: they do not have it and name somebody; nothing goes there until the asker decides', async () => {
  const id = await lin.asks({ to: 'yang', text: '样片 D 的授权书在你那里吗？' }); await yang.answers(id, { outcome: 'other_person', name: 'zhou' })
  assert.deepEqual([(await lin.hears(id))!['status'], (await lin.hears(id))!['name']], ['other_person', 'zhou']); assert.deepEqual(await zhou.waits('request'), [])
  const to = await lin.asks({ to: 'zhou', text: '样片 D 的授权书在你那里吗？' }); assert.deepEqual((await zhou.waits('request')).map((x) => x['ref']), [to]); await zhou.answers(to, { outcome: 'answered', text: '在，扫描件明天给你。' })
})
test('kind 3, a promise only they can make: agreed until a date, by the person and not by the agent', async () => {
  const id = await lin.asks({ to: 'yang', text: '12 月 28 日之前你能交样片 E 的旁白吗？', answer_by: '2026-12-26' }), i = { to: 'request', id, version: 1, outcome: 'agreed', text: '能，28 日中午。' }
  assert.equal((await yang.raw('send_reply', { ...i, person_said_yes: true, digest: 'made-up' }))['data'].status, 'confirmation_required'); assert.equal((await lin.waits('own_request')).find((x) => x['ref'] === id)!['group'], 'waiting')
  await yang.answers(id, { outcome: 'agreed', text: '能，28 日中午。' }); const h = (await lin.hears(id))!; assert.equal(h['status'], 'agreed'); assert.match(h['message'], /is no rule of the organization/)
})
test('kind 3, variant: they do not promise it, and the asker hears just that', async () => {
  const id = await lin.asks({ to: 'yang', text: '你能替我值周日的班吗？' }); await yang.answers(id, { outcome: 'declined' }); const [x] = (await lin.waits('own_request')).filter((y) => y['ref'] === id); assert.match(x!['why'], /^yang did not agree$/); assert.equal((await lin.hears(id))!['status'], 'declined')
})
test('kind 4, the second person asks the same: what became a rule is found without asking anybody', async () => {
  const id = await lin.asks({ to: 'amy', text: '外借相机一天收多少？', task_kind: 'r4_camera_day' }); await amy.answers(id, { outcome: 'answered', text: '每天 120 元。' }); await lin.hears(id)
  assert.deepEqual(await cards(zhou, 'r4_camera_day'), [], 'an answer to one person is no rule'); await keeps(price('r4_camera_day', '外借相机每天 120 元。'))
  const before = await requests(); assert.deepEqual(await cards(zhou, 'r4_camera_day'), ['r4_camera_day 的费用']); assert.equal(await requests(), before)
})
test('kind 4, variant: a promise for once stays between the two; the second person learns nothing of it', async () => {
  const text = '样片 F 你能破例少收一次加急费吗？', id = await lin.asks({ to: 'amy', text, task_kind: 'r4_once_only' }); await amy.answers(id, { outcome: 'agreed', text: '这一次可以，下不为例。' })
  const said = JSON.stringify([await zhou.call('suggest_assets', { task_kind: 'r4_once_only' }), await zhou.call('search_assets', { query: '破例少收加急费' }), await zhou.call('list_waiting'), await zhou.call('my_feedback_receipts'), await zhou.call('ask_colleague', { to: 'amy', text, task_kind: 'r4_once_only' })].map((x) => ({ ...x, preview: undefined })))
  for (const x of ['下不为例', id, '已经问过']) assert.ok(!said.includes(x), x); assert.equal(await zhou.hears(id), undefined)
})
test('kind 5, the promise changes: only the one who has it hears', async () => {
  const id = await lin.asks({ to: 'yang', text: '样片 G 你能周四交吗？' }); await yang.answers(id, { outcome: 'agreed', text: '能。' }); await lin.hears(id); assert.ok(!(await lin.waits('own_request')).some((x) => x['ref'] === id))
  await yang.answers(id, { outcome: 'declined', text: '改到周五了。' }); const [x] = (await lin.waits('own_request')).filter((y) => y['ref'] === id); assert.equal(x!['group'], 'act'); assert.match(x!['why'], /changed the answer/); assert.deepEqual([(await lin.hears(id))!['status'], (await lin.hears(id))!['answer']], ['declined', '改到周五了。'])
  for (const p of [mei, amy, zhou]) assert.ok(!JSON.stringify(await p.call('list_waiting', { limit: 50 })).includes(id)); assert.deepEqual(await chain(id), ['asked lin', 'read yang', 'answered yang', 'heard lin', 'changed yang', 'heard lin'])
})
test('kind 5, variant: the rule behind it changes for everybody, and the promise to one person stays as it was', async () => {
  const p = price('r5_rush_fee', '加急费 50 元。'), ref = await keeps(p), id = await lin.asks({ to: 'amy', text: '样片 H 的加急费能免一次吗？' }); await amy.answers(id, { outcome: 'agreed', text: '免一次。' }); await lin.hears(id)
  await keeps(next(p, ref, '加急费 60 元。')); assert.equal((await zhou.call('get_version', { ref: ref.replace('@1', '@2') }))['details'].statement, '加急费 60 元。'); assert.equal((await lin.hears(id))!['answer'], '免一次。'); assert.ok(!(await lin.waits('own_request')).some((x) => x['ref'] === id))
})
test('nobody fits, no answer in time, taken back, and somebody of another organization', async () => {
  const before = await requests(), none = await lin.raw('ask_colleague', { to: '小周', text: '你能来帮忙吗？' }); assert.equal(none['code'], 'NOT_FOUND'); assert.doesNotMatch(JSON.stringify(none), /zhou|yang/)
  assert.equal((await lin.raw('ask_colleague', { to: 'ada', text: '你能来帮忙吗？' }))['message'], none['message']); assert.equal(await requests(), before)
  const late = await lin.asks({ to: 'zhou', text: '你能看一下样片 I 吗？', answer_by: '2026-12-25' }); await w.sql(`UPDATE requests SET answer_by=$2::timestamptz-interval '1 hour' WHERE request_id=$1`, [late, w.clock]); assert.match((await lin.waits('own_request')).find((x) => x['ref'] === late)!['why'], /has not answered yet/); assert.equal((await lin.hears(late))!['status'], 'overdue')
  await lin.call('withdraw_question', { question_id: late }); assert.deepEqual(await zhou.waits('request'), []); assert.equal((await w.sql('SELECT text FROM requests WHERE request_id=$1', [late]))[0].text, null); assert.equal((await zhou.open(`/do/request/${late}`)).status, 404)
})

test('a method that came between the preview and the press: the page names it and nothing is sent', async () => {
  const p = await mei.call('ask_colleague', { to: 'zhou', text: '无人机一天多少钱？', task_kind: 'r6_drone_day' }); assert.equal(p['before_sending'], undefined); await keeps(price('r6_drone_day', '无人机每天 300 元。')); const before = await requests()
  const page = await mei.presses(p['confirm_url']); assert.match(main(page), /r6_drone_day 的费用/); assert.doesNotMatch(main(page), /已发给/); assert.equal(await requests(), before); assert.deepEqual(await zhou.waits('request'), [])
  assert.equal((await mei.raw('ask_colleague', { intent_id: p['intent_id'] }))['code'], 'CONFLICT'); assert.equal((await mei.call('ask_colleague', { to: 'zhou', text: '无人机一天多少钱？', task_kind: 'r6_drone_day' }))['before_sending'].method.title, 'r6_drone_day 的费用')
})
test('the consent after an answer is the one agreement: it names asking and answering a colleague, and from then on the next answer needs no page', async () => {
  const id = await mei.asks({ to: 'zhou', text: '样片 J 你能今天看完吗？' }), { request } = await zhou.call('send_reply', { to: 'request', id }), i = { to: 'request', id, version: request.version, outcome: 'agreed' }, p = await zhou.call('send_reply', i)
  const page = await zhou.presses(p['confirm_url']); assert.match(main(page), /向同事提问、答复同事、/); assert.match(main(page), /value="agree_on"/); assert.doesNotMatch(main(page), /(?:replies|asks|chat)_on/)
  await zhou.web.submit(page, { change: 'agree_on' }); const [c] = await w.sql(`SELECT chat_asks_at, chat_steps_at FROM connections WHERE user_id='user_zhou'`); assert.ok(c!['chat_asks_at']); assert.ok(c!['chat_steps_at'])
  assert.match(main(await zhou.open('/connections')), /<dt>小事<\/dt><dd>在对话里说“好”就行/); const q = await zhou.call('send_reply', { ...i, version: 2, outcome: 'declined' }); assert.equal(q['status'], 'yes_in_chat'); assert.equal((await zhou.call('send_reply', { ...i, version: 2, outcome: 'declined', digest: q['digest'], person_said_yes: true }))['status'], 'sent')
})

test('the page that sends a request asks yes or not now, says each fact once, and after a no says that nothing was sent', async () => {
  const p = await yang.call('ask_colleague', { to: 'lin', text: '你能答应周五借出三脚架吗？' }), page = await yang.open(p['confirm_url']), told = main(page)
  assert.match(told, />发出</); assert.match(told, />先不发</); assert.doesNotMatch(told, /拒绝/)
  for (const fact of [/只有你/g, /对方会看到你的名字/g, /不答复/g, /撤回/g]) assert.equal(told.match(fact)?.length, 1, String(fact)); assert.match(told, /所有者和维护人也看不到/)
  const before = await requests(), no = main(await yang.web.submit(page, { decision: 'deny' })); assert.match(no, /没有发出/); assert.doesNotMatch(no, /拒绝/); assert.equal(await requests(), before)
})
