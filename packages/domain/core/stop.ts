/**
 * The operator's emergency stop for the whole service (scripts/service-control.ts, docs/deploy.md section 八). Nothing in the service
 * can switch it. While it is on, no content comes in or goes out as an export; signing in, reading, and taking away or stopping go on.
 */
import type { Env, Op } from './types.ts'
import type { Tx } from './db.ts'
import { AppError } from './errors.ts'

export const STOPPED = '服务运营方已暂停整个服务的写入，这次没有执行。登录、查找和阅读照常，撤销授权、停用内容和移除成员也照常。恢复以后请重新操作。'

/** Whether an operation goes on during a stop. */
export const goesOn = (op: Op): boolean => !op.write || (op.allowWhenStopped ?? (op.scope === 'user' || !!op.allowWhenPaused))
/** Told "no", the transaction may finish: the operator's command waits for it. So ask in the transaction that writes, before it writes. */
export const writesStopped = async (tx: Tx): Promise<boolean> => (await tx.one('SELECT writes_stopped() AS yes'))!['yes']
export async function refuseWhenStopped(tx: Tx): Promise<void> {
  // Not retryable by itself: an agent would only repeat it until somebody resumes.
  if (await writesStopped(tx)) throw new AppError('UNAVAILABLE', STOPPED, { retryable: false, details: { reason: 'service_writes_stopped' } })
}
/** ORG_LEARNING=off: nothing new of what organization learning adds. Everything else goes on, also reading, taking back and exporting what is there of it. Without `input` only what is new work altogether is known. */
export function refuseNewLearning(env: Env, op: Op, input: unknown): void {
  if (env.orgLearning === 'off' && (op.orgLearning === true || (input !== undefined && op.orgLearning?.((input ?? {}) as Record<string, unknown>)))) throw new AppError('UNAVAILABLE', '这项功能目前关闭，这次没有执行。', { retryable: false, details: { reason: 'org_learning_off' } })
}
/** An owner paused writing in one organization. Not retryable either, and no right is missing. */
export const paused = (message = '这个组织现在不接收新内容，这次没有提交。查找和使用方法照常。请不要重试，也不要申请更多权限。'): AppError => new AppError('UNAVAILABLE', message, { retryable: false, details: { reason: 'org_writes_paused' } })
/** For an operation that only adds something with some inputs: refuses while the organization's owner or the operator has paused writes. */
export async function refuseWhenPaused(tx: Tx, orgId: string, message?: string): Promise<void> {
  if ((await tx.one('SELECT writes_paused FROM orgs WHERE id=$1', [orgId]))!['writes_paused']) throw paused(message)
  await refuseWhenStopped(tx)
}
