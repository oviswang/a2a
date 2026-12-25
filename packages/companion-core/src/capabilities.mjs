/**
 * What each client was actually seen to do. A capability is true only when an evidence record for
 * exactly this client, version and runtime, made on this kind of computer, says it was observed; everything else is off.
 * It only says what the client can be relied on for. Every right is decided by the service.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sha256url } from './state.mjs'

export const CAPABILITIES = ['can_bind_context', 'can_confirm', 'can_hook_tools', 'can_hook_stop', 'can_read_selected', 'can_return_context']
export const RUNTIMES = ['local_cli', 'ide', 'cloud', 'other']
/** Rises only when the bridge or the hooks rely on something in a client that `probe` did not look for before. Then every record has to be made again. */
export const ADAPTER = 1
const SHIPPED = new URL('../evidence/', import.meta.url)

const shipped = () => fs.readdirSync(SHIPPED).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(new URL(f, SHIPPED), 'utf8')))
/** Records a person made on this machine with `probe` count the same as the shipped ones. */
export const own = (state) => state.list('evidence').map((n) => state.read(`evidence/${n}`)).filter(Boolean)
export const records = (state) => [...shipped(), ...(state ? own(state) : [])]

/** Where an organization rules over a client on a computer, as the clients themselves read it. Rules that come from the client's own account or from the system's device management are not in a file, so nothing is said about them. */
const MANAGED = {
  claude_code: { dir: { linux: '/etc/claude-code', darwin: '/Library/Application Support/ClaudeCode', win32: 'C:\\Program Files\\ClaudeCode' }, files: ['managed-settings.json', 'managed-mcp.json'], more: 'managed-settings.d' },
  codex: { dir: { linux: '/etc/codex', darwin: '/etc/codex', win32: 'C:\\ProgramData\\OpenAI\\Codex' }, files: ['managed_config.toml', 'requirements.toml'] },
}
/** 'none found', 'managed:' with a digest of what is there, or 'unknown' where nobody looked. The content goes nowhere. */
export function policyOf(client, platform = os.platform(), root = '') {
  const { dir, files, more } = MANAGED[client] ?? {}, at = dir?.[platform] && root + dir[platform]
  if (!at) return 'unknown'
  const read = (f) => { try { return fs.readFileSync(path.join(at, f), 'utf8') } catch (e) { return ['ENOENT', 'ENOTDIR'].includes(e.code) ? null : e.code } }
  const parts = more ? (() => { try { return fs.readdirSync(path.join(at, more)).sort().map((f) => path.join(more, f)) } catch { return [] } })() : []
  const found = [...files, ...parts].map((f) => [f, read(f)]).filter(([, text]) => text !== null)
  return found.length ? `managed:${sha256url(JSON.stringify(found)).slice(0, 16)}` : 'none found'
}
const here = (client) => ({ os: `${os.platform()}-${os.arch()}`, policy: policyOf(client) })
/** A record without its system, adapter or policy says too little to count. */
const holds = (r, at) => r.adapter === ADAPTER && r.os === at.os && typeof r.policy === 'string' && (!at.policy.startsWith('managed') || r.policy === at.policy)

const proven = (r, c) => r?.observed?.[c]?.result === true && !!r.observed[c].evidence && !!r.probed_at
/** @param at the computer asked about. `elsewhere`: this version was checked, but not on one like it. */
export function capabilitiesOf(client, version, runtime, all, at = here(client)) {
  const same = all.filter((r) => r.client === client && r.version === version && r.runtime === runtime), matching = same.filter((r) => holds(r, at))
  const row = Object.fromEntries(CAPABILITIES.map((c) => [c, matching.some((r) => proven(r, c))]))
  return { client, version: version ?? 'unknown', runtime, known: matching.length > 0, elsewhere: same.length > matching.length && !matching.length, checked_at: matching.at(-1)?.probed_at ?? null, os: at.os, trust: matching.at(-1)?.trust ?? 'unknown', policy: at.policy, ...row }
}

/** A client the probe can check, in a version nobody has checked yet on a computer like this one. A version that was checked and failed is not one. */
export const unchecked = (can) => can.runtime === 'local_cli' && can.version !== 'unknown' && !can.known
const TITLE = { claude_code: 'Claude Code', codex: 'Codex' }
/** Why this version may not choose an organization per session although the person did before, and what helps. Chinese and English, for the person. */
export const updatedText = ({ client, version, elsewhere }, command) => elsewhere
  ? `你的 ${TITLE[client]} ${version} 还没有在这台电脑的系统上检查过，所以暂时不能每次会话选择组织。你的登录还在。运行这条命令检查：${command}\n${TITLE[client]} ${version} has not been checked on this kind of computer, so choosing an organization per session is paused. Your sign-in is kept. Run this to check: ${command}`
  : `你的 ${TITLE[client]} 更新到了 ${version}，Companion 还没有在这个版本上检查过，所以暂时不能每次会话选择组织。你的登录还在。运行这条命令检查：${command}\n${TITLE[client]} was updated to ${version}. The Companion has not been checked with it, so choosing an organization per session is paused. Your sign-in is kept. Run this to check: ${command}`
/** Said when the person signs in with one fixed organization meanwhile. */
export const FIXED_MEANWHILE = '这次登录会固定用一个组织。自动查找先关闭，直到你在授权页面上为这个连接同意。原来的登录不变。\nThis sign-in works with one fixed organization. Automatic lookup is off until you agree to it for this connection on the page. Your earlier sign-in stays as it is.'

const NAMES = { 'claude-code': 'claude_code', 'codex-mcp-client': 'codex' }
/** Which client and runtime this process was started by. Anything not recognised stays `other`. */
export function identify(clientInfo, env = process.env) {
  const client = NAMES[clientInfo?.name] ?? 'other', version = typeof clientInfo?.version === 'string' ? clientInfo.version : null
  let runtime = 'other'
  if (client === 'claude_code') {
    const entry = env.CLAUDE_CODE_ENTRYPOINT ?? ''
    runtime = env.CLAUDE_CODE_REMOTE === 'true' ? 'cloud' : ['cli', 'sdk-cli'].includes(entry) ? 'local_cli' : /vscode|jetbrains|ide/.test(entry) ? 'ide' : 'other'
  } else if (client === 'codex' && env.A2A_RUNTIME === 'local_cli') runtime = 'local_cli'
  // Codex does not say whether its terminal or an editor started us, so its config has to.
  return { client, version, runtime }
}
