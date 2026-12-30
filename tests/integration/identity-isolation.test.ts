import test from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world, type Session } from '../harness.ts'
import { allOps } from '#domain/registry.ts'


test('[I05] searching before an org is selected asks for a selection and returns no title, excerpt or count', async () => {
  const w = await world(), unselected = await w.connect('lin')
  const titles = (await w.sql('SELECT title FROM asset_versions')).map((r) => r.title)
  assert(titles.length > 5)
  assert((await (await w.session('lin', 'codex', 'studio')).call('search_assets', { query: '字幕' })).items.length > 0, 'the same search does find things once an org is selected')
  const noMatch = await rejects(unselected.call('search_assets', { query: 'zzz-nothing' }), 'ORG_NOT_SELECTED')
  // Every org operation, not only search, and whether or not anything would have matched.
  for (const o of allOps.filter((x) => x.scope === 'org')) {
    const e = await rejects(unselected.call(o.name, { query: '字幕' }), 'ORG_NOT_SELECTED')
    assert.match(e.message, /先选择/)
    assert.deepEqual([e.message, e.details], [noMatch.message, undefined], `${o.name} answers the same whatever exists`)
    assert(!titles.some((t) => e.message.includes(t)) && !/\d/.test(e.message))
  }
  const fixed = await w.connect('lin', 'other')
  await w.sql(`UPDATE connections SET mode='single_org' WHERE id=$1`, [fixed.principal.connectionId])
  await rejects(fixed.call('search_assets', { query: '字幕' }), 'ORG_NOT_SELECTED')
})

test('[S01] two windows of one connection alternate a hundred requests and each only ever shows its own org', async (t) => {
  const w = await world()
  const studio = await w.session('lin', 'claude_code', 'studio'), guild = await w.session('lin', 'claude_code', 'guild', studio)
  assert.equal(studio.principal.connectionId, guild.principal.connectionId)
  // The same name, id and revision in both orgs, told apart only by the marker inside.
  const marker = { studio: 'STUDIO-ONLY', guild: 'GUILD-ONLY' }
  for (const org of ['studio', 'guild'] as const) {
    await w.sql(`INSERT INTO assets VALUES ($1,'same-name','skill','user_lin')`, [org])
    await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status,verified_at) VALUES ($1,'same-name',1,'skill','字幕检查','user_lin','lin','org','r',$2,$3,'d','verified',$4)`,
      [org, `${org}-internal-demo`, { inputs: '两个字幕区间', steps: marker[org], outputs: marker[org] }, w.clock])
  }
  const check = async (s: Session, org: 'studio' | 'guild') => {
    const found = (await s.call('search_assets', { query: '字幕检查' })).items.filter((i: any) => i.title === '字幕检查'), read = await s.call('get_version', { ref: 'same-name@1' })
    assert.deepEqual(found.map((i: any) => i.ref), ['same-name@1'])
    assert.equal(read.payload.steps, marker[org])
    assert(!JSON.stringify([found, read]).includes(marker[org === 'studio' ? 'guild' : 'studio']))
  }
  for (let i = 0; i < 50; i++) { await check(studio, 'studio'); await check(guild, 'guild') }
  // And interleaved on the shared connection pool rather than politely one after another.
  // Not answered in time is neither isolated nor mixed up, so it is counted by itself. A wrong answer fails whatever else happens.
  for (const n of [1, 5, 10, 25, 50, 100]) {
    const did = { right: 0, unavailable: 0, refused: 0 }, at = performance.now()
    await Promise.all(Array.from({ length: n }, async (_, i) => {
      try { await (i % 2 ? check(guild, 'guild') : check(studio, 'studio')); did.right++ } catch (e: any) { if (e.name === 'AssertionError' || !e.code) throw e; did[e.code === 'UNAVAILABLE' ? 'unavailable' : 'refused']++ }
    }))
    t.diagnostic(`${n} at once: ${JSON.stringify(did)}, ${Math.round(performance.now() - at)} ms`); assert.deepEqual(did, { right: n, unavailable: 0, refused: 0 }, `${n} at once: no wrong answer, but not all were answered`)
  }
})

test('[S02] versions and links of one org are refused in the other org\'s window exactly as if they did not exist', async () => {
  const w = await world()
  const studio = await w.session('lin', 'claude_code', 'studio'), guild = await w.session('lin', 'claude_code', 'guild', studio)
  const [{ link_id }] = await w.sql(`SELECT link_id FROM links WHERE org_id='studio' LIMIT 1`)
  const answer = async (op: string, input: object) => { const e = await rejects(guild.call(op, input), 'NOT_FOUND'); return [e.message, e.details, e.retryable] }
  const use = (ref: string) => ({ explicit: true, ref, task_alias: 't-1', purpose: 'internal_production' })
  assert.equal((await studio.call('get_version', { ref: 'knowledge@1' })).ref, 'knowledge@1')
  for (const ref of ['knowledge@1', 'skill@2', 'judgment@1']) {
    assert.deepEqual(await answer('get_version', { ref }), await answer('get_version', { ref: 'no-such@1' }))
    assert.deepEqual(await answer('request_download', { ref }), await answer('request_download', { ref: 'no-such@1' }))
    assert.deepEqual(await guild.call('search_assets', { ref }), await guild.call('search_assets', { ref: 'no-such@1' }))
  }
  assert.deepEqual(await answer('report_use', use('asset:knowledge@1')), await answer('report_use', use('asset:no-such@1')))
  const cap = (id: string) => guild.call('get_capability', { capability_id: id }).then((d) => ({ d }), (e) => ({ code: e.code, message: e.message, details: e.details }))
  assert.deepEqual(await cap('subtitle-check'), await cap('no-such'))
  // The link itself: not readable, and not usable as an anchor for new data, from the other org's scope.
  await w.env.db.tx({ user: 'user_lin', org: 'guild' }, async (tx) => {
    assert.deepEqual(await tx.rows('SELECT 1 FROM links WHERE link_id=$1', [link_id]), [])
    assert.deepEqual(await tx.rows(`SELECT 1 FROM nodes WHERE node_id='knowledge'`), [])
  })
  // A confirmation link opened in one window is not usable in the other one either.
  await w.join('zhou', 'guild', ['member', 'owner']); await w.sql(`UPDATE memberships SET permissions='{member,owner}' WHERE org_id='studio' AND user_id='user_zhou'`)
  const a = await w.session('zhou', 'codex', 'studio'), b = await w.session('zhou', 'codex', 'guild', a)
  const c = await a.call('invite_member', { email: 'x@demo.invalid' }); await a.approve(c.intent_id)
  const foreign = await rejects(b.call('invite_member', {}, { intentId: c.intent_id }), 'NOT_FOUND')
  assert.equal(foreign.message, (await rejects(b.call('invite_member', {}, { intentId: 'intent_none' }), 'NOT_FOUND')).message)
  assert.equal((await a.call('invite_member', {}, { intentId: c.intent_id })).status, 'pending')
})

test('[R02] Lin leaves the studio: every old studio session dies, the guild still works, and Zhou keeps using the approved version', async () => {
  const w = await world()
  await w.sql(`UPDATE assets SET maintainer_id='user_lin' WHERE org_id='studio' AND asset_id='skill'`)
  const [{ author_id }] = await w.sql(`SELECT author_id FROM asset_versions WHERE org_id='studio' AND asset_id='skill' AND revision=1`)
  assert.equal(author_id, 'user_lin', 'the version Zhou reuses is Lin\'s own work')
  const one = await w.session('lin', 'claude_code', 'studio'), two = await w.session('lin', 'claude_code', 'studio', one), other = await w.session('lin', 'codex', 'studio')
  const fixed = await w.connect('lin', 'other', { singleOrg: 'studio' }), guild = await w.session('lin', 'claude_code', 'guild', one)
  const zhou = await w.session('zhou', 'codex', 'studio'), before = await zhou.call('get_version', { ref: 'skill@1' })
  for (const s of [one, two, other, fixed]) await s.call('search_assets', { query: '字幕' })

  assert.equal((await guild.confirmed('leave_org', { org_id: 'studio' })).status, 'left')
  for (const s of [one, two, other, fixed]) {
    await rejects(s.call('search_assets', { query: '字幕' }), 'ORG_NOT_SELECTED')
    await rejects(s.call('get_version', { ref: 'skill@1' }), 'ORG_NOT_SELECTED')
  }
  assert.deepEqual(await w.sql(`SELECT org_id FROM contexts WHERE user_id='user_lin' AND closed_at IS NULL`), [{ org_id: 'guild' }])
  assert.match((await guild.call('get_version', { ref: 'skill@1' })).title, /GUILD-ONLY/)
  assert.deepEqual((await guild.call('list_orgs')).organizations.map((o: any) => o.org_id), ['guild'])

  const after = await zhou.call('get_version', { ref: 'skill@1' })
  assert.deepEqual([after.digest, after.author, after.usable], [before.digest, before.author, true])
  assert.match((await zhou.call('report_use', { explicit: true, ref: 'asset:skill@1', task_alias: 'ep7', purpose: 'internal_production' })).use_id, /^use/)
})
