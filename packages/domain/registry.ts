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
import { questionOps } from '#ops/questions.ts'
import { platformOps } from '#ops/platform.ts'
import { inboxOps } from '#ops/inbox.ts'
import { prepareOps } from '#ops/prepare.ts'
import { replyOps } from '#ops/reply.ts'
import { requestOps } from '#ops/requests.ts'
import { weekOps } from '#ops/week.ts'
import { inboxSchemas } from './schemas/inbox.ts'
import { identitySchemas } from './schemas/identity.ts'
import { assetSchemas } from './schemas/assets.ts'
import { capabilitySchemas } from './schemas/capabilities.ts'
import { evaluationSchemas } from './schemas/evaluation.ts'
import { learningSchemas } from './schemas/learning.ts'
import { businessSchemas } from './schemas/business.ts'
import { pilotSchemas } from './schemas/pilot.ts'
import { exportSchemas } from './schemas/exports.ts'
import { usageSchemas } from './schemas/usage.ts'
import { questionSchemas } from './schemas/questions.ts'
import { requestSchemas } from './schemas/requests.ts'
import { platformSchemas } from './schemas/platform.ts'
import { prepareSchemas } from './schemas/prepare.ts'
import { replySchemas } from './schemas/reply.ts'
import { weekSchemas } from './schemas/week.ts'
import type { OpDoc } from './schemas/types.ts'
import { EFFECTS, type Effect } from './effects.ts'

/** Every operation says what it returns and gives an example, and one that writes also what it does to what was there. A missing or left-over description stops the service from starting. */
export function describeOps(ops: readonly Op[], docs: Record<string, OpDoc>, effects: Partial<Record<Effect, readonly string[]>> = {}): (Op & OpDoc)[] {
  const stray = Object.keys(docs).filter((name) => !ops.some((o) => o.name === name))
  if (stray.length) throw new Error(`output schema without an operation: ${stray.join(', ')}`)
  const does = Object.entries(effects).flatMap(([effect, names]) => names.map((n) => [n, effect as Effect] as const)), effectOf = new Map(does), odd = does.filter(([n, e]) => effectOf.get(n) !== e || !ops.some((o) => o.name === n && o.write))
  if (odd.length) throw new Error(`effect without a writing operation, or two of them: ${odd.map(([n]) => n).join(', ')}`)
  return ops.map((o) => {
    const doc = docs[o.name], effect = effectOf.get(o.name)
    if (!doc?.output || !doc.example) throw new Error(`${o.name}: no output schema or example`)
    if (o.write && !effect) throw new Error(`${o.name}: says nothing about what it does to what is there, see effects.ts`)
    if (o.orgLearning && (o.scope !== 'org' || !o.write || (o.orgLearning === true && effect === 'removes'))) throw new Error(`${o.name}: cannot belong to ORG_LEARNING, which only stops new work in an organization`)
    return { ...o, ...doc, ...(effect ? { effect } : {}) }
  })
}

export const allOps = describeOps([...identityOps, ...assetOps, ...capabilityOps, ...evaluationOps, ...learningOps, ...businessOps, ...pilotOps, ...exportOps, ...usageOps, ...questionOps, ...platformOps, ...inboxOps, ...prepareOps, ...replyOps, ...requestOps, ...weekOps],
  { ...identitySchemas, ...assetSchemas, ...capabilitySchemas, ...evaluationSchemas, ...learningSchemas, ...businessSchemas, ...pilotSchemas, ...exportSchemas, ...usageSchemas, ...questionSchemas, ...requestSchemas, ...platformSchemas, ...inboxSchemas, ...prepareSchemas, ...replySchemas, ...weekSchemas }, EFFECTS)
const byName = new Map(allOps.map((o) => [o.name, o]))
if (byName.size !== allOps.length) throw new Error('duplicate operation name')
export const getOp = (name: string): (Op & OpDoc) | undefined => byName.get(name)
