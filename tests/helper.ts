/** The helper program that some agents need, exactly as published, on a made-up computer: its own home folder and a browser that only writes the address down. Contains no tests. */
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { get } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

type Obj = Record<string, any>
const PACKAGE = fileURLToPath(new URL('../node_modules/mcp-remote/', import.meta.url))
export const HELPER = JSON.parse(readFileSync(join(PACKAGE, 'package.json'), 'utf8')).version as string
const soon = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** `agree` is the person: it opens the address, decides, and returns where the browser is sent. */
export function computer(agree: (url: string) => Promise<URL>) {
  const home = mkdtempSync(join(tmpdir(), 'a2a-helper-')), browser = join(home, 'browser'), opened = join(home, 'opened'), running = new Set<ReturnType<typeof spawn>>()
  writeFileSync(browser, '#!/bin/sh\nprintf "%s\\n" "$1" >> "$HOME/opened"\n'); chmodSync(browser, 0o755)
  const pages = (): string[] => (existsSync(opened) ? readFileSync(opened, 'utf8').trim().split('\n') : [])
  const start = (file: string, args: string[]) => { const p = spawn(process.execPath, [join(PACKAGE, 'dist', file), ...args], { cwd: home, env: { PATH: process.env['PATH'], HOME: home, BROWSER: browser }, stdio: ['pipe', 'pipe', 'ignore'] }); running.add(p); p.stdin.on('error', () => {}); return p }
  return {
    pages,
    /** The command that the person runs once, before the agent is started. Returns its exit code. */
    signIn: async (...args: string[]): Promise<number | null> => {
      const n = pages().length, p = start('client.js', args), ended = new Promise<number | null>((r) => p.once('close', r)); p.stdout.resume()
      for (const end = Date.now() + 30_000; pages().length === n && p.exitCode === null; await soon(50)) if (Date.now() > end) throw new Error('the helper opened no page')
      // Not fetch: the helper takes its port from the address of the service, here another one each time, and fetch refuses a few ports.
      if (pages().length > n) { const back = await agree(pages()[n]!); await new Promise<void>((ok, no) => { get(back, (r) => { r.resume().once('end', ok) }).once('error', no) }) }
      return ended
    },
    /** The entry in the agent: what it says and gets, line by line. */
    agent: async (...args: string[]) => {
      const p = start('proxy.js', args), waiting = new Map<number, (m: Obj) => void>(); let n = 0
      createInterface({ input: p.stdout }).on('line', (line) => { const m = JSON.parse(line) as Obj; waiting.get(m['id'])?.(m); waiting.delete(m['id']) })
      p.once('close', () => { for (const answer of waiting.values()) answer({ error: { message: 'the helper ended' } }) })
      const ask = (method: string, params: Obj = {}): Promise<Obj> => new Promise((r) => { waiting.set(++n, r); p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`) })
      const hello = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agent', version: '1' } }); p.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
      return { hello: hello['result'] as Obj, ask, stop: () => { p.kill() } }
    },
    close: () => { for (const p of running) p.kill(); rmSync(home, { recursive: true, force: true }) },
  }
}
