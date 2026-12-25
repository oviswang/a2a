/**
 * Rehearses moving an old format 2 package into this service, on a copy, and puts the copy back.
 * This project has never had a legacy production database: the tool exists for organizations that
 * hold an old package, and has only been run on synthetic data.
 *
 *   LEGACY_SOURCE_URL=<restored backup nobody is using> node scripts/legacy-import.ts rehearse <zip or folder> <org> <owner user id>
 *   … node scripts/legacy-import.ts rollback      put the copy back to the verified snapshot
 *   … node scripts/legacy-import.ts clean         drop the copy and the snapshot
 *
 * The source database and the package are only read. Nothing is switched here: when the comparison
 * passes, a person points DATABASE_URL at the copy; to go back, they point it at the source again.
 */
import { lstatSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import pg from 'pg'
import { Db, type Tx } from '#core/db.ts'
import { digestOf, sha256 } from '#core/util.ts'
import { scan, substantive } from '#contracts/content-checks.mjs'
import { MAX_ENTRIES, MAX_UNPACKED, readPackage, verifyExport, verifyFiles } from '../tools/verify-export.mjs'
import { migrate } from './migrate.ts'

const MARK = 'a2a legacy rehearsal'
const sibling = (url: string, suffix: string) => { const u = new URL(url), name = u.pathname.slice(1); u.pathname = `/${name}${suffix}`; return { url: u.toString(), name: name + suffix } }
export const copyOf = (url: string) => sibling(url, '_legacy_copy')
const snapshotOf = (url: string) => sibling(url, '_legacy_snapshot')
const ident = (s: string) => pg.escapeIdentifier(s)

async function asAdmin<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const u = new URL(url); u.pathname = '/postgres'
  const c = new pg.Client({ connectionString: u.toString() }); await c.connect()
  try { return await fn(c) } finally { await c.end() }
}
/** Drops only databases this tool made. */
const drop = (c: pg.Client, name: string) => c.query('SELECT shobj_description(oid, $2) AS mark FROM pg_database WHERE datname=$1', [name, 'pg_database']).then(async ({ rows }) => {
  if (rows.length && rows[0].mark !== MARK) throw new Error('refusing to replace a database this tool did not create')
  if (rows.length) await c.query(`DROP DATABASE ${ident(name)} WITH (FORCE)`)
})
/** An exact copy made by PostgreSQL itself. Fails if anyone is still connected to the original. */
async function clone(c: pg.Client, from: string, to: string) {
  await drop(c, to)
  for (let attempt = 0; ; attempt++) {
    try { await c.query(`CREATE DATABASE ${ident(to)} TEMPLATE ${ident(from)}`); break } catch (e) {
      if ((e as { code?: string }).code !== '55006' || attempt >= 20) throw e     // our own closed connections take a moment to go
      await wait(100)
    }
  }
  await c.query(`COMMENT ON DATABASE ${ident(to)} IS ${pg.escapeLiteral(MARK)}`)
}
async function withDb<T>(url: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const db = new Db(url, 2)
  try { return await fn(db) } finally { await db.close() }
}

export interface OrgState { counts: Record<string, number>; versions: Record<string, string>; licenses: Record<string, string>; access: Record<string, Record<string, string[]>> }
/** What must be the same before and after: totals, body digests, licenses, and what each member may use. */
export const readState = (url: string): Promise<Record<string, OrgState>> => withDb(url, async (db) => {
  const out: Record<string, OrgState> = {}, now = new Date()
  for (const { id } of (await db.pool.query('SELECT id FROM orgs ORDER BY id')).rows) {
    out[id] = await db.tx({ org: id }, async (tx) => {
      const versions = await tx.rows(`SELECT v.*, d.details FROM asset_versions v LEFT JOIN asset_details d USING (org_id,asset_id,revision) WHERE v.org_id=$1 ORDER BY v.asset_id COLLATE "C", v.revision`, [id])
      const counts: Record<string, number> = {}
      for (const t of ['assets', 'asset_versions', 'capabilities', 'capability_versions', 'links', 'licenses', 'grants', 'memberships', 'feedback', 'reviews', 'batches', 'observations']) counts[t] = (await tx.one(`SELECT count(*) AS n FROM ${t} WHERE org_id=$1`, [id]))!['n']
      for (const v of versions) counts[`kind:${v['kind']}`] = (counts[`kind:${v['kind']}`] ?? 0) + 1
      const access: OrgState['access'] = {}
      for (const m of await tx.rows(`SELECT user_id FROM memberships WHERE org_id=$1 AND status='active' ORDER BY user_id`, [id])) {
        const rows = await tx.rows('SELECT * FROM asset_access($1,true,$2) ORDER BY asset_id COLLATE "C", revision', [m['user_id'], now])
        access[m['user_id']] = Object.fromEntries(['can_see', 'can_read', 'can_download', 'can_export', 'can_review', 'usable'].map((k) => [k, rows.filter((r) => r[k]).map((r) => `${r['asset_id']}@${r['revision']}`)]))
      }
      return { counts, access,
        versions: Object.fromEntries(versions.map((v) => [`${v['asset_id']}@${v['revision']}`, digestOf([v['kind'], v['title'], v['author_alias'], v['scope'], v['rights'], v['license_id'], v['export_allowed'], v['status'], v['provenance'], v['digest'], digestOf(v['payload']), v['details'] ?? null])])),
        licenses: Object.fromEntries((await tx.rows('SELECT * FROM licenses WHERE org_id=$1 ORDER BY license_id', [id])).map((l) => [l['license_id'], digestOf(l)])) }
    })
  }
  return out
})

/** An unpacked package. Links are refused so that reading cannot leave the folder. */
function readFolder(dir: string) {
  const sizes = new Map<string, number>()
  const walk = (rel: string) => {
    for (const name of readdirSync(join(dir, rel))) {
      const path = rel ? `${rel}/${name}` : name, s = lstatSync(join(dir, path))
      if (s.isDirectory()) walk(path)
      else if (s.isFile() && /^[a-zA-Z0-9._/-]+$/.test(path)) sizes.set(path, s.size)
      else throw new Error('the folder contains a link, a special file or an unsafe name')
      if (sizes.size > MAX_ENTRIES || [...sizes.values()].reduce((a, b) => a + b, 0) > MAX_UNPACKED) throw new Error('the folder exceeds 5000 files or 64 MiB')
    }
  }
  walk('')
  return { names: [...sizes.keys()], read: (name: string) => readFileSync(join(dir, name)) }
}
const text = new TextDecoder()

type Place = 'imported' | 'already_present' | 'held'
export interface Report {
  package_digest: string; versions: number; places: Record<Place, number>; held: Record<string, number>
  capabilities_held: number; feedback_held: number; excluded_in_package: number; mismatches: string[]; ready_to_switch: boolean
}

/** Creates the snapshot and the copy, imports into the copy, and reads both sides back to compare them. */
export async function rehearse(o: { sourceUrl: string; path: string; org: string; operator: string }): Promise<Report> {
  const pkg = statSync(o.path).isDirectory() ? verifyFiles(readFolder(o.path), o.org) : verifyExport(readPackage(o.path), o.org)
  if (pkg.manifest.format !== 2) throw new Error('only format 2 packages are migrated')
  const digest = sha256(pkg.files.get('SHA256SUMS')!), load = (name: string) => JSON.parse(text.decode(pkg.files.get(name)))
  const rows: any[] = pkg.manifest.versions.map((v: any) => load(v.path)), unrecognized = new Set(pkg.summary.unrecognized)
  const feedback = text.decode(pkg.files.get('feedback.jsonl')).split('\n').filter(Boolean).map((l) => JSON.parse(l))

  const snapshot = snapshotOf(o.sourceUrl), copy = copyOf(o.sourceUrl), source = new URL(o.sourceUrl).pathname.slice(1)
  const before = await readState(o.sourceUrl)
  await asAdmin(o.sourceUrl, (c) => clone(c, source, snapshot.name))
  if (digestOf(await readState(snapshot.url)) !== digestOf(before)) throw new Error('the snapshot does not match its source')
  await asAdmin(o.sourceUrl, (c) => clone(c, snapshot.name, copy.name))
  await migrate(copy.url, 'up')

  const placed = await withDb(copy.url, (db) => db.tx({ user: o.operator, org: o.org }, async (tx) => {
    const m = await tx.one(`SELECT 1 FROM memberships WHERE org_id=$1 AND user_id=$2 AND status='active' AND 'owner'=ANY(permissions)`, [o.org, o.operator])
    if (!m) throw new Error('the operator must be an active owner of the organization')
    const hold = (item: string, kind: string, reason: string, body: unknown) => tx.run('INSERT INTO legacy_items(org_id,package_digest,item,original_kind,reason,body,body_digest) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [o.org, digest, item, kind, reason, JSON.stringify(reason === 'sensitive_content' ? {} : body), digestOf(body)])
    const out = new Map<string, { place: Place; reason?: string }>()
    for (const r of rows) {
      const ref = `${r.asset_id}@${r.revision}`, where = await place(tx, o, r, unrecognized.has(ref))
      if (where.place === 'held') await hold(ref, String(r.kind).slice(0, 80), where.reason!, r)
      out.set(ref, where)
    }
    // An old package does not say how capability parts relate, or which use a comment belongs to. Neither is guessed.
    for (const c of pkg.manifest.capabilities) await hold(`capability:${c.id}@${c.revision}`, 'capability', 'relations_unconfirmed', c)
    for (const [i, f] of feedback.entries()) await hold(`feedback:${i + 1}`, 'feedback', scan(f).length ? 'sensitive_content' : 'use_not_recorded', f)
    return out
  }))

  const mismatches = await compare(o, copy.url, digest, rows, placed, { capabilities: pkg.manifest.capabilities, feedback }, before)
  const tally = (xs: string[]) => { const t: Record<string, number> = {}; for (const x of xs.sort()) t[x] = (t[x] ?? 0) + 1; return t }
  const all = [...placed.values()], count = (p: Place) => all.filter((x) => x.place === p).length
  return { package_digest: digest, versions: rows.length, places: { imported: count('imported'), already_present: count('already_present'), held: count('held') }, held: tally(all.flatMap((x) => x.reason ?? [])),
    capabilities_held: pkg.manifest.capabilities.length, feedback_held: feedback.length, excluded_in_package: pkg.manifest.excluded_count, mismatches, ready_to_switch: mismatches.length === 0 }
}

/** Imports one version if nothing about it has to be guessed. It arrives unverified: visible to maintainers, never recommended or exported. */
async function place(tx: Tx, o: { org: string; operator: string }, r: any, unrecognized: boolean): Promise<{ place: Place; reason?: string }> {
  const held = (reason: string) => ({ place: 'held' as const, reason })
  if (unrecognized) return held('type_not_recognized')
  if (scan([r.title, r.author_alias, r.rights, r.payload]).length) return held('sensitive_content')
  if (!substantive(r.payload)) return held('content_incomplete')
  if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(r.asset_id)) return held('identifier_not_supported')
  const existing = await tx.one('SELECT * FROM asset_versions WHERE org_id=$1 AND asset_id=$2 AND revision=$3', [o.org, r.asset_id, r.revision])
  if (existing) return same(r, existing) ? { place: 'already_present' } : held('differs_from_existing')
  const licenses = await tx.rows('SELECT license_id FROM licenses WHERE org_id=$1 AND label=$2', [o.org, r.rights])
  if (licenses.length !== 1) return held('license_not_found')
  await tx.run('INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [o.org, r.asset_id, r.kind, o.operator])
  if ((await tx.one('SELECT kind FROM assets WHERE org_id=$1 AND asset_id=$2', [o.org, r.asset_id]))!['kind'] !== r.kind) return held('type_conflict')
  // The alias is kept as written. It is not matched to a member: equal names do not prove the same person.
  await tx.run(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,export_allowed,payload,digest,provenance,status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'unverified','candidate')`,
    [o.org, r.asset_id, r.revision, r.kind, r.title, o.operator, r.author_alias, r.scope, r.rights, licenses[0]!['license_id'], r.export_allowed, r.payload, digestOf(r.payload)])
  return { place: 'imported' }
}
const same = (old: any, now: any) => ['kind', 'title', 'author_alias', 'scope', 'rights', 'export_allowed'].every((k) => old[k] === now[k]) && digestOf(old.payload) === digestOf(now.payload)

/** Reads the package and the copy side by side. Returns what differs; an empty list is the only pass. */
async function compare(o: { org: string }, url: string, digest: string, rows: any[], placed: Map<string, { place: Place }>, rest: { capabilities: any[]; feedback: any[] }, before: Record<string, OrgState>): Promise<string[]> {
  const bad: string[] = [], after = await readState(url)
  const { stored, held } = await withDb(url, (db) => db.tx({ org: o.org }, async (tx) => ({
    stored: new Map((await tx.rows('SELECT * FROM asset_versions WHERE org_id=$1', [o.org])).map((v) => [`${v['asset_id']}@${v['revision']}`, v])),
    held: new Map((await tx.rows('SELECT item, body_digest FROM legacy_items WHERE org_id=$1 AND package_digest=$2', [o.org, digest])).map((h) => [h['item'] as string, h['body_digest'] as string])) })))
  for (const r of rows) {
    const ref = `${r.asset_id}@${r.revision}`
    if (placed.get(ref)!.place === 'held') { if (held.get(ref) !== digestOf(r)) bad.push(`held:${ref}`) }
    else if (!stored.has(ref) || !same(r, stored.get(ref))) bad.push(`content:${ref}`)
  }
  const imported = [...placed].filter(([, p]) => p.place === 'imported').map(([ref]) => ref), heldVersions = [...placed.values()].filter((p) => p.place === 'held').length
  if (new Set(rows.map((r) => `${r.asset_id}@${r.revision}`)).size !== placed.size || held.size !== heldVersions + rest.capabilities.length + rest.feedback.length) bad.push('count:package')
  if (Object.keys(before).join() !== Object.keys(after).join()) bad.push('orgs')
  for (const [org, was] of Object.entries(before)) {
    const is = after[org], added = new Set(org === o.org ? imported : [])
    if (!is) continue
    if (is.counts['asset_versions'] !== was.counts['asset_versions']! + added.size) bad.push(`count:${org}`)
    if (digestOf(is.licenses) !== digestOf(was.licenses)) bad.push(`licenses:${org}`)
    if (digestOf(Object.fromEntries(Object.entries(is.versions).filter(([ref]) => !added.has(ref)))) !== digestOf(was.versions)) bad.push(`existing_versions:${org}`)
    // Nobody may use, export or newly see through this import anything they could not before, apart from maintainers seeing the arrivals.
    for (const [user, had] of Object.entries(was.access)) for (const [what, refs] of Object.entries(is.access[user] ?? {})) {
      const kept = ['usable', 'can_export'].includes(what) ? refs : refs.filter((r) => !added.has(r))
      if (kept.join() !== had[what]!.join()) bad.push(`access:${org}:${what}`)
    }
  }
  return [...new Set(bad)]
}

/** Replaces the copy with the verified snapshot and proves that it is the same again. */
export async function rollback(sourceUrl: string): Promise<{ restored: boolean }> {
  const snapshot = snapshotOf(sourceUrl), copy = copyOf(sourceUrl)
  await asAdmin(sourceUrl, (c) => clone(c, snapshot.name, copy.name))
  return { restored: digestOf(await readState(copy.url)) === digestOf(await readState(snapshot.url)) }
}
export const clean = (sourceUrl: string): Promise<void> => asAdmin(sourceUrl, async (c) => { await drop(c, copyOf(sourceUrl).name); await drop(c, snapshotOf(sourceUrl).name) })

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, path, org, operator] = process.argv.slice(2), sourceUrl = process.env['LEGACY_SOURCE_URL']
  if (!sourceUrl || !['rehearse', 'rollback', 'clean'].includes(cmd ?? '') || (cmd === 'rehearse' && !(path && org && operator))) { console.error('Usage: LEGACY_SOURCE_URL=… node scripts/legacy-import.ts rehearse <zip|folder> <org> <owner user id> | rollback | clean'); process.exit(2) }
  try {
    const out = cmd === 'rehearse' ? await rehearse({ sourceUrl, path: path!, org: org!, operator: operator! }) : cmd === 'rollback' ? await rollback(sourceUrl) : (await clean(sourceUrl), { cleaned: true })
    console.log(JSON.stringify(out, null, 2))
    if (('ready_to_switch' in out && !out.ready_to_switch) || ('restored' in out && !out.restored)) process.exitCode = 1
  } catch (e) { console.error(`stopped: ${(e as Error).message}`); process.exitCode = 1 }
}
