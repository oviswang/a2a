/**
 * Writes reports/client-matrix.csv from the shipped evidence. Combinations nobody has tested are listed as off. `route` says how the client was
 * connected: `native` is the address added to the client itself, `companion` our program on the person's computer. One proves nothing about the other.
 */
import fs from 'node:fs'
import { CAPABILITIES, capabilitiesOf, records } from '../src/capabilities.mjs'

const CONFIG = { claude_code: 'plugin: .mcp.json, hooks/hooks.json, userConfig.service_url', codex: 'config.toml [mcp_servers.a2a-companion], hooks.json' }
const WHY = {
  ide: 'not installed here; needs a live session in the editor', cloud: 'needs a live cloud session under a real account; the bridge detects it where the client says so and stays in single-org read mode', other: 'not recognised, so everything stays off',
}
/** For rows that stand for no computer. */
const NOWHERE = { os: '', policy: 'unknown' }
const COLUMNS = ['client', 'version', 'runtime', 'route', 'status', 'evidence_level', 'channel', 'config_source', 'trust', 'policy', ...CAPABILITIES, 'event_timing', 'content_range', 'evidence', 'probed_at', 'os']

/** From weakest to strongest. What each one means is in config/evidence-levels.json; reports/evidence-levels.csv lists it for every client and case. */
export const LEVELS = ['none', 'instructions', 'protocol', 'one_person', 'two_people', 'business']
export const higher = (a, b) => (LEVELS.indexOf(b) > LEVELS.indexOf(a) ? b : a)
/** What a record of real people proves. Two people who each worked alone prove no more than one does. */
export function levelOf({ people, handover, content, independent_review, business_receipt }) {
  if (!(people >= 1)) return 'none'
  if (people < 2 || handover !== true) return 'one_person'
  return content === 'authorized' && independent_review === true && business_receipt ? 'business' : 'two_people'
}
const RUNS = new URL('../../../reports/real-runs/', import.meta.url)
/** The records of real people, next to the text each one belongs to. Only the repository has them, not an installed copy. */
export const realRuns = () => (fs.existsSync(RUNS) ? fs.readdirSync(RUNS).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(fs.readFileSync(new URL(f, RUNS), 'utf8'))) : [])

const NATIVE = new URL('../../../reports/v9.2.2/native-probe.json', import.meta.url)
/** The real programs connected without us (probe/native.mjs): `protocol` for a client whose every step went well. */
export const nativeProbe = () => (fs.existsSync(NATIVE) ? JSON.parse(fs.readFileSync(NATIVE, 'utf8')) : null)
export const nativePassed = (probe) => (probe?.clients ?? []).filter((c) => Object.values(c.steps).every((s) => s.result === true))

export function matrix(all = records(), runs = realRuns(), probe = nativeProbe()) {
  const rows = [], reached = (client, version, runtime, level, route = 'companion') => runs.filter((r) => r.clients.some((c) => c.route === route && c.client === client && c.version === version && c.runtime === runtime)).map(levelOf).reduce(higher, level)
  for (const client of ['claude_code', 'codex']) {
    for (const r of all.filter((x) => x.client === client)) {
      const can = capabilitiesOf(client, r.version, r.runtime, all, r)
      rows.push({ ...can, status: CAPABILITIES.every((c) => can[c]) ? 'VERIFIED' : 'PARTIAL', evidence_level: reached(client, r.version, r.runtime, 'protocol'), channel: r.channel, config_source: CONFIG[client], event_timing: r.event_order.join(' > '), content_range: `event carries: ${r.event_fields.join(' ')}. The adapter reads only ids, event name, tool name, the command of a registered check, and flags`,
        evidence: `packages/companion-core/evidence/${client}-${r.version}-${r.runtime}.json; ${CAPABILITIES.map((c) => `${c}: ${r.observed[c].evidence}`).join('; ')}`, probed_at: r.probed_at, os: r.os })
    }
    for (const c of nativePassed(probe).filter((x) => x.client === client)) rows.push({ ...capabilitiesOf(client, 'any', 'other', all, NOWHERE), version: c.version, runtime: 'local_cli', route: 'native', status: 'PROBED', evidence_level: reached(client, c.version, 'local_cli', 'protocol', 'native'), channel: 'commands as on the website', config_source: 'the client\'s own settings', event_timing: 'none', content_range: 'what the client sends to the service itself', evidence: 'reports/v9.2.2/native-probe.json', probed_at: probe.probed_at, os: probe.system })
    for (const runtime of ['ide', 'cloud', 'other']) rows.push({ ...capabilitiesOf(client, 'any', runtime, all, NOWHERE), version: 'any', status: 'NOT_PROBED', evidence_level: reached(client, 'any', runtime, runtime === 'other' ? 'none' : 'instructions'), channel: 'none', config_source: CONFIG[client], event_timing: 'unknown', content_range: 'unknown', evidence: `none: ${WHY[runtime]}`, probed_at: '', os: '' })
    rows.push({ ...capabilitiesOf(client, 'any other', 'local_cli', all, NOWHERE), version: 'any other', status: 'NOT_PROBED', evidence_level: 'instructions', channel: 'none', config_source: CONFIG[client], event_timing: 'unknown', content_range: 'unknown', evidence: 'none: run "a2a-companion probe" for this version', probed_at: '', os: '' })
  }
  rows.push({ ...capabilitiesOf('muse', null, 'other', all, NOWHERE), route: 'native', status: 'BLOCKED', evidence_level: 'instructions', channel: 'none', config_source: 'none', event_timing: 'unknown', content_range: 'unknown', evidence: 'none: the maker documents how a server is added, but no authorized account is available here', probed_at: '', os: '' })
  for (const r of rows) r.route ??= 'companion'
  const cell = (v) => /[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v)
  return [COLUMNS, ...rows.map((r) => COLUMNS.map((c) => r[c]))].map((l) => l.map(cell).join(',')).join('\n') + '\n'
}
if (import.meta.main ?? process.argv[1]?.endsWith('matrix.mjs')) fs.writeFileSync(new URL('../../../reports/client-matrix.csv', import.meta.url), matrix())
