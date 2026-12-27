/**
 * The general review standard that A2A.FUN provides, for the time before an organization has one of its own that fits. Without it nobody could approve a first
 * method before writing, checking and approving a standard. It is no asset: it is never listed, counted or approved, and its reference cannot be the name of one.
 * It opens nothing else: whoever checks has to be independent, a case that must pass still needs two people, and known failures still have to be tested.
 */
import type { Ctx } from '#core/types.ts'
import { fail } from '#core/errors.ts'
import { accessParams, type Node } from '../access.ts'
import type { ReviewCase, ReviewInput } from './reviews.ts'

export const STANDARD = {
  ref: 'a2a:general-review@1',
  title: { zh: '通用检查标准', en: 'General review standard' },
  note: { zh: '由 A2A.FUN 提供，不是组织自己的标准。', en: 'Provided by A2A.FUN. It is not a standard of the organization.' },
  points: [
    { zh: '写清了什么时候用、什么时候不用。', en: 'It says when to use it and when not.' },
    { zh: '另一个人照着步骤能做出来。', en: 'Somebody else can follow the steps.' },
    { zh: '至少在一个真实例子上试过，结果和说明一致。', en: 'It was tried on at least one real example, and the result matches what it says.' },
    { zh: '没有不该共享的私人内容，也没有未获许可的内容。', en: 'It holds no private content that should not be shared, and nothing without permission.' },
    { zh: '写明了已知的限制和失败情况。', en: 'Known limits and failures are written down.' },
  ],
} as const
/** How a confirmation names it. A sentence of ours, unlike the title of somebody's own standard. */
export const STANDARD_NAME = `${STANDARD.title.zh}，${STANDARD.note.zh}`
/** The case that records one of its points, counted from 1. */
export const pointId = (n: number): string => `${STANDARD.ref}#${n}`
const TRIED = 3, PRIVATE = 4
export const isPoint = (id: string): boolean => id.startsWith(`${STANDARD.ref}#`)

/** Whether it may measure this version now: only a single asset, and only while the organization has approved no standard of its own for this kind of work. */
export async function requireStandard(ctx: Ctx, n: Node | null): Promise<void> {
  const v = n?.type === 'asset' && await ctx.tx.one('SELECT kind, applicability FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2', [n.id, n.revision])
  if (!v) return fail('PRECONDITION', '通用标准只能用来检查单份资料。请换用组织自己批准的判断标准。')
  if (v['kind'] === 'judgment') return fail('PRECONDITION', '判断标准按它自己的文字来检查，不用通用标准。')
  // One that was stopped, disputed or has run out counts as well: otherwise stopping a strict standard would open the general one. So does one that covers the
  // task but not the language; the way on is a wider version of it. Of one that only some people may know of, nobody else is told.
  const own = await ctx.tx.one(`SELECT 1 FROM asset_versions j WHERE j.org_id=app_org() AND j.kind='judgment' AND j.verified_at IS NOT NULL
      AND (j.scope<>'restricted' OR EXISTS (SELECT 1 FROM asset_access($1,$2,$3) a WHERE a.asset_id=j.asset_id AND a.revision=j.revision AND a.can_see))
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof($4::jsonb->'task_kinds')='array' AND $4::jsonb->'task_kinds'<>'[]' AND NOT $4::jsonb->'task_kinds' ? '*' THEN $4::jsonb->'task_kinds' ELSE '[null]' END) AS k(name)
        WHERE k.name='null' OR outside_scope(jsonb_build_object('task_kinds',j.applicability->'task_kinds'),jsonb_build_object('task_kinds',jsonb_build_array(k.name)))='{}') LIMIT 1`, [...accessParams(ctx), JSON.stringify(v['applicability'] ?? {})])
  if (own) return fail('PRECONDITION', '组织已经为这类工作批准过自己的判断标准，不能再用通用标准。请按组织的标准检查。如果它没有覆盖这项内容，或现在不能使用，请先批准一个新版本。')
}

/** The cases of a review by this standard, with a line for every point: one that nobody looked at is recorded as not run, never as passed. */
export function withPoints(i: Pick<ReviewInput, 'cases' | 'verdict'>): ReviewCase[] {
  const points = STANDARD.points.map((_, n) => pointId(n + 1)), cases = [...i.cases]
  if (cases.some((c) => isPoint(c.id) && !points.includes(c.id))) return fail('INVALID', '通用标准没有这一条。')
  for (const id of points) if (!cases.some((c) => c.id === id)) cases.push({ id, result: 'not_run' })
  if (i.verdict !== 'pass') return cases
  const result = (n: number) => cases.find((c) => c.id === pointId(n))!.result
  if (cases.some((c) => isPoint(c.id) && c.result === 'fail')) return fail('INVALID', '有一条标准不符合，不能记为通过。')
  if (result(TRIED) !== 'pass' || result(PRIVATE) !== 'pass') return fail('INVALID', '通用标准的第 3 条（真实例子）和第 4 条（私人内容和许可）都要核对过并且符合，才能记为通过。')
  if (!cases.some((c) => !isPoint(c.id) && c.result === 'pass')) return fail('INVALID', '请写明至少一个真正试过并通过的例子，才能记为通过。')
  return cases
}
/** Private content, or content without permission, is never a matter of degree. */
export const breaksPrivacy = (cases: ReviewCase[]): boolean => cases.some((c) => c.id === pointId(PRIVATE) && c.result === 'fail')

/** Whether what independent people passed of this version was measured by the general standard alone. Said of approved versions only: of others, that somebody passed them is not for everybody. */
export const onlyByStandard = async (ctx: Ctx, n: Node): Promise<boolean> => !!(await ctx.tx.one(`SELECT coalesce(bool_and(rubric_ref=$4),false) AS only FROM reviews WHERE org_id=app_org() AND target_type=$1 AND target_id=$2 AND target_rev=$3 AND independent AND reviewer_kind='human' AND verdict='pass'`, [n.type, n.id, n.revision, STANDARD.ref]))!['only']
