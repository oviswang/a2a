/** The confirm page of every operation in each language of the service, on a phone of 360 px. How to run it: see service-languages.test.ts. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Browser, startTestService, type Page } from '#service/testing.ts'
import type { Tag } from '#service/texts.ts'
import { world } from '../harness.ts'
import { previews } from '../integration/every-page.kit.ts'
import { screen, SHOWN } from './service-languages.kit.ts'
import { NO_BROWSER } from './site.kit.ts'

test('the confirm page of every operation in every language', { skip: NO_BROWSER, timeout: 600_000 }, async () => {
  // Its people write in Chinese and in English, so the words of those two languages are looked at in service-language.test.ts.
  const w = await world(), s = await startTestService(w), wrong = new Set<string>(), on = new Map(await Promise.all(SHOWN.map(async (tag) => [tag, await screen(tag, wrong)] as const))), people = new Map<string, Browser>()
  try {
    await previews(w, async (who, op, input) => {
      const asked = await who.call(op, input), user = who.user.slice(5); let b = people.get(user); if (!b) { people.set(user, b = new Browser(s.origin)); await b.signedIn(await b.open('/signed-in'), user) }
      const pages: [Tag, Page][] = []; for (const tag of SHOWN) pages.push([tag, await b.open(`/language/${tag}?next=/confirm/${asked.intent_id}`)])
      await Promise.all(pages.map(([tag, p]) => on.get(tag)!.show(p, op))); return asked
    })
    assert.deepEqual([...wrong].filter((x) => !/^(?:zh|en) \w+: “/.test(x)), [])
  } finally { for (const o of on.values()) await o.close(); await s.close() }
})
