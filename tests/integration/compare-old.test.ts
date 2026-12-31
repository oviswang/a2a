/** What was taken back after the copy is read from the old database and done again in the copy, before any service may use it. */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { Db } from '#core/db.ts'
import { admitFirst, assertAdmitted } from '../../scripts/admission.ts'
import { afterRestore, owners } from '../../scripts/after-restore.ts'
import { dump, restore, withClient } from '../../scripts/backup.ts'
import { compare, left, NoEvidence, RULES } from '../../scripts/compare-old.ts'
import { eraseAccount, eraseOrg } from '../../scripts/erase.ts'
import { fill, likeProduction, type Shape } from '../../scripts/synthetic.ts'
import { adminUrl } from '../harness.ts'

const c = new pg.Client({ connectionString: adminUrl }), home = mkdtempSync(join(tmpdir(), 'a2a-old-')), file = join(home, 'copy.dump'); let p: Shape, copy: string, there: string
const sql = (db: string, text: string, values: unknown[] = []): Promise<any[]> => withClient(p.at(db), async (x) => { await x.query('SET session_replication_role=replica'); return (await x.query(text, values)).rows })
const to = (url: string, db: string) => { const u = new URL(url); u.pathname = `/${db}`; return u.href }
const starts = async () => { const db = new Db(there, 1); try { await assertAdmitted(db, there); return true } catch (e) { assert.match((e as Error).message, /has not been cleared/); return false } finally { await db.close() } }
const run = async (answers: string[], old: string | undefined = p.source) => { const said: string[] = [], done = await afterRestore(copy, (l) => said.push(l), async (q) => { said.push(q); return answers.shift() ?? null }, old); return { done, said: said.join('\n'), unused: answers.length } }
const again = async () => { await c.query(`DROP DATABASE ${p.to} WITH (FORCE)`); await c.query(`CREATE DATABASE ${p.to} OWNER ${p.owner}`); await restore(copy, file); await sql(p.to, `GRANT CONNECT ON DATABASE ${p.to} TO PUBLIC`) }
const people = async (org: string) => Object.fromEntries((await sql(p.to, 'SELECT user_id, status, permissions FROM memberships WHERE org_id=$1', [org])).map((m) => [m.user_id.replace(`user_${org}-`, ''), m.status === 'active' ? m.permissions.join() : m.status]))
const everything = async (db: string) => { const out: Record<string, unknown> = {}; for (const { n } of await sql(db, `SELECT relname AS n FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'`)) out[n] = (await sql(db, `SELECT count(*)::int AS n, sum(hashtextextended(x::text,0)::numeric)::text AS h FROM "${n}" x`))[0]; return out }

before(async () => {
  await c.connect(); p = await likeProduction(c, adminUrl); copy = to(p.source, p.to); there = to(p.login, p.to); assert.equal(await admitFirst(p.source), 'new')
  await withClient(p.at(p.from), async (x) => { for (const org of ['one', 'two', 'gone']) await fill(x, { org, people: 6, capabilities: 2, assets: 30, revisions: 2 }) })
  await sql(p.from, `UPDATE memberships SET permissions='{member,maintainer}' WHERE 'owner'=ANY(permissions)`); await sql(p.from, `UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE user_id IN ('user_one-p1','user_one-p2','user_two-p1','user_gone-p1')`)
  await sql(p.from, `INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,status,created_by) SELECT org_id,x,x,'{a,b}',true,true,true,true,valid_from,'active',created_by FROM licenses, unnest('{own,narrow}'::text[]) x WHERE org_id='one' AND status='active' LIMIT 2`)
  await sql(p.from, `INSERT INTO grants(org_id,grant_id,asset_id,user_id,actions,purpose,created_by) SELECT 'one',g,'a1','user_one-p5','{read}','x','user_one-p1' FROM unnest('{g1,g2}'::text[]) g`)
  await sql(p.from, `INSERT INTO questions(org_id,question_id,asker_id,task_kind,audience,case_id,created_at,updated_at) SELECT 'one',q,'user_one-p5','k','maintainers',q,now(),now() FROM unnest('{q1,q2}'::text[]) q`)
  await sql(p.from, `INSERT INTO question_events(org_id,question_id,actor_id,action,text,at) SELECT 'one',q,'user_one-p5','asked','SECRET WORDS '||q,now() FROM unnest('{q1,q2}'::text[]) q`)
  await sql(p.from, `INSERT INTO requests(org_id,request_id,asker_id,asker_since,to_id,to_since,text,created_at) SELECT 'one',r,'user_one-p5',now(),'user_one-p1',now(),'SECRET WORDS '||r,now() FROM unnest('{r1,r2}'::text[]) r`)
  await sql(p.from, `INSERT INTO audit_log(org_id,actor,action,at) SELECT o,'user_x','start',now()-interval '1 hour' FROM unnest('{one,two,gone}'::text[]) o`)
  await dump(p.source, file); await again()
})
after(async () => { await p?.drop(); await c.end(); rmSync(home, { recursive: true }) })

test('every rule reads columns that are there, and nothing is different when nothing happened since', async () => {
  const d = await compare(p.source, copy); assert.equal(left(d), 0, JSON.stringify(d)); assert.equal(d.missing, 0); assert.ok(Object.keys(RULES).length > 10)
})
test('no evidence: the same database, one from elsewhere, one that knows less than the copy, one that a service still works on', async () => {
  const no = async (old: string, why: RegExp) => { await assert.rejects(compare(old, copy), (e) => e instanceof NoEvidence && why.test(e.message)); const { done, said } = await run(['ok'], old); assert.equal(done, false); assert.match(said, /不能用旧库核对/); assert.equal(await starts(), false) }
  await no(copy, /同一个数据库/)
  await sql(p.to, `INSERT INTO audit_log(org_id,actor,action,at) VALUES ('one','user_x','later',now()+interval '1 minute')`); await no(p.source, /还早/); await sql(p.to, `DELETE FROM audit_log WHERE action='later'`)
  await sql(p.to, `UPDATE audit_log SET at=at+interval '1 second' WHERE action='start'`); await no(p.source, /不是同一个来源/); await sql(p.to, `UPDATE audit_log SET at=at-interval '1 second' WHERE action='start'`)
  const service = new pg.Client({ connectionString: p.login }); await service.connect(); try { await no(p.source, /还有服务连着/) } finally { await service.end() }
  assert.equal(left(await compare(p.source, copy)), 0)
})
test('everything taken back since is taken back again; nothing is widened, and the old database is never written', async () => {
  const f = p.from
  await sql(f, `UPDATE memberships SET status='removed', ended_at=now(), epoch=epoch+1 WHERE user_id IN ('user_one-p2','user_one-p4','user_gone-p4')`)
  await sql(f, `UPDATE memberships SET permissions='{member}', epoch=epoch+1 WHERE user_id='user_one-p3'`)
  await sql(f, `UPDATE memberships SET permissions='{member}', joined_at=now(), epoch=epoch+2 WHERE user_id='user_two-p2'`)                                  // left and came back
  await sql(f, `UPDATE memberships SET permissions='{member}', epoch=epoch+1 WHERE user_id='user_two-p1'`); await sql(f, `UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE user_id='user_two-p3'`)     // ownership handed over
  await sql(f, `UPDATE memberships SET permissions='{member,maintainer}' WHERE user_id='user_two-p5'`)                                                        // more rights: not repeated
  await sql(f, `UPDATE licenses SET status='revoked' WHERE license_id='own'`); await sql(f, `UPDATE licenses SET purposes='{a}', can_export=false, valid_until=now()+interval '1 day' WHERE license_id='narrow'`)
  await sql(f, `UPDATE grants SET status='revoked' WHERE grant_id='g1'`); await sql(f, `UPDATE asset_versions SET status='suspended' WHERE org_id='one' AND asset_id='a3' AND revision=1`); await sql(f, `UPDATE asset_versions SET first_use_at=now(), held_at=now() WHERE org_id='one' AND asset_id='a4' AND revision=1`)
  await sql(f, `UPDATE orgs SET auto_suggest=false WHERE id='one'`); await sql(p.to, `UPDATE orgs SET auto_suggest=true WHERE id='one'`)
  await sql(f, `UPDATE questions SET status='withdrawn', task_kind='', version=version+1 WHERE question_id='q1'`); await sql(f, `UPDATE question_events SET text=NULL WHERE question_id='q1'`)
  await sql(f, `UPDATE requests SET status='withdrawn', text=NULL, version=version+1 WHERE request_id='r1'`); await sql(p.to, `UPDATE orgs SET ask_colleagues=true WHERE id='one'`)
  await sql(f, `INSERT INTO org_closures(org_id,closure_id,keep_until,backups,requested_by,requested_at) VALUES ('two','c1',now()+interval '9 days','expire_normally','user_two-p3',now())`)
  await sql(f, `INSERT INTO audit_log(org_id,actor,action) VALUES ('one','user_x','later')`)
  await sql(f, `INSERT INTO org_closures(org_id,closure_id,keep_until,backups,requested_by,requested_at) VALUES ('gone','c0',now()-interval '1 day','expire_normally','user_gone-p1',now()-interval '9 days')`); await eraseOrg(p.source, 'gone')
  await eraseAccount(p.source, 'user_one-p6')
  const before = await everything(p.from), copyBefore = await everything(p.to)
  const no = await run(['', 'ok', '']); assert.equal(no.done, false); assert.match(no.said, /按旧库把这 \d+ 项[^]*没有改动[^]*还有没处理完的差别，不能启用/); assert.equal(await starts(), false); assert.deepEqual(await everything(p.to), copyBefore)
  const { done, said, unused } = await run(['again', 'ok']); assert.equal(done, true, said); assert.equal(unused, 0); assert.equal(await starts(), true)
  assert.match(said, /离开的成员：3 项/); assert.match(said, /接手的所有者：1 项/); assert.match(said, /已删除的组织（会整个删除）：1 项/); assert.match(said, /已删除的账号（会再删除一次）：1 项/); assert.doesNotMatch(said, /SECRET|postgres(ql)?:/)
  assert.deepEqual(await everything(p.from), before)
  assert.deepEqual(await people('one'), { p1: 'member,maintainer,owner', p2: 'removed', p3: 'member', p4: 'removed', p5: 'member', p6: 'left', p7: 'removed', p8: 'left' })
  const two = await people('two'); assert.deepEqual([two['p1'], two['p2'], two['p3'], two['p5']], ['member', 'member', 'member,owner', 'member'])
  assert.deepEqual(await sql(p.to, `SELECT license_id, status, purposes, can_read, can_export, valid_until IS NOT NULL AS ends FROM licenses WHERE license_id IN ('own','narrow') ORDER BY 1`), [{ license_id: 'narrow', status: 'active', purposes: ['a'], can_read: true, can_export: false, ends: true }, { license_id: 'own', status: 'revoked', purposes: ['a', 'b'], can_read: true, can_export: true, ends: false }])
  assert.deepEqual((await sql(p.to, `SELECT status FROM grants WHERE grant_id IN ('g1','g2') ORDER BY grant_id`)).map((g) => g.status), ['revoked', 'active']); assert.deepEqual(await sql(p.to, `SELECT status FROM asset_versions WHERE org_id='one' AND asset_id='a3' AND revision=1`), [{ status: 'suspended' }]); assert.deepEqual(await sql(p.to, `SELECT held_at IS NOT NULL AS held FROM asset_versions WHERE org_id='one' AND asset_id='a4' AND revision=1`), [{ held: true }])
  assert.deepEqual((await sql(p.to, 'SELECT text FROM question_events ORDER BY question_id')).map((q) => q.text), [null, 'SECRET WORDS q2']); assert.deepEqual(await sql(p.to, `SELECT auto_suggest FROM orgs WHERE id='one'`), [{ auto_suggest: false }])
  assert.deepEqual(await sql(p.to, 'SELECT status, text FROM requests ORDER BY request_id'), [{ status: 'withdrawn', text: null }, { status: 'waiting', text: 'SECRET WORDS r2' }]); assert.deepEqual(await sql(p.to, `SELECT ask_colleagues FROM orgs WHERE id='one'`), [{ ask_colleagues: false }])
  assert.deepEqual(await sql(p.to, `SELECT 1 FROM orgs WHERE id='gone' UNION ALL SELECT 1 FROM memberships WHERE org_id='gone'`), []); assert.deepEqual(await sql(p.to, `SELECT issuer, verified_email FROM users WHERE id='user_one-p6'`), [{ issuer: 'deleted', verified_email: null }])
  assert.deepEqual(await sql(p.to, `SELECT org_id, status FROM org_closures`), [{ org_id: 'two', status: 'requested' }])
  assert.deepEqual(await sql(p.to, `SELECT org_id, detail->>'compared' AS compared, detail->>'open' AS open, object_ref ~ '^restore:adm_' AS batch FROM audit_log WHERE action='restore.admitted' ORDER BY 1`), ['one', 'two'].map((org_id) => ({ org_id, compared: 'true', open: '0', batch: true })))
  assert.deepEqual(await sql(p.to, `SELECT count(*)::int AS n FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND relrowsecurity AND NOT relforcerowsecurity`), [{ n: 0 }])
})
test('broken off or run twice: nothing is done twice, and a new copy inherits nothing', async () => {
  const at = await everything(p.to), twice = await run(['']); assert.equal(twice.done, false); assert.match(twice.said, /这里都一致/); assert.deepEqual(await everything(p.to), at)
  await again(); assert.equal(await starts(), false); assert.ok(left(await compare(p.source, copy)) > 5); assert.equal((await run(['again'])).done, false, 'the operator went away'); assert.equal(await starts(), false); assert.equal(left(await compare(p.source, copy)), 0)
})
test('the only owner is gone and whoever took over is not in the copy: shut until the operator names a successor', async () => {
  const f = p.from; await again(); await sql(f, `UPDATE memberships SET permissions='{member}' WHERE user_id='user_two-p3'`); await sql(f, `INSERT INTO users(id,issuer,subject,alias) VALUES ('new','i','s','New')`)
  await sql(f, `INSERT INTO memberships(org_id,user_id,alias,permissions) VALUES ('two','new','New','{member,maintainer,owner}')`)
  const no = await run(['again', 'ok']); assert.equal(no.done, false); assert.match(no.said, /接手的人不在这个库里/); assert.match(no.said, /1 位成员不在这个库里/); assert.equal(await starts(), false)
  const n = String((await owners(copy)).findIndex((o) => o.org_id === 'two') + 1)
  const { done, said } = await run([`${n} member`, 'two-p4@demo.invalid', 'member', 'ok', 'again']); assert.equal(done, true, said); assert.match((await people('two'))['p4']!, /owner/); assert.equal((await people('two'))['p1'], 'member'); assert.equal(await starts(), true)
})
