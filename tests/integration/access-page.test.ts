/** Who may not see every version is not offered to open all of them. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { world } from '../harness.ts'
import { startTestService } from '#service/testing.ts'
import { put } from './assets-fixtures.ts'
test('the page offers all versions only to somebody who may see all of them', async () => {
  const w = await world(), s = await startTestService(w)
  try {
    await w.join('ana', 'studio', ['member', 'maintainer']); await put(w, 'cut@1', { keeper: 'ana' }); await put(w, 'cut@2', { scope: 'restricted', author: 'lin' })
    const page = async (u: string) => { const b = s.browser(u); await b.signedIn(await b.open('/login'), u); return JSON.stringify(await b.open('/do/access/cut/studio')) }
    assert.match(await page('ana'), /所有版本，包括以后的/)
    const mei = await page('mei'); assert.doesNotMatch(mei, /所有版本，包括以后的/); assert.match(mei, /只限第 1 版/); assert.doesNotMatch(mei, /只限第 2 版/)
  } finally { await s.close() }
})
