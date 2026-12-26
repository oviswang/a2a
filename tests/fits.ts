/** Whether whatever one description allows is also allowed by another. Knows what our own descriptions use: type, enum, const, pattern, format, minimum, required, properties, additionalProperties, items, anyOf. */
export type Node = Record<string, any>
const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v)
const words = (s: Node): unknown[] | undefined => ('const' in s ? [s['const']] : s['enum'])
const types = (s: Node): string[] | undefined => (s['type'] ? [s['type']].flat() : words(s)?.map(typeOf))

/** What an answer described by `given` may hold that a client refuses which goes by `held`: one line for each place and reason. Empty: it always fits. */
export function misfits(given: Node, held: Node, path = ''): string[] {
  if (given['anyOf']) return [...new Set<string>(given['anyOf'].flatMap((g: Node) => misfits(g, held, path)))]
  if (held['anyOf']) return held['anyOf'].map((h: Node) => misfits(given, h, path)).sort((a: string[], b: string[]) => a.length - b.length)[0]
  const out: string[] = [], say = (s: string) => { out.push(`${path || '.'} ${s}`) }, may = types(given), can = types(held), said = words(given), known = words(held)
  if (can) { if (!may) say('may be anything'); else for (const t of new Set(may)) if (!can.includes(t) && !(t === 'integer' && can.includes('number'))) say(`may be ${t}`) }
  if (known) { if (!said) say('may be any word'); else for (const w of said) if (!known.includes(w) && (!can || can.includes(typeOf(w)) || w !== null)) say(`may be ${JSON.stringify(w)}`) }
  for (const k of ['pattern', 'format', 'minimum']) if (k in held && !said && held[k] !== given[k]) say(`has another ${k}`)
  if (out.some((s) => /may be (anything|object|array)$/.test(s))) return out
  for (const k of held['required'] ?? []) if (!(given['required'] ?? []).includes(k)) out.push(`${path}.${k} may be missing`)
  for (const [k, g] of Object.entries<Node>(given['properties'] ?? {})) { const h = held['properties']?.[k] ?? held['additionalProperties']; if (h && typeof h === 'object') out.push(...misfits(g, h, `${path}.${k}`)) }
  if (given['additionalProperties'] && typeof held['additionalProperties'] === 'object') out.push(...misfits(given['additionalProperties'], held['additionalProperties'], `${path}.*`))
  if (given['items'] && held['items']) out.push(...misfits(given['items'], held['items'], `${path}[]`))
  return out
}
