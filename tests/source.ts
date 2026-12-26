import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Just enough of a TypeScript reader: words, marks and strings. `${…}` in a template becomes {} and is read on its own as well. */
export type Token = { kind: 'word' | 'mark' | 'text'; text: string }
export function tokens(src: string): Token[] {
  const out: Token[] = []; let i = 0
  const run = (inHole = false): void => {
    for (let depth = 0; i < src.length;) {
      const c = src[i]!, last = out.at(-1)
      if (inHole && c === '}' && !depth) return
      const word = /^[\p{L}\p{N}_$]+/u.exec(src.slice(i, i + 100))?.[0]
      if (src.startsWith('//', i)) { const end = src.indexOf('\n', i); i = end < 0 ? src.length : end }
      else if (src.startsWith('/*', i)) i = src.indexOf('*/', i) + 2
      else if (c === "'" || c === '"') { let s = ''; for (i++; src[i] !== c; i++) s += src[i] === '\\' ? src[++i] : src[i]; i++; out.push({ kind: 'text', text: s }) }
      else if (c === '`') {
        const t: Token = { kind: 'text', text: '' }; out.push(t)
        for (i++; src[i] !== '`'; i++) if (src.startsWith('${', i)) { i += 2; out.push({ kind: 'mark', text: '(' }); run(true); out.push({ kind: 'mark', text: ')' }); t.text += '{}' } else t.text += src[i] === '\\' ? src[++i] : src[i]
        i++
      } else if (c === '/' && (!last || last.text === 'return' || (last.kind === 'mark' && !')]}'.includes(last.text)))) {
        for (i++; src[i] !== '/'; i++) if (src[i] === '\\') i++; else if (src[i] === '[') while (src[i] !== ']') i += src[i] === '\\' ? 2 : 1
        i++; out.push({ kind: 'mark', text: '/' })
      } else if (word) { out.push({ kind: 'word', text: word }); i += word.length }
      else { if ('{(['.includes(c)) depth++; else if ('})]'.includes(c)) depth--; if (c.trim()) out.push({ kind: 'mark', text: c }); i++ }
    }
  }
  run(); return out
}
/** The place after a value that begins at `i`: a comma, unless it does not count, or the bracket that closes around it. */
export const end = (t: Token[], i: number, comma = true): number => { for (let d = 0; i < t.length; i++) { const m = t[i]!; if (m.kind !== 'mark') continue; if ('{(['.includes(m.text)) d++; else if ('})]'.includes(m.text)) { if (d-- === 0) break } else if (comma && m.text === ',' && !d) break } return i }
export const ROOT = new URL('../', import.meta.url).pathname
interface Source { defs: Map<string, Token[]>; imports: Map<string, [file: string, name: string]> }
const sources = new Map<string, Source>()
/** The top-level definitions of a file, and where the names it imports come from. */
export function source(file: string): Source {
  let s = sources.get(file); if (s) return s
  sources.set(file, s = { defs: new Map(), imports: new Map() })
  if (!file.endsWith('.ts')) return s
  const from = (path: string) => (path.startsWith('.') ? join(dirname(file), path) : path.replace(/^#(core|ops)\//, 'packages/domain/$1/').replace(/^#domain\//, 'packages/domain/').replace(/^#contracts\//, 'packages/contracts/'))
  for (const part of readFileSync(ROOT + file, 'utf8').split(/\n(?=\S)/)) {
    const imported = /^import (?:type )?\{([^}]*)\} from '([^']+)'/.exec(part), name = /^(?:export )?(?:async )?(?:const|let|function) (\w+)/.exec(part)?.[1]
    if (imported && /^[.#]/.test(imported[2]!)) for (const n of imported[1]!.split(',')) { const [a, b = a] = n.replace(/\btype /, '').trim().split(' as '); if (a) s.imports.set(b!, [from(imported[2]!), a]) }
    if (name) s.defs.set(name, [...(s.defs.get(name) ?? []), ...tokens(part)]); else if (!imported) s.defs.set(`line ${s.defs.size}`, tokens(part))
  }
  return s
}
/** Every Chinese text in a definition and in whatever it uses, apart from what it says when it refuses. */
export function texts(file: string, name: string, found: Map<string, string>, seen = new Set<string>(), via = `${file} ${name}`): void {
  if (seen.has(`${file} ${name}`)) return; seen.add(`${file} ${name}`)
  textsIn(file, source(file).defs.get(name) ?? [], found, seen, via)
}
/** The same for some words of a file. */
export function textsIn(file: string, t: Token[], found: Map<string, string>, seen: Set<string>, via: string): void {
  const { defs, imports } = source(file)
  for (let i = 0; i < t.length; i++) {
    const { kind, text } = t[i]!, next = t[i + 1]?.text
    if (['fail', 'AppError'].includes(text) && next === '(') { i = end(t, i + 2, false); continue }
    // An operation's handler answers the client; its title is checked separately.
    if (kind === 'word' && ['handler', 'title', 'description'].includes(text) && next === ':') { i = end(t, i + 2) - 1; continue }
    if (/\p{Script=Han}/u.test(text)) found.set(text, found.get(text) ?? via)
    if (kind !== 'word' || t[i - 1]?.text === '.' && t[i - 2]?.text !== '.' || next === ':' && t[i - 1]?.text !== '?') continue
    if (defs.has(text)) texts(file, text, found, seen, via); else if (imports.has(text)) texts(...imports.get(text)!, found, seen, via)
  }
}
