/** What each organization uses: requests per day and bytes stored, kept in org_usage. */
import type { Env } from './types.ts'
import type { Tx } from './db.ts'

const add = (tx: Tx, bucket: string, now: Date, n: number, how: 'add' | 'set') => tx.run(
  `INSERT INTO org_usage(org_id,bucket,window_start,used) VALUES (app_org(),$1,date_trunc('day',$2::timestamptz,'UTC'),$3)
   ON CONFLICT (org_id,bucket,window_start) DO UPDATE SET used=excluded.used${how === 'add' ? '+org_usage.used' : ''}`, [bucket, now, n])

export const recordRequests = (env: Env, org: string, n: number): Promise<void> => env.db.tx({ org }, async (tx) => { await add(tx, 'requests', env.now(), n, 'add') })
/** Reads every table of the org, so the service does this at most once an hour for each. */
export const measureStorage = (env: Env, org: string): Promise<void> => env.db.tx({ org }, async (tx) => {
  await add(tx, 'stored_bytes', env.now(), (await tx.one('SELECT org_stored_bytes() AS n'))!['n'], 'set')
})
export const storedBytes = async (tx: Tx, org: string): Promise<number> =>
  (await tx.one(`SELECT used FROM org_usage WHERE org_id=$1 AND bucket='stored_bytes' ORDER BY window_start DESC LIMIT 1`, [org]))?.['used'] ?? 0
