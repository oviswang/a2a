/** The page of a shared table or long text: what stands in it, quietly who changed what, and nothing else that asks for anything. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CSS } from '#service/html.ts'
import { startTestService } from '#service/testing.ts'
import { main, press, read, readerOf } from './every-page.kit.ts'
import { ann, fresh, kim, lin, type Obj, use, w, zhou } from './yes.kit.ts'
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
    const b = await readerOf(s, lang)('kim'), whole = await b.open(`/do/version/${ref}`), page = main(whole); assert.equal(whole.status, 200)
    assert.match(page, /<h1>(<bdi>)?器物价目/); assert.match(page, /报价时查单价/); assert.ok(plain(page).includes(size)); assert.match(plain(page), last); assert.match(page, hint)
    assert.equal(rowsOf(page).length, 3); assert.deepEqual(rowsOf(page)[0]!.match(/<th scope="col">/g)?.length, 3); assert.match(page, /<div class="sheet"[^>]*tabindex="0"[^>]*><table>/)
    assert.match(page, /&#60;b&#62;薄&#60;\/b&#62;胎\n别叠放/); assert.ok(page.indexOf('<table>') < page.indexOf(lately))
    const folded = new RegExp(`<details><summary>${lately}</summary>([^]*?)</details>`).exec(page)![1]!; assert.match(plain(folded), lang === 'zh' ? /^zhou · .* · 改了 1 行（漆盒）$/ : /^zhou · .* · 1 row changed \(漆盒\)$/); assert.doesNotMatch(folded, /青釉杯/)
    assert.doesNotMatch(page, GREEN); assert.doesNotMatch(page, /新方法|已验证|new method|Skill|<form/); assert.ok(!page.includes('<script'))
  }
  // Nobody is told of changes that are older, and with the switch off nobody is told how to change it.
  w.advance(31 * 24 * 60); w.env.keepDocuments = false
  try { const page = main(await (await readerOf(s, 'zh')('kim')).open(`/do/version/${ref}`)); assert.doesNotMatch(page, /最近 30 天|对你的智能体说就行/); assert.match(page, /漆盒/) } finally { w.env.keepDocuments = true }
})

test('a long one shows 200 rows, and all of them when asked', async () => {
  const ref = await keep({ title: '库位表', about: '找东西', text: `货号,库位\n${Array.from({ length: 230 }, (_, n) => `H-${n + 1},${n % 7}`).join('\n')}\n`, rows: 230 }), b = await readerOf(s, 'zh')('ann')
  const first = main(await b.open(`/do/version/${ref}`)), more = /href="([^"]+\?all=1)"/.exec(first)![1]!; assert.equal(rowsOf(first).length, 201); assert.match(first, /前 200 行，还有 30 行/); assert.doesNotMatch(first, /H-201/)
  const all = main(await b.open(more)); assert.equal(rowsOf(all).length, 231); assert.match(all, /H-230/); assert.doesNotMatch(all, /all=1/)
})

test('a long text stands as it was written, and a section that was changed is named', async () => {
  const ref = await keep({ title: '交接说明', about: '交接时照着做', text: '# 开门\n\n先开灯。\n\n## 关门\n\n- 关灯\n  - 先关里间\n', rows: undefined }); await change(ref, [{ old: '先开灯。', new: '先开窗。' }])
  const page = main(await (await readerOf(s, 'zh')('ann')).open(`/do/version/${ref}`)); assert.match(page, /<pre># 开门\n\n先开窗。\n\n## 关门\n\n- 关灯\n {2}- 先关里间\n?<\/pre>/); assert.match(plain(page), /zhou · [^（]*改了 1 处（开门）/); assert.doesNotMatch(page, /<table|表格/)
})

test('on a small screen the table stays one and only its own frame moves', () => {
  const small = CSS.indexOf('@media (max-width:520px)'), sheet = CSS.slice(small).match(/^\.sheet\{.*$/m)![0]
  assert.match(sheet, /^\.sheet\{overflow-x:auto/); for (const x of ['.sheet thead{display:table-header-group}', '.sheet tr{display:table-row}', '.sheet :is(th,td){display:table-cell']) assert.ok(sheet.includes(x), x)
})

test('whoever kept it stops it there, an owner erases it there, and afterwards the page says so in one sentence', async () => {
  const ref = await keep({ title: '旧报价', text: '品名,单价\n页上的砚台,1\n', rows: 1 }); await use(kim, ref)
  const owner = await readerOf(s, 'zh')('mei'), page = await owner.open(`/do/version/${ref}`); assert.match(main(page), /<details><summary>彻底删掉里面的内容…<\/summary>/); assert.match(main(page), /只留下名字、用途/); assert.doesNotMatch(main(page), GREEN)
  const author = await readerOf(s, 'zh')('lin'), own = await author.open(`/do/version/${ref}`); assert.doesNotMatch(main(own), /彻底删掉/); assert.match(main(await press(author, own, 'stop')), /已经停用/)
  const stopped = await owner.open(`/do/version/${ref}`); assert.match(main(stopped), /<p class="warn">/); assert.doesNotMatch(main(stopped), /对你的智能体说就行/)
  assert.match(main(await press(owner, stopped, 'erase')), /已经删掉，找不回来/)
  // Everybody else who could open it reads the same sentence, and nobody is sent to look for another account.
  for (const [lang, says] of [['zh', /所有者已经彻底删除，找不回来/], ['en', /An owner erased all that stood in this one/]] as const) for (const who of ['zhou', 'kim']) { const r = await (await readerOf(s, lang)(who)).open(`/do/version/${ref}`); assert.equal(r.status, 200); assert.match(main(r), says); assert.doesNotMatch(main(r), /账号|account|没有找到|Not found|<form|页上的砚台/) }
  assert.equal((await (await readerOf(s, 'zh')('zhou')).open('/do/version/doc_none@1')).status, 404)
  for (const who of ['mei', 'lin']) { const gone = main(await (await readerOf(s, 'zh')(who)).open(`/do/version/${ref}`)); assert.match(gone, /所有者已经彻底删除，找不回来/); assert.match(gone, /旧报价/); assert.doesNotMatch(gone, /页上的砚台|<table|<form|undefined|未提供/) }
  assert.match(main(await (await readerOf(s, 'en')('mei')).open(`/do/version/${ref}`)), /An owner erased all that stood in this one/)
})

test('exactly those who may stop it see how: whoever kept it until a colleague changed it, and whoever looks after the content', async () => {
  const ref = await keep({ title: '谁能停', text: '品名,单价\n杯,1\n盘,2\n', rows: 2 }), see = async (who: string): Promise<boolean> => /value="stop"/.test(main(await (await readerOf(s, 'zh')(who)).open(`/do/version/${ref}`)))
  const all = async (): Promise<boolean[]> => { const out: boolean[] = []; for (const who of ['lin', 'ann', 'mei', 'zhou']) out.push(await see(who)); return out }
  assert.deepEqual(await all(), [true, true, true, false]); await change(ref, [{ old: '杯,1', new: '杯,3' }]); assert.deepEqual(await all(), [false, true, true, false])
  // A maintainer who did not write it does not say that it was wrong, and whoever kept it gets nothing to do from that.
  const b = await readerOf(s, 'zh')('ann'); assert.match(main(await press(b, await b.open(`/do/version/${ref}`), 'stop')), /已经停用/); assert.deepEqual(await all(), [false, false, false, false])
  assert.deepEqual(await w.sql(`SELECT reason, actor FROM version_stops WHERE asset_id||'@1'=$1`, [ref]), [{ reason: 'other', actor: 'user_ann' }]); assert.deepEqual((await lin.call('list_waiting', {})).items.filter((x: Obj) => String(x['ref']).includes(ref)), [])
})

test('below it stands every change with what it did, also to rows and headings that are gone, and all of them when asked', async () => {
  const ref = await keep({ title: '改动多的表', text: `品名,单价\n${Array.from({ length: 45 }, (_, i) => `货${i},1`).join('\n')}\n`, rows: 45 }), page = async (more = '', lang: 'zh' | 'en' = 'zh') => main(await (await readerOf(s, lang)('lin')).open(`/do/version/${ref}/studio${more}`))
  const lines = (x: string): string[] => (/<ul class="quiet">([^]*?)<\/ul>/.exec(x)?.[1]?.match(/<li>[^]*?<\/li>/g) ?? []).map(plain)
  await change(ref, [{ old: '货44,1', new: '' }, { old: '', new: '新货,9' }]); await ann.call('keep_document', { ref, edits: [{ old: '品名,单价', new: '品名,价格' }], ...YES }); await change(ref, Array.from({ length: 40 }, (_, i) => ({ old: `货${i},1`, new: `货${i},2` }))); await ann.call('keep_document', { ref, edits: [{ old: '货1,2', new: '货1,3' }], ...YES })
  const said = lines(await page()); assert.equal(said.length, 4)
  for (const [n, x] of [/^ann · .*改了 1 行（货1）$/, /^zhou · .*改了 40 行$/, /^ann · .*改了表头$/, /^zhou · .*加了 1 行（新货） · 删掉 1 行（货44）$/].entries()) assert.match(said[n]!, x)
  assert.match(lines(await page('', 'en'))[3]!, /1 row added \(新货\) · 1 row removed \(货44\)$/)
  for (let i = 0; i < 28; i++) await change(ref, [{ old: `货0,${i + 2}`, new: `货0,${i + 3}` }])
  const some = await page(); assert.equal(lines(some).length, 30); assert.match(some, /<\/ul><p><a href="[^"]+\?all=1">全部显示<\/a>/); const whole = await page('?all=1'); assert.equal(lines(whole).length, 32); assert.doesNotMatch(whole, /all=1/)
})

test('how to change it is said only to whom it is true', async () => {
  const ref = await keep({ title: '谁能改', text: '品名,单价\n杯,1\n', rows: 1 }), hint = async (who: string): Promise<boolean> => /对你的智能体说就行/.test(main(await (await readerOf(s, 'zh')(who)).open(`/do/version/${ref}`)))
  assert.deepEqual([await hint('zhou'), await hint('ann')], [true, true])
  for (const [set, back, keeper] of [['use_first=false', 'use_first=true', true], ['writes_paused=true', 'writes_paused=false', false]] as const) { await w.sql(`UPDATE orgs SET ${set} WHERE id='studio'`); try { assert.deepEqual([await hint('zhou'), await hint('ann')], [false, keeper], set) } finally { await w.sql(`UPDATE orgs SET ${back} WHERE id='studio'`) } }
  await w.sql(`UPDATE licenses SET can_modify=false`); try { assert.equal(await hint('ann'), false) } finally { await w.sql(`UPDATE licenses SET can_modify=true`) }
})

test('what an agent kept lately is listed as a table or long text and leads to its page', async () => {
  const ref = await keep({ title: '周值日', text: '日,谁\n周一,甲\n', rows: 1 }), b = await readerOf(s, 'zh')('lin'), list = main(await b.open('/do')), at = list.indexOf('周值日'), item = list.slice(list.lastIndexOf('<p', at), list.indexOf('</p>', at))
  assert.match(item, /留下了表格或长文/); assert.ok(item.includes(`/do/version/${ref}`))
  // An address from before leads there as well.
  const [sub] = await w.sql(`SELECT submission_id FROM submissions WHERE asset_id||'@1'=$1`, [ref]); assert.match(main(await b.open(`/do/proposal/${sub!['submission_id']}`)), /<table>/)
})
