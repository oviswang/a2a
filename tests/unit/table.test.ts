/** Tables and long texts as such: read, written, changed cell by cell, and changed back. All content is made up. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseCsv } from '#domain/business/imports.ts'
import { applyRows, applyText, goneOf, pastOf, readTable, readText, rowId, sections, steps, undoRows, undoText, writeTable, type Done, type Edit, type Past, type Refused, type Table } from '#domain/assets/table.ts'

const T = (head: string[], ...rows: string[][]): Table => ({ head, rows, marks: rows.map(() => 1), ids: rows.map((_, n) => rowId(1, n)) })
/** What was done after it, as the record gives it. */
const since = (...rows: Done[]): Past[] => [{ change: 3, rows }]
const good = <X extends object>(x: X | Refused): X => { assert.ok(!('refused' in x), JSON.stringify(x)); return x as X }
const no = (x: object): Refused => { assert.ok('refused' in x, JSON.stringify(x)); return x as Refused }
const go = (t: Table, ...edits: [string, string][]) => applyRows(t, edits.map(([old, now]): Edit => ({ old, new: now })), 2)
const cups = T(['号', '品名', '价'], ['1', '杯子', '5'], ['11', '杯子', '5']), parts = T(['编号', '规格', '库位'], ['J033', '6×40', 'D4'], ['J034', '8×40', 'A1']), week = T(['日期', '做什么'], ['周一', 'A'], ['周一', 'B'])

test('a row is found as a row, never as a piece of text', () => {
  assert.deepEqual(good(go(cups, ['1,杯子,5', '1,杯子,6'])).rows, [['1', '杯子', '6'], ['11', '杯子', '5']])
  const gone = no(go(T(cups.head, ['11', '杯子', '5']), ['1,杯子,5', '1,杯子,6'])); assert.equal(gone.refused, 'row_not_there'); assert.deepEqual(gone.row, ['11', '杯子', '5'], 'the nearest one is named')
})

test('what a colleague changed in another cell of the row stays; the very same cell is refused and named', () => {
  const r = good(go(parts, ['J033,6×40,B2', 'J033,8×30,B2'])); assert.deepEqual(r.rows[0], ['J033', '8×30', 'D4']); assert.deepEqual(r.marks, [2, 1])
  const x = no(go(parts, ['J033,6×40,B2', 'J033,6×40,C1'])); assert.deepEqual([x.refused, x.edit, x.row, x.cells], ['cell_changed', 0, ['J033', '6×40', 'D4'], ['库位']])
  // Both wanted the same: there is nothing to speak about.
  assert.deepEqual(good(go(parts, ['J033,6×40,B2', 'J033,6×40,D4'])).done, [])
})

test('a row may be written with commas, tabs or as a line of a Markdown table', () => {
  for (const [old, now] of [['| J033 | 6×40 | D4 |', '| J033 | 6×40 | C1 |'], ['J033\t6×40\tD4', 'J033\t6×40\tC1'], ['J033, 6×40, D4', '"J033","6×40","C1"\n']] as const) assert.equal(good(go(parts, [old, now])).rows[0]![2], 'C1')
  // It is read in the form it shows, whatever number of cells another one would give.
  assert.deepEqual(good(go(parts, ['', 'J035\t红, 大, 圆\tA1'])).rows[2], ['J035', '红, 大, 圆', 'A1']); assert.deepEqual(good(go(T(['编号', '说明'], ['1', 'x']), ['', 'A3\t白, 小'])).rows[1], ['A3', '白, 小'])
  assert.equal(no(go(parts, ['', 'J035,大,|边|,x'])).refused, 'cells'); assert.deepEqual(good(go(T(['编号'], ['红']), ['编号', '编号,丙'])).head, ['编号', '丙']); assert.deepEqual(good(go(T(['编号'], ['红']), ['', '大, 小'])).rows[1], ['大, 小'])
  assert.deepEqual(no(go(parts, ['J033,6×40', 'J033,6×41'])), { refused: 'cells', edit: 0, expected: 3, row: ['J033', '6×40', 'D4'], mark: 1, id: 1000 })
  assert.equal(no(go(parts, ['', 'J035,6"×40,A1'])).refused, 'cells', 'a quotation mark inside has to be quoted'); assert.equal(good(go(parts, ['', 'J035,"6""×40",A1'])).rows[2]![1], '6"×40')
})

test('taking back is the same the other way round, also after somebody changed another cell, and stops where the same cell moved', () => {
  const r = good(go(parts, ['J033,6×40,D4', 'J033,6×40,C1'])), later = good(applyRows(r, [{ old: 'J033,6×40,C1', new: 'J033,7×40,C1' }], 3))
  assert.deepEqual(good(undoRows(later, r.done, 4)).rows[0], ['J033', '7×40', 'D4'])
  assert.equal(no(undoRows(good(applyRows(r, [{ old: 'J033,6×40,C1', new: 'J033,6×40,E5' }], 3)), r.done, 4)).refused, 'cell_changed')
  const cut = good(go(parts, ['J033,6×40,D4', ''])); assert.deepEqual(good(undoRows(cut, cut.done, 3)).rows, parts.rows, 'the row comes back where it stood')
  const more = good(go(parts, ['', 'J035,9×40,A2'], ['J034,8×40,A1', 'J034,8×40,A3'])); assert.deepEqual(good(undoRows(more, more.done, 3)).rows, parts.rows)
  const again = good(undoRows(more, more.done, 3)); assert.deepEqual(good(undoRows(again, again.done, 4)).rows.sort(), more.rows.sort(), 'and a step back can be taken back')
})

test('a row goes only as it is now, the same addition twice is one, and a second row of one name is ordinary', () => {
  assert.equal(no(go(parts, ['J033,6×40,B2', ''])).refused, 'cell_changed'); assert.deepEqual(good(go(parts, ['', 'J034,8×40,A1'])).done, [])
  const size = good(go(parts, ['', 'J034,9×40,A1'])); assert.equal(size.rows.length, 3); assert.equal(good(go(parts, ['J033,6×40,D4', 'J034,6×40,D4'])).rows[0]![0], 'J034')
  // From then on no first cell says which row is meant: what was read wrong is refused, and nothing else is hit.
  assert.equal(no(applyRows(size, [{ old: 'J034,9×40,B7', new: 'J034,9×40,C1' }], 3)).refused, 'row_not_there'); assert.equal(no(go(parts, ['', 'J034,9×40,A1'], ['J034,9×40,B7', ''])).refused, 'row_not_there')
  // Repeated after a lost answer.
  const once = good(go(parts, ['J033,6×40,D4', 'K1,6×40,D4'])); assert.deepEqual(good(applyRows(once, [{ old: 'J033,6×40,D4', new: 'K1,6×40,D4' }], 3)).done, [])
  const list = good(applyRows(week, [{ old: '', new: '周一,C' }, { old: '', new: '周一,C' }], 2)); assert.equal(list.rows.length, 4, 'two of the same in one call are meant')
  assert.deepEqual(good(applyRows(list, [{ old: '', new: '周一,C' }], 3, [{ change: 2, rows: list.done, mine: true }])).done, []); assert.equal(good(applyRows(list, [{ old: '', new: '周一,C' }], 3, [{ change: 2, rows: list.done }])).rows.length, 5)
  assert.equal(no(go(T(['a', 'b'], ['1', '2']), ['1,2', ''])).refused, 'empty')
})

test('which row an edit means: the one that reads so now, else the one that ever did, else the one that ever had the name', () => {
  const sizes = T(['品名', '规格', '价'], ['纸箱', '大号', '7'], ['纸箱', '小号', '6']), [big, small] = sizes.ids as [number, number], edit = (t: Table, past: Past[], old: string, now: string) => applyRows(t, [{ old, new: now }], 9, past)
  const was: Past[] = [{ change: 2, rows: [{ id: big, was: ['纸箱', '大号', '5'], now: ['纸箱', '大号', '7'] }] }]
  assert.deepEqual(good(edit(sizes, was, '纸箱,大号,5', '纸箱,特大,5')).rows[0], ['纸箱', '特大', '7'])
  // Nobody knows any more how it read then. With two of the name nobody guesses, with one there is no other.
  const x = no(edit(sizes, [], '纸箱,大号,5', '纸箱,特大,5')); assert.deepEqual([x.refused, x.row, x.id], ['row_not_there', ['纸箱', '大号', '7'], big])
  const one: Table = { ...sizes, rows: [sizes.rows[1]!], marks: [1], ids: [small] }; assert.deepEqual(good(edit(one, [], '纸箱,小号,5', '纸箱,中号,5')).rows, [['纸箱', '中号', '6']])
  // Unless the record still knows of another one that is gone.
  assert.equal(no(edit(one, [{ change: 2, rows: [{ id: big, was: ['纸箱', '大号', '7'], now: null, at: 0 }] }], '纸箱,小号,5', '纸箱,中号,5')).refused, 'row_not_there')
  assert.equal(no(edit(one, [{ change: 2, rows: [{ id: big, was: ['纸箱', '大号', '7'], now: null, at: 0 }] }], '纸箱,大号,7', '纸箱,大号,8')).refused, 'row_not_there')
})

test('the edits of one call were read before it, so what one of them wrote is never taken for the row of another', () => {
  const t = T(['日期', '人', '备注'], ['周一', '小明', ''], ['周二', '小明', ''], ['周三', '小明', '']), on: [string, string][] = [['周一,小明,', '周二,小明,'], ['周二,小明,', '周三,小明,'], ['周三,小明,', '周四,小明,']]
  const r = good(go(t, ...on)); assert.deepEqual([r.rows.map((x) => x[0]), r.others], [['周二', '周三', '周四'], []], 'the order stays, and no other row is named')
  const past = (e: [string, string]): [Table, Past[]] => { const x = good(go(t, e)); return [x, [{ change: 2, rows: x.done }]] }, by = ([x, log]: [Table, Past[]], ...e: [string, string][]) => applyRows(x, e.map(([old, now]) => ({ old, new: now })), 3, log)
  assert.deepEqual(good(by(past(['周二,小明,', '周二,小明,带钥匙']), ...on)).rows, [['周二', '小明', ''], ['周三', '小明', '带钥匙'], ['周四', '小明', '']], 'the remark of a colleague moves along')
  assert.equal((by(past(['周二,小明,', '休息,小明,']), ...on) as Refused).refused, 'cell_changed', 'a colleague gave that row another name'); assert.deepEqual(good(by(past(['周二,小明,', '']), ...on)).rows.map((x) => x[0]), ['周二', '周四'], 'what a colleague took away stays away')
  assert.deepEqual(good(go(t, ['周一,小明,', '周日,小明,'], ['周日,小明,', '周日,小红,'])).rows[0], ['周日', '小红', ''], 'where nothing else reads so, it is the one just written')
})
test('whoever takes the last of two equal rows away hears that a colleague took the other one', () => {
  const t = T(['品名', '价'], ['纸箱', '6'], ['胶带', '4'], ['胶带', '4']), one = good(go(t, ['胶带,4', ''])), less = (x: Table, past: Past[], change = 3) => good(applyRows(x, [{ old: '胶带,4', new: '' }], change, past)), log = (more: Partial<Past>): Past[] => [{ change: 2, rows: one.done, ...more }]
  const r = less(one, log({})); assert.deepEqual([one.none, r.none, r.rows.length], [false, true, 1]); assert.equal(good(go(t, ['胶带,4', ''], ['胶带,4', ''])).none, false)
  assert.equal(less(one, log({ mine: true, old: true })).none, false, 'their own doing')
  const past = [...log({}), { change: 3, rows: r.done }], back = good(applyRows(r, [{ old: '', new: '胶带,4' }], 4, past)); assert.equal(back.done.length, 1); assert.equal(less(back, [...past, { change: 4, rows: back.done }], 5).none, false, 'written anew since')
})
test('the last change sent again does nothing, and written twice in one call it is meant', () => {
  const t = T(['品名', '数'], ['纸箱', '5'], ['纸箱', '5']), first = good(go(t, ['纸箱,5', '纸箱,6'])), mine: Past[] = [{ change: 2, rows: first.done, mine: true }], again = (edits: Edit[], past = mine) => good(applyRows(first, edits, 3, past)), e = { old: '纸箱,5', new: '纸箱,6' }
  const r = again([e]); assert.deepEqual([r.done, r.again, r.rows], [[], true, first.rows]); assert.deepEqual(again([e, e]).rows, [['纸箱', '6'], ['纸箱', '6']])
  assert.deepEqual(again([e], [{ ...mine[0]!, mine: false }]).rows, [['纸箱', '6'], ['纸箱', '6']], 'of a colleague it is a change of its own')
  assert.deepEqual(again([e], [{ ...mine[0]!, old: true }]).rows, [['纸箱', '6'], ['纸箱', '6']], 'and days later it is an order like any other')
  assert.deepEqual(good(go(t, ['纸箱,5', '纸箱,6'], ['纸箱,5', '纸箱,7'])).rows, [['纸箱', '6'], ['纸箱', '7']])
})

test('what was taken out comes back whatever stands there, once, and under no other heading', () => {
  const all = T(['供应商', '联系人'], ['东港', '陈'], ['东港', '王'], ['东港', '王'], ['南风', '周']), cut = good(go(all, ['东港,王', ''], ['东港,王', ''])); assert.deepEqual(good(undoRows(cut, cut.done, 3)).rows, all.rows)
  const named = good(go(all, ['东港,陈', '西港,陈'])); assert.deepEqual(good(undoRows(named, named.done, 3)).rows, all.rows)
  const one = good(go(parts, ['J033,6×40,D4', ''])), again = good(applyRows(one, [{ old: '', new: 'J033,6×40,D4' }], 3)); assert.deepEqual(good(undoRows(again, one.done, 4, since(...again.done))).done, [], 'somebody wrote it again since')
  // Two columns of one name went and came back: each has its own again.
  const two = T(['货', '数量', '数量'], ['杯', '5', '9']), cell = good(go(two, ['杯,5,9', '杯,5,8'])), less = good(applyRows(cell, [{ old: '货,数量,数量', new: '货' }], 3)), back = good(undoRows(less, less.done, 4)); assert.deepEqual(good(undoRows(back, cell.done, 5, since(...less.done, ...back.done))).rows, two.rows)
  const swap = good(applyRows(cell, [{ old: '货,数量,数量', new: '货' }, { old: '货', new: '货,库存' }], 3)); assert.deepEqual(no(undoRows(swap, cell.done, 4, since(...swap.done))).cells, ['数量'])
})

test('of random histories the changes taken back from the last to the first give the table of the beginning', () => {
  let seed = 11; const rnd = (n: number): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed >>> 8) % n }, line = (r: string[]): string => r.join(','), bag = (t: Table): string => JSON.stringify([t.head, t.rows.map(line).sort()]); let id = 0, undone = 0
  for (let round = 0; round < 1500; round++) {
    const first = T(['A', 'B', 'C'], ...Array.from({ length: 1 + rnd(4) }, () => [['x', 'y', `J${++id}`][rnd(3)]!, ['', 'a', 'b'][rnd(3)]!, ['', 'a'][rnd(2)]!])); let t: Table = first; const log: Past[] = []
    for (let k = 0; k < 6; k++) {
      const r = t.rows[rnd(t.rows.length)]!, col = rnd(t.head.length), e: Edit[] = [{ old: line(r), new: line(r.map((c, i) => (i === col ? `v${rnd(3)}` : c))) }, { old: '', new: line(t.head.map(() => ['x', 'y', 'a'][rnd(3)]!)) }, { old: line(r), new: '' }, { old: line(t.head), new: line(t.head.toSpliced(rnd(t.head.length + 1), 0, `H${++id}`)) }, { old: line(t.head), new: line(t.head.toSpliced(col, 1)) }]
      const x = applyRows(t, [e[rnd(5)]!], k + 2); if ('refused' in x || !x.done.length) continue; t = x; log.push({ change: k + 2, rows: x.done })
    }
    for (let c = log.length - 1; c >= 0; c--) { const x = good(undoRows(t, log[c]!.rows, 50 - c, log.slice(c + 1))); t = x; log.push({ change: 50 - c, rows: x.done }); undone++ }
    assert.equal(bag(t), bag(first), JSON.stringify(log))
  }
  assert.ok(undone > 3000)
})

test('rows that no first column names are found by all their cells', () => {
  assert.deepEqual(good(go(week, ['周一,B', '周一,C'])).rows[1], ['周一', 'C']); assert.equal(no(go(week, ['周一,X', '周一,C'])).refused, 'row_not_there')
  const gaps = T(['名', '量'], ['', '1'], ['', '2'], ['盐', '3']); assert.deepEqual(good(go(gaps, [',2', ',5'])).rows[1], ['', '5']); assert.equal(no(go(gaps, [',9', ',5'])).refused, 'row_not_there')
})

test('headings: renamed, a column more, a column less, never moved about', () => {
  assert.deepEqual(good(go(parts, ['编号,规格,库位', '编号,规格,位置'])).head, ['编号', '规格', '位置'])
  const more = good(go(parts, ['编号,规格,库位', '编号,规格,颜色,库位'], ['J033,6×40,D4', 'J033,6×40,红,D4'])); assert.deepEqual(more.rows, [['J033', '6×40', '红', 'D4'], ['J034', '8×40', '', 'A1']])
  assert.equal(good(undoRows(more, more.done, 3)).head.length, 3)
  const filled = good(applyRows(more, [{ old: 'J034,8×40,,A1', new: 'J034,8×40,蓝,A1' }], 3)), x = no(undoRows(filled, more.done, 4)); assert.deepEqual([x.refused, x.cells], ['cell_changed', ['颜色']])
  const less = good(go(parts, ['编号,规格,库位', '编号,库位'])); assert.deepEqual(less.rows[0], ['J033', 'D4']); assert.deepEqual(goneOf(less.done), { rows: [], columns: ['规格'] })
  const went = good(applyRows(less, [{ old: 'J034,A1', new: '' }, { old: 'J033,D4', new: 'J033,D5' }, { old: '', new: 'J040,C1' }], 3)); assert.deepEqual(good(undoRows(went, less.done, 4)).rows, [['J033', '6×40', 'D5'], ['J040', '', 'C1']])
  for (const now of ['规格,编号,库位', '编号,库位,规格', '编号,尺寸', '编号,颜色,规格', '']) assert.equal(no(go(parts, ['编号,规格,库位', now])).refused, 'columns', now)
  assert.deepEqual(no(go(parts, ['编号,规格,位置', '编号,规格,地方'])).cells, ['库位'])
  const own = good(go(T(['名', 'x'], ['a', '1'], ['b', '1']), ['名,x', 'x'])); assert.deepEqual(own.rows, [['1'], ['1']])
})

test('a cell is taken back whatever became of the other columns since, and stops only where its own went', () => {
  const one = good(go(parts, ['J033,6×40,D4', 'J033,6×40,C1'])), after = (...edits: [string, string][]) => { let t: Table = one; const all: Done[] = []; for (const [old, now] of edits) { const r = good(applyRows(t, [{ old, new: now }], 3)); t = r; all.push(...r.done) } return undoRows(t, one.done, 9, since(...all)) }
  const came = good(after(['编号,规格,库位', '产地,编号,规格,库位'], [',J033,6×40,C1', '东港,J033,7×40,C1'])); assert.deepEqual(came.rows, [['东港', 'J033', '7×40', 'D4'], ['', 'J034', '8×40', 'A1']])
  assert.deepEqual(good(after(['编号,规格,库位', '编号,库位'], ['编号,库位', '编号,位置'])).rows[0], ['J033', 'D4'])
  const went = no(after(['编号,规格,库位', '编号,规格'])); assert.deepEqual([went.refused, went.cells], ['cell_changed', ['库位']])
  assert.equal(no(after(['编号,规格,库位', '编号,规格,库位,产地'], ['J033,6×40,C1,', 'J033,6×40,C2,'])).refused, 'cell_changed')
  // A row that went comes back into the columns of today, and one that came goes only while nobody wrote more into it.
  const cut = good(go(parts, ['J033,6×40,D4', ''])), wide = good(applyRows(cut, [{ old: '编号,规格,库位', new: '编号,规格,颜色,库位' }], 3)); assert.deepEqual(good(undoRows(wide, cut.done, 4, since(...wide.done))).rows, [['J033', '6×40', '', 'D4'], ['J034', '8×40', '', 'A1']])
  const more = good(go(parts, ['', 'J035,9×40,A2'])), a = good(applyRows(more, [{ old: '编号,规格,库位', new: '编号,规格,颜色,库位' }], 3)), b = good(applyRows(a, [{ old: 'J035,9×40,,A2', new: 'J035,9×40,红,A2' }], 4)); assert.equal(good(undoRows(a, more.done, 5, since(...a.done))).rows.length, 2)
  assert.deepEqual(no(undoRows(b, more.done, 5, since(...a.done, ...b.done))).cells, ['颜色'])
  // The same for a column that came or went, beside another one since.
  const col = good(go(parts, ['编号,规格,库位', '编号,库位'])), next = good(applyRows(col, [{ old: '编号,库位', new: '编号,库位,产地' }], 3)); assert.deepEqual(good(undoRows(next, col.done, 4, since(...next.done))), { head: ['编号', '规格', '库位', '产地'], rows: [['J033', '6×40', 'D4', ''], ['J034', '8×40', 'A1', '']], marks: [1, 1], ids: [1000, 1001], done: [{ head: true, was: ['编号', '库位', '产地'], now: ['编号', '规格', '库位', '产地'], from: [0, -1, 1, 2] }] })
})

test('who changed a cell is told for that cell, not for its row', () => {
  const all: [string, string][] = [['J033,6×40,D4', 'J033,6×40,C1'], ['编号,规格,库位', '编号,颜色,规格,库位'], ['J033,,6×40,C1', 'J033,,7×40,C1'], ['J034,,8×40,A1', '']]; let t: Table = parts; const log: Past[] = []
  const changeOf = (id: number, column: number, past: Past[]): number | undefined => pastOf(id, column, steps(past, t.head)).next().value?.change
  for (const [k, [old, now]] of all.entries()) { const r = good(applyRows(t, [{ old, new: now }], k + 2)); t = r; log.push({ change: k + 2, rows: r.done }) }
  assert.deepEqual([0, 1, 2, 3].map((c) => changeOf(1000, c, log)), [undefined, undefined, 4, 2]); assert.equal(changeOf(1001, 2, log), undefined)
  // A row that went and came back was not changed by whoever brought it back.
  const again = good(applyRows(t, [{ old: '', new: 'J034,,8×40,A1' }], 6)); assert.equal(changeOf(again.ids[1]!, 3, [...log, { change: 6, rows: again.done }]), undefined)
})

test('of two columns with one heading nobody can say which one goes, until one gets another name', () => {
  const two = T(['货', '数量', '数量'], ['杯', '5', '9']); assert.equal(no(go(two, ['货,数量,数量', '货,数量'])).refused, 'columns'); assert.equal(no(go(T(['货', '数量'], ['杯', '5']), ['货,数量', '货,数量,数量'])).refused, 'columns')
  const r = good(go(two, ['货,数量,数量', '货,数量,到货'], ['货,数量,到货', '货,到货'])); assert.deepEqual(r.rows, [['杯', '9']]); assert.deepEqual(goneOf(r.done).columns, ['数量'])
  const both = good(go(two, ['货,数量,数量', '货'])); assert.deepEqual(goneOf(both.done).columns, ['数量', '数量']); assert.deepEqual(good(undoRows(both, both.done, 3)).rows, two.rows)
})

test('all of a call or nothing', () => { const before = structuredClone(parts); no(go(parts, ['J033,6×40,D4', 'J033,6×40,C1'], ['J099,1,1', ''])); assert.deepEqual(parts, before) })

test('reading: commas, tabs, Markdown; quotes, a line break in a cell, a mark at the beginning, rows of other lengths', () => {
  const want = { head: ['a', 'b'], rows: [['1', 'x, y'], ['2', 'line\nline']] }
  assert.deepEqual(readTable('\ufeffa,b\r\n1,"x, y"\r\n2,"line\r\nline"\r\n\r\n'), want); assert.deepEqual(readTable('a\tb\n1\tx, y\n2\t"line\nline"\n'), want)
  assert.deepEqual(readTable('| a | b |\n|---|:-:|\n| 1 | x \\| y |\n| 2 | |\n'), { head: ['a', 'b'], rows: [['1', 'x | y'], ['2', '']] })
  assert.deepEqual(readTable('a,b\n1,2\n,\n3,4'), { head: ['a', 'b'], rows: [['1', '2'], ['3', '4']] }, 'a row without a word is none')
  assert.deepEqual(readTable('a\tb\n1\t'), { head: ['a', 'b'], rows: [['1', '']] }); assert.deepEqual(readTable('a\tb\n6" pipe\t2'), { head: ['a', 'b'], rows: [['6" pipe', '2']] })
  assert.deepEqual(readTable('a,b\n1,2\n3,4,5'), { refused: 'cells', row: 2, cells: 3, expected: 2 }); assert.deepEqual(readTable('a,b\n1,"2'), { refused: 'quotes' }); assert.deepEqual(readTable('a,b\n'), { refused: 'empty' })
  const t = readTable(writeTable(want)); assert.deepEqual(t, want, 'what is written is read the same'); assert.equal(writeTable(want), 'a,b\n1,"x, y"\n2,"line\nline"\n')
  assert.deepEqual(parseCsv('a;"b;c"\n1;2', ';'), [['a', 'b;c'], ['1', '2']]); assert.deepEqual(parseCsv('a;b'), [['a;b']])
  assert.deepEqual(readTable('a;b\n1;"x; y"\n2;3,50\n'), { head: ['a', 'b'], rows: [['1', 'x; y'], ['2', '3,50']] }); assert.deepEqual(readTable('a;b,c\n1;2,3'), { head: ['a;b', 'c'], rows: [['1;2', '3']] })
})

const BOOK = readText('# 手册\n\n开头。\n\n## 收货\n先点数，再签字。\n\n## 退货\n三天以内。\n先点数，再签字。\n'), book = { body: BOOK, marks: sections(BOOK).map(() => 1) }
test('a long text: a passage has to be there exactly once, and the sections say who changed them', () => {
  assert.deepEqual(sections(BOOK).map((s) => s.title), ['手册', '收货', '退货']); assert.deepEqual(sections('第一段\n还是它\n\n第二段\n').map((s) => s.title), ['第一段', '第二段'])
  const go = (old: string, now: string) => applyText(book, [{ old, new: now }], 2)
  assert.equal(no(go('先点数，再签字。', '先签字')).refused, 'passage_twice'); assert.equal(no(go('五天', '六天')).refused, 'passage_not_there')
  const r = good(go('三天以内。\n', '七天以内。\n')); assert.match(r.body, /七天以内。\n先点数/); assert.deepEqual(r.marks, [1, 1, 2]); assert.equal(good(undoText(r, r.done, 3)).body, BOOK)
  const more = good(go('', '## 盘点\n每月一次。')); assert.deepEqual(more.marks, [1, 1, 1, 2]); assert.match(more.body, /签字。\n\n## 盘点\n每月一次。\n$/); assert.equal(good(undoText(more, more.done, 3)).body, BOOK)
  assert.deepEqual(good(applyText(more, [{ old: '', new: '## 盘点\n每月一次。' }], 3, 2)).done, [])
  const cut = good(go('## 收货\n先点数，再签字。\n\n', '')); assert.deepEqual(sections(cut.body).map((s) => s.title), ['手册', '退货']); assert.equal(good(undoText(cut, cut.done, 3)).body, BOOK)
  assert.equal(no(applyText({ body: '一句话。\n', marks: [1] }, [{ old: '一句话。', new: '' }], 2)).refused, 'empty')
})
test('the same insertion twice, by whoever did not hear the answer or by two people, is one', () => {
  for (const [old, now] of [['开头。', '开头。\n先开灯。'], ['开头。', '先开灯。\n开头。'], ['三天', '三天，三天'], ['# 手册\n', '# 手册\n\n先看温度。\n']] as const) { const r = good(applyText(book, [{ old, new: now }], 2)); assert.equal(r.done.length, 1, now); const again = good(applyText(r, [{ old, new: now }], 3, null)); assert.deepEqual(again.done, [], now); assert.equal(again.body, r.body) }
  assert.match(good(applyText(book, [{ old: '三天以内', new: '三天以内（含三天以内当天）' }], 2)).body, /含三天以内当天/); assert.equal(good(applyText(book, [{ old: '三天以内。', new: '三天' }], 2)).done.length, 1)
})
test('a change of one short word in a long text is found again when it is taken back, and not where somebody wrote over it', () => {
  const t = { body: '# A\n杯子 5 元\n碗 5 元\n', marks: [1] }, r = good(applyText(t, [{ old: '杯子 5', new: '杯子 6' }, { old: '碗 5', new: '碗 6' }], 2)); assert.equal(good(undoText(r, r.done, 3)).body, t.body)
  const other = good(applyText(r, [{ old: '碗 6', new: '碗 7' }], 3)); assert.equal(no(undoText(other, r.done, 4)).refused, 'cell_changed')
})

test('300 rows and 50 changes take no time', () => {
  const big = T(['a', 'b'], ...Array.from({ length: 300 }, (_, i) => [`P${i}`, 'x'.repeat(40)])), at = performance.now()
  const r = good(applyRows(big, Array.from({ length: 50 }, (_, i) => ({ old: `P${i},${'x'.repeat(40)}`, new: `P${i},y` })), 2)); assert.equal(r.done.length, 50); assert.ok(performance.now() - at < 500)
  const kept = JSON.parse(JSON.stringify(r.done)) as Done[]; assert.deepEqual(good(undoRows(r, kept, 3)).rows, big.rows)
})
