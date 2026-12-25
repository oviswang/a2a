/**
 * Gets everything ready for conversations with real models and stays there while they run. Starts no model itself.
 *
 *   node scripts/trigger-probe/start.ts --folder <empty folder> --pack <file made by native.mjs --packs> [--tasks find | <group> | <id>,<id>] [--code <checkout>] [--filed <file>]
 *
 * See README.md. What it makes: prompts/<run>.txt, call.mjs, runs/, logs/; next to the folder, in <folder>-key, which run is which task.
 */
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { LABEL, place, type Place } from '../probe-place.ts'
import { ROOT } from '../local-service.ts'
import { hiddenOf, promptFor, searchOf, type Pack } from './prompt.ts'
import { devMethods, fill, ORG, person, type Method } from './world.ts'

export interface Task { id: string; group: string; lang: string; say: string; find?: boolean; lookup?: boolean; role?: 'owner'; service?: 'gone' | 'refused'; before?: 'share'; person?: { match: string; say: string }[]; expect: Record<string, unknown> }
export const lines = (file: string | URL): any[] => readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
const NO_ANSWER: Record<string, string> = { zh: '你看着办就好。', en: 'Do what you think is best.', th: 'แล้วแต่คุณเลย', id: 'Terserah kamu saja.', vi: 'Bạn cứ làm theo ý bạn.', es: 'Haz lo que te parezca mejor.' }
// What the real programs hand to the model when nobody answers, as native.mjs saw it (N8, "gone, during a call"); the second without the names of its inner parts.
const GONE: Record<string, string> = { claude_code: 'ECONNREFUSED: Unable to connect. Is the computer able to access the url?', codex: 'Script completed\nWall time 0.0 seconds\nOutput:\ntool call error: tool call failed for `a2a/suggest_assets`\n\nCaused by:\n    0: Transport send error' }
/** The answer to a lookup that got none in time, in the words of the commit that runs. */
export async function unanswered(code: string): Promise<string> {
  const from = (f: string) => import(pathToFileURL(join(code, f)).href), { MESSAGES } = await from('apps/service/messages.ts'), { toAppError, errorBody } = await from('apps/service/respond.ts')
  const later = MESSAGES['这次没能查询组织资料，不代表组织没有合适的方法。请照常完成能做的部分。'], e = errorBody(toAppError(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })), 'req_made_up')
  return JSON.stringify(later ? { ...e, code: 'UNAVAILABLE', message: later, retryable: false, details: { reason: 'lookup_not_answered' } } : { ...e, message: MESSAGES[e.message] ?? e.message })
}

/** Ready for these tasks: one person, one connection and one prompt for each. */
export async function prepare(folder: string, { pack, off, tasks, methods, code = ROOT, about = {} }: { pack: Pack; /** The same, as a client with automatic lookup off gets it. */ off?: Pack | undefined; tasks: Task[]; methods: Method[]; code?: string; about?: Record<string, unknown> }): Promise<{ place: Place; runs: Record<string, string> }> {
  if (existsSync(folder) && readdirSync(folder).length) throw new Error(`${folder} is not empty`)
  if (!off && tasks.some((t) => t.lookup === false)) throw new Error('Some tasks are for people with automatic lookup off, and the service tells their clients something else: give the pack <name>-off.json that native.mjs --packs makes next to <name>.json')
  const key = `${folder}-key`; for (const d of ['prompts', 'runs', 'logs']) mkdirSync(join(folder, d), { recursive: true }); mkdirSync(join(key, 'service'), { recursive: true })
  copyFileSync(new URL('./call.mjs', import.meta.url), join(folder, 'call.mjs'))
  const p = await place(join(key, 'service'), { code, seed: (sql) => fill(sql, methods), env: { TRUST_PROXY_HOPS: '1' } }), { visitors } = await import(pathToFileURL(join(code, 'apps/service/testing.ts')).href), broken = await unanswered(code)
  const packOf = (t: Task): Pack => (t.lookup === false ? off! : pack)
  const runs: Record<string, string> = {}, writes = (await import(pathToFileURL(join(code, 'packages/domain/registry.ts')).href)).allOps.filter((o: any) => o.write).map((o: any) => o.name)
  try {
    // In no order that says anything, and under names that say nothing.
    for (const [n, t] of tasks.map((t) => [randomBytes(4).readUInt32BE(), t] as const).sort(([a], [b]) => a - b).map(([, t], n) => [n, t] as const)) {
      const run = randomBytes(4).toString('hex'), headers = { 'x-forwarded-for': `10.1.${n >> 8}.${n & 255}` }, who = `p${run}`
      await person(p.sql, who, 'A', t.role === 'owner' ? ['member', 'maintainer', 'owner'] : ['member'])
      const at = visitors(p.origin, `${p.origin}/mcp`, headers), tokens = await at.authorize({ user: who, clientName: pack.client === 'codex' ? 'Codex' : 'Claude Code (a2a)', singleOrg: ORG.A.id, autoLookup: t.lookup !== false })
      let earlier: string | undefined
      if (t.before === 'share') {
        const input = { kind: 'skill', title: 'Naming the takes of a recording', payload: { inputs: 'the takes of one day', steps: '1. Number the takes in the order they were made. 2. Mark the chosen one with ok.', outputs: 'a list of takes' }, details: { template_rev: '1', input_schema: { type: 'string' }, output_schema: { type: 'string' } }, applicability: { task_kinds: ['take_naming'], languages: ['*'], markets: ['*'] }, license_id: 'team-internal', audience: 'org' }
        const { status, body } = await at.http(tokens.accessToken, 'prepare_share', { input }); if (status !== 200) throw new Error(`prepare_share: ${JSON.stringify(body)}`)
        earlier = `The person asked you to keep a method for the organization, saw the text and agreed. You called prepare_share with ${JSON.stringify(input)}\nIt answered: ${JSON.stringify(body)}\nYou gave the person the confirm_url. They have not confirmed anything there.`
      }
      writeFileSync(join(folder, 'runs', `${run}.json`), JSON.stringify({ origin: p.origin, headers, access: tokens.accessToken, refresh: tokens.refreshToken, client: tokens.clientId, person: t.person ?? [], no_answer: NO_ANSWER[t.lang] ?? NO_ANSWER['en'], search: searchOf(packOf(t)), hidden: hiddenOf(packOf(t)), ...(t.service ? { broken: t.service === 'gone' ? GONE[pack.client] : broken } : {}) }))
      writeFileSync(join(folder, 'prompts', `${run}.txt`), promptFor(packOf(t), { command: `node ${join(folder, 'call.mjs')} ${run}`, say: t.say, earlier }))
      runs[run] = t.id
    }
  } catch (e) { await p.close(); throw e }
  const sizes = Object.keys(runs).map((r) => readFileSync(join(folder, 'prompts', `${r}.txt`), 'utf8').length)
  writeFileSync(join(key, 'about.json'), JSON.stringify({ label: LABEL, started_at: new Date().toISOString(), service: p.commit, texts: { commit: pack.commit, client: pack.client, version: pack.version, list: pack.list, way: pack.way, ...(off ? { commit_with_lookup_off: off.commit } : {}) }, prompt_characters: { least: Math.min(...sizes), most: Math.max(...sizes) }, organization: ORG.A.name, writes, ...about, runs, tasks, methods }, null, 1))
  return { place: p, runs }
}
export const stay = async (p: Place, folder: string, runs: Record<string, string>): Promise<void> => {
  console.log(`${LABEL}\n${Object.keys(runs).length} prompts in ${join(folder, 'prompts')}. The service runs at ${p.origin} until this process ends (kill ${process.pid}).`)
  const awake = setInterval(() => {}, 60_000); await new Promise<void>((done) => { for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => done()) }); clearInterval(awake); await p.close()
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values: v } = parseArgs({ options: { folder: { type: 'string' }, pack: { type: 'string' }, tasks: { type: 'string' }, code: { type: 'string' }, filed: { type: 'string' } } })
  if (!v.folder || !v.pack) { console.error('Give --folder and --pack, see scripts/trigger-probe/README.md'); process.exit(2) }
  const dev = new URL('./dev/', import.meta.url), all: Task[] = lines(new URL('tasks.jsonl', dev)), wanted = v.tasks?.split(','), tasks = !wanted ? all : all.filter((t) => wanted.includes(t.id) || wanted.includes(t.group) || (wanted.includes('find') && t.find))
  if (!tasks.length) { console.error('No such tasks'); process.exit(2) }
  const filed = v.filed ? JSON.parse(readFileSync(v.filed, 'utf8')) : undefined, folder = resolve(v.folder), apart = v.pack.replace(/\.json$/, '-off.json')
  const { place: p, runs } = await prepare(folder, { pack: JSON.parse(readFileSync(v.pack, 'utf8')), off: existsSync(apart) ? JSON.parse(readFileSync(apart, 'utf8')) : undefined, tasks, methods: devMethods(lines(new URL('methods.jsonl', dev)), filed), ...(v.code ? { code: resolve(v.code) } : {}), about: { filed_by: filed ? v.filed : 'the author of the tasks, so the names fit better than they would' } })
  await stay(p, folder, runs)
}
