/** The page /do/team over HTTP: for the team everything it needs, for everybody else an address that does not exist. All people, addresses and texts are made up. */
import test, { after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Browser, startTestService, type Page, type TestService } from '#service/testing.ts'
import { TEAM } from '#service/pages/team-words.ts'
import { control } from '../../scripts/service-control.ts'
import { world } from '../harness.ts'
import { main, read } from './every-page.kit.ts'

const [A, B] = ['a', 'b'].map((x) => x.repeat(40)) as [string, string], zh = TEAM.zh
const w = await world(); w.clock = new Date(); w.env.team = ['mei@demo.invalid']; w.env.commit = A
const s = await startTestService(w), plain = await startTestService({ env: Object.assign(Object.create(w.env), { team: undefined }) })
beforeEach(async () => { await w.sql('DELETE FROM platform_reports; DELETE FROM platform_tasks'); w.clock = new Date(); w.env.commit = A; s.env.team = ['mei@demo.invalid'] })
after(async () => { await s.close(); await plain.close() })

const report = (id: string, x: { user?: string; org?: string; kind?: string; text?: string; expected?: string; again?: string } = {}) => w.sql(`INSERT INTO platform_reports(report_id,user_id,from_org,kind,text,expected,client_kind,again_of,created_at) VALUES ($1,$2,$3,$4,$5,$6,'codex',$7,now()) RETURNING 1`, [id, `user_${x.user ?? 'lin'}`, x.org ?? 'studio', x.kind ?? 'problem', x.text ?? `Words of ${id}`, x.expected ?? null, x.again ?? null])
const found = (id: string, what: string) => w.sql(`INSERT INTO platform_report_events(report_id,what,at) VALUES ($1,$2,now())`, [id, what])
const back = (id: string) => w.sql(`UPDATE platform_reports SET withdrawn_at=now(), text=NULL, expected=NULL WHERE report_id=$1`, [id])
const events = async () => (await w.sql('SELECT report_id||\':\'||what AS x FROM platform_report_events ORDER BY id')).map((r) => r.x)
const reader = async (user: string | undefined, tag = 'zh', at = s) => { const b = new Browser(at.origin); await b.open(`/language/${tag}?next=/`); if (user) await b.signedIn(await b.open('/signed-in'), user); return b }
/** The fields of the form that has this button and is about these reports, as the browser would send them once they are ticked: the one that is about no others, else a list to tick. */
function filled(page: Page, step: string, ids: string[], more: Record<string, string | null> = {}): URLSearchParams {
  const form = [...main(page).matchAll(/<form method="post" action="\/do\/team">([^]*?)<\/form>/g)].map((m) => m[1]!).filter((f) => f.includes(`name="step" value="${step}"`) && ids.every((id) => f.includes(`name="r:${id}"`))).sort((a, b) => Number(b.includes('type="checkbox"') || [...b.matchAll(/name="r:/g)].length === ids.length) - Number(a.includes('type="checkbox"') || [...a.matchAll(/name="r:/g)].length === ids.length))[0] ?? assert.fail(`no ${step} for ${ids}: ${main(page)}`)
  const now = new URLSearchParams()
  for (const [tag] of form.matchAll(/<input[^>]*>/g)) { const of = (a: string) => new RegExp(` ${a}="([^"]*)"`).exec(tag)?.[1]; if (of('type') !== 'checkbox' || / checked/.test(tag) || ids.some((id) => of('name') === `r:${id}`)) now.set(of('name')!, read(of('value') ?? '')) }
  for (const [, n, inner] of form.matchAll(/<textarea name="([^"]+)"[^>]*>([^]*?)<\/textarea>/g)) now.set(n!, read(inner!))
  for (const [k, v] of Object.entries(more)) if (v === null) now.delete(k); else now.set(k, v)
  now.set('step', step); return now
}
const send = (b: Browser, body: URLSearchParams, headers = {}) => b.open('/do/team', { method: 'POST', body, headers })
const press = (b: Browser, page: Page, step: string, ids: string[], more: Record<string, string | null> = {}) => send(b, filled(page, step, ids, more))
/** The green buttons outside of what is folded. */
const green = (p: Page): string[] => { let m = main(p); for (let was = ''; was !== m;) { was = m; m = m.replace(/<details[^>]*>(?:(?!<details)[^])*?<\/details>/g, '') } return [...m.matchAll(/<button(?: type="button")?(?: name="step")? (?:value="(\w+)"|data-(copy)="order")|<a class="button" href="([^"]+)"/g)].map((x) => x[1] ?? x[2] ?? x[3]!) }
const list = (b: Browser, n?: number) => b.open(`/do/team${n ? `?n=${n}` : ''}`), says = (p: Page, text: string) => assert.ok(read(main(p)).includes(text), `${text}\n${main(p)}`), silent = (p: Page, text: string) => assert.ok(!read(main(p)).includes(text), text)
/** From the list to the order on the screen, and with `start` on to the work. */
const order = async (b: Browser, ids: string[], more: Record<string, string> = {}) => press(b, await press(b, await list(b), 'plan', ids), 'order', ids, { goal: 'A made-up goal in own words', ...more })
const start = async (b: Browser, ids: string[], more = {}) => press(b, await order(b, ids, more), 'start', ids)
const taskOf = async (id: string) => (await w.sql('SELECT task FROM desk_reports WHERE report_id=$1', [id]))[0].task as string

test('for everybody who is not on the team the address is one that does not exist, whatever they send there', async () => {
  await report('r1', { text: 'a text for nobody else' }); await w.person('pat'); const before = w.logs.length, answers: string[] = []
  const people: [string, TestService, string | undefined][] = [['signed out', s, undefined], ['a member', s, 'lin'], ['no setting', plain, 'mei'], ['signed out, no setting', plain, undefined]]
  /** Status, headers and page, without what differs from one request to the next. */
  const ask = async (at: TestService, cookie: string, path: string, method: string, headers: Record<string, string>) => {
    const res = await fetch(at.origin + path, { method, redirect: 'manual', headers: { cookie, accept: 'text/html', ...headers }, ...(['POST', 'PUT'].includes(method) ? { body: new URLSearchParams({ step: 'declined', 'r:r1': 'yes', csrf: 'x' }) } : {}) }), text = await res.text(); answers.push(text + JSON.stringify([...res.headers]))
    const id = res.headers.get('x-request-id') ?? 'none', skip = ['date', 'x-request-id', 'etag', 'content-length'], shown = text.replaceAll(id, '-').replace(/(name="csrf" value=")[^"]*/g, '$1')
    return { status: res.status, headers: [...res.headers].filter(([k]) => !skip.includes(k)), length: text.length, text: shown }
  }
  const same = async (who: string, at: TestService, cookie: string) => {
    for (const method of ['GET', 'HEAD', 'POST', 'OPTIONS', 'PUT']) for (const headers of [{}, { origin: 'https://elsewhere.invalid' }, { origin: at.origin }] as Record<string, string>[]) for (const end of ['/do/team', '/do/team/', '/DO/Team', '/do/team/more']) {
      const other = end.replace(/team/i, (x) => `${x}x`); assert.deepEqual(await ask(at, cookie, end, method, headers), await ask(at, cookie, other, method, headers), `${who} ${method} ${end}`)
    }
    assert.equal((await ask(at, cookie, '/do/team', 'GET', {})).status, 404)
  }
  for (const [who, at, user] of people) await same(who, at, (await reader(user, 'zh', at)).cookies('/do/team'))
  // Somebody of the team whose address is taken out while they are signed in, and then a database that refuses the question.
  const mei = await reader('mei'); assert.equal((await list(mei)).status, 200); s.env.team = ['somebody@demo.invalid']; await same('taken out', s, mei.cookies('/do/team')); s.env.team = ['mei@demo.invalid']
  const db = s.env.db; try { s.env.db = Object.assign(Object.create(db), { tx: async () => { throw Object.assign(new Error('gone'), { code: '57P01' }) } }); await same('no database', s, mei.cookies('/do/team')) } finally { s.env.db = db }
  assert.equal((await list(mei)).status, 200); assert.doesNotMatch(w.logs.slice(before).join('\n'), /demo\.invalid|nobody else/); assert.doesNotMatch(answers.join('\n'), /demo\.invalid|nobody else/); assert.deepEqual(await events(), [])
})

test('the verified address of the sign-in decides: in capitals it is the same, with a dot, a plus or unverified it is not', async () => {
  const mei = await reader('mei'), signIn = (email: string | null) => w.env.db.tx({}, (tx) => tx.run('SELECT upsert_user($1,$2,$3,$4,$5)', ['user_mei', 'https://login.demo.invalid', 'mei', 'mei', email])), can = async () => (await list(mei)).status
  const out: number[] = []; for (const email of ['MEI@Demo.Invalid', 'm.ei@demo.invalid', 'mei+x@demo.invalid', null, 'mei@demo.invalid']) { await signIn(email); out.push(await can()) }
  assert.deepEqual(out, [200, 404, 404, 404, 200])
})

test('the way there is on /do, for the team alone: the line when something waits, a plain link when nothing does', async () => {
  const mei = await reader('mei'), lin = await reader('lin'), at = async (b: Browser) => (await b.open('/do')).text; let page = await at(mei)
  assert.match(page, new RegExp(`<a href="/do/team">${zh.title}</a>`)); assert.doesNotMatch(page, /class="go" href="\/do\/team"/); await report('r1'); await report('r2'); page = await at(mei)
  assert.match(page, /反馈：2 份等你处理<\/strong>[^]*<a class="button" href="\/do\/team">处理 2 份反馈<\/a>/); assert.doesNotMatch(page, /现在没有等你处理的事/); assert.doesNotMatch(await at(lin), /do\/team|反馈：/); assert.doesNotMatch((await mei.open('/do/all/studio')).text, /do\/team/)
  assert.match(await at(await reader('mei', 'en')), /Feedback: 2 waiting for you/); const outside = await at(await reader('mei', 'zh', plain)); assert.doesNotMatch(outside, /do\/team/)
  // Whether anything new can come in at all: a setting with a wrong name is off and says nothing else.
  await w.sql('DELETE FROM platform_reports'); says(await list(mei), zh.notAccepting); silent(await list(mei), zh.over); s.env.platformFeedback = 'on'; try { page = await at(mei); says(await list(mei), zh.accepting); silent(await list(mei), zh.notAccepting) } finally { s.env.platformFeedback = 'off' }
  // Signed out nothing names it: the way is always /do.
  const none = await reader(undefined); assert.doesNotMatch((await none.open('/do/team')).url, /login/)
})

test('the whole way: three reports, one of them security, each answer once, an order, live, still not right, taken back, and nothing is left', async () => {
  const b = await reader('mei'); await report('r1', { text: 'The list is empty after a press', expected: 'It should show three lines' }); await report('r2', { user: 'zhou', kind: 'idea', text: 'A shorter page would help' }); await report('s1', { kind: 'security', text: 'I saw a number that was not mine' })
  const orderOf = (p: Page, ...parts: string[]) => { const at = parts.map((x) => read(main(p)).indexOf(x)); assert.ok(at.every((x, i) => x > (at[i - 1] ?? -1)), `${parts}: ${at}`) }
  let p = await list(b); orderOf(p, zh.left(3), zh.place(1, 3), zh.securityBelow, 'I saw a number', zh.how, zh.work, zh.leads.work, zh.above, zh.several, 'It should show', 'A shorter', zh.about, zh.running(A)); says(p, '故障 · Codex · '); says(p, 'It should show three lines'); assert.doesNotMatch(main(p), />[^<]*\blin\b|user_|studio/); silent(p, '工作室'); silent(p, zh.stop)
  // Nothing ticked, then another example for one.
  p = await press(b, p, 'more', ['r2'], { 'r:r2': null }); assert.equal(p.status, 400); says(p, zh.none); p = await press(b, p, 'more', ['r2']); says(p, zh.exampleTitle.slice(0, 2)); silent(p, '选了 1 份'); says(p, zh.reads['more_needed']!); says(p, 'A shorter page'); silent(p, 'The list is empty')
  assert.deepEqual(await events(), []); p = await press(b, p, 'say', ['r2'], { note: '你在哪一页想到的？' }); assert.equal(new URL(p.url).pathname, '/do/team'); says(p, zh.answered(1)); says(p, zh.lastAnswer['more_needed']!); assert.deepEqual(await events(), ['r2:more_needed'])
  // Not now for the same one, from the folded list.
  p = await press(b, await press(b, p, 'declined', ['r2']), 'say', ['r2']); says(p, zh.lastAnswer['declined']!)
  // An order for the security report: apart, and not for the public repository.
  p = await press(b, p, 'plan', ['s1']); says(p, zh.goal); silent(p, zh.secret); p = await press(b, p, 'order', ['s1'], { goal: 'Numbers belong to one person' }); says(p, zh.orderSecurity); says(p, '第三步：不推送'); assert.deepEqual((await events()).length, 2)
  p = await press(b, p, 'start', ['s1']); const s1 = await taskOf('s1'); assert.match(s1, /^\d{4}-W\d\d-S1$/); says(p, zh.written(s1)); says(p, '目标：Numbers belong to one person')
  p = await start(b, ['r1'], { limit: '7' }); const r1 = await taskOf('r1'); assert.match(r1, /-1$/); says(p, '上限：7 小时。'); p = await list(b); orderOf(p, zh.nothing, zh.others(2), r1, zh.answered(1)); assert.deepEqual(green(p), [], 'begun this week: not asked yet'); silent(p, zh.how)
  // Not yet, then live with another version.
  p = await press(b, p, 'not_yet', ['r1']); says(p, zh.later); silent(p, '下周一'); w.env.commit = B; p = await press(b, p, 'live', ['r1'], { hours: '2,5' }); says(p, zh.releasedLine(r1, '')); assert.equal(Number((await w.sql(`SELECT hours FROM desk_reports WHERE report_id='r1'`))[0].hours), 2.5); p = await press(b, p, 'live', ['s1'])
  // Still not right: before the new ones. Then work on it once more, and it is taken back meanwhile.
  await found('r1', 'still_wrong'); await found('s1', 'works'); await report('r3', { again: 'r1' }); p = await list(b); orderOf(p, zh.left(2), zh.place(1, 2), zh.againLine(r1), zh.how, '接着 ', 'Words of r3'); p = await start(b, ['r1', 'r3']); const next = await taskOf('r1'); assert.notEqual(next, r1)
  await back('r1'); p = await list(b); orderOf(p, zh.stopTitle, zh.stopSome(next, 1, 1)); assert.deepEqual(green(p), ['stopped']); p = await press(b, p, 'stopped', ['r1']); silent(p, zh.stop); await back('r3'); p = await list(b); says(p, zh.stopAll(next)); p = await press(b, p, 'stopped', ['r3'])
  says(p, zh.nothing); assert.match((await b.open('/do')).text, new RegExp(`<p class="links"><a href="/do/team">${zh.title}</a></p>`)); assert.equal((await w.sql('SELECT 1 FROM desk_reports WHERE needs IS NOT NULL')).length, 0)
  assert.deepEqual(await events(), ['r2:more_needed', 'r2:declined', 's1:planned', 'r1:planned', 'r1:released', 's1:released', 'r1:still_wrong', 's1:works', 'r1:planned', 'r3:planned', 'r1:stopped', 'r3:stopped'])
  assert.doesNotMatch(w.logs.join('\n'), /number that was not mine|list is empty|shorter page|demo\.invalid/)
})

test('one press, one effect: not from another site, not without the token of the form, and twice is once', async () => {
  const b = await reader('mei'); await report('r1'); await report('r2'); const asked = await press(b, await list(b), 'declined', ['r1', 'r2']), body = filled(asked, 'say', ['r1', 'r2'], { note: '以后再看' })
  for (const [csrf, headers] of [[undefined, { origin: 'https://elsewhere.invalid' }], ['', {}], ['wrong', {}]] as const) { const x = new URLSearchParams(body); if (csrf !== undefined) x.set('csrf', csrf); assert.equal((await send(b, x, headers)).status, 403) }
  assert.deepEqual(await events(), []); const both = await Promise.all([send(b, body), send(b, body)]); for (const p of [...both, await send(b, body)]) { assert.equal(p.status, 200); silent(p, zh.changed) } assert.deepEqual(await events(), ['r1:declined', 'r2:declined'])
  // Pressed at the same moment for different things: one answer for a report, and a number of its own for each order.
  for (let i = 1; i <= 6; i++) await report(`x${i}`); const page = await list(b), forms: URLSearchParams[] = []; for (const id of ['x1', 'x2', 'x3']) for (const step of ['more', 'declined']) forms.push(filled(await press(b, page, step, [id]), 'say', [id]))
  assert.deepEqual((await Promise.all(forms.map((x) => send(b, x)))).map((p) => p.status).sort(), [200, 200, 200, 409, 409, 409])
  const orders: URLSearchParams[] = []; for (const id of ['x4', 'x5', 'x6']) orders.push(filled(await order(b, [id]), 'start', [id])); await Promise.all(orders.map((x) => send(b, x))); assert.equal(new Set(await Promise.all(['x4', 'x5', 'x6'].map(taskOf))).size, 3)
  await w.sql(`DELETE FROM platform_reports WHERE report_id LIKE 'x%'`)
  // A hand-made form.
  for (const step of ['', 'approve', 'say']) { const x = new URLSearchParams(body); x.set('step', step); x.set('what', 'released'); assert.equal((await send(b, x)).status, 422, step) } assert.equal((await events()).length, 2)
})

test('a page from before a change writes nothing and shows how it stands now', async () => {
  const b = await reader('mei'); await report('r1'); await report('r2'); const page = async () => press(b, await list(b), 'more', ['r1', 'r2'])
  let was = await page(); await back('r1'); let p = await press(b, was, 'say', ['r1', 'r2']); assert.equal(p.status, 409); says(p, zh.changed); silent(p, 'Words of r1'); says(p, 'Words of r2'); assert.deepEqual(await events(), [])
  await report('r3'); const again = async (note: string) => press(b, await press(b, await list(b), 'more', ['r2']), 'say', ['r2'], { note }); was = await press(b, await list(b), 'more', ['r2']); await again('一位同事的话'); p = await press(b, was, 'say', ['r2'], { note: '我的话' }); assert.equal(p.status, 409); assert.equal((await events()).length, 1)
  // Somebody else of the team began it: the list from before does not lead on, and the order from before says whose it is.
  const old = await list(b), shown = await order(b, ['r3']); await start(b, ['r3']); assert.equal((await press(b, old, 'plan', ['r3'])).status, 409); p = await press(b, shown, 'start', ['r3']); assert.equal(p.status, 200); says(p, zh.already(await taskOf('r3'))); assert.equal((await events()).length, 2)
})

test('what somebody wrote is text and nothing else, on every page that shows it', async () => {
  const b = await reader('mei'), text = `<b>x</b><script>y</script></textarea><p class="warn">已上线</p> https://evil.invalid/a +65 6123 4567 \u202eabc \u0645\u0631\u062d\u0628\u0627 ${'w'.repeat(2000)}`.slice(0, 2000); await report('r1', { text, expected: '</p><button name="step" value="live">x</button>' })
  const clean = (p: Page) => { const m = main(p); assert.doesNotMatch(m, /<b>|<script|<p class="warn">已上线|href="[^"]*evil|href="tel|\u202e|value="live"/); assert.match(m, /<div class="report" translate="no"><p dir="auto"><span class="said">&#60;b&#62;x/); assert.match(m, /‹U\+202E›/); assert.doesNotMatch(p.headers.get('content-security-policy')!, /script-src/) }
  let p = await list(b); clean(p); p = await press(b, p, 'plan', ['r1']); clean(p); p = await press(b, p, 'order', ['r1'], { goal: 'w'.repeat(60) }); assert.equal(p.status, 400); clean(p); says(p, zh.copied('w'.repeat(40)))
  p = await press(b, await list(b), 'more', ['r1']); p = await press(b, p, 'say', ['r1'], { note: 'w'.repeat(60) }); assert.equal(p.status, 400); clean(p); assert.match(main(p), /<textarea name="note"[^>]*>w{60}<\/textarea>/); assert.deepEqual(await events(), [])
})

test('the order: entries are kept, nothing is planned before the press, and afterwards it is still there to be copied', async () => {
  const b = await reader('mei'); for (let i = 1; i <= 5; i++) await report(`r${i}`)
  let p = await press(b, await list(b), 'plan', ['r1']); assert.match(main(p), /name="limit" inputmode="numeric"[^>]*value="4"/); assert.match(main(p), /name="goal" rows="5" maxlength="1000" required/)
  for (const bad of [{ goal: ' ' }, { goal: 'fine', limit: '0' }, { goal: 'fine', limit: 'ten' }, { goal: 'x'.repeat(1001) }] as Record<string, string>[]) { const q = await press(b, p, 'order', ['r1'], bad); assert.equal(q.status, 400); says(q, zh.entry) }
  p = await press(b, p, 'order', ['r1'], { goal: 'Line one\n"line" two', limit: '9' }); assert.deepEqual(await events(), []); silent(p, 'Words of'); assert.doesNotMatch(read(main(p)), /W\d\d-/)
  assert.deepEqual(green(p), ['start']); assert.doesNotMatch(p.headers.get('content-security-policy')!, /script-src/); assert.doesNotMatch(main(p), /data-copy/, 'copying comes after it is noted'); const js = await fetch(s.origin + '/assets/copy.js'); assert.match(js.headers.get('content-type')!, /javascript/); assert.equal(await js.text(), readFileSync('apps/service/copy.js', 'utf8'))
  const inPre = (x: Page) => read(/<pre id="order"[^>]*>([^]*?)<\/pre>/.exec(main(x))![1]!); assert.equal(inPre(p), zh.order({ goal: 'Line one\n"line" two', limit: '9', commit: A, security: false }))
  const edit = await press(b, p, 'edit', ['r1']); assert.match(read(main(edit)), /Line one\n"line" two<\/textarea>/); assert.match(main(edit), /value="9"/)
  // Two orders open at once: neither names a number, and each press gets its own.
  const other = await order(b, ['r2']), begun = await press(b, p, 'start', ['r1']); await press(b, other, 'start', ['r2']); assert.deepEqual([(await taskOf('r1')).slice(-2), (await taskOf('r2')).slice(-2)], ['-1', '-2'])
  assert.equal(inPre(begun), inPre(p)); says(begun, zh.written(await taskOf('r1'))); assert.deepEqual(green(begun), ['copy']); assert.equal(begun.headers.get('content-security-policy')!.match(/script-src 'self';/g)?.length, 1); assert.match(begun.text, /<script src="\/assets\/copy\.js" defer><\/script>/); assert.match(main(begun), new RegExp(`<p id="order-next" role="status" data-done="${zh.copiedNext}">${zh.paste}</p>`)); const twice = await press(b, p, 'start', ['r1']); assert.equal(inPre(twice), inPre(p)); says(twice, zh.already(await taskOf('r1'))); assert.equal((await events()).length, 2)
  // A fourth ordinary one is refused, one that must stay out of sight is not.
  const fourth = await order(b, ['r4']); await start(b, ['r3']); p = await press(b, fourth, 'start', ['r4']); assert.equal(p.status, 409); says(p, zh.weekFull); says(p, 'A made-up goal in own words'); const full = await press(b, await list(b), 'plan', ['r5']); assert.equal(full.status, 409); says(full, zh.weekFull)
  const apart = await press(b, p, 'order', ['r4'], { secret: 'yes' }); says(apart, zh.orderSecurity); const own = await press(b, apart, 'start', ['r4']); assert.match(await taskOf('r4'), /-S1$/); says(own, zh.orderSecurity); assert.equal(inPre(own), inPre(apart))
})

test('is it live: asked once more while the version is the same or unknown; a slip goes back and the person cannot answer it', async () => {
  const b = await reader('mei'); for (const id of ['r1', 'r2', 'r3']) { await report(id); await start(b, [id]) } const released = async () => (await events()).filter((x) => x.endsWith('released')), forIt = async (id: string) => press(b, await list(b), 'live', [id], { hours: '3' })
  let p = await forIt('r1'); says(p, zh.sameVersion); says(p, zh.told); assert.deepEqual(green(p), ['/do/team'], 'the way back is the green one'); assert.match(main(p), new RegExp(`href="/do/team">${zh.notLive}</a><button class="plain" name="step" value="live_sure">`)); assert.deepEqual(await released(), []); p = await press(b, p, 'live_sure', ['r1']); assert.deepEqual(await released(), ['r1:released']); const task = await taskOf('r1'); says(p, zh.released)
  w.env.commit = undefined; p = await forIt('r2'); says(p, zh.noVersion); says(await list(b), zh.unknown); await press(b, p, 'live_sure', ['r2']); assert.equal((await w.sql(`SELECT commit FROM desk_reports WHERE report_id='r2'`))[0].commit, null)
  w.env.commit = B; const before = await list(b); await press(b, before, 'live', ['r3']); assert.equal((await released()).length, 3); p = await press(b, before, 'live', ['r3']); assert.equal(p.status, 200); silent(p, zh.changed); assert.equal((await released()).length, 3)
  const bad = await reader('mei'); await press(b, await list(b), 'slip', ['r3']); p = await press(bad, await list(bad), 'live', ['r3'], { hours: 'three' }); assert.equal(p.status, 400); says(p, zh.badHours)
  p = await press(b, await list(b), 'slip', ['r1']); says(p, zh.task(task, 1)); assert.equal((await w.sql(`SELECT last, released_task FROM desk_reports WHERE report_id='r1'`))[0].last, 'planned'); await found('r2', 'works'); silent(await list(b), zh.releasedLine(await taskOf('r2'), ''))
})

test('Chinese for Chinese readers, English for all others and marked as such; the writes of the service may be stopped meanwhile', async () => {
  await report('r1'); for (const tag of ['en', 'th', 'ar']) { const p = await list(await reader('mei', tag)), m = main(p); says(p, TEAM.en.above); assert.doesNotMatch(read(m).replace(/<form method="post" action="\/logout">[^]*/, ''), /\p{Script=Han}/u); assert.equal(m.includes('<div lang="en" dir="ltr">'), tag !== 'en'); assert.equal(m.includes('<h1><span lang="en" dir="ltr">'), tag !== 'en'); assert.match(p.text, new RegExp(`<title>${TEAM.en.left(1)}`)) }
  await control(w.url, 'stop-writes'); try { const b = await reader('mei'); await press(b, await press(b, await list(b), 'declined', ['r1']), 'say', ['r1']); assert.deepEqual(await events(), ['r1:declined']) } finally { await control(w.url, 'resume-writes') }
})

test('a long list shows its first fifty and says how many there are; the results come after four weeks', async () => {
  const b = await reader('mei'); await w.sql(`INSERT INTO platform_reports(report_id,user_id,from_org,kind,text,client_kind,created_at) SELECT 'n'||i,'user_lin','studio','idea','many '||i,'other',now()-interval '1 minute' FROM generate_series(1,52) i`)
  let p = await list(b); says(p, zh.first(52)); assert.equal([...main(p).matchAll(/type="checkbox"/g)].length, 50); silent(p, zh.results); w.clock = new Date(Date.now() + 29 * 86_400_000); const later = await reader('mei'); says(await list(later), zh.noFigures)
  await w.sql(`INSERT INTO platform_report_events(report_id,what,task,hours,at) VALUES ('n1','planned','2026-W01-1',NULL,now()),('n1','released','2026-W01-1',2.5,now())`); await found('n1', 'works'); says(await list(later), zh.figures({ tasks: 1, tried: 1, confirmed: 1, cameBack: 0, hours: 2.5, share: 100 }))
})

test('the order is lost after the press: it is written again under its number, nothing is noted and nobody reads anything else', async () => {
  const b = await reader('mei'); await report('r1', { text: 'The list is empty after a press' }); await report('r2'); await report('s1', { kind: 'security' }); await start(b, ['r1', 'r2']); await start(b, ['s1']); const was = await events(), task = await taskOf('r1')
  let p = await press(b, await list(b), 'rewrite', ['r1', 'r2']); says(p, zh.rewriting); says(p, 'The list is empty'); silent(p, zh.secret); assert.equal((await press(b, p, 'order', ['r1', 'r2'], { goal: 'The list is empty after a press' })).status, 400)
  p = await press(b, p, 'order', ['r1', 'r2'], { goal: 'Say why nothing is shown' }); assert.equal(p.status, 200); says(p, zh.rewritten(task)); says(p, '目标：Say why nothing is shown'); assert.doesNotMatch(main(p), /value="start"/); assert.match(main(p), /data-copy="order"/); assert.match(p.headers.get('content-security-policy')!, /script-src 'self'/); silent(p, 'The list is empty')
  p = await press(b, p, 'edit', ['r1', 'r2']); says(p, 'Say why nothing is shown'); says(p, zh.rewriting)
  // With the week full as well, and a task that must stay out of sight stays one.
  for (const id of ['r3', 'r4']) { await report(id); await start(b, [id]) } p = await press(b, await press(b, await list(b), 'rewrite', ['r1', 'r2']), 'order', ['r1', 'r2'], { goal: 'Once more' }); assert.equal(p.status, 200)
  p = await press(b, await press(b, await list(b), 'rewrite', ['s1']), 'order', ['s1'], { goal: 'Once more' }); says(p, zh.orderSecurity); says(p, '第三步：不推送')
  assert.deepEqual((await events()).slice(0, was.length), was); assert.equal((await events()).length, was.length + 2); assert.equal(await taskOf('r1'), task)
})

test('with the week full, what would show others a hole can still be begun: the page with the tick opens and says so', async () => {
  const b = await reader('mei'); for (const id of ['r1', 'r2', 'r3', 'r4']) await report(id); for (const id of ['r1', 'r2', 'r3']) await start(b, [id])
  let p = await press(b, await list(b), 'plan', ['r4']); assert.equal(p.status, 409); says(p, zh.weekFull); says(p, zh.secret); assert.equal((await press(b, p, 'order', ['r4'], { goal: 'Own words' })).status, 409); assert.equal((await events()).length, 3)
  p = await press(b, p, 'order', ['r4'], { goal: 'Own words', secret: 'yes' }); assert.equal(p.status, 200); await press(b, p, 'start', ['r4']); assert.match(await taskOf('r4'), /-S1$/)
})

test('the way back keeps the ticks, and every page with something to lose says how it is lost', async () => {
  const b = await reader('mei'), ticks = (p: Page) => [...main(p).matchAll(/<input type="checkbox" name="r:([^"]+)" value="yes" checked>/g)].map((m) => m[1]).sort(); for (const id of ['r1', 'r2', 'r3']) await report(id); await press(b, await press(b, await list(b), 'declined', ['r3']), 'say', ['r3'])
  let p = await list(b); assert.deepEqual(ticks(p), []); says(p, zh.signedIn)
  for (const step of ['plan', 'more']) { p = await press(b, await list(b), step, ['r1', 'r2']); says(p, zh.noBack); says(p, zh.signedIn); assert.match(main(p), /value="back" formnovalidate>/); p = await press(b, p, 'back', ['r1', 'r2']); assert.equal(p.status, 200); assert.deepEqual(ticks(p), ['r1', 'r2']); assert.match(main(p), new RegExp(`<details open><summary>${zh.several}`), 'not out of sight') }
  p = await order(b, ['r1']); says(p, zh.noBack); says(p, zh.signedIn); p = await press(b, await press(b, await list(b), 'plan', ['r3']), 'back', ['r3']); assert.deepEqual(ticks(p), ['r3']); assert.match(main(p), /<details open><summary>已经答复的/, 'not out of sight'); assert.equal((await events()).length, 1)
})

test('from the request for an example until it works: the earlier report stands beside the example, and one order and one answer are for both', async () => {
  const b = await reader('mei'), lin = await reader('lin'), line = async () => /(?:<div class="preview">(?:(?!<div)[^])*?<a class="button" |<a class="go" )href="\/do\/platform">[^]*?<\/a>/.exec((await lin.open('/do')).text)![0]; await report('e1', { text: 'Something did not work' }); await report('zz', { user: 'zhou' }); await press(b, await press(b, await list(b), 'more', ['e1']), 'say', ['e1'], { note: '在哪一页？' }); assert.match(await line(), /还需要一个例子/)
  await w.sql(`INSERT INTO platform_reports(report_id,user_id,from_org,kind,text,client_kind,again_of,created_at) VALUES ('e2','user_lin','studio','problem','The list stays empty','codex','e1',now()+interval '1 second')`)
  assert.match(await line(), /已收到，还没有答复/); const own = (await lin.open('/do/platform')).text; assert.match(own, /你已经补充了一个例子/)
  let p = await list(b); silent(p, zh.answered(1)); assert.ok(main(p).indexOf('Something did not') < main(p).indexOf('The list stays empty')); p = await press(b, await press(b, p, 'plan', ['e1', 'e2']), 'order', ['e1', 'e2'], { goal: 'Say why nothing is shown' }); await press(b, p, 'start', ['e1', 'e2']); assert.equal(await taskOf('e1'), await taskOf('e2'))
  w.env.commit = B; await press(b, await list(b), 'live', ['e1', 'e2']); assert.deepEqual((await events()).slice(-2), ['e1:released', 'e2:released']); assert.match(await line(), /已上线。/)
  const page = await lin.open('/do/platform'), csrf = /name="csrf" value="([^"]+)"/.exec(page.text)![1]!; for (const id of ['e1', 'e2']) await lin.open('/do/platform', { method: 'POST', body: new URLSearchParams({ csrf, report: id, step: 'works' }) }); assert.match(await line(), /你说已经好了/)
  // Answered alone, the example leaves the earlier one as it is, and nobody is asked for another any more. A security problem takes the earlier one along in its own form.
  await report('f1'); await press(b, await press(b, await list(b), 'more', ['f1']), 'say', ['f1']); await w.sql(`INSERT INTO platform_reports(report_id,user_id,from_org,kind,text,client_kind,again_of,created_at) VALUES ('f2','user_lin','studio','security','A hole','codex','f1',now()+interval '1 second')`)
  p = await list(b); const c = await press(b, p, 'plan', ['f1', 'f2']); assert.equal(c.status, 200); says(c, 'Words of f1'); await press(b, await press(b, p, 'declined', ['f1', 'f2']), 'say', ['f1', 'f2']); assert.deepEqual((await events()).slice(-2), ['f1:declined', 'f2:declined'])
})

test('an ordinary short report stands in nobody else\'s way: its two words may be used in an order about something else, and about itself', async () => {
  const b = await reader('mei'); await report('r1', { text: 'Dark mode', expected: 'in English' }); await report('r2')
  for (const id of ['r1', 'r2']) for (const goal of ['Offer a dark mode on all pages.', 'A question in English should also find a method written in Chinese.']) { const p = await order(b, [id], { goal }); assert.equal(p.status, 200, `${id} ${goal}`); says(p, goal) }
})

test('another example is asked for a second time without a note: the person reads it, and nothing is lost without a word', async () => {
  const b = await reader('mei'), lin = await reader('lin'), again = async () => press(b, await press(b, await list(b), 'more', ['e1']), 'say', ['e1']), own = async () => (await lin.open('/do/platform')).text; await report('e1'); await again()
  await w.sql(`INSERT INTO platform_reports(report_id,user_id,from_org,kind,text,client_kind,again_of,created_at) VALUES ('e2','user_lin','studio','problem','Words of e2','codex','e1',now())`)
  await press(b, await press(b, await list(b), 'declined', ['e2']), 'say', ['e2']); assert.match(await own(), /你已经补充了一个例子/)
  await again(); assert.deepEqual(await events(), ['e1:more_needed', 'e2:declined', 'e1:more_needed']); assert.doesNotMatch(await own(), /你已经补充了一个例子/)
})

test('one report at a time: the next without an answer, the way back to the same one, and no answer is green beforehand', async () => {
  const b = await reader('mei'); await report('r1'); await report('r2', { user: 'zhou' }); await report('s1', { kind: 'security' }); const first = (p: Page) => read(main(p)).split(zh.several)[0]!, to = (p: Page) => [...first(p).matchAll(/href="\/do\/team\?n=(\d+)"/g)].map((m) => Number(m[1]))
  let p = await list(b); assert.match(main(p), new RegExp(`<h1>${zh.left(3)}</h1>`)); assert.match(first(p), /Words of s1/); assert.doesNotMatch(first(p), /Words of r/); assert.deepEqual(to(p), [2]); assert.deepEqual(green(p), []); assert.equal([...first(p).matchAll(/<button class="plain" name="step" value="(\w+)">[^<]+<small>[^<]+<\/small>/g)].map((m) => m[1]).join(), 'plan,more,declined')
  p = await list(b, 2); assert.match(first(p), /Words of r1/); assert.deepEqual(to(p), [1, 3]); assert.doesNotMatch(first(p), new RegExp(zh.securityBelow)); p = await list(b, 3); assert.match(first(p), /Words of r2/); assert.deepEqual(to(p), [2])
  for (const n of ['99', '0', '-1', 'x', '2&n=3']) assert.equal((await b.open(`/do/team?n=${n}`)).status, 200, n); assert.match(first(await list(b, 99)), /Words of r2/)
  // Whoever began with the wrong one is back at the same report, with nothing noted.
  for (const step of ['plan', 'more', 'declined']) { p = await press(b, await list(b, 3), step, ['r2']); assert.equal(green(p).length, 1, step); p = await press(b, p, 'back', ['r2']); assert.match(first(p), /Words of r2/); assert.doesNotMatch(main(p), / checked>|<details open>/) } assert.deepEqual(await events(), [])
  // Taken back while it was at work: said after a security problem and before everything else, with the way to the others.
  await start(b, ['r1']); await back('r1'); p = await list(b); assert.match(first(p), /Words of s1/); says(p, `${zh.stop}（1）`); await press(b, await press(b, p, 'declined', ['s1']), 'say', ['s1']); p = await list(b); assert.match(main(p), new RegExp(`<h1>${zh.stopTitle}</h1>`)); assert.deepEqual(to(p), [1]); assert.match(main(await list(b, 1)), /<h1>还有 1 份反馈等你决定<\/h1>/)
  p = await press(b, p, 'stopped', ['r1']); assert.match(first(p), /Words of r2/); assert.deepEqual(to(p), []); silent(p, zh.place(1, 1)); p = await press(b, await press(b, p, 'declined', ['r2']), 'say', ['r2']); assert.match(main(p), new RegExp(`<h1>${zh.title}</h1>`)); says(p, zh.nothing)
})

test('from the second week on the page asks whether a task is live, both answers plain, and not again right after “not yet”', async () => {
  let b = await reader('mei'); await report('r1'); await report('r2'); await start(b, ['r1']); await start(b, ['r2']); const [t1, t2] = [await taskOf('r1'), await taskOf('r2')]; await w.sql(`UPDATE platform_report_events SET at=now()-interval '8 days'`)
  let p = await list(b); assert.match(main(p), new RegExp(`<h1>${zh.liveTitle(t1)}</h1>`)); assert.deepEqual(green(p), []); says(p, zh.others(1)); for (const x of [zh.told, zh.liveBelow]) says(p, x)
  p = await press(b, p, 'not_yet', ['r1']); assert.match(main(p), new RegExp(`<h1>${zh.liveTitle(t2)}</h1>`)); says(p, zh.later); w.env.commit = B; p = await press(b, p, 'live', ['r2']); p = await press(b, p, 'not_yet', ['r1']); says(p, zh.nothing); says(p, zh.others(1)); assert.match((await b.open('/do')).text, /反馈：1 份等你处理/)
})
