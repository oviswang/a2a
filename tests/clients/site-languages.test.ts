/* The checks of all languages. They are many pages, so they have a file and a server of their own. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { LANGS, NO_BROWSER, OVERFLOW, ROOT, buildSite, loadPlaywright, serveSite, tempDir, visitor } from './site.kit.ts'

const options = { skip: NO_BROWSER, timeout: 240_000 }
let browser: any, site: Awaited<ReturnType<typeof serveSite>>
const visit = visitor(() => browser)

before(async () => {
  if (NO_BROWSER) return
  const playwright = loadPlaywright(), out = join(tempDir(), 'out')
  assert.equal(buildSite('production', out, { A2A_PUBLIC_MCP_URL: 'https://api.a2a.fun/mcp' }).code, 0)
  site = await serveSite(out)
  browser = await playwright.chromium.launch()
})
after(async () => { await browser?.close(); site?.close() })

const HEADER = `(() => {
  const all = [...document.querySelectorAll('header > *')].map(e => [e.id || e.className, e.getBoundingClientRect()]).filter(([, b]) => b.width).sort((a, b) => a[1].left - b[1].left)
  return all.slice(1).filter(([, b], i) => b.left < all[i][1].right).map(([name]) => name).join() })()`
/** Whether the lines of a dialog's title keep clear of the button beside them. */
const TITLE = (id: string) => `(() => {
  const dialog = document.getElementById('${id}'), range = document.createRange(), x = dialog.querySelector('form button').getBoundingClientRect()
  range.selectNodeContents(dialog.querySelector('h3'))
  return [...range.getClientRects()].every(r => r.top >= x.bottom || r.bottom <= x.top || r.left - x.right >= 6 || x.left - r.right >= 6) })()`

/** Runs the same check for all translations, six at a time. */
async function everyLanguage(check: (lang: string, said: any) => Promise<void>) {
  const queue = LANGS.slice()
  await Promise.all(Array.from({ length: 6 }, async () => { for (let lang; (lang = queue.shift());) await check(lang, JSON.parse(readFileSync(join(ROOT, `site/locales/${lang}.json`), 'utf8'))) }))
}

test('every language fits at every width', options, async () => {
  await everyLanguage(async (lang, said) => {
    // Loaded once as a phone and once as a computer, then resized.
    for (const [first, ...more] of [[320, 360, 390], [1440, 1340, 1280, 1024, 768]] as const) {
      const { page, close } = await visit(site.url, { viewport: { width: first, height: 800 }, locale: lang }, `/${lang}/`)
      assert.equal(await page.locator('h1').textContent(), said.text.headline + said.text['headline-stop'])
      for (const width of [first, ...more]) {
        await page.setViewportSize({ width, height: 800 })
        assert.deepEqual(await page.evaluate(OVERFLOW), [], `${lang} at ${width}`)
        assert.equal(await page.evaluate(HEADER), '', `${lang} header at ${width}`)
        if (width <= 390 || width === 1280) {
          await page.locator('#lang summary').click()
          assert.deepEqual(await page.evaluate(OVERFLOW), [], `${lang} menu at ${width}`)
          await page.keyboard.press('Escape')
        }
      }
      await close()
    }
  })
})

test('on a phone every language keeps its tabs, directory and dialogs on the screen, and its controls speak it', options, async () => {
  await everyLanguage(async (lang, said) => {
    const { page, close } = await visit(site.url, { viewport: { width: 390, height: 800 }, locale: lang }, `/${lang}/`)
    // On a busy machine the film may be over before its button is read, so state and name are read together.
    const [film, named, names] = await page.evaluate("(p => [p.dataset.state, document.getElementById('replay').getAttribute('aria-label'), [p.dataset.play, p.dataset.pause, p.dataset.resume]])(document.getElementById('piece'))")
    assert.deepEqual(names, [said.text['film-play'], said.text['film-pause'], said.text['film-resume']])
    assert.equal(named, said.text[film === 'playing' ? 'film-pause' : 'film-play'], `${lang}: ${film}`)
    await page.emulateMedia({ reducedMotion: 'reduce' })                       // the film is not what is looked at here
    for (const tab of await page.locator('#list [role=tab], #stages [role=tab], #choices [role=tab]').all()) { await tab.click(); assert.deepEqual(await page.evaluate(OVERFLOW), [], `${lang} ${await tab.textContent()}`) }
    assert.equal(await page.locator('#next').textContent(), said.text.again)
    for (const group of await page.locator('#agents .group').all()) {
      await group.locator('li summary').first().click()
      assert.deepEqual(await page.evaluate(OVERFLOW), [], `${lang} directory`)
    }
    for (const id of ['help-codex-cli', 'help-claude', 'after-dialog', 'invite-dialog', 'privacy-dialog']) {
      await page.evaluate(`document.getElementById('${id}').showModal()`)
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 800 })
        assert.deepEqual(await page.evaluate(OVERFLOW), [], `${lang} ${id} at ${width}`)
        assert.equal(await page.evaluate(`(d => d.scrollWidth <= d.clientWidth)(document.getElementById('${id}'))`), true, `${lang} ${id} scrolls sideways at ${width}`)
        assert.equal(await page.evaluate(TITLE(id)), true, `${lang}: the title of ${id} touches its close button at ${width}`)
      }
      await page.keyboard.press('Escape')
    }
    // The points and links of the privacy dialog are the same in every language.
    assert.equal(await page.locator('#privacy-dialog li').count(), 4)
    assert.deepEqual(await page.locator('#privacy-dialog a').evaluateAll((all: any[]) => all.map(a => a.getAttribute('href'))), [`/privacy/#${lang}`, `https://api.a2a.fun/language/${lang}?next=/connections`])
    await close()
  })
})

test('the join page fits a phone in every language, keeps to it, and asks for nothing', options, async () => {
  for (const lang of ['zh-CN', ...LANGS]) {
    const at = lang === 'zh-CN' ? '/join/' : `/${lang}/join/`, { page, close } = await visit(site.url, { viewport: { width: 320, height: 800 }, locale: lang }, at)
    assert.deepEqual(await page.evaluate(OVERFLOW), [], `${lang} at 320`)
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 800 })
      for (const button of await page.locator('#ways button').all()) {
        await button.click(); await page.evaluate("for (const d of document.querySelectorAll('.way details')) d.open = true")
        assert.equal(await page.locator('.way:visible').count(), 1); assert.deepEqual(await page.evaluate(OVERFLOW), [], `${lang} ${await button.textContent()} at ${width}`)
        assert.ok((await button.boundingBox()).height >= 44, `${lang} ${width}`)
      }
    }
    assert.equal(await page.locator('html').getAttribute('dir'), ['ar', 'ur'].includes(lang) ? 'rtl' : 'ltr')
    assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'), `https://a2a.fun${at}`)
    assert.equal(await page.locator('input, textarea, form:not([method=dialog])').count(), 0)
    assert.doesNotMatch(await page.locator('body').innerText(), /[\w.]+@[\w.]+\.\w+/)
    if (lang === 'ar') {
      await page.locator('#lang summary').click()
      await page.locator('#lang a[lang=en]').click()
      await page.waitForURL('**/en/join/')
    }
    await close()
  }
})
