/**
 * node scripts/withdrawn-demo.ts [release]      (make rollback-demo)
 * Shows that access taken away before a rollback or a restore stays away: real processes of this code and of an older release (by default
 * the one in production when this was written), real sign-ins and tokens over HTTP, made-up people, throwaway databases on this machine.
 */
import { execFileSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import pg from 'pg'
import { signature } from '#domain/receipts.ts'
import { session, visitors, type Tokens } from '#service/testing.ts'
import { dump, restore } from './backup.ts'
import { freePort, ROOT, runService, settings } from './local-service.ts'
import { migrate } from './migrate.ts'
import { CONNECTOR, fill, likeProduction, PERSON } from './synthetic.ts'

const release = execFileSync('git', ['-C', ROOT, 'rev-parse', '--short=7', '--verify', `${process.argv[2] ?? 'c038147'}^{commit}`], { encoding: 'utf8' }).trim()
const admin = process.env['TEST_DATABASE_URL'] ?? execFileSync('bash', [fileURLToPath(new URL('./pg-local.sh', import.meta.url)), 'start'], { encoding: 'utf8' }).trim()
const folder = mkdtempSync(join(tmpdir(), 'a2a-withdrawn-')), older = join(folder, 'older'); chmodSync(folder, 0o700); mkdirSync(older)
execFileSync('sh', ['-c', 'git -C "$0" archive "$1" | tar x -C "$2"', ROOT, release, older]); symlinkSync(join(ROOT, 'node_modules'), join(older, 'node_modules'))
const step = (s: string) => console.log(`✓ ${s}`), who = (n: number) => PERSON('org', n), OWNER = who(1), GRANTED = who(3), REMOVED = who(4), LOST = who(5), STAYS = who(6), INVITED = who(8)      // the last one left earlier and is asked back

const c = new pg.Client({ connectionString: admin }); await c.connect()
const shape = await likeProduction(c, admin); let stop: (() => Promise<void>) | undefined
try {
  const sql = new pg.Client({ connectionString: shape.at(shape.from) }); await sql.connect()
  await fill(sql, { org: 'org', people: 6, capabilities: 2, assets: 30, revisions: 2 })
  // One version under a license of its own.
  await sql.query(`INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,status,created_by) SELECT org_id,'own','own',purposes,true,true,true,true,valid_from,'active',created_by FROM licenses WHERE status='active' LIMIT 1`)
  await sql.query(`SET session_replication_role=replica`); await sql.query(`UPDATE asset_versions SET license_id='own', rights='own' WHERE asset_id='a3'`); await sql.end()

  const origin = `http://127.0.0.1:${await freePort()}`, env = settings(origin, folder)
  const start = async (code: string, login = shape.login) => { await stop?.(); stop = await runService({ ...env, DATABASE_URL: login }, folder, code) }
  await start(ROOT)
  let v = visitors(origin)
  type Client = Tokens & { handle?: string }
  const signIn = (user: string): Promise<Client> => v.authorize({ user, clientName: 'Codex', singleOrg: 'org' })
  const inSession = async (user: string): Promise<Client> => { const t = await v.authorize({ user, clientName: 'Codex', scope: 'a2a a2a:session' }); return { ...t, handle: await session(v, user, t.accessToken, 'org') } }
  const call = (t: Client, name: string, body: object) => v.http(t.accessToken, name, { ...body }, t.handle ? { 'a2a-context': t.handle } : {}), op = (t: Client, name: string, input = {}) => call(t, name, { input })
  /** The person says yes on the page, and the client asks again. */
  const confirmed = async (t: Client, name: string, input: object): Promise<Record<string, any>> => {
    const { body } = await op(t, name, input), url = body['data']?.confirm_url as string; assert(url, JSON.stringify(body))
    await v.approvePage(OWNER, url); const done = await call(t, name, { intent_id: body['data'].intent_id }); assert.equal(done.status, 200); return done.body['data']
  }
  /** What the business system sends, signed with the key it was given once. */
  let events = 0
  const event = async (id = CONNECTOR('org')) => {
    const stamp = String(Math.floor(Date.now() / 1000)), n = ++events, body = JSON.stringify({ event_id: `e-${n}`, project: 'p1', delivery_id: `e-${n}`, revision: 1, source_revision: 1, status: 'accepted' }), key = 'a2ac_' + createHmac('sha256', env['CONNECTOR_MASTER_KEY']!).update(`${id}:1`).digest('base64url')
    return (await fetch(`${origin}/v1/connectors/${id}/events`, { method: 'POST', headers: { 'content-type': 'application/json', 'a2a-timestamp': stamp, 'a2a-signature': signature(key, stamp, Buffer.from(body)) }, body })).status
  }
  const read = (t: Client, ref: string) => op(t, 'get_version', { ref })
  const owner = await inSession(OWNER), granted = await inSession(GRANTED), removed = await signIn(REMOVED), lost = await inSession(LOST), stays = await signIn(STAYS), outside = () => v.authorize({ user: INVITED, clientName: 'Codex', scope: 'a2a a2a:session' }), invited = await outside()
  const { invitation_id } = await confirmed(owner, 'invite_member', { user_id: `user_${INVITED}`, expires_in_hours: 720 })
  /** Who gets what: true for each that is let in. The last two are what must go on working. */
  const access = async () => {
    const renew = async (t: Client) => { const r = await v.token({ grant_type: 'refresh_token', refresh_token: t.refreshToken, client_id: t.clientId }); if (r.status !== 200) return false; Object.assign(t, { accessToken: r.body['access_token'], refreshToken: r.body['refresh_token'] }); return (await read(t, 'a1@1')).status === 200 }
    return {
      'lost client': (await read(lost, 'a1@1')).status === 200, 'lost client, renewed': await renew(lost),
      'removed member': (await read(removed, 'a1@1')).status === 200, 'removed member, renewed': await renew(removed), 'removed member, new sign-in': await signIn(REMOVED).then(() => true, () => false),
      'restricted version': (await read(granted, 'a24@1')).status === 200, 'version under the license': (await read(stays, 'a3@1')).status === 200, 'suspended version': (await read(stays, 'a6@1')).status === 200,
      'open invitation': ((await op(invited, 'list_invites')).body['data']?.invitations.length ?? 0) > 0, 'business system': await event() === 202,
      'everyone else': (await read(stays, 'a1@1')).status === 200, 'everyone else, renewed': await renew(stays),
    }
  }
  const all = await access(); assert(Object.values(all).every(Boolean), JSON.stringify(all)); step('撤回之前：五个人的连接、续期、受限资料、单独许可的资料、一份邀请、一个业务连接都可用')
  const file = join(folder, 'before.dump'); await dump(shape.source, file)

  const must = async (t: Client, name: string, input: object) => { const r = await op(t, name, input); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body['data'] }
  const withdraw = async (by: Client) => {
    await confirmed(by, 'remove_member', { user_id: `user_${REMOVED}` })
    await must(by, 'revoke_access', { asset_id: 'a24', user_id: `user_${GRANTED}` }); await must(by, 'manage_license', { action: 'revoke', license_id: 'own' }); await confirmed(by, 'suspend_version', { ref: 'a6@1', reason: 'wrong_content' })
  }
  await withdraw(owner); await must(owner, 'revoke_invite', { invitation_id }); await confirmed(owner, 'set_connector_state', { connector_id: CONNECTOR('org'), action: 'revoke' })
  const other = await signIn(LOST), mine = (await must(other, 'list_connections', {})).connections as { connection_id: string; this_connection: boolean; created_at: string }[]
  for (const m of mine) if (!m.this_connection) await must(other, 'revoke_connection', { connection_id: m.connection_id })
  const gone = { ...Object.fromEntries(Object.keys(all).map((k) => [k, false])), 'everyone else': true, 'everyone else, renewed': true }
  assert.deepEqual(await access(), gone); step('撤回之后立即失效：丢失的客户端、被移除的成员、资料授权、许可、停用的版本、邀请、业务连接；其他人照常')

  await start(older); assert.deepEqual(await access(), gone); step(`只退代码：${release} 的程序接着用现在的数据库，撤回的仍然无效，其他人不用重新登录`)
  await start(ROOT); assert.deepEqual(await access(), gone); step('换回新代码：同样')
  const known = execFileSync('sh', ['-c', 'ls "$0"/db/migrations/*.up.sql', older], { encoding: 'utf8' }), added = (await migrate(shape.source, 'status')).map((l) => l.split(' ')[1]!).filter((n) => !known.includes(`/${n}.up.sql`))
  await stop!(); stop = undefined; await migrate(shape.source, 'down', added.length); await start(older)
  assert.deepEqual(await access(), gone); step(`连结构一起退（${added.length} 步）：同样`)
  await stop!(); stop = undefined; await migrate(shape.source, 'up'); await start(ROOT)
  assert.deepEqual(await access(), gone); step('重新升级：同样')

  // The backup is from before anything was withdrawn, so all of it is in there.
  const target = new URL(shape.source); target.pathname = `/${shape.to}`; await restore(target.href, file)
  const restored = new URL(shape.login); restored.pathname = `/${shape.to}`; await start(ROOT, restored.href)
  const { 'removed member, new sign-in': _, ...tokens } = await access(); assert(Object.values(tokens).every((x) => !x), JSON.stringify(tokens)); step('恢复撤回之前的备份：原来的访问令牌和续期令牌全部无效')
  v = visitors(origin); const again = await signIn(REMOVED), member = await signIn(STAYS), chief = await inSession(OWNER)
  assert.deepEqual([(await read(again, 'a1@1')).status === 200, (await read(member, 'a1@1')).status === 200, (await read(chief, 'a1@1')).status], [false, false, 200])
  step('备份之后被移除的成员重新登录也进不来：所有组织只有所有者能进入')
  // Not the invitation and the business connection: those a restore closes by itself.
  await withdraw(chief)
  for (const pause of ['access_paused', 'writes_paused', 'exports_paused', 'connectors_paused']) await confirmed(chief, 'set_org_controls', { [pause]: false })
  assert.notEqual((await op(await outside(), 'accept_invite', { invitation_id })).status, 200); assert.equal(await event(), 503)
  step('所有者漏看了邀请和业务连接，照样全部开放：旧邀请不能再接受，旧密钥签名的业务数据不收')
  assert.deepEqual([(await read(again, 'a1@1')).status === 200, (await read(member, 'a1@1')).status, (await read(member, 'a3@1')).status === 200, (await read(member, 'a6@1')).status === 200], [false, 200, false, false])
  step('所有者重做的撤回：被移除的成员、许可和版本仍然无效，其他成员恢复')
} finally { await stop?.(); await shape.drop(); await c.end(); rmSync(folder, { recursive: true, force: true }) }
