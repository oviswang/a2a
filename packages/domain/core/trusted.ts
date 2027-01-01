/**
 * What the trusted web pages may do. The caller here is a browser session that belongs to a
 * person, never a model. No operation in packages/domain/ops may import this file.
 */
import type { Env } from './types.ts'
import { fail, notFound } from './errors.ts'
import type { Tx, Row } from './db.ts'
import { ENDED_BY, ENDED_NOW, lapsed, OWN_TEXTS, OWNERS_ONLY, type Lapsed } from './execute.ts'
import { NEWER } from './place.ts'
import { digestOf, isPrepared, PREPARED_APPROVAL, PREPARED_STEP, SEND_REPLY, sameName, tail } from './util.ts'

export type Decision = 'approve' | 'deny'
export const RIGHTS_CHANGED = '组织内的权限已变化，请回到智能体重新预览。'

/** While an organization lets only owners in, its previews and approvals are closed to everyone else here too. */
const shutOut = async (tx: Tx, userId: string, orgId: string | null): Promise<boolean> => !!orgId && !!await tx.one(
  `SELECT 1 FROM orgs o WHERE o.id=$1 AND o.access_paused AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.org_id=o.id AND m.user_id=$2 AND m.status='active' AND 'owner'=ANY(m.permissions))`, [orgId, userId])

/** An organization's name as this person can tell it apart: anybody may found another one with the same name and invite them. */
const nameOf = async (tx: Tx, userId: string, id: string, name: string): Promise<string> => (
  (await tx.rows(`SELECT o.id, o.name FROM memberships m JOIN orgs o ON o.id=m.org_id WHERE m.user_id=$1 AND m.status='active'`, [userId])).some((o) => o['id'] !== id && sameName(o['name'], name)) ? `${name}（${tail(id)}）` : name)

/** The name the client registered under. It chose that itself. */
const CALLED = `(SELECT r.payload->>'client_name' FROM oauth_store r WHERE r.model='Client' AND r.id=c.client_id) AS called`

/** Rights narrowed since the preview was made: it may show what this person can no longer read, and nothing takes a yes to it any more. What an agent filled in holds no such preview: its page works out everything anew. */
const STALE = `(c.org_id IS NOT NULL AND c.action NOT IN ('${PREPARED_APPROVAL}','${PREPARED_STEP}','${SEND_REPLY}') AND c.rights_epoch IS DISTINCT FROM (SELECT o.rights_epoch FROM orgs o WHERE o.id=c.org_id))`
/** What a page shows of confirmations of this person. */
async function look(tx: Tx, userId: string, where: string, more: unknown[]) {
  const rows = await tx.rows(`SELECT q.*, k.client_kind, k.agent, k.mode, k.called, o.name AS org_name FROM (SELECT c.*, ${STALE} AS stale, ${ENDED_BY} AS ended, CASE WHEN c.status='cancelled' THEN ${NEWER} END AS newer, coalesce(c.org_id, CASE c.action WHEN 'leave_org' THEN c.payload->>'org_id' END) AS about FROM confirmations c WHERE c.user_id=$1 AND ${where}) q
    LEFT JOIN LATERAL (SELECT c.client_kind, c.agent, c.mode, ${CALLED} FROM connections c WHERE c.id=q.connection_id) k ON true LEFT JOIN orgs o ON o.id=q.org_id ORDER BY q.created_at, q.id`, [userId, ...more])
  const out = [], shut = new Map<string | null, boolean>(), names = new Map<string, string>()
  for (const c of rows) {
    const { org_id: place, org_name: name, about } = c
    if (!shut.has(about)) shut.set(about, await shutOut(tx, userId, about))
    if (name && !names.has(place)) names.set(place, await nameOf(tx, userId, place, name))
    const paused = shut.get(about)!
    out.push({ id: c['id'] as string, /** Which organization it is for, to tell what goes to one place from what goes to another. */ place: place as string | null, connection: c['connection_id'] as string, /** Belongs to a connection that always uses one organization: then the yes on the page does it. */ atOnce: c['mode'] === 'single_org', action: c['action'] as string,
      org: names.get(place) ?? null, client: c['client_kind'] as string, called: c['called'] as string | null, agent: c['agent'] as string | null, leaving: c['action'] === 'leave_org' ? c['about'] as string : null, stale: c['stale'] as boolean, paused,
      preview: c['stale'] || paused ? null : c['preview'] as Record<string, unknown> | null, digest: c['digest'] as string, status: c['status'] as string, /** Of a cancelled one: why. */ ended: c['ended'] as Lapsed['why'] | 'taken' | null, /** The one that has its place now. */ newer: c['newer'] as string | null, expiresAt: c['expires_at'] as Date })
  }
  return out
}
export type Confirmation = Awaited<ReturnType<typeof look>>[number]
export const viewConfirmation = (env: Env, userId: string, id: string): Promise<Confirmation> => env.db.tx({ user: userId }, async (tx) => (await look(tx, userId, 'c.id=$2', [id]))[0] ?? notFound())
/**
 * What still waits for this person, the oldest first, from all their connections and organizations: `open` for their yes, or agreed to on the page and not
 * carried out yet, and `over`, what rights changes made unusable, which they can only erase. `kept`: agreed to, and an agent still has to use it. That waits for nobody
 * here, but they can take it back. `gone`: texts of theirs that ended by themselves.
 */
export const viewOpen = (env: Env, userId: string): Promise<{ open: Confirmation[]; over: Confirmation[]; kept: Confirmation[]; gone: Lapsed[] }> => env.db.tx({ user: userId }, async (tx) => {
  // Each kind by itself, and their own texts apart from everything else, so that many of one never hide the other.
  const part = (which: string, texts: boolean) => look(tx, userId, `c.id IN (SELECT c.id FROM confirmations c WHERE c.user_id=$1 AND c.expires_at>$2 AND ${which} AND ${texts ? '' : 'NOT '}c.action=ANY($3) ORDER BY c.created_at, c.id LIMIT 200)`, [env.now(), OWN_TEXTS])
  const some = async (which: string) => [...await part(which, true), ...await part(which, false)]
  const waits = await some(`c.status='pending' AND NOT ${STALE}`), agreed = await some(`c.status='confirmed'`)
  return { open: [...waits.filter((c) => !c.paused), ...agreed.filter((c) => c.atOnce)], over: [...await some(`c.status='pending' AND ${STALE}`), ...waits.filter((c) => c.paused)], kept: agreed.filter((c) => !c.atOnce), gone: await lapsed(tx, userId, env.now()) }
})
/** The title of what was handed in with this confirmation, which is erased by then: a page that is loaded again still says which one it means, while the person has any access there. */
export const handedIn = (env: Env, userId: string, c: Confirmation): Promise<string | null> => env.db.tx({ user: userId, ...(c.place ? { org: c.place } : {}) }, async (tx) => (await shutOut(tx, userId, c.place) ? null
  : (await tx.one(`SELECT s.content->>'title' AS title FROM submissions s JOIN memberships m ON m.org_id=s.org_id AND m.user_id=s.submitter_id AND m.status='active' WHERE s.org_id=$1 AND s.confirmation_id=$2 AND s.submitter_id=$3`, [c.place, c.id, userId]))?.['title'] ?? null))

/** Whether what came of a share works without an approval, and whether whoever looks after it answers for it, for a page that is opened again. */
export const worksAlready = (env: Env, userId: string, c: Confirmation): Promise<{ how: 'in_use' | 'confirmed'; /** The day from which it holds, as it was written, while that is still to come. */ starts: string | null } | null> => env.db.tx({ user: userId, ...(c.place ? { org: c.place } : {}) }, async (tx) => (await tx.one(`SELECT CASE WHEN v.confirmed_by IS NULL THEN 'in_use' ELSE 'confirmed' END AS how, CASE WHEN v.kind='knowledge' AND as_start(v.payload->>'valid_from')>$4 THEN v.payload->>'valid_from' END AS starts FROM submissions s JOIN asset_versions v ON v.org_id=s.org_id AND v.submission_id=s.submission_id WHERE s.org_id=$1 AND s.confirmation_id=$2 AND s.submitter_id=$3 AND v.first_use_at IS NOT NULL`, [c.place, c.id, userId, env.now()])) as { how: 'in_use' | 'confirmed'; starts: string | null } | undefined ?? null)
/** `digest` is what the page displayed; approving anything else is refused. `erase` is no refusal: the agent may prepare it again. */
export async function decideConfirmation(env: Env, userId: string, id: string, decision: Decision | 'erase', digest: string, /** Pressed on the page of a stop that offered an earlier version: whether everybody goes back to it. Without this it stays as the agent asked. */ back?: boolean) {
  return env.db.tx({ user: userId }, async (tx) => {
    const c = await tx.one('SELECT * FROM confirmations WHERE id=$1 FOR UPDATE', [id])
    if (!c) return notFound()
    const takenBack = decision === 'deny' && c['status'] === 'confirmed'           // agreed to, and not carried out yet
    if (c['status'] !== 'pending' && !takenBack) return { status: c['status'] as string }
    if (decision === 'approve' && isPrepared(c['action'])) return fail('CONFLICT', '请在这一项自己的页面上处理。')
    if (!takenBack && c['digest'] !== digest) return fail('CONFLICT', '内容已变化，请重新打开后再核对。')
    if (decision === 'erase') { await tx.run(`${ENDED_NOW(2)} WHERE id=$1`, [id, env.now()]); return { status: 'cancelled' } }
    if (decision === 'deny' || c['expires_at'] <= env.now()) {
      const status = decision === 'deny' ? 'denied' : 'cancelled'                   // whoever agreed too late did not refuse
      await tx.run('UPDATE confirmations SET status=$2, payload=NULL, preview=NULL WHERE id=$1', [id, status])
      return { status }
    }
    await liveAccess(tx, userId, c['connection_id'], c['connection_epoch'], c['org_id'], c['membership_epoch'])
    if (await shutOut(tx, userId, c['org_id'])) return fail('UNAVAILABLE', OWNERS_ONLY)
    // Asked again at this moment, under the lock: the page may have been open for hours. It stays as it is, and its page offers to erase it.
    if (await tx.one(`SELECT 1 FROM confirmations c WHERE c.id=$1 AND ${STALE}`, [id])) return fail('CONFLICT', RIGHTS_CHANGED)
    if (back !== undefined && c['action'] === 'suspend_version') {
      const { go_back_to: _, ...payload } = c['payload'], to = c['preview']?.['恢复版本']
      if (back && !to) return fail('CONFLICT', '内容已变化，请重新打开后再核对。')
      const chosen = back ? { ...payload, go_back_to: to } : payload
      await tx.run('UPDATE confirmations SET payload=$2, digest=$3 WHERE id=$1', [id, JSON.stringify(chosen), digestOf({ action: c['action'], org: c['org_id'], payload: chosen })])
    }
    await tx.run(`UPDATE confirmations SET status='confirmed', confirmed_at=$2 WHERE id=$1`, [id, env.now()])
    return { status: 'confirmed' }
  })
}

/** What was agreed to can only be prepared again: then nobody carries out the old yes later. Returns how it stands, because the agent may have been faster. */
export const endConfirmation = (env: Env, userId: string, id: string): Promise<string> => env.db.tx({ user: userId }, async (tx) => {
  await tx.run(`${ENDED_NOW(2)} WHERE id=$1 AND status='confirmed'`, [id, env.now()])
  return (await tx.one('SELECT status FROM confirmations WHERE id=$1', [id]))!['status']
})

export async function viewBinding(env: Env, userId: string, id: string) {
  return env.db.tx({ user: userId }, async (tx) => {
    const b = await tx.one('SELECT * FROM context_intents WHERE id=$1', [id])
    if (!b) return notFound()
    const org = await tx.one('SELECT name FROM orgs WHERE id=$1', [b['org_id']])
    const conn = await tx.one(`SELECT client_kind, agent, ${CALLED}, auto_lookup_at FROM connections c WHERE id=$1`, [b['connection_id']])
    if (!org) return notFound()
    return { id, place: b['org_id'] as string, org: await nameOf(tx, userId, b['org_id'], org['name']), client: conn?.['client_kind'] as string, called: conn?.['called'] as string | null, agent: conn?.['agent'] as string | null, autoLookup: !!conn?.['auto_lookup_at'], status: b['status'] as string, expiresAt: b['expires_at'] as Date }
  })
}

export async function decideBinding(env: Env, userId: string, id: string, decision: Decision) {
  return env.db.tx({ user: userId }, async (tx) => {
    const b = await tx.one('SELECT * FROM context_intents WHERE id=$1 FOR UPDATE', [id])
    if (!b) return notFound()
    if (b['status'] !== 'pending') return { status: b['status'] as string }
    const status = decision === 'approve' && b['expires_at'] > env.now() ? 'approved' : 'denied'
    if (status === 'approved') await liveAccess(tx, userId, b['connection_id'], null, b['org_id'], null)
    await tx.run('UPDATE context_intents SET status=$2 WHERE id=$1', [id, status])
    return { status }
  })
}

/** The organizations this person belongs to. */
export const listOwnOrgs = (env: Env, userId: string): Promise<Row[]> => env.db.tx({ user: userId }, (tx) =>
  tx.rows(`SELECT o.id, o.name FROM memberships m JOIN orgs o ON o.id=m.org_id WHERE m.user_id=$1 AND m.status='active' ORDER BY o.name, o.id`, [userId]))

async function liveAccess(tx: Tx, userId: string, connectionId: string, connEpoch: number | null, orgId: string | null, memberEpoch: number | null) {
  const c = await tx.one(`SELECT epoch FROM connections WHERE id=$1 AND status='active'`, [connectionId])
  if (!c || (connEpoch !== null && c['epoch'] !== connEpoch)) fail('CONFLICT', '这个连接已断开。')
  if (!orgId) return
  const m = await tx.one(`SELECT epoch FROM memberships WHERE org_id=$1 AND user_id=$2 AND status='active'`, [orgId, userId])
  if (!m || (memberEpoch !== null && m['epoch'] !== memberEpoch)) fail('CONFLICT', '你在该组织的访问已变化。')
}
