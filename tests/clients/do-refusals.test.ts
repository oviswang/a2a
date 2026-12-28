/** The pages under /do in a browser 360 px wide after something was refused, in Chinese, in English, in a language with long words and in one that runs from right to left. */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { startTestService } from '#service/testing.ts'
import { catalogues, type Tag } from '#service/texts.ts'
import { world } from '../harness.ts'
import { put, share, submit } from '../integration/assets-fixtures.ts'
import { loadPlaywright, NO_BROWSER } from './site.kit.ts'

let browser: any
before(async () => { if (!NO_BROWSER) browser = await loadPlaywright().chromium.launch() })
after(async () => { await browser?.close() })
const OUTSIDE = `(() => { const wide = document.documentElement.clientWidth, out = document.documentElement.scrollWidth > wide ? ['page'] : []
  for (const e of document.querySelectorAll('main *')) { const b = e.getBoundingClientRect(); if (b.width && !e.closest('pre') && (b.left < -.5 || b.right > wide + .5)) out.push(e.outerHTML.slice(0, 120)) }
  return out })()`
/** Where the page starts, whether that can be seen together with the reason, and what is read out with it. */
const START = `(() => { const e = document.activeElement, by = e.getAttribute('aria-describedby'), why = by && document.getElementById(by), b = e.getBoundingClientRect(), w = why && why.getBoundingClientRect()
  return { tag: e.tagName, name: e.getAttribute('name') ?? '', why: why ? why.textContent : '', seen: b.top >= 0 && b.top < innerHeight && (!w || w.top >= 0 && w.bottom <= b.top + 60) } })()`
/** Longer than English, as German or Tamil would be, with the values where they were. */
const long = (key: string) => key.replace(/\p{L}{4,}/gu, (x) => `${x}${x.slice(-3)}`), arabic = (key: string) => `\u200f${key.replace(/\p{L}+/gu, (x) => 'كتابتنا'.slice(0, Math.max(2, Math.min(7, x.length))))}`

for (const [tag, get] of [['zh'], ['en'], ['de', long], ['ar', arabic]] as [Tag, ((key: string) => string)?][]) test(`a refusal is read at its field, and nothing leaves the page: ${tag}`, { skip: NO_BROWSER }, async () => {
  const old = catalogues.get(tag); if (get) catalogues.set(tag, { get })
  const w = await world(); w.env.orgLearning = 'on'; await w.join('ana', 'studio', ['member', 'maintainer']); await w.join('kim', 'studio'); await put(w, 'shut@1', { scope: 'restricted', author: 'mei' })
  const s = await startTestService(w), ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  try {
    const page = await ctx.newPage(), as = async (user: string) => { await ctx.clearCookies(); await page.goto(`${s.origin}/language/${tag}?next=/login`); await page.goto(`${s.origin}/login`); await page.locator('button[name=person]').first().evaluate((b: any, u: string) => { b.value = u }, user); await page.locator('button[name=person]').first().click() }
    let n = 0; const look = async (name: string) => { assert.deepEqual(await page.evaluate(OUTSIDE), [], name); if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/r${String(++n).padStart(2, '0')}-${name}-${tag}.png`, fullPage: true }) }
    // The browser moves to the field when it first draws the page, which on a busy machine comes after the page has loaded.
    const starts = async (name: string, tagName: string, field = '') => { for (let i = 0; i < 100 && await page.evaluate('document.activeElement === document.body'); i++) await page.waitForTimeout(50); const at = await page.evaluate(START); await look(name); assert.deepEqual([at.tag, at.name, at.seen], [tagName, field, true], `${name}: ${JSON.stringify(at)}`); assert.ok(at.why, name) }
    const press = async (step: string, name = 'step') => { await Promise.all([page.waitForNavigation(), page.locator(`button[name=${name}][value=${step}]`).first().click()]) }
    // What the browser itself would stop is let through, as a browser without these checks does.
    const open = async (path: string) => { await page.goto(`${s.origin}${path}`); await page.evaluate(`document.querySelectorAll('form').forEach((f) => { f.noValidate = true }); document.querySelectorAll('details').forEach((d) => { d.open = true })`) }
    await as('mei'); await open('/do/invite/studio'); await page.locator('textarea[name=email]').fill('eve@demo'); await press('invite'); await starts('invite', 'TEXTAREA', 'email')
    await page.locator('textarea[name=email]').fill('eve@demo.invalid\ngus@demo.invalid'); await press('invite'); await look('invite-looked-over'); await press('confirm'); await look('invited')
    await open('/do/invite/studio'); await press('member'); await starts('permissions', 'FIELDSET')
    await open('/do/access/shut/studio'); await page.locator('select[name=member]').selectOption('user_zhou'); await press('grant'); await starts('access', 'FIELDSET')
    await open('/do/people/studio'); await press('remove'); await starts('people', 'FIELDSET'); await open('/do/licenses'); await look('licenses'); await open('/do/exports'); await look('exports')
    const { submission_id } = await submit(await w.session('lin', 'claude_code', 'studio'), share('skill', { title: 'Overlap check', audience: 'restricted', reader_ids: ['user_zhou', 'user_kim'] })); await as('ana'); await open('/do'); await look('list')
    await open(`/do/proposal/${submission_id}`); await look('proposal'); await page.locator('input[name=way][value=accept]').check(); await page.locator('.way-accept textarea[name=reason]').fill('password=hunter2hunter2'); await press('accept', 'decision'); await starts('proposal-refused', 'TEXTAREA', 'reason')
    await page.locator('.way-accept textarea[name=reason]').fill('Complete, so it can be checked.'); await press('accept', 'decision'); await page.evaluate(`document.querySelectorAll('form').forEach((f) => { f.noValidate = true })`); await page.evaluate(`document.querySelector('button[name=step][value=review]').hidden = false`); await press('review'); await look('check'); assert.ok(['INPUT', 'TEXTAREA', 'FIELDSET'].includes((await page.evaluate(START)).tag))
    const q = (await (await w.session('lin', 'claude_code', 'studio')).confirmed('leave_question', { task_kind: 'burn_in', text: 'Which rule covers burnt-in subtitles?' })).question_id; await open(`/do/question/${q}`); await look('question'); await page.locator('input[name=way][value=ask]').check(); await press('ask'); await starts('question-refused', 'TEXTAREA', 'text')
  } finally { await ctx.close(); await s.close(); if (get) catalogues.set(tag, old!) }
})
