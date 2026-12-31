import test from 'node:test'
import assert from 'node:assert/strict'
import { rejects } from '../harness.ts'
import { drainOutbox } from '#domain/worker.ts'
import { issueTicket, redeemDownload } from '#domain/downloads.ts'
import { LICENSE, accept, approve, complete, markVerified, share, submit, world } from './assets-fixtures.ts'

test('[A06] a reader without the download right is refused, and nobody ever gets a link that could be passed on', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), mei = await w.session('mei', 'codex', 'studio')
  const { ref } = await accept(mei, (await submit(lin, share('skill', { audience: 'restricted', reader_ids: ['user_zhou'] }))).submission_id)
  await approve(mei, mei, ref)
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
  assert.equal((await mei.confirmed('leave_org', { org_id: 'studio' })).status, 'left')
  await rejects(mei.call('get_version', { ref: 'skill@1' }), 'ORG_NOT_SELECTED')
  // The organization keeps what was approved, unchanged, including the version the leaver wrote. That a candidate waits is said the first time only.
  assert.deepEqual([kept.attention.to_check, 'attention' in await zhou.call('get_version', { ref: 'skill@1' })], [1, false]); delete kept.attention
  const { newer_version: _a, maintainer: nobody, ...now } = await zhou.call('get_version', { ref: 'skill@1' }), { newer_version: _b, maintainer: before, ...then } = kept
  assert.deepEqual([before, nobody], ['mei', null], 'whoever reads it is told that nobody looks after it now')
  assert.deepEqual(now, then)
  assert.equal((await lin.call('get_version', { ref: 'skill@1' })).usable, true)
  await zhou.confirmed('assign_maintainer', { type: 'asset', id: 'skill', user_id: 'user_zhou' })
  assert.equal((await w.sql(`SELECT maintainer_id FROM assets WHERE org_id='studio' AND asset_id='skill'`))[0].maintainer_id, 'user_zhou')
  const seen = await zhou.call('get_version', { ref: 'skill@2' })
  assert.deepEqual([seen.author, seen.status], [null, 'candidate'], 'who wrote it shows after the review')
  const review = await zhou.confirmed('record_review', { target: 'asset:skill@2', sample_digest: 'set-1', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '相邻区间不再误报' })
  assert(review); assert.equal((await zhou.call('get_version', { ref: 'skill@2' })).author, 'mei')
  assert.deepEqual(await w.sql(`SELECT reviewer_id, independent, verdict FROM reviews WHERE target_id='skill' AND target_rev=2`), [{ reviewer_id: 'user_zhou', independent: true, verdict: 'pass' }])
  assert.equal((await zhou.call('get_version', { ref: 'skill@2' })).evidence_level, 'not_yet_approved', 'a review alone does not approve it')
})

test('[D09] once a required resource expires, old references and old packages are refused, and the other org learns nothing', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'codex', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), guild = await w.session('lin', 'claude_code', 'guild', lin)
  const until = '2026-12-24T10:00:00Z', c = complete.resource                                            // two hours from the test clock
  const { ref } = await accept(mei, (await submit(lin, share('resource', { title: '旁白素材', payload: { ...c.payload, expires_at: until }, details: { ...c.details, valid_until: until } }))).submission_id)
  await approve(mei, mei, ref)
  // A method that cannot do without it: accepted, linked, then reviewed and approved.
  const { ref: method } = await accept(mei, (await submit(lin, share('skill', { title: '配旁白的方法' }))).submission_id)
  await mei.call('link_assets', { src: `asset:${method}`, dst: `asset:${ref}`, relation: 'uses_resource', requirement: 'required', basis: '没有这份素材就不能配音' })
  await approve(mei, mei, method)
  const suggested = async () => (await zhou.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true })).cards.map((x: any) => x.ref)
  assert((await suggested()).includes(method))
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
  assert(!(await suggested()).includes(method), 'what needs the resource is no longer suggested')
  const running = (await zhou.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true, in_progress_ref: method })).in_progress
  assert.equal(running.blocked, true, 'and a task already using it is stopped'); assert.match(running.notice, /重新选择/)

  // Same person, other organization: the old reference looks exactly like one that never existed.
  const none = await rejects(guild.call('get_version', { ref: 'never-was@1' }), 'NOT_FOUND')
  for (const op of ['get_version', 'request_download']) for (const old of [ref, method]) { const e = await rejects(guild.call(op, { ref: old }), 'NOT_FOUND'); assert.deepEqual([e.message, e.details], [none.message, none.details]) }
  await rejects(guild.call('export_status', { export_id: x.export_id }), 'NOT_FOUND')
  for (const out of [await guild.call('search_assets', { query: '旁白素材' }), await guild.call('search_assets', {}), await guild.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true })])
    assert(!/旁白|工作室|STUDIO|studio/.test(JSON.stringify(out)))
})

test('[D09] a method whose required resource has expired is not usable by its fixed reference either', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'codex', 'studio'), zhou = await w.session('zhou', 'codex', 'studio')
  const until = '2026-12-24T10:00:00Z', c = { ...complete.resource, details: { ...complete.resource.details, allowed_uses: ['internal_review', 'internal_production'] } }
  const made = async (kind: 'resource' | 'skill', more = {}) => (await accept(mei, (await submit(lin, share(kind, more))).submission_id)).ref as string
  const need = await made('resource', { payload: { ...c.payload, expires_at: until }, details: { ...c.details, valid_until: until } }); await approve(mei, mei, need)
  const ref = await made('skill', { title: '配旁白的方法' })
  await mei.call('link_assets', { src: `asset:${ref}`, dst: `asset:${need}`, relation: 'uses_resource', requirement: 'required', basis: '没有这份素材就不能配音' }); await approve(mei, mei, ref)
  const adopt = () => zhou.call('report_use', { explicit: true, ref: `asset:${ref}`, purpose: 'internal_production', task_alias: '第七集旁白' })
  assert.equal((await zhou.call('get_version', { ref })).usable, true); await adopt()
  w.clock = new Date('2026-12-24T10:00:30Z')
  const later = await zhou.call('get_version', { ref })
  assert.equal(later.usable, false, 'the text says it can no longer be used'); assert.ok(later.notice)
  assert(!JSON.stringify(later).includes(need), 'without naming what is missing')
  await rejects(adopt(), 'PRECONDITION'); await assert.rejects(adopt(), (e: Error) => e.message === later.notice && !e.message.includes(need), 'and recording says what reading said')
})

test('[D09] search, a workflow and the hint about a newer version say the same once a required resource has expired', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'codex', 'studio'), zhou = await w.session('zhou', 'codex', 'studio')
  const until = '2026-12-24T10:00:00Z', c = complete.resource
  const made = async (kind: 'resource' | 'workflow', more = {}, needs?: string) => {
    const { ref } = await accept(mei, (await submit(lin, share(kind, more))).submission_id)
    if (needs) await mei.call('link_assets', { src: `asset:${ref}`, dst: `asset:${needs}`, relation: 'uses_resource', requirement: 'required', basis: '交付要用这份素材' })
    await approve(mei, mei, ref); return ref as string
  }
  const need = await made('resource', { payload: { ...c.payload, expires_at: until }, details: { ...c.details, valid_until: until } })
  const old = await made('workflow', { title: '配旁白的流程' }), ref = await made('workflow', { title: '配旁白的流程', asset_id: old.split('@')[0], base_revision: 1, payload: { ...complete.workflow.payload, sequence: '核对母版，配旁白，再交付' } }, need)
  const found = async (s = zhou) => (await s.call('search_assets', { ref })).items[0], step = () => zhou.call('check_workflow', { ref, next_step: 'deliver' }), newer = async () => (await zhou.call('get_version', { ref: old })).newer_version?.ref
  assert.deepEqual([(await found()).usable, (await step()).can_continue, await newer()], [true, false, ref])
  w.clock = new Date('2026-12-24T10:00:30Z')
  const seen = await found(), full = await zhou.call('get_version', { ref })
  assert.deepEqual([seen.usable, seen.reason, full.reason], [false, undefined, undefined], 'members are not told what is missing')
  assert.deepEqual([(await found(mei)).reason, (await mei.call('get_version', { ref })).reason], ['requirement_unavailable', 'requirement_unavailable'])
  await rejects(step(), 'PRECONDITION')
  assert.equal(await newer(), undefined, 'a version that cannot be used is not offered as the newer one')
  assert.equal((await zhou.call('get_version', { ref: old })).usable, true, 'the older version does not need it')
})

test('licenses: nothing by default, narrowing bumps the rights epoch at once, revoked stays revoked', async () => {
  const w = await world(), mei = await w.session('mei', 'codex', 'studio'), zhou = await w.session('zhou', 'codex', 'studio')
  const epoch = async () => (await w.sql(`SELECT rights_epoch::int AS n FROM orgs WHERE id='studio'`))[0].n
  const base = { action: 'create', license_id: 'client-a', label: '客户甲', purposes: ['internal_review'] }
  await rejects(zhou.call('manage_license', base), 'FORBIDDEN')
  await rejects((await w.connect('mei', 'chatgpt', { singleOrg: 'studio' })).call('manage_license', base), 'UNTRUSTED_SESSION')
  const start = await epoch(), made = await mei.confirmed('manage_license', base)
  assert.deepEqual([made.can_read, made.can_modify, made.can_download, made.can_export, made.epoch], [false, false, false, false, 1])
  await rejects(mei.call('manage_license', base), 'CONFLICT')
  await mei.confirmed('manage_license', { action: 'update', license_id: 'client-a', can_read: true, can_export: true, valid_until: '2027-06-01T00:00:00Z', expected_epoch: 1 })
  assert.equal(await epoch(), start + 1, 'adding an end date is narrowing')
  await mei.confirmed('manage_license', { action: 'update', license_id: 'client-a', purposes: ['internal_review', 'internal_production'], valid_until: null })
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

test('allowing more under a license needs the owner on the trusted page; allowing less works at once, even while writes are paused', async () => {
  const w = await world(), mei = await w.session('mei', 'codex', 'studio'), zhou = await w.session('zhou', 'codex', 'studio')
  const update = (more: object) => ({ action: 'update', license_id: LICENSE, ...more }), now = async () => (await w.sql(`SELECT epoch, can_download, can_export, purposes, valid_until FROM licenses WHERE license_id=$1`, [LICENSE]))[0]
  assert.equal((await mei.call('manage_license', update({ can_download: false, can_export: false, valid_until: '2027-06-01T00:00:00Z' }))).epoch, 2)
  await rejects(zhou.call('request_download', { ref: 'skill@1' }), 'FORBIDDEN')
  const before = await now()
  for (const more of [{ can_download: true }, { can_export: true }, { purposes: ['internal_production', 'internal_review', 'commercial'] }, { valid_until: null }, { valid_until: '2027-07-01T00:00:00Z' }, { valid_from: '2026-11-01T00:00:00Z' }, { can_read: false, can_export: true }])
    assert.equal((await mei.call('manage_license', update(more))).status, 'confirmation_required', JSON.stringify(more))
  assert.equal((await mei.call('manage_license', { action: 'create', license_id: 'new', label: '新', purposes: ['x'] })).status, 'confirmation_required')
  assert.deepEqual([await now(), (await w.sql(`SELECT count(*)::int AS n FROM licenses WHERE license_id='new'`))[0].n], [before, 0])
  await rejects(zhou.call('request_download', { ref: 'skill@1' }), 'FORBIDDEN')

  const ask = await mei.call('manage_license', update({ can_download: true }))
  assert.deepEqual(ask.preview.变化, [{ field: '允许下载', before: false, after: true }]); assert(ask.preview.影响的版本数 > 5)
  await mei.approve(ask.intent_id)
  // What was approved starts from the terms on the page. If they changed since, the person looks again.
  assert.equal((await mei.call('manage_license', update({ purposes: ['internal_production'] }))).epoch, 3)
  await rejects(mei.call('manage_license', {}, { intentId: ask.intent_id }), 'CONFLICT')
  assert.equal((await now()).can_download, false)
  assert.equal((await mei.confirmed('manage_license', update({ can_download: true }))).can_download, true)
  assert.equal((await zhou.call('request_download', { ref: 'skill@1' })).ref, 'skill@1')
  assert.equal((await mei.call('manage_license', update({ label: '新名称' }))).label, '新名称', 'a new name allows nothing more')

  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`)
  assert.equal((await mei.call('manage_license', update({ can_download: false }))).can_download, false)
  for (const more of [{ can_download: true }, { label: '别的' }]) await rejects(mei.call('manage_license', update(more)), 'UNAVAILABLE')
})

test('list_licenses shows members what they may share under, and owners everything they manage', async () => {
  const w = await world(), mei = await w.session('mei', 'codex', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), guild = await w.session('lin', 'codex', 'guild')
  const make = (license_id: string, more = {}) => mei.confirmed('manage_license', { action: 'create', license_id, label: `名称 ${license_id}`, purposes: ['internal_review'], can_read: true, ...more })
  await make('client-a', { valid_until: '2027-06-01T00:00:00Z' }); await make('later', { valid_from: '2027-01-01T00:00:00Z' }); await make('gone'); await mei.call('manage_license', { action: 'revoke', license_id: 'gone' })
  const seen = await zhou.call('list_licenses')
  assert.deepEqual(seen.items.map((l: any) => l.license_id), ['client-a', LICENSE])
  assert.deepEqual(JSON.parse(JSON.stringify(seen.items[0])), { license_id: 'client-a', label: '名称 client-a', purposes: ['internal_review'], can_read: true, can_modify: false, can_download: false, can_export: false, valid_until: '2027-06-01T00:00:00.000Z' })
  const all = await mei.call('list_licenses'), of = (id: string) => all.items.find((l: any) => l.license_id === id)
  assert.deepEqual(all.items.map((l: any) => l.license_id), ['client-a', 'gone', 'later', LICENSE])
  assert.deepEqual([of('gone').status, of('gone').epoch, of('client-a').versions, of(LICENSE).versions > 5], ['revoked', 2, 0, true])
  assert.equal((await mei.call('manage_license', { action: 'update', license_id: 'client-a', can_read: false, expected_epoch: of('client-a').epoch })).epoch, 2)
  const first = await mei.raw('list_licenses', { limit: 3 }), rest = await mei.raw('list_licenses', { limit: 3, cursor: first.next_cursor })
  assert.deepEqual([(first.data as any).items.length, (rest.data as any).items.map((l: any) => l.license_id), rest.next_cursor], [3, [LICENSE], undefined])
  assert.deepEqual((await guild.call('list_licenses')).items.map((l: any) => l.license_id), ['guild-internal-demo'])
  assert.match((await rejects(zhou.call('prepare_share', share('skill', { license_id: 'guessed' })), 'NOT_FOUND')).message, /list_licenses/)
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
  const asked = await mei.call('grant_access', { ...grant })
  assert.equal(asked.status, 'confirmation_required')
  assert.deepEqual([asked.preview.title, asked.preview.asset_id], ['示例 skill', asset_id], 'the page says what is being opened up')
  assert.equal((await mei.call('grant_access', { ...grant, revision: 1 })).preview.title, '示例 skill')
  await rejects(zhou.call('get_version', { ref }), 'NOT_FOUND')
  const g = await mei.confirmed('grant_access', { ...grant })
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
  await rejects(zhou.confirmed('suspend_version', { ref: 'skill@1', reason: 'other' }), 'FORBIDDEN')
  const COPIES = '已经读到、复制或下载到本地的内容无法远程收回。', stopped = await mei.confirmed('suspend_version', { ref: 'skill@1', reason: 'critical_failure' }); assert.deepEqual([stopped.status, stopped.note], ['suspended', COPIES])
  await rejects(zhou.call('get_version', { ref: 'skill@1' }), 'NOT_FOUND')
  assert(!(await zhou.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true })).cards.some((c: any) => c.ref.startsWith('skill@')))
  assert.equal((await w.sql(`SELECT status FROM asset_versions WHERE org_id='studio' AND asset_id='skill' AND revision=2`))[0].status, 'candidate')
  assert.deepEqual(await mei.call('suspend_version', { ref: 'skill@1', reason: 'other' }), { ref: 'skill@1', status: 'suspended', past_work: '登记过使用它的同事，可以回头看看以前的工作要不要重做。只有他们自己看得到是哪些工作。', note: COPIES })
  await rejects(mei.confirmed('suspend_version', { ref: 'nothing@1', reason: 'other' }), 'NOT_FOUND')
})

test('only the assigned maintainer or an owner decides who has access; a hidden asset looks missing', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), mei = await w.session('mei', 'codex', 'studio')
  await w.join('ana', 'studio', ['member', 'maintainer'])
  const ana = await w.session('ana', 'codex', 'studio')
  const { ref } = await accept(mei, (await submit(lin, share('skill', { audience: 'restricted', reader_ids: ['user_zhou'] }))).submission_id), asset_id = ref.split('@')[0]!
  await markVerified(w, ref)
  const give = { asset_id, user_id: 'user_zhou', actions: ['download'], purpose: '复核' }, take = { asset_id, user_id: 'user_zhou' }
  const [{ grant_id }] = await w.sql(`SELECT grant_id FROM grants WHERE asset_id=$1 AND user_id='user_zhou'`, [asset_id])
  // Hidden from ana: every way of asking gives the answer for something that does not exist.
  const none = await rejects(ana.call('revoke_access', { asset_id: 'never-was', user_id: 'user_zhou' }), 'NOT_FOUND')
  for (const [op, input] of [['revoke_access', take], ['revoke_access', { grant_id }], ['grant_access', give]] as const) { const e = await rejects(ana.call(op, input), 'NOT_FOUND'); assert.deepEqual([e.message, e.details], [none.message, none.details]) }
  assert.equal((await zhou.call('get_version', { ref })).ref, ref)
  // Able to read it, still not hers to give or take.
  await mei.confirmed('grant_access', { ...give, user_id: 'user_ana', actions: ['read'] })
  await rejects(ana.call('grant_access', give), 'FORBIDDEN')
  await rejects(ana.call('revoke_access', take), 'FORBIDDEN')
  // An approval given while she maintained it is worth nothing once somebody else does.
  await mei.confirmed('assign_maintainer', { type: 'asset', id: asset_id, user_id: 'user_ana' })
  const ask = await ana.call('grant_access', { ...give }); await ana.approve(ask.intent_id)
  await mei.confirmed('assign_maintainer', { type: 'asset', id: asset_id, user_id: 'user_mei' })
  await rejects(ana.call('grant_access', {}, { intentId: ask.intent_id }), 'FORBIDDEN')
  await mei.confirmed('assign_maintainer', { type: 'asset', id: asset_id, user_id: 'user_ana' })
  await ana.confirmed('grant_access', give)
  assert.equal((await zhou.call('request_download', { ref })).ref, ref)
  await ana.call('revoke_access', take)
  await rejects(zhou.call('get_version', { ref }), 'NOT_FOUND')
  // Stopping something dangerous stays open to every maintainer.
  assert.equal((await ana.confirmed('suspend_version', { ref: 'skill@1', reason: 'critical_failure' })).status, 'suspended')
})

test('a grant and a removal at the same moment never leave the removed person with access', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'codex', 'studio')
  const { ref } = await accept(mei, (await submit(lin, share('skill', { audience: 'restricted', reader_ids: ['user_lin'] }))).submission_id), asset_id = ref.split('@')[0]!
  const live = async () => (await w.sql(`SELECT count(*)::int AS n FROM grants g JOIN memberships m USING (org_id,user_id) WHERE g.status='active' AND m.status<>'active'`))[0].n
  for (const [op, actor, input] of [['remove_member', 'mei', (id: string) => ({ user_id: id })], ['leave_org', '', () => ({ org_id: 'studio' })]] as const) for (let i = 0; i < 6; i++) {
    const name = `${op.slice(0, 2)}${i}`; await w.join(name, 'studio')
    const g = await mei.call('grant_access', { asset_id, user_id: `user_${name}`, actions: ['read'], purpose: '复核' }); await mei.approve(g.intent_id)
    const by = actor ? mei : await w.session(name, 'codex', 'studio'), end = await by.call(op, input(`user_${name}`))
    await by.approve(end.intent_id)
    const [given, ended] = await Promise.allSettled([mei.call('grant_access', {}, { intentId: g.intent_id }), new Promise((r) => setTimeout(r, i % 4)).then(() => by.call(op, {}, { intentId: end.intent_id }))])
    assert.equal(ended.status, 'fulfilled'); if (given.status === 'rejected') assert.equal(given.reason.code, 'NOT_FOUND')
  }
  assert.equal(await live(), 0)
  // The same, held open on purpose: the grant has to wait for a removal that has started.
  await w.join('kim', 'studio')
  const g = await mei.call('grant_access', { asset_id, user_id: 'user_kim', actions: ['read'], purpose: '复核' }); await mei.approve(g.intent_id)
  let waiting: Promise<unknown> | undefined
  await w.env.db.tx({ user: 'user_mei', org: 'studio' }, async (tx) => {
    await tx.lock('members:studio')
    await tx.run(`UPDATE memberships SET status='removed', epoch=epoch+1 WHERE org_id='studio' AND user_id='user_kim'`)
    await tx.run(`UPDATE grants SET status='revoked' WHERE org_id='studio' AND user_id='user_kim'`)
    waiting = rejects(mei.call('grant_access', {}, { intentId: g.intent_id }), 'NOT_FOUND'); waiting.catch(() => {})
    await new Promise((r) => setTimeout(r, 300))
  })
  await waiting
  assert.equal(await live(), 0)
})

test('settling a contradiction stops finished packages that hold the losing version, and only its own maintainer may restore a version that way', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'codex', 'studio')
  await w.join('ana', 'studio', ['member', 'maintainer'])
  const ana = await w.session('ana', 'codex', 'studio'), old = await mei.call('get_version', { ref: 'knowledge@1' })
  const { ref, conflicts } = await accept(ana, (await submit(lin, share('knowledge', { payload: { ...complete.knowledge.payload, scope: old.payload.scope }, title: '另一份依据' }))).submission_id)
  assert.equal(conflicts[0].with, 'knowledge@1')
  const x = await mei.confirmed('request_export', { scope: 'all' }); await drainOutbox(w.env)
  assert.equal((await mei.call('export_status', { export_id: x.export_id })).status, 'ready'); await issueTicket(w.env, 'user_mei', x.export_id)
  const decide = { issue_ids: conflicts[0].issue_ids, reason: '客户确认以新的一份为准' }
  await rejects(ana.call('resolve_conflict', { ...decide, keep_ref: 'knowledge@1' }), 'FORBIDDEN')           // mei maintains that one
  assert.deepEqual((await ana.call('resolve_conflict', { ...decide, keep_ref: ref })).suspended, ['knowledge@1'])
  assert.notEqual((await mei.call('export_status', { export_id: x.export_id })).status, 'ready')
  await rejects(issueTicket(w.env, 'user_mei', x.export_id), 'CONFLICT')
})

test('an owner who does not see every version cannot open more than they see', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'codex', 'studio')
  await w.join('ana', 'studio', ['member', 'owner']); await w.join('kim', 'studio')
  const ana = await w.session('ana', 'codex', 'studio'), kim = await w.session('kim', 'codex', 'studio')
  const open = (await accept(mei, (await submit(lin, share('skill', { title: '公开的一版' }))).submission_id)).ref as string, id = open.split('@')[0]!; await markVerified(w, open)
  const hidden = (await accept(mei, (await submit(mei, share('skill', { title: '只给少数人的一版', asset_id: id, base_revision: 1, audience: 'restricted', reader_ids: ['user_mei'], payload: { ...complete.skill.payload, steps: '另一种做法' } }))).submission_id)).ref as string; await markVerified(w, hidden)
  await rejects(ana.call('get_version', { ref: hidden }), 'NOT_FOUND'); await rejects(kim.call('get_version', { ref: hidden }), 'NOT_FOUND')
  const all = (user_id: string) => ({ asset_id: id, user_id, actions: ['read'], purpose: '试用' })
  for (const who of ['user_kim', 'user_ana']) await rejects(ana.confirmed('grant_access', all(who)), 'PRECONDITION')
  // The number of a version she does not see says no more than that nothing was found.
  await rejects(ana.confirmed('grant_access', { ...all('user_kim'), revision: 2 }), 'NOT_FOUND')
  await ana.confirmed('grant_access', { ...all('user_kim'), revision: 1 }); await rejects(kim.call('get_version', { ref: hidden }), 'NOT_FOUND')
  // Approved while she maintained it, used after somebody else took over.
  await w.sql(`UPDATE assets SET maintainer_id='user_ana' WHERE asset_id=$1`, [id])
  const asked = await ana.call('grant_access', all('user_kim')); await ana.approve(asked.intent_id)
  await w.sql(`UPDATE assets SET maintainer_id='user_mei' WHERE asset_id=$1`, [id])
  await rejects(ana.call('grant_access', {}, { intentId: asked.intent_id }), 'PRECONDITION'); await rejects(kim.call('get_version', { ref: hidden }), 'NOT_FOUND')
  await mei.confirmed('grant_access', all('user_kim')); assert.equal((await kim.call('get_version', { ref: hidden })).ref, hidden)
})
