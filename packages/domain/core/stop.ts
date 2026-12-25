/**
 * The operator's emergency stop for the whole service (scripts/service-control.ts, docs/deploy.md section 八). Nothing in the service
 * can switch it. While it is on, no content comes in or goes out as an export; signing in, reading, and taking away or stopping go on.
 */
import type { Op } from './types.ts'
import type { Tx } from './db.ts'
import { AppError, fail } from './errors.ts'

export const STOPPED = '服务运营方已暂停整个服务的写入，这次没有执行。登录、查找和阅读照常，撤销授权、停用内容和移除成员也照常。恢复以后请重新操作。'
const IN_ENGLISH = 'The operator has paused writing for the whole service. This was not done. Signing in, searching and reading still work, and so do revoking access, suspending content and removing members. Do it again once writing is resumed. Do not keep retrying.'

/** Whether an operation goes on during a stop. */
export const goesOn = (op: Op): boolean => !op.write || (op.allowWhenStopped ?? (op.scope === 'user' || !!op.allowWhenPaused))
/** Told "no", the transaction may finish: the operator's command waits for it. So ask in the transaction that writes, before it writes. */
export const writesStopped = async (tx: Tx): Promise<boolean> => (await tx.one('SELECT writes_stopped() AS yes'))!['yes']
export async function refuseWhenStopped(tx: Tx): Promise<void> {
  // Not retryable by itself: an agent would only repeat it until somebody resumes.
  if (await writesStopped(tx)) throw new AppError('UNAVAILABLE', STOPPED, { retryable: false, details: { reason: 'service_writes_stopped', message_en: IN_ENGLISH } })
}
/** For an operation that only adds something with some inputs: refuses while the organization's owner or the operator has paused writes. */
export async function refuseWhenPaused(tx: Tx, orgId: string, message?: string): Promise<void> {
  if ((await tx.one('SELECT writes_paused FROM orgs WHERE id=$1', [orgId]))!['writes_paused']) fail('UNAVAILABLE', message ?? '组织已暂停写入。')
  await refuseWhenStopped(tx)
}
