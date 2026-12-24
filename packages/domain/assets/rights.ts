/** Licenses, per-person grants and immediate suspension. Narrowing works from the same transaction on. */
import { defineOp, type Ctx, type Op } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { newId } from '#core/util.ts'
import { accessParams, assetVersion, rightsNarrowed } from '../access.ts'
import { refuseUnsafe } from './checks.ts'
import { REF, activeMember, array, fixedRef, input, text } from './common.ts'

const CAN = ['can_read', 'can_modify', 'can_download', 'can_export'] as const
const WHEN = { type: ['string', 'null'], format: 'date-time', description: 'With a time zone. null means no end.' }
interface License { action: 'create' | 'update' | 'revoke'; license_id: string; label?: string; purposes?: string[]; can_read?: boolean; can_modify?: boolean; can_download?: boolean; can_export?: boolean; valid_from?: string; valid_until?: string | null; expected_epoch?: number }
const shown = (l: Row) => ({ license_id: l['license_id'], label: l['label'], purposes: l['purposes'], ...Object.fromEntries(CAN.map((k) => [k, l[k]])), valid_from: l['valid_from'], valid_until: l['valid_until'], epoch: l['epoch'], status: l['status'] })

const license = defineOp<License, unknown>({
  name: 'manage_license', title: '管理许可', scope: 'org', allow: ['owner'], sensitive: true, write: true, allowWhenPaused: true,
  description: 'Use when an owner creates, changes or revokes a license that assets are shared under. Everything not granted is refused. Narrowing or revoking applies at once to every version under the license, and invalidates finished exports; a revoked license cannot be revived. Returns the license as it now stands. Copies people already read cannot be recalled.',
  input: input({ action: { enum: ['create', 'update', 'revoke'] }, license_id: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,79}$' }, label: text(120), purposes: array(text(80)), ...Object.fromEntries(CAN.map((k) => [k, { type: 'boolean' }])),
    valid_from: { type: 'string', format: 'date-time' }, valid_until: WHEN, expected_epoch: { type: 'integer', minimum: 1 } }, ['action', 'license_id']),
  handler: async (ctx, i) => {
    if (i.action !== 'revoke' && (await ctx.tx.one('SELECT writes_paused FROM orgs WHERE id=$1', [ctx.org.id]))!['writes_paused']) return fail('UNAVAILABLE', '组织已暂停写入。')
    refuseUnsafe(ctx, { purpose: [i.label ?? '', ...(i.purposes ?? [])] })
    await ctx.tx.lock(`license:${ctx.org.id}:${i.license_id}`)
    const old = await ctx.tx.one('SELECT * FROM licenses WHERE org_id=$1 AND license_id=$2 FOR UPDATE', [ctx.org.id, i.license_id])
    if (i.action === 'create') {
      if (old) return fail('CONFLICT', '这个许可编号已经存在。')
      if (!i.label || !i.purposes?.length) return fail('INVALID', '新许可需要名称和用途。')
    } else if (!old) return notFound()
    if (old && i.expected_epoch !== undefined && i.expected_epoch !== old['epoch']) return fail('CONFLICT', '许可已有变化，请重新查看。')
    if (old?.['status'] === 'revoked') return i.action === 'revoke' ? shown(old) : fail('CONFLICT', '许可已撤销，请新建一份。')
    if (i.action === 'revoke') {
      const r = await ctx.tx.one(`UPDATE licenses SET status='revoked', epoch=epoch+1 WHERE org_id=$1 AND license_id=$2 RETURNING *`, [ctx.org.id, i.license_id])
      return narrowed(ctx, r!, 'license_revoked')
    }
    const next = { label: i.label ?? old?.['label'], purposes: i.purposes ?? old?.['purposes'], from: i.valid_from ? new Date(i.valid_from) : old?.['valid_from'] ?? ctx.now, until: i.valid_until === undefined ? old?.['valid_until'] ?? null : i.valid_until && new Date(i.valid_until) }
    if (next.until && next.until <= next.from) return fail('INVALID', '结束时间必须晚于开始时间。')
    const can = CAN.map((k) => i[k] ?? old?.[k] ?? false)
    const r = await ctx.tx.one(
      `INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,valid_until,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (org_id,license_id) DO UPDATE SET label=excluded.label, purposes=excluded.purposes, can_read=excluded.can_read, can_modify=excluded.can_modify, can_download=excluded.can_download, can_export=excluded.can_export,
         valid_from=excluded.valid_from, valid_until=excluded.valid_until, epoch=licenses.epoch+1 RETURNING *`,
      [ctx.org.id, i.license_id, next.label, next.purposes, ...can, next.from, next.until, ctx.user.id, ctx.now])
    const tighter = old && (CAN.some((k, n) => old[k] && !can[n]) || old['purposes'].some((p: string) => !next.purposes.includes(p)) || next.from > old['valid_from'] || (next.until && (!old['valid_until'] || next.until < old['valid_until'])))
    return tighter ? narrowed(ctx, r!, 'license_narrowed') : (await ctx.audit(old ? 'license.updated' : 'license.created', `license:${i.license_id}`), shown(r!))
  },
})
async function narrowed(ctx: Ctx, l: Row, cause: string) {
  await rightsNarrowed(ctx, cause, `license:${l['license_id']}`)
  await ctx.audit(cause.replace('_', '.'), `license:${l['license_id']}`)
  return shown(l)
}

/** A keeper may grant on what they can see or maintain; an owner also on what no active maintainer is left for. */
async function grantable(ctx: Ctx, assetId: string, revision: number | null): Promise<Row> {
  return (await ctx.tx.one(
    `SELECT s.asset_id FROM assets s WHERE s.org_id=app_org() AND s.asset_id=$4 AND ($5::int IS NULL OR EXISTS (SELECT 1 FROM asset_versions v WHERE v.org_id=s.org_id AND v.asset_id=s.asset_id AND v.revision=$5)) AND (
       EXISTS (SELECT 1 FROM asset_access($1,$2,$3) a WHERE a.asset_id=s.asset_id AND a.can_see AND ($5::int IS NULL OR a.revision=$5)) OR s.maintainer_id=$1
       OR ($6 AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.org_id=s.org_id AND m.user_id=s.maintainer_id AND m.status='active')))`,
    [...accessParams(ctx), assetId, revision, ctx.org.permissions.has('owner')])) ?? notFound()
}

interface Grant { asset_id: string; revision?: number; user_id: string; actions: string[]; purpose: string; valid_until?: string }
const grant = defineOp<Grant, unknown>({
  name: 'grant_access', title: '授予访问权限', scope: 'org', allow: ['maintainer', 'owner'], sensitive: true, write: true,
  description: 'Use when a maintainer wants to let one member read, download or review a restricted asset. The maintainer confirms on the trusted page. Each action is separate: read does not include download. Without revision it covers all revisions, including future ones. Returns grant_id. It does not change the license, which still applies.',
  input: input({ asset_id: text(80), revision: { type: 'integer', minimum: 1 }, user_id: text(100), actions: { ...array({ enum: ['read', 'download', 'review'] }, 3), minItems: 1 }, purpose: text(200), valid_until: { type: 'string', format: 'date-time' } }, ['asset_id', 'user_id', 'actions', 'purpose']),
  confirm: async (ctx, i) => {
    refuseUnsafe(ctx, { purpose: i.purpose })
    await grantable(ctx, i.asset_id, i.revision ?? null)
    const m = await activeMember(ctx, i.user_id)
    if (i.valid_until && new Date(i.valid_until) <= ctx.now) return fail('INVALID', '结束时间必须在将来。')
    return { preview: { asset_id: i.asset_id, revision: i.revision ?? null, member: m['alias'], actions: i.actions, purpose: i.purpose, valid_until: i.valid_until ?? null } }
  },
  handler: async (ctx, i) => {
    await grantable(ctx, i.asset_id, i.revision ?? null); await activeMember(ctx, i.user_id)
    const id = newId('grant')
    await ctx.tx.run('INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,valid_until,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [ctx.org.id, id, i.asset_id, i.revision ?? null, i.user_id, i.actions, i.purpose, i.valid_until ?? null, ctx.user.id, ctx.now])
    await ctx.audit('grant.created', `asset:${i.asset_id}`, { grant: id, user: i.user_id, actions: i.actions })
    return { grant_id: id, asset_id: i.asset_id, revision: i.revision ?? null, user_id: i.user_id, actions: i.actions }
  },
})

const revoke = defineOp<{ grant_id?: string; asset_id?: string; user_id?: string }, unknown>({
  name: 'revoke_access', title: '收回访问权限', scope: 'org', allow: ['maintainer', 'owner'], sensitive: true, write: true, allowWhenPaused: true,
  description: 'Use when a maintainer takes access to a restricted asset away from a member. Give grant_id, or asset_id with user_id to end every grant that person has on it. Works at once, also for links, downloads and finished exports. What was already read cannot be recalled.',
  input: { ...input({ grant_id: text(80), asset_id: text(80), user_id: text(100) }), oneOf: [{ required: ['grant_id'] }, { required: ['asset_id', 'user_id'] }] },
  handler: async (ctx, i) => {
    const rows = await ctx.tx.rows(`SELECT grant_id, asset_id, status FROM grants WHERE org_id=$1 AND ($2::text IS NULL OR grant_id=$2) AND ($3::text IS NULL OR (asset_id=$3 AND user_id=$4)) FOR UPDATE`, [ctx.org.id, i.grant_id ?? null, i.asset_id ?? null, i.user_id ?? null])
    if (!rows.length) return notFound()
    const live = rows.filter((r) => r['status'] === 'active').map((r) => r['grant_id'])
    if (live.length) {
      await ctx.tx.run(`UPDATE grants SET status='revoked', epoch=epoch+1 WHERE org_id=$1 AND grant_id=ANY($2)`, [ctx.org.id, live])
      await rightsNarrowed(ctx, 'grant_revoked', `asset:${rows[0]!['asset_id']}`)
      await ctx.audit('grant.revoked', `asset:${rows[0]!['asset_id']}`, { grants: live })
    }
    return { grant_ids: rows.map((r) => r['grant_id']), status: 'revoked' }
  },
})

const suspend = defineOp<{ ref: string; reason: string }, unknown>({
  name: 'suspend_version', title: '立即停用一个版本', scope: 'org', allow: ['maintainer', 'owner'], write: true, allowWhenPaused: true,
  description: 'Use when a maintainer finds a serious problem and a version must stop being read, suggested or used right now. Takes effect at once for everyone, including running tasks. Bringing it back needs a new review; no other version is promoted in its place.',
  input: input({ ref: REF, reason: { enum: ['critical_failure', 'rights_problem', 'wrong_content', 'leaked_content', 'other'] } }, ['ref', 'reason']),
  handler: async (ctx, i) => {
    const { id, revision } = fixedRef(i.ref), v = await assetVersion(ctx, id, revision, 'can_see')
    if (v['status'] === 'suspended') return { ref: i.ref, status: 'suspended' }
    if (!['candidate', 'verified'].includes(v['status'])) return fail('CONFLICT', '这个版本已经不在使用中。')
    await ctx.tx.run(`UPDATE asset_versions SET status='suspended' WHERE org_id=$1 AND asset_id=$2 AND revision=$3`, [ctx.org.id, id, revision])
    await rightsNarrowed(ctx, 'version_suspended', i.ref)
    await ctx.audit('version.suspended', i.ref, { reason: i.reason })
    return { ref: i.ref, status: 'suspended' }
  },
})
export const rightsOps: Op[] = [license, grant, revoke, suspend]
