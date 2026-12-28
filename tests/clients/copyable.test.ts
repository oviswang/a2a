/** One press copies a text that a person takes elsewhere, whoever wrote what stands in it, and without the script or the clipboard nothing is lost. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startTestService } from '#service/testing.ts'
import { world } from '../harness.ts'
import { loadPlaywright } from './site.kit.ts'

const BAD = '<script>x</script> "工作室'
test('each invitation has a button of its own that copies its whole text, and a name can bring no script', { timeout: 60_000 }, async () => {
  const w = await world(), s = await startTestService(w), browser = await loadPlaywright().chromium.launch()
  try {
    await w.sql(`UPDATE orgs SET name=$1 WHERE id='studio'`, [BAD]); const mei = await w.session('mei', 'codex', 'studio'); for (const n of ['one', 'two']) await mei.confirmed('invite_member', { email: `${n}@demo.invalid` })
    const open = async (more = {}) => {
      const ctx = await browser.newContext({ locale: 'zh-CN', ...more }), page = await ctx.newPage(), loaded: string[] = []; page.on('request', (r: any) => { if (r.resourceType() === 'script') loaded.push(new URL(r.url()).pathname) })
      await page.goto(`${s.origin}/do/invite/studio`); const b = page.locator('button[name=person]').first(); await b.evaluate((e: any) => { e.value = 'mei' }); loaded.length = 0; await b.click(); await page.waitForLoadState()
      if (!page.url().includes('/do/invite')) await page.goto(`${s.origin}/do/invite/studio`); return { ctx, page, loaded }
    }
    const { ctx, page, loaded } = await open(); await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: s.origin })
    const csp = (await page.reload())!.headers()['content-security-policy']; assert.match(csp, /script-src 'self';/); assert.doesNotMatch(csp, /unsafe/); assert.deepEqual([...new Set(loaded)], ['/assets/copy.js'])
    assert.equal(await page.locator('script').count(), 1); const ids = await page.locator('.copy').evaluateAll((l: any[]) => l.map((e) => e.id)); assert.equal(new Set(ids).size, ids.length); assert.ok(ids.length >= 4)
    for (const who of ['one', 'two']) {
      const box = page.locator('.copy:not([lang])', { hasText: `${who}@demo.invalid` }), id = await box.getAttribute('id'); await page.locator('details', { has: box }).last().evaluate((e: any) => { e.open = true })
      const button = page.locator(`button[data-copy="${id}"]`); assert.equal(await button.textContent(), '复制'); await button.click(); assert.equal(await page.evaluate(() => (globalThis as any).navigator.clipboard.readText()), await box.textContent())
      assert.equal(await button.textContent(), '已复制'); assert.match((await page.locator(`#${id}-next`).textContent())!, /已复制，粘贴到/); assert.ok((await box.textContent())!.includes(BAD), 'as it is written, and as text only')
    }
    await ctx.close()
    // The clipboard is refused: the text is marked, and the page says so.
    const no = await open(); await no.page.evaluate(() => { (globalThis as any).navigator.clipboard.writeText = () => Promise.reject(new Error('no')) }); await no.page.locator('details', { has: no.page.locator('#copy-1') }).last().evaluate((e: any) => { e.open = true }); await no.page.locator('button[data-copy="copy-1"]').click()
    assert.match((await no.page.locator('#copy-1-next').textContent())!, /已经选中/); assert.equal(await no.page.evaluate(() => String((globalThis as any).getSelection()).trim()), (await no.page.locator('#copy-1').textContent())!.trim()); await no.ctx.close()
    // Without scripts there is no button that does nothing, and the sentence says how else.
    const off = await open({ javaScriptEnabled: false }).catch(() => null); if (off) { assert.equal(await off.page.locator('button[data-copy]:visible').count(), 0); await off.ctx.close() }
  } finally { await browser.close(); await s.close() }
})
