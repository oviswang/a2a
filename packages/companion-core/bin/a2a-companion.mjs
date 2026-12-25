#!/usr/bin/env node
/** Command line of the Companion. Errors name a code only; causes may quote private content. */
import { spawnSync } from 'node:child_process'
import readline from 'node:readline/promises'
import { State, homeFor, homesFor, CLIENTS } from '../src/state.mjs'

const HELP = `用法：a2a-companion <命令> [--client claude_code|codex|other]

  mcp                     供客户端启动的本机 MCP 服务
  hook                    供客户端事件调用，从标准输入读取一个事件
  check <名称>            运行登记过的检查，只记录是否通过
  login [程序路径]        在你自己的终端登录；浏览器在另一台设备（例如手机）上时用它
  allow [代码] [--home <目录>]  在你自己的终端看完整内容并决定；不给代码则逐个显示等待中的请求
  status                  查看本机保存了什么
  pause | resume          暂停或恢复提醒和发送
  disable                 关闭当前项目的提醒并删除其记录
  capabilities            查看已验证的客户端能力
  probe [程序路径] [--home <目录>]  客户端更新后，用本机替身模型检查它；不登录，不付费
  uninstall [--keep-drafts]  退出登录并删除本机全部内容`

const [command, ...rest] = process.argv.slice(2)
const flag = (name) => { const i = rest.indexOf(`--${name}`); return i < 0 ? undefined : rest.splice(i, 2)[1] }
const has = (name) => { const i = rest.indexOf(`--${name}`); if (i >= 0) rest.splice(i, 1); return i >= 0 }
const say = (s) => process.stdout.write(`${s}\n`)
const stop = (message, code = 1) => { process.stderr.write(`${message}\n`); process.exit(code) }
for (const event of ['uncaughtException', 'unhandledRejection']) process.on(event, () => stop('a2a-companion: internal error'))

const insideAgent = !!(process.env.CLAUDECODE || process.env.CODEX_THREAD_ID)
const client = flag('client') ?? (process.env.CODEX_THREAD_ID ? 'codex' : 'claude_code')
if (!CLIENTS.includes(client)) stop(HELP, 2)
const state = new State(homeFor(client))
// The person's terminal cannot tell which of several folders a window uses, so what they decide holds for all of them.
const states = () => { const l = homesFor(client).map((h) => new State(h)); return l.length ? l : [state] }
const givenHome = ['allow', 'probe'].includes(command) ? flag('home') : undefined
/** Someone sitting at a terminal, not a command an agent started. */
const byPerson = () => { if (insideAgent || !process.stdin.isTTY || !process.stdout.isTTY) stop('请本人在自己的终端运行这条命令。', 3) }
const ask = async (q) => { const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); const a = await rl.question(q); rl.close(); return a.trim() }

const commands = {
  async mcp() {
    const { Bridge } = await import('../src/bridge.mjs')
    const resource = process.env.A2A_SERVICE_URL?.trim()
    const bridge = new Bridge({ state, resource: /^https?:\/\//.test(resource ?? '') ? resource : undefined })
    const end = async () => { await bridge.shutdown().catch(() => {}); process.exit(0) }
    for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, end)
    await bridge.rpc.closed
    await end()
  },
  /** Never blocks or changes the person's work: any problem is silence and exit code 0. */
  async hook() {
    for (const event of ['uncaughtException', 'unhandledRejection']) { process.removeAllListeners(event); process.on(event, () => process.exit(0)) }
    try {
      const { handleHook } = await import('../src/hook.mjs')
      const chunks = []
      for await (const c of process.stdin) chunks.push(c)
      const out = handleHook(client, JSON.parse(Buffer.concat(chunks).toString('utf8')), state)
      if (out) say(out)
    } catch { /* the event may hold private content, so nothing is printed */ }
  },
  async check() {
    const { Workspace } = await import('../src/workspace.mjs'), { addReceipt } = await import('../src/hook.mjs')
    const project = new Workspace(state).project(process.cwd()), test = project?.tests.find((t) => t.ref === rest[0])
    if (!test) stop('当前项目没有登记这个检查。', 2)
    const r = spawnSync(test.command, { shell: true, stdio: 'inherit' })
    // Not started or killed says nothing about the check itself.
    if (r.status !== null && r.status !== 127 && !project.paused && !state.read('paused')) try { addReceipt(state, project.id, test.ref, r.status === 0) } catch { /* no record; the check itself still counts */ }
    process.exit(r.status ?? 1)
  },
  /**
   * Signs in where the browser runs on another device and cannot reach our listener: the person brings back
   * the address it was sent to. That address is worth nothing without the verifier this process holds.
   */
  async login() {
    byPerson()
    const [{ Login, CONNECTION }, { Remote }, { Egress }, { capabilitiesOf, records, unchecked, updatedText, FIXED_MEANWHILE }] = await Promise.all(['oauth', 'remote', 'egress', 'capabilities'].map((m) => import(`../src/${m}.mjs`)))
    const resource = process.env.A2A_SERVICE_URL?.trim()
    if (!resource) stop('请先用 A2A_SERVICE_URL 给出服务地址，以 /mcp 结尾。', 2)
    const version = /\d+\.\d+\.\d+(-[\w.]+)?/.exec(spawnSync(rest[0] ?? (client === 'codex' ? 'codex' : 'claude'), ['--version'], { encoding: 'utf8' }).stdout ?? '')?.[0]
    // The same choice the bridge makes when this client starts it, so it finds the sign-in it expects.
    const can = capabilitiesOf(client, version, 'local_cli', records(state)), mode = can.can_bind_context ? 'session' : 'single_org'
    const egress = new Egress({ resource }), login = new Login({ state, egress, mode, name: CONNECTION[client] }), remote = new Remote({ egress, login, state })
    if (unchecked(can)) login.carryOver()
    if (unchecked(can) && login.kept) say(`${updatedText(can, `node "${process.argv[1]}" probe --client ${client} --home "${state.home}"`)}\n\n${FIXED_MEANWHILE}`)
    else if (mode === 'single_org') say(`这个版本（${version ?? '没有找到'}）没有验证过，登录后只能固定用一个组织，不能导出或邀请成员。`)
    if (login.tokens?.person) return say('已经登录。')
    const flow = await login.start().catch(() => stop('现在连不上服务，或服务的登录信息不正确。没有登录。'))
    say(`\n1. 在浏览器里打开这个链接，登录并同意：\n\n${flow.url}\n\n2. 同意后，如果页面显示“授权已完成”，就不用再做什么。\n   如果显示无法访问此网站，是正常的：复制地址栏里的完整地址（以 ${flow.redirect} 开头），在一分钟内粘贴到这里并按回车，过后它会失效。\n`)
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    let settled = false
    rl.on('line', async (line) => {
      if (!line.trim() || settled) return
      const ok = line.trim().startsWith(`${flow.redirect}?`) && await fetch(line.trim()).then((r) => r.ok, () => false)
      if (!ok && !settled) say('这不是这次登录的地址。请复制地址栏里的完整地址，粘贴后按回车。')
    })
    const done = await flow.done.then(() => true, () => false)
    settled = true; rl.close()
    if (!done) stop('没有完成登录：可能是点了拒绝，或地址超过一分钟已经失效。请重新运行刚才的命令。')
    await remote.whoami().catch(() => stop('已经授权，但没能读取账号信息。请重新运行这条命令。'))
    await remote.refreshCatalog().catch(() => {})
    say(`\n已登录：${login.tokens.person.alias}`)
  },
  async allow() {
    byPerson()
    const { Consent } = await import('../src/consent.mjs')
    const all = (givenHome ? [new State(givenHome)] : states()).map((s) => new Consent(s))
    const open = all.flatMap((consent) => (rest[0] === undefined ? consent.waiting() : [consent.pending(rest[0])]).filter(Boolean).map((a) => ({ consent, a })))
    if (!open.length) stop('没有这个待决定的请求，或它已过期。')
    for (const { consent, a } of open) {
      say(`\n${a.text}\n`)
      const yes = await ask('输入“同意”才会允许，直接回车则拒绝：') === '同意'
      if (!consent.pending(a.code)) { say('这个请求已过期。没有发送任何内容。'); continue }
      consent.answer(a.code, yes)
      say(yes ? '已允许一次。请回到你的智能体，重复刚才的操作。' : '已拒绝。没有发送任何内容。')
    }
  },
  async status() {
    for (const s of states()) say(`位置：${s.home}\n登录：${s.read('tokens') || s.read('tokens-single-org') ? '有' : '无'}\n启用提醒的项目：${Object.keys(s.read('projects', {})).length}\n草稿分区：${s.list('drafts').length}\n状态：${s.read('paused') ? '已暂停' : '正常'}`)
  },
  async pause() { for (const home of new Set([state.home, ...homesFor(client)])) new State(home).write('paused', true); say('已暂停：不提醒，也不发送。') },
  async resume() { byPerson(); for (const s of states()) s.remove('paused'); say('已恢复。每次发送仍会先请你确认。') },
  async disable() {
    const { Workspace } = await import('../src/workspace.mjs')
    say(states().filter((s) => new Workspace(s).disable(process.cwd())).length ? '已关闭此项目的提醒，并删除其记录。' : '此项目没有启用提醒。')
  },
  async capabilities() {
    const { records, own, capabilitiesOf, CAPABILITIES } = await import('../src/capabilities.mjs')
    const all = [...records(), ...states().flatMap(own)]
    for (const r of all) { const c = capabilitiesOf(r.client, r.version, r.runtime, all); say(`${r.client} ${r.version} ${r.runtime} ${r.os} ${r.probed_at?.slice(0, 10)}${c.known ? '' : '（这台电脑上不算）'}  ${CAPABILITIES.map((k) => `${k}=${c[k]}`).join(' ')}`) }
    say('没有列出的版本、系统和环境一律关闭。')
  },
  async probe() {
    const { probe } = await import('../probe/run.mjs')
    const program = rest[0] ?? (client === 'codex' ? 'codex' : 'claude')
    const record = await probe(client, program, say).catch((e) => stop(e?.code === 'CLIENT_NOT_FOUND' ? `没有找到 ${program}。请在命令里写上它的路径。\n${program} was not found. Add its path to the command.` : '检查没有完成，什么也没有改变。请再运行一次。\nThe check did not finish and nothing was changed. Please run it again.'))
    for (const s of givenHome ? [new State(givenHome)] : states()) s.write(`evidence/${record.client}-${record.version}-${record.runtime}`, record)
    const yes = record.observed.can_bind_context.result, all = Object.values(record.observed).every((o) => o.result)
    say(yes ? `已检查 ${record.version}：可以每次会话选择组织。请新开一次会话，原来的登录继续有效。\nChecked ${record.version}: you can choose an organization per session. Start a new session; your earlier sign-in works again.`
      : `已检查 ${record.version}：没能证实会话是分开的，所以只能固定用一个组织。\nChecked ${record.version}: separate sessions could not be proven, so only one fixed organization can be used.`)
    if (!all) say('上面“未证实”的功能保持关闭。\nWhat is listed above as 未证实 (not proven) stays off.')
  },
  async uninstall() {
    if (!insideAgent && process.stdin.isTTY && await ask('删除 A2A 在本机的全部内容？输入“删除”继续：') !== '删除') return say('没有改动。')
    if (insideAgent) byPerson()
    const { wipe } = await import('../src/oauth.mjs'), keepDrafts = has('keep-drafts'), homes = homesFor(client)
    if (!homes.length) return say('本机没有 A2A 的内容。')
    let left = 0
    for (const home of homes) {
      try {
        const told = await wipe(new State(home), { keepDrafts })
        say(`已清理：${home}${told ? '' : '\n  没能通知服务停用这个连接。请在其他客户端说“停用客户端连接”。'}`)
      } catch { left++; say(`没有清理干净，请手动删除：${home}`) }
    }
    if (left) stop('卸载没有完成。')
    say('已退出登录，并删除本机的临时文件、队列、缓存、确认和凭据。已经共享的内容不受影响。')
  },
}
if (!commands[command]) stop(HELP, command ? 2 : 0)
await commands[command]()
