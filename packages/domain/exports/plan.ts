/**
 * Decides exactly what one export contains. The plan the owner previewed is stored with their
 * confirmation, and nothing outside it can be added later. It names included items only;
 * everything left out becomes a numbered row with a safe reason.
 */
import type { Tx, Row } from '#core/db.ts'
import { formatRef, sha256 } from '#core/util.ts'
import { authorHidden } from '#domain/access.ts'
import { HELD } from '#domain/capabilities/author.ts'
import type { Unjudged } from '#domain/capabilities/graph.ts'
import { deliveryStates } from '#domain/business/events.ts'
import { rubricFaults, UNLEAKED } from '#domain/capabilities/state.ts'
import { STANDARD } from '#domain/capabilities/standard.ts'
import { costPerAccepted } from '../../../tools/verify-export.mjs'
import { plainGoods } from '#domain/assets/table-checks.ts'
import { contentProblems, MAY_LEAVE, strings, type Problem } from './checks.ts'

export interface ExportScope { kinds?: string[]; exclude?: string[] }
export interface CapabilityEntry { org: string; id: string; revision: number; title: string; scope: string; status: string; required: string[]; evidence: string[]; optional: string[] }
/** How a capability is handed to an agent. It has no license of its own: it leaves only with everything it needs and loads. */
export interface DeliveryEntry { org: string; id: string; revision: number; capability: string; form: string; template: string; required_checks: string[]; context_refs: string[]; author_alias: string | null; digest: string }
export interface Evidence { org: string; synthetic: boolean; batches: Row[]; withheld: Row[]; pieces_in_several_batches?: number }
export interface Frozen {
  scope: string; versions: { ref: string; status: string; revalidate_at?: string }[]; capabilities: CapabilityEntry[]; deliveries?: DeliveryEntry[]    // missing in plans made before they were exported
  links: { src: string; dst: string; relation: string; requirement: string }[]
  feedback: string[]; reviews: string[]; checkpoints?: string[]   // missing in plans frozen before checks were recorded
  evidence: Evidence; evidence_status: 'complete' | 'partial' | 'unavailable'
  excluded: { type: string; reason: string }[]
  /** The change at which each table and long text was looked at, by version. Missing in plans made before there were any. */
  texts?: Record<string, number>
}
export interface Counts { versions: number; by_kind: Record<string, number>; /** Among the versions, and only where there are any. */ tables?: number; long_texts?: number; capabilities: number; deliveries: number; feedback: number; reviews: number; checkpoints: number; batches: number; withheld_batches: number; excluded: Record<string, number>; evidence_status: string }

const refOf = (r: Row) => formatRef(r['asset_id'], r['revision'])
const tally = (xs: string[]) => { const o: Record<string, number> = {}; for (const x of [...xs].sort()) o[x] = (o[x] ?? 0) + 1; return o }

/** Every version, or the named ones, a page at a time: all of them together can be larger than what this service has room for. */
export async function* loadVersions(tx: Tx, person: string, now: Date, refs: string[] | null = null): AsyncGenerator<Row[]> {
  await tx.run('SET LOCAL cursor_tuple_fraction=1')
  await tx.run(`DECLARE versions CURSOR FOR SELECT v.asset_id,v.revision,v.kind,v.title,CASE WHEN ${authorHidden('$1')} THEN 'hidden_until_reviewed' ELSE v.author_alias END AS author_alias,${authorHidden('$1')} AS author_hidden,v.scope,v.rights,v.export_allowed OR t.asset_id IS NOT NULL AS export_allowed,v.provenance,v.status,v.revalidate_at,v.payload,d.details,a.can_see,a.can_read,${MAY_LEAVE} AS can_export,a.reason,t.body,t.change,t.erased_at
   FROM asset_versions v JOIN asset_access($1,true,$2) a USING (asset_id,revision) LEFT JOIN asset_details d USING (org_id,asset_id,revision) LEFT JOIN asset_texts t USING (org_id,asset_id,revision)
   WHERE v.org_id=app_org() AND ($3::text[] IS NULL OR v.asset_id||'@'||v.revision=ANY($3)) ORDER BY v.asset_id COLLATE "C", v.revision`, [person, now, refs])
  for (let page: Row[]; (page = await tx.rows('FETCH 50 FROM versions')).length;) yield page
  await tx.run('CLOSE versions')
}

/** Feedback people agreed to export, reviews reduced to their verdict, without names, reasons or case content, and recorded human checks with the member's name here. */
export async function loadNotes(tx: Tx, org: string, refs: Set<string>, only?: Pick<Frozen, 'feedback' | 'reviews' | 'checkpoints'>, waiting: ReadonlySet<string> = new Set()): Promise<{ feedback: Row[]; reviews: Row[]; checkpoints: Row[]; excluded: Frozen['excluded'] }> {
  const excluded: Frozen['excluded'] = [], feedback: Row[] = [], reviews: Row[] = [], checkpoints: Row[] = []
  for (const f of await tx.rows(`SELECT f.*, u.ref_id||'@'||u.ref_rev AS ref FROM feedback f JOIN uses u USING (org_id,use_id)
      WHERE f.org_id=app_org() AND ($1::text[] IS NULL OR f.feedback_id=ANY($1)) ORDER BY f.feedback_id COLLATE "C"`, [only?.feedback ?? null])) {
    if (!f['export_allowed']) excluded.push({ type: 'feedback', reason: 'feedback_private' })
    else if (!refs.has(f['ref'])) excluded.push({ type: 'feedback', reason: 'reference_not_exported' })
    else feedback.push({ id: f['feedback_id'], row: { org, type: 'feedback', ref: f['ref'], note: f['note'], ...(f['counterexample'] ? { counterexample: f['counterexample'] } : {}) } })
  }
  const said = await tx.rows(`SELECT r.*, NOT (${UNLEAKED}) AS leaked FROM reviews r WHERE r.org_id=app_org() AND ($1::text[] IS NULL OR r.review_id=ANY($1)) ORDER BY r.review_id COLLATE "C"`, [only?.reviews ?? null]), fault = await rubricFaults(tx, said.filter((r) => r['verdict'] === 'pass'))
  for (const r of said) {
    const ref = formatRef(r['target_id'], r['target_rev']), of = `${r['target_type']}:${ref}`
    if (waiting.has(of)) continue                                                                   // not even counted: see planExport
    if (!refs.has(ref)) { excluded.push({ type: 'review', reason: 'reference_not_exported' }); continue }
    reviews.push({ id: r['review_id'], row: { org, type: 'review', ref, verdict: r['verdict'], reviewer_kind: r['reviewer_kind'], independent: r['independent'], blind: r['blind'], holdout: r['holdout'], hard_failure: r['hard_failure'], sample_digest: r['sample_digest'], ...(r['rubric_ref'] === STANDARD.ref ? { rubric: STANDARD.ref } : {}), ...(r['leaked'] ? { sample_leaked: true } : {}), ...(fault(r) ? { rubric_fault: fault(r) } : {}), reviewed_at: r['created_at'].toISOString() } })
  }
  // The use stays out, because its id leads back to a person; the alias only shows which checks belong together.
  for (const c of await tx.rows(`SELECT c.*, m.alias FROM workflow_checkpoints c JOIN memberships m ON m.org_id=c.org_id AND m.user_id=c.confirmed_by
      WHERE c.org_id=app_org() AND ($1::text[] IS NULL OR c.checkpoint_id=ANY($1)) ORDER BY c.confirmed_at, c.checkpoint_id COLLATE "C"`, [only ? only.checkpoints ?? [] : null])) {
    const ref = formatRef(c['asset_id'], c['revision'])
    if (!refs.has(ref)) { excluded.push({ type: 'checkpoint', reason: 'reference_not_exported' }); continue }
    checkpoints.push({ id: c['checkpoint_id'], row: { org, type: 'checkpoint', ref, use: `use-${sha256(c['use_id']).slice(0, 16)}`, step_id: c['step_id'], confirmed_by: c['alias'], confirmed_at: c['confirmed_at'].toISOString(), basis: c['basis'] } })
  }
  return { feedback, reviews, checkpoints, excluded }
}

const CLOSED = new Set(['license_revoked', 'license_expired', 'license_not_started', 'expired'])
/** All that somebody wrote of a version, the text of a table or long text included. */
const written = (v: Row): unknown[] => [v['title'], v['payload'], v['details'], v['body']]
/** Names a fixed version the exporting owner may not see. */
const mentionsHidden = (hidden: Set<string>, v: unknown): boolean => [...strings(v).join('\n').matchAll(/[a-z0-9][a-z0-9._-]{0,79}@[1-9]\d{0,8}/g)].some((m) => hidden.has(m[0]))
function versionExclusion(v: Row, scope: ExportScope, hidden: Set<string>): string | null {
  if (!v['can_see']) return 'restricted'
  if (v['status'] === 'draft') return 'draft'
  if (v['erased_at']) return 'erased'
  if (scope.exclude?.includes(refOf(v))) return 'left_out_by_owner'
  if (!v['export_allowed']) return 'export_not_allowed'
  if (v['provenance'] !== 'recorded') return 'provenance_unverified'
  if (!v['can_read'] || !v['can_export']) return CLOSED.has(v['reason']) ? v['reason'] : 'license_denies_export'
  return mentionsHidden(hidden, written(v)) ? 'mentions_restricted' : null
}

/** What nothing that leaves may name: versions the owner may not see, and figures whose detail stays here. */
async function keptBack(tx: Tx, person: string, now: Date) {
  const hidden = new Set((await tx.rows('SELECT asset_id, revision FROM asset_access($1,true,$2) WHERE can_see IS NOT TRUE', [person, now])).map(refOf))
  const { open: caps, dropped } = splitCapabilities(await tx.rows(`SELECT * FROM capability_versions WHERE org_id=app_org() ORDER BY capability_id COLLATE "C", revision`), person)
  const batches = await loadBatches(tx, now)
  for (const b of batches) b['closed'] = !b['detail_export_allowed'] || (b['method_type'] === 'asset' ? hidden.has(formatRef(b['method_id'], b['method_rev'])) : dropped.some((c) => c['scope'] === 'restricted' && c['capability_id'] === b['method_id'] && c['revision'] === b['method_rev']))
  // Names that belong only to batches whose detail may not leave. Anything mentioning one stays behind.
  const open = batches.filter((b) => !b['closed']), closed = batches.filter((b) => b['closed'])
  const secretNames = new Set(closed.flatMap((b) => [b['source'], b['batch_id']]).filter((n) => !open.some((b) => b['source'] === n || b['batch_id'] === n)))
  const isClosed = (p: Row) => closed.some((b) => b['source'] === p['source'] && b['batch_id'] === p['batch'])
  const mentionsClosed = (v: unknown) => strings(v).some((s) => [...secretNames].some((n) => s === n || (n.length >= 5 && s.includes(n))))
  return { hidden, caps, dropped, batches, isClosed, mentionsClosed }
}
/** Tables and long texts go on being changed while a package is made, and it takes them as they are then. Whether one that changed since the plan now names something that stays here. */
export async function textsNameKept(tx: Tx, person: string, now: Date, f: Frozen, versions: Row[]): Promise<boolean> {
  const changed = versions.filter((v) => v['body'] && f.texts?.[refOf(v)] !== v['change']); if (!changed.length) return false
  const { hidden, mentionsClosed } = await keptBack(tx, person, now); return changed.some((v) => mentionsHidden(hidden, written(v)) || mentionsClosed(written(v)))
}

/** `unjudged`: capability versions and forms, as nodeRef, that the owner still has to judge, and versions of their own that others have to. What others said of them stays behind, and that it does is said whether or not they said anything. With `shown`, the plan the owner approved, anything that became exportable since then is left out. */
export async function planExport(tx: Tx, org: string, person: string, now: Date, scope: ExportScope, unjudged: Unjudged, shown?: Frozen): Promise<{ frozen: Frozen; counts: Counts; problems: Problem[] }> {
  const { hidden, caps, dropped, batches, isClosed, mentionsClosed } = await keptBack(tx, person, now), waiting = new Set<string>(unjudged.keys()), texts: Record<string, number> = {}

  const excluded: Frozen['excluded'] = [], included = new Map<string, Row>(), permittedMetrics: Row[] = [], problems: Problem[] = [], approved = shown?.versions.map((x) => x.ref)
  const reasonFor = (v: Row): string | null => {
    const reason = versionExclusion(v, scope, hidden)
    if (!reason && ((v['kind'] === 'outcome' && isClosed(v['payload'])) || mentionsClosed(written(v)))) {
      if (v['kind'] === 'outcome') permittedMetrics.push(v['payload'])
      return 'evidence_restricted'
    }
    return reason ?? (isNew(approved, refOf(v)) ? NEW : null)
  }
  for await (const page of loadVersions(tx, person, now)) {
    for (const v of page) if (v['author_hidden']) waiting.add(`asset:${refOf(v)}`)
    const leaving = page.filter((v) => {
      if (scope.kinds && !scope.kinds.includes(v['kind'])) return false
      const reason = reasonFor(v)
      if (reason) excluded.push({ type: 'version', reason })
      return !reason
    })
    problems.push(...await contentProblems(tx, versionRows(leaving)))
    // Without what people wrote: only the figures of a business result are needed below.
    for (const { payload, details, title: _, body, ...v } of leaving) { included.set(refOf(v), v['kind'] === 'outcome' ? { ...v, payload } : body ? { ...v, form: details.document.form } : v); if (body) texts[refOf(v)] = v['change'] }
  }

  const sayable = caps.filter((c) => !mentionsHidden(hidden, [c['title'], c['scope']])), capRef = (c: Row | CapabilityEntry) => formatRef('id' in c ? c.id : c['capability_id'], c.revision)
  const could = await planCapabilities(tx, org, now, new Set(included.keys()), sayable), late = could.capabilities.map(capRef).filter((ref) => isNew(shown?.capabilities.map(capRef), ref))
  const { capabilities, links, excluded: capsOut } = late.length ? await planCapabilities(tx, org, now, new Set(included.keys()), sayable.filter((c) => !late.includes(capRef(c)))) : could
  excluded.push(...dropped.map((c) => ({ type: 'capability', reason: c['status'] === 'draft' ? 'draft' : 'restricted' })), ...late.map(() => ({ type: 'capability', reason: NEW })),
    ...caps.filter((c) => !sayable.includes(c)).map(() => ({ type: 'capability', reason: 'mentions_restricted' })), ...capsOut)
  const capRefs = new Set(capabilities.map((c) => formatRef(c.id, c.revision))), refs = new Set([...included.keys(), ...capRefs])
  const notes = await loadNotes(tx, org, refs, undefined, waiting), forms = await loadDeliveries(tx, org)
  const kept = (type: string, rows: Row[], reasonFor: (r: Row) => string | null): Row[] => rows.filter((r) => { const reason = reasonFor(r); if (reason) excluded.push({ type, reason }); return !reason })
  const feedback = kept('feedback', notes.feedback, (f) => mentionsClosed(f['row']) ? 'evidence_restricted' : mentionsHidden(hidden, [f['row'].note, f['row'].counterexample]) ? 'mentions_restricted' : isNew(shown?.feedback, f['id']) ? NEW : null)
  const reviews = kept('review', notes.reviews, (r) => isNew(shown?.reviews, r['id']) ? NEW : null)
  const checkpoints = kept('checkpoint', notes.checkpoints, (c) => mentionsClosed(c['row']) ? 'evidence_restricted' : mentionsHidden(hidden, c['row'].basis) ? 'mentions_restricted' : isNew(shown && (shown.checkpoints ?? []), c['id']) ? NEW : null)
  excluded.push(...notes.excluded, ...[...waiting].filter((n) => refs.has(n.slice(n.indexOf(':') + 1))).map((n) => ({ type: 'review', reason: unjudged.get(n) === HELD ? CHECKING : UNJUDGED })))
  // Said once and without a number: how many there are is for those who may see them.
  if (await tx.one(`SELECT 1 FROM questions WHERE org_id=app_org() AND status<>'withdrawn' LIMIT 1`)) excluded.push({ type: 'question', reason: 'question_private' })
  const deliveries = (kept('delivery', forms, (d) => !capRefs.has(d['capability']) || !d['context_refs'].every((r: string) => included.has(r)) ? 'reference_not_exported' : unjudged.has(`delivery:${formatRef(d['id'], d['revision'])}`) ? UNJUDGED : mentionsClosed([d['template'], d['required_checks']]) ? 'evidence_restricted'
    : mentionsHidden(hidden, [d['template'], d['required_checks']]) ? 'mentions_restricted' : isNew(shown && (shown.deliveries ?? []).map((x) => formatRef(x.id, x.revision)), formatRef(d['id'], d['revision'])) ? NEW : null)) as unknown as DeliveryEntry[]

  const evidence = planEvidence(org, batches, [...included.values()], capRefs, permittedMetrics, scope)
  // Batches of one method may list the same piece, so their figures cannot simply be added up.
  const out = batches.filter((b) => evidence.batches.some((e) => e['source'] === b['source'] && e['batch'] === b['batch_id']))
  const repeated = (await tx.one(`SELECT count(*)::int AS n FROM (SELECT 1 FROM unnest($1::text[],$2::text[],$3::int[]) AS b(source,batch_id,revision)
    JOIN batch_deliveries d ON d.org_id=app_org() AND d.source=b.source AND d.batch_id=b.batch_id AND d.revision=b.revision GROUP BY d.project, d.delivery_id HAVING count(DISTINCT (d.source,d.batch_id))>1) x`,
    [out.map((b) => b['source']), out.map((b) => b['batch_id']), out.map((b) => b['revision'])]))!['n'] as number
  if (repeated) evidence.pieces_in_several_batches = repeated
  const frozen: Frozen = {
    scope: [scope.kinds ? `kinds:${[...scope.kinds].sort().join(',')}` : 'all', ...(scope.exclude?.length ? ['with_owner_exclusions'] : [])].join(';'),
    versions: [...included].map(([ref, v]) => ({ ref, status: v['status'], ...(v['revalidate_at'] ? { revalidate_at: v['revalidate_at'].toISOString() } : {}) })), capabilities, deliveries, links,
    feedback: feedback.map((f) => f['id']), reviews: reviews.map((r) => r['id']), checkpoints: checkpoints.map((c) => c['id']), evidence,
    evidence_status: evidence.batches.length === 0 ? 'unavailable' : evidence.withheld.length ? 'partial' : 'complete',
    excluded: excluded.sort((a, b) => (`${a.reason} ${a.type}` < `${b.reason} ${b.type}` ? -1 : 1)), ...(Object.keys(texts).length ? { texts } : {}),
  }
  const of = (form: string) => [...included.values()].filter((v) => v['form'] === form).length, tables = of('table'), long = of('text')
  const counts: Counts = {
    versions: included.size, by_kind: tally([...included.values()].map((v) => v['kind'])), ...(tables ? { tables } : {}), ...(long ? { long_texts: long } : {}), capabilities: capabilities.length, deliveries: deliveries.length, feedback: feedback.length, reviews: reviews.length, checkpoints: checkpoints.length,
    batches: evidence.batches.length, withheld_batches: evidence.withheld.length, excluded: tally(excluded.map((e) => e.reason)), evidence_status: frozen.evidence_status,
  }
  problems.push(...await contentProblems(tx, contentRows(frozen, [...feedback, ...checkpoints].map((f) => f['row']))))
  return { frozen, counts, problems }
}

/** Everything a person wrote that is about to leave, with the reference to report if it must not. */
export const versionRows = (versions: Row[]) => versions.map((v) => ({ ref: refOf(v), content: [v['title'], v['author_alias'], v['rights'], v['payload'], v['details']], ...(v['body'] ? { text: plainGoods(v['body']) } : {}) }))
export const contentRows = (f: Pick<Frozen, 'capabilities' | 'deliveries' | 'evidence'>, feedback: Row[]) => [
  ...f.capabilities.map((c) => ({ ref: formatRef(c.id, c.revision), content: [c.title, c.scope] })),
  ...(f.deliveries ?? []).map((d) => ({ ref: formatRef(d.id, d.revision), content: [d.template, d.required_checks, d.author_alias] })),
  ...feedback.map((r) => ({ ref: r['ref'] as string, content: [r['note'], r['counterexample'], r['basis'], r['confirmed_by']] })),
  ...[...f.evidence.batches, ...f.evidence.withheld].map((b) => ({ ref: 'evidence', content: b })),
]

const NEW = 'added_after_preview', UNJUDGED = 'judge_first', CHECKING = 'being_checked'
const isNew = (shown: string[] | undefined, id: string): boolean => !!shown && !shown.includes(id)

const splitCapabilities = (caps: Row[], person: string) => {
  const out = (c: Row) => c['status'] === 'draft' || (c['scope'] === 'restricted' && c['author_id'] !== person)
  return { open: caps.filter((c) => !out(c)), dropped: caps.filter(out) }
}

/** Latest correction of every figure. Where finished pieces are listed, receipts decide how many were accepted, as in the business summary. */
const loadBatches = (tx: Tx, now: Date): Promise<Row[]> => tx.rows(`WITH ${deliveryStates('$1')},
  latest AS (SELECT DISTINCT ON (source,batch_id,metric) source,batch_id,metric,value,revision FROM observations WHERE org_id=app_org() ORDER BY source,batch_id,metric,revision DESC),
  vals AS (SELECT source,batch_id,max(revision) AS revision,jsonb_object_agg(metric,value) AS metrics FROM latest GROUP BY source,batch_id)
  SELECT b.*, v.revision, v.metrics, p.listed, p.passed, p.unsettled,
    (SELECT jsonb_agg(jsonb_build_object('metric',o.metric,'channel',o.channel,'exposure',o.exposure,'origin',o.origin,'numerator',o.numerator,'denominator',o.denominator) ORDER BY o.metric,o.channel,o.exposure,o.origin)
      FROM channel_observations o WHERE o.org_id=b.org_id AND o.source=b.source AND o.batch_id=b.batch_id AND o.revision=v.revision) AS observations
  FROM batches b LEFT JOIN vals v USING (source,batch_id)
  LEFT JOIN LATERAL (SELECT count(*) AS listed, count(*) FILTER (WHERE s.status='accepted') AS passed, count(*) FILTER (WHERE s.status IS NULL OR s.status='conflict') AS unsettled
    FROM batch_deliveries d LEFT JOIN state s ON s.project=d.project AND s.delivery_id=d.delivery_id AND s.revision=d.delivery_revision
    WHERE d.org_id=b.org_id AND d.source=b.source AND d.batch_id=b.batch_id AND d.revision=v.revision) p ON true
  WHERE b.org_id=app_org() ORDER BY b.source COLLATE "C", b.batch_id COLLATE "C"`, [now])

const loadDeliveries = (tx: Tx, org: string): Promise<Row[]> => tx.rows(`SELECT $1::text AS org, d.delivery_variant_id AS id, d.revision, d.capability_id||'@'||d.capability_revision AS capability, d.form, d.template, d.required_checks, d.context_refs, m.alias AS author_alias, d.digest
  FROM delivery_versions d LEFT JOIN memberships m ON m.org_id=d.org_id AND m.user_id=d.created_by WHERE d.org_id=app_org() ORDER BY d.delivery_variant_id COLLATE "C", d.revision`, [org])

/** A capability is listed only if every version it links to is in the package. */
async function planCapabilities(tx: Tx, org: string, now: Date, assets: Set<string>, caps: Row[]): Promise<Pick<Frozen, 'capabilities' | 'links' | 'excluded'>> {
  const links = await tx.rows(`SELECT *, valid_until<=$1 AS lapsed FROM links WHERE org_id=app_org() ORDER BY position, dst_id COLLATE "C", dst_rev, relation COLLATE "C", scope COLLATE "C"`, [now])
  const ends = (l: Row) => [`${l['src_type']}:${formatRef(l['src_id'], l['src_rev'])}`, `${l['dst_type']}:${formatRef(l['dst_id'], l['dst_rev'])}`] as const
  const nodes = new Set([...assets].map((r) => `asset:${r}`)), key = (c: Row) => `capability:${formatRef(c['capability_id'], c['revision'])}`
  let kept = caps
  for (let before = -1; before !== kept.length;) {      // dropping one capability may drop those that build on it
    before = kept.length
    const present = new Set([...nodes, ...kept.map(key)])
    kept = kept.filter((c) => links.every((l) => { const [src, dst] = ends(l); return src !== key(c) || (present.has(dst) && !l['lapsed']) }))
  }
  for (const c of kept) nodes.add(key(c))
  const refsOf = (c: Row, requirement: string) => [...new Set(links.filter((l) => ends(l)[0] === key(c) && l['requirement'] === requirement && l['dst_type'] === 'asset').map((l) => formatRef(l['dst_id'], l['dst_rev'])))]
  return {
    capabilities: kept.map((c) => ({ org, id: c['capability_id'], revision: c['revision'], title: c['title'], scope: c['scope'], status: c['status'], required: refsOf(c, 'required'), evidence: refsOf(c, 'evidence'), optional: refsOf(c, 'optional') })),
    links: links.filter((l) => !l['lapsed'] && ends(l).every((n) => nodes.has(n))).map((l) => ({ src: ends(l)[0], dst: ends(l)[1], relation: l['relation'], requirement: l['requirement'] })),
    excluded: caps.filter((c) => !kept.includes(c)).map(() => ({ type: 'capability', reason: 'reference_not_exported' })),
  }
}

/** Batches that can be recomputed, and explicit markers for those that cannot. Unknown stays unknown: no zeros. */
function planEvidence(org: string, batches: Row[], versions: Row[], capRefs: Set<string>, permittedMetrics: Row[], scope: ExportScope): Evidence {
  const out: Row[] = [], withheld: Row[] = [], assets = new Map(versions.map((v) => [refOf(v), v]))
  const outcomes = versions.filter((v) => v['kind'] === 'outcome'), cited = (b: Row, list: Row[]) => list.find((p) => p['source'] === b['source'] && p['batch'] === b['batch_id'])
  const inScope: Row[] = []
  for (const b of batches) {
    const method = formatRef(b['method_id'], b['method_rev']), m: Record<string, number | null> = b['metrics'] ?? {}
    const present = b['method_type'] === 'asset' ? assets.has(method) : b['method_type'] === 'capability' && capRefs.has(method)
    const wanted = !scope.kinds || present || cited(b, outcomes.map((o) => o['payload'])) || cited(b, permittedMetrics)
    if (!wanted) continue
    inScope.push(b)
    const receipts = b['listed'] > 0
    const figures = { total_minor: m['total_minor'] ?? null, submitted: m['submitted'] ?? null, accepted: receipts ? (b['unsettled'] > 0 ? null : b['passed'] as number) : m['accepted'] ?? null, rework_min: m['rework_min'] ?? null }
    if (b['closed']) {
      // The metric itself may be public to the package while its inputs are not. Rounded, so the fraction does not reveal the counts.
      const metric = cited(b, permittedMetrics)?.['metric'] as string | undefined
      const value = metric?.endsWith('_per_accepted') && figures.total_minor !== null && figures.accepted ? roundedCost(figures.total_minor, figures.accepted) : null
      withheld.push({ org, recomputable: false, reason: 'detail_restricted', ...(value !== null ? { metric: { name: 'cost_per_accepted', currency: b['currency'], minor_per_accepted: value, rounded: true } } : {}) })
      continue
    }
    const named = { org, source: b['source'], batch: b['batch_id'], recomputable: false }
    const missing = Object.entries(figures).filter(([, v]) => v === null).map(([k]) => k)
    if (!present) withheld.push({ ...named, reason: 'method_not_exported' })
    else if (missing.length) withheld.push({ ...named, reason: 'value_unknown', missing })
    else if (Object.values(figures).some((v) => v! < 0) || figures.accepted! > figures.submitted!) withheld.push({ ...named, reason: 'inconsistent' })
    else out.push({ org, source: b['source'], batch: b['batch_id'], method, method_type: b['method_type'], currency: b['currency'], definition: b['definition'], market: b['market'], cohort: b['cohort'], window_days: b['window_days'],
      ...(b['window_from'] ? { window_from: b['window_from'].toISOString() } : {}), ...(b['window_to'] ? { window_to: b['window_to'].toISOString() } : {}),
      [b['currency'] === 'CNY' ? 'total_fen' : 'total_minor']: figures.total_minor, submitted: figures.submitted, accepted: figures.accepted, accepted_from: receipts ? 'receipts' : 'reported', rework_min: figures.rework_min, ...(b['observations'] ? { observations: b['observations'] } : {}), revision: b['revision'], synthetic: b['synthetic'] })
  }
  for (const o of outcomes) if (!cited({ source: o['payload'].source, batch_id: o['payload'].batch }, batches.map((b) => ({ source: b['source'], batch: b['batch_id'] })))) withheld.push({ org, ref: refOf(o), recomputable: false, reason: 'not_recorded' })
  return { org, synthetic: inScope.length > 0 && inScope.every((b) => b['synthetic']), batches: out, withheld: withheld.map((w, i) => ({ id: `withheld-${String(i + 1).padStart(2, '0')}`, ...w })) }
}
function roundedCost(total: number, accepted: number): number {
  const [n, d = '1'] = costPerAccepted(total, accepted)!.split('/') as [string, string?]
  return Number((BigInt(n) * 2n + BigInt(d)) / (BigInt(d) * 2n))
}
