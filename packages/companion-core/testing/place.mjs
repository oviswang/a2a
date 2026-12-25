/** Preloaded into a process under test: another architecture, or a managed policy file that is not really there. The computer itself is not touched. */
import fs from 'node:fs'
import os from 'node:os'
import { syncBuiltinESMExports } from 'node:module'

const { A2A_TEST_ARCH: arch, A2A_TEST_POLICY: policy } = process.env, read = fs.readFileSync
if (arch) os.arch = () => arch
if (policy) fs.readFileSync = (file, ...a) => (String(file) === '/etc/claude-code/managed-settings.json' ? policy : read(file, ...a))
syncBuiltinESMExports()
