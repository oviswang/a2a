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
export const fail = (code: Code, message: string, details?: Record<string, unknown>): never => { throw new AppError(code, message, details ? { details } : {}) }
/** Missing and invisible look identical to the caller. */
export const notFound = (): never => fail('NOT_FOUND', '没有找到可访问的内容。')
