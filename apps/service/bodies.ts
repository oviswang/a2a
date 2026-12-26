/** Reading what a caller sends: how much, in what form, and how much of it the whole service holds at the same moment. */
import express, { type Request, type RequestHandler, type Response } from 'express'
import { AppError } from '#core/errors.ts'
import { HttpError, refuseDeep, tooMany } from './respond.ts'

const KB = 1024, MB = 1024 * KB, ORDINARY = 16 * KB, SMALL = 256 * KB, TINY = 2 * KB
/** Far more than any operation takes. Each value costs many times its two or three characters in memory. */
export const MAX_VALUES = 10_000
const compressed = (req: Request): boolean => (req.headers['content-encoding'] ?? 'identity').toLowerCase() !== 'identity'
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

/**
 * Ends a request whose body comes too slowly: below a good pace while `awaited`, and in any case in the end. Returns what stops watching.
 * Counted in ticks, so that a moment in which the service itself stood still is nobody's fault.
 */
function pace(req: Request, size: number, tickMs: number, awaited: () => boolean): () => void {
  const from = req.socket.bytesRead; let ms = 0
  const slow = setInterval(() => { ms += tickMs; if (ms > 20 * tickMs + size / 25 || awaited() && ms >= 4 * tickMs && req.socket.bytesRead - from < size * ms / (20 * tickMs)) req.destroy() }, tickMs)
  return () => clearInterval(slow)
}

/** Of how much one part of what somebody holds is counted, such as an address: its name and the bytes it may have here at once. */
export type Share = readonly [key: string, most: number]
/**
 * For what is read before we know who sends it: forms, tokens, events of business systems. `most` bytes at once for all of them, and less for each
 * share, from before the first byte is read until the answer is out. The rest waits unread. These places are apart from those of bodyReader(), so that strangers never take one from a member.
 */
export function strangers(most: number, { waitMs = 20_000, tickMs = 500 } = {}): (req: Request, res: Response, limit: number, shares: readonly Share[]) => Promise<void> {
  const all = new Room(most, 300, waitMs), each = new Map<string, { room: Room; used: number }>()
  return async (req, res, limit, shares) => {
    if (compressed(req)) throw new HttpError(415, 'INVALID', '不接受压缩的请求体。', { 'Accept-Encoding': 'identity' })
    // One that says it is longer than the limit is not read at all: the parser refuses it. One that does not say counts as the longest.
    const size = Math.max(TINY, Math.min(Number(req.headers['content-length'] ?? limit), limit)), held: (() => void)[] = []
    const mine = shares.map(([key, most]) => { let p = each.get(key); if (!p) each.set(key, p = { room: new Room(most, 100, waitMs), used: 0 }); p.used++; held.push(() => { if (--p.used === 0) each.delete(key) }); return p.room })
    let left = false; const leave = () => { if (!left) { left = true; for (const free of held.reverse()) free() } }
    try { for (const room of mine) held.push(await room.take(size, () => tooMany(5))); held.push(await all.take(size, busy)) } catch (e) { leave(); throw e }
    if (req.destroyed || res.destroyed) { leave(); throw busy() }          // nobody is there to read it
    const watched = pace(req, size, tickMs, () => all.awaited || mine.some((room) => room.awaited))
    held.push(watched); req.once('end', watched); res.once('finish', leave).once('close', leave)
  }
}
/** The bytes of one event as they were sent, because the signature covers them. */
export function eventReader(limit = ORDINARY): { refuse: (req: Request) => void; read: (req: Request, res: Response, connector: string, from: string) => Promise<Buffer> } {
  const hold = strangers(40 * limit), parse = express.raw({ type: () => true, limit, inflate: false })
  return {
    /** What needs no look at who it is for. */
    refuse: (req) => {
      if (compressed(req)) throw new AppError('INVALID', '请求格式不正确。')
      if (Number(req.headers['content-length'] ?? 0) > limit) throw new HttpError(413, 'INVALID', '内容超过大小限制。')
    },
    read: async (req, res, connector, from) => {
      await hold(req, res, limit, [[`from:${from}`, 4 * limit], [`to:${connector}`, 12 * limit]])
      await new Promise<void>((ok, no) => parse(req, res, (e?: unknown) => (e ? no(e) : ok())))
      return Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
    },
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
    /** Reads it, at a good pace while `awaited`. */
    const read = (req: Request, res: Response, size: number, awaited: () => boolean) => new Promise<void>((ok, no) => {
      const watched = pace(req, size, tickMs, awaited)
      parse(req, res, (e?: unknown) => { watched(); if (e) no((e as { answer?: Error }).answer ?? e); else refuseDeep(req, res, (e) => (e ? no(e) : ok())) })
    })
    return async (req: Request, res, next) => {
      if (compressed(req)) throw new HttpError(415, 'INVALID', '不接受压缩的请求体，请直接发送 JSON。', { 'Accept-Encoding': 'identity' })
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
