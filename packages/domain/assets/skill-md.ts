/** Writes one skill version as an Agent Skills file. Text only: it grants no tools and carries no scripts. */
import type { Row } from '#core/db.ts'
import { beijing } from '#core/util.ts'
import { refOf, type Obj } from './common.ts'

/** Lower-case letters, digits and single hyphens, as the format asks. */
const nameOf = (id: string): string => id.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 64).replace(/^-+|-+$/g, '')
const cut = (s: string, max: number): string => { const chars = [...s.replace(/\s+/g, ' ').trim()]; return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('') }
/** Longer than any run of backticks inside, so the text cannot end its own block. */
const block = (s: string, kind = ''): string => { const fence = '`'.repeat(Math.max(3, ...[...s.matchAll(/`+/g)].map((m) => m[0].length + 1))); return `${fence}${kind}\n${s}\n${fence}` }

export function skillMd(v: Row, validUntil: string | null): { folder: string; content: string } {
  const ref = refOf(v), folder = nameOf(v['asset_id']), a: Obj = v['applicability'] ?? {}, p: Obj = v['payload'], d: Obj = v['details'] ?? {}
  const where = ([['任务', a['task_kinds']], ['语言', a['languages']], ['市场', a['markets']]] as [string, string[] | undefined][]).filter(([, xs]) => xs?.length).map(([k, xs]) => `${k} ${xs!.map((x) => (x === '*' ? '不限' : x)).join('、')}`)
  const description = cut(`${v['title']}。何时使用：${where.length ? where.join('；') : '没有写明适用范围，使用前请先核对'}。需要的输入：${p['inputs']}`, 1000)
  // A JSON string is a valid YAML string, so nothing in a title can start a new field.
  const meta: [string, string][] = [['a2a-ref', ref], ['a2a-digest', v['digest']], ['license-id', v['license_id']], ['valid-until', validUntil ?? 'none']]
  const content = ['---', `name: ${JSON.stringify(folder)}`, `description: ${JSON.stringify(description)}`, `license: ${JSON.stringify(cut(v['rights'], 200))}`, 'metadata:', ...meta.map(([k, x]) => `  ${k}: ${JSON.stringify(String(x))}`), '---', '',
    `# ${cut(v['title'], 200)}`, '', `固定版本 ${ref}，不会自动更新。${validUntil ? `有效期至 ${beijing(validUntil)}，过期后请停止使用并重新获取。` : ''}使用前请确认它仍是组织认可的版本。`, '',
    '## 输入', '', p['inputs'], '', '## 步骤', '', p['steps'], '', '## 输出', '', p['outputs'], '',
    ...(d['input_schema'] ? ['## 输入格式', '', block(JSON.stringify(d['input_schema'], null, 2), 'json'), ''] : []), ...(d['output_schema'] ? ['## 输出格式', '', block(JSON.stringify(d['output_schema'], null, 2), 'json'), ''] : [])].join('\n')
  return { folder, content }
}
