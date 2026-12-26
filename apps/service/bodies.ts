/** Reading what a caller sends: how much, in what form, and how much of it the whole service holds at the same moment. */
import express, { type Request, type RequestHandler, type Response } from 'express'
import { HttpError, refuseDeep, tooMany } from './respond.ts'

const KB = 1024, MB = 1024 * KB, ORDINARY = 16 * KB, SMALL = 256 * KB
/** Far more than any operation takes. Each value costs many times its two or three characters in memory. */
export const MAX_VALUES = 10_000
const busy = () => new HttpError(503, 'UNAVAILABLE', '服务现在很忙，这次没有执行。请稍后重试。', { 'Retry-After': '5' })

/** So much of something at once. Whoever finds none waits in line, first come first served. */
class Room {
  #free: number; readonly #most: number; readonly #waitMs: number; readonly #line: { size: number; go: () => void }[] = []
  constructor(size: number, most: number, waitMs: number) { this.#free = size; this.#most = most; this.#waitMs = waitMs }
  /** Resolves to what gives the place back. `full` makes the answer for a line that is too long. */
  async take(size: number, full: () => Error): Promise<() => void> {
    if (!this.#line.length && size <= this.#free) this.#free -= size
    else {
      if (this.#line.length >= this.#most) throw full()
      await new Promise<void>((go, no) => {
        const mine = { size, go: () => { clearTimeout(timer); go() } }
        const timer = setTimeout(() => { this.#line.splice(this.#line.indexOf(mine), 1); this.#next(); no(busy()) }, this.#waitMs)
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
 * JSON bodies for the whole service. One person gets four ordinary ones at a time, up to 16 KB each, or one that is larger. All
 * together hold 2.5 MB of those up to 256 KB and 8 MB of the larger ones, from before the first byte is read until the answer is
 * ready, so that neither kind waits for the other. The rest waits unread, for a while.
 */
export function bodyReader({ waitMs = 20_000 } = {}): (limit: number, personOf: (res: Response) => string) => RequestHandler {
  const small = new Room(160 * ORDINARY, 300, waitMs), large = new Room(8 * MB, 40, waitMs), people = new Map<string, { room: Room; used: number }>()
  const place = async (person: string, size: number): Promise<() => void> => {
    let p = people.get(person); if (!p) people.set(person, p = { room: new Room(4, 20, waitMs), used: 0 })
    const mine = p, leave = () => { if (--mine.used === 0) people.delete(person) }
    mine.used++
    let own: (() => void) | undefined
    try {
      own = await mine.room.take(size > ORDINARY ? 4 : 1, () => tooMany(5))
      const room = await (size > SMALL ? large : small).take(Math.max(size, ORDINARY), busy)
      return () => { room(); own!(); leave() }
    } catch (e) { own?.(); leave(); throw e }
  }
  return (limit, personOf) => {
    const parse = express.json({ limit, inflate: false, verify: refuseMany })
    return async (req: Request, res, next) => {
      if ((req.headers['content-encoding'] ?? 'identity').toLowerCase() !== 'identity') throw new HttpError(415, 'INVALID', '不接受压缩的请求体，请直接发送 JSON。', { 'Accept-Encoding': 'identity' })
      const said = req.headers['content-length'], size = said === undefined ? limit : Number(said)
      if (size > limit) throw new HttpError(413, 'INVALID', '内容超过大小限制。')
      const free = await place(personOf(res), size); let held = true, slow: NodeJS.Timeout | undefined
      const done = () => { clearTimeout(slow); if (held) { held = false; free() } }
      // 'prefinish' comes once the answer is complete. Somebody who is slow to fetch it keeps no place.
      res.once('prefinish', done).once('close', done)
      if (req.destroyed || res.destroyed) return done()
      slow = setTimeout(() => req.destroy(), 10_000 + size / 25)          // 25 KB a second is slow enough
      parse(req, res, (e?: unknown) => { clearTimeout(slow); if (e) next((e as { answer?: Error }).answer ?? e); else refuseDeep(req, res, next) })
    }
  }
}
