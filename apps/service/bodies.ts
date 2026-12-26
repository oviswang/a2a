/** Reading what a caller sends: how much, in what form, and how much of it the whole service holds at the same moment. */
import express, { type Request, type RequestHandler, type Response } from 'express'
import { HttpError, refuseDeep, tooMany } from './respond.ts'

const KB = 1024, MB = 1024 * KB, ORDINARY = 16 * KB, SMALL = 256 * KB, TINY = 2 * KB
/** Far more than any operation takes. Each value costs many times its two or three characters in memory. */
export const MAX_VALUES = 10_000
const busy = () => new HttpError(503, 'UNAVAILABLE', '服务现在很忙，这次没有执行。请稍后重试。', { 'Retry-After': '5' })

/** So much of something at once. Whoever finds none waits in line, first come first served. */
class Room {
  #free: number; readonly #most: number; readonly #waitMs: number; readonly #line: { size: number; go: () => void }[] = []
  constructor(size: number, most: number, waitMs: number) { this.#free = size; this.#most = most; this.#waitMs = waitMs }
  get awaited(): boolean { return this.#line.length > 0 }
  has(size: number): boolean { return !this.#line.length && size <= this.#free }
  /** Resolves to what gives the place back. `full` makes the answer for a line that is too long. `latest`: when to stop waiting, if that is sooner. */
  async take(size: number, full: () => Error, latest = Infinity): Promise<() => void> {
    if (this.has(size)) this.#free -= size
    else {
      if (this.#line.length >= this.#most) throw full()
      await new Promise<void>((go, no) => {
        const mine = { size, go: () => { clearTimeout(timer); go() } }
        const timer = setTimeout(() => { this.#line.splice(this.#line.indexOf(mine), 1); this.#next(); no(busy()) }, Math.max(0, Math.min(this.#waitMs, latest - Date.now())))
        this.#line.push(mine)
      })
    }
    return () => { this.#free += size; this.#next() }
  }
  #next(): void { while (this.#line.length && this.#line[0]!.size <= this.#free) { const first = this.#line.shift()!; this.#free -= first.size; first.go() } }
}

/** The parser wraps what `verify` throws in an error of its own, which carries the answer along. */
const refuse = (status: number, message: string): never => { throw Object.assign(new Error('refused'), { answer: new HttpError(status, 'INVALID', message) }) }
/** Counted before parsing, in the bytes as sent: every value but the first follows one of these, outside of strings. */
function refuseMany(_req: unknown, _res: unknown, body: Buffer, encoding: string): void {
  if (encoding !== 'utf-8') refuse(415, '请求体只接受 UTF-8。')
  let quoted = false, n = 0
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (quoted) { if (c === 0x5c) i++; else if (c === 0x22) quoted = false }
    else if (c === 0x22) quoted = true
    else if ((c === 0x2c || c === 0x5b || c === 0x7b) && ++n > MAX_VALUES) refuse(422, '请求体里的值过多，请分成几次发送。')
  }
}

/** Somebody goes on working without an answer to this one. So it waits no longer than `latest`, and `unserved` is told instead of a refusal when there was no place. */
export interface Lookup { latest: number; unserved: () => void }
/**
 * JSON bodies for the whole service. One person gets four ordinary ones at a time, up to 16 KB each, or one that is larger. All
 * together hold 2.5 MB of those up to 256 KB and 8 MB of the larger ones, from before the first byte is read until the answer is
 * ready, so that neither kind waits for the other. The rest waits unread, for a while. While somebody waits, a body has to come
 * at a pace that ends within ten seconds. A person's own place is kept until the answer is fetched, so that few lie here unread.
 * Only a tiny body is read before it has a place, eight of one person at a time: `lookupIn` has to see whether it is a lookup.
 */
export function bodyReader({ waitMs = 20_000, tickMs = 500, fetchMs = 60_000 } = {}): (limit: number, personOf: (res: Response) => string, lookupIn?: (req: Request, res: Response) => Lookup | undefined) => RequestHandler {
  const small = new Room(160 * ORDINARY, 300, waitMs), large = new Room(8 * MB, 40, waitMs), people = new Map<string, { room: Room; used: number; early: number }>()
  const mine = (person: string) => { let p = people.get(person); if (!p) people.set(person, p = { room: new Room(4, 20, waitMs), used: 0, early: 0 }); return p }
  const place = async (person: string, size: number, latest?: number): Promise<{ ready: () => void; leave: () => void }> => {
    const p = mine(person); p.used++
    let own: (() => void) | undefined
    const leave = () => { own?.(); if (--p.used === 0) people.delete(person) }
    try {
      own = await p.room.take(size > ORDINARY ? 4 : 1, () => tooMany(5), latest)
      return { ready: await (size > SMALL ? large : small).take(Math.max(size, ORDINARY), busy, latest), leave }
    } catch (e) { leave(); throw e }
  }
  return (limit, personOf, lookupIn) => {
    const parse = express.json({ limit, inflate: false, verify: refuseMany })
    /** Reads it, at a good pace while `awaited`. Counted in ticks, so that a moment in which the service itself stood still is nobody's fault. */
    const read = (req: Request, res: Response, size: number, awaited: () => boolean) => new Promise<void>((ok, no) => {
      const from = req.socket.bytesRead; let ms = 0
      const slow = setInterval(() => { ms += tickMs; if (ms > 20 * tickMs + size / 25 || awaited() && ms >= 4 * tickMs && req.socket.bytesRead - from < size * ms / (20 * tickMs)) req.destroy() }, tickMs)
      parse(req, res, (e?: unknown) => { clearInterval(slow); if (e) no((e as { answer?: Error }).answer ?? e); else refuseDeep(req, res, (e) => (e ? no(e) : ok())) })
    })
    return async (req: Request, res, next) => {
      if ((req.headers['content-encoding'] ?? 'identity').toLowerCase() !== 'identity') throw new HttpError(415, 'INVALID', '不接受压缩的请求体，请直接发送 JSON。', { 'Accept-Encoding': 'identity' })
      const said = req.headers['content-length'], size = said === undefined ? limit : Number(said)
      if (size > limit) throw new HttpError(413, 'INVALID', '内容超过大小限制。')
      const person = personOf(res), shared = size > SMALL ? large : small, p = people.get(person); let lookup: Lookup | undefined, early = false
      if (lookupIn && size <= TINY && (p && !p.room.has(1) || !shared.has(ORDINARY)) && (p?.early ?? 0) < 8) {
        const p = mine(person); p.used++; p.early++
        try { await read(req, res, size, () => true) } finally { p.early--; if (--p.used === 0) people.delete(person) }
        early = true; lookup = lookupIn(req, res)
      }
      const held = await place(person, size, lookup?.latest).catch((e: unknown) => { if (!lookup) throw e; lookup.unserved(); return undefined })
      if (!held) return next()
      const { ready, leave } = held; let state = 0, unread: NodeJS.Timeout | undefined
      // 'prefinish' comes once the answer is complete, 'finish' once it is on its way.
      const done = () => { if (state === 0) { state = 1; ready(); unread = setTimeout(() => res.destroy(), fetchMs) } }
      const gone = () => { done(); clearTimeout(unread); if (state === 1) { state = 2; leave() } }
      res.once('prefinish', done).once('finish', gone).once('close', gone)
      if (req.destroyed && !early || res.destroyed) return gone()
      if (!early) await read(req, res, size, () => shared.awaited)
      next()
    }
  }
}
