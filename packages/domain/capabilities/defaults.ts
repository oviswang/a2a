/** The default pointer: the only thing that decides what is recommended. */
import type { Confirm, Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail } from '#core/errors.ts'
import { formatRef, parseRef, type Json } from '#core/util.ts'
import { assetVersion, mayDecide, type Node } from '#domain/access.ts'
import { authorsBy, capabilityVersion, deliveryVersion, lockDefault, lockGraph, named, nodeRef, requireMaintainer, unjudged } from './graph.ts'
import { ends, opening, reviewDate } from './approve.ts'
import { deliveryContent, environmentName, FORM, requireEnv } from './reviews.ts'
import { evaluate, type Evaluation } from './state.ts'
import { checkText } from './text.ts'
import { endWrongBefore } from '../assets/stop.ts'

export interface DefaultInput {
  capability_id: string; task_scope: string; env_id?: string; action: 'promote' | 'suspend' | 'rollback' | 'retire'
  to_revision?: number; delivery?: string; expected_generation: number; reason: string; revalidate_at?: string
  /** Set by the preview, never by the caller: everything the version consisted of, if it could be recommended at all. */
  approves?: string[]
}
const ACTION = { promote: '设为推荐', suspend: '暂停推荐', rollback: '回退到旧版', retire: '停用' } as const
interface Part { title: string; ref: string; 作者: string; 维护人?: string; [end: string]: Json | undefined }
/**
 * What would be approved along with it, with who wrote and who maintains each. Approving a part this way asks for no less than approving it by itself:
 * the person may decide on it and wrote none of it.
 */
async function approvedWith(ctx: Ctx, i: DefaultInput, { candidates, blockers, notices }: Evaluation): Promise<Part[]> {
  const written = await authorsBy(ctx.tx, candidates), out: Part[] = []
  for (const n of candidates) {
    const v = await assetVersion(ctx, n.id, n.revision, 'can_see'), ref = bare(n)
    if (written.get(nodeRef(n))?.has(ctx.user.id)) blockers.push({ status: 'unverified', code: 'own_part', text: `你参与了必要资料 ${ref}，不能自己批准。请先由其他维护人或组织所有者单独批准它。` })
    else if (!await mayDecide(ctx, n.id, v['author_id'], v['scope'])) blockers.push({ status: 'unverified', code: 'part_not_yours', text: `必要资料 ${ref} 不由你维护，不能在这里一起批准。请先由它的维护人或组织所有者单独批准它。` })
    for (const text of await opening(ctx, v)) if (!notices.includes(text)) notices.unshift(text)
    const keeper = (await ctx.tx.one(`SELECT m.alias FROM assets s JOIN memberships m ON m.org_id=s.org_id AND m.user_id=s.maintainer_id AND m.status='active' WHERE s.org_id=app_org() AND s.asset_id=$1`, [n.id]))?.['alias'] as string | undefined
    out.push({ title: v['title'], ref, 作者: v['author_alias'], ...(keeper ? { 维护人: keeper } : {}), ...await ends(ctx, n, i) })
  }
  return out.sort((a, b) => (a.ref < b.ref ? -1 : 1))
}
type Step = { parts: Part[]; current: Row | undefined; target: Row | null; delivery: Node | null; evaluation: Evaluation | null; until: Date | null }

/** Everything that must hold right now. Runs for the preview and again, under the lock, when it takes effect. */
async function plan(ctx: Ctx, i: DefaultInput): Promise<Step> {
  checkText(i.reason, 'reason')
  if (i.revalidate_at !== undefined && i.action !== 'promote') return fail('INVALID', '只有设为推荐时才能写明复验日期。')
  const asked = reviewDate(ctx, i.revalidate_at)
  if (!i.env_id) return fail('NOT_READY', '请先登记并写明环境。环境未知时不能设置推荐。', { reasons: [{ code: 'env_unknown', text: '环境未知。' }] })
  await requireEnv(ctx, i.env_id)
  const current = await ctx.tx.one('SELECT * FROM defaults WHERE org_id=app_org() AND capability_id=$1 AND task_scope=$2 AND env_id=$3 FOR UPDATE', [i.capability_id, i.task_scope, i.env_id])
  if (!current && !await ctx.tx.one('SELECT 1 FROM capabilities WHERE org_id=app_org() AND capability_id=$1', [i.capability_id])) return fail('NOT_FOUND', '没有找到可访问的内容。')
  await requireMaintainer(ctx, 'capability', i.capability_id)
  const generation = current?.['generation'] ?? 0
  if (generation !== i.expected_generation) return fail('BASELINE_CONFLICT', '推荐已被其他人更新，请查看最新状态后重新决定。', { current_generation: generation })

  if (i.action === 'suspend' || i.action === 'retire') {
    if (!current) return fail('PRECONDITION', '这个任务和环境还没有推荐版本。')
    if (i.to_revision !== undefined && i.to_revision !== current['capability_revision']) return fail('BASELINE_CONFLICT', '当前推荐的不是这个版本。')
    return { parts: [], current, target: null, delivery: null, evaluation: null, until: null }
  }
  if (i.to_revision === undefined) return fail('INVALID', '请写明目标版本。')
  const target = await capabilityVersion(ctx, i.capability_id, i.to_revision)
  if (i.action === 'rollback') {
    if (!current) return fail('PRECONDITION', '这个任务和环境还没有推荐版本。')
    if (i.to_revision >= current['capability_revision'] || !target['verified_at'] && target['status'] !== 'verified') return fail('PRECONDITION', '只能回退到曾经验证过的旧版本。')
  }
  const d = i.delivery === undefined ? null : parseRef(i.delivery) ?? fail('INVALID', '交付方式必须写明固定版本。')
  if (d) {
    const v = await deliveryVersion(ctx, d.id, d.revision)
    if (v['capability_id'] !== i.capability_id || v['capability_revision'] !== i.to_revision) return fail('INVALID', '这个交付方式不属于目标版本。')
    if (v['env_ids'].length && !v['env_ids'].includes(i.env_id)) return fail('NOT_READY', '还不能设为推荐。', { reasons: [{ code: 'delivery_environment', text: '这个交付方式不是为这个环境准备的。' }] })
  }
  const delivery: Node | null = d && { type: 'delivery', ...d }
  const evaluation = await evaluate(ctx, target, { taskScope: i.task_scope, envId: i.env_id, delivery, promoting: true, accepting: i.action === 'promote' })
  // The date belongs to this version for this task and environment, also after another one was recommended in between. Putting it off needs a new review.
  const last = await ctx.tx.one(`SELECT at, (evidence->>'revalidate_at')::timestamptz AS due FROM default_events WHERE org_id=app_org() AND capability_id=$1 AND task_scope=$2 AND env_id=$3 AND to_revision=$4 AND action IN ('promote','rollback') ORDER BY id DESC LIMIT 1`, [i.capability_id, i.task_scope, i.env_id, i.to_revision])
  const had = (last?.['due'] ?? null) as Date | null, until = asked ?? had, over = !!had && had <= ctx.now
  if (over && !asked) evaluation.blockers.push({ status: 'unverified', code: 'revalidation_due', text: '已到复验日期。请重新独立复验，并写明新的复验日期。' })
  else if (had && (over || asked! > had) && !evaluation.passes.some((p) => p.holdout && p.created_at > last!['at'])) evaluation.blockers.push({ status: 'unverified', code: 'new_review_needed', text: '延后复验日期前，需要在这个环境里重新独立复验。' })
  const parts = await approvedWith(ctx, i, evaluation)
  if (i.action === 'promote' && evaluation.blockers.length) return fail('NOT_READY', '还不能设为推荐。', { reasons: evaluation.blockers.map(({ code, text }) => ({ code, text })) })
  return { parts, current, target, delivery, evaluation, until }
}

export async function previewDefault(ctx: Ctx, i: DefaultInput): Promise<Confirm> {
  const { parts, current, evaluation, delivery, until } = await plan(ctx, i)
  const preview: Record<string, Json> = {
    操作: ACTION[i.action], 能力: i.capability_id, 任务: i.task_scope, 环境: await environmentName(ctx, i.env_id),
    当前推荐: current ? `${formatRef(i.capability_id, current['capability_revision'])}${current['status'] === 'suspended' ? '（已暂停）' : ''}` : '无', 理由: i.reason,
  }
  if (evaluation && i.to_revision) {
    preview['目标版本'] = (await named(ctx, [{ type: 'capability', id: i.capability_id, revision: i.to_revision }], bare))[0]!
    const before = await deliveryName(ctx, current?.['delivery_variant_id'], current?.['delivery_revision']), after = await deliveryName(ctx, delivery?.id, delivery?.revision)
    preview['交付方式'] = before === after ? after : `当前 ${before}，改为 ${after}`
    if (delivery && !evaluation.blockers.length) preview['交付内容'] = await deliveryContent(ctx, delivery)
    preview['资料变化'] = current ? await partsDiff(ctx, i.capability_id, current['capability_revision'], i.to_revision) : '首次设置'
    preview['独立复验'] = new Set(evaluation.passes.map((p) => p.reviewer_id)).size
    preview['复验日期'] = until?.toISOString() ?? '没有设置'
    preview['适用条件'] = evaluation.covered as unknown as Json
    preview['仍需复验'] = evaluation.needsReview as unknown as Json
    // Who wrote a part is for somebody who approves it now. While it cannot be approved, they may still have to judge it.
    preview['同时批准的资料'] = parts.map(({ title, ref, ...who }) => ({ title, ref, ...(evaluation.blockers.length ? {} : who) })) as Json
    if (!evaluation.blockers.length) i.approves = evaluation.nodes.map(nodeRef)
    const notes = [...(evaluation.blockers.length ? ['旧版本现在也不可用。确认后只会暂停推荐，不会回退。', ...evaluation.blockers.map((b) => b.text)] : []), ...evaluation.notices]
    if (notes.length) preview['注意'] = notes
  }
  return { preview }
}
const bare = (n: Node): string => formatRef(n.id, n.revision)
export async function deliveryName(ctx: Ctx, id: string | null | undefined, revision: number | null | undefined): Promise<string> {
  if (!id || !revision) return '无'
  const hidden = (await unjudged(ctx, [{ type: 'delivery', id, revision }])).size > 0, d = await ctx.tx.one('SELECT form FROM delivery_versions WHERE org_id=app_org() AND delivery_variant_id=$1 AND revision=$2', [id, revision])
  return hidden ? formatRef(id, revision) : `${formatRef(id, revision)}（${FORM[d?.['form']] ?? '未知形式'}）`
}
async function partsDiff(ctx: Ctx, id: string, from: number, to: number) {
  const parts = async (r: number) => new Map((await ctx.tx.rows(`SELECT l.dst_type AS type, l.dst_id AS id, l.dst_rev AS revision FROM links l LEFT JOIN asset_access($3,$4,$5) a ON l.dst_type='asset' AND a.asset_id=l.dst_id AND a.revision=l.dst_rev
    WHERE l.org_id=app_org() AND l.src_type='capability' AND l.src_id=$1 AND l.src_rev=$2 AND l.requirement='required' AND (l.dst_type<>'asset' OR a.can_see) ORDER BY 1,2,3`, [id, r, ctx.user.id, ctx.org.trusted, ctx.now])).map((x) => [nodeRef(x as Node), x as Node]))
  const a = await parts(from), b = await parts(to)
  const only = (x: Map<string, Node>, y: Map<string, Node>) => named(ctx, [...x].filter(([ref]) => !y.has(ref)).map(([, n]) => n), bare)
  return { 新增: await only(b, a), 移除: await only(a, b) }
}

export async function applyDefault(ctx: Ctx, i: DefaultInput) {
  await lockGraph(ctx)
  await lockDefault(ctx, i.capability_id)                    // also covers the case where no row exists yet to lock
  if (i.env_id && i.to_revision) await holdState(ctx, i.capability_id, i.to_revision, i.task_scope, i.env_id)
  const step = await plan(ctx, i), { current, target, delivery, evaluation, until } = step, generation = i.expected_generation + 1
  const at = { capability_id: i.capability_id, task_scope: i.task_scope, env_id: i.env_id! }

  if (!target || !evaluation || evaluation.blockers.length) {
    // suspend, retire, or a rollback whose target is no longer usable: stop, and point at nothing older.
    const rev = current!['capability_revision'] as number
    await ctx.tx.run(`UPDATE defaults SET status='suspended', generation=$4, updated_by=$5, updated_at=now() WHERE org_id=app_org() AND capability_id=$1 AND task_scope=$2 AND env_id=$3`, [at.capability_id, at.task_scope, at.env_id, generation, ctx.user.id])
    if (i.action === 'retire') await setAdaptation(ctx, at, rev, 'retired')
    const reasons = evaluation?.blockers.map(({ code, text }) => ({ code, text })) ?? []
    await record(ctx, at, i.action === 'retire' ? 'retire' : 'suspend', rev, rev, generation, i.reason, i.action === 'rollback' ? { rollback_refused: i.to_revision!, codes: reasons.map((r) => r.code) } : {})
    return { ...at, revision: rev, status: 'suspended', generation, ...(i.action === 'rollback' ? { rolled_back: false, message: '旧版本已不可用，推荐保持暂停。', reasons } : {}) }
  }

  const approved = evaluation.candidates.map((n) => formatRef(n.id, n.revision))
  if (evaluation.nodes.some((n) => !i.approves?.includes(nodeRef(n)))) return fail('CONFIRMATION_REQUIRED', '你确认之后，目标版本的组成或可用状态有变化。请重新查看并确认。')
  const to = target['revision'] as number
  await ctx.tx.run(`INSERT INTO defaults(org_id,capability_id,task_scope,env_id,capability_revision,delivery_variant_id,delivery_revision,generation,status,updated_by,revalidate_at) VALUES (app_org(),$1,$2,$3,$4,$5,$6,$7,'active',$8,$9)
    ON CONFLICT (org_id,capability_id,task_scope,env_id) DO UPDATE SET capability_revision=$4, delivery_variant_id=$5, delivery_revision=$6, generation=$7, status='active', updated_by=$8, updated_at=now(), revalidate_at=$9`,
    [at.capability_id, at.task_scope, at.env_id, to, delivery?.id ?? null, delivery?.revision ?? null, generation, ctx.user.id, until])
  await ctx.tx.run(`UPDATE capability_versions SET status='verified', verified_at=now() WHERE org_id=app_org() AND capability_id=$1 AND revision=$2 AND status='candidate'`, [at.capability_id, to])
  // An independent pass of the capability covers its unapproved required parts: the reviewer had to be
  // able to read every one of them, wrote none of them, and any objection to a single part blocks above.
  for (const n of evaluation.candidates) await ctx.tx.run(`UPDATE asset_versions SET status='verified', verified_at=now() WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 AND status='candidate'`, [n.id, n.revision])
  const stopped: string[] = []; for (const n of evaluation.candidates) { const old = await endWrongBefore(ctx, n.id, n.revision); if (old) stopped.push(old) }
  await setAdaptation(ctx, at, to, 'verified')
  await ctx.tx.run(`UPDATE capabilities c SET maintainer_id=$2 WHERE org_id=app_org() AND capability_id=$1 AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.org_id=c.org_id AND m.user_id=c.maintainer_id AND m.status='active')`, [at.capability_id, ctx.user.id])
  await record(ctx, at, i.action as 'promote' | 'rollback', current?.['capability_revision'] ?? null, to, generation, i.reason, { reviews: evaluation.passes.map((p) => p.review_id), approved, ...(until ? { revalidate_at: until.toISOString() } : {}) })
  return { ...at, revision: to, status: 'active', generation, revalidate_at: until?.toISOString() ?? null, approved, ...(stopped.length ? { stopped } : {}), ...(i.action === 'rollback' ? { rolled_back: true } : {}), applies_to: evaluation.covered, needs_review: evaluation.needsReview }
}

/** Makes a quarantine raised elsewhere at this moment wait for us and then win, instead of being overwritten. */
const holdState = async (ctx: Ctx, id: string, rev: number, task: string, env: string) => {
  await ctx.tx.run(`INSERT INTO adaptation_state(org_id,capability_id,capability_revision,task_scope,env_id,state) VALUES (app_org(),$1,$2,$3,$4,'untested') ON CONFLICT DO NOTHING`, [id, rev, task, env])
  await ctx.tx.one('SELECT 1 FROM adaptation_state WHERE org_id=app_org() AND capability_id=$1 AND capability_revision=$2 AND task_scope=$3 AND env_id=$4 FOR UPDATE', [id, rev, task, env])
}
type Key = { capability_id: string; task_scope: string; env_id: string }
const setAdaptation = (ctx: Ctx, k: Key, rev: number, state: 'verified' | 'quarantined' | 'retired') => ctx.tx.run(
  `INSERT INTO adaptation_state(org_id,capability_id,capability_revision,task_scope,env_id,state) VALUES (app_org(),$1,$2,$3,$4,$5)
   ON CONFLICT (org_id,capability_id,capability_revision,task_scope,env_id) DO UPDATE SET state=$5, updated_at=clock_timestamp()`, [k.capability_id, rev, k.task_scope, k.env_id, state])
async function record(ctx: Ctx, k: Key, action: DefaultInput['action'], from: number | null, to: number, generation: number, reason: string, evidence: Record<string, Json>) {
  await ctx.tx.run('INSERT INTO default_events(org_id,capability_id,task_scope,env_id,action,from_revision,to_revision,generation,reason,actor,evidence) VALUES (app_org(),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [k.capability_id, k.task_scope, k.env_id, action, from, to, generation, reason, ctx.user.id, evidence])
  await ctx.audit(`default.${action}`, nodeRef({ type: 'capability', id: k.capability_id, revision: to }), { env_id: k.env_id, generation })
}

interface Stop { capability_id: string; task_scope: string; env_id?: string; reason: string }
/** The recommendations that a stop is about, held until it is done. */
async function stopping(ctx: Ctx, i: Stop): Promise<Row[]> {
  checkText(i.reason, 'reason')
  await requireEnv(ctx, i.env_id)
  await lockDefault(ctx, i.capability_id)
  const rows = await ctx.tx.rows('SELECT * FROM defaults WHERE org_id=app_org() AND capability_id=$1 AND task_scope=$2 AND ($3::text IS NULL OR env_id=$3) ORDER BY env_id', [i.capability_id, i.task_scope, i.env_id ?? null])
  return rows.length ? rows : fail('NOT_FOUND', '没有找到这项推荐。')
}
/** In a chat it takes effect at once. The page for recommendations shows this before. */
export async function previewQuarantine(ctx: Ctx, i: Stop): Promise<Confirm> {
  const rows = await stopping(ctx, i), 环境: string[] = []; for (const d of rows) 环境.push(await environmentName(ctx, d['env_id']))
  return { preview: { 操作: '隔离', 能力: i.capability_id, 任务: i.task_scope, 环境, 当前推荐: [...new Set(rows.map((d) => formatRef(i.capability_id, d['capability_revision'])))], 理由: i.reason, 说明: '确认后立即停止推荐，也不会换成别的版本。重新独立复验通过，并由维护人再次推荐后才能恢复。' } }
}

/** Emergency stop. Never moves the pointer to another version. */
export async function quarantine(ctx: Ctx, i: Stop) {
  const rows = await stopping(ctx, i)
  const quarantined = []
  for (const d of rows) {
    const k: Key = { capability_id: d['capability_id'], task_scope: d['task_scope'], env_id: d['env_id'] }, rev = d['capability_revision'] as number
    await setAdaptation(ctx, k, rev, 'quarantined')
    const now = await ctx.tx.one(`UPDATE defaults SET status='suspended', generation=generation+1, updated_by=$4, updated_at=now() WHERE org_id=app_org() AND capability_id=$1 AND task_scope=$2 AND env_id=$3 AND status='active' RETURNING generation`,
      [k.capability_id, k.task_scope, k.env_id, ctx.user.id])
    if (now) await record(ctx, k, 'suspend', rev, rev, now['generation'], i.reason, { quarantined: true })
    quarantined.push({ ...k, revision: rev, status: 'suspended', generation: now?.['generation'] ?? d['generation'] })
  }
  return { quarantined, message: '已隔离。重新独立复验并由维护人确认后才能恢复。' }
}
