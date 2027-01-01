/** Why a version that may still be used is not offered for new work, and whether work under way has to stop as well. The same answer wherever somebody meets it. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { beijing, formatRef } from '#core/util.ts'
import { accessParams, requiredLinks, type Closure, type Node, type RequiredLinks } from '../access.ts'
import { NODES, nodeParams, nodeRef } from '../capabilities/graph.ts'
import { contested, contestedAmong, SAID, stoppedAll } from '../capabilities/state.ts'
import { opposedAgain } from './facts.ts'

/** SQL: `v` was stopped before the day from which it was to hold: nobody ever went by it, whatever else was said of it after that day. One that came back since counts from its last stop. */
export const NEVER_BEGAN = (v: string): string => `coalesce(${v}.kind='knowledge' AND (SELECT CASE WHEN EXISTS (SELECT 1 FROM restorations t WHERE t.org_id=${v}.org_id AND t.asset_id=${v}.asset_id AND t.revision=${v}.revision) THEN max(y.at) ELSE min(y.at) END FROM version_stops y WHERE y.org_id=${v}.org_id AND y.asset_id=${v}.asset_id AND y.revision=${v}.revision)<as_start(${v}.payload->>'valid_from'),false)`
const STOPPED_SINCE = `SELECT 1 FROM asset_versions n WHERE n.org_id=v.org_id AND n.asset_id=v.asset_id AND n.revision>v.revision AND n.status='suspended' AND n.verified_at IS NOT NULL AND NOT ${NEVER_BEGAN('n')}`
/** A newer version was approved and then stopped, and no maintainer has gone back to this one since: neither by confirming it again nor by making it part of a current recommendation. One that was called off before its day does not count: what people go by goes on past that day. For `v` and `a`, with $3 = now. */
export const NEWER_STOPPED = `(a.newer_stopped AND EXISTS (${STOPPED_SINCE}) AND NOT EXISTS (SELECT 1 FROM defaults p JOIN links k ON k.org_id=p.org_id AND k.src_type='capability' AND k.src_id=p.capability_id AND k.src_rev=p.capability_revision AND k.requirement='required'
  WHERE p.org_id=v.org_id AND p.status='active' AND (p.revalidate_at IS NULL OR p.revalidate_at>$3) AND k.dst_type='asset' AND k.dst_id=v.asset_id AND k.dst_rev=v.revision)
  AND NOT EXISTS (SELECT 1 FROM restorations r WHERE r.org_id=v.org_id AND r.asset_id=v.asset_id AND r.revision=v.revision
    AND NOT EXISTS (${STOPPED_SINCE} AND n.revision<>ALL(r.past))))`

/** `reason` is for keepers. `stop`: work under way has to stop too. A disagreement, and a newer version that was stopped, only keep new work away. */
export interface Aside { reason?: string; notice: string; stop?: true }
/** A rule that another one contradicts, and whatever is kept from use by nothing but such a rule: it waits for a ruling, and the rest of the work does not. */
export const RULE_DISPUTED: Aside = { reason: 'conflict', notice: '这条依据有争议，正在等维护人裁定。受影响的步骤先停下，其他检查可以继续，不要自行选一边。' }
const DISPUTED: Aside = { reason: 'review_contested', notice: '它或它依赖的资料，独立复验存在分歧或已经失效，待维护人处理。新任务请先不要采用。' }

/** Of these versions, as `id@revision`, the ones that something was found against, in them or in what they require. Given an environment, only what was found there or for every environment. */
export async function suspect(ctx: Ctx, assets: { id: string; revision: number }[], envId: string | null = null, links?: RequiredLinks): Promise<{ id: string; revision: number }[]> {
  if (!assets.length) return []
  const critical = (type: string, id: string, revision: string, env: string): string => `EXISTS (SELECT 1 FROM issues i WHERE i.org_id=app_org() AND i.target_type=${type} AND i.target_id=${id} AND i.target_rev=${revision} AND i.severity='critical' AND i.status<>'closed' AND i.confirmed_at IS NOT NULL AND (${env}::text IS NULL OR i.env_id IN ('*',${env})))`
  const needs: (Node & { ref: string })[] = links ? assets.flatMap((n) => links.reach([{ type: 'asset', ...n }]).map((to) => ({ ref: formatRef(n.id, n.revision), ...to }))) : (await ctx.tx.rows(`WITH RECURSIVE need(ref,type,id,revision) AS (SELECT i||'@'||r,'asset',i,r FROM unnest($1::text[],$2::int[]) AS n(i,r)
      UNION SELECT n.ref,l.dst_type,l.dst_id,l.dst_rev FROM need n JOIN links l ON l.org_id=app_org() AND l.src_type=n.type AND l.src_id=n.id AND l.src_rev=n.revision AND l.requirement='required')
    SELECT n.*, ${critical('n.type', 'n.id', 'n.revision', '$3')} AS critical FROM need n`, [assets.map((a) => a.id), assets.map((a) => a.revision), envId])) as unknown as (Node & { ref: string })[]
  const nodes = [...new Map(needs.map((n) => [nodeRef(n), n as Node])).values()], bad = await contested(ctx.tx, nodes, envId)
  const wrong = links ? (await ctx.tx.rows(`SELECT n.t AS type, n.i AS id, n.r AS revision FROM ${NODES} WHERE ${critical('n.t', 'n.i', 'n.r', '$4')}`, [...nodeParams(nodes), envId])) as unknown as Node[] : needs.filter((n) => (n as unknown as Row)['critical'])
  for (const n of wrong) bad.add(nodeRef(n))
  const found = new Set(needs.filter((n) => bad.has(nodeRef(n))).map((n) => n.ref))
  return assets.filter(({ id, revision }) => found.has(formatRef(id, revision)))
}
/** What to say of each of those. `links`: read already for these and everything they need. */
export async function doubtful(ctx: Ctx, assets: { id: string; revision: number }[], envId: string | null = null, links?: RequiredLinks): Promise<Map<string, Aside>> {
  const found = (await suspect(ctx, assets, envId, links)).map((n): Node => ({ type: 'asset', ...n })), stopped = await stoppedAll(ctx, found, envId)
  return new Map(found.map((n) => { const why = stopped.get(nodeRef(n)); return [formatRef(n.id, n.revision), why ? { reason: why === 'failed' ? 'review_contested' : why, notice: SAID[why], stop: true } : DISPUTED] }))
}

/** Of these, the ones kept from use by nothing but approved rules in dispute that this person may read. Of the others nothing is said, not even that. */
export async function onHold(ctx: Ctx, closures: Closure[]): Promise<boolean[]> {
  const only = closures.map((c) => !c.available && c.blocked.every((b) => b.reason === 'conflict')), refsOf = (c: Closure) => c.blocked.map((b) => formatRef(b.node.id, b.node.revision)), refs = [...new Set(closures.flatMap((c, n) => (only[n] ? refsOf(c) : [])))]
  const told = new Set(refs.length ? (await ctx.tx.rows(`SELECT a.asset_id||'@'||a.revision AS ref FROM asset_access($1,$2,$3) a JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision WHERE a.asset_id||'@'||a.revision=ANY($4) AND a.can_read AND v.status='verified'`, [...accessParams(ctx), refs])).map((r) => r['ref']) : [])
  return closures.map((c, n) => only[n]! && refsOf(c).every((r) => told.has(r)))
}

/** In words for everybody, or null when it may be offered. */
export function setAside(v: Row, doubt: Aside | undefined): Aside | null {
  if (v['reason'] === 'no_remote_capability') return { notice: '当前不可用：没有获准的远端能力。只提供说明和输入输出要求。' }
  if (v['reason'] === 'not_effective_yet') return { notice: `这个版本从 ${beijing(v['payload'].valid_from)} 起生效，现在还不能使用。` }
  if (v['reason'] === 'conflict' && ['verified', 'candidate'].includes(v['status'])) return RULE_DISPUTED          // one that was stopped as well is stopped
  if (v['reason']) return null
  if (doubt) return doubt
  return v['newer_stopped'] ? { reason: 'newer_version_suspended', notice: '较新的版本已停用，这个旧版本也不再推荐。需要恢复时，请维护人重新确认这个版本。' } : null
}

export const newerStopped = async (ctx: Ctx, n: Omit<Node, 'type'>): Promise<boolean> => !!(await ctx.tx.one(`SELECT ${NEWER_STOPPED} AS newer_stopped FROM asset_access($1,$2,$3) a JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision WHERE v.asset_id=$4 AND v.revision=$5`, [...accessParams(ctx), n.id, n.revision]))?.['newer_stopped']
/** Whether an asset that this person can use may be used for new work. */
export const offered = async (ctx: Ctx, n: Omit<Node, 'type'>): Promise<boolean> => !await newerStopped(ctx, n) && !(await suspect(ctx, [n])).length && !(await opposedAgain(ctx, [formatRef(n.id, n.revision)])).size
/** Of these capability versions, by nodeRef, the ones that something was found against, in them or in what they require. */
export async function contestedWithin(ctx: Ctx, nodes: Node[], envId: string | null): Promise<Set<string>> {
  const links = await requiredLinks(ctx, nodes), found = await contestedAmong(ctx.tx, links.reach(nodes), envId)
  return new Set(nodes.filter((n) => found(links.reach([n])).size).map(nodeRef))
}
/** The same for one version that this person has been found able to use, in words. */
export async function caution(ctx: Ctx, n: Node, envId: string | null = null): Promise<Aside | null> {
  if (n.type !== 'asset') return (await contestedWithin(ctx, [n], envId)).size ? DISPUTED : null
  return setAside({ newer_stopped: await newerStopped(ctx, n) }, (await doubtful(ctx, [n], envId)).get(formatRef(n.id, n.revision)))
}
