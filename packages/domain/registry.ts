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
import { identitySchemas } from './schemas/identity.ts'
import { assetSchemas } from './schemas/assets.ts'
import { capabilitySchemas } from './schemas/capabilities.ts'
import { evaluationSchemas } from './schemas/evaluation.ts'
import { learningSchemas } from './schemas/learning.ts'
import { businessSchemas } from './schemas/business.ts'
import { pilotSchemas } from './schemas/pilot.ts'
import { exportSchemas } from './schemas/exports.ts'
import { usageSchemas } from './schemas/usage.ts'
import type { OpDoc } from './schemas/types.ts'

/** Every operation says what it returns and gives an example. A missing or left-over description stops the service from starting. */
export function describeOps(ops: readonly Op[], docs: Record<string, OpDoc>): (Op & OpDoc)[] {
  const stray = Object.keys(docs).filter((name) => !ops.some((o) => o.name === name))
  if (stray.length) throw new Error(`output schema without an operation: ${stray.join(', ')}`)
  return ops.map((o) => { const doc = docs[o.name]; if (!doc?.output || !doc.example) throw new Error(`${o.name}: no output schema or example`); return { ...o, ...doc } })
}

export const allOps = describeOps([...identityOps, ...assetOps, ...capabilityOps, ...evaluationOps, ...learningOps, ...businessOps, ...pilotOps, ...exportOps, ...usageOps],
  { ...identitySchemas, ...assetSchemas, ...capabilitySchemas, ...evaluationSchemas, ...learningSchemas, ...businessSchemas, ...pilotSchemas, ...exportSchemas, ...usageSchemas })
const byName = new Map(allOps.map((o) => [o.name, o]))
if (byName.size !== allOps.length) throw new Error('duplicate operation name')
export const getOp = (name: string): (Op & OpDoc) | undefined => byName.get(name)
