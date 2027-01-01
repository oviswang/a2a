/** Reads an uploaded export into events without evaluating anything in it. Errors name row, field and rule, never a value. */
import type { Row, Tx } from '#core/db.ts'
import { checkEvent, FIELDS, INTEGER_FIELDS, type BusinessEvent, type Problem } from './events.ts'

export const MAX_CHARS = 256 * 1024
const MAX_ROWS = 1000, MAX_CELL = 200, MAX_LISTED = 50

export interface RowError extends Problem { row: number }
export interface Preview { events: BusinessEvent[]; counts: { rows: number; ready: number; duplicate: number; unmapped_project: number; errors: number }; errors: RowError[] }

/** RFC 4180 cells, also with another sign between them, such as a tab. Null when the quoting is broken. */
export function parseCsv(text: string, between = ','): string[][] | null {
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false, closed = false
  const endRow = () => { row.push(cell); if (row.length > 1 || row[0] !== '') rows.push(row); row = []; cell = ''; closed = false }
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') { cell += c; i++ } else { quoted = false; closed = true }
    } else if (c === between) { row.push(cell); cell = ''; closed = false }
    else if (c === '\n') endRow()
    else if (c === '\r' && text[i + 1] === '\n') continue
    else if (c === '"' && cell === '' && !closed) quoted = true
    else if (closed || c === '"') return null
    else cell += c
  }
  if (quoted) return null
  if (cell || row.length) endRow()
  return rows
}

export const cellRule = (v: unknown): string | undefined => {
  if (v !== null && typeof v === 'object') return 'nested'
  if (typeof v !== 'string') return undefined
  if (/^\s*[=+\-@]|^[\t\r]/.test(v)) return 'formula'
  if (v.length > MAX_CELL) return 'too_long'                    // before the patterns that read on
  if (/[a-z][a-z0-9+.-]*:\/\/|^\s*www\./i.test(v)) return 'url'
  return /^\s*(?:data:|UEsDB|PK\u0003\u0004|[[{])|[\r\n]/.test(v) ? 'nested' : undefined
}

function readRows(format: 'csv' | 'json', content: string): { rows: Record<string, unknown>[] } | { rule: string } {
  if (format === 'json') {
    let v: unknown
    try { v = JSON.parse(content) } catch { return { rule: 'unreadable' } }
    if (!Array.isArray(v) || !v.every((r) => r && typeof r === 'object' && !Array.isArray(r))) return { rule: 'not_a_list_of_rows' }
    return { rows: v }
  }
  const table = parseCsv(content)
  if (!table?.length) return { rule: 'unreadable' }
  const [head, ...body] = table as [string[], ...string[][]]
  if (new Set(head).size !== head.length) return { rule: 'repeated_column' }
  if (body.some((r) => r.length !== head.length)) return { rule: 'uneven_rows' }
  return { rows: body.map((r) => Object.fromEntries(head.map((k, i): [string, unknown] => [k, INTEGER_FIELDS.includes(k) && /^\d{1,13}$/.test(r[i]!) ? Number(r[i]) : r[i]!]).filter(([, v]) => v !== ''))) }
}

export async function previewImport(tx: Tx, connector: Row, format: 'csv' | 'json', content: string): Promise<Preview> {
  const errors: RowError[] = [], events = new Map<string, BusinessEvent>(), read = readRows(format, content)
  const rows = 'rows' in read ? read.rows : []
  if ('rule' in read) errors.push({ row: 0, field: '/', rule: read.rule })
  else if (rows.length > MAX_ROWS) errors.push({ row: 0, field: '/', rule: 'too_many_rows' })
  let duplicate = 0, unmapped = 0, currency: unknown
  if (!errors.length) {
    const known = new Map((await tx.rows(`SELECT event_id, digest, state='received' AND NOT imported AS waiting FROM receipt_events WHERE org_id=app_org() AND connector_id=$1 AND event_id=ANY($2)`,
      [connector['connector_id'], rows.map((r) => String(r['event_id']))])).map((r) => [r['event_id'], r]))
    for (const [i, raw] of rows.entries()) {
      const at = (p: Problem): RowError => ({ row: i + 1, ...p })
      const cells = Object.entries(raw).flatMap(([k, v]) => { const rule = cellRule(k) ?? cellRule(v); return rule ? [at({ field: FIELDS.includes(k) ? k : '(other)', rule })] : [] })
      if (cells.length) { errors.push(...cells); continue }
      const { event, problems } = checkEvent(connector, raw)
      if (!event) { if (problems[0]?.rule === 'unmapped_project') unmapped++; else errors.push(...problems.map(at)); continue }
      // One file, one currency: amounts that cannot be added up stop the whole import.
      if (event.payload['currency'] !== undefined && event.payload['currency'] !== (currency ??= event.payload['currency'])) { errors.push(at({ field: 'currency', rule: 'currency_conflict' })); continue }
      const id = String(event.payload['event_id']), held = known.get(id), prior = events.get(id)?.digest ?? held?.['digest']
      // Received but not archived yet: importing it is how a person archives it by hand.
      if (prior === undefined || held?.['waiting'] && prior === event.digest && !events.has(id)) events.set(id, event)
      else if (prior === event.digest) duplicate++
      else errors.push(at({ field: 'event_id', rule: 'conflict' }))
    }
  }
  return { events: [...events.values()], counts: { rows: rows.length, ready: events.size, duplicate, unmapped_project: unmapped, errors: errors.length }, errors: errors.slice(0, MAX_LISTED) }
}
