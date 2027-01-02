/** The page of a shared table or long text: what stands in it, quietly who changed what, and nothing else that asks for anything. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CSS } from '#service/html.ts'
import { startTestService } from '#service/testing.ts'
import { main, press, read, readerOf } from './every-page.kit.ts'
import { ann, fresh, kim, lin, mei, not, type Obj, use, w, zhou } from './yes.kit.ts'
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

test('a new code of the work stands in the record and on the page that asks for it, each with its name', async () => {
  const ref = await keep({ title: '纸箱尺寸', about: '订纸箱时查', task_kinds: undefined, text: '品名,长\n小箱,20\n', rows: 1 }); await zhou.call('keep_document', { ref, task_kinds: ['box_sizes'], ...YES })
  for (const [lang, says] of [['zh', /^zhou · .* · 任务类型 · box_sizes$/], ['en', /^zhou · .* · Kind of work · box_sizes$/]] as const) { const page = main(await (await readerOf(s, lang)('kim')).open(`/do/version/${ref}`)); assert.match(plain(/<ul class="quiet">([^]*?)<\/ul>/.exec(page)![1]!), says) }
  await not(); const p = await lin.call('keep_document', { ref, task_kinds: ['packing'], ...YES }), asks = main(await (await readerOf(s, 'en')('lin')).open(`/confirm/${p.intent_id}`)); assert.match(plain(asks), /Change .*纸箱尺寸.*box_sizes\s*changes to\s*box_sizes\s*packing/s); assert.doesNotMatch(plain(asks), /taken back/); await fresh()
  // Who kept it stands above, not who added a code.
  assert.match(plain(main(await (await readerOf(s, 'en')('kim')).open(`/do/version/${ref}`))), /Kept by lin/)
})

test('a long one shows 200 rows, and all of them when asked', async () => {
  const ref = await keep({ title: '库位表', about: '找东西', text: `货号,库位\n${Array.from({ length: 230 }, (_, n) => `H-${n + 1},${n % 7}`).join('\n')}\n`, rows: 230 }), b = await readerOf(s, 'zh')('ann')
  const first = main(await b.open(`/do/version/${ref}`)), more = /href="([^"]+\?all=1)"/.exec(first)![1]!; assert.equal(rowsOf(first).length, 201); assert.match(first, /前 200 行，还有 30 行/); assert.doesNotMatch(first, /H-201/)
  const all = main(await b.open(more)); assert.equal(rowsOf(all).length, 231); assert.match(all, /H-230/); assert.doesNotMatch(all, /all=1/)
})

test('a long text stands as it was written, and a section that was changed is named', async () => {
  const ref = await keep({ title: '交接说明', about: '交接时照着做', text: '# 开门\n\n先开灯。\n\n## 关门\n\n- 关灯\n  - 先关里间\n', rows: undefined }); await change(ref, [{ old: '先开灯。', new: '先开窗。' }])
  const page = main(await (await readerOf(s, 'zh')('ann')).open(`/do/version/${ref}`)); assert.match(page, /<pre><strong>开门<\/strong>\n\n先开窗。\n\n<strong>关门<\/strong>\n\n- 关灯\n {2}- 先关里间<\/pre>/); assert.match(plain(page), /zhou · [^（]*改了 1 处（开门）/); assert.doesNotMatch(page, /<table|表格/)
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

/* The page that somebody without the one agreement says yes on: it asks by name for exactly what will happen. */
const asks = async (who: typeof lin, input: Obj): Promise<Obj> => { const r = await who.call('keep_document', { ...input, ...YES }); assert.equal(r.status, 'confirmation_required', JSON.stringify(r)); return r }
const yesPage = async (who: 'lin' | 'zhou' | 'kim', id: string, lang: 'zh' | 'en' = 'zh'): Promise<string> => main(await (await readerOf(s, lang)(who)).open(`/confirm/${id}`))
const lines = (page: string): string[] => (/<ul class="changes">([^]*?)<\/ul>/.exec(page)?.[1]?.match(/<li>[^]*?<\/li>/g) ?? []).map((x) => plain(x.replace('<br>', ' ')).trim())

test('the page that asks for a yes names the table and shows it as one, and the list tells two of them apart', async () => {
  await fresh(); await not(); const one = await asks(lin, { title: '瓷器价目', about: '报价时查单价', task_kinds: ['price_quote'], text: '品名,单价\n"杯,大",1\n碟,2\n', rows: 2 }), two = await asks(lin, { title: '打烊说明', about: '打烊时照着做', task_kinds: ['closing'], text: '# 打烊说明\n\n## 关灯\n\n先关里间。\n' })
  const page = await yesPage('lin', one.intent_id); assert.match(plain(page), /把“瓷器价目”留给大家吗？/); assert.match(page, /<div class="sheet"/); assert.match(page, /杯,大/); assert.doesNotMatch(page, /&#34;杯|留下整张表或长文/); assert.match(page, /留给大家<\/button>/); assert.match(plain(page), /每位同事都可以改里面的内容/)
  const text = await yesPage('lin', two.intent_id, 'en'); assert.match(plain(text), /Keep “打烊说明” for everybody\?/); assert.match(text, /<pre><strong>关灯<\/strong>\n\n先关里间。<\/pre>/); assert.match(text, /Keep it for everybody<\/button>/)
  const b = await readerOf(s, 'zh')('lin'); for (const at of ['/confirm', '/do']) { const all = plain(main(await b.open(at))); assert.match(all, /瓷器价目/, at); assert.match(all, /打烊说明/, at) }
  // Where approval comes first, nobody is told that every colleague may change it.
  const before = (await w.sql(`SELECT use_first FROM orgs WHERE id='studio'`))[0]!['use_first']; await w.sql(`UPDATE orgs SET use_first=false WHERE id='studio'`)
  try { const own = await asks(ann, { title: '漆器价目', about: '报价时查单价', task_kinds: ['price_quote'], text: '品名,单价\n盒,1\n', rows: 1 }); assert.match(JSON.stringify(own.preview), /以后由维护人和所有者来改/); assert.doesNotMatch(JSON.stringify(own.preview), /每位同事都可以/) } finally { await w.sql(`UPDATE orgs SET use_first=$1 WHERE id='studio'`, [before]) }
})

test('a change is shown as the cell that differs, whole rows only where they come or go, and columns by their headings', async () => {
  const ref = await keep({ title: '茶具价目', text: '品名,单价,说明\n壶,10,\n盏,30,旧\n', rows: 2 }); await not()
  const q = await asks(zhou, { ref, edits: [{ old: '壶,10,', new: '壶,12,' }, { old: '', new: '勺,5,"长,细"' }, { old: '盏,30,旧', new: '' }] }), zh = await yesPage('zhou', q.intent_id)
  assert.match(plain(zh), /改“茶具价目”吗？/); assert.deepEqual(lines(zh), ['壶 · 单价 10 改为 12', '加上：勺 · 5 · 长,细', '删掉：盏 · 30 · 旧']); assert.match(zh, /就这样改<\/button>/); assert.doesNotMatch(zh, /→|壶,1|null|undefined/)
  const en = await yesPage('zhou', q.intent_id, 'en'); assert.match(plain(en), /Change “茶具价目”\?/); assert.deepEqual(lines(en), ['壶 · 单价 10 becomes 12', 'Added: 勺 · 5 · 长,细', 'Removed: 盏 · 30 · 旧'])
  const r = await asks(kim, { ref, edits: [{ old: '品名,单价,说明', new: '品名,售价,说明' }] }); assert.deepEqual(lines(await yesPage('kim', r.intent_id)), ['一列改名：单价 改为 售价'])
  const more = await asks(kim, { ref, edits: [{ old: '品名,单价,说明', new: '品名,单价,说明,库位' }] }); assert.deepEqual(lines(await yesPage('kim', more.intent_id)), ['加一列：库位'])
  const x = await asks(kim, { ref, edits: [{ old: '壶,10,', new: '壶,10,新到' }] }); assert.deepEqual(lines(await yesPage('kim', x.intent_id)), ['壶 · 说明 空着 改为 新到'])
})

test('before a stop the page says that it is for good, and an erased one is headed by what happened', async () => {
  const ref = await keep({ title: '停了就停了', text: '品名,单价\n杯,1\n', rows: 1 }), b = await readerOf(s, 'zh')('mei'), page = await b.open(`/do/version/${ref}`); assert.match(main(page), /不能再恢复使用/)
  await press(b, page, 'stop'); await press(b, await b.open(`/do/version/${ref}`), 'erase')
  const gone = main(await (await readerOf(s, 'zh')('kim')).open(`/do/version/${ref}`)); assert.match(gone, /<h1>内容已经删除<\/h1>/); assert.doesNotMatch(gone, /查看一个版本/)
})

test('a wide table says that it goes on, keeps the name of each row in sight, and uses a wide screen', () => {
  const sheet = CSS.match(/^\.sheet\{.*$/m)![0]; assert.match(sheet, /no-repeat local/); assert.match(sheet, /tr>:first-child\{position:sticky;inset-inline-start:0/); assert.match(sheet, /@media\(min-width:1000px\)\{\.sheet\{width:max-content/)
})

test('before an export the first sentence says how many whole tables and long texts leave with it, on the sheet and on the page', async () => {
  await w.sql(`UPDATE licenses SET can_export=true WHERE org_id='studio'`); const b = await readerOf(s, 'zh')('mei'), says = /<strong>会导出 \d+ 个版本。其中有 (<bdi>)?\d+ 张共用的表格.*\d+ 份共用的长文.*带着里面的全部内容。<\/strong>/
  await keep({ title: '带走的表', text: '品名,单价\n杯,1\n', rows: 1 }); await keep({ title: '带走的说明', text: '# 带走\n\n先装箱。\n' })
  const sheet = main(await b.open(new URL((await mei.call('prepare_step', { step: 'request_export' })).confirm_url).pathname)), own = main(await press(b, await b.open('/do/exports/studio'), 'ask'))
  for (const page of [sheet, own]) { assert.match(page, says); assert.doesNotMatch(page.slice(page.indexOf('<details')), /共用的表格|共用的长文/); assert.match(page, /<summary>看明细/) }
  assert.match(main(await (await readerOf(s, 'en')('mei')).open(new URL((await mei.call('prepare_step', { step: 'request_export' })).confirm_url).pathname)), /versions will be exported\. Among them: \d+ shared tables?, \d+ shared long texts?, with everything that stands in them\./)
})

test('the owner who wants approval first reads that it covers shared tables as well, and only while there are any', async () => {
  const b = await readerOf(s, 'zh')('mei'), says = /改为先批准以后，共用的表格和长文也只有维护人和所有者能留下和修改。/; assert.match(main(await b.open('/connections')), says)
  await w.sql(`UPDATE orgs SET use_first=false WHERE id='studio'`); try { assert.match(main(await b.open('/connections')), /先由维护人批准，同事才能用。 共用的表格和长文，只有维护人和所有者能留下和修改。/) } finally { await w.sql(`UPDATE orgs SET use_first=true WHERE id='studio'`) }
  w.env.keepDocuments = false; try { assert.doesNotMatch(main(await b.open('/connections')), /只有维护人和所有者/) } finally { w.env.keepDocuments = true }
})
