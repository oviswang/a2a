/**
 * Runs page tests as if English were one of the languages with a catalogue: node --import ./tests/marked.ts --test <files>
 * Every text that a page looks up is put between two marks. What stands outside of them went around the catalogues, so a reader of another language would see it in
 * English. The tests themselves get the pages without the marks. MARKED_LOG names the file for what was found, one line for each page.
 */
import { appendFileSync } from 'node:fs'
import { catalogues, type Catalogue } from '#service/texts.ts'

const keys = new Set<string>()
catalogues.set('en', { get(key) { keys.add(key); return `⟦${key}⟧` } } satisfies Catalogue)
const clear = (s: string) => s.replace(/⟦|⟧|&#10214;|&#10215;|%E2%9F%A6|%E2%9F%A7/g, '')
/** The text outside of the marks, one piece for each element. */
function outside(page: string): string[] {
  let depth = 0, out = ''
  for (const c of page.replace(/^[^]*?<body>/, '').replace(/<(pre|code|bdi)\b[^>]*>[^]*?<\/\1>/g, '').replace(/<[^>]*>/g, '\n').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))) { if (c === '⟦') depth++; else if (c === '⟧') { depth--; out += '\u0000' } else if (!depth) out += c }
  return [...new Set(out.split('\n').map((s) => s.replaceAll('\u0000', '…').trim()).filter((s) => /\p{L}{2}/u.test(s)))]
}
const real = globalThis.fetch
globalThis.fetch = async (...args) => {
  const res = await real(...args); if (!res.headers.get('content-type')?.includes('text/html')) return res
  const page = await res.text(), log = process.env['MARKED_LOG']
  if (log && page.includes('<html lang="en"')) { appendFileSync(log, `${JSON.stringify({ path: new URL(String(args[0] instanceof Request ? args[0].url : args[0])).pathname, outside: outside(page), keys: [...keys] })}\n`); keys.clear() }
  const plain = new Response(clear(page), { status: res.status, headers: res.headers }); Object.defineProperty(plain, 'url', { value: res.url }); return plain
}
