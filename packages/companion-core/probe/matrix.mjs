/** Writes reports/client-matrix.csv from the shipped evidence. Combinations nobody has tested are listed as off. */
import fs from 'node:fs'
import { CAPABILITIES, capabilitiesOf, records } from '../src/capabilities.mjs'

const CONFIG = { claude_code: 'plugin: .mcp.json, hooks/hooks.json, userConfig.service_url', codex: 'config.toml [mcp_servers.a2a], hooks.json' }
const WHY = {
  ide: 'not installed here; needs a live session in the editor', cloud: 'needs a live cloud session under a real account; the bridge detects it where the client says so and stays in single-org read mode', other: 'not recognised, so everything stays off',
}
const COLUMNS = ['client', 'version', 'runtime', 'status', 'channel', 'config_source', 'trust', 'policy', ...CAPABILITIES, 'event_timing', 'content_range', 'evidence', 'probed_at', 'os']

export function matrix(all = records()) {
  const rows = []
  for (const client of ['claude_code', 'codex']) {
    for (const r of all.filter((x) => x.client === client)) {
      const can = capabilitiesOf(client, r.version, r.runtime, all)
      rows.push({ ...can, status: CAPABILITIES.every((c) => can[c]) ? 'VERIFIED' : 'PARTIAL', channel: r.channel, config_source: CONFIG[client], event_timing: r.event_order.join(' > '), content_range: `event carries: ${r.event_fields.join(' ')}. The adapter reads only ids, event name, tool name, the command of a registered check, and flags`,
        evidence: `packages/companion-core/evidence/${client}-${r.version}-${r.runtime}.json; ${CAPABILITIES.map((c) => `${c}: ${r.observed[c].evidence}`).join('; ')}`, probed_at: r.probed_at, os: r.os })
    }
    for (const runtime of ['ide', 'cloud', 'other']) rows.push({ ...capabilitiesOf(client, 'any', runtime, all), version: 'any', status: 'NOT_PROBED', channel: 'none', config_source: CONFIG[client], event_timing: 'unknown', content_range: 'unknown', evidence: `none: ${WHY[runtime]}`, probed_at: '', os: '' })
    rows.push({ ...capabilitiesOf(client, 'any other', 'local_cli', all), version: 'any other', status: 'NOT_PROBED', channel: 'none', config_source: CONFIG[client], event_timing: 'unknown', content_range: 'unknown', evidence: 'none: run "a2a-companion probe" for this version', probed_at: '', os: '' })
  }
  rows.push({ ...capabilitiesOf('muse', null, 'other', all), status: 'BLOCKED', channel: 'none', config_source: 'none', event_timing: 'unknown', content_range: 'unknown', evidence: 'none: no client, documentation or account available', probed_at: '', os: '' })
  const cell = (v) => /[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v)
  return [COLUMNS, ...rows.map((r) => COLUMNS.map((c) => r[c]))].map((l) => l.map(cell).join(',')).join('\n') + '\n'
}
if (import.meta.main ?? process.argv[1]?.endsWith('matrix.mjs')) fs.writeFileSync(new URL('../../../reports/client-matrix.csv', import.meta.url), matrix())
