import type { Op } from '#core/types.ts'
export const exportOps: Op[] = []
import type { JobHandler } from '#domain/worker.ts'
export const exportJobs: Record<string, JobHandler> = {}
