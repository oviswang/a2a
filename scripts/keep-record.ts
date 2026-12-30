/**
 * node scripts/keep-record.ts <file>      (bash scripts/operator.sh keep-record)
 * Writes down what is taken back at this moment, without any text or name, for the day on which the database itself is gone. See keepRecord. Only reads. Uses MIGRATE_DATABASE_URL.
 */
import { writeFileSync } from 'node:fs'
import { keepRecord } from './compare-old.ts'

const url = process.env['MIGRATE_DATABASE_URL'], file = process.argv[2]
if (!url || !file) { console.error('Set MIGRATE_DATABASE_URL and name a new file'); process.exit(2) }
try { const k = await keepRecord(url); writeFileSync(file, JSON.stringify(k), { mode: 0o600, flag: 'wx' }); console.log(`✓ 已写好：${k.rows['orgs']!.length} 个组织，${k.rows['memberships']!.length} 条成员记录。里面只有编号、状态和时间，没有姓名和正文。`) } catch (e) { console.error(`✗ 没有写好：${(e as Error).message}`); process.exit(1) }
