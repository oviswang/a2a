/** Background work. Nothing here decides access: every read checks expiry and rights by itself. */
import type { Env } from '#core/types.ts'
import { drainOutbox } from '#domain/worker.ts'
import { auditExport, endExport } from '#ops/exports.ts'
import type { UsageMeter } from './usage.ts'

/** Erases what has expired: unanswered confirmations with their content, session handles, sign-ins, tokens and export files. */
export async function sweepExpired(env: Env, maxUnused = 20_000): Promise<{ rows: number; exports: number }> {
  const now = env.now()
  const { rows, due } = await env.db.tx({}, async (tx) => ({
    rows: Number((await tx.one('SELECT sweep_expired($1) AS n', [now]))!['n'])
      + await tx.run('DELETE FROM web_sessions WHERE expires_at<=$1', [now])
      + await tx.run('DELETE FROM oauth_store WHERE expires_at<=now()')
      // Registrations not approved for a long time. One with a live grant is kept, whatever its age.
      + await tx.run(`DELETE FROM oauth_store c WHERE model='Client' AND (payload->>'client_id_issued_at')::bigint < extract(epoch FROM now()) - 30*86400
          AND NOT EXISTS (SELECT 1 FROM oauth_store g WHERE g.model='Grant' AND g.payload->>'clientId'=c.id)
          AND NOT EXISTS (SELECT 1 FROM oauth_store u WHERE u.model='ClientUse' AND u.id=c.id)`)
      // Anybody may register, so there is also a bound on how many wait to be approved: the oldest go first.
      + await tx.run(`DELETE FROM oauth_store WHERE model='Client' AND id IN (SELECT c.id FROM oauth_store c WHERE c.model='Client'
          AND NOT EXISTS (SELECT 1 FROM oauth_store g WHERE g.model='Grant' AND g.payload->>'clientId'=c.id) AND NOT EXISTS (SELECT 1 FROM oauth_store u WHERE u.model='ClientUse' AND u.id=c.id)
          ORDER BY (c.payload->>'client_id_issued_at')::bigint DESC OFFSET $1)`, [maxUnused]),
    due: await tx.rows('SELECT org_id, export_id FROM expired_exports($1)', [now]),
  }))
  let exports = 0, failure: unknown
  for (const { org_id: org, export_id: id } of due) {
    // One file that cannot be deleted now must not keep the others. It is tried again at the next sweep.
    try {
      await env.db.tx({ org }, async (tx) => {
        const e = await tx.one('SELECT object_key FROM exports WHERE org_id=$1 AND export_id=$2 FOR UPDATE', [org, id])
        if (!e) return
        if (e['object_key']) await env.objects.delete(org, e['object_key'])
        // A cancelled or failed export keeps that outcome; only one still open expires.
        if (await endExport(tx, id, 'expired', null)) await auditExport(tx, org, 'system:exports', 'export.expired', id)
        await tx.run('UPDATE exports SET object_key=NULL WHERE org_id=$1 AND export_id=$2', [org, id])
        await tx.run('DELETE FROM download_tickets WHERE org_id=$1 AND export_id=$2', [org, id])
      })
      exports++
    } catch (e) { failure ??= e }
  }
  if (failure) throw failure
  return { rows, exports }
}
/** What has been over for a month, see migration 039. */
export const cleanUp = (env: Env): Promise<number> => env.db.tx({}, async (tx) => Number((await tx.one('SELECT clean_up($1) AS n', [env.now()]))!['n']))

export interface Jobs { stop(): Promise<void> }
export function startJobs(env: Env, usage: UsageMeter, everyMs = 2_000, sweepEveryMs = 60_000): Jobs {
  const loop = (name: string, ms: number, work: () => Promise<unknown>) => {
    let timer: NodeJS.Timeout | undefined, running: Promise<void> = Promise.resolve(), stopped = false, wait = ms
    const tick = () => {
      // Each failure in a row doubles the wait, up to a minute, so that an outage is neither hammered nor written down every two seconds.
      running = work().then(() => { wait = ms }, (e) => { wait = Math.max(ms, Math.min(wait * 2, 60_000)); env.log('job.loop_failed', { loop: name, code: String((e as { code?: string }).code ?? 'ERROR').slice(0, 40) }) })
        .then(() => { if (!stopped) timer = setTimeout(tick, wait) })
    }
    timer = setTimeout(tick, 0)
    return async () => { stopped = true; clearTimeout(timer); await running }
  }
  const stops = [loop('outbox', everyMs, () => drainOutbox(env)), loop('sweep', sweepEveryMs, () => sweepExpired(env)), loop('usage', sweepEveryMs, () => usage.flush()), loop('cleanup', 6 * 3600_000, () => cleanUp(env))]
  return { stop: async () => { await Promise.all(stops.map((s) => s())) } }
}
