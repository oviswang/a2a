import type { Env } from '#core/types.ts'
import { isFull, measureStorage, recordRequests } from '#core/usage.ts'

/** Counts requests per org in memory and writes the sums now and then. A crash loses at most the last minute. */
export class UsageMeter {
  readonly #env: Env
  #requests = new Map<string, number>()
  readonly #measured = new Map<string, number>()
  constructor(env: Env) { this.#env = env }
  /** 0 for something that is not counted as a request but stores something. */
  add(org: string, n: number): void { this.#requests.set(org, (this.#requests.get(org) ?? 0) + n) }
  /** An org that made no request stores nothing new worth measuring. One org's failure does not hold up the others; its count is kept. */
  async flush(measureEveryMs = 3600_000, whenFullMs = 5 * 60_000): Promise<void> {
    const batch = this.#requests; this.#requests = new Map()
    let failure: unknown
    for (const [org, n] of batch) {
      if (n) try { await recordRequests(this.#env, org, n) } catch (e) { failure ??= e; this.add(org, n); continue }
      const since = Date.now() - (this.#measured.get(org) ?? 0)
      // Between two measurings writes are counted by their text, which may be too much. So nobody is stopped by that for long.
      try { if (since < measureEveryMs && !(since >= whenFullMs && await this.#env.db.tx({ org }, (tx) => isFull(this.#env, tx, org)))) continue } catch (e) { failure ??= e; continue }
      try { await measureStorage(this.#env, org); this.#measured.set(org, Date.now()) } catch (e) { failure ??= e }
    }
    if (failure) throw failure
  }
}
