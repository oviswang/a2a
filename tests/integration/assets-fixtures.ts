/** Helpers to walk a proposal through, with the complete content of ../complete.ts. Synthetic. */
import assert from 'node:assert/strict'
import { newId, sha256 } from '#core/util.ts'
import type { Session, World } from '../harness.ts'
import type { Kind } from '#contracts/kinds.ts'
import { applicability, complete, LICENSE } from '../complete.ts'

type Obj = Record<string, any>
export { applicability, complete, LICENSE }

export { world } from '../harness.ts'

/** Records other modules own, which outcome, success and learning must be able to cite. */
export async function arrangeRecords(w: World) {
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,client,confidence,fingerprint,reported_by) VALUES ('studio','env-1','p','m','codex','reported','f1','user_zhou')`)
  await w.sql(`INSERT INTO batches(org_id,source,batch_id,method_type,method_id,method_rev,currency,definition,market,cohort,window_from,window_to,window_days,digest,created_by)
    VALUES ('studio','ledger','demo-b','asset','skill',1,'CNY','cost-v1','demo','c1','2026-12-01T00:00:00Z','2026-12-08T00:00:00Z',7,'d','user_mei')`)
  await w.sql(`INSERT INTO reviews(org_id,review_id,env_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,reasons) VALUES ('studio','rev-1','env-1','asset','skill',1,'s','judgment@1','user_zhou','human',true,'pass','五条都对')`)
}

export const share = (kind: Kind, more: Obj = {}): Obj => ({ kind, title: `示例 ${kind}`, ...structuredClone(complete[kind]), applicability, audience: 'org', license_id: LICENSE, export_allowed: true, origin: { org_id: 'studio' }, ...more })

/** prepare → the person approves → commit. Returns the receipt. */
export async function submit(s: Session, input: Obj, op = 'prepare_share') {
  const p = await s.call(op, input)
  assert.equal(p.status, 'confirmation_required')
  await s.approve(p.intent_id)
  return s.call('commit_share', { intent_id: p.intent_id })
}
/** A proposal with less in it than could be sent today, as one may still lie there: sent complete, and then changed where it is stored. */
export async function submitShort(w: World, s: Session, input: Obj) {
  const full = complete[input['kind'] as Kind], r = await submit(s, { ...input, payload: full.payload, details: full.details })
  await w.sql(`UPDATE submissions SET content=content || $2::jsonb, flags=array_append(array_remove(flags,'incomplete'),'incomplete') WHERE submission_id=$1`, [r.submission_id, JSON.stringify({ payload: input['payload'], details: input['details'] })])
  return r
}
export const accept = (keeper: Session, submission_id: string, more: Obj = {}) => keeper.call('resolve_submission', { submission_id, expected_version: 1, decision: 'accept', reason: '内容完整，进入复验', ...more })
/** Stands in for the review and promotion that other modules own. */
export const markVerified = (w: World, ref: string) => w.sql(`UPDATE asset_versions SET status='verified', verified_at=$2 WHERE org_id='studio' AND asset_id||'@'||revision=$1`, [ref, w.clock])
/** The real way to that state: a person who wrote none of it reviews the version, and its maintainer approves it in person. */
export async function approve(keeper: Session, reviewer: Session, ref: string) {
  await reviewer.confirmed('record_review', { target: `asset:${ref}`, sample_digest: `sample-${ref.replace('@', '-')}`, rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。' })
  assert.equal((await keeper.confirmed('approve_version', { ref, reason: '独立复验通过' })).status, 'verified')
}
/** An approved version put there directly, `ref` such as method@1, for tests about what stands beside it and not about how it came to be. `keeper` looks after it. */
export async function put(w: World, ref: string, over: Obj = {}): Promise<string> {
  const [asset, revision] = ref.split('@') as [string, string], kind = (over['kind'] ?? 'skill') as Kind, v = { title: `${asset} 的做法`, ...complete[kind], status: 'verified', scope: 'org', author: 'lin', keeper: 'mei', license: LICENSE, about: applicability, at: w.clock, org: 'studio', ...over }
  await w.sql('INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [v.org, asset, kind, `user_${v.keeper}`])
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,export_allowed,payload,digest,applicability,status,verified_at,base_revision) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'r',$9,true,$10,$11,$12,$13,$14,$3::int-1)`,
    [v.org, asset, revision, kind, v.title, `user_${v.author}`, v.author, v.scope, v.license, v.payload, sha256(v.org + ref), v.about, v.status, v.status === 'candidate' ? null : v.at])
  await w.sql('INSERT INTO asset_details(org_id,asset_id,revision,details) VALUES ($1,$2,$3,$4)', [v.org, asset, revision, v.details])
  return ref
}
/** A link between two versions of one organization, put there directly. Older than the versions unless `at` says otherwise, so that it was there to be seen when they were approved. */
export const join = (w: World, src: string, dst: string, relation: string, requirement = 'evidence', at = new Date(+w.clock - 86_400_000)): Promise<unknown> => w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by,created_at) VALUES ('studio',$1,'asset',$2,$3,'asset',$4,$5,$6,$7,'演练','user_mei',$8)`, [newId('link'), ...src.split('@'), ...dst.split('@'), relation, requirement, at])
/** Every place text could end up outside the proposal itself. */
export async function traces(w: World, needle: string): Promise<string[]> {
  const tables = (await w.sql(`SELECT c.relname FROM pg_class c WHERE c.relkind='r' AND c.relnamespace='public'::regnamespace`)).map((r) => r.relname)
  const hits = []
  for (const t of tables) if ((await w.sql(`SELECT 1 FROM "${t}" x WHERE position($1 IN x::text)>0 LIMIT 1`, [needle])).length) hits.push(t)
  if (w.logs.some((l) => l.includes(needle))) hits.push('logs')
  if ([...w.objects.map].some(([k, b]) => k.includes(needle) || Buffer.from(b).includes(needle))) hits.push('objects')
  return hits.sort()
}
/** The demo judgment is written for Chinese subtitles in one market. Where a test reviews other work by it, it names no conditions and so holds for all of it, past the rule that a version never changes. */
export const judgeAll = (w: World): Promise<unknown> => w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica;
  UPDATE asset_versions SET applicability='{}' WHERE org_id='studio' AND asset_id='judgment'; END $$`)
