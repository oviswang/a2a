/** Batch observations: append-only integers in, exact ratios out. */
import type { Ctx } from '#core/types.ts'
import type { Row, Tx } from '#core/db.ts'
import { fail } from '#core/errors.ts'
import { digestOf } from '#core/util.ts'
import { accessParams, rightsNarrowed, type Node } from '#domain/access.ts'
import { shareInterval } from '../evaluation/policy.ts'
import { dependents, nodeRef } from '../capabilities/graph.ts'
import { deliveryStates } from './events.ts'
import { keeperSees, method, methodString } from './refs.ts'

export const METRICS = ['submitted', 'accepted', 'total_minor', 'rework_min'] as const
export type Metric = typeof METRICS[number]
/** One viewer figure. Kept apart from costs, and per channel and exposure, because those decide who watched. */
export interface Observation { metric: string; channel: string; exposure: string; numerator: number | null; denominator: number | null; source: string }
export interface OutcomeInput {
  source: string; batch: string; method: string; currency: string; definition: string; market: string; cohort: string
  window: { days: number; from?: string; to?: string }
  values: Partial<Record<Metric, number | null>>
  deliveries?: { project: string; delivery_id: string; revision: number }[]
  observations?: Observation[]
  revision?: number; detail_export_allowed?: boolean; synthetic?: boolean; claim?: string
}
export const LIMITS = '这是观察结果。两批前后的差异不能证明由某个版本导致，也不能外推到其他市场或时间。'

export async function recordOutcome(ctx: Ctx, i: OutcomeInput) {
  const m = await method(ctx, i.method, 'can_see'), { tx } = ctx, revision = i.revision ?? 1
  const v = Object.fromEntries(METRICS.map((k) => [k, i.values[k] ?? null])) as Record<Metric, number | null>
  const seen = i.observations ?? []
  if (METRICS.every((k) => v[k] === null) && seen.every((o) => o.numerator === null && o.denominator === null)) fail('INVALID', '至少要有一个已知数值。')
  if (v.submitted !== null && v.accepted !== null && v.accepted > v.submitted) fail('INVALID', '合格数不能大于提交数。')
  const from = i.window.from ? new Date(i.window.from) : null, to = i.window.to ? new Date(i.window.to) : null
  if (from && to && from >= to) fail('INVALID', '观察窗口的起止时间不正确。')
  const pieces = i.deliveries ?? []
  if (new Set(pieces.map((d) => `${d.project}\n${d.delivery_id}`)).size !== pieces.length) fail('INVALID', '同一件成品重复列出。')
  if (i.deliveries && pieces.length !== v.submitted) fail('INVALID', '列出成品时，数量必须等于提交数。')

  if (seen.some((o) => o.numerator !== null && o.denominator !== null && o.numerator > o.denominator)) fail('INVALID', '观察值的分子不能大于分母。')
  if (new Set(seen.map((o) => digestOf([o.metric, o.channel, o.exposure, o.source]))).size !== seen.length) fail('INVALID', '同一渠道和曝光条件的同一指标重复列出。')

  // A retry must match what was said, so the note about an ignored claim is not part of the digest.
  const { claim, revision: _, detail_export_allowed: exportable, ...rest } = i, said = { ...rest, values: v }
  const header = digestOf({ ...said, values: undefined, deliveries: undefined, observations: undefined }), digest = digestOf({ said, exportable })
  const answer = (status: string, supersedes: number | null) => ({
    status, source: i.source, batch: i.batch, revision, supersedes, limits: LIMITS,
    ...(claim === undefined ? {} : { claim: { stored: false, reason: '因果结论不保存。这里只记录观察到的数值。' } }),
  })
  await tx.lock(`batch:${ctx.org.id}:${i.source}:${i.batch}`)
  const batch = await tx.one('SELECT digest, detail_export_allowed FROM batches WHERE org_id=app_org() AND source=$1 AND batch_id=$2', [i.source, i.batch])
  const past = await tx.rows('SELECT DISTINCT revision, digest FROM observations WHERE org_id=app_org() AND source=$1 AND batch_id=$2 ORDER BY revision DESC', [i.source, i.batch])
  const same = past.find((p) => p['revision'] === revision), latest: number | null = past[0]?.['revision'] ?? null
  if (same) return same['digest'] === digest ? answer('already_recorded', past.find((p) => p['revision'] < revision)?.['revision'] ?? null) : fail('CONFLICT', '这个批次已有不同内容。更正请使用更高的修订号。')
  if (latest !== null && revision < latest) fail('CONFLICT', '已有更新的修订，不能补写旧修订。')
  if (batch && batch['digest'] !== header) fail('CONFLICT', '币种、口径、市场、样本、窗口或方法版本不同，请作为新批次登记。')

  if (!batch) {
    await tx.run(`INSERT INTO batches(org_id,source,batch_id,method_type,method_id,method_rev,currency,definition,market,cohort,window_from,window_to,window_days,detail_export_allowed,synthetic,digest,created_by,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [ctx.org.id, i.source, i.batch, m.type, m.id, m.revision, i.currency, i.definition, i.market, i.cohort, from, to, i.window.days, exportable ?? false, i.synthetic ?? false, header, ctx.user.id, ctx.now])
  } else if (exportable !== undefined && exportable !== batch['detail_export_allowed']) {
    await tx.run('UPDATE batches SET detail_export_allowed=$3 WHERE org_id=app_org() AND source=$1 AND batch_id=$2', [i.source, i.batch, exportable])
    if (!exportable) await rightsNarrowed(ctx, 'batch_detail_closed', `batch:${i.source}:${i.batch}`)
  }
  const unit: Record<Metric, string> = { submitted: 'count', accepted: 'count', total_minor: `minor:${i.currency}`, rework_min: 'minute' }
  for (const k of METRICS) await tx.run(`INSERT INTO observations(org_id,source,batch_id,metric,revision,value,unit,supersedes,digest,recorded_by,recorded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [ctx.org.id, i.source, i.batch, k, revision, v[k], unit[k], latest, digest, ctx.user.id, ctx.now])
  for (const d of pieces) await tx.run('INSERT INTO batch_deliveries(org_id,source,batch_id,revision,project,delivery_id,delivery_revision) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [ctx.org.id, i.source, i.batch, revision, d.project, d.delivery_id, d.revision])
  for (const o of seen) await tx.run('INSERT INTO channel_observations(org_id,source,batch_id,revision,metric,channel,exposure,origin,numerator,denominator,recorded_by,recorded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
    [ctx.org.id, i.source, i.batch, revision, o.metric, o.channel, o.exposure, o.source, o.numerator, o.denominator, ctx.user.id, ctx.now])
  if (latest !== null) await markQuoting(tx, i.source, i.batch)
  return answer(latest === null ? 'recorded' : 'corrected', latest)
}

/** Outcome assets hold a copy of the figures as they were. After a correction they, and whatever needs them, are listed for another look; nothing in them changes. */
async function markQuoting(tx: Tx, source: string, batch: string): Promise<void> {
  const quoting = await tx.rows(`SELECT asset_id AS id, revision FROM asset_versions WHERE org_id=app_org() AND kind='outcome' AND payload->>'source'=$1 AND payload->>'batch'=$2`, [source, batch])
  for (const q of quoting) {
    const root: Node = { type: 'asset', id: q['id'], revision: q['revision'] }
    for (const n of [root, ...await dependents(tx, [root])]) await tx.run(`INSERT INTO impact(org_id,node_type,node_id,revision,cause_ref,cause) VALUES (app_org(),$1,$2,$3,$4,'ledger_corrected')
      ON CONFLICT (org_id,node_type,node_id,revision,cause_ref,cause) DO UPDATE SET noted_at=now()`, [n.type, n.id, n.revision, nodeRef(root)])
  }
}

const digits = (currency: string): number => new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
/** Major-unit text from a rational number of minor units. Integer arithmetic throughout; half rounds up. */
export function perUnit(totalMinor: number, count: number, currency: string) {
  const n = BigInt(totalMinor), d = BigInt(count), minor = (2n * n + d) / (2n * d), scale = digits(currency)
  const text = minor.toString().padStart(scale + 1, '0')
  return { amount: scale ? `${text.slice(0, -scale)}.${text.slice(-scale)}` : text, currency, exact: n % d === 0n, numerator_minor: totalMinor, denominator: count }
}

export interface SummaryInput { source?: string; method?: string; currency?: string; market?: string; definition?: string; as_of?: string }
const MAX_BATCHES = 5000

/** One line per batch as it stood at `asOf`, limited to methods this caller may see. */
async function batchesAt(ctx: Ctx, i: SummaryInput, asOf: Date): Promise<Row[]> {
  return ctx.tx.rows(`WITH ${deliveryStates('$4')},
    latest AS (SELECT DISTINCT ON (source,batch_id,metric) * FROM observations WHERE org_id=app_org() AND recorded_at<=$4 ORDER BY source,batch_id,metric,revision DESC),
    vals AS (SELECT source, batch_id, max(revision) AS revision, max(value) FILTER (WHERE metric='submitted') AS submitted, max(value) FILTER (WHERE metric='accepted') AS accepted,
      max(value) FILTER (WHERE metric='total_minor') AS total_minor, max(value) FILTER (WHERE metric='rework_min') AS rework_min FROM latest GROUP BY source, batch_id)
    SELECT b.*, v.revision, v.submitted, v.accepted, v.total_minor, v.rework_min, p.listed, p.passed, p.unknown, p.costed, p.cost, p.foreign_cost FROM batches b JOIN vals v USING (source,batch_id)
    LEFT JOIN LATERAL (SELECT count(*) AS listed, count(*) FILTER (WHERE s.status='accepted') AS passed, count(*) FILTER (WHERE s.status IS NULL OR s.status='conflict') AS unknown,
        count(*) FILTER (WHERE s.currency=b.currency) AS costed, (sum(s.cost_minor) FILTER (WHERE s.currency=b.currency))::bigint AS cost, count(*) FILTER (WHERE s.currency<>b.currency) AS foreign_cost
      FROM batch_deliveries d LEFT JOIN state s ON s.project=d.project AND s.delivery_id=d.delivery_id AND s.revision=d.delivery_revision
      WHERE d.org_id=b.org_id AND d.source=b.source AND d.batch_id=b.batch_id AND d.revision=v.revision) p ON true
    WHERE b.org_id=app_org() AND ${keeperSees('b.method_type', 'b.method_id', 'b.method_rev')}
      AND ($5::text IS NULL OR b.source=$5) AND ($6::text IS NULL OR b.method_type||':'||b.method_id||'@'||b.method_rev=$6)
      AND ($7::text IS NULL OR b.currency=$7) AND ($8::text IS NULL OR b.market=$8) AND ($9::text IS NULL OR b.definition=$9)
    ORDER BY b.source, b.batch_id LIMIT ${MAX_BATCHES + 1}`,
    [...accessParams(ctx), asOf, i.source ?? null, i.method ?? null, i.currency ?? null, i.market ?? null, i.definition ?? null])
}

/**
 * Each listed piece once, however many of these batches or revisions list it. Its latest listed
 * revision decides. Takes rows of batchesAt, or any rows with source, batch_id and revision.
 */
export async function distinctPieces(tx: Tx, asOf: Date, batches: Row[]): Promise<{ submitted: number; accepted: number; unknown: number }> {
  return (await tx.one(`WITH ${deliveryStates('$1')},
    pieces AS (SELECT DISTINCT ON (d.project, d.delivery_id) d.* FROM unnest($2::text[],$3::text[],$4::int[]) AS b(source,batch_id,revision)
      JOIN batch_deliveries d ON d.org_id=app_org() AND d.source=b.source AND d.batch_id=b.batch_id AND d.revision=b.revision ORDER BY d.project, d.delivery_id, d.delivery_revision DESC)
    SELECT count(*) AS submitted, count(*) FILTER (WHERE s.status='accepted') AS accepted, count(*) FILTER (WHERE s.status IS NULL OR s.status='conflict') AS unknown
    FROM pieces p LEFT JOIN state s ON s.project=p.project AND s.delivery_id=p.delivery_id AND s.revision=p.delivery_revision`,
    [asOf, batches.map((b) => b['source']), batches.map((b) => b['batch_id']), batches.map((b) => b['revision'])])) as { submitted: number; accepted: number; unknown: number }
}

/** How many of the distinct listed pieces were accepted at the first attempt: their first revision is accepted now and was never sent back. */
async function firstPass(tx: Tx, asOf: Date, batches: Row[]) {
  const p = (await tx.one(`WITH ${deliveryStates('$1')},
    pieces AS (SELECT DISTINCT d.project, d.delivery_id FROM unnest($2::text[],$3::text[],$4::int[]) AS b(source,batch_id,revision) JOIN batch_deliveries d ON d.org_id=app_org() AND d.source=b.source AND d.batch_id=b.batch_id AND d.revision=b.revision)
    SELECT count(*) AS pieces, count(*) FILTER (WHERE s.status IS NULL OR s.status='conflict') AS unknown,
      count(*) FILTER (WHERE s.status='accepted' AND NOT EXISTS (SELECT 1 FROM ev WHERE ev.project=p.project AND ev.delivery_id=p.delivery_id AND ev.revision=1 AND ev.status='rejected')) AS accepted
    FROM pieces p LEFT JOIN state s ON s.project=p.project AND s.delivery_id=p.delivery_id AND s.revision=1`, [asOf, batches.map((b) => b['source']), batches.map((b) => b['batch_id']), batches.map((b) => b['revision'])]))!
  const rate = p['pieces'] && !p['unknown'] ? p['accepted'] / p['pieces'] : null
  return { numerator: p['accepted'] as number, denominator: p['pieces'] as number, unknown: p['unknown'] as number, rate, interval: shareInterval(rate, p['pieces']) }
}
const viewed = (tx: Tx, asOf: Date, batches: Row[]): Promise<Row[]> => tx.rows(`SELECT o.source, o.batch_id AS batch, o.metric, o.channel, o.exposure, o.origin, o.numerator, o.denominator,
    CASE WHEN o.denominator>0 THEN o.numerator::float8/o.denominator END AS rate
  FROM unnest($1::text[],$2::text[],$3::int[]) AS b(source,batch_id,revision) JOIN channel_observations o ON o.org_id=app_org() AND o.source=b.source AND o.batch_id=b.batch_id AND o.revision=b.revision
  WHERE o.recorded_at<=$4 ORDER BY o.source, o.batch_id, o.metric, o.channel, o.exposure, o.origin`, [batches.map((b) => b['source']), batches.map((b) => b['batch_id']), batches.map((b) => b['revision']), asOf])

const DIMENSIONS = ['currency', 'window', 'definition', 'market', 'cohort', 'synthetic'] as const
const WORDS: Record<string, string> = { currency: '币种', window: '窗口', definition: '口径', market: '市场', cohort: '样本条件', synthetic: '演示与真实数据' }

export async function outcomeSummary(ctx: Ctx, i: SummaryInput) {
  const asOf = i.as_of ? new Date(i.as_of) : ctx.now
  if (asOf > ctx.now) fail('INVALID', '不能查询未来时间。')
  const rows = await batchesAt(ctx, i, asOf)
  if (rows.length > MAX_BATCHES) fail('PRECONDITION', '批次过多，请按来源、方法或币种缩小范围。')
  const groups = new Map<string, { key: Record<string, unknown>; methods: Map<string, Row[]> }>()
  for (const b of rows) {
    const key = { currency: b['currency'], definition: b['definition'], market: b['market'], cohort: b['cohort'], synthetic: b['synthetic'],
      window: { days: b['window_days'], from: b['window_from']?.toISOString() ?? null, to: b['window_to']?.toISOString() ?? null } }
    const id = digestOf(key), g = groups.get(id) ?? { key, methods: new Map() }, ref = methodString(b['method_type'], b['method_id'], b['method_rev'])
    g.methods.set(ref, [...g.methods.get(ref) ?? [], b]); groups.set(id, g)
  }
  const list = [...groups.values()], differs = DIMENSIONS.filter((d) => new Set(list.map((g) => digestOf(g.key[d]))).size > 1)
  const out: Record<string, unknown>[] = []
  for (const g of list) {
    const methods = []
    for (const [ref, bs] of g.methods) methods.push({ method: ref, ...await total(ctx.tx, asOf, bs, String(g.key['currency'])) })
    out.push({ ...g.key, methods })
  }
  return {
    kind: 'observation', as_of: asOf.toISOString(), limits: LIMITS, groups: out,
    comparable: list.length < 2, differs_in: differs,
    ...(differs.length ? { comparison_note: `${differs.map((d) => WORDS[d]).join('、')}不同，不可比，未合并。` } : {}),
  }
}

/**
 * Adds batches that share every comparison dimension. One unknown makes the sum unknown, and is
 * counted. Spending adds up; a piece worked on in two batches is still one piece.
 */
async function total(tx: Tx, asOf: Date, batches: Row[], currency: string) {
  const eff = batches.map((b) => {
    const receipts = b['listed'] > 0
    return { submitted: b['submitted'], accepted: receipts ? (b['unknown'] > 0 ? null : b['passed']) : b['accepted'], total_minor: b['total_minor'], rework_min: b['rework_min'], receipts, reported: b['accepted'], b }
  })
  const sum = (k: Metric): number | null => eff.some((e) => e[k] === null) ? null : eff.reduce((a, e) => a + e[k], 0)
  const listed = batches.filter((b) => b['listed'] > 0), pieces = listed.length > 1 ? await distinctPieces(tx, asOf, listed) : null
  const repeated = pieces ? listed.reduce((a, b) => a + b['listed'], 0) - pieces.submitted : 0, unlisted = batches.length - listed.length
  /** The distinct pieces, plus what batches without a list reported. */
  const once = (k: 'submitted' | 'accepted'): number | null => {
    if (!pieces) return sum(k)
    const rest = eff.filter((e) => !e.receipts)
    return k === 'accepted' && pieces.unknown > 0 || rest.some((e) => e[k] === null) ? null : rest.reduce((a, e) => a + e[k], pieces[k])
  }
  const seen = await viewed(tx, asOf, batches), costs = listed.some((b) => b['costed'] || b['foreign_cost'])
  const known = eff.reduce((a, e) => a + (e.total_minor ?? 0), 0), accepted = once('accepted'), money = sum('total_minor'), submitted = once('submitted')
  return {
    submitted, accepted, repeated_pieces: repeated, total_minor: money, known_total_minor: known, rework_min: sum('rework_min'),
    cost_per_accepted: accepted && money !== null ? perUnit(money, accepted, currency) : null,
    ...(accepted && money !== null ? {} : { cost_unavailable_because: money === null ? 'total_cost_unknown' : accepted === 0 ? 'no_accepted_pieces' : 'accepted_unknown' }),
    acceptance: accepted !== null && submitted ? { numerator: accepted, denominator: submitted, rate: accepted / submitted } : null,
    acceptance_interval: accepted !== null && submitted ? shareInterval(accepted / submitted, submitted) : null,
    first_pass: listed.length ? await firstPass(tx, asOf, listed) : null,
    ...(seen.length ? { observations: seen } : {}),
    unknown_batches: eff.filter((e) => METRICS.some((k) => e[k] === null)).length,
    batches: eff.map((e) => ({ source: e.b['source'], batch: e.b['batch_id'], revision: e.b['revision'], submitted: e.submitted, accepted: e.accepted, total_minor: e.total_minor,
      accepted_from: e.receipts ? 'receipts' : 'reported', ...(e.receipts ? { reported_accepted: e.reported, deliveries_without_final_receipt: e.b['unknown'] } : {}),
      ...(e.b['costed'] || e.b['foreign_cost'] ? { receipt_cost: { known_minor: e.b['cost'] ?? 0, pieces: e.b['listed'], pieces_with_cost: e.b['costed'], pieces_in_other_currency: e.b['foreign_cost'] } } : {}) })),
    notes: ['总成本已含失败、返工和人工，返工分钟只供查看，不再相加。', ...(repeated ? [`有 ${repeated} 件成品在多个批次里重复出现，只计一次，成本照常相加。`] : []),
      ...(batches.length > 1 && unlisted ? [`有 ${unlisted} 个批次没有列出成品，无法核对是否重复。`] : []),
      ...(costs ? ['业务回执里的单件成本单独列出，没有计入总成本。'] : []), ...(seen.length ? ['观众数据按渠道和曝光条件分别列出，不合并，也不并入成本。观众不是独立作品，因此不给误差范围。'] : [])],
  }
}
