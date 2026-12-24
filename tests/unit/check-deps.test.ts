import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkDependencies } from '../../scripts/check-deps.ts'
import { loadConfig } from '#service/config.ts'

const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'))
const lock = read('../../package-lock.json'), policy = read('../../config/dependencies.json')

test('[N03] a dependency without a license or a stated outbound path is held back, and nothing optional reaches out by default', () => {
  assert.deepEqual(checkDependencies(lock, policy).filter((f) => f.status === '待核查'), [], 'everything installed today is accounted for')
  const more = structuredClone(lock)
  more.packages[''].dependencies.mystery = '1.0.0'
  more.packages['node_modules/mystery'] = { version: '1.0.0', license: 'MIT' }
  more.packages['node_modules/pg/node_modules/unlicensed'] = { version: '2.0.0' }
  more.packages['node_modules/copyleft'] = { version: '3.0.0', license: 'AGPL-3.0' }
  assert.deepEqual(checkDependencies(more, policy).filter((f) => f.status === '待核查').map((f) => [f.name, f.reasons]), [['mystery', ['没有说明外部数据出口']], ['unlicensed', ['没有许可证声明']], ['copyleft', ['许可证未核准：AGPL-3.0']]])
  // An outbound path that says nothing, or names a place nobody described, is no statement.
  for (const outbound of ['unknown', 'tbd', '', [], ['somewhere'], ['OIDC_ISSUER', 'somewhere'], true]) {
    const p = structuredClone(policy); p.direct.pg.outbound = outbound
    assert.deepEqual(checkDependencies(lock, p).filter((f) => f.status === '待核查').map((f) => f.name), ['pg'], JSON.stringify(outbound))
  }
  // The command that the release build runs stops the build.
  const check = (l: unknown) => { const f = join(mkdtempSync(join(tmpdir(), 'a2a-deps-')), 'lock.json'); writeFileSync(f, JSON.stringify(l)); return spawnSync(process.execPath, [new URL('../../scripts/check-deps.ts', import.meta.url).pathname, f], { encoding: 'utf8' }) }
  assert.equal(check(lock).status, 0); const stopped = check(more); assert.equal(stopped.status, 1); assert.match(stopped.stderr, /待核查 mystery@1\.0\.0/)
  assert.match(readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8'), /^RUN node scripts\/check-deps\.ts$/m)
  const c = loadConfig({ DATABASE_URL: 'postgresql://x@127.0.0.1/x', DEV_LOGIN: '1' })
  assert.deepEqual([c.evalLimits, c.connectorMasterKey, c.upstream, c.objectKeys], [{ maxCalls: 0, maxCostMinor: 0 }, undefined, undefined, undefined])
})
