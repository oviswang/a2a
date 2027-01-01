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
import { assetVersion, isKeeper, maintains } from '../access.ts'
import { lockGraph } from '../capabilities/graph.ts'
import { confirmedAs } from './confirmed.ts'
import { keeperConfirms, startUse, usedFirst } from './first-use.ts'
import { input, REF } from './common.ts'
import { readiness } from './share.ts'
import { startsLater, stopVersion } from './stop.ts'

/** The proposal, if it is of a kind that is used first, nobody was asked by name to look at it and this person may decide on it. `confirmed`: they look after it and answer for it, also where it changes what is in use. */
async function proposed(ctx: Ctx, id: string, lock = false): Promise<{ s: Row; confirmed: boolean } | null> {
  const s = await ctx.tx.one(`SELECT * FROM submissions WHERE org_id=app_org() AND submission_id=$1 AND status='submitted'${lock ? ' FOR UPDATE' : ''}`, [id])
  if (!s?.['content']?.payload || s['submitter_id'] !== ctx.user.id && !isKeeper(ctx)) return null
  if (!await ctx.tx.one(`SELECT 1 FROM memberships WHERE org_id=app_org() AND user_id=$1 AND status='active'`, [s['submitter_id']])) return null
  const c = s['content'], { problems, unverified } = await readiness(ctx, { kind: s['kind'], content: c }), own = s['submitter_id'] === ctx.user.id
  const p = { kind: s['kind'] as Kind, audience: s['audience'], regression_refs: s['regression_refs'], asset_id: s['asset_id'], base_revision: s['base_revision'], reviewer_id: s['reviewer_id'], content: c }, found = { ready: !problems.length && !unverified, copy: false, runs: runsUnasked(JSON.stringify([c.payload, c.details])) }
  if (!s['base_revision'] && await usedFirst(ctx, p, found)) return { s, confirmed: false }
  return await keeperConfirms(ctx, { ...p, ...(own && s['approval_first'] ? { review_first: true as const } : {}) }, found) ? { s, confirmed: true } : null
}
/** The same for one that was accepted and never approved. Whatever somebody found wrong with it is for the check to settle. `over`: a contradiction that ends with the same press, and what is stopped then. */
export interface Settled { trait: string; loses: string }
async function accepted(ctx: Ctx, id: string, revision: number, lock = false, over?: Settled): Promise<{ confirmed: boolean } | null> {
  const v = await ctx.tx.one(`SELECT v.*, s.reviewer_id, s.approval_first FROM asset_versions v LEFT JOIN submissions s ON s.org_id=v.org_id AND s.submission_id=v.submission_id WHERE v.org_id=app_org() AND v.asset_id=$1 AND v.revision=$2 AND v.status='candidate' AND v.first_use_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM asset_versions w WHERE w.org_id=v.org_id AND w.asset_id=v.asset_id AND (w.verified_at IS NOT NULL OR w.revision>v.revision))
    AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.org_id=v.org_id AND r.target_type='asset' AND r.target_id=v.asset_id AND r.target_rev=v.revision AND (r.verdict='fail' OR r.hard_failure))
    AND NOT EXISTS (SELECT 1 FROM issues i WHERE i.org_id=v.org_id AND i.target_type='asset' AND i.target_id=v.asset_id AND i.target_rev=v.revision AND i.status<>'closed' AND (i.issue_type<>'conflict' OR i.trait IS DISTINCT FROM $3))${lock ? ' FOR UPDATE OF v' : ''}`, [id, revision, over?.trait ?? null])
  if (!v || v['author_id'] !== ctx.user.id && !isKeeper(ctx) || v['provenance'] === 'unverified') return null
  const { details } = (await ctx.tx.one('SELECT details FROM asset_details WHERE org_id=app_org() AND asset_id=$1 AND revision=$2', [id, revision])) ?? { details: {} }
  const p = { kind: v['kind'] as Kind, audience: v['scope'], asset_id: id, base_revision: 0, reviewer_id: v['reviewer_id'], content: { payload: v['payload'], details, applicability: v['applicability'] } }, found = { ready: true, copy: false, runs: runsUnasked(JSON.stringify([v['payload'], details])) }
  if (await usedFirst(ctx, p, found)) return { confirmed: false }
  return await maintains(ctx, 'asset', id) && await keeperConfirms(ctx, { ...p, ...(v['author_id'] === ctx.user.id && v['approval_first'] ? { review_first: true as const } : {}) }, found, over?.loses) ? { confirmed: true } : null
}
/** Puts such a one in force. Undefined: it still takes a check and an approval. The caller holds the lock of the graph. */
export async function startAccepted(ctx: Ctx, id: string, revision: number): Promise<{ confirmed: boolean } | undefined> {
  const x = await accepted(ctx, id, revision, true); if (!x) return undefined
  await ctx.tx.run(`UPDATE asset_versions SET status='verified', verified_at=$3, first_use_at=$3, confirmed_by=$4 WHERE org_id=app_org() AND asset_id=$1 AND revision=$2`, [id, revision, ctx.now, x.confirmed ? ctx.user.id : null])
  await ctx.audit(x.confirmed ? 'version.confirmed' : 'version.used_first', formatRef(id, revision), { by_page: true })
  return x
}
/** Whether this person could put it in use now, for the page about it: as a new method, or by confirming what they look after. `what`: a proposal by its number, or a version. */
export const mayStart = async (ctx: Ctx, what: { submission: string } | { id: string; revision: number; over?: Settled }): Promise<'first' | 'confirm' | false> => { const x = await ('submission' in what ? proposed(ctx, what.submission) : accepted(ctx, what.id, what.revision, false, what.over)); return x ? x.confirmed ? 'confirm' : 'first' : false }

const start = defineOp<{ ref?: string; submission_id?: string }, unknown>({
  name: 'start_use', title: '把还在等的用起来', scope: 'org', write: true, sensitive: true, page: (i) => (parseRef(String(i['ref'])) ? `version/${i['ref']}` : typeof i['submission_id'] === 'string' && /^\w{1,80}$/.test(i['submission_id']) ? `proposal/${i['submission_id']}` : ''),
  description: 'Use to put in use what still waits for an approval it does not need: an ordinary way of working, by its author or a keeper, or a fact, price or rule, by its maintainer. The person presses once on its page. It is then marked as new, or as confirmed by that one person, not as approved. Give the ref of a version or the submission_id of a proposal. Contracts, promises to customers and restricted content still need an approval.',
  input: input({ ref: REF, submission_id: { type: 'string', maxLength: 80 } }),
  handler: async (ctx, i) => {
    const no = () => fail('PRECONDITION', '这份内容不能这样直接使用，仍然要先检查和批准。')
    if (!i.ref === !i.submission_id) return fail('INVALID', '请只写一项：版本或者提案。')
    let ref: string, confirmed: boolean, own: boolean
    await lockGraph(ctx)
    if (i.submission_id) { const x = await proposed(ctx, i.submission_id, true) ?? no(); ({ confirmed } = x); own = x.s['submitter_id'] === ctx.user.id; ref = formatRef(x.s['asset_id'], (await startUse(ctx, x.s, confirmed))['result_revision'])
      // The colleague who sent it said that the one before is wrong. Whoever looks after both read that and takes it on, so those who worked with it hear of it, as when the keeper corrects it alone.
      const why = x.s['content'].stops_base, was = why && !startsLater(ctx, x.s['kind'], x.s['content'].payload) && confirmed && isKeeper(ctx) && await ctx.tx.one(`SELECT 1 FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 AND status='verified' FOR UPDATE`, [x.s['asset_id'], x.s['base_revision']])
      if (was) await stopVersion(ctx, x.s['asset_id'], x.s['base_revision'], 'wrong_content', { ...why, swapped: true })
    } else {
      const at = parseRef(i.ref!) ?? notFound()
      own = (await assetVersion(ctx, at.id, at.revision, 'can_see'))['author_id'] === ctx.user.id;
      ({ confirmed } = await startAccepted(ctx, at.id, at.revision) ?? no())
      ref = i.ref!
    }
    return { ref, status: 'in_use', confirmed, notice: confirmed ? `已经生效。同事会看到：${confirmedAs(own)}` : '同事现在就能用。它标为新方法，还没有经过验证。' }
  },
})
export const startOps: Op[] = [start]
