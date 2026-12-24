#!/usr/bin/env node
/**
 * node cli.mjs --series <name>[,<name>] --row <file.json> [--to http://127.0.0.1:PORT/v1/connectors/ID/events]
 * The signing key comes from A2A_CONNECTOR_SECRET. Without --to it prints the signed request and sends nothing.
 */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { sign, toEvent } from './map.mjs'

const stop = (message) => { console.error(message); process.exit(2) }
try {
  const { values } = parseArgs({ options: { series: { type: 'string' }, row: { type: 'string' }, to: { type: 'string' } } })
  if (!values.series || !values.row) stop('usage: cli.mjs --series <name>[,<name>] --row <file.json> [--to <local stub url>]')
  const secret = process.env.A2A_CONNECTOR_SECRET || stop('A2A_CONNECTOR_SECRET is not set')
  let row
  try { row = JSON.parse(readFileSync(values.row, 'utf8')) } catch { stop('cannot read the row file as JSON') }
  const body = JSON.stringify(toEvent(row, values.series.split(',')))
  const headers = sign(secret, body)
  if (!values.to) console.log(JSON.stringify({ headers, body }))
  else {
    // Never tested against a real service, so it only talks to a stub on this machine.
    const url = new URL(values.to)
    if (!['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) stop('only a local stub address is accepted')
    const r = await fetch(url, { method: 'POST', headers, body, redirect: 'error' })
    console.log(JSON.stringify({ status: r.status, reply: await r.json().catch(() => null) }))
    if (r.status !== 202) process.exitCode = 1
  }
} catch (e) { stop(e.message) }
