import type { Ctx, Op } from '#core/types.ts'
import { defineOp } from '#core/types.ts'
import type { Tx, Row } from '#core/db.ts'
import { KINDS } from '#contracts/kinds.ts'
import { fail, notFound } from '#core/errors.ts'
import { canonical, newId, parseRef, type Json } from '#core/util.ts'
import type { Job, JobHandler } from '#domain/worker.ts'
import { heldBack } from '#domain/capabilities/author.ts'
import { unjudged } from '#domain/capabilities/graph.ts'
import { lacking, type Node } from '#domain/access.ts'
import { contentProblems, stopReason, type Problem } from '#domain/exports/checks.ts'
import { contentRows, loadNotes, loadVersions, planExport, textsNameKept, versionRows, type ExportScope, type Frozen } from '#domain/exports/plan.ts'
import { pack } from '#domain/exports/pack.ts'

const MAX_LIVE = 10
export const objectKey = (exportId: string): string => `exports/${exportId}.zip`
const idInput = { type: 'object', additionalProperties: false, required: ['export_id'], properties: { export_id: { type: 'string', maxLength: 80 } } }
/** 'all', or a narrower selection. */
const readScope = (s: 'all' | ExportScope | undefined): ExportScope => (s === undefined || s === 'all' ? {} : s)

/** `shown` is set by the preview, never by the caller: exactly what the owner approved. */
interface Request { scope?: 'all' | ExportScope; shown?: Frozen }
async function plan(ctx: Ctx, input: Request) {
  const org = await ctx.tx.one('SELECT exports_paused FROM orgs WHERE id=$1', [ctx.org.id])
  if (org!['exports_paused']) fail('UNAVAILABLE', '组织已暂停导出。')
  const live = await ctx.tx.one(`SELECT count(*) AS n FROM exports WHERE org_id=app_org() AND status IN ('queued','building','ready') AND expires_at>$1`, [ctx.now])
  if (live!['n'] >= MAX_LIVE) fail('QUOTA', '未过期的导出太多，请先取消不需要的导出。')
  const open = await ctx.tx.rows(`SELECT 'capability' AS type, capability_id AS id, revision FROM capability_versions WHERE org_id=app_org() AND status='candidate' UNION ALL SELECT 'delivery', delivery_variant_id, revision FROM delivery_versions WHERE org_id=app_org()`)
  const own = await ctx.tx.rows(`SELECT 'asset' AS type, asset_id AS id, revision FROM asset_versions WHERE org_id=app_org() AND status='candidate'`)
  const p = await planExport(ctx.tx, ctx.org.id, ctx.user.id, ctx.now, readScope(input.scope), new Map([...await unjudged(ctx, open as Node[]), ...await heldBack(ctx, own as Node[])]), input.shown)
  if (p.counts.versions === 0) fail('PRECONDITION', '没有获准导出的内容。')
  return p
}

/** Versions that leave all the same and that nobody is advised to use now: stopped ones, and those that need something which may not be used. An owner may leave them out by name. */
async function notAdvised(ctx: Ctx, versions: Frozen['versions']): Promise<string[]> {
  const short = await lacking(ctx, versions.filter((v) => v.status === 'verified').map((v) => parseRef(v.ref)!)), refs = versions.filter((v) => ['suspended', 'retired'].includes(v.status) || short.has(v.ref)).map((v) => v.ref)
  return refs.length ? [`其中 ${refs.length} 个版本目前不建议使用，因为已经停用或退役，或者需要的内容现在不能使用，例如：${refs.slice(0, 5).join('、')}。它们仍会包含在内。`] : []
}

/** What a person sees right now. A finished package whose rights have since narrowed is already blocked, even before anything rewrites its row. */
async function present(ctx: Ctx, x: Row) {
  let status: string = x['status'], reason: string | null = x['block_reason']
  if (['queued', 'building', 'ready'].includes(status)) {
    if (x['expires_at'] <= ctx.now) status = 'expired'
    else if ((reason = await stopReason(ctx.tx, x, ctx.now))) status = 'blocked'
  }
  return {
    export_id: x['export_id'], status, reason, contents: x['stats'].counts ?? null, problems: x['stats'].problems ?? [], requested_at: x['created_at'].toISOString(), snapshot_at: x['snapshot_at'].toISOString(), expires_at: x['expires_at'].toISOString(),
    ...(status === 'ready' ? { package_digest: x['package_digest'], size_bytes: x['size_bytes'], download_url: `${ctx.env.appOrigin}/exports/${x['export_id']}` } : {}),
  }
}

export const exportOps: Op[] = [
  defineOp<Request, unknown>({
    name: 'request_export', title: '导出组织资料',
    description: 'Owners only. Use when the owner asks to take the organization\'s permitted material out as one offline package. The first call returns a preview: how many versions by type, capabilities, delivery forms, feedback, reviews, recorded human checks and batches are included, how many items are left out by reason, whether business figures can be recomputed, and which included versions may not be used now. After the owner approves on the trusted page, repeat with intent_id to queue the build, then poll export_status. It never names what is left out. Anything added after the preview is not in the package; if business figures changed meanwhile, preview again. Queued does not mean the package exists or may still be downloaded.',
    input: { type: 'object', additionalProperties: false, properties: { scope: { anyOf: [{ const: 'all' }, { type: 'object', additionalProperties: false, properties: {
      kinds: { type: 'array', minItems: 1, maxItems: KINDS.length, uniqueItems: true, items: { enum: [...KINDS] }, description: 'Only these asset types.' },
      exclude: { type: 'array', maxItems: 500, uniqueItems: true, items: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,79}@[1-9][0-9]{0,8}$' }, description: 'Exact versions to leave out, such as skill@1.' } } }], description: 'Default "all": everything the organization may export.' } } },
    scope: 'org', allow: ['owner'], write: true, sensitive: true, page: () => 'exports', allowWhenPaused: true, allowWhenStopped: false,
    confirm: async (ctx, input) => {
      const { counts, frozen, problems } = await plan(ctx, input)
      input.shown = frozen
      const warnings = await notAdvised(ctx, frozen.versions)
      return { preview: { scope: frozen.scope, included: { versions: counts.versions, by_kind: counts.by_kind, ...(counts.tables ? { tables: counts.tables } : {}), ...(counts.long_texts ? { long_texts: counts.long_texts } : {}), capabilities: counts.capabilities, deliveries: counts.deliveries, feedback: counts.feedback, reviews: counts.reviews, checkpoints: counts.checkpoints, batches: counts.batches }, excluded: counts.excluded, withheld_batches: counts.withheld_batches,
        evidence_status: counts.evidence_status, content_problems: problems.length, available_hours: ctx.env.ttl.exportHours, ...(warnings.length ? { 注意: warnings } : {}) } }
    },
    handler: async (ctx, input) => {
      const { frozen, counts } = await plan(ctx, input)
      // Whatever was added since is already left out. Figures cannot be: a corrected one was never shown, and an older one is no longer true.
      if (canonical(frozen.evidence) !== canonical(input.shown?.evidence)) return fail('CONFIRMATION_REQUIRED', '你确认之后，业务数据有变化。请重新预览并确认。')
      const id = newId('export'), minutes = ctx.env.ttl.exportHours * 60, expires = new Date(ctx.now.getTime() + minutes * 60_000)
      await ctx.tx.run(`INSERT INTO exports(org_id,export_id,requested_by,connection_id,scope,rights_epoch,membership_epoch,snapshot_at,versions,frozen,stats,expires_at,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$8)`,
        [ctx.org.id, id, ctx.user.id, ctx.connection.id, readScope(input.scope), ctx.org.rightsEpoch, ctx.org.membershipEpoch, ctx.now, frozen.versions.map((v) => v.ref), frozen, { counts }, expires])
      await ctx.enqueue('export.build', id)
      // The database clock drives the queue, so schedule by duration rather than by our clock.
      await ctx.tx.run(`INSERT INTO outbox(org_id,topic,event_key,next_at) VALUES ($1,'export.expire',$2,now()+make_interval(mins=>$3))`, [ctx.org.id, id, minutes])
      await ctx.audit('export.requested', id, { versions: counts.versions, evidence_status: counts.evidence_status })
      return { export_id: id, status: 'queued', contents: counts as unknown as Json, expires_at: expires.toISOString() }
    },
  }),
  defineOp<{ export_id: string }, unknown>({
    name: 'export_status', title: '查看导出状态',
    description: 'Owners only. Returns queued, building, ready, blocked, failed or expired, with a safe reason, what is included and left out, and when it expires. When ready it returns package_digest, the trusted receipt to compare a downloaded file against, and a page where the person who asked signs in to download. Rights are checked again now and at download; ready does not promise a later download.',
    input: idInput, scope: 'org', allow: ['owner'], write: false, sensitive: true, page: () => 'exports',
    handler: async (ctx, { export_id }) => present(ctx, await ctx.tx.one('SELECT * FROM exports WHERE org_id=app_org() AND export_id=$1', [export_id]) ?? notFound()),
  }),
  defineOp<{ limit?: number; cursor?: string }, unknown>({
    name: 'list_exports', title: '查看导出记录',
    description: 'Owners only. Lists this organization\'s exports, newest first, with current status and expiry. Use it to find an export_id or see what is still downloadable.',
    input: { type: 'object', additionalProperties: false, properties: { limit: { type: 'integer', minimum: 1, maximum: 50 }, cursor: { type: 'string', maxLength: 80 } } },
    scope: 'org', allow: ['owner'], write: false, sensitive: true, page: () => 'exports',
    handler: async (ctx, { limit = 20, cursor }) => {
      const rows = await ctx.tx.rows(`SELECT * FROM exports WHERE org_id=app_org() AND ($1::text IS NULL OR (created_at,export_id)<(SELECT created_at,export_id FROM exports WHERE org_id=app_org() AND export_id=$1)) ORDER BY created_at DESC, export_id DESC LIMIT $2`, [cursor ?? null, limit + 1])
      // Every requester's membership before the first look at the organization row, in the order stopReason needs.
      await ctx.tx.rows('SELECT 1 FROM memberships WHERE org_id=app_org() AND user_id=ANY($1) ORDER BY user_id FOR SHARE', [rows.map((x) => x['requested_by'])])
      const exports = []
      for (const x of rows.slice(0, limit)) exports.push(await present(ctx, x))
      return { exports, ...(rows.length > limit ? { next_cursor: rows[limit - 1]!['export_id'] } : {}) }
    },
  }),
  defineOp<{ export_id: string }, unknown>({
    name: 'cancel_export', title: '取消导出',
    description: 'Owners only. Stops an export that is queued or building, or withdraws a finished package so it can no longer be downloaded. Copies already downloaded cannot be recalled.',
    input: idInput, scope: 'org', allow: ['owner'], write: true, allowWhenPaused: true,
    handler: async (ctx, { export_id }) => {
      const x = await ctx.tx.one('SELECT status FROM exports WHERE org_id=app_org() AND export_id=$1 FOR UPDATE', [export_id]) ?? notFound()
      if (!['queued', 'building', 'ready'].includes(x['status'])) return { export_id, status: x['status'] }
      await endExport(ctx.tx, export_id, 'blocked', 'cancelled')
      await ctx.enqueue('export.discard', export_id)
      await ctx.audit('export.cancelled', export_id)
      return { export_id, status: 'blocked', reason: 'cancelled' }
    },
  }),
]

/** Closes an export for good and forgets its plan. The row stays as the record of what happened. */
export const endExport = (tx: Tx, id: string, status: 'blocked' | 'failed' | 'expired', reason: string | null, problems?: Json): Promise<number> => tx.run(
  `UPDATE exports SET status=$2, block_reason=$3, frozen='{}', finished_at=now(), stats=stats||$4::jsonb WHERE org_id=app_org() AND export_id=$1 AND status IN ('queued','building','ready')`, [id, status, reason, problems ? { problems } : {}])
/** Every package that has this erased version in it, or will have: the files go as well, and nobody can fetch one any more. One that is being made ends first, and one that begins later finds it erased, see stopReason(). */
export async function endExportsWith(ctx: Ctx, ref: string): Promise<void> {
  const reason = 'content_erased'; await ctx.tx.one('SELECT 1 FROM orgs WHERE id=$1 FOR UPDATE', [ctx.org.id])
  for (const { export_id: id } of await ctx.tx.rows(`SELECT export_id FROM exports WHERE org_id=app_org() AND status IN ('queued','building','ready') AND $1=ANY(versions) ORDER BY export_id`, [ref])) if (await endExport(ctx.tx, id, 'blocked', reason)) { await ctx.enqueue('export.discard', id); await ctx.audit('export.blocked', id, { reason }) }
}
export const auditExport = (tx: Tx, org: string, actor: string, action: string, ref: string, detail: Record<string, Json> = {}): Promise<number> =>
  tx.run('INSERT INTO audit_log(org_id,actor,action,object_ref,detail) VALUES ($1,$2,$3,$4,$5)', [org, actor, action, ref, detail])

const WORKER = 'system:exports'
/** Runs once, after the last failed attempt, so the owner is told instead of waiting for the expiry. */
export const exportGaveUp: Record<string, JobHandler> = {
  'export.build': async ({ tx, org, key: id }) => {
    if (await endExport(tx, id, 'failed', 'storage_unavailable')) await auditExport(tx, org, WORKER, 'export.failed', id, { reason: 'storage_unavailable' })
  },
}
const discard: JobHandler = ({ env, org, key }) => env.objects.delete(org, objectKey(key))

async function build({ env, tx, org, now, key: id }: Job): Promise<void> {
  // Own transaction, so the person sees that work has started.
  await env.db.tx({ org }, (t) => t.run(`UPDATE exports SET status='building' WHERE org_id=$1 AND export_id=$2 AND status='queued'`, [org, id]))
  const x = await tx.one('SELECT * FROM exports WHERE org_id=$1 AND export_id=$2', [org, id])
  if (x?.['status'] !== 'building') return
  const stop = async (status: 'blocked' | 'failed' | 'expired', reason: string, action = `export.${status}`) => {
    await endExport(tx, id, status, reason)
    await auditExport(tx, org, WORKER, action, id, { reason })
  }
  if (x['expires_at'] <= now) return stop('expired', 'not_built_in_time')
  const why = await stopReason(tx, x, now)
  if (why) return stop('blocked', why)

  const f: Frozen = x['frozen']
  const notes = await loadNotes(tx, org, new Set([...x['versions'], ...f.capabilities.map((c) => `${c.id}@${c.revision}`)]), f)
  const rows = [...notes.feedback, ...notes.reviews, ...notes.checkpoints].map((n) => n['row'] as Row), problems: Problem[] = [], packing = pack(org, x['snapshot_at'], f); let versions = 0, packed
  try {
    for await (const page of loadVersions(tx, x['requested_by'], now, x['versions'])) {
      versions += page.length; problems.push(...await contentProblems(tx, versionRows(page)))
      if (await textsNameKept(tx, x['requested_by'], now, f, page)) return stop('blocked', 'content_changed')
      if (!problems.length) await packing.add(page)
    }
    if (versions !== f.versions.length || rows.length !== f.feedback.length + f.reviews.length + (f.checkpoints ?? []).length) return stop('failed', 'snapshot_incomplete')
    problems.push(...await contentProblems(tx, contentRows(f, rows)))
    if (problems.length) {
      await endExport(tx, id, 'blocked', 'content_check_failed', problems as unknown as Json)
      for (const p of problems) await auditExport(tx, org, WORKER, 'export.content_blocked', p.ref, { export_id: id, rules: p.rules })
      env.log('export.content_blocked', { problems: problems.length })
      return
    }
    packed = await packing.finish(rows)
  } finally { await packing.end() }
  if ('failed' in packed) return stop('failed', packed.failed)
  const { body, digest } = packed

  await env.objects.put(org, objectKey(id), body)
  const done = await tx.run(`UPDATE exports SET status='ready', object_key=$3, package_digest=$4, size_bytes=$5, finished_at=now() WHERE org_id=$1 AND export_id=$2 AND status='building'`, [org, id, objectKey(id), digest, body.length])
  if (!done) return env.objects.delete(org, objectKey(id))      // cancelled while we were working
  await auditExport(tx, org, WORKER, 'export.ready', id, { package_digest: digest, versions })
}

export const exportJobs: Record<string, JobHandler> = {
  'export.build': build,
  'export.discard': discard,
  'export.expire': async (job) => {
    const x = await job.tx.one('SELECT expires_at FROM exports WHERE org_id=$1 AND export_id=$2 FOR UPDATE', [job.org, job.key])
    if (!x) return
    if (x['expires_at'] > job.now) throw Object.assign(new Error('not due'), { code: 'NOT_DUE' })
    await discard(job)
    if (await endExport(job.tx, job.key, 'expired', null)) await auditExport(job.tx, job.org, WORKER, 'export.expired', job.key)
    await job.tx.run('DELETE FROM download_tickets WHERE org_id=$1 AND export_id=$2', [job.org, job.key])
  },
}
