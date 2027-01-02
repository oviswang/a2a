/** Tables and long texts that colleagues keep, taken out by an owner: really in the package, as they are now, checked offline, and held back where they name what has to stay. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sha256 } from '#core/util.ts'
import { zip } from '#domain/exports/build.ts'
import { contentProblems } from '#domain/exports/checks.ts'
import { issueTicket, redeemDownload } from '#domain/downloads.ts'
import { drainOutbox } from '#domain/worker.ts'
import { startTestService } from '#service/testing.ts'
import { restoreExport } from '../../tools/restore-export.mjs'
import { verifyExport } from '../../tools/verify-export.mjs'
import { put, traces } from './assets-fixtures.ts'
import { main, press, readerOf } from './every-page.kit.ts'
import { rejects } from '../harness.ts'
import { ann, fresh, lin, mei, type Obj, w, zhou } from './yes.kit.ts'
w.env.keepDocuments = true

const YES = { person_said_yes: true }, owner = await w.session('mei', 'claude_code', 'studio'), dir = mkdtempSync(join(tmpdir(), 'a2a-texts-')); test.after(() => { spawnSync('chmod', ['-R', 'u+w', dir]); rmSync(dir, { recursive: true, force: true }) })
const keep = async (title: string, text: string, rows?: number): Promise<string> => { await fresh(); const r = await lin.call('keep_document', { title, about: '报价时查单价', task_kinds: ['price_quote'], text, ...(rows ? { rows } : {}), ...YES }); assert.equal(r.status, 'kept', JSON.stringify(r)); return r.ref }
const change = (ref: string, old: string, now: string): Promise<Obj> => zhou.call('keep_document', { ref, edits: [{ old, new: now }], ...YES })
const asked = async (): Promise<Obj> => { const p = await owner.call('request_export', { scope: 'all' }); await owner.approve(p.intent_id); return { preview: p['preview'], id: (await owner.call('request_export', {}, { intentId: p.intent_id })).export_id } }
const built = async (id: string): Promise<Obj> => { await drainOutbox(w.env); return owner.call('export_status', { export_id: id }) }
const taken = async (id: string): Promise<Uint8Array> => (await redeemDownload(w.env, 'user_mei', (await issueTicket(w.env, 'user_mei', id)).ticket)).body
const manifest = (files: Map<string, Uint8Array>): Obj => JSON.parse(Buffer.from(files.get('manifest.json')!).toString())

const TABLE = '品名,单价,说明\n青釉杯,10,"小口, 薄胎"\nsk-100234-black,30,\n', TEXT = '# 交接\n\n青釉杯放在上层。\n'
const table = await keep('器物价目', TABLE, 2), text = await keep('交接说明', TEXT)

test('they leave as they are now, the sheet says how many there are, and the package passes offline, also where an earlier check is used', async () => {
  const { preview, id } = await asked(); assert.equal(preview.included.tables, 1); assert.equal(preview.included.long_texts, 1); assert.equal(preview.content_problems, 0)
  await change(table, '青釉杯,10,"小口, 薄胎"', '青釉杯,12,"小口, 薄胎"')      // after the press and before the package is made
  const status = await built(id); assert.equal(status['status'], 'ready', JSON.stringify(status)); assert.equal(status['contents'].tables, 1)
  const body = await taken(id), { summary, files } = verifyExport(body, 'studio', { receipt: status['package_digest'] }), m = manifest(files), now = TABLE.replace(',10,', ',12,'); assert.equal(summary.texts, 2)
  assert.deepEqual(m['texts'].map((x: Obj) => [x['ref'], x['form'], x['change'], x['text']]).sort(), [[table, 'table', 2, now], [text, 'text', 1, TEXT]].sort()); for (const x of m['texts']) assert.equal(x['digest'], sha256(x['text']))
  assert.ok(m['versions'].filter((v: Obj) => [table, text].includes(`${v['asset_id']}@${v['revision']}`)).every((v: Obj) => v['export_allowed'] === true))
  const file = join(dir, 'p.zip'); writeFileSync(file, body); assert.match(spawnSync('python3', ['-B', fileURLToPath(new URL('../../tools/verify_export.py', import.meta.url)), file, 'studio'], { encoding: 'utf8' }).stdout, /^PASS/)
  const index = restoreExport(body, 'studio', join(dir, 'out')); assert.deepEqual(index['text_index'].map((x: Obj) => x['ref']).sort(), [table, text].sort()); assert.match(readFileSync(join(dir, 'out/INDEX.md'), 'utf8'), /共用的表格和长文/)
  // Who was told that nothing of it may leave is not asked again: the record of each keeps what it said.
  assert.equal((await w.sql(`SELECT export_allowed FROM asset_versions WHERE asset_id||'@1'=$1`, [table]))[0]!['export_allowed'], false)
  // One changed letter, or one that is missing, and it no longer passes, with every other checksum put right.
  for (const spoil of [(t: Obj[]) => { t[0]!['text'] = t[0]!['text'].replace('青', '白') }, (t: Obj[]) => { t.pop() }, (t: Obj[]) => { t[0]!['form'] = t[0]!['form'] === 'table' ? 'text' : 'table' }]) {
    const copy = new Map([...files].map(([n, b]) => [n, Buffer.from(b)])), x = manifest(copy); spoil(x['texts']); copy.delete('SHA256SUMS'); copy.set('manifest.json', Buffer.from(JSON.stringify(x))); copy.set('SHA256SUMS', Buffer.from([...copy].map(([n, b]) => `${sha256(b)}  ${n}\n`).join('')))
    const bad = await zip(copy); assert.throws(() => verifyExport(bad, 'studio'), /表格或长文|表格和长文/)
  }
})

test('the pages name the number of tables and long texts, and where there is none nobody reads of them', async (t) => {
  const s = await startTestService(w); t.after(() => s.close())
  for (const [lang, one, other] of [['zh', '1 张共用的表格', '1 份共用的长文'], ['en', '1 shared table', '1 shared long text']] as const) { const b = await readerOf(s, lang)('mei'), page = main(await press(b, await b.open('/do/exports'), 'ask')); assert.ok(page.includes(one), page); assert.ok(page.includes(other)); assert.ok(page.indexOf(other) < page.indexOf('<details'), 'before the details, not among them') }
  const some = await owner.call('request_export', { scope: { kinds: ['skill'] } }); assert.ok(!('tables' in some['preview'].included))
})

test('a row that names a version the owner may not see keeps the table back, also when it was written after the press', async () => {
  await put(w, 'secret-plan@1', { kind: 'knowledge', title: '内部计划', scope: 'restricted', keeper: 'lin' } as Obj)
  await rejects(mei.call('get_version', { ref: 'secret-plan@1' }), 'NOT_FOUND')
  const { id } = await asked(); await change(text, '青釉杯放在上层。', '青釉杯放在上层，见 secret-plan@1。')
  const late = await built(id); assert.deepEqual([late['status'], late['reason']], ['blocked', 'content_changed'])
  const next = await asked(); assert.equal(next['preview'].excluded.mentions_restricted, 1); assert.ok(!('long_texts' in next['preview'].included)); const done = await built(next['id']); assert.equal(done['status'], 'ready')
  assert.deepEqual(manifest(verifyExport(await taken(next['id']), 'studio').files)['texts'].map((x: Obj) => x['ref']), [table])
})

test('a file of one holds the table itself, and after it was erased neither a file nor an export has it', async (t) => {
  const f = await ann.call('request_download', { ref: table }); assert.deepEqual([f.filename, f.media_type, f.content], [`${table}.csv`, 'text/csv', TABLE.replace(',10,', ',12,')]); const g = await ann.call('request_download', { ref: text }); assert.deepEqual([g.filename, g.media_type], [`${text}.md`, 'text/markdown']); assert.match(g.content, /^# 交接/)
  const old = await asked(); await built(old['id']); await owner.confirmed('erase_document', { ref: table })
  // A package made before can no longer be fetched, and is taken away.
  const gone = await owner.call('export_status', { export_id: old['id'] }); assert.deepEqual([gone['status'], gone['reason']], ['blocked', 'content_erased']); await assert.rejects(issueTicket(w.env, 'user_mei', old['id']))
  await t.test('and the page of exports says why', async (u) => { const s = await startTestService(w); u.after(() => s.close()); for (const [lang, says] of [['zh', /所有者彻底删掉了其中的内容/], ['en', /An owner erased something in it for good/]] as const) { const page = main(await (await readerOf(s, lang)('mei')).open('/do/exports')); assert.match(page, says); assert.doesNotMatch(page, /权限或许可变了|Permissions or licenses changed/) } })
  assert.match((await rejects(mei.call('request_download', { ref: table }), 'PRECONDITION')).message, /彻底删除/)
  const now = await asked(); assert.equal(now['preview'].excluded.erased, 1); assert.ok(!('tables' in now['preview'].included)); await built(now['id'])
  await drainOutbox(w.env); assert.deepEqual(await traces(w, 'sk-100234-black'), [])
  // One that was stopped before leaves all the same, so a package with it ends as well.
  const last = await keep('盘点说明', '# 盘点\n\n先数库房里的铜镜。\n'); await lin.call('suspend_version', { ref: last, reason: 'other' }); const with_ = await asked(); assert.equal((await built(with_['id']))['status'], 'ready'); await owner.confirmed('erase_document', { ref: last }); await drainOutbox(w.env)
  assert.equal((await owner.call('export_status', { export_id: with_['id'] }))['status'], 'blocked'); assert.deepEqual(await traces(w, '库房里的铜镜'), [])
})

test('a license that keeps things here keeps them here', async () => {
  const { id } = await asked(); await w.sql(`UPDATE licenses SET can_export=false`); assert.equal((await built(id))['reason'], 'rights_changed')
  await rejects(owner.call('request_export', { scope: 'all' }), 'PRECONDITION'); await w.sql(`UPDATE licenses SET can_export=true`)
})

test('one that was asked for at the same moment as the erase finds the text gone and says so, and no package is made', async () => {
  const ref = await keep('竞争的表', '品名,单价\n抢先的铜铃,1\n', 1); await lin.call('suspend_version', { ref, reason: 'other' })
  const { id } = await asked(), [x] = await w.sql('SELECT frozen FROM exports WHERE export_id=$1', [id]); await owner.confirmed('erase_document', { ref })
  // As if it had been written a moment after the erase had looked for it.
  await w.sql(`UPDATE exports SET status='queued', block_reason=NULL, finished_at=NULL, frozen=$2 WHERE export_id=$1`, [id, JSON.stringify(x!['frozen'])])
  const end = await built(id); assert.deepEqual([end['status'], end['reason']], ['blocked', 'content_erased']); await assert.rejects(issueTicket(w.env, 'user_mei', id)); assert.deepEqual(await traces(w, '抢先的铜铃'), [])
})

test('a mark that may stand in a table holds no export back, and in a title it does as before', async () => {
  const ref = await keep('房间表', '房间,谁能进\n大厅,GUILD-ONLY\n库房,STAFF-ONLY\n', 2), { preview, id } = await asked(); assert.equal(preview.content_problems, 0); assert.equal((await built(id))['status'], 'ready')
  const problems = (content: string, text?: string) => w.env.db.tx({ user: 'user_mei', org: 'studio' }, (tx) => contentProblems(tx, [{ ref, content, ...(text ? { text } : {}) }])); assert.deepEqual(await problems('x', '大厅,GUILD-ONLY'), [])
  assert.deepEqual((await problems('GUILD-ONLY', 'x'))[0]?.rules, ['foreign_org_marker']); assert.ok((await problems('x', `库房,见 {"org":"guild"}`))[0]?.rules.includes('foreign_org_marker')); assert.ok((await problems('x', '密码: Mugo2027!'))[0])
})
