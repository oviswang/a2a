/**
 * Whole tables and long texts that colleagues work by: how they are read, written, changed and changed back. Nothing here knows of people or of a database.
 * A row is found as a row and compared cell by cell, never as a piece of text, so that two people who change two cells of one row both keep their change, and nobody ever hits another row by accident.
 * Taking back puts there again what stood there. Every step is done or none is.
 */
import { tidy } from '#contracts/content-checks.mjs'
import { parseCsv } from '../business/imports.ts'

export const MOST_ROWS = 300, MOST_COLUMNS = 60, MOST_CHARS = 15_000, MOST_EDITS = 50
export interface Edit { old: string; new: string }
/** `marks`: for each row, or each section of a text, the change that last touched it. */
export interface Table { head: string[]; rows: string[][]; marks: number[] }
export interface Text { body: string; marks: number[] }
/** What a change did, as it is kept for taking it back. `at`: where a row stood that went. `head`: to the row of headings; `from` says where each of the new ones stood, -1 for one that came, and `gone` what stood in a column that went, each beside the row it stood in. */
export type Done = { was: string[] | null; now: string[] | null; at?: number } | { head: true; was: string[]; now: string[]; from: number[]; gone?: { row: string[]; cells: string[] }[] }
export interface Passage { was: string; now: string }
export type Rule = 'cells' | 'row_not_there' | 'cell_changed' | 'columns' | 'passage_not_there' | 'passage_twice' | 'empty'
/** `edit`: which of them, from 0. `row`: the nearest row as it is now. `cells`: the headings of those that are not as they were read, and `columns` their places in that row. `expected`: how many cells a row has. */
export interface Refused { refused: Rule; edit?: number; row?: string[]; mark?: number; cells?: string[]; columns?: number[]; expected?: number }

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
/** The places in `all` of each of `some`, in this order. Nothing where one is missing, or where two of one name leave open which is meant. */
function within(some: string[], all: string[]): number[] | undefined {
  const places = (from: string[], to: string[]): number[] => { let i = -1; return from.map((c) => (i = to.indexOf(c, i + 1))) }, first = places(some, all), last = places(some.toReversed(), all.toReversed()).map((i) => all.length - 1 - i).reverse()
  return first.every((i, k) => i >= 0 && i === last[k]) ? first : undefined
}

/** `change`: the number that this one gets. `own`: the last one of the same person, by which a repeated addition is known. `mine`: whether nobody but this person changed a cell since it held what was read: then there are no two opinions about it. */
export function applyRows(t: Table, edits: Edit[], change: number, own: number | null = null, mine: (row: string[], column: number, read: string) => boolean = () => false): (Table & { done: Done[] }) | Refused {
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
      if (h.from.length === before.length && h.from.every((f, i) => f === i)) { if (!same(before, head)) done.push({ head: true, was: before, now: head, from: h.from }); continue }
      const left = before.map((_, i) => i).filter((i) => !h.from.includes(i)), old = rows
      rows = rows.map((r) => h.from.map((f) => (f < 0 ? '' : r[f]!))); h.from.forEach((f, i) => { if (f < 0) added.push(i) })
      const gone = old.flatMap((r, i) => (left.some((f) => r[f]) ? [{ row: rows[i]!, cells: left.map((f) => r[f]!) }] : []))
      if (h.from[0] !== 0) unique = namesRows(rows)      // another column stands first now
      done.push({ head: true, was: before, now: head, from: h.from, ...(left.length ? { gone } : {}) }); continue
    }
    const now = e.new.trim() ? read(e.new) : null
    if (was === undefined || now === undefined || !was && !now || now && !now.some(Boolean)) { const r = rowOf((was === undefined ? e.old : e.new) || e.old, () => true); return no('cells', k, {}, r && nearest(rows, r)) }
    if (!was) {
      const there = rows.findIndex((r) => same(r, now!)); if (there >= 0 && (unique || marks[there] === own)) continue
      rows.push(now!); marks.push(change); done.push({ was: null, now: now! }); continue
    }
    let i = rows.findIndex((r) => same(r, was)); if (i < 0 && was[0] && namesRows(rows)) i = rows.findIndex((r) => r[0] === was[0])
    if (i < 0) { if (now && rows.some((r) => same(r, now))) continue; return no('row_not_there', k, {}, nearest(rows, was)) }
    const at = rows[i]!, moved = at.flatMap((c, j) => ((now ? was[j] !== now[j] && c !== was[j] && c !== now[j] : c !== was[j]) && !mine(at, j, was[j]!) ? [j] : []))
    if (moved.length) return no('cell_changed', k, { cells: moved.map((j) => head[j]!), columns: moved }, i)
    const next = now && at.map((c, j) => (was[j] === now[j] ? c : now[j]!))
    if (next && same(at, next)) continue
    if (next && !next.some(Boolean)) return no('cells', k, {}, i)
    done.push({ was: [...at], now: next, ...(next ? {} : { at: i }) }); if (next) { rows[i] = next; marks[i] = change } else { rows.splice(i, 1); marks.splice(i, 1) }
  }
  return !rows.length || rows.some((r) => !r.some(Boolean)) ? { refused: 'empty' } : { head, rows, marks, done }
}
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
export function undoRows(t: Table, done: Done[], change: number, since: Done[] = []): (Table & { done: Done[] }) | Refused {
  const heads = since.filter((d) => 'head' in d), all: Done[] = []; let at: Table = t, head = heads[0]?.was ?? t.head, cols = head.map((_, i) => i); const names = [...head]
  for (const d of heads) { const back = new Set<number>(); cols = cols.map((i, j) => { const p = i < 0 ? d.now.findIndex((c, n) => d.from[n]! < 0 && !back.has(n) && c === names[j]) : d.from.indexOf(i); back.add(p); if (p >= 0) names[j] = d.now[p]!; return p }) }
  for (const d of [...done].reverse()) {
    if ('head' in d) { const r = headBack(at, d, cols); if ('refused' in r) return r; at = r.t; cols = r.cols; head = d.was; all.push(...r.did); continue }
    const rows = [...at.rows], marks = [...at.marks], put = (r: string[], rest: string[] = []): string[] => at.head.map((_, i) => (cols.includes(i) ? r[cols.indexOf(i)]! : rest[i] ?? '')); at = { ...at, rows, marks }
    if (!d.now) {
      const again = since.reduce((n, x) => ('head' in x ? n : n + Number(!x.was && same(x.now!, d.was!)) - Number(!x.now && same(x.was!, d.was!))), 0); if (again > 0 && rows.some((r) => same(r, put(d.was!)))) continue      // somebody wrote it again since
      const i = Math.min(d.at ?? rows.length, rows.length); rows.splice(i, 0, put(d.was!)); marks.splice(i, 0, change); all.push({ was: null, now: rows[i]! }); continue
    }
    const then = d.now, was = d.was, twin = was ? -1 : rows.findLastIndex((r) => same(r, put(then))), i = twin < 0 ? find(at, then, cols) : twin; if (i < 0) { const near = nearest(rows, put(then)); return { refused: 'row_not_there', ...(near === undefined ? {} : { row: rows[near]!, mark: marks[near]! }) } }
    const lost = was ? cols.flatMap((c, j) => (c < 0 && was[j] !== then[j] ? [head[j]!] : [])) : []; if (lost.length) return { refused: 'cell_changed', cells: lost }
    const row = rows[i]!, old = put(then, was ? row : []), next = was && put(was, row), moved = row.flatMap((c, j) => (c !== old[j] && (!next || old[j] !== next[j] && c !== next[j]) ? [j] : [])); if (moved.length) return { refused: 'cell_changed', row, mark: marks[i]!, cells: moved.map((j) => at.head[j]!), columns: moved }
    const to = next && row.map((c, j) => (old[j] === next[j] ? c : next[j]!)); if (to && same(row, to)) continue
    all.push({ was: row, now: to, ...(to ? {} : { at: i }) }); if (to) { rows[i] = to; marks[i] = change } else { rows.splice(i, 1); marks.splice(i, 1) }
  }
  return !at.rows.length || at.rows.some((r) => !r.some(Boolean)) ? { refused: 'empty' } : { ...at, done: all }
}
/** Where a row of that time stands now: by all its cells, or by the one that named it. */
function find(t: Table, r: string[], cols: number[], not: ReadonlySet<number> = new Set()): number {
  const i = t.rows.findIndex((x, n) => !not.has(n) && cols.every((c, j) => c < 0 || x[c] === r[j])), name = cols[0]!
  return i >= 0 || name < 0 || !r[0] || !namesRows(t.rows.map((x) => [x[name]!])) ? i : t.rows.findIndex((x) => x[name] === r[0])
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
  const left = before.flatMap((p, j) => (p < 0 ? [j] : [])), rows = t.rows.map((x) => from.map((i) => (i < 0 ? '' : x[i]!))), taken = new Set<number>(), head = from.map((i) => (i < 0 ? d.was[-2 - i]! : t.head[i]!))
  for (const g of d.gone ?? []) {
    const i = find(t, g.row, cols, taken); if (i < 0) { if (namesRows(t.rows)) continue; return { refused: 'row_not_there', row: g.row } }      // a row that went since has no place for it; among rows without a name nobody can tell
    taken.add(i); left.forEach((j, n) => { rows[i]![from.indexOf(-2 - j)] = g.cells[n]! })
  }
  return { t: { ...t, head, rows }, cols: now.map((i) => from.indexOf(i)), did: did(head, from.map((i) => Math.max(i, -1))) }
}
/** What was put into one cell of a row, the latest first: by which of the changes, and what stood there before. It ends where more is not kept. `changes`: the newest first. */
export function* pastOf(row: string[], column: number, changes: { change: number; rows: Done[] }[]): Generator<{ change: number; was: string }> {
  for (const { change, rows } of changes) for (const d of [...rows].reverse()) {
    if ('head' in d) { if (d.from[column]! < 0) return; const r = row, left = d.was.flatMap((_, j) => (d.from.includes(j) ? [] : [j])), gone = d.gone?.find((g) => same(g.row, r))?.cells; column = d.from[column]!; row = d.was.map((_, j) => (d.from.includes(j) ? r[d.from.indexOf(j)]! : gone?.[left.indexOf(j)] ?? '')) }
    else if (d.was && d.now && same(d.now, row)) { if (d.was[column] !== row[column]) yield { change, was: d.was[column]! }; row = d.was }
  }
}
/** Which of them last put there what stands there now. */
export const changeOf = (row: string[], column: number, changes: { change: number; rows: Done[] }[]): number | undefined => pastOf(row, column, changes).next().value?.change
/** Which rows went, and which headings with anything under them. */
export const goneOf = (done: Done[]): { rows: string[][]; columns: string[] } => ({
  rows: done.flatMap((d) => ('head' in d || d.now || !d.was ? [] : [d.was])),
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
