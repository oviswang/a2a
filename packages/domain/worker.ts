/** Drains the transactional outbox. Authorization never depends on this having run. */
import type { Env } from '#core/types.ts'
import type { Tx } from '#core/db.ts'
import { exportGaveUp, exportJobs } from '#ops/exports.ts'
import { learningJobs } from '#ops/learning.ts'
import { businessJobs } from '#ops/business.ts'
import { capabilityJobs } from '#ops/capabilities.ts'

export interface Job { env: Env; tx: Tx; org: string; now: Date; key: string; payload: any }
export type JobHandler = (job: Job) => Promise<void>
const handlers: Record<string, JobHandler> = { ...exportJobs, ...learningJobs, ...businessJobs, ...capabilityJobs }
/** What to tell people when a job is parked for good. */
const gaveUp: Record<string, JobHandler> = { ...exportGaveUp }
export const MAX_ATTEMPTS = 5

/** Processes everything currently due and returns how many jobs ran. Each job is its own transaction. */
export async function drainOutbox(env: Env, limit = 200): Promise<number> {
  let ran = 0
  const orgs = await env.db.tx({}, (tx) => tx.rows<{ orgs_with_due_work: string }>('SELECT orgs_with_due_work()'))
  for (const { orgs_with_due_work: org } of orgs) {
    while (ran < limit) {
      const outcome = await env.db.tx({ org }, async (tx) => {
        const j = await tx.one(`SELECT * FROM outbox WHERE org_id=$1 AND status='queued' AND next_at<=now() ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`, [org])
        if (!j) return 'empty'
        const h = handlers[j['topic']]
        await tx.run('SAVEPOINT job')
        try {
          if (!h) throw Object.assign(new Error('no handler'), { code: 'NO_HANDLER' })
          await h({ env, tx, org, now: env.now(), key: j['event_key'], payload: j['payload'] })
          await tx.run(`UPDATE outbox SET status='done', attempts=attempts+1 WHERE org_id=$1 AND id=$2`, [org, j['id']])
        } catch (e) {
          await tx.run('ROLLBACK TO SAVEPOINT job')
          const code = String((e as { code?: string }).code ?? 'ERROR').slice(0, 40), attempts = j['attempts'] + 1
          await tx.run(`UPDATE outbox SET attempts=$3, last_error_code=$4, status=$5, next_at=now()+make_interval(secs => $6) WHERE org_id=$1 AND id=$2`,
            [org, j['id'], attempts, code, attempts >= MAX_ATTEMPTS ? 'manual_review' : 'queued', 2 ** attempts])
          env.log('job.failed', { topic: j['topic'], code, attempts })
          if (attempts >= MAX_ATTEMPTS) await gaveUp[j['topic']]?.({ env, tx, org, now: env.now(), key: j['event_key'], payload: j['payload'] })
        }
        return 'ran'
      })
      if (outcome === 'empty') break
      ran++
    }
  }
  return ran
}
