import type { Op } from '#core/types.ts'
import { findOps } from '#domain/assets/find.ts'
import { documentOps } from '#domain/assets/documents.ts'
import { shareOps } from '#domain/assets/share.ts'
import { firstUseOps } from '#domain/assets/first-use.ts'
import { preparedOps } from '#domain/assets/prepared.ts'
import { startOps } from '#domain/assets/start.ts'
import { submissionOps } from '#domain/assets/submissions.ts'
import { conflictOps } from '#domain/assets/conflicts.ts'
import { rightsOps } from '#domain/assets/rights.ts'

export const assetOps: Op[] = [...findOps, ...shareOps, ...documentOps, ...submissionOps, ...conflictOps, ...rightsOps, ...firstUseOps, ...startOps, ...preparedOps]
