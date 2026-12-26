/**
 * What the trusted web pages may do. The caller here is a browser session that belongs to a
 * person, never a model. No operation in packages/domain/ops may import this file.
 */
import type { Env } from './types.ts'
import { fail, notFound } from './errors.ts'
import type { Tx, Row } from './db.ts'
import { OWNERS_ONLY } from './execute.ts'
import { sameName, tail } from './util.ts'

export type Decision = 'approve' | 'deny'

/** While an organization lets only owners in, its previews and approvals are closed to everyone else here too. */
const shutOut = async (tx: Tx, userId: string, orgId: string | null): Promise<boolean> => !!orgId && !!await tx.one(
  `SELECT 1 FROM orgs o WHERE o.id=$1 AND o.access_paused AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.org_id=o.id AND m.user_id=$2 AND m.status='active' AND 'owner'=ANY(m.permissions))`, [orgId, userId])

/** An organization's name as this person can tell it apart: anybody may found another one with the same name and invite them. */
const nameOf = async (tx: Tx, userId: string, id: string, name: string): Promise<string> => (
  (await tx.rows(`SELECT o.id, o.name FROM memberships m JOIN orgs o ON o.id=m.org_id WHERE m.user_id=$1 AND m.status='active'`, [userId])).some((o) => o['id'] !== id && sameName(o['name'], name)) ? `${name}（${tail(id)}）` : name)

/** The name the client registered under. It chose that itself. */
const CALLED = `(SELECT r.payload->>'client_name' FROM oauth_store r WHERE r.model='Client' AND r.id=c.client_id) AS called`

export async function viewConfirmation(env: Env, userId: string, id: string) {
  return env.db.tx({ user: userId }, async (tx) => {
    const c = await tx.one(`SELECT id, org_id, action, preview, digest, status, expires_at, connection_id, rights_epoch, coalesce(org_id, CASE action WHEN 'leave_org' THEN payload->>'org_id' END) AS about FROM confirmations WHERE id=$1`, [id])
    if (!c) return notFound()
    const conn = await tx.one(`SELECT client_kind, agent, mode, ${CALLED} FROM connections c WHERE id=$1`, [c['connection_id']])
    const org = c['org_id'] ? await tx.one('SELECT name, rights_epoch FROM orgs WHERE id=$1', [c['org_id']]) : undefined
    // Rights narrowed since the preview was made: it may show what this person can no longer read.
    const stale = !!c['org_id'] && c['rights_epoch'] !== org?.['rights_epoch'], paused = await shutOut(tx, userId, c['about'])
    return { id, connection: c['connection_id'] as string, /** Belongs to a connection that always uses one organization: then the yes on the page does it. */ atOnce: conn?.['mode'] === 'single_org', action: c['action'] as string, org: org ? await nameOf(tx, userId, c['org_id'], org['name']) : null, client: conn?.['client_kind'] as string, called: conn?.['called'] as string | null, agent: conn?.['agent'] as string | null,
      leaving: c['action'] === 'leave_org' ? c['about'] as string : null, stale, paused, preview: stale || paused ? null : c['preview'] as Record<string, unknown> | null, digest: c['digest'] as string, status: c['status'] as string, expiresAt: c['expires_at'] as Date }
  })
}

/** `digest` is what the page displayed; approving anything else is refused. */
export async function decideConfirmation(env: Env, userId: string, id: string, decision: Decision, digest: string) {
  return env.db.tx({ user: userId }, async (tx) => {
    const c = await tx.one('SELECT * FROM confirmations WHERE id=$1 FOR UPDATE', [id])
    if (!c) return notFound()
    const takenBack = decision === 'deny' && c['status'] === 'confirmed'           // agreed to, and not carried out yet
    if (c['status'] !== 'pending' && !takenBack) return { status: c['status'] as string }
    if (!takenBack && c['digest'] !== digest) return fail('CONFLICT', '内容已变化，请刷新后重新核对。')
    if (decision === 'deny' || c['expires_at'] <= env.now()) {
      const status = decision === 'deny' ? 'denied' : 'cancelled'                   // whoever agreed too late did not refuse
      await tx.run('UPDATE confirmations SET status=$2, payload=NULL, preview=NULL WHERE id=$1', [id, status])
      return { status }
    }
    await liveAccess(tx, userId, c['connection_id'], c['connection_epoch'], c['org_id'], c['membership_epoch'])
    if (await shutOut(tx, userId, c['org_id'])) return fail('UNAVAILABLE', OWNERS_ONLY)
    await tx.run(`UPDATE confirmations SET status='confirmed', confirmed_at=$2 WHERE id=$1`, [id, env.now()])
    return { status: 'confirmed' }
  })
}

/** What was agreed to can only be prepared again: then nobody carries out the old yes later. Returns how it stands, because the agent may have been faster. */
export const endConfirmation = (env: Env, userId: string, id: string): Promise<string> => env.db.tx({ user: userId }, async (tx) => {
  await tx.run(`UPDATE confirmations SET status='cancelled', payload=NULL, preview=NULL WHERE id=$1 AND status='confirmed'`, [id])
  return (await tx.one('SELECT status FROM confirmations WHERE id=$1', [id]))!['status']
})

export async function viewBinding(env: Env, userId: string, id: string) {
  return env.db.tx({ user: userId }, async (tx) => {
    const b = await tx.one('SELECT * FROM context_intents WHERE id=$1', [id])
    if (!b) return notFound()
    const org = await tx.one('SELECT name FROM orgs WHERE id=$1', [b['org_id']])
    const conn = await tx.one(`SELECT client_kind, agent, ${CALLED}, auto_lookup_at FROM connections c WHERE id=$1`, [b['connection_id']])
    if (!org) return notFound()
    return { id, org: await nameOf(tx, userId, b['org_id'], org['name']), client: conn?.['client_kind'] as string, called: conn?.['called'] as string | null, agent: conn?.['agent'] as string | null, autoLookup: !!conn?.['auto_lookup_at'], status: b['status'] as string, expiresAt: b['expires_at'] as Date }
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
