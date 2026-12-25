/**
 * Reads the static part of a SKILL.md that the person selected: name, description and body. It opens no file and runs nothing.
 * Whatever asks for tools or would run is left out and named, so that the person sees what did not come along.
 */
import { scan } from './content-checks.mjs'

const MAX = 64 * 1024
/** Top-level keys of a simple YAML header. Folded, listed and nested values become one line of text; only name and description are used. */
function header(lines) {
  const out = new Map(); let key = ''
  for (const line of lines) {
    const m = /^["']?([\w-]{1,60})["']?[ \t]*:(?:[ \t]+(.*))?$/.exec(line)
    if (m) { key = m[1].toLowerCase(); out.set(key, /^[|>][+-]?\d?$/.test(m[2]?.trim() ?? '') ? '' : m[2]?.trim() ?? '') }
    else if (key && /^\s/.test(line) && line.trim()) out.set(key, `${out.get(key)} ${line.trim()}`.trim())
  }
  return new Map([...out].map(([k, v]) => [k, /^(["']).*\1$/s.test(v) ? v.slice(1, -1) : v]))
}

/** @returns {{ skill: { title: string, payload: { steps: string }, details: { goal: string } }, dropped: { what: string, name: string }[] } | { problem: string }} */
export function readSkillMd(text) {
  if (text.length > MAX) return { problem: '这份 SKILL.md 太长，请只选需要共享的部分。' }
  const lines = text.replace(/^\ufeff/, '').split(/\r?\n/), start = lines.findIndex((l) => l.trim()), end = lines.findIndex((l, i) => i > start && /^---\s*$/.test(l))
  const head = start >= 0 && /^---\s*$/.test(lines[start]) && end > 0 ? header(lines.slice(start + 1, end)) : new Map()
  if (!head.get('name') || !head.get('description')) return { problem: '没有读到 name 和 description。请给出完整的 SKILL.md 文字，包括开头的说明块。' }
  const dropped = [...head.keys()].filter((k) => !['name', 'description'].includes(k)).map((k) => ({ what: /^allowed[-_]tools$/.test(k) ? '工具权限' : '说明字段', name: k })), kept = []
  for (let i = end + 1; i < lines.length; i++) {
    const open = /^\s{0,12}(`{3,}|~{3,})\s*(\S*)/.exec(lines[i])
    if (!open) { kept.push(lines[i]); continue }
    let close = i + 1
    while (close < lines.length - 1 && !(lines[close].trim().startsWith(open[1]) && !lines[close].trim().replaceAll(open[1][0], ''))) close++
    const block = lines.slice(i, close + 1)
    if (scan([`\`\`\`${open[2]}`, block.join('\n')]).some((f) => ['shell_block', 'shebang', 'pipe_to_shell', 'code_eval', 'auto_run', 'script_tag'].includes(f.rule))) dropped.push({ what: '脚本', name: `第 ${i + 1} 行的 ${open[2].slice(0, 20) || '代码'} 代码块` })
    else kept.push(...block)
    i = close
  }
  const steps = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  // The files themselves never come along. The sentence that names one stays, for the person to rewrite.
  for (const f of new Set(steps.match(/(?<![\w/.-])(?:scripts|references|assets)\/[\w.-]{1,80}(?:\/[\w.-]{1,80}){0,4}/g) ?? [])) dropped.push({ what: f.startsWith('scripts/') ? '脚本' : '附带文件', name: f.replace(/\.+$/, '') })
  return { skill: { title: head.get('name'), payload: { steps }, details: { goal: head.get('description') } }, dropped }
}
/** What a SKILL.md does not say and only the person can add before it is shared. */
export const missingFields = (content) => ['payload.inputs', 'payload.outputs', 'details.template_rev', 'details.input_schema', 'details.output_schema', 'applicability', 'audience', 'license_id', 'source_ref']
  .filter((f) => f.split('.').reduce((o, k) => o?.[k], content) === undefined)
