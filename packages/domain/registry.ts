import type { Op } from '#core/types.ts'
import { identityOps } from '#ops/identity.ts'
import { assetOps } from '#ops/assets.ts'
import { capabilityOps } from '#ops/capabilities.ts'
import { evaluationOps } from '#ops/evaluation.ts'
import { learningOps } from '#ops/learning.ts'
import { businessOps } from '#ops/business.ts'
import { pilotOps } from '#ops/pilot.ts'
import { exportOps } from '#ops/exports.ts'
import { usageOps } from '#ops/usage.ts'

export const allOps: readonly Op[] = [...identityOps, ...assetOps, ...capabilityOps, ...evaluationOps, ...learningOps, ...businessOps, ...pilotOps, ...exportOps, ...usageOps]
const byName = new Map(allOps.map((o) => [o.name, o]))
if (byName.size !== allOps.length) throw new Error('duplicate operation name')
export const getOp = (name: string): Op | undefined => byName.get(name)
