/** The database that was in use is gone. What is left is the people of each organization, and a record without any text that was kept apart. Until every organization has answered, nobody gets in anywhere. */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { Db } from '#core/db.ts'
import { admitFirst, assertAdmitted } from '../../scripts/admission.ts'
import { afterRestore } from '../../scripts/after-restore.ts'
import { dump, paused, restore, withClient } from '../../scripts/backup.ts'
import { keepRecord, readRecord, type Kept } from '../../scripts/compare-old.ts'
import { fill, likeProduction, type Shape } from '../../scripts/synthetic.ts'
import { adminUrl } from '../harness.ts'

const c = new pg.Client({ connectionString: adminUrl }), home = mkdtempSync(join(tmpdir(), 'a2a-alone-')), file = join(home, 'copy.dump'); let p: Shape, copy: string, there: string
const sql = (db: string, text: string): Promise<any[]> => withClient(p.at(db), async (x) => { await x.query('SET session_replication_role=replica'); return (await x.query(text)).rows })
const to = (url: string, db: string) => { const u = new URL(url); u.pathname = `/${db}`; return u.href }
const starts = async () => { const db = new Db(there, 1); try { await assertAdmitted(db, there); return true } catch (e) { assert.match((e as Error).message, /has not been cleared/); return false } finally { await db.close() } }
const run = async (answers: string[], kept?: Kept) => { const said: string[] = [], done = await afterRestore(copy, (l) => said.push(l), async (q) => { said.push(q); return answers.shift() ?? null }, kept); return { done, said: said.join('\n'), unused: answers.length } }
const again = async () => { await c.query(`DROP DATABASE ${p.to} WITH (FORCE)`); await c.query(`CREATE DATABASE ${p.to} OWNER ${p.owner}`); await restore(copy, file); await sql(p.to, `GRANT CONNECT ON DATABASE ${p.to} TO PUBLIC`) }
const status = async (u: string) => (await sql(p.to, `SELECT status FROM memberships WHERE user_id='${u}'`))[0].status

before(async () => {
  await c.connect(); p = await likeProduction(c, adminUrl); copy = to(p.source, p.to); there = to(p.login, p.to); assert.equal(await admitFirst(p.source), 'new')
  await withClient(p.at(p.from), async (x) => { for (const org of ['one', 'two']) await fill(x, { org, people: 6, capabilities: 2, assets: 30, revisions: 2 }) })
  await sql(p.from, `UPDATE memberships SET permissions='{member,maintainer}' WHERE 'owner'=ANY(permissions)`); await sql(p.from, `UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE user_id IN ('user_one-p1','user_one-p2','user_two-p1')`)
  await sql(p.from, `INSERT INTO audit_log(org_id,actor,action,at) SELECT o,'user_x','start',now()-interval '1 hour' FROM unnest('{one,two}'::text[]) o`); await dump(p.source, file); await again()
})
after(async () => { await p?.drop(); await c.end(); rmSync(home, { recursive: true }) })

test('without the old database one yes for all is not enough: one organization that has not answered keeps everything shut, and the check goes on where it stopped', async () => {
  const broke = await run(['ok']); assert.equal(broke.done, false); assert.equal(await starts(), false)
  const half = await run(['ok', 'confirmed', '']); assert.equal(half.done, false); assert.match(half.said, /还有 1 个组织没有确认：演练组织 two。整个库继续关着/); assert.equal(await starts(), false); assert.equal(await paused(copy), 2)
  for (const word of ['yes', 'ok']) assert.equal((await run(['ok', word])).done, false)
  const { done, said, unused } = await run(['ok', 'confirmed']); assert.equal(done, true, said); assert.equal(unused, 0); assert.match(said, /“演练组织 one”（one）已经确认过/); assert.equal(await starts(), true); assert.equal(await paused(copy), 2, 'still for its owners only')
  assert.deepEqual((await sql(p.to, `SELECT detail->>'compared' AS c, detail ? 'record_until' AS r FROM audit_log WHERE action='restore.admitted'`)), [{ c: 'false', r: false }, { c: 'false', r: false }])
})
test('what was confirmed counts for this database and these owners only', async () => {
  const next = join(home, 'next.dump'); await dump(copy, next); await c.query(`DROP DATABASE ${p.to} WITH (FORCE)`); await c.query(`CREATE DATABASE ${p.to} OWNER ${p.owner}`); await restore(copy, next); await sql(p.to, `GRANT CONNECT ON DATABASE ${p.to} TO PUBLIC`)
  assert.equal(await starts(), false); assert.doesNotMatch((await run(['ok', 'confirmed', ''])).said, /已经确认过/)
  await sql(p.to, `UPDATE memberships SET permissions='{member}', epoch=epoch+1 WHERE user_id='user_one-p2'`); assert.doesNotMatch((await run(['ok', '', ''])).said, /已经确认过/, 'other owners than those that were confirmed'); await again()
})
test('a record kept apart takes back what it knows of, has no name and no text, and is not taken for the whole truth', async () => {
  await sql(p.from, `UPDATE memberships SET status='removed', ended_at=now(), epoch=epoch+1 WHERE user_id IN ('user_one-p2','user_one-p4')`); await sql(p.from, `UPDATE asset_versions SET status='suspended' WHERE org_id='one' AND asset_id='a3' AND revision=1`)
  await sql(p.from, `INSERT INTO audit_log(org_id,actor,action) VALUES ('one','user_x','later')`); const text = JSON.stringify(await keepRecord(p.source))
  assert.doesNotMatch(text, /@demo|演练|"alias"|"title"|"text":|postgres(ql)?:/); await sql(p.from, `UPDATE memberships SET status='removed', ended_at=now(), epoch=epoch+1 WHERE user_id='user_two-p4'`)      // after the record: it cannot know
  for (const bad of ['', '{}', text.slice(0, -40), JSON.stringify({ ...JSON.parse(text), rows: { ...JSON.parse(text).rows, grants: undefined } })]) assert.throws(() => readRecord(bad), /不完整/)
  const kept = readRecord(text), half = await run(['again', 'ok', 'confirmed', ''], kept); assert.equal(half.done, false, half.said); assert.equal(await starts(), false)
  assert.deepEqual([await status('user_one-p2'), await status('user_one-p4'), await status('user_two-p4')], ['removed', 'removed', 'active']); assert.match(half.said, /撤销清单写好之后又发生的事，它不知道/)
  const { done, said } = await run(['ok', 'confirmed'], kept); assert.equal(done, true, said); assert.deepEqual((await sql(p.to, `SELECT detail->>'compared' AS c, detail ? 'record_until' AS r FROM audit_log WHERE action='restore.admitted' LIMIT 1`)), [{ c: 'false', r: true }])
  assert.equal((await sql(p.to, `SELECT status FROM asset_versions WHERE org_id='one' AND asset_id='a3' AND revision=1`))[0].status, 'suspended'); await again()
})
test('a record that is older than the copy, or of another service, proves nothing', async () => {
  const kept = readRecord(JSON.stringify(await keepRecord(p.source))), old = structuredClone(kept); old.rows['last']![0]!['at'] = new Date(Date.now() - 90 * 60_000); const no = await run(['ok', 'confirmed', 'confirmed'], old); assert.equal(no.done, false); assert.match(no.said, /不能用撤销清单核对：清单的最后一条记录比恢复出来的库还早/)
  const other = structuredClone(kept); other.rows['first']![0]!['action'] = 'elsewhere'; assert.match((await run(['ok'], other)).said, /不是同一个来源/); assert.match((await run(['ok'], await keepRecord(copy))).said, /从这个库写下的/); assert.equal(await starts(), false)
})
