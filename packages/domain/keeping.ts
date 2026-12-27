/**
 * What the pages for exports, licenses, access and recommendations show (apps/service/pages/keeping.ts). What a person does there are steps of
 * act.ts. Read here is only what the operations of the same person would answer, and nothing that is kept as reading what others said.
 */
import type { Ctx, Env, Permission } from '#core/types.ts'
import { AppError, fail, notFound } from '#core/errors.ts'
import { formatRef } from '#core/util.ts'
import { insideOwn, shut } from '#ops/identity.ts'
import { accessParams, isKeeper, maintains } from './access.ts'
import { owned, person, placesOf, read, unless, within, type Place } from './act.ts'
import { latestVisible } from './assets/common.ts'
import { governsAll } from './assets/rights.ts'
import { deliveryName } from './capabilities/defaults.ts'
import { onlyVisible } from './capabilities/graph.ts'
import { environmentName } from './capabilities/reviews.ts'

type Obj = Record<string, any>
const NOWHERE = '你还没有加入任何组织。', FEW = 20, MANY = 100
/** Every page of a list that an operation gives in parts. */
async function whole(c: Ctx, name: string, input: Obj, key: string): Promise<Obj[]> {
  const all: Obj[] = []
  for (let cursor: string | undefined; ;) { const p = await read(c, name, { ...input, ...(cursor ? { cursor } : {}) }); all.push(...p[key]); if (!(cursor = p['next_cursor'])) return all }
}

// ── What an owner looks after ───────────────────────────────────────────────────────────────

/** `mine`: only who asked for an export may download it. */
export type ExportsView = { choose: Place[] } | { place: Place; paused: boolean; exports: (Obj & { mine: boolean })[]; more: boolean }
export const viewExports = (env: Env, userId: string, orgId?: string): Promise<ExportsView> => person(env, userId, async (ctx) => {
  const place = await owned(ctx, orgId, '只有组织的所有者可以导出组织的资料。', NOWHERE); if ('choose' in place) return place
  return within(ctx, place.id, async (c) => {
    const list = await read(c, 'list_exports', { limit: FEW }), exports = list['exports'] as Obj[], mine = (await c.tx.rows('SELECT export_id AS id FROM exports WHERE org_id=app_org() AND requested_by=$1 AND export_id=ANY($2)', [userId, exports.map((x) => x['export_id'])])).map((x) => x['id'])
    return { place, paused: (await c.tx.one('SELECT exports_paused FROM orgs WHERE id=$1', [c.org.id]))!['exports_paused'], exports: exports.map((x) => ({ ...x, mine: mine.includes(x['export_id']) })), more: 'next_cursor' in list }
  })
})
export type LicensesView = { choose: Place[] } | { place: Place; licenses: Obj[]; now: Date }
export const viewLicenses = (env: Env, userId: string, orgId?: string): Promise<LicensesView> => person(env, userId, async (ctx) => {
  const place = await owned(ctx, orgId, '只有组织的所有者可以管理许可。', NOWHERE)
  return 'choose' in place ? place : within(ctx, place.id, async (c) => ({ place, licenses: await whole(c, 'list_licenses', {}, 'items'), now: c.now }))
})

// ── What a maintainer looks after ───────────────────────────────────────────────────────────

export interface Kept { id: string; title: string; note: string | null }
/** By organization, where this person is a maintainer or an owner. `list` gives one more than fits, to tell that there are more. */
const keptBy = (env: Env, userId: string, list: (c: Ctx) => Promise<Kept[]>): Promise<{ place: Place; items: Kept[]; more: boolean }[]> => person(env, userId, async (ctx) => {
  const out: { place: Place; items: Kept[]; more: boolean }[] = []; let closed = ''
  for (const { owner: _, ...place } of await placesOf(ctx)) await insideOwn(ctx, place.id, true, async (c) => {
    if (!isKeeper(c)) return
    const why = await shut(c); if (why) { closed = why; return }
    const items = await list(c); out.push({ place, items: items.slice(0, MANY), more: items.length > MANY })
  })
  return out.length ? out : closed ? fail('UNAVAILABLE', closed) : fail('FORBIDDEN', '只有组织的维护人和所有者可以打开这一页。')
})
/** In which of one's own organizations `look` finds something. A refusal of one counts only where no other finds it. */
async function findIn<T>(ctx: Ctx, orgId: string | undefined, look: (c: Ctx, place: Place) => Promise<T>): Promise<{ choose: Place[] } | T> {
  const found: { place: Place; it: T }[] = []; let refused: AppError | undefined
  for (const { owner: _, ...place } of await placesOf(ctx)) if (orgId === undefined || place.id === orgId) await insideOwn(ctx, place.id, true, async (c) => {
    try { const it = await unless(['NOT_FOUND'], look(c, place)); if (it !== undefined) found.push({ place, it }) } catch (e) { if (!(e instanceof AppError) || !['FORBIDDEN', 'UNAVAILABLE'].includes(e.code)) throw e; refused = e }
  })
  if (!found.length) throw refused ?? new AppError('NOT_FOUND', '没有找到可访问的内容。')
  return found.length > 1 ? { choose: found.map((f) => f.place) } : found[0]!.it
}

/** What only some people may open, and this person decides on. */
export const viewRestricted = (env: Env, userId: string) => keptBy(env, userId, async (c) => (await c.tx.rows(`SELECT * FROM (SELECT DISTINCT ON (s.asset_id) s.asset_id AS id, v.title, NULL AS note FROM asset_access($1,$2,$3) a JOIN assets s ON s.org_id=app_org() AND s.asset_id=a.asset_id
    JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision WHERE a.can_see AND v.scope<>'org' AND ($4 OR s.maintainer_id=$1) ORDER BY s.asset_id, v.revision DESC) x ORDER BY title, id LIMIT ${MANY + 1}`, [...accessParams(c), c.org.permissions.has('owner')])) as unknown as Kept[])
/** `title`: null where this person looks after something that they may not open themselves. */
export type AccessView = { choose: Place[] } | { place: Place; id: string; title: string | null; versions: { revision: number; status: string; scope: string }[]; /** May open all versions, also later ones, to others. */ all: boolean; grants: Obj[]; members: { id: string; alias: string; permissions: Permission[] }[] }
export const viewAccess = (env: Env, userId: string, id: string, orgId?: string): Promise<AccessView> => person(env, userId, (ctx) => findIn(ctx, orgId, async (c, place) => {
  const first = await read(c, 'list_access', { asset_id: id, limit: 1 }); const why = await shut(c); if (why) return fail('UNAVAILABLE', why)
  const grants = await whole(c, 'list_access', { asset_id: id }, 'grants'), members = await whole(c, 'list_members', { limit: 100 }, 'members')
  return { place, id, title: (await latestVisible(c, id))?.['title'] ?? null, versions: first['versions'], all: await governsAll(c, id), grants: grants.sort((a, b) => a['member'].localeCompare(b['member'])), members: members.map((m) => ({ id: m['user_id'], alias: m['alias'], permissions: m['permissions'] })) }
}))

/** What the organization can recommend, with what it recommends now. */
export const viewCapabilities = (env: Env, userId: string) => keptBy(env, userId, async (c) => (await c.tx.rows(`SELECT c.capability_id AS id, v.title, (SELECT string_agg(DISTINCT d.capability_id||'@'||d.capability_revision, ', ') FROM defaults d WHERE d.org_id=app_org() AND d.capability_id=c.capability_id AND d.status='active') AS note
    FROM capabilities c JOIN LATERAL (SELECT title FROM capability_versions v WHERE v.org_id=app_org() AND v.capability_id=c.capability_id ORDER BY v.revision DESC LIMIT 1) v ON true WHERE c.org_id=app_org() ORDER BY v.title, c.capability_id LIMIT ${MANY + 1}`)) as unknown as Kept[])
export interface Recommended { task: string; env: string; where: string; revision: number; state: 'active' | 'suspended' | 'quarantined' | 'retired'; generation: number; due: Date | null; form: string | null }
/** `keeper`: may choose what is recommended. Another maintainer may only stop something. */
export type RecommendView = { choose: Place[] } | { place: Place; id: string; title: string; keeper: boolean; now: Recommended[]; versions: { revision: number; title: string; status: string }[]; tasks: string[]; environments: { id: string; name: string }[]; forms: { ref: string; name: string; revision: number }[] }
export const viewRecommended = (env: Env, userId: string, id: string, orgId?: string): Promise<RecommendView> => person(env, userId, (ctx) => findIn(ctx, orgId, async (c, place) => {
  const versions = await onlyVisible(c, await c.tx.rows(`SELECT * FROM capability_versions WHERE org_id=app_org() AND capability_id=$1 ORDER BY revision DESC LIMIT ${FEW}`, [id])); if (!versions.length) return notFound()
  if (!isKeeper(c)) return fail('FORBIDDEN', '只有组织的维护人和所有者可以打开这一页。')
  const why = await shut(c); if (why) return fail('UNAVAILABLE', why)
  const now: Recommended[] = []
  for (const d of await c.tx.rows(`SELECT d.*, s.state FROM defaults d LEFT JOIN adaptation_state s ON s.org_id=d.org_id AND s.capability_id=d.capability_id AND s.capability_revision=d.capability_revision AND s.task_scope=d.task_scope AND s.env_id=d.env_id WHERE d.org_id=app_org() AND d.capability_id=$1 ORDER BY d.task_scope, d.env_id`, [id]))
    now.push({ task: d['task_scope'], env: d['env_id'], where: await environmentName(c, d['env_id']), revision: d['capability_revision'], state: d['status'] === 'active' ? 'active' : ['quarantined', 'retired'].includes(d['state']) ? d['state'] : 'suspended', generation: d['generation'], due: d['revalidate_at'],
      form: d['delivery_variant_id'] ? await deliveryName(c, d['delivery_variant_id'], d['delivery_revision']) : null })
  const environments = []; for (const e of await c.tx.rows(`SELECT env_id FROM environments WHERE org_id=app_org() ORDER BY created_at DESC, env_id LIMIT ${FEW}`)) environments.push({ id: e['env_id'], name: await environmentName(c, e['env_id']) })
  const forms = []; for (const d of await c.tx.rows('SELECT delivery_variant_id AS id, revision, capability_revision AS of FROM delivery_versions WHERE org_id=app_org() AND capability_id=$1 AND capability_revision=ANY($2) ORDER BY capability_revision DESC, delivery_variant_id, revision DESC', [id, versions.map((v) => v['revision'])]))
    forms.push({ ref: formatRef(d['id'], d['revision']), name: await deliveryName(c, d['id'], d['revision']), revision: d['of'] })
  return { place, id, title: versions[0]!['title'], keeper: await maintains(c, 'capability', id), now, environments, forms, tasks: [...new Set([...versions.flatMap((v) => (v['applicability']?.task_kinds ?? []) as string[]), ...now.map((d) => d.task)])].sort(), versions: versions.map((v) => ({ revision: v['revision'], title: v['title'], status: v['status'] })) }
}))
