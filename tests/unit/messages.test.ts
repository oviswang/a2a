/** What agents are told has an English text, and that text changes nothing that a person wrote. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { allOps } from '#domain/registry.ts'
import { answer, refused, schema, tell } from '#service/answers.ts'
import { LABELS as FIELDS } from '#service/html.ts'
import { LABELS, MESSAGES, PARTS } from '#service/messages.ts'
import { openapi } from '#service/openapi.ts'
import { heading, say } from '#service/words.ts'
import { HAN } from '../english.ts'
import { tokens } from '../source.ts'

const ROOT = new URL('../../', import.meta.url).pathname, CHINESE = /\p{Script=Han}/u
/** Chinese that no agent is told as a message, and why. */
const ELSEWHERE: Record<string, string[]> = {
  'a word looked for in what a person wrote': ['待补', '待定', '暂无', '无', '未知', '最新', '代码'],
  'words of a question that say nothing about its subject, for search': ['多少 如何 可以 能否 是否 需要 应该 应當 為何 有没 没有 一下 一个 哪些 几个 どう こと です ます'],
  'stored as the reason of a person who gave none': ['核对后批准', '批准'],
  'the invitation, which comes in both languages': ['{} 邀请你加入 A2A.FUN 上的「{}」。请用{}登录，{}前有效。打开链接查看并加入：{}n连接好以后照常工作。想知道有没有事，对你的智能体说：“有什么等我处理？”', '你在 A2A.FUN 的账号'],
  'the file of a method follows the language of the method': ['任务', '语言', '市场', '不限', '、', '；', '没有写明适用范围，使用前请先核对', '输入', '步骤', '输出', '输入格式', '输出格式', '{}。何时使用：{}。需要的输入：{}', '固定版本 {}，不会自动更新。{}使用前请确认它仍是组织认可的版本。'],
  'part of a message that is tested as a whole below': ['仅限{}：{}', '{} 条{}', '{}（北京时间）', '指定的检查人或', '已接受', '已退回', '未采纳', '已批准', '已由负责人确认', '有效期至 {}，过期后请停止使用并重新获取。'],
  'the source of a fact that somebody told, in the language of that fact': ['本人确认'],
  'a name that both languages stand in, or that a page shows': ['未命名客户端', '通用检查标准', '你没有权限查看标题'],
}
/** Something for the holes: a number, a version, a name, a sentence of ours, nothing. */
const FILLINGS = ['1', 'x1', '输入格式不正确。', '新版本', '']

test('every Chinese text in the operations and in the answers has an English one', () => {
  const files = globSync(['packages/domain/**/*.ts', 'packages/contracts/*.{ts,mjs}', 'apps/service/{api,app,mcp,tools,respond,openapi,oauth}.ts'], { cwd: ROOT }).filter((f) => !f.includes('/schemas/')), missing: string[] = [], aside = new Set(Object.values(ELSEWHERE).flat())
  assert.ok(files.length > 50, 'the files are found')
  let seen = 0
  for (const f of files) {
    const t = tokens(readFileSync(ROOT + f, 'utf8'))
    for (const [i, { kind, text }] of t.entries()) {
      if (kind !== 'text' || !CHINESE.test(text)) continue
      // An operation's title is sent with its English one, see tool-titles.ts. The pages say t(Chinese, English), or z`Chinese`, e`English` with values in them, see texts.test.ts. An address in a query of the database is no text.
      if (t[i - 1]?.text === ':' && t[i - 2]?.text === 'title' || t[i - 1]?.text === '(' && t[i - 2]?.text === 't' || t[i - 1]?.kind === 'word' && t[i - 1]!.text === 'z' || text.startsWith('INSERT ') || / \/ \p{Script=Han}/u.test(text)) continue
      seen++
      const known = aside.has(text) || Object.hasOwn(LABELS, text) || Object.hasOwn(PARTS, text) || FILLINGS.some((x) => tell(text.replaceAll('{}', x)) !== undefined || tell(`${text.replaceAll('{}', x)}。`) !== undefined)
      // What only a preview says is in words.ts, and service-language.test.ts finds every text of a preview.
      if (!known && HAN.test(say(text)) && HAN.test(heading(text, FIELDS[text] ?? text)) && HAN.test(say(`{}${text}`))) missing.push(`${f}: ${text}`)
    }
  }
  assert.ok(seen > 700, `only ${seen} texts found`); assert.deepEqual(missing, [])
})

test('an English text keeps every hole, says nothing in Chinese, and stands for one Chinese text', () => {
  const holes = (s: string) => (s.match(/\{[tnls]?\}/g) ?? []).sort()
  for (const table of [MESSAGES, LABELS, PARTS]) for (const [zh, en] of Object.entries(table)) { assert.deepEqual(holes(en), holes(zh), zh); assert.doesNotMatch(en, HAN, zh); assert.ok(en.trim(), zh) }
  for (const zh of [...Object.keys(LABELS), ...Object.keys(PARTS)]) assert.ok(!Object.hasOwn(MESSAGES, zh), `${zh} stands in two tables`)
})

test('messages that are put together read as sentences, with numbers, names and dates in place', () => {
  for (const [zh, en] of [
    ['1 条提案等你处理；2 个候选版本等你检查；你分享的内容有了结果：1 条已接受，1 条已批准。可以在这里处理：https://a2a.test/do', 'Proposals waiting for your decision: 1; versions waiting for your check: 2; what became of the content you shared: accepted 1, approved 1. You can deal with it here: https://a2a.test/do'],
    ['仅限语言：zh、en', 'Only for languages: zh, en'], ['仅限市场：demo', 'Only for markets: demo'],
    ['有效期至 2026-12-24 18:00（北京时间）', 'Valid until 2026-12-24 18:00 (UTC+8)'],
    ['第 11 行的 bash 代码块', 'line 11, code block bash'],
  ] as const) assert.equal(tell(zh), en)
})

test("a person's own words are never changed, not even where they read like ours", () => {
  for (const own of ['市场', '推荐', '脚本', '仅供内部复核', '先问清楚：再开始', '客户说：输入格式不正确', '新版本，已经好了']) assert.equal(tell(own), undefined, own)
  // What a person wrote stands inside our sentence as it is, marks included.
  assert.equal(tell('这是已知失败：实际是“推荐 {}$1”，预期是“市场；代码”。遇到同样情况请停下。'), 'This is a known failure. Observed: “推荐 {}$1”. Expected: “市场；代码”. Stop if you meet the same situation.')
  const theirs = { title: '输入格式不正确。', payload: { statement: '推荐', note: '记录已存在。' }, feedback: [{ note: '记录已存在。' }], details: { ordered_steps: [{ action: '推荐' }] }, reason: '记录已存在。', at: new Date(0) }
  assert.deepEqual(answer(theirs), theirs)
  const kept = Object.freeze({ message: '记录已存在。', limits: Object.freeze(['记录已存在。']) }); assert.deepEqual(answer(kept), { message: 'The record already exists.', limits: ['The record already exists.'] }); assert.equal(kept.message, '记录已存在。')
})

test('a long text of a person does not keep the service busy', () => {
  assert.ok(Math.max(...Object.keys(MESSAGES).map((zh) => zh.split(/(?<=。)(?=[^])/).length)) <= 4, 'answers.ts tries five sentences together')
  for (const long of ['记录已存在。'.repeat(1300), 'a，'.repeat(4000), '”，“'.repeat(2700), '，；。\n：（）'.repeat(1100)]) { const t = performance.now(); tell(long); assert.ok(performance.now() - t < 2000, long.slice(0, 8)) }
})

test('codes and details of a refusal stay, and one without English of its own says what its code means', () => {
  assert.deepEqual(refused('CONFLICT', '记录已存在。', { missing: 'person', page: 'https://a2a.test/do' }), { message: 'The record already exists.', details: { missing: 'person', page: 'https://a2a.test/do' } })
  assert.match(refused('CONFLICT', '还没有英文的新句子').message, /^[A-Z][^\p{Script=Han}]+\. 还没有英文的新句子$/u)
})

test('schemas and the OpenAPI document speak English, and allow the words that are sent', () => {
  const allowed = (v: unknown, path: string): void => {
    if (Array.isArray(v)) v.forEach((x) => allowed(x, path)); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (['enum', 'const', 'description'].includes(k) && typeof x !== 'object' || k === 'enum') assert.doesNotMatch(JSON.stringify(x), HAN, `${path}.${k}`); allowed(x, `${path}.${k}`) }
  }
  for (const o of allOps) { allowed(schema(o.output), o.name); assert.doesNotMatch(o.description, /\p{Script=Han}/u, o.name) }
  const doc = openapi(allOps, { issuer: 'https://a2a.test', appOrigin: 'https://a2a.test', mcpResource: 'https://a2a.test/mcp' } as any, {}) as any
  for (const [path, item] of Object.entries<any>(doc.paths)) for (const m of Object.values<any>(item)) assert.match(m.summary, /^[A-Z][^\p{Script=Han}]*( \/ .*)?$/u, path)
})
