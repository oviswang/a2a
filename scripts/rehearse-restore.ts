/**
 * node scripts/rehearse-restore.ts version   the major version of the server in MIGRATE_DATABASE_URL
 * node scripts/rehearse-restore.ts run <folder>   copies it to <folder>, restores the copy on the server in REHEARSAL_DATABASE_URL and checks the result
 * The part of `scripts/operator.sh rehearse-restore` that knows the database. Every connection to the source is read-only, and nothing
 * on it is changed for the copy. Prints counts, times and results: never content, names, addresses or amounts.
 */
import { randomBytes } from 'node:crypto'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { Db, type Tx } from '#core/db.ts'
import { execute } from '#core/execute.ts'
import { AppError } from '#core/errors.ts'
import type { Env } from '#core/types.ts'
import { newId } from '#core/util.ts'
import { getOp } from '#domain/registry.ts'
import { copiesUntouched, dump, READING, restore, withClient } from './backup.ts'
import { migrate, pendingMigrations } from './migrate.ts'
import { serviceLogin } from './service-login.ts'

/** Left out of every backup. */
const LEFT_OUT = ['oauth_store', 'web_sessions']
/** What a restore changes on purpose, see backup.ts. Everything else has to be the same. */
const CHANGED: Record<string, string[]> = { connections: ['status', 'epoch', 'revoked_at'], contexts: ['closed_at'], context_intents: ['status'], confirmations: ['expires_at', 'status', 'payload', 'preview'], download_tickets: ['expires_at'], invitations: ['status'], connector_grants: ['status', 'inactive_since'], orgs: ['rights_epoch', 'access_paused', 'writes_paused', 'exports_paused', 'connectors_paused'], platform_reports: ['text', 'expected'], platform_report_events: ['note'] }
/** When something was recorded, as opposed to when it ends or begins to hold. */
const RECORDED = ['created_at', 'at', 'received_at', 'submitted_at', 'recorded_at', 'confirmed_at', 'updated_at', 'requested_at', 'moved_at', 'joined_at']

/** `person`: the column that a rule for the service compares with the person asking. Read from the rules themselves, so that a new table needs no mention here. */
const tables = async (c: pg.Client): Promise<{ name: string; org: boolean; closed: boolean; person: string | null; recorded: string[] }[]> => (await c.query(`SELECT t.relname AS name, bool_or(a.attname='org_id') AS org, t.relrowsecurity AND t.relforcerowsecurity AS closed,
    (SELECT min(substring(pg_get_expr(p.polqual,p.polrelid) FROM '(\\w+) = app_user\\(\\)')) FROM pg_policy p WHERE p.polrelid=t.oid AND p.polroles && ARRAY[0,'a2a_app'::regrole::oid]) AS person,
    coalesce(array_agg(a.attname::text) FILTER (WHERE a.attname=ANY($1) AND a.atttypid='timestamptz'::regtype),'{}') AS recorded
  FROM pg_class t JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum>0 AND NOT a.attisdropped WHERE t.relnamespace='public'::regnamespace AND t.relkind='r' GROUP BY t.oid ORDER BY 1`, [RECORDED])).rows

/** Rules, functions and rights, as one value: the same on both sides or something about access got lost on the way. */
const RULES = `SELECT md5(string_agg(x, E'\\n' ORDER BY x COLLATE "C")) AS v FROM (
  SELECT p.polrelid::regclass||p.polname||p.polcmd::text||p.polpermissive||coalesce((SELECT string_agg(r::regrole::text, ',' ORDER BY r::regrole::text) FROM unnest(p.polroles) r WHERE r<>0),'everyone')||coalesce(pg_get_expr(p.polqual,p.polrelid),'')||coalesce(pg_get_expr(p.polwithcheck,p.polrelid),'') AS x FROM pg_policy p
  UNION ALL SELECT c.relname||c.relrowsecurity||c.relforcerowsecurity FROM pg_class c WHERE relnamespace='public'::regnamespace AND relkind='r'
  UNION ALL SELECT pg_get_functiondef(oid) FROM pg_proc WHERE pronamespace='public'::regnamespace AND prokind='f'
  UNION ALL SELECT relname||pg_get_viewdef(oid)||coalesce(reloptions::text,'') FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='v'
  UNION ALL SELECT table_name||privilege_type||grantee FROM information_schema.table_privileges WHERE grantee IN ('a2a_app','a2a_desk','PUBLIC') AND table_schema='public'
  UNION ALL SELECT routine_name||privilege_type||grantee FROM information_schema.routine_privileges WHERE grantee IN ('a2a_app','a2a_desk','PUBLIC') AND routine_schema='public'
  UNION ALL SELECT 'the service may step down to the desk: '||pg_has_role('a2a_app','a2a_desk','SET')) y`
const AMOUNTS = `SELECT (SELECT coalesce(sum(value),0) FROM observations)||'/'||(SELECT coalesce(sum(amount_minor),0) FROM pilot_costs)||'/'||(SELECT coalesce(sum(cost_minor),0) FROM opportunity_results) AS v`
/** What the person running this gets to see: numbers only. */
const SHOWN: [string, string][] = [
  ['组织', 'SELECT count(*) FROM orgs'], ['在册成员', `SELECT count(*) FROM memberships WHERE status='active'`], ['已离开或移除的成员', `SELECT count(*) FROM memberships WHERE status<>'active'`],
  ['有效许可', `SELECT count(*) FROM licenses WHERE status='active'`], ['已撤销的许可', `SELECT count(*) FROM licenses WHERE status='revoked'`], ['已撤销的单独授权', `SELECT count(*) FROM grants WHERE status='revoked'`],
  ['已批准的资料版本', `SELECT count(*) FROM asset_versions WHERE status='verified'`], ['已停用的资料版本', `SELECT count(*) FROM asset_versions WHERE status IN ('suspended','retired')`], ['已批准的能力版本', `SELECT count(*) FROM capability_versions WHERE status='verified'`],
  ['排队中的后台任务', `SELECT count(*) FROM outbox WHERE status='queued'`], ['未完成的导出', `SELECT count(*) FROM exports WHERE status IN ('queued','building')`],
  ['业务回执', 'SELECT count(*) FROM receipt_events'], ['业务批次', 'SELECT count(*) FROM batches'], ['成本和结果记录', 'SELECT (SELECT count(*) FROM observations)+(SELECT count(*) FROM pilot_costs)+(SELECT count(*) FROM opportunity_results)']]

export interface Facts { rows: Record<string, number>; prints: Record<string, string>; rules: string; amounts: string; shown: number[]; newest: Date | null; at: Date }
/** Everything that has to be the same, read in one state of the database. */
async function facts(c: pg.Client): Promise<Facts> {
  await c.query(`SET TIME ZONE 'UTC'`); await c.query(`SET DateStyle TO 'ISO, YMD'`)
  const one = async (sql: string) => (await c.query(sql)).rows[0], out: Facts = { rows: {}, prints: {}, rules: (await one(RULES)).v, amounts: (await one(AMOUNTS)).v, shown: [], newest: null, at: (await one('SELECT now() AS at')).at }
  for (const t of await tables(c)) {
    if (LEFT_OUT.includes(t.name)) continue
    // The sum of a hash of each row: the order does not matter, and no row leaves the server.
    const last = t.recorded.length ? `greatest(${t.recorded.map((k) => `max("${k}") FILTER (WHERE "${k}"<=now())`).join(',')})` : 'NULL::timestamptz'
    const r = await one(`SELECT count(*)::int AS n, coalesce(sum(hashtextextended(${CHANGED[t.name] ? `(to_jsonb(t)-'{${CHANGED[t.name]}}'::text[])` : 't'}::text,0)::numeric),0)::text AS print, ${last} AS newest FROM "${t.name}" t`)
    out.rows[t.name] = r.n; out.prints[t.name] = r.print
    if (r.newest && (!out.newest || r.newest > out.newest)) out.newest = r.newest
  }
  for (const [, sql] of SHOWN) out.shown.push(Number(Object.values(await one(sql))[0]))
  return out
}

let failed = 0
const check = (ok: boolean, text: string, more = '') => { if (!ok) failed++; console.log(`${ok ? '✓' : '✗'} ${text}${ok || !more ? '' : `：${more}`}`) }
const differing = (a: Record<string, unknown>, b: Record<string, unknown>) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k])
const seconds = (from: number) => `${((Date.now() - from) / 1000).toFixed(1)} 秒`
const span = (ms: number) => ms < 120_000 ? `${Math.round(ms / 1000)} 秒` : ms < 7_200_000 ? `${Math.round(ms / 60_000)} 分钟` : `${Math.round(ms / 3_600_000)} 小时`

/** Whether each person finds every row of their own in these tables, and none of anybody else's. */
async function asEachPerson(db: Db, admin: pg.Client, personal: { name: string; person: string | null }[]): Promise<[boolean, string, string]> {
  const rows = (await admin.query(personal.map((t) => `SELECT '${t.name}' AS name, nullif(org_id,'') AS org, "${t.person}" AS person, count(*)::int AS n FROM "${t.name}" GROUP BY 2,3`).join(' UNION ALL '))).rows as { name: string; org: string | null; person: string | null; n: number }[]
  const at = (...of: (string | null)[]) => JSON.stringify(of), wrong = new Set<string>(), people = new Map(rows.map((r) => [at(r.org, r.person), r])), expected = new Map(rows.map((r) => [at(r.name, r.org, r.person), r.n]))
  for (const { org, person } of people.values()) {
    const seen = await db.tx({ org, user: person }, (tx) => tx.rows(personal.map((t) => `SELECT '${t.name}' AS name, count(*) FILTER (WHERE "${t.person}"=$2 AND nullif(org_id,'') IS NOT DISTINCT FROM $1)::int AS own, count(*) FILTER (WHERE "${t.person}" IS DISTINCT FROM $2)::int AS other FROM "${t.name}"`).join(' UNION ALL '), [org, person]))
    for (const s of seen) if (s['other'] || s['own'] !== (expected.get(at(s['name'], org, person)) ?? 0)) wrong.add(s['name'])
  }
  return [!wrong.size, `其中 ${personal.length} 张表只有本人能读，逐个以本人身份读过：自己的都在，别人的读不到`, [...wrong].join('、')]
}

/** What the running service would see, and whom it would let in. */
async function throughTheService(url: string, admin: pg.Client): Promise<void> {
  const all = await tables(admin), db = new Db(url, 2)
  const env: Env = { db, objects: { put: async () => {}, get: async () => null, delete: async () => {} }, now: () => new Date(), appOrigin: 'https://rehearsal.invalid', connectorMasterKey: undefined, evalLimits: { maxCalls: 0, maxCostMinor: 0 }, disclosureFloor: 5, ttl: { contextHours: 8, confirmMinutes: 10, ticketMinutes: 5, exportHours: 24 }, log: () => {} }
  try {
    await db.assertSafeLogin(); check(true, '服务登录名不能绕过隔离')
    const each = (cols: (t: { name: string; org: boolean }) => string, of: typeof all) => of.map((t) => `SELECT '${t.name}' AS name, ${cols(t)} FROM "${t.name}"`).join(' UNION ALL ')
    const closed = all.filter((t) => t.closed), open = await db.tx({}, (tx) => tx.rows(each(() => 'count(*)::int AS n', closed)))
    const filled = (await admin.query(each(() => 'count(*)::int AS n', closed))).rows.filter((r) => r.n).length
    check(closed.length > 0 && open.every((r) => !r['n']), `没有指定组织时，${closed.length} 张受保护的表都读不到内容（其中 ${filled} 张有内容，其余是空的，只核对了规则）`, open.filter((r) => r['n']).map((r) => r['name']).join('、'))
    const orgs = (await admin.query('SELECT id FROM orgs ORDER BY id LIMIT 200')).rows, scoped = all.filter((t) => t.org), own: Record<string, number> = {}, leaks = new Set<string>()
    for (const { id } of orgs) for (const r of await db.tx({ org: id }, (tx) => tx.rows(each(() => `count(*) FILTER (WHERE org_id IS DISTINCT FROM '${id.replaceAll("'", "''")}')::int AS other, count(*)::int AS n`, scoped)))) { if (r['other']) leaks.add(r['name']); own[r['name']] = (own[r['name']] ?? 0) + r['n'] }
    check(orgs.length > 0 && !leaks.size, `逐个进入 ${orgs.length} 个组织，${scoped.length} 张表都只读到本组织的内容`, [...leaks].join('、'))
    if (orgs.length < 200) {
      const total = new Map<string, number>((await admin.query(scoped.map((t) => `SELECT '${t.name}' AS name, count(*)::int AS n FROM "${t.name}"`).join(' UNION ALL '))).rows.map((r) => [r.name, r.n])), missing = scoped.filter((t) => total.get(t.name) !== (own[t.name] ?? 0))
      // Some are narrowed to a person as well. An organization alone does not see their rows, so they are read as each person, one after the other.
      const personal = missing.filter((t) => t.person), lost = missing.filter((t) => !t.person).map((t) => t.name)
      check(!lost.length, '各组织读到的行数加起来等于总数', lost.join('、'))
      if (personal.length) check(...await asEachPerson(db, admin, personal)); else console.log('- 只有本人能读的表里还没有内容，没有试')
    }

    const enter = (userId: string, connectionId: string, op: string) => execute(env, { userId, connectionId }, getOp(op)!, {}).then(() => 'ok', (e) => (e instanceof AppError ? e.code : 'ERROR'))
    const old = (await admin.query('SELECT id, user_id FROM connections ORDER BY created_at DESC LIMIT 200')).rows
    let refused = 0; for (const c of old) if (await enter(c.user_id, c.id, 'whoami') === 'UNAUTHENTICATED') refused++
    check(refused === old.length, `恢复前的 ${old.length} 个连接全部失效`, `还有 ${old.length - refused} 个能用`)
    // A new sign-in, only in this temporary copy: who gets in, and who does not.
    const visit = async (what: string, where: string, expected: string) => {
      const m = (await admin.query(`SELECT org_id, user_id, epoch FROM memberships WHERE ${where} LIMIT 1`)).rows[0]
      if (!m) return console.log(`- ${what}：生产里没有这样的人，没有试`)
      const id = newId('conn'); await admin.query(`INSERT INTO connections(id,user_id,client_id,client_kind,mode,bound_org,bound_membership_epoch) VALUES ($1,$2,'rehearsal','other','single_org',$3,$4)`, [id, m.user_id, m.org_id, m.epoch])
      const got = await enter(m.user_id, id, 'list_members'); check(got === expected, what, got)
    }
    await visit('所有者重新登录后可以进入，核对成员和授权', `status='active' AND 'owner'=ANY(permissions)`, 'ok')
    await visit('其他成员重新登录后，核对完之前进不去', `status='active' AND NOT 'owner'=ANY(permissions)`, 'UNAVAILABLE')
    await visit('已移除或离开的人重新登录后也进不去', `status<>'active'`, 'ORG_NOT_SELECTED')
  } finally { await db.close() }
}

/** Why it stopped, without what a connection string holds: the screen is meant to be photographed. */
function explain(e: unknown): string {
  const { code = '', message = '' } = e as { code?: string; message?: string }, said = message || String(e)
  if (/^(ENOTFOUND|EAI_\w+|ECONN\w+|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|28\w{3}|3D000|57P\d\d|53300|.*CERT.*|UNABLE_TO_\w+)$/.test(code) || /[Cc]onnection terminated|timeout expired|SSL|connection to server/.test(said)) return `连不上数据库，或者中途断开${code && `（${code}）`}。请核对连接串，以及上面的 IP 是否已加入 Render，再运行一次`
  let safe = said
  for (const url of [process.env['MIGRATE_DATABASE_URL'], process.env['REHEARSAL_DATABASE_URL']]) { const u = URL.parse(url ?? ''); if (u) for (const part of [u.hostname, u.password, u.username, u.pathname.slice(1)]) if (part) safe = safe.replaceAll(decodeURIComponent(part), '…') }
  return safe.replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, '…')
}

async function run(source: string, server: string, folder: string): Promise<void> {
  const begun = Date.now(), file = join(folder, 'copy.dump')
  if ((await withClient(source, (c) => pendingMigrations({ rows: async (sql: string) => (await c.query(sql)).rows } as Tx), READING)).length || !await copiesUntouched(source)) throw new Error('数据库还不是最新结构，不能在不改动它的情况下备份。请先运行：bash scripts/operator.sh upgrade')
  // One transaction holds the state still, for the figures and for the copy, while the service goes on writing.
  const before = await withClient(source, async (c) => {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const { snapshot } = (await c.query('SELECT pg_export_snapshot() AS snapshot')).rows[0], f = await facts(c), t = Date.now()
    await dump(source, file, snapshot); console.log(`✓ 备份完成，用时 ${seconds(t)}，${(statSync(file).size / 1048576).toFixed(1)} MB。生产库只被读取`)
    return f
  }, READING)

  const owner = decodeURIComponent(new URL(source).username), password = randomBytes(24).toString('hex'), at = (user: string, pass: string, db: string) => { const u = new URL(server); u.username = user; u.password = pass; u.pathname = `/${db}`; return u.href }
  await withClient(server, async (c) => {
    // The same name, and no more rights than there: rules in the copy are written for it.
    const name = pg.escapeIdentifier(owner)
    await c.query('CREATE ROLE a2a_app NOLOGIN'); await c.query('CREATE ROLE a2a_desk NOLOGIN'); if (!(await c.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [owner])).rowCount) await c.query(`CREATE ROLE ${name} LOGIN CREATEROLE PASSWORD ${pg.escapeLiteral(password)}`)
    await c.query(`GRANT a2a_app, a2a_desk TO ${name} WITH ADMIN OPTION`); for (const db of ['rehearsal', 'fresh']) await c.query(`CREATE DATABASE ${db} OWNER ${name}`)
  })
  const t = Date.now(), target = at(owner, password, 'rehearsal'); await restore(target, file); console.log(`✓ 恢复到临时库完成，用时 ${seconds(t)}`)

  // What the rules should be, from this code alone: a rule that was wrong in production already is just as wrong in the copy.
  const checking = Date.now(), admin = new URL(server); admin.pathname = '/fresh'; await migrate(at(owner, password, 'fresh'), 'up')
  const fresh = await withClient(admin.href, async (c) => (await c.query(RULES)).rows[0].v as string); admin.pathname = '/rehearsal'
  await withClient(admin.href, async (c) => {
    const after = await facts(c), changed = differing(before.prints, after.prints), one = async (sql: string) => (await c.query(sql)).rows[0].v
    console.log('\n恢复后的数量：'); SHOWN.forEach(([name], i) => console.log(`  ${name} ${after.shown[i]}${after.shown[i] === before.shown[i] ? '' : `（备份时是 ${before.shown[i]}）`}`)); console.log('')
    const rows = Object.values(before.rows)
    check(!differing(before.rows, after.rows).length, `${rows.length} 张表的行数与备份时的生产库相同，共 ${rows.reduce((a, b) => a + b, 0)} 行`, differing(before.rows, after.rows).join('、'))
    check(!changed.length, `${Object.keys(before.prints).length} 张表逐行内容相同（成员、许可、授权、版本、任务、回执、账目都在内；恢复时特意关闭的状态除外）`, changed.join('、'))
    check(before.shown.every((n, i) => n === after.shown[i]), '撤销、停用、有效版本和在途任务的数量相同')
    check(before.amounts === after.amounts, '业务结果和成本的合计相同（不显示金额）')
    check(before.rules === after.rules, '行级隔离、函数和服务的权限与生产库相同')
    check(fresh === after.rules, '行级隔离、函数和服务的权限与这份代码新建的库相同')
    check(await one(`SELECT bool_and(relforcerowsecurity) AS v FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND relrowsecurity`), '受保护的表对表主人也隔离')
    await throughTheService(await serviceLogin(target), c)
    check(await one(`SELECT (SELECT count(*) FROM oauth_store)+(SELECT count(*) FROM web_sessions)=0 AS v`), '旧的登录会话和令牌不在备份里')
    check(await one(`SELECT NOT EXISTS (SELECT 1 FROM connections WHERE status='active' AND client_id<>'rehearsal') AND NOT EXISTS (SELECT 1 FROM contexts WHERE closed_at IS NULL) AND NOT EXISTS (SELECT 1 FROM context_intents WHERE status IN ('pending','approved'))
      AND NOT EXISTS (SELECT 1 FROM confirmations WHERE expires_at>now()) AND NOT EXISTS (SELECT 1 FROM download_tickets WHERE expires_at>now()) AS v`), '旧的会话、待确认操作和下载凭据全部失效')
    check(await one(`SELECT NOT EXISTS (SELECT 1 FROM invitations WHERE status='pending') AND NOT EXISTS (SELECT 1 FROM connector_grants WHERE status='active') AS v`), '没用过的邀请全部作废，业务连接逐个暂停')
    check(await one('SELECT coalesce(bool_and(access_paused AND writes_paused AND exports_paused AND connectors_paused), false) AS v FROM orgs'), '所有组织都已暂停，等所有者核对')
  })
  console.log(`\n核对用时 ${seconds(checking)}，从开始备份到核对完共 ${seconds(begun)}`)
  console.log(`备份时刻 ${before.at.toISOString()}；${before.newest ? `最新一条记录比它早 ${span(before.at.getTime() - before.newest.getTime())}` : '库里没有记录'}`)
  console.log(`到现在过了 ${span(Date.now() - before.at.getTime())}。如果这是一次真正的恢复，备份时刻之后写入的内容会丢失，并要重做这段时间里的移除和撤销`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const source = process.env['MIGRATE_DATABASE_URL'], server = process.env['REHEARSAL_DATABASE_URL'], [, , what, folder] = process.argv
  try {
    if (what === 'version' && source) console.log(await withClient(source, async (c) => Math.floor((await c.query(`SELECT current_setting('server_version_num')::int AS v`)).rows[0].v / 10_000), READING))
    else if (what === 'run' && source && server && folder) {
      if (!['127.0.0.1', 'localhost'].includes(new URL(server).hostname) || new URL(server).host === new URL(source).host) throw new Error('只能恢复到本机的临时数据库')
      await run(source, server, folder)
      console.log(failed ? `\n✗ 有 ${failed} 项没有通过。请不要用这份备份恢复，先查明原因。` : '\n✓ 全部通过'); process.exitCode = failed ? 1 : 0
    } else { console.error('用法：bash scripts/operator.sh rehearse-restore'); process.exitCode = 2 }
  } catch (e) { console.error(`✗ 演练中断：${explain(e)}`); process.exitCode = 1 }
}
