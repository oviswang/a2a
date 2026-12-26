/** An organization whose owner closed it, after the date they chose: nobody reads it any more, and the operator deletes it (scripts/erase.ts). */
import type { Tx } from './db.ts'
import { AppError } from './errors.ts'

export const OVER = '这个组织已注销，保留期已满，内容不能再查看，等服务运营方删除。所有者在删除之前仍可以用 cancel_org_closure 取消注销。'
/** How long a backup is kept at most: scripts/backup.ts deletes older ones, and the privacy policy says this number. Each backup holds every organization, so none can be deleted for the sake of one. */
export const BACKUP_DAYS = 30
export const isOver = async (tx: Tx, orgId: string, now: Date): Promise<boolean> => !!await tx.one(`SELECT 1 FROM org_closures WHERE org_id=$1 AND status='requested' AND keep_until<=$2`, [orgId, now])
/** For every operation there but the one that takes the closing back. */
export async function refuseWhenOver(tx: Tx, orgId: string, now: Date): Promise<void> { if (await isOver(tx, orgId, now)) throw new AppError('UNAVAILABLE', OVER, { retryable: false }) }
