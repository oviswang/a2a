/** Made-up organizations of a stated size, for the load test and the rehearsals. Never real people, content, ledgers or permissions. Written as a superuser of a throwaway database. */
import type { Client } from 'pg'
import { digestOf, newId } from '#core/util.ts'
import { KINDS, type Kind } from '#contracts/kinds.ts'
import { complete, LICENSE } from '../tests/complete.ts'
import { migrate } from './migrate.ts'
import { DEMO_ISSUER } from './seed.ts'
import { serviceLogin } from './service-login.ts'

export interface Shape { /** The table owner's connection. */ source: string; /** The running service's. */ login: string; /** The same databases with the rights of `admin`. */ at: (db: string) => string; from: string; to: string; owner: string; drop: () => Promise<void> }
/** Two databases with the same kind of logins as production: an owner that is no superuser, and a service login that owns nothing. The first has the tables, the second is empty. */
export async function likeProduction(c: Client, admin: string): Promise<Shape> {
  const tag = newId('x').slice(2, 14).toLowerCase(), owner = `drill_owner_${tag}`, service = `drill_service_${tag}`, from = `drill_from_${tag}`, to = `drill_to_${tag}`
  const at = (db: string, user?: string) => { const u = new URL(admin); u.pathname = `/${db}`; if (user) { u.username = user; u.password = tag } return u.toString() }
  for (const r of ['a2a_app', 'a2a_desk']) await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${r}') THEN CREATE ROLE ${r} NOLOGIN; END IF; END $$`)
  // Said here and not left to the migration: whoever hands out a role cannot be dropped any more.
  await c.query('GRANT a2a_desk TO a2a_app WITH INHERIT FALSE, SET TRUE')
  await c.query(`CREATE ROLE ${owner} LOGIN CREATEROLE PASSWORD '${tag}'`); await c.query(`GRANT a2a_app, a2a_desk TO ${owner} WITH ADMIN OPTION`)
  for (const db of [from, to]) await c.query(`CREATE DATABASE ${db} OWNER ${owner}`)
  const source = at(from, owner); await migrate(source, 'up')
  return { source, login: await serviceLogin(source, service), at: (db) => at(db), from, to, owner, drop: async () => {
    for (const db of [from, to]) await c.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`)
    for (const role of [service, owner]) await c.query(`DROP ROLE IF EXISTS ${role}`)
  } }
}

export interface Size { org: string; people: number; capabilities: number; assets: number; revisions: number; receipts?: number; /** Characters in each version, when it should be more than a few sentences. */ length?: number }
export const CONNECTOR = (org: string): string => `${org}-cms`, KEEPER = (org: string): string => `${org}-p1`, PERSON = (org: string, n: number): string => `${org}-p${n}`
export const TASK = (n: number): string => `task_${n}`

const WORDS = ['字幕', '转场', '配音', '片尾', '母版', '帧率', '封面', '竖屏', '终审', '台词', '音量', '画幅', '导出', '交付', '样片', '节奏', '口型', '黑场', '色彩', '标题']
const word = (n: number): string => WORDS[Math.abs(n) % WORDS.length]!
/** A few sentences that differ from one version to the next, about as long as a method people really write down. */
const passage = (n: number, length = 0): string => Array.from({ length: Math.max(8, Math.ceil(length / 50)) }, (_, i) => `第${i + 1}步核对${word(n + i)}与${word(n * 3 + i)}，差异超过${(n + i) % 9 + 1}处时停下，由负责${word(n * 7 + i)}的人确认后再继续。`).join('')

export async function fill(c: Client, { org, people, capabilities, assets, revisions, receipts = 0, length }: Size): Promise<void> {
  const put = async (table: string, rows: Record<string, unknown>[]) => {
    const cols = Object.keys(rows[0] ?? {}).map((k) => `"${k}"`).join(',')
    for (let i = 0; i < rows.length; i += 1000) await c.query(`INSERT INTO ${table}(${cols}) SELECT ${cols} FROM jsonb_populate_recordset(NULL::${table}, $1)`, [JSON.stringify(rows.slice(i, i + 1000))])
  }
  const id = (n: number) => `user_${PERSON(org, n)}`, day = (back: number) => new Date(Date.now() - back * 86_400_000).toISOString(), keeper = id(1), reviewer = id(2)
  await c.query('BEGIN')
  await put('users', Array.from({ length: people + 2 }, (_, i) => PERSON(org, i + 1)).map((p) => ({ id: `user_${p}`, issuer: DEMO_ISSUER, subject: p, alias: p, verified_email: `${p}@demo.invalid`, created_at: day(90) })))
  await put('orgs', [{ id: org, name: `演练组织 ${org}`, created_by: keeper, rights_epoch: 1, writes_paused: false, exports_paused: false, connectors_paused: false, access_paused: false, auto_archive: true, auto_suggest: true, background_notices: false, created_at: day(90) }])
  // The last two are no longer in: one was removed, one left.
  await put('memberships', Array.from({ length: people + 2 }, (_, i) => ({ org_id: org, user_id: id(i + 1), alias: PERSON(org, i + 1), permissions: i === 0 ? ['member', 'maintainer', 'owner'] : i === 1 ? ['member', 'maintainer'] : ['member'], epoch: i < people ? 1 : 2, status: i < people ? 'active' : i === people ? 'removed' : 'left', joined_at: day(90), ended_at: i < people ? null : day(10) })))
  await put('licenses', [[LICENSE, 'active'], ['withdrawn', 'revoked']].map(([license_id, status]) => ({ org_id: org, license_id, label: license_id, purposes: ['internal_production', 'internal_review'], can_read: true, can_modify: true, can_download: true, can_export: true, valid_from: day(90), epoch: status === 'active' ? 1 : 2, status, created_by: keeper, created_at: day(90) })))
  await put('environments', ['*', 'env-1'].map((env_id) => ({ org_id: org, env_id, provider: 'p', model: 'm', client: 'codex', confidence: env_id === '*' ? 'unknown' : 'reported', fingerprint: `f-${env_id}`, reported_by: keeper, created_at: day(80) })))

  const kindOf = (a: number): Kind => KINDS[a % KINDS.length]!, name = (a: number) => a === 0 ? 'skill' : `a${a}`, last = (a: number) => revisions - +(a % 20 === 19)      // the newest of every twentieth still waits for review
  const versions = Array.from({ length: assets }, (_, a) => Array.from({ length: revisions }, (_, r) => ({ a, revision: r + 1 }))).flat()
  await put('assets', Array.from({ length: assets }, (_, a) => ({ org_id: org, asset_id: name(a), kind: kindOf(a), maintainer_id: a % 3 ? reviewer : keeper, created_at: day(80) })))
  await put('asset_versions', versions.map(({ a, revision }) => {
    const kind = kindOf(a), [first, ...rest] = Object.entries(complete[kind].payload), payload = { ...Object.fromEntries([[first![0], `${first![1]}。${passage(a * revisions + revision, length)}`], ...rest]), ...(kind === 'resource' ? { expires_at: day(-300) } : kind === 'knowledge' ? { valid_from: day(90) } : {}) }
    const withdrawn = a % 50 === 49, status = revision > last(a) ? 'candidate' : a % 40 === 38 ? 'suspended' : 'verified'
    return { org_id: org, asset_id: name(a), revision, kind, title: `${word(a)}${word(a * 7 + 3)}要点 ${a}`, author_id: a % 3 ? keeper : reviewer, author_alias: a % 3 ? KEEPER(org) : PERSON(org, 2), scope: a % 25 === 24 ? 'restricted' : 'org', rights: withdrawn ? 'withdrawn' : LICENSE, license_id: withdrawn ? 'withdrawn' : LICENSE,
      export_allowed: true, payload, digest: digestOf(payload), applicability: { task_kinds: [TASK(a % capabilities)], languages: ['zh'], markets: a % 4 ? ['*'] : ['demo'] }, provenance: 'recorded', status, base_revision: revision - 1, created_at: day(70 - revision), verified_at: status === 'candidate' ? null : day(60 - revision) }
  }))
  await put('asset_details', versions.map(({ a, revision }) => ({ org_id: org, asset_id: name(a), revision, details: { ...complete[kindOf(a)].details, ...(kindOf(a) === 'resource' ? { valid_until: day(-200) } : {}) } })))
  // The standard that all reviews below rest on. Without one that was approved and covers the work they would not count, and nothing they speak for would be suggested.
  await put('assets', [{ org_id: org, asset_id: 'judgment', kind: 'judgment', maintainer_id: keeper, created_at: day(80) }])
  await put('asset_versions', [{ org_id: org, asset_id: 'judgment', revision: 1, kind: 'judgment', title: '通用复验标准', author_id: keeper, author_alias: KEEPER(org), scope: 'org', rights: LICENSE, license_id: LICENSE, export_allowed: true, payload: complete.judgment.payload, digest: digestOf(complete.judgment.payload), applicability: { task_kinds: ['*'], languages: ['*'], markets: ['*'] }, provenance: 'recorded', status: 'verified', base_revision: 0, created_at: day(70), verified_at: day(60) }])
  await put('asset_details', [{ org_id: org, asset_id: 'judgment', revision: 1, details: complete.judgment.details }])
  await put('grants', [['read', 'active'], ['read', 'revoked']].map(([action, status], i) => ({ org_id: org, grant_id: `grant-${i}`, asset_id: name(24), user_id: id(3 + i), actions: [action], purpose: 'internal_production', epoch: i + 1, status, created_by: keeper, created_at: day(40) })))

  await put('capabilities', Array.from({ length: capabilities }, (_, n) => ({ org_id: org, capability_id: `cap${n}`, maintainer_id: keeper, created_at: day(60) })))
  await put('capability_versions', Array.from({ length: capabilities * 2 }, (_, i) => ({ org_id: org, capability_id: `cap${i >> 1}`, revision: i % 2 + 1, title: `${word(i >> 1)}检查 ${i >> 1}`, scope: 'org', author_id: keeper, applicability: { task_kinds: [TASK(i >> 1)], languages: ['zh'], markets: ['*'] }, status: 'verified', created_at: day(50), verified_at: day(49) })))
  // Each capability is made of assets for its own kind of work: some it cannot do without, one it was tried with.
  const parts = Array.from({ length: capabilities * 2 }, (_, i) => Array.from({ length: Math.min(6, Math.floor(assets / capabilities)) }, (_, k) => ({ i, k, a: (i >> 1) + k * capabilities }))).flat().filter(({ a }) => a % 40 !== 38 && a % 50 !== 49)
  await put('links', parts.map(({ i, k, a }) => ({ org_id: org, link_id: `link-${i}-${k}`, src_type: 'capability', src_id: `cap${i >> 1}`, src_rev: i % 2 + 1, dst_type: 'asset', dst_id: name(a), dst_rev: Math.max(1, last(a) - 1 + i % 2), relation: 'depends_on', requirement: k === 5 ? 'evidence' : 'required', basis: 'synthetic', position: k, created_by: keeper, created_at: day(50) })))
  const review = (target_type: string, target_id: string, target_rev: number) => ({ org_id: org, review_id: `rev-${target_type}-${target_id}-${target_rev}`, target_type, target_id, target_rev, env_id: 'env-1', sample_digest: `s-${target_id}`, rubric_ref: 'judgment@1', reviewer_id: id(3), reviewer_kind: 'human', independent: true, verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。', qualified: true, shown_to_author: true, created_at: day(45) })
  await put('reviews', [...versions.filter(({ a, revision }) => a % 3 === 0 && revision <= last(a)).map(({ a, revision }) => review('asset', name(a), revision)), ...Array.from({ length: capabilities * 2 }, (_, i) => review('capability', `cap${i >> 1}`, i % 2 + 1))])
  await put('defaults', Array.from({ length: capabilities >> 1 }, (_, n) => ({ org_id: org, capability_id: `cap${n * 2}`, task_scope: TASK(n * 2), env_id: '*', capability_revision: 2, generation: 1, status: 'active', updated_by: keeper, updated_at: day(40) })))

  await put('batches', [{ org_id: org, source: 'ledger', batch_id: 'demo-b', method_type: 'asset', method_id: 'skill', method_rev: 1, currency: 'CNY', definition: 'cost-v1', market: 'demo', cohort: 'c1', window_from: day(30), window_to: day(23), window_days: 7, detail_export_allowed: false, synthetic: true, digest: 'd', created_by: keeper, created_at: day(20) }])
  await put('observations', ['revenue', 'spend', 'accepted'].map((metric, i) => ({ org_id: org, source: 'ledger', batch_id: 'demo-b', metric, revision: 1, value: 12_300 + i, unit: i === 2 ? 'count' : 'minor', digest: `o${i}`, recorded_by: keeper, recorded_at: day(20) })))
  await put('experiments', [{ org_id: org, experiment_id: 'pilot-1', purpose: 'reuse', arms: ['W0', 'W1'], rule_version: 'v1', observe_from: day(30), observe_until: day(-30), synthetic: true, doc: {}, digest: 'e', created_by: keeper, created_at: day(31) }])
  await put('pilot_costs', ['production', 'review'].map((kind, i) => ({ org_id: org, experiment_id: 'pilot-1', arm: 'W1', kind, revision: 1, amount_minor: 45_600 + i, currency: 'CNY', source: 'ledger', window_from: day(30), window_to: day(1), digest: `c${i}`, recorded_by: keeper, recorded_at: day(1) })))
  await put('connector_grants', [{ org_id: org, connector_id: CONNECTOR(org), source: 'cms', projects: { p1: 'p1' }, fields: ['event_id', 'project', 'delivery_id', 'revision', 'source_revision', 'status'], purpose: 'internal_production', retention_days: 365, valid_until: day(-300), epoch: 1, key_version: 1, key_ref: 'synthetic', status: 'active', approved_by: keeper, created_at: day(30), revealed_version: 0 }])
  // `seq` numbers itself, so not through put().
  await c.query(`INSERT INTO receipt_events(org_id,connector_id,event_id,receipt_id,digest,payload,connector_epoch,state,received_at,processed_at)
    SELECT $1,$2,'old-'||i,$1||'-rcpt-'||i,md5(i::text),jsonb_build_object('event_id','old-'||i,'project','p1','delivery_id','old-'||i,'revision',1,'source_revision',1,'status','accepted'),1,'applied',now()-interval '5 days',now()-interval '5 days' FROM generate_series(0,$3::int-1) i`, [org, CONNECTOR(org), receipts])
  await put('delivery_current', Array.from({ length: receipts }, (_, i) => ({ org_id: org, connector_id: CONNECTOR(org), project: 'p1', delivery_id: `old-${i}`, revision: 1, source_revision: 1, status: 'accepted', conflicted: false, event_id: `old-${i}`, updated_at: day(5) })))
  await c.query('COMMIT')
}
