import { defineOp, type Ctx, type Op } from '#core/types.ts'
import { fail, notFound } from '#core/errors.ts'
import type { Row } from '#core/db.ts'
import type { JobHandler } from '#domain/worker.ts'
import { accessParams, isKeeper, type Node } from '#domain/access.ts'
import { NODES, nodeParams, nodeRef, rebuildImpact, requiredNodes, requireMaintainer } from '#domain/capabilities/graph.ts'
import { scan, substantive } from '#contracts/content-checks.mjs'
import { canSee, evidenceJson, parseTarget, recordLearning, type Evidence } from '#domain/evaluation/learning.ts'

const PAGE = 50
const ref = { type: 'string', pattern: '^((asset|capability|delivery):)?[a-z0-9][a-z0-9._-]{0,79}@[1-9][0-9]{0,8}$' }
const slug = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$' }
const short = { type: 'string', minLength: 1, maxLength: 500 }
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', additionalProperties: false, properties, required })

/** Written only by the service itself; a caller naming one of these would be impersonating it. */
const SERVICE_SOURCES = new Set(['evaluation', 'feedback', 'review', 'system'])
async function requireOpenSource(ctx: Ctx, source: string): Promise<void> {
  if (SERVICE_SOURCES.has(source.toLowerCase()) || /^connector\b/i.test(source)
    || await ctx.tx.one('SELECT 1 FROM connector_grants WHERE org_id=$1 AND $2 IN (lower(source), lower(connector_id))', [ctx.org.id, source.toLowerCase()])) fail('FORBIDDEN', '这个来源只能由已授权的系统上报。')
}

const targetOf = (r: Row): string => nodeRef({ type: r['target_type'], id: r['target_id'], revision: r['target_rev'] })
const cursorOf = (r: Row, id: string) => Buffer.from(JSON.stringify([r['cursor_at'], r[id]])).toString('base64url')
function readCursor(c: string | undefined): [string | null, string | null] {
  if (!c) return [null, null]
  try {
    const v: unknown = JSON.parse(Buffer.from(c, 'base64url').toString())
    if (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'string') && !Number.isNaN(Date.parse(v[0]!))) return v as [string, string]
  } catch { /* falls through */ }
  return fail('INVALID', '翻页标记无效。')
}
const page = (rows: Row[], id: string) => ({ shown: rows.slice(0, PAGE), next: rows.length > PAGE ? { next_cursor: cursorOf(rows[PAGE - 1]!, id) } : {} })

const recordEvent = defineOp({
  name: 'record_learning_event', title: '登记一次失败或纠错',
  description: 'Report one failure or correction of a fixed version. Use the same source and event_id when resending, and a new event_id plus a new attempt_alias for a separate real failure. Returns the issue it was merged into: a resend is not counted again, separate attempts are kept under one issue. A critical report stops recommendation in that environment only once a maintainer or an existing failed review or evaluation run confirms it. Send references and digests, not transcripts. It does not prove a cause and never changes a published version.',
  scope: 'org', write: true,
  input: object({
    source: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,59}$', description: 'Reporting tool, e.g. companion or ci' }, event_id: slug,
    target: { ...ref, description: 'Fixed version, e.g. capability:subtitle-check@2' }, env_id: { type: 'string', maxLength: 80, description: 'From report_model_version. Leave out when unknown.' },
    issue_type: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,59}$', description: 'Stable short code, e.g. boundary_false_positive' },
    severity: { enum: ['normal', 'critical'] }, attempt_alias: slug, trait: { type: 'string', maxLength: 120, description: 'Shareable feature of the sample, e.g. touching-intervals' },
    evidence: object({ expected: short, observed: short, reproducer_ref: short, regression_ref: short, baseline_ref: ref, rollback_ref: ref, review_id: slug, run_id: slug,
      failing_inputs: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 200 }, description: 'Case names or digests, not the inputs themselves' } }),
  }, ['source', 'event_id', 'target', 'issue_type', 'severity', 'attempt_alias']),
  handler: async (ctx: Ctx, i: { source: string; event_id: string; target: string; env_id?: string; issue_type: string; severity: 'normal' | 'critical'; attempt_alias: string; trait?: string; evidence?: Evidence }) => {
    await requireOpenSource(ctx, i.source)
    // 'conflict' takes a version out of use for everyone; only a maintainer's accepted submission may open one.
    if (i.issue_type === 'conflict') return fail('INVALID', '依据互相矛盾时，请提交修订建议并附上反例，由维护者判断。')
    return recordLearning(ctx, { source: i.source, eventId: i.event_id, target: parseTarget(i.target), envId: i.env_id, issueType: i.issue_type, severity: i.severity, attemptAlias: i.attempt_alias, trait: i.trait, evidence: i.evidence })
  },
})

const listIssues = defineOp({
  name: 'list_issues', title: '查看已知问题',
  description: 'List known issues of versions you may see, newest first. Check it before relying on or changing a method. Maintainers also get every attempt with its evidence references. An empty list means nothing was reported, not that nothing is wrong.',
  scope: 'org', write: false,
  input: object({ status: { enum: ['open', 'closed', 'reopened', 'unresolved'] }, target: ref, env_id: { type: 'string', maxLength: 80 }, cursor: { type: 'string', maxLength: 400 } }),
  handler: async (ctx: Ctx, i: { status?: string; target?: string; env_id?: string; cursor?: string }) => {
    const t = i.target ? parseTarget(i.target) : null, [at, after] = readCursor(i.cursor)
    const rows = await ctx.tx.rows(`SELECT i.*, i.created_at::text AS cursor_at FROM issues i JOIN visible_targets($1,$2,$3) v ON v.node_type=i.target_type AND v.node_id=i.target_id AND v.revision=i.target_rev
      WHERE i.org_id=$4 AND ($5::text IS NULL OR i.status=$5 OR ($5='unresolved' AND i.status<>'closed')) AND ($6::text IS NULL OR (i.target_type=$6 AND i.target_id=$7 AND i.target_rev=$8)) AND ($9::text IS NULL OR i.env_id=$9)
        AND ($10::timestamptz IS NULL OR (i.created_at,i.issue_id) < ($10::timestamptz,$11)) ORDER BY i.created_at DESC, i.issue_id DESC LIMIT ${PAGE + 1}`,
      [...accessParams(ctx), ctx.org.id, i.status ?? null, t?.type ?? null, t?.id ?? null, t?.revision ?? null, i.env_id ?? null, at, after])
    const { shown, next } = page(rows, 'issue_id')
    const events = isKeeper(ctx) ? await ctx.tx.rows('SELECT * FROM learning_events WHERE org_id=$1 AND issue_id=ANY($2) ORDER BY created_at, event_id', [ctx.org.id, shown.map((r) => r['issue_id'])]) : null
    return {
      issues: shown.map((r) => ({
        issue_id: r['issue_id'], target: targetOf(r), env_id: r['env_id'], issue_type: r['issue_type'], trait: r['trait'], severity: r['severity'], status: r['status'],
        occurrences: r['occurrences'], awaiting_confirmation: r['severity'] === 'critical' && !r['confirmed_at'], created_at: r['created_at'], updated_at: r['updated_at'], changed: r['resolution'], watch_until: r['watch_until'],
        ...(events ? { fixed_ref: r['fixed_ref'], regression_refs: r['regression_refs'], follow_up_by: r['follow_up_by'],
          attempts: events.filter((e) => e['issue_id'] === r['issue_id']).map((e) => ({ source: e['source'], event_id: e['event_id'], attempt_alias: e['attempt_alias'], severity: e['detail'].severity, evidence: evidenceJson(e['detail']), at: e['created_at'] })) } : {}),
      })), ...next,
    }
  },
})

const capabilityOf = async (ctx: Ctx, d: Node): Promise<Node> => {
  const r = (await ctx.tx.one('SELECT capability_id, capability_revision FROM delivery_versions WHERE org_id=app_org() AND delivery_variant_id=$1 AND revision=$2', [d.id, d.revision]))!
  return { type: 'capability', id: r['capability_id'], revision: r['capability_revision'] }
}

const closeIssue = defineOp({
  name: 'close_issue', title: '关闭问题并安排回访',
  description: 'The assigned maintainer or an owner closes an issue after a change. Say what changed, which member follows up and until when recurrence is watched; cite the fixed version and passing reviews if there are any. The same problem reported later reopens it. Closing neither publishes the fix nor lifts a quarantine.',
  scope: 'org', allow: ['maintainer', 'owner'], write: true,
  input: object({ issue_id: slug, changed: { type: 'string', minLength: 4, maxLength: 500, description: 'What was changed, in words the reporter will read' }, follow_up_by: { type: 'string', minLength: 1, maxLength: 80, description: 'Alias of an active member' },
    watch_until: { type: 'string', format: 'date-time' }, fixed_ref: ref, regression_refs: { type: 'array', maxItems: 20, uniqueItems: true, items: slug, description: 'Ids of passing reviews of fixed_ref' } }, ['issue_id', 'changed', 'follow_up_by', 'watch_until']),
  handler: async (ctx: Ctx, i: { issue_id: string; changed: string; follow_up_by: string; watch_until: string; fixed_ref?: string; regression_refs?: string[] }) => {
    const { tx, org } = ctx
    const issue = await tx.one(`SELECT i.* FROM issues i WHERE i.org_id=$4 AND i.issue_id=$5 AND EXISTS (SELECT 1 FROM visible_targets($1,$2,$3) v WHERE v.node_type=i.target_type AND v.node_id=i.target_id AND v.revision=i.target_rev) FOR UPDATE`, [...accessParams(ctx), org.id, i.issue_id])
    if (!issue) return notFound()
    const target = parseTarget(targetOf(issue)), owner = target.type === 'delivery' ? await capabilityOf(ctx, target) : target
    await requireMaintainer(ctx, owner.type === 'asset' ? 'asset' : 'capability', owner.id)
    if (issue['status'] === 'closed') return fail('CONFLICT', '这个问题已经关闭。')
    // A confirmed critical issue is what stops the version, so closing it opens the way again.
    if (issue['confirmed_at'] && !org.trusted) fail('UNTRUSTED_SESSION', '当前客户端没有可信的会话隔离。请使用 A2A Companion 连接后再执行此操作。')
    if (issue['issue_type'] === 'conflict') return fail('PRECONDITION', '请用 resolve_conflict 说明保留哪一份依据。')
    if (!substantive(i.changed)) fail('INVALID', '请写明具体改了什么。')
    if (scan(i.changed).length) fail('SENSITIVE_CONTENT', '说明里含有不应上传的内容。')
    if (new Date(i.watch_until) <= ctx.now) fail('INVALID', '观察截止时间必须晚于现在。')
    if (!await tx.one(`SELECT 1 FROM memberships WHERE org_id=$1 AND alias=$2 AND status='active'`, [org.id, i.follow_up_by])) fail('INVALID', '回访人必须是当前组织的有效成员。')
    const fixed = i.fixed_ref ? parseTarget(i.fixed_ref) : null
    if (fixed && !await canSee(ctx, fixed)) return notFound()
    if (fixed && nodeRef(fixed) === targetOf(issue)) fail('PRECONDITION', '修复版本不能是出问题的版本本身。')
    const refs = i.regression_refs ?? []
    if (refs.length) {
      if (!fixed) return fail('INVALID', '引用回归证据时需要写明修复版本。')
      const ok = await tx.one(`SELECT count(*) AS n FROM reviews WHERE org_id=$1 AND review_id=ANY($2) AND target_type=$3 AND target_id=$4 AND target_rev=$5 AND verdict='pass' AND NOT hard_failure
        AND NOT EXISTS (SELECT 1 FROM leaked_samples k WHERE k.org_id=reviews.org_id AND k.sample_digest=reviews.sample_digest)`, [org.id, refs, fixed.type, fixed.id, fixed.revision])
      if (ok!['n'] !== refs.length) fail('PRECONDITION', '回归证据必须是修复版本已通过的复核记录。')
    }
    await tx.run(`UPDATE issues SET status='closed', resolution=$3, follow_up_by=$4, watch_until=$5, fixed_ref=$6, regression_refs=$7, closed_by=$8, closed_at=$9, updated_at=$9 WHERE org_id=$1 AND issue_id=$2`,
      [org.id, i.issue_id, i.changed, i.follow_up_by, i.watch_until, fixed && nodeRef(fixed), refs, ctx.user.id, ctx.now])
    await ctx.audit('issue.closed', `issue:${i.issue_id}`)
    return { issue_id: i.issue_id, status: 'closed', follow_up_by: i.follow_up_by, watch_until: i.watch_until, regression_evidence: refs.length > 0 }
  },
})

const myReceipts = defineOp({
  name: 'my_feedback_receipts', title: '我的反馈后来怎样了',
  description: 'Show the current person what their own reports led to: received, being handled, changed, or reopened. Only the caller\'s own reports, with no counts of other reporters. "changed" is what the maintainer stated when closing it: pass it on. Without a fixed version, do not say that the problem was fixed. Check verified and recommended before telling someone a new version is ready.',
  scope: 'org', write: false,
  input: object({ cursor: { type: 'string', maxLength: 400 } }),
  handler: async (ctx: Ctx, i: { cursor?: string }) => {
    const [at, after] = readCursor(i.cursor)
    const rows = await ctx.tx.rows(`SELECT i.*, mine.first_at, mine.first_at::text AS cursor_at FROM (SELECT issue_id, min(created_at) AS first_at FROM learning_events WHERE org_id=$1 AND reported_by=$2 GROUP BY issue_id) mine
      JOIN issues i ON i.org_id=$1 AND i.issue_id=mine.issue_id WHERE $3::timestamptz IS NULL OR (mine.first_at,i.issue_id) < ($3::timestamptz,$4) ORDER BY mine.first_at DESC, i.issue_id DESC LIMIT ${PAGE + 1}`, [ctx.org.id, ctx.user.id, at, after])
    const { shown, next } = page(rows, 'issue_id'), receipts = []
    for (const r of shown) {
      const withheld = await outOfReach(ctx, parseTarget(targetOf(r))), fix = r['status'] === 'closed' && !withheld ? await fixedVersion(ctx, r['fixed_ref']) : null
      receipts.push({ issue_id: r['issue_id'], target: withheld ? null : targetOf(r), issue_type: r['issue_type'], reported_at: r['first_at'], status: r['status'],
        changed: r['status'] === 'closed' && !withheld ? r['resolution'] : null, fixed: fix, watch_until: r['status'] === 'closed' ? r['watch_until'] : null, message: messageFor(r, fix) })
    }
    return { receipts, ...next }
  },
})

/**
 * Restricted material this person has no hold on now, or cannot be shown in this session. Whether
 * the version is still in use does not matter: a reporter is told about a suspended one as well.
 */
async function outOfReach(ctx: Ctx, t: Node): Promise<boolean> {
  const nodes = await requiredNodes(ctx.tx, t.type === 'delivery' ? [t, await capabilityOf(ctx, t)] : [t])
  return !!await ctx.tx.one(`SELECT 1 FROM ${NODES} JOIN asset_versions v ON v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r
    WHERE v.scope='restricted' AND NOT ($4 AND (v.author_id=$5 OR EXISTS (SELECT 1 FROM grants g WHERE g.org_id=v.org_id AND g.user_id=$5 AND g.asset_id=v.asset_id AND (g.revision IS NULL OR g.revision=v.revision)
      AND g.status='active' AND (g.valid_until IS NULL OR g.valid_until>$6) AND g.actions && ARRAY['read','review']))) LIMIT 1`, [...nodeParams(nodes), ctx.org.trusted, ctx.user.id, ctx.now])
}

/** Null when there is none, or when the reporter may not see it. */
async function fixedVersion(ctx: Ctx, raw: string | null): Promise<{ ref: string; verified: boolean; recommended: boolean } | null> {
  if (!raw) return null
  const n = parseTarget(raw)
  if (!await canSee(ctx, n)) return null
  const table = n.type === 'asset' ? 'asset_versions' : 'capability_versions'
  const verified = n.type !== 'delivery' && !!await ctx.tx.one(`SELECT 1 FROM ${table} WHERE org_id=$1 AND ${n.type}_id=$2 AND revision=$3 AND status='verified'`, [ctx.org.id, n.id, n.revision])
  const recommended = n.type === 'capability' && !!await ctx.tx.one(`SELECT 1 FROM defaults WHERE org_id=$1 AND capability_id=$2 AND capability_revision=$3 AND status='active'`, [ctx.org.id, n.id, n.revision])
  return { ref: raw, verified, recommended }
}
/** Also when there is a fixed version that the reporter may not see: it must not hint at one, nor claim that there is none. */
const NO_FIX = '维护人已关闭这个问题，目前没有你能查看的修订版本。'
function messageFor(r: Row, fix: { verified: boolean; recommended: boolean } | null): string {
  if (r['status'] === 'reopened') return '你反馈的问题再次出现，已重新打开处理。'
  if (r['status'] === 'open') return r['severity'] === 'critical' && !r['confirmed_at'] ? '已收到，正在等维护人确认。' : '已收到，正在处理。'
  if (fix?.recommended) return '你反馈的问题已在新版本中修订，新版本已开始推荐。'
  return fix?.verified ? '你反馈的问题已在新版本中修订，并已通过复核。' : fix ? '你反馈的问题已提出修订，新版本尚未通过复核。' : NO_FIX
}

const correctionSummary = defineOp({
  name: 'correction_summary', title: '查看修改建议的采纳与错误率',
  description: 'For suggested changes (propose_change) submitted in a fixed window: how many were reviewed, accepted, found wrong, and still wait. The accepted and the wrong rate are separate and are null while nothing was reviewed. A refusal without a recorded reason code is counted apart, and the wrong rate stays null until every refusal has one. Covers only suggestions open to the whole organization. Never names people or content. It does not measure anyone.',
  scope: 'org', allow: ['maintainer', 'owner'], write: false,
  input: object({ from: { type: 'string', format: 'date-time' }, until: { type: 'string', format: 'date-time', description: 'Suggestions submitted before this moment' } }, ['from', 'until']),
  handler: async (ctx: Ctx, i: { from: string; until: string }) => {
    const from = new Date(i.from), until = new Date(i.until)
    if (from >= until) fail('INVALID', '开始时间必须早于结束时间。')
    // Restricted suggestions belong to their reviewer; even their number would tell other maintainers that they exist.
    // Withdrawing a suggestion after it was returned does not undo that decision: its reason code stays.
    const refused = `(status IN ('returned','rejected') OR (status='withdrawn' AND reason_code IS NOT NULL))`
    const n = (await ctx.tx.one(`SELECT count(*) FILTER (WHERE status='submitted') AS pending, count(*) FILTER (WHERE status='withdrawn' AND reason_code IS NULL) AS withdrawn, count(*) FILTER (WHERE status='accepted') AS accepted,
        count(*) FILTER (WHERE ${refused}) AS refused, count(*) FILTER (WHERE ${refused} AND reason_code='wrong') AS wrong, count(*) FILTER (WHERE ${refused} AND reason_code IS NULL) AS uncoded
      FROM submissions WHERE org_id=app_org() AND purpose='change' AND audience='org' AND submitted_at>=$1 AND submitted_at<$2`, [from, until]))!
    const reviewed = n['accepted'] + n['refused'], rate = (x: number) => (reviewed ? x / reviewed : null)
    return { window: { from: from.toISOString(), until: until.toISOString(), closed: until <= ctx.now }, reviewed, pending: n['pending'], withdrawn: n['withdrawn'],
      accepted: { count: n['accepted'], rate: rate(n['accepted']) }, wrong: { count: n['wrong'], refusals_without_reason: n['uncoded'], rate: n['uncoded'] ? null : rate(n['wrong']) },
      note: '采纳率和错误率分开计算，待处理的不计入分母。退回时没有写明原因的，不能当作没有错误。' }
  },
})

export const learningOps: Op[] = [recordEvent, listIssues, closeIssue, myReceipts, correctionSummary]
export const learningJobs: Record<string, JobHandler> = { 'impact.rebuild': rebuildImpact }
