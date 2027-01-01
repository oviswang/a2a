/** What the privacy policy, the terms and the guide of the operator say about time, deletion and pausing, held against what the service does. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { BACKUP_DAYS } from '#core/closing.ts'
import { Alerts } from '#service/alerts.ts'
import { cleanUp, startJobs, tellClosures } from '#service/jobs.ts'
import { prune, withClient } from '../../scripts/backup.ts'
import { migrate } from '../../scripts/migrate.ts'
import { control } from '../../scripts/service-control.ts'
import { likeProduction } from '../../scripts/synthetic.ts'
import { seedDemo } from '../../scripts/seed.ts'
import { Db } from '#core/db.ts'
import { adminUrl, rejects, World, world } from '../harness.ts'
import { share, submit } from './assets-fixtures.ts'

const read = (f: string): string => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8'), [en, zh] = read('site/privacy/index.html').split('<article id="zh"') as [string, string]
const SAYS = { backup: [/Backups are deleted after (\d+) days at most/, /备份最多保留 (\d+) 天/], invitation: [/An invitation[^<]*is deleted (\d+) days after its end date/, /邀请里有[^<]*在到期 (\d+) 天后删除/], record: [/The record of actions is deleted after (\d+) days/, /操作记录在 (\d+) 天后删除/], rest: [/not carried out twice, are deleted after (\d+) days/, /而保留的回答，在 (\d+) 天后删除/] } as const
const days = (what: keyof typeof SAYS): number => { const [a, b] = SAYS[what].map((x, i) => Number(x.exec([en, zh][i]!)?.[1])); assert.equal(a, b, what); assert(a! > 0, what); return a! }

test('invitations and the record of who read what go after as many days as the policy says, and not a day earlier', async () => {
  const w = await world(), old = days('invitation'), record = days('record')
  await w.sql(`INSERT INTO invitations(org_id,invitation_id,org_name,inviter_alias,inviter_email,target_email,permissions,status,expires_at,created_by) SELECT 'studio','i_'||s||'_'||d,'x','mei','mei@demo.invalid','somebody@demo.invalid','{member}',s,$1::timestamptz-make_interval(days => d),'user_mei' FROM unnest('{pending,declined,revoked}'::text[]) s, unnest($2::int[]) d`, [w.clock, [old - 1, old + 1]])
  await w.sql(`INSERT INTO audit_log(org_id,actor,action,object_ref,at) SELECT 'studio', 'user_lin', a, a||d, now()-make_interval(days => d) FROM unnest('{asset.read,version.approved,version.suspended}'::text[]) a, unnest($1::int[]) d`, [[record - 1, record + 1]])
  await cleanUp(w.env)
  assert.deepEqual((await w.sql('SELECT invitation_id AS i FROM invitations ORDER BY 1')).map((r) => r.i), ['declined', 'pending', 'revoked'].map((s) => `i_${s}_${old - 1}`))
  assert.deepEqual((await w.sql(`SELECT object_ref AS r FROM audit_log ORDER BY 1`)).map((r) => r.r), [`asset.read${record - 1}`, `version.approved${record - 1}`, `version.approved${record + 1}`, `version.suspended${record - 1}`, `version.suspended${record + 1}`], 'who approved something, and why something was stopped, is shown with it and stays')
  assert.equal(days('rest'), 30)
  // The service's own login reaches neither, and cannot shorten the record by naming another day.
  for (const t of ['audit_log', 'invitations']) await assert.rejects(w.env.db.tx({ org: 'studio', user: 'user_mei' }, (tx) => tx.run(`DELETE FROM ${t}`)), /permission denied/, t)
  await w.env.db.tx({}, (tx) => tx.one(`SELECT clean_up(now()+interval '5 years', 1000)`)); assert.equal((await w.sql(`SELECT count(*)::int AS n FROM audit_log WHERE object_ref=$1`, [`asset.read${record - 1}`]))[0].n, 1)
})

test('nobody in an organization can see the record of actions, and the policy says so', async () => {
  assert.match(en, /Nobody in your organization can see this record/); assert.match(zh, /你的组织里没有人能看到这份记录/)
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), lin = await w.session('lin', 'claude_code', 'studio'); await lin.call('get_version', { ref: 'skill@1' })
  for (const op of ['get_org_usage', 'list_members', 'learning_metrics', 'list_exports']) assert.doesNotMatch(JSON.stringify(await mei.call(op, {}).catch(() => null)), /asset\.read/)
})

test('the operator hears of an organization whose time is over, once a week, until it is deleted or the closure is taken back', async () => {
  const w = await world(), heard: [string, unknown][] = [], env = Object.assign(Object.create(w.env), { log: (e: string, f: unknown) => { heard.push([e, f]) }, now: () => new Date() }), told = async () => { heard.length = 0; await tellClosures(env); return heard.splice(0) }
  await w.sql(`INSERT INTO org_closures(org_id,closure_id,status,keep_until,backups,requested_by,requested_at) VALUES ('studio','c1','requested',now()+interval '1 day','expire_normally','user_mei',now()), ('guild','c2','cancelled',now()-interval '1 day','expire_normally','user_lin',now())`)
  assert.deepEqual(await told(), []); assert.match((await control(w.url, 'status')).at(-1)!, /等你删除的组织：没有/)
  await w.sql(`UPDATE org_closures SET keep_until=now()-interval '1 minute' WHERE closure_id='c1'`)
  assert.deepEqual(await told(), [['closure.due', { org_id: 'studio' }]]); assert.deepEqual(await told(), [], 'not every hour')
  await w.sql(`UPDATE org_closures SET operator_told_at=now()-interval '8 days'`); assert.equal((await told()).length, 1)
  assert.match((await control(w.url, 'status')).join('\n'), /等你删除的组织：\n- studio · 期满于 .* · 删除：bash scripts\/operator\.sh delete-org/)
  // It is part of the background work, and reaches the phone with nothing but its name, the time and the number.
  await w.sql('UPDATE org_closures SET operator_told_at=NULL'); const sent: string[] = [], alerts = new Alerts(async (t) => { sent.push(t) }, () => {}, 20), watched = alerts.watch(env), jobs = startJobs(watched, { flush: async () => {} } as never, 20, 20)
  for (const end = Date.now() + 5_000; !sent.length && Date.now() < end;) await new Promise((r) => setTimeout(r, 20)); await jobs.stop(); await alerts.close()
  assert.match(sent.join('\n'), /^A2A\.FUN\nclosure\.due ×1 · studio · [\d :-]+ UTC$/)
  await w.sql(`UPDATE org_closures SET status='cancelled', operator_told_at=NULL`); assert.deepEqual(await told(), [])
})

test('no copy is kept for longer than the policy, the page of an owner and the guide say', () => {
  assert.equal(days('backup'), BACKUP_DAYS); assert.match(read('docs/deploy.md'), new RegExp(`任何备份最多保留 ${BACKUP_DAYS} 天`)); for (const x of [new RegExp(`at most ${BACKUP_DAYS} days after`), new RegExp(`每份最多保留 ${BACKUP_DAYS} 天`)]) assert.match(read('docs/limits.md'), x)
  const folder = mkdtempSync(join(tmpdir(), 'a2a-prune-')); try {
    const name = (ago: number, end = '.dump') => `a2a-${new Date(Date.parse('2026-12-24T12:00:00Z') - ago * 86_400_000).toISOString().slice(0, 10)}${end}`
    const stay = [name(0), name(7, '.dump.gpg'), name(21, '.dump.gpg'), 'a2a-notes.txt', 'other-2020-01-01.dump', `x${name(90)}`], go = [name(24), name(28, '.dump.gpg'), name(400, '.dump.partial')]
    for (const f of [...stay, ...go]) writeFileSync(join(folder, f), 'x')
    assert.deepEqual(prune(folder, new Date('2026-12-24T12:00:00Z')), [...go].sort()); assert.deepEqual(readdirSync(folder).sort(), [...stay].sort())
    // Whatever a weekly routine leaves lying is gone before its last day.
    for (const f of stay) if (/^a2a-2/.test(f)) assert((Date.parse('2026-12-31') - Date.parse(f.slice(4, 14))) / 86_400_000 <= BACKUP_DAYS)
  } finally { rmSync(folder, { recursive: true }) }
})

test('proposals that somebody left behind before are withdrawn by the upgrade, in every organization, and it can be taken back and repeated', async () => {
  const c = new pg.Client({ connectionString: adminUrl }); await c.connect(); const p = await likeProduction(c, adminUrl), db = new Db(p.login, 4), w = new World(p.at(p.from), db)
  try {
    await seedDemo(db); w.clock = new Date(); await submit(await w.session('zhou', 'claude_code', 'studio'), share('failure', { title: 'LEFT BEHIND' })); await submit(await w.session('lin', 'claude_code', 'studio'), share('failure', { title: 'STILL HERE' }))
    await w.sql(`UPDATE memberships SET status='left', ended_at=now() WHERE user_id='user_zhou'`); await migrate(p.source, 'down', 15)
    assert.equal((await w.sql(`SELECT count(*)::int AS n FROM pg_policies WHERE policyname='owner_lookup' AND tablename IN ('invitations','audit_log','org_closures')`))[0].n, 0); await cleanUp(w.env)
    await migrate(p.source, 'up'); assert.deepEqual(await w.sql(`SELECT submitter_id AS s, status, content->>'title' AS t FROM submissions ORDER BY 1`), [{ s: 'user_lin', status: 'submitted', t: 'STILL HERE' }, { s: 'user_zhou', status: 'withdrawn', t: null }])
    await cleanUp(w.env); await tellClosures(w.env)
  } finally { await w.close(); await p.drop(); await c.end() }
})

test('while the upgrade waits for another table, everybody goes on writing, and one that was cut off can simply be run again', async () => {
  const c = new pg.Client({ connectionString: adminUrl }); await c.connect(); const p = await likeProduction(c, adminUrl), db = new Db(p.login, 4), w = new World(p.at(p.from), db)
  try {
    await seedDemo(db); w.clock = new Date(); await migrate(p.source, 'down', 15)
    const busy = new pg.Client({ connectionString: p.at(p.from) }); await busy.connect(); let up: Promise<unknown>
    try {
      await busy.query('BEGIN'); await busy.query('LOCK TABLE org_closures IN ACCESS SHARE MODE'); up = migrate(p.source, 'up'); up.catch(() => {})
      const there = async () => !!(await w.sql(`SELECT 1 FROM pg_indexes WHERE indexname='audit_log_age'`)).length
      for (const end = Date.now() + 10_000; !await there() && Date.now() < end;) await new Promise((r) => setTimeout(r, 50)); assert.ok(await there(), 'the index is there and its table is free again')
      await w.sql(`SET statement_timeout='300ms'; INSERT INTO audit_log(org_id,actor,action) VALUES ('studio','user_lin','asset.read'); RESET statement_timeout`)
    } finally { await busy.end() }
    assert.deepEqual(await up, ['047_kept_promises', '048_waiting_bytes', '049_platform_feedback', '050_first_use', '051_replies_in_chat', '052_reminders', '053_admitted_database', '054_version_stops', '055_own_confirmed', '056_question_answers', '057_requests', '058_exact_rechecks', '059_past_work', '060_chat_rules', '061_documents'])
    // As if it had been cut off after its last part and before it was noted.
    await migrate(p.source, 'down', 15); await w.sql(`DELETE FROM schema_migrations WHERE name='047_kept_promises'`); assert.deepEqual(await migrate(p.source, 'up'), ['047_kept_promises', '048_waiting_bytes', '049_platform_feedback', '050_first_use', '051_replies_in_chat', '052_reminders', '053_admitted_database', '054_version_stops', '055_own_confirmed', '056_question_answers', '057_requests', '058_exact_rechecks', '059_past_work', '060_chat_rules', '061_documents']); await cleanUp(w.env)
  } finally { await w.close(); await p.drop(); await c.end() }
})

test('an account and an organization can be paused and resumed with the commands of the guide, as it prints them', async () => {
  const c = new pg.Client({ connectionString: adminUrl }); await c.connect(); const p = await likeProduction(c, adminUrl), db = new Db(p.login, 4), w = new World(p.at(p.from), db)
  const run = (what: string, id: string) => withClient(p.source, async (x) => {
    const sql = new RegExp(`\`\`\`sql\\n-- ${what}\\n([\\s\\S]*?)\`\`\``).exec(read('docs/deploy.md'))?.[1] ?? assert.fail(what), out = await x.query(sql.replaceAll(/(user|org)_EXAMPLE/g, id)) as unknown as { command: string; rows: Record<string, string>[] }[]
    return Number(Object.values(out.filter((r) => r.command === 'SELECT').at(-1)!.rows[0]!)[0])
  })
  try {
    await seedDemo(db); w.clock = new Date(); const lin = await w.connect('lin', 'codex', { singleOrg: 'studio' }), zhou = await w.session('zhou', 'claude_code', 'studio'), mei = await w.session('mei', 'claude_code', 'studio')
    await w.sql(`INSERT INTO web_sessions(token_hash,user_id,csrf,expires_at) VALUES ('h','user_lin','c',now()+interval '1 day')`); assert.equal((await lin.call('get_version', { ref: 'skill@1' })).ref, 'skill@1')
    // One account.
    const signIn = async () => (await w.env.db.tx({}, (tx) => tx.one('SELECT * FROM upsert_user($1,$2,$3,$4,$5)', ['user_new', 'https://login.demo.invalid', 'lin', 'lin', 'lin@demo.invalid'])))
    assert.equal(await run('pause account', 'user_nobody'), 0); assert.equal(await run('pause account', 'user_lin'), 1)
    await rejects(lin.call('get_version', { ref: 'skill@1' }), 'UNAUTHENTICATED'); assert.deepEqual(await w.sql('SELECT 1 FROM web_sessions'), []); assert.equal((await zhou.call('get_version', { ref: 'skill@1' })).ref, 'skill@1')
    await signIn(); assert.equal((await w.sql(`SELECT count(*)::int AS n FROM memberships WHERE user_id='user_new'`))[0].n, 0, 'signing in again gives an empty account')
    assert.equal(await run('resume account', 'user_lin'), 1); await signIn(); assert.deepEqual(await w.sql(`SELECT id FROM users WHERE issuer='https://login.demo.invalid' AND subject='lin'`), [{ id: 'user_lin' }])
    assert.equal((await (await w.session('lin', 'claude_code', 'studio')).call('get_version', { ref: 'skill@1' })).ref, 'skill@1')
    // One organization, with its owner. Somebody removed earlier stays removed.
    await w.sql(`UPDATE memberships SET status='removed', ended_at=now() WHERE org_id='studio' AND user_id='user_zhou'`)
    assert.equal(await run('pause organization', 'org_nowhere'), 0); assert.equal(await run('pause organization', 'studio'), 2)
    await assert.rejects(mei.call('get_version', { ref: 'skill@1' })); assert.deepEqual((await (await w.connect('mei')).call('list_orgs')).organizations, []); assert.equal((await (await w.session('lin', 'claude_code', 'guild')).call('get_version', { ref: 'skill@1' })).ref, 'skill@1')
    assert.equal(await run('resume organization', 'studio'), 2); assert.equal((await mei.call('get_version', { ref: 'skill@1' })).ref, 'skill@1'); await rejects(zhou.call('whoami').then(() => zhou.call('get_version', { ref: 'skill@1' })), 'ORG_NOT_SELECTED')
    await rejects((await w.session('lin', 'claude_code', 'studio')).call('get_version', { ref: 'skill@1' }), 'UNAVAILABLE'); await mei.confirmed('set_org_controls', { access_paused: false }); assert.equal((await (await w.session('lin', 'claude_code', 'studio')).call('get_version', { ref: 'skill@1' })).ref, 'skill@1')
  } finally { await w.close(); await p.drop(); await c.end() }
})
