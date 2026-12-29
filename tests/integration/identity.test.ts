import test from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world, type Session, type World } from '../harness.ts'
import { AppError } from '#core/errors.ts'
import { decideConfirmation, viewConfirmation } from '#core/trusted.ts'
import type { Ctx } from '#core/types.ts'
import { doUrl, newId } from '#core/util.ts'
import { asPerson, NO_CONNECTION } from '#domain/connect.ts'
import { drainOutbox } from '#domain/worker.ts'
import { insideOwn, inviteMember, otherKeepers, shut } from '#ops/identity.ts'
import { share } from './assets-fixtures.ts'

const invite = (owner: Session, target: object) => owner.confirmed('invite_member', target)
const orgIds = async (s: Session) => (await s.call('list_orgs')).organizations.map((o: any) => o.org_id).sort()
const audit = (w: World, org: string) => w.sql(`SELECT action, object_ref, detail FROM audit_log WHERE org_id=$1 ORDER BY id`, [org])

test('one person, two clients: separate connections whose session handles are not interchangeable', async () => {
  const w = await world()
  const claude = await w.session('lin', 'claude_code', 'studio'), codex = await w.session('lin', 'codex', 'guild')
  const a = await claude.call('whoami'), b = await codex.call('whoami')
  assert.equal(a.user_id, b.user_id)
  assert.notEqual(a.connection.connection_id, b.connection.connection_id)
  assert.deepEqual([a.connection.client, b.connection.client], ['claude_code', 'codex'])
  const list = (await claude.call('list_connections')).connections
  assert.deepEqual(list.map((c: any) => [c.client, c.this_connection]).sort(), [['claude_code', true], ['codex', false]])
  const swapped = Object.assign(Object.create(Object.getPrototypeOf(codex)), codex, { principal: { ...codex.principal, contextToken: claude.principal.contextToken } }) as Session
  await rejects(swapped.call('list_members'), 'ORG_NOT_SELECTED')
})

test('[I02] submitting create_org again after approval leaves one org with one first owner and no departments or positions', async () => {
  const w = await world(); await w.person('ana')
  const ana = await w.connect('ana'), input = { name: ' 蓝盒 工作室 ' }
  assert.deepEqual(await orgIds(ana), [])
  const p1 = await ana.call('create_org', input, { idempotencyKey: 'k1' })
  const p1again = await ana.call('create_org', input, { idempotencyKey: 'k1' })
  const p2 = await ana.call('create_org', input, { idempotencyKey: 'k2' })
  assert.equal(p1.intent_id, p1again.intent_id)
  await rejects(ana.call('create_org', {}, { intentId: p1.intent_id }), 'CONFIRMATION_REQUIRED')
  assert.deepEqual(await orgIds(ana), [], 'a preview creates nothing')
  await ana.approve(p1.intent_id); await ana.approve(p2.intent_id)

  const done = await Promise.allSettled(['r1', 'r1', 'r2'].map((k) => ana.call('create_org', {}, { intentId: p1.intent_id, idempotencyKey: k })))
  const ok = done.filter((r) => r.status === 'fulfilled').map((r: any) => r.value.org_id)
  assert(ok.length >= 1); assert.equal(new Set(ok).size, 1)
  const other = await ana.call('create_org', {}, { intentId: p2.intent_id })
  assert.deepEqual([other.org_id, other.created], [ok[0], false], 'a second approved preview returns the same org')
  await rejects(ana.call('create_org', { name: '蓝盒　工作室' }), 'CONFLICT')

  assert.match(ok[0], /^org_[0-9a-f]{24}$/)
  assert.deepEqual(await w.sql('SELECT id, name FROM orgs WHERE created_by=$1', ['user_ana']), [{ id: ok[0], name: '蓝盒 工作室' }])
  assert.deepEqual(await w.sql('SELECT user_id, permissions, status FROM memberships WHERE org_id=$1', [ok[0]]), [{ user_id: 'user_ana', permissions: ['member', 'maintainer', 'owner'], status: 'active' }])
  assert.deepEqual(Object.keys((await ana.call('list_orgs')).organizations[0]).sort(), ['automatic_lookup_allowed', 'name', 'org_id', 'permissions'])
  // Nothing else was generated for the new org: only itself, its owner, one license and its ledger.
  const tables = await w.sql(`SELECT c.relname AS t FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='org_id' WHERE c.relkind='r' AND c.relnamespace='public'::regnamespace ORDER BY 1`)
  const filled: string[] = []
  for (const { t } of tables) if ((await w.sql(`SELECT 1 FROM ${t} WHERE org_id=$1 LIMIT 1`, [ok[0]])).length) filled.push(t)
  assert.deepEqual(filled, ['audit_log', 'licenses', 'memberships'])
  assert.deepEqual(await w.sql('SELECT label, can_read, can_modify, can_download, can_export, valid_from <= $2 AS live FROM licenses WHERE org_id=$1', [ok[0], w.clock]),
    [{ label: '仅限组织内部使用', can_read: true, can_modify: true, can_download: false, can_export: false, live: true }])
})

test('inviting says on the page and in the result that nobody is notified', async () => {
  const w = await world(); await w.person('ana'); const mei = await w.session('mei', 'claude_code', 'studio')
  const ask = await mei.call('invite_member', { user_id: 'user_ana' }); await mei.approve(ask.intent_id)
  const done = await mei.call('invite_member', {}, { intentId: ask.intent_id })
  assert.deepEqual([ask.preview['说明'], done.note], ['系统不会发通知。确认后会得到一段写好的邀请文字，由你自己发给对方。对方会看到你的名称和登录邮箱。', '系统不会发通知。请把 invitation_text 里的文字给这位所有者看，由他自己发给对方。'])
  // Invited by account, so no address is named that the inviter may not know.
  assert.match(done.invitation_text.zh, /^mei 邀请你加入 A2A\.FUN 上的「[^」]+」。请用你在 A2A\.FUN 的账号登录，.+前有效。打开链接查看并加入：https:\/\/a2a\.test\/do\/join\/inv_\w+\n连接好以后照常工作。[^\n]+“有什么等我处理？”$/); assert.match(done.invitation_text.en, /^mei invited you to join "[^"]+" on A2A\.FUN\. Sign in with your A2A\.FUN account\. Valid until .+\. Open the link to see it and join: https:\/\/a2a\.test\/do\/join\/inv_\w+\nOnce connected, just work as usual\.[^\n]+“What is waiting for me\?”$/)
  assert.ok(!JSON.stringify(done).includes('demo.invalid'))
})

test('create_org refuses blank and invisible names, and a denied preview creates nothing', async () => {
  const w = await world(); await w.person('ana'); const ana = await w.connect('ana')
  for (const name of ['', '   ', 'a\u202eb', 'a\nb', 'x'.repeat(121)]) await rejects(ana.call('create_org', { name }), 'INVALID')
  const c = await ana.call('create_org', { name: '甲' })
  await decideConfirmation(w.env, 'user_ana', c.intent_id, 'deny', (await viewConfirmation(w.env, 'user_ana', c.intent_id)).digest)
  await rejects(ana.call('create_org', {}, { intentId: c.intent_id }), 'CONFLICT')
  assert.deepEqual(await orgIds(ana), [])
})

test('[I03] accepting invitations from two orgs gives two active memberships, and neither org can see the other one', async () => {
  const w = await world(); await w.person('ana'); const ana = await w.connect('ana')
  const mei = await w.session('mei', 'claude_code', 'studio'), lin = await w.session('lin', 'codex', 'guild')
  await invite(mei, { user_id: 'user_ana' }); await invite(lin, { email: 'ANA@demo.invalid', permissions: ['maintainer'] })
  const { invitations } = await ana.call('list_invites')
  assert.deepEqual(invitations.map((i: any) => [i.org_name, i.invited_by, i.permissions]).sort(), [['工作室（演示）', 'mei', ['member']], ['行业协会（演示）', 'lin', ['member', 'maintainer']]].sort())
  for (const i of invitations) await ana.confirmed('accept_invite', { invitation_id: i.invitation_id })
  assert.deepEqual(await w.sql(`SELECT org_id, status FROM memberships WHERE user_id='user_ana' ORDER BY 1`), [{ org_id: 'guild', status: 'active' }, { org_id: 'studio', status: 'active' }])
  assert.deepEqual(await orgIds(ana), ['guild', 'studio'])
  assert.deepEqual((await ana.call('list_invites')).invitations, [])

  // What each org can obtain: every member read, the member's previews, its ledger, and raw rows under its own scope.
  for (const [owner, own, otherId, otherName] of [[mei, 'studio', 'guild', '行业协会'], [lin, 'guild', 'studio', '工作室']] as const) {
    const members = await owner.call('list_members')
    assert(members.members.some((m: any) => m.user_id === 'user_ana'))
    const preview = await owner.call('set_member_permissions', { user_id: 'user_ana', permissions: ['member'] })
    const seen = JSON.stringify([members, preview, await audit(w, own)])
    assert(!seen.includes(otherId) && !seen.includes(otherName), seen)
    const rows = await w.env.db.tx({ user: owner.user, org: own }, async (tx) => ({
      memberships: (await tx.rows(`SELECT DISTINCT org_id FROM memberships`)).map((r) => r['org_id']), orgs: (await tx.rows('SELECT id FROM orgs')).map((r) => r['id']),
      invitations: (await tx.rows('SELECT DISTINCT org_id FROM invitations')).map((r) => r['org_id']) }))
    assert.deepEqual(rows, { memberships: [own], orgs: [own], invitations: [own] })
  }
})

test('[I04] revoked, expired, used and misaddressed invitations add nobody, and the ledger holds no invitation token', async () => {
  const w = await world(); await w.person('ana'); await w.person('bo')
  const ana = await w.connect('ana'), bo = await w.connect('bo'), mei = await w.session('mei', 'claude_code', 'studio')
  const members = async () => (await w.sql(`SELECT user_id FROM memberships WHERE org_id='studio' AND status='active' ORDER BY 1`)).map((m) => m.user_id)
  const start = await members()

  const revoked = await invite(mei, { user_id: 'user_ana' })
  await mei.call('revoke_invite', { invitation_id: revoked.invitation_id })
  await rejects(ana.call('accept_invite', { invitation_id: revoked.invitation_id }), 'CONFLICT')

  const expired = await invite(mei, { user_id: 'user_ana', expires_in_hours: 1 })
  w.advance(60)
  assert.deepEqual((await ana.call('list_invites')).invitations, [])
  await rejects(ana.call('accept_invite', { invitation_id: expired.invitation_id }), 'CONFLICT')
  for (const dead of [revoked, expired]) await rejects(bo.call('accept_invite', { invitation_id: dead.invitation_id }), 'NOT_FOUND')
  assert.deepEqual(await members(), start)

  const good = await invite(mei, { email: 'ana@demo.invalid' })
  const wrong = await rejects(bo.call('accept_invite', { invitation_id: good.invitation_id }), 'NOT_FOUND')
  const missing = await rejects(bo.call('accept_invite', { invitation_id: 'inv_nope' }), 'NOT_FOUND')
  assert.equal(wrong.message, missing.message, 'the wrong person cannot tell it exists')
  await rejects(bo.call('decline_invite', { invitation_id: good.invitation_id }), 'NOT_FOUND')
  assert.deepEqual(await members(), start)

  await ana.confirmed('accept_invite', { invitation_id: good.invitation_id })
  await rejects(ana.call('accept_invite', { invitation_id: good.invitation_id }), 'CONFLICT')
  await rejects(bo.call('accept_invite', { invitation_id: good.invitation_id }), 'NOT_FOUND')
  assert.deepEqual(await members(), [...start, 'user_ana'].sort())

  const ledger = JSON.stringify(await w.sql('SELECT * FROM audit_log')) + w.logs.join()
  for (const i of [revoked, expired, good]) assert(!ledger.includes(i.invitation_id) && !ledger.includes(i.invitation_id.slice(4)))
  assert(!ledger.includes('demo.invalid') && !ledger.includes(mei.principal.contextToken!))
  assert.equal((await audit(w, 'studio')).filter((a) => a.action === 'accept_invite').length, 1)
})

test('invitations: one open per person, decline is final, no upgrades through them, and only owners issue them', async () => {
  const w = await world(); await w.person('ana'); const ana = await w.connect('ana')
  const mei = await w.session('mei', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio')
  await rejects(zhou.call('invite_member', { user_id: 'user_ana' }), 'FORBIDDEN')
  await rejects((await w.connect('mei', 'other', { singleOrg: 'studio' })).call('invite_member', { user_id: 'user_ana' }), 'UNTRUSTED_SESSION')
  for (const bad of [{}, { user_id: 'user_ana', email: 'ana@demo.invalid' }, { user_id: 'user_ana', org_id: 'guild' }]) await rejects(mei.call('invite_member', bad), 'INVALID')
  await rejects(mei.call('invite_member', { user_id: 'user_zhou', permissions: ['owner'] }), 'CONFLICT')
  const first = await invite(mei, { user_id: 'user_ana' }), second = await invite(mei, { user_id: 'user_ana' })
  await rejects(ana.call('accept_invite', { invitation_id: first.invitation_id }), 'CONFLICT')
  await ana.call('decline_invite', { invitation_id: second.invitation_id })
  await rejects(ana.call('accept_invite', { invitation_id: second.invitation_id }), 'CONFLICT')
  // zhou is a member already; an invitation by email must not raise their permissions.
  const byEmail = await invite(mei, { email: 'zhou@demo.invalid', permissions: ['owner'] })
  await rejects(zhou.call('accept_invite', { invitation_id: byEmail.invitation_id }), 'CONFLICT')
  assert.deepEqual((await mei.call('list_members')).members.find((m: any) => m.alias === 'zhou').permissions, ['member'])
  // Paused orgs take nobody in.
  const paused = await invite(mei, { user_id: 'user_ana' })
  await mei.call('set_org_controls', { writes_paused: true })
  await rejects(ana.call('accept_invite', { invitation_id: paused.invitation_id }), 'UNAVAILABLE')
  await mei.confirmed('set_org_controls', { writes_paused: false })
  await w.sql(`UPDATE memberships SET alias='ana' WHERE org_id='studio' AND user_id='user_lin'`)
  assert.equal((await ana.confirmed('accept_invite', { invitation_id: paused.invitation_id })).alias, 'ana-2', 'aliases stay unique per org')
})

test('an unselected session is never offered a default, even by someone with a single org', async () => {
  const w = await world()
  for (const s of [await w.connect('lin'), await w.connect('zhou')]) {
    assert(!/default|current|last|recent/.test(JSON.stringify([await s.call('list_orgs'), await s.call('whoami')])))
    await rejects(s.call('select_org', { challenge: 'x'.repeat(43) }), 'INVALID')
  }
  assert.deepEqual(await w.sql('SELECT 1 FROM context_intents'), [])
})

test('[I06] the last owner cannot leave, be demoted or be removed, even when two owners race', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio')
  const e = await rejects(mei.call('leave_org', { org_id: 'studio' }), 'LAST_OWNER')
  assert.match(e.message, /移交/); assert.match(e.message, /注销/)
  await rejects(mei.confirmed('set_member_permissions', { user_id: 'user_mei', permissions: ['maintainer'] }), 'LAST_OWNER')
  await rejects(mei.call('remove_member', { user_id: 'user_mei' }), 'INVALID')
  const owners = async () => (await w.sql(`SELECT user_id FROM memberships WHERE org_id='studio' AND status='active' AND 'owner'=ANY(permissions)`)).map((r) => r.user_id)
  assert.deepEqual(await owners(), ['user_mei'])
  // Both ways the message names are open to this same person. (The hand-over itself is the next test.)
  assert.equal((await mei.call('request_org_closure', { keep_days: 30, backups: 'expire_normally' })).status, 'confirmation_required')
  assert.equal((await mei.call('set_member_permissions', { user_id: 'user_zhou', permissions: ['owner'] })).status, 'confirmation_required')

  for (let round = 0; round < 20; round++) {
    await w.sql(`UPDATE memberships SET status='active', permissions='{member,owner}' WHERE org_id='studio' AND user_id IN ('user_mei','user_lin')`)
    const a = await w.session('mei', 'claude_code', 'studio'), b = await w.session('lin', 'codex', 'studio')
    const [ca, cb] = [await a.call('remove_member', { user_id: 'user_lin' }), await b.call('remove_member', { user_id: 'user_mei' })]
    await a.approve(ca.intent_id); await b.approve(cb.intent_id)
    const r = await Promise.allSettled([a.call('remove_member', {}, { intentId: ca.intent_id }), b.call('remove_member', {}, { intentId: cb.intent_id })])
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1); assert.equal((await owners()).length, 1)
    // The loser is signed out, no longer an owner, or finds its confirmation cancelled, depending on timing. Never a deadlock (UNAVAILABLE).
    const lost = (r.find((x) => x.status === 'rejected')!.reason as AppError).code
    assert(['FORBIDDEN', 'ORG_NOT_SELECTED', 'CONFLICT'].includes(lost), lost)
  }
  await w.sql(`UPDATE memberships SET status='active', permissions='{member,owner}' WHERE org_id='studio' AND user_id IN ('user_mei','user_lin')`)
  const pair = [await w.connect('mei'), await w.connect('lin')], asked = [await pair[0]!.call('leave_org', { org_id: 'studio' }), await pair[1]!.call('leave_org', { org_id: 'studio' })]
  for (const [i, s] of pair.entries()) await s.approve(asked[i].intent_id)
  const both = await Promise.allSettled(pair.map((s, i) => s.call('leave_org', {}, { intentId: asked[i].intent_id })))
  assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1); assert.equal((await owners()).length, 1)
  assert.equal(both.map((x) => x.status === 'rejected' && (x.reason as AppError).code).find(Boolean), 'LAST_OWNER')
})

test('ownership hand-over: the old owner can leave once someone else holds it', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio')
  await mei.confirmed('set_member_permissions', { user_id: 'user_zhou', permissions: ['owner', 'maintainer'] })
  assert.equal((await mei.confirmed('leave_org', { org_id: 'studio' })).status, 'left')
  assert.deepEqual(await orgIds(await w.connect('mei')), [])
  assert.deepEqual((await (await w.session('zhou', 'codex', 'studio')).call('list_members')).members.map((m: any) => m.alias), ['lin', 'zhou'])
})

test('permission changes end the member\'s sessions, take effect at once, and only narrowing stales exports', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio')
  const epoch = async () => (await w.sql(`SELECT rights_epoch FROM orgs WHERE id='studio'`))[0].rights_epoch
  await rejects(zhou.call('set_member_permissions', { user_id: 'user_zhou', permissions: ['owner'] }), 'FORBIDDEN')
  const before = await epoch()
  await mei.confirmed('set_member_permissions', { user_id: 'user_zhou', permissions: ['owner'] })
  assert.equal(await epoch(), before)
  await rejects(zhou.call('list_members'), 'ORG_NOT_SELECTED')
  const owner = await w.session('zhou', 'codex', 'studio')
  const planted = await invite(owner, { user_id: 'user_lin' }).catch((e) => e)
  assert.equal(planted.code, 'CONFLICT')
  await w.person('ana'); const inv = await invite(owner, { user_id: 'user_ana' })
  const pending = await owner.call('invite_member', { email: 'x@demo.invalid' }); await owner.approve(pending.intent_id)
  await mei.confirmed('set_member_permissions', { user_id: 'user_zhou', permissions: [] })
  assert.equal(await epoch(), before + 1)
  await rejects(owner.call('invite_member', {}, { intentId: pending.intent_id }), 'ORG_NOT_SELECTED')
  await rejects((await w.connect('ana')).call('accept_invite', { invitation_id: inv.invitation_id }), 'CONFLICT')
  assert.deepEqual(await w.sql('SELECT status, payload, preview FROM confirmations WHERE id=$1', [pending.intent_id]), [{ status: 'cancelled', payload: null, preview: null }])
  await rejects(mei.call('set_member_permissions', { user_id: 'user_nobody', permissions: [] }), 'NOT_FOUND')
})

test('org controls work while paused; a pause blocks widening but not removal', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), lin = await w.session('lin', 'codex', 'guild')
  const on = await mei.call('set_org_controls', { writes_paused: true, exports_paused: true })
  assert.deepEqual(on, { writes_paused: true, exports_paused: true, access_paused: false, connectors_paused: false, auto_archive: false, auto_suggest: false, background_notices: false })
  await rejects(mei.call('invite_member', { user_id: 'user_ana' }), 'UNAVAILABLE')
  await rejects(mei.confirmed('set_member_permissions', { user_id: 'user_zhou', permissions: ['owner'] }), 'UNAVAILABLE')
  assert.equal((await mei.confirmed('remove_member', { user_id: 'user_zhou' })).status, 'removed')
  assert.deepEqual(await w.sql(`SELECT id FROM orgs WHERE writes_paused`), [{ id: 'studio' }])
  assert.equal((await lin.confirmed('set_org_controls', { auto_suggest: true })).writes_paused, false)
  assert.equal((await mei.confirmed('set_org_controls', { writes_paused: false })).writes_paused, false)
  await rejects(mei.call('set_org_controls', {}), 'INVALID')
  await rejects((await w.session('lin', 'codex', 'studio')).call('set_org_controls', { writes_paused: true }), 'FORBIDDEN')
  await rejects((await w.connect('mei', 'other', { singleOrg: 'studio' })).call('set_org_controls', { writes_paused: true }), 'UNTRUSTED_SESSION')
})

test('switching something on or lifting a pause waits for the owner on the trusted page; narrowing never does', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), state = async () => (await w.sql(`SELECT writes_paused AS w, exports_paused AS e, auto_archive AS a, background_notices AS b FROM orgs WHERE id='studio'`))[0]
  for (const on of [{ auto_archive: true }, { auto_suggest: true }, { background_notices: true }]) assert.equal((await mei.call('set_org_controls', on)).status, 'confirmation_required')
  assert.deepEqual(await state(), { w: false, e: false, a: false, b: false })
  const asked = await mei.call('set_org_controls', { auto_archive: true, background_notices: true, exports_paused: true })
  assert.deepEqual([asked.preview['原来'], asked.preview['改为']], [['暂停导出：关', '自动归档业务记录：关', '后台通知：关'], ['暂停导出：开', '自动归档业务记录：开', '后台通知：开']])
  await mei.approve(asked.intent_id); await mei.call('set_org_controls', {}, { intentId: asked.intent_id })
  assert.deepEqual(await state(), { w: false, e: true, a: true, b: true })
  const jobs = () => w.sql(`SELECT event_key, payload FROM outbox WHERE org_id='studio' AND topic='receipts.sweep' AND event_key LIKE 'auto_archive:%'`)
  assert.deepEqual((await jobs()).map((j) => j.payload), [{}], 'what arrived while it was off is applied now')
  assert.equal((await mei.call('set_org_controls', { auto_archive: false, writes_paused: true })).auto_archive, false)
  // Nothing changes, so nothing needs approval and nothing is queued again.
  assert.equal((await mei.call('set_org_controls', { exports_paused: true })).exports_paused, true); assert.equal((await jobs()).length, 1)
  // An approval covers what it showed: a pause set meanwhile stays.
  await mei.confirmed('set_org_controls', { writes_paused: false })
  const mixed = await mei.call('set_org_controls', { auto_suggest: true, writes_paused: false }); await mei.approve(mixed.intent_id)
  await mei.call('set_org_controls', { writes_paused: true })
  await rejects(mei.call('set_org_controls', {}, { intentId: mixed.intent_id }), 'CONFIRMATION_REQUIRED')
  assert.equal((await state()).w, true)
  await rejects(mei.call('set_org_controls', { auto_suggest: true, opens: ['auto_suggest'] }), 'INVALID')
})

test('closing an organization stops everything at once, keeps the content and the choice, and can be undone by an owner', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), lin = await w.session('lin', 'codex', 'guild')
  await w.person('ana'); const inv = await invite(mei, { user_id: 'user_ana' }), choice = { keep_days: 30 }
  const kept = async () => (await w.sql(`SELECT (SELECT count(*) FROM asset_versions WHERE org_id='studio')::int AS versions, (SELECT count(*) FROM memberships WHERE org_id='studio' AND status='active')::int AS members`))[0], before = await kept()
  const { export_id } = await mei.confirmed('request_export', {}); await drainOutbox(w.env)
  await rejects(zhou.call('request_org_closure', choice), 'FORBIDDEN'); await rejects(mei.call('request_org_closure', { keep_days: 30, backups: 'delete_with_content' }), 'INVALID')
  await rejects((await w.connect('mei', 'other', { singleOrg: 'studio' })).call('request_org_closure', choice), 'UNTRUSTED_SESSION')
  const asked = await mei.call('request_org_closure', choice)
  assert.deepEqual([asked.status, asked.preview['内容保留天数'], asked.preview['备份'], asked.preview['会失效的导出'], asked.preview['受影响的成员']], ['confirmation_required', 30, '内容删除后，备份最多再保留 30 天', 1, before.members])
  assert.equal((await w.sql('SELECT * FROM org_closures')).length, 0)
  await mei.approve(asked.intent_id); const done = await mei.call('request_org_closure', {}, { intentId: asked.intent_id })
  assert.deepEqual([done.status, done.keep_until, done.backups], ['closing', new Date(w.clock.getTime() + 30 * 86_400_000).toISOString(), 'expire_normally'])
  assert.deepEqual(await w.sql(`SELECT backups, status, requested_by FROM org_closures`), [{ backups: 'expire_normally', status: 'requested', requested_by: 'user_mei' }])
  assert.deepEqual(await w.sql(`SELECT id FROM orgs WHERE writes_paused AND exports_paused AND connectors_paused`), [{ id: 'studio' }])
  await rejects(zhou.call('report_use', { explicit: true, ref: 'asset:skill@1', purpose: 'internal_production', task_alias: 't' }), 'UNAVAILABLE')
  await rejects(mei.call('request_export', {}), 'UNAVAILABLE'); assert.equal((await mei.call('export_status', { export_id })).status, 'blocked')
  await rejects((await w.connect('ana')).call('accept_invite', { invitation_id: inv.invitation_id }), 'CONFLICT')
  await rejects(mei.call('set_org_controls', { writes_paused: false }), 'PRECONDITION'); await rejects(mei.call('request_org_closure', { ...choice }), 'CONFLICT')
  await drainOutbox(w.env); w.advance(6 * 60)
  assert.deepEqual(await kept(), before, 'nothing is deleted without anyone saying so'); assert((await zhou.call('get_version', { ref: 'skill@1' })).payload)
  assert((await lin.call('list_members')).members.length, 'other organizations carry on')
  // Undoing it lifts no pause by itself.
  await rejects(zhou.call('cancel_org_closure'), 'FORBIDDEN'); assert.equal((await mei.call('cancel_org_closure')).status, 'open')
  assert.deepEqual(await w.sql(`SELECT id FROM orgs WHERE writes_paused`), [{ id: 'studio' }]); await rejects(mei.call('cancel_org_closure'), 'PRECONDITION')
  await mei.confirmed('set_org_controls', { writes_paused: false, exports_paused: false, connectors_paused: false })
  assert((await zhou.call('report_use', { explicit: true, ref: 'asset:skill@1', purpose: 'internal_production', task_alias: 't' })).use_id)
})

test('assign_maintainer: an orphaned asset is listed for owners and handed to someone who can review it', async () => {
  const w = await world(); await w.join('ana', 'studio', ['member', 'maintainer']); await w.join('bo', 'studio', ['member', 'maintainer'])
  await w.sql(`UPDATE assets SET maintainer_id='user_ana' WHERE org_id='studio' AND asset_id='skill'`)
  await w.sql(`UPDATE capabilities SET maintainer_id='user_ana' WHERE org_id='studio'`)
  // A restricted asset nobody but its author may see must not surface, not even as an id.
  await w.sql(`INSERT INTO assets VALUES ('studio','hidden','skill','user_ana')`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status) VALUES ('studio','hidden',1,'skill','t','user_ana','ana','restricted','r','studio-internal-demo','{}','d','verified')`)
  const mei = await w.session('mei', 'claude_code', 'studio'), [cap] = await w.sql(`SELECT capability_id FROM capabilities WHERE org_id='studio'`)
  assert.deepEqual((await mei.call('list_members')).needs_maintainer, [])
  const versions = () => w.sql(`SELECT asset_id, revision, status, digest, author_id FROM asset_versions WHERE org_id='studio' ORDER BY 1,2`), before = await versions()
  await (await w.connect('ana')).confirmed('leave_org', { org_id: 'studio' })
  assert.deepEqual((await mei.call('list_members')).needs_maintainer, [{ type: 'asset', id: 'skill', why: 'maintainer' }, { type: 'capability', id: cap.capability_id, why: 'maintainer' }])
  await rejects(mei.call('assign_maintainer', { type: 'asset', id: 'skill', user_id: 'user_zhou' }), 'PRECONDITION')
  await rejects(mei.call('assign_maintainer', { type: 'asset', id: 'skill', user_id: 'user_ana' }), 'NOT_FOUND')
  const hidden = await rejects(mei.call('assign_maintainer', { type: 'asset', id: 'hidden', user_id: 'user_bo' }), 'NOT_FOUND')
  assert.equal(hidden.message, (await rejects(mei.call('assign_maintainer', { type: 'asset', id: 'nope', user_id: 'user_bo' }), 'NOT_FOUND')).message)
  await mei.confirmed('assign_maintainer', { type: 'asset', id: 'skill', user_id: 'user_bo' })
  await mei.confirmed('assign_maintainer', { type: 'capability', id: cap.capability_id, user_id: 'user_bo' })
  assert.deepEqual((await mei.call('list_members')).needs_maintainer, [])
  assert.deepEqual(await versions(), before, 'approved versions stay exactly as they were')
  const [a] = await w.env.db.tx({ user: 'user_bo', org: 'studio' }, (tx) => tx.rows(`SELECT can_review, usable FROM asset_access('user_bo',true,$1) WHERE asset_id='skill' AND revision=1`, [w.clock]))
  assert.deepEqual(a, { can_review: true, usable: true })
  assert.equal((await (await w.session('zhou', 'codex', 'studio')).call('list_members')).needs_maintainer, undefined, 'owners only')
})

test('leaving revokes grants, notices and tickets, bumps the rights epoch and queues the impact rebuild', async () => {
  const w = await world()
  await w.sql(`INSERT INTO grants VALUES ('studio','g1','skill',NULL,'user_lin','{read}','x',NULL,1,'active','user_mei')`)
  await w.sql(`INSERT INTO contribution_preferences(org_id,user_id,notices) VALUES ('studio','user_lin',true),('guild','user_lin',true)`)
  const lin = await w.connect('lin'), soon = new Date(w.clock.getTime() + 300_000)
  for (const org of ['studio', 'guild']) {
    await w.sql(`INSERT INTO exports(org_id,export_id,requested_by,connection_id,scope,rights_epoch,membership_epoch,expires_at) VALUES ($1,$1,'user_lin','c','{}',1,1,$2)`, [org, soon])
    await w.sql(`INSERT INTO download_tickets(org_id,ticket_hash,export_id,user_id,expires_at) VALUES ($1,$1,$1,'user_lin',$2)`, [org, soon])
  }
  const [org] = await w.sql(`SELECT rights_epoch FROM orgs WHERE id='studio'`)
  await lin.confirmed('leave_org', { org_id: 'studio' })
  assert.deepEqual(await w.sql(`SELECT status, epoch FROM grants`), [{ status: 'revoked', epoch: 2 }])
  assert.deepEqual(await w.sql('SELECT org_id FROM download_tickets WHERE expires_at>$1', [w.clock]), [{ org_id: 'guild' }])
  assert.deepEqual(await w.sql(`SELECT org_id, notices FROM contribution_preferences ORDER BY 1`), [{ org_id: 'guild', notices: true }, { org_id: 'studio', notices: false }])
  assert.equal((await w.sql(`SELECT rights_epoch FROM orgs WHERE id='studio'`))[0].rights_epoch, org.rights_epoch + 1)
  assert.equal((await w.sql(`SELECT 1 FROM outbox WHERE org_id='studio' AND topic='impact.rebuild'`)).length, 1)
  assert.deepEqual((await audit(w, 'studio')).map((a) => a.action), ['leave_org'])
  await rejects(lin.call('leave_org', { org_id: 'studio' }), 'NOT_FOUND')
  const fixed = await w.connect('zhou', 'other', { singleOrg: 'studio' })
  await rejects(fixed.call('leave_org', { org_id: 'guild' }), 'NOT_FOUND')
  await drainOutbox(w.env)
})

test('user operations leave no org scope behind and cannot be pointed at a foreign org', async () => {
  const w = await world(), zhou = await w.connect('zhou')
  for (const [op, input] of [['leave_org', { org_id: 'guild' }], ['select_org', { org_id: 'guild', challenge: 'x'.repeat(43) }], ['revoke_connection', { connection_id: (await w.connect('mei')).principal.connectionId }]] as const) {
    const real = await rejects(zhou.call(op, input), 'NOT_FOUND')
    const fake = await rejects(zhou.call(op, { ...input, [op === 'revoke_connection' ? 'connection_id' : 'org_id']: newId('nope') }), 'NOT_FOUND')
    assert.equal(real.message, fake.message)
  }
  const { intent_id: intentId } = await zhou.call('leave_org', { org_id: 'studio' }); await zhou.approve(intentId)
  for (const time of ['first', 'replay']) assert.equal((await zhou.call('leave_org', {}, { intentId, idempotencyKey: 'k' })).status, 'left', time)
})

test('while access is paused only owners get in, and only an owner\'s approval reopens it', async () => {
  const w = await world(), mei = await w.session('mei', 'codex', 'studio'), zhou = await w.session('zhou', 'codex', 'studio')
  await w.person('ana'); const ana = await w.connect('ana'), { invitation_id } = await invite(mei, { user_id: 'user_ana', permissions: ['owner'] })
  const [waiting, dropped] = [await zhou.call('prepare_share', share('skill')), await zhou.call('prepare_share', share('decision'))], page = () => viewConfirmation(w.env, 'user_zhou', waiting.intent_id)
  assert.deepEqual([(await page()).paused, (await page()).preview?.['title']], [false, '示例 skill'])
  await mei.call('set_org_controls', { access_paused: true })
  assert.match((await rejects(zhou.call('get_version', { ref: 'skill@1' }), 'UNAVAILABLE')).message, /所有者/)
  await rejects((await w.session('zhou', 'claude_code', 'studio')).call('search_assets', { query: '字幕' }), 'UNAVAILABLE')
  // The confirmation page is a way in too, and so is an invitation, even one that makes somebody an owner.
  const { paused, stale, preview, digest } = await page()
  assert.deepEqual([paused, stale, preview], [true, false, null])
  assert.match((await rejects(decideConfirmation(w.env, 'user_zhou', waiting.intent_id, 'approve', digest), 'UNAVAILABLE')).message, /所有者/)
  assert.equal((await decideConfirmation(w.env, 'user_zhou', dropped.intent_id, 'deny', dropped.digest)).status, 'denied')
  await rejects(ana.call('accept_invite', { invitation_id }), 'UNAVAILABLE')
  assert.equal((await w.sql(`SELECT 1 FROM memberships WHERE user_id='user_ana'`)).length, 0)
  assert.equal((await mei.call('get_version', { ref: 'skill@1' })).ref, 'skill@1')
  assert.equal((await mei.call('set_org_controls', { access_paused: false })).status, 'confirmation_required')
  await rejects(zhou.call('get_version', { ref: 'skill@1' }), 'UNAVAILABLE')
  await mei.confirmed('set_org_controls', { access_paused: false })
  assert.equal((await zhou.call('get_version', { ref: 'skill@1' })).ref, 'skill@1')
  assert.deepEqual([(await page()).paused, (await ana.confirmed('accept_invite', { invitation_id })).status], [false, 'joined'])
})

test('who may create organizations, and how many, is the operator\'s decision, checked again after the approval', async () => {
  const w = await world(); await w.person('ana'); await w.person('kim')
  const ana = await w.connect('ana'), kim = await w.connect('kim'), create = (s: Session, name: string) => s.confirmed('create_org', { name })
  for (const orgCreation of [[], ['kim@demo.invalid'], ['emo.invalid'], ['other.demo.invalid']]) {
    w.env.orgCreation = orgCreation
    assert.match((await rejects(ana.call('create_org', { name: '甲' }), 'FORBIDDEN')).message, /获准/)
  }
  w.env.orgCreation = ['Ana@Demo.Invalid']; assert.equal((await create(ana, '甲')).created, true)
  w.env.orgCreation = ['demo.invalid']; assert.equal((await create(kim, '乙')).created, true)
  const late = await ana.call('create_org', { name: '丙' }); await ana.approve(late.intent_id)
  w.env.orgCreation = []; await rejects(ana.call('create_org', {}, { intentId: late.intent_id }), 'FORBIDDEN')

  w.env.orgCreation = 'open'; w.env.maxOrgsPerPerson = 2
  const both = [await ana.call('create_org', { name: '丁' }), await ana.call('create_org', { name: '戊' })]
  for (const c of both) await ana.approve(c.intent_id)
  const done = await Promise.allSettled(both.map((c) => ana.call('create_org', {}, { intentId: c.intent_id })))
  assert.deepEqual(done.map((d) => (d.status === 'fulfilled' ? 'made' : d.reason.code)).sort(), ['QUOTA', 'made'], 'two approvals at once do not get past the limit')
  assert.equal((await rejects(ana.call('create_org', { name: '己' }), 'QUOTA')).retryable, false)
  delete w.env.maxOrgsPerPerson
  for (const name of ['庚', '辛', '壬']) await create(ana, name)
  await rejects(ana.call('create_org', { name: '癸' }), 'QUOTA')
  assert.equal((await orgIds(ana)).length, 5)
})

test('an invitation names one recipient, and access is taken back by one description', async () => {
  const w = await world(), mei = await w.session('mei', 'codex', 'studio'), email = 'ana@demo.invalid', user_id = 'user_ana'
  for (const who of [{}, { user_id, email }, { permissions: ['member'] }]) await rejects(mei.call('invite_member', who), 'INVALID')
  assert.deepEqual(await w.sql(`SELECT id FROM confirmations WHERE action='invite_member'`), [])
  for (const which of [{}, { asset_id: 'skill' }, { user_id }, { grant_id: 'g', asset_id: 'skill', user_id }]) await rejects(mei.call('revoke_access', which), 'INVALID')
  for (const which of [{ grant_id: 'g' }, { grant_id: 'g', asset_id: 'skill' }]) await rejects(mei.call('revoke_access', which), 'NOT_FOUND')
})

test('what the trusted pages and the notices share: one own organization, closed to others while access is paused, and how many others keep it', async () => {
  const w = await world(), as = <T>(user: string, fn: (ctx: Ctx) => Promise<T>) => asPerson(w.env, `user_${user}`, NO_CONNECTION, fn)
  const others = (user: string) => as(user, (ctx) => insideOwn(ctx, 'studio', true, otherKeepers)), closed = (user: string) => as(user, (ctx) => insideOwn(ctx, 'studio', true, async (c) => !!await shut(c)))
  assert.deepEqual([await others('mei'), await others('zhou')], [0, 1])                 // mei owns it alone
  const mei = await w.session('mei', 'claude_code', 'studio')
  await mei.confirmed('set_member_permissions', { user_id: 'user_zhou', permissions: ['maintainer'] }); assert.deepEqual([await others('mei'), await others('zhou'), await others('lin')], [1, 1, 2])
  // Another organization's keepers never count, nor does a former one here.
  assert.equal(await as('lin', (ctx) => insideOwn(ctx, 'guild', true, otherKeepers)), 0)
  await mei.confirmed('remove_member', { user_id: 'user_zhou' }); assert.equal(await others('mei'), 0)
  await rejects(as('mei', (ctx) => insideOwn(ctx, 'guild', true, otherKeepers)), 'NOT_FOUND'); await rejects(others('zhou'), 'NOT_FOUND')
  await as('mei', async (ctx) => {
    await insideOwn(ctx, 'studio', true, async (c) => { assert.equal(c.org.trusted, true); assert.ok((await c.tx.rows('SELECT 1 FROM audit_log')).length) })
    assert.deepEqual(await ctx.tx.rows('SELECT 1 FROM audit_log'), [])                 // outside again nothing of it shows
  })
  // The page asks the same preview and leaves the same line in the ledger as the operation. Nothing is written by asking.
  const input = { email: 'ana@demo.invalid' }, shown = await as('mei', (ctx) => insideOwn(ctx, 'studio', true, (c) => inviteMember.confirm!(c, input)))
  assert.deepEqual(shown!.preview, (await mei.call('invite_member', input)).preview); assert.deepEqual(await w.sql('SELECT 1 FROM invitations'), [])
  await as('mei', (ctx) => insideOwn(ctx, 'studio', true, (c) => inviteMember.handler(c, input)))
  assert.equal((await audit(w, 'studio')).filter((a) => a.action === 'invitation.created').length, 1)
  await rejects(as('lin', (ctx) => insideOwn(ctx, 'studio', true, (c) => inviteMember.handler(c, input))), 'FORBIDDEN')      // not an owner, also without the door in front
  assert.equal(await closed('lin'), false); await mei.call('set_org_controls', { access_paused: true }); assert.deepEqual([await closed('lin'), await closed('mei')], [true, false])
  assert.deepEqual([doUrl(w.env), doUrl(w.env, 'invite')], [`${w.env.appOrigin}/do`, `${w.env.appOrigin}/do/invite`])
})
