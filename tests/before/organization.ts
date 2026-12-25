/**
 * An organization filled at random, with everything that can decide about a capability: parts of parts, rights that ended, disputed and voided
 * reviews, suspended recommendations, several environments. Synthetic, and the same for the same seed. Written past the service, so it also holds
 * combinations that the service would not let anybody make.
 */
import type { World } from '../harness.ts'

/** A small generator with a fixed start, so that a failure can be repeated. */
export function chance(seed: number) {
  let a = seed >>> 0
  const next = (): number => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const int = (n: number): number => Math.floor(next() * n), yes = (p: number): boolean => next() < p, one = <T>(xs: readonly T[]): T => xs[int(xs.length)]!
  /** The first most of the time, otherwise one of the others. */
  const mostly = <T>(p: number, usual: T, others: readonly T[]): T => (yes(p) ? usual : one(others))
  return { next, int, yes, one, mostly, some: <T>(xs: readonly T[], p: number): T[] => xs.filter(() => yes(p)) }
}

const PEOPLE = ['user_lin', 'user_zhou', 'user_mei', 'user_ana', 'user_kim'] as const, REVIEWERS = ['user_ria', 'user_ben', 'user_kim', 'user_ana', 'user_zhou'] as const      // the first two wrote nothing
export const TASKS = ['subtitle_check', 'cut_check', 'Voice_Check'] as const, ENVS = ['env-a', 'env-b', 'env-c'] as const
type Rows = Record<string, unknown>[]
/** `at` in days from the world's clock. */
export async function fill(w: World, seed: number, size: number) {
  const r = chance(seed), day = (n: number): string => new Date(w.clock.getTime() + n * 86_400_000).toISOString(), org_id = 'studio', p = `s${seed}`
  const past = (): string => day(-1 - r.next() * 40), soon = (bad: number): string | null => (r.yes(bad) ? day(-0.5) : r.yes(0.3) ? day(30) : null)
  const t: Record<string, Rows> = Object.fromEntries(['environments', 'licenses', 'assets', 'asset_versions', 'asset_details', 'grants', 'capabilities', 'capability_versions', 'delivery_versions', 'links', 'defaults', 'adaptation_state', 'reviews', 'adjudications', 'leaked_samples', 'issues', 'submissions', 'eval_plans', 'eval_runs'].map((k) => [k, []]))
  const put = (table: string, row: Record<string, unknown>) => { t[table]!.push({ org_id, ...row }) }
  if (!(await w.sql(`SELECT 1 FROM environments WHERE env_id='env-a'`)).length) for (const env_id of ENVS) put('environments', { env_id, provider: 'p', model: 'm', model_revision: env_id === 'env-c' ? null : 'r1', client: 'codex', client_version: '1', tools_digest: 't', config_digest: 'c', confidence: 'reported', fingerprint: env_id, reported_by: 'user_mei' })
  const license = (id: string, more: object) => { put('licenses', { license_id: `${p}-${id}`, label: id, purposes: ['internal_production', 'internal_review'], can_read: true, can_download: true, can_export: false, can_modify: false, valid_from: day(-60), valid_until: null, status: 'active', created_by: 'user_mei', ...more }); return `${p}-${id}` }
  const good = license('good', {}), ended = [license('revoked', { status: 'revoked' }), license('expired', { valid_until: day(-1) }), license('early', { valid_from: day(3) }), license('closed', { can_read: false }), license('narrow', { purposes: ['internal_production'] })]
  const link = (src: [string, string, number], dst: [string, string, number], relation: string, requirement: string) => { if (src.join() !== dst.join() && !t['links']!.some((l) => [l['src_type'], l['src_id'], l['src_rev'], l['dst_type'], l['dst_id'], l['dst_rev'], l['relation']].join() === [...src, ...dst, relation].join()))
    put('links', { link_id: `${p}-l${t['links']!.length}`, src_type: src[0], src_id: src[1], src_rev: src[2], dst_type: dst[0], dst_id: dst[1], dst_rev: dst[2], relation, requirement, scope: '', basis: 'random', position: r.int(3), valid_until: soon(0.05), created_by: 'user_mei', created_at: r.yes(0.1) ? day(-r.next()) : day(-20 - r.next() * 20) }) }
  const conditions = () => ({ task_kinds: r.mostly(0.75, [TASKS[0]], [[TASKS[1]], [TASKS[0], TASKS[1]], [TASKS[2]], []]), languages: r.mostly(0.7, ['zh'], [['ZH', 'en'], ['*'], []]), markets: r.mostly(0.7, ['demo'], [['demo', 'sg'], []]) })

  // Parts: what methods are made of, the judgments they are reviewed by, and the failures and successes known of them.
  const kinds = ['skill', 'skill', 'skill', 'knowledge', 'judgment', 'judgment', 'resource', 'failure', 'success'], versions: [string, number, string, string][] = [], sound: typeof versions = []
  const standard = `${p}-standard`
  put('assets', { asset_id: standard, kind: 'judgment', maintainer_id: 'user_mei' })
  put('asset_versions', { asset_id: standard, revision: 1, kind: 'judgment', title: '通用标准', author_id: 'user_mei', author_alias: 'mei', scope: 'org', rights: 'r', license_id: good, export_allowed: true, digest: standard, applicability: {}, payload: {}, status: 'verified', verified_at: past(), provenance: 'recorded', base_revision: 0 })
  for (let n = 0; n < Math.max(9, size); n++) {
    const kind = kinds[n % kinds.length]!, asset_id = `${p}-${kind}${n}`, author = r.one(PEOPLE)
    put('assets', { asset_id, kind, maintainer_id: r.one(['user_mei', 'user_ana']) })
    for (let revision = 1, last = 1 + r.int(3); revision <= last; revision++) {
      const status = r.mostly(0.86, 'verified', ['candidate', 'candidate', 'suspended', 'retired']), before = versions.length, scope = r.mostly(0.88, 'org', ['restricted', 'restricted', 'callable']), license_id = r.mostly(0.95, good, ended), revalidate_at = soon(0.03)
      put('asset_versions', { asset_id, revision, kind, title: `${kind} ${n}`, author_id: author, author_alias: author.slice(5), scope, rights: 'r', license_id, export_allowed: true, digest: `${asset_id}${revision}`, applicability: conditions(),
        payload: { statement: 'x', steps: 'y', ...(kind === 'knowledge' && r.yes(0.1) ? { valid_from: '2027-01-01' } : {}), ...(kind === 'resource' && r.yes(0.1) ? { expires_at: '2026-12-01T00:00:00Z' } : {}) }, status, verified_at: status === 'verified' || r.yes(0.5) && status !== 'candidate' ? past() : null, revalidate_at, provenance: r.mostly(0.97, 'recorded', ['unverified']), base_revision: revision - 1 })
      if (['failure', 'resource'].includes(kind)) put('asset_details', { asset_id, revision, details: kind === 'failure' ? { severity: r.one(['critical', 'normal', null]) } : r.yes(0.2) ? { rights_ref: r.one([good, ...ended]) } : {} })
      versions.push([asset_id, revision, kind, status])
      if (status === 'verified' && scope === 'org' && license_id === good && (!revalidate_at || revalidate_at > day(0))) sound.push(versions[before]!)
      // Parts of parts, only on earlier ones, and rarely in a circle.
      if (!['failure', 'success'].includes(kind) && r.yes(0.25)) { const [i, v] = r.one(versions); link(['asset', asset_id, revision], ['asset', i, v], 'depends_on', 'required'); if (r.yes(0.05)) link(['asset', i, v], ['asset', asset_id, revision], 'depends_on', 'required') }
    }
  }
  const of = (...k: string[]) => versions.filter((v) => k.includes(v[2]))
  for (const [asset_id, revision] of versions) if (r.yes(0.25)) put('grants', { grant_id: `${p}-g${t['grants']!.length}`, asset_id, revision: r.yes(0.3) ? null : revision, user_id: r.one(['user_kim', 'user_kim', 'user_zhou', 'user_ana']), actions: r.one([['read'], ['review'], ['read', 'review']]), purpose: 'x', valid_until: soon(0.1), status: r.mostly(0.9, 'active', ['revoked']), created_by: 'user_mei' })

  // Whole methods, some of them made of others, with their forms of delivery.
  const caps: [string, number, string][] = [], forms: [string, number, string, number][] = []
  for (let n = 0; n < size; n++) {
    const capability_id = `${p}-c${String(n).padStart(3, '0')}`, author = r.one(PEOPLE), title = r.one(['字幕检查', '配音检查', 'Cut check']), mine = conditions()
    put('capabilities', { capability_id, maintainer_id: 'user_ana' })
    for (let revision = 1, last = 1 + r.int(4); revision <= last; revision++) {
      const status = r.mostly(0.65, 'verified', ['candidate', 'candidate', 'candidate', 'suspended', 'retired', 'draft']), self: [string, string, number] = ['capability', capability_id, revision]
      put('capability_versions', { capability_id, revision, title, scope: r.one(['单轨', '双轨']), author_id: r.yes(0.8) ? author : r.one(PEOPLE), applicability: r.yes(0.9) ? mine : conditions(), status, verified_at: status === 'verified' && r.yes(0.9) ? r.one([past(), day(-5)]) : null, revalidate_at: soon(0.04), created_at: past() })
      for (const [i, v] of Array.from({ length: 1 + r.int(3) }, () => r.one(r.yes(0.92) ? sound.filter((v) => !['failure', 'success'].includes(v[2])) : of('skill', 'knowledge', 'resource', 'judgment')))) link(self, ['asset', i, v], 'depends_on', 'required')
      if (caps.length && r.yes(0.15)) { const [i, v] = r.one(caps); if (i !== capability_id) link(self, ['capability', i, v], 'depends_on', 'required') }
      if (r.yes(0.2)) { const [i, v] = r.one(of('failure')); link(self, ['asset', i, v], 'contradicted_by', 'evidence') }
      if (r.yes(0.3)) { const [i, v] = r.one(of('success')); link(self, ['asset', i, v], 'validated_by', 'evidence') }
      if (r.yes(0.35)) {
        const delivery_variant_id = `${p}-d${forms.length}`
        put('delivery_versions', { delivery_variant_id, revision: 1, capability_id, capability_revision: revision, form: 'full', template: 't', required_checks: [], est_tokens: 5, digest: delivery_variant_id, created_by: r.one(PEOPLE), created_at: past(), context_refs: r.some(versions, 0.04).slice(0, 2).map(([i, v]) => `${i}@${v}`) })
        forms.push([delivery_variant_id, 1, capability_id, revision])
        if (r.yes(0.2)) { const [i, v] = r.one(of('skill')); link(['delivery', delivery_variant_id, 1], ['asset', i, v], 'depends_on', 'required') }
      }
      caps.push([capability_id, revision, status])
    }
  }

  // What people said of them: usually two who agree, sometimes a veto, a disagreement, a leaked sample or a standard that does not hold.
  const say = (type: string, id: string, rev: number, env_id: string | null, more: Record<string, unknown> = {}): string => {
    const review_id = `${p}-r${t['reviews']!.length}`, verdict = r.mostly(0.97, 'pass', ['fail', 'not_run']), must_pass = r.yes(0.15), [rubric, v] = r.yes(0.96) ? [standard, 1] : r.one(versions)
    put('reviews', { review_id, target_type: type, target_id: id, target_rev: rev, env_id, sample_digest: `${p}-sample${r.mostly(0.9, r.int(3), [9])}`, rubric_ref: `${rubric}@${v}`, reviewer_id: r.one(REVIEWERS), reviewer_kind: r.mostly(0.96, 'human', ['model', 'program']), independent: r.yes(0.95), verdict, hard_failure: verdict === 'fail' && r.yes(0.2), qualified: r.yes(0.8), blind: true, holdout: r.yes(0.9),
      cases: [{ id: 'c1', result: verdict, ...(must_pass ? { must_pass } : {}) }, ...of('failure').filter(() => r.yes(0.6)).map(([i, n]) => ({ id: `${i}@${n}`, result: verdict }))], reasons: '逐条核对。', created_at: r.yes(0.85) ? day(-10 * r.next()) : past(), ...more })
    return review_id
  }
  const discuss = (type: string, id: string, rev: number, envs: (string | null)[], often: number) => {
    for (const env_id of envs) if (r.yes(often)) {
      const sample_digest = `${p}-sample${r.int(3)}`, two = [say(type, id, rev, env_id, { sample_digest }), ...(r.yes(0.8) ? [say(type, id, rev, env_id, { sample_digest })] : [])]
      if (r.yes(0.1)) { const no = say(type, id, rev, env_id, { sample_digest, verdict: 'fail', hard_failure: false, reviewer_kind: 'human', independent: true }); if (r.yes(0.5)) put('adjudications', { adjudication_id: `${p}-a${t['adjudications']!.length}`, target_type: type, target_id: id, target_rev: rev, sample_digest, adjudicator_id: r.one(REVIEWERS), verdict: r.one(['pass', 'fail']), reasons: '看过双方。', settles: [...two, no], created_at: day(-0.2) }) }
    }
  }
  for (const [id, rev] of caps) discuss('capability', id, rev, ['env-a', 'env-a', 'env-b', null], 0.6)
  for (const [id, rev] of forms) discuss('delivery', id, rev, ['env-a', 'env-b'], 0.8)
  for (const [id, rev] of versions) discuss('asset', id, rev, ['env-a', null], 0.12)
  // A ruling in one environment on an opinion that names none: it is known in the others too, where nobody may have objected to anything.
  const q = chance(seed + 7919)
  for (const [id, rev] of caps) if (q.yes(0.2)) {
    const sample_digest = `${p}-ruled`, settles = ([['pass', null, 'user_ria'], ['fail', q.one(['env-a', 'env-b']), 'user_ben']] as const).map(([verdict, env_id, reviewer_id]) => {
      const review_id = `${p}-r${t['reviews']!.length}`
      put('reviews', { review_id, target_type: 'capability', target_id: id, target_rev: rev, env_id, sample_digest, rubric_ref: `${standard}@1`, reviewer_id, reviewer_kind: 'human', independent: true, verdict, hard_failure: false, qualified: true, blind: true, holdout: true, cases: [], reasons: '逐条核对。', created_at: day(-2) })
      return review_id
    })
    put('adjudications', { adjudication_id: `${p}-a${t['adjudications']!.length}`, target_type: 'capability', target_id: id, target_rev: rev, sample_digest, adjudicator_id: 'user_kim', verdict: q.mostly(0.7, 'fail', ['pass']), reasons: '看过双方。', settles, created_at: day(-1) })
  }
  // Parts that nobody reviewed by themselves, approved with a capability whose only review was of a sample that leaked since: of the method, of a form of it, with another review that holds, and approved at another time.
  for (const [n, kind] of (['method', 'form', 'holds', 'apart'] as const).entries()) {
    const part = `${p}-together${n}`, whole = `${p}-w${n}`, form = `${p}-dw${n}`, at = day(-8), mine = { task_kinds: [TASKS[0]], languages: ['zh'], markets: ['demo'] }
    put('assets', { asset_id: part, kind: 'skill', maintainer_id: 'user_mei' }); put('capabilities', { capability_id: whole, maintainer_id: 'user_ana' })
    put('asset_versions', { asset_id: part, revision: 1, kind: 'skill', title: 'skill', author_id: 'user_lin', author_alias: 'lin', scope: 'org', rights: 'r', license_id: good, export_allowed: true, digest: part, applicability: mine, payload: { statement: 'x', steps: 'y' }, status: 'verified', verified_at: kind === 'apart' ? day(-9) : at, provenance: 'recorded', base_revision: 0 })
    put('capability_versions', { capability_id: whole, revision: 1, title: '字幕检查', scope: '单轨', author_id: 'user_lin', applicability: mine, status: 'verified', verified_at: at, created_at: day(-12) })
    put('links', { link_id: `${p}-lw${n}`, src_type: 'capability', src_id: whole, src_rev: 1, dst_type: 'asset', dst_id: part, dst_rev: 1, relation: 'depends_on', requirement: 'required', scope: '', basis: 'random', position: 0, created_by: 'user_mei', created_at: day(-12) })
    put('delivery_versions', { delivery_variant_id: form, revision: 1, capability_id: whole, capability_revision: 1, form: 'full', template: 't', required_checks: [], est_tokens: 5, digest: form, created_by: 'user_lin', created_at: day(-12), context_refs: [] })
    for (const sample of kind === 'holds' ? ['gone', 'kept'] : ['gone']) put('reviews', { review_id: `${p}-rw${n}${sample}`, target_type: kind === 'form' ? 'delivery' : 'capability', target_id: kind === 'form' ? form : whole, target_rev: 1, env_id: 'env-a', sample_digest: `${p}-${sample}`, rubric_ref: `${standard}@1`, reviewer_id: 'user_ria', reviewer_kind: 'human', independent: true, verdict: 'pass', hard_failure: false, qualified: true, blind: true, holdout: true, cases: [], reasons: '逐条核对。', created_at: day(-9) })
    versions.push([part, 1, 'skill', 'verified']); caps.push([whole, 1, 'verified']); forms.push([form, 1, whole, 1])
  }
  put('leaked_samples', { sample_digest: `${p}-gone`, reason: '答案泄露', marked_by: 'user_mei', created_at: day(-3) })
  // A lone objection to something not yet approved: whoever still has to judge it must not learn of it.
  for (const [type, id, rev, status] of [...caps.map((c) => ['capability', ...c] as const), ...versions.map((v) => ['asset', v[0], v[1], v[3]] as const)]) if (status === 'candidate' && r.yes(0.6)) say(type, id, rev, r.one(['env-a', null]), { verdict: 'fail', hard_failure: r.yes(0.7), reviewer_id: r.one(['user_ria', 'user_ben']), reviewer_kind: 'human', independent: true })
  if (r.yes(0.7)) put('leaked_samples', { sample_digest: `${p}-sample9`, reason: '答案泄露', marked_by: 'user_mei', created_at: day(-3) })

  // Which of them are recommended where, and what was found out there since.
  for (const [n, id] of [...new Set(caps.map((c) => c[0]))].entries()) if (n % 3) for (const env_id of r.some(ENVS, 0.6)) for (const task_scope of r.mostly(0.8, [TASKS[0]], [[TASKS[0], TASKS[1]], [TASKS[1]]])) {
    const own = caps.filter((c) => c[0] === id), pick = r.yes(0.7) ? own.filter((c) => c[2] === 'verified').at(-1) ?? own.at(-1)! : r.one(own), form = r.yes(0.5) ? forms.find((f) => f[2] === id && f[3] === pick[1]) : undefined
    put('defaults', { capability_id: id, task_scope, env_id, capability_revision: pick[1], delivery_variant_id: form?.[0] ?? null, delivery_revision: form ? 1 : null, generation: 1, status: r.mostly(0.85, 'active', ['suspended']), revalidate_at: soon(0.05), updated_by: 'user_mei', updated_at: past() })
  }
  for (const [id, rev] of caps) for (const env_id of r.some(ENVS, 0.2)) for (const task_scope of r.some(['*', '*', ...TASKS], 0.4).filter((x, at, xs) => xs.indexOf(x) === at)) put('adaptation_state', { capability_id: id, capability_revision: rev, env_id, task_scope, state: r.one(['untested', 'verified', 'verified', 'quarantined', 'retest', 'retired']), updated_at: past() })
  for (const [type, id, rev, p2] of [...caps.map((c) => ['capability', c[0], c[1], 0.1] as const), ...versions.map((v) => ['asset', v[0], v[1], 0.03] as const)]) if (r.yes(p2)) put('issues', { issue_id: `${p}-i${t['issues']!.length}`, target_type: type, target_id: id, target_rev: rev, env_id: r.one(['*', 'env-a', 'env-b']), issue_type: r.mostly(0.8, 'wrong_result', ['conflict']), trait: 't', severity: r.mostly(0.7, 'critical', ['normal']), status: r.mostly(0.8, 'open', ['closed']), confirmed_at: r.yes(0.6) ? past() : null })
  for (const [asset_id, revision, kind] of versions) if (revision > 1 && r.yes(0.4)) put('submissions', { submission_id: `${p}-u${t['submissions']!.length}`, submitter_id: r.one(PEOPLE), purpose: 'change', asset_id, kind, base_revision: revision - 1, audience: 'org', license_id: good, digest: 'd', confirmation_id: `${p}-k${t['submissions']!.length}`, regression_refs: r.some(of('failure'), 0.4).map(([i, v]) => `${i}@${v}`), status: 'accepted', version: 2, result_revision: revision })
  for (const [n, [id, rev]] of caps.entries()) if (r.yes(forms.some((f) => f[2] === id && f[3] === rev) ? 0.25 : 0.05)) {
    const form = forms.find((f) => f[2] === id && f[3] === rev), arm = r.one(['M2', 'M1'])
    put('eval_plans', { plan_id: `${p}-p${n}`, experiment: 'M', capability_id: id, doc: { capability_ref: `${id}@${rev}`, ...(form ? { deliveries: { M1: `${form[0]}@1` } } : {}) }, digest: 'd', arms: ['M1', 'M2'], sample_digest: 's', rubric_ref: 'judgment@1', max_calls: 5, max_cost_minor: 5, currency: 'CNY', max_minutes: 5, deadline: day(5), created_by: 'user_mei', env_ids: ['env-a'], tasks: ['t'], repeats: 1 })
    put('eval_runs', { plan_id: `${p}-p${n}`, env_id: r.one(['env-a', 'env-b']), task: 't', arm, repeat: 1, attempt: 1, run_id: `${p}-run${n}`, state: 'recorded', hard_failure: r.yes(0.8), contaminated: r.yes(0.2) ? 'x' : null })
  }

  for (const [table, rows] of Object.entries(t)) if (rows.length) {
    const columns = [...new Set(rows.flatMap((x) => Object.keys(x)))].map((c) => `"${c}"`).join(',')
    await w.sql(`INSERT INTO ${table}(${columns}) SELECT ${columns} FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)`, [JSON.stringify(rows)])
  }
  return { capabilities: [...new Set(caps.map((c) => c[0]))], caps, forms, parts: versions }
}
