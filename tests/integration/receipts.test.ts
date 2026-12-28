import test from 'node:test'
import assert from 'node:assert/strict'
import { drainOutbox } from '#domain/worker.ts'
import { ingestReceipt, rebuildFromReceipts, revealConnectorSecret, signature } from '#domain/receipts.ts'
import { rejects, type World } from '../harness.ts'
import { connect, deliver, delivery, EVENT, FIELDS, GRANT, headers, send, use, world } from './business.kit.ts'

const events = (w: World) => w.sql<{ n: number }>('SELECT count(*)::int AS n FROM receipt_events').then((r) => r[0]!.n)
const projections = async (w: World) => ({ current: await w.sql('SELECT * FROM delivery_current ORDER BY connector_id, project, delivery_id, revision'), links: await w.sql('SELECT * FROM use_delivery_links ORDER BY use_id, connector_id') })

test('connector keys: only references reach a model; the owner reads each key once', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), lin = await w.session('lin', 'claude_code', 'studio')
  await rejects(lin.call('create_connector', GRANT), 'FORBIDDEN')
  await rejects(mei.call('create_connector', { ...GRANT, fields: ['event_id', 'project', 'delivery_id', 'revision', 'status', 'review_ref'] }), 'INVALID')
  await rejects(mei.call('create_connector', { ...GRANT, projects: { a: 'x', b: 'x' } }), 'INVALID')
  await rejects(mei.call('create_connector', { ...GRANT, valid_until: '2026-12-01T00:00:00Z' }), 'INVALID')
  const single = await w.connect('mei', 'chatgpt', { singleOrg: 'studio' })
  await rejects(single.call('create_connector', GRANT), 'UNTRUSTED_SESSION')

  const made = await mei.confirmed('create_connector', GRANT)
  assert.deepEqual(Object.keys(made).sort(), ['connector_id', 'key_ref', 'key_url', 'next', 'status'])
  await rejects(revealConnectorSecret(w.env, 'user_lin', made.connector_id), 'NOT_FOUND')
  await rejects(revealConnectorSecret(w.env, 'user_mei', 'cn_missing'), 'NOT_FOUND')
  const { secret } = await revealConnectorSecret(w.env, 'user_mei', made.connector_id)
  await rejects(revealConnectorSecret(w.env, 'user_mei', made.connector_id), 'CONFLICT')

  const everything = JSON.stringify([made, await mei.call('list_connectors'), w.logs, ...await Promise.all(['connector_grants', 'idempotency', 'audit_log', 'confirmations', 'outbox'].map((t) => w.sql(`SELECT * FROM ${t}`)))])
  assert.equal(everything.includes(secret), false, 'the key is stored and returned nowhere else')
  assert.equal(everything.includes('test-only-master-key'), false)

  await mei.call('set_connector_state', { connector_id: made.connector_id, action: 'rotate' })
  assert.equal((await send(w, { id: made.connector_id, secret })).status, 401, 'the old key stops at once')
  const next = await revealConnectorSecret(w.env, 'user_mei', made.connector_id)
  assert.equal((await send(w, { id: made.connector_id, secret: next.secret })).status, 202)
})

test('ingest: bytes are authenticated before they are parsed, and nothing refused is kept', async () => {
  const w = await world(), c = await connect(w, await w.session('mei', 'claude_code', 'studio'))
  const body = JSON.stringify(EVENT), good = headers(w, c.secret, body)
  const post = (h: Record<string, string>, raw = body, id = c.id) => ingestReceipt(w.env, { connectorId: id, headers: h, rawBody: Buffer.from(raw) })
  for (const [why, reply] of Object.entries({
    'no headers': await post({}), 'wrong key': await post(headers(w, 'other', body)), 'changed body': await post(good, body.replace('accepted', 'rejected')),
    'same JSON, other bytes': await post(good, body + ' '), 'unknown connector': await post(good, body, 'cn_none'),
    'moved timestamp': await post({ ...good, 'a2a-timestamp': String(Number(good['a2a-timestamp']) + 1) }),
    'too old': await post(headers(w, c.secret, body, new Date(w.clock.getTime() - 301_000))), 'too new': await post(headers(w, c.secret, body, new Date(w.clock.getTime() + 301_000))),
    'unparsed garbage, unsigned': await post(good, '{not json'),
  })) assert.deepEqual([reply.status, reply.body['code']], [401, 'UNAUTHENTICATED'], why)
  assert.equal((await post(headers(w, c.secret, '{not json'), '{not json')).status, 422)
  assert.equal((await post(headers(w, c.secret, 'x'.repeat(20_000)), 'x'.repeat(20_000))).status, 413)
  assert.equal(await events(w), 0)
  assert.equal((await post({ 'A2A-Timestamp': good['a2a-timestamp'], 'A2A-Signature': good['a2a-signature'] })).status, 202, 'header names are case-insensitive')
  assert.equal(signature(c.secret, good['a2a-timestamp'], Buffer.from(body)), good['a2a-signature'])
})

test('[C12] an approved archive takes only whitelisted business fields and says nothing about private work or method', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), c = await connect(w, mei)
  const count = async () => (await w.sql(`SELECT (SELECT count(*) FROM submissions)::int AS submissions, (SELECT count(*) FROM uses)::int AS uses, (SELECT count(*) FROM asset_versions WHERE org_id='studio')::int AS versions, (SELECT count(*) FROM learning_events)::int AS learning`))[0]
  const before = await count(), bait = 'LOCAL-DRAFT-ONLY 小林没有分享的构思'
  for (const extra of [{ transcript: bait }, { note: bait }, { path: '/home/lin/drafts/ep7.md' }, { [bait]: 1 }, { rework_minutes: 5 }, { review_ref: bait }, { review_ref: '/home/lin/x' }, { review_ref: { text: bait } }, { project: 'other-series' }]) {
    const r = await send(w, c, extra)
    assert.equal(r.status, 422, JSON.stringify(Object.keys(extra)))
    assert.equal(JSON.stringify(r).includes('构思') || JSON.stringify(r).includes('/home'), false, 'refusals never repeat content')
  }
  assert.equal(await events(w), 0, 'a refused body is not stored')
  // The archive is the owner's own switch: while it is off a delivery counts nowhere, and on it goes with their approval.
  await mei.call('set_org_controls', { auto_archive: false })
  await deliver(w, c)
  assert.deepEqual((await mei.call('get_deliveries', {})).deliveries, [])
  await mei.confirmed('set_org_controls', { auto_archive: true }); await drainOutbox(w.env)
  const [stored] = await w.sql('SELECT payload FROM receipt_events')
  assert.deepEqual(Object.keys(stored.payload).sort(), [...FIELDS].sort())
  const seen = await mei.call('get_deliveries', {})
  assert.equal(seen.deliveries[0].status, 'accepted')
  assert.equal(seen.deliveries[0].methods, 'unknown', 'an accepted delivery does not imply that a skill was used')
  assert.deepEqual(await count(), before)
  const dump = JSON.stringify([w.logs, await w.sql('SELECT * FROM audit_log'), await w.sql('SELECT * FROM outbox'), await w.sql('SELECT * FROM receipt_events')])
  assert.equal(dump.includes('LOCAL-DRAFT-ONLY') || dump.includes('/home/lin'), false)
})

test('[C16] a repeated receipt counts once, a changed one is isolated, an unverified source is refused', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), c = await connect(w, mei)
  const [a, b] = await Promise.all([send(w, c), send(w, c)])
  assert.deepEqual([a!.status, b!.status], [202, 202])
  assert.equal(a!.body['receipt_id'], b!.body['receipt_id'], 'concurrent copies share one receipt')
  await drainOutbox(w.env)
  const before = await w.sql('SELECT * FROM receipt_events')
  assert.equal(before.length, 1)
  const changed = await send(w, c, { status: 'rejected' })
  assert.deepEqual([changed.status, changed.body['code']], [409, 'CONFLICT'])
  assert.deepEqual(await w.sql('SELECT * FROM receipt_events'), before, 'history is untouched')
  assert.equal((await mei.call('get_deliveries')).deliveries[0].status, 'accepted')

  await deliver(w, c, { event_id: 'e-18' })
  assert.equal((await mei.call('get_deliveries')).deliveries.length, 1)
  assert.deepEqual((await w.sql('SELECT state FROM receipt_events ORDER BY seq')).map((r) => r.state), ['applied', 'duplicate'], 'same ledger entry under a new id adds nothing')
  await deliver(w, c, { event_id: 'e-19', status: 'rejected' })
  const [d] = (await mei.call('get_deliveries')).deliveries
  assert.equal(d.status, 'conflict', 'two answers for one ledger revision are isolated')
  await deliver(w, c, { event_id: 'e-20', source_revision: 2 })
  assert.equal((await mei.call('get_deliveries')).deliveries[0].status, 'accepted', 'a newer ledger revision settles it')
  assert.equal((await send(w, { id: c.id, secret: 'forged' }, { event_id: 'e-21' })).status, 401)
  assert.equal((await send(w, c, { event_id: 'e-22', project: 'unmapped' })).status, 422)
  assert.equal(await events(w), 4)
})

test('[C17] a late use links only to the same org, project and revision; everything else stays unknown', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), lin = await w.session('lin', 'claude_code', 'guild')
  const c = await connect(w, mei, { projects: { story: 'story-in-house', other: 'other-in-house' } }), g = await connect(w, lin, { projects: { story: 'story-in-house' } })
  await deliver(w, c)
  await deliver(w, c, { event_id: 'e-other', project: 'other' })
  await deliver(w, c, { event_id: 'e-r2', revision: 2 })
  await deliver(w, g)
  w.advance(5)
  const u = await use(zhou, { delivery: delivery() })
  await use(zhou, { delivery: delivery('d-7') })                        // near miss
  await use(zhou, { delivery: delivery('d-07', 1, 'story') })           // external name is not a mapping
  await use(zhou, {})                                                   // same minute, no reference
  assert.deepEqual((await w.sql('SELECT org_id, use_id, project, revision FROM use_delivery_links')), [{ org_id: 'studio', use_id: u.use_id, project: 'story-in-house', revision: 1 }])
  const rows = (await mei.call('get_deliveries')).deliveries.map((d: any) => [d.project, d.revision, d.methods])
  assert.deepEqual(rows, [['other-in-house', 1, 'unknown'], ['story-in-house', 1, ['asset:skill@1']], ['story-in-house', 2, 'unknown']])
  assert.deepEqual((await lin.call('get_deliveries')).deliveries.map((d: any) => d.methods), ['unknown'], 'the other organization learns nothing')
  assert.equal(JSON.stringify(await mei.call('get_deliveries')).includes('zhou'), false, 'nobody is named')

  // The other way round: the uses are known first, and the receipt is for another revision or another project.
  const linked = await projections(w)
  await use(zhou, { delivery: delivery('d-50', 2) }); await use(zhou, { delivery: delivery('d-50', 1, 'other-in-house') })
  w.advance(5)
  await deliver(w, c, { event_id: 'e-50', delivery_id: 'd-50' })
  const links = () => w.sql('SELECT * FROM use_delivery_links ORDER BY use_id, connector_id')
  assert.deepEqual(await links(), linked.links)
  assert.equal((await mei.call('get_deliveries', { delivery_id: 'd-50' })).deliveries[0].methods, 'unknown')
  await rebuildFromReceipts(w.env, 'studio')                                                               // links everything again, without a filter
  assert.deepEqual(await links(), linked.links)
})

test('a use reported before the delivery arrives is linked when it does; a closed mapping links nothing new', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), c = await connect(w, mei)
  const links = async () => (await w.sql('SELECT count(*)::int AS n FROM use_delivery_links'))[0].n
  await use(zhou, { delivery: delivery() }); w.advance(1); await deliver(w, c)
  assert.equal(await links(), 1)
  w.advance(1); await mei.call('set_connector_state', { connector_id: c.id, action: 'pause' }); w.advance(1)
  await use(zhou, { delivery: delivery() })
  assert.equal(await links(), 1, 'no new link while paused')
  assert.equal((await send(w, c, { event_id: 'e-p' })).status, 503)
  await mei.call('set_connector_state', { connector_id: c.id, action: 'resume' })
  assert.equal(await links(), 2, 'caught up on resume')
  w.advance(1); await mei.confirmed('set_connector_state', { connector_id: c.id, action: 'revoke' }); w.advance(1)
  await use(zhou, { delivery: delivery() })
  assert.equal(await links(), 2)
  await rebuildFromReceipts(w.env, 'studio')
  assert.equal(await links(), 2, 'a rebuild after revocation keeps exactly the links that were valid')
  await rejects(mei.call('set_connector_state', { connector_id: c.id, action: 'resume' }), 'CONFLICT')
})

test('revocation and pauses are checked again when a stored event is applied', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), c = await connect(w, mei)
  assert.equal((await send(w, c)).status, 202)
  await w.sql('UPDATE connector_grants SET epoch=epoch+1')                       // approval changed between storing and applying
  await drainOutbox(w.env)
  assert.deepEqual((await w.sql('SELECT state, payload FROM receipt_events'))[0], { state: 'dropped', payload: {} })
  assert.deepEqual(await w.sql('SELECT * FROM delivery_current'), [])

  assert.equal((await send(w, c, { event_id: 'e-2' })).status, 202)
  await w.sql(`UPDATE orgs SET connectors_paused=true WHERE id='studio'`)
  await drainOutbox(w.env)
  assert.equal((await send(w, c, { event_id: 'e-3' })).status, 503, 'the organization switch stops intake')
  assert.deepEqual((await w.sql(`SELECT state FROM receipt_events WHERE event_id='e-2'`)), [{ state: 'received' }], 'and holds what is queued')
  await w.sql(`UPDATE orgs SET connectors_paused=false WHERE id='studio'`)
  await w.sql(`UPDATE outbox SET next_at=now() WHERE topic='receipts.sweep'`)
  await drainOutbox(w.env)
  assert.equal((await mei.call('get_deliveries')).deliveries.length, 1)

  assert.equal((await send(w, c, { event_id: 'e-4', delivery_id: 'd-9' })).status, 202)
  await mei.confirmed('set_connector_state', { connector_id: c.id, action: 'revoke' })
  await drainOutbox(w.env)
  assert.equal((await mei.call('get_deliveries')).deliveries.length, 1, 'in-flight events die with the approval')
  assert.equal((await send(w, c, { event_id: 'e-5' })).status, 401)
  const short = await connect(w, mei, { valid_until: '2026-12-24T09:00:00Z' })
  w.advance(61)
  assert.equal((await send(w, short)).status, 403, 'an expired approval accepts nothing')
})

test('while automatic archiving is off, events are kept but count nowhere; an import or the switch releases them', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), c = await connect(w, mei)
  await w.sql(`UPDATE orgs SET auto_archive=false WHERE id='studio'`)
  const current = async () => (await mei.call('get_deliveries')).deliveries.map((d: any) => d.delivery_id), states = async () => (await w.sql('SELECT event_id, state FROM receipt_events ORDER BY event_id')).map((r) => `${r.event_id}:${r.state}`)
  await use(zhou, { delivery: delivery() }); w.advance(1)
  for (const id of ['1', '2', '3']) { const r = await send(w, c, { event_id: `w-${id}`, delivery_id: `d-0${Number(id) + 6}` }); assert.deepEqual([r.status, r.body['status']], [202, 'received']) }
  await drainOutbox(w.env)
  assert.deepEqual([await current(), await states()], [[], ['w-1:received', 'w-2:received', 'w-3:received']])
  assert.deepEqual(await w.sql('SELECT * FROM use_delivery_links'), [])
  const listed = await mei.call('list_connectors')
  assert.deepEqual([listed.auto_archive, listed.connectors[0].waiting], [false, 3])
  // Resuming a connector sweeps too, and must not get round the switch.
  await mei.call('set_connector_state', { connector_id: c.id, action: 'pause' }); await mei.call('set_connector_state', { connector_id: c.id, action: 'resume' })
  await drainOutbox(w.env)
  assert.deepEqual(await current(), [])

  // A person imports one record that is waiting and one that is new. Both apply; the rest go on waiting.
  const p = await mei.call('import_preview', { connector_id: c.id, format: 'csv', content: `${FIELDS.join()}\nw-2,story,d-08,1,1,accepted,r-2\nnew,story,d-20,1,1,accepted,r-2\n` })
  assert.deepEqual([p.can_commit, p.counts.ready, p.counts.duplicate], [true, 2, 0])
  assert.deepEqual(await mei.confirmed('import_commit', { import_id: p.import_id }), { import_id: p.import_id, status: 'committed', stored: 2, duplicate: 0 })
  await drainOutbox(w.env)
  assert.deepEqual([await current(), await states()], [['d-08', 'd-20'], ['new:applied', 'w-1:received', 'w-2:applied', 'w-3:received']])

  // set_org_controls belongs to another module; this is what it does when the switch goes on.
  await w.sql(`UPDATE orgs SET auto_archive=true WHERE id='studio'`)
  await w.sql(`INSERT INTO outbox(org_id,topic,event_key,payload) VALUES ('studio','receipts.sweep','auto_archive:req-1','{}')`)
  await drainOutbox(w.env)
  assert.deepEqual(await current(), ['d-07', 'd-08', 'd-09', 'd-20'])
  assert.equal((await w.sql('SELECT * FROM use_delivery_links')).length, 1, 'the use reported meanwhile is linked now')
  await deliver(w, c, { event_id: 'w-4', delivery_id: 'd-30' })
  assert.equal((await current()).length, 5)
})

test('current state and links can be rebuilt from the event history alone', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), c = await connect(w, mei)
  const script = [{}, { event_id: 'a', source_revision: 3, status: 'withdrawn' }, { event_id: 'b', source_revision: 2 }, { event_id: 'c', delivery_id: 'd-8' }, { event_id: 'd', delivery_id: 'd-8', status: 'rejected' }, { event_id: 'e', delivery_id: 'd-9', source_revision: 5 }]
  for (const [i, e] of script.entries()) { w.advance(1); await deliver(w, c, e); if (i % 2) await use(zhou, { delivery: delivery(i === 5 ? 'd-9' : 'd-07') }) }
  const live = await projections(w)
  assert.equal(live.links.length, 3)
  await w.sql(`UPDATE delivery_current SET status='accepted', conflicted=false, source_revision=99`)
  await w.sql('DELETE FROM use_delivery_links')
  assert.deepEqual(await rebuildFromReceipts(w.env, 'studio'), { events: 6, links: 3 })
  assert.deepEqual(await projections(w), live)
})

test('records disappear when the approved retention ends', async () => {
  // The queue goes by the clock of the database. The story lies ahead of it, or the work for its later days would be taken up on the first one.
  const w = await world(); w.clock = new Date('2099-12-24T08:00:00Z')
  const mei = await w.session('mei', 'claude_code', 'studio'), c = await connect(w, mei, { retention_days: 2, valid_until: '2100-06-01T00:00:00Z' })
  await deliver(w, c); w.advance(2 * 1440); await deliver(w, c, { event_id: 'new', delivery_id: 'd-08' }); w.advance(1440)
  assert.equal((await w.sql(`UPDATE outbox SET next_at=now() WHERE topic='receipts.purge' AND event_key LIKE '%2099-12-27' RETURNING 1`)).length, 1)
  await drainOutbox(w.env)
  assert.deepEqual((await w.sql('SELECT event_id FROM receipt_events')).map((r) => r.event_id), ['new'])
  assert.deepEqual((await w.sql('SELECT delivery_id FROM delivery_current')).map((r) => r.delivery_id), ['d-08'])
})
