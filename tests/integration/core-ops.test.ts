/** Logins, start-up refusals, backup rehearsal and the acceptance record. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import pg from 'pg'
import { Db } from '#core/db.ts'
import { devJwks } from '#service/config.ts'
import { newId } from '#core/util.ts'
import { claimed, idsOf, outcomes, why } from '../../scripts/acceptance-cases.ts'
import { dump, restore, withClient } from '../../scripts/backup.ts'
import { admitSame } from '../../scripts/admission.ts'
import { serviceLogin } from '../../scripts/service-login.ts'
import { migrate, pendingMigrations } from '../../scripts/migrate.ts'
import { fill, likeProduction } from '../../scripts/synthetic.ts'
import { Browser } from '#service/testing.ts'
import { adminUrl, startService, world } from '../harness.ts'

const w = await world(), root = new URL('../..', import.meta.url).pathname
const role = (kind: string) => `t_${kind}_${newId('x').slice(2, 12).toLowerCase()}`

test('the service login owns nothing, sees nothing on its own, and works; the table owner is refused', async (t) => {
  const name = role('service'), owner = role('owner')
  t.after(async () => { for (const r of [name, owner]) { await w.sql(`REASSIGN OWNED BY ${r} TO CURRENT_USER`); await w.sql(`DROP OWNED BY ${r}`); await w.sql(`DROP ROLE ${r}`) } })
  const old = await serviceLogin(w.url, name), url = await serviceLogin(w.url, name)            // the second call only changes the password
  const db = new Db(url, 1); await db.assertSafeLogin()
  await assert.rejects(db.pool.query('SELECT 1 FROM asset_versions'), /permission denied/); await assert.rejects(db.pool.query('ALTER TABLE asset_versions DISABLE ROW LEVEL SECURITY'), /must be owner/)
  assert.equal((await db.tx({ user: 'user_mei', org: 'studio' }, (tx) => tx.rows('SELECT 1 FROM asset_versions LIMIT 1'))).length, 1)
  assert.equal((await w.sql('SELECT rolpassword LIKE $2 AS hashed FROM pg_authid WHERE rolname=$1', [name, 'SCRAM-SHA-256$%']))[0].hashed, true)
  assert.notEqual(old, url)
  // A hosted owner may create roles without being allowed to create databases. It can still change the password.
  const maker = role('maker'), made = role('made')
  t.after(async () => { for (const r of [made, maker]) { await w.sql(`DROP OWNED BY ${r}`); await w.sql(`DROP ROLE ${r}`) } })
  await w.sql(`CREATE ROLE ${maker} LOGIN CREATEROLE PASSWORD 'x'`); await w.sql(`GRANT a2a_app, a2a_desk TO ${maker} WITH ADMIN OPTION`)
  const by = new URL(w.url); by.username = maker; by.password = 'x'
  await serviceLogin(by.toString(), made); const again = new Db(await serviceLogin(by.toString(), made), 1); await again.assertSafeLogin(); await again.close()
  await w.sql(`ALTER ROLE ${made} CREATEDB`); await assert.rejects(serviceLogin(by.toString(), made), /more rights/)
  // Like Render's own login: no superuser and no BYPASSRLS, but it made the tables.
  await w.sql(`CREATE ROLE ${owner} LOGIN PASSWORD 'x'`); await w.sql(`GRANT a2a_app TO ${owner}`); await w.sql(`ALTER TABLE asset_versions OWNER TO ${owner}`)
  const as = new URL(w.url); as.username = owner; as.password = 'x'
  const own = new Db(as.toString(), 1); await assert.rejects(own.assertSafeLogin(), /bypass row level security/)
  await w.sql(`GRANT ${owner} TO ${name}`); await assert.rejects(db.assertSafeLogin(), /bypass row level security/)
  await w.sql(`REVOKE ${owner} FROM ${name}`); await w.sql(`ALTER TABLE asset_versions OWNER TO CURRENT_USER`); await db.assertSafeLogin()
  await w.sql(`ALTER ROLE ${owner} BYPASSRLS`); await w.sql(`GRANT ${owner} TO ${name}`); await assert.rejects(db.assertSafeLogin(), /bypass row level security/, 'it could switch to a role that skips the policies')
  await w.sql(`REVOKE ${owner} FROM ${name}`); await w.sql(`ALTER ROLE ${owner} NOBYPASSRLS`); await w.sql(`ALTER TABLE asset_versions OWNER TO ${owner}`)
  await Promise.all([db.close(), own.close()])

  const PROD = { NODE_ENV: 'production', DATABASE_URL: url, APP_ORIGIN: 'https://a2a.fun', OIDC_ISSUER: 'https://login.a2a.fun', OIDC_CLIENT_ID: 'a2a', OIDC_CLIENT_SECRET: 's'.repeat(40), OBJECT_STORE: 'file:///tmp/none', CONNECTOR_MASTER_KEY: 'k'.repeat(40), COOKIE_KEYS: 'c'.repeat(40), OAUTH_JWKS: JSON.stringify(devJwks()), ORG_CREATION: 'closed', TOOL_LIST: 'full', ORG_LEARNING: 'on', TRUST_PROXY_HOPS: '1', PORT: '0' }
  const { NODE_ENV: _, ...forgotten } = { ...PROD, DATABASE_URL: as.toString() }
  const refused = startService(forgotten); assert.equal(await refused.exit, 1); assert.match(refused.output(), /bypass row level security/)
  await w.sql(`ALTER TABLE asset_versions OWNER TO CURRENT_USER`)
  const copy = startService(PROD); assert.equal(await copy.exit, 1); assert.match(copy.output(), /has not been cleared for use/)
  assert.equal(await admitSame(w.url, () => {}, async () => 'same'), true)
  const ok = startService(PROD); await ok.started(); ok.p.kill('SIGTERM'); assert.equal(await ok.exit, 0)
})

test('the service does not start on a database that is missing migrations', async () => {
  const [row] = await w.sql(`DELETE FROM schema_migrations WHERE name='018_core' RETURNING name, digest`)
  const behind = startService({ DATABASE_URL: w.url, DEV_LOGIN: '1', PORT: '0' })
  assert.equal(await behind.exit, 1); assert.match(behind.output(), /missing migrations: 018_core/)
  await w.sql('INSERT INTO schema_migrations(name,digest) VALUES ($1,$2)', [row.name, row.digest])        // the structure is still there
})

test('the demo sign-in cannot be reached from another machine', async (t) => {
  // Some sandboxes do not let a program list the network interfaces. Then there is no address to try, which proves nothing either way.
  let outside: string | undefined, unknown = 'this machine has no other address to try'
  try { outside = Object.values(networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address } catch (e) { unknown = `this machine does not let a program list its network interfaces (${(e as { code?: string }).code ?? (e as Error).message}), so there is no address to try` }
  const fresh = await world(), dev = startService({ DATABASE_URL: fresh.url, DEV_LOGIN: '1', PORT: '0' })
  t.after(() => { dev.p.kill('SIGTERM') })
  const p = await dev.started()
  assert.equal((await fetch(`http://127.0.0.1:${p}/healthz`)).status, 200)
  if (!outside) return t.skip(unknown)
  await assert.rejects(fetch(`http://${outside}:${p}/healthz`, { headers: { host: `127.0.0.1:${p}` } }))
})

test('the service starts with the team named and no receiver for alerts, and with neither; no address is written down', async (t) => {
  const free = createServer(); await new Promise<void>((done) => free.listen(0, '127.0.0.1', done)); const port = String((free.address() as AddressInfo).port), origin = `http://127.0.0.1:${port}`; await new Promise((done) => free.close(done))
  const w = await world(), base = { DATABASE_URL: w.url, DEV_LOGIN: '1', PORT: port, APP_ORIGIN: origin }, page = async (env: Record<string, string>) => {
    const p = startService(env); t.after(() => { p.p.kill('SIGTERM') }); await p.started(); const b = new Browser(origin); await b.signedIn(await b.open('/signed-in'), 'mei'); const { status, text } = await b.open('/do/team'); p.p.kill('SIGTERM'); await p.exit; return [status, text.includes('c'.repeat(40)), /demo\.invalid/.test(p.output() + text)]
  }
  assert.deepEqual(await page({ ...base, PLATFORM_FEEDBACK: 'on', TEAM_EMAILS: 'mei@demo.invalid', RENDER_GIT_COMMIT: 'c'.repeat(40) }), [200, true, false]); assert.deepEqual(await page(base), [404, false, false])
})

test('migration 018 can be taken back and applied again', async () => {
  const fresh = await world(), shape = async () => JSON.stringify(await fresh.sql(`SELECT column_name AS n FROM information_schema.columns WHERE table_name='confirmations' UNION ALL SELECT proname FROM pg_proc WHERE pronamespace='public'::regnamespace UNION ALL SELECT grantee||privilege_type FROM information_schema.role_table_grants WHERE table_name='schema_migrations' ORDER BY 1`)), before = await shape()
  const later = (await migrate(fresh.url, 'status')).filter((l) => l.split(' ')[1]! >= '018').length
  await migrate(fresh.url, 'down', later); assert.notEqual(await shape(), before)
  await migrate(fresh.url, 'up'); assert.equal(await shape(), before)
})

test('a backup taken by an ordinary table owner restores completely, with every connection cut', async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ['scripts/backup-demo.ts'], { cwd: root, env: { ...process.env, TEST_DATABASE_URL: adminUrl } })
  assert.equal(stdout.match(/^✓/gm)?.length, 5, stdout)
})

test('a backup taken by a superuser is cut off just the same when an ordinary owner restores it', async (t) => {
  await w.connect('mei')
  const owner = role('restorer'), target = role('restored'), file = join(mkdtempSync(join(tmpdir(), 'a2a-dump-')), 'x.dump'), to = new URL(w.url); to.pathname = `/${target}`
  t.after(async () => { rmSync(dirname(file), { recursive: true }); await w.sql(`DROP DATABASE IF EXISTS ${target} WITH (FORCE)`); await w.sql(`DROP ROLE ${owner}`) })
  await w.sql(`CREATE ROLE ${owner} LOGIN PASSWORD 'x'`); await w.sql(`GRANT a2a_app, a2a_desk TO ${owner} WITH ADMIN OPTION`); await w.sql(`CREATE DATABASE ${target} OWNER ${owner}`)
  await dump(w.url, file)
  const as = new URL(to); as.username = owner; as.password = 'x'; await restore(as.toString(), file)
  const db = new Db(to.toString(), 1), ask = async (sql: string) => (await db.pool.query(sql)).rows
  assert.deepEqual([await ask('SELECT DISTINCT status FROM connections'), await ask('SELECT DISTINCT writes_paused, access_paused FROM orgs'), await ask('SELECT DISTINCT relforcerowsecurity AS forced FROM pg_class WHERE relrowsecurity')], [[{ status: 'revoked' }], [{ writes_paused: true, access_paused: true }], [{ forced: true }]])
  await db.close()
})

test('a backup from before the newest migrations is brought up to date and locked, and a restore that stops midway says so', async (t) => {
  const old = await world(), file = join(mkdtempSync(join(tmpdir(), 'a2a-dump-')), 'x.dump'), names = [role('older'), role('broken')]
  t.after(async () => { rmSync(dirname(file), { recursive: true }); for (const n of names) await w.sql(`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`) })
  const empty = async (n: string) => { await w.sql(`CREATE DATABASE ${n}`); const u = new URL(w.url); u.pathname = `/${n}`; return u.toString() }
  await old.connect('mei')
  await migrate(old.url, 'down', (await old.sql(`SELECT 1 FROM schema_migrations WHERE name>='022'`)).length)       // access_paused is not there yet
  await dump(old.url, file)
  const to = await empty(names[0]!); await restore(to, file)
  const db = new Db(to, 1), ask = async (sql: string) => (await db.pool.query(sql)).rows
  assert.deepEqual(await db.tx({}, pendingMigrations), [])
  assert.deepEqual([await ask('SELECT DISTINCT status FROM connections'), await ask('SELECT DISTINCT access_paused AND writes_paused AND exports_paused AND connectors_paused AS shut FROM orgs'), await ask('SELECT DISTINCT relforcerowsecurity AS forced FROM pg_class WHERE relrowsecurity')], [[{ status: 'revoked' }], [{ shut: true }], [{ forced: true }]])
  await db.close()

  await old.sql(`UPDATE schema_migrations SET digest='other' WHERE name=(SELECT min(name) FROM schema_migrations)`); rmSync(file)
  await dump(old.url, file)
  await assert.rejects(restore(await empty(names[1]!), file), /changed after it was applied[\s\S]*NOT safe to use[\s\S]*Delete it/)
})

test('a backup of any older structure, restored by an owner that is no superuser, ends with every organization paused and nothing open; if not, it says so', async (t) => {
  const admin = new pg.Client({ connectionString: adminUrl }); await admin.connect()
  const p = await likeProduction(admin, adminUrl), folder = mkdtempSync(join(tmpdir(), 'a2a-dump-')), target = new URL(p.source); target.pathname = `/${p.to}`
  t.after(async () => { rmSync(folder, { recursive: true }); await p.drop(); await admin.end() })
  const at = (db: string, sql: string) => withClient(p.at(db), async (c) => (await c.query(sql)).rows)
  const again = async () => { await admin.query(`DROP DATABASE ${p.to} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${p.to} OWNER ${p.owner}`) }
  await withClient(p.at(p.from), async (c) => {
    for (const org of ['one', 'two']) {
      await fill(c, { org, people: 3, capabilities: 2, assets: 30, revisions: 1, receipts: 5 })
      await c.query(`INSERT INTO connections(id,user_id,client_id,client_kind,mode) VALUES ('conn_${org}','user_${org}-p1','cl','codex','session')`)
      await c.query(`INSERT INTO invitations(org_id,invitation_id,org_name,inviter_alias,target_email,expires_at,created_by) VALUES ('${org}','inv_${org}','${org}','p1','someone@demo.invalid',now()+interval '3 days','user_${org}-p1')`)
    }
  })
  // What the last lines of a restore promise, read with rights that no rule narrows.
  const left = async () => (await at(p.to, `SELECT (SELECT count(*)::int FROM orgs WHERE access_paused AND writes_paused AND exports_paused AND connectors_paused) AS shut, (SELECT count(*)::int FROM orgs) AS orgs,
    (SELECT array_agg(DISTINCT status) FROM invitations) AS invitations, (SELECT array_agg(DISTINCT status) FROM connections) AS connections, (SELECT count(*)::int FROM connector_grants WHERE status='active') AS business,
    (SELECT bool_and(relforcerowsecurity) FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND relrowsecurity) AS forced`))[0]
  // The newest structure, the one just before the rule that lets a copy be read, the one of the release that was live when this was found, and one without access_paused.
  for (const last of [undefined, '039_upkeep', '035_search_letters', '021_business']) {
    if (last) await migrate(p.source, 'down', (await at(p.from, `SELECT count(*)::int AS n FROM schema_migrations WHERE name>'${last}'`))[0]!['n'])
    const file = join(folder, `${last ?? 'newest'}.dump`); await dump(p.source, file); await again(); await restore(target.href, file)
    assert.deepEqual(await left(), { shut: 2, orgs: 2, invitations: ['revoked'], connections: ['revoked'], business: 0, forced: true }, last ?? 'newest')
  }
  // Something in the copy that lets the changes pass by without a word, as the forgotten rule did.
  await migrate(p.source, 'up'); await at(p.from, `CREATE FUNCTION pass_by() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END'`)
  for (const [table, says] of [['orgs', /2 organizations are not paused/], ['invitations', /2 invitations can still be used/]] as const) {
    await at(p.from, `CREATE TRIGGER pass_by BEFORE UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION pass_by()`)
    const file = join(folder, `${table}.dump`); await dump(p.source, file); await again()
    await assert.rejects(restore(target.href, file), (e: Error) => says.test(e.message) && /NOT safe to use/.test(e.message))
    const { status, stderr, stdout } = await again().then(() => promisify(execFile)(process.execPath, ['scripts/backup.ts', 'restore', file], { cwd: root, env: { ...process.env, MIGRATE_DATABASE_URL: target.href } }).then((r) => ({ ...r, status: 0 }), (r) => ({ ...r, status: r.code })))
    assert.deepEqual([status, says.test(stderr), stdout], [1, true, ''])
    await at(p.from, `DROP TRIGGER pass_by ON ${table}`)
  }
})

test('acceptance: a crashed file, a missing result or any failure fails every case it claims', () => {
  // Written with TEST so that the runner does not take these lines for claims of this file.
  const sources = Object.fromEntries(Object.entries({ 'a.test.ts': `TEST('[S01][S05] one', f)\nTEST('no id', f)`, 'b.test.ts': "for (const n of x) TEST(`[C02] ${n}: two`, f)\nTEST('[S01] three', f)", 'c.test.ts': `TEST("[N03] four", f)\nTEST('[N03] five', f)` }).map(([f, text]) => [f, text.replaceAll('TEST(', 'test(')])) as Record<'a.test.ts' | 'b.test.ts' | 'c.test.ts', string>
  assert.deepEqual([claimed(sources['a.test.ts']), claimed(sources['b.test.ts']), idsOf('[S01][S05] one'), idsOf('not first [S01]')], [['S01', 'S05'], ['C02', 'S01'], ['S01', 'S05'], []])
  const pass = (file: string, name: string) => ({ ok: true, file, name }), all = [pass('a.test.ts', '[S01][S05] one'), pass('b.test.ts', '[C02] x: two'), pass('b.test.ts', '[C02] y: two'), pass('b.test.ts', '[S01] three'), pass('c.test.ts', '[N03] four'), pass('c.test.ts', '[N03] five')]
  const verdict = (tests: typeof all, crashed: Parameters<typeof outcomes>[2] = []) => Object.fromEntries([...outcomes(sources, tests, crashed)].map(([id, t]) => [id, t.every((x) => x.ok)]).sort())
  assert.deepEqual(verdict(all), { C02: true, N03: true, S01: true, S05: true })
  assert.deepEqual(verdict(all.filter((t) => t.file !== 'b.test.ts'), [{ ok: false, file: 'b.test.ts', name: 'b' }]), { C02: false, N03: true, S01: false, S05: true })
  assert.deepEqual(verdict(all.slice(0, -1)), { C02: true, N03: false, S01: true, S05: true })
  assert.equal(why({ cause: { message: 'connect failed postgresql://user:secret@db/x now\nsecond line' } }), 'connect failed <url> now')
  assert.equal(why(new Error('x'.repeat(500))).length, 160)
})
