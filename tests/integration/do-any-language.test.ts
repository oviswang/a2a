/** The pages under /do in a language that only a catalogue has: every word of ours comes from it, whole sentences with their values set apart. And what each page does after a refusal. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { Browser, startTestService, type Page } from '#service/testing.ts'
import { catalogues, offered, type Entry, type Tag } from '#service/texts.ts'
import { STANDARD } from '#domain/capabilities/standard.ts'
import { texts } from '../../scripts/texts.ts'
import { world } from '../harness.ts'
import { accept, put, share, submit } from './assets-fixtures.ts'

const close: (() => Promise<void>)[] = []
after(async () => { for (const c of close) await c() })
const { needs } = texts(), ZH = new Set([...needs.values()].map((n) => n.zh))
/** As if a language were finished, for as long as something runs. */
async function having<T>(tag: Tag, get: (key: string) => Entry | undefined, run: () => Promise<T>): Promise<T> {
  const before = catalogues.get(tag)!; catalogues.set(tag, { get }); offered.add(tag)
  try { return await run() } finally { catalogues.set(tag, before); offered.delete(tag) }
}
/** mei owns and keeps, ana keeps, lin, kim and zhou only belong. */
async function studio() {
  const w = await world(); w.env.orgLearning = 'on'; await w.join('ana', 'studio', ['member', 'maintainer']); await w.join('kim', 'studio')
  const s = await startTestService(w); close.push(s.close)
  const reader = async (user: string, tag: Tag = 'zh') => { const b = new Browser(s.origin); if (tag !== 'zh') await b.open(`/language/${tag}?next=/`); await b.signedIn(await b.open('/signed-in'), user); return b }
  const at = (u: string) => w.session(u, 'claude_code', 'studio')
  return { w, s, reader, at, mei: await at('mei'), ana: await at('ana'), lin: await at('lin') }
}
const main = (p: Page): string => /<main>([^]*)<\/main>/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a page`)
const read = (x: string) => x.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
/** Presses a button of the form that holds it, with what the browser would send along: hidden fields, what is ticked and what is filled in. */
function press(b: Browser, page: Page, step: string, fields: Record<string, string | null> = {}): Promise<Page> {
  const [name, value] = ['accept', 'return', 'reject'].includes(step) ? ['decision', step] : ['step', step]
  const form = [...main(page).matchAll(/<form([^>]*)>([^]*?)<\/form>/g)].find((f) => f[2]!.includes(`name="${name}" value="${value}"`) && (!fields['do'] || f[2]!.includes(`name="do" value="${fields['do']}"`))) ?? assert.fail(`no button ${step} on ${page.url}: ${main(page)}`), now = new Map<string, string>()
  for (const [tag] of form[2]!.matchAll(/<input[^>]*>/g)) { const of = (a: string) => new RegExp(` ${a}="([^"]*)"`).exec(tag)?.[1]; if (!['radio', 'checkbox'].includes(of('type')!) || / checked/.test(tag)) now.set(of('name')!, read(of('value') ?? '')) }
  for (const [, n, inner] of form[2]!.matchAll(/<select name="([^"]+)"[^>]*>([^]*?)<\/select>/g)) now.set(n!, read((/<option value="([^"]*)" selected/.exec(inner!) ?? /<option value="([^"]*)"/.exec(inner!))?.[1] ?? ''))
  for (const [, n, inner] of form[2]!.matchAll(/<textarea name="([^"]+)"[^>]*>([^]*?)<\/textarea>/g)) now.set(n!, read(inner!))
  for (const [k, v] of Object.entries(fields)) if (v === null) now.delete(k); else now.set(k, v)
  now.set(name!, value!)
  return b.open(new URL(read(/action="([^"]+)"/.exec(form[1]!)?.[1] ?? page.url), page.url).href, { method: 'POST', body: new URLSearchParams([...now]) })
}
const CHECK = { sample: 'Opener 3', verdict: 'pass', reasons: 'I went through every line and it holds.', blind: 'yes', holdout: 'yes' }
const points = (page: Page) => Object.fromEntries([...new Set([...main(page).matchAll(/name="(point:\d+)"/g)].map((m) => m[1]!))].map((n) => [n, 'pass']))

test('no page under /do holds words of ours that no catalogue was asked for, or a direction mark made visible', async () => {
  // Arabic, because a text that begins with a Latin name has to begin with a mark that nobody may see. A time is put together as mere text, so its words do without.
  await having('ar', (key) => (key.startsWith('{1} (UTC+8') ? `⟦${key}⟧` : `\u200f⟦${key}⟧`), async () => {
    const wrong = new Set<string>(), { w, reader, mei, ana, lin } = await studio()
    const look = (p: Page, name: string): Page => {
      assert.match(p.text, /<html lang="ar" dir="rtl">/, name); if (/‹U\+/.test(p.text)) wrong.add(`${name}: a mark can be seen: ${/.{0,60}‹U\+.{0,60}/.exec(p.text)?.[0]}`)
      let depth = 0, out = ''
      for (const c of read(main(p).replace(/<(pre|code|bdi)\b[^>]*>[^]*?<\/\1>/g, '').replace(/<p class="copy" lang="en"[^>]*>[^<]*<\/p>/g, '').replace(/<(textarea)[^>]*>[^<]*<\/\1>/g, '').replace(/<[^>]*>/g, '\n'))) if (c === '⟦') depth++; else if (c === '⟧') { depth--; out += '\u0000' } else if (!depth) out += c
      for (const line of out.split('\n').map((x) => x.trim())) { const bare = line.replace(/^[\s·\u200f\u0000…]+|[\s·\u200f\u0000…]+$/g, ''); if (bare && (ZH.has(bare) || needs.has(bare) && bare !== 'English' && /\p{L}{2}/u.test(bare)) || line.includes('\u0000') && /[：（）。、]|[:(]\s*(?:\u200f?\u0000|$)/u.test(line)) wrong.add(`${name}: ${line.replaceAll('\u0000', '…')}`) }
      return p
    }
    const [m, a, l, z] = [await reader('mei', 'ar'), await reader('ana', 'ar'), await reader('lin', 'ar'), await reader('zhou', 'ar')]
    // Inviting, one and several, with an address that is wrong, and who may do what.
    let page = look(await m.open('/do/invite/studio'), 'invite'); look(await press(m, page, 'invite', { email: 'nobody' }), 'invite, refused')
    look(await press(m, look(await press(m, page, 'invite', { email: 'eve@demo.invalid' }), 'invite, one'), 'confirm'), 'invited one'); look(await press(m, look(await press(m, page, 'invite', { email: 'gus@demo.invalid, hal@demo.invalid, not-an-address' }), 'invite, several'), 'confirm'), 'invited several')
    page = look(await m.open('/do/invite/studio'), 'invite, pending'); look(await press(m, look(await press(m, page, 'member', { member: 'user_kim', new_level: 'maintainer' }), 'permissions'), 'confirm'), 'permissions changed'); look(await press(m, page, 'member', { member: null }), 'permissions, nobody chosen')
    // A proposal for some people, sent back, sent again, accepted, checked and approved.
    const first = await submit(lin, share('skill', { title: 'Overlap check', audience: 'restricted', reader_ids: ['user_zhou'], reviewer_id: 'user_ana' })), at = `/do/proposal/${first.submission_id}`
    look(await l.open(at), 'own proposal'); page = look(await a.open(at), 'proposal'); look(await press(a, page, 'accept', { reason: 'password=hunter2hunter2' }), 'proposal, refused'); look(await press(a, page, 'return', { reason: 'Add the second example, please.' }), 'sent back'); look(await l.open(at), 'own proposal, sent back'); look(await l.open('/do'), 'list with one sent back')
    const second = await submit(lin, share('skill', { title: 'Overlap check' })); await submit(lin, share('knowledge', { title: 'Another one' })); look(await m.open('/do'), 'list')
    page = look(await press(a, await a.open(`/do/proposal/${second.submission_id}`), 'accept', { reason: 'Complete, so it can be checked.' }), 'accepted'); const version = new URL(page.url).pathname.replace(/\/accepted$/, '')
    look(await press(a, page, 'review', { ...CHECK, sample: '' }), 'check, no example'); page = await a.open(version); look(await press(a, look(await press(a, page, 'review', { ...CHECK, ...points(page) }), 'check, looked over'), 'confirm'), 'check recorded'); look(await l.open('/do'), 'list of the author'); look(await l.open(version), 'own version'); look(await z.open(version).then((p) => (p.status === 200 ? p : a.open(version))), 'version')
    page = await a.open(version); look(await press(a, page, 'approve', { reason: 'It passed, so everybody can use it.' }), 'approved'); look(await a.open(version), 'approved version')
    const third = (await accept(ana, (await submit(lin, share('skill', { title: 'Never like this' }))).submission_id)).ref; page = look(await a.open(`/do/version/${third}/studio`), 'version to check'); look(await press(a, page, 'ahead'), 'approve ahead'); look(await press(a, await press(a, page, 'review', { ...CHECK, ...points(page), verdict: 'fail' }), 'confirm'), 'did not pass'); look(await l.open(`/do/version/${third}/studio`), 'own version that did not pass')
    // Exports and licenses.
    page = look(await m.open('/do/exports'), 'exports'); look(await press(m, look(await press(m, page, 'ask'), 'export'), 'confirm'), 'export asked for'); page = look(await m.open('/do/licenses'), 'licenses')
    page = look(await press(m, look(await press(m, page, 'change', { do: 'create', label: 'Partners', can_read: 'yes', 'purpose:internal_review': 'yes', other: 'press' }), 'license'), 'confirm'), 'license made'); look(await press(m, look(await press(m, page, 'revoke'), 'license to revoke'), 'confirm'), 'license revoked')
    // Access and recommendations.
    await put(w, 'shut@1', { scope: 'restricted', title: 'For a few', author: 'mei' }); look(await m.open('/do/access'), 'restricted ones'); page = look(await m.open('/do/access/shut/studio'), 'access'); look(await press(m, page, 'grant', { member: 'user_zhou', purpose: 'Openers' }), 'access, nothing chosen')
    page = look(await press(m, look(await press(m, page, 'grant', { member: 'user_zhou', 'action:read': 'yes', 'action:review': 'yes', purpose: 'Openers' }), 'access, looked over'), 'confirm'), 'access given'); look(await press(m, page, 'revoke'), 'access taken back')
    await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio','env-a','p','m','r1','claude_code','1.0','t','c','reported','env-a','user_mei')`)
    look(await m.open('/do/recommend'), 'capabilities'); page = look(await m.open('/do/recommend/subtitle-check/studio'), 'recommend'); look(await press(m, page, 'promote', { reason: 'It reports fewer false ones.' }), 'recommend, answered')
    // Members, and leaving.
    await put(w, 'left@1', { keeper: 'kim', title: 'Left alone' }); await put(w, 'left2@1', { keeper: 'kim', title: 'Left as well' }); page = look(await m.open('/do/people/studio'), 'people'); look(await press(m, page, 'remove', { member: null }), 'remove, nobody chosen')
    page = look(await press(m, look(await press(m, page, 'remove', { member: 'user_kim' }), 'remove'), 'confirm'), 'removed'); look(await press(m, page, 'assign'), 'keeper, nobody chosen'); look(await press(m, look(await press(m, page, 'assign', { all: 'user_ana' }), 'keeper'), 'confirm'), 'keeper chosen')
    // A question, from both sides.
    const question = (await (await w.session('lin', 'claude_code', 'studio')).confirmed('leave_question', { task_kind: 'burn_in', text: 'Which rule covers burnt-in subtitles?' })).question_id as string, path = `/do/question/${question}`; look(await l.open(path), 'own question'); page = look(await a.open(path), 'question')
    page = look(await press(a, page, 'claim'), 'question taken'); look(await press(a, page, 'answer', { outcome: 'other_name', ref: 'skill@1', name: 'overlap', text: null }), 'answer, refused'); look(await press(a, look(await press(a, page, 'ask', { text: 'Burnt in or not?' }), 'asked back, looked over'), 'confirm'), 'asked back'); look(await l.open(path), 'own question, asked back'); look(await press(l, look(await press(l, await l.open(path), 'add', { text: 'They are burnt in.' }), 'more about it'), 'confirm'), 'added'); look(await a.open(path), 'question, added to')
    look(await a.open('/do'), 'list with a question'); look(await l.open('/do/leave/studio'), 'leave'); look(await press(l, await l.open('/do/leave/studio'), 'leave'), 'left')
    // A report.
    const user = await w.session('zhou', 'claude_code', 'studio'), { use_id } = await user.call('report_use', { explicit: true, ref: 'asset:skill@1', purpose: 'internal_production', task_alias: 'episode 7' }), { issue_id } = await user.call('give_feedback', { use_id, note: 'Two lines overlap in portrait.', issue_type: 'missed_overlap' })
    look(await m.open(`/do/report/${issue_id}`), 'report'); look(await m.open('/do'), 'list with a report')
    w.advance(8 * 24 * 60); for (const u of ['ana', 'mei']) look(await (await reader(u, 'ar')).open('/do'), `list of ${u} a week later`)
    assert.deepEqual([...wrong], [])
  })
})

test('a language counts and orders in its own way, and an invitation goes out in it', async () => {
  const forms: Record<string, Entry> = {
    '{1} more things wait for you': { one: 'ещё {1} дело', few: 'ещё {1} дела', many: 'ещё {1} дел', other: 'ещё {1} дела' }, '{1} submitted on {2}': '{2}: {1}', 'Organization: {1}': 'Группа — {1}', '{1} days': { one: '{1} день', few: '{1} дня', many: '{1} дней', other: '{1} дня' },
    '{1} invited you to join "{2}" on A2A.FUN. Sign in with {3}. Valid until {4}. Open the link to see it and join: {5}': 'Группа «{2}» ждёт, {1} приглашает. Вход: {3}. До {4}. Ссылка: {5}', Maintainer: 'Редактор', Member: 'Участник',
  }
  await having('ru', (key) => forms[key], async () => {
    const { w, reader, lin } = await studio(), a = await reader('ana', 'ru'), m = await reader('mei', 'ru'); await w.sql(`UPDATE users SET alias='Mei' WHERE id='user_mei'`); await w.sql(`UPDATE memberships SET alias='Mei' WHERE user_id='user_mei'`)
    for (const n of [1, 2, 3]) await submit(lin, share('knowledge', { title: `Piece ${n}` }))
    const id = (await w.sql(`SELECT submission_id AS id FROM submissions WHERE status='submitted' ORDER BY submitted_at`))[0]!['id'], done = await press(a, await a.open(`/do/proposal/${id}`), 'return', { reason: 'Please add an example.' }); assert.match(main(done), /ещё (?:2|3|4) дела/)
    const page = await m.open('/do/invite/studio'); assert.match(main(page), /Группа — <strong>/); assert.match(main(page), />3 дня<.*>7 дней<.*>30 дней</s); assert.match(main(page), /Участник и Редактор/, 'a list ends as lists do there')
    const out = main(await press(m, await press(m, page, 'invite', { email: 'eve@demo.invalid' }), 'confirm')), text = read(/<p class="copy" tabindex="0">([^]*?)<\/p>/.exec(out)?.[1]!.replace(/<\/?bdi>/g, '') ?? assert.fail(out))
    assert.match(text, /^Группа «[^»]+» ждёт, Mei приглашает\. Вход: eve@demo\.invalid\. До .+\. Ссылка: http\S+\/do\/join\/inv_\w+$/); assert.ok(read(out).includes(`body=${encodeURIComponent(text)}`)); assert.match(read(out), /<p class="copy" lang="en"[^>]*>Mei invited you to join/)
  })
})

test('somebody with access to all versions stands on the page of a proposal among those who will read it', async () => {
  const { w, reader, at, mei, lin } = await studio(), { ref } = await accept(mei, (await submit(lin, share('skill', { title: 'For a few', audience: 'restricted', reader_ids: ['user_zhou'] }))).submission_id), asset_id = ref.split('@')[0]!
  const next = (more: object = {}) => share('skill', { title: 'For a few, again', asset_id, base_revision: 1, audience: 'restricted', reader_ids: ['user_zhou'], ...more })
  await mei.confirmed('grant_access', { asset_id, user_id: 'user_kim', actions: ['read'], purpose: 'Openers' })
  const { submission_id } = await submit(await at('lin'), next()), path = `/do/proposal/${submission_id}`, row = async (u: string, tag: Tag = 'zh') => read(/<dt>(?:谁能看到这一版|Who can read this version)<\/dt><dd>([^]*?)<\/dd>/.exec(main(await (await reader(u, tag)).open(path)))?.[1] ?? assert.fail('no such row'))
  assert.equal(await row('mei'), 'zhou、kim'); assert.equal(await row('mei', 'en'), 'zhou, kim')
  // Its author does not decide on access, so they read that there is somebody, not who.
  assert.equal(await row('lin'), 'zhou<br>另外，已有成员可以看这项内容的全部版本，也会看到这一版。'); assert.equal(await row('lin', 'en'), 'zhou<br>Also, some members already have access to all versions of this and will see this one too.')
  await w.sql(`UPDATE grants SET status='revoked' WHERE asset_id=$1 AND user_id='user_kim'`, [asset_id]); assert.equal(await row('mei'), 'zhou'); assert.equal(await row('lin'), 'zhou')
})

/** The reason stands right above the field, the field names it, and the page starts there and nowhere else. */
function tied(p: Page, field: RegExp, why: RegExp): void {
  const html = main(p), [, reason, after] = /<p class="note" id="why">([^<]*)<\/p>(<(?:label|fieldset)[^]*)$/.exec(html) ?? assert.fail(`no reason at a field: ${html.slice(0, 600)}`)
  assert.match(reason!, why); assert.equal(html.match(/ autofocus/g)?.length, 1); assert.equal(html.match(/id="why"/g)?.length, 1); assert.equal(html.match(/aria-describedby="why"/g)?.length, 1)
  const tag = /<[^>]* autofocus[^>]*>/.exec(html)![0], at = html.indexOf(tag); assert.match(tag, /aria-describedby="why"/); assert.match(tag, field); assert.ok(at > html.indexOf('id="why"') && at - html.indexOf(after!) < 400, 'right above it'); assert.match(html, /role="alert"><p>/)
  const open = html.lastIndexOf('<details', at); if (open >= 0 && html.indexOf('</details>', open) > at) assert.match(html.slice(open, open + 20), /^<details open/, 'nothing that is folded')
}
test('what was refused is said at the field it is about, and the page starts there', async () => {
  const { w, reader, ana, mei, lin } = await studio(), [m, a, l] = [await reader('mei'), await reader('ana'), await reader('lin')], at = (p: string) => m.open(p)
  tied(await press(m, await at('/do/invite/studio'), 'invite', { email: 'eve@demo' }), /^<textarea name="email"[^>]*aria-invalid="true"/, /邮箱/)
  tied(await press(m, await at('/do/invite/studio'), 'invite', { email: 'eve@demo.invalid', level: null }), /^<fieldset/, /权限/); tied(await press(m, await at('/do/invite/studio'), 'member', { member: null }), /^<fieldset/, /成员/)
  tied(await press(m, await at('/do/licenses'), 'change', { do: 'create', label: 'Partners', 'purpose:internal_production': null, 'purpose:internal_review': null }), /^<fieldset/, /用途/)
  const [l1] = await w.sql(`SELECT license_id AS id FROM licenses WHERE org_id='studio' AND status='active' LIMIT 1`); assert.ok(l1)
  await put(w, 'shut@1', { scope: 'restricted', author: 'mei' }); const shut = '/do/access/shut/studio', given = { member: 'user_zhou', 'action:read': 'yes', purpose: 'Openers' }
  tied(await press(m, await at(shut), 'grant', { ...given, member: '' }), /^<select name="member"/, /成员/); tied(await press(m, await at(shut), 'grant', { ...given, 'action:read': null }), /^<fieldset/, /可以做什么/); tied(await press(m, await at(shut), 'grant', { ...given, until: '2020-01-01' }), /name="until"/, /结束时间必须在将来/)
  tied(await press(m, await at(shut), 'grant', { ...given, purpose: 'password=hunter2hunter2' }), /name="purpose"/, /密钥|不应上传/)
  tied(await press(m, await at('/do/people/studio'), 'remove', { member: null }), /^<fieldset/, /成员/)
  // The two forms of one proposal both have a field for the reason. Only that of the form that was sent is meant.
  const sent = await submit(lin, share('skill', { title: 'Overlap check' })), door = `/do/proposal/${sent.submission_id}`; let page = await press(a, await a.open(door), 'return', { reason: 'password=hunter2hunter2' }); tied(page, /^<textarea name="reason"/, /密钥/); assert.ok(main(page).indexOf('autofocus') > main(page).indexOf('value="accept"'))
  page = await press(a, await a.open(door), 'accept', { reason: 'password=hunter2hunter2' }); tied(page, /^<textarea name="reason"/, /密钥/); assert.ok(main(page).indexOf('autofocus') < main(page).indexOf('value="accept"'))
  const { ref } = await accept(ana, sent.submission_id), version = `/do/version/${ref}/studio`; page = await a.open(version)
  tied(await press(a, page, 'review', { ...CHECK, ...points(page), sample: '' }), /name="sample"/, /例子/); tied(await press(a, page, 'review', { ...CHECK, ...points(page), verdict: null }), /^<fieldset/, /结论/); tied(await press(a, page, 'review', { ...CHECK, ...points(page), reasons: '9/10' }), /^<textarea name="reasons"/, /不能只写分数/)
  const q = (await lin.confirmed('leave_question', { task_kind: 'burn_in', text: 'Which rule covers burnt-in subtitles?' })).question_id as string; page = await a.open(`/do/question/${q}`)
  tied(await press(a, page, 'answer', { outcome: 'other_name', ref: '', name: 'overlap' }), /^<select name="ref"/, /方法/); tied(await press(a, page, 'ask', { text: ' ' }), /^<textarea name="text"/, /具体内容/); tied(await press(l, await l.open(`/do/question/${q}`), 'add', { text: ' ' }), /^<textarea name="text"/, /具体内容/)
  // Where no field is to blame, the page starts with the reason.
  const stale = await a.open(door); assert.doesNotMatch(main(stale), /autofocus/); const late = main(await a.open(door, { method: 'POST', body: new URLSearchParams({ csrf: /name="csrf" value="([^"]+)"/.exec(stale.text)![1]!, decision: 'accept', reason: 'Good', version: '1', seen: 'x', once: 'y' }) }))
  assert.match(late, /^<h1>[^<]*<\/h1><div class="warn" tabindex="-1" autofocus role="alert"><p>/); assert.equal(late.match(/ autofocus/g)?.length, 1)
})

test('Persian, Hindi and emoji come through both pages of a step as they were written', async () => {
  const { w, reader, ana, lin } = await studio(), m = await reader('mei'), a = await reader('ana'), TEXT = 'می\u200cخواهم क्\u200dष 👩\u200d👩\u200d👧 "a" <b> & c'
  let page = await press(m, await m.open('/do/licenses'), 'change', { do: 'create', label: TEXT, can_read: 'yes' }); assert.equal(page.status, 200, main(page)); page = await press(m, page, 'edit'); page = await press(m, await press(m, page, 'change', { do: 'create' }), 'confirm'); assert.equal(page.status, 200, main(page))
  assert.equal((await w.sql(`SELECT label FROM licenses WHERE label NOT LIKE '%-demo'`))[0]!['label'], TEXT)
  await put(w, 'shut@1', { scope: 'restricted', author: 'mei' }); page = await press(m, await press(m, await m.open('/do/access/shut/studio'), 'grant', { member: 'user_zhou', 'action:read': 'yes', purpose: TEXT }), 'confirm'); assert.equal(page.status, 200, main(page)); assert.equal((await w.sql(`SELECT purpose FROM grants WHERE asset_id='shut'`))[0]!['purpose'], TEXT)
  const { ref } = await accept(ana, (await submit(lin, share('skill', { title: 'Overlap check' }))).submission_id); page = await a.open(`/do/version/${ref}/studio`); page = await press(a, await press(a, await press(a, await press(a, page, 'review', { ...CHECK, ...points(page), reasons: TEXT }), 'edit'), 'review'), 'confirm'); assert.equal(page.status, 200, main(page)); assert.equal((await w.sql(`SELECT reasons FROM reviews WHERE target_id=$1`, [ref.split('@')[0]]))[0]!['reasons'], TEXT)
  const q = (await lin.confirmed('leave_question', { task_kind: 'burn_in', text: 'Which rule covers burnt-in subtitles?' })).question_id as string; page = await press(a, await press(a, await a.open(`/do/question/${q}`), 'ask', { text: TEXT }), 'confirm'); assert.equal(page.status, 200, main(page)); assert.equal((await w.sql(`SELECT text FROM question_events WHERE question_id=$1 ORDER BY id DESC LIMIT 1`, [q]))[0]!['text'], TEXT)
})

test('whoever passes an invitation on reads what to do if signing in is refused inside a chat app', async () => {
  const { reader } = await studio()
  for (const [tag, line] of [['zh', '如果对方在聊天应用里打开链接时不能登录，请让对方改用手机的浏览器打开这个链接。'], ['en', 'If they open the link inside a chat app and sign-in is refused, ask them to open it in their phone\'s browser instead.']] as const) {
    const m = await reader('mei', tag), page = await m.open('/do/invite/studio'), n = (p: Page) => read(main(p)).split(line).length - 1; if (tag === 'zh') assert.equal(n(page), 0, 'nobody is invited yet')
    const done = await press(m, await press(m, page, 'invite', { email: `${tag}1@demo.invalid ${tag}2@demo.invalid` }), 'confirm'); assert.equal(n(done), 1, 'once, however many there are'); assert.equal(n(await m.open('/do/invite/studio')), 1)
  }
})

test('the title of the general standard on the pages is the one that the standard has', () => assert.equal(needs.get(STANDARD.title.en)?.zh, STANDARD.title.zh))
