/**
 * Preloaded into a process under test, so that a test says what kind of computer it is about: another architecture, and whether an organization rules
 * over the clients there. Without A2A_TEST_POLICY there is no such rule, whatever this computer has: its own rules are neither read nor changed.
 * A2A_TEST_POLICY is the text of the rules, for each client in the file it reads first.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { syncBuiltinESMExports } from 'node:module'

const { A2A_TEST_ARCH: arch, A2A_TEST_POLICY: policy } = process.env, { readFileSync, readdirSync } = fs
if (arch) os.arch = () => arch
const RULES = { '/etc/claude-code': 'managed-settings.json', '/Library/Application Support/ClaudeCode': 'managed-settings.json', '/etc/codex': 'requirements.toml' }
const place = (file) => Object.keys(RULES).find((d) => typeof file === 'string' && (file === d || file.startsWith(d + path.sep)))
const nothing = (file) => { throw Object.assign(new Error(`ENOENT: no such file or directory, open '${file}'`), { code: 'ENOENT' }) }
fs.readFileSync = (file, ...a) => { const d = place(file); return !d ? readFileSync(file, ...a) : policy !== undefined && file === path.join(d, RULES[d]) ? policy : nothing(file) }
fs.readdirSync = (dir, ...a) => (place(dir) ? nothing(dir) : readdirSync(dir, ...a))
syncBuiltinESMExports()
