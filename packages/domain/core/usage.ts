/** What each organization uses: requests per day and bytes stored, kept in org_usage. */
import type { Env } from './types.ts'
import type { Tx } from './db.ts'

const add = (tx: Tx, bucket: string, now: Date, n: number, how: 'add' | 'set') => tx.run(
  `INSERT INTO org_usage(org_id,bucket,window_start,used) VALUES (app_org(),$1,date_trunc('day',$2::timestamptz,'UTC'),$3)
   ON CONFLICT (org_id,bucket,window_start) DO UPDATE SET used=excluded.used${how === 'add' ? '+org_usage.used' : ''}`, [bucket, now, n])

export const recordRequests = (env: Env, org: string, n: number): Promise<void> => env.db.tx({ org }, async (tx) => { await add(tx, 'requests', env.now(), n, 'add') })
/** Reads every table of the org, so the service does this about once an hour for each. What was added while it read is kept: rather too much than too little. */
export const measureStorage = (env: Env, org: string): Promise<void> => env.db.tx({ org }, async (tx) => {
  const before = await storedBytes(tx, org), measured = (await tx.one('SELECT org_stored_bytes() AS n'))!['n'] as number, meanwhile = Math.max(0, await storedBytes(tx, org, true) - before)
  await add(tx, 'stored_bytes', env.now(), measured + meanwhile, 'set')
})
/**
 * Counts what this transaction has written at once, so that an organization cannot write on until the next measuring. That is about as much as the
 * measuring will find, or more, because text is packed and what waits for a yes goes again. The last statement of the transaction: all writes of the org wait for this row.
 */
export async function countStored(env: Env, tx: Tx, org: string): Promise<void> {
  if (!env.storageLimit) return
  const n = tx.written
  await tx.run(`INSERT INTO org_usage(org_id,bucket,window_start,used) VALUES ($1,'stored_bytes',date_trunc('day',$2::timestamptz,'UTC'),$3::bigint+$4)
    ON CONFLICT (org_id,bucket,window_start) DO UPDATE SET used=org_usage.used+$4`, [org, env.now(), await storedBytes(tx, org), n])
}
export const isFull = async (env: Env, tx: Tx, org: string): Promise<boolean> => !!env.storageLimit && await storedBytes(tx, org) >= env.storageLimit
export const storedBytes = async (tx: Tx, org: string, lock = false): Promise<number> =>
  (await tx.one(`SELECT used FROM org_usage WHERE org_id=$1 AND bucket='stored_bytes' ORDER BY window_start DESC LIMIT 1${lock ? ' FOR UPDATE' : ''}`, [org]))?.['used'] ?? 0
