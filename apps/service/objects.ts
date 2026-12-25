import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ObjectStore } from '#core/types.ts'
import { newId, sha256 } from '#core/util.ts'

/** Private files on one volume. Names are hashes, so keys can neither escape the directory nor collide across orgs. */
export function fileObjects(url: string): ObjectStore {
  const root = fileURLToPath(url)
  const at = (org: string, key: string) => join(root, sha256(org), sha256(key))
  return {
    async put(org, key, body) {
      const path = at(org, key), tmp = `${path}.${newId('tmp')}`
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await writeFile(tmp, body, { mode: 0o600 })
      await rename(tmp, path)
    },
    async get(org, key) {
      try { return await readFile(at(org, key)) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e }
    },
    async delete(org, key) { await rm(at(org, key), { force: true }) },
  }
}
