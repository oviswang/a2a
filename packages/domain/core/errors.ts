/** Machine codes shared by HTTP and MCP. HTTP status is fixed per code. */
export const STATUS = {
  UNAUTHENTICATED: 401, FORBIDDEN: 403, UNTRUSTED_SESSION: 403, ORG_NOT_SELECTED: 403, CONFIRMATION_REQUIRED: 403,
  NOT_FOUND: 404, CONFLICT: 409, IDEMPOTENCY_CONFLICT: 409, BASELINE_CONFLICT: 409, LAST_OWNER: 409, NEW_SESSION_REQUIRED: 409,
  INVALID: 422, UNSUPPORTED_CONTENT: 422, SENSITIVE_CONTENT: 422, NOT_READY: 422, PRECONDITION: 422,
  QUOTA: 429, BUDGET: 429, UNAVAILABLE: 503, INTERNAL: 500,
} as const
export type Code = keyof typeof STATUS

export class AppError extends Error {
  readonly code: Code
  readonly retryable: boolean
  readonly details: Record<string, unknown> | undefined
  constructor(code: Code, message: string, opts: { retryable?: boolean; details?: Record<string, unknown> } = {}) {
    super(message)
    this.code = code
    this.retryable = opts.retryable ?? (code === 'QUOTA' || code === 'UNAVAILABLE')
    this.details = opts.details
  }
  get status(): number { return STATUS[this.code] }
}
/** Our own code for a request that waited too long for a connection; the pool gives none. */
export const POOL_FULL = 'POOL_FULL'
export const fail = (code: Code, message: string, details?: Record<string, unknown>): never => { throw new AppError(code, message, details ? { details } : {}) }
/** Everything that could do it is taken. Nothing was done, and the same request may simply be sent again. */
export const BUSY = '服务现在很忙，这次没有执行。请稍后重试。'
/** PostgreSQL errors that say something about the request. Undefined: a fault of ours. */
export function fromDatabase(e: unknown): AppError | undefined {
  switch ((e as { code?: string } | undefined)?.code) {
    case '40001': case '40P01': case '55P03': return new AppError('UNAVAILABLE', '并发冲突，请重试。')
    case POOL_FULL: return new AppError('UNAVAILABLE', BUSY)
    case '57014': return new AppError('UNAVAILABLE', '处理时间过长，已停止。请缩小范围后再试。')
    case '25006': return new AppError('UNAVAILABLE', '服务已暂停写入，请稍后再试。')            // the operator made the login read-only
    case '23505': return new AppError('CONFLICT', '记录已存在。')
    case '23503': return new AppError('NOT_FOUND', '引用的内容不存在或不可访问。')
    // failed check, unreadable value, out of range, a NUL character (two codes), nested too deep
    case '23514': case '22P02': case '22007': case '22003': case '22021': case '22P05': case '54001': return new AppError('INVALID', '输入值不符合要求。')
    default: return undefined
  }
}
/** Missing and invisible look identical to the caller. */
export const notFound = (): never => fail('NOT_FOUND', '没有找到可访问的内容。')
