import type { Op } from '#core/types.ts'
export const businessOps: Op[] = []
import type { JobHandler } from '#domain/worker.ts'
export const businessJobs: Record<string, JobHandler> = {}
