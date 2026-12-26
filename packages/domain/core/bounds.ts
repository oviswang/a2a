/**
 * Lengths first. A validator that reports everything compares the members of a list, and runs patterns over a string,
 * even where it has found them too long already. This looks at nothing but lengths.
 */
type Schema = Record<string, any>
export interface Long { path: string; rule: 'maxItems' | 'maxLength' }

/** Lists with more members than the schema allows, and strings that cannot fit: a character takes two units at most. */
export function tooLong(schema: Schema, value: unknown, path = '', found: Long[] = []): Long[] {
  if (!schema || typeof schema !== 'object' || found.length >= 20) return found
  if (typeof value === 'string') { if (value.length > schema['maxLength'] * 2) found.push({ path, rule: 'maxLength' }) }
  else if (Array.isArray(value)) {
    if (value.length > schema['maxItems']) found.push({ path, rule: 'maxItems' })
    else if (schema['items']) value.forEach((v, i) => tooLong(schema['items'], v, `${path}/${i}`, found))
  } else if (value && typeof value === 'object') {
    for (const [k, s] of Object.entries(schema['properties'] ?? {})) if (Object.hasOwn(value, k)) tooLong(s as Schema, (value as Schema)[k], `${path}/${k}`, found)
  } else return found
  for (const part of ['oneOf', 'anyOf', 'allOf']) for (const s of schema[part] ?? []) tooLong(s, value, path, found)
  return found
}
