/**
 * What a new text of the person's own does to earlier ones of theirs that were not handed in yet. A later text of the same thing takes the place of the earlier one, also where the
 * person had said yes to that: their yes was for what they saw, and what is changed is shown and agreed to again. Different things never touch each other, and what was handed in stays.
 */
import type { Ctx } from './types.ts'
import { ENDED_NOW } from './execute.ts'
import { sameName } from './util.ts'

/**
 * How an earlier text stands to the new one. `same`: word for word, for the same people, under the same terms. `changed`: the same thing in another form. `kind`: the same title as something of
 * another kind, which is either the correction of that kind or a piece of its own. Null: something else.
 */
export type Relation = 'same' | 'changed' | 'kind' | null
export interface Place { /** From what was stored of the earlier one. */ compare: (earlier: any) => Relation; /** The earlier preview that the caller says this one replaces. */ named?: string | undefined; /** What the person calls the earlier one. */ title: (earlier: any) => string }
/** For the person: what the new one took the place of. `title` is null where they may no longer be allowed to read it. */
export type Replaced = { title: string | null; agreed: boolean }
export interface Placed {
  /** The person said yes to exactly this already, and this connection can still hand it in: nothing new is opened. */
  still: { id: string; digest: string; expires_at: Date; payload: any; preview: any } | null
  /** Ids of all earlier ones whose place the new one has, also over several steps. Stored with it, so that each of them leads on to it. */
  took: string[]
  replaces: Replaced[]
  /** How many were ended by this call. */
  count: number
  /** `yes`: the person had agreed to one of them. */
  how: 'yes' | 'changed' | 'named' | null
  /** Agreed to word for word in another connection of theirs. It stays. */
  elsewhere: boolean
  /** The named one: handed in already, or not there. */
  named: 'sent' | 'nowhere' | null
  /** They wait under the same title as something of another kind, and stay. */
  kinds: string[]
}

/**
 * Ends what the new text takes the place of. Which one that is: the one that is named, or the same thing by `compare`. It is asked of the person and the organization, not of the connection: whoever goes on with
 * something in another agent has changed it all the same. An earlier one of another kind under the same title only loses a yes that was given: while it waits, the person sees both.
 * Call it after everything that may refuse the new text, or in the same transaction, and before any other lock that handing in a text takes.
 */
export async function takePlace(ctx: Ctx, action: string, { compare, named, title }: Place): Promise<Placed> {
  const { tx, user, org, connection, now } = ctx
  await tx.lock(`texts:${org.id}:${user.id}`)               // two new ones at once must not miss each other
  const all = await tx.rows(`SELECT id, payload FROM confirmations WHERE user_id=$1 AND org_id=$2 AND action=$3 AND status IN ('pending','confirmed') AND expires_at>$4`, [user.id, org.id, action, now])
  // Agents often name the first of several, whose place another one took meanwhile.
  const isNamed = (c: Record<string, any>): boolean => named !== undefined && (c['id'] === named || !!c['payload'].took?.includes(named))
  const near = new Map(all.flatMap((c) => { const how = compare(c['payload']); return how || isNamed(c) ? [[c['id'] as string, { how, named: isNamed(c) }] as const] : [] }))
  // Whoever hands one in or says yes holds its row, so afterwards it is either sent or known as agreed to.
  const rows = near.size ? await tx.rows(`SELECT *, connection_id=$2 AS here, connection_id=$2 AND connection_epoch=$3 AND membership_epoch IS NOT DISTINCT FROM $4 AS usable, rights_epoch IS NOT DISTINCT FROM $5 AS readable
    FROM confirmations WHERE id=ANY($1) AND status IN ('pending','confirmed') ORDER BY created_at, id FOR UPDATE`, [[...near.keys()], connection.id, connection.epoch, org.membershipEpoch, org.rightsEpoch]) : []
  const out: Placed = { still: null, took: [], replaces: [], count: 0, how: null, elsewhere: false, named: null, kinds: [] }, ended: string[] = []
  for (const c of rows) {
    const { how, named: byName } = near.get(c['id'])!, agreed = c['status'] === 'confirmed'
    if (how === 'same' && agreed && c['usable']) { out.still = { id: c['id'], digest: c['digest'], expires_at: c['expires_at'], payload: c['payload'], preview: c['readable'] ? c['preview'] : null }; continue }
    if (how === 'same' && agreed && !byName && !c['here']) { out.elsewhere = true; continue }
    if (how === 'kind' && !agreed && !byName) { out.kinds.push(c['id']); continue }
    ended.push(c['id']); out.took.push(...(c['payload'].took ?? []).slice(-50), c['id'])
    // What the person had agreed to before is told until they decide, over however many steps: whoever said yes to this one has read it. The same text once more is nothing to tell.
    if (!agreed) out.replaces.push(...((c['preview']?.replaces ?? []) as Replaced[]).filter((x) => x.agreed).map((x) => (c['readable'] ? x : { ...x, title: null })))
    if (agreed || how !== 'same') out.replaces.push({ title: c['readable'] ? title(c['payload']) : null, agreed })
    out.how = agreed || out.how === 'yes' ? 'yes' : how === 'same' || how === 'changed' ? 'changed' : out.how ?? 'named'
  }
  if (ended.length) await tx.run(`${ENDED_NOW(2)} WHERE id=ANY($1)`, [ended, now])
  out.count = ended.length
  if (named !== undefined && !rows.some((c) => near.get(c['id'])!.named)) out.named = await tx.one(`SELECT 1 FROM confirmations WHERE id=$1 AND user_id=$2 AND org_id=$3 AND action=$4 AND status='consumed'`, [named, user.id, org.id, action]) ? 'sent' : 'nowhere'
  return out
}
/** The one that has taken the place of the confirmation `c` and still waits or is agreed to. */
export const NEWER = `(SELECT n.id FROM confirmations n WHERE n.user_id=c.user_id AND n.org_id=c.org_id AND n.status IN ('pending','confirmed') AND jsonb_exists(n.payload->'took', c.id) LIMIT 1)`

/** A title or a text as people compare them. */
export const alike = (a: unknown, b: unknown): boolean => typeof a === 'string' && typeof b === 'string' && sameName(a, b)
/** What the agent tells the person. Of a title it is said where there is one. */
export const placed = (p: Placed, titled: boolean): string => [
  p.how === 'yes' ? '本人确认过的前一份已由这一份代替，那次确认已作废，没有提交。本人要核对并确认这一份。' : p.how === 'changed' && titled ? '标题和类型相同的前一份预览已由这一份替换，不能再确认。' : p.how ? '前一份预览已由这一份替换，不能再确认。' : '',
  p.elsewhere ? '本人在另一个智能体里已经确认过内容完全相同的一份，那一份保持不变。不需要两份的话，请用 cancel_share 取消这一份。' : '',
  p.named === 'nowhere' ? 'replaces_intent_id 没有指向一份还没提交的预览，所以没有代替任何内容。' : ''].join('')
