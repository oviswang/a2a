/** Pages of the service with text twice as large on a small phone, and from right to left: nothing scrolls sideways, and what somebody wrote runs its own way. */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { askYourself, beforeYes, CSS, describe, html, page as draw, pick, sentence } from '#service/html.ts'
import { otherLanguage } from '#service/language.ts'
import { startTestService } from '#service/testing.ts'
import { catalogues, e, offered, TAGS, z, type Entry } from '#service/texts.ts'
import { world } from '../harness.ts'
import { loadPlaywright, NO_BROWSER } from './site.kit.ts'

let browser: any
before(async () => { if (!NO_BROWSER) browser = await loadPlaywright().chromium.launch() })
after(async () => { await browser?.close() })

/** Only the text grows, as the setting of a phone does it. */
const LARGER = `(() => { const all = [...document.querySelectorAll('body, body *')].map((e) => [e, parseFloat(getComputedStyle(e).fontSize)]); for (const [e, n] of all) e.style.fontSize = n * 2 + 'px' })()`
const WIDE = `(() => { const wide = document.documentElement.clientWidth, out = document.documentElement.scrollWidth > wide ? ['page ' + document.documentElement.scrollWidth] : []
  for (const e of document.querySelectorAll('header *,h1,h2,p,a,button,label,input,select,textarea,summary,dt,dd,legend,footer *')) { const b = e.getBoundingClientRect(); if (e.checkVisibility({ contentVisibilityAuto: true }) && b.width && b.height && (b.left < -.5 || b.right > wide + .5)) out.push(Math.round(b.left) + '-' + Math.round(b.right) + ' ' + e.outerHTML.replace(/ style="[^"]*"/g, '').slice(0, 90)) }
  return out })()`

test('text at twice its size stays inside a phone, with every language in the menu', { skip: NO_BROWSER }, async () => {
  const w = await world(), s = await startTestService(w), was = [...offered]
  try {
    const lin = await w.session('mei', 'codex', 'studio'), asked = await lin.call('invite_member', { email: 'pat@demo.invalid', permissions: ['maintainer'] }), wrong: string[] = []
    for (const t of TAGS) offered.add(t)
    for (const lang of ['zh', 'en']) {
      const ctx = await browser.newContext({ viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true }), page = await ctx.newPage()
      await page.goto(`${s.origin}/language/${lang}?next=/login`)
      await page.locator('button[name=person]').first().evaluate((b: any) => { b.value = 'mei' }); await page.locator('button[name=person]').first().click()
      for (const path of ['/', '/signed-in', '/connections', '/do', '/do/invite/studio', '/do/people/studio', '/do/licenses/studio', '/do/exports/studio', '/do/recommend', `/confirm/${asked.intent_id}`, '/nothing']) for (const larger of [false, true]) {
        await page.goto(s.origin + path); if (larger) await page.evaluate(LARGER)
        for (const open of [false, true]) { if (open) { if (!await page.locator('.languages summary').count()) continue; await page.locator('.languages summary').click() } wrong.push(...(await page.evaluate(WIDE) as string[]).map((x) => `${lang} ${path}${larger ? ' larger' : ''}${open ? ' menu' : ''}: ${x}`)) }
      }
      await ctx.close()
    }
    assert.deepEqual(wrong, [])
  } finally { for (const t of TAGS) if (!was.includes(t)) offered.delete(t); await s.close() }
})

test('an Arabic page runs from right to left, and an address, a code or a text of somebody else in it does not', { skip: NO_BROWSER }, async () => {
  const before = catalogues.get('ar')!, ctx = await browser.newContext({ viewport: { width: 320, height: 700 }, isMobile: true }), page = await ctx.newPage()
  // A made-up Arabic: every text is there, as long as the English and with the same holes.
  catalogues.set('ar', { get: (key: string): Entry => `\u200f${key.split(/(\{\d+\})/).map((x, i) => (i % 2 ? x : x.replace(/\p{L}/gu, 'م'))).join('')}` })
  try {
    const t = (zh: string, en: string) => pick('ar', zh, en), body = html`<p id="said">${sentence(e`${'May (Studio)'} invited you to join ${'小满影视 1!'}.`, 'ar')}</p><div class="facts">${describe({ 标题: 'Look at it twice!', email: 'a.very.long.address.of.somebody@demo.invalid', steps: 'First line.\nمرحبا بالعالم.' }, '', 'ar')}</div>
      <form><label class="option"><input type="radio" name="a" value="1">${t('成员', 'Member')}<small>${t('可以查找和使用方法，也可以提交自己的方法。', 'Finds and uses methods, and hands in their own')}</small></label><div class="row">${[1, 2, 3].map((n) => html`<label class="option"><input type="radio" name="b">${t('维护人', 'Maintainer')} ${n}</label>`)}</div>
      <label class="field">${t('邮箱', 'Email')}<input type="email" value="a@demo.invalid"></label><div class="actions"><button>${t('确认', 'Confirm')}</button><a class="button plain" href="#">${t('取消', 'Cancel')}</a></div></form><p><code id="code">sha256:0123/4567!</code></p><p>${askYourself('ar')}</p>${beforeYes('ar')}`
    await page.setContent(draw(pick('ar', z`${'x'}`, e`Join ${'Demo "studio"'}?`), body, 'ar', otherLanguage({ method: 'GET', path: '/do' }, 'ar', '/do', new Set(TAGS))).replace('<link rel="stylesheet" href="/assets/trusted.css">', `<style>${CSS}</style>`))
    const wrong: string[] = []
    for (const larger of [false, true]) { if (larger) await page.evaluate(LARGER); for (const open of [false, true]) { if (open !== await page.evaluate(`document.querySelector('.languages').open`)) await page.locator('.languages summary').click(); wrong.push(...(await page.evaluate(WIDE) as string[]).map((x) => `${larger} ${open}: ${x}`)) } }
    assert.deepEqual(wrong, [])
    const looks = await page.evaluate(`(() => { const box = (q) => document.querySelector(q).getBoundingClientRect(), style = (q) => getComputedStyle(document.querySelector(q)); return { dir: document.documentElement.dir, brand: box('.brand').left > box('.tag').left, tick: box('label.option input').left > box('label.option small').left, code: style('#code').direction, mail: style('input[type=email]').direction, bdi: [...document.querySelectorAll('#said bdi')].map((b) => b.textContent) } })()`)
    assert.deepEqual(looks, { dir: 'rtl', brand: true, tick: true, code: 'ltr', mail: 'ltr', bdi: ['May (Studio)', '小满影视 1!'] })
    if (process.env['SHOT']) await page.screenshot({ path: process.env['SHOT'], fullPage: true })
  } finally { catalogues.set('ar', before); await ctx.close() }
})
