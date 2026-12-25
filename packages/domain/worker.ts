/** Drains the transactional outbox. Authorization never depends on this having run. */
import type { Env } from '#core/types.ts'
import type { Tx } from '#core/db.ts'
import { writesStopped } from '#core/stop.ts'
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

/** Work that brings content in or sends it out waits while the operator has stopped all writes. Whatever takes something away goes on. */
const WAITS = ['export.build', 'receipt.apply', 'receipts.sweep', 'contributions.publish']

/** Processes everything currently due and returns how many jobs ran. Each job is its own transaction. */
export async function drainOutbox(env: Env, limit = 200): Promise<number> {
  let ran = 0, orgs = (await env.db.tx({}, (tx) => tx.rows<{ orgs_with_due_work: string }>('SELECT orgs_with_due_work()'))).map((r) => r.orgs_with_due_work)
  // One job for each organization in turn, so a long queue of one never holds up the others.
  while (orgs.length && ran < limit) {
    const more: string[] = []
    for (const org of orgs) if (ran < limit && await runNext(env, org)) { ran++; more.push(org) }
    orgs = more
  }
  return ran
}

async function runNext(env: Env, org: string): Promise<boolean> {
  // The attempt is counted before the work and by itself. A job that takes the whole process down has then used it up, and stops after the last.
  const j = await env.db.tx({ org }, async (tx) => tx.one(`UPDATE outbox SET attempts=attempts+1, next_at=now()+make_interval(secs => 2 ^ (attempts+1)) WHERE org_id=$1 AND id=(
      SELECT id FROM outbox WHERE org_id=$1 AND status='queued' AND next_at<=now() AND NOT topic = ANY($2) ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`, [org, await writesStopped(tx) ? WAITS : []]))
  if (!j) return false
  const { id, topic, attempts } = j as { id: number; topic: string; attempts: number }
  await env.db.tx({ org }, async (tx) => {
    const job: Job = { env, tx, org, now: env.now(), key: j['event_key'], payload: j['payload'] }
    // Not ours any more if it took so long to get here that somebody else started it.
    if (!await tx.one(`SELECT 1 FROM outbox WHERE org_id=$1 AND id=$2 AND status='queued' AND attempts=$3 FOR UPDATE`, [org, id, attempts])) return
    if (WAITS.includes(topic) && await writesStopped(tx)) return void await tx.run('UPDATE outbox SET attempts=attempts-1, next_at=now() WHERE org_id=$1 AND id=$2', [org, id])
    const attempt = async (work: () => Promise<unknown>): Promise<string | undefined> => {
      await tx.run('SAVEPOINT job')
      try { await work(); return undefined } catch (e) {
        await tx.run('ROLLBACK TO SAVEPOINT job')
        return String((e as { code?: string }).code ?? 'ERROR').slice(0, 40)
      }
    }
    const h = handlers[topic], code = attempts > MAX_ATTEMPTS ? 'NOT_FINISHED' : !h ? 'NO_HANDLER' : await attempt(() => h(job))
    if (!code) return void await tx.run(`UPDATE outbox SET status='done' WHERE org_id=$1 AND id=$2`, [org, id])
    const over = attempts >= MAX_ATTEMPTS
    await tx.run('UPDATE outbox SET last_error_code=$3, status=$4 WHERE org_id=$1 AND id=$2', [org, id, code, over ? 'manual_review' : 'queued'])
    env.log('job.failed', { topic, code, attempts, org_id: org })
    const tell = over && gaveUp[topic]
    if (tell && await attempt(() => tell(job))) env.log('job.failed', { topic: `${topic}:gave_up`, code: 'ERROR', attempts, org_id: org })
  })
  return true
}
