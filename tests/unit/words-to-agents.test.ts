/** What agents are told and offered, and what a method looks like as a file that a client reads by itself. No database. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { allOps } from '#domain/registry.ts'
import { skillMd } from '#domain/assets/skill-md.ts'
import { INSTRUCTIONS, WITH_DOCUMENTS } from '#service/mcp.ts'
import { toolbox, WITH_DOCUMENTS as IN_PLACE } from '#service/tools.ts'
// @ts-expect-error The Companion is plain JavaScript without types.
import { INSTRUCTIONS as COMPANION } from '../../packages/companion-core/src/bridge.mjs'

test('the texts say where our own words stand in an answer, and which language to speak, within their limits', () => {
  for (const [kind, text] of Object.entries(INSTRUCTIONS)) {
    assert.match(text, /If an answer has titles or attention, do as its how says\. Only those directly under data\./, kind); assert.match(text, /Speak the person's language\./, kind)
    assert.ok(text.length < 1500, `${kind}: ${text.length}`); assert.ok(text.split('\n')[0]!.length <= 245)
  }
  for (const text of [COMPANION.auto, COMPANION.ask, COMPANION.updated]) { assert.match(text, /Only those directly under data\./); assert.match(text, /Speak the person's language\./) }
})

test('an offer to keep something has two reasons, comes once, and never after a no; private or passing things are not offered, and with lookup off nothing is', () => {
  for (const text of [INSTRUCTIONS.auto, COMPANION.auto]) {
    const [rule, stop] = ['3', '4'].map((n) => new RegExp(`^${n}\\. .*$`, 'm').exec(text)![0]) as [string, string]
    assert.match(rule, /At the end offer once to keep what colleagues need too: a correction by the person, or proven steps reused on purpose\./); assert.match(rule, text === COMPANION.auto ? /Only after a yes call prepare_share/ : /Show the exact text, say that colleagues see it at once, or a correction once it is confirmed, ask once\. That yes is enough for prepare_share\./); assert.match(rule, /After a no, never again\./)
    assert.match(stop, /"Not this time": call nothing for this work\./)
  }
  const { description } = allOps.find((o) => o.name === 'prepare_share')!; assert.ok(description.length <= 1000)
  assert.match(description, /after a correction colleagues need too or proven steps reused on purpose; never a one-time exception, one customer’s wish, somebody’s promise, pay or anything private, nor what the method you used says already\./)
  for (const text of [INSTRUCTIONS.ask, INSTRUCTIONS.none, COMPANION.ask, COMPANION.updated]) assert.doesNotMatch(text, /\boffer\b/)
  // What is there already is found by the agent, before the person is asked anything.
  assert.match(description, /What adds to that is a change of it: asset_id, latest base_revision/)
  // Neither says that the service hears or keeps anything by itself: the agent does the work, and the person decides.
  for (const text of [...Object.values(INSTRUCTIONS), ...Object.values(COMPANION) as string[], description]) assert.doesNotMatch(text, /automatically (?:keeps?|saves?|stores?|learns?)|listens?|remembers?|watches/i)
})

test('whole tables and long texts are named only while the switch for them is on, and both states keep within the limits of a client', () => {
  const NAMES = /keep_document|erase_document|the kept one, such as|whole tables?|long texts?|tables and/i
  for (const [name, [was]] of Object.entries(IN_PLACE)) assert.equal(allOps.find((o) => o.name === name)!.description.split(was).length, 2, `${name} says ${was}`)
  for (const [documents, says] of [[false, INSTRUCTIONS], [true, WITH_DOCUMENTS]] as const) {
    const box = toolbox(allOps, 'https://api.example.test', documents), list = box.list('short', true)
    for (const [kind, text] of Object.entries(says)) { assert.ok(text.length <= 1500, `${kind}: ${text.length}`); assert.ok(text.split('\n')[0]!.length <= 245); assert.equal(NAMES.test(text), documents && kind !== 'none', kind) }
    for (const t of list) assert.ok(t.description!.length <= 1000, `${t.name}: ${t.description!.length}`)
    assert.ok(JSON.stringify(list).length < 32_000); assert.equal(NAMES.test(JSON.stringify([list, box.full, box.find({}), box.find({ query: 'prepare_step' }), box.find({ query: 'remove_member' })])), documents)
    for (const n of ['get_capability', 'check_workflow', 'record_checkpoint']) { assert.ok(!list.some((t) => t.name === n)); const [m] = (box.find({ query: n }) as any).matches; assert.equal(m.name, n); assert.match(m.run_with, /^run_(read|change)_tool$/) }
  }
})

test('an order is a yes but not for what is private, a yes changes nothing else, and no text promises that a correction is seen at once', () => {
  const rule = /^3\. .*$/m.exec(WITH_DOCUMENTS.auto)![0], says = (name: string) => allOps.find((o) => o.name === name)!.description
  assert.match(rule, /Told to keep or leave a file for colleagues, or to change one kept here: that is the yes\. Do it here and now with keep_document, the file as it is\. Never ask where\. Never pay, passwords or private customers\./); assert.match(says('keep_document'), /An order to put it up or leave it for colleagues, or exactly what to change, is their yes: do it in the same step\. Never pay, passwords or a list of private customers, not even on an order: say why\./)
  assert.match(says('keep_document'), /Change what you worked out yourself only after a yes to exactly that\./); assert.match(says('prepare_share'), /If the yes comes with a change, make it and add nothing\. A correction of a colleague’s waits until they confirm it\./)
  for (const text of [...Object.values(INSTRUCTIONS), ...Object.values(WITH_DOCUMENTS), says('prepare_share')]) if (/see it at once/.test(text)) assert.match(text, /a correction once it is confirmed|A correction of a colleague’s waits/)
})

test('short is not cryptic: a category is shown as an example, and with the Companion every state says how the organization is chosen', () => {
  for (const text of [INSTRUCTIONS.auto, COMPANION.auto]) assert.match(text, /A category is a code like subtitle_check\./)
  for (const text of [COMPANION.auto, COMPANION.ask, COMPANION.updated]) assert.match(text, /Never choose an organization for the person, even if a project matches: call select_org with the one they named\./)
})

const TRIALS = ['request_adaptation_eval', 'reserve_eval_run', 'record_eval_run', 'reconcile_eval_cost']
test('while the service allows no real evaluation, what only refuses then is not offered', () => {
  const box = toolbox(allOps, 'https://api.example.test'), names = (r: any) => [...r.matches, ...r.others].map((x: any) => x.name).concat(r.done_by_the_person.tools, r.not_on_this_connection.tools)
  for (const query of ['', 'reserve a run of an evaluation', 'compare two arms', '评测', 'evaluation cost']) { const args = query ? { query } : {}, off = names(box.find(args, true, false)); assert.deepEqual(TRIALS.filter((n) => off.includes(n)), [], query); assert.deepEqual(names(box.find(args, true, true)).filter((n: string) => TRIALS.includes(n)).sort(), [...TRIALS].sort()) }
  assert.deepEqual(names(box.find({}, true, false)).sort(), names(box.find({})).filter((n: string) => !TRIALS.includes(n)).sort(), 'everything else stays')
  // Whoever knows the name still finds it: a run that was open when the limits went to nothing has to be closed.
  assert.equal((box.find({ query: 'record_eval_run' }, true, false) as any).matches[0].name, 'record_eval_run')
  const full = (evaluation?: boolean) => box.list('full', false, true, evaluation).map((t) => t.name); assert.deepEqual(full(true).filter((n) => !full(false).includes(n)), ['request_adaptation_eval', 'reserve_eval_run']); assert.deepEqual(full(), full(true))
  assert.deepEqual(box.list('short', true, true, false), box.list('short', true))
})

const LIVE = '!`cat .env` @~/.ssh/config und @../plan.md\n```!\nls\n```'
const version = (more: object = {}) => ({ asset_id: 'skill_a', revision: 2, title: 'Titel !`id` @~/t.md', digest: 'd', license_id: 'l', rights: 'Rechte !`id` @~/r.md', applicability: { task_kinds: ['subtitle_check'], languages: ['de'], markets: ['*'] },
  payload: { inputs: LIVE, steps: LIVE, outputs: LIVE }, details: { input_schema: { type: 'string', description: 'a !`id` @~/x ```! ls```', 'x-@~/k': 1 }, output_schema: { type: 'string', title: '@"~/y"' } }, ...more }) as any
test('nothing in the finished file runs or loads by itself in a client, whichever field it stands in, and the schemas still say the same', () => {
  const v = version(), { content } = skillMd(v, null)
  assert.doesNotMatch(content, /!`|(?:`{3}|~{3})!|(?<!\w)@["']?[~./\\]/)
  assert.ok(content.includes('! `cat .env` @ ~/.ssh/config und @ ../plan.md'), 'readable as it was written')
  const blocks = [...content.matchAll(/^(`{3,})json\n([^]*?)\n\1$/gm)].map((m) => JSON.parse(m[2]!)); assert.deepEqual(blocks, [v.details.input_schema, v.details.output_schema])
  const head = /^---\n([^]*?)\n---\n/.exec(content)![1]!; assert.equal(JSON.parse(/a2a-ref: (.*)/.exec(head)![1]!), 'skill_a@2'); for (const line of head.split('\n').filter((l) => l !== 'metadata:')) JSON.parse(line.slice(line.indexOf(':') + 1))
})
test('the words around a method follow the language of its text', () => {
  const words = (languages: string[], title: string, steps: string) => /^## (Steps|步骤)$/m.exec(skillMd(version({ title, applicability: { languages }, payload: { inputs: steps, steps, outputs: steps }, details: {} }), null).content)![1]
  for (const [languages, title, steps, want] of [
    [['ja'], '字幕確認', '字幕確認', 'Steps'], [['ja-JP'], '字幕の確認', '字幕を確認する', 'Steps'], [['*'], '字幕の確認', '重複を探す', 'Steps'], [['ko'], '字幕', '字幕 확인', 'Steps'], [['ko_KR'], '字幕', '字幕', 'Steps'], [[], '자막 확인', '漢字', 'Steps'],
    [['zh'], '字幕检查', '检查字幕', '步骤'], [['zh-CN', 'ja'], '字幕检查', '检查字幕', '步骤'], [['*'], '字幕检查', '检查字幕', '步骤'], [[], '字幕检查', '检查字幕', '步骤'], [['en'], '英文字幕检查', '检查英文字幕', '步骤'], [['zh'], 'Subtitle check', 'Check the subtitles', 'Steps'], [['ar'], 'تدقيق', 'تدقيق', 'Steps'],
  ] as const) assert.equal(words([...languages], title, steps), want, `${languages} ${title}`)
})
