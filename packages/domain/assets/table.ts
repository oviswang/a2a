/**
 * Whole tables and long texts that colleagues work by: how they are read, written, changed and changed back. Nothing here knows of people or of a database.
 * A row is found as a row and compared cell by cell, never as a piece of text, so that two people who change two cells of one row both keep their change. Every step is done or none is.
 *
 * Which row is meant. Each row has a number of its own, for good: it stays through every change, goes with the row, comes back with it, and stands at each step of the record. Taking back goes by this number alone.
 * Whoever changes a row sends it as they read it. That means the row that reads so now; or else the one row that ever did; or, where the record shows none, the one row that ever had its name, as far back as the record goes.
 * Rows that are gone count as well, so where two are possible, nobody guesses: it is refused, with the nearest one. What stands twice elsewhere has no say in it.
 * All edits of one call were read before it: one of them means a row that another of them wrote only if it can mean no other. So a list that moves on by one day stays in order.
 */
import { tidy } from '#contracts/content-checks.mjs'
import { parseCsv } from '../business/imports.ts'

export const MOST_ROWS = 300, MOST_COLUMNS = 60, MOST_CHARS = 15_000, MOST_EDITS = 50
export interface Edit { old: string; new: string }
/** `marks`: for each row, or each section of a text, the change that last touched it. `ids`: the number of each row. */
export interface Table { head: string[]; rows: string[][]; marks: number[]; ids: number[] }
export interface Text { body: string; marks: number[] }
/** What a change did, as it is kept for taking it back. `id`: to which row. `read`: how it was read, where something else stood there by then. `at`: where a row stood that went. `head`: to the row of headings; `from` says where each of the new ones stood, -1 for one that came, and `gone` what stood in a column that went, row by row. */
type RowDone = { id: number; was: string[] | null; now: string[] | null; read?: string[]; at?: number }
export type Done = RowDone | { head: true; was: string[]; now: string[]; from: number[]; gone?: { id: number; cells: string[] }[] }
/** One change of the record. `mine`: by the person who asks now. `old`: too long ago for the same words to be a repeat after a lost answer. `undoes`: the one that it took back. */
export interface Past { change: number; rows: Done[]; mine?: boolean; old?: boolean; undoes?: number | null }
/** The number of the nth row that one change brings. There are never as many as a thousand. */
export const rowId = (change: number, n: number): number => change * 1000 + n
export interface Passage { was: string; now: string }
export type Rule = 'cells' | 'row_not_there' | 'cell_changed' | 'columns' | 'passage_not_there' | 'passage_twice' | 'empty'
/** `edit`: which of them, from 0. `row`: the nearest row as it is now, `id` its number. `cells`: the headings of those that are not as they were read, and `columns` their places in that row. `expected`: how many cells a row has. */
export interface Refused { refused: Rule; edit?: number; row?: string[]; mark?: number; id?: number; cells?: string[]; columns?: number[]; expected?: number }

const clean = (s: string): string => (tidy(s) as string).replace(/\r\n?/g, '\n')
const PIPES = /^\s*\|.*\|\s*$/, RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/
const pipes = (line: string): string[] => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim())
const plain = (rows: string[][] | null): string[][] | null => rows && rows.map((r) => r.map((c) => c.trim()))
/** With a tab between the cells nobody needs quotation marks, so one that stands alone is a sign like any other. */
const tabs = (s: string): string[][] => plain(parseCsv(s, '\t')) ?? s.split('\n').filter((l) => l.trim()).map((l) => l.split('\t').map((c) => c.trim()))
const commas = (s: string): string[][] | null => plain(parseCsv(s)), lines = (s: string): string[][] => s.split('\n').filter((l) => l.trim()).filter((l, i) => i !== 1 || !RULE.test(l)).map(pipes)
/** The form that a first line shows. Where a comma is the sign for fractions, spreadsheets write a semicolon between the cells. A tab inside quotation marks separates nothing. */
const formOf = (first: string): ((s: string) => string[][] | null) => (PIPES.test(first) ? lines : first.replace(/"[^"]*"/g, '').includes('\t') ? tabs : first.includes(';') && !first.includes(',') ? (s) => plain(parseCsv(s, ';')) : commas)
/** One row as an agent writes it, in the form it shows. Or else with commas, or as one single cell, where that is as many as the row has to have. */
const rowOf = (s: string, wants: (n: number) => boolean): string[] | undefined => {
  const t = clean(s).replace(/^\n+|\n+$/g, '')
  for (const read of [formOf(t), commas, (x: string) => [[x.trim()]]]) { const rows = read(t); if (rows?.length === 1 && wants(rows[0]!.length)) return rows[0] }
  return undefined
}
const writes = (s: string, r: string[]): boolean => { const x = rowOf(s, (n) => n === r.length); return !!x && same(x, r) }
/** Any of the forms, with the headings first. `row`: the first one that has not as many cells as there are headings. Rows without a word in them are none. */
export function readTable(text: string): { head: string[]; rows: string[][] } | { refused: 'quotes' | 'cells' | 'empty'; row?: number; cells?: number; expected?: number } {
  const s = clean(text).replace(/^(?: *\n)+|\n+$/g, ''), first = s.slice(0, s.indexOf('\n') < 0 ? undefined : s.indexOf('\n'))
  const all = formOf(first)(s)
  if (!all) return { refused: 'quotes' }
  const [head, ...rows] = all, n = head?.length ?? 0, odd = rows.findIndex((r) => r.length !== n && r.some(Boolean)), full = rows.filter((r) => r.some(Boolean))
  if (!head?.some(Boolean) || !full.length) return { refused: 'empty' }
  return odd >= 0 ? { refused: 'cells', row: odd + 1, cells: rows[odd]!.length, expected: n } : { head, rows: full }
}
/** What writeTable wrote. */
export const storedTable = (body: string, marks: number[] = [], ids: number[] = []): Table => { const [head, ...rows] = parseCsv(body)!; return { head: head!, rows, marks, ids } }
const cell = (c: string): string => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)
export const writeRow = (r: string[]): string => r.map(cell).join(',')
/** The one form in which a table is kept and given out. */
export const writeTable = (t: Pick<Table, 'head' | 'rows'>): string => [t.head, ...t.rows].map(writeRow).join('\n') + '\n'

const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((c, i) => c === b[i])
/** In how many rows this one stands first. An empty cell names none. */
export const named = (rows: string[][], name: string): number => (name ? rows.filter((r) => r[0] === name).length : 0)
const nearest = (rows: string[][], r: string[]): number | undefined => {
  const alike = rows.map((x) => r.filter((c, j) => c && (x[j] === c || x.includes(c))).length + (r[0] && x[0] === r[0] ? r.length : 0)), most = Math.max(0, ...alike); return most ? alike.indexOf(most) : undefined
}
type Step = { change: number; id: number; was: string[] | null; now: string[] | null }
/** What the record says of the rows, the latest first, in the columns of today, `head`. Before a column came nothing stood in it, or what stood there under this heading before it went. `past`: the oldest first. */
export function steps(past: Past[], head: string[]): Step[] {
  let cols = head.map((name, i) => ({ i, name })); const all: Step[] = [], put = (r: string[] | null): string[] | null => r && cols.map(({ i }) => (i < 0 ? '' : r[i]!))
  for (const { change, rows } of past.toReversed()) for (const done of rows.toReversed()) {
    if (!('head' in done)) { all.push({ change, id: done.id, was: put(done.was), now: put(done.now) }); continue }
    const back = new Set(done.from); cols = cols.map(({ i, name }) => { const at = i < 0 ? done.was.findIndex((c, n) => c === name && !back.has(n)) : done.from[i]!; back.add(at); return { i: at, name: at < 0 ? done.now[i] ?? name : done.was[at]! } })
  }
  return all
}
/** The places in `all` of each of `some`, in this order. Nothing where one is missing, or where two of one name leave open which is meant. */
function within(some: string[], all: string[]): number[] | undefined {
  const places = (from: string[], to: string[]): number[] => { let i = -1; return from.map((c) => (i = to.indexOf(c, i + 1))) }, first = places(some, all), last = places(some.toReversed(), all.toReversed()).map((i) => all.length - 1 - i).reverse()
  return first.every((i, k) => i >= 0 && i === last[k]) ? first : undefined
}

/**
 * `change`: the number that this one gets. `past`: the record, the oldest first. What this person did last, a short time ago, and sends again word for word is a repeat after a lost answer and does nothing; written twice in one call it is meant.
 * `again`: such a repeat would have done something. `others`: rows of the same name that read like one of those changed here before it did, so that whoever read long ago may have meant them.
 * `none`: a row that stood twice was taken away by two people, one after the other, so that now there is none.
 */
export function applyRows(t: Table, edits: Edit[], change: number, past: Past[] = []): (Table & { done: Done[]; again: boolean; others: number[]; none: boolean }) | Refused {
  const added: number[] = [], others = new Set<number>(), spent = new Set<Done>(), latest = past.findLast((p) => p.mine), last = latest?.undoes || latest?.old ? undefined : latest, mine = new Set(past.filter((p) => p.mine).map((p) => p.change)); let unique = namesRows(t.rows), again = false, none = false, came = 0
  let head = [...t.head], rows = t.rows.map((r) => [...r]), marks = [...t.marks], ids = [...t.ids]
  const done: Done[] = [], no = (refused: Rule, edit: number, more: Partial<Refused> = {}, near?: number): Refused => ({ refused, edit, expected: head.length, ...(near === undefined ? {} : { row: rows[near]!, mark: marks[near]!, id: ids[near]! }), ...more })
  const look = (): Step[] => steps([...past, { change, rows: done }], head); let known = look()
  const repeat = (fits: (d: RowDone) => boolean): RowDone | undefined => { const d = last?.rows.find((x): x is RowDone => !('head' in x) && !spent.has(x) && fits(x)); if (d) spent.add(d); return d }
  /** The steps of rows that ever read so. What this call wrote counts only where there is nothing from before it. */
  const ever = (so: (r: string[]) => boolean): Step[] => { const all = known.filter((s) => s.was && so(s.was) || s.now && so(s.now)), before = all.filter((s) => s.change !== change || s.was && so(s.was)); return before.length ? before : all }
  /** As it was read before a column came in the same call, it is the same row with that column empty. */
  const read = (s: string): string[] | undefined => { const r = rowOf(s, (n) => n === head.length); if (r || !added.length) return r; const less = rowOf(s, (n) => n === head.length - added.length); if (less) for (const i of added) less.splice(i, 0, ''); return less }
  for (const [k, e] of edits.entries()) {
    const was = e.old.trim() ? read(e.old) : null
    const h0 = last?.rows.find((x) => 'head' in x && !spent.has(x) && writes(e.old, x.was) && writes(e.new, x.now))
    if (h0 && 'head' in h0) { spent.add(h0); if (same(h0.now, head)) h0.from.forEach((f, i) => { if (f < 0) added.push(i) }); else again = true; continue }
    if (was && (same(was, head) || was[0] && was[0] === head[0] && !rows.some((r) => r[0] === was[0]))) {
      const h = headings(head, was, e.new); if ('refused' in h) return no(h.refused, k, { row: head, ...(h.cells ? { cells: h.cells } : {}) })
      const before = head; head = h.now
      if (h.from.length === before.length && h.from.every((f, i) => f === i)) { if (!same(before, head)) done.push({ head: true, was: before, now: head, from: h.from }); continue }
      const left = before.map((_, i) => i).filter((i) => !h.from.includes(i)), gone = rows.flatMap((r, i) => (left.some((f) => r[f]) ? [{ id: ids[i]!, cells: left.map((f) => r[f]!) }] : []))
      rows = rows.map((r) => h.from.map((f) => (f < 0 ? '' : r[f]!))); h.from.forEach((f, i) => { if (f < 0) added.push(i) })
      if (h.from[0] !== 0) unique = namesRows(rows)      // another column stands first now
      done.push({ head: true, was: before, now: head, from: h.from, ...(left.length ? { gone } : {}) }); known = look(); continue
    }
    const now = e.new.trim() ? read(e.new) : null
    if (was === undefined || now === undefined || !was && !now || now && !now.some(Boolean)) { const r = rowOf((was === undefined ? e.old : e.new) || e.old, () => true); return no('cells', k, {}, r && nearest(rows, r)) }
    const note = (d: RowDone): void => { done.push(d); known.unshift({ change, id: d.id, was: d.was, now: d.now }) }
    if (!was) {
      if (unique && rows.some((r) => same(r, now!))) continue
      if (repeat((d) => !d.was && same(d.now!, now!))) { again = true; continue }
      const id = rowId(change, came++); rows.push(now!); marks.push(change); ids.push(id); note({ id, was: null, now: now! }); continue
    }
    const once = ever((r) => same(r, was)), so = rows.findIndex((r, n) => same(r, was) && marks[n] !== change)
    const rep = repeat((d) => !!d.was && same(d.read ?? d.was, was) && (now ? !!d.now && was.every((c, j) => (c === now[j] ? d.was![j] === d.now![j] : d.now![j] === now[j])) : !d.now))
    const i = rep ? ids.indexOf(rep.id) : so >= 0 ? so : ids.indexOf(only(once.length ? once.map((s) => s.id) : was[0] ? [...ids.filter((_, n) => rows[n]![0] === was[0] && marks[n] !== change), ...ever((r) => r[0] === was[0]).map((s) => s.id)] : []))
    if (i < 0) { if (rep && !now) { again ||= so >= 0; continue } if (now && rows.some((r) => same(r, now))) continue; return no('row_not_there', k, {}, nearest(rows, was)) }
    const at = rows[i]!, id = ids[i]!, own = (j: number): boolean => { for (const s of pastOf(id, j, known)) { if (!mine.has(s.change)) return false; if (s.was === was[j]) return true } return false }
    const moved = at.flatMap((c, j) => ((now ? was[j] !== now[j] && c !== was[j] && c !== now[j] : c !== was[j]) && !own(j) ? [j] : []))
    if (moved.length) return no('cell_changed', k, { cells: moved.map((j) => head[j]!), columns: moved }, i)
    const next = now && at.map((c, j) => (was[j] === now[j] ? c : now[j]!))
    if (next && same(at, next)) { again ||= !!rep && so >= 0; continue }
    if (next && !next.some(Boolean)) return no('cells', k, {}, i)
    if (rep) { again = true; continue }
    if (so >= 0 && at[0]) for (const s of once) if (s.id !== id && s.id < rowId(marks[i]!, 0) && rows[ids.indexOf(s.id)]?.[0] === at[0]) others.add(s.id)
    if (!next && so >= 0 && rows.every((r, n) => n === i || !same(r, at)) && once.some((s) => !s.now && !mine.has(s.change) && s.change > marks[i]! && s.change < change)) none = true
    note({ id, was: [...at], now: next, ...(same(at, was) ? {} : { read: was }), ...(next ? {} : { at: i }) }); if (next) { rows[i] = next; marks[i] = change } else for (const x of [rows, marks, ids]) x.splice(i, 1)
  }
  return !rows.length || rows.some((r) => !r.some(Boolean)) ? { refused: 'empty' } : { head, rows, marks, ids, done, again, others: ids.filter((i) => others.has(i)), none }
}
/** The one of them, if all are the same. */
const only = (ids: number[]): number => (ids.length && ids.every((i) => i === ids[0]) ? ids[0]! : -1)
/** Whether the first column names every row. An empty cell there names none. */
const namesRows = (rows: string[][]): boolean => { const names = rows.map((r) => r[0]!).filter(Boolean); return new Set(names).size === names.length }
/** The row of headings is changed by an edit of its own: renamed, a column more, a column less. `from`: where each of the new ones stood, -1 for a new one. Moving them about, or two of these at once, could put a heading over the wrong cells. */
function headings(head: string[], was: string[], text: string): { now: string[]; from: number[] } | { refused: Rule; cells?: string[] } {
  const r = rowOf(text, () => true), stay = head.map((_, i) => i); if (!text.trim() || !r?.some(Boolean)) return { refused: 'columns' }
  if (r.length === head.length) {
    const moved = head.flatMap((c, j) => (was[j] !== r[j] && c !== was[j] && c !== r[j] ? [c] : [])); if (moved.length) return { refused: 'cell_changed', cells: moved }
    const now = head.map((c, j) => (was[j] === r[j] ? c : r[j]!)); return now.some((c, j) => c && c !== head[j] && head.includes(c)) ? { refused: 'columns' } : { now, from: stay }
  }
  if (!same(was, head)) return { refused: 'cell_changed', cells: head.filter((c, j) => c !== was[j]) }
  if (r.length < head.length) { const from = within(r, head); return from ? { now: r, from } : { refused: 'columns' } }
  const at = within(head, r); return at && r.every((c, i) => c || at.includes(i)) ? { now: r, from: r.map((_, i) => at.indexOf(i)) } : { refused: 'columns' }
}

/**
 * Takes back what one change did, the last step of it first: what stood there then stands there again, also where two rows begin alike. What others did since to other cells stays. `since`: what was done after it, the oldest first.
 * `cols` says where each column of that time stands today, -1 for one that went. So a column that came or went since is no reason to refuse. One that went is there again only under its own heading.
 */
export function undoRows(t: Table, done: Done[], change: number, since: Past[] = []): (Table & { done: Done[] }) | Refused {
  const heads = since.flatMap((p) => p.rows.filter((d) => 'head' in d)), born = rowId(since[0]?.change ?? change, 0), all: Done[] = []; let at: Table = t, head = heads[0]?.was ?? t.head, cols = head.map((_, i) => i); const names = [...head]
  for (const d of heads) { const back = new Set<number>(); cols = cols.map((i, j) => { const p = i < 0 ? d.now.findIndex((c, n) => d.from[n]! < 0 && !back.has(n) && c === names[j]) : d.from.indexOf(i); back.add(p); if (p >= 0) names[j] = d.now[p]!; return p }) }
  for (const d of [...done].reverse()) {
    if ('head' in d) { const r = headBack(at, d, cols); if ('refused' in r) return r; at = r.t; cols = r.cols; head = d.was; all.push(...r.did); continue }
    const { id, was, now: then } = d, rows = [...at.rows], marks = [...at.marks], ids = [...at.ids], i = ids.indexOf(id), put = (r: string[], rest: string[] = []): string[] => at.head.map((_, n) => (cols.includes(n) ? r[cols.indexOf(n)]! : rest[n] ?? '')); at = { ...at, rows, marks, ids }
    if (!then) {
      const back = put(was!); if (i >= 0 || rows.some((r, n) => ids[n]! >= born && same(r, back))) continue      // somebody wrote it again since
      const n = Math.min(d.at ?? rows.length, rows.length); rows.splice(n, 0, back); marks.splice(n, 0, change); ids.splice(n, 0, id); all.push({ id, was: null, now: back }); continue
    }
    if (i < 0) { if (!was) continue; const near = nearest(rows, put(then)); return { refused: 'row_not_there', ...(near === undefined ? {} : { row: rows[near]!, mark: marks[near]!, id: ids[near]! }) } }      // one that came and went again is gone already
    const lost = was ? cols.flatMap((c, j) => (c < 0 && was[j] !== then[j] ? [head[j]!] : [])) : []; if (lost.length) return { refused: 'cell_changed', cells: lost }
    const row = rows[i]!, old = put(then, was ? row : []), next = was && put(was, row), moved = row.flatMap((c, j) => (c !== old[j] && (!next || old[j] !== next[j] && c !== next[j]) ? [j] : [])); if (moved.length) return { refused: 'cell_changed', row, mark: marks[i]!, id, cells: moved.map((j) => at.head[j]!), columns: moved }
    const to = next && row.map((c, j) => (old[j] === next[j] ? c : next[j]!)); if (to && same(row, to)) continue
    all.push({ id, was: row, now: to, ...(to ? {} : { at: i }) }); if (to) { rows[i] = to; marks[i] = change } else for (const x of [rows, marks, ids]) x.splice(i, 1)
  }
  return !at.rows.length || at.rows.some((r) => !r.some(Boolean)) ? { refused: 'empty' } : { head: at.head, rows: at.rows, marks: at.marks, ids: at.ids, done: all }
}
function headBack(t: Table, d: Extract<Done, { head: true }>, cols: number[]): { t: Table; cols: number[]; did: Done[] } | Refused {
  const still = (p: number): boolean => cols[p]! >= 0 && t.head[cols[p]!] === d.now[p], did = (head: string[], from: number[]): Done[] => [{ head: true, was: t.head, now: head, from }], all = t.head.map((_, i) => i)
  if (d.was.length === d.now.length) {
    const moved = d.now.map((_, p) => p).filter((p) => d.was[p] !== d.now[p]), other = moved.filter((p) => !still(p)); if (other.length) return { refused: 'cell_changed', row: t.head, cells: other.map((p) => d.now[p]!) }
    const head = t.head.map((c, i) => (moved.includes(cols.indexOf(i)) ? d.was[cols.indexOf(i)]! : c)); return { t: { ...t, head }, cols, did: did(head, all) }
  }
  const came = d.from.flatMap((f, p) => (f < 0 && cols[p]! >= 0 ? [p] : [])), before = d.was.map((_, j) => d.from.indexOf(j))
  if (came.length || d.from.includes(-1)) {      // a column came: it goes again, as long as nobody gave it another name or wrote anything into it
    const other = came.filter((p) => !still(p)), filled = came.filter((p) => t.rows.some((x) => x[cols[p]!])); if (other.length || filled.length) return { refused: 'cell_changed', row: other.length ? t.head : t.rows.find((x) => filled.some((p) => x[cols[p]!]))!, cells: [...new Set([...other, ...filled])].map((p) => t.head[cols[p]!]!) }
    const stay = all.filter((i) => !came.some((p) => cols[p] === i)); return { t: { ...t, head: stay.map((i) => t.head[i]!), rows: t.rows.map((x) => stay.map((i) => x[i]!)) }, cols: before.map((p) => stay.indexOf(cols[p]!)), did: came.length ? did(stay.map((i) => t.head[i]!), stay) : [] }
  }
  const from = [...all], now: number[] = []      // each column that went comes back to the right of the one that stood before it
  for (const p of before) { const at = p >= 0 ? cols[p]! : -2 - now.length; if (p < 0) from.splice(from.indexOf(now.findLast((x) => x !== -1) ?? -1) + 1, 0, at); now.push(at) }
  const left = before.flatMap((p, j) => (p < 0 ? [j] : [])), rows = t.rows.map((x) => from.map((i) => (i < 0 ? '' : x[i]!))), head = from.map((i) => (i < 0 ? d.was[-2 - i]! : t.head[i]!))
  for (const g of d.gone ?? []) { const row = rows[t.ids.indexOf(g.id)]; if (row) left.forEach((j, n) => { row[from.indexOf(-2 - j)] = g.cells[n]! }) }      // a row that went since has no place for it
  return { t: { ...t, head, rows }, cols: now.map((i) => from.indexOf(i)), did: did(head, from.map((i) => Math.max(i, -1))) }
}
/** What was put into one cell of a row, the latest first: by which of the changes, and what stood there before. It ends where more is not kept. */
export function* pastOf(id: number, column: number, all: Step[]): Generator<{ change: number; was: string }> {
  for (const s of all) if (s.id === id && s.was && s.now && s.was[column] !== s.now[column]) yield { change: s.change, was: s.was[column]! }
}
/** Which rows went, and which headings with anything under them. */
export const goneOf = (done: Done[]): { rows: number[]; columns: string[] } => ({
  rows: done.flatMap((d) => ('head' in d || d.now || !d.was ? [] : [d.id])),
  columns: done.flatMap((d) => ('head' in d ? d.was.filter((_, j) => !d.from.includes(j)).filter((_, n) => d.gone?.some((g) => g.cells[n])) : [])),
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
/** How many parts a reader counts: a title over all of it is none. */
export const partsOf = (body: string): number => { const all = sections(body), top = all.filter((s) => /^#[ \t]/.test(s.text)); return all.length - Number(all.length > 1 && top.length === 1 && top[0] === all[0]) }
/** The marks of the sections that are as they were; the others get this change. */
function carried(before: Text, body: string, change: number): number[] {
  const old = sections(before.body).map((s, i) => [s.text, before.marks[i] ?? change] as const)
  return sections(body).map(({ text }) => { const i = old.findIndex(([x]) => x === text); return i < 0 ? change : old.splice(i, 1)[0]![1] })
}
const count = (all: string, some: string): number => { let n = 0; for (let i = all.indexOf(some); i >= 0 && n < 2; i = all.indexOf(some, i + 1)) n++; return n }
/**
 * Done already, by the same call before or by somebody else: `now` is there, and `old` nowhere beside it. Where `now` holds `old`, a passage was added to it, and it still stands there.
 * Otherwise the record has to show this very change: the same words may stand elsewhere, while this passage says something else by now.
 */
const stands = (body: string, old: string, now: string, past: Passage[]): boolean => !!now.trim() && old !== now && (now.includes(old) || past.some((p) => count(p.was, old) === 1 && p.was.replace(old, () => now) === p.now)) && count(body, now) === 1 && !body.replace(now, () => '\0').includes(old)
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
/** `past`: what was changed here before, as far as it is kept. */
export function applyText(t: Text, edits: Edit[], change: number, own: number | null = null, past: Passage[] = []): (Text & { done: Passage[] }) | Refused {
  let body = t.body; const done: Passage[] = []
  for (const [edit, e] of edits.entries()) {
    let old = clean(e.old), now = clean(e.new); if (old.trim() && !body.includes(old)) { old = old.trim(); now = now.trim() }
    if (!old.trim()) {
      const more = now.trim(); if (!more) return { refused: 'empty', edit }
      if (own !== null && body.trimEnd().endsWith(`\n${more}`) && t.marks.at(-1) === own) continue
      const base = body.trimEnd(), next = `${base}\n\n${more}\n`; done.push(around(body, base.length, body.slice(base.length), next.slice(base.length))); body = next; continue
    }
    const n = count(body, old); if (stands(body, old, now, past)) continue; if (n !== 1) { return { refused: n ? 'passage_twice' : 'passage_not_there', edit } }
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
