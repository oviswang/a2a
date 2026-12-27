/**
 * Every page of the service in each of its languages, on a phone of 360 px, with what people of that language would write. Together with service-confirm-languages.test.ts this
 * takes a minute or two, so both have a file of their own beside site-languages.test.ts:
 *   node --test tests/clients/service-languages.test.ts tests/clients/service-confirm-languages.test.ts
 * SHOTS and ONLY: see service-languages.kit.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { startTestService, type Page } from '#service/testing.ts'
import { world } from '../harness.ts'
import { MADE_UP } from '../made-up.ts'
import { aside, peopled, signingIn, underDo } from '../integration/every-page.kit.ts'
import { screen, SHOWN } from './service-languages.kit.ts'
import { NO_BROWSER } from './site.kit.ts'

test('every page of the service in every language: it fits a small phone, and all of our words are in the language of the page', { skip: NO_BROWSER, timeout: 600_000, concurrency: 4 }, async (t) => {
  await Promise.all(SHOWN.map((tag) => t.test(tag, { timeout: 600_000 }, async () => {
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
