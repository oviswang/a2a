/** Exports, licenses, access and recommendations on the person's own pages: the rights, previews and records of the operations, and nothing beside them. */
import { canFillIn, fillIn } from '#core/util.ts'
import test, { after } from 'node:test'
import { byColleague } from './second-author.ts'
import assert from 'node:assert/strict'
import { world, type World } from '../harness.ts'
import { startTestService, type Browser, type Page } from '#service/testing.ts'
import { allOps } from '#domain/registry.ts'
import { drainOutbox } from '#domain/worker.ts'
import { control } from '../../scripts/service-control.ts'
import { judgeAll } from './assets-fixtures.ts'

const close: (() => Promise<void>)[] = []
after(async () => { for (const c of close) await c() })
const ENV = 'env-a', TASK = 'subtitle_check', CAP = 'subtitle-check'
/** mei owns and keeps, ana keeps, kim checks, lin only belongs; vera owns another organization. */
async function studio() {
  const w = await world(); await byColleague(w); await w.join('ana', 'studio', ['member', 'maintainer']); await w.join('kim', 'studio'); await w.join('vera', 'guild', ['member', 'maintainer', 'owner'])
  const s = await startTestService(w); close.push(s.close)
  const as = async (u: string) => { const b = s.browser(u); await b.signedIn(await b.open('/login'), u); return b }
  return { w, s, as, mei: await as('mei'), ana: await as('ana'), lin: await as('lin'), vera: await as('vera') }
}
/** A restricted method of mei's, and the environment and the independent check that a recommendation needs. */
async function shut(w: World) {
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio','shut','skill','user_mei')`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status,verified_at) VALUES ('studio','shut',1,'skill','只给几个人看的方法','user_mei','mei','restricted','studio-internal-demo','studio-internal-demo','{"inputs":"a","steps":"b","outputs":"c"}','d','verified',now())`)
}
async function ready(w: World) {
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g-kim','skill',2,'user_kim','{review}','internal_review','user_mei')`)
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio',$1,'p','m','r1','claude_code','1.0','t','c','reported',$1,'user_mei')`, [ENV])
}
const passed = async (w: World) => (await w.session('kim', 'claude_code', 'studio')).confirmed('record_review', { target: `capability:${CAP}@2`, baseline_rev: 1, env_id: ENV, sample_digest: 'sample-one', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'touching', result: 'pass' }], reasons: '首尾相接不再误报。' })
const main = (p: Page): string => /<main>([\s\S]*)<\/main>/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a page`)
const unesc = (x: string) => x.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
type Fields = Record<string, string | null>
/** The form with this button, as a browser would send it: what is filled in and ticked, with changes. Null leaves a field out. */
function filled(page: Page, [name, value]: [string, string], fields: Fields = {}, nth = 0): { url: string; body: URLSearchParams } {
  const form = [...main(page).matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)].filter((f) => f[2]!.includes(`name="${name}" value="${value}"`))[nth] ?? assert.fail(`no button ${name}=${value} on ${page.url}: ${main(page)}`), now = new Map<string, string>()
  for (const [tag] of form[2]!.matchAll(/<input[^>]*>/g)) { const of = (a: string) => new RegExp(` ${a}="([^"]*)"`).exec(tag)?.[1]; if (!['radio', 'checkbox'].includes(of('type')!) || / checked/.test(tag)) now.set(of('name')!, unesc(of('value') ?? '')) }
  for (const [, n, inner] of form[2]!.matchAll(/<select name="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) now.set(n!, unesc((/<option value="([^"]*)" selected/.exec(inner!) ?? /<option value="([^"]*)"/.exec(inner!))?.[1] ?? ''))
  for (const [, n, inner] of form[2]!.matchAll(/<textarea name="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/g)) now.set(n!, unesc(inner!))
  for (const [k, v] of Object.entries(fields)) if (v === null) now.delete(k); else now.set(k, v)
  now.set(name, value)
  return { url: new URL(/action="([^"]+)"/.exec(form[1]!)?.[1] ?? page.url, page.url).href, body: new URLSearchParams([...now]) }
}
const press = (b: Browser, page: Page, button: [string, string], fields: Fields = {}, nth = 0): Promise<Page> => { const { url, body } = filled(page, button, fields, nth); return b.open(url, { method: 'POST', body }) }
const has = (page: Page, step: string) => main(page).includes(`name="step" value="${step}"`)
const done = async (w: World, action: string) => (await w.sql('SELECT count(*)::int AS n FROM audit_log WHERE action=$1', [action]))[0]!['n'] as number
const OPS = { exports: ['request_export', 'cancel_export'], licenses: ['manage_license'], 'access/shut': ['grant_access', 'revoke_access'], [`recommend/${CAP}`]: ['set_default', 'quarantine_default'] }

test('an owner asks for an export, sees it being made, downloads it and withdraws it, all without a client', async () => {
  const { w, mei, ana } = await studio(); await judgeAll(w)
  let page = await mei.open('/do/exports'); assert.equal(page.status, 200, main(page))
  page = await press(mei, page, ['step', 'ask']); assert.match(main(page), /全部可以导出的内容/); assert.match(main(page), /无法收回/); assert.deepEqual(await w.sql('SELECT 1 FROM exports'), [], 'nothing happens before it is confirmed')
  const asked = filled(page, ['step', 'confirm']); page = await mei.open(asked.url, { method: 'POST', body: asked.body }); assert.equal(page.status, 200); assert.match(main(page), /正在准备/); assert.match(main(page), /再看一次/)
  await mei.open(asked.url, { method: 'POST', body: asked.body }); assert.equal((await w.sql('SELECT 1 FROM exports')).length, 1, 'a second tap makes no second one'); assert.equal(await done(w, 'request_export'), 1)
  // One green button at a time: looking again, then fetching it. Another export is asked for below, folded away.
  assert.match(main(await mei.open('/do/exports/studio')), /通常几分钟就好。<\/p><p><a class="button" href="\/do\/exports\/studio">再看一次<[^]*<details><summary>再导出一份…<\/summary>[^]*<button class="plain" name="step" value="ask">/)
  await drainOutbox(w.env); page = await mei.open('/do/exports/studio'); assert.match(main(page), /可以下载/, main(page)); assert.match(main(page), /<a class="button" href="\/exports\/[^]*<details><summary>再导出一份…<\/summary>[^]*<button class="plain" name="step" value="ask">/)
  const at = /href="(\/exports\/[\w-]+)"/.exec(main(page))![1]!; page = await mei.open(at); assert.equal(page.status, 200); assert.match(main(page), /action="\/exports\/download"/)
  page = await press(mei, await mei.open('/do/exports'), ['step', 'cancel']); assert.match(main(page), /已取消/); assert.ok(!main(page).includes(at)); assert.notEqual((await mei.open(at)).status, 200); assert.equal(await done(w, 'cancel_export'), 1)

  // Another owner sees that there is one, and that it is not theirs to download.
  await press(mei, await press(mei, await mei.open('/do/exports'), ['step', 'ask']), ['step', 'confirm']); await drainOutbox(w.env)
  await w.sql(`UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE org_id='studio' AND user_id='user_ana'`); page = await ana.open('/do/exports'); assert.match(main(page), /只有发起的那位所有者可以下载/); assert.doesNotMatch(main(page), /href="\/exports\//)
})

test('an export asked for on the page works after a right was narrowed; one from before stays shut', async () => {
  const { w, mei } = await studio(); await judgeAll(w)
  const ask = async () => { const page = await press(mei, await press(mei, await mei.open('/do/exports'), ['step', 'ask']), ['step', 'confirm']); assert.equal(page.status, 200, main(page)); await drainOutbox(w.env) }
  await ask(); await (await w.session('mei', 'claude_code', 'studio')).confirmed('remove_member', { user_id: 'user_zhou' }); await ask()
  const [old, now] = await w.sql('SELECT export_id AS id, status FROM exports ORDER BY created_at'); assert.equal(now.status, 'ready'); assert.deepEqual([(await mei.open(`/exports/${old.id}`)).status, (await mei.open(`/exports/${now.id}`)).status], [409, 200])
})

test('some kinds only; a pause and the stop for the whole service hold on the page as everywhere', async () => {
  const { w, mei } = await studio(); await judgeAll(w)
  let page = await press(mei, await mei.open('/do/exports'), ['step', 'ask'], { 'kind:judgment': 'yes' }); assert.equal(page.status, 200, main(page)); assert.match(main(page), /判断标准/); assert.doesNotMatch(main(page), /全部可以导出/)
  const waiting = filled(page, ['step', 'confirm']); page = await press(mei, page, ['step', 'edit']); assert.match(main(page), /name="kind:judgment" value="yes" checked/)
  await w.sql(`UPDATE orgs SET exports_paused=true WHERE id='studio'`)
  assert.notEqual((await mei.open(waiting.url, { method: 'POST', body: waiting.body })).status, 200); page = await mei.open('/do/exports'); assert.match(main(page), /暂停了导出/); assert.equal(has(page, 'ask'), false)
  await w.sql(`UPDATE orgs SET exports_paused=false WHERE id='studio'`); await control(w.url, 'stop-writes'); page = await mei.open(waiting.url, { method: 'POST', body: waiting.body }); assert.notEqual(page.status, 200); assert.match(main(page), /已暂停整个服务的写入/)
  assert.deepEqual(await w.sql('SELECT 1 FROM exports'), [])
})

test('an owner makes a license, changes it and revokes it; each time all of it is shown first', async () => {
  const { w, mei } = await studio(), rows = () => w.sql(`SELECT label, purposes, can_read, can_modify, can_download, can_export, valid_until, epoch, status FROM licenses WHERE org_id='studio' AND label LIKE '片头%'`)
  const start = await mei.open('/do/licenses'); assert.match(main(start), /内部制作/); const nth = [...main(start).matchAll(/value="change"/g)].length - 1
  let page = await press(mei, start, ['step', 'change'], { label: '片头模板', until: '2027-06-30', other: '合作方内部' }, nth); assert.equal(page.status, 200, main(page)); assert.match(main(page), /新建许可/); assert.match(main(page), /合作方内部/); assert.deepEqual(await rows(), [])
  w.advance(30); page = await press(mei, page, ['step', 'confirm']); assert.equal(page.status, 200, main(page)); assert.match(main(page), /可以使用了/)
  const [made] = await rows(); assert.deepEqual([made!['purposes'], made!['can_read'], made!['can_export'], made!['valid_until'].toISOString(), made!['epoch']], [['internal_production', '合作方内部'], true, false, '2027-06-30T15:59:59.000Z', 1])

  // Its form holds its terms as they are, so that only what is changed changes.
  const form = (p: Page) => [...main(p).matchAll(/<form[\s\S]*?<\/form>/g)].filter((f) => f[0].includes('value="change"')).findIndex((f) => f[0].includes('value="片头模板"'))
  const before = await mei.open('/do/licenses'); page = await press(mei, before, ['step', 'change'], { can_download: 'yes' }, form(before)); assert.match(main(page), /放宽许可/); assert.doesNotMatch(main(page), /有效期至<\/dt><dd>[^<]*2027/)
  const stale = filled(page, ['step', 'confirm']); page = await press(mei, page, ['step', 'confirm']); assert.match(main(page), /已修改/); assert.deepEqual([(await rows())[0]!['can_download'], (await rows())[0]!['epoch']], [true, 2])
  // What is narrowed is shown before as well, though an agent of theirs would not have to ask.
  const now = await mei.open('/do/licenses'); page = await press(mei, now, ['step', 'change'], { can_download: null }, form(now)); assert.match(main(page), /收窄许可/); assert.match(main(page), /无法收回/); assert.equal((await rows())[0]!['can_download'], true)
  // Somebody else changes it in between: neither the older form nor a new key does anything.
  await (await w.session('mei', 'claude_code', 'studio')).call('manage_license', { action: 'update', license_id: (await w.sql(`SELECT license_id FROM licenses WHERE label='片头模板'`))[0]!['license_id'], purposes: ['internal_production'] })
  page = await press(mei, page, ['step', 'confirm']); assert.equal(page.status, 409); assert.match(main(page), /没有执行/); assert.equal((await rows())[0]!['can_download'], true); stale.body.set('once', 'page_0123456789'); assert.equal((await mei.open(stale.url, { method: 'POST', body: stale.body })).status, 409)
  page = await press(mei, await mei.open('/do/licenses'), ['step', 'change'], {}, form(await mei.open('/do/licenses'))); assert.equal(page.status, 422); assert.match(main(page), /没有改动/)
  const last = await mei.open('/do/licenses'); page = await press(mei, last, ['step', 'revoke'], {}, [...main(last).matchAll(/<form[\s\S]*?<\/form>/g)].filter((f) => f[0].includes('value="revoke"')).findIndex((f) => f[0].includes('value="片头模板"'))); assert.match(main(page), /撤销许可/); assert.equal((await rows())[0]!['status'], 'active')
  page = await press(mei, page, ['step', 'confirm']); assert.match(main(page), /已撤销/); assert.equal((await rows())[0]!['status'], 'revoked'); assert.equal(await done(w, 'manage_license') >= 3, true)
})

test('a maintainer lets one member open something restricted, and takes it back', async () => {
  const { w, mei, lin } = await studio(); await shut(w); const zhou = await w.session('zhou', 'claude_code', 'studio'), reads = () => zhou.call('get_version', { ref: 'shut@1' }).then(() => true, () => false)
  assert.match(main(await mei.open('/do/access')), /href="\/do\/access\/shut\/studio"><strong>只给几个人看的方法/)
  let page = await mei.open('/do/access/shut'); assert.match(main(page), /还没有授权给任何人/)
  page = await press(mei, page, ['step', 'grant'], { member: 'user_zhou', purpose: '一起做片头' }); assert.equal(page.status, 422); assert.match(main(page), /请选择对方可以做什么/); assert.match(main(page), /value="一起做片头"/, 'what was typed is kept')
  page = await press(mei, page, ['step', 'grant'], { 'action:read': 'yes', until: '2027-01-31' }); assert.match(main(page), /zhou/); assert.match(main(page), /一起做片头/); assert.equal(await reads(), false)
  const twice = filled(page, ['step', 'confirm']); page = await mei.open(twice.url, { method: 'POST', body: twice.body }); assert.match(main(page), /对方现在可以打开了/); assert.ok(main(page).includes(`>${new URL(page.url).origin}/do/version/shut@1/studio<`)); assert.equal((await lin.open('/do/version/shut@1/studio')).status, 404); assert.match(main(page), /只能通过 A2A Companion/); await mei.open(twice.url, { method: 'POST', body: twice.body })
  assert.deepEqual(await w.sql(`SELECT user_id, actions, revision, valid_until FROM grants WHERE asset_id='shut'`), [{ user_id: 'user_zhou', actions: ['read'], revision: null, valid_until: new Date('2027-01-31T15:59:59Z') }]); assert.equal(await reads(), true)
  // Who left and came back between the two pages is somebody new to it.
  page = await press(mei, await mei.open('/do/access/shut'), ['step', 'grant'], { member: 'user_kim', 'action:read': 'yes', purpose: '看看' }); await w.sql(`UPDATE memberships SET joined_at=joined_at+interval '1 minute' WHERE user_id='user_kim'`)
  assert.equal((await press(mei, page, ['step', 'confirm'])).status, 409)
  page = await press(mei, await mei.open('/do/access/shut/studio'), ['step', 'revoke']); assert.match(main(page), /已收回/); assert.equal(await reads(), false); assert.deepEqual([await done(w, 'grant_access'), await done(w, 'revoke_access')], [1, 1])
  assert.equal((await lin.open('/do/access/shut')).status, 404, 'a member who may not see it does not learn that it is there')
})

test('a maintainer recommends a version, goes back and blocks it; a second maintainer may only block', async () => {
  const { w, mei, ana } = await studio(); await ready(w); const at = () => w.sql(`SELECT capability_revision AS rev, status, generation AS gen FROM defaults WHERE org_id='studio'`)
  assert.match(main(await mei.open('/do/recommend')), new RegExp(`href="/do/recommend/${CAP}/studio"`))
  const start = await mei.open(`/do/recommend/${CAP}`), fields = { to: '2', task: TASK, env: ENV, reason: '新版减少误报。' }
  let page = await press(mei, start, ['step', 'promote'], fields); assert.equal(page.status, 422, main(page)); assert.match(main(page), /还没有独立真人复验|还不能设为推荐/); assert.match(main(page), /新版减少误报。<\/textarea>/); assert.deepEqual(await at(), [])
  await passed(w); page = await press(mei, await mei.open(`/do/recommend/${CAP}`), ['step', 'promote'], fields); assert.equal(page.status, 200, main(page)); assert.match(main(page), /设为推荐/); assert.deepEqual(await at(), [])
  const old = filled(page, ['step', 'confirm']); page = await press(mei, page, ['step', 'confirm']); assert.match(main(page), /现在推荐这个版本/); assert.deepEqual(await at(), [{ rev: 2, status: 'active', gen: 1 }])
  old.body.set('once', 'page_0123456789'); assert.equal((await mei.open(old.url, { method: 'POST', body: old.body })).status, 409); assert.deepEqual(await at(), [{ rev: 2, status: 'active', gen: 1 }])

  // Another maintainer: nothing to choose, but the emergency stop.
  page = await ana.open(`/do/recommend/${CAP}`); assert.equal(has(page, 'promote'), false); assert.doesNotMatch(main(page), /value="(suspend|rollback|retire)"/)
  const pause = filled(page, ['step', 'change'], { change: 'suspend', reason: '先停一下' }); assert.equal((await ana.open(pause.url, { method: 'POST', body: pause.body })).status, 403)
  page = await press(ana, page, ['step', 'change'], { change: 'quarantine', reason: '发现严重漏报' }); assert.match(main(page), /隔离/); assert.match(main(page), /发现严重漏报/); assert.deepEqual(await at(), [{ rev: 2, status: 'active', gen: 1 }])
  // Meanwhile the owner pauses it. It is still the version that was shown, and a stop does not wait.
  const own = await press(mei, await mei.open(`/do/recommend/${CAP}`), ['step', 'change'], { change: 'suspend', reason: '核对来源' }); await press(mei, own, ['step', 'confirm']); assert.deepEqual(await at(), [{ rev: 2, status: 'suspended', gen: 2 }])
  page = await press(ana, page, ['step', 'confirm']); assert.equal(page.status, 200, main(page)); assert.match(main(page), /已隔离/); assert.equal(await done(w, 'quarantine_default'), 1)
  page = await press(mei, await mei.open(`/do/recommend/${CAP}`), ['step', 'promote'], fields); assert.equal(page.status, 422); assert.match(main(page), /已隔离，重新独立复验/)
})

test('members, other organizations and forged forms get nothing from any of the pages', async () => {
  const { w, as, mei, ana, lin, vera } = await studio(); await shut(w); await ready(w); await passed(w)
  for (const path of Object.keys(OPS)) {
    const at = `/do/${path}`; assert.ok([403, 404].includes((await lin.open(`${at}/studio`)).status), `${path} for a member`); assert.equal((await vera.open(`${at}/studio`)).status, 404, path); assert.equal((await vera.open(`${at}/nowhere`)).status, 404, path)
    if (['exports', 'licenses'].includes(path)) assert.equal((await ana.open(at)).status, 403, `${path} for a maintainer`)
  }
  // The lists: nothing for a member; for a maintainer what is theirs, not what they may only read; for an owner nothing they may not see.
  for (const p of ['access', 'recommend']) { const none = await lin.open(`/do/${p}`); assert.doesNotMatch(main(none), /工作室|subtitle|字幕|shut/, p); assert.equal((await vera.open(`/do/${p}`)).text.includes('只给几个人看的方法'), false) }
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,user_id,actions,purpose,created_by) VALUES ('studio','g-ana','shut','user_ana','{read}','r','user_mei')`); assert.doesNotMatch((await ana.open('/do/access')).text, /只给几个人看|shut/)
  await w.sql(`DELETE FROM grants WHERE grant_id='g-ana'`); await w.sql(`UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE user_id='user_ana'`); assert.doesNotMatch((await ana.open('/do/access')).text, /只给几个人看|shut/); await w.sql(`UPDATE memberships SET permissions='{member,maintainer}' WHERE user_id='user_ana'`)
  // Something not approved yet is as if it were not there for a member, here too.
  const was = await w.sql(`SELECT revision, status FROM capability_versions WHERE org_id='studio' AND capability_id=$1`, [CAP]); await w.sql(`UPDATE capability_versions SET status='candidate' WHERE org_id='studio' AND capability_id=$1`, [CAP]); assert.equal((await (await as('zhou')).open(`/do/recommend/${CAP}/studio`)).status, 404)
  for (const v of was) await w.sql(`UPDATE capability_versions SET status=$3 WHERE org_id='studio' AND capability_id=$1 AND revision=$2`, [CAP, v['revision'], v['status']])
  const csrf = async (b: Browser) => /name="csrf" value="([^"]+)"/.exec((await b.open('/connections')).text)![1]!, forms: [string, Record<string, string>][] = [
    ['exports/studio', { step: 'confirm' }], ['exports/studio', { step: 'ask' }], ['licenses/studio', { step: 'confirm', do: 'create', label: 'x', can_read: 'yes', 'purpose:internal_production': 'yes' }], ['licenses/studio', { step: 'revoke', do: 'update', license: 'studio-internal-demo', epoch: '1' }],
    ['access/shut/studio', { step: 'grant', member: 'user_lin', 'action:read': 'yes', purpose: 'x' }], ['access/shut/studio', { step: 'confirm', member: 'user_lin', 'action:read': 'yes', purpose: 'x' }], [`recommend/${CAP}/studio`, { step: 'promote', do: 'promote', to: '2', task: TASK, env: ENV, reason: 'x' }], [`recommend/${CAP}/studio`, { step: 'change', do: 'change', change: 'quarantine', task: TASK, env: ENV, reason: 'x' }]]
  const before = await w.sql(`SELECT (SELECT count(*) FROM exports) e, (SELECT count(*) FROM licenses) l, (SELECT count(*) FROM grants) g, (SELECT count(*) FROM defaults) d`)
  for (const [who, b] of [['lin', lin], ['vera', vera]] as const) { const token = await csrf(b); for (const [path, f] of forms) assert.ok([403, 404].includes((await b.open(`/do/${path}`, { method: 'POST', body: new URLSearchParams({ csrf: token, once: 'page_0123456789', seen: 'x', ...f }) })).status), `${who} ${path} ${f['step']}`) }
  // The owner's own form, without what the second page showed.
  const token = await csrf(mei); for (const [path, f] of forms.filter(([, x]) => x['step'] === 'confirm')) assert.equal((await mei.open(`/do/${path}`, { method: 'POST', body: new URLSearchParams({ csrf: token, once: 'page_0123456789', seen: 'x', ...f }) })).status, 409, path)
  assert.deepEqual(await w.sql(`SELECT (SELECT count(*) FROM exports) e, (SELECT count(*) FROM licenses) l, (SELECT count(*) FROM grants) g, (SELECT count(*) FROM defaults) d`), before)
  assert.equal((await mei.open('/do/access/nothing-here')).status, 404); assert.equal((await mei.open('/do/recommend/nothing-here')).status, 404)
  assert.ok(!w.logs.join('').includes('只给几个人看的方法'))
})

test('closed for a check, only owners get in; paused, only what takes away goes on', async () => {
  const { w, mei, ana } = await studio(); await shut(w); await ready(w); await passed(w); await w.sql(`UPDATE assets SET maintainer_id='user_ana' WHERE org_id='studio' AND asset_id='shut'`)
  await (await w.session('mei', 'claude_code', 'studio')).confirmed('set_default', { capability_id: CAP, task_scope: TASK, env_id: ENV, action: 'promote', to_revision: 2, expected_generation: 0, reason: '好' })
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,user_id,actions,purpose,created_by) VALUES ('studio','g-z','shut','user_zhou','{read}','r','user_ana')`)
  const access = await ana.open('/do/access/shut'), stop = filled(access, ['step', 'revoke'])
  await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`)
  for (const p of ['access', 'access/shut', 'recommend', `recommend/${CAP}`]) { const page = await ana.open(`/do/${p}`); assert.equal(page.status, 503, p); assert.match(main(page), /暂时只有所有者可以进入/); assert.doesNotMatch(main(page), /只给几个人看/) }
  assert.equal((await ana.open(stop.url, { method: 'POST', body: stop.body })).status, 503); assert.equal((await mei.open(`/do/recommend/${CAP}`)).status, 200)
  await w.sql(`UPDATE orgs SET access_paused=false, writes_paused=true WHERE id='studio'`)
  let page = await press(ana, await ana.open('/do/access/shut'), ['step', 'grant'], { member: 'user_kim', 'action:read': 'yes', purpose: 'x' }); assert.equal(page.status, 503); assert.match(main(page), /不接收新内容|暂停/)
  assert.match(main(await ana.open(stop.url, { method: 'POST', body: stop.body })), /已收回/)
  page = await press(mei, await mei.open('/do/licenses'), ['step', 'change'], { label: '新的' }, (main(await mei.open('/do/licenses')).match(/value="change"/g) ?? []).length - 1); assert.equal(page.status, 503)
  page = await press(mei, await press(mei, await mei.open('/do/licenses'), ['step', 'revoke']), ['step', 'confirm']); assert.match(main(page), /已撤销/)
  page = await press(ana, await press(ana, await ana.open(`/do/recommend/${CAP}`), ['step', 'change'], { change: 'quarantine', reason: '漏报' }), ['step', 'confirm']); assert.match(main(page), /已隔离/)
})

test('an agent gets the address of these pages; for the rest one sentence that is true wherever it is said', async () => {
  const { w, s } = await studio(); await shut(w); const auth = await s.authorize({ user: 'mei', clientName: 'Chat', singleOrg: 'studio' }), ask = async (op: string, input: object) => { const r = await s.http(auth.accessToken, op, { input }); assert.equal(r.body['code'], 'UNTRUSTED_SESSION', op); return [r.body['message'], (r.body['details'] as any)?.page] as [string, string | undefined] }
  for (const [op, input, page] of [['request_export', {}, 'exports'], ['export_status', { export_id: 'x' }, 'exports'], ['list_exports', {}, 'exports'], ['manage_license', { action: 'revoke', license_id: 'studio-internal-demo' }, 'licenses'], ['grant_access', { asset_id: 'shut' }, 'access/shut'], ['list_access', { asset_id: 'shut' }, 'access/shut'], ['revoke_access', { grant_id: 'g' }, 'access'],
    ['revoke_access', { asset_id: '../x', user_id: 'u' }, 'access'], ['set_default', { capability_id: CAP }, `recommend/${CAP}`], ['quarantine_default', {}, 'recommend']] as const) assert.deepEqual(await ask(op, input), [canFillIn(op) ? fillIn(op, `${s.origin}/do/${page}`).en : `This needs the person themselves. Give them this address and stop: ${s.origin}/do/${page}`, `${s.origin}/do/${page}`], op)
  const rest = allOps.filter((o) => o.sensitive && o.page?.({}) === undefined); assert.equal(rest.length, 16, rest.map((o) => o.name).join())
  for (const o of rest) { const [said, page] = await ask(o.name, {}); assert.equal(page, undefined); assert.match(said, /^For now this can only be done in Claude Code or Codex, through the A2A Companion; neither this connection nor a web page can do it yet\. Tell the person and stop\. How to set it up: https:\/\/github\.com\/oviswang\/a2a\/tree\/main\/adapters \. Already using the A2A Companion\? Do not install it again: companion_status says what helps\.$/) }
  assert.equal((await ask('set_org_controls', { auto_suggest: false }))[1], `${s.origin}/connections`, 'what stands on another page of theirs leads there')
  // Signing in on the way leads to the page that was named.
  const fresh = s.browser('later'); for (const p of ['exports', 'exports/studio', 'licenses', 'access/shut', 'access/shut/studio', `recommend/${CAP}/studio`]) assert.equal(new URL((await fresh.signedIn(await fresh.open(`/do/${p}`), 'mei')).url).pathname, `/do/${p}`)
})

test('an owner of two organizations chooses which one to export', async () => {
  const { w, s } = await studio(); await w.sql(`UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE user_id='user_lin'`)
  const b = s.browser('lin2'); await b.signedIn(await b.open('/login'), 'lin'); const page = await b.open('/do/exports'); assert.match(main(page), /href="\/do\/exports\/studio"/); assert.match(main(page), /href="\/do\/exports\/guild"/)
})
