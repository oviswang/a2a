/**
 * node scripts/service-control.ts stop-writes | resume-writes | status | retry-jobs
 * For the operator alone: it needs MIGRATE_DATABASE_URL, the table owner. The service's own login can read the stop and not change it.
 * It says how things stand and names organizations by number, never content.
 */
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import type { Row } from '#core/db.ts'

const time = (d: Date): string => `${d.toISOString().slice(0, 19).replace('T', ' ')} UTC`
export type Control = 'stop-writes' | 'resume-writes' | 'status' | 'retry-jobs'

/** Returns what to tell the operator. `waitSeconds`: how long to wait for writes that had begun before the stop. */
export async function control(url: string, what: Control, waitSeconds = 60): Promise<string[]> {
  const c = new pg.Client({ connectionString: url }), one = async (sql: string): Promise<Row | undefined> => (await c.query(sql)).rows[0]
  await c.connect()
  try {
    const open = () => one('SELECT stopped_at FROM write_stops WHERE resumed_at IS NULL')
    if (what === 'stop-writes') {
      // Committed first, so whoever asks from now on is refused. Then the lock: it comes once everything that began earlier is over.
      await c.query('INSERT INTO write_stops DEFAULT VALUES ON CONFLICT DO NOTHING')
      const since = time((await open())!['stopped_at'])
      try { await c.query(`SET lock_timeout='${waitSeconds}s'`); await c.query('SELECT pg_advisory_lock(7238)'); await c.query('SELECT pg_advisory_unlock(7238)') } catch (e) {
        if ((e as { code?: string }).code !== '55P03') throw e
        return [`全服务写入已停止（${since}），但 ${waitSeconds} 秒后仍有之前开始的写入没有结束。`, '请再运行一次本命令。仍然如此，就在 Render 重启服务 a2a-api，没有结束的写入会作废。']
      }
      return [`✓ 全服务写入已停止（${since}）。之前开始的写入都已结束，新的一律拒绝。`, '登录、查找、阅读、撤销授权、停用内容、移除成员照常可用。', '恢复：bash scripts/operator.sh resume-writes']
    }
    if (what === 'resume-writes') {
      const r = await one('UPDATE write_stops SET resumed_at=now() WHERE resumed_at IS NULL RETURNING stopped_at, resumed_at')
      return r ? [`✓ 写入已恢复。这次从 ${time(r['stopped_at'])} 停到 ${time(r['resumed_at'])}。`, '停止期间没有执行的操作不会自动补做，需要本人重新发起。等待中的后台任务会继续。'] : ['写入本来就没有停止，没有改动。']
    }
    if (what === 'retry-jobs') {
      // Giving up an export closes it, so its owner knows. Running the job again would do nothing and only take it off the list.
      const again = (await c.query(`UPDATE outbox SET status='queued', attempts=0, next_at=now() WHERE status='manual_review' AND topic<>'export.build'`)).rowCount
      const closed = (await one(`SELECT count(*) AS n FROM outbox WHERE status='manual_review' AND topic='export.build'`))!['n']
      return [`已把 ${again} 项放弃的后台任务重新排队。`, ...(Number(closed) ? [`另有 ${closed} 个没有做成的导出不能重排：它们已经结束。原因排除后，请组织的所有者重新申请导出。`] : [])]
    }
    const stop = await open(), cleaned = (await one(`SELECT finished_at, finished_at < now() - interval '13 hours' AS late FROM upkeep WHERE job='clean_up'`)), late = (await one(`SELECT count(*) AS n, min(next_at) AS since FROM outbox WHERE status='queued' AND next_at < now() - interval '5 minutes'`))!
    const given = (await c.query(`SELECT org_id, topic, last_error_code AS code, count(*) AS n, max(next_at) AS last FROM outbox WHERE status='manual_review' GROUP BY 1,2,3 ORDER BY 5 DESC LIMIT 50`)).rows as Row[]
    const over = (await c.query(`SELECT org_id, keep_until FROM org_closures WHERE status='requested' AND keep_until<=now() ORDER BY keep_until, org_id`)).rows as Row[]
    return [stop ? `写入：已停止，从 ${time(stop['stopped_at'])} 起` : '写入：正常',
      `等待超过 5 分钟的后台任务：${late['n']}${late['since'] ? `，最早的本应在 ${time(late['since'])} 运行` : ''}`,
      `清理结束满 30 天的记录（每 6 小时）：${cleaned ? `最近一次完成于 ${time(cleaned['finished_at'])}${cleaned['late'] ? '，已经晚了。请查日志里的 job.loop_failed' : ''}` : '还没有完成过'}`,
      `已放弃、等待人工处理的后台任务：${given.length ? '' : '没有'}`, ...given.map((g) => `- ${g['org_id']} · ${g['topic']} · ${g['code']} × ${g['n']} · 最近 ${time(g['last'])}${g['topic'] === 'export.build' ? ' · 由组织所有者重新申请导出' : ''}`),
      `保留期已满、等你删除的组织：${over.length ? '' : '没有'}`, ...over.map((o) => `- ${o['org_id']} · 期满于 ${time(o['keep_until'])} · 删除：bash scripts/operator.sh delete-org`)]
  } finally { await c.end() }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env['MIGRATE_DATABASE_URL'], what = process.argv[2] as Control
  if (!url || !['stop-writes', 'resume-writes', 'status', 'retry-jobs'].includes(what)) { console.error('MIGRATE_DATABASE_URL=<owner> node scripts/service-control.ts stop-writes|resume-writes|status|retry-jobs'); process.exit(2) }
  try { console.log((await control(url, what)).join('\n')) } catch (e) {
    const { code, message } = e as { code?: string; message: string }
    console.error(code === '42P01' ? '数据库还没有这个开关。请先运行：bash scripts/operator.sh upgrade' : `没有完成：${code ?? message}。如果是要停止写入，请不要当作已经停止。`); process.exit(1)
  }
}
