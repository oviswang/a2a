/**
 * Whole tables and long texts that colleagues work by: how they are read, written, changed and changed back. Nothing here knows of people or of a database.
 * A row is found as a row and compared cell by cell, never as a piece of text, so that two people who change two cells of one row both keep their change, and nobody ever hits another row by accident.
 * Taking back is the same thing the other way round. Every step is done or none is.
 */
import { tidy } from '#contracts/content-checks.mjs'
import { parseCsv } from '../business/imports.ts'

export const MOST_ROWS = 300, MOST_COLUMNS = 60, MOST_CHARS = 15_000, MOST_EDITS = 50
export interface Edit { old: string; new: string }
/** `marks`: for each row, or each section of a text, the change that last touched it. */
export interface Table { head: string[]; rows: string[][]; marks: number[] }
export interface Text { body: string; marks: number[] }
/** What a change did, as it is kept for taking it back. `at`: where a row stood that went. `head`: to the row of headings; `gone` is what stood in a column that went, each beside the row it stood in. */
export type Done = { was: string[] | null; now: string[] | null; at?: number } | { head: true; was: string[]; now: string[]; gone?: { row: string[]; cells: string[] }[] }
export interface Passage { was: string; now: string }
export type Rule = 'cells' | 'row_not_there' | 'row_exists' | 'cell_changed' | 'first_column_twice' | 'columns' | 'passage_not_there' | 'passage_twice' | 'empty'
/** `edit`: which of them, from 0. `row`: the nearest row as it is now. `cells`: the headings of those that are not as they were read. `expected`: how many cells a row has. */
export interface Refused { refused: Rule; edit?: number; row?: string[]; mark?: number; cells?: string[]; expected?: number }

const clean = (s: string): string => (tidy(s) as string).replace(/\r\n?/g, '\n')
const PIPES = /^\s*\|.*\|\s*$/, RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/
const pipes = (line: string): string[] => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim())
const plain = (rows: string[][] | null): string[][] | null => rows && rows.map((r) => r.map((c) => c.trim()))
/** With a tab between the cells nobody needs quotation marks, so one that stands alone is a sign like any other. */
const tabs = (s: string): string[][] => plain(parseCsv(s, '\t')) ?? s.split('\n').filter((l) => l.trim()).map((l) => l.split('\t').map((c) => c.trim()))
const READERS: ((s: string) => string[][] | null)[] = [(s) => plain(parseCsv(s)), tabs, (s) => s.split('\n').filter((l) => l.trim()).filter((l, i) => i !== 1 || !RULE.test(l)).map(pipes)]
/** One row as an agent writes it, in whichever form has as many cells as the row has to have. */
const rowOf = (s: string, wants: (n: number) => boolean): string[] | undefined => {
  const t = clean(s).replace(/^\n+|\n+$/g, ''), order = PIPES.test(t) ? [READERS[2]!, READERS[0]!, READERS[1]!] : READERS
  for (const read of order) { const rows = read(t); if (rows?.length === 1 && wants(rows[0]!.length)) return rows[0] }
  return undefined
}
/** Any of the forms, with the headings first. `row`: the first one that has not as many cells as there are headings. Rows without a word in them are none. */
export function readTable(text: string): { head: string[]; rows: string[][] } | { refused: 'quotes' | 'cells' | 'empty'; row?: number; cells?: number; expected?: number } {
  const s = clean(text).replace(/^(?: *\n)+|\n+$/g, ''), first = s.slice(0, s.indexOf('\n') < 0 ? undefined : s.indexOf('\n'))
  const all = PIPES.test(first) ? READERS[2]!(s) : first.includes('\t') ? tabs(s) : READERS[0]!(s)
  if (!all) return { refused: 'quotes' }
  const [head, ...rows] = all, n = head?.length ?? 0, odd = rows.findIndex((r) => r.length !== n && r.some(Boolean)), full = rows.filter((r) => r.some(Boolean))
  if (!head?.some(Boolean) || !full.length) return { refused: 'empty' }
  return odd >= 0 ? { refused: 'cells', row: odd + 1, cells: rows[odd]!.length, expected: n } : { head, rows: full }
}
/** What writeTable wrote. */
export const storedTable = (body: string, marks: number[]): Table => { const [head, ...rows] = parseCsv(body)!; return { head: head!, rows, marks } }
const cell = (c: string): string => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)
export const writeRow = (r: string[]): string => r.map(cell).join(',')
/** The one form in which a table is kept and given out. */
export const writeTable = (t: Pick<Table, 'head' | 'rows'>): string => [t.head, ...t.rows].map(writeRow).join('\n') + '\n'

const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((c, i) => c === b[i])
/** Whether the first column names the rows. An empty cell there names none. */
export const namesRows = (rows: string[][]): boolean => { const names = rows.map((r) => r[0]!).filter(Boolean); return new Set(names).size === names.length }
const nearest = (rows: string[][], r: string[]): number | undefined => {
  const named = rows.findIndex((x) => r[0] && x[0] === r[0]); if (named >= 0) return named
  const alike = rows.map((x) => r.filter((c) => c && x.includes(c)).length), most = Math.max(0, ...alike); return most ? alike.indexOf(most) : undefined
}
/** The places in `all` of each of `some`, in this order, or nothing where one is missing. */
function within(some: string[], all: string[]): number[] | undefined { const at: number[] = []; for (const c of some) { const i = all.indexOf(c, (at.at(-1) ?? -1) + 1); if (i < 0) return undefined; at.push(i) } return at }

/** `change`: the number that this one gets. `own`: the last one of the same person, by which a repeated addition is known. */
export function applyRows(t: Table, edits: Edit[], change: number, own: number | null = null): (Table & { done: Done[] }) | Refused {
  const added: number[] = []; let unique = namesRows(t.rows)
  let head = [...t.head], rows = t.rows.map((r) => [...r]), marks = [...t.marks]
  const done: Done[] = [], no = (refused: Rule, edit: number, more: Partial<Refused> = {}, near?: number): Refused => ({ refused, edit, expected: head.length, ...(near === undefined ? {} : { row: rows[near]!, mark: marks[near]! }), ...more })
  /** As it was read before a column came in the same call, it is the same row with that column empty. */
  const read = (s: string): string[] | undefined => { const r = rowOf(s, (n) => n === head.length); if (r || !added.length) return r; const less = rowOf(s, (n) => n === head.length - added.length); if (less) for (const i of added) less.splice(i, 0, ''); return less }
  for (const [k, e] of edits.entries()) {
    const was = e.old.trim() ? read(e.old) : null
    if (was && (same(was, head) || was[0] && was[0] === head[0] && !rows.some((r) => r[0] === was[0]))) {
      const h = headings(head, was, e.new); if ('refused' in h) return no(h.refused, k, { row: head, ...(h.cells ? { cells: h.cells } : {}) })
      const before = head; head = h.now
      if (h.from.length === before.length && h.from.every((f, i) => f === i)) { if (!same(before, head)) done.push({ head: true, was: before, now: head }); continue }
      const left = before.map((_, i) => i).filter((i) => !h.from.includes(i)), old = rows
      rows = rows.map((r) => h.from.map((f) => (f < 0 ? '' : r[f]!))); h.from.forEach((f, i) => { if (f < 0) added.push(i) })
      const gone = old.flatMap((r, i) => (left.some((f) => r[f]) ? [{ row: rows[i]!, cells: left.map((f) => r[f]!) }] : []))
      if (h.from[0] !== 0) unique = namesRows(rows)      // another column stands first now
      done.push({ head: true, was: before, now: head, ...(left.length ? { gone } : {}) }); continue
    }
    const now = e.new.trim() ? read(e.new) : null
    if (was === undefined || now === undefined || !was && !now || now && !now.some(Boolean)) { const r = rowOf((was === undefined ? e.old : e.new) || e.old, () => true); return no('cells', k, {}, r && nearest(rows, r)) }
    if (!was) {
      const there = rows.findIndex((r) => same(r, now!)), named = unique && now![0] ? rows.findIndex((r) => r[0] === now![0]) : -1
      if (there >= 0 && (unique || marks[there] === own)) continue
      if (named >= 0) return no('row_exists', k, {}, named)
      rows.push(now!); marks.push(change); done.push({ was: null, now: now! }); continue
    }
    let i = rows.findIndex((r) => same(r, was)); if (i < 0 && unique && was[0]) i = rows.findIndex((r) => r[0] === was[0])
    if (i < 0) { if (now && rows.some((r) => same(r, now))) continue; return no('row_not_there', k, {}, nearest(rows, was)) }
    const at = rows[i]!, moved = at.flatMap((c, j) => ((now ? was[j] !== now[j] && c !== was[j] && c !== now[j] : c !== was[j]) ? [head[j]!] : []))
    if (moved.length) return no('cell_changed', k, { cells: moved }, i)
    const next = now && at.map((c, j) => (was[j] === now[j] ? c : now[j]!))
    if (next && same(at, next)) continue
    if (next && !next.some(Boolean)) return no('cells', k, {}, i)
    done.push({ was: [...at], now: next, ...(next ? {} : { at: i }) }); if (next) { rows[i] = next; marks[i] = change } else { rows.splice(i, 1); marks.splice(i, 1) }
  }
  if (unique && !namesRows(rows)) return { refused: 'first_column_twice', row: rows.find((r, i) => r[0] && rows.findIndex((x) => x[0] === r[0]) < i)! }
  return !rows.length || rows.some((r) => !r.some(Boolean)) ? { refused: 'empty' } : { head, rows, marks, done }
}
/** The row of headings is changed by an edit of its own: renamed, a column more, a column less. `from`: where each of the new ones stood, -1 for a new one. Moving them about, or two of these at once, could put a heading over the wrong cells. */
function headings(head: string[], was: string[], text: string): { now: string[]; from: number[] } | { refused: Rule; cells?: string[] } {
  const r = text.trim() && rowOf(text, (n) => n === head.length) || rowOf(text, () => true), stay = head.map((_, i) => i); if (!text.trim() || !r?.some(Boolean)) return { refused: 'columns' }
  if (r.length === head.length) {
    const moved = head.flatMap((c, j) => (was[j] !== r[j] && c !== was[j] && c !== r[j] ? [c] : [])); if (moved.length) return { refused: 'cell_changed', cells: moved }
    const now = head.map((c, j) => (was[j] === r[j] ? c : r[j]!)); return now.some((c, j) => c && c !== head[j] && head.includes(c)) ? { refused: 'columns' } : { now, from: stay }
  }
  if (!same(was, head)) return { refused: 'cell_changed', cells: head.filter((c, j) => c !== was[j]) }
  if (r.length < head.length) { const from = within(r, head); return from ? { now: r, from } : { refused: 'columns' } }
  const at = within(head, r); return at && r.every((c, i) => c || at.includes(i)) ? { now: r, from: r.map((_, i) => at.indexOf(i)) } : { refused: 'columns' }
}

/** Takes back what one change did, the last step of it first. What others did since to other cells stays. */
export function undoRows(t: Table, done: Done[], change: number): (Table & { done: Done[] }) | Refused {
  let at = t; const all: Done[] = []
  for (const d of [...done].reverse()) {
    if (!('head' in d)) {
      if ((d.now ?? d.was)!.length !== at.head.length) return { refused: 'columns', row: at.head }
      const r = applyRows(at, [{ old: d.now ? writeRow(d.now) : '', new: d.was ? writeRow(d.was) : '' }], change); if ('refused' in r) return r
      if (d.at !== undefined && r.done.length) { r.rows.splice(d.at, 0, r.rows.pop()!); r.marks.splice(d.at, 0, r.marks.pop()!) }
      at = r; all.push(...r.done); continue
    }
    const r = headBack(at, d); if ('refused' in r) return r
    at = r.t; all.push(r.did)
  }
  return { ...at, done: all }
}
function headBack(t: Table, d: Extract<Done, { head: true }>): { t: Table; did: Done } | Refused {
  const moved = (cells: string[]): Refused => ({ refused: 'cell_changed', row: t.head, cells })
  if (d.was.length === d.now.length) { const other = t.head.filter((c, i) => d.was[i] !== d.now[i] && c !== d.now[i]); return t.head.length !== d.now.length || other.length ? moved(other) : { t: { ...t, head: t.head.map((c, i) => (d.was[i] === d.now[i] ? c : d.was[i]!)) }, did: { head: true, was: t.head, now: t.head.map((c, i) => (d.was[i] === d.now[i] ? c : d.was[i]!)) } } }
  if (!same(t.head, d.now)) return moved(t.head.filter((c) => !d.now.includes(c)))
  if (d.now.length > d.was.length) {      // a column came: it goes again, as long as nobody wrote anything into it
    const from = within(d.was, d.now)!, more = d.now.map((_, i) => i).filter((i) => !from.includes(i)), r = t.rows.findIndex((x) => more.some((i) => x[i]))
    return r >= 0 ? { refused: 'cell_changed', row: t.rows[r]!, mark: t.marks[r]!, cells: more.map((i) => t.head[i]!) } : { t: { ...t, head: d.was, rows: t.rows.map((x) => from.map((i) => x[i]!)) }, did: { head: true, was: t.head, now: d.was } }
  }
  const from = within(d.now, d.was)!, left = d.was.map((_, i) => i).filter((i) => !from.includes(i)), unique = namesRows(t.rows), rows = t.rows.map((x) => d.was.map((_, i) => (from.includes(i) ? x[from.indexOf(i)]! : ''))), taken = new Set<number>()
  for (const g of d.gone ?? []) {
    let i = t.rows.findIndex((x, n) => !taken.has(n) && same(x, g.row)); if (i < 0 && unique && g.row[0]) i = t.rows.findIndex((x) => x[0] === g.row[0])
    if (i < 0) { if (unique) continue; return { refused: 'row_not_there', row: g.row } }      // a row that went since has no place for it; among rows without a name nobody can tell
    taken.add(i); left.forEach((f, n) => { rows[i]![f] = g.cells[n]! })
  }
  return { t: { ...t, head: d.was, rows }, did: { head: true, was: t.head, now: d.was } }
}
/** How many rows went, and which headings with anything under them. */
export const goneOf = (done: Done[]): { rows: string[][]; columns: string[] } => ({
  rows: done.flatMap((d) => ('head' in d || d.now || !d.was ? [] : [d.was])),
  columns: done.flatMap((d) => ('head' in d && d.gone?.length ? d.was.filter((c) => !d.now.includes(c)) : [])),
})

// ── Long texts ──────────────────────────────────────────────────────────────────────────────────
export const readText = (s: string): string => clean(s).replace(/^(?:[ \t]*\n)+|\s+$/g, '') + '\n'
const HEADING = /^#{1,6}[ \t]+\S/
/** The parts of a text by which it is told who changed what: from heading to heading, or, where there is none, from one empty line to the next. */
export function sections(body: string): { title: string; text: string }[] {
  const lines = body.split('\n'), headed = lines.some((l) => HEADING.test(l)), out: string[][] = [[]]
  for (const [i, l] of lines.entries()) { if (headed ? HEADING.test(l) : l.trim() && i && !lines[i - 1]!.trim()) out.push([]); out.at(-1)!.push(l) }
  return out.map((p) => p.join('\n').trim()).filter(Boolean).map((text) => ({ title: [...text.split('\n')[0]!.replace(/^#+\s*/, '')].slice(0, 80).join(''), text }))
}
/** The marks of the sections that are as they were; the others get this change. */
function carried(before: Text, body: string, change: number): number[] {
  const old = sections(before.body).map((s, i) => [s.text, before.marks[i] ?? change] as const)
  return sections(body).map(({ text }) => { const i = old.findIndex(([x]) => x === text); return i < 0 ? change : old.splice(i, 1)[0]![1] })
}
const count = (all: string, some: string): number => { let n = 0; for (let i = all.indexOf(some); i >= 0 && n < 2; i = all.indexOf(some, i + 1)) n++; return n }
/** Both sides with as many lines around them as it takes to find the new one again. */
function around(before: string, at: number, old: string, next: string): Passage {
  const after = before.slice(0, at) + next + before.slice(at + old.length); let from = at, tail = before.length - at - old.length
  const sides = (): Passage => ({ was: before.slice(from, before.length - tail), now: after.slice(from, after.length - tail) })
  while (!sides().now || count(after, sides().now) > 1) {
    if (!from && !tail) break
    from = from ? before.lastIndexOf('\n', from - 2) + 1 : 0; const end = before.indexOf('\n', before.length - tail + 1); tail = tail ? end < 0 ? 0 : before.length - end : 0
  }
  return sides()
}
export function applyText(t: Text, edits: Edit[], change: number, own: number | null = null): (Text & { done: Passage[] }) | Refused {
  let body = t.body; const done: Passage[] = []
  for (const [edit, e] of edits.entries()) {
    let old = clean(e.old), now = clean(e.new); if (old.trim() && !body.includes(old)) { old = old.trim(); now = now.trim() }
    if (!old.trim()) {
      const more = now.trim(); if (!more) return { refused: 'empty', edit }
      if (own !== null && body.trimEnd().endsWith(`\n${more}`) && t.marks.at(-1) === own) continue
      const base = body.trimEnd(), next = `${base}\n\n${more}\n`; done.push(around(body, base.length, body.slice(base.length), next.slice(base.length))); body = next; continue
    }
    const n = count(body, old); if (n !== 1) { if (!n && now.trim() && count(body, now) === 1) continue; return { refused: n ? 'passage_twice' : 'passage_not_there', edit } }
    if (old === now) continue
    const at = body.indexOf(old); done.push(around(body, at, old, now)); body = body.slice(0, at) + now + body.slice(at + old.length)
  }
  return body.trim() ? { body, marks: carried(t, body, change), done } : { refused: 'empty' }
}
export function undoText(t: Text, done: Passage[], change: number): (Text & { done: Passage[] }) | Refused {
  let body = t.body; const all: Passage[] = []
  for (const { was, now } of [...done].reverse()) {
    if (!now || count(body, now) !== 1) return { refused: 'cell_changed' }
    const at = body.indexOf(now); body = body.slice(0, at) + was + body.slice(at + now.length); all.push({ was: now, now: was })
  }
  return body.trim() ? { body, marks: carried(t, body, change), done: all } : { refused: 'empty' }
}
