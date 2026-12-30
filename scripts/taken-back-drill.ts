/**
 * node scripts/taken-back-drill.ts      (make rollback-demo)
 * A backup, then somebody leaves, an owner is removed, a license ends, a question is taken back; then the database is lost and the backup restored. What has come
 * back with it, what the pause holds, what has to be done again before opening, and how long it takes until people can work. Real processes over HTTP, made-up people,
 * throwaway databases on this machine. withdrawn-demo.ts has the same for tokens, grants, stopped versions, invitations and business connections.
 */
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { session, visitors, type Tokens } from '#service/testing.ts'
import { admitFirst } from './admission.ts'
import { afterRestore, owners } from './after-restore.ts'
import { dump, restore } from './backup.ts'
import { freePort, ROOT, runService, settings } from './local-service.ts'
import { fill, likeProduction, PERSON } from './synthetic.ts'

const admin = process.env['TEST_DATABASE_URL'] ?? execFileSync('bash', [fileURLToPath(new URL('./pg-local.sh', import.meta.url)), 'start'], { encoding: 'utf8' }).trim()
const folder = mkdtempSync(join(tmpdir(), 'a2a-drill-')); chmodSync(folder, 0o700)
const who = (n: number) => PERSON('org', n), OWNER = who(1), SECOND = who(2), LEFT = who(4), STAYS = who(6), WORDS = '这句话后来撤回了'
const step = (s: string) => console.log(`✓ ${s}`), seconds = (from: number) => `${((performance.now() - from) / 1000).toFixed(1)} 秒`
const c = new pg.Client({ connectionString: admin }); await c.connect()
const shape = await likeProduction(c, admin); assert.equal(await admitFirst(shape.source), 'new'); let stop: (() => Promise<void>) | undefined
const look = async (db: string, text: string, values: unknown[] = []): Promise<any[]> => { const x = new pg.Client({ connectionString: shape.at(db) }); await x.connect(); try { return (await x.query(text, values)).rows } finally { await x.end() } }
try {
  const sql = new pg.Client({ connectionString: shape.at(shape.from) }); await sql.connect(); await fill(sql, { org: 'org', people: 6, capabilities: 2, assets: 30, revisions: 2 })
  await sql.query(`INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,status,created_by) SELECT org_id,'own','own',purposes,true,true,true,true,valid_from,'active',created_by FROM licenses WHERE status='active' LIMIT 1`)
  await sql.query(`SET session_replication_role=replica`); await sql.query(`UPDATE asset_versions SET license_id='own', rights='own' WHERE asset_id='a3'`); await sql.query(`UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE user_id=$1`, [`user_${SECOND}`]); await sql.end()
  const origin = `http://127.0.0.1:${await freePort()}`, env = { ...settings(origin, folder), ORG_LEARNING: 'on', CHECK_DATABASE: '1' }; let v = visitors(origin)
  const start = async (login: string, checked = '1') => { stop = await runService({ ...env, CHECK_DATABASE: checked, DATABASE_URL: login }, folder); v = visitors(origin) }
  type Client = Tokens & { handle: string }
  const sign = async (user: string): Promise<Client> => { const t = await v.authorize({ user, clientName: 'Codex', scope: 'a2a a2a:session' }); return { ...t, handle: await session(v, user, t.accessToken, 'org') } }
  const call = (t: Client, name: string, body: object) => v.http(t.accessToken, name, { ...body }, { 'a2a-context': t.handle }), must = async (t: Client, name: string, input: object = {}) => { const r = await call(t, name, { input }); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body['data'] }
  const agreed = async (user: string, t: Client, name: string, input: object = {}) => { const d = await must(t, name, input); assert(d.confirm_url, JSON.stringify(d)); await v.approvePage(user, d.confirm_url); const r = await call(t, name, { intent_id: d.intent_id }); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body['data'] }
  const may = async (t: Client, ref: string) => (await call(t, 'get_version', { input: { ref } })).status === 200, enters = (user: string) => sign(user).then((t) => may(t, 'a1@1'), () => false)
  const offered = async (user: string, id: string) => { const b = v.browser(user), p = await b.signedIn(await b.open(`${origin}/exports/${id}`), user); return p.status === 200 && /name="ticket"/.test(p.text) }

  await start(shape.login)
  let owner = await sign(OWNER), stays = await sign(STAYS)
  const { question_id } = await agreed(STAYS, stays, 'leave_question', { text: WORDS, task_kind: 'drill' }), { export_id } = await agreed(OWNER, owner, 'request_export', { scope: 'all' })
  for (let i = 0, s = ''; s !== 'ready'; i++) { assert(i < 120 && !['failed', 'blocked'].includes(s), s); await new Promise((r) => setTimeout(r, 250)); s = (await must(owner, 'export_status', { export_id })).status }
  assert(await offered(OWNER, export_id)); assert(await enters(SECOND)); step('备份之前：两位所有者、一位成员、一份许可、一条提问、一份可以下载的导出')

  const file = join(folder, 'before.dump'); let t = performance.now(); await dump(shape.source, file); const took = { 备份: seconds(t) }, at = (await look(shape.from, 'SELECT now() AS at'))[0].at as Date
  await agreed(OWNER, owner, 'remove_member', { user_id: `user_${LEFT}` }); await agreed(OWNER, owner, 'remove_member', { user_id: `user_${SECOND}` }); await must(owner, 'manage_license', { action: 'revoke', license_id: 'own' }); await must(stays, 'withdraw_question', { question_id })
  assert.deepEqual([await enters(LEFT), await enters(SECOND), await may(stays, 'a3@1')], [false, false, false]); assert.equal(JSON.stringify(await look(shape.from, 'SELECT * FROM question_events')).includes(WORDS), false)
  const later = await look(shape.from, `SELECT action, count(*)::int AS n FROM audit_log WHERE at>$1 GROUP BY 1 ORDER BY 1`, [at]) as { action: string; n: number }[]
  step(`备份之后：一位成员和一位所有者被移除，许可撤销，提问撤回。这些都不在备份里，审计里共 ${later.reduce((n, x) => n + x.n, 0)} 条记录会丢`)

  // The database is lost here.
  const down = performance.now(); await stop!(); stop = undefined
  const target = new URL(shape.source); target.pathname = `/${shape.to}`; t = performance.now(); await restore(target.href, file); Object.assign(took, { 恢复并核对已暂停: seconds(t) })
  const login = new URL(shape.login); login.pathname = `/${shape.to}`; t = performance.now()
  await assert.rejects(start(login.href), /has not been cleared for use/); step('没有核对就把服务指向恢复出来的库：服务拒绝启动，谁都进不来')
  // Only here, to show what the check is for: the service is started without it.
  await start(login.href, ''); Object.assign(took, { 启动服务: seconds(t) })
  const back = JSON.stringify(await look(shape.to, 'SELECT * FROM question_events')).includes(WORDS)
  assert.deepEqual([await enters(LEFT), await enters(STAYS)], [false, false]); step('服务起来后、所有者开放之前：离开的人和其他成员都进不来')
  assert.equal(await offered(OWNER, export_id), false); step('旧的导出不能再下载'); assert.equal(back, true); step('撤回过的提问，文字跟着备份回来了（开放之前没有成员能看）')
  assert.equal(await enters(SECOND), true); step('对照（故意关掉启动检查）：备份之后被移除的所有者能进入。只靠暂停挡不住他')
  // So what the operator does before the service is given the new database: once refused while the service runs, then with the service stopped.
  const said: string[] = [], answers = ['', 'ok', 'confirmed', 'confirmed', 'confirmed'], say = (l: string) => { said.push(l) }
  assert.equal(await afterRestore(target.href, say, async () => assert.fail('nothing may be asked')), false); assert.match(said.join('\n'), /有服务正连着这个数据库/); step('服务连着时，核对所有者的命令拒绝执行')
  await stop!(); stop = undefined; t = performance.now()
  const listed = await owners(target.href); answers.splice(0, 1, 'close', String(listed.findIndex((o) => o.user_id === `user_${SECOND}`) + 1), 'remove')
  assert.equal(await afterRestore(target.href, say, async () => answers.shift() ?? null), true); Object.assign(took, { 核对所有者: seconds(t) }); await start(login.href)
  assert.equal(await enters(SECOND), false); step('按 after-restore 核对并移除他，再启动：他进不来')

  t = performance.now(); owner = await sign(OWNER)
  await agreed(OWNER, owner, 'remove_member', { user_id: `user_${LEFT}` }); await must(owner, 'manage_license', { action: 'revoke', license_id: 'own' })
  for (const pause of ['access_paused', 'writes_paused', 'exports_paused', 'connectors_paused']) await agreed(OWNER, owner, 'set_org_controls', { [pause]: false })
  stays = await sign(STAYS); await must(stays, 'withdraw_question', { question_id }); Object.assign(took, { 重做撤回并开放: seconds(t), 从停下到可以工作: seconds(down) })
  assert.deepEqual([await enters(LEFT), await enters(SECOND), await may(stays, 'a1@1'), await may(stays, 'a3@1'), await offered(OWNER, export_id)], [false, false, true, false, false]); assert.equal(JSON.stringify(await look(shape.to, 'SELECT * FROM question_events')).includes(WORDS), false)
  step('重做一遍并开放以后：离开的人、被移除的所有者、许可、旧导出、撤回的提问都仍然无效，其他成员照常工作')
  console.log(`用时（脚本点击，虚构的小库，不含发现故障、换库和人核对的时间）：${Object.entries(took).map(([k, x]) => `${k} ${x}`).join('，')}`)
} finally { await stop?.(); await shape.drop(); await c.end(); rmSync(folder, { recursive: true, force: true }) }
