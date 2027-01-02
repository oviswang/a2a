/** Minimal server-side HTML. Every interpolated value is escaped unless it is already Html. */
import { createHash } from 'node:crypto'
import { markHidden } from '#contracts/content-checks.mjs'
import { AUDIENCES } from '#contracts/kinds.ts'
import { APART } from '#core/execute.ts'
import { COMPANION_SETUP, joinPage } from '#core/util.ts'
import { LATER } from '#domain/assets/common.ts'
import { LABELS as SHORT } from './messages.ts'
import { e, holdsOurMarks, htmlLang, inSource, isRightToLeft, lookup, pieces, plain, Said, z, type Tag } from './texts.ts'
import { heading, OURS, say, sayAbout, sayEnvironment, saying, sayingAbout, sayingEnvironment } from './words.ts'

export class Html {
  readonly text: string
  constructor(text: string) { this.text = text }
  /** The words alone, for a title, an attribute or another text: without tags, and not escaped yet. */
  toString(): string { return bare(this.text).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))) }
}
/** Every sign of a value that could open a tag is escaped, so whatever still looks like one is ours. */
const bare = (text: string): string => text.replace(/<[^>]*>/g, '')
// Direction overrides and invisible characters could make a preview read differently from what will be stored, so each is replaced by a visible mark.
// What belongs to a picture or to the spelling of a word stays, see markHidden().
const shown = (s: string, but: RegExp): string => markHidden(s, (c) => (but.test(c) ? c : `‹U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}›`)).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
/** For what comes from anybody else. */
export const esc = (s: unknown): string => shown(String(s ?? ''), /\t/)
/** For our own words: no tags either, but the joiners and direction marks that some languages are written with stay as they are. */
const escOurs = (s: string): string => shown(s, /[\t\u200c-\u200f]/)
/** For what a form sends back. It is what is stored, so it holds every character as it is; what the person reads stands in the preview, with the marks. */
const escValue = (v: unknown): string => String(v === false ? '' : v ?? '').replace(/[&<>"'\r\n]/g, (c) => `&#${c.charCodeAt(0)};`)
const render = (v: unknown): string => v instanceof Html ? v.text : v instanceof Said ? sentence(v, 'en').text : Array.isArray(v) ? v.map(render).join('') : v === null || v === undefined || v === false ? '' : typeof v === 'string' && holdsOurMarks(v) ? escOurs(v) : esc(v)

/** Where a hole of a template stands: in the value of a field, in another attribute, or in the page. */
type Hole = 'value' | 'attribute' | 'page'
const templates = new WeakMap<TemplateStringsArray, Hole[]>()
function holes(parts: TemplateStringsArray): Hole[] {
  let quoted = false
  return parts.slice(0, -1).map((p, i) => {
    for (let at = 0; at < p.length; at++) if (quoted ? p[at] === '"' : p[at] === '"' && p[at - 1] === '=') quoted = !quoted
    return p.endsWith(' value="') || parts[i + 1]!.startsWith('</textarea>') ? 'value' : quoted ? 'attribute' : 'page'
  })
}
export const html = (parts: TemplateStringsArray, ...values: unknown[]): Html => {
  let where = templates.get(parts); if (!where) templates.set(parts, where = holes(parts))
  return new Html(parts.reduce((out, p, i) => out + p + (i >= values.length ? '' : where[i] === 'value' ? escValue(values[i]) : where[i] === 'attribute' ? bare(render(values[i])) : render(values[i])), ''))
}

/** What somebody else wrote, inside a page of another language: it keeps its own direction and changes nothing around it. The two languages in the source run the same way. */
export const theirs = (v: unknown, tag: Tag): Html => (inSource(tag) || v === null || v === undefined || v === false ? html`${v}` : html`<bdi>${v}</bdi>`)
/** A name or title that stands out. Words of ours that already know their language are given as Html. */
export const strong = (v: string | Html, tag: Tag): Html => html`<strong>${typeof v === 'string' ? theirs(v, tag) : v}</strong>`
const put = (v: unknown, tag: Tag): Html => (v instanceof Said ? sentence(v, tag) : v instanceof Html ? v : Array.isArray(v) ? new Html(v.map((x) => put(x, tag).text).join('')) : typeof v === 'string' ? theirs(v, tag) : html`${v}`)
/** One sentence of ours in the language of the page, with its values in place. */
export const sentence = (s: Said, tag: Tag): Html => new Html(pieces(s, tag).map((x, i) => (i % 2 ? put(x, tag).text : escOurs(x as string))).join(''))

/**
 * One of two texts that stand next to each other in the source, or the one that a catalogue has for the English. A text with something in it is written z`…`, e`…`, and
 * so is one that comes from a table with its parts apart, see `saying` in words.ts.
 */
export function pick(tag: Tag, zh: string, en: string): string
export function pick(tag: Tag, zh: string | Said, en: string | Said): Html
export function pick(tag: Tag, zh: string | Said, en: string | Said): string | Html {
  const own = tag === 'zh' ? zh : en
  if (own instanceof Said) return sentence(own, tag)
  const text = tag === 'zh' ? own : lookup(own, tag) ?? own
  return zh instanceof Said || en instanceof Said ? html`${text}` : text
}
/** The language of the page goes along, so that the website leads back to it, see site/legal.js. */
const LEGAL = (tag: Tag, page: string): string => `https://a2a.fun/${page}/#${tag}`
/** Both stand in English and Chinese only, which a reader of another language should know before opening them. */
const legal = (tag: Tag): Html => html`<a href="${LEGAL(tag, 'privacy')}">${pick(tag, '隐私政策', 'Privacy policy')}</a> <span class="on">· <a href="${LEGAL(tag, 'terms')}">${pick(tag, '使用条款', 'Terms of use')}</a></span>${!inSource(tag) && html` ${pick(tag, '（中文和英文）', '(in English and Chinese)')}`}`
/** For the pages on which somebody first says yes: signing in, joining and allowing a connection. */
export const beforeYes = (tag: Tag): Html => html`<p class="muted">${pick(tag, '我们怎么处理你的信息、使用时有哪些约定：', 'What we do with your data, and the rules for using A2A.FUN: ')}${legal(tag)}</p>`

export function page(title: string | Html, body: Html, lang: Tag = 'zh', languages?: Html, /** Of the person who is signed in, see `mine` in web.ts. */ mine?: Html): string {
  return html`<!doctype html>
<html lang="${htmlLang(lang)}"${isRightToLeft(lang) && html` dir="rtl"`}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${new Html(bare(render(title)))} · A2A.FUN</title><link rel="stylesheet" href="${STYLE}"></head>
<body><header><span class="brand">A2A.FUN</span><span class="tag">${pick(lang, '安全页面', 'Secure page')}</span></header><main><h1>${title}</h1>${body}</main><footer>${mine}${languages}<p>${legal(lang)}</p></footer></body></html>`.text
}

export const LABELS: Record<string, string> = {
  answers: '同时答复的问题', task_kind: '任务类型', language: '语言', market: '市场', question_id: '问题编号', question: '问题（原文）', together: '一起答复的问题', says: '答复', sent_to: '答复发给谁', becomes: '以后',
  title: '标题', kind: '类型', payload: '正文', details: '补充信息', audience: '可见范围', scope: '范围', license_id: '许可编号', license: '许可', rights: '许可',
  export_allowed: '允许导出', base_revision: '基线版本', revision: '版本', asset_id: '标识', capability_id: '能力', diff: '差异', added: '新增', removed: '删除', changed: '修改',
  applicability: '适用范围', task_kinds: '任务类型', languages: '语言', markets: '市场', search_words: '搜索词', purpose: '用途', purposes: '用途', valid_until: '有效期至', valid_from: '生效时间',
  expires_at: '到期时间', name: '名称', org_name: '组织名称', org: '组织', email: '邮箱', target_email: '收件人邮箱', target_user: '收件人', permissions: '权限', alias: '名称', reason: '理由',
  action: '操作', digest: '内容摘要', inputs: '输入', steps: '步骤', outputs: '输出', expected_revision: '原来推荐的版本', target: '目标', environment: '适用环境', source: '来源',
  project: '项目', fields: '字段', counts: '数量', total: '总数', included: '包含', excluded: '排除', errors: '错误', warnings: '注意', budget: '预算', currency: '币种', status: '状态', effect: '影响', note: '说明',
  target_org: '提交到', base_ref: '基线版本', before: '原来', after: '改为', field: '字段', rule: '规则', label: '名称', readers: '能阅读的人', reviewer: '指定检查人', visible_during_review: '检查期间谁能看到', counterexample_seen_by: '谁能看到反例', name_seen_by: '谁能看到你的名字', second_maintainer: '谁来批准', works_at_once: '什么时候能用', holds_now: '现在用的', only_one: '说明', left_without: '提醒', was_planned: '原来打算换成', planned_from: '原来打算从哪天起', stops_now: '同时停用', also_stops: '同时停用', why_stopped: '为什么停用旧的（同事会看到）', until_then: '旧的现在', why_wrong: '为什么旧的不对（给负责人看，由他决定）', past_work: '以前的工作', source_basis: '来源依据', runs_unasked: '会直接运行程序', source_ref: '所依据的版本', not_ready: '还缺少', flags: '提醒',
  duplicate_of: '内容相同的版本', similar: '相似内容', contradicts: '与之矛盾的版本', change: '修改依据', counterexample: '反例', input: '输入', expected: '预期', observed: '实际', expected_change: '预期变化', beside: '批准后和新版本一起显示', regression_refs: '回归样本', rollback_ref: '回退到', rollback_when: '回退条件', open_issues: '基线版本还没有关闭的问题', issue_id: '问题编号', issue_type: '问题类型', occurrences: '出现次数', earlier_rejections: '同一基线版本以前被退回的修改', reason_code: '退回原因', date: '日期', same_content: '与这次内容完全相同', ref: '版本', overlap: '相似程度',
  versions: '版本数', by_kind: '按类型', tables: '共用的表格', long_texts: '共用的长文', capabilities: '能力', deliveries: '交付形式', feedback: '反馈', reviews: '评审', checkpoints: '人工检查记录', batches: '批次', withheld_batches: '未包含的批次', evidence_status: '业务数据', content_problems: '内容问题', available_hours: '保留小时数', exclude: '不包含', kinds: '类型',
  projects: '项目对应', retention_days: '保留天数', not_included: '不会接收', member: '成员', actions: '允许的操作', statement: '陈述', source_digest: '来源的校验值（没有人核对过）', sequence: '顺序', human_gate: '人工确认点', recovery: '恢复方法', rubric: '标准', pass_example: '合格示例', fail_example: '不合格示例', context: '背景', method_ref: '方法版本', repro: '复现方法', choice: '选择', alternative: '其他选项', revisit: '复审条件', batch: '批次', metric: '指标', resource_ref: '资源', allowed_use: '允许用途', problem_ref: '问题', verification: '验证方法', reasons: '理由', ordered_steps: '步骤', required_checks: '必需检查', limits: '局限', severity: '严重程度', owner: '负责人',
  provider: '模型提供方', model: '模型', model_revision: '模型修订', client: '客户端', client_version: '客户端版本', tools_digest: '工具摘要', config_digest: '配置摘要', evidence: '依据',
  filled_in: '自动补上的', template_rev: '模板版本', capability_ref: '所属能力', input_schema: '输入格式', output_schema: '输出格式', resume_point: '从哪一步恢复', id: '编号', confirm: '需要确认的内容', by: '由谁确认', rubric_rev: '标准版本', pass_ref: '合格示例版本', fail_ref: '不合格示例版本',
  environment_ref: '环境', result_ref: '结果', reproducer_ref: '复现材料', regression_ref: '回归样本', options: '备选方案', assumptions: '前提', review_trigger: '何时复审', at: '时间', when: '条件', batch_ref: '批次', definition_rev: '口径版本', window: '统计时段', from: '开始', to: '结束', unit: '单位',
  accepted_count: '合格数', total_count: '总数', rights_ref: '许可依据', allowed_uses: '允许用途', custodian: '保管人', issue_ref: '问题', baseline_ref: '基线版本', proposal_ref: '提案', evidence_refs: '依据', claim: '结论', method: '方式', evidence_ref: '依据',
  goal: '要达成的目标', exceptions: '例外情况', resume_at: '之后回到哪一步', reveal_after: '确认哪一步后才能看', open_questions: '尚未解决的问题', rationale: '选择的理由', rejected: '没有选的方案', option: '方案', why: '没选的原因', hints: '建议',
  否决项未过: '有必须通过的用例没过', 保留样本: '样本没有参与制作',
}
const KIND_WORDS: Record<string, string> = { knowledge: '知识', skill: '技能', workflow: '流程', judgment: '判断标准', success: '成功案例', failure: '失败样本', decision: '决定', outcome: '结果', resource: '资源', learning: '改进提案' }
/** Why something is left out of an export. Codes from exports/plan.ts. */
export const LEFT_OUT: Record<string, string> = {
  feedback_private: '没有同意导出的反馈', question_private: '成员留下的问题不随组织导出', reference_not_exported: '引用的版本不在导出范围内', license_denies_export: '许可不允许导出', license_revoked: '许可已撤销', license_expired: '许可已过期', license_not_started: '许可还没有生效', expired: '内容已过期',
  export_not_allowed: '作者没有允许导出', left_out_by_owner: '你选择不包含', provenance_unverified: '来源没有核实', restricted: '受限资料', draft: '草稿', erased: '内容已经彻底删除', evidence_restricted: '依据受限', mentions_restricted: '提到了受限资料', added_after_preview: '预览之后新增', judge_first: '等你先独立评审', being_checked: '还有人没有检查，暂时不包含检查意见',
  detail_restricted: '明细受限', method_not_exported: '方法版本不在导出范围内', value_unknown: '数值未知', inconsistent: '数据前后不一致', license_not_recorded: '没有登记许可', not_recorded: '没有登记',
}
/** A person need not know what the sign means. */
const ANY = { '*': '不限' }
const LANGUAGES: Record<string, string> = { ...ANY, zh: '中文', en: '英文', ja: '日文', ko: '韩文' }
const PURPOSES: Record<string, string> = { internal_production: '内部制作', internal_review: '内部复核' }
/** Codes that are translated, by the field they appear in. The same word elsewhere may be somebody's own text. */
export const WORDS: Record<string, Record<string, string>> = {
  kind: KIND_WORDS, kinds: KIND_WORDS, audience: AUDIENCES, readers: AUDIENCES, permissions: { member: '成员', maintainer: '维护人', owner: '所有者' }, purpose: { share: '共享', change: '修改' },
  flags: { incomplete: '内容不完整，审核前需要补齐', origin_unknown: '无法核实内容来自哪个组织', unverified: '含有未核实的依据' }, overlap: { high: '高', some: '部分' },
  hints: { goal_missing: '没有写要达成的目标，可以补上', basis_missing: '没有写明依据哪一份固定版本的规格。规格改版时，系统不会提醒复核这项内容', tool_grant: '正文开头要求使用某些工具。这里只当作文字，不会给任何人或智能体增加权限', not_a_code: '任务类型、语言或市场没有写成短代码。请写成例如 end_card_check、zh、sg，否则其他人的智能体很难找到它' },
  actions: { read: '查看', download: '下载', review: '评审' }, severity: { normal: '一般', critical: '严重' }, evidence_status: { complete: '完整', partial: '部分可以计算', unavailable: '没有可以计算的数据' },
  fields: { event_id: '事件编号', project: '项目', delivery_id: '交付编号', revision: '交付版本', source_revision: '来源修订号', status: '验收状态', review_ref: '评审编号', rubric_rev: '标准版本', occurred_at: '发生时间', rework_minutes: '返工分钟数', cost_minor: '每件成本（最小货币单位）', currency: '币种' },
  source_basis: { own_word: '本人确认，没有核对过外部资料' },
  reason_code: { wrong: '内容有误', incomplete: '内容不完整', duplicate: '重复', out_of_scope: '不在范围内', other: '其他' },
  markets: ANY, 市场: ANY, task_kinds: ANY, 任务类型: ANY, languages: LANGUAGES, language: LANGUAGES, 语言: LANGUAGES, purposes: PURPOSES, allowed_uses: PURPOSES, 用途: PURPOSES,
}
/** What a null says in fields where it has a meaning of its own. */
export const NOTHING: Record<string, string> = { duplicate_of: '无', base_ref: '无', reviewer: '无', revision: '全部版本', valid_until: '长期有效', reason_code: '没有写明', same_content: '无法比对' }
/** Tables of counts, whose keys are codes themselves. */
const COUNTED: Record<string, Record<string, string>> = { by_kind: KIND_WORDS, excluded: LEFT_OUT }
export const RULES: Record<string, string> = {
  required: '未填写', placeholder: '是占位内容', fixed_version_required: '需要写明固定版本', ref_unavailable: '引用的版本不可用', expired: '已过期', time_zone_required: '时间需要带时区', time_order: '时间先后不对', beyond_license: '超出许可用途', human_check_skipped: '跳过了人工检查',
  confirm_and_by_required: '需要写明由谁确认什么', not_a_member: '不是组织成员', score_without_reason: '有分数但没有理由', no_alternative: '没有写其他选项', claim_without_evidence: '结论缺少依据', not_reproducible: '无法复现',
  scope_overclaimed: '范围写得过大，请只写实际验证过的', unknown_step: '流程里没有这个步骤', reveal_order: '只能等前面的必需检查确认后再显示', unknown_option: '不在备选方案里，或就是选中的方案', definition_mismatch: '与台账的口径不同', currency_mismatch: '与台账的币种不同，请写三位货币代码核对',
  count_mismatch: '与台账当前的数量不同，或台账还没有这个数量', keeper_checks_counts: '数量需要由维护人对照台账核对', rollback_not_verified: '回退目标还没有通过验证',
  currency_unclear: '看不出是哪种货币，请写三位货币代码，例如 CNY、SGD', source_mismatch: '与写明的来源和批次不一致', mismatch: '两处写的版本不一致', method_mismatch: '与台账登记的方法版本不同', window_mismatch: '与台账的统计时段不同', exceeds_total: '合格数大于总数',
  same_as_sequence: '和正常顺序写得一样，没有说明怎样恢复', same_as_pass: '和合格示例一样', same_as_expected: '和预期一样，看不出失败在哪里', same_as_proposal: '回退目标不能就是这次提案', duplicate_step: '步骤有重复', beyond_resource: '晚于资源本身的到期时间',
  link_with_credentials: '链接里可能带有访问凭证，请换成编号', personal_contact: '含有个人联系方式', unknown_field: '有这个类型没有的字段', foreign_org: '带有其他组织的标记或引用', too_large: '内容过长',
  type: '格式不对', minLength: '不能为空', maxLength: '太长', minItems: '至少要写一项', maxItems: '项目太多', uniqueItems: '有重复的项目', pattern: '格式不对', enum: '不在可选范围内', format: '格式不对', minimum: '数值太小', minProperties: '不能为空',
  private_key: '含有私钥', api_token: '含有接口密钥', bearer_token: '含有访问令牌', jwt: '含有登录令牌', credential_assignment: '含有密码或密钥', connection_string: '含有数据库连接信息', local_path: '含有本机路径', local_draft: '含有本机草稿的标记', hidden_text: '含有看不见的文字',
  chat_transcript: '像是整段对话记录', transcript_json: '像是整段对话记录', shebang: '含有脚本', script_tag: '含有脚本', pipe_to_shell: '含有会直接运行的命令', auto_run: '要求自动运行', code_eval: '含有会运行代码的语句', shell_block: '含有命令行脚本', binary: '含有二进制内容',
}
/** What the person has to judge comes first. JSON from the database does not keep the order it was written in. */
const FIRST = ['works_at_once', 'holds_now', 'only_one', 'left_without', 'was_planned', 'planned_from', 'stops_now', 'also_stops', 'answers', 'second_maintainer', 'question', 'title', 'why_stopped', 'why_wrong', 'until_then', 'past_work', 'change', 'diff', 'payload', 'details', 'applicability', 'target_org', 'kind', 'purpose', 'audience', 'readers', 'visible_during_review', 'reviewer', 'name_seen_by', 'export_allowed', 'license', 'filled_in', 'flags', 'runs_unasked', 'hints', 'not_ready', 'contradicts', 'duplicate_of', 'similar', 'base_ref', 'counterexample_seen_by', 'inputs', 'steps', 'outputs', 'expected', 'observed', 'id', 'action',
  '发给', '答复给', '请对方决定的事（原文）', '对方请你决定的事（原文）', '最晚答复', '操作', '注销的组织', '组织名称', '组织', '邀请人', '邀请人邮箱', '移除成员', '成员', '邀请对象', '许可名称', '评审对象', '对象', '能力', '目标版本', '版本', '当前推荐', '标题', '作者', '编号', '结论', '你的裁定', '结果', '必须通过', '预期', '实际', '原来', '改为', '现有权限', '调整为', '你的权限', '权限', '变化', '理由', '内容', '补充信息', '用例']
const LAST = ['影响', '注意', '说明']
const rank = (k: string): number => { const i = FIRST.indexOf(k); return i >= 0 ? i : FIRST.length + 1 + LAST.indexOf(k) }
/** Own keys only: a field may be called "constructor". */
const own = <T,>(o: Record<string, T>, k: string): T | undefined => (Object.hasOwn(o, k) ? o[k] : undefined)
const label = (path: string, names = LABELS): string => path.split('.').map((k) => own(names, k) ?? k).join(' · ')
/** The same label in any other language. Names that somebody chose stay as they are. */
const labelIn = (tag: Tag, path: string, whose: Whose, names?: Record<string, string>): Html => whose === 'theirs' ? theirs(path, tag) : html`${path.split('.').map((k, i) => {
  const zh = own(names ?? LABELS, k), en = names ? say(zh ?? k) : whose === 'record' && zh === undefined ? k : heading(k, zh ?? k)
  return html`${i > 0 && ' · '}${en === k ? theirs(k, tag) : pick(tag, zh ?? k, en)}`
})}`
const shaped = (x: unknown, keys: string): boolean => !!x && typeof x === 'object' && Object.keys(x).sort().join() === keys
const isChange = (x: unknown): x is { field: string; before: unknown; after: unknown } => shaped(x, 'after,before,field')
const isProblem = (x: unknown): x is { field: string; rule: string } => shaped(x, 'field,rule')
/** Who wrote what stands here: we did; a person did, in fields that we named; or a person or client wrote all of it, keys included. */
type Whose = 'ours' | 'record' | 'theirs'
const RECORDS = new Set(['payload', 'details', 'applicability', 'change', '内容', '补充信息'])
const THEIRS = new Set(['预期', '实际', 'projects'])
/** Some fields hold our code in one preview and a person's own words in another. */
function writer(whose: Whose, parent: string, row: Record<string, unknown>, k: string): Whose {
  if (whose === 'theirs' || THEIRS.has(k) || (['用例', '各方判断'].includes(parent) && k === '说明') || (k === 'readers' && Array.isArray(row[k])) || (k === 'purpose' && !('target_org' in row))) return 'theirs'
  return whose === 'record' || RECORDS.has(k) ? 'record' : 'ours'
}
/** Times that the service itself wrote down. Their thousandths of a second say nothing to anybody. */
const STAMPS = new Set(['生效时间', '有效期至', '复验日期', '原复验日期', '邀请到期', '最晚答复', '最近改动'])
const TIMES = new Set(['valid_from', 'valid_until', 'expires_at', 'occurred_at', 'at', 'from', 'to', ...STAMPS])
/** Where the name of a license stands. The one that every organization starts with is ours. */
const LICENSED = new Set(['label', 'license', 'rights', '名称', '许可名称'])
export const FIRST_LICENSE = '仅限组织内部使用'
/** What grant_access shows instead of a title. Somebody may also have chosen it as a title, so it stays and is explained. */
const NO_TITLE = '你没有权限查看标题'
const muted = (s: string | Html): Html => html`<span class="muted">${s}</span>`

/** The same preview without its one repetition: for new content every difference is an addition that is listed in full anyway. */
export function forPage(action: string, preview: Record<string, unknown> | null, lang: Tag = 'zh'): unknown {
  if (!preview) return preview
  if (APART in preview) { const { [APART]: _, ...rest } = preview; preview = rest }      // for the agent, and all of it is in the rest
  if ('replaces' in preview && ['commit_share', 'leave_question'].includes(action)) { const { replaces: _, ...rest } = preview; preview = rest }      // said in words above it, see pages/confirm.ts
  if (action === 'ask_colleague') { const { 组织: _, ...rest } = preview; preview = rest }      // stands above it already
  if (action === 'commit_share' && preview['base_ref'] === null) return { ...preview, diff: pick(lang, '全部是新增内容，列在下面。', 'All of it is new. It is listed below.') }
  if (action === 'request_export' && preview['scope'] === 'all') return { ...preview, scope: pick(lang, '全部可以导出的内容', 'Everything that may be exported') }
  return preview
}

/** A time that our texts already hold, for a page in another language. */
export const onClock = (s: string, tag: Tag): string => s.replace('（北京时间）', pick(tag, '（北京时间）', ' (UTC+8)'))
/** A preview as an agent gets it: our words and names of fields in English, codes and everything a person wrote as they are. `label` knows the words that stand alone. */
export function ourPreview(v: unknown, label: (s: string) => string, key = '', whose: Whose = 'ours'): unknown {
  if (Array.isArray(v)) return v.map((x) => ourPreview(x, label, key, whose))
  if (typeof v === 'string') return whose === 'theirs' ? v : key === 'action' ? (v === LATER ? label(v) : v) : ['rights', 'license', '许可名称'].includes(key) ? label(v) : whose !== 'ours' ? v : ['环境', '适用环境'].includes(key) ? sayEnvironment(v) : OURS.has(key) ? say(v) : v
  if (!v || typeof v !== 'object') return v
  const row = v as Record<string, unknown>, out: Record<string, unknown> = {}
  if (whose !== 'theirs' && isChange(row)) {
    const k = row.field.split('.').at(-1)!, by = writer(row.field.includes('.') ? 'record' : whose, key, {}, k), value = (x: unknown) => ourPreview(x, label, k, by)
    return { field: by === 'ours' ? heading(row.field, row.field) : row.field, before: value(row.before), after: value(row.after) }
  }
  for (const [k, x] of Object.entries(row)) {
    const en = whose === 'ours' && /\p{Script=Han}/u.test(k) ? heading(k, own(LABELS, k) ?? k) : k, by = writer(whose, key, row, k)
    // Two of our words may be one in English. Then the second keeps its own, so that nothing is lost.
    out[en in out ? k : en] = k === 'visible_during_review' && typeof row['reviewer'] === 'string' ? sayAbout(String(x), row['reviewer']) : key === 'license' && k === 'label' ? label(String(x)) : ourPreview(x, label, k, by)
  }
  return out
}

const NOTATION = ['template_rev', 'input_schema', 'output_schema']
/** Keywords of a schema that hold a number or yes and no, and those that hold more schemas. */
const NUMBERS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems', 'uniqueItems', 'minProperties', 'maxProperties'], NESTED = ['items', 'additionalProperties', 'not', 'anyOf', 'oneOf', 'allOf']
const TYPES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'], FIELD = /^[A-Za-z_][A-Za-z0-9_-]{0,39}$/
/** Whether this is only notation: types and names of fields. Whatever could hold words of its own, a description, a title, an example, a value to choose, is not, in any language. */
function onlyTypes(v: unknown): boolean {
  if (typeof v === 'boolean') return true
  if (Array.isArray(v)) return v.every(onlyTypes)
  return !!v && typeof v === 'object' && Object.entries(v).every(([k, x]) => (k === 'type' ? [x].flat().every((t) => TYPES.includes(t)) : k === 'required' ? Array.isArray(x) && x.every((n) => typeof n === 'string' && FIELD.test(n)) : k === 'properties' ? !!x && typeof x === 'object' && Object.entries(x).every(([n, of]) => FIELD.test(n) && onlyTypes(of))
    : NUMBERS.includes(k) ? ['number', 'boolean'].includes(typeof x) : NESTED.includes(k) && onlyTypes(x)))
}
/** What of a share says nothing while it is empty. */
const ONLY_IF_ANY = ['reviewer', 'flags', 'hints', 'not_ready', 'contradicts', 'duplicate_of', 'similar', 'base_ref', 'source_ref', 'details']
/**
 * The page for sharing, in two parts: what a person judges, and the notation that agents need. Nothing that says something is left out. The second part is folded,
 * unless it holds anything but types and names of fields, or a lot of them: then it has to be in view, because nobody opens a fold with that name before they agree.
 */
export function inParts(action: string, shown: unknown): { main: unknown; technical: Record<string, unknown> | null; open: boolean } {
  const all = action === 'commit_share' ? shown as Record<string, any> | null : null
  if (!all) return { main: shown, technical: null, open: false }
  const pick = (yes: boolean) => Object.fromEntries(Object.entries(all['details'] ?? {}).filter(([k]) => NOTATION.includes(k) === yes)), notation = pick(true), base = all['base_ref'] as string | null | undefined, UNSURE = 'origin_unknown'
  const technical = { ...notation, ...(all['flags']?.includes(UNSURE) ? { flags: [UNSURE] } : {}) }
  // The number of the license stands beside its name and terms already.
  const { license_id, ...rest } = all, main = { ...(typeof all['license'] === 'object' ? rest : all), details: pick(false), ...(all['flags'] ? { flags: all['flags'].filter((f: string) => f !== UNSURE) } : {}),
    // A change is of something: that it is like what it changes, and rests on it, needs no telling.
    ...(base ? { hints: all['hints'].filter((h: string) => h !== 'basis_missing'), similar: all['similar'].filter((x: { ref: string }) => x.ref.split('@')[0] !== base.split('@')[0]) } : {}) }
  const empty = (v: unknown): boolean => v === null || v === undefined || typeof v === 'object' && !Object.keys(v).length
  return { main: Object.fromEntries(Object.entries(main).filter(([k, v]) => !(ONLY_IF_ANY.includes(k) && empty(v)) && !(k === 'readers' && v === all['audience']))), technical: Object.keys(technical).length ? technical : null, open: JSON.stringify(notation).length > 300 || !Object.entries(notation).every(([k, v]) => (k === 'template_rev' ? /^[\w.-]{0,20}$/.test(String(v)) : onlyTypes(v))) }
}
/**
 * Beside the name of an organization that is being closed. For an owner: how to stop that, which no page can do yet. `over`: the date has passed. Nobody but the
 * operator can delete it then, so the page says that this is still to be done.
 */
export const closingNote = (c: { org: string; until: Date; owner: boolean; over?: boolean } | undefined, lang: Tag): Html | false => {
  if (!c) return false
  const until = day(c.until, lang), t = (zh: string | Said, en: string | Said) => pick(lang, zh, en)
  return html`<p class="warn">${c.over ? t(z`这个组织已注销，内容保留到 ${until} 为止。现在没有人能再查看，还等服务运营方删除。`, e`This organization was closed and its content was kept until ${until}. Nobody can read it any more. The operator of the service still has to delete it.`)
    : t(z`这个组织正在注销。成员可以查看内容到 ${until}，之后没有人能再查看，由服务运营方删除。`, e`This organization is being closed. Members can read its content until ${until}. After that nobody can, and the operator of the service deletes it.`)}${c.owner && !c.over && html`<br><a href="/do/close/${c.org}">${t('取消注销…', 'Cancel closing…')}</a>`}${c.owner && c.over && html`<br>${t('不想注销了，请在 Claude Code 或 Codex 里通过 A2A Companion 选择这个组织，然后说：“取消注销这个组织”。', 'To keep the organization, choose it in Claude Code or Codex with the A2A Companion and say: “Cancel closing this organization”.')} <a href="${COMPANION_SETUP}">${t('怎么设置', 'How to set it up')}</a>`}</p>`
}
/** What somebody can do in an organization that has nothing yet. */
export const firstMethod = (lang: Tag): Html => html`<p>${pick(lang, '把你已经写好的一份 SKILL.md 或操作说明交给智能体，对它说“共享给组织”。', 'Give your agent a SKILL.md or guide you already have, and say “share this with my organization”.')}</p>`

/** How to join and connect. Only for somebody who is not connected yet, or where something went wrong: everybody else has no use for it. `now`: there is nothing else to do on this page. */
export const howTo = (lang: Tag, now = false): Html => html`<p${!now && html` class="links"`}><a${now && html` class="button"`} href="${joinPage(lang)}">${pick(lang, '怎么加入和连接', 'How to join and connect')}</a></p>`

/** For somebody whose agent does not look things up by itself: how to ask, and where to change that. */
export const askYourself = (lang: Tag): Html => html`${pick(lang, '智能体只在你要求时查找，比如说：“看看组织里有没有适合这项工作的方法”。', 'Your agent looks only when you ask, for example: “See whether my organization has a method for this work.”')} <a href="/connections">${pick(lang, '让它在工作时自己查找', 'Let it look by itself while you work')}</a>`

/** A sentence of ours that ends with an address: the address can be pressed. */
export const linked = (text: string | Html): Html => { const at = /^([^]*?)(?:<bdi>)?(https?:\/\/[^\s<]+)(?:<\/bdi>)?$/.exec(render(text)); return at ? new Html(`${at[1]}<a href="${at[2]}">${at[2]}</a>`) : html`${text}` }

/** Whole sentences are compared one below the other, a word or a date on one line. */
const isLong = (c: { field: string; before: unknown; after: unknown }): boolean => /^(payload|details)\./.test(c.field) && typeof c.before === 'string' && typeof c.after === 'string' && c.before.length + c.after.length > 16
/** Shows a preview completely, whatever its shape. Unknown keys keep their own names rather than being hidden. */
export function describe(v: unknown, key = '', lang: Tag = 'zh', whose: Whose = 'ours'): Html {
  const t = (zh: string, en: string) => pick(lang, zh, en), ours = (zh: string) => pick(lang, zh, saying(zh)), name = (path: string, names?: Record<string, string>) => (lang === 'zh' ? whose === 'theirs' ? path : label(path, names) : labelIn(lang, path, whose, names))
  if (v === null || v === undefined) return muted(ours(own(NOTHING, key) ?? '未提供'))
  if (typeof v === 'boolean') return html`${whose === 'theirs' && lang !== 'zh' ? String(v) : v ? t('是', 'Yes') : t('否', 'No')}`
  // Each stands with its value where it belongs, so here are only their names, in one line.
  if (whose === 'ours' && key === 'filled_in' && Array.isArray(v)) return html`${(v as string[]).map((f, n) => html`${n > 0 && ' · '}${name(f.split('.').at(-1)!)}`)}`
  // A data format is read as one piece, by people who know the notation.
  if (['input_schema', 'output_schema'].includes(key) && typeof v === 'object') return html`<code>${JSON.stringify(v)}</code>`
  if (Array.isArray(v)) {
    if (!v.length) return muted(t('无', 'None'))
    if (whose !== 'theirs' && v.every(isChange)) return html`<dl>${v.map((c) => {
      const k = c.field.split('.').at(-1)!, by = writer(c.field.includes('.') ? 'record' : whose, key, {}, k), at = (x: unknown) => (x === null ? muted(t('删除', 'removed')) : describe(x, k, lang, by))
      return html`<dt>${name(c.field)}</dt><dd>${c.before === null ? pick(lang, z`新增：${at(c.after)}`, e`Added: ${at(c.after)}`) : isLong(c) ? html`<dl><dt>${name('before')}</dt><dd>${describe(c.before, k, lang, by)}</dd><dt>${name('after')}</dt><dd>${at(c.after)}</dd></dl>` : pick(lang, z`${describe(c.before, k, lang, by)} 改为 ${at(c.after)}`, e`${describe(c.before, k, lang, by)} changes to ${at(c.after)}`)}</dd>`
    })}</dl>`
    if (whose !== 'theirs' && v.every(isProblem)) return html`<ul>${v.map((p) => html`<li>${pick(lang, z`${name(p.field)}：${ours(own(RULES, p.rule) ?? p.rule)}`, e`${name(p.field)}: ${ours(own(RULES, p.rule) ?? p.rule)}`)}</li>`)}</ul>`
    return html`<ul>${v.map((x) => html`<li>${describe(x, key, lang, whose)}</li>`)}</ul>`
  }
  if (typeof v === 'object') {
    const row = v as Record<string, unknown>, rows = Object.entries(row).sort(([a], [b]) => rank(a) - rank(b))
    if (!rows.length) return muted(t('无', 'None'))
    return html`<dl>${rows.map(([k, x]) => html`<dt>${name(k, own(COUNTED, key))}</dt><dd>${lang !== 'zh' && k === 'visible_during_review' && typeof row['reviewer'] === 'string' ? pick(lang, String(x), sayingAbout(String(x), row['reviewer'])) : describe(x, k, lang, writer(whose, key, row, k))}${
      lang !== 'zh' && k === 'title' && x === NO_TITLE && 'member' in row ? muted(html` ${t('', '(Unless this is the title itself, it means: you do not have permission to see the title.)')}`) : ''}</dd>`)}</dl>`
  }
  // Where to invite somebody.
  if (whose === 'ours' && key === 'second_maintainer') return linked(ours(String(v)))
  if (whose === 'ours' && typeof v === 'string' && STAMPS.has(key)) v = v.replace(/\.\d+Z$/, 'Z')
  if (whose === 'ours' && key === 'date' && /^\d{4}-\d\d-\d\d$/.test(String(v))) return html`${day(String(v), lang)}`
  const s = lang !== 'zh' ? inWords(v as string | number, key, whose, lang) : (whose === 'theirs' ? undefined : own(own(WORDS, key) ?? {}, String(v))) ?? (typeof v === 'string' ? instant(v, lang) : undefined) ?? String(v)
  return typeof s === 'string' && s.includes('\n') ? html`<pre${!inSource(lang) && html` dir="auto"`}>${s}</pre>` : s instanceof Html ? s : theirs(s, lang)
}
/** One value in a language other than Chinese: a code by its field, a sentence only in a field that we write ourselves, a time only in a field for times. */
function inWords(v: string | number, key: string, whose: Whose, lang: Tag): string | Html {
  const s = String(v), code = whose === 'theirs' ? undefined : own(own(WORDS, key) ?? {}, s)
  if (whose === 'theirs' || typeof v !== 'string') return s
  if (code !== undefined) return pick(lang, code, saying(code))
  if (whose === 'ours' && ['环境', '适用环境'].includes(key)) return pick(lang, s, sayingEnvironment(s))
  if (whose === 'ours' && LICENSED.has(key) && s === FIRST_LICENSE) return html`${pick(lang, s, SHORT[s]!)}`
  return (TIMES.has(key) ? instant(s, lang) : undefined) ?? (whose === 'ours' && OURS.has(key) ? pick(lang, s, saying(s)) : s)
}

const clock = (locale: string, timeStyle: 'short' | 'medium') => new Intl.DateTimeFormat(locale, { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle })
/** How the time follows its day. The words that a browser puts between them ("a las", "um") do not fit after "until", so most languages get a comma. */
const TOGETHER: Partial<Record<Tag, (day: string, time: string) => string>> = {
  fr: (d, t) => `${d} à ${t}`, pt: (d, t) => `${d} às ${t}`, de: (d, t) => `${d}, ${t} Uhr`, ar: (d, t) => `${d}، ${t}`, ur: (d, t) => `${d}، ${t}`, ja: (d, t) => `${d} ${t}`, ko: (d, t) => `${d} ${t}`, th: (d, t) => `${d} เวลา ${t.length > 5 ? t : `${t} น.`}`, vi: (d, t) => `${t}, ${d}`,
}
interface Clocks { minutes(d: Date): string; seconds(d: Date): string; day(d: Date): string }
const CLOCKS = new Map<Tag, Clocks>()
function clocks(tag: Tag): Clocks {
  let c = CLOCKS.get(tag); if (c) return c
  if (inSource(tag)) {
    const at = tag === 'zh' ? 'zh-CN' : 'en-GB', [minutes, seconds, long] = [clock(at, 'short'), clock(at, 'medium'), new Intl.DateTimeFormat(at, { dateStyle: 'long', timeZone: 'Asia/Shanghai' })]
    c = { minutes: (d) => minutes.format(d), seconds: (d) => seconds.format(d), day: (d) => long.format(d) }
  } else {
    // Without the additions Thai would show the year 2569 and Bengali digits of its own. The name of the month stands in every date, because 5/6 is two days.
    const long = new Intl.DateTimeFormat(`${tag}-u-ca-gregory-nu-latn`, { timeZone: 'Asia/Shanghai', dateStyle: 'long' }), together = TOGETHER[tag] ?? ((d: string, t: string) => `${d}, ${t}`)
    const day = (d: Date) => (tag === 'vi' ? long.format(d).replace(', ', ' năm ') : long.format(d)), at = (d: Date, digits: number) => new Date(+d + 8 * 3_600_000).toISOString().slice(11, digits).replaceAll(':', tag === 'id' ? '.' : ':')
    c = { minutes: (d) => together(day(d), at(d, 16)), seconds: (d) => together(day(d), at(d, 19)), day }
  }
  CLOCKS.set(tag, c); return c
}
/** Beijing and Singapore keep the same time, so all pages show the same hour, and every page names the zone. Mere text: the direction mark that a translation begins with would be shown. */
export const when = (d: Date, lang: Tag = 'zh', to: 'minutes' | 'seconds' = 'minutes'): string => { const at = clocks(lang)[to](d); return plain(lang === 'zh' ? z`${at}（北京时间）` : e`${at} (UTC+8, Singapore time)`, lang).replace(/[\u200e\u200f]/g, '') }
/** Only the day, on the same clock. A day on its own, as 2026-12-27, stays that day. */
export const day = (d: Date | string, lang: Tag = 'zh'): string => clocks(lang).day(new Date(d))
// Fractions of a second would be lost, and old local times are ambiguous, so those stay as written.
const INSTANT = /^(2\d{3}-\d\d-\d\dT\d\d:\d\d)(?::(\d\d)(?:\.0+)?)?(?:Z|[+-]\d\d:\d\d)$/
/** The same time in the reader's words, or undefined where that would change it: 30 February must not become 2 March. */
function instant(v: string, lang: Tag): string | undefined {
  const [, local, seconds = '00'] = INSTANT.exec(v) ?? [], written = `${local}:${seconds}.000Z`, d = new Date(v)
  if (!local || Number.isNaN(+d) || Number.isNaN(Date.parse(written)) || new Date(written).toISOString() !== written) return undefined
  return when(d, lang, seconds === '00' ? 'minutes' : 'seconds')
}

/** Green is kept for what to do now, for the name and for the mark of what is chosen. Everything else is white or grey, and links are known by their line. */
export const CSS = `:root{--ink:#101110;--lime:#cafa70;--paper:#fafaf7;--line:#34372f;--soft:#a9ada1;--edge:#6f736a}
*{box-sizing:border-box}
body{margin:0;background:var(--ink);color:var(--paper);font:16px/1.65 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
/* Kana and kanji are not to come from a Chinese font. Korean breaks between words. Some scripts stack marks above and below a line and need more height. */
:lang(ja)>body{font-family:system-ui,-apple-system,"Hiragino Sans","Yu Gothic UI",Meiryo,sans-serif}:lang(ja)>body :is(h1,h2,h3,legend,summary,button,a.button){word-break:auto-phrase}:lang(ko)>body{font-family:system-ui,-apple-system,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;word-break:keep-all}
:is(:lang(ar),:lang(hi),:lang(bn),:lang(th))>body h1{line-height:1.45}:lang(ur)>body{line-height:2.15}:lang(ur) select{line-height:2.3;min-height:58px;padding-block:8px}:lang(ur)>body :is(h1,button,a.button){line-height:1.9}:lang(ur)>body :is(legend,label.field,tbody th,details.text>summary strong){font-weight:700}:lang(ur)>body :is(dd,small){margin-bottom:6px}
header{display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:20px 24px;border-bottom:1px solid var(--line)}
.brand{font-weight:800;letter-spacing:.02em;color:var(--lime)}
.tag{font-size:13px;color:var(--soft)}
/* In the footer, so that the list opens below its name and moves only the line after it. */
.lang{float:left;float:inline-start;margin-inline-end:20px}.languages{margin:0}.languages summary{display:inline-block;padding:11px 0;min-height:44px;list-style:none}.languages summary::-webkit-details-marker{display:none}.languages summary::after{content:" ▾"}.languages ul{clear:both;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(8em,100%),1fr));gap:0 20px;overflow-wrap:anywhere;list-style:none;padding:0}
main{max-width:720px;margin:0 auto;padding:32px 24px 24px}
footer{max-width:720px;margin:0 auto;padding:8px 24px 24px;border-top:1px solid var(--line);overflow-wrap:anywhere}footer p{clear:both;margin:0}footer .links{margin:0}:is(footer,.quiet){font-size:13px;color:var(--soft)}:is(footer,.quiet) a{display:inline-block;padding:11px 0;min-height:44px}
h1,h2,h3,legend,button,a.button{overflow-wrap:anywhere}
h1{font-size:26px;line-height:1.3;margin:0 0 20px}
h2{font-size:17px;margin:28px 0 8px}
p{margin:0 0 14px;overflow-wrap:anywhere}
a{color:inherit}
.muted{color:var(--soft)}
.note{border-inline-start:3px solid var(--line);padding-inline-start:12px}[hidden]{display:none!important}
.facts,.preview{border:1px solid var(--line);border-radius:12px;padding:14px 18px;margin:0 0 18px;overflow-wrap:anywhere}
dl{margin:0;display:grid;grid-template-columns:minmax(84px,max-content) 1fr;gap:6px 16px}
:not(:lang(zh),:lang(ja),:lang(ko))>body dl{grid-template-columns:fit-content(38%) 1fr}
dt{color:var(--soft)}
dd{margin:0;min-width:0}
dd dl{border-inline-start:2px solid var(--line);padding-inline-start:12px}
ul{margin:0;padding-inline-start:18px}
main>ul,form>ul{margin-bottom:14px}
li+li>dl{margin-top:14px}
span.said{white-space:pre-line}
pre,code{white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
pre{font:inherit}
code{font:14px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace}
fieldset{border:0;margin:0 0 18px;padding:0}
legend{padding:0;margin-bottom:8px;font-weight:600}
details{margin:0 0 14px}summary{cursor:pointer;padding:9px 0}main summary{padding-inline-start:18px;text-indent:-18px}main summary>*{text-indent:0}.on{display:inline-block}label.option dl,:not(:lang(zh),:lang(ja),:lang(ko))>body label.option dl{margin:6px 0 0;font-size:14px;grid-template-columns:fit-content(38%) 1fr;gap:2px 14px}label.option dd{margin:0}label.option dt{overflow-wrap:normal;min-width:min-content}label.option input{float:left;float:inline-start;width:14px;height:14px;margin:6px 0 0;margin-inline-start:-23px}
/* Details of a choice, shown once it is made. A browser that does not know :has drops the rule and always shows them. */
fieldset:not(:has(input[value=new]:checked)) .founding:not(.shown){display:none}.founding{padding-inline-start:24px}
/* Of three answers to one question only the form of the chosen one is in sight, see questions.ts and act.ts. An older browser shows all, each under its name. */
.ways:has(fieldset) h3,.ways:not(:has([name=way][value=yes]:checked)) .way-yes,.ways:not(:has([name=way][value=no]:checked)) .way-no,.ways:not(:has([name=way][value=once]:checked)) .way-once,.ways:not(:has([name=way][value=ask]:checked)) .way-ask,.ways:not(:has([name=way][value=accept]:checked)) .way-accept,.ways:not(:has([name=way][value=return]:checked)) .way-return,.ways:not(:has([name=way][value=reject]:checked)) .way-reject,form:not(:has([value=other_name]:checked)) .renamed,form:not(:has([value=other_person]:checked)) .named,form:has([value=other_name]:checked) .noted{display:none}
/* Without an organization there is nothing to look up, so one plain way to connect is left, and it is the main one. An older browser shows both names of that button. */
form:has(label.same input:checked) .moved,form:has([name=choice][value=none]:checked) .lookup,form:not(:has([name=choice][value=none]:checked)) .bare{display:none}
form:has([name=choice][value=none]:checked) button.only{background:var(--lime);border-color:var(--lime);color:var(--ink)}.actions.ways-in{flex-direction:column;gap:8px;max-width:460px;margin-top:16px}div.lookup>p{margin:6px 0}div.lookup>details{margin:0}label.option.lookup{margin-bottom:20px}
.warn{border:1px solid var(--soft);border-radius:12px;padding:12px 16px;margin-bottom:18px}
label.option{display:block;border:1px solid var(--line);border-radius:12px;padding:12px 16px;padding-inline-start:38px;margin-bottom:8px;cursor:pointer;border-color:var(--edge)}input:is([type=radio],[type=checkbox]){accent-color:var(--lime);color-scheme:dark}
label.option:has(input:checked){border-color:var(--lime)}label.option.lookup:has(input:checked){border-color:var(--edge)}.lookup>input{accent-color:var(--paper)}
label.option small{display:block;color:var(--soft);overflow-wrap:anywhere}label.option{overflow-wrap:anywhere}
input[type=text],input[type=email],input[type=date],select,textarea{width:100%;min-height:44px;padding:10px 12px;border-radius:10px;border:1px solid var(--edge);background:#191b18;color:inherit;font:inherit}::placeholder{color:var(--soft);opacity:1}
.actions{display:flex;flex-wrap:wrap;gap:12px;margin:22px 0 28px}.facts .actions{margin:8px 0 14px}
a.button{display:inline-block;text-decoration:none;text-align:center}button,a.button{min-height:44px;font:inherit;font-weight:700;padding:11px 24px;border-radius:999px;border:1px solid var(--lime);background:var(--lime);color:var(--ink);cursor:pointer}
button.plain,a.plain{background:transparent;color:var(--paper);border-color:var(--edge)}
/* A last button that takes something away: never green, and as wide as the way back below it. */
.final :is(button,a.button){flex:1 1 100%}
/* Nothing is green before there is something to press it for: a tick on the list of confirmations, a verdict on a check. After a check that failed only the button for the check alone is left. */
form:has([name=yes]):not(:has([name=yes]:checked)) .actions button,form.both:not(:has([name=verdict]:checked)) .actions button{background:transparent;color:var(--paper);border-color:var(--edge)}
form.both:has([name=verdict]:not([value=pass]):checked) .passed{display:none}form.both:has([name=verdict]:not([value=pass]):checked) .alone{border-color:var(--lime);background:var(--lime);color:var(--ink)}
button.link{border:0;background:none;color:inherit;padding:0;font-weight:400;text-decoration:underline}
:focus-visible{outline:3px solid var(--lime);outline-offset:3px}.warn:focus-visible{outline-color:var(--soft)}
input[type=date]{color-scheme:dark}label.field{display:block;margin:0 0 18px;font-weight:600}label.field small{display:block;font-weight:400;color:var(--soft)}label.field :is(input,select,textarea){display:block;margin:6px 0;font-weight:400}textarea{resize:vertical}select{text-overflow:ellipsis}
.row{display:flex;flex-wrap:wrap;gap:0 8px}.row label.option{flex:1 0 min-content;max-width:100%;padding:11px 8px;padding-inline-start:32px;overflow-wrap:normal}h3{font-size:16px;margin:20px 0 8px}section{margin:0 0 28px}
a.go{position:relative;display:block;border:1px solid var(--edge);border-radius:12px;padding:12px 16px;padding-inline-end:38px;margin:0 0 10px;text-decoration:none;overflow-wrap:anywhere}a.go strong{display:block}a.go::after{content:"›";content:"›"/"";position:absolute;inset-inline-end:16px;top:calc(50% - .5em);line-height:1;font-size:22px;color:var(--soft)}a.go small{color:var(--soft);font-size:14px}
table{width:100%;border-collapse:collapse;margin:0 0 22px;font-size:15px}th,td{text-align:start;vertical-align:top;font-weight:400;padding:9px 0;padding-inline-end:14px;border-top:1px solid var(--line)}thead th{color:var(--soft);border:0}tbody th{font-weight:600}
.links{display:flex;flex-wrap:wrap;gap:0 24px;margin-top:28px}.facts .links{margin:0}.links a{display:inline-block;padding:9px 0;min-height:44px}
details.text{border:1px solid var(--line);border-radius:12px;padding:4px 16px}details.text:has(input[name=yes]:checked){border-color:var(--lime)}details.text>summary{overflow-wrap:anywhere}details.text>summary small{display:block;color:var(--soft);font-size:14px}details.text>summary strong{font-weight:600}details.text:has(input[name=yes]:checked)>summary strong::after{content:" ✓"}
/* One press marks all of it, so that nobody has to find where it begins and ends. */
p.copy{white-space:pre-line}.copy{border:1px solid var(--edge);border-radius:12px;padding:14px 16px;overflow-wrap:anywhere;-webkit-user-select:all;user-select:all}
.warn>:last-child{margin-bottom:0}.warn+.note{margin-top:16px}.warn ul{margin-bottom:14px}
/* On a page that runs from right to left, what somebody wrote runs its own way, line by line. All of it begins at the right, below its label. Codes and addresses always run from left to right. */
[dir=rtl] :is(dd,dt,td,th,li,strong,small,h1,h2,h3,pre,.said,.copy,input,textarea){unicode-bidi:plaintext}[dir=rtl] :is(dd,dt,td,th,li,strong,small,h1,h2,h3,summary,pre,.said,.copy){text-align:-webkit-match-parent;text-align:match-parent}[dir=rtl] code{direction:ltr;unicode-bidi:isolate}[dir=rtl] input[type=email]{direction:ltr}
@media (max-width:520px){header{column-gap:8px}thead{display:none}tr{display:block;border-top:1px solid var(--line);padding:9px 0}th,td{display:block;border:0;padding:0}td+td{color:var(--soft)}td[data-head]::before{content:attr(data-head)}dl,:not(:lang(zh),:lang(ja),:lang(ko))>body dl{grid-template-columns:1fr;gap:2px 0}dd{margin-bottom:8px}.actions button{flex:1 1 auto;padding-inline:12px}}
/* A table that colleagues keep stays one on a small screen too. What does not fit is pushed sideways inside its own frame, so that the page itself never moves. */
.sheet{overflow-x:auto;border:1px solid var(--line);border-radius:12px;margin:0 0 18px;background:linear-gradient(to right,var(--ink) 40%,transparent) 0 0/48px 100% no-repeat local,linear-gradient(to left,var(--ink) 40%,transparent) 100% 0/48px 100% no-repeat local,linear-gradient(to right,var(--edge),transparent) 0 0/20px 100% no-repeat,linear-gradient(to left,var(--edge),transparent) 100% 0/20px 100% no-repeat}.sheet table{width:max-content;min-width:100%;margin:0;border-collapse:separate;border-spacing:0}.sheet thead{display:table-header-group}.sheet tr{display:table-row}.sheet :is(th,td){display:table-cell;max-width:18em;padding:9px 14px;border-top:1px solid var(--line);color:inherit;white-space:pre-line;overflow-wrap:break-word}.sheet thead th{border:0;color:var(--soft)}.sheet tr>:first-child{position:sticky;inset-inline-start:0;max-width:9em;background:var(--ink)}@media(min-width:1000px){.sheet{width:max-content;min-width:100%;max-width:calc(50% + 50vw - 32px)}.sheet tr>:first-child{max-width:18em}}.changes li{margin:0 0 12px;overflow-wrap:anywhere}
/* What people told the team, and the buttons under a list of them: at the lower edge as soon as one is ticked. After the rules for small screens, which would make them wrap. */
.report{border-inline-start:3px solid var(--edge);padding-inline-start:12px;margin:0 0 18px;-webkit-user-select:none;user-select:none}
/* Answers of equal weight, each with what it leads to: none of them is green, see team.ts and platform.ts. */
.choices button{display:block;width:100%;margin:0 0 10px;padding:12px 16px;border-radius:12px;border-color:var(--edge);text-align:start}.choices small{display:block;font-weight:400;font-size:14px;color:var(--soft)}
pre.copy{max-height:16em;overflow:auto;margin:0 0 14px}
.within{position:sticky;bottom:0;background:var(--ink);border-top:1px solid var(--line);margin:22px -24px 28px;padding:10px 24px}.within .actions{margin:0;gap:8px;flex-wrap:nowrap}.within button{flex:1 1 0;padding-inline:6px;font-size:15px}
form:has([type=checkbox]):not(:has(input:checked))>.within{position:static}
`
/** The address changes with the content: whoever kept the last one for an hour does not see the pages of the next version in it. */
const CSS_HASH = createHash('sha256').update(CSS).digest('hex').slice(0, 12)
export const STYLE = `/assets/trusted.${CSS_HASH}.css`
