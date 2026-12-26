#!/usr/bin/env node
/**
 * Builds what a person installs: a self-contained Claude Code plugin with a local marketplace, and
 * a folder for Codex. Nothing is downloaded. Usage: node package.mjs [output directory]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '../..')
const REPOSITORY = 'https://github.com/oviswang/a2a/blob/main/'
const PARTS = ['bin', 'src', 'probe', 'evidence', 'package.json']

export function build(out) {
  // The package carries a copy so it needs nothing else; a copy that drifted must not ship.
  for (const file of ['content-checks.mjs', 'short-fact.mjs', 'skill-md.mjs']) {
    const [ours, shared] = [path.join(HERE, 'src', file), path.join(ROOT, 'packages/contracts', file)].map((f) => fs.readFileSync(f))
    if (!ours.equals(shared)) throw new Error(`src/${file} differs from packages/contracts/${file}; copy it again`)
  }
  if (fs.existsSync(out) && fs.readdirSync(out).some((f) => !f.endsWith('.new')) && !fs.existsSync(path.join(out, '.claude-plugin/marketplace.json'))) throw new Error('output directory is not empty')
  const plugin = path.join(out, 'a2a-companion'), codex = path.join(out, 'codex')
  for (const [adapter, to] of [['claude', plugin], ['codex', codex]]) {
    // Copied next to it first: a build that breaks off leaves what is installed from here as it was.
    fs.rmSync(`${to}.new`, { recursive: true, force: true })
    fs.cpSync(path.join(ROOT, 'adapters', adapter), `${to}.new`, { recursive: true })
    // What a text points to in the repository is not in the package.
    for (const f of fs.readdirSync(`${to}.new`, { recursive: true }).filter((x) => x.endsWith('.md'))) {
      const at = path.join(`${to}.new`, f), from = path.dirname(path.join(ROOT, 'adapters', adapter, f)), text = fs.readFileSync(at, 'utf8')
      const whole = text.replace(/\]\((\.\.?\/[^)#\s]+)/g, (as, link) => (path.resolve(from, link).startsWith(path.join(ROOT, 'adapters', adapter) + path.sep) ? as : `](${REPOSITORY}${path.relative(ROOT, path.resolve(from, link)).split(path.sep).join('/')}`))
      if (whole !== text) fs.writeFileSync(at, whole)
    }
    for (const p of PARTS) fs.cpSync(path.join(HERE, p), path.join(`${to}.new`, 'companion', p), { recursive: true })
  }
  for (const to of [plugin, codex]) { fs.rmSync(to, { recursive: true, force: true }); fs.renameSync(`${to}.new`, to) }
  const { version, description } = JSON.parse(fs.readFileSync(path.join(plugin, '.claude-plugin/plugin.json'), 'utf8'))
  if (version !== JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8')).version) throw new Error('plugin.json and package.json versions differ')
  fs.mkdirSync(path.join(out, '.claude-plugin'), { recursive: true })
  fs.writeFileSync(path.join(out, '.claude-plugin/marketplace.json'), JSON.stringify({ name: 'a2a-fun', owner: { name: 'A2A.FUN' }, description: 'A2A Companion：装在你自己电脑上，可选 / A2A Companion: optional, for your own computer', plugins: [{ name: 'a2a-companion', source: './a2a-companion', description, version }] }, null, 2) + '\n')
  return { plugin, codex }
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.resolve(process.argv[2] ?? path.join(ROOT, 'dist/companion'))
  build(out)
  process.stdout.write(`${out}\n`)
}
