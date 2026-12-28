/** Every page names one thing to settle, and shows one way to press on. The rule itself is in CONTRIBUTING.md. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { startTestService, type Page } from '#service/testing.ts'
import { EFFECTS } from '#domain/effects.ts'
import { world } from '../harness.ts'
import { MADE_UP } from '../made-up.ts'
import { aside, main, peopled, previews, readerOf, signingIn, underDo } from './every-page.kit.ts'

const w = await world(), s = await startTestService(w); after(() => s.close()); w.env.orgLearning = 'on'
/** What takes something away. It is the last answer to a question, so it may be the only button for it, but it is never the green one. */
const TAKES = /(?:name="decision" value="reject"|name="answer" value="decline"|name="step" value="(?:leave|erase|withdraw|release|feedback_off|close)")/
const FILLED = /<(?:button|a class="button")(?![^>]*(?:class="(?:[^"]* )?(?:plain|link)(?: [^"]*)?"| hidden))[^>]*>/g
/** What stands behind a fold or a choice is a step of its own: seen only by whoever opens it, and then with one filled button at most. */
function steps(html: string): string[] {
  const parts: string[] = []; let rest = html, n
  const out = (re: RegExp) => { do { n = rest; rest = rest.replace(re, (all) => { parts.push(all); return '' }) } while (rest !== n) }
  out(/<div class="way-\w+">[^]*?<\/form><\/div>/g); out(/<details(?: class="[^"]*")?(?: id="[^"]*")?>(?:(?!<details)[^])*?<\/details>/g)
  // Nothing is filled before there is a tick or a verdict. Where one is chosen already, the filled one is that which it leads to.
  if (!/name="yes"[^>]* checked/.test(rest)) rest = rest.replace(/(<form(?:(?!<\/form>)[^])*name="yes"(?:(?!<\/form>)[^])*)<div class="actions">[^]*?<\/div>/g, '$1')
  if (!/name="verdict"[^>]* checked/.test(rest)) rest = rest.replace(/(<form class="both"(?:(?!<\/form>)[^])*?)<div class="actions">[^]*?<\/div>/g, '$1')
  return [rest, ...parts]
}
function rule(p: Page, name: string): Page {
  const body = main(p)
  assert.equal([...p.text.matchAll(/<h1[\s>]/g)].length, 1, `${name}: one heading`); assert.match(body, /<h1>(?!请核对<|Please check<)[^]*?\S[^]*?<\/h1>/, `${name}: it says what this is about`)
  for (const part of steps(body)) assert.ok([...part.matchAll(FILLED)].length <= 1, `${name}: ${[...part.matchAll(new RegExp(FILLED.source + '[^<]*', 'g'))].map((m) => m[0]).join(' and ')}\n${part}`)
  for (const [a] of body.matchAll(FILLED)) assert.doesNotMatch(a, TAKES, `${name}: green, though it takes something away`)
  for (const [, x] of p.text.matchAll(/<a\b([^>]*)>/g)) assert.doesNotMatch(x!, /style=|class="(?!button|go"|lang|skip|brand)/, `${name}: a link of its own colour`)
  assert.doesNotMatch(p.text.replace(/<style[^]*?<\/style>/g, ''), / style="/, name); return p
}

for (const lang of ['zh', 'en'] as const) test(`${lang}: every page has one heading, no green link, and at most one filled button for each step`, { timeout: 300_000 }, async () => {
  const at = lang === 'zh' ? { w, s } : await (async () => { const w = await world(), s = await startTestService(w); after(() => s.close()); w.env.orgLearning = 'on'; return { w, s } })(), seen: string[] = [], look = (p: Page, name: string) => { seen.push(name); return rule(p, name) }
  await peopled(at.w, MADE_UP[lang]); await signingIn(at.w, at.s, lang, MADE_UP[lang], look); await aside(at.w, at.s, lang, look); await underDo(at.w, at.s, lang, MADE_UP[lang], look)
  assert.ok(seen.length > 90, String(seen.length))
})

test('the page of every operation that needs a yes keeps to it as well, and a yes that takes something away is not green', { timeout: 300_000 }, async () => {
  const w = await world(), s = await startTestService(w), as = readerOf(s, 'zh'), people = new Map<string, Awaited<ReturnType<typeof as>>>(); let taken = 0
  try {
    await previews(w, async (who, op, input) => {
      const asked = await who.call(op, input), user = who.user.slice(5), b = people.get(user) ?? await as(user); people.set(user, b)
      const p = rule(await b.open(`/confirm/${asked.intent_id}`), op), yes = /<button[^>]*value="approve"/.exec(main(p))?.[0] ?? assert.fail(op), removes = (EFFECTS.removes as readonly string[]).includes(op)
      assert.equal(/class="plain"/.test(yes), removes, op); if (removes) taken++; return asked
    })
    assert.ok(taken > 3, String(taken))
  } finally { await s.close() }
})
