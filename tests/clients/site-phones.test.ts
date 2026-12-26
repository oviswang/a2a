/* The website on phones that are set up in another way: with large text, or with a browser from before 2022. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { LANGS, NO_BROWSER, buildSite, loadPlaywright, serveSite, tempDir, visitor } from './site.kit.ts'

const options = { skip: NO_BROWSER, timeout: 240_000 }
let browser: any, site: Awaited<ReturnType<typeof serveSite>>
const visit = visitor(() => browser)
before(async () => {
  if (NO_BROWSER) return
  const playwright = loadPlaywright(), out = join(tempDir(), 'out')
  assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: 'https://api.a2a.fun/mcp' }).code, 0)
  site = await serveSite(out); browser = await playwright.chromium.launch()
})
after(async () => { await browser?.close(); site?.close() })

/** Words that leave the screen. The film overhangs it on purpose and is cut off. */
const OUTSIDE = `(() => { const wide = innerWidth, out = document.documentElement.scrollWidth > wide ? ['page ' + document.documentElement.scrollWidth] : []
  for (const e of document.querySelectorAll('body *')) {
    if (e.closest('.piece, svg') || !e.checkVisibility() || getComputedStyle(e).visibility === 'hidden' || ![...e.childNodes].some(n => n.nodeType === 3 && n.data.trim())) continue
    const range = document.createRange(); range.selectNodeContents(e); const box = range.getBoundingClientRect()
    if (box.right > wide + 1 || box.left < -1) out.push(e.outerHTML.slice(0, 90))
  }
  return out })()`

test('with text at 200 percent nothing leaves the screen of a phone, in any language', options, async () => {
  const queue = ['zh-CN', ...LANGS]
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let lang; (lang = queue.shift());) for (const at of ['', 'agents/', 'join/']) {
      const { page, close } = await visit(site.url, { viewport: { width: 360, height: 800 }, locale: lang, reducedMotion: 'reduce' }, `/${lang === 'zh-CN' ? '' : `${lang}/`}${at}`)
      await page.evaluate("document.documentElement.style.fontSize = '32px'")
      for (const width of [360, 320]) { await page.setViewportSize({ width, height: 800 }); assert.deepEqual(await page.evaluate(OUTSIDE), [], `${lang} /${at} at ${width}`) }
      if (at === 'join/') { await page.locator('#ways button').first().click(); assert.deepEqual(await page.evaluate(OUTSIDE), [], `${lang} steps`) }
      if (!at) for (const id of ['after-dialog', 'invite-dialog', 'privacy-dialog']) {
        await page.evaluate(`document.getElementById('${id}').showModal()`); assert.deepEqual(await page.evaluate(OUTSIDE), [], `${lang} ${id}`); await page.keyboard.press('Escape')
      }
      await close()
    }
  }))
})

test('the way to the instructions is large enough for a finger, and moves nothing', options, async () => {
  for (const at of ['/', '/de/']) {
    const { page, close } = await visit(site.url, { viewport: { width: 360, height: 800 }, locale: 'zh-CN' }, at === '/' ? '/?lang=zh-CN' : at), button = page.locator('.assist > button:visible')
    const box = await button.boundingBox(); assert.ok(box.height >= 44, `${at} ${box.height}`)
    // It takes no tap away from what stands above it.
    const above = await page.locator('.terminal:visible').boundingBox(); assert.ok(above.y + above.height <= box.y + 1, at)
    await close()
  }
})

test('the edge of the search field can be seen, on both pages', options, async () => {
  for (const at of ['/en/', '/en/agents/']) {
    const { page, close } = await visit(site.url, { locale: 'en' }, at)
    const [edge, inside, around] = await page.evaluate(`(e => [getComputedStyle(e).borderTopColor, getComputedStyle(e).backgroundColor, getComputedStyle(document.getElementById('agents')).backgroundColor])(document.getElementById('find'))`)
    const light = (color: string): number => { const [r, g, b] = color.match(/\d+/g)!.slice(0, 3).map(Number).map(v => v / 255).map(v => (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)); return .2126 * r! + .7152 * g! + .0722 * b! }
    for (const other of [inside, around]) assert.ok((light(edge) + .05) / (light(other) + .05) >= 3, `${at}: ${edge} on ${other}`)
    await close()
  }
})

test('a browser that knows no dialogs opens and closes them all the same', options, async () => {
  for (const at of ['/en/', '/ar/']) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 700 }, locale: at.slice(1, 3), reducedMotion: 'reduce' }), page = await ctx.newPage(), problems: string[] = []
    page.on('pageerror', (e: Error) => problems.push(e.message)); page.on('console', (m: any) => { if (m.type() === 'error') problems.push(m.text()) })
    await page.addInitScript("for (const name of ['showModal', 'show', 'close']) delete HTMLDialogElement.prototype[name]")
    // Nor does it send a form to a dialog: there `method` falls back to `get`, which would load the page again.
    await page.addInitScript("addEventListener('DOMContentLoaded', () => { for (const f of document.querySelectorAll('dialog form')) f.removeAttribute('method') })")
    // Such a browser shows an element that it does not know, so the page itself has to hide it.
    await page.route('**/styles.css', async (route: any) => { const answer = await route.fetch(); await route.fulfill({ response: answer, body: `dialog { display: inline; position: static }\n${await answer.text()}` }) })
    await page.goto(site.url + at); const open = page.locator('dialog:visible'); assert.equal(await open.count(), 0)
    await page.evaluate('window.stays = true')
    const enter = async () => { await page.locator('#invite').click(); assert.equal(await open.getAttribute('id'), 'invite-dialog'); assert.ok(await page.evaluate("document.activeElement.closest('dialog')?.id === 'invite-dialog'")) }
    const left = async (how: string) => { assert.equal(await open.count(), 0, how); assert.equal(await page.evaluate('document.activeElement.id'), 'invite', how) }
    await enter(); const box = await open.boundingBox(); assert.ok(box.x > 0 && box.x + box.width < 390 && box.y >= 0 && box.y + box.height <= 700, JSON.stringify(box))
    assert.deepEqual([await open.getAttribute('role'), await open.getAttribute('aria-modal')], ['dialog', 'true'])
    await open.locator('form button').click(); await left('button')
    await enter(); await page.keyboard.press('Escape'); await left('Escape')
    await enter(); await page.mouse.click(4, 4); await left('beside it')
    // Copying from a dialog closes it, and without the clipboard another one shows the text.
    await page.evaluate("Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('no')) } })")
    await page.locator('.assist > button:visible').click(); await open.locator('[data-copy^=try]').click(); await page.locator('#copy-dialog').waitFor()
    assert.equal(await open.count(), 1); assert.ok((await page.locator('#copy-text').textContent()).length > 10)
    assert.equal(await page.evaluate('window.stays'), true, 'the page was not loaded again'); assert.deepEqual(problems, [])
    if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/own-dialog-${at.slice(1, 3)}.png` })
    await ctx.close()
  }
})
