/**
 * Which row a change means. Random histories of several people beside a plain model in which every row and every column has an identity that nobody in the history sees: whoever reads a row, changes it or takes a change back means this one and no other.
 * Names and values are so few that rows often read alike. HISTORIES and SEED run more of them: HISTORIES=60000 node --test tests/unit/table-rows.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { applyRows, rowId, undoRows, type Done, type Edit, type Past, type Table } from '#domain/assets/table.ts'

const ROUNDS = Number(process.env['HISTORIES'] ?? 1500), line = (r: string[]): string => r.join(',')
let seed = Number(process.env['SEED'] ?? 7); const rnd = (n: number): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % n }, pick = <X>(all: X[]): X => all[rnd(all.length)]!

/** A row of the model: `cells` by the column they stand in. Columns are numbers, and `heads` says what each is called. */
interface Row { uid: number; cells: Map<number, string> }
interface Seen { cols: number[]; rows: { uid: number; text: string[] }[]; at: number }
type Effect = { uid: number; was: Map<number, string> | null; now: Map<number, string> | null } | { cols: number[]; gone: Map<number, Map<number, string>> }

class Model {
  cols = [0, 1, 2]; names = new Map([[0, 'A'], [1, 'B'], [2, 'C']]); rows: Row[] = []; next = 100
  /** What each row ever read like, in columns and words, and from which change on. */
  ever: { uid: number; cols: string; text: string; cells: Map<number, string>; at: number }[] = []
  text = (r: Row): string[] => this.cols.map((c) => r.cells.get(c) ?? '')
  head = (): string[] => this.cols.map((c) => this.names.get(c)!)
  note(at: number): void { for (const r of this.rows) { const x = { uid: r.uid, cols: line(this.cols.map(String)), text: line(this.text(r)), cells: new Map(r.cells) }, last = this.ever.findLast((e) => e.uid === r.uid); if (!last || last.cols !== x.cols || last.text !== x.text) this.ever.push({ ...x, at }) } }
  see = (at: number): Seen => ({ cols: [...this.cols], rows: this.rows.map((r) => ({ uid: r.uid, text: this.text(r) })), at })
  row = (uid: number): Row | undefined => this.rows.find((r) => r.uid === uid)
}
/** `sent`: word for word what was sent, and with how many columns. `all`: and every one of these did something. `effect`: of a single edit; of several `before` has the rows as they were. */
interface Did { by: number; change: number; sent?: Edit[]; all?: boolean; cols: number; effect?: Effect; before?: Row[]; undoes?: number }
const tally = { done: 0, refused: 0, merged: 0, twice: 0, undone: 0, named: 0, alike: 0, several: 0, moved: 0 }

function history(): void {
  const m = new Model(), names = ['x', 'y', 'z'].slice(0, 1 + rnd(3)), trail: string[] = []
  for (let n = 1 + rnd(4); n > 0; n--) m.rows.push({ uid: m.next++, cells: new Map([[0, pick([...names, ''])], [1, pick(['a', 'b', ''])], [2, pick(['1', '2'])]]) })
  let t: Table = { head: m.head(), rows: m.rows.map(m.text), marks: m.rows.map(() => 1), ids: m.rows.map((_, n) => rowId(1, n)) }, change = 1
  const uids = new Map(t.ids.map((id, n) => [id, m.rows[n]!.uid])), log: (Past & { by: number })[] = [], did: Did[] = [], seen: Seen[] = []; m.note(1); for (let p = 0; p < 3; p++) seen.push(m.see(1))
  const say = (why: string): string => `${why}\n${trail.join('\n')}`, same = (): void => {
    assert.deepEqual(t.head, m.head(), say('headings')); assert.deepEqual(t.rows.map((r, n) => `${uids.get(t.ids[n]!)}:${line(r)}`).sort(), m.rows.map((r) => `${r.uid}:${line(m.text(r))}`).sort(), say('rows'))
  }
  const past = (p: number): Past[] => log.map(({ by, ...x }) => ({ ...x, mine: by === p }))
  const keep = (p: number, x: Table & { done: Done[] }, sent: Edit[] | undefined, cols: number, effect: Effect | undefined, undoes?: number, more: Partial<Did> = {}): void => { change++; t = { head: x.head, rows: x.rows, marks: x.marks, ids: x.ids }; log.push({ by: p, change, rows: JSON.parse(JSON.stringify(x.done)), ...(undoes ? { undoes } : {}) }); did.push({ by: p, change, ...(sent ? { sent } : {}), cols, ...(effect ? { effect } : {}), ...(undoes ? { undoes } : {}), ...more }); m.note(change); tally.done++; same() }
  const again = (p: number, e: Edit): boolean => { const d = did.findLast((d) => d.by === p); return !!d && (d.cols !== m.cols.length || !!d.sent?.some((x) => x.old === e.old && x.new === e.new)) }
  const taken = (c: number): boolean => { let n = 0; for (let b = did.findLast((d) => d.undoes === c); b; b = did.findLast((d) => d.undoes === b!.change)) n++; return n % 2 === 1 }

  /** One edit of a row as somebody read it, perhaps long ago. */
  const edit = (p: number): void => {
    const s = seen[p]!, r = pick(s.rows); if (!r) return
    const k = rnd(s.cols.length), now = rnd(4) ? r.text.map((c, i) => (i === k ? pick([...(i ? ['a', 'b', '1', '2', ''] : names)]) : c)) : null, e: Edit = { old: line(r.text), new: now ? line(now) : '' }; if (now && (line(now) === e.old || !now.some(Boolean)) || !r.text.some(Boolean)) return
    const x = applyRows(t, [e], change + 1, past(p)), before = m.rows.map((a) => a.uid); trail.push(`${p} ${e.old} -> ${e.new || 'gone'} (meant ${r.uid}, read at ${s.at}) => ${JSON.stringify('refused' in x ? x : { done: x.done, again: x.again, others: x.others })}`)
    // Read while another column stood there, and as many of them: nothing in what is sent tells so, and it is taken as if it had been read under the headings of today.
    const sameCols = line(s.cols.map(String)) === line(m.cols.map(String)), meant = m.row(r.uid), cells = now ? r.text.flatMap((c, i) => (c !== now[i] ? [s.cols[i]!] : [])) : s.cols
    const alikes = new Set(m.ever.filter((a) => a.text === e.old || line(m.cols.map((c) => a.cells.get(c) ?? '')) === e.old).map((a) => a.uid))
    if ('refused' in x) {
      tally.refused++; if (x.refused === 'cells' || x.refused === 'empty') return
      if (x.refused === 'row_not_there') { assert.ok(!sameCols || !meant || alikes.size > 1 || !m.ever.some((a) => a.uid === r.uid && a.text === e.old && a.cols === line(m.cols.map(String))), say('a row that only one can be is not found')); assert.ok(x.row || !t.rows.some((a) => a.some((c) => c && r.text.includes(c))), say('the nearest')) }
      if (x.refused === 'cell_changed' && sameCols && meant && alikes.size === 1) assert.ok(cells.some((c) => (meant.cells.get(c) ?? '') !== r.text[s.cols.indexOf(c)]), say('nobody changed it'))
      return
    }
    if (!x.done.length) { if (x.again) { assert.ok(again(p, e), say('it is no repeat')); return } assert.ok(!sameCols || again(p, e) || (now ? m.rows.some((a) => line(m.text(a)) === e.new) || meant && cells.every((c) => (meant.cells.get(c) ?? '') === now[s.cols.indexOf(c)]) : !meant && !m.rows.some((a) => line(m.text(a)) === e.old)), say('it says that it is so')); return }
    const d = x.done[0] as Extract<Done, { id: number }>, hit = uids.get(d.id)!; assert.ok(x.done.length === 1 && before.includes(hit), say('one row'))
    if (hit !== r.uid) {      // only one that reads so at this moment, and if the other one is still there under this name, the answer has it
      const it = m.row(hit)!; assert.ok(!sameCols || line(m.text(it)) === e.old, say('another row was hit')); tally.alike++
      const both = m.ever.some((a) => a.uid === hit && a.text === e.old && a.at <= s.at) || meant && line(m.text(meant)) === e.old
      if (!both && meant && sameCols && m.text(meant)[0] && m.text(meant)[0] === m.text(it)[0]) { assert.ok(x.others.some((id) => uids.get(id) === r.uid), say('the other one is not named')); tally.named++ }
    } else if (line(m.text(m.row(hit)!)) !== e.old) tally.merged++
    const it = m.row(hit)!, old = new Map(it.cells), at = m.cols
    if (now) r.text.forEach((c, i) => { if (c !== now[i]) it.cells.set(at[i]!, now[i]!) }); else m.rows = m.rows.filter((a) => a !== it)
    keep(p, x, [e], at.length, { uid: hit, was: old, now: now && new Map(it.cells) })
  }
  /** Several edits of one call, all read before it. What one of them wrote reads like the row of another often enough, and is never taken for it. */
  const several = (p: number): void => {
    const s = seen[p]!, rest = [...s.rows], all: { e: Edit; uid: number }[] = []; if (line(s.cols.map(String)) !== line(m.cols.map(String))) return
    for (let n = 2 + rnd(2); n > 0 && rest.length; n--) { const r = rest.splice(rnd(rest.length), 1)[0]!, k = rnd(s.cols.length), now = rnd(4) ? r.text.map((c, i) => (i === k ? pick([...(i ? ['a', 'b', '1', '2'] : names)]) : c)) : []; if (r.text.some(Boolean) && line(now) !== line(r.text)) all.push({ e: { old: line(r.text), new: line(now) }, uid: r.uid }) }
    const sent = all.map((a) => a.e), was = new Map(m.rows.map((r) => [r.uid, line(m.text(r))])), before = m.rows.map((r) => ({ uid: r.uid, cells: new Map(r.cells) })), x = applyRows(t, sent, change + 1, past(p))
    trail.push(`${p} ${all.map(({ e, uid }) => `${e.old} -> ${e.new || 'gone'} (meant ${uid})`).join('; ')} => ${JSON.stringify('refused' in x ? x : { done: x.done, again: x.again, others: x.others })}`); if ('refused' in x) { tally.refused++; return } if (!x.done.length) return
    const asked = (d: Extract<Done, { id: number }>, e: Edit): boolean => { const old = e.old.split(','), now = e.new.split(','); return e.old === line(d.read ?? d.was!) && (d.now ? !!e.new && d.now.every((c, i) => (old[i] === now[i] ? c === d.was![i] : c === now[i])) : !e.new) }
    let k = 0; for (const d of x.done as Extract<Done, { id: number }>[]) {
      while (k < all.length && !asked(d, all[k]!.e)) k++
      const { e, uid } = all[k++] ?? assert.fail(say('a step that nobody asked for')), hit = uids.get(d.id)!, it = m.row(hit)!; if (hit !== uid) { assert.equal(was.get(hit), e.old, say('a row that did not read so before the call')); tally.moved++ }
      if (d.now) { const old = e.old.split(','); e.new.split(',').forEach((c, i) => { if (c !== old[i]) it.cells.set(m.cols[i]!, c) }) } else m.rows = m.rows.filter((r) => r !== it)
    }
    tally.several++; keep(p, x, sent, m.cols.length, undefined, undefined, { before, all: x.done.length === all.length })
  }
  const add = (p: number): void => {
    const s = seen[p]!; if (s.cols.length !== m.cols.length) return
    const text = m.cols.map((_, i) => (i ? pick(['a', 'b', '1']) : pick(names))), e = { old: '', new: line(text) }, x = applyRows(t, [e], change + 1, past(p)); trail.push(`${p} + ${line(text)} => ${JSON.stringify(x)}`); assert.ok(!('refused' in x), say('an addition'))
    if ('refused' in x) return; if (!x.done.length) { assert.ok(x.again ? again(p, e) : m.rows.some((r) => line(m.text(r)) === line(text)), say('it says that it is there')); return }
    const row = { uid: m.next++, cells: new Map(m.cols.map((c, i) => [c, text[i]!])) }; m.rows.push(row); uids.set(x.ids.at(-1)!, row.uid); keep(p, x, [e], m.cols.length, { uid: row.uid, was: null, now: new Map(row.cells) })
  }
  const column = (p: number): void => {
    const less = m.cols.length > 2 && rnd(2), cols = less ? m.cols.toSpliced(1 + rnd(m.cols.length - 1), 1) : m.cols.length < 4 ? m.cols.toSpliced(1 + rnd(m.cols.length), 0, m.next++) : m.cols; if (cols === m.cols) return
    for (const c of cols) if (!m.names.has(c)) m.names.set(c, `H${c}`)
    const gone = new Map(m.cols.filter((c) => !cols.includes(c)).map((c) => [c, new Map(m.rows.map((r) => [r.uid, r.cells.get(c) ?? '']))])); if (m.rows.some((r) => !cols.some((c) => r.cells.get(c)))) return
    const e = { old: line(m.head()), new: line(cols.map((c) => m.names.get(c)!)) }, x = applyRows(t, [e], change + 1, past(p)); trail.push(`${p} ${e.old} => ${e.new}`); assert.ok(!('refused' in x), say('headings')); if ('refused' in x) return
    if (!x.done.length) { assert.ok(x.again && again(p, e), say('no repeat')); return }
    const was = m.cols; m.cols = cols; for (const r of m.rows) for (const c of gone.keys()) r.cells.delete(c); keep(p, x, [e], was.length, { cols: was, gone })
  }
  const undo = (p: number): void => {
    const d = pick(did); if (!d || taken(d.change)) return
    const at = log.findIndex((l) => l.change === d.change), x = undoRows(t, log[at]!.rows, change + 1, log.slice(at + 1)); trail.push(`${p} undo ${d.change} => ${JSON.stringify('refused' in x ? x : x.done)}`)
    if (d.before) {      // of several only a plain step back is followed
      if (at !== log.length - 1) { trail.pop(); return } assert.ok(!('refused' in x), say('taking back several')); if ('refused' in x) return
      const before = m.rows.map((r) => ({ uid: r.uid, cells: new Map(r.cells) })); m.rows = d.before.map((r) => ({ uid: r.uid, cells: new Map(r.cells) })); keep(p, x, undefined, m.cols.length, undefined, d.change, { before }); tally.undone++; return
    }
    const e = d.effect!; let want: (() => Effect) | 'refused' | 'nothing'
    if ('cols' in e) {
      const now = m.cols, came = now.filter((c) => !e.cols.includes(c)), back = e.cols.filter((c) => !now.includes(c))
      // What became of other columns since is another matter (table.test.ts); here only a plain step back is followed.
      if (at !== log.length - 1) { trail.pop(); return }
      want = () => { const gone = new Map(came.map((c) => [c, new Map(m.rows.map((r) => [r.uid, r.cells.get(c) ?? '']))])); m.cols = e.cols; for (const r of m.rows) { for (const c of back) r.cells.set(c, e.gone.get(c)?.get(r.uid) ?? ''); for (const c of came) r.cells.delete(c) } return { cols: now, gone } }
      if (came.some((c) => m.rows.some((r) => r.cells.get(c)))) want = 'refused'
    } else {
      const it = m.row(e.uid), get = (r: Map<number, string> | null, c: number): string => r?.get(c) ?? ''
      if (!e.now) { const again = m.rows.some((r) => m.ever.find((a) => a.uid === r.uid)!.at > d.change && m.cols.every((c) => get(r.cells, c) === get(e.was, c))); want = it || again ? 'nothing' : () => { m.rows.push({ uid: e.uid, cells: new Map(m.cols.map((c) => [c, get(e.was, c)])) }); return { uid: e.uid, was: null, now: e.was } } }
      else if (!e.was) want = !it ? 'nothing' : m.cols.some((c) => get(it.cells, c) !== get(e.now, c)) ? 'refused' : () => { m.rows = m.rows.filter((r) => r !== it); return { uid: e.uid, was: e.now, now: null } }
      else {
        const moved = [...new Set([...e.was.keys(), ...e.now.keys()])].filter((c) => get(e.was, c) !== get(e.now, c))
        want = !it || moved.some((c) => !m.cols.includes(c) || ![get(e.was, c), get(e.now, c)].includes(get(it.cells, c))) ? 'refused' : moved.every((c) => get(it.cells, c) === get(e.was, c)) ? 'nothing' : () => { const old = new Map(it.cells); for (const c of moved) it.cells.set(c, get(e.was, c)); return { uid: e.uid, was: old, now: new Map(it.cells) } }
      }
    }
    if ('refused' in x) { tally.refused++; if (x.refused !== 'empty') assert.equal(want, 'refused', say('taking back was refused')); return }
    assert.equal(x.done.length ? 'done' : 'nothing', typeof want === 'function' ? 'done' : want, say('taking back')); if (typeof want !== 'function') return
    const cols = m.cols.length, effect = want(); keep(p, x, undefined, cols, effect, d.change); tally.undone++
  }
  /** The answer was lost, and the same is sent again, whatever others did meanwhile. */
  const resend = (p: number): void => {
    const d = did.findLast((a) => a.by === p), e = d?.sent; if (!d || !e || d.before && !d.all || !(d.effect && 'cols' in d.effect) && d.cols !== m.cols.length) return
    const x = applyRows(t, e, change + 1, past(p)); trail.push(`${p} again ${JSON.stringify(e)} => ${JSON.stringify('refused' in x ? x : { done: x.done, again: x.again })}`); tally.twice++; if (!('refused' in x)) assert.deepEqual(x.done, [], say('done twice'))
  }
  for (let k = 0; k < 14; k++) {
    const p = rnd(3); if (!rnd(3)) seen[p] = m.see(change)
    ;[edit, edit, edit, edit, add, several, several, column, undo, undo, resend, resend][rnd(rnd(3) ? 12 : 7)]!(p)
    same()
  }
}

test('no history of changes, repeats and steps back hits a row that is not the one that was read', () => {
  for (let n = 0; n < ROUNDS; n++) history()
  assert.ok(tally.done > ROUNDS * 3 && tally.merged > ROUNDS / 50 && tally.twice > ROUNDS / 10 && tally.undone > ROUNDS / 5 && tally.refused > ROUNDS / 10 && tally.named > 0 && tally.several > ROUNDS / 10 && tally.moved > 0, JSON.stringify(tally))
  if (process.env['HISTORIES']) console.log(JSON.stringify(tally))
})
