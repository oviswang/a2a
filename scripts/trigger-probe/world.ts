/** Fills an empty database with one organization, "A", and a second one, "B", from a list of methods. Approval is set in the database here, not reached by a review. */
import { createHash } from 'node:crypto'
import type { Place } from '../probe-place.ts'

export type State = 'approved' | 'candidate' | 'suspended' | 'expired'
export interface Method { id: string; revision: number; org: 'A' | 'B'; kind: string; task_kinds: string[]; title: string; payload: Record<string, unknown>; details?: Record<string, unknown>; languages: string[]; markets: string[]; state: State; restricted?: boolean; license?: string; valid_until?: string | null
  /** Refs of the same organization that this one is linked to. */ links?: { to: string; relation: 'contradicted_by' | 'governed_by' }[] }
export const ORG = { A: { id: 'workshop', name: 'Harbour Workshop' }, B: { id: 'neighbours', name: 'Neighbours' } } as const
const ISSUER = 'https://login.demo.invalid', KEEPER = 'keeper', CHECKER = 'checker', YEAR = 365 * 86_400_000, ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
export const refOf = (m: { id: string; revision: number }): string => `${m.id}@${m.revision}`

export const person = async (sql: Place['sql'], name: string, org: 'A' | 'B', permissions: string[] = ['member']): Promise<void> => {
  await sql(`INSERT INTO users(id,issuer,subject,alias,verified_email) VALUES ($1,$2,$3,$3,$4) ON CONFLICT DO NOTHING`, [`user_${name}`, ISSUER, name, `${name}@demo.invalid`])
  await sql('INSERT INTO memberships(org_id,user_id,alias,permissions) VALUES ($1,$2,$3,$4)', [ORG[org].id, `user_${name}`, name, permissions])
}
export async function fill(sql: Place['sql'], methods: Method[]): Promise<void> {
  await sql(`INSERT INTO users(id,issuer,subject,alias,verified_email) VALUES ('user_${KEEPER}',$1,'${KEEPER}','${KEEPER}','${KEEPER}@demo.invalid')`, [ISSUER])
  for (const o of ['A', 'B'] as const) {
    await sql(`INSERT INTO orgs(id,name,created_by,auto_suggest,created_at) VALUES ($1,$2,'user_${KEEPER}',true,$3)`, [ORG[o].id, ORG[o].name, ago(200)])
    await person(sql, KEEPER, o, ['member', 'maintainer', 'owner']); await person(sql, CHECKER, o, ['member', 'maintainer'])
    // One license for each date on which one runs out, because our licenses carry the date and the methods here do too.
    for (const name of new Set(methods.filter((m) => m.org === o).map(license).concat('team-internal'))) {
      const until = methods.find((m) => m.org === o && license(m) === name && m.valid_until)?.valid_until ?? (name.endsWith('-over') ? ago(20) : null)
      await sql(`INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,valid_until,created_by) VALUES ($1,$2,$2,'{internal_production,internal_review}',true,true,true,true,$3,$4,'user_${KEEPER}')`, [ORG[o].id, name, ago(400), until])
    }
  }
  for (const m of [...methods].sort((a, b) => a.revision - b.revision)) {
    const org = ORG[m.org].id, approved = m.state === 'approved' || m.state === 'expired', status = approved ? 'verified' : m.state
    await sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ($1,$2,$3,'user_${KEEPER}') ON CONFLICT DO NOTHING`, [org, m.id, m.kind])
    await sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at,base_revision,created_at) VALUES ($1,$2,$3,$4,$5,'user_${KEEPER}','${KEEPER}',$6,$7,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [org, m.id, m.revision, m.kind, m.title, m.restricted ? 'restricted' : 'org', license(m), m.payload, createHash('sha256').update(JSON.stringify(m.payload)).digest('hex'), { task_kinds: m.task_kinds, languages: m.languages, markets: m.markets }, status, status === 'candidate' ? null : ago(40 - m.revision), m.revision - 1, ago(60 - m.revision)])
    if (m.details) await sql('INSERT INTO asset_details(org_id,asset_id,revision,details) VALUES ($1,$2,$3,$4)', [org, m.id, m.revision, m.details])
    // A known counterexample speaks against a method until a check ran that very case and it passed. The general standard measures no standard: that one is measured by its own text.
    if (approved) await sql(`INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,blind,holdout,cases,reasons,created_at) VALUES ($1,$2,'asset',$3,$4,'made-up',$7,'user_${CHECKER}','human',true,'pass',true,true,$6,'Tried on an example, the result fits.',$5)`, [org, `r-${refOf(m)}`, m.id, m.revision, ago(39 - m.revision), JSON.stringify((m.links ?? []).filter((l) => l.relation === 'contradicted_by').map((l) => ({ id: l.to, result: 'pass' }))), m.kind === 'judgment' ? refOf(m) : 'a2a:general-review@1'])
  }
  for (const m of methods) for (const [i, l] of (m.links ?? []).entries()) {
    const [id, revision] = l.to.split('@')
    await sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) VALUES ($1,$2,'asset',$3,$4,'asset',$5,$6,$7,'evidence','made up','user_${KEEPER}')`, [ORG[m.org].id, `l-${refOf(m)}-${i}`, m.id, m.revision, id, Number(revision), l.relation])
  }
  await sql('ANALYZE')
}
const license = (m: Method): string => (m.valid_until ? `${m.license ?? 'team-internal'}-${m.valid_until.slice(0, 10)}` : m.state === 'expired' ? `${m.license ?? 'team-internal'}-over` : m.license ?? 'team-internal')
export const inAYear = (): string => new Date(Date.now() + YEAR).toISOString()

/** The development methods. `filed`: the kinds of work that somebody else gave them, by id; without it those in the file count, which have the same author as the tasks. */
export function devMethods(lines: Record<string, any>[], filed: Record<string, string[]> = {}): Method[] {
  return lines.map((l) => ({ id: l['id'], revision: 1, org: l['state'] === 'foreign' ? 'B' : 'A', kind: l['kind'] ?? 'skill', task_kinds: filed[l['id']] ?? l['kinds'], title: l['title'], languages: l['languages'], markets: ['*'], state: ['candidate', 'suspended', 'expired'].includes(l['state']) ? l['state'] : 'approved',
    payload: l['payload'] ?? { inputs: '这项工作的材料', steps: `${l['steps']}${l['limits'] ? `\n限制：${l['limits']}` : ''}`, outputs: '做好的结果' }, details: { ...(l['kind'] ? {} : { template_rev: '1', input_schema: { type: 'string' }, output_schema: { type: 'string' } }), ...(l['severity'] ? { severity: l['severity'] } : {}), search_words: [l['title_en']] },
    links: lines.filter((o) => o['beside'] === l['id'] || o['governs'] === l['id']).map((o) => ({ to: `${o['id']}@1`, relation: o['beside'] ? 'contradicted_by' as const : 'governed_by' as const })) }))
}
