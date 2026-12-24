/** Minimal server-side HTML. Every interpolated value is escaped unless it is already Html. */
export class Html { readonly text: string; constructor(text: string) { this.text = text } }
// Direction overrides and invisible characters could make a preview read differently from what will be stored,
// so each is replaced by a visible mark. Whole emoji are matched first and kept: their joiners are part of the picture.
const EMOJI = '\\p{ExtPict}(?:\\p{EMod}|\\ufe0f)?'
const HIDDEN = new RegExp(`[0-9#*]\\ufe0f\\u20e3|${EMOJI}(?:\\u200d${EMOJI})*|(?![\\t\\n])[\\p{C}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}\\u2800]`, 'gu')
export const esc = (s: unknown): string => String(s ?? '')
  .replace(HIDDEN, (c) => (/^[\p{ExtPict}0-9#*]/u.test(c) ? c : `‹U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}›`))
  .replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const render = (v: unknown): string => v instanceof Html ? v.text : Array.isArray(v) ? v.map(render).join('') : v === null || v === undefined || v === false ? '' : esc(v)
export const html = (parts: TemplateStringsArray, ...values: unknown[]): Html =>
  new Html(parts.reduce((out, p, i) => out + p + (i < values.length ? render(values[i]) : ''), ''))

export function page(title: string, body: Html): string {
  return html`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${title} · A2A.FUN</title><link rel="stylesheet" href="/assets/trusted.css"></head>
<body><header><span class="brand">A2A.FUN</span><span class="tag">安全页面</span></header><main><h1>${title}</h1>${body}</main></body></html>`.text
}

const LABELS: Record<string, string> = {
  title: '标题', kind: '类型', payload: '正文', details: '补充信息', audience: '可见范围', scope: '范围', license_id: '许可编号', license: '许可', rights: '许可',
  export_allowed: '允许导出', base_revision: '基线版本', revision: '版本', asset_id: '标识', capability_id: '能力', diff: '差异', added: '新增', removed: '删除', changed: '修改',
  applicability: '适用范围', task_kinds: '任务类型', languages: '语言', markets: '市场', purpose: '用途', purposes: '用途', valid_until: '有效期至', valid_from: '生效时间',
  expires_at: '到期时间', name: '名称', org_name: '组织名称', org: '组织', email: '邮箱', target_email: '收件人邮箱', target_user: '收件人', permissions: '权限', alias: '名称', reason: '理由',
  action: '操作', digest: '内容摘要', inputs: '输入', steps: '步骤', outputs: '输出', expected_revision: '原指针版本', target: '目标', environment: '适用环境', source: '来源',
  project: '项目', fields: '字段', counts: '数量', total: '总数', included: '包含', excluded: '排除', errors: '错误', warnings: '注意', budget: '预算', currency: '币种', status: '状态', effect: '影响', note: '说明',
  target_org: '提交到', base_ref: '基线版本', before: '原来', after: '改为', field: '字段', rule: '规则', label: '名称', readers: '指定读者', reviewer: '指定审核人', visible_during_review: '审核期间可见', source_ref: '来源', not_ready: '还缺少', flags: '提醒',
  duplicate_of: '内容相同的版本', similar: '相似内容', contradicts: '与之矛盾的版本', change: '修改依据', counterexample: '反例', input: '输入', expected: '预期', observed: '实际', expected_change: '预期变化', regression_refs: '回归样本', rollback_ref: '回退到', ref: '版本', overlap: '相似程度',
  versions: '版本数', by_kind: '按类型', capabilities: '能力', feedback: '反馈', reviews: '评审', batches: '批次', withheld_batches: '未包含的批次', evidence_status: '数据是否完整', content_problems: '内容问题', available_hours: '保留小时数', exclude: '不包含', kinds: '类型',
  projects: '项目对应', retention_days: '保留天数', not_included: '不会接收', member: '成员', actions: '允许的操作', statement: '陈述', source_digest: '来源摘要', sequence: '顺序', human_gate: '人工确认点', recovery: '恢复方法', rubric: '标准', pass_example: '合格示例', fail_example: '不合格示例', context: '背景', method_ref: '方法版本', repro: '复现方法', choice: '选择', alternative: '其他选项', revisit: '复审条件', batch: '批次', metric: '指标', resource_ref: '资源', allowed_use: '允许用途', problem_ref: '问题', verification: '验证方法', reasons: '理由', ordered_steps: '步骤', required_checks: '必需检查', limits: '局限', severity: '严重程度', owner: '负责人',
  provider: '模型提供方', model: '模型', model_revision: '模型修订', client: '客户端', client_version: '客户端版本', tools_digest: '工具摘要', config_digest: '配置摘要', evidence: '依据',
}
const KIND_WORDS: Record<string, string> = { knowledge: '知识', skill: '技能', workflow: '流程', judgment: '判断标准', success: '成功案例', failure: '失败样本', decision: '决定', outcome: '结果', resource: '资源', learning: '改进提案' }
const WHO: Record<string, string> = { org: '组织内全体成员', restricted: '仅限获准的人' }
/** Codes that are translated, by the field they appear in. The same word elsewhere may be somebody's own text. */
const WORDS: Record<string, Record<string, string>> = {
  kind: KIND_WORDS, kinds: KIND_WORDS, audience: WHO, readers: WHO, permissions: { member: '成员', maintainer: '维护人', owner: '所有者' }, purpose: { share: '共享', change: '修改' },
  flags: { incomplete: '内容不完整，审核前需要补齐', origin_unknown: '无法核实内容来自哪个组织', unverified: '含有未核实的依据' }, overlap: { high: '高', some: '部分' },
}
const RULES: Record<string, string> = {
  required: '未填写', placeholder: '是占位内容', fixed_version_required: '需要写明固定版本', ref_unavailable: '引用的版本不可用', expired: '已过期', time_zone_required: '时间需要带时区', time_order: '时间先后不对', beyond_license: '超出许可用途', human_check_skipped: '跳过了人工检查',
  confirm_and_by_required: '需要写明由谁确认什么', not_a_member: '不是组织成员', score_without_reason: '有分数但没有理由', no_alternative: '没有写其他选项', claim_without_evidence: '结论缺少依据', not_reproducible: '无法复现',
}
/** What the person has to judge comes first. JSON from the database does not keep the order it was written in. */
const FIRST = ['title', 'target_org', 'kind', 'purpose', 'audience', 'readers', 'visible_during_review', 'reviewer', 'export_allowed', 'license', 'flags', 'not_ready', 'contradicts', 'duplicate_of', 'similar', 'base_ref', 'diff', 'change', 'payload', 'details', 'applicability', 'id', 'action']
const rank = (k: string): number => (FIRST.indexOf(k) + 1) || FIRST.length + 1
/** Own keys only: a field may be called "constructor". */
const own = <T,>(o: Record<string, T>, k: string): T | undefined => (Object.hasOwn(o, k) ? o[k] : undefined)
const label = (path: string): string => path.split('.').map((k) => own(LABELS, k) ?? k).join(' · ')
const shaped = (x: unknown, keys: string): boolean => !!x && typeof x === 'object' && Object.keys(x).sort().join() === keys
const isChange = (x: unknown): x is { field: string; before: unknown; after: unknown } => shaped(x, 'after,before,field')
const isProblem = (x: unknown): x is { field: string; rule: string } => shaped(x, 'field,rule')
const muted = (s: string): Html => html`<span class="muted">${s}</span>`

/** Shows a preview completely, whatever its shape. Unknown keys keep their own names rather than being hidden. */
export function describe(v: unknown, key = ''): Html {
  if (v === null || v === undefined) return muted(['duplicate_of', 'base_ref', 'reviewer'].includes(key) ? '无' : '未提供')
  if (typeof v === 'boolean') return html`${v ? '是' : '否'}`
  if (Array.isArray(v)) {
    if (!v.length) return muted('无')
    if (v.every(isChange)) return html`<dl>${v.map((c) => { const k = c.field.split('.').at(-1)!; return html`<dt>${label(c.field)}</dt><dd>${c.before === null ? '新增：' : html`${describe(c.before, k)} 改为 `}${c.after === null ? muted('删除') : describe(c.after, k)}</dd>` })}</dl>`
    if (v.every(isProblem)) return html`<ul>${v.map((p) => html`<li>${label(p.field)}：${own(RULES, p.rule) ?? p.rule}</li>`)}</ul>`
    return html`<ul>${v.map((x) => html`<li>${describe(x, key)}</li>`)}</ul>`
  }
  if (typeof v === 'object') {
    const rows = Object.entries(v).sort(([a], [b]) => rank(a) - rank(b))
    if (!rows.length) return muted('无')
    return html`<dl>${rows.map(([k, x]) => html`<dt>${label(k)}</dt><dd>${describe(x, k)}</dd>`)}</dl>`
  }
  const s = own(own(WORDS, key) ?? {}, String(v)) ?? String(v)
  return s.includes('\n') ? html`<pre>${s}</pre>` : html`${s}`
}

const clock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' })
export const when = (d: Date): string => `${clock.format(d)}（北京时间）`

export const CSS = `:root{--ink:#101110;--lime:#cafa70;--paper:#fafaf7;--line:#34372f;--soft:#a9ada1}
*{box-sizing:border-box}
body{margin:0;background:var(--ink);color:var(--paper);font:16px/1.65 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
header{display:flex;align-items:center;gap:12px;padding:20px 24px;border-bottom:1px solid var(--line)}
.brand{font-weight:800;letter-spacing:.02em;color:var(--lime)}
.tag{font-size:13px;color:var(--soft)}
main{max-width:720px;margin:0 auto;padding:32px 24px 64px}
h1{font-size:26px;line-height:1.3;margin:0 0 20px}
h2{font-size:17px;margin:28px 0 8px}
p{margin:0 0 14px}
a{color:var(--lime)}
.muted{color:var(--soft)}
.facts,.preview{border:1px solid var(--line);border-radius:12px;padding:14px 18px;margin:0 0 18px;overflow-wrap:anywhere}
dl{margin:0;display:grid;grid-template-columns:minmax(84px,max-content) 1fr;gap:6px 16px}
dt{color:var(--soft)}
dd{margin:0;min-width:0}
dd dl{border-left:2px solid var(--line);padding-left:12px}
ul{margin:0;padding-left:18px}
pre,code{font:14px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
fieldset{border:0;margin:0 0 18px;padding:0}
legend{padding:0;margin-bottom:8px;font-weight:600}
label.option{display:block;border:1px solid var(--line);border-radius:12px;padding:12px 16px;margin-bottom:8px;cursor:pointer}
label.option:has(input:checked){border-color:var(--lime)}
label.option small{display:block;color:var(--soft);padding-left:24px}
input[type=text]{width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:#191b18;color:inherit;font:inherit}
.actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:22px}
button{font:inherit;font-weight:700;padding:11px 24px;border-radius:999px;border:1px solid var(--lime);background:var(--lime);color:var(--ink);cursor:pointer}
button.plain{background:transparent;color:var(--paper);border-color:var(--line)}
button.link{border:0;background:none;color:var(--lime);padding:0;font-weight:400;text-decoration:underline}
:focus-visible{outline:3px solid var(--lime);outline-offset:3px}
@media (max-width:520px){dl{grid-template-columns:1fr;gap:2px 0}dd{margin-bottom:8px}.actions button{flex:1}}
`
