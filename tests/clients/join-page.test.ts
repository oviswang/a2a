/** The way from an invitation to work, in a real browser at phone width, in both languages, with every tap counted. All names are made up. */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { startTestService } from '#service/testing.ts'
import { world } from '../harness.ts'
import { loadPlaywright, NO_BROWSER } from './site.kit.ts'

const w = await world(), s = await startTestService(w)
let code: string | null = null
const client = createServer((req, res) => { code = new URL(req.url!, 'http://x').searchParams.get('code') ?? code; res.end('back in the client') }).listen(0, '127.0.0.1'); await once(client, 'listening')
const CALLBACK = `http://127.0.0.1:${(client.address() as AddressInfo).port}/callback`
let browser: any
before(async () => { if (!NO_BROWSER) browser = await loadPlaywright().chromium.launch() })
after(async () => { await browser?.close(); client.close(); await s.close() })

/* Sideways overflow, text cut off inside a control, a button too low for a thumb, or a word of a button on a line of its own. */
const OVERFLOW = `(() => { const wide = document.documentElement.clientWidth, out = document.documentElement.scrollWidth > wide ? ['page'] : []
  for (const e of document.querySelectorAll('h1,h2,p,a,button,label,input,dt,dd,small,strong')) { const b = e.getBoundingClientRect(); if (b.width && (b.left < -.5 || b.right > wide + .5)) out.push(e.outerHTML.slice(0, 80)); if (e.matches('main .actions button,a.button') && b.height && (b.height < 44 || b.height > 60)) out.push(b.height + ' high ' + e.outerHTML.slice(0, 80)) }
  return out })()`
const SAID = {
  zh: { locale: 'zh-CN', org: '晨光工作室', other: '晚风工作室', signIn: '登录', joined: '还差一步：让你平时用的智能体连接一次', connected: '看看组织里有没有适合这项工作的方法', over: '重新邀请', another: '换一个账号', allow: '同意连接', ends: '原来到「晨光工作室」的连接会断开', move: '请在 Codex 新开一个对话', twin: '有一个同名的较新连接', example: '虚构示例，不是这个组织的方法', no: '不加入…', sure: '确定不加入' },
  en: { locale: 'en-SG', org: 'Morning Studio', other: 'Evening Studio', signIn: 'Sign in', joined: 'One step is left: connect the agent you already use', connected: 'See whether my organization has a method for this work', over: 'for a new one', another: 'Use another account', allow: 'Allow connection', ends: 'the earlier connection of this agent to "Morning Studio" ends', move: 'open a new conversation in Codex', twin: 'There is a newer connection with the same name', example: 'Made-up example, not a method of this organization', no: 'I do not want to join…', sure: 'Yes, I am not joining' },
} as const

for (const lang of ['zh', 'en'] as const) for (const width of [360, 390]) test(`${width} px, ${lang}: from the invitation to work takes one tap more than today at most, and every page fits`, { skip: NO_BROWSER }, async () => {
  const t = SAID[lang], user = `v${width}${lang}`, me = `user_${user}`, mei = await w.session('mei', 'claude_code', 'studio'), problems: string[] = []
  await w.sql(`UPDATE orgs SET auto_suggest=true, name=CASE id WHEN 'studio' THEN $1 ELSE $2 END`, [t.org, t.other]); await w.person(user)
  const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 2, locale: t.locale, isMobile: true, hasTouch: true }), page = await ctx.newPage(); page.on('console', (m: any) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()) })
  const look = async (name: string) => { assert.deepEqual(await page.evaluate(OVERFLOW), [], name); if (process.env['SHOTS'] && width === 390) await page.screenshot({ path: `${process.env['SHOTS']}/w4-${name}-${lang}.png`, fullPage: true }) }
  const says = async (text: string) => assert.ok((await page.locator('main').textContent()).includes(text), `${text}: ${await page.locator('main').textContent()}`)
  let taps = 0; const tap = async (what: any) => { taps++; await what.click() }, as = async (who: string) => { const b = page.locator('button[name=person]').first(); await b.evaluate((e: any, u: string) => { e.value = u }, who); await b.click() }      // signing in is the same on both ways
  const invite = async (to = user): Promise<string> => (await mei.confirmed('invite_member', { email: `${to}@demo.invalid` })).invitation_id, at = (id: string) => `${s.origin}/do/join/${id}`
  /** What a client does: it opens the browser, waits for it to come back and fetches its tokens. */
  let from = '', verifier = ''
  const authorize = async (id: string) => { code = null; from = id; verifier = randomBytes(32).toString('base64url'); await page.goto(`${s.origin}/oauth/authorize?${new URLSearchParams({ client_id: id, redirect_uri: CALLBACK, response_type: 'code', scope: 'a2a', resource: s.config.mcpResource, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') })}`) }
  const allow = async () => { await tap(page.getByRole('button', { name: t.allow })); await page.waitForURL(`${CALLBACK}**`); assert.ok(code)
    assert.equal((await s.token({ grant_type: 'authorization_code', client_id: from, code, redirect_uri: CALLBACK, code_verifier: verifier, resource: s.config.mcpResource })).status, 200) }

  // The way of today: the page on the website, an agent, then the invitation and the approval. It still works for whoever starts in the agent.
  const old = `o${width}${lang}`, before = await browser.newContext({ locale: t.locale }), p = await before.newPage(); await w.person(old); const waiting = await invite(old); code = null
  await p.goto(`${s.origin}/oauth/authorize?${new URLSearchParams({ client_id: await s.register('Codex', CALLBACK), redirect_uri: CALLBACK, response_type: 'code', scope: 'a2a', resource: s.config.mcpResource, code_challenge_method: 'S256', code_challenge: 'a'.repeat(43) })}`)
  await p.locator('button[name=person]').first().evaluate((e: any, u: string) => { e.value = u }, old); await p.locator('button[name=person]').first().click(); assert.equal(await p.locator('input[name=choice]:checked').count(), 0)
  await p.locator(`input[value="invite:${waiting}"]`).check(); await p.getByRole('button', { name: t.allow }).click(); await p.waitForURL(`${CALLBACK}**`); await before.close()
  const today = 2 + 2      // the link and the agent; the invitation and the approval

  // The new way.
  const id = await invite(), codex = await s.register('Codex', CALLBACK); taps++; await page.goto(at(id)); await look('signed-out'); await tap(page.locator('a.button', { hasText: t.signIn })); await as(user)
  await page.locator('button[value=join]').waitFor(); await look('invitation'); await tap(page.locator('button[value=join]')); await page.getByText(t.joined).waitFor(); await look('joined')
  const agent = page.locator('a.button[href$="#way-codex-cli"]'); assert.ok(await agent.isVisible()); taps++      // leaves for the website, which is not opened from a test; see site/common.js
  await authorize(codex); assert.deepEqual([await page.locator('input[name=choice]:checked').getAttribute('value'), await page.locator('input[name=auto_lookup]').isChecked()], ['org:studio', false]); await look('consent-one-organization'); await allow()
  assert.equal(today, 4); assert.equal(taps, today + 1, 'one tap more than today, and no more')
  await page.goto(at(id)); await says(t.connected); assert.equal(await page.locator('a.button').count(), 0); await look('connected')

  // The same client again, with an agreement from before, and to another organization.
  await w.sql('UPDATE memberships SET joined_at=$1 WHERE user_id=$2', [w.clock, me]); await authorize(codex); await says(t.ends); assert.equal(await page.getByText(t.move).isVisible(), false, 'nothing changes for the open conversation')
  await page.locator('input[name=auto_lookup]').check(); await allow(); await w.join(user, 'guild'); await authorize(codex); assert.equal(await page.locator('input[name=choice]:checked').count(), 0); await page.locator('input[value="org:studio"]').check(); assert.equal(await page.locator('input[name="keep_lookup:studio"]').isChecked(), true); await look('consent-again')
  await page.locator('input[value="org:guild"]').check(); assert.equal(await page.getByText(t.move).isVisible(), true); await look('consent-other-organization'); await allow()
  await page.goto(at(id)); await says(t.other); await look('connected-elsewhere')
  w.advance(1); await authorize(await s.register('Codex', CALLBACK)); await page.locator('input[value="org:studio"]').check(); await allow(); await page.goto(`${s.origin}/connections`); assert.equal(await page.getByText(t.twin).count(), 1); await look('connections-same-name')
  w.clock = new Date('2026-12-24T08:00:00Z')

  // No way in, and what to do then.
  const gone = `g${width}${lang}`; await w.person(gone); const late = await invite(gone); await page.goto(at(late)); await page.getByRole('button', { name: t.another }).waitFor(); await look('not-yours');
  await tap(page.getByRole('button', { name: t.another })); await page.locator('a[href^="/login?another=1"]').click(); await as(gone); await page.locator('button[value=join]').waitFor()
  assert.equal(await page.locator('button[value=decline]').isVisible(), false); await page.locator('summary', { hasText: t.no }).click(); await look('invitation-refusing'); await page.getByRole('button', { name: t.sure }).click(); await page.locator('button[value=join]').waitFor({ state: 'detached' }); await look('declined')
  const old2 = await invite(gone); await page.goto(`${s.origin}/do`); await page.locator(`a[href="/do/join/${old2}"]`).waitFor(); await look('do-invitation'); await w.sql('UPDATE invitations SET expires_at=$2 WHERE invitation_id=$1', [old2, w.clock]); await page.goto(at(old2)); await says(t.over); await look('expired')

  // Somebody who founded one and has nothing in it yet.
  const c = await w.connect(gone), made = await c.confirmed('create_org', { name: t.other }); await w.sql('UPDATE orgs SET name=$2 WHERE id=$1', [made.org_id, t.other]); await page.goto(`${s.origin}/do`); await says(t.example); await look('do-example')
  assert.deepEqual(problems.filter((x) => !/favicon|status of 404/.test(x)), []); await ctx.close()
})
