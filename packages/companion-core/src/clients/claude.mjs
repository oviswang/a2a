import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Claude Code hook input (documented at code.claude.com/docs/en/hooks). Reads named fields only;
 * transcript_path, prompts, tool output, error text and last_assistant_message are never touched.
 */
export const events = ['SessionStart', 'PostToolUse', 'PostToolUseFailure', 'Stop']
export const locate = (raw) => ({ conversation: raw.session_id, dir: process.env.CLAUDE_PROJECT_DIR ?? raw.cwd })

const OWN = /^mcp__(plugin_a2a-companion_)?a2a__/
const EDITS = new Set(['Edit', 'Write', 'NotebookEdit'])
/** Under which name this client also has the service itself, without us: in the person's settings, or in this project. */
export function direct(href, dir, env = process.env) {
  const read = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }, own = read(path.join(env.CLAUDE_CONFIG_DIR ?? os.homedir(), '.claude.json'))
  return Object.entries({ ...own?.mcpServers, ...own?.projects?.[dir]?.mcpServers, ...read(path.join(dir, '.mcp.json'))?.mcpServers }).find(([, s]) => s?.url === href)?.[0]
}
/** @returns {{kind: 'change'} | {kind: 'turn_end', turn_alias} | {kind: 'result', ...} | null} */
export function signal(raw, { tests, alias }) {
  const turn_alias = alias(raw.prompt_id ?? raw.session_id)
  if (raw.hook_event_name === 'Stop') return raw.stop_hook_active ? null : { kind: 'turn_end', turn_alias }
  if (OWN.test(raw.tool_name ?? '')) return null
  if (EDITS.has(raw.tool_name)) return raw.hook_event_name === 'PostToolUse' ? { kind: 'change' } : null
  if (raw.tool_name !== 'Bash') return null
  const command = raw.tool_input?.command?.trim(), test = tests.find((t) => t.command === command)
  // A command moved to the background has started, not finished; an interrupted one says nothing.
  if (!test || raw.tool_input.run_in_background || raw.tool_response?.backgroundTaskId || raw.tool_response?.interrupted || raw.is_interrupt) return null
  const id = alias(raw.session_id, raw.tool_use_id)
  return { kind: 'result', signal_id: id, attempt_id: id, turn_alias, test_ref: test.ref, result: raw.hook_event_name === 'PostToolUse' ? 'pass' : 'fail' }
}
/** Shown to the person as a notice. It is not added to the model's context. */
export const show = (text) => JSON.stringify({ systemMessage: text })
