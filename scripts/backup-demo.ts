/**
 * Rehearses a backup and a restore on two throwaway databases, with the same kind of logins as production:
 * an owner that is no superuser, and a service login that owns nothing. Never touches the database in DATABASE_URL.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import pg from 'pg'
import { Db } from '#core/db.ts'
import { newId } from '#core/util.ts'
import { dump, restore } from './backup.ts'
import { readState } from './legacy-import.ts'
import { migrate, pendingMigrations } from './migrate.ts'
import { seedDemo } from './seed.ts'
import { serviceLogin } from './service-login.ts'

const admin = process.env['TEST_DATABASE_URL'] ?? execFileSync('bash', [fileURLToPath(new URL('./pg-local.sh', import.meta.url)), 'start'], { encoding: 'utf8' }).trim()
const tag = newId('x').slice(2, 14).toLowerCase(), owner = `backup_owner_${tag}`, service = `backup_service_${tag}`, from = `backup_from_${tag}`, to = `backup_to_${tag}`
const at = (base: string, db: string, user?: string) => { const u = new URL(base); u.pathname = `/${db}`; if (user) { u.username = user; u.password = tag } return u.toString() }
const ask = async (url: string, sql: string) => { const c = new pg.Client({ connectionString: url }); await c.connect(); try { return (await c.query(sql)).rows } finally { await c.end() } }
const PROTECTION = `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, (SELECT string_agg(p.polname || pg_get_expr(p.polqual, p.polrelid) || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''), ';' ORDER BY p.polname) FROM pg_policy p WHERE p.polrelid=c.oid) AS policies
  FROM pg_class c WHERE relnamespace='public'::regnamespace AND relkind='r' ORDER BY relname COLLATE "C"`
const step = (s: string) => console.log(`✓ ${s}`)

const c = new pg.Client({ connectionString: admin }); await c.connect()
try {
  await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='a2a_app') THEN CREATE ROLE a2a_app NOLOGIN; END IF; END $$`)
  await c.query(`CREATE ROLE ${owner} LOGIN CREATEROLE PASSWORD '${tag}'`); await c.query(`GRANT a2a_app TO ${owner} WITH ADMIN OPTION`)
  for (const db of [from, to]) await c.query(`CREATE DATABASE ${db} OWNER ${owner}`)
  const source = at(admin, from, owner), target = at(admin, to, owner)

  await migrate(source, 'up'); const login = await serviceLogin(source, service)
  const live = new Db(login, 2)
  await live.assertSafeLogin(); await seedDemo(live)
  await live.tx({ user: 'user_mei' }, async (tx) => {
    await tx.run(`INSERT INTO connections(id,user_id,client_id,client_kind,mode) VALUES ('conn_demo','user_mei','client','codex','session')`)
    await tx.run(`INSERT INTO oauth_store(model,id,payload) VALUES ('RefreshToken','SIGN-IN-SECRET','{}')`)
  })
  const before = await readState(login.replace(service, owner).replace(/:[^:@/]+@/, `:${tag}@`)), protection = await ask(source, PROTECTION)
  assert(Object.keys(before).length >= 2); step('表主人不是超级用户，服务登录名不拥有任何表')

  const file = join(mkdtempSync(join(tmpdir(), 'a2a-backup-')), 'demo.dump')
  await dump(source, file)
  assert.equal(statSync(file).mode & 0o777, 0o600); assert.deepEqual(await ask(source, PROTECTION), protection); step('备份完成，原库的行级隔离保持不变')

  await restore(target, file)
  assert.deepEqual(await readState(target), before); step('恢复后组织、数量、正文摘要、许可和可用版本一致')
  assert.deepEqual(await ask(target, PROTECTION), protection); step('恢复后每张表的隔离规则一致')
  const restored = new Db(at(login, to), 2)
  await restored.assertSafeLogin(); assert.deepEqual(await restored.tx({}, pendingMigrations), [])
  const own = await restored.tx({ user: 'user_mei' }, (tx) => tx.rows(`SELECT status FROM connections`)), orgs = await ask(target, 'SELECT bool_and(writes_paused AND exports_paused AND connectors_paused) AS paused FROM orgs')
  assert.deepEqual([own, orgs, await ask(target, 'SELECT id FROM oauth_store')], [[{ status: 'revoked' }], [{ paused: true }], []])
  assert.deepEqual(await restored.tx({ user: 'user_mei' }, (tx) => tx.rows('SELECT 1 FROM asset_versions')), [], 'no organization, no content')
  assert(!readFileSync(file).includes('SIGN-IN-SECRET')); step('恢复后所有连接已撤销，所有组织暂停写入，备份不含登录令牌')
  await Promise.all([live.close(), restored.close()])
} finally {
  for (const db of [from, to]) await c.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`)
  for (const role of [service, owner]) await c.query(`DROP ROLE IF EXISTS ${role}`)
  await c.end()
}
