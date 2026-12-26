/**
 * Entry point for client hooks: read one event, maybe note a signal, maybe print one suggestion.
 * Any doubt or error means silence, exit code 0 and no effect on the person's work. No network.
 */
import os from 'node:os'
import * as claude from './clients/claude.mjs'
import * as codex from './clients/codex.mjs'
import { Workspace } from './workspace.mjs'
import { capabilitiesOf, records } from './capabilities.mjs'
import { emptySignals, observe, changed, takeCard, cardText } from './signals.mjs'
import { speak } from './lang.mjs'
import { randomId, sha256url } from './state.mjs'

const ADAPTERS = { claude_code: claude, codex }
const environmentOf = (project) => `${project.environment}/${os.platform()}-${os.arch()}`

export function handleHook(client, raw, state) {
  const adapter = ADAPTERS[client]
  if (!adapter?.events.includes(raw?.hook_event_name)) return ''
  const { conversation, dir } = adapter.locate(raw), ws = new Workspace(state)
  // /resume and /clear change the conversation but keep the bridge process, so the bridge has to be told.
  // This is needed wherever an org was ever used, enabled project or not; otherwise nothing is written.
  if (raw.hook_event_name === 'SessionStart') {
    if (raw.source !== 'startup' && process.env.CLAUDE_PID && state.read('conversations')) state.write(`live/${Number(process.env.CLAUDE_PID)}`, { conversation, source: raw.source })
    return ''
  }
  const project = typeof dir === 'string' ? ws.project(dir) : null
  if (!project || project.paused || state.read('paused')) return ''
  const window = ws.window(conversation)                       // absent in personal mode
  if (!window || window.client !== client) return ''
  const can = capabilitiesOf(client, window.version, window.runtime, records(state))
  if (raw.hook_event_name === 'Stop' ? !can.can_hook_stop : !can.can_hook_tools) return ''

  const store = `signals/${project.id}.${window.org}`
  let text = ''
  state.update(store, emptySignals(), (s) => {
    const receipt = (ref, signalId) => s.seen.includes(signalId) ? null : takeReceipt(state, project.id, ref)
    const e = adapter.signal(raw, { tests: project.tests, alias: (...p) => state.alias('event', ...p), receipt })
    if (e?.kind === 'change') return changed(s)
    if (e?.kind === 'result') return observe(s, e, { environment: environmentOf(project), set: sha256url(project.tests.find((t) => t.ref === e.test_ref).command) })
    if (e?.kind === 'turn_end') { const card = takeCard(s, e.turn_alias); if (card) { speak(state); text = adapter.show(cardText(card)) } }
    return s
  })
  return text
}

/** Exit codes recorded by `a2a-companion check`; the command's output is never kept. */
export function addReceipt(state, projectId, testRef, passed) {
  state.receipts.update(projectId, [], (l) => [...l, { attempt_id: randomId('try'), test_ref: testRef, result: passed ? 'pass' : 'fail' }].slice(-100))
}
/** The newest record is the run this event is about; older ones came from runs outside the agent. */
function takeReceipt(state, projectId, testRef) {
  let taken = null
  state.receipts.update(projectId, [], (l) => { taken = l.findLast((r) => r.test_ref === testRef) ?? null; return l.filter((r) => r.test_ref !== testRef) })
  return taken
}
