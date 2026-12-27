/** What clients are told about every operation. The rest of the suite checks real answers against it, in Session.raw. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Ajv2020 } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { defineOp } from '#core/types.ts'
import { validate } from '#core/execute.ts'
import { allOps, describeOps, getOp } from '#domain/registry.ts'
import { confirmation, confirmationExample } from '#domain/schemas/types.ts'
import { startTestService } from '#service/testing.ts'
import { promised } from '#service/answers.ts'
import { toolFor } from '#service/tools.ts'
import { closed, world } from '../harness.ts'

type Node = Record<string, any>
/** Every schema inside a schema, with its place. */
const nodes = (s: Node, path = ''): [string, Node][] => [[path, s], ...[...(s['anyOf'] ?? [])].flatMap((x: Node) => nodes(x, path)), ...(s['items'] ? nodes(s['items'], `${path}[]`) : []),
  ...Object.entries(s['properties'] ?? {}).flatMap(([k, x]) => nodes(x as Node, `${path}.${k}`)), ...(typeof s['additionalProperties'] === 'object' ? nodes(s['additionalProperties'], `${path}.*`) : [])]

/** The only places where anything goes: what people wrote, in the form their organization or its kind gives it. */
const WRITTEN = /\.(payload|details|content|before|after|expected|observed|counterexample|schema|preview)$/

test('every operation has an output schema, and an example that is valid for its input and output', () => {
  for (const op of allOps) {
    assert.deepEqual(validate(op.input, op.example.input), [], `${op.name}: example input`)
    assert.deepEqual(validate(closed(op.output), op.example.data), [], `${op.name}: example data`)
    // Only a described result is a description: `{}` or a bare object would accept anything.
    assert.notDeepEqual(validate(op.output, {}), [], `${op.name}: the schema accepts an empty object`)
    for (const [path, s] of nodes(op.output)) {
      assert.notEqual(s['additionalProperties'], false, `${op.name}${path}: a new field would break clients`)
      const open = !['anyOf', 'enum', 'const', 'type'].some((k) => k in s) || ([s['type']].flat().includes('object') && !s['properties'] && !s['additionalProperties'])
      if (open) assert.ok(WRITTEN.test(path) && s['description'], `${op.name}${path}: says nothing about what is returned`)
    }
    assert.equal(validate(op.output, confirmationExample).length === 0, !!op.confirm, `${op.name}: confirmation_required must be described exactly when it can be returned`)
  }
  assert.deepEqual(validate(confirmation, { ...confirmationExample, preview: null }), [])       // what a repeated call gets once the preview is gone
})

test('the registry refuses an operation without a description, and a description without an operation', () => {
  const op = defineOp({ name: 'made_up', title: 't', description: 'd', input: { type: 'object' }, scope: 'user', write: false, handler: async () => null }), doc = { output: { type: 'null' }, example: { input: {}, data: null } }
  assert.equal(describeOps([op], { made_up: doc })[0]!.output, doc.output)
  assert.throws(() => describeOps([op], {}), /made_up: no output schema/)
  assert.throws(() => describeOps([op], { made_up: { output: doc.output } as typeof doc }), /made_up: no output schema or example/)
  assert.throws(() => describeOps([op], { made_up: doc, gone: doc }), /without an operation: gone/)
  const writes = { ...op, write: true }
  assert.throws(() => describeOps([writes], { made_up: doc }), /made_up: says nothing about what it does/); assert.equal(describeOps([writes], { made_up: doc }, { removes: ['made_up'] })[0]!.effect, 'removes')
  for (const wrong of [{ adds: ['made_up', 'gone'] }, { adds: ['made_up'], removes: ['made_up'] }]) assert.throws(() => describeOps([writes], { made_up: doc }, wrong), /effect without a writing operation, or two of them/)
  assert.throws(() => describeOps([op], { made_up: doc }, { adds: ['made_up'] }), /effect without a writing operation/)
  // The switch for organization learning is asked where an organization is entered, and never stops reading or taking back.
  const inOrg = { ...writes, scope: 'org' as const }, learns = (o: object, effect = 'adds') => () => describeOps([{ ...inOrg, ...o }], { made_up: doc }, { [effect]: ['made_up'] }); learns({ orgLearning: true })(); learns({ orgLearning: () => true }, 'removes')()
  for (const wrong of [learns({ orgLearning: true, scope: 'user' }), learns({ orgLearning: true }, 'removes'), () => describeOps([{ ...inOrg, write: false, orgLearning: true }], { made_up: doc })]) assert.throws(wrong, /made_up: cannot belong to ORG_LEARNING/)
  assert.throws(() => toolFor(op), /made_up: no output schema/)
})

test('OpenAPI and MCP hand out the same output schemas, and OpenAPI a valid example of every call and answer', async (t) => {
  const s = await startTestService(await world()); t.after(s.close)
  const doc = await (await fetch(`${s.origin}/v1/openapi.json`)).json() as any, ajv = new Ajv2020({ strict: false }); (addFormats as unknown as (a: Ajv2020) => void)(ajv)
  for (const op of allOps) {
    const { requestBody, responses } = doc.paths[`/v1/ops/${op.name}`].post, ask = requestBody.content['application/json'], ok = responses[200].content['application/json']
    assert.deepEqual(ok.schema.properties.data, promised(op.output), op.name)
    assert.deepEqual((toolFor(op).outputSchema as Node)['properties'].data, promised(op.output), op.name)
    assert.deepEqual([Object.keys(ask.examples), Object.keys(ok.examples)], op.confirm ? [['request', 'after_approval'], ['confirmation_required', 'done']] : [['request'], ['done']], op.name)
    for (const part of [ask, ok]) { const valid = ajv.compile(part.schema); for (const [name, e] of Object.entries<Node>(part.examples)) assert.ok(valid(e['value']), `${op.name} ${name}: ${ajv.errorsText(valid.errors)}`) }
  }
  const stored = doc.paths['/v1/connectors/{id}/events'].post.responses[202].content['application/json']
  assert.ok(ajv.validate(stored.schema, stored.example))
})

test('an answer that breaks its own description fails the test that got it', async (t) => {
  const w = await world(), lin = await w.connect('lin'), op = getOp('whoami')! as { output: Node }, honest = op.output
  await lin.raw('whoami')
  const { alias: _undescribed, ...rest } = honest['properties']; t.after(() => { op.output = honest })
  for (const wrong of [{ ...honest, required: [...honest['required'], 'not_there'] }, { ...honest, required: ['user_id'], properties: rest }]) {
    op.output = wrong
    await assert.rejects(lin.raw('whoami'), /whoami returned something its output schema does not allow/)
  }
})
