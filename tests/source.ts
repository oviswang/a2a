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
