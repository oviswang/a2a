/**
 * Rehearses a release rollback on a throwaway database: stop writes, step the schema back to the
 * core, compare, step forward again, compare, resume. Never touches the database in DATABASE_URL.
 */
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import pg from 'pg'
import { Db } from '#core/db.ts'
import { newId } from '#core/util.ts'
import { migrate } from './migrate.ts'
import { readState } from './legacy-import.ts'
import { seedDemo } from './seed.ts'

const CORE = '006_access'
const admin = process.env['TEST_DATABASE_URL'] ?? execFileSync('bash', [fileURLToPath(new URL('./pg-local.sh', import.meta.url)), 'start'], { encoding: 'utf8' }).trim()
const name = `rollback_${newId('x').slice(2, 14)}`, u = new URL(admin); u.pathname = `/${name}`; const url = u.toString()
const c = new pg.Client({ connectionString: admin }); await c.connect()
await c.query(`CREATE DATABASE ${name}`)
const ledger = async () => { const d = new pg.Client({ connectionString: url }); await d.connect(); try { return (await d.query('SELECT (SELECT count(*) FROM audit_log) AS audit, (SELECT count(*) FROM outbox) AS queued')).rows[0] } finally { await d.end() } }
const step = (s: string) => console.log(`✓ ${s}`)
try {
  await migrate(url, 'up')
  const db = new Db(url, 2); await seedDemo(db)
  await db.tx({ user: 'user_mei', org: 'studio' }, async (tx) => {
    await tx.run(`INSERT INTO audit_log(org_id,actor,action,object_ref,detail) VALUES ('studio','user_mei','demo.after_release','skill@1','{}')`)
    await tx.run(`INSERT INTO outbox(org_id,topic,event_key,payload) VALUES ('studio','impact.rebuild','demo','{}')`)
    await tx.run(`UPDATE orgs SET writes_paused=true, connectors_paused=true, exports_paused=true WHERE id='studio'`)
  })
  await db.close()
  const before = await readState(url), events = await ledger()
  step('写入、连接器和导出已暂停')
  const later = (await migrate(url, 'status')).map((l) => l.split(' ')[1]!).filter((n) => n > CORE)
  const down = await migrate(url, 'down', later.length)
  assert.deepEqual(down, later.toReversed()); step(`结构回退 ${down.length} 步，到 ${CORE}`)
  assert.deepEqual(await ledger(), events); step(`新增事件仍在，可供对账：审计 ${events.audit} 条，待处理 ${events.queued} 条`)
  assert.deepEqual(await readState(url), before); step('组织、数量、正文摘要、许可和可用版本与回退前一致')
  await migrate(url, 'up')
  assert.deepEqual(await readState(url), before); assert.deepEqual(await ledger(), events); step('重新升级后仍然一致')
} finally { await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await c.end() }
