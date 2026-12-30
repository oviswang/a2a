/** The service starts only on a database that was cleared for it, and a copy never is, whichever way it was made. */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { Db } from '#core/db.ts'
import { admitFirst, admitSame, assertAdmitted, nameOf, standing } from '../../scripts/admission.ts'
import { afterRestore, owners } from '../../scripts/after-restore.ts'
import { dump, restore, withClient } from '../../scripts/backup.ts'
import { fill, likeProduction, type Shape } from '../../scripts/synthetic.ts'
import { adminUrl } from '../harness.ts'

const c = new pg.Client({ connectionString: adminUrl }), home = mkdtempSync(join(tmpdir(), 'a2a-admit-')); let p: Shape, copy: string, there: string
const sql = (db: string, text: string, values: unknown[] = []): Promise<any[]> => withClient(p.at(db), async (x) => (await x.query(text, values)).rows)
const to = (url: string, db: string) => { const u = new URL(url); u.pathname = `/${db}`; return u.href }
/** What main.ts asks before it listens, with the service's own login. */
const starts = async (login: string, name = login) => { const db = new Db(login, 1); try { await assertAdmitted(db, name); return true } catch (e) { assert.match((e as Error).message, /has not been cleared for use/); assert.doesNotMatch((e as Error).message, /postgres(ql)?:|password/i); return false } finally { await db.close() } }
const same = async (url: string, ...answers: string[]) => { const said: string[] = [], ok = await admitSame(url, (l) => said.push(l), async (q) => { said.push(q); return answers.shift() ?? null }); return { ok, said: said.join('\n') } }

before(async () => { await c.connect(); p = await likeProduction(c, adminUrl); copy = to(p.source, p.to); there = to(p.login, p.to) })
after(async () => { await p?.drop(); await c.end(); rmSync(home, { recursive: true }) })

test('a name is the same from inside and outside the host network, and a row fits only one database under one name', () => {
  assert.equal(nameOf('postgresql://u:p@dpg-abc-a.singapore-postgres.render.com/a2a?sslmode=require'), nameOf('postgresql://s:q@dpg-abc-a/a2a')); assert.equal(nameOf('postgres://127.0.0.1:1/x'), nameOf('postgres://localhost/x'))
  assert.notEqual(nameOf('postgres://dpg-abc-a/x'), nameOf('postgres://dpg-abd-a/x')); const row = { batch: 'b', name: 'n/x', cluster: '1/2' }
  assert.deepEqual([standing([row], 'n/x', '1/2'), standing([], 'n/x', '1/2'), standing([row], 'm/x', '1/2'), standing([row], 'n/x', '1/3')], ['fits', 'none', 'copy', 'moved'])
})
test('a new database is cleared while it is made; one with organizations only while a service works on it', async () => {
  assert.equal(await starts(p.login), false, 'nothing was cleared'); assert.equal(await admitFirst(p.source), 'new'); assert.equal(await starts(p.login), true); assert.equal(await admitFirst(p.source), 'fits')
  await withClient(p.at(p.from), async (x) => { await fill(x, { org: 'org', people: 6, capabilities: 2, assets: 30, revisions: 2 }) }); await sql(p.from, 'DELETE FROM database_admissions')
  assert.equal(await admitFirst(p.source, 300), 'none', 'no service: this may be a copy'); assert.equal(await starts(p.login), false)
  const service = new pg.Client({ connectionString: p.login }); setTimeout(() => void service.connect(), 700)
  try { assert.equal(await admitFirst(p.source, 20_000), 'in_use', 'it waits for the service to come back') } finally { await service.end() } assert.equal(await starts(p.login), true)
})
test('the service may read what was cleared and never write it', async () => {
  for (const q of ['INSERT INTO database_admissions SELECT * FROM database_admissions', 'UPDATE database_admissions SET name=name', 'DELETE FROM database_admissions', 'TRUNCATE database_admissions']) await assert.rejects(withClient(p.login, (x) => x.query(q)), /permission denied/, q)
})
test('recovered by the host: the same rows under a new name are refused, and nobody can declare it the one in use', async () => {
  const other = to(p.login.replace('127.0.0.1', 'dpg-new-a').replace('localhost', 'dpg-new-a'), p.from); assert.equal(await starts(p.login, other), false); assert.equal(await starts(p.login), true)
})
test('restored from a file: refused until every owner was confirmed; a check that was broken off clears nothing', async () => {
  const file = join(home, 'copy.dump'); await dump(p.source, file); await restore(copy, file); await sql(p.to, 'GRANT CONNECT ON DATABASE ' + p.to + ' TO PUBLIC')
  assert.deepEqual(await sql(p.to, 'SELECT 1 FROM database_admissions'), []); assert.equal(await starts(there), false); assert.equal(await admitFirst(copy, 300), 'none')
  const run = async (...answers: string[]) => { const said: string[] = [], done = await afterRestore(copy, (l) => said.push(l), async () => answers.shift() ?? null); return { done, said: said.join('\n') } }
  assert.equal((await run()).done, false); assert.equal(await starts(there), false)
  await sql(p.to, `UPDATE orgs SET access_paused=false`); const open = await run('no'); assert.equal(open.done, false); assert.equal(await starts(there), false, 'opened by somebody in between: closed again first')
  const { done, said } = await run('close', 'ok', 'confirmed'); assert.equal(done, true, said); assert.match(said, /已记下核对结果，编号 adm_[0-9a-f]{24}/); assert.equal(await starts(there), true); assert.equal(await starts(p.login), true, 'the database it came from is not touched')
  // The next copy starts from nothing again, whatever was confirmed for this one.
  const again = join(home, 'again.dump'); await dump(copy, again); await c.query(`DROP DATABASE ${p.to} WITH (FORCE)`); await c.query(`CREATE DATABASE ${p.to} OWNER ${p.owner}`); await restore(copy, again); assert.equal(await starts(there), false)
})
test('an owner who had become an ordinary member stays one, and the last owner still needs somebody to take over', async () => {
  const at = async () => Object.fromEntries((await sql(p.to, `SELECT user_id, status, permissions FROM memberships`)).map((m) => [m.user_id, `${m.status} ${m.permissions.join()}`]))
  const all = await owners(copy), last = all.filter((o) => o.org_id === 'org'); assert.ok(last.length > 0); const n = String(all.indexOf(last[0]!) + 1), said: string[] = []
  const answers = last.length > 1 ? [`${n} member`, 'remove', `${n} member`, 'member', 'ok', 'confirmed'] : [`${n} member`, '', `${n} member`, 'org-p3@demo.invalid', 'member', 'ok', 'confirmed']
  assert.equal(await afterRestore(copy, (l) => said.push(l), async (q) => { said.push(q); return answers.shift() ?? null }), true, said.join('\n')); const now = await at(), who = now[last[0]!.user_id]!; assert.match(who, /^active /); assert.doesNotMatch(who, /owner/)
  assert.ok((await owners(copy)).some((o) => o.org_id === 'org')); assert.deepEqual((await sql(p.to, `SELECT actor FROM audit_log WHERE action='member.permissions' AND object_ref=$1`, [`user:${last[0]!.user_id}`])).map((r) => r.actor), ['operator'])
})
test('after an update of PostgreSQL the operator says that it is the same database; for one under another name that is not possible', async () => {
  await sql(p.from, `UPDATE database_admissions SET cluster='1/2'`); assert.equal(await starts(p.login), false); assert.equal((await same(p.source, '')).ok, false); assert.equal((await same(p.source, 'yes')).ok, false); assert.equal(await starts(p.login), false)
  assert.equal((await same(p.source, 'same')).ok, true); assert.equal(await starts(p.login), true); assert.match((await same(p.source)).said, /什么都没有改动/)
  await sql(p.from, `UPDATE database_admissions SET name='elsewhere/'||name`); const no = await same(p.source, 'same'); assert.equal(no.ok, false); assert.match(no.said, /after-restore/); assert.equal(await starts(p.login), false)
})
