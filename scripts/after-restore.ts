/**
 * node scripts/after-restore.ts      (bash scripts/operator.sh after-restore)
 * What the operator does with a restored database before any service uses it, whichever way it came back: from a backup file or by the host's point-in-time recovery.
 * First it ends every old way in and pauses every organization, unless that is done already. The pause lets owners in, and an owner who was removed after the copy
 * was made is an owner again. So it lists the owners, and the operator removes whoever is none any more. It asks on standard input and changes nothing without an answer.
 * With the address of the database that was in use before, it first compares the two and does again by itself whatever was taken back since. See compare-old.ts.
 * Without it, a record kept apart (keepRecord) does the same up to the day it was made. Whatever came later only the people of each organization know, so then
 * every organization has to be confirmed by itself, and the database stays shut until all are.
 * Refuses while a service is connected, because then this is the database in use. Uses MIGRATE_DATABASE_URL, the table owner.
 */
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { Db } from '#core/db.ts'
import { AppError } from '#core/errors.ts'
import type { Env } from '#core/types.ts'
import { removeOwnerRestored } from '#domain/connect.ts'
import { admitRestored, confirmOwners, ownersConfirmed, SERVICES } from './admission.ts'
import { paused, READING, shutOut, withClient } from './backup.ts'
import { compare, left, NoEvidence, readRecord, summary, takeBackAgain, type Difference, type Kept } from './compare-old.ts'

const time = (d: Date): string => `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`
/** Enough to know somebody by, and no address on a screen that may be photographed. */
export const masked = (email: string | null): string => email ? email.replace(/^(.)[^@]*/u, '$1***') : '没有邮箱'
export interface Owner { org_id: string; org: string; user_id: string; alias: string; email: string | null; joined_at: Date }

export const inUse = (url: string): Promise<number> => withClient(url, async (c) => (await c.query(SERVICES)).rows[0].n)
export const owners = (url: string): Promise<Owner[]> => withClient(url, async (c) => (await c.query(`SELECT m.org_id, o.name AS org, m.user_id, m.alias, u.verified_email AS email, m.joined_at FROM memberships m JOIN orgs o ON o.id=m.org_id JOIN users u ON u.id=m.user_id
  WHERE m.status='active' AND 'owner'=ANY(m.permissions) ORDER BY o.created_at, o.id, m.joined_at, m.user_id`)).rows, READING)
/** The last thing the ledger knows of: whatever happened later is missing here. */
const until = (url: string): Promise<Date | null> => withClient(url, async (c) => (await c.query(`SELECT max(at) AS at FROM audit_log WHERE actor<>'operator'`)).rows[0].at, READING)
const members = (url: string, org: string, email: string): Promise<{ user_id: string }[]> => withClient(url, async (c) => (await c.query(`SELECT m.user_id FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.org_id=$1 AND m.status='active' AND lower(u.verified_email)=lower($2)`, [org, email])).rows, READING)
export async function remove(url: string, o: Pick<Owner, 'org_id' | 'user_id'>, next: string | null, stays = false): Promise<void> {
  const db = new Db(url, 1), env = { db, now: () => new Date(), log: () => {} } as unknown as Env
  try { await removeOwnerRestored(env, o.user_id, o.org_id, next, stays) } finally { await db.close() }
}

const LIVE = '✗ 有服务正连着这个数据库，说明它正在使用，不是刚恢复、还没有启用的库。什么都没有改动。\n请核对粘贴的是新库的 External Database URL。如果已经把服务指向了新库，先在 Render 暂停服务 a2a-api，再运行同一条命令。'
/** Whether nothing differs any more. Changes only what the operator agreed to. */
async function settle(old: string | Kept, url: string, say: (line: string) => void, ask: (question: string) => Promise<string | null>): Promise<Difference | null> {
  const its = typeof old === 'string' ? '旧库' : '撤销清单'
  for (;;) {
    let d: Difference; try { d = await compare(old, url) } catch (e) { if (!(e instanceof NoEvidence)) throw e; say(`\n✗ 不能用${its}核对：${e.message}。\n先不要让服务使用这个库。`); return null }
    const todo = left(d) - d.open.length
    say(`\n已和${its}比对。它的记录到 ${d.upTo ? time(d.upTo) : '—'} 为止。${left(d) ? '备份之后撤回、停用或删除的，在这里还有：' : '✓ 备份之后撤回、停用或删除的，这里都一致，没有遗漏。'}`); for (const l of summary(d)) say(l)
    if (d.missing) say(`  备份之后才加入的 ${d.missing} 位成员不在这个库里，开放以后要重新邀请。`)
    if (!todo) return d
    if ((await ask(`按${its}把这 ${todo} 项在这个库里再做一遍。确定就输入 again 再按回车：`))?.trim() !== 'again') { say('没有改动。'); return d }
    if (await inUse(url)) { say(LIVE); return null }
    await takeBackAgain(url, d); say('✓ 已照${its}做完，再比对一次。')
  }
}
/** `ask` shows a question and gives the answer, or null when nobody is there any more. `old`: the database that was in use before, if it can still be read. True: nothing is left open and the operator has confirmed every owner. */
export async function afterRestore(url: string, say: (line: string) => void, ask: (question: string) => Promise<string | null>, old?: string | Kept): Promise<boolean> {
  const whole = typeof old === 'string'
  const free = async (): Promise<boolean> => { if (!await inUse(url)) return true; say(LIVE); return false }
  if (!await free()) return false
  const at = await until(url); say(`这个数据库里最后一条操作记录：${at ? time(at) : '没有'}。之后发生的事，这里都没有。`)
  if (await paused(url).then(() => true, () => false)) say('✓ 旧的连接和邀请都已失效，所有组织都已暂停')
  else {
    say('\n这个库里旧的连接还能用，组织也没有暂停。接下来会：断开所有智能体，作废所有邀请，暂停所有组织，清空大家给 A2A.FUN 团队的反馈文字。\n只能对刚恢复、还没有启用的库这样做。')
    if ((await ask('确定这是恢复出来的新库，就输入 close 再按回车：'))?.trim() !== 'close') { say('\n什么都没有改动。'); return false }
    if (!await free()) return false
    say(`✓ 已断开、作废并暂停，逐项核对过：${await shutOut(url)} 个组织`)
  }
  if (old) { if (!await settle(old, url, say, ask)) return false }
  if (!whole) say(old ? '\n撤销清单写好之后又发生的事，它不知道。那之后撤回、停用或删除的，要由每个组织的所有者在开放之前自己再做一遍。' : '\n没有旧库可以比对。上面那个时间之后撤回、停用或删除的，要由每个组织的所有者在开放之前自己再做一遍。')
  for (;;) {
    const all = await owners(url); let last = ''
    say(`\n现在能进入的只有下面 ${all.length} 位所有者。上面那个时间之后才被移除、退出或收回所有者权限的人，也会在里面：`)
    all.forEach((o, i) => { if (o.org_id !== last) say(`\n${o.org}（${o.org_id}）`); last = o.org_id; say(`  ${i + 1}. ${o.alias} · ${masked(o.email)} · ${o.joined_at.toISOString().slice(0, 10)} 加入`) })
    say('\n拿不准的，先问这个组织的其他所有者，不要猜。')
    const said = (await ask('有人已经离开，就输入他前面的数字，例如 2。只是不再当所有者、人还在，就在数字后面加 member，例如 2 member。全部正确，就输入 ok。然后按回车：'))?.trim()
    if (said === undefined) { say('\n✗ 还没有核对完。先不要让服务使用这个库。再运行同一条命令可以接着核对。'); return false }
    if (said.toLowerCase() === 'ok') {
      if (!await free()) return false
      const d = old ? await settle(old, url, say, ask) : undefined; if (d === null) return false
      if (d && left(d)) { say(`✗ 和${whole ? '旧库' : '撤销清单'}还有没处理完的差别，不能启用。`); continue }
      if (!whole) {
        const orgs = [...new Map((await owners(url)).map((o) => [o.org_id, o.org]))], wait: string[] = []
        say('\n没有旧库作证，每个组织都要单独确认：先联系这个组织的人，问清楚现在的所有者是谁。')
        for (const [id, name] of orgs) {
          if (await ownersConfirmed(url, id)) { say(`✓ “${name}”（${id}）已经确认过。`); continue }
          if ((await ask(`“${name}”（${id}）的人已经确认上面的所有者没有错，就输入 confirmed。还没有联系上，就直接按回车：`))?.trim() !== 'confirmed') { wait.push(name); continue }
          if (!await free()) return false
          await confirmOwners(url, id); say('✓ 已记下。')
        }
        if (wait.length) { say(`\n✗ 还有 ${wait.length} 个组织没有确认：${wait.join('、')}。整个库继续关着，服务不会在上面启动。\n已确认的已经记下，联系上以后再运行同一条命令，只会问剩下的。`); return false }
        if (!await free()) return false
      }
      await paused(url)      // read back once more: nothing may have opened in the meantime
      say(`✓ 已记下核对结果，编号 ${await admitRestored(url, { compared: whole, ...(d ? { [whole ? 'old_until' : 'record_until']: d.upTo } : {}), copy_until: at })}。没有这条记录，服务不会在这个库上启动。`); return true
    }
    const [, n, only] = /^(\d{1,6})(\s*member)?$/i.exec(said) ?? [], o = n ? all[Number(n) - 1] : undefined, stays = !!only
    if (!o) { if (said) say('没有这个数字，什么都没有改动。'); continue }
    let next: string | null = null
    if (!all.some((x) => x.org_id === o.org_id && x.user_id !== o.user_id)) {
      const email = (await ask(`${o.alias} 是“${o.org}”唯一的所有者。输入接手的人的邮箱，他要已经是这个组织的成员。不改就直接按回车：`))?.trim()
      if (!email) { say('没有移除，什么都没有改动。'); continue }
      const found = (await members(url, o.org_id, email)).filter((m) => m.user_id !== o.user_id)
      if (found.length !== 1) { say(found.length ? '这个邮箱在组织里有几个账号，不能确定是哪一个。什么都没有改动。' : '这个组织里没有其他成员用这个邮箱。什么都没有改动。'); continue }
      next = found[0]!.user_id
    }
    const word = stays ? 'member' : 'remove', who = `${o.alias} · ${masked(o.email)}`
    if ((await ask(`${stays ? `让 ${who} 留在“${o.org}”，但不再是所有者` : `把 ${who} 从“${o.org}”移除`}${next ? '，并把所有者交给接手的人' : ''}。确定就输入 ${word} 再按回车：`))?.trim() !== word) { say(stays ? '什么都没有改动。' : '没有移除，什么都没有改动。'); continue }
    if (!await free()) return false
    try { await remove(url, o, next, stays); say(stays ? `✓ ${o.alias} 不再是“${o.org}”的所有者，其他权限不变。` : `✓ 已移除 ${o.alias}。他进不了“${o.org}”，他的其他组织不受影响。`) } catch (e) { if (!(e instanceof AppError)) throw e; say(`✗ 没有移除：${e.message}`) }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env['MIGRATE_DATABASE_URL']; if (!url) { console.error('Set MIGRATE_DATABASE_URL to the owner of the restored database'); process.exit(2) }
  const input = createInterface({ input: process.stdin }), lines = input[Symbol.asyncIterator]()
  const ask = async (q: string): Promise<string | null> => { process.stdout.write(`\n${q}`); const l = await lines.next(); return l.done ? null : l.value }
  try {
    const kept = process.env['OLD_RECORD'], done = await afterRestore(url, (l) => console.log(l), ask, process.env['OLD_DATABASE_URL'] || (kept ? readRecord(readFileSync(kept, 'utf8')) : undefined)); input.close(); if (!done) process.exit(1)
    console.log('\n✓ 核对完了。现在可以把服务指向这个库。其他成员还进不来，要等每个组织的所有者登录、重做备份之后的撤销，再自己开放。\n步骤见 docs/deploy.md 第六节。')
  } catch (e) { console.error(`\n✗ 没有完成：${(e as Error).message}\n先不要让服务使用这个库。再运行同一条命令可以接着做。`); process.exit(1) }
}
