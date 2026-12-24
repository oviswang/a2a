/* Regenerates folded.webp and og.jpg from the paper drawing. Needed only after changing paper.js or hero.js.
 *   node scripts/build-site.ts preview /tmp/a2a-site && node site/media/render.mjs /tmp/a2a-site
 * Uses Playwright, which is not a dependency of this repository. */
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { extname, join } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright')
const site = process.argv[2], types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }
const browser = await chromium.launch()
async function open(path, options) {
  const page = await browser.newPage(options)
  await page.route('**/*', async route => {
    let { pathname } = new URL(route.request().url())
    if (pathname.endsWith('/')) pathname += 'index.html'
    const body = await readFile(join(site, pathname)).catch(() => null)
    await route.fulfill(body ? { body, contentType: types[extname(pathname)] } : { status: 404 })
  })
  await page.goto('http://site.test' + path)
  return page
}

const home = await open('/', { reducedMotion: 'reduce', deviceScaleFactor: 1 })
await home.addStyleTag({ content: '#film{width:1600px!important;height:900px!important}' })
await home.waitForFunction(() => document.getElementById('film').width === 1600)
const data = await home.evaluate(() => document.getElementById('film').toDataURL('image/webp', .92))
await writeFile(new URL('folded.webp', import.meta.url), Buffer.from(data.split(',')[1], 'base64'))

const card = await open('/unfold/?embed=1&t=0', { viewport: { width: 1200, height: 630 } })
await card.screenshot({ path: new URL('og.jpg', import.meta.url).pathname, type: 'jpeg', quality: 88 })
await browser.close()
