/** The list in docs/limits.md of what only the A2A Companion can do comes from the operations themselves, so none is missing and none is left over. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { toolbox } from '../../apps/service/tools.ts'
import { allOps } from '#domain/registry.ts'

const root = new URL('../..', import.meta.url).pathname, read = (f: string) => readFileSync(join(root, f), 'utf8'), names = new Set(allOps.map((o) => o.name))
/** Refused elsewhere only for some of what they are asked: the place in the code where they refuse it themselves, not through `sensitive`. */
const IN_PLACE: Record<string, string[]> = {
  'packages/domain/ops/learning.ts': ['close_issue'], 'packages/domain/ops/business.ts': ['set_connector_state'], 'packages/domain/assets/share.ts': ['prepare_share', 'propose_change'],
  'packages/domain/core/execute.ts': [],                     // the rule for `sensitive`
}
/** They have a page that offers less than the operation, and reading restricted content is refused as if it were not there. */
const PAGE_OFFERS_LESS = ['assign_maintainer', 'request_export', 'get_version', 'request_org_closure']

/** Whether an operation, or something it can be asked, has no page while an agent is refused it. */
function onlyThere(): Set<string> {
  const found = new Set(Object.values(IN_PLACE).flat())
  for (const o of allOps.filter((x) => x.sensitive)) if (!o.page || [{}, ...Object.keys((o.input as any).properties).map((k) => ({ [k]: 'x' }))].some((i) => o.page!(i) === undefined)) found.add(o.name)
  const box = toolbox(allOps, 'https://api.a2a.example')
  for (const o of allOps.filter((x) => !x.httpOnly && !x.sensitive)) try { box.inside('run_read_tool', { tool: o.name, arguments_json: '{}' }) } catch (e) { if (['UNTRUSTED_SESSION', 'NEW_SESSION_REQUIRED'].includes((e as { code?: string }).code!)) found.add(o.name) }
  return found
}

test('what only the A2A Companion can do is listed completely, and the same in both languages', () => {
  const files = readdirSync(join(root, 'packages/domain'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => `packages/domain/${f}`)
  assert.deepEqual(files.filter((f) => read(f).includes("fail('UNTRUSTED_SESSION', UNTRUSTED)")).sort(), Object.keys(IN_PLACE).sort(), 'a refusal at a new place: add it here and to docs/limits.md')
  const want = [...new Set([...onlyThere(), ...PAGE_OFFERS_LESS])].sort(), text = read('docs/limits.md')
  for (const heading of ['## What needs the A2A Companion for now', '## 目前只能通过 A2A Companion 做的']) {
    const part = text.split(`${heading}\n`)[1]?.split(/\n#+ /)[0] ?? assert.fail(heading)
    assert.deepEqual([...new Set([...part.matchAll(/`(\w+)`/g)].map((m) => m[1]!).filter((n) => names.has(n)))].sort(), want, heading)
  }
})
