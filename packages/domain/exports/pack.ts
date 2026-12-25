/** Builds and checks a package in a thread of its own. For thousands of versions that is a second of computing, during which the service could answer nobody. */
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { sha256 } from '#core/util.ts'
import { VerifyError, verifyExport } from '../../../tools/verify-export.mjs'
import { packageFiles, tooLarge, zip } from './build.ts'

type Input = Parameters<typeof packageFiles>
type Packed = { body: Buffer; digest: string } | { failed: 'too_large' | 'self_check_failed' }

async function build(input: Input): Promise<Packed> {
  const files = packageFiles(...input)
  if (tooLarge(files)) return { failed: 'too_large' }
  const body = await zip(files), digest = sha256(body)
  // Last gate: the check the recipient will run must pass before the package exists anywhere.
  try { verifyExport(body, input[0], { receipt: digest }) } catch (e) { if (!(e instanceof VerifyError)) throw e; return { failed: 'self_check_failed' } }
  return { body, digest }
}

export const pack = (...input: Input): Promise<Packed> => new Promise((done, stop) => {
  const w = new Worker(new URL(import.meta.url), { workerData: { packageOf: input } })
  w.once('message', (r: Packed) => done('body' in r ? { ...r, body: Buffer.from(r.body) } : r)); w.once('error', stop)
  w.once('exit', () => stop(new Error('packing ended without a result')))
})

if (!isMainThread && workerData?.packageOf) parentPort!.postMessage(await build(workerData.packageOf))
