/**
 * Checks published versions of the clients that have no evidence here yet: installs each into a temporary
 * folder and runs the probe. Prints the records for a person to add; changes nothing itself. No sign-in, no paid call.
 * Usage: node probe/new-versions.mjs [client@version ...]   Without versions it asks the npm registry.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { capabilitiesOf, records } from '../src/capabilities.mjs'
import { probe } from './run.mjs'

/** `tags` are what people get: the usual channel, and the slower one where there is one. */
export const PACKAGES = { claude_code: { name: '@anthropic-ai/claude-code', bin: 'claude', tags: ['latest', 'stable'] }, codex: { name: '@openai/codex', bin: 'codex', tags: ['latest'] } }
const VERSION = /^\d+\.\d+\.\d+(-[\w.]+)?$/

/** @param tagsOf gives the dist-tags of a package. @param at the computer asked about; without it, this one. @returns {Promise<{client: string, version: string}[]>} */
export async function unseen(tagsOf, all = records(), at = undefined) {
  const out = []
  for (const [client, { name, tags }] of Object.entries(PACKAGES)) {
    const known = await tagsOf(name)
    for (const version of new Set(tags.map((t) => known[t]).filter((v) => VERSION.test(v ?? '')))) if (!capabilitiesOf(client, version, 'local_cli', all, at).known) out.push({ client, version })
  }
  return out
}
export const proven = (r, version) => r.version === version && Object.values(r.observed).every((o) => o.result)
export function report(client, version, r) {
  const file = `packages/companion-core/evidence/${client}-${version}-local_cli.json`
  if (!r) return `## ${client} ${version}: could not be checked\n`
  const lines = Object.entries(r.observed).map(([k, o]) => `- ${o.result ? 'yes' : '**no**'} \`${k}\`: ${o.evidence}`).join('\n')
  const next = proven(r, version) ? `Add this as \`${file}\`, then run \`node packages/companion-core/probe/matrix.mjs\` and commit both.` : `Not everything was seen${r.version === version ? '' : ` (the client calls itself ${r.version})`}. Look into it before adding anything.`
  return `## ${client} ${version}: ${proven(r, version) ? 'ready to add' : 'needs a look'}\n\n${lines}\n\n${next}\n\n\`\`\`json\n${JSON.stringify(r, null, 2)}\n\`\`\`\n`
}

async function check({ client, version }) {
  const { name, bin } = PACKAGES[client], dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-client-'))
  try {
    const { status } = spawnSync('npm', ['install', '--prefix', dir, '--no-audit', '--no-fund', `${name}@${version}`], { stdio: 'inherit' })
    // Once more if not everything was seen: a busy machine can be too slow for the interactive part.
    let r = null
    for (let i = 0; status === 0 && i < 2 && !(r && proven(r, version)); i++) r = await probe(client, path.join(dir, 'node_modules/.bin', bin), console.log).catch(() => r)
    return r
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const given = process.argv.slice(2).map((a) => { const [client, version] = a.split('@'); if (!PACKAGES[client] || !VERSION.test(version ?? '')) throw new Error(`not a client and version: ${a}`); return { client, version } })
  const registry = async (name) => { const r = await fetch(`https://registry.npmjs.org/-/package/${name}/dist-tags`); if (!r.ok) throw new Error(`registry answered ${r.status}`); return r.json() }
  const todo = given.length ? given : await unseen(registry), show = (text) => { console.log(text); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`) }
  if (!todo.length) show('Every published version we look at has evidence.')
  for (const v of todo) {
    const r = await check(v)
    show(report(v.client, v.version, r))
    if (!r || !proven(r, v.version)) process.exitCode = 1
    else if (process.env.GITHUB_ACTIONS) console.log(`::notice title=${v.client} ${v.version}::Checked. Its record waits in the summary of this run.`)
  }
}
