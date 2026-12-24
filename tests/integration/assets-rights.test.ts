import test from 'node:test'
import assert from 'node:assert/strict'
import { rejects } from '../harness.ts'
import { drainOutbox } from '#domain/worker.ts'
import { issueTicket, redeemDownload } from '#domain/downloads.ts'
import { LICENSE, accept, complete, markVerified, share, submit, world } from './assets-fixtures.ts'

test('[A06] a reader without the download right is refused, and nobody ever gets a link that could be passed on', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), mei = await w.session('mei', 'codex', 'studio')
  const { ref } = await accept(mei, (await submit(lin, share('skill', { audience: 'restricted', reader_ids: ['user_zhou'] }))).submission_id)
  await markVerified(w, ref)
  const asset_id = ref.split('@')[0]
  assert.equal((await zhou.call('get_version', { ref })).license.can_download, false)
  const refused = await rejects(zhou.call('request_download', { ref }), 'FORBIDDEN')
  assert(!/https?:/.test(JSON.stringify([refused.message, refused.details])))
  await mei.confirmed('grant_access', { asset_id, user_id: 'user_zhou', actions: ['download'], purpose: '离线复核' })
  const file = await zhou.call('request_download', { ref })
  assert.equal(JSON.parse(file.content).payload.steps, complete.skill.payload.steps)
  assert(!/https?:|token|ticket/.test(JSON.stringify(file)), 'content is returned directly; there is no link')
  assert.equal((await w.sql('SELECT count(*)::int AS n FROM download_tickets'))[0].n, 0)
  await mei.call('revoke_access', { asset_id, user_id: 'user_zhou' })
  await rejects(zhou.call('request_download', { ref }), 'NOT_FOUND')
  await rejects((await w.session('lin', 'codex', 'guild')).call('request_download', { ref }), 'NOT_FOUND')
  // Org-wide content under a license that forbids downloads: readable, still not downloadable.
  await mei.call('manage_license', { action: 'update', license_id: LICENSE, can_download: false })
  assert.equal((await zhou.call('get_version', { ref: 'skill@1' })).ref, 'skill@1')
  await rejects(zhou.call('request_download', { ref: 'skill@1' }), 'FORBIDDEN')
})

test('[K08] after the maintainer leaves, approved versions stay and the new maintainer can review again', async () => {
  const w = await world(), mei = await w.session('mei', 'codex', 'studio'), lin = await w.session('lin', 'claude_code', 'studio')
  await mei.confirmed('set_member_permissions', { user_id: 'user_zhou', permissions: ['member', 'maintainer', 'owner'] })
  const zhou = await w.session('zhou', 'codex', 'studio')                                                 // new permissions need a new session
  const kept = await zhou.call('get_version', { ref: 'skill@1' })
  await rejects(lin.call('get_version', { ref: 'skill@2' }), 'NOT_FOUND')
  assert.equal((await mei.call('leave_org', { org_id: 'studio' })).status, 'left')
  await rejects(mei.call('get_version', { ref: 'skill@1' }), 'ORG_NOT_SELECTED')
  // The organization keeps what was approved, unchanged, including the version the leaver wrote.
  const { newer_version: _a, ...now } = await zhou.call('get_version', { ref: 'skill@1' }), { newer_version: _b, ...then } = kept
  assert.deepEqual(now, then)
  assert.equal((await lin.call('get_version', { ref: 'skill@1' })).usable, true)
  await zhou.call('assign_maintainer', { type: 'asset', id: 'skill', user_id: 'user_zhou' })
  assert.equal((await w.sql(`SELECT maintainer_id FROM assets WHERE org_id='studio' AND asset_id='skill'`))[0].maintainer_id, 'user_zhou')
  const seen = await zhou.call('get_version', { ref: 'skill@2' })
  assert.deepEqual([seen.author, seen.status], ['mei', 'candidate'])
  const review = await zhou.confirmed('record_review', { target: 'asset:skill@2', sample_digest: 'set-1', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '相邻区间不再误报' })
  assert(review)
  assert.deepEqual(await w.sql(`SELECT reviewer_id, independent, verdict FROM reviews WHERE target_id='skill' AND target_rev=2`), [{ reviewer_id: 'user_zhou', independent: true, verdict: 'pass' }])
  assert.equal((await zhou.call('get_version', { ref: 'skill@2' })).evidence_level, 'not_yet_approved', 'a review alone does not approve it')
})

test('[D09] once a required resource expires, old references and old packages are refused, and the other org learns nothing', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'codex', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), guild = await w.session('lin', 'claude_code', 'guild', lin)
  const until = '2026-12-24T10:00:00Z', c = complete.resource                                            // two hours from the test clock
  const { ref } = await accept(mei, (await submit(lin, share('resource', { title: '旁白素材', payload: { ...c.payload, expires_at: until }, details: { ...c.details, valid_until: until } }))).submission_id)
  await markVerified(w, ref)
  const [id] = ref.split('@')
  await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) VALUES ('studio','need','asset','skill',1,'asset',$1,1,'uses_resource','required','t','user_mei')`, [id])
  await w.sql(`UPDATE asset_versions SET verified_at=now()+interval '1 day' WHERE org_id='studio' AND asset_id='skill' AND revision=1`)
  const suggested = async () => (await zhou.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true })).cards.map((x: any) => x.ref)
  assert((await suggested()).includes('skill@1'))
  assert.equal((await zhou.call('request_download', { ref })).ref, ref)

  const x = await mei.confirmed('request_export', { scope: 'all' })
  await drainOutbox(w.env)
  assert.equal((await mei.call('export_status', { export_id: x.export_id })).status, 'ready')
  assert((await w.sql('SELECT versions FROM exports WHERE export_id=$1', [x.export_id]))[0].versions.includes(ref))
  await issueTicket(w.env, 'user_mei', x.export_id)

  w.clock = new Date('2026-12-24T09:59:00Z')
  const lastMinute = await issueTicket(w.env, 'user_mei', x.export_id)
  w.clock = new Date('2026-12-24T10:00:30Z')                                                              // the ticket itself is still fresh
  await rejects(redeemDownload(w.env, 'user_mei', lastMinute.ticket), 'CONFLICT')
  await rejects(issueTicket(w.env, 'user_mei', x.export_id), 'CONFLICT')
  assert.notEqual((await mei.call('export_status', { export_id: x.export_id })).status, 'ready')
  await rejects(zhou.call('get_version', { ref }), 'NOT_FOUND')
  await rejects(zhou.call('request_download', { ref }), 'NOT_FOUND')
  assert(!(await suggested()).includes('skill@1'), 'what needs the resource is no longer suggested')

  // Same person, other organization: the old reference looks exactly like one that never existed.
  const none = await rejects(guild.call('get_version', { ref: 'never-was@1' }), 'NOT_FOUND')
  for (const op of ['get_version', 'request_download']) { const e = await rejects(guild.call(op, { ref }), 'NOT_FOUND'); assert.deepEqual([e.message, e.details], [none.message, none.details]) }
  await rejects(guild.call('export_status', { export_id: x.export_id }), 'NOT_FOUND')
  for (const out of [await guild.call('search_assets', { query: '旁白素材' }), await guild.call('search_assets', {}), await guild.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true })])
    assert(!/旁白|工作室|STUDIO|studio/.test(JSON.stringify(out)))
})

test('licenses: nothing by default, narrowing bumps the rights epoch at once, revoked stays revoked', async () => {
  const w = await world(), mei = await w.session('mei', 'codex', 'studio'), zhou = await w.session('zhou', 'codex', 'studio')
  const epoch = async () => (await w.sql(`SELECT rights_epoch::int AS n FROM orgs WHERE id='studio'`))[0].n
  const base = { action: 'create', license_id: 'client-a', label: '客户甲', purposes: ['internal_review'] }
  await rejects(zhou.call('manage_license', base), 'FORBIDDEN')
  await rejects((await w.connect('mei', 'chatgpt', { singleOrg: 'studio' })).call('manage_license', base), 'UNTRUSTED_SESSION')
  const start = await epoch(), made = await mei.call('manage_license', base)
  assert.deepEqual([made.can_read, made.can_modify, made.can_download, made.can_export, made.epoch], [false, false, false, false, 1])
  await rejects(mei.call('manage_license', base), 'CONFLICT')
  await mei.call('manage_license', { action: 'update', license_id: 'client-a', can_read: true, can_export: true, valid_until: '2027-06-01T00:00:00Z', expected_epoch: 1 })
  assert.equal(await epoch(), start + 1, 'adding an end date is narrowing')
  await mei.call('manage_license', { action: 'update', license_id: 'client-a', purposes: ['internal_review', 'internal_production'], valid_until: null })
  assert.equal(await epoch(), start + 1, 'widening is not')
  await rejects(mei.call('manage_license', { action: 'update', license_id: 'client-a', label: 'x', expected_epoch: 1 }), 'CONFLICT')
  await rejects(mei.call('manage_license', { action: 'update', license_id: 'client-a', valid_until: '2020-01-01T00:00:00Z' }), 'INVALID')
  await mei.call('manage_license', { action: 'update', license_id: 'client-a', can_export: false })
  assert.equal(await epoch(), start + 2)
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`)
  await rejects(mei.call('manage_license', { action: 'update', license_id: 'client-a', can_export: true }), 'UNAVAILABLE')
  assert.equal((await mei.call('manage_license', { action: 'revoke', license_id: 'client-a' })).status, 'revoked')
  assert.equal(await epoch(), start + 3)
  await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`)
  await rejects(mei.call('manage_license', { action: 'update', license_id: 'client-a', can_read: true }), 'CONFLICT')
  const lin = await w.session('lin', 'claude_code', 'studio')
  await rejects(lin.call('prepare_share', share('skill', { license_id: 'client-a' })), 'PRECONDITION')
  await rejects(lin.call('prepare_share', share('skill', { license_id: 'nope' })), 'NOT_FOUND')
})

test('a license that forbids changes, or lapses while a proposal waits, stops the proposal', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'codex', 'studio'), zhou = await w.session('zhou', 'codex', 'studio')
  const p = await lin.call('prepare_share', share('skill')); await lin.approve(p.intent_id)
  const s = await submit(lin, share('skill', { title: '等待中' }))
  await mei.call('manage_license', { action: 'update', license_id: LICENSE, can_modify: false, can_export: false })
  await rejects(zhou.call('prepare_share', share('skill', { asset_id: 'skill', base_revision: 1, export_allowed: false })), 'FORBIDDEN')
  await rejects(lin.call('commit_share', { intent_id: p.intent_id }), 'PRECONDITION')
  await rejects(accept(mei, s.submission_id), 'PRECONDITION')
  await mei.call('manage_license', { action: 'revoke', license_id: LICENSE })
  await rejects(accept(mei, s.submission_id), 'PRECONDITION')
})

test('grants: a person confirms them, each action is separate, they expire, and revoking works at once', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), mei = await w.session('mei', 'codex', 'studio')
  await w.join('wu', 'studio', ['member', 'maintainer'])
  const wu = await w.session('wu', 'codex', 'studio')
  const { ref } = await accept(mei, (await submit(lin, share('skill', { audience: 'restricted', reader_ids: ['user_lin'] }))).submission_id), asset_id = ref.split('@')[0]!
  await markVerified(w, ref)
  const grant = { asset_id, user_id: 'user_zhou', actions: ['read'], purpose: '复核', valid_until: '2026-12-24T09:00:00Z' }
  await rejects(zhou.call('grant_access', grant), 'FORBIDDEN')
  await rejects(wu.call('grant_access', grant), 'NOT_FOUND')                                              // a maintainer who cannot see it
  await rejects(mei.call('grant_access', { ...grant, user_id: 'user_stranger' }), 'NOT_FOUND')
  const asked = await mei.call('grant_access', grant)
  assert.equal(asked.status, 'confirmation_required')
  await rejects(zhou.call('get_version', { ref }), 'NOT_FOUND')
  const g = await mei.confirmed('grant_access', grant)
  assert.equal((await zhou.call('get_version', { ref })).ref, ref)
  await rejects(zhou.call('request_download', { ref }), 'FORBIDDEN')
  w.advance(61)
  await rejects(zhou.call('get_version', { ref }), 'NOT_FOUND')
  await mei.confirmed('grant_access', { ...grant, valid_until: undefined })
  await zhou.call('get_version', { ref })
  const before = (await w.sql(`SELECT rights_epoch::int AS n FROM orgs WHERE id='studio'`))[0].n
  await mei.call('revoke_access', { asset_id, user_id: 'user_zhou' })
  await rejects(zhou.call('get_version', { ref }), 'NOT_FOUND')
  assert.equal((await w.sql(`SELECT rights_epoch::int AS n FROM orgs WHERE id='studio'`))[0].n, before + 1)
  assert.equal((await mei.call('revoke_access', { grant_id: g.grant_id })).status, 'revoked')
  await rejects(mei.call('revoke_access', { grant_id: 'grant_none' }), 'NOT_FOUND')
  await rejects(mei.call('revoke_access', {}), 'INVALID')
})

test('suspending works at once, even while writes are paused, and promotes nothing else', async () => {
  const w = await world(), mei = await w.session('mei', 'codex', 'studio'), zhou = await w.session('zhou', 'codex', 'studio')
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`)
  await rejects(zhou.call('suspend_version', { ref: 'skill@1', reason: 'other' }), 'FORBIDDEN')
  assert.equal((await mei.call('suspend_version', { ref: 'skill@1', reason: 'critical_failure' })).status, 'suspended')
  await rejects(zhou.call('get_version', { ref: 'skill@1' }), 'NOT_FOUND')
  assert(!(await zhou.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true })).cards.some((c: any) => c.ref.startsWith('skill@')))
  assert.equal((await w.sql(`SELECT status FROM asset_versions WHERE org_id='studio' AND asset_id='skill' AND revision=2`))[0].status, 'candidate')
  assert.equal((await mei.call('suspend_version', { ref: 'skill@1', reason: 'other' })).status, 'suspended')
  await rejects(mei.call('suspend_version', { ref: 'nothing@1', reason: 'other' }), 'NOT_FOUND')
})
