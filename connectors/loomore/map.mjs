/** One approved Loomore export row → one A2A.FUN business event. Reads only; there is nothing here that could write back. */
import { createHash, createHmac } from 'node:crypto'

const COLUMNS = {
  series: 'project', work_alias: 'delivery_id', cut_revision: 'revision', ledger_revision: 'source_revision', verdict: 'status',
  review_ref: 'review_ref', rubric_rev: 'rubric_rev', reviewed_at: 'occurred_at', rework_minutes: 'rework_minutes',
}
const REQUIRED = ['series', 'work_alias', 'cut_revision', 'ledger_revision', 'verdict']
const VERDICT = { accepted: 'accepted', rejected: 'rejected', withdrawn: 'withdrawn' }
const INTEGERS = new Set(['cut_revision', 'ledger_revision', 'rework_minutes'])
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}(@[0-9]{1,9})?$/

/** Refuses the whole row if it carries anything beyond the approved columns. Errors name columns, never values. */
export function toEvent(row, allowedSeries) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('row must be an object')
  const extra = Object.keys(row).filter((k) => !Object.hasOwn(COLUMNS, k)).length
  if (extra) throw new Error(`row has ${extra} column(s) that were not approved`)
  for (const k of REQUIRED) if (row[k] === undefined || row[k] === null || row[k] === '') throw new Error(`missing column: ${k}`)
  if (!allowedSeries.includes(row.series)) throw new Error('this series is not approved for export')
  if (!Object.hasOwn(VERDICT, row.verdict)) throw new Error('unknown verdict')
  const event = {}
  for (const [column, field] of Object.entries(COLUMNS)) {
    const v = row[column]
    if (v === undefined || v === null || v === '') continue          // unknown stays unknown
    if (INTEGERS.has(column) ? !Number.isSafeInteger(v) || v < 0 : typeof v !== 'string') throw new Error(`bad value in column: ${column}`)
    if (['work_alias', 'review_ref', 'rubric_rev'].includes(column) && !ID.test(v)) throw new Error(`bad value in column: ${column}`)
    event[field] = v
  }
  // The same ledger entry always gets the same id, so a resend is recognised and a silent edit is refused.
  const key = JSON.stringify([event.project, event.delivery_id, event.revision, event.source_revision])
  return { event_id: `loomore-${createHash('sha256').update(key).digest('hex').slice(0, 32)}`, ...event }
}

/** Headers for the exact bytes that will be sent. */
export function sign(secret, body, now = new Date()) {
  const stamp = String(Math.floor(now.getTime() / 1000))
  return { 'Content-Type': 'application/json', 'A2A-Timestamp': stamp, 'A2A-Signature': 'v1=' + createHmac('sha256', secret).update(`${stamp}.`).update(body).digest('hex') }
}
