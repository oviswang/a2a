/** Preloaded into a process under test: writes down every file it opens and every connection or child process it starts. */
import fs from 'node:fs'
import net from 'node:net'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'

const out = process.env.TRACE_FILE, append = fs.appendFileSync
let writing = false                                                  // on older Node, appending opens the file through the wrapped call
const note = (what, target) => { if (writing) return; writing = true; try { append(out, JSON.stringify([what, String(target)]) + '\n') } finally { writing = false } }
const wrap = (o, names, what) => { for (const n of names) { const f = o[n]; o[n] = function (...a) { note(what, a[0]); return f.apply(this, a) } } }
wrap(fs, ['readFileSync', 'openSync', 'readFile', 'open', 'createReadStream', 'readdirSync', 'readdir', 'copyFileSync'], 'read')
wrap(fs.promises, ['readFile', 'open', 'readdir'], 'read')
wrap(childProcess, ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync'], 'spawn')
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...a) { note('connect', JSON.stringify(a[0]?.port ?? a[0]?.[0]?.port ?? a[0]?.[0]?.path ?? '')); return connect.apply(this, a) }
syncBuiltinESMExports()
