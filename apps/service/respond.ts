import type { Response } from 'express'
import { AppError } from '#core/errors.ts'

export interface ErrorBody { code: string; message: string; retryable: boolean; request_id: string; details?: Record<string, unknown> }
export function toAppError(e: unknown): AppError {
  if (e instanceof AppError) return e
  const parser = e as { type?: string; status?: number } | undefined          // body-parser and URL decoding errors
  if (parser?.status === 413) return new HttpError(413, 'INVALID', '内容超过大小限制。')
  if (parser?.status !== undefined && parser.status >= 400 && parser.status < 500) return new AppError('INVALID', '请求格式不正确。')
  return new AppError('INTERNAL', '服务暂时出错。')
}
export function errorBody(e: AppError, requestId: string): ErrorBody {
  // Operations write `details` for the caller. An internal error's details are a stack trace and stay here.
  return { code: e.code, message: e.message, retryable: e.retryable, request_id: requestId, ...(e.details && e.code !== 'INTERNAL' ? { details: e.details } : {}) }
}
/** Carries an HTTP-only status or headers that the shared code table does not know about. */
export class HttpError extends AppError {
  readonly httpStatus: number
  readonly headers: Record<string, string>
  constructor(httpStatus: number, code: ConstructorParameters<typeof AppError>[0], message: string, headers: Record<string, string> = {}) {
    super(code, message); this.httpStatus = httpStatus; this.headers = headers
  }
}
export function sendError(res: Response, e: unknown): void {
  const err = toAppError(e)
  if (res.headersSent) { res.end(); return }
  if (err instanceof HttpError) res.set(err.headers)
  res.status(err instanceof HttpError ? err.httpStatus : err.status).json(errorBody(err, res.locals['requestId']))
}
export const tooMany = (seconds: number): HttpError => new HttpError(429, 'QUOTA', '请求过于频繁，请稍后再试。', { 'Retry-After': String(seconds) })
