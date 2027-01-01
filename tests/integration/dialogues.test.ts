/**
 * Seven situations from daily work, each played between separate people with a client each, over the real MCP path: something wrong is replaced, a price changes from today, a colleague says that the old one is wrong,
 * two rules contradict, a question to a colleague, an answer that changed, and a price from a later day that is called off. With the one agreement, given at the sign-in by the box that is ticked there, nobody opens a page. Without it the old way goes on.
 * SCRIPT-DRIVEN: what each person and agent decides stands here. DIALOGUES_OUT=<file> writes down what the service really said, in the Chinese of its texts; an agent gets the same in English and speaks the person's language.
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startTestService } from '#service/testing.ts'
import { validate } from '#core/execute.ts'
import { allOps, getOp } from '#domain/registry.ts'
import { schema } from '#service/answers.ts'
import { closed, world } from '../harness.ts'
import { put, share } from './assets-fixtures.ts'
import { press } from './every-page.kit.ts'

type Obj = Record<string, any>
const w = await world({ useFirst: true }); w.env.orgLearning = 'on'; await w.sql(`UPDATE orgs SET auto_suggest=true, ask_colleagues=true`)
await w.join('amy', 'studio', ['member', 'maintainer']); await w.join('yang', 'studio')
const s = await startTestService(w); after(s.close)

/** What the service said last, before it was put into English: handlers are watched, nothing is changed. */
let said: Obj = {}, asked: Obj = {}
for (const o of allOps) { const h = o.handler; (o as Obj)['handler'] = async (...a: Parameters<typeof h>) => { const r = await h(...a); said = r as Obj; return r } }
const count = { pages: 0, calls: 0 }, script: string[] = []
const line = (x: string): void => { script.push(x) }

/** Somebody with a client of their own. Their agent sees the everyday tools and everything else through the helpers. `chat`: the box at the sign-in stayed ticked. */
async function person(user: string, chat: boolean) {
  const { accessToken } = await s.authorize({ user, clientName: 'Codex', singleOrg: 'studio', autoLookup: true, chat }), client = new Client({ name: `agent-of-${user}`, version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${s.origin}/mcp`), { requestInit: { headers: { authorization: `Bearer ${accessToken}` } } }) as never)
  const listed = (await client.listTools()).tools.map((t) => t.name), web = s.browser(user)
  const raw = async (name: string, args: Obj = {}): Promise<Obj> => {
    const o = getOp(name)!, given = { ...(o.write ? { idempotency_key: `k-${Math.random()}` } : {}), ...args }; count.calls++
    const r = await client.callTool(listed.includes(name) ? { name, arguments: given } : { name: o.write ? 'run_change_tool' : 'run_read_tool', arguments: { tool: name, arguments_json: JSON.stringify(given) } }), c = r.structuredContent as Obj
    if (!r.isError) assert.deepEqual(validate(closed(schema(o.output) as Obj), c['data']), [], name)
    return c
  }
  const call = async (name: string, args: Obj = {}, note = ''): Promise<Obj> => { const c = await raw(name, args); assert.ok('data' in c, `${name}: ${JSON.stringify(c)}`); tells(user, name, args, note); if (c['data'].old_and_new || c['data'].differs_from) asked = c['data']; return c['data'] }
  /** One press on the page behind an address, and what opening it costs. */
  const presses = async (url: string, step?: string, fields: Obj = {}) => { count.pages++; const page = await web.open(url.replace(s.origin, '')); return step ? press(web, page, step, fields) : page.text.includes('name="step" value="yes"') ? press(web, page, 'yes') : web.submit(page, { decision: 'approve' }) }
  return { user, raw, call, presses, find: async (query: string): Promise<Obj[]> => ((await client.callTool({ name: 'find_tools', arguments: { query } })).structuredContent as Obj)['data'].matches }
}
type Person = Awaited<ReturnType<typeof person>>
const SHOWN = ['status', 'attention', 'old_and_new', 'differs_from', 'preview', 'items', 'in_chat_how', 'notice', 'message', 'starts', 'stopped', 'restored', 'past_work', 'request', 'requests', 'next', 'next_step', 'suspended'], STILL = ['intent_id', 'digest', 'confirm_url', 'page_url']
/** What the person is told from it, as it came back: only what an agent passes on or acts by. Of a sheet to agree to, what is said to the person. */
function tells(user: string, name: string, args: Obj, note: string): void {
  const pick = (x: Obj): Obj => Object.fromEntries(SHOWN.filter((k) => x[k] !== undefined).map((k) => [k, x[k]])), out = pick(said)
  if (name === 'prepare_share' && out['preview']) out['preview'] = Object.fromEntries(['stops_now', 'why_stopped', 'past_work', 'until_then', 'why_wrong', 'works_at_once'].filter((k) => out['preview'][k] !== undefined).map((k) => [k, out['preview'][k]]))
  const given = Object.fromEntries(Object.entries(args).filter(([k]) => ![...STILL, 'title', 'payload', 'details', 'applicability', 'license_id', 'kind', 'asset_id', 'audience', 'reader_ids', 'export_allowed'].includes(k)))
  line(`\n**${user} 的智能体调用 \`${name}\`**${note ? `（${note}）` : ''}${Object.keys(given).length ? `，输入 \`${JSON.stringify(given)}\`` : ''}\n\n\`\`\`json\n${JSON.stringify(out, null, 2)}\n\`\`\``)
}
const says = (who: string, text: string): void => line(`\n> ${who}：${text}`)
const noAddress = (x: unknown): void => assert.ok(!/https?:\/\/[^"\s]*\/(?:confirm|do)\b/.test(JSON.stringify(x)), `an address is put before the person: ${JSON.stringify(x).slice(0, 900)}`)
const about = (kind: string): Obj => ({ task_kinds: [kind], markets: ['*'], languages: ['*'] })
const rule = (kind: string, title: string, statement: string): Obj => ({ ...share('knowledge', { title, export_allowed: false, origin: undefined, applicability: about(kind) }), payload: { ...share('knowledge')['payload'], scope: title }, details: { statement, source_basis: 'own_word' } })
const changed = (p: Obj, ref: string, statement: string, why: string, past_work?: string): Obj => { const [asset_id, rev] = ref.split('@'); return { ...p, asset_id, base_revision: Number(rev), details: { ...p['details'], statement }, stops_base: { why, ...(past_work ? { past_work } : {}) } } }
/** First what the person is asked, then their yes for exactly that. */
const agree = async (who: Person, name: string, input: Obj, yes: string, done = ''): Promise<Obj> => {
  const x = await who.call(name, input, done ? '先预览，什么都没有改' : ''); noAddress(x); assert.equal(x['status'], 'yes_in_chat', JSON.stringify(x)); says(who.user, yes)
  const out = await who.call(name === 'prepare_share' ? 'commit_share' : name, name === 'prepare_share' ? { intent_id: x['intent_id'], digest: x['digest'], person_said_yes: true } : { ...input, digest: x['digest'], person_said_yes: true }, '本人同意以后'); noAddress(out); return out
}
const uses = (who: Person, ref: string): Promise<Obj> => who.raw('report_use', { ref, purpose: 'internal_production', task_alias: 'quote' })
const holds = async (who: Person, kind: string): Promise<string[]> => ((await who.raw('suggest_assets', { task_kind: kind }))['data'].cards as Obj[]).map((c) => c['ref'])
const waits = async (who: Person): Promise<Obj> => who.call('list_waiting', { limit: 50 })
const totals: string[] = []
/** One situation: its title, and what it cost everybody in it. */
const plays = (title: string, most: number, body: () => Promise<void>): void => void test(title, async () => {
  w.advance(24 * 60); line(`\n## ${title}`); Object.assign(count, { pages: 0, calls: 0 }); await body()
  const cost = `打开网页 ${count.pages} 次，智能体调用 ${count.calls} 次`; line(`\n本场合计：${cost}。`); totals.push(`${title}：${cost}`); assert.equal(count.pages, 0); assert.ok(count.calls <= most, cost)
})
/** Preparations stand outside of what is counted and written down. */
const before = async <T>(work: () => Promise<T>): Promise<T> => { const n = script.length, was = { ...count }; const out = await work(); script.length = n; Object.assign(count, was); return out }
const keeps = (who: Person, p: Obj): Promise<string> => before(async () => (await agree(who, 'prepare_share', p, ''))['ref'])

const amy = await person('amy', true), lin = await person('lin', true), yang = await person('yang', true), mei = await person('mei', true)

plays('一、把错的换掉', 3, async () => {
  const p = rule('subtitle_gap', '字幕间隔', '两条字幕之间至少空 2 帧'), one = await keeps(amy, p); await before(() => uses(yang, one))
  says('amy', '字幕间隔那条写错了，应该是至少空 4 帧。请改过来。')
  const out = await agree(amy, 'prepare_share', changed(p, one, '两条字幕之间至少空 4 帧', '间隔写少了，正确的是 4 帧', 'look_again'), '对，就这样改。')
  assert.equal(out['stopped'], one); line('\n用过旧版的 yang，下次干活时他的智能体会得到：'); const heard = await yang.call('suggest_assets', { task_kind: 'something_else' }); assert.ok(JSON.stringify(heard['attention']).includes(one)); assert.deepEqual(await before(() => holds(lin, 'subtitle_gap')), [out['ref']])
  line(`\n第一次调用的同一个回答，智能体真正收到的是英文：\n\n\`\`\`json\n${JSON.stringify({ status: asked['status'], old_and_new: asked['old_and_new'], next: asked['next'] }, null, 2)}\n\`\`\``)
})
plays('二、价格从今天起变了', 4, async () => {
  const p = rule('rush_fee', '加急费', '加急费每条 50 元'), one = await keeps(amy, p)
  says('amy', '加急费从今天起涨到 80 元。以前按 50 元报的都算数。')
  const out = await agree(amy, 'prepare_share', changed(p, one, '加急费每条 80 元', '从今天起涨价', 'not_affected'), '对。'); assert.match(out['next'], /go_back_to/); assert.deepEqual(await before(() => holds(lin, 'rush_fee')), [out['ref']])
  says('amy', '等等，涨价推迟了，改回 50 元。')
  const back = await agree(amy, 'suspend_version', { ref: out['ref'], reason: 'wrong_content', why: '涨价推迟了，仍然是 50 元', past_work: 'look_again', go_back_to: one }, '对，改回去。', 'x'); assert.equal(back['restored'], one); assert.deepEqual(await before(() => holds(lin, 'rush_fee')), [one])
})
plays('三、同事说旧的不对', 5, async () => {
  const p = rule('night_rate', '夜班费', '夜班费每小时 30 元'), one = await keeps(amy, p)
  says('lin', '夜班费不是 30 元，财务上周已经改成 40 元了。')
  const sent = await agree(lin, 'prepare_share', changed(p, one, '夜班费每小时 40 元', '财务上周改成了 40 元'), '对，交给负责人看。'); assert.equal(sent['status'], 'submitted')
  line('\namy 开始检查字幕间隔，她的智能体查方法时顺便得到：'); const seen = await amy.call('suggest_assets', { task_kind: 'subtitle_gap' }); assert.match(seen['attention'].message, /only has to say so/)
  says('amy', '什么事？'); const list = await waits(amy), item = (list['items'] as Obj[]).find((x) => x['ref'] === sent['submission_id'])!; noAddress(item); const [choice] = item['in_chat'].choices
  says('amy', '对，是改了。用新的。'); const out = await amy.call(item['in_chat'].run, { ...choice.input, digest: choice.digest, person_said_yes: true }, '本人同意以后'); noAddress(out); assert.equal(out['stopped'], one); assert.deepEqual(await before(() => holds(yang, 'night_rate')), [out['ref']])
})
plays('四、两条规定互相矛盾', 6, async () => {
  const p = rule('retake_limit', '补拍次数', '每条片子最多补拍 2 次'), a = await keeps(amy, p)
  says('lin', '补拍规矩我记得是最多 3 次，留给大家。')
  const sent = await agree(lin, 'prepare_share', { ...p, title: '补拍次数（新）', details: { statement: '每条片子最多补拍 3 次', source_basis: 'own_word' } }, '知道现在写的是 2 次，还是交给负责人定。'); assert.equal(sent['status'], 'submitted'); assert.match(JSON.stringify(asked['differs_from']), /2 次/); assert.deepEqual(await before(() => holds(yang, 'retake_limit')), [a])
  says('amy', '有什么要我决定的吗？'); const list = await waits(amy), item = (list['items'] as Obj[]).find((x) => x['ref'] === sent['submission_id'])!; noAddress(item); assert.deepEqual([item['duty'], item['in_chat'].if_no.run], ['yours', 'send_reply']); const [choice] = item['in_chat'].choices
  says('amy', '用 3 次的那条。'); const out = await amy.call(item['in_chat'].run, { ...choice.input, digest: choice.digest, person_said_yes: true }, '本人选定以后'); noAddress(out); assert.equal(out['stopped'], a); assert.deepEqual(await before(() => holds(yang, 'retake_limit')), [out['ref']])
  says('amy', '不对，选错了，还是 2 次。'); const back = await agree(amy, 'suspend_version', { ref: out['ref'], reason: 'wrong_content', why: '选错了，仍然是 2 次', go_back_to: a }, '对。', 'x'); assert.equal(back['restored'], a); assert.deepEqual(await before(() => holds(yang, 'retake_limit')), [a])
})
let request = ''
plays('五、问同事一件事', 7, async () => {
  says('lin', '帮我问一下 yang，样片 C 周五能不能交。')
  const sent = await agree(lin, 'ask_colleague', { to: 'yang', text: '样片 C 你周五能交吗？' }, '可以，发吧。'); request = sent['request_id']; assert.ok(request)
  says('yang', '有什么要我处理的吗？'); const list = await waits(yang); assert.ok((list['items'] as Obj[]).some((x) => x['ref'] === request)); const { request: r } = await yang.call('send_reply', { to: 'request', id: request })
  says('yang', '能，周五中午交。'); const out = await agree(yang, 'send_reply', { to: 'request', id: request, version: r.version, outcome: 'agreed', text: '能，周五中午交。' }, '发出去。'); assert.equal(out['status'], 'sent')
  says('lin', 'yang 答复了吗？'); const back = await lin.call('my_feedback_receipts'); assert.ok(JSON.stringify(back).includes('能，周五中午交。'))
})
plays('六、答复变了', 4, async () => {
  says('yang', '样片 C 周五交不了，告诉 lin 改到下周一。'); const { request: r } = await yang.call('send_reply', { to: 'request', id: request })
  await agree(yang, 'send_reply', { to: 'request', id: request, version: r.version, outcome: 'declined', text: '周五交不了，改到下周一。' }, '对。')
  line('\nlin 问有什么新情况：'); const list = await waits(lin), item = (list['items'] as Obj[]).find((x) => x['ref'] === request)!; assert.match(item['why'], /changed the answer/); assert.match(item['answer_text'], /改到下周一/)
})
plays('七、说好的涨价取消了', 4, async () => {
  const p = rule('ship_fee', '运费', '每单运费 8 元'), one = await keeps(amy, p), day = new Date(w.env.now().getTime() + 14 * 24 * 3_600_000).toISOString().slice(0, 10), { stops_base: _, ...later } = changed(p, one, '每单运费 12 元', '')
  says('amy', `运费从 ${day} 起涨到 12 元。`); const out = await agree(amy, 'prepare_share', { ...later, payload: { ...p['payload'], valid_from: `${day}T00:00:00+08:00` } }, '对。'); assert.ok(out['starts']); assert.deepEqual(await before(() => holds(lin, 'ship_fee')), [one])
  says('amy', '不涨了。'); const back = await agree(amy, 'suspend_version', { ref: out['ref'], reason: 'wrong_content', why: '不涨了', go_back_to: one }, '对，取消。', 'x'); assert.equal(back['restored'], one); assert.equal(back['past_work'], undefined); assert.deepEqual(await before(() => holds(lin, 'ship_fee')), [one])
})

test('the same without the agreement: each takes the page as before, and nothing happens without it', async () => {
  w.advance(24 * 60); const keeper = await person('amy', false), member = await person('lin', false); Object.assign(count, { pages: 0, calls: 0 }); const from = script.length
  const kept = async (who: Person, p: Obj): Promise<Obj> => { const x = await who.call('prepare_share', p); assert.equal(x['status'], 'confirmation_required'); assert.equal((await who.raw('commit_share', { intent_id: x['intent_id'], digest: x['digest'], person_said_yes: true }))['code'], 'CONFIRMATION_REQUIRED'); await who.presses(x['confirm_url']); return who.call('commit_share', { intent_id: x['intent_id'] }) }
  const p = rule('van_rate', '用车费', '用车每天 200 元'), one = await kept(keeper, p), two = await kept(keeper, changed(p, one['ref'], '用车每天 260 元', '涨价了')); assert.deepEqual(await before(() => holds(yang, 'van_rate')), [two['ref']]); assert.match(two['notice'], /See it here: /)
  const sent = await kept(member, changed(p, two['ref'], '用车每天 280 元', '又涨了')), no = await keeper.raw('start_use', { submission_id: sent['submission_id'] }); assert.equal(no['code'], 'UNTRUSTED_SESSION'); assert.match(no['details'].page, /\/do\/proposal\//)
  const item = ((await waits(keeper))['items'] as Obj[]).find((x) => x['ref'] === sent['submission_id'])!; assert.equal(item['in_chat'], undefined); assert.match((await keeper.presses(item['url'], 'start')).text, /280|已经|用起来|In use/)
  const back = { ref: two['ref'].replace('@2', '@3'), reason: 'wrong_content', why: '没有涨', go_back_to: two['ref'] }, asked = await keeper.call('suspend_version', back); assert.equal(asked['status'], 'confirmation_required'); await keeper.presses(asked['confirm_url']); assert.equal((await keeper.call('suspend_version', { intent_id: asked['intent_id'] }))['restored'], two['ref'])
  assert.equal((await member.call('ask_colleague', { to: 'yang', text: '周六你能来吗？' }))['status'], 'confirmation_required'); assert.equal(count.pages, 5)
  script.length = from
})
after(() => { if (process.env['DIALOGUES_OUT']) writeFileSync(process.env['DIALOGUES_OUT'], script.join('\n').replaceAll(s.origin, 'https://a2a.example') + '\n') })
