import type { Ctx } from '#core/types.ts'
import { fail, notFound } from '#core/errors.ts'
import { formatRef, parseRef } from '#core/util.ts'
import { scan } from '#contracts/content-checks.mjs'
import { accessParams, assetVersion } from '#domain/access.ts'
import { capabilityVersion } from '../capabilities/graph.ts'
import { evaluate } from '../capabilities/state.ts'

export interface Method { type: 'asset' | 'capability'; id: string; revision: number; ref: string; authorId: string }
export const methodString = (type: string, id: string, revision: number): string => `${type}:${formatRef(id, revision)}`

export function parseMethod(ref: string): Pick<Method, 'type' | 'id' | 'revision'> {
  const [type, rest = ''] = ref.split(':') as [string, string?], p = parseRef(rest)
  if (!p || (type !== 'asset' && type !== 'capability')) return fail('INVALID', '请写明固定版本，例如 asset:skill@1。')
  return { type, ...p }
}

/** One fixed version the caller may see or, with 'usable', may use right now. */
export async function method(ctx: Ctx, ref: string, need: 'can_see' | 'usable', envId?: string): Promise<Method> {
  const { type, id, revision } = parseMethod(ref)
  if (type === 'asset') return { type, id, revision, ref, authorId: (await assetVersion(ctx, id, revision, need))['author_id'] }
  const c = await capabilityVersion(ctx, id, revision)
  // Missing fresh evidence only stops a recommendation; lost rights, quarantine or a failed check stop use.
  if (need === 'usable' && (c['status'] !== 'verified' || (await evaluate(ctx, c, { envId })).blockers.some((x) => ['unavailable', 'quarantined', 'failed'].includes(x.status)))) return notFound()
  return { type, id, revision, ref, authorId: c['author_id'] }
}

/**
 * SQL condition: may this keeper see the version named by these three columns?
 * Keepers see every capability version of their org; its parts are checked one by one.
 * Uses $1..$3 = accessParams(ctx). Rows that fail it must vanish from lists and totals alike.
 */
export const keeperSees = (type: string, id: string, rev: string): string =>
  `((${type}='asset' AND EXISTS (SELECT 1 FROM asset_access($1,$2,$3) a WHERE a.can_see AND a.asset_id=${id} AND a.revision=${rev}))
   OR ${type}='capability')`

/** Refuses secrets, local paths, transcripts and executable content, naming only the rule and the field. */
export function clean(value: unknown): void {
  const problems = scan(value)
  if (problems.length) fail('SENSITIVE_CONTENT', '内容里有不能上传的信息，请删除后重试。', { problems })
}

/** Member alias → user id, active members of the current org only. */
export async function memberByAlias(ctx: Ctx, alias: string): Promise<string> {
  const m = await ctx.tx.one(`SELECT user_id FROM memberships WHERE org_id=app_org() AND alias=$1 AND status='active'`, [alias])
  return m ? m['user_id'] : fail('NOT_FOUND', '当前组织没有这位成员。')
}

/** Names for a keeper's report. A version they may not see still counts, but is not named. */
export async function displayNames(ctx: Ctx, refs: string[]): Promise<Map<string, string>> {
  const seen = new Set((await ctx.tx.rows(`SELECT n.node_type||':'||n.node_id||'@'||n.revision AS ref FROM nodes n WHERE n.org_id=app_org() AND n.node_type||':'||n.node_id||'@'||n.revision=ANY($4)
    AND ${keeperSees('n.node_type', 'n.node_id', 'n.revision')}`, [...accessParams(ctx), refs])).map((r) => r['ref']))
  return new Map(refs.map((r) => [r, seen.has(r) ? r : '受限版本']))
}
