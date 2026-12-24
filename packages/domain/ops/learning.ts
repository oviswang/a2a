import type { Op } from '#core/types.ts'
export const learningOps: Op[] = []
import type { JobHandler } from '#domain/worker.ts'
export const learningJobs: Record<string, JobHandler> = {}
