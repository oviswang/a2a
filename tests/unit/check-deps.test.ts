import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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
  const c = loadConfig({ DATABASE_URL: 'postgresql://x@127.0.0.1/x', DEV_LOGIN: '1' })
  assert.deepEqual([c.evalLimits, c.connectorMasterKey, c.upstream, c.objectKeys], [{ maxCalls: 0, maxCostMinor: 0 }, undefined, undefined, undefined])
})
