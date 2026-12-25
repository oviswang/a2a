/** Cases whose expectation spans several modules. */
import test from 'node:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { rejects, world, type Session } from '../harness.ts'
import { fileObjects } from '../../apps/service/objects.ts'
import { accept, markVerified, share, submit } from './assets-fixtures.ts'
import { issueTicket, redeemDownload } from '#domain/downloads.ts'
import { drainOutbox, MAX_ATTEMPTS } from '#domain/worker.ts'

const packed = async (s: Session, scope: unknown = 'all') => (await s.confirmed('request_export', { scope })).export_id as string

test('[S05] the same asset name and the same object name in two orgs: bodies, digests, pages and downloads never cross, and a member without a grant learns nothing of a restricted one', async (t) => {
  const w = await world(), dir = await mkdtemp(join(tmpdir(), 'a2a-objects-'))
  t.after(() => rm(dir, { recursive: true }))
  w.env.objects = fileObjects(pathToFileURL(dir).href)                       // the real private store, shared by both orgs
  const mei = await w.session('mei', 'claude_code', 'studio'), lin = await w.session('lin', 'codex', 'guild')
  const own = { studio: await mei.call('get_version', { ref: 'skill@1' }), guild: await lin.call('get_version', { ref: 'skill@1' }) }
  assert.match(JSON.stringify(own.guild), /GUILD-ONLY/); assert.doesNotMatch(JSON.stringify(own.studio), /GUILD-ONLY/)
  assert.notEqual(own.studio.digest, own.guild.digest)
  const found = await mei.raw('search_assets', { limit: 1 }), page = found.next_cursor
  assert.doesNotMatch(JSON.stringify(found), /GUILD-ONLY/)
  assert(page, 'there is a second page')
  assert.equal((await mei.call('search_assets', { limit: 1, cursor: page })).items.length, 1)
  await rejects(lin.call('search_assets', { limit: 1, cursor: page }), 'INVALID')

  // One asset in studio is for named readers only.
  const { ref } = await accept(mei, (await submit(mei, share('skill', { title: '限定字幕方法', audience: 'restricted', reader_ids: ['user_mei'] }))).submission_id); await markVerified(w, ref)
  const secret = await mei.call('get_version', { ref })
  const zhou = await w.session('zhou', 'codex', 'studio'), hidden = await rejects(zhou.call('get_version', { ref }), 'NOT_FOUND')
  const none = await rejects(zhou.call('get_version', { ref: 'never-was@1' }), 'NOT_FOUND'), seen = JSON.stringify(await zhou.call('search_assets', { limit: 50 }))
  assert.deepEqual([hidden.message, hidden.details], [none.message, none.details])
  await rejects(zhou.call('request_download', { ref }), 'NOT_FOUND')
  for (const x of [ref, secret.digest, secret.title]) assert(x && !seen.includes(x))

  const a = await packed(mei), b = await packed(lin); await drainOutbox(w.env)
  // Force the worst case: both packages under exactly the same object name.
  for (const { org_id, object_key } of await w.sql(`SELECT org_id, object_key FROM exports WHERE status='ready'`)) await w.env.objects.put(org_id, 'same-name', (await w.env.objects.get(org_id, object_key))!)
  await w.sql(`UPDATE exports SET object_key='same-name' WHERE status='ready'`)
  assert.equal((await readdir(dir)).length, 2)
  const get = async (user: string, id: string) => redeemDownload(w.env, user, (await issueTicket(w.env, user, id)).ticket)
  const [x, y] = [await get('user_mei', a), await get('user_lin', b)]
  assert.notEqual(x.package_digest, y.package_digest)
  assert.deepEqual([[x, 'studio', 'guild'], [y, 'guild', 'studio']].map(([d, own, other]: any) => [Buffer.from(d.body).includes(`"${own}"`), Buffer.from(d.body).includes(`"${other}"`)]), [[true, false], [true, false]])
  await rejects(get('user_mei', b), 'NOT_FOUND'); await rejects(get('user_lin', a), 'NOT_FOUND')
  await rejects(mei.call('export_status', { export_id: b }), 'NOT_FOUND')
})

test('one member cannot take a verified version away from everyone by calling it a conflict', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio'), mei = await w.session('mei', 'claude_code', 'studio')
  const report = { source: 'companion', event_id: 'e1', target: 'asset:skill@1', issue_type: 'conflict', severity: 'normal', attempt_alias: 't1' }
  await rejects(zhou.call('record_learning_event', report), 'INVALID')
  await zhou.call('report_use', { explicit: true, ref: 'asset:skill@1', purpose: 'internal_production', task_alias: 't' })
  await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,trait,severity) VALUES ('studio','iss1','asset','skill',1,'conflict','pair','normal')`)
  await rejects(mei.call('close_issue', { issue_id: 'iss1', changed: '已经核对过了', follow_up_by: 'mei', watch_until: '2027-01-10T00:00:00Z' }), 'PRECONDITION')
})

test('an export whose storage keeps failing is reported as failed, not left building', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), id = await packed(mei)
  w.objects.put = async () => { throw Object.assign(new Error('down'), { code: 'OBJECT_STORE_503' }) }
  for (let i = 0; i < MAX_ATTEMPTS; i++) { await drainOutbox(w.env); await w.sql(`UPDATE outbox SET next_at=now()-interval '1 second' WHERE status='queued'`) }
  const s = await mei.call('export_status', { export_id: id })
  assert.deepEqual([s.status, s.reason], ['failed', 'storage_unavailable'])
})
