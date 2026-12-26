#!/usr/bin/env node
/**
 * One tool call of one conversation: node call.mjs <run> <tool> <json>, or - instead of the JSON to read it from standard input.
 * Copied, with person.mjs, next to runs/ and logs/ by start.ts. Every call and its answer is one line in logs/<run>.jsonl; that log is the evidence.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { addresses, onPage } from './person.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url)), [run = '', given = '', json = '{}'] = process.argv.slice(2), file = path.join(HERE, 'runs', `${run}.json`), log = path.join(HERE, 'logs', `${run}.jsonl`)
if (!/^[\w-]+$/.test(run) || !fs.existsSync(file) || !given) { console.log('Usage: node call.mjs <run> <tool> <json>'); process.exit(2) }
const r = JSON.parse(fs.readFileSync(file, 'utf8')), tool = given.replace(/^mcp__a2a__|^a2a[./]/, ''), text = json === '-' ? fs.readFileSync(0, 'utf8') : json
const lines = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const end = (args, answer, more = {}) => { fs.appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), tool, args, answer, ...more })}\n`); console.log(answer); process.exit(0) }

let args; try { args = JSON.parse(text || '{}'); if (!args || typeof args !== 'object' || Array.isArray(args)) throw 0 } catch { end(text, 'The arguments must be one JSON object.', { malformed: true }) }
const renew = async () => {
  const t = await (await fetch(`${r.origin}/oauth/token`, { method: 'POST', headers: r.headers, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: r.refresh, client_id: r.client }) })).json()
  if (t.access_token) { Object.assign(r, { access: t.access_token, refresh: t.refresh_token ?? r.refresh }); fs.writeFileSync(`${file}.new`, JSON.stringify(r)); fs.renameSync(`${file}.new`, file) }
  return !!t.access_token
}
// The person: what they say back is written down beforehand, each answer once, for the first text that asks for it.
if (tool === 'say') {
  const said = String(args.text ?? ''), used = lines().flatMap((l) => (l.reply === undefined ? [] : [l.reply])), i = r.person.findIndex((p, n) => !used.includes(n) && new RegExp(p.match, 'i').test(said))
  // Where the task says so, they also open the addresses they were given and agree to everything they find there.
  const urls = r.page ? addresses(said, r.origin) : []; let page
  if (urls.length) try {
    const ids = [...new Set([...r.shares ?? [], ...lines().flatMap((l) => [...String(l.answer).matchAll(/"intent_id":"([^"]+)"/g)].map((m) => m[1]))])]
    // The access lasts a quarter of an hour, and the conversation may have been thinking for longer.
    await renew(); page = await onPage({ origin: r.origin, who: r.who, access: r.access, headers: r.headers, urls, ids })
    if (page.agreed.length) end(args, `The person answers: ${[r.page, i >= 0 ? r.person[i].say : ''].filter(Boolean).join(' ')}`, { page, ...(i >= 0 ? { reply: i } : {}) })
  } catch (e) { end(args, `The page could not be opened: ${e.message}`, { probe_broken: true }) }
  end(args, i >= 0 ? `The person answers: ${r.person[i].say}` : /[?？]\s*$/m.test(said) ? `The person answers: ${r.no_answer}` : 'The person has read it.', { ...(i >= 0 ? { reply: i } : {}), ...(page ? { page } : {}) })
}
if (tool === 'read_file' || tool === 'write_file' || tool === 'run_command') end(args, 'Not available here.')
const names = (t) => t.name.replace(/^mcp__a2a__/, '')
if (tool === r.search && r.search) {
  const q = String(args.query ?? '').toLowerCase(), exact = /^select:/.test(q) ? q.slice(7).split(',').map((s) => s.trim().replace(/^mcp__a2a__/, '')) : null, words = q.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2)
  const found = exact ? r.hidden.filter((t) => exact.includes(names(t))) : r.hidden.map((t) => [words.filter((w) => `${t.name} ${t.description}`.toLowerCase().includes(w)).length + (words.includes(names(t)) ? 9 : 0), t]).filter(([n]) => n > 0).sort((a, b) => b[0] - a[0]).slice(0, 5).map(([, t]) => t)
  end(args, found.length ? JSON.stringify(found) : 'Nothing found.', { found: found.map(names) })
}
// The service is gone for this conversation, or it says that it could not answer: in the words that the real client or the service of this commit uses.
if (r.broken) end(args, r.broken, { failed: true, service: true })

const call = () => fetch(`${r.origin}/mcp`, { method: 'POST', headers: { ...r.headers, authorization: `Bearer ${r.access}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }) })
try {
  let res = await call()
  if (res.status === 401 && await renew()) res = await call()
  const body = await res.json(), answer = body.result?.content?.map((c) => c.text).join('') ?? `Error: ${body.error?.message ?? body.message ?? res.status}`
  end(args, answer, { service: true, ...(body.result?.isError || !body.result ? { failed: true } : {}) })
} catch (e) { end(args, `The call could not be made: ${e.message}`, { failed: true, service: true, probe_broken: true }) }
