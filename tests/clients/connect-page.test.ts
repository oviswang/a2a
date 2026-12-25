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
import { loadPlaywright, NO_BROWSER } from './site.kit.ts'

const w = await world(), s = await startTestService(w)
/** The client, waiting for the browser to come back. */
let code: string | null = null
const client = createServer((req, res) => { code = new URL(req.url!, 'http://x').searchParams.get('code') ?? code; res.end('back in the client') }).listen(0, '127.0.0.1'); await once(client, 'listening')
const CALLBACK = `http://127.0.0.1:${(client.address() as AddressInfo).port}/callback`
let browser: any
before(async () => { if (!NO_BROWSER) browser = await loadPlaywright().chromium.launch() })
after(async () => { await browser?.close(); client.close(); await s.close() })

/* Sideways overflow of the page, or text cut off inside a control. */
const OVERFLOW = `(() => { const wide = document.documentElement.clientWidth, out = document.documentElement.scrollWidth > wide ? ['page'] : []
  for (const e of document.querySelectorAll('h1,h2,p,a,button,label,input,dt,dd,small,strong')) { const b = e.getBoundingClientRect(); if (b.width && (b.left < -.5 || b.right > wide + .5)) out.push(e.outerHTML.slice(0, 80)); if (e.matches('button') && e.scrollWidth > e.clientWidth + 1) out.push('clipped ' + e.outerHTML.slice(0, 80)); if (e.matches('main .actions button') && b.height > 60) out.push('broken into lines ' + e.outerHTML.slice(0, 80)) }
  return out })()`

const WORDS = {
  zh: { locale: 'zh-CN', lookup: '工作时自动查找这个组织的方法', join: '接受邀请', make: '创建新组织', allow: '同意', on: '已开启', details: '具体会做什么', really: '确定断开', off: '关闭自动查找', back: '开启自动查找', end: '断开连接', none: '没有客户端' },
  en: { locale: 'en-SG', lookup: "Look up this organization's methods automatically while working", join: 'Accept the invitation', make: 'Create a new organization', allow: 'Allow', on: 'On, agreed', details: 'Exactly what it does', really: 'Yes, disconnect', off: 'Switch automatic lookup off', back: 'Switch automatic lookup on', end: 'Disconnect', none: 'No client is connected' },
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

  assert.equal(await page.locator('input[name=choice]:checked').count(), 0); assert.equal(await page.locator('input[name=auto_lookup]').isChecked(), false); await pass()
  const box = page.getByLabel(t.lookup), allow = page.getByRole('button', { name: t.allow, exact: false }).first()
  await allow.click(); assert.match(page.url(), /\/consent\//, 'the browser asks for a choice first'); assert.equal(code, null)
  // What everybody has to read fits in three small screens, also with this long name; the rest opens on a tap, without scripts.
  const height = await page.evaluate('document.documentElement.scrollHeight') as number; assert.ok(height < 2300, `${height}`)
  assert.equal(await page.locator('input[name=org_name]').isVisible(), false); await page.getByText(t.make).first().click(); await page.locator('input[name=org_name]').fill('Somewhere'); await page.locator('summary', { hasText: t.details }).click(); await pass()
  // A name without the choice it belongs to: said on the page, with the name still there.
  await page.locator('input[value=none]').check(); await box.check(); await allow.click(); await page.getByRole('alert').waitFor(); await pass()
  assert.deepEqual([await page.locator('input[name=org_name]').inputValue(), await box.isChecked(), await page.locator('input[value=none]').isChecked()], ['Somewhere', true, true]); await page.locator('input[name=org_name]').fill('')
  assert.deepEqual(problems.splice(0).filter((x) => !/status of 422/.test(x)), [])
  if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/consent-${lang}.png`, fullPage: true })
  // A tap on the words is enough, and every control is large enough for a thumb.
  for (const el of await page.locator('main label:has(input[type=radio]), main label:has(input[type=checkbox]), button[name=decision]').all()) assert.ok((await el.boundingBox())!.height >= 40, await el.textContent())
  await page.getByText(t.join).first().click(); await box.check(); await allow.click(); await page.waitForURL(`${CALLBACK}**`); assert.ok(code)
  const token = await s.token({ grant_type: 'authorization_code', client_id: id, code: code!, redirect_uri: CALLBACK, code_verifier: verifier, resource: s.config.mcpResource })
  const me = async () => (await s.http(token.body['access_token'] as string, 'whoami')), now = (await me()).body['data'].connection; assert.deepEqual([now.fixed_org.org_id, now.automatic_lookup.agreed], ['studio', true])

  await page.goto(`${s.origin}/signed-in`); await pass(); await page.locator('a[href="/connections"]').click(); await pass()
  assert.ok((await page.locator('main').textContent()).includes(t.on))
  await page.getByRole('button', { name: t.off }).click(); await page.getByRole('button', { name: t.back }).waitFor(); assert.equal((await me()).body['data'].connection.automatic_lookup.agreed, false)
  await page.getByRole('button', { name: t.back }).click(); await page.getByRole('button', { name: t.off }).waitFor(); assert.equal((await me()).body['data'].connection.automatic_lookup.agreed, true)
  if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/connections-${lang}.png`, fullPage: true })
  // Ending it for good takes a second tap, on words that say what it means.
  assert.equal(await page.getByRole('button', { name: t.really }).isVisible(), false); await page.locator('summary', { hasText: t.end }).click(); await pass(); assert.equal((await me()).status, 200)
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
