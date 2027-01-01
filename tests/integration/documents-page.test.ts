/** The page of a shared table or long text: what stands in it, quietly who changed what, and nothing else that asks for anything. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CSS } from '#service/html.ts'
import { startTestService } from '#service/testing.ts'
import { main, press, read, readerOf } from './every-page.kit.ts'
import { fresh, kim, lin, type Obj, use, w, zhou } from './yes.kit.ts'
w.env.keepDocuments = true

const YES = { person_said_yes: true }, GREEN = /<button(?! class="plain")|class="button"/
const s = await startTestService(w); test.after(() => s.close())
const keep = async (more: Obj): Promise<string> => { await fresh(); const r = await lin.call('keep_document', { about: '报价时查单价', task_kinds: ['price_quote'], ...more, ...YES }); assert.equal(r.status, 'kept', JSON.stringify(r)); return r.ref }
const change = (ref: string, edits: Obj[]): Promise<Obj> => zhou.call('keep_document', { ref, edits, ...YES })
const rowsOf = (page: string): string[] => page.match(/<tr>[^]*?<\/tr>/g) ?? []
const plain = (x: string): string => read(x).replace(/<[^>]*>/g, '')

test('a table is a table, with who changed which row lately folded below it, and nothing green', async () => {
  const ref = await keep({ title: '器物价目', text: '品名,单价,说明\n青釉杯,10,"小口，<b>薄</b>胎\n别叠放"\n漆盒,30,\n', rows: 2 }); w.advance(60); await change(ref, [{ old: '漆盒,30,', new: '漆盒,32,' }])
  for (const [lang, size, last, lately, hint] of [['zh', '表格，2 行', /最近由 zhou 改过/, '最近 30 天谁改过什么', /对你的智能体说就行/], ['en', 'Table, 2 rows', /Last changed by zhou/, 'Who changed what in the last 30 days', /just tell your agent/]] as const) {
    const b = await readerOf(s, lang)('ann'), whole = await b.open(`/do/version/${ref}`), page = main(whole); assert.equal(whole.status, 200)
    assert.match(page, /<h1>(<bdi>)?器物价目/); assert.match(page, /报价时查单价/); assert.ok(plain(page).includes(size)); assert.match(plain(page), last); assert.match(page, hint)
    assert.equal(rowsOf(page).length, 3); assert.deepEqual(rowsOf(page)[0]!.match(/<th scope="col">/g)?.length, 3); assert.match(page, /<div class="sheet"[^>]*tabindex="0"[^>]*><table>/)
    assert.match(page, /&#60;b&#62;薄&#60;\/b&#62;胎\n别叠放/); assert.ok(page.indexOf('<table>') < page.indexOf(lately))
    const folded = new RegExp(`<details><summary>${lately}</summary>([^]*?)</details>`).exec(page)![1]!; assert.match(plain(folded), /漆盒 · zhou · /); assert.doesNotMatch(folded, /青釉杯/)
    assert.doesNotMatch(page, GREEN); assert.doesNotMatch(page, /新方法|已验证|new method|Skill|<form/); assert.ok(!page.includes('<script'))
  }
  // Nobody is told of changes that are older, and with the switch off nobody is told how to change it.
  w.advance(31 * 24 * 60); w.env.keepDocuments = false
  try { const page = main(await (await readerOf(s, 'zh')('ann')).open(`/do/version/${ref}`)); assert.doesNotMatch(page, /最近 30 天|对你的智能体说就行/); assert.match(page, /漆盒/) } finally { w.env.keepDocuments = true }
})

test('a long one shows 200 rows, and all of them when asked', async () => {
  const ref = await keep({ title: '库位表', about: '找东西', text: `货号,库位\n${Array.from({ length: 230 }, (_, n) => `H-${n + 1},${n % 7}`).join('\n')}\n`, rows: 230 }), b = await readerOf(s, 'zh')('ann')
  const first = main(await b.open(`/do/version/${ref}`)), more = /href="([^"]+\?all=1)"/.exec(first)![1]!; assert.equal(rowsOf(first).length, 201); assert.match(first, /前 200 行，还有 30 行/); assert.doesNotMatch(first, /H-201/)
  const all = main(await b.open(more)); assert.equal(rowsOf(all).length, 231); assert.match(all, /H-230/); assert.doesNotMatch(all, /all=1/)
})

test('a long text stands as it was written, and a section that was changed is named', async () => {
  const ref = await keep({ title: '交接说明', about: '交接时照着做', text: '# 开门\n\n先开灯。\n\n## 关门\n\n- 关灯\n  - 先关里间\n', rows: undefined }); await change(ref, [{ old: '先开灯。', new: '先开窗。' }])
  const page = main(await (await readerOf(s, 'zh')('ann')).open(`/do/version/${ref}`)); assert.match(page, /<pre># 开门\n\n先开窗。\n\n## 关门\n\n- 关灯\n {2}- 先关里间\n?<\/pre>/); assert.match(plain(page), /开门 · zhou/); assert.doesNotMatch(page, /<table|表格/)
})

test('on a small screen the table stays one and only its own frame moves', () => {
  const small = CSS.indexOf('@media (max-width:520px)'), sheet = CSS.slice(small).match(/^\.sheet\{.*$/m)![0]
  assert.match(sheet, /^\.sheet\{overflow-x:auto/); for (const x of ['.sheet thead{display:table-header-group}', '.sheet tr{display:table-row}', '.sheet :is(th,td){display:table-cell']) assert.ok(sheet.includes(x), x)
})

test('whoever kept it stops it there, an owner erases it there, and afterwards the page says so in one sentence', async () => {
  const ref = await keep({ title: '旧报价', text: '品名,单价\n页上的砚台,1\n', rows: 1 }); await use(kim, ref)
  const owner = await readerOf(s, 'zh')('mei'), page = await owner.open(`/do/version/${ref}`); assert.match(main(page), /<details><summary>彻底删掉里面的内容…<\/summary>/); assert.match(main(page), /只留下名字、用途/); assert.doesNotMatch(main(page), GREEN)
  const author = await readerOf(s, 'zh')('lin'), own = await author.open(`/do/version/${ref}`); assert.doesNotMatch(main(own), /彻底删掉/); assert.match(main(await press(author, own, 'take_back')), /已经停用/)
  const stopped = await owner.open(`/do/version/${ref}`); assert.match(main(stopped), /<p class="warn">/); assert.doesNotMatch(main(stopped), /对你的智能体说就行/)
  assert.match(main(await press(owner, stopped, 'erase')), /已经删掉，找不回来/)
  for (const who of ['mei', 'lin']) { const gone = main(await (await readerOf(s, 'zh')(who)).open(`/do/version/${ref}`)); assert.match(gone, /所有者已经彻底删除，找不回来/); assert.match(gone, /旧报价/); assert.doesNotMatch(gone, /页上的砚台|<table|<form|undefined|未提供/) }
  assert.match(main(await (await readerOf(s, 'en')('mei')).open(`/do/version/${ref}`)), /An owner erased all that stood in this one/)
})

test('what an agent kept lately is listed as a table or long text and leads to its page', async () => {
  const ref = await keep({ title: '周值日', text: '日,谁\n周一,甲\n', rows: 1 }), b = await readerOf(s, 'zh')('lin'), list = main(await b.open('/do')), at = list.indexOf('周值日'), item = list.slice(list.lastIndexOf('<p', at), list.indexOf('</p>', at))
  assert.match(item, /留下了表格或长文/); assert.ok(item.includes(`/do/version/${ref}`))
  // An address from before leads there as well.
  const [sub] = await w.sql(`SELECT submission_id FROM submissions WHERE asset_id||'@1'=$1`, [ref]); assert.match(main(await b.open(`/do/proposal/${sub!['submission_id']}`)), /<table>/)
})
