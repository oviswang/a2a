/**
 * Builds and checks a package in a thread of its own. For thousands of versions that is a second of computing, during which the service could answer nobody.
 * The versions are handed over a page at a time and the finished package without a copy: together they can be a good part of the memory there is.
 */
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import type { Row } from '#core/db.ts'
import { sha256 } from '#core/util.ts'
import { VerifyError, verifyExport } from '../../../tools/verify-export.mjs'
import { packageFiles, zip } from './build.ts'

type Input = Parameters<typeof packageFiles>
type Packed = { body: Buffer; digest: string } | { failed: 'too_large' | 'self_check_failed' }
export interface Packing { add: (versions: Row[]) => Promise<void>; finish: (notes: Row[]) => Promise<Packed>; /** Always, also after a failure. */ end: () => Promise<unknown> }

export function pack(...input: Input): Packing {
  const w = new Worker(new URL(import.meta.url), { workerData: { packageOf: input } }); let gone: Error | undefined, fail = (_: Error) => {}
  w.on('error', (e: Error) => { gone ??= e; fail(gone) }); w.on('exit', () => { gone ??= new Error('packing ended without a result'); fail(gone) })
  // One at a time: the next page waits until this one has been turned into files.
  const ask = <T>(m: { versions: Row[] } | { notes: Row[] }) => new Promise<T>((done, failed) => { fail = failed; if (gone) return failed(gone); w.once('message', done); w.postMessage(m) })
  return {
    add: (versions) => ask({ versions }),
    finish: async (notes) => { const r = await ask<Packed>({ notes }); return 'body' in r ? { ...r, body: Buffer.from(r.body.buffer, r.body.byteOffset, r.body.byteLength) } : r },
    end: () => w.terminate(),
  }
}

async function finished(files: Map<string, Buffer> | null, org: string): Promise<Packed> {
  if (!files) return { failed: 'too_large' }
  const body = await zip(files), digest = sha256(body); files.clear()
  // Last gate: the check the recipient will run must pass before the package exists anywhere.
  try { verifyExport(body, org, { receipt: digest }) } catch (e) { if (!(e instanceof VerifyError)) throw e; return { failed: 'self_check_failed' } }
  return { body, digest }
}

if (!isMainThread && workerData?.packageOf) {
  const input = workerData.packageOf as Input, files = packageFiles(...input)
  parentPort!.on('message', async ({ versions, notes }: { versions?: Row[]; notes?: Row[] }) => {
    if (versions) { files.add(versions); return parentPort!.postMessage(null) }
    const r = await finished(files.finish(notes!), input[0])
    // A small one shares its memory with others and is copied.
    parentPort!.postMessage(r, 'body' in r && r.body.byteLength === r.body.buffer.byteLength ? [r.body.buffer as ArrayBuffer] : [])
  })
}
