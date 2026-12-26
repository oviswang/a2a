/**
 * Turns whitelisted local events into at most one suggestion per turn. Works on test names and
 * results only. A finished tool call or turn is never treated as acceptance, and nothing here
 * can reach the network: this file has no access to it.
 */
import { tell } from './lang.mjs'

const FIELDS = ['signal_id', 'turn_alias', 'attempt_id', 'test_ref', 'result', 'revision']
const empty = () => ({ revision: 0, seen: [], issues: [], silenced: {}, waiting: null, shown_turn: null })
export const emptySignals = empty

/** Keeps the allowed fields and nothing else, whatever the caller passed. */
export const pick = (raw) => Object.fromEntries(FIELDS.filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]]))

/** A file change inside the agent. Counted, never looked at. */
export const changed = (s) => { s.revision++; return s }

/** @param {{environment: string, set: string}} run what makes two runs of a test comparable */
export function observe(s, raw, run) {
  const e = pick({ revision: s.revision, ...raw })
  if (!e.signal_id || !e.test_ref || !['pass', 'fail'].includes(e.result) || s.seen.includes(e.signal_id)) return s
  s.seen = [...s.seen, e.signal_id].slice(-500)
  const same = (i) => i.test_ref === e.test_ref && i.environment === run.environment && i.set === run.set
  const open = s.issues.find((i) => i.open && same(i))
  if (open?.attempts.some((a) => a.attempt_id === e.attempt_id)) return s
  const attempt = { attempt_id: e.attempt_id, revision: e.revision, result: e.result }
  if (e.result === 'fail') {
    const issue = open ?? { test_ref: e.test_ref, ...run, open: true, attempts: [] }
    issue.attempts = [...issue.attempts, attempt].slice(-50)
    if (!open) s.issues = [...s.issues, issue].slice(-50)
    if (issue.attempts.length >= 2 && (s.waiting?.kind !== 'fixed' || s.waiting.test_ref === e.test_ref)) s.waiting = { kind: 'repeat_failure', test_ref: e.test_ref, attempts: issue.attempts.length, revision: e.revision }
  } else if (open) {
    open.open = false
    open.attempts.push(attempt)
    s.waiting = { kind: 'fixed', test_ref: e.test_ref, environment: run.environment, from_revision: open.attempts.at(-2).revision, revision: e.revision }
  }
  return s
}

/** Called when a turn ends. Whatever is shown, or skipped, is not shown again for the same revision. */
export function takeCard(s, turn) {
  const card = s.waiting
  if (!card || s.shown_turn === turn) return null
  s.waiting = null
  const key = `${card.kind}:${card.test_ref}`
  if (s.silenced[key] === card.revision) return null
  s.silenced[key] = card.revision
  s.shown_turn = turn
  return card
}

export const cardText = (c) => c.kind === 'fixed'
  ? tell(`A2A（仅本机）：检查「${c.test_ref}」在同一环境里由失败变为通过。要整理成一条经验，再请同事用新样本复验吗？可以说“整理这条经验”。不理会即可跳过。这不是验收结论，内容也没有发出。`,
    `A2A (only on this computer): the check "${c.test_ref}" went from failing to passing in the same environment. Write it down, so that a colleague can try it on a new sample? Say "write down what we learned". Ignore this to skip it. It is no acceptance, and nothing was sent.`)
  : tell(`A2A（仅本机）：检查「${c.test_ref}」已失败 ${c.attempts} 次。要补一个回归样例吗？可以说“整理这个问题”。不理会即可跳过，内容没有发出。`,
    `A2A (only on this computer): the check "${c.test_ref}" has failed ${c.attempts} times. Add an example that would catch it next time? Say "write down this problem". Ignore this to skip it. Nothing was sent.`)
