import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Codex hook input (codex-rs/hooks/schema, 0.180.0). Its PostToolUse event looks the same for a
 * passing and a failing command and only the raw output would tell them apart. We do not read
 * output, so results come from `a2a-companion check <name>`, which records the exit code alone.
 */
export const events = ['PostToolUse', 'Stop']
export const locate = (raw) => ({ conversation: raw.session_id, dir: raw.cwd })

const OWN = /^mcp__a2a__/
const CHECK = /(?:^|[\s/\\"'])a2a-companion(?:\.mjs)?["']?\s+check\s+([\w.-]{1,80})\s*$/
/** Under which name this client also has the service itself, without us. */
export function direct(href, _dir, env = process.env) {
  let text
  try { text = fs.readFileSync(path.join(env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'config.toml'), 'utf8') } catch { return }
  return text.split(/^\s*\[/m).filter((part) => /^\s*url\s*=\s*["']([^"']*)["']/m.exec(part)?.[1] === href).map((part) => /^mcp_servers\.["']?([^"'\].]+)/.exec(part)?.[1]).find(Boolean)
}
/** @param receipt takes the oldest unused exit-code record for one test, unless this signal was already counted */
export function signal(raw, { tests, alias, receipt }) {
  const turn_alias = alias(raw.turn_id)
  if (raw.hook_event_name === 'Stop') return raw.stop_hook_active ? null : { kind: 'turn_end', turn_alias }
  if (OWN.test(raw.tool_name ?? '')) return null
  if (raw.tool_name === 'apply_patch') return { kind: 'change' }
  if (raw.tool_name !== 'Bash') return null
  const ref = CHECK.exec(raw.tool_input?.command ?? '')?.[1], signal_id = alias(raw.session_id, raw.tool_use_id)
  const r = tests.some((t) => t.ref === ref) ? receipt(ref, signal_id) : null
  return r && { kind: 'result', signal_id, attempt_id: r.attempt_id, turn_alias, test_ref: ref, result: r.result }
}
export const show = (text) => JSON.stringify({ systemMessage: text })
