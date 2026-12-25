/** Writes one skill version as an Agent Skills file. Text only: it grants no tools and carries no scripts. */
import type { Row } from '#core/db.ts'
import { beijing } from '#core/util.ts'
import { refOf, type Obj } from './common.ts'

/** Lower-case letters, digits and single hyphens, as the format asks. */
const nameOf = (id: string): string => id.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 64).replace(/^-+|-+$/g, '')
const cut = (s: string, max: number): string => { const chars = [...s.replace(/\s+/g, ' ').trim()]; return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('') }
/** Longer than any run of backticks inside, so the text cannot end its own block. */
const block = (s: string, kind = ''): string => { const fence = '`'.repeat(Math.max(3, ...[...s.matchAll(/`+/g)].map((m) => m[0].length + 1))); return `${fence}${kind}\n${s}\n${fence}` }

const ZH = {
  task: '任务', language: '语言', market: '市场', any: '不限', and: '、', semi: '；', unsaid: '没有写明适用范围，使用前请先核对', inputs: '输入', steps: '步骤', outputs: '输出', inputForm: '输入格式', outputForm: '输出格式',
  description: (title: string, when: string, inputs: string) => `${title}。何时使用：${when}。需要的输入：${inputs}`,
  about: (ref: string, until: string | null) => `固定版本 ${ref}，不会自动更新。${until ? `有效期至 ${beijing(until)}，过期后请停止使用并重新获取。` : ''}使用前请确认它仍是组织认可的版本。`,
}
const EN: typeof ZH = {
  task: 'task', language: 'language', market: 'market', any: 'any', and: ', ', semi: '; ', unsaid: 'its scope is not stated, so check before use', inputs: 'Inputs', steps: 'Steps', outputs: 'Outputs', inputForm: 'Input format', outputForm: 'Output format',
  description: (title, when, inputs) => `${title}. When to use: ${when}. Inputs needed: ${inputs}`,
  about: (ref, until) => `Fixed version ${ref}. It does not update by itself. ${until ? `Valid until ${beijing(until).replace('（北京时间）', ' (UTC+8)')}. After that, stop using it and get it again. ` : ''}Before use, make sure that the organization still recommends this version.`,
}
/** The words around the text follow the language of the text. */
export function skillMd(v: Row, validUntil: string | null): { folder: string; content: string } {
  const ref = refOf(v), folder = nameOf(v['asset_id']), a: Obj = v['applicability'] ?? {}, p: Obj = v['payload'], d: Obj = v['details'] ?? {}
  const zh = /\p{Script=Han}/u.test([v['title'], p['inputs'], p['steps'], p['outputs']].join()), t = zh ? ZH : EN, rights = !zh && v['rights'] === '仅限组织内部使用' ? 'For use inside the organization only' : v['rights']
  const where = ([[t.task, a['task_kinds']], [t.language, a['languages']], [t.market, a['markets']]] as [string, string[] | undefined][]).filter(([, xs]) => xs?.length).map(([k, xs]) => `${k} ${xs!.map((x) => (x === '*' ? t.any : x)).join(t.and)}`)
  const description = cut(t.description(v['title'], where.length ? where.join(t.semi) : t.unsaid, p['inputs']), 1000)
  // A JSON string is a valid YAML string, so nothing in a title can start a new field.
  const meta: [string, string][] = [['a2a-ref', ref], ['a2a-digest', v['digest']], ['license-id', v['license_id']], ['valid-until', validUntil ?? 'none']]
  const content = ['---', `name: ${JSON.stringify(folder)}`, `description: ${JSON.stringify(description)}`, `license: ${JSON.stringify(cut(rights, 200))}`, 'metadata:', ...meta.map(([k, x]) => `  ${k}: ${JSON.stringify(String(x))}`), '---', '',
    `# ${cut(v['title'], 200)}`, '', t.about(ref, validUntil), '',
    `## ${t.inputs}`, '', p['inputs'], '', `## ${t.steps}`, '', p['steps'], '', `## ${t.outputs}`, '', p['outputs'], '',
    ...(d['input_schema'] ? [`## ${t.inputForm}`, '', block(JSON.stringify(d['input_schema'], null, 2), 'json'), ''] : []), ...(d['output_schema'] ? [`## ${t.outputForm}`, '', block(JSON.stringify(d['output_schema'], null, 2), 'json'), ''] : [])].join('\n')
  return { folder, content }
}
