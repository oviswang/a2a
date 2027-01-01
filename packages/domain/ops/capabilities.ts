import { defineOp, type Ctx, type Op, type Permission } from '#core/types.ts'
import { fail, notFound } from '#core/errors.ts'
import { formatRef, pageOf, parseRef } from '#core/util.ts'
import { accessParams, outdated, type Node } from '#domain/access.ts'
import { refuseWhole } from '#domain/assets/common.ts'
import { openConflictIssues, settleOver } from '#domain/assets/conflicts.ts'
import type { JobHandler } from '#domain/worker.ts'
import { approveVersion, previewApproval, type ApproveInput } from '#domain/capabilities/approve.ts'
import { applyDefault, previewDefault, quarantine, type DefaultInput } from '#domain/capabilities/defaults.ts'
import { dueReviews } from '#domain/capabilities/due.ts'
import { addLink, dependents, lockGraph, nodeParams, nodeRef, NODES, parseNode, rebuildImpact, RELATIONS, requireMaintainer, visibleNode, type Relation, type Requirement } from '#domain/capabilities/graph.ts'
import { previewAdjudication, previewLeak, previewReview, saveAdjudication, saveLeak, saveReview, type AdjudicateInput, type LeakInput, type ReviewInput } from '#domain/capabilities/reviews.ts'
import { checkText } from '#domain/capabilities/text.ts'
import { findCapabilities, type CapabilityQuery } from '#domain/capabilities/view.ts'

const KEEPERS: Permission[] = ['maintainer', 'owner']
const str = (maxLength: number, description: string) => ({ type: 'string', minLength: 1, maxLength, description })
const ID = { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,79}$' }
const ENV = str(120, 'Environment id from report_model_version. Results never carry over from one environment to another.')
const REV = { type: 'integer', minimum: 1, maximum: 999_999_999 }
const TASK = { ...ID, description: 'Task category, e.g. subtitle_check.' }
const NODE_REF = { type: 'string', pattern: '^(asset|capability|delivery):[a-z0-9][a-z0-9._-]{0,79}@[1-9]\\d{0,8}$', description: 'Typed fixed version, e.g. "asset:skill@2" or "capability:subtitle-check@2".' }
const PART = { type: 'string', pattern: '^((asset|capability):)?[a-z0-9][a-z0-9._-]{0,79}@[1-9]\\d{0,8}$' }
const parts = (description: string) => ({ type: 'array', items: PART, maxItems: 50, uniqueItems: true, description })
const REVISIT = { type: 'string', format: 'date-time' }
const names = { type: 'array', items: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.-]{0,59}$' }, minItems: 1, maxItems: 30, uniqueItems: true }
const object = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', additionalProperties: false, properties, required })

interface VersionInput {
  capability_id: string; base_revision?: number; title: string; scope: string
  applicability: { task_kinds: string[]; languages: string[]; markets: string[] }; required: string[]; evidence?: string[]; optional?: string[]
}
const VERSION = {
  capability_id: ID, title: str(200, 'Short name people will recognise.'), scope: str(500, 'What it covers and where it stops, in plain words.'),
  applicability: { ...object({ task_kinds: names, languages: names, markets: names }, ['task_kinds', 'languages', 'markets']), description: 'List every condition by name. There is no "all": a condition without evidence stays "needs review".' },
  required: { ...parts('Versions the method cannot work without, as "id@revision".'), minItems: 1 },
  evidence: parts('Cases, decisions and results behind it, as "id@revision".'), optional: parts('Helpful but not needed, as "id@revision".'),
}

/** Default meaning of a link, by what it points at. */
const RELATION: Record<Requirement, Record<string, Relation>> = {
  required: { judgment: 'governed_by', resource: 'uses_resource' },
  evidence: { success: 'validated_by', failure: 'contradicted_by', outcome: 'produced_outcome' },
  optional: { resource: 'uses_resource' },
}
const FALLBACK: Record<Requirement, Relation> = { required: 'depends_on', evidence: 'derived_from', optional: 'derived_from' }

async function saveVersion(ctx: Ctx, i: VersionInput, revision: number) {
  checkText(i.title, 'title'); checkText(i.scope, 'scope')
  const self: Node = { type: 'capability', id: i.capability_id, revision }
  await ctx.tx.run(`INSERT INTO capability_versions(org_id,capability_id,revision,title,scope,author_id,applicability,status) VALUES (app_org(),$1,$2,$3,$4,$5,$6,'candidate')`,
    [i.capability_id, revision, i.title, i.scope, ctx.user.id, i.applicability])
  const used = new Set<string>()
  for (const requirement of ['required', 'evidence', 'optional'] as const) for (const [position, raw] of (i[requirement] ?? []).entries()) {
    const dst = parseNode(raw, 'asset'), target = await visibleNode(ctx, dst)
    if (used.has(nodeRef(dst))) return fail('INVALID', '同一个版本只能列一次。')
    used.add(nodeRef(dst))
    await addLink(ctx, { src: self, dst, requirement, relation: RELATION[requirement][target['kind']] ?? FALLBACK[requirement], basis: '随能力版本发布', position })
  }
  if (revision > 1) await addLink(ctx, { src: self, dst: { ...self, revision: revision - 1 }, requirement: 'evidence', relation: 'supersedes', basis: '新版本' })
  await ctx.audit('capability.published', nodeRef(self))
  return { ref: formatRef(i.capability_id, revision), capability_id: i.capability_id, revision, status: 'candidate', message: '已保存为候选。通过独立复验并由维护人确认后，才会成为推荐。' }
}

const createCapability = defineOp<VersionInput, unknown>({
  name: 'create_capability', title: '新建能力', scope: 'org', write: true, allow: KEEPERS, sensitive: true,
  description: 'Use when a maintainer wants to bundle methods, rules and evidence into a new reusable capability. Returns revision 1 as a candidate. It is not verified and not recommended until someone independent reviews it and a maintainer confirms with set_default.',
  input: object(VERSION, ['capability_id', 'title', 'scope', 'applicability', 'required']),
  handler: async (ctx, i) => {
    await lockGraph(ctx)
    if (!await ctx.tx.run('INSERT INTO capabilities(org_id,capability_id,maintainer_id) VALUES (app_org(),$1,$2) ON CONFLICT DO NOTHING', [i.capability_id, ctx.user.id])) return fail('CONFLICT', '这个能力编号已存在，请发布新版本或换一个编号。')
    return saveVersion(ctx, i, 1)
  },
})

const publishVersion = defineOp<VersionInput & { base_revision: number }, unknown>({
  name: 'publish_capability_version', title: '发布能力新版本', scope: 'org', write: true, allow: KEEPERS, sensitive: true,
  description: 'Use to change what a capability consists of. Give the latest revision you looked at as base_revision and the complete list of parts; earlier versions stay as they are. Returns a new candidate. Defaults and past uses keep pointing at their old version.',
  input: object({ ...VERSION, base_revision: REV }, ['capability_id', 'base_revision', 'title', 'scope', 'applicability', 'required']),
  handler: async (ctx, i) => {
    await lockGraph(ctx)
    const latest = (await ctx.tx.one('SELECT max(revision) AS r FROM capability_versions WHERE org_id=app_org() AND capability_id=$1', [i.capability_id]))!['r'] as number | null
    if (latest === null) return notFound()
    await requireMaintainer(ctx, 'capability', i.capability_id)
    if (latest !== i.base_revision) return fail('BASELINE_CONFLICT', '已有更新的版本，请查看后重新提交。', { latest_revision: latest })
    return saveVersion(ctx, i, latest + 1)
  },
})

const getCapability = defineOp<CapabilityQuery, unknown>({
  name: 'get_capability', title: '查看能力', scope: 'org', write: false,
  description: 'Use to find how the current organization does a kind of task, or to open one fixed version. Give capability_id (optionally revision), or task_kind with language and market; always give env_id if you know it. For a kind of task described in words, use query. Returns items with the method, conditions, date of the next review, readable references and verification state per environment; maintainers also get opinions and the history of decisions. A success case proves something only for its own environment. Apply a method only when recommendation.recommended is true and its conditions fit; if delivery is given, load that exact form with get_delivery; otherwise tell the person the reason given. Reading is not using and proves nothing about results. Never substitute another organization\'s version.',
  input: object({ capability_id: ID, revision: REV, task_kind: str(80, 'Task category, e.g. subtitle_check.'), language: str(60, 'Language the work is in, e.g. zh.'), market: str(60, 'Market the work is for.'), env_id: ENV,
    query: str(300, 'What the person wants to get done, in a few words, not the conversation.'), cursor: str(2000, 'next_cursor of the last page, everything else unchanged.'), limit: { type: 'integer', minimum: 1, maximum: 50 } }, []),
  handler: findCapabilities,
})

interface LinkInput { src: string; dst: string; relation: Relation; requirement: Requirement; scope?: string; basis: string; valid_until?: string }
const linkAssets = defineOp<LinkInput, unknown>({
  name: 'link_assets', title: '关联两个固定版本', scope: 'org', write: true, allow: KEEPERS, sensitive: true,
  description: 'Use to record how two fixed versions relate: src depends on, is governed by, uses, is validated or contradicted by, is derived from, produced, or supersedes dst. Returns link_id. "required" means src may not be used without dst. validated_by points at a success, contradicted_by at a failure, knowledge, a judgment or an outcome, uses_resource at a resource, produced_outcome at an outcome, governed_by at a judgment, knowledge or decision. Loops of required parts or of replacements are refused, and an older revision cannot supersede a newer one. contradicted_by between two current pieces of knowledge or judgment also opens a conflict on both, listed under conflicts: neither is recommended until a maintainer settles it with resolve_conflict. A link states a relationship and its basis; it does not prove cause or quality.',
  input: object({
    src: NODE_REF, dst: NODE_REF, relation: { enum: [...RELATIONS] }, requirement: { enum: ['required', 'optional', 'evidence'] },
    scope: { type: 'string', maxLength: 200, description: 'Where the relationship holds.' }, basis: str(1000, 'Why this relationship is believed.'),
    valid_until: { type: 'string', format: 'date-time' },
  }, ['src', 'dst', 'relation', 'requirement', 'basis']),
  handler: async (ctx, i) => {
    checkText(i.basis, 'basis'); if (i.scope) checkText(i.scope, 'scope')
    const src = parseNode(i.src), dst = parseNode(i.dst)
    await lockGraph(ctx)
    const from = await visibleNode(ctx, src), to = await visibleNode(ctx, dst)
    await requireMaintainer(ctx, src.type === 'asset' ? 'asset' : 'capability', src.type === 'delivery' ? from['capability_id'] : src.id)
    if (i.relation === 'contradicted_by') refuseWhole(ctx, from, to)
    const link_id = await addLink(ctx, { src, dst, relation: i.relation, requirement: i.requirement, scope: i.scope, basis: i.basis, validUntil: i.valid_until })
    // Checked last so that a loop is reported as a loop. The transaction undoes the insert.
    if (i.requirement === 'required' && ['verified', 'retired'].includes(from['status'])) return fail('PRECONDITION', '已验证的版本不能再增加必要资料，请发布新版本。')
    await ctx.audit('link.created', nodeRef(src), { link_id, dst: nodeRef(dst), relation: i.relation })
    // A maintainer who sees two facts or standards contradict each other says so here: the same stop as for a contradiction found on acceptance.
    const facts = i.relation === 'contradicted_by' && src.id !== dst.id && [from, to].every((v) => ['knowledge', 'judgment'].includes(v['kind']) && ['verified', 'candidate'].includes(v['status']))
    if (facts) await ctx.tx.lock(`knowledge:${ctx.org.id}`)
    const conflicts = facts ? await openConflictIssues(ctx, formatRef(src.id, src.revision), [formatRef(dst.id, dst.revision)]) : []
    return { link_id, src: nodeRef(src), dst: nodeRef(dst), relation: i.relation, requirement: i.requirement, ...(facts ? { conflicts } : {}) }
  },
})

/** Its page. Capabilities and delivery forms have none yet, nor has a new date for the next review. */
const ofVersion = (ref: unknown): string | undefined => {
  if (ref === undefined) return ''
  const [, asset] = /^(?:asset:)?([^:]+)$/.exec(String(ref)) ?? []
  return asset === undefined ? undefined : parseRef(asset) ? `version/${asset}` : ''
}
const approve = defineOp<ApproveInput, unknown>({
  name: 'approve_version', title: '批准资料版本', scope: 'org', write: true, allow: KEEPERS, sensitive: true, page: (i) => (i['revalidate_at'] === undefined ? ofVersion(i['ref']) : undefined),
  description: 'Use when a maintainer accepts one candidate version of a single asset, so that colleagues find it. Needs an independent human pass from record_review, a live license, a verifiable source and no open dispute, conflict, veto or critical issue. Only its maintainer or an owner may approve, and any other maintainer when its maintainer wrote it; never anybody who wrote a part of it. Methods are recommended with set_default, which also approves their required parts. Cases that must pass need two reviewers. A version from propose_change also needs a counted pass with one case per regression sample, its reference, such as failure@1, as the case id. For an approved one, revalidate_at sets or renews its next review. For an earlier approved version whose newer one was stopped, use it without a date to go back: it can be recommended again, with nothing reviewed anew. Stopping another newer version ends that.',
  input: object({ ref: { ...NODE_REF, pattern: PART.pattern, description: 'Fixed version of the asset, e.g. decision@2.' }, reason: str(1000, 'Why, for the permanent record.'),
    revalidate_at: { ...REVISIT, description: 'When it has to be reviewed again, for any kind. From then on it is not used or recommended until renewed. Putting off a date that was set needs a new independent pass; an earlier or first date does not.' } }, ['ref', 'reason']),
  confirm: previewApproval, handler: approveVersion,
})

const listAffected = defineOp<{ ref?: string }, unknown>({
  name: 'list_affected', title: '查看受影响的版本', scope: 'org', write: false, allow: KEEPERS,
  description: 'Use when a rule, source or license changes, to see what must be checked again. With ref, returns everything that needs that version (blocking), what merely cites it (review), and which recommendations are touched, computed now. Also returns the list last recorded by the background job; index_pending means that list is still catching up. Being listed does not mean a version is wrong. Versions you may not see are left out.',
  input: object({ ref: NODE_REF }, []),
  handler: async (ctx, i) => {
    // Also behind while a date has passed that the regular sweep has not queued yet.
    const pending = !!await ctx.tx.one(`SELECT 1 FROM outbox WHERE org_id=app_org() AND topic='impact.rebuild' AND status IN ('queued','manual_review')
      UNION ALL SELECT 1 FROM impact_deadlines() d WHERE d.org_id=app_org() AND d.at<=$1 AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.org_id=app_org() AND o.topic='impact.rebuild' AND o.event_key=d.event_key) LIMIT 1`, [ctx.now])
    const noted = await ctx.tx.rows('SELECT node_type AS t, node_id AS i, revision AS r, cause_ref, cause, noted_at FROM impact WHERE org_id=app_org() AND ($1::text IS NULL OR cause_ref=$1) ORDER BY noted_at DESC, t, i, r, cause_ref', [i.ref ?? null])
    let blocking: Node[] = [], review: { node: Node; relation: string }[] = []
    if (i.ref) {
      const root = parseNode(i.ref); await visibleNode(ctx, root)
      blocking = await dependents(ctx.tx, [root])
      const known = new Set([root, ...blocking].map(nodeRef))
      review = (await ctx.tx.rows(`SELECT DISTINCT l.src_type AS t, l.src_id AS i, l.src_rev AS r, l.relation FROM ${NODES} JOIN links l ON l.org_id=app_org() AND l.dst_type=n.t AND l.dst_id=n.i AND l.dst_rev=n.r
        WHERE l.requirement<>'required' AND l.relation<>'supersedes' ORDER BY 1,2,3,4`, nodeParams([root, ...blocking]))).map((x) => ({ node: { type: x['t'], id: x['i'], revision: x['r'] } as Node, relation: x['relation'] as string })).filter((x) => !known.has(nodeRef(x.node)))
    }
    const hidden = new Set((await ctx.tx.rows('SELECT asset_id, revision FROM asset_access($1,$2,$3) WHERE NOT can_see', accessParams(ctx))).map((a) => `asset:${a['asset_id']}@${a['revision']}`))
    const open = (ref: string) => !hidden.has(ref)
    // That a newer version exists is told only to someone who may use that newer version.
    const replaced = new Set((await outdated(ctx, noted.filter((x) => x['cause'] === 'superseded' || x['cause'] === 'source_changed').map((x) => parseNode(x['cause_ref'])))).map((o) => `asset:${o.ref}`))
    blocking = blocking.filter((n) => open(nodeRef(n)))
    const caps = blocking.filter((n) => n.type === 'capability')
    if (i.ref?.startsWith('capability:')) caps.push(parseNode(i.ref))
    const defaults = await ctx.tx.rows(`SELECT d.capability_id, d.capability_revision, d.task_scope, d.env_id, d.status FROM ${NODES} JOIN defaults d ON d.org_id=app_org() AND d.capability_id=n.i AND d.capability_revision=n.r ORDER BY 1,3,4`, nodeParams(caps))
    return {
      ...(i.ref ? {
        blocking: blocking.map((n) => ({ ref: nodeRef(n) })), review: review.filter((x) => open(nodeRef(x.node))).map((x) => ({ ref: nodeRef(x.node), relation: x.relation })),
        recommendations: defaults.map((d) => ({ capability: formatRef(d['capability_id'], d['capability_revision']), task_scope: d['task_scope'], env_id: d['env_id'], status: d['status'] })),
      } : {}),
      recorded: noted.map((x) => ({ ref: `${x['t']}:${x['i']}@${x['r']}`, cause_ref: x['cause_ref'], cause: x['cause'], noted_at: x['noted_at'] })).filter((x) => open(x.ref) && open(x.cause_ref) && (x.cause !== 'superseded' || replaced.has(x.cause_ref)) && (x.cause !== 'source_changed' || !replaced.has(x.cause_ref))),   // a newer fact answers a changed source
      index_pending: pending,
    }
  },
})

const CASE = object({
  id: str(100, 'Case id, never the case text. For a known failure sample use its reference, e.g. failure@1.'), result: { enum: ['pass', 'fail', 'not_run'] }, must_pass: { type: 'boolean', description: 'A failure here vetoes the version whatever else passed.' },
  expected: { type: ['string', 'number', 'boolean', 'null'], maxLength: 500 }, observed: { type: ['string', 'number', 'boolean', 'null'], maxLength: 500 }, note: { type: 'string', maxLength: 1000 },
}, ['id', 'result'])
const SAMPLE = { type: 'string', pattern: '^[A-Za-z0-9:_.-]{3,100}$', description: 'Digest identifying the exact sample set.' }

const recordReview = defineOp<ReviewInput, unknown>({
  name: 'record_review', title: '记录评审意见', scope: 'org', write: true, sensitive: true, page: (i) => (i['reviewer_kind'] === undefined || i['reviewer_kind'] === 'human' ? ofVersion(i['target']) : undefined),
  description: 'Use to record a judgement a person has actually made on one fixed version, sample and environment. Set reviewer_kind to "model" or "program" when the judgement came from you or a script: it is kept as advice only. The person confirms the exact text on a trusted page. The service decides whether it counts as independent; authors, submitters and people without review permission never do. Report cases that were not run as not_run. The page lists known failure samples that have to be tested; include each as a case. A sample that was marked as leaked is refused. A pass does not change what is recommended.',
  input: object({
    target: NODE_REF, baseline_rev: REV, env_id: ENV, sample_digest: SAMPLE, rubric_ref: { type: 'string', maxLength: 100, description: 'The judgment asset the reviewer judged by, as a fixed version that can be used now, e.g. judgment@1. A judgment under review may name itself. For a single asset, while the organization has approved no judgment for its kind of work: a2a:general-review@1, a general standard of the service. Its five points are cases a2a:general-review@1#1 to #5: 1 says when to use it and when not, 2 somebody else can follow the steps, 3 tried on a real example, 4 no private content and nothing without permission, 5 known limits written down. Points left out are recorded as not_run; a pass needs 3, 4 and an example case of its own.' },
    verdict: { enum: ['pass', 'fail', 'not_run'] }, hard_failure: { type: 'boolean' }, blind: { type: 'boolean', description: 'The reviewer did not know the author, variant or other opinions.' },
    holdout: { type: 'boolean', description: 'The sample was kept out of drafting and tuning.' }, cases: { type: 'array', items: CASE, maxItems: 200 },
    reasons: str(4000, 'The reviewer\'s own reasons, in words; a score alone is refused. The author of a reviewed asset can read them, without the reviewer\'s name.'), reviewer_kind: { enum: ['human', 'model', 'program'], description: 'Who judged. Defaults to human.' },
  }, ['target', 'sample_digest', 'rubric_ref', 'verdict', 'hard_failure', 'blind', 'holdout', 'cases', 'reasons']),
  confirm: previewReview, handler: saveReview,
})

const adjudicate = defineOp<AdjudicateInput, unknown>({
  name: 'adjudicate', title: '裁定评审分歧', scope: 'org', write: true, sensitive: true,
  description: 'Use when independent reviewers disagree about the same version and sample. Only a third qualified person who wrote neither opinion nor any part of the version can settle it, and they confirm on a trusted page. Returns which opinions were settled; both are kept. It does not lift a veto and does not change what is recommended.',
  input: object({ target: NODE_REF, sample_digest: SAMPLE, env_id: ENV, verdict: { enum: ['pass', 'fail'] }, reasons: str(4000, 'The adjudicator\'s own reasons, in words; a score alone is refused.') }, ['target', 'sample_digest', 'verdict', 'reasons']),
  confirm: previewAdjudication, handler: saveAdjudication,
})

const markLeaked = defineOp<LeakInput, unknown>({
  name: 'mark_sample_leaked', title: '登记样本泄露', scope: 'org', write: true, allow: KEEPERS, sensitive: true,
  description: 'Use when the answers of a review sample became known to someone who drafts, tunes or reviews. The maintainer confirms on a trusted page. Every independent opinion on that sample stops counting, for every version, and the sample is refused in later reviews; versions that rested on it need a new review on a new sample. Vetoes stay in force. The opinions stay on record. It cannot be undone. For a task sample of a registered trial use mark_contamination.',
  input: object({ sample_digest: SAMPLE, reason: str(1000, 'How the answers became known, without the answers themselves. Maintainers and owners can read it.') }, ['sample_digest', 'reason']),
  confirm: previewLeak, handler: saveLeak,
})

const setDefault = defineOp<DefaultInput, unknown>({
  name: 'set_default', title: '更改推荐版本', scope: 'org', write: true, allow: KEEPERS, sensitive: true, page: pageOf('recommend', 'capability_id'),
  description: 'Use when a maintainer decides what the organization recommends for one task in one environment: promote, suspend, rollback or retire. The maintainer confirms on a trusted page. Pass the generation you last saw as expected_generation (0 if there is no default); if someone else changed it first you get BASELINE_CONFLICT and must look again. Promote and rollback need live licenses, a known environment, an independent human pass on a held-out sample and no open dispute, veto or critical issue. Promote also needs two reviewers if there are cases that must pass, and a passed case for every critical counterexample linked to it and every regression sample of a changed part, with its reference as case id. Parts still to be approved are approved along, if the caller may and wrote none. If the older version is no longer usable, rollback leaves the recommendation suspended. For emergencies use quarantine_default.',
  input: object({
    capability_id: ID, task_scope: TASK, env_id: ENV, action: { enum: ['promote', 'suspend', 'rollback', 'retire'] }, to_revision: { ...REV, description: 'Needed for promote and rollback.' },
    delivery: { type: 'string', maxLength: 100, description: 'Optional delivery form, e.g. "subtitle-compact@1". The independent pass must then be on that delivery.' },
    expected_generation: { type: 'integer', minimum: 0 }, reason: str(1000, 'Why, for the permanent record.'),
    revalidate_at: { ...REVISIT, description: 'Only for promote: when this recommendation has to be reviewed again. From then on it is no longer recommended. To renew, promote the same version with a new date after a new independent pass. Left out, a date set before stays.' },
  }, ['capability_id', 'task_scope', 'action', 'expected_generation', 'reason']),
  confirm: previewDefault, handler: applyDefault,
})

const quarantineDefault = defineOp<{ capability_id: string; task_scope: string; env_id?: string; reason: string }, unknown>({
  name: 'quarantine_default', title: '紧急暂停推荐', scope: 'org', write: true, allow: KEEPERS, sensitive: true, page: pageOf('recommend', 'capability_id'), allowWhenPaused: true,
  description: 'Use to stop recommending a version at once when it causes serious errors. Takes effect immediately without a confirmation page, in one environment or, without env_id, in all of them. It never switches to another version; restoring needs a new independent review and set_default.',
  input: object({ capability_id: ID, task_scope: TASK, env_id: ENV, reason: str(1000, 'What went wrong, without private content.') }, ['capability_id', 'task_scope', 'reason']),
  handler: quarantine,
})

const listDueReviews = defineOp<Record<string, never>, unknown>({
  name: 'list_due_reviews', title: '查看到期复验的内容', scope: 'org', write: false,
  description: 'Use to see what should be looked at again: approved assets of any kind and recommendations whose review date has come, and decisions with evidence against them that was linked later, for maintainers also approvals whose independent review no longer counts (review_void: its standard was withdrawn, was never approved, is no judgment or does not cover this work, or its sample leaked), which are not recommended until reviewed again, and approvals measured by a standard that has a newer version (rubric_changed, one per standard), which stay in force, and which closed issues still wait for somebody to say whether the fix held (follow_ups, for maintainers and the member named; answer with record_follow_up). For a decision it returns the choice, the alternatives rejected at the time and earlier versions. A date or a contradiction is a prompt for people to decide, not proof of a fault. To keep using it, record a new independent review, then renew the date with approve_version or set_default.',
  input: object({}, []),
  handler: dueReviews,
})

export const capabilityOps: Op[] = [createCapability, publishVersion, getCapability, linkAssets, listAffected, recordReview, adjudicate, markLeaked, approve, setDefault, quarantineDefault, listDueReviews]
export const capabilityJobs: Record<string, JobHandler> = { 'impact.rebuild': async (job) => { await settleOver(job); await rebuildImpact(job) } }
