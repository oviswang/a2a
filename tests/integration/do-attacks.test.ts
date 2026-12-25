/** Attacks on the pages under /do, and places where a person would be misled or left without a next step. Over real HTTP. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { world, type Session } from '../harness.ts'
import { startTestService, type Browser, type Page } from '#service/testing.ts'
import { accept, judgeAll, share, submit } from './assets-fixtures.ts'

const close: (() => Promise<void>)[] = []
after(async () => { for (const c of close) await c() })
/** mei owns and keeps, ana keeps, lin and zhou only belong. */
async function studio() {
  const w = await world(); await w.join('ana', 'studio', ['member', 'maintainer']); await judgeAll(w)
  const s = await startTestService(w); close.push(s.close)
  const as = async (u: string) => { const b = s.browser(u); await b.signedIn(await b.open('/login'), u); return b }
  const [mei, ana, lin] = [await w.session('mei', 'claude_code', 'studio'), await w.session('ana', 'claude_code', 'studio'), await w.session('lin', 'claude_code', 'studio')]
  return { w, s, mei, ana, lin, web: { mei: await as('mei'), ana: await as('ana'), lin: await as('lin') }, as }
}
const main = (p: Page): string => /<main>([\s\S]*)<\/main>/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a page`)
const hidden = (html: string): [string, string][] => [...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1]!, m[2]!])
/** Presses one button: the form that holds it, with its hidden fields. */
function press(b: Browser, page: Page, [name, value]: [string, string], fields: Record<string, string> = {}, headers: Record<string, string> = {}): Promise<Page> {
  const form = [...main(page).matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)].find((f) => f[2]!.includes(`name="${name}" value="${value}"`)) ?? assert.fail(`no button ${name}=${value} on ${page.url}: ${main(page)}`)
  const body = new URLSearchParams([...hidden(form[2]!).filter(([k]) => !(k in fields)), ...Object.entries(fields), [name, value]])
  return b.open(new URL(/action="([^"]+)"/.exec(form[1]!)?.[1] ?? page.url, page.url).href, { method: 'POST', body, headers })
}
const has = (page: Page, button: string) => main(page).includes(`value="${button}"`)
const CHECK = { rubric: 'judgment@1', sample: '春节片头 第 3 版', verdict: 'pass', reasons: '逐条核对过，重叠都能找出来。', blind: 'yes', holdout: 'yes' }
const candidate = async (from: Session, keeper: Session, more = {}): Promise<string> => (await accept(keeper, (await submit(from, share('skill', { title: '字幕重叠检查', ...more }))).submission_id)).ref
const languageLink = (p: Page) => decodeURIComponent(/class="lang"[^>]*href="\/language\/en\?next=([^"]+)"/.exec(p.text)?.[1] ?? '')
/** The form around a button, as an open page would still send it later. */
const fieldsOf = (page: Page, button: string) => Object.fromEntries(hidden([...main(page).matchAll(/<form[^>]*>([\s\S]*?)<\/form>/g)].find((f) => f[1]!.includes(`value="${button}"`))![1]!))

test('an address alone never says that a check was recorded', async () => {
  const { w, mei, lin, ana, web } = await studio(), ref = await candidate(lin, ana), at = `/do/version/${ref}/studio`, SAID = '你的检查已经登记'
  // An agent could lead somebody here and say that nothing is left to do.
  for (const who of ['ana', 'mei', 'lin'] as const) assert.ok(!main(await web[who].open(`${at}/checked`)).includes(SAID), who)
  await w.join('ben', 'studio', ['member', 'maintainer']); const ben = await w.session('ben', 'claude_code', 'studio')
  await ben.confirmed('record_review', { target: `asset:${ref}`, sample_digest: 'sample-b', rubric_ref: 'judgment@1', verdict: 'fail', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'b1', result: 'fail' }], reasons: '第二处没有找出来。' })
  assert.ok(!main(await web.ana.open(`${at}/checked`)).includes(SAID), 'nor when somebody else has checked')
  const both = await press(web.ana, await web.ana.open(at), ['step', 'both'], CHECK); assert.ok(both.url.endsWith('/checked')); assert.ok(main(both).includes(SAID))
  assert.ok(mei)
})

test('after a step the language can be changed, and signing in again leads back', async () => {
  const { lin, ana, web, s } = await studio(), at = `/do/version/${await candidate(lin, ana)}/studio`
  for (const end of ['/accepted', '/checked']) {
    assert.equal(languageLink(await web.ana.open(at + end)), at + end)
    const b = s.browser(`another phone ${end}`), back = await b.signedIn(await b.open(at + end), 'ana'); assert.equal(new URL(back.url).pathname, at + end)
  }
  const odd = await web.ana.open(`/language/en?next=${encodeURIComponent(`${at}/else`)}`); assert.equal(new URL(odd.url).pathname, '/signed-in')
})

test('whoever has the wrong account, or whose sign-in ended, gets back to the same page', async () => {
  const { w, lin, ana, s, as } = await studio(); await w.person('kim'); const at = `/do/version/${await candidate(lin, ana)}/studio`, kim = await as('kim')
  const lost = await kim.open(at); assert.equal(lost.status, 404)
  const out = Object.fromEntries(hidden(/<form method="post" action="\/logout">.*?<\/form>/s.exec(lost.text)![0])); assert.equal(out['next'], at)
  const left = await kim.open('/logout', { method: 'POST', body: new URLSearchParams(out) }), link = /href="(\/login\?another=1[^"]+)"/.exec(left.text)![1]!.replaceAll('&#38;', '&')
  assert.equal(new URL((await kim.signedIn(await kim.open(link), 'ana')).url).pathname, at)
  // The sign-in ends while somebody writes.
  const b = s.browser('another phone'), late = await b.open(at, { method: 'POST', body: new URLSearchParams({ step: 'both', reasons: '写了很久的理由' }) })
  assert.equal(late.status, 401); assert.ok(late.text.includes(`href="/login?next=${encodeURIComponent(at)}"`))
  const elsewhere = await b.open('/do/version/x@1/studio%2f..', { method: 'POST', body: new URLSearchParams({ step: 'both' }) }); assert.doesNotMatch(elsewhere.text, /\.\./)
})

test('a proposal for chosen people names them before it is accepted, since accepting lets them in', async () => {
  const { w, lin, web } = await studio()
  const sent = await submit(lin, share('skill', { title: '只给几个人', audience: 'restricted', reader_ids: ['user_zhou'], reviewer_id: 'user_ana' })), page = main(await web.ana.open(`/do/proposal/${sent.submission_id}`))
  assert.match(page, /<dt>指定读者<\/dt><dd>zhou<\/dd>/); assert.match(page, /<dt>指定审核人<\/dt><dd>ana<\/dd>/)
  assert.match(page, /先不显示/, 'who sent it stays unnamed')
  await w.sql('UPDATE licenses SET can_export=true')
  // That it may leave the organization stands with the facts, not only behind a fold.
  const facts = async (over: object) => main(await web.ana.open(`/do/proposal/${(await submit(lin, share('skill', { title: '可以带走吗', ...over }))).submission_id}`)).split('<h2>')[0]!
  const any = main(await web.ana.open(`/do/proposal/${(await submit(lin, share('skill', { title: '到处都行', applicability: { task_kinds: ['subtitle_check'], languages: ['zh'], markets: ['*'] } }))).submission_id}`)); assert.match(any, /<li>不限<\/li>/); assert.doesNotMatch(any, /<li>\*<\/li>/)
  assert.match(await facts({ export_allowed: true }), /<dt>允许导出<\/dt><dd>是/); assert.doesNotMatch(await facts({ export_allowed: false }), /允许导出/)
})

test('several lines arrive as they were typed and count once each', async () => {
  const { w, lin, ana, web } = await studio(), ref = await candidate(lin, ana), at = `/do/version/${ref}/studio`, typed = '照着做了一遍。\r\n找出两处重叠。'
  const over = await press(web.ana, await web.ana.open(at), ['step', 'review'], { ...CHECK, reasons: typed }); assert.doesNotMatch(main(over), /U\+000D/)
  const again = fieldsOf(over, 'confirm')
  await web.ana.open(at, { method: 'POST', body: new URLSearchParams({ ...again, reasons: typed, step: 'confirm' }) })
  assert.deepEqual(await w.sql(`SELECT reasons FROM reviews WHERE target_id=$1`, [ref.split('@')[0]]), [{ reasons: '照着做了一遍。\n找出两处重叠。' }])
  // As many characters as the field takes, a line break after each of them.
  const second = await candidate(lin, ana, { title: '另一份' }), long = '行\r\n'.repeat(1999) + '完了'
  const page = await press(web.ana, await web.ana.open(`/do/version/${second}/studio`), ['step', 'review'], { ...CHECK, reasons: long }); assert.equal(page.status, 200); assert.ok(page.text.includes('value="confirm"'))
})

test('somebody who was invited or belongs nowhere is told what to do next', async () => {
  const { w, mei, lin, web, as } = await studio(); await w.person('eve'); await w.person('kim'); const eve = await as('eve'), kim = await as('kim')
  await mei.confirmed('invite_member', { email: 'eve@demo.invalid', permissions: ['member', 'maintainer'] })
  const page = main(await eve.open('/do')); assert.match(page, /工作室/); assert.match(page, /mei@demo\.invalid/); assert.match(page, /href="\/do\/join\/inv_\w+">查看并加入</); assert.doesNotMatch(page, /现在没有等你处理的事/)
  assert.doesNotMatch(main(await kim.open('/do')), /工作室|mei@/)
  const founding = await kim.open('/do/invite'); assert.equal(founding.status, 403); assert.match(main(founding), /你还没有加入任何组织.*创建组织/)
  // What was sent back says how it goes on.
  const sent = await submit(lin, share('skill', { title: '还差一点' })), at = `/do/proposal/${sent.submission_id}`
  await press(web.mei, await web.mei.open(at), ['decision', 'return'], { reason: '请写清楚第二步。' }); const own = main(await web.lin.open(at)); assert.match(own, /请写清楚第二步/); assert.match(own, /对你的智能体说/)
  // An address that was mistyped is what is named, not "something".
  const typo = await press(web.mei, await web.mei.open('/do/invite/studio'), ['step', 'invite'], { email: 'eve@demo', level: 'member', days: '3' }); assert.equal(typo.status, 422); assert.match(main(typo), /邮箱/); assert.match(main(typo), /value="eve@demo"/)
  assert.ok(/role="alert"><p>[^<]*邮箱/.test(main(typo)))
})

test('a role that was taken away counts at once, on pages that were open before', async () => {
  const { w, mei, ana, lin, web } = await studio(), ref = await candidate(lin, ana), at = `/do/version/${ref}/studio`, sent = await submit(lin, share('skill', { title: '二' })), pr = `/do/proposal/${sent.submission_id}`
  const [v, p, people] = [await web.ana.open(at), await web.ana.open(pr), await web.mei.open('/do/invite/studio')]
  await mei.confirmed('set_member_permissions', { user_id: 'user_ana', permissions: ['member'] })
  for (const [page, button] of [[v, ['step', 'both']], [v, ['step', 'review']], [p, ['decision', 'accept']], [p, ['decision', 'reject']]] as const) {
    const r = await press(web.ana, page, [...button], { ...CHECK, reason: '内容完整可以' }); assert.equal(r.status, 404, button[1]); assert.doesNotMatch(main(r), /字幕重叠|先校验/)
  }
  await w.join('ben', 'studio', ['member', 'maintainer', 'owner']); const ben = await w.session('ben', 'claude_code', 'studio'); await ben.confirmed('set_member_permissions', { user_id: 'user_mei', permissions: ['member'] })
  assert.equal((await press(web.mei, people, ['step', 'invite'], { email: 'x@demo.invalid', level: 'owner', days: '3' })).status, 403)
  await ben.confirmed('remove_member', { user_id: 'user_mei' })
  for (const path of [at, pr, '/do/invite/studio']) { const r = await web.mei.open(path); assert.equal(r.status, 404, path) }
  assert.doesNotMatch(main(await web.mei.open('/do')), /工作室/)
  assert.deepEqual([await w.sql('SELECT 1 FROM reviews WHERE target_id=$1', [ref.split('@')[0]]), await w.sql('SELECT 1 FROM invitations'), (await w.sql('SELECT status FROM submissions WHERE submission_id=$1', [sent.submission_id]))[0]!['status']], [[], [], 'submitted'])
})

test('several maintainers who press at the same moment get one check, one approval, one decision and one owner', async () => {
  const { w, lin, ana, web, as } = await studio(); await w.join('ben', 'studio', ['member', 'maintainer', 'owner']); await w.join('cai', 'studio', ['member', 'maintainer', 'owner'])
  const [ben, cai] = [await as('ben'), await as('cai')], all = [web.mei, ben, cai], ref = await candidate(lin, ana), at = `/do/version/${ref}/studio`, open = await Promise.all(all.map((b) => b.open(at)))
  const done = await Promise.all(all.flatMap((b, i) => [1, 2, 3].map(() => press(b, open[i]!, ['step', 'both'], { ...CHECK, sample: `例子 ${i}` }))))
  assert.equal(done.filter((p) => p.status === 200).length, 3, 'three taps of one person'); assert.ok(done.every((p) => [200, 409, 422].includes(p.status)))
  const count = async (action: string) => (await w.sql('SELECT count(*)::int AS n FROM audit_log WHERE action=$1 AND object_ref LIKE $2', [action, `%${ref.split('@')[0]}%`]))[0]!['n']; assert.deepEqual([await count('version.approved'), await count('review.recorded')], [1, 1])
  const sent = await submit(lin, share('skill', { title: '二' })), pr = `/do/proposal/${sent.submission_id}`, pages = await Promise.all(all.map((b) => b.open(pr)))
  await Promise.all(all.flatMap((b, i) => ['accept', 'return', 'reject'].map((d) => press(b, pages[i]!, ['decision', d], { reason: '理由写在这里' }))))
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM audit_log WHERE action IN ('submission.accepted','submission.returned','submission.rejected') AND detail->>'submission'=$1`, [sent.submission_id]))[0]!['n'], 1)
  // Two owners take the role from each other.
  const people = await Promise.all([ben, cai].map((b) => b.open('/do/invite/studio'))), over = await Promise.all([ben, cai].map((b, i) => press(b, people[i]!, ['step', 'member'], { member: i ? 'user_ben' : 'user_cai', new_level: 'member' })))
  assert.deepEqual((await Promise.all([ben, cai].map((b, i) => press(b, over[i]!, ['step', 'confirm'])))).map((p) => p.status).sort(), [200, 403])
})

test('a page kept from one organization or person cannot be sent to another', async () => {
  const { w, lin, ana, web } = await studio(), ref = await candidate(lin, ana), at = `/do/version/${ref}/studio`, form = fieldsOf(await web.ana.open(at), 'both')
  const send = (b: Browser, path: string, body: Record<string, string>, headers = {}) => b.open(path, { method: 'POST', body: new URLSearchParams(body), headers })
  for (const org of ['guild', 'nope', '__proto__', 'studio%2f..', '%00']) assert.equal((await send(web.ana, `/do/version/${ref}/${org}`, { ...form, ...CHECK, step: 'both' })).status, 404, org)
  for (const origin of ['null', 'https://evil.example', 'http://127.0.0.1:1']) assert.equal((await send(web.ana, at, { ...form, ...CHECK, step: 'both' }, { origin })).status, 403, origin)
  // lin wrote it and owns another organization.
  const csrf = fieldsOf(await web.lin.open('/do/invite/guild'), 'invite')['csrf']!, mine = { ...form, csrf, ...CHECK, reason: '批准理由写在这里' }
  for (const step of ['both', 'approve']) assert.equal((await send(web.lin, at, { ...mine, step })).status, 403, step)
  assert.equal((await send(web.lin, at, { ...mine, step: 'confirm' })).status, 409)
  assert.equal((await send(web.lin, '/do/invite/guild', { csrf, step: 'member', member: 'user_mei', new_level: 'owner' })).status, 404)
  // Nothing in an address fills in a form.
  assert.doesNotMatch(main(await web.ana.open(`${at}?step=both&verdict=pass&reasons=evil&sample=evil`)), /evil|radio"[^>]* checked[^>]*value="pass"/)
  assert.equal((await w.sql('SELECT status FROM asset_versions WHERE asset_id=$1', [ref.split('@')[0]]))[0]!['status'], 'candidate')
})
