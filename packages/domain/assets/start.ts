/**
 * Ordinary methods that still wait, from before methods were used first or because somebody wished for a look: their author or a maintainer puts them
 * in use with one press on a page. They then stand where every new method stands: marked as new, proven by use, held by one word against them.
 */
import { defineOp, type Ctx, type Op } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { formatRef, parseRef } from '#core/util.ts'
import type { Kind } from '#contracts/kinds.ts'
import { runsUnasked } from '#contracts/content-checks.mjs'
import { assetVersion, isKeeper } from '../access.ts'
import { lockGraph } from '../capabilities/graph.ts'
import { startUse, usedFirst } from './first-use.ts'
import { input, REF } from './common.ts'
import { readiness } from './share.ts'

/** The proposal, if it is of a kind that is used first, nobody was asked by name to look at it, nothing of its asset is in use and this person may decide on it. */
async function proposed(ctx: Ctx, id: string, lock = false): Promise<Row | null> {
  const s = await ctx.tx.one(`SELECT * FROM submissions WHERE org_id=app_org() AND submission_id=$1 AND status='submitted'${lock ? ' FOR UPDATE' : ''}`, [id])
  if (!s?.['content']?.payload || s['base_revision'] || s['submitter_id'] !== ctx.user.id && !isKeeper(ctx)) return null
  if (!await ctx.tx.one(`SELECT 1 FROM memberships WHERE org_id=app_org() AND user_id=$1 AND status='active'`, [s['submitter_id']])) return null
  const c = s['content'], { problems, unverified } = await readiness(ctx, { kind: s['kind'], content: c })
  return await usedFirst(ctx, { kind: s['kind'], audience: s['audience'], asset_id: s['asset_id'], base_revision: 0, reviewer_id: s['reviewer_id'], content: c }, { ready: !problems.length && !unverified, copy: false, runs: runsUnasked(JSON.stringify([c.payload, c.details])) }) ? s : null
}
/** The same for one that was accepted and never approved. Whatever somebody found wrong with it is for the check to settle. */
async function accepted(ctx: Ctx, id: string, revision: number, lock = false): Promise<boolean> {
  const v = await ctx.tx.one(`SELECT v.*, s.reviewer_id FROM asset_versions v LEFT JOIN submissions s ON s.org_id=v.org_id AND s.submission_id=v.submission_id WHERE v.org_id=app_org() AND v.asset_id=$1 AND v.revision=$2 AND v.status='candidate' AND v.first_use_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM asset_versions w WHERE w.org_id=v.org_id AND w.asset_id=v.asset_id AND (w.verified_at IS NOT NULL OR w.revision>v.revision))
    AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.org_id=v.org_id AND r.target_type='asset' AND r.target_id=v.asset_id AND r.target_rev=v.revision AND (r.verdict='fail' OR r.hard_failure))
    AND NOT EXISTS (SELECT 1 FROM issues i WHERE i.org_id=v.org_id AND i.target_type='asset' AND i.target_id=v.asset_id AND i.target_rev=v.revision AND i.status<>'closed')${lock ? ' FOR UPDATE OF v' : ''}`, [id, revision])
  if (!v || v['author_id'] !== ctx.user.id && !isKeeper(ctx) || v['provenance'] === 'unverified') return false
  const { details } = (await ctx.tx.one('SELECT details FROM asset_details WHERE org_id=app_org() AND asset_id=$1 AND revision=$2', [id, revision])) ?? { details: {} }
  return usedFirst(ctx, { kind: v['kind'] as Kind, audience: v['scope'], asset_id: id, base_revision: 0, reviewer_id: v['reviewer_id'], content: { payload: v['payload'], details } }, { ready: true, copy: false, runs: runsUnasked(JSON.stringify([v['payload'], details])) })
}
/** Whether this person could put it in use now, for the page about it. `what`: a proposal by its number, or a version. */
export const mayStart = async (ctx: Ctx, what: { submission: string } | { id: string; revision: number }): Promise<boolean> => ('submission' in what ? !!await proposed(ctx, what.submission) : accepted(ctx, what.id, what.revision))

const start = defineOp<{ ref?: string; submission_id?: string }, unknown>({
  name: 'start_use', title: '把还在等的用起来', scope: 'org', write: true, sensitive: true, page: (i) => (parseRef(String(i['ref'])) ? `version/${i['ref']}` : typeof i['submission_id'] === 'string' && /^\w{1,80}$/.test(i['submission_id']) ? `proposal/${i['submission_id']}` : ''),
  description: 'Use to put in use what still waits for an approval it does not need: an ordinary way of working. Its author or a keeper may. The person presses once on its page. It is then marked as new and proven by use, not approved. Give the ref of a version or the submission_id of a proposal. Rules, prices, contracts, restricted content and changes to an approved method still need an approval.',
  input: input({ ref: REF, submission_id: { type: 'string', maxLength: 80 } }),
  handler: async (ctx, i) => {
    const no = () => fail('PRECONDITION', '这份内容不能这样直接使用，仍然要先检查和批准。')
    if (!i.ref === !i.submission_id) return fail('INVALID', '请只写一项：版本或者提案。')
    let ref: string
    await lockGraph(ctx)
    if (i.submission_id) { const s = await proposed(ctx, i.submission_id, true) ?? no(); ref = formatRef(s['asset_id'], (await startUse(ctx, s))['result_revision']) } else {
      const at = parseRef(i.ref!) ?? notFound()
      await assetVersion(ctx, at.id, at.revision, 'can_see')
      if (!await accepted(ctx, at.id, at.revision, true)) return no()
      await ctx.tx.run(`UPDATE asset_versions SET status='verified', verified_at=$3, first_use_at=$3 WHERE org_id=app_org() AND asset_id=$1 AND revision=$2`, [at.id, at.revision, ctx.now])
      await ctx.audit('version.used_first', i.ref!, { by_page: true })
      ref = i.ref!
    }
    return { ref, status: 'in_use', notice: '同事现在就能用。它标为新方法，还没有经过验证。' }
  },
})
export const startOps: Op[] = [start]
