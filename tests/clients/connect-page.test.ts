/** Connecting a client and managing it later, in a real browser at phone width, in both languages. */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createHttps } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startTestService } from '#service/testing.ts'
import { world } from '../harness.ts'
import { share } from '../integration/assets-fixtures.ts'
import { loadPlaywright, NO_BROWSER } from './site.kit.ts'

const w = await world(), s = await startTestService(w)
/** The client, waiting for the browser to come back. */
let code: string | null = null
const client = createServer((req, res) => { code = new URL(req.url!, 'http://x').searchParams.get('code') ?? code; res.end('back in the client') }).listen(0, '127.0.0.1'); await once(client, 'listening')
const CALLBACK = `http://127.0.0.1:${(client.address() as AddressInfo).port}/callback`
let browser: any
before(async () => { if (!NO_BROWSER) browser = await loadPlaywright().chromium.launch() })
after(async () => { await browser?.close(); client.close(); await s.close() })

/* Sideways overflow of the page, text cut off inside a control, or a button too low for a thumb or broken into lines. */
const OVERFLOW = `(() => { const wide = document.documentElement.clientWidth, out = document.documentElement.scrollWidth > wide ? ['page'] : []
  for (const e of document.querySelectorAll('h1,h2,p,a,button,label,input,dt,dd,small,strong')) { const b = e.getBoundingClientRect(); if (b.width && (b.left < -.5 || b.right > wide + .5)) out.push(e.outerHTML.slice(0, 80)); if (e.matches('button') && e.scrollWidth > e.clientWidth + 1) out.push('clipped ' + e.outerHTML.slice(0, 80)); if (e.matches('main .actions button') && b.height && b.height < 44) out.push('too low ' + e.outerHTML.slice(0, 80)); if (e.matches('main .actions button') && b.height > 60) out.push('broken into lines ' + e.outerHTML.slice(0, 80)) }
  return out })()`

const WORDS = {
  zh: { locale: 'zh-CN', join: '接受邀请', make: '创建新组织', lookup: '连接，并自动查找方法（推荐）', only: '只连接，需要时我再让它找', bare: '同意连接', on: '已开启', details: '具体会做什么', really: '确定断开', off: '关闭自动查找', back: '开启自动查找', end: '断开连接', none: '没有智能体' },
  en: { locale: 'en-SG', join: 'Accept the invitation', make: 'Create a new organization', lookup: 'Connect with automatic lookup', only: 'Connect only, ask when needed', bare: 'Allow connection', on: 'On, agreed', details: 'Exactly what it does', really: 'Yes, disconnect', off: 'Switch automatic lookup off', back: 'Switch automatic lookup on', end: 'Disconnect', none: 'No agent is connected' },
} as const

for (const [lang, t] of Object.entries(WORDS)) test(`phone, ${lang}: join and agree in one approval, then switch off and disconnect`, { skip: NO_BROWSER }, async () => {
  const user = `guest-${lang}`, mei = await w.session('mei', 'claude_code', 'studio'); await w.person(user)
  await w.sql(`UPDATE orgs SET name='一个名字特别长的示例组织 With A Rather Long Name For A Small Screen' WHERE id='studio'`)
  await mei.confirmed('invite_member', { email: `${user}@demo.invalid`, permissions: ['maintainer'] })
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, locale: t.locale, isMobile: true, hasTouch: true }), page = await ctx.newPage(), problems: string[] = []
  page.on('console', (m: any) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()) }); page.on('pageerror', (e: Error) => problems.push(e.message))
  code = null
  const verifier = randomBytes(32).toString('base64url'), id = await s.register('A Client With A Long Descriptive Name', CALLBACK)
  await page.goto(`${s.origin}/oauth/authorize?${new URLSearchParams({ client_id: id, redirect_uri: CALLBACK, response_type: 'code', scope: 'a2a', resource: s.config.mcpResource, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') })}`)
  const pass = async () => { assert.deepEqual(await page.evaluate(OVERFLOW), []) }
  await pass(); await page.locator('button[name=person]').first().evaluate((b: any, u: string) => { b.value = u }, user); await page.locator('button[name=person]').first().click()

  assert.equal(await page.locator('input[name=choice]:checked').count(), 0); assert.equal(await page.locator('main [type=checkbox]').count(), 1); assert.equal(await page.locator('input[name=chat]').isChecked(), true); await pass()
  const allow = page.getByRole('button', { name: t.lookup, exact: true })
  await allow.click(); assert.match(page.url(), /\/consent\//, 'the browser asks for a choice first'); assert.equal(code, null)
  // What everybody has to read fits in three small screens, also with this long name; the rest opens on a tap, without scripts.
  const height = await page.evaluate('document.documentElement.scrollHeight') as number; assert.ok(height < 2300, `${height}`)
  // The ticked box stands above the main button and is not to be taken for it: nothing of it is green.
  assert.deepEqual(await page.evaluate(`(() => { const box = document.querySelector('input[name=chat]'), of = (e, k) => getComputedStyle(e)[k], lime = of(document.querySelector('button.lookup'), 'borderColor'); return [of(box.closest('label'), 'borderColor') === lime, of(box, 'accentColor') === lime] })()`), [false, false])
  assert.equal(await page.locator('input[name=org_name]').isVisible(), false); await page.getByText(t.make).first().click(); await page.locator('input[name=org_name]').fill('Somewhere'); await page.locator('summary', { hasText: t.details }).click(); await pass()
  // A name without the choice it belongs to: said on the page, with the name still there.
  await page.locator('input[value=none]').check(); assert.equal(await allow.isVisible(), false, 'without an organization there is nothing to look up'); assert.equal(await page.locator('input[name=chat]').isVisible(), false, 'nor anything to say yes to'); await page.getByRole('button', { name: t.bare, exact: true }).click(); await page.getByRole('alert').waitFor(); await pass()
  assert.deepEqual([await page.locator('input[name=org_name]').inputValue(), await page.locator('input[value=none]').isChecked()], ['Somewhere', true]); await page.locator('input[name=org_name]').fill('')
  assert.deepEqual(problems.splice(0).filter((x) => !/status of 422/.test(x)), [])
  if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/consent-${lang}.png`, fullPage: true })
  // A tap on the words is enough, and every control is large enough for a thumb.
  for (const el of await page.locator('main label:has(input[type=radio]), button[name=decision]:visible').all()) assert.ok((await el.boundingBox())!.height >= 40, await el.textContent())
  await page.getByText(t.join).first().click(); await allow.click(); await page.waitForURL(`${CALLBACK}**`); assert.ok(code)
  assert.deepEqual(await w.sql(`SELECT chat_yes_at IS NOT NULL AND chat_steps_at IS NOT NULL AND chat_asks_at IS NOT NULL AND chat_rules_at IS NOT NULL AS whole FROM connections WHERE user_id=$1 AND status='active'`, [`user_${user}`]), [{ whole: true }], 'the tick that the browser showed')
  const token = await s.token({ grant_type: 'authorization_code', client_id: id, code: code!, redirect_uri: CALLBACK, code_verifier: verifier, resource: s.config.mcpResource })
  const me = async () => (await s.http(token.body['access_token'] as string, 'whoami')), now = (await me()).body['data'].connection; assert.deepEqual([now.fixed_org.org_id, now.automatic_lookup.agreed], ['studio', true])

  await page.goto(`${s.origin}/signed-in`); await pass(); await page.locator('a[href="/connections"]').click(); await pass()
  assert.ok((await page.locator('main').textContent()).includes(t.on))
  // The switch off is one tap away, below the agent it belongs to.
  const manage = async () => page.locator('.facts', { has: page.locator('input[name=connection]') }).locator('summary').first().click()
  assert.equal(await page.getByRole('button', { name: t.off }).isVisible(), false); await manage(); await pass(); await page.getByRole('button', { name: t.off }).click(); await page.getByRole('button', { name: t.back }).waitFor(); assert.equal((await me()).body['data'].connection.automatic_lookup.agreed, false)
  await page.getByRole('button', { name: t.back }).click(); await page.getByText(t.on).waitFor(); assert.equal((await me()).body['data'].connection.automatic_lookup.agreed, true)
  if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/connections-${lang}.png`, fullPage: true })
  // Ending it for good takes a second tap, on words that say what it means.
  assert.equal(await page.getByRole('button', { name: t.really }).isVisible(), false); await manage(); await page.locator('summary', { hasText: t.end }).click(); await pass(); assert.equal((await me()).status, 200)
  await page.getByRole('button', { name: t.really }).click(); await page.getByText(t.none).waitFor(); await pass(); assert.equal((await me()).status, 401)
  assert.deepEqual(problems, []); await ctx.close()
})

test('a hosted client that passes the person on to a second site gets its answer, also a refusal', { skip: NO_BROWSER }, async (t) => {
  // The Gemini app is called back on one Google address, which sends the browser on to another. A browser finds *.localhost on this machine.
  const dir = mkdtempSync(join(tmpdir(), 'a2a-hosted-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', join(dir, 'k'), '-out', join(dir, 'c'), '-days', '2', '-subj', '/CN=x'], { stdio: 'ignore' })
  const hosted = createHttps({ key: readFileSync(join(dir, 'k')), cert: readFileSync(join(dir, 'c')) }, (req, res) => {
    if (req.headers.host!.startsWith('callback.')) res.writeHead(302, { location: `https://app.localhost:${port}/connectors${new URL(req.url!, 'http://x').search}` }).end(); else res.end('back in the app')
  }).listen(0, '127.0.0.1'); await once(hosted, 'listening'); t.after(() => { hosted.closeAllConnections(); hosted.close() })
  const port = (hosted.address() as AddressInfo).port, callback = `https://callback.localhost:${port}/r/a2a`, id = await s.register('Gemini', callback)
  for (const [answer, gets] of [['approve', /[?&]code=/], ['deny', /[?&]error=access_denied/]] as const) {
    const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage(), problems: string[] = []; page.on('console', (m: any) => { if (m.type() === 'error') problems.push(m.text()) })
    await page.goto(`${s.origin}/oauth/authorize?${new URLSearchParams({ client_id: id, redirect_uri: callback, response_type: 'code', scope: 'a2a', resource: s.config.mcpResource, code_challenge_method: 'S256', code_challenge: 'a'.repeat(43) })}`)
    await page.locator('button[name=person][value=lin]').click(); if (answer === 'approve') await page.locator('input[value="org:studio"]').check()
    await page.locator(`button[value=${answer}]`).click(); await page.waitForURL(/app\.localhost/, { timeout: 10_000 }).catch((e: Error) => assert.fail(`${answer}: still on ${new URL(page.url()).pathname}. ${problems.join(' ')} ${e.message}`))
    assert.match(page.url(), gets); assert.deepEqual(problems.filter((x) => !/favicon/.test(x)), [])
  }
})

// ── Every page of joining, on the two usual widths ──────────────────────────────────────────

for (const lang of ['zh', 'en'] as const) for (const width of [360, 390]) test(`${width} px, ${lang}: consent, joining in the chat and the connections page fit and say what is next`, { skip: NO_BROWSER }, async () => {
  const user = `p${width}${lang}`, t = WORDS[lang], mei = await w.session('mei', 'claude_code', 'studio'), ctx = await browser.newContext({ viewport: { width, height: 800 }, locale: t.locale, isMobile: true, hasTouch: true }), page = await ctx.newPage(), problems: string[] = []
  page.on('console', (m: any) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()) }); await w.person(user); await w.sql(`UPDATE orgs SET auto_suggest=true, name='工作室 Demo studio' WHERE id='studio'`)
  const look = async (name: string) => { assert.deepEqual(await page.evaluate(OVERFLOW), [], name); if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/${name}-${lang}-${width}.png`, fullPage: true }) }
  const authorize = async (id: string, scope = 'a2a') => {
    code = null; const verifier = randomBytes(32).toString('base64url'); await page.goto(`${s.origin}/oauth/authorize?${new URLSearchParams({ client_id: id, redirect_uri: CALLBACK, response_type: 'code', scope, resource: s.config.mcpResource, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') })}`)
    const person = page.locator('button[name=person]').first(); if (await person.count()) { await person.evaluate((b: any, u: string) => { b.value = u }, user); await person.click() }
    return async (lookup = false) => { await page.locator(`button[value=${lookup ? 'lookup' : 'approve'}]`).click(); await page.waitForURL(`${CALLBACK}**`); return (await s.token({ grant_type: 'authorization_code', client_id: id, code: code!, redirect_uri: CALLBACK, code_verifier: verifier, resource: s.config.mcpResource })).body['access_token'] as string }
  }
  const call = async (token: string, op: string, body: Record<string, unknown>) => (await s.http(token, op, body)).body['data'], id = await s.register('Kimi Code CLI', CALLBACK)

  // Nobody invited this address yet: said in plain sight, with the way to another account.
  const first = await authorize(id); await look('1-consent-no-invitation'); const main = (await page.locator('button[value=lookup]').boundingBox())!.y; assert.ok(main < (lang === 'zh' ? 1480 : 1700), `the main button is at ${main}`); await page.locator('input[value=none]').check(); const token = await first()
  await mei.confirmed('invite_member', { email: `${user}@demo.invalid`, permissions: ['maintainer'] }); await authorize(id); await look('2-consent-invitation')
  await page.locator('form[action="/logout"] button').click(); await page.locator('a[href^="/login?another=1"]').waitFor(); await look('3-signed-out')

  // Joining in the chat, with the connection that had chosen nothing.
  const { invitations: [mine] } = await call(token, 'list_invites', { input: {} }), asked = await call(token, 'accept_invite', { input: { invitation_id: mine.invitation_id } })
  await page.goto(asked.confirm_url); await page.locator('button[name=person]').first().evaluate((b: any, u: string) => { b.value = u }, user); await page.locator('button[name=person]').first().click()
  await page.locator('button[value=approve]').waitFor(); await look('4-accept-invite'); await page.locator('button[value=approve]').click(); await page.locator('main').waitFor()
  assert.equal((await call(token, 'accept_invite', { input: {}, intent_id: asked.intent_id })).in_use, true)
  // Sharing: the page afterwards gives an address to pass on, which is longer than a phone is wide.
  await page.goto((await call(token, 'prepare_share', { input: share('skill') })).confirm_url); await look('4-share'); await page.locator('button[value=approve]').click(); await page.locator('main .quiet a[href*="/do/proposal/"]').waitFor(); await page.locator('main summary').click(); await page.getByText('/do/proposal/').waitFor(); if (lang === 'en') await page.getByText('You can send them this address').waitFor({ timeout: 1000 }); await look('4-share-done')

  // The two ways to connect stand there while an organization is chosen. Without one there is a single way.
  await w.sql(`UPDATE memberships SET joined_at=$1 WHERE user_id=$2`, [w.clock, `user_${user}`]); const second = await authorize(id); await page.locator('input[value="org:studio"]').check(); await second(true)
  const third = await authorize(id, 'a2a a2a:session'), seen = async () => [await page.getByText(t.lookup, { exact: true }).isVisible(), await page.getByText(t.only, { exact: true }).isVisible(), await page.getByText(t.bare, { exact: true }).isVisible()]
  assert.deepEqual(await seen(), [true, true, false]); await page.locator('input[value="org:studio"]').check(); await look('5-consent-earlier-agreement')
  await page.locator('input[value=none]').check(); assert.deepEqual(await seen(), [false, false, true]); await page.locator('input[value="org:studio"]').check(); await third(true)
  await page.goto(`${s.origin}/connections`); assert.equal(await page.getByText('If the person agreed to automatic lookup').count(), 1, 'one client keeps one connection'); await look('6-connections')

  await authorize(await s.register('A2A Companion (Codex)', CALLBACK), 'a2a a2a:session'); assert.equal(await page.locator('input[name=choice]').first().getAttribute('value'), 'session'); await look('7-consent-companion'); assert.doesNotMatch(await page.locator('main').innerText(), /^\s*0\s*$/m, 'nothing earlier ends, and no figure stands there')
  assert.deepEqual(problems.filter((x) => !/favicon/.test(x)), []); await ctx.close()
})

for (const lang of ['zh', 'en'] as const) test(`360 px, ${lang}: every button of an owner on the connections page is on one line and high enough`, { skip: NO_BROWSER }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, locale: WORDS[lang].locale, isMobile: true, hasTouch: true }), page = await ctx.newPage()
  await w.sql(`UPDATE orgs SET auto_suggest=true WHERE id='studio'`); await w.connect('mei', 'claude_code', { singleOrg: 'studio', autoLookup: true })
  await page.goto(`${s.origin}/login?next=/connections`); await page.locator('button[name=person][value=mei]').click(); await page.goto(`${s.origin}/connections`)
  const change = async (from: string, to: string) => { await ends(); await page.locator(`button[value=${from}]`).first().click(); await page.locator(`button[value=${to}]`).first().waitFor({ state: 'attached' }) }
  const ends = async () => { for (const d of await page.locator('details').all()) await d.evaluate((e: any) => { e.open = true }) }
  await ends(); assert.ok(await page.locator('button[value=off]').count() && await page.locator('button[value=org_off]').count() && await page.locator('button[value=disconnect]').first().isVisible()); assert.deepEqual(await page.evaluate(OVERFLOW), [])
  await change('off', 'on'); await change('org_off', 'org_on'); await ends(); assert.deepEqual(await page.evaluate(OVERFLOW), []); await ctx.close()
})
