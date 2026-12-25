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

const listDir = (d) => { try { return fs.readdirSync(d) } catch { return [] } }
/** Claude Code keeps a folder per marketplace, so trying the plugin and then installing it leaves two. */
function pluginHomes(env) {
  const data = path.join(env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), 'plugins', 'data')
  return listDir(data).filter((d) => d.startsWith('a2a-companion-')).map((d) => path.join(data, d))
}
function configHome(client, env) {
  const base = process.platform === 'win32' && env.APPDATA ? env.APPDATA : env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config')
  return path.join(base, 'a2a-companion', client)
}
/** The one directory this process works in. Clients never share one, so credentials and drafts stay apart. */
export function homeFor(client, env = process.env) {
  if (env.A2A_COMPANION_HOME) return path.resolve(env.A2A_COMPANION_HOME)
  if (client !== 'claude_code') return configHome(client, env)
  if (env.CLAUDE_PLUGIN_DATA) return env.CLAUDE_PLUGIN_DATA
  const found = pluginHomes(env)
  return found.length === 1 ? found[0] : configHome(client, env)
}
/** Every directory that holds something for this client: what the person means by "everything", and by "pause". */
export function homesFor(client, env = process.env) {
  const all = env.A2A_COMPANION_HOME ? [] : [...(client === 'claude_code' ? pluginHomes(env) : []), configHome(client, env)]
  return [...new Set([homeFor(client, env), ...all].map((d) => path.resolve(d)))].filter((d) => fs.existsSync(d))
}
export const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }

/** How this directory is written. Builds only ever add to it, so an earlier one still reads it; only a change that breaks this would need another number. */
export const FORMAT = 1
const HALF = /\.json\.(\d+)\.[0-9a-f]{8}$/

export class State {
  constructor(home) { this.home = home }
  /** At the start of a window: what a write that was cut off left behind goes, because it may hold a credential, and the directory says how it is written. An empty one stays empty. */
  settle() {
    const files = fs.existsSync(this.home) ? fs.readdirSync(this.home, { recursive: true }).map(String) : []
    for (const f of files) { const pid = HALF.exec(f)?.[1]; if (pid && !alive(Number(pid))) fs.rmSync(path.join(this.home, f), { force: true }) }
    if (files.length && !(this.read('format')?.format >= FORMAT)) this.write('format', { format: FORMAT })
  }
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
  /** Hooks for parallel tool calls run at the same time, so read-change-write needs a lock. A change that returns null removes the file. */
  update(rel, fallback, change) {
    let release
    for (let i = 0; !(release = this.#lock(rel, 5000)); i++) {
      if (i > 700) throw Object.assign(new Error('state busy'), { code: 'STATE_BUSY' })
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
    try {
      const value = this.read(rel, fallback), next = change(value)
      return next === null ? this.remove(rel) : this.write(rel, next === undefined ? value : next)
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
