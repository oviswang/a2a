/** Two hundred tables of full length, one of them changed five thousand times, cost whoever starts a piece of work or looks something up at most 300 ms more than none. The best of several goes is compared: only the machine makes one slower. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { foundTogether, fold, FOLD, FOUND } from '#domain/assets/rank.ts'
import { fresh, lin, type Obj, w, zhou } from './yes.kit.ts'
w.env.keepDocuments = true

const MOST = 300, CALLS: [string, string, Obj][] = [['its kind of work', 'suggest_assets', { task_kind: 'price_quote', explicit: true }], ['other work', 'suggest_assets', { task_kind: 'subtitle_check', explicit: true }],
  ['words in every table', 'search_assets', { query: '木火车 配件 价格表', also: ['wooden train parts price list', 'Räder Spielzeug', 'पहिया गाड़ी'] }], ['a word in none', 'search_assets', { query: 'zzqqxx' }]]
/** Letters with accents take longest, so they stand beside the others. */
const ROWS = [(n: number, d: number) => `J${n}-${d},小号车轮${n},木火车配件,直径 ${n} 毫米,${d}号库位`, (n: number, d: number) => `J${n}-${d},Prüfgerät für Räder ${n},Spielzeug größer,${n} mm,Regal ${d}`, (n: number, d: number) => `J${n}-${d},लकड़ी का पहिया ${n},खिलौना गाड़ी,${n} मिमी,${d}`]
const filled = (d: number, row = ROWS[d % 3 ? 1 : d % 2 ? 0 : 2]!): string[] => { const rows = ['编号,配件名,用在哪款,规格,库位']; for (let n = 1, length = 20; length < 14_900; n++) { const r = row(n, d); rows.push(r); length += r.length + 1 } return rows }
const best = async (): Promise<number[]> => { const out: number[] = []; for (const [, op, input] of CALLS) { let least = Infinity; for (let k = 0; k < 7; k++) { const at = performance.now(); await zhou.call(op, input); least = Math.min(least, performance.now() - at) } out.push(least) } return out }

test('two hundred full tables slow no lookup down by more than 300 ms', { timeout: 120_000 }, async (t) => {
  await fresh(); await w.admin.query('ANALYZE'); const without = await best()
  const { ref } = await lin.call('keep_document', { title: '批发价目表', about: '报价时查单价', task_kinds: ['price_quote'], text: '品名,单价\n木火车,68\n', rows: 1, person_said_yes: true }), id = ref.split('@')[0]
  // As many as an organization may keep, by copying the one that was kept in the ordinary way.
  for (const table of ['assets', 'asset_versions', 'asset_details', 'asset_texts', 'asset_text_changes']) {
    const columns = (await w.sql(`SELECT string_agg(quote_ident(column_name),',') AS c FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name NOT IN ('asset_id','submission_id')`, [table]))[0]!['c']
    await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; INSERT INTO ${table}(asset_id,${columns}) SELECT '${id}_'||g,${columns} FROM ${table}, generate_series(1,199) g WHERE asset_id='${id}'; END $$`)
  }
  for (let d = 0; d < 200; d++) { const rows = filled(d); await w.sql(`UPDATE asset_texts SET body=$2, row_changes=array_fill(1,ARRAY[$3::int]) WHERE asset_id=$1`, [d ? `${id}_${d}` : id, rows.join('\n') + '\n', rows.length - 1]) }
  await w.sql(`INSERT INTO asset_text_changes(org_id,asset_id,change,by_id,at,count) SELECT org_id,asset_id,g,by_id,at,1 FROM asset_text_changes, generate_series(2,5000) g WHERE asset_id=$1 AND change=1`, [id]); await w.sql(`UPDATE asset_texts SET change=5000 WHERE asset_id=$1`, [id])
  await w.admin.query('VACUUM ANALYZE asset_texts'); await w.admin.query('ANALYZE')
  const [all] = await w.sql('SELECT count(*)::int AS n, round(avg(length(body)))::int AS long FROM asset_texts'); assert.equal(all!['n'], 200); assert.ok(all!['long'] > 14_800, `only ${all!['long']} characters each`)
  const r = await zhou.call('suggest_assets', CALLS[0]![2]); assert.deepEqual([r['documents'].length, r['more_documents']], [5, 195]); assert.ok((await zhou.call('search_assets', CALLS[2]![2])).items.length > 5)
  const withThem = await best(), more = CALLS.map(([what, op], n) => ({ what: `${op}, ${what}`, without: Math.round(without[n]!), with: Math.round(withThem[n]!) })); t.diagnostic(JSON.stringify(more))
  for (const x of more) assert.ok(x.with - x.without < MOST, `${x.what}: ${x.without} ms without, ${x.with} ms with`)
})

test('a text is compared in the service as the database compares everything else', async () => {
  const texts = ['Prüfgerät für Räder, größer', 'J014,圆头木销,3.5 mm', 'लकड़ी का पहिया', 'ПРАЙС-лист оптом', 'ＡＢＣ １２３', 'no bill,unbilled'], said = ['rad', 'gerat', 'grosser', '木销', '3.5', 'पहि', 'прайс', 'abc', '123', 'bill', 'unbilled', 'lled', 'mm']
  const terms = said.map((s) => ({ text: fold(s), word: !/[\u0900-\u097f\u4e00-\u9fff]/.test(s), weight: 1 }))
  for (const text of texts) assert.deepEqual(foundTogether(fold(text), false, terms).sort((a, b) => a - b), (await w.sql(`SELECT ${FOUND('b', '$2', '$3')} AS n FROM (SELECT ${FOLD('$1::text')} AS b OFFSET 0) x`, [text, terms.map((x) => x.text), terms.map((x) => x.word)]))[0]!['n'], text)
})
