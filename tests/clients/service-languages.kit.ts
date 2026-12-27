/**
 * Every page of the service in each of its languages, on a phone of 360 px. The languages are dealt out to four files, so that each of them is done in time beside others:
 *   node --test 'tests/clients/service-languages-*.test.ts' tests/clients/service-confirm-languages.test.ts
 * SHOTS=<folder> keeps pictures of the pages that people should look at, one folder for each page. ONLY=de,ar takes these languages alone.
 */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { STYLE } from '#service/html.ts'
import { startTestService, type Page } from '#service/testing.ts'
import { catalogues, htmlLang, isRightToLeft, offered, type Tag } from '#service/texts.ts'
import { texts } from '../../scripts/texts.ts'
import { world } from '../harness.ts'
import { aside, peopled, read, signingIn, underDo } from '../integration/every-page.kit.ts'
import { MADE_UP } from '../made-up.ts'
import { loadPlaywright, NO_BROWSER } from './site.kit.ts'

const SHOTS = process.env['SHOTS'], { needs } = texts()
export const SHOWN: Tag[] = [...offered].filter((t) => !process.env['ONLY'] || process.env['ONLY'].split(',').includes(t))
let browser: any, origin = '', css = '', last = 0
/** What the service has sent is sent once more to the browser, with its own headers: each page is then there for a look, whatever has happened since. */
const kept = new Map<string, Page>(), again = createServer((req, res) => {
  if (req.url === STYLE) return void res.writeHead(200, { 'content-type': 'text/css', 'cache-control': 'max-age=3600' }).end(css)
  const p = kept.get(req.url!); kept.delete(req.url!); if (!p) return void res.writeHead(204).end()
  res.writeHead(200, Object.fromEntries([...p.headers].filter(([k]) => /^(?:content-(?:type|security-policy)|x-|referrer-policy|cross-origin)/.test(k)))).end(p.text)
})
before(async () => { if (!NO_BROWSER) { browser = await loadPlaywright().chromium.launch(); await new Promise<void>((done) => again.listen(0, '127.0.0.1', done)); origin = `http://127.0.0.1:${(again.address() as AddressInfo).port}` } })
after(async () => { await browser?.close(); again.closeAllConnections(); again.close() })

/** The pages to look at, by the name that every-page.kit.ts gives them. */
const PICTURES: Record<string, string> = {
  'failed sign-in': 'sign-in-failed', 'consent, one organization': 'connect-one-organization', 'consent, a new organization': 'connect-new-organization', 'one of them': 'confirm-one', list: 'confirm-several', join: 'join', 'what waits': 'waiting-for-you',
  connections: 'my-connections', invite: 'invite', people: 'people', proposal: 'review-proposal', 'approved version': 'version', access: 'version-access', exports: 'export', licenses: 'licences', question: 'question', leave: 'leaving', 'proposal, refused': 'refusal', 'done here': 'last-page', 'to be told': 'tell-the-team', 'what was told': 'told-the-team',
}
/** What does not fit, what has no words, and what somebody who cannot see the page would miss. */
const PROBLEMS = `(() => { const wide = document.documentElement.clientWidth, out = document.documentElement.scrollWidth > wide ? ['page ' + document.documentElement.scrollWidth] : [], say = (what, e) => out.push(what + ' ' + e.outerHTML.slice(0, 160)), seen = (e) => e.checkVisibility() && e.getBoundingClientRect().width > 0
  const pen = document.createElement('canvas').getContext('2d'), room = (e, text, less) => { const c = getComputedStyle(e); pen.font = c.font; return pen.measureText(text).width - (e.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight) - less) }
  for (const e of document.querySelectorAll('header *,h1,h2,h3,p,a,button,label,input,select,textarea,summary,dt,dd,th,td,small,strong,li,legend,footer *')) { if (!seen(e)) continue
    const b = e.getBoundingClientRect(); if (b.left < -.5 || b.right > wide + .5) say('outside', e)
    if (e.matches('h1,h2,h3,p,button,.button,label,summary,legend,dt,dd,th,td,li') && e.scrollWidth > e.clientWidth + 1) say('cut off', e)
    if (e.matches('h1,h2,h3,legend,summary,button,a,th,dt,label,option') && !e.textContent.replace(/[\\u200c-\\u200f\\s]/g, '')) say('without words', e)
    if (e.matches('button,a.button,a.go,.links a,.lang,.languages a,summary,select,textarea,label.option,input:not([type=radio],[type=checkbox],[type=hidden])') && b.height < 43.5) say(b.height + ' high', e)
    // The name of a method or of a model may be of any length. It ends in dots here, and the list that opens has room for it.
    if (e.matches('select:not([name=ref],[name=env])') && e.selectedOptions[0] && room(e, e.selectedOptions[0].text, 18) > 1) say('its choice is cut off', e)
    if (e.matches('input[placeholder]') && room(e, e.placeholder, 0) > 1) say('its hint is cut off', e)
    if (e.matches('input:not([type=hidden]),select,textarea') && !e.labels?.length && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby')) say('a field without a name', e)
    for (const id of (e.getAttribute('aria-describedby') || '').split(' ')) if (id && !document.getElementById(id)) say('describes nothing', e) }
  for (const l of document.querySelectorAll('label.option')) if (seen(l)) { const rtl = getComputedStyle(l).direction === 'rtl', at = [...l.childNodes].filter((n) => n.nodeType === 3 && n.data.trim() || n.nodeName === 'SMALL').map((n) => { const r = document.createRange(); r.selectNodeContents(n); const x = [...r.getClientRects()].filter((x) => x.width > 3); return rtl ? Math.max(...x.map((y) => y.right)) : Math.min(...x.map((y) => y.left)) }).filter(Number.isFinite)
    if (!rtl && at.length && Math.max(...at) - Math.min(...at) > .6) say('out of line', l) }
  // Several things side by side begin at the right in a language that is written from there.
  if (document.dir === 'rtl') for (const e of document.querySelectorAll('bdi+bdi')) { const before = e.previousElementSibling, gap = before.nextSibling, [a] = before.getClientRects(), [b] = e.getClientRects()
    if (seen(e) && a && gap !== e && /^[^\\p{L}\\d]*$/u.test(gap.data) && Math.abs(a.top - b.top) < 2 && a.right < b.right) say('in the wrong order', e.parentElement) }
  const start = document.querySelector('[autofocus]'); if (start && document.activeElement !== start) say('does not start at', start)
  if (document.querySelectorAll('h1').length !== 1) out.push('one h1')
  if (document.title !== document.querySelector('h1')?.innerText.trim() + ' · A2A.FUN' && document.title !== document.querySelector('h1')?.textContent.trim() + ' · A2A.FUN') out.push('title ' + document.title)
  return out })()`

/** Names that nobody translates, what agents call themselves, and three technical terms that the Thai texts explain with the English one in brackets. */
const NAMES = /Demo studio|\((?:blind review|request body|request headers)\)|A2A\.FUN|A2A Companion|Claude Code|Muse Code|Codex|Cursor|MCP CLI Client|MCP|SKILL\.md|AI Agent|Agent|UTC\+8|ZIP|JSON|[\w.%+-]+@[\w.-]+|https?:\/\/\S+|\b[a-z]+(?:[_-][a-z0-9]+)+(?:@\d+)?\b|\b\w+@\d+\b/g
/** English words that none of the other languages has. */
const ENGLISH = /(?<![\p{L}\p{M}'’-])(?:the|this|your|you|with|which|from|and|what|when|who|are|has|been|cannot)(?![\p{L}\p{M}'’-])/iu
const own = new Map<Tag, Set<unknown>>()
/** "Verdict" is English for one thing and French for another. */
const ownWords = (tag: Tag): Set<unknown> => { let all = own.get(tag); if (!all) own.set(tag, all = new Set([...needs.keys()].map((k) => catalogues.get(tag)!.get(k)))); return all }
/** Our own words on a page that are not in its language: whatever stands outside of what people wrote. */
function foreign(html: string, tag: Tag): string[] {
  const ours = html.replace(/^[^]*?<body>/, '').replace(/<details class="languages">[^]*?<\/details>/, '').replace(/<(pre|code|bdi|textarea)\b[^>]*>[^]*?<\/\1>/g, '…').replace(/<(\w+)\b[^>]* lang="[^"]*"[^>]*>[^]*?<\/\1>/g, '…'), said = [...ours.matchAll(/ (?:placeholder|title|aria-label)="([^"]*)"/g)].map((m) => m[1]!)
  return [...ours.replace(/<\/?(?:strong|em|b|i|span)\b[^>]*>/g, '').replace(/<[^>]*>/g, '\n').split('\n'), ...said].map((s) => read(s).trim()).filter((s) => {
    if (s === 'English' || s === 'Chinese version (中文)') return false          // above the same invitation for somebody who reads that language
    const left = s.replace(NAMES, ' ').trim()
    if (/\{\d*\}|undefined|\[object|NaN|‹U\+20/.test(s)) return true
    if (tag !== 'zh' && tag !== 'ja' && /\p{Script=Han}/u.test(left) || tag !== 'zh' && /[，；：]/.test(left) && tag !== 'ja') return true
    if (tag === 'zh' || tag === 'en') return tag === 'zh' && /[A-Za-z]{2,} [A-Za-z]{2,}/.test(left)
    if (needs.has(s) && /\p{L}{2}/u.test(s) && !ownWords(tag).has(s)) return true
    return /^(?:ru|ar|ur|hi|bn|ja|ko|th)$/.test(tag) ? /[A-Za-z]{2,}[ ,]+[A-Za-z]{2,}/.test(left) : ENGLISH.test(left)
  })
}

/** Shows pages that the service has sent, with their own headers, and collects what is wrong with each. */
export async function screen(tag: Tag, wrong: Set<string>) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 1, locale: htmlLang(tag), isMobile: true, hasTouch: true }), tab = await ctx.newPage(); let name = ''
  tab.on('console', (m: any) => { if (['error', 'warning'].includes(m.type())) wrong.add(`${tag} ${name}: ${m.text()}`) }); tab.on('pageerror', (e: Error) => wrong.add(`${tag} ${name}: ${e.message}`))
  let n = 0
  return {
    async show(p: Page, called: string): Promise<void> {
      n++; name = called; const add = (what: string) => wrong.add(`${tag} ${called}: ${what}`), at = `/${++last}`; css ||= await (await fetch(new URL(STYLE, p.url))).text()
      if (!p.text.startsWith(`<!doctype html>\n<html lang="${htmlLang(tag)}"${isRightToLeft(tag) ? ' dir="rtl"' : ''}>`)) return add(`not in its language: ${p.status} ${p.text.slice(0, 120)}`) as never
      if (!p.headers.get('content-security-policy')) add('no policy'); for (const s of new Set(foreign(p.text, tag))) add(`“${s}”`)
      kept.set(at, p); await tab.goto(origin + at)
      // On a busy machine the browser moves to a field only after the page has loaded. Asked each time from outside: waitForFunction asks from within, which the policy of the page refuses.
      if (/ autofocus/.test(p.text)) for (let i = 0; i < 100 && await tab.evaluate('document.activeElement === document.body'); i++) await tab.waitForTimeout(50)
      for (const x of await tab.evaluate(PROBLEMS)) add(x)
      const picture = SHOTS && PICTURES[called]
      if (await tab.locator('main details, input[type=radio]').count()) {
        if (called === 'consent, a new organization') { await tab.locator('input[value=new]').check(); await tab.locator('input[name=org_name]').fill(MADE_UP[tag].third) }
        if (picture) await shot(picture)
        await tab.evaluate(`document.querySelectorAll('main details').forEach((d) => { d.open = true }); document.querySelectorAll('input[type=radio]').forEach((r) => { r.checked = true })`); for (const x of await tab.evaluate(PROBLEMS)) if (!x.startsWith('does not start')) add(`unfolded, ${x}`)
      } else if (picture) await shot(picture)
    },
    async close() { await ctx.close(); return n },
  }
  async function shot(picture: string) { mkdirSync(`${SHOTS}/${picture}`, { recursive: true }); await tab.evaluate('document.activeElement?.blur(); scrollTo(0, 0)'); await tab.screenshot({ path: `${SHOTS}/${picture}/${tag}.png`, fullPage: true }) }
}

/** Every page in a quarter of the languages, with what people of that language would write. */
export function everyPage(part: 0 | 1 | 2 | 3): void {
  const tags = SHOWN.filter((_, i) => i % 4 === part); if (!tags.length) return
  test(`every page of the service in ${tags.join(', ')}: it fits a small phone, and all of our words are in the language of the page`, { skip: NO_BROWSER, timeout: 600_000, concurrency: 3 }, async (t) => {
    await Promise.all(tags.map((tag) => t.test(tag, { timeout: 600_000 }, async () => {
      const wrong = new Set<string>(), made = MADE_UP[tag], seen: [Page, string][] = [], look = (p: Page, name: string): Page => { seen.push([p, name]); return p }
      // Two databases: somebody new comes to the one, and in the other the work goes on.
      const first = await world(); first.env.orgLearning = 'on'; const s = await startTestService(first)
      try { await peopled(first, made, ['ana']); await signingIn(first, s, tag, made, look); await aside(first, s, tag, look); await show() } finally { await s.close() }
      const second = await world(); second.env.orgLearning = 'on'; const s2 = await startTestService(second)
      try { await peopled(second, made); await underDo(second, s2, tag, made, look); await show() } finally { await s2.close() }
      async function show() { const on = await screen(tag, wrong); for (const [p, name] of seen.splice(0)) await on.show(p, name); assert.ok(await on.close() > 40) }
      assert.deepEqual([...wrong], [])
    })))
  })
}
