/** Synthetic demo organizations from reference/fixtures. Never real people, ledgers or permissions. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Db, type Tx } from '#core/db.ts'
import { digestOf, parseRef, newId } from '#core/util.ts'

const fixture = (n: string) => JSON.parse(readFileSync(new URL(`../reference/fixtures/${n}.json`, import.meta.url), 'utf8'))
export const DEMO_ISSUER = 'https://login.demo.invalid'

export async function seedDemo(db: Db): Promise<void> {
  const { users, organizations } = fixture('organizations')
  for (const u of users as string[]) await db.tx({}, (tx) => tx.run('SELECT upsert_user($1,$2,$3,$4,$5)', [`user_${u}`, DEMO_ISSUER, u, u, `${u}@demo.invalid`]))
  for (const o of organizations as { id: string; owner: string; members: string[]; marker: string }[]) {
    await db.tx({ user: `user_${o.owner}`, org: o.id }, async (tx) => {
      if (await tx.one('SELECT 1 FROM orgs WHERE id=$1', [o.id])) return
      await tx.run('INSERT INTO orgs(id,name,created_by) VALUES ($1,$2,$3)', [o.id, o.id === 'studio' ? '工作室（演示）' : '行业协会（演示）', `user_${o.owner}`])
      for (const m of o.members) await tx.run('INSERT INTO memberships(org_id,user_id,alias,permissions) VALUES ($1,$2,$3,$4)', [o.id, `user_${m}`, m, m === o.owner ? ['member', 'maintainer', 'owner'] : ['member']])
      await tx.run(`INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,created_by) VALUES ($1,$2,$2,'{internal_production,internal_review}',true,true,true,true,'2026-12-01T00:00:00Z',$3)`, [o.id, `${o.id}-internal-demo`, `user_${o.owner}`])
      if (o.id === 'studio') await seedStudio(tx)
      else await putAsset(tx, { org: 'guild', asset_id: 'skill', kind: 'skill', revision: 1, title: '字幕检查 GUILD-ONLY', author_alias: 'lin', scope: 'org', rights: 'guild-internal-demo', export_allowed: true, payload: { inputs: '两个字幕区间', steps: '协会旧规则，相邻即提示 GUILD-ONLY', outputs: '提示或通过' } }, 'user_lin', 'verified')
    })
  }
}

async function putAsset(tx: Tx, a: any, maintainer: string, status: string) {
  await tx.run('INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [a.org, a.asset_id, a.kind, maintainer])
  await tx.run(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,export_allowed,payload,digest,applicability,status,verified_at,base_revision)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11,$12,$13,$14,CASE WHEN $14='verified' THEN now() END,$15)`,
    [a.org, a.asset_id, a.revision, a.kind, a.title, `user_${a.author_alias}`, a.author_alias, a.scope, a.rights, a.export_allowed, a.payload, digestOf(a.payload), { task_kinds: ['subtitle_check'], languages: ['zh'], markets: ['demo'] }, status, a.revision - 1])
}

async function seedStudio(tx: Tx) {
  // skill@2 is the candidate under review; everything else counts as already verified for the demo.
  for (const a of fixture('assets')) await putAsset(tx, a, 'user_mei', a.asset_id === 'skill' && a.revision === 2 ? 'candidate' : 'verified')
  const cap = fixture('capability')
  await tx.run('INSERT INTO capabilities(org_id,capability_id,maintainer_id) VALUES ($1,$2,$3)', ['studio', cap.id, 'user_mei'])
  for (const revision of [1, 2]) {
    await tx.run(`INSERT INTO capability_versions(org_id,capability_id,revision,title,scope,author_id,applicability,status) VALUES ('studio',$1,$2,'字幕边界检查',$3,'user_lin',$4,$5)`,
      [cap.id, revision, cap.scope, { task_kinds: ['subtitle_check'], languages: ['zh'], markets: ['demo'] }, revision === 1 ? 'verified' : 'candidate'])
    for (const requirement of ['required', 'evidence', 'optional'] as const) for (const [i, raw] of (cap[requirement] as string[]).entries()) {
      const ref = parseRef(raw)!
      const rev = ref.id === 'skill' ? revision : ref.revision
      const relation = requirement === 'optional' ? 'uses_resource' : ref.id === 'judgment' ? 'governed_by' : requirement === 'required' ? 'depends_on' : ref.id === 'success' ? 'validated_by' : ref.id === 'failure' ? 'contradicted_by' : ref.id === 'outcome' ? 'produced_outcome' : 'derived_from'
      await tx.run(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,position,created_by) VALUES ('studio',$1,'capability',$2,$3,'asset',$4,$5,$6,$7,'synthetic fixture',$8,'user_mei')`,
        [newId('link'), cap.id, revision, ref.id, rev, relation, requirement, i])
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.env['NODE_ENV'] === 'production') { console.error('Refusing to seed demo data in production'); process.exit(2) }
  const db = new Db(process.env['DATABASE_URL']!)
  await seedDemo(db); await db.close(); console.log('seeded studio and guild (synthetic)')
}
