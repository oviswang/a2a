/**
 * Everything the Companion keeps on this machine, in one private directory per client:
 * credentials, project choices, permissions, drafts and local signals. Nothing here is logged.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHmac, createHash, randomBytes } from 'node:crypto'

export const CLIENTS = ['claude_code', 'codex', 'other']
export const sha256url = (s) => createHash('sha256').update(s).digest('base64url')
export const randomId = (prefix) => `${prefix}_${randomBytes(9).toString('base64url')}`

/** One directory per client, so one client's credentials and drafts never reach another. */
export function homeFor(client, env = process.env) {
  if (env.A2A_COMPANION_HOME) return path.resolve(env.A2A_COMPANION_HOME)
  if (client === 'claude_code') {
    if (env.CLAUDE_PLUGIN_DATA) return env.CLAUDE_PLUGIN_DATA
    const data = path.join(env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), 'plugins', 'data')
    const found = listDir(data).filter((d) => d.startsWith('a2a-companion-'))
    if (found.length === 1) return path.join(data, found[0])
  }
  const base = process.platform === 'win32' && env.APPDATA ? env.APPDATA : env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config')
  return path.join(base, 'a2a-companion', client)
}
const listDir = (d) => { try { return fs.readdirSync(d) } catch { return [] } }

export class State {
  constructor(home) { this.home = home }
  #file(rel) { return path.join(this.home, `${rel}.json`) }
  read(rel, fallback = null) {
    try { return JSON.parse(fs.readFileSync(this.#file(rel), 'utf8')) } catch { return fallback }
  }
  write(rel, value) {
    const file = this.#file(rel), tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}`
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') fs.chmodSync(this.home, 0o700)
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 })
    fs.renameSync(tmp, file)
    return value
  }
  remove(rel) { fs.rmSync(this.#file(rel), { force: true }) }
  list(dir) { return listDir(path.join(this.home, dir)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) }
  /** One try at an exclusive lock. A lock older than `staleMs` belongs to a process that died. */
  #lock(rel, staleMs) {
    const lock = `${this.#file(rel)}.lock`
    fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 })
    try { fs.mkdirSync(lock); return () => fs.rmSync(lock, { recursive: true, force: true }) } catch (e) { if (e.code !== 'EEXIST') throw e }
    if (Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > staleMs) fs.rmSync(lock, { recursive: true, force: true })
    return null
  }
  /** Hooks for parallel tool calls run at the same time, so read-change-write needs a lock. */
  update(rel, fallback, change) {
    let release
    for (let i = 0; !(release = this.#lock(rel, 5000)); i++) {
      if (i > 700) throw Object.assign(new Error('state busy'), { code: 'STATE_BUSY' })
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
    try {
      const value = this.read(rel, fallback), next = change(value)
      return this.write(rel, next === undefined ? value : next)
    } finally { release() }
  }
  /** For work that waits on the network, such as refreshing a token several windows share. */
  async withLock(rel, work) {
    let release
    while (!(release = this.#lock(rel, 30_000))) await new Promise((r) => setTimeout(r, 50))
    try { return await work() } finally { release() }
  }
  /**
   * Exit codes of checks. Codex runs commands in a sandbox that may read this directory but only
   * write to the temp directory, so these go there, under a name only this machine's key can derive.
   */
  get receipts() { return new State(path.join(os.tmpdir(), `a2a-${this.alias('receipts')}`)) }

  /** Removes credentials, queue, cache, confirmations, signals and, unless kept, drafts. */
  purge({ keepDrafts = false } = {}) {
    if (this.read('salt')) fs.rmSync(this.receipts.home, { recursive: true, force: true })
    for (const entry of listDir(this.home)) if (!(keepDrafts && (entry === 'drafts' || entry === 'salt.json'))) fs.rmSync(path.join(this.home, entry), { recursive: true, force: true })
    if (!keepDrafts) fs.rmSync(this.home, { recursive: true, force: true })
  }
  /** Keyed with a secret that never leaves this directory, so an alias means nothing elsewhere. */
  alias(...parts) {
    this.salt ??= (this.read('salt') ?? this.write('salt', randomBytes(32).toString('hex')))
    return createHmac('sha256', this.salt).update(parts.join('\u0000')).digest('base64url').slice(0, 24)
  }
}
