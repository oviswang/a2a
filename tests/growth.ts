/** Finds work that grows faster than its input, on a fast machine and on a slow one. */
const spent = (work: () => unknown): number => { const at = process.cpuUsage(); work(); const { user, system } = process.cpuUsage(at); return (user + system) / 1000 }
/** Milliseconds of work by this process, the best of three. Other programs on a busy machine do not count. */
export const cost = (work: () => unknown): number => Math.min(...[1, 2, 3].map(() => spent(work)))
/**
 * The whole takes 16 times as long as a sixteenth where the work is linear, 256 times where it is quadratic. Up to 40 is plainly the one, more than 64 the other.
 * A quarter lies too close: tidying up the memory made linear work with many small strings look 9 times as long, not 4, and quadratic work is 16.
 */
const SMALL = 1 / 16, LINEAR = 40, GROWS = 64, NEVER = 10
/**
 * `work(part)` does it with that part of the input, all of it (1) or a sixteenth, which is best made beforehand (`parts`): making it is linear work and would hide what is not.
 * Nothing if it is within `limit` milliseconds, or over it only because the machine is slow. Never ten times over, whatever the reason.
 */
export function tooSlow(work: (part: number) => unknown, limit: number): string | null {
  let all = Infinity, small = Infinity, times = 0
  // Once is enough where it is plain. Else both in turns, because a busy machine changes its speed from one moment to the next.
  for (let turn = 0; turn < 3; turn++) {
    all = Math.min(all, spent(() => work(1))); if (all <= limit) return null
    small = Math.min(small, spent(() => work(SMALL))); times = all / Math.max(small, 0.01); if (times <= LINEAR && all <= limit * NEVER) return null
  }
  return times > GROWS || all > limit * NEVER ? `${all.toFixed(0)} ms, ${times.toFixed(0)} times as long as a sixteenth of it` : null
}
/** The whole input and a sixteenth of it, made once. */
export function parts<T>(make: (part: number) => T): (part: number) => T { const all = make(1), small = make(SMALL); return (part) => part === 1 ? all : small }
