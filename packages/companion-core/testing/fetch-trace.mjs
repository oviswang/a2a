/** Preloaded into the bridge under test: keeps every outgoing request exactly as it is handed to the network. */
import fs from 'node:fs'
const real = globalThis.fetch
globalThis.fetch = (url, init = {}) => { fs.appendFileSync(process.env.TRACE_FILE, JSON.stringify({ url: String(url), headers: init.headers, body: init.body ?? '' }) + '\n'); return real(url, init) }
