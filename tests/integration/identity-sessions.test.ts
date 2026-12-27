import test from 'node:test'
import assert from 'node:assert/strict'
import { rejects, Session, world, type World } from '../harness.ts'
import { decideBinding, decideConfirmation, viewBinding, viewConfirmation } from '#core/trusted.ts'
import { issueTicket, redeemDownload } from '#domain/downloads.ts'
import { drainOutbox } from '#domain/worker.ts'
import { newSecret, sha256 } from '#core/util.ts'
import { challengeFor, contextTokenFor } from '#ops/identity.ts'

const conns = (s: Session) => s.principal.connectionId
/** What the Companion does: select, person approves, redeem, derive the handle locally. */
async function bind(w: World, client: Session, org_id: string) {
  const s = new Session(w, client.user, { userId: client.principal.userId, connectionId: conns(client) })       // a new window holds no handle yet
  const verifier = newSecret(), sel = await s.call('select_org', { org_id, challenge: challengeFor(verifier) })
  await decideBinding(w.env, s.user, sel.binding_id, 'approve')
  const redeemed = await s.call('redeem_context', { binding_id: sel.binding_id, verifier })
  const window = new Session(w, s.user, { ...s.principal, contextToken: contextTokenFor(sel.binding_id, verifier) })
  return { window, verifier, sel, redeemed }
}

test('binding protocol: approve, redeem once, and the handle never appears on the server side of the answer', async () => {
  const w = await world(), lin = await w.connect('lin'), verifier = newSecret()
  const sel = await lin.call('select_org', { org_id: 'studio', challenge: challengeFor(verifier) })
  assert.equal(sel.status, 'approval_required'); assert.equal(sel.approve_url, `https://a2a.test/bind/${sel.binding_id}`)
  const redeem = (v = verifier, key = 'r1', s = lin) => s.call('redeem_context', { binding_id: sel.binding_id, verifier: v }, { idempotencyKey: key })
  assert.equal((await lin.call('context_status', { binding_id: sel.binding_id })).status, 'pending')
  await rejects(redeem(), 'CONFIRMATION_REQUIRED')
  await rejects(viewBinding(w.env, 'user_mei', sel.binding_id), 'NOT_FOUND')
  await decideBinding(w.env, 'user_lin', sel.binding_id, 'approve')
  assert.equal((await lin.call('context_status', { binding_id: sel.binding_id })).status, 'approved')
  await rejects(redeem(newSecret()), 'NOT_FOUND')
  await rejects(redeem(verifier, 'r1', await w.connect('lin', 'codex')), 'NOT_FOUND')

  const first = await redeem(), replay = await redeem()
  assert.deepEqual(Object.keys(first).sort(), ['expires_at', 'org_id', 'org_name']); assert.deepEqual(replay, first)
  await rejects(redeem(verifier, 'r2'), 'CONFLICT')
  const token = contextTokenFor(sel.binding_id, verifier)
  assert.match(token, /^[A-Za-z0-9_-]{43}$/)
  assert.deepEqual((await w.sql('SELECT token_hash FROM contexts')).map((c) => c.token_hash), [sha256(token)])
  const stored = JSON.stringify([await w.sql('SELECT * FROM idempotency'), await w.sql('SELECT * FROM audit_log'), await w.sql('SELECT * FROM context_intents'), await w.sql('SELECT * FROM contexts'), w.logs])
  assert(!stored.includes(token) && !stored.includes(verifier))
  const window = new Session(w, 'user_lin', { ...lin.principal, contextToken: token })
  assert.equal((await window.call('list_members')).org_name, '工作室（演示）')
  w.advance(8 * 60)
  await rejects(window.call('list_members'), 'ORG_NOT_SELECTED')
})

test('binding protocol: denied, expired and concurrent redemption', async () => {
  const w = await world(), lin = await w.connect('lin'), v = newSecret(), select = () => lin.call('select_org', { org_id: 'studio', challenge: challengeFor(v) })
  const denied = await select(); await decideBinding(w.env, 'user_lin', denied.binding_id, 'deny')
  await rejects(lin.call('redeem_context', { binding_id: denied.binding_id, verifier: v }), 'CONFLICT')
  const late = await select(); await decideBinding(w.env, 'user_lin', late.binding_id, 'approve'); w.advance(10)
  assert.equal((await lin.call('context_status', { binding_id: late.binding_id })).status, 'expired')
  await rejects(lin.call('redeem_context', { binding_id: late.binding_id, verifier: v }), 'CONFLICT')
  const once = await select(); await decideBinding(w.env, 'user_lin', once.binding_id, 'approve')
  const r = await Promise.allSettled(Array.from({ length: 6 }, () => lin.call('redeem_context', { binding_id: once.binding_id, verifier: v })))
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1)
  assert.equal((await w.sql('SELECT 1 FROM contexts')).length, 1)
  await rejects(lin.call('select_org', { org_id: 'studio' }), 'UNTRUSTED_SESSION')
})

test('changing org needs a new session; a single-org connection is fixed', async () => {
  const w = await world(), lin = await w.connect('lin'), { window } = await bind(w, lin, 'studio')
  const again = (org_id: string) => window.call('select_org', { org_id, challenge: challengeFor(newSecret()) })
  await rejects(again('guild'), 'NEW_SESSION_REQUIRED')
  assert.equal((await again('studio')).status, 'approval_required')
  await window.call('close_context')
  assert.equal((await again('guild')).status, 'approval_required')

  const fixed = await w.connect('lin', 'chatgpt', { singleOrg: 'studio' })
  assert.equal((await fixed.call('select_org', { org_id: 'studio' })).status, 'already_bound')
  assert.match((await rejects(fixed.call('select_org', { org_id: 'guild' }), 'NEW_SESSION_REQUIRED')).message, /固定/)
  assert.deepEqual((await fixed.call('whoami')).connection.fixed_org, { org_id: 'studio', name: '工作室（演示）' })
  assert.equal((await fixed.call('close_context')).status, 'fixed_binding')
  assert.equal((await fixed.call('list_members')).org_name, '工作室（演示）')
})

test('closing one window cancels its own confirmations and leaves the other window of the same client alone', async () => {
  const w = await world(), mei = await w.connect('mei'), { window: a } = await bind(w, mei, 'studio'), { window: b } = await bind(w, mei, 'studio')
  const [mine, other] = [await a.call('invite_member', { email: 'a@demo.invalid' }), await b.call('invite_member', { email: 'b@demo.invalid' })]
  assert.deepEqual([(await a.call('whoami')).session_org.org_id, (await mei.call('whoami')).session_org], ['studio', null])
  await b.approve(other.intent_id); await a.call('close_context')
  assert.equal((await w.sql('SELECT status FROM confirmations WHERE id=$1', [mine.intent_id]))[0].status, 'cancelled')
  assert.equal((await b.call('invite_member', {}, { intentId: other.intent_id })).status, 'pending')
})

test('closing a session drops the temporary download links requested through that client in that org, and no others', async () => {
  const w = await world(), mei = await w.connect('mei'), { window } = await bind(w, mei, 'studio'), soon = new Date(w.clock.getTime() + 300_000)
  for (const [id, connection] of [['mine', conns(mei)], ['elsewhere', 'conn_other']]) {
    await w.sql(`INSERT INTO exports(org_id,export_id,requested_by,connection_id,scope,rights_epoch,membership_epoch,expires_at) VALUES ('studio',$1,'user_mei',$2,'{}',1,1,$3)`, [id, connection, soon])
    await w.sql(`INSERT INTO download_tickets(org_id,ticket_hash,export_id,user_id,expires_at) VALUES ('studio',$1,$1,'user_mei',$2)`, [id, soon])
  }
  await window.call('close_context')
  assert.deepEqual(await w.sql('SELECT export_id FROM download_tickets WHERE expires_at>$1', [w.clock]), [{ export_id: 'elsewhere' }])
})

test('[S03] after switching, the old page cursor and the old confirmation fail for reading and writing alike', async () => {
  const w = await world()
  for (const n of ['ana', 'bo']) await w.join(n, 'studio')
  await w.join('ana', 'guild'); await w.join('mei', 'guild', ['member', 'owner'])
  const mei = await w.connect('mei'), { window: old } = await bind(w, mei, 'studio')
  const page = await old.raw('list_members', { limit: 2 })
  assert.deepEqual(page.data.members.map((m: any) => m.alias), ['ana', 'bo'])
  assert.deepEqual((await old.call('list_members', { limit: 2, cursor: page.next_cursor })).members.map((m: any) => m.alias), ['lin', 'mei'], 'the cursor works before switching')
  const search = await old.raw('search_assets', { limit: 1 }), more = { limit: 1, cursor: search.next_cursor }
  assert(search.next_cursor); await old.call('search_assets', more)
  const approved = await old.call('invite_member', { email: 'x@demo.invalid' }); await old.approve(approved.intent_id)
  const pending = await old.call('invite_member', { email: 'y@demo.invalid' })
  const elsewhere = await (await w.session('mei', 'codex', 'studio')).call('invite_member', { email: 'z@demo.invalid' })

  assert.equal((await old.call('close_context')).status, 'closed')
  await rejects(old.call('close_context'), 'ORG_NOT_SELECTED')
  const { window: next } = await bind(w, mei, 'guild'), { window: reopened } = await bind(w, mei, 'studio')
  assert.notEqual((await w.sql(`SELECT closed_at FROM contexts WHERE token_hash=$1`, [sha256(old.principal.contextToken!)]))[0].closed_at, null)
  await rejects(old.call('list_members', { cursor: page.next_cursor }), 'ORG_NOT_SELECTED')
  for (const intentId of [approved.intent_id, pending.intent_id]) {
    await rejects(old.call('invite_member', {}, { intentId }), 'ORG_NOT_SELECTED')
    await rejects(next.call('invite_member', {}, { intentId }), 'NOT_FOUND')
    await rejects(reopened.call('invite_member', {}, { intentId }), 'CONFLICT')
  }
  for (const s of [next, reopened]) await rejects(s.call('list_members', { cursor: page.next_cursor }), 'INVALID')
  await rejects(old.call('search_assets', more), 'ORG_NOT_SELECTED')
  for (const s of [next, reopened]) await rejects(s.call('search_assets', more), 'INVALID')
  assert.deepEqual(await w.sql('SELECT 1 FROM invitations'), [])
  assert.deepEqual((await w.sql(`SELECT status FROM confirmations WHERE id=$1`, [elsewhere.intent_id]))[0].status, 'pending', 'another client is not affected')
  await rejects(next.call('list_members', { cursor: 'bm90LWEtY3Vyc29y' }), 'INVALID')
})

test('[R01] revoking one connection ends all of its sessions while the person\'s other connections continue', async () => {
  const w = await world(), claude = await w.connect('lin', 'claude_code'), codex = await w.session('lin', 'codex', 'studio')
  const { window: a } = await bind(w, claude, 'studio'), { window: b } = await bind(w, claude, 'guild')
  await b.call('list_members')
  const pending = await b.call('invite_member', { email: 'x@demo.invalid' }); await b.approve(pending.intent_id)
  const v = newSecret(), half = await claude.call('select_org', { org_id: 'studio', challenge: challengeFor(v) }); await decideBinding(w.env, 'user_lin', half.binding_id, 'approve')
  await w.sql(`UPDATE connections SET grant_id='grant-1' WHERE id=$1`, [conns(claude)])
  await w.sql(`INSERT INTO oauth_store(model,id,payload,grant_id) VALUES ('RefreshToken','t1','{}','grant-1'),('Grant','grant-1','{}',NULL),('RefreshToken','t2','{}','grant-2')`)

  assert.equal((await codex.call('revoke_connection', { connection_id: conns(claude) })).status, 'revoked')
  assert.equal((await codex.call('revoke_connection', { connection_id: conns(claude) })).status, 'revoked', 'repeating is harmless')
  for (const s of [a, b]) await rejects(s.call('list_members'), 'UNAUTHENTICATED')
  await rejects(claude.call('list_orgs'), 'UNAUTHENTICATED')
  await rejects(claude.call('redeem_context', { binding_id: half.binding_id, verifier: v }), 'UNAUTHENTICATED')
  await rejects(b.call('invite_member', {}, { intentId: pending.intent_id }), 'UNAUTHENTICATED')
  assert.deepEqual(await w.sql('SELECT count(*)::int AS n FROM contexts WHERE connection_id=$1 AND closed_at IS NULL', [conns(claude)]), [{ n: 0 }])
  assert.equal((await w.sql('SELECT status FROM confirmations WHERE id=$1', [pending.intent_id]))[0].status, 'cancelled')
  assert.deepEqual((await w.sql('SELECT id FROM oauth_store')).map((r) => r.id), ['t2'])

  assert.equal((await codex.call('list_members')).org_name, '工作室（演示）')
  const { window } = await bind(w, codex, 'guild')
  assert.equal((await window.call('list_members')).org_name, '行业协会（演示）')
  assert.deepEqual((await codex.call('list_connections')).connections.map((c: any) => c.connection_id), [conns(codex)])
})

test('[R03] someone who rejoins gets a new epoch, and their old sessions, confirmations and links stay dead', async () => {
  const w = await world(); await w.join('ana', 'studio', ['member', 'owner'])
  const ana = await w.connect('ana'), mei = await w.session('mei', 'claude_code', 'studio')
  const { window: old } = await bind(w, ana, 'studio'), fixed = await w.connect('ana', 'other', { singleOrg: 'studio' })
  await fixed.call('list_members')
  const approved = await old.call('invite_member', { email: 'x@demo.invalid' }); await old.approve(approved.intent_id)
  const pending = await old.call('invite_member', { email: 'y@demo.invalid' })
  const v = newSecret(), select = async () => (await ana.call('select_org', { org_id: 'studio', challenge: challengeFor(v) })).binding_id
  const openLink = await select(), approvedLink = await select(); await decideBinding(w.env, 'user_ana', approvedLink, 'approve')
  const { next_cursor } = await old.raw('list_members', { limit: 1 })
  const { export_id } = await old.confirmed('request_export', { scope: 'all' }); await drainOutbox(w.env)
  const { ticket } = await issueTicket(w.env, 'user_ana', export_id)
  // Two invitations: the second, open one must not survive the departure.
  const spare = await mei.confirmed('invite_member', { email: 'ana@demo.invalid' })
  const epoch = async () => (await w.sql(`SELECT epoch FROM memberships WHERE org_id='studio' AND user_id='user_ana'`))[0].epoch, before = await epoch()

  await ana.confirmed('leave_org', { org_id: 'studio' })
  await rejects(ana.call('accept_invite', { invitation_id: spare.invitation_id }), 'CONFLICT')
  const again = await mei.confirmed('invite_member', { user_id: 'user_ana', permissions: ['owner'] })
  await ana.confirmed('accept_invite', { invitation_id: again.invitation_id })
  assert(await epoch() > before)
  assert.equal((await w.sql(`SELECT 1 FROM memberships WHERE org_id='studio' AND user_id='user_ana'`)).length, 1)

  const { window: fresh } = await bind(w, ana, 'studio')
  await rejects(old.call('list_members'), 'ORG_NOT_SELECTED')
  await rejects(fixed.call('list_members'), 'ORG_NOT_SELECTED')
  for (const intentId of [approved.intent_id, pending.intent_id]) {
    await rejects(old.call('invite_member', {}, { intentId }), 'ORG_NOT_SELECTED')
    await rejects(fresh.call('invite_member', {}, { intentId }), 'CONFIRMATION_REQUIRED')
  }
  // The old confirmation page approves nothing any more, and neither the old download link nor its page hands out the file.
  const { digest } = await viewConfirmation(w.env, 'user_ana', pending.intent_id)
  assert.equal((await decideConfirmation(w.env, 'user_ana', pending.intent_id, 'approve', digest)).status, 'cancelled')
  await rejects(redeemDownload(w.env, 'user_ana', ticket), 'CONFLICT'); await rejects(issueTicket(w.env, 'user_ana', export_id), 'CONFLICT')
  assert.equal((await fresh.call('export_status', { export_id })).status, 'blocked')
  assert.equal((await decideBinding(w.env, 'user_ana', openLink, 'approve')).status, 'denied')
  for (const binding_id of [openLink, approvedLink]) await rejects(ana.call('redeem_context', { binding_id, verifier: v }), 'CONFLICT')
  await rejects(fresh.call('list_members', { cursor: next_cursor }), 'INVALID')
  assert.equal((await fresh.call('list_members')).members.some((m: any) => m.alias === 'ana'), true)
  assert.deepEqual(await w.sql(`SELECT 1 FROM invitations WHERE target_email IN ('x@demo.invalid','y@demo.invalid')`), [])
})

test('same-named projects in two orgs: the server offers no default and binds nothing by name', async () => {
  const w = await world(), lin = await w.connect('lin')
  await (await w.session('lin', 'claude_code', 'studio', lin)).call('list_members')    // recent use of one org …
  const { organizations } = await lin.call('list_orgs')
  assert.deepEqual(organizations.map((o: any) => Object.keys(o).sort().join()), Array(2).fill('automatic_lookup_allowed,name,org_id,permissions'), '… leaves no trace in the list')
  await rejects(lin.call('list_members'), 'ORG_NOT_SELECTED')
  await rejects(lin.call('select_org', { project: '第七集', challenge: challengeFor(newSecret()) }), 'INVALID')
  assert.equal((await w.sql('SELECT 1 FROM context_intents')).length, 0)
})
