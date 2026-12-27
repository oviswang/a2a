/** Signing in, connecting, joining and confirming, read in languages that only a catalogue has: every word of ours comes from it, and what somebody wrote is set apart. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { startTestService, type Page } from '#service/testing.ts'
import { catalogues, type Entry, type Tag } from '#service/texts.ts'
import { texts } from '../../scripts/texts.ts'
import { world } from '../harness.ts'
import { MADE_UP } from '../made-up.ts'
import { share } from './assets-fixtures.ts'
import { aside, main, peopled, readerOf, signingIn, ticked, ticks } from './every-page.kit.ts'

const w = await world(), s = await startTestService(w); after(() => s.close())
w.env.orgLearning = 'on'          // the pages of a question are looked at as well, whatever the run is held with
await w.sql(`UPDATE orgs SET name=CASE id WHEN 'studio' THEN 'Demo studio' ELSE 'Demo guild' END`)
const { needs } = texts()
/** As if a catalogue had these texts, for as long as something runs. */
async function having<T>(tag: Tag, get: (key: string) => Entry | undefined, run: () => Promise<T>): Promise<T> {
  const before = catalogues.get(tag)!; catalogues.set(tag, { get })
  try { return await run() } finally { catalogues.set(tag, before) }
}
const reader = (tag: Tag, user?: string) => readerOf(s, tag)(user)

test('no page of these holds a word of ours that no catalogue was asked for, or a direction mark made visible', async () => {
  // Arabic, because a text that begins with a Latin name has to begin with a mark that nobody may see.
  await having('ar', (key) => `\u200f⟦${key}⟧`, async () => {
    const wrong: string[] = [], look = (p: Page, name: string): Page => {
      assert.match(p.text, /<html lang="ar" dir="rtl">/, name); if (/‹U\+/.test(p.text)) wrong.push(`${name}: a mark can be seen: ${/.{60}‹U\+.{60}/.exec(p.text)?.[0]}`)
      let depth = 0, out = ''
      for (const c of main(p).replace(/<(pre|code|bdi)\b[^>]*>[^]*?<\/\1>/g, '').replace(/<[^>]*>/g, '\n').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))) if (c === '⟦') depth++; else if (c === '⟧') { depth--; out += '\n' } else if (!depth) out += c
      for (const line of out.split('\n').map((x) => x.replace(/^[\s·\u200f]+|[\s·]+$/g, ''))) if (/\p{Script=Han}|[、，。；：（）]/u.test(line) || needs.has(line) && /\p{L}{2}/u.test(line)) wrong.push(`${name}: ${line}`)
      return p
    }
    await peopled(w, MADE_UP.en, ['ana']); await signingIn(w, s, 'ar', MADE_UP.en, look); await aside(w, s, 'ar', look)
    assert.deepEqual([...new Set(wrong)], [])
  })
})

test('a language orders a sentence and counts in its own way', async () => {
  const forms: Record<string, Entry> = { '{1} wait for your yes': { one: 'ONE:{1}', few: 'FEW:{1}', many: 'MANY:{1}', other: 'OTHER:{1}' }, '{1} done': { one: 'готово {1}', few: 'сделано {1}', many: 'сделано {1}', other: 'сделано {1}' }, 'Join "{1}"?': 'Вступить в «{1}»?', 'Goes to: {1}': '→ {1}', 'You have joined "{1}".': 'Вы вступили в «{1}».' }
  await having('ru', (key) => forms[key], async () => {
    await w.sql(`UPDATE orgs SET name='Demo studio' WHERE id='studio'`)
    await w.person('ira'); const id = (await (await w.session('mei', 'codex', 'studio')).confirmed('invite_member', { email: 'ira@demo.invalid' })).invitation_id, b = await reader('ru', 'ira'), door = await b.open(`/do/join/${id}`)
    assert.match(door.text, /<title>Вступить в «Demo studio»\? · A2A\.FUN<\/title>/); assert.match(door.text, /<h1>Вступить в «<bdi>Demo studio<\/bdi>»\?<\/h1>/); assert.match((await b.submit(door, { answer: 'join' })).text, /Вы вступили в «<bdi>Demo studio<\/bdi>»\. /)
    const own = await w.connect('ira', 'other', { singleOrg: 'studio' }); for (const [n, form] of [[1, 'ONE'], [2, 'FEW'], [5, 'MANY']] as const) {
      while (((await b.open('/confirm')).text.match(/name="yes"/g)?.length ?? 0) < n) await own.call('prepare_share', share('knowledge', { title: `Piece ${Math.random()}` }))
      assert.match((await b.open('/do')).text, new RegExp(`<strong>${form}:${n}</strong>`))
    }
    const list = await b.open('/confirm'); assert.match(list.text, /→ <strong><bdi>Demo studio<\/bdi><\/strong>/); assert.match((await ticked(b, list, 'yes', ticks(list).slice(0, 1))).text, /<strong>готово 1\.<\/strong>/)
  })
})
