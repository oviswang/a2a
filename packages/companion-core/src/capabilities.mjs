/**
 * What each client was actually seen to do. A capability is true only when an evidence record for
 * exactly this client, version and runtime says it was observed; everything else is off.
 */
import fs from 'node:fs'

export const CAPABILITIES = ['can_bind_context', 'can_confirm', 'can_hook_tools', 'can_hook_stop', 'can_read_selected', 'can_return_context']
export const RUNTIMES = ['local_cli', 'ide', 'cloud', 'other']
const SHIPPED = new URL('../evidence/', import.meta.url)

const shipped = () => fs.readdirSync(SHIPPED).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(new URL(f, SHIPPED), 'utf8')))
/** Records a person made on this machine with `probe` count the same as the shipped ones. */
export const own = (state) => state.list('evidence').map((n) => state.read(`evidence/${n}`)).filter(Boolean)
export const records = (state) => [...shipped(), ...(state ? own(state) : [])]

const proven = (r, c) => r?.observed?.[c]?.result === true && !!r.observed[c].evidence && !!r.probed_at
export function capabilitiesOf(client, version, runtime, all) {
  const matching = all.filter((r) => r.client === client && r.version === version && r.runtime === runtime)
  const row = Object.fromEntries(CAPABILITIES.map((c) => [c, matching.some((r) => proven(r, c))]))
  return { client, version: version ?? 'unknown', runtime, known: matching.length > 0, trust: matching.at(-1)?.trust ?? 'unknown', policy: matching.at(-1)?.policy ?? 'unknown', ...row }
}

const NAMES = { 'claude-code': 'claude_code', 'codex-mcp-client': 'codex' }
/** Which client and runtime this process was started by. Anything not recognised stays `other`. */
export function identify(clientInfo, env = process.env) {
  const client = NAMES[clientInfo?.name] ?? 'other', version = typeof clientInfo?.version === 'string' ? clientInfo.version : null
  let runtime = 'other'
  if (client === 'claude_code') {
    const entry = env.CLAUDE_CODE_ENTRYPOINT ?? ''
    runtime = env.CLAUDE_CODE_REMOTE === 'true' ? 'cloud' : ['cli', 'sdk-cli'].includes(entry) ? 'local_cli' : /vscode|jetbrains|ide/.test(entry) ? 'ide' : 'other'
  } else if (client === 'codex' && env.A2A_RUNTIME === 'local_cli') runtime = 'local_cli'
  // Codex does not say whether its terminal or an editor started us, so its config has to.
  return { client, version, runtime }
}
