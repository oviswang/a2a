/**
 * The restore rehearsal as the operator runs it, `scripts/operator.sh rehearse-restore`, against a made-up production with the same kind of logins,
 * and broken off at every stage. A2A_REHEARSAL=full uses the size of a large organization and prints what the operator would see.
 */
import test, { after, afterEach, before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { Db } from '#core/db.ts'
import { answerReports, viewChosen } from '#domain/desk.ts'
import { startTestService } from '#service/testing.ts'
import { dump, READING, restore, withClient } from '../../scripts/backup.ts'
import { migrate } from '../../scripts/migrate.ts'
import { serviceLogin } from '../../scripts/service-login.ts'
import { fill, likeProduction, type Shape } from '../../scripts/synthetic.ts'
import { adminUrl, World } from '../harness.ts'

const root = new URL('../..', import.meta.url).pathname, full = process.env['A2A_REHEARSAL'] === 'full', home = mkdtempSync(join(tmpdir(), 'a2a-drill-home-'))
const c = new pg.Client({ connectionString: adminUrl }); let p: Shape
const sql = async (q: string, params: unknown[] = []) => withClient(p.at(p.from), async (x) => (await x.query(q, params)).rows)
/** Everything that would show that somebody changed something: each row with its version stamp, and the shape and rules of every table. */
const fingerprint = async () => {
  const tables = (await sql(`SELECT relname AS n FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' ORDER BY 1`)).map((r) => r.n), rows: unknown[] = []
  for (const t of tables) rows.push(await sql(`SELECT '${t}' AS t, count(*)::int AS n, sum(hashtextextended(x.xmin::text||x::text,0)::numeric)::text AS h FROM "${t}" x`))
  return JSON.stringify([rows, await sql(`SELECT oid::int, xmin::text, relname, relrowsecurity, relforcerowsecurity, relacl::text FROM pg_class WHERE relnamespace='public'::regnamespace ORDER BY 1`), await sql('SELECT oid::int, xmin::text FROM pg_policy ORDER BY 1')])
}

before(async () => {
  await c.connect(); p = await likeProduction(c, adminUrl)
  await withClient(p.at(p.from), async (x) => {
    await fill(x, full ? { org: 'large', people: 40, capabilities: 60, assets: 1020, revisions: 5, receipts: 2000 } : { org: 'large', people: 6, capabilities: 4, assets: 60, revisions: 2, receipts: 20 })
    for (const org of ['one', 'two']) await fill(x, { org, people: 4, capabilities: full ? 12 : 2, assets: full ? 102 : 30, revisions: full ? 5 : 1, receipts: 5 })
    // What is open while the copy is made: a connection, a session in it, something waiting for approval, a sign-in, an export and a job.
    await x.query(`INSERT INTO connections(id,user_id,client_id,client_kind,mode,bound_org,bound_membership_epoch) VALUES ('conn_open','user_large-p3','cl','codex','single_org','large',1), ('conn_owner','user_large-p1','cl','codex','session',NULL,NULL)`)
    await x.query(`INSERT INTO contexts(id,token_hash,connection_id,user_id,org_id,connection_epoch,membership_epoch,channel,expires_at) VALUES ('ctx','h','conn_owner','user_large-p1','large',1,1,'adapter',now()+interval '1 day')`)
    await x.query(`INSERT INTO confirmations(id,org_id,user_id,connection_id,connection_epoch,membership_epoch,action,payload,digest,expires_at) VALUES ('intent','large','user_large-p1','conn_owner',1,1,'commit_share','{}','d',now()+interval '10 minutes')`)
    await x.query(`INSERT INTO oauth_store(model,id,payload) VALUES ('RefreshToken','SIGN-IN-SECRET','{}')`); await x.query(`INSERT INTO web_sessions(token_hash,user_id,csrf,expires_at) VALUES ('h','user_large-p1','c',now()+interval '1 day')`)
    await x.query(`INSERT INTO exports(org_id,export_id,requested_by,connection_id,scope,status,rights_epoch,membership_epoch,expires_at) VALUES ('large','exp','user_large-p1','conn_owner','{}','queued',1,1,now()+interval '1 day')`)
    await x.query(`INSERT INTO outbox(org_id,topic,event_key) VALUES ('large','export.build','exp'), ('one','impact.rebuild','x')`)
    // What only the person concerned may read, also about somebody else's organization and from before any organization was chosen.
    await x.query(`INSERT INTO attention_told(org_id,user_id,told_at) VALUES ('large','user_large-p1',now()), ('large','user_large-p2',now()), ('one','user_one-p1',now())`)
    await x.query(`INSERT INTO idempotency(actor,org_id,client,operation,key,digest) VALUES ('user_large-p1','large','c','report_use','k','d'), ('user_large-p1','','c','create_org','k','d')`)
    // What two people told the A2A.FUN team. Its words do not come back.
    await x.query(`INSERT INTO platform_reports(report_id,user_id,from_org,kind,text,expected,client_kind,created_at) VALUES ('rep_1','user_large-p2','large','problem','WORDS TO THE TEAM','EXPECTED WORDS','codex',now()), ('rep_2','user_one-p1','one','security','WORDS TO THE TEAM',NULL,'codex',now())`)
    await x.query(`INSERT INTO platform_report_events(report_id,what,note,at) VALUES ('rep_1','more_needed','NOTE OF THE TEAM',now())`)
    for (const [id, status] of [['waits', 'pending'], ['agreed', 'confirmed']]) await x.query(`INSERT INTO confirmations(id,org_id,user_id,connection_id,connection_epoch,membership_epoch,action,payload,preview,digest,status,expires_at) VALUES ($1,'large','user_large-p1','conn_owner',1,1,'send_platform_feedback','{"text":"WORDS NOT SENT YET"}','{"text":"WORDS NOT SENT YET"}','d',$2,now()+interval '1 day')`, [id, status])
    await x.query('ANALYZE')
  })
  // Nothing may be installed or looked up from here.
  for (const [name, does] of [['npm', 'exit 0'], ['curl', 'echo 192.0.2.7'], ['sudo', 'exit 1'], ['apt-get', 'exit 1'], ['git', '[ "$1" != ls-tree ] || ls -d db/migrations/*']] as const) { writeFileSync(join(home, name), `#!/bin/sh\n${does}\n`); chmodSync(join(home, name), 0o755) }
})
after(async () => { await p?.drop(); await c.end(); rmSync(home, { recursive: true }) })

const running = new Set<ChildProcess>()
const mine = () => readdirSync('/tmp').filter((n) => n.startsWith('a2a-rehearsal.') && pids.has(n.split('.')[1]!)).map((n) => join('/tmp', n))
const pids = new Set<string>()
/** Starts the command the way a terminal does: a process group of its own, the pasted line on its input. */
function rehearse(paste = `${p.source}?sslmode=disable`, command = 'rehearse-restore') {
  const s = spawn('bash', ['scripts/operator.sh', command], { cwd: root, detached: true, env: { PATH: `${home}:${process.env['PATH']}`, HOME: home, LANG: 'C.UTF-8' } }); let said = ''
  for (const o of [s.stdout, s.stderr]) o.on('data', (d) => { said += d })
  s.stdin.end(`\n${paste}\n`); running.add(s); pids.add(String(s.pid))
  const ended = new Promise<number | null>((done) => s.on('close', (code) => { running.delete(s); done(code) }))
  return { s, said: () => said, ended, folder: () => mine()[0] }
}
afterEach(() => { for (const s of running) try { process.kill(-s.pid!, 'SIGKILL') } catch { /* already gone */ } })
const until = async (what: () => unknown, ms = 30_000) => { for (const end = Date.now() + ms; !await what();) { assert(Date.now() < end, 'waited too long'); await new Promise((r) => setTimeout(r, 20)) } }
/** No folder, no server and no copy left of what these runs started, and nobody still connected to production. */
const nothingLeft = async () => {
  assert.deepEqual(mine(), [])
  await until(async () => (await c.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=$1 AND usename=$2', [p.from, p.owner])).rows[0].n === 0, 5000)
}

test('the operator rehearses a restore with one command: every check passes, production is only read, and nothing stays behind', async () => {
  const before = await fingerprint(), r = rehearse(), code = await r.ended, said = r.said()
  if (full) console.log(said)
  assert.equal(code, 0, said); assert.doesNotMatch(said, /✗/); assert.match(said, /✓ 全部通过/)
  for (const line of [/张表的行数与备份时的生产库相同/, /张表逐行内容相同/, /撤销、停用、有效版本和在途任务的数量相同/, /业务结果和成本的合计相同/, /没有指定组织时，\d+ 张受保护的表都读不到内容（其中 \d+ 张有内容/, /没用过的邀请全部作废，业务连接逐个暂停/, /权限与这份代码新建的库相同/, /逐个进入 3 个组织/, /✓ 其中 4 张表只有本人能读，逐个以本人身份读过：自己的都在，别人的读不到/, /恢复前的 2 个连接全部失效/, /所有者重新登录后可以进入/, /其他成员重新登录后，核对完之前进不去/,
    /已移除或离开的人重新登录后也进不去/, /旧的登录会话和令牌不在备份里/, /所有组织都已暂停/, /排队中的后台任务 2/, /未完成的导出 1/, /已撤销的许可 3/, /核对用时/, /最新一条记录比它早/, /备份和临时数据库已删除/, /把刚才加入的 IP 从数据库的网络访问设置里删掉/]) assert.match(said, line)
  // Counts and times only: no address, password, organization, person, title or amount.
  for (const secret of [new URL(p.source).password, p.owner, p.from, 'large', 'user_', '演练组织', '要点', '45600', '91201', 'SIGN-IN-SECRET', 'WORDS', 'NOTE OF', '127.0.0.1']) assert(!said.includes(secret), secret)
  assert.equal(await fingerprint(), before, 'production is as it was, down to the version stamp of each row')
  await nothingLeft()
})

test('no connection a rehearsal opens can write to production, and only the owner itself can read across organizations', async () => {
  await withClient(p.source, async (x) => {
    for (const q of [`UPDATE orgs SET name='x'`, 'ALTER TABLE orgs NO FORCE ROW LEVEL SECURITY', 'CREATE TABLE y()', `SELECT app_org() FROM orgs FOR UPDATE`]) await assert.rejects(x.query(q), /read-only transaction/, q)
    assert.equal((await x.query('SELECT count(DISTINCT org_id)::int AS n FROM grants')).rows[0].n, 3)
  }, READING)
  const seen = (url: string, q: string, options?: string) => withClient(url, async (x) => (await x.query(q)).rows[0].n, options), every = 'SELECT count(*)::int AS n FROM grants'
  assert.equal(await seen(p.source, every), 0, 'the owner sees nothing without saying that this is a copy')
  const db = new Db(p.login, 1)
  assert.equal((await db.tx({}, async (tx) => { await tx.run(`SELECT set_config('a2a.backup','on',true)`); return tx.one(every) }))!['n'], 0, 'the service cannot say it')
  await db.close()
  // Inside a function that runs with the owner's rights, the session is still the service's.
  await withClient(p.source, (x) => x.query(`CREATE FUNCTION probe() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS 'SELECT count(*) FROM grants'`))
  try { await withClient(p.login, async (x) => { await x.query('SET ROLE a2a_app'); assert.equal(Number((await x.query('SELECT probe() AS n')).rows[0].n), 0) }, '-c a2a.backup=on') } finally { await withClient(p.source, (x) => x.query('DROP FUNCTION probe()')) }
  assert.deepEqual(await sql(`SELECT relname FROM pg_class t WHERE relnamespace='public'::regnamespace AND relkind='r' AND relrowsecurity AND NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid=t.oid AND polname='backup_read')`), [], 'a new protected table calls isolate() or allow_backup()')
})

test('restored on a new server, which knows none of the roles: the words to the team are gone, and its page works for a new login of the service', async (t) => {
  const folder = mkdtempSync('/tmp/a2a-new-'), port = await new Promise<number>((done) => { const x = createServer().listen(0, '127.0.0.1', () => { const { port } = x.address() as AddressInfo; x.close(() => done(port)) }) })
  const pgLocal = (what: string) => execFileSync('bash', ['scripts/pg-local.sh', what], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, A2A_PG_DIR: join(folder, 'pg'), A2A_PG_PORT: String(port) } }).trim()
  chmodSync(folder, 0o711); t.after(() => { pgLocal('stop'); rmSync(folder, { recursive: true, force: true }) })
  const admin = new URL(pgLocal('start')), at = (user: string) => { const u = new URL(admin); u.username = user; u.pathname = '/again'; return u.href }, file = join(folder, 'copy.dump')
  await withClient(admin.href, async (x) => { await x.query(`CREATE ROLE ${p.owner} LOGIN CREATEROLE`); await x.query(`CREATE DATABASE again OWNER ${p.owner}`) }); await dump(p.source, file); assert.equal(await restore(at(p.owner), file), 3)
  const rows = await withClient(at('postgres'), async (x) => [(await x.query('SELECT report_id, text, expected FROM platform_reports ORDER BY 1')).rows, (await x.query('SELECT what, note FROM platform_report_events')).rows])
  assert.deepEqual(rows, [[{ report_id: 'rep_1', text: null, expected: null }, { report_id: 'rep_2', text: null, expected: null }], [{ what: 'more_needed', note: null }]])
  assert.deepEqual(await withClient(at('postgres'), async (x) => (await x.query(`SELECT id, status, payload, preview, expires_at<=now() AS over FROM confirmations WHERE action='send_platform_feedback' ORDER BY 1`)).rows), ['agreed', 'waits'].map((id) => ({ id, status: 'cancelled', payload: null, preview: null, over: true })), 'an agent could send them again')
  const w = new World(at('postgres'), new Db(await serviceLogin(at(p.owner), 'a2a_service'), 4)); w.clock = new Date(); w.env.team = ['two-p1@demo.invalid']; const s = await startTestService(w)
  try {
    const b = s.browser('two-p1'); await b.signedIn(await b.open('/signed-in'), 'two-p1'); const page = await b.open('/do/team'); assert.equal(page.status, 200, page.text); assert.match(page.text, /name="r:rep_2"/)
    assert.equal((await answerReports(w.env, 'user_two-p1', { ids: ['rep_2'], what: 'more_needed', state: (await viewChosen(w.env, 'user_two-p1', ['rep_2'])).state })).already, false)
  } finally { await s.close(); await w.close() }
})

/** A lock in production that stops the copy where it is, as a slow line would. */
async function held(fn: () => Promise<void>) {
  const x = new pg.Client({ connectionString: p.at(p.from) }); await x.connect()
  try { await x.query('BEGIN'); await x.query('LOCK TABLE oauth_store IN ACCESS EXCLUSIVE MODE'); await fn() } finally { await x.query('ROLLBACK'); await x.end() }
}
const copying = async () => (await c.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=$1 AND application_name='pg_dump' AND wait_event_type='Lock'`, [p.from])).rows[0].n > 0

for (const [signal, what] of [['SIGINT', 'Ctrl-C'], ['SIGHUP', 'a lost terminal'], ['SIGTERM', 'a stop']] as const) test(`${what} in the middle of the copy: nothing changed in production, nothing left here`, async () => {
  const before = await fingerprint()
  await held(async () => {
    const r = rehearse(); await until(copying); assert(existsSync(join(r.folder()!, 'copy.dump.partial')))
    process.kill(-r.s.pid!, signal); assert.equal(await r.ended, 130, r.said()); assert.match(r.said(), /演练被中断[\s\S]*已删除[\s\S]*删掉/)
  })
  await nothingLeft(); assert.equal(await fingerprint(), before)
})

test('Ctrl-C after the copy, while it is being restored or checked: the same', async () => {
  const before = await fingerprint(), r = rehearse()
  await until(() => r.folder() && existsSync(join(r.folder()!, 'copy.dump'))); process.kill(-r.s.pid!, 'SIGINT')
  assert.equal(await r.ended, 130, r.said()); assert.match(r.said(), /已删除/); assert.doesNotMatch(r.said(), /全部通过/)
  await nothingLeft(); assert.equal(await fingerprint(), before)
})

test('killed outright, the machine and all: production is untouched, and the next run clears away what was left', async () => {
  const before = await fingerprint()
  await held(async () => {
    const r = rehearse(); await until(copying)
    const job = r.said() && readdirSync('/proc').find((n) => { try { return readFileSync(`/proc/${n}/cmdline`, 'utf8').includes(`rehearse-restore.ts\0run\0${r.folder()}`) } catch { return false } })
    process.kill(-r.s.pid!, 'SIGKILL'); process.kill(-Number(job), 'SIGKILL'); await until(() => r.s.signalCode)
  })
  assert.equal(mine().length, 1); assert.equal(await fingerprint(), before, 'also while nobody has tidied up')
  const left = mine()[0]!, port = readFileSync(join(left, 'pg/postmaster.pid'), 'utf8').split('\n')[3]
  await until(async () => (await c.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=$1 AND application_name='pg_dump'`, [p.from])).rows[0].n === 0)
  const next = rehearse('postgresql://nobody:x@127.0.0.1:1/none?sslmode=disable'); assert.equal(await next.ended, 1); assert.match(next.said(), /演练中断：连不上数据库，或者中途断开（ECONNREFUSED）/)
  assert(!existsSync(left)); await assert.rejects(withClient(`postgresql://postgres:x@127.0.0.1:${port}/postgres`, async () => {}), /ECONNREFUSED/)
  await nothingLeft()
})

test('production without migration 040: refused with the way out, instead of changing its tables for the copy', async (t) => {
  const steps = (await sql(`SELECT count(*)::int AS n FROM schema_migrations WHERE name>='040'`))[0].n
  await sql('DELETE FROM platform_reports')          // migration 049 does not come off while there are any
  await migrate(p.source, 'down', steps); t.after(() => migrate(p.source, 'up'))
  const before = await fingerprint(), r = rehearse()
  assert.equal(await r.ended, 1); assert.match(r.said(), /operator\.sh upgrade/); assert.equal(await fingerprint(), before); await nothingLeft()
  // The copy made before such an upgrade still works, and leaves the protection as it found it.
  const file = join(home, 'older.dump'); await dump(p.source, file); assert((readFileSync(file)).length > 1000)
  assert.deepEqual(await sql(`SELECT DISTINCT relforcerowsecurity AS f FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND relrowsecurity`), [{ f: true }])
})

test('a copy that cannot be restored, or is not what production is, is reported and deleted all the same', async (t) => {
  // Another pg_restore, in front of the real one once the server's own tools are on the path.
  const instead = (does: string) => { rmSync(join(home, 'bin'), { recursive: true, force: true }); mkdirSync(join(home, 'bin')); for (const [name, body] of [['bin/pg_restore', does], ['setsid', `PATH="${home}/bin:$PATH"; export PATH; exec /usr/bin/setsid "$@"`]] as const) { writeFileSync(join(home, name), `#!/bin/sh\n${body}\n`); chmodSync(join(home, name), 0o755) } }
  t.after(() => rmSync(join(home, 'setsid')))
  instead('echo broken >&2; exit 1')
  const broken = rehearse(); assert.equal(await broken.ended, 1, broken.said()); assert.match(broken.said(), /演练中断：.*broken/); assert.doesNotMatch(broken.said(), /全部通过/); await nothingLeft()

  instead(`"$(ls /usr/lib/postgresql/*/bin/pg_restore | sort -V | tail -1)" "$@" && psql -qc "UPDATE licenses SET status='active'; DROP POLICY org_scope ON feedback; CREATE POLICY org_scope ON feedback USING (true)"`)
  const other = rehearse(); assert.equal(await other.ended, 1, other.said()); assert.match(other.said(), /✗ .*逐行内容相同.*：licenses/); assert.match(other.said(), /✗ 撤销、停用、有效版本/); assert.match(other.said(), /✗ 行级隔离、函数和服务的权限与生产库相同/); assert.match(other.said(), /有 4 项没有通过/); await nothingLeft()
})

test('a table that production leaves open to everybody is found, also while it is empty', async (t) => {
  assert.equal((await sql('SELECT count(*)::int AS n FROM feedback'))[0].n, 0)
  await sql('CREATE POLICY oops ON feedback FOR SELECT TO a2a_app USING (true)'); t.after(() => sql('DROP POLICY oops ON feedback'))
  const r = rehearse(); assert.equal(await r.ended, 1, r.said()); assert.match(r.said(), /✗ 行级隔离、函数和服务的权限与这份代码新建的库相同/); assert.match(r.said(), /有 1 项没有通过/); await nothingLeft()
})

test('which tables only the person concerned can read comes from the rules in the database: a new one raises no false alarm, and one that lost its rows is found', async (t) => {
  t.after(() => sql('DROP TABLE IF EXISTS told_later'))
  await sql(`INSERT INTO attention_told(org_id,user_id,told_at) VALUES ('large','user_large-p1',now()) ON CONFLICT DO NOTHING`)      // gone if the test that takes the structure back ran before
  await sql(`CREATE TABLE told_later(org_id text, reader text)`); await sql(`INSERT INTO told_later VALUES ('large','user_large-p2'), ('one','user_one-p1')`)
  await sql('ALTER TABLE told_later ENABLE ROW LEVEL SECURITY'); await sql('ALTER TABLE told_later FORCE ROW LEVEL SECURITY'); await sql('GRANT SELECT ON told_later TO a2a_app'); await sql(`ALTER TABLE told_later OWNER TO ${p.owner}`)
  await sql(`CREATE POLICY self ON told_later USING (org_id=app_org() AND reader=app_user())`); await withClient(p.source, (x) => x.query(`SELECT allow_backup('told_later')`))
  // This code does not know the table, which is all there is to say about it.
  const r = rehearse(); assert.equal(await r.ended, 1, r.said()); assert.match(r.said(), /✗ 行级隔离、函数和服务的权限与这份代码新建的库相同/); assert.match(r.said(), /✓ 其中 5 张表只有本人能读/); assert.match(r.said(), /有 1 项没有通过/); await nothingLeft()
  // Rows that nobody can reach any more, and rows that somebody else can.
  for (const rule of [`org_id=app_org() AND reader=app_user() AND reader<>'user_one-p1'`, `org_id=app_org() AND (reader=app_user() OR app_user()='user_large-p2')`]) {
    if (rule.includes('OR')) await sql(`INSERT INTO told_later VALUES ('large','user_large-p1')`)
    await sql('DROP POLICY self ON told_later'); await sql(`CREATE POLICY self ON told_later USING (${rule})`)
    const other = rehearse(); assert.equal(await other.ended, 1, other.said()); assert.match(other.said(), /✗ 其中 5 张表只有本人能读.*：told_later/); assert.match(other.said(), /有 2 项没有通过/); await nothingLeft()
  }
})

test('a database that cannot be reached is said in words, without its address or login', async () => {
  for (const [paste, code] of [[`postgresql://a2a_admin:s3cretpw@dpg-secret-a.nowhere.invalid:5432/a2a_live`, /（E\w+）/], [`${p.source}_gone?sslmode=disable`, /（3D000）/]] as const) {
    const r = rehearse(paste); assert.equal(await r.ended, 1); assert.match(r.said(), /✗ 演练中断：连不上数据库/); assert.match(r.said(), code)
    for (const secret of ['dpg-secret-a', 'invalid', 'a2a_admin', 's3cretpw', 'a2a_live', p.owner, p.from]) assert(!r.said().includes(secret), secret)
  }
  await nothingLeft()
})

test('an upgrade that reaches no database says that nothing has begun and what to look at, never to wait, and what to close', async () => {
  const wrong = new URL(p.source); wrong.port = '1'
  for (const where of [`${p.source}_gone?sslmode=disable`, `${wrong}?sslmode=disable`]) {
    const r = rehearse(where, 'upgrade'); assert.equal(await r.ended, 1)
    assert.match(r.said(), /✗ 没有读到数据库，所以什么都没有更新。等一等不会有帮助。[\s\S]*IP[\s\S]*External Database URL[\s\S]*再运行同一条命令[\s\S]*把刚才加入的 IP/); assert.doesNotMatch(r.said(), /✓|没有更新完|过几分钟/)
  }
  const again = rehearse(undefined, 'upgrade'); assert.equal(await again.ended, 0, again.said()); assert.match(again.said(), /✓ 数据库.*服务不用改连接串/); assert.doesNotMatch(again.said(), /没有查到/)
})

test('access taken away before a rollback or a restore stays away: the release in production, older tables and an older backup, over HTTP', { timeout: 110_000 }, async () => {
  const run = spawn(process.execPath, ['scripts/withdrawn-demo.ts'], { cwd: root, env: { ...process.env, TEST_DATABASE_URL: adminUrl }, stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', err = ''
  run.stdout.on('data', (d) => { out += d }); run.stderr.on('data', (d) => { err += d })
  assert.equal(await new Promise((r) => run.on('exit', r)), 0, err.slice(-2000)); assert.equal(out.match(/^✓/gm)?.length, 10, out)
})

test('two rehearsals at once leave each other alone, even while one has only just made its folder', async (t) => {
  // The first one is held in that very moment, until a second one has looked for what was left behind.
  const held = join(home, 'held'), go = join(home, 'go'); t.after(() => rmSync(join(home, 'mktemp')))
  writeFileSync(join(home, 'mktemp'), `#!/bin/sh\nd=$(/usr/bin/mktemp "$@"); case "$d" in *a2a-rehearsal*) if [ ! -e ${held} ]; then echo "$d" > ${held}; while [ ! -e ${go} ]; do sleep 0.05; done; fi;; esac; echo "$d"\n`); chmodSync(join(home, 'mktemp'), 0o755)
  const first = rehearse(); await until(() => existsSync(held) && readFileSync(held, 'utf8').trim())
  const second = rehearse('postgresql://nobody:x@127.0.0.1:1/none?sslmode=disable'); assert.equal(await second.ended, 1, second.said())
  const kept = existsSync(readFileSync(held, 'utf8').trim()); writeFileSync(go, ''); assert(kept, 'the folder of the first is still there')
  assert.equal(await first.ended, 0, first.said()); await nothingLeft()
})
