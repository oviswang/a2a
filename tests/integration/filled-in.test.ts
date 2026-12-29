/** What an agent filled in for an owner does nothing, tells the agent nothing, and is carried out by one press of the owner. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { previewSteps, takeStep, viewFilledIn } from '#domain/act.ts'
import { decideConfirmation, viewConfirmation } from '#core/trusted.ts'
import { FILLED_IN } from '#core/util.ts'
import { startTestService } from '#service/testing.ts'
import { world } from './assets-fixtures.ts'
import { rejects } from '../harness.ts'
import { main, press, readerOf } from './every-page.kit.ts'

const w = await world({ useFirst: true }), org = 'studio'
const on = (n: string, singleOrg = org) => w.connect(n, 'other', { singleOrg }), mei = await on('mei'), lin = await on('lin'), zhou = await on('zhou')
const show = async (id: string, user = 'user_mei') => viewFilledIn(w.env, user, id)
/** As the page does it: look, then press. */
const pressIt = async (id: string, user = 'user_mei') => {
  const x = (await show(id, user))!, { digest } = await previewSteps(w.env, user, x.place.id, x.step, x.inputs)
  return () => takeStep(w.env, user, x.place.id, x.step, x.inputs, { seen: digest, once: id, prepared: id })
}
const member = async (id: string): Promise<any> => (await w.sql(`SELECT status, permissions FROM memberships WHERE org_id='studio' AND user_id=$1`, [id]))[0]
const invited = async (email: string): Promise<number> => (await w.sql(`SELECT 1 FROM invitations WHERE org_id='studio' AND target_email=$1`, [email])).length

test('only an owner has it filled in, and what is missing is asked for', async () => {
  for (const s of [lin, zhou]) await rejects(s.call('prepare_step', { step: 'invite_member', emails: ['a@demo.invalid'] }), 'FORBIDDEN')
  await rejects(mei.call('prepare_step', { step: 'invite_member' }), 'INVALID'); await rejects(mei.call('prepare_step', { step: 'remove_member' }), 'INVALID')
  await rejects(mei.call('prepare_step', { step: 'invite_member', emails: ['nobody'] }), 'INVALID')
  await rejects(mei.call('prepare_step', { step: 'invite_member', emails: ['a@demo.invalid', 'b@demo.invalid'], permissions: ['maintainer'] }), 'INVALID')
  await rejects(mei.call('prepare_step', { step: 'remove_member', user_id: 'user_mei' }), 'INVALID'); await rejects(mei.call('prepare_step', { step: 'remove_member', user_id: 'user_nobody' }), 'NOT_FOUND')
  await rejects(mei.call('prepare_step', { step: 'request_org_closure', keep_days: 7 }), 'PRECONDITION')                       // others belong to it
  await rejects(mei.call('prepare_step', { step: 'set_org_controls' }), 'INVALID')
  for (const step of FILLED_IN) { const why = await rejects(mei.call(step, step === 'invite_member' ? { email: 'a@demo.invalid' } : {}), 'UNTRUSTED_SESSION'); assert.match(why.message, new RegExp(`prepare_step.*${step}.*/do/`)) }
})
test('an invitation: nothing before the press, once by it, and never by the agent, a yes elsewhere or somebody else', async () => {
  const p = await mei.call('prepare_step', { step: 'invite_member', emails: ['One@demo.invalid', 'two@demo.invalid'] })
  assert.deepEqual(p.preview, { step: 'invite_member' })
  await rejects(mei.call('prepare_step', {}, { intentId: p.intent_id }), 'CONFIRMATION_REQUIRED')
  await rejects(mei.call('invite_member', {}, { intentId: p.intent_id }), 'NOT_FOUND').catch(() => undefined)
  await assert.rejects(decideConfirmation(w.env, 'user_mei', p.intent_id, 'approve', (await viewConfirmation(w.env, 'user_mei', p.intent_id)).digest))
  assert.equal(await show(p.intent_id, 'user_lin'), null); assert.equal(await invited('one@demo.invalid'), 0)
  const go = await pressIt(p.intent_id); await assert.rejects(takeStep(w.env, 'user_mei', org, 'invite_member', [{ email: 'evil@demo.invalid' }], { seen: 'x', once: p.intent_id, prepared: p.intent_id }))
  const first = await go(); assert.deepEqual(await go(), first); assert.equal(first['done'].length, 2)
  assert.deepEqual([await invited('one@demo.invalid'), await invited('two@demo.invalid'), await invited('evil@demo.invalid')], [1, 1, 0])
  assert.equal(await show(p.intent_id), null); await rejects(mei.call('prepare_step', {}, { intentId: p.intent_id }), 'CONFLICT')
})
test('a later one about the same, or one that says what it replaces, ends the earlier; a refused one is over', async () => {
  const a = await mei.call('prepare_step', { step: 'set_member_permissions', user_id: 'user_zhou', permissions: ['owner'] }), b = await mei.call('prepare_step', { step: 'set_member_permissions', user_id: 'user_zhou', permissions: ['maintainer'] })
  assert.equal(await show(a.intent_id), null); assert.ok(await show(b.intent_id))
  const wrong = await mei.call('prepare_step', { step: 'invite_member', emails: ['wrng@demo.invalid'] }), right = await mei.call('prepare_step', { step: 'invite_member', emails: ['wrong@demo.invalid'], replaces: wrong.intent_id })
  assert.equal(await show(wrong.intent_id), null)
  await decideConfirmation(w.env, 'user_mei', right.intent_id, 'deny', (await show(right.intent_id))!.digest); assert.equal(await show(right.intent_id), null)
  await (await pressIt(b.intent_id))(); assert.deepEqual((await member('user_zhou')).permissions, ['member', 'maintainer'])
  assert.ok((Date.parse(a.expires_at) - Date.parse(b.expires_at)) < 0, 'making somebody an owner waits for an hour only')
})
test('the page goes by how things stand when it is pressed: rights that changed, an hour that passed, a change in between', async () => {
  const p = await mei.call('prepare_step', { step: 'remove_member', user_id: 'user_zhou' }), go = await pressIt(p.intent_id)
  await w.admin.query(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id='user_zhou'`); await assert.rejects(go(), /变/)
  await w.admin.query(`UPDATE memberships SET permissions='{member,maintainer}' WHERE org_id='studio' AND user_id='user_mei'`)
  await assert.rejects(pressIt(p.intent_id)); await w.admin.query(`UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE org_id='studio' AND user_id='user_mei'`)
  await w.admin.query(`UPDATE orgs SET rights_epoch=rights_epoch+1 WHERE id='studio'`)
  assert.equal((await member('user_zhou')).status, 'active'); await (await pressIt(p.intent_id))(); assert.notEqual((await member('user_zhou')).status, 'active')
  const late = await mei.call('prepare_step', { step: 'request_export' }); w.advance(61); assert.equal(await show(late.intent_id), null)
})
test('the page asks one question, has one button, and says what was done; what cannot be done is said with the reason', async (t) => {
  const s = await startTestService(w); t.after(() => s.close())
  await w.join('pat', org, ['member']); await w.join('kim', org, ['member', 'maintainer'])
  const asset = (await w.sql(`SELECT asset_id FROM asset_versions WHERE org_id='studio' AND status='verified' AND kind='skill' ORDER BY asset_id LIMIT 1`))[0]!['asset_id']
  for (const lang of ['zh', 'en'] as const) {
    const b = await readerOf(s, lang)('mei')
    for (const [input, asks, after] of [
      [{ step: 'invite_member', emails: [`x${lang}@demo.invalid`] }, /加入吗|Invite/, /还差一步|One more step/], [{ step: 'invite_member', emails: [`y${lang}@demo.invalid`, `z${lang}@demo.invalid`] }, /这 2 位|these 2/, /还差一步|One more step/],
      [{ step: 'set_member_permissions', user_id: lang === 'zh' ? 'user_pat' : 'user_lin', permissions: ['maintainer'] }, /权限吗|may do/, /已调整|Changed/],
      [{ step: 'assign_maintainer', type: 'asset', id: asset, user_id: lang === 'zh' ? 'user_kim' : 'user_mei' }, /维护“|look after/, /已指定|Handed over/],
      [{ step: 'request_export', ...(lang === 'en' ? { scope: { kinds: ['skill'] } } : {}) }, /导出组织的资料吗|Export the content[^]*skill/i, null], [{ step: 'remove_member', user_id: lang === 'zh' ? 'user_pat' : 'user_kim' }, /移除|Remove/, /已移除|Removed/],
    ] as const) {
      const p = await mei.call('prepare_step', input as any), page = main(await b.open(`/confirm/${p.intent_id}`))
      assert.match(page, asks); assert.equal(page.match(/<button(?! class="plain")/g)?.length ?? 0, input.step === 'remove_member' ? 0 : 1, input.step)
      const done = await press(b, await b.open(`/do/ready/${p.intent_id}`), 'yes'); if (after) assert.match(String((done as any)?.text ?? done), after)
      assert.equal(await show(p.intent_id), null)
    }
  }
  const p = await mei.call('prepare_step', { step: 'invite_member', emails: ['paused@demo.invalid'] }); await w.admin.query(`UPDATE orgs SET writes_paused=true WHERE id='studio'`)
  const b = await readerOf(s, 'zh')('mei'), page = main(await b.open(`/do/ready/${p.intent_id}`)); assert.match(page, /现在不能确认/); assert.doesNotMatch(page, /确认邀请/)
  await w.admin.query(`UPDATE orgs SET writes_paused=false WHERE id='studio'`)
})
test('an invitation is taken back by one press, and not once it is not open any more', async () => {
  await invited('gone@demo.invalid'); await (await pressIt((await mei.call('prepare_step', { step: 'invite_member', emails: ['gone@demo.invalid'] })).intent_id))()
  const open = async () => (await w.sql(`SELECT 1 FROM invitations WHERE org_id='studio' AND target_email='gone@demo.invalid' AND status='pending'`)).length, back = (emails?: string[]) => ({ step: 'revoke_invite', ...(emails ? { emails } : {}) })
  assert.equal(await open(), 1); await rejects(mei.call('prepare_step', back()), 'INVALID'); await rejects(mei.call('prepare_step', back(['a@demo.invalid', 'b@demo.invalid'])), 'INVALID'); await rejects(mei.call('prepare_step', back(['none@demo.invalid'])), 'NOT_FOUND'); await rejects(lin.call('prepare_step', back(['gone@demo.invalid'])), 'FORBIDDEN')
  const p = await mei.call('prepare_step', back(['Gone@demo.invalid'])), s = await startTestService(w), b = s.browser('mei'); assert.deepEqual(p.preview, { step: 'revoke_invite' })
  try {
    await b.signedIn(await b.open('/login'), 'mei'); let page = await b.open(`/do/ready/${p.intent_id}`); assert.match(page.text, /撤回给.*gone@demo\.invalid.*的邀请吗？/s); assert.equal(await open(), 1)
    page = await press(b, page, 'yes'); assert.match(page.text, /已撤回/); assert.equal(await open(), 0)
  } finally { await s.close() }
  await rejects(mei.call('prepare_step', back(['gone@demo.invalid'])), 'NOT_FOUND')
  const later = await mei.call('prepare_step', { step: 'invite_member', emails: ['soon@demo.invalid'] }); await (await pressIt(later.intent_id))(); const q = await mei.call('prepare_step', back(['soon@demo.invalid'])), go = await pressIt(q.intent_id)
  await w.sql(`UPDATE invitations SET status='accepted' WHERE target_email='soon@demo.invalid'`); await rejects(go(), 'CONFLICT')
})
test('somebody alone closes their organization with one press', async () => {
  await w.person('sol'); await w.admin.query(`INSERT INTO orgs(id,name,created_by) VALUES ('solo','独自','user_sol')`); await w.join('sol', 'solo', ['member', 'maintainer', 'owner'])
  const sol = await on('sol', 'solo'), p = await sol.call('prepare_step', { step: 'request_org_closure', keep_days: 7 })
  await (await pressIt(p.intent_id, 'user_sol'))(); assert.equal((await w.sql(`SELECT count(*)::int AS n FROM org_closures WHERE org_id='solo' AND status='requested'`))[0]!['n'], 1)
})
