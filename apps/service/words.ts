/**
 * English for the trusted pages, keyed by our own Chinese text. Used when a page is drawn, never when something is stored.
 * A text that is missing here is shown as it is. tests/integration/service-language.test.ts fails for one that can reach a page.
 * Each function has a form that ends in English, and one that keeps the parts apart for a page in any language: t(zh, saying(zh)).
 */
import type { Code } from '#core/errors.ts'
import { MESSAGES } from './messages.ts'
import { e, plain, Said } from './texts.ts'

/** The languages that stand in the source. All that pages may be shown in are in texts.ts. */
export type Lang = 'zh' | 'en'
const own = <T,>(o: Record<string, T>, k: string): T | undefined => (Object.hasOwn(o, k) ? o[k] : undefined)

/** Names of fields: by our code where one Chinese word stands for two English ones, else by the Chinese label. */
export const HEADINGS: Record<string, string> = {
  同时答复的问题: 'Question answered with it', 一起答复的问题: 'Questions answered with it', 答复: 'Answer', 答复发给谁: 'Who gets the answer', 以后: 'From then on', 适用限制: 'It holds only for', 原来的语言: 'Language said before', 语言名称: 'Name of that language', 原来的市场: 'Market said before', language: 'Language', market: 'Market',
  业务连接: 'Business connection',
  停用原因: 'Reason for stopping', 告诉同事: 'What colleagues are told', 恢复版本: 'Version to go back to', 恢复标题: 'Its title', 同时停用: 'Stops at the same time', '为什么停用旧的（同事会看到）': 'Why the old one stops (colleagues see this)', 旧的现在: 'The old one for now', '为什么旧的不对（给负责人看，由他决定）': 'Why the old one is wrong (for whoever looks after it, who decides)', 批准后立即停用: 'Stops as soon as you approve', 因此也不能用的推荐: 'Recommendations that stand still without it', 旧版本还在用: 'The version before stays in use', 来源依据: 'What it rests on', 以前的工作: 'Earlier work', 旧版本哪里不对: 'What is wrong with the version before', 用过旧版本的同事: 'Colleagues who used that one', 什么时候能用: 'When it can be used', 未处理的记录: 'Records not handled yet', 试点任务: 'Pilot task',
  自动补上的: 'Filled in for you', 标题: 'Title', 类型: 'Type', 正文: 'Body', 补充信息: 'More details', 可见范围: 'Who can see it', 范围: 'Scope', 许可编号: 'License ID', 许可: 'License', 允许导出: 'Export allowed', 基线版本: 'Base version', 版本: 'Version', 标识: 'ID', 能力: 'Capability', 差异: 'Differences',
  新增: 'Added', 删除: 'Removed', 修改: 'Changed', 适用范围: 'Applies to', 任务类型: 'Kind of work', 语言: 'Languages', 市场: 'Markets', 搜索词: 'Search words', 用途: 'Purpose', 有效期至: 'Valid until', 生效时间: 'Valid from', 到期时间: 'Expires', 名称: 'Name', 组织名称: 'Organization name', 组织: 'Organization',
  邮箱: 'Email', 收件人邮箱: 'Recipient email', 收件人: 'Recipient', 权限: 'Permissions', 理由: 'Reason', 操作: 'Action', 内容摘要: 'Content digest', 输入: 'Input', 步骤: 'Steps', 输出: 'Output', 原来推荐的版本: 'Version recommended before', 目标: 'Target', 适用环境: 'For environments', 来源: 'Source', 所依据的版本: 'Version it rests on', 已停用的新版本: 'Newer version that was suspended', 项目: 'Project', 字段: 'Fields',
  数量: 'Counts', 总数: 'Total', 包含: 'Included', 排除: 'Left out', 错误: 'Errors', 注意: 'Warnings', 预算: 'Budget', 币种: 'Currency', 状态: 'Status', 影响: 'Effect', 说明: 'Note', 提交到: 'Submit to', 原来: 'Before', 改为: 'After', 规则: 'Rule', 能阅读的人: 'Who can read it', 指定检查人: 'Chosen reviewer',
  检查期间谁能看到: 'Visible during review to', 还缺少: 'Still missing', 提醒: 'Notices', 内容相同的版本: 'Version with the same content', 相似内容: 'Similar content', 与之矛盾的版本: 'Versions that contradict it', 修改依据: 'Grounds for the change', 反例: 'Counterexample', 预期: 'Expected', 实际: 'Observed', 预期变化: 'Expected change',
  回归样本: 'Regression samples', 回退到: 'Roll back to', 相似程度: 'Similarity', 版本数: 'Versions', 按类型: 'By type', 共用的表格: 'Shared tables', 共用的长文: 'Shared long texts', 反馈: 'Feedback', 评审: 'Reviews', 人工检查记录: 'Recorded human checks', 批次: 'Batch', 未包含的批次: 'Batches not included', 业务数据: 'Business data', 内容问题: 'Content problems', 保留小时数: 'Hours available', 不包含: 'Not included',
  项目对应: 'Project mapping', 保留天数: 'Days kept', 不会接收: 'Will not be received', 成员: 'Member', 允许的操作: 'Allowed actions', 陈述: 'Statement', '来源的校验值（没有人核对过）': 'Checksum of the source (nobody has checked it)', 谁来批准: 'Who approves it', 会直接运行程序: 'Runs a program without asking', 顺序: 'Sequence', 人工确认点: 'Human check', 恢复方法: 'How to recover', 标准: 'Criteria', 合格示例: 'Example that meets the criteria', 不合格示例: 'Example that does not meet the criteria',
  背景: 'Context', 方法版本: 'Method version', 复现方法: 'How to reproduce', 选择: 'Choice', 其他选项: 'Alternative', 复审条件: 'When to revisit', 指标: 'Metric', 资源: 'Resource', 允许用途: 'Allowed uses', 问题: 'Problem', 验证方法: 'How it is verified', 必需检查: 'Required checks', 局限: 'Limits', 严重程度: 'Severity', 负责人: 'Person responsible',
  模型提供方: 'Model provider', 模型: 'Model', 模型修订: 'Model revision', 客户端: 'Client', 客户端版本: 'Client version', 工具摘要: 'Tools digest', 配置摘要: 'Configuration digest', 依据: 'Evidence', 模板版本: 'Template version', 所属能力: 'Part of capability', 输入格式: 'Input format', 输出格式: 'Output format', 从哪一步恢复: 'Resume from step',
  编号: 'ID', 需要确认的内容: 'What must be confirmed', 由谁确认: 'Who has to confirm it', 标准版本: 'Criteria version', 合格示例版本: 'Version of the example that meets the criteria', 不合格示例版本: 'Version of the example that does not meet the criteria', 环境: 'Environment', 结果: 'Result', 复现材料: 'Material to reproduce it', 备选方案: 'Options', 前提: 'Assumptions', 何时复审: 'Review again',
  时间: 'Time', 条件: 'Condition', 口径版本: 'Definition version', 统计时段: 'Period measured', 开始: 'From', 结束: 'To', 单位: 'Unit', 合格数: 'Number accepted', 许可依据: 'License relied on', 保管人: 'Custodian', 提案: 'Proposal', 结论: 'Conclusion', 方式: 'Method',
  有必须通过的用例没过: 'A case that must pass has failed', 样本没有参与制作: 'Sample was not used to make it',
  field: 'Field', capabilities: 'Capabilities', batches: 'Batches', claim: 'Claim', regression_ref: 'Regression sample', reasons: 'Reasons', inputs: 'Inputs', outputs: 'Outputs', reviewer: 'Chosen reviewer', rows: 'Rows in the file', ready: 'Rows to import', duplicate: 'Duplicate rows', unmapped_project: 'Rows of projects that are not approved',
  回退条件: 'When to roll back', 基线版本还没有关闭的问题: 'Issues of the base version that are still open', 问题编号: 'Issue ID', 问题类型: 'Issue type', 出现次数: 'Times seen', 同一基线版本以前被退回的修改: 'Changes of the same base version that were sent back before', 退回原因: 'Why it was sent back', 日期: 'Date', 与这次内容完全相同: 'Exactly the same content as this one', 交付形式: 'Delivery forms',
  // keys of the previews themselves
  可先下载的版本数: 'Versions you can download first', 可先下载的版本: 'These versions',
  你的权限: 'Your permissions', 默认许可: 'Default license', 自动查找: 'Automatic lookup', 邀请对象: 'Person invited', 邀请人: 'Invited by', 邀请人邮箱: 'Address of the inviter', 邀请到期: 'Invitation expires', '有效时间（小时）': 'Valid for (hours)', 现有权限: 'Current permissions', 调整为: 'New permissions', 移除成员: 'Member to remove', 注销的组织: 'Organization to close', 受影响的成员: 'Members affected', 资料版本数: 'Asset versions',
  会失效的导出: 'Exports that become invalid', 立即停止: 'Stops at once', 内容保留天数: 'Days the content is kept', 备份: 'Backups', 许可名称: 'License name', 变化: 'Changes', 影响的版本数: 'Versions affected', 允许阅读: 'Reading allowed', 允许修改: 'Changes allowed', 允许下载: 'Download allowed',
  作者: 'Author', 内容: 'Content', 独立复验: 'Independent reviews', 样本: 'Sample', 任务: 'Task', 当前推荐: 'Recommended now', 目标版本: 'Target version', 交付方式: 'Delivery form', 交付内容: 'What is delivered', 资料变化: 'Changes in its assets', 移除: 'Removed', 适用条件: 'Supported for', 仍需复验: 'Still needs review for',
  同时批准的资料: 'Assets approved along with it', 形式: 'Form', 模板: 'Template', 一并加载的资料: 'Assets loaded with it', 评审对象: 'Reviewed version', 对象: 'Version in dispute', 一并评审的必要资料: 'Required assets reviewed with it', 对比版本: 'Compared with version', 评分规则: 'Criteria used', 盲评: 'Blind review', 用例: 'Cases',
  标准内容: 'What it asks', 必须通过: 'Must pass', 计为独立复验: 'Counts as an independent review', 已有意见: 'Opinions so far', 你的裁定: 'Your ruling',
  要达成的目标: 'Goal', 例外情况: 'Exceptions', 之后回到哪一步: 'Step to go back to', 确认哪一步后才能看: 'Shown only after this check', 尚未解决的问题: 'Open questions', 选择的理由: 'Why it was chosen', 没有选的方案: 'Options not chosen', 方案: 'Option', 没选的原因: 'Why not', 建议: 'Suggestions',
  复验日期: 'Review again on', 原复验日期: 'Date until now', 应测样本: 'Known failures that have to be tested', 理由给谁看: 'Who can read the reasons', 意见: 'Opinion', 结果不同的用例: 'Cases with different results', 各方判断: 'What each side found', 作废的独立复验: 'Independent reviews that stop counting', 受影响的版本: 'Versions affected',
  由其维护: 'Looks after', 由你维护: 'You look after', 维护的内容: 'What that is', 未列出名称的项数: 'More, not named here', 再次加入: 'Coming back',
  '作什么用（原文）': 'What it is for (exact text)', 行数: 'Rows', 最近改动: 'Last changed', '整张表或长文（原文）': 'Table or text (exact text)', '改动（原文）': 'Changes (exact text)',
  '内容（原文）': 'Feedback (exact text)', 应该怎样: 'What should have happened', 接着: 'Goes with your feedback of', 智能体类别: 'Kind of agent', '问题（原文）': 'Question (exact text)', 你原来的问题: 'Your question so far', 相关版本: 'About this version', 谁能看到: 'Who can see it', 一起处理的问题: 'Dealt with together', 也会找到: 'This wording also finds', 你写的内容: 'What you wrote', 转给维护人和所有者的回访数: 'Follow-ups you promised that go to the maintainer and the owners', 一起撤回的提问数: 'Your questions, taken back with you',
  谁能看到反例: 'Who sees the counterexample', 谁能看到你的名字: 'Who sees your name', 批准后和新版本一起显示: 'Shown with the new version once approved',
  发给: 'Goes to', '请对方决定的事（原文）': 'What is asked (exact text)', '对方请你决定的事（原文）': 'What you are asked (exact text)', 最晚答复: 'Answer wished by', 答复给: 'Answer goes to',
  '现在用的': 'In use now',
  '换成': 'It becomes',
  '要用起来的': 'What would be put in use',
  '用回': 'Back to',
  '留下': 'What stays',
  '已经停用的': 'Stopped already',
  '原来说的': 'What was said before',
  '谁提出的': 'Who proposed it',
  '请特别留意': 'Look closely at',
  '全部理由': 'The whole reason',
  '原来打算换成': 'What was planned instead',
  '原来打算从哪天起': 'Planned from',
  '记下的原因': 'Reason kept on record',
  '同意以后': 'After the yes',
  '对方说旧的哪里不对（原话）': 'What they say is wrong with the old one (exact text)',
  '同事会看到': 'What colleagues see',
  'starts': 'In force',
  '维护人': 'Maintainer',
  '你离开时一起撤回的、请同事决定的事数': 'What you asked colleagues to decide, withdrawn when you leave',
  '一起撤回的提案数': 'Your proposals that nobody has accepted yet, withdrawn with you',
  '一起撤回的提案': 'These proposals',
  '现在的维护人': 'Maintainer now',
  '以后的维护人': 'Maintainer from now on',
}
export const heading = (key: string, zh: string): string => own(HEADINGS, key) ?? own(HEADINGS, zh) ?? zh

/** Preview fields whose text we write. Everywhere else a sentence belongs to a person, even if it reads like one of ours. */
export const OURS = new Set(['says', 'sent_to', 'becomes', 'starts', '什么时候能用', 'only_one', 'left_without', 'planned_from', '请特别留意', '原来打算从哪天起', '同意以后', '谁提出的', '同事会看到', '原来说的', 'limits', '适用限制', '类型', '停用原因', 'source_basis', '提醒', '谁能看到', 'counterexample_seen_by', 'name_seen_by', 'second_maintainer', 'runs_unasked', 'works_at_once', 'past_work', '以前的工作', '用过旧版本的同事', 'until_then', '旧版本还在用', '评分规则', '标准内容', '盲评', '你的权限', '默认许可', '自动查找', '权限', '现有权限', '调整为', '影响', '再次加入', '说明', '原来', '改为', '立即停止', '备份', '操作', '有效期至', '可见范围', '注意', '形式', '方式', '结论', '结果', '你的裁定', '当前推荐', '交付方式', '资料变化', '复验日期', '原复验日期', '回退到', '理由给谁看', 'not_included', 'visible_during_review'])
/** Our words and sentences. {} is somebody's own text or a version and stays as it is; {t} is more of ours. */
export const SAYS: Record<string, string> = {
  // a whole table or long text that colleagues share
  '里面有 {} 行带电话或邮箱，同事都会看到。': 'It has phone numbers or mail addresses in {} rows, and colleagues see them all.', '这会删掉 {} 行，其中 {} 行最后是同事写的或改的。': 'This removes {} rows, {} of them last written or changed by colleagues.', '这会删掉 {} 行。': 'This removes {} rows.', '这会删掉“{}”这一列，里面有内容。': 'This removes the column “{}”, and something stands in it.', '这会删掉 {} 段。': 'This removes {} sections.',
  '同事马上能看到，也看得到是你留下或改的。每位同事都可以改其中的行，写上自己的名字，能退回去。': 'Colleagues see it at once, and that you kept or changed it. Every colleague may change rows in it, under their own name, and changes can be taken back.',
  // a request to one colleague
  '只有你和这位同事，所有者和维护人也看不到': 'Only you and this colleague, no owner or maintainer',
  '对方会看到你的名字。对方可以同意、不同意、用自己的话答复或说应该找谁，也可以不答复。答复只对这件事有效。你可以随时撤回，文字会清除。': 'They see your name. They may agree or not, answer in their own words, say who should be asked instead, or not answer at all. The answer is for this matter only. You can take it back at any time, and the text is erased.',
  '只告诉对方这个名字，不会转给那位同事。只有你和提问的人能看到。': 'They are only told this name. Nothing is passed on to that colleague. Only you and the person who asks can see it.',
  '只有你们两人能看到，只对这件事有效，不会变成组织规定。以后可以改，对方会再收到一次。': 'Only the two of you can see it. It is for this matter only and becomes no rule of the organization. You can change it later, and they hear it again.',
  '你写的内容和对方的答复都会清除，不能恢复。已经看过的内容无法收回。': 'What you wrote and what they answered is erased and cannot be restored. What was read already cannot be called back.',
  '同意': 'I agree', '不同意': 'I do not agree', '用自己的话答复': 'Answer in my own words', '应该找别人': 'Somebody else should be asked', '应该找别人：{}': 'Somebody else should be asked: {}',
  '{} 请你决定。只有本人能答复。': '{} asks you to decide. Only you can answer.', '{} 请你决定。说好的时间已经过了，仍然可以答复。只有本人能答复。': '{} asks you to decide. The date has passed, but you can still answer. Only you can answer.', '你已经答复 {}。想法变了可以改，对方会再收到一次。': 'You have answered {}. If you change your mind, change the answer, and they hear it again.',
  '已经发给 {}，还没有答复。': 'It went to {}, who has not answered yet.', '说好的时间到了，{} 还没有答复。可以继续等，也可以撤回。': 'The time is up and {} has not answered yet. You can go on waiting or take it back.',
  '{} 已经不在组织里，不会再答复。': '{} has left the organization and will not answer any more.', '{} 已经不在组织里，之前的答复请先确认还算不算数。': '{} has left the organization. Check whether the earlier answer still counts.',
  '{} 同意了。这是本人的答复，只对这件事有效，不是组织规定。': '{} agreed. This is their own answer. It is for this matter only and is no rule of the organization.', '{} 没有同意。这是本人的答复，只对这件事有效，不是组织规定。': '{} did not agree. This is their own answer. It is for this matter only and is no rule of the organization.', '{} 答复了。这是本人的答复，只对这件事有效，不是组织规定。': '{} answered. This is their own answer. It is for this matter only and is no rule of the organization.',
  '{} 说应该找 {}。没有转给对方，要不要去问由你决定。': '{} says that {} should be asked. Nothing was passed on. Whether to ask them is up to you.',
  '确认后永久撤销，不能恢复。还没有处理的业务记录会被丢弃，已经登记的保留。只想先停一下，请改用暂停。': 'After your yes it is revoked for good and cannot be brought back. Business records not handled yet are dropped; those already recorded stay. To stop it only for a while, pause it instead.',
  '确认后标为受到影响，不能取消。原来的分组和结果都保留。': 'After your yes it is marked as contaminated, which cannot be undone. The original grouping and results stay.',
  '严重问题': 'Critical problem',
  '权利有问题': 'A problem with the rights',
  '内容有错': 'The content is wrong',
  '内容泄露': 'Content was leaked',
  '确认后马上生效。同事会看到：由负责人本人确认，没有第二个人检查过。有人说不对，就自动暂停，等负责人看过。合同和对客户的承诺不要这样确认，请先交给另一位维护人批准。': 'It is in force at once after your yes. Colleagues see that whoever looks after it confirmed it and that no second person checked it. If somebody says that it is wrong, it is held until whoever looks after it has looked. Do not confirm contracts or promises to customers in this way. Have another maintainer approve them first.',
  '确认后，同事马上可以使用。它会标为“新方法，还没有经过验证”。两位同事用过并且说有效，才变成“已验证”。有人说不对，就自动暂停。价格、合同和公司规定这类正式内容不要这样留，请先交给维护人批准。': 'After your yes, colleagues can use it at once. It is marked as “new, not yet verified”. It becomes “proven” only when two colleagues used it and said that it worked. If somebody says that it is wrong, it is held automatically. Do not keep official things such as prices, contracts and company rules in this way. Have a maintainer approve them first.',
  '同事会看到：由负责人本人确认，没有第二个人检查过。有人说不对，就自动暂停，等负责人看过。合同和对客户的承诺不要这样确认，请先交给另一位维护人批准。': 'Colleagues see that whoever looks after it confirmed it and that no second person checked it. If somebody says that it is wrong, it is held until whoever looks after it has looked. Do not confirm contracts or promises to customers in this way. Have another maintainer approve them first.',
  退回: 'Send back', 拒绝: 'Reject',
  // a time inside of one of these, see core/util.ts
  '旧的马上停用，新的还要等另一位维护人批准。在那以前，同事没有可以用的。': 'The old one stops at once, and the new one still waits for another maintainer to approve it. Until then colleagues have none to use.',
  '两份说法不同，只能留一份。': 'The two do not agree, and only one can stay.',
  '停用的那一份还管到一些留下的这一份没有管到的工作、语言、市场或时间。在那些情况下，这两份都不再适用。': 'The one that stops also holds for some kind of work, language, market or time that the one that stays does not cover. There, neither of the two holds any more.',
  '{}（北京时间）': '{} (UTC+8)',
  // refusals, the same as in messages.ts
  '组织已暂停写入，目前只能停用，不能恢复旧版本。': 'The organization has paused writing. For now this can only be stopped, and no earlier version can come back.',
  '恢复这个旧版本，要由没有参与制作的维护人决定。': 'Whether this earlier version comes back is for a maintainer to decide who did not work on it.',
  '同意以后，马上生效。': 'In force at once after the yes.',
  '原来定好的改动取消，现在用的继续用。': 'The planned change is dropped, and what is in use now goes on.',
  '它还没有开始生效。确认后，这次改动取消，现在用的继续用。': 'It is not in force yet. After your yes this change is dropped, and what is in use now goes on.',
  '这个版本已经停用。确认后，大家重新使用恢复的旧版本。': 'This version is stopped already. After your yes everybody uses the earlier one again.',
  '恢复的旧版本对更多人开放，能看到它的人会比现在多。': 'The earlier version is open to more people, so more of them can see it than now.',
  '对方认为以前的工作不用回头看，所以不会请用过它的同事再看。': 'They think that earlier work does not have to be looked at again, so colleagues who used it are not asked to.',
  '从 {} 起生效。在那以前，继续用旧的。': 'In force from {t}. Until then the old one goes on.',
  '从 {} 起生效。在那以前，还不能用。': 'In force from {t}. Until then it cannot be used.',
  // the same as in messages.ts, for a preview
  '新方法，还没有经过验证，只作参考。用完以后，请告诉 A2A 这次合不合用。': 'A new method that nobody has verified, for reference only. After using it, tell A2A whether it worked this time.',
  '有同事说这个方法不对，现在先不要使用。等作者或维护人看过再说。': 'A colleague said that this method is wrong. Do not use it for now, until its author or a maintainer has looked.',
  '由负责人本人确认，没有第二个人检查过。': 'Confirmed by the person who looks after it. No second person checked it.',
  '同事提出，由负责人确认，没有经过独立检查。': 'A colleague proposed it and the person who looks after it confirmed it. Nobody checked it independently.',
  '负责人同意以后才生效。': 'In force once whoever looks after it agrees.',
  '留下的这一份还要先检查和批准。': 'The one that stays still needs its check and approval.',
  '它和别的内容还有矛盾。那一处也处理好以后，才能用。': 'It contradicts something else as well. It can be used once that is settled too.',
  '本人自己': 'The person themselves',
  '一位同事，名字在决定以后才显示': 'A colleague. The name is shown after the decision',
  '旧的没有停用，所以不会请同事回头看以前的工作。': 'The old one is not stopped, so nobody is asked to look at earlier work again.',
  '已经拿到的副本收不回来。': 'Copies that people already have cannot be called back.',
  '已经停用': 'Stopped already',
  '确认后，从 {} 起生效。在那以前，继续用旧的。同事会看到：由负责人本人确认，没有第二个人检查过。有人说不对，就自动暂停，等负责人看过。合同和对客户的承诺不要这样确认，请先交给另一位维护人批准。': 'After your yes it is in force from {t}. Until then the old one goes on. Colleagues see that whoever looks after it confirmed it and that no second person checked it. If somebody says that it is wrong, it is held until whoever looks after it has looked. Do not confirm contracts or promises to customers in this way. Have another maintainer approve them first.',
  '确认后，从 {} 起生效。在那以前，还不能用。同事会看到：由负责人本人确认，没有第二个人检查过。有人说不对，就自动暂停，等负责人看过。合同和对客户的承诺不要这样确认，请先交给另一位维护人批准。': 'After your yes it is in force from {t}. Until then it cannot be used. Colleagues see that whoever looks after it confirmed it and that no second person checked it. If somebody says that it is wrong, it is held until whoever looks after it has looked. Do not confirm contracts or promises to customers in this way. Have another maintainer approve them first.',
  '确认后马上生效。': 'In force at once after your yes.', '确认后，从 {} 起生效。在那以前，继续用旧的。': 'After your yes it is in force from {t}. Until then the old one goes on.', '确认后，从 {} 起生效。在那以前，还不能用。': 'After your yes it is in force from {t}. Until then it cannot be used.',
  '组织里的所有成员': 'Everybody in the organization',
  '确认后立即停用，所有人都不能再使用它。已经拿到的副本收不回来。': 'After your yes it stops at once, and nobody can use it any more. Copies that people already have cannot be called back.',
  '登记过使用它的同事，可以回头看看以前的工作要不要重做。只有他们自己看得到是哪些工作。': 'Colleagues who recorded a use can look again whether earlier work has to be done over. Only they see which work that is.',
  '以前的工作不用回头看。': 'Earlier work does not have to be looked at again.', '没有说过以前的工作要不要回头看。': 'Nobody said whether earlier work has to be looked at again.',
  '这个版本已经停用。确认后只改一点：以前的工作要不要回头看。': 'This version is stopped already. After your yes only one thing changes: whether earlier work has to be looked at again.',
  '本人确认，没有核对过外部资料': 'Confirmed by the person who shared it. No outside source was checked',
  // codes, after html.ts has turned them into its Chinese words
  '组织已暂停写入，目前只能收回权限。': 'The organization has paused writing. For now permissions can only be taken away.',
  故障: 'Problem', 想法: 'Idea', 安全问题: 'Security problem', '文字里有你或你组织的名字，或内部编号。': 'The text holds your name, that of your organization, or an internal number.', '你给 A2A.FUN 团队的反馈不受影响，可以另外撤回。以后的答复请到“等你处理的事”看，智能体可能不会再提醒。': 'What you told the A2A.FUN team is not affected. You can take it back separately. Look for the answers under “Waiting for you”: your agent may no longer tell you about them.',
  知识: 'Knowledge', 技能: 'Skill', 流程: 'Workflow', 判断标准: 'Judgment', 成功案例: 'Success case', 失败样本: 'Failure sample', 决定: 'Decision', 结果: 'Outcome', 资源: 'Resource', 改进提案: 'Improvement proposal',
  等你先独立评审: 'Waits for your own independent review', '还有人没有检查，暂时不包含检查意见': 'Not everybody has checked it yet, so the opinions of the checks are left out for now', 没有同意导出的反馈: 'Feedback whose author did not agree to export', 成员留下的问题不随组织导出: 'Questions of members are not part of an export', 引用的版本不在导出范围内: 'Refers to a version that is not in the export', 许可不允许导出: 'The license does not allow export', 许可已撤销: 'The license was revoked', 许可已过期: 'The license has expired', 许可还没有生效: 'The license is not in force yet', 内容已过期: 'The content has expired',
  作者没有允许导出: 'The author did not allow export', 你选择不包含: 'You chose to leave it out', 来源没有核实: 'The source was not verified', 受限资料: 'Restricted asset', 草稿: 'Drafts', 内容已经彻底删除: 'The content was erased for good', 依据受限: 'The evidence is restricted', 提到了受限资料: 'Mentions a restricted asset', 预览之后新增: 'Added after the preview', 明细受限: 'The details are restricted',
  方法版本不在导出范围内: 'The method version is not in the export', 数值未知: 'A figure is unknown', 数据前后不一致: 'The data is inconsistent', 没有登记许可: 'No license is recorded', 没有登记: 'Not recorded',
  中文: 'Chinese', 英文: 'English', 日文: 'Japanese', 韩文: 'Korean', 内部制作: 'Internal production', 内部复核: 'Internal review', 组织内全体成员: 'Everyone in the organization', 仅限获准的人: 'Only people who were given access', '全员可以找到，步骤只给维护人和审核人': 'Everyone can find it; the steps stay with maintainers and reviewers', '是，由评审人自己声明，系统没有核实': 'Yes, as the reviewer states; the system did not check it', 成员: 'Member', 维护人: 'Maintainer', 所有者: 'Owner', 共享: 'Share', 修改: 'Change',
  '没有写要达成的目标，可以补上': 'No goal is written. You can add one', '没有写明依据哪一份固定版本的规格。规格改版时，系统不会提醒复核这项内容': 'It does not name the fixed version of the specification it rests on. When that specification changes, nobody will be reminded to look at this again',
  '其中 {} 个版本目前不建议使用，因为已经停用或退役，或者需要的内容现在不能使用，例如：{}。它们仍会包含在内。': '{t} of these versions are not recommended for use at present, because they were suspended or retired, or because something they need cannot be used now, for example: {t}. They are still included.',
  '正文里有一条命令，会直接下载并运行一个程序，中间不再询问（例如 npx -y）。照着做的人也会运行它。请确认这是你想分享的': 'The text holds a command that downloads a program and runs it without asking (such as npx -y). Whoever follows it runs that program too. Please make sure that you want to share this',
  '正文开头要求使用某些工具。这里只当作文字，不会给任何人或智能体增加权限': 'The text opens by asking for certain tools. Here it is only text and gives no person or agent any permission',
  '范围写得过大，请只写实际验证过的': 'claims too much; name only what was really tested', 流程里没有这个步骤: 'names a step that the workflow does not have', 只能等前面的必需检查确认后再显示: 'can only wait for an earlier required check', '不在备选方案里，或就是选中的方案': 'is not one of the options, or is the one that was chosen',
  与台账的口径不同: 'differs from the definition in the ledger', '与台账的币种不同，请写三位货币代码核对': 'differs from the currency in the ledger; check it with the three-letter code', '与台账当前的数量不同，或台账还没有这个数量': 'differs from the count in the ledger now, or the ledger does not have that count yet', 数量需要由维护人对照台账核对: 'must be checked against the ledger by a maintainer', 回退目标还没有通过验证: 'names an earlier version to restore that has not been verified yet',
  '看不出是哪种货币，请写三位货币代码，例如 CNY、SGD': 'does not say which currency it is; write the three-letter code, such as CNY or SGD', 与写明的来源和批次不一致: 'does not match the source and batch named', 两处写的版本不一致: 'names a different version than the other place', 与台账登记的方法版本不同: 'differs from the method version in the ledger', 与台账的统计时段不同: 'differs from the period in the ledger', 合格数大于总数: 'has more accepted than there are in total',
  '和正常顺序写得一样，没有说明怎样恢复': 'repeats the normal sequence and does not say how to recover', 和合格示例一样: 'is the same as the example that meets the criteria', '和预期一样，看不出失败在哪里': 'is the same as what was expected, so it shows no failure', 回退目标不能就是这次提案: 'names this proposal itself as the earlier version to restore', 步骤有重复: 'repeats a step', 晚于资源本身的到期时间: 'is later than the end of the resource itself',
  '链接里可能带有访问凭证，请换成编号': 'has a link that may carry access credentials; use an ID instead', 含有个人联系方式: 'contains personal contact details', 有这个类型没有的字段: 'has a field that this kind does not have', 带有其他组织的标记或引用: 'carries a mark or reference of another organization', 内容过长: 'is too long',
  格式不对: 'has the wrong format', 不能为空: 'must not be empty', 太长: 'is too long', 至少要写一项: 'needs at least one entry', 项目太多: 'has too many entries', 有重复的项目: 'has repeated entries', 不在可选范围内: 'is not one of the choices', 数值太小: 'is too small',
  含有私钥: 'contains a private key', 含有接口密钥: 'contains an API key', 含有访问令牌: 'contains an access token', 含有登录令牌: 'contains a sign-in token', 含有密码或密钥: 'contains a password or key', 含有数据库连接信息: 'contains a database connection string', 含有本机路径: 'contains a path on this computer', 含有本机草稿的标记: 'contains the mark of a local draft', 含有看不见的文字: 'contains invisible text',
  像是整段对话记录: 'looks like a whole conversation', 含有脚本: 'contains a script', 含有会直接运行的命令: 'contains a command that runs at once', 要求自动运行: 'asks to be run automatically', 含有会运行代码的语句: 'contains a statement that runs code', 含有命令行脚本: 'contains a shell script', 含有二进制内容: 'contains binary content',
  '内容不完整，审核前需要补齐': 'Incomplete. It must be completed before review', 无法核实内容来自哪个组织: 'We cannot verify which organization the content comes from', 含有未核实的依据: 'Contains evidence that was not verified', 高: 'High', 部分: 'Partial', 查看: 'Read', 下载: 'Download', 评审: 'Review', 一般: 'Normal', 严重: 'Critical',
  完整: 'Complete', 部分可以计算: 'Part of it can be calculated', 没有可以计算的数据: 'No data that can be calculated', 事件编号: 'Event ID', 项目: 'Project', 交付编号: 'Delivery ID', 交付版本: 'Delivery version', 来源修订号: 'Source revision', 验收状态: 'Acceptance status', 评审编号: 'Review ID', 标准版本: 'Criteria version', 发生时间: 'Time it happened', 返工分钟数: 'Minutes of rework', '每件成本（最小货币单位）': 'Cost of each piece (smallest currency unit)', 币种: 'Currency',
  内容有误: 'The content is wrong', 内容不完整: 'Incomplete', 重复: 'Duplicate', 不在范围内: 'Out of scope', 其他: 'Other', 没有写明: 'Not stated', 无法比对: 'Cannot be compared',
  无: 'None', 全部版本: 'All versions', 长期有效: 'No end date', 未提供: 'Not given',
  未填写: 'not filled in', 是占位内容: 'is only a placeholder', 需要写明固定版本: 'must name a fixed version', 引用的版本不可用: 'refers to a version that is not available', 已过期: 'has expired', 时间需要带时区: 'the time needs a time zone', 时间先后不对: 'the times are in the wrong order', 超出许可用途: 'goes beyond what the license allows',
  跳过了人工检查: 'skips a human check', 需要写明由谁确认什么: 'must say who confirms what', 不是组织成员: 'is not a member of the organization', 有分数但没有理由: 'has a score but no reason', 没有写其他选项: 'names no alternative', 结论缺少依据: 'makes a claim without evidence', 无法复现: 'cannot be reproduced',
  // organizations and members
  '成员可以让自己的智能体自动查找组织的方法。每位成员自己决定是否开启。所有者可以随时在“我的连接”页面为整个组织关闭。': 'Members may let their agents look up the organization\'s methods automatically. Each member decides that for themselves. An owner can switch it off for the whole organization at any time on the page “My connections”.',
  '每人最多创建 {} 个组织，你已达到上限。': 'Each person can create at most {} organizations, and you have reached that limit.',
  '组织内可读可改，不允许导出': 'Can be read and changed within the organization. Export is not allowed', '系统不会发通知。确认后会得到一段写好的邀请文字，由你自己发给对方。对方会看到你的名称和登录邮箱。': 'No message is sent. After you confirm you get a ready invitation text, which you pass on yourself. The person will see your name and your sign-in address.',
  '该成员的智能体可以继续使用。通过 A2A Companion 打开的会话会结束，该成员需要在那里重新选择组织。': 'This member\'s agents can go on. Sessions opened through the A2A Companion end, and this member has to choose the organization again there.', '其在本组织的访问立即结束，已接受的版本保留。{}': 'Their access to this organization ends at once. Versions already accepted are kept. {t}',
  '这些是你提交过、许可允许下载的版本。退出后不能再下载，需要的请先下载。只列出当前会话能看到的，最多 50 个。': 'You submitted these versions, and the license lets you download them. After you leave you cannot, so download what you need first. Only versions that this session may see are listed, 50 at most.', '已经读到、复制或下载到本地的内容无法远程收回。': 'What they have already read, copied or downloaded cannot be taken back.',
  // before the next one, which would cut them at their last colon
  '{}：你还没有独立评审这些必须通过的用例：{}。提交之前，这里不说明他人的意见。': '{}: you have not yet reviewed these cases that must pass on your own: {}. Until you have, this does not tell the opinions of others.',
  '你还没有独立评审这些必须通过的用例：{}。提交之前，这里不说明他人的意见。': 'You have not yet reviewed these cases that must pass on your own: {}. Until you have, this does not tell the opinions of others.',
  '{}：{}': '{t}: {t}', 开: 'on', 关: 'off', 暂停写入: 'Pause writing', 只允许所有者进入: 'Let only owners in', 暂停导出: 'Pause exports', 暂停业务连接: 'Pause business connections', 成员自动查找: 'Automatic lookup by members', 自动归档业务记录: 'Archive business records automatically', 后台通知: 'Background notices',
  '确认后立即生效。之前收到、还没有处理的业务记录也会自动归档。': 'Takes effect as soon as you confirm. Business records that arrived earlier and are still waiting will be archived automatically too.', '确认后立即生效。': 'Takes effect as soon as you confirm.',
  新增和修改: 'Adding and changing', 业务连接: 'Business connections', 导出和下载: 'Exports and downloads', 未使用的邀请: 'Unused invitations',
  '确认后你会加入这个组织，发起请求的这个连接也会从此固定使用它。自动查找保持关闭，你可以在“我的连接”开启。': 'Once you confirm, you join this organization, and the connection that asked always uses it from then on. Automatic lookup stays off. You can switch it on, on “My connections”.',
  '确认后你会加入这个组织。发起请求的这个连接不会改用它。要使用这个组织，之后请在智能体里重新连接。': 'Once you confirm, you join this organization. The connection that asked does not switch to it. To use this organization, connect again in the agent afterwards.',
  '确认后你会加入这个组织。之后可以在新的会话里选择它。': 'Once you confirm, you join this organization. After that you can choose it in a new session.',
  // the pages under /do
  '这条判断标准没有覆盖评审对象的{}。请换用适用范围覆盖它的标准，或先发布适用范围更宽的新版标准。': 'This standard does not cover all of what you checked. Not covered: {t}. Choose one that covers it, or first publish a new version of this one that covers more.',
  '这是你自己提交的内容，要由另一位维护人批准。': 'You submitted this yourself. Another maintainer has to approve it.',
  // licenses, connections
  放宽许可: 'Allow more under a license', 新建许可: 'Create a license', 长期: 'No end date', '确认后立即对这份许可下的所有版本生效。': 'Takes effect for every version under this license as soon as you confirm.', '确认后，成员可以选用这份许可共享内容。': 'After you confirm, members can choose this license when they share content.',
  聊天内容: 'Chat content', 文件路径: 'File paths', 成员活动: 'Member activity',
  '任务类型、语言或市场没有写成短代码。请写成例如 end_card_check、zh、sg，否则其他人的智能体很难找到它': 'A task type, language or market is not written as a short code. Write codes such as end_card_check, zh or sg, or other people\'s agents will hardly find it',
  // sharing
  '你和能看到原版本的维护人': 'You, and maintainers who can see the earlier version', 你和维护人: 'You and the maintainers', '你、{}和维护人': 'You, {} and the maintainers', '你、{}和这项资产的维护人': 'You, {} and the maintainer of this asset', '你和{}': 'You and {}',
  // reviews and recommendations
  任务: 'Task', 语言: 'Languages', 市场: 'Markets', // what a standard does not cover, below
  '由 A2A.FUN 提供，不是组织自己的标准。': 'Provided by A2A.FUN. It is not a standard of the organization.', '通用检查标准，由 A2A.FUN 提供，不是组织自己的标准。': 'General review standard. Provided by A2A.FUN. It is not a standard of the organization.',
  '写清了什么时候用、什么时候不用。': 'It says when to use it and when not.', '另一个人照着步骤能做出来。': 'Somebody else can follow the steps.', '至少在一个真实例子上试过，结果和说明一致。': 'It was tried on at least one real example, and the result matches what it says.',
  '没有不该共享的私人内容，也没有未获许可的内容。': 'It holds no private content that should not be shared, and nothing without permission.', '写明了已知的限制和失败情况。': 'Known limits and failures are written down.',
  '通用标准只能用来检查单份资料。请换用组织自己批准的判断标准。': 'The general standard only holds for single assets. Use a standard that your organization approved.', '判断标准按它自己的文字来检查，不用通用标准。': 'A judgment is checked by its own text, not by the general standard.',
  '组织已经为这类工作批准过自己的判断标准，不能再用通用标准。请按组织的标准检查。如果它没有覆盖这项内容，或现在不能使用，请先批准一个新版本。': 'Your organization has approved a standard of its own for this kind of work, so the general one cannot be used any more. Check by your own. If it does not cover this, or cannot be used now, approve a new version of it first.',
  '通用标准没有这一条。': 'The general standard has no such point.', '有一条标准不符合，不能记为通过。': 'One of the points is not met, so this cannot be recorded as a pass.', '通用标准的第 3 条（真实例子）和第 4 条（私人内容和许可）都要核对过并且符合，才能记为通过。': 'Points 3 (a real example) and 4 (private content and permission) of the general standard both have to be checked and met before this can be recorded as a pass.',
  '请写明至少一个真正试过并通过的例子，才能记为通过。': 'Name at least one example that you really tried and that worked before you record a pass.',
  通过: 'Pass', 未通过: 'Fail', 未运行: 'Not run', 真人评审: 'Review by a person', 模型辅助意见: 'Supporting opinion from a model', 程序检查: 'Check by a program', 精简: 'Compact', 仅上下文: 'Context only', 未知形式: 'Unknown form', 不限: 'Any',
  '未指定，对所有环境都算数': 'Not specified. It counts for every environment', '未指定，见各条意见': 'Not specified. See each opinion', 版本未知: 'version unknown', 已核实: 'verified', 客户端自报: 'reported by the client',
  '确认后，这个版本会停止推荐，而且不能撤销，只能提交新版本。': 'After you confirm, this version stops being recommended. This cannot be undone. The only way on is to submit a new version.', '你参与了这个版本，意见只作参考。': 'You took part in this version, so your opinion is for reference only.', '确认即表示这是你本人作出的判断。': 'By confirming you state that you made this judgment yourself.',
  '只作参考，不能代替真人复验。': 'For reference only. It cannot replace an independent review by a person.', '双方意见都会保留。': 'The opinions of both sides are kept.', '批准后，可以打开它的人能在网站上看。智能体只能通过 A2A Companion 读取。不会改变任何推荐。': 'After approval, the people who may open it can see it on the website. An agent can read it only through the A2A Companion. No recommendation changes.',
  '以前有一个版本，完整内容只给一部分人看。这个版本会给更多人看。请先确认，里面没有原来不让大家看到的内容。': 'The full content of an earlier version was only for some people. This version is for more people. First make sure that it holds nothing that was kept from the others.',
  '批准后，可见范围内的同事能搜索和查看。': 'After approval, colleagues who may see it can find and read it.', '批准后，可以打开它的人能在网站上看。智能体只能通过 A2A Companion 读取。': 'After approval, the people who may open it can see it on the website. An agent can read it only through the A2A Companion.',
  '你用过它，又说它不对，所以提交以后它先暂停，同事不会再用到它。负责人同意以后，它就停用。': 'You used it and say that it is wrong, so it is held once you send this, and colleagues are no longer given it. Once whoever looks after it agrees, it stops.',
  '负责人同意以前，旧的继续使用。同意以后，旧的就停用。': 'It stays in use until whoever looks after it agrees. Then it stops.',
  '这一版以后才生效。旧版本一直用到那天，到时自动换成这一版。': 'This version starts on a later day. The version before is used until then and is replaced by itself on that day.', '这一版看得到的人比旧版本少，所以旧版本继续使用。它不能再用的话，请另外停用。': 'Fewer people may see this version than the one before, so that one stays in use. If it must not be used any more, stop it separately.',
  '批准后，可见范围内的同事能搜索和查看。不会改变任何推荐。': 'After approval, colleagues who may see it can find and read it. No recommendation changes.',
  '上次批准以后，还没有新的独立真人复验通过。': 'No independent person has recorded it as passed since it was last approved.', 没有设置: 'Not set', 没有列入用例: 'Not among the cases', '维护人。': 'Maintainers.', '维护人和其他评审人。': 'Maintainers and other reviewers.', '维护人、其他评审人和这个版本的作者。作者看不到你的名字。': 'Maintainers, other reviewers and the author of this version. The author does not see your name.', '确认后，这个旧版本重新可以推荐。已停用的新版本不会恢复，内容和可见范围都不变。': 'Once confirmed, this earlier version can be recommended again. The newer version that was suspended does not come back. The content and who can see it stay the same.', '批准后，全员可以找到它的标题、输入和输出要求，步骤仍只给维护人和审核人。目前没有获准的远端能力，所以还不能使用。': 'After approval everyone can find its title and what goes in and comes out. The steps stay with maintainers and reviewers. There is no approved remote service yet, so nobody can use it.', 你无权查看的版本: 'A version you may not see', 稍后可见: 'Shown later', '只更改复验日期。内容、可见范围和推荐都不变。': 'Only the date of the next review changes. The content, who can see it and the recommendations stay the same.',
  '确认后，用这个样本得出的独立复验都不再算数，这个样本也不能再用于评审。这些版本要换新样本重新复验。有必须通过的用例没过的，那条记录继续有效。不能撤销。': 'After you confirm, independent reviews that used this sample no longer count, and it cannot be used for reviews again. These versions need a new review on a new sample. Where a case that must pass has failed, that record stays in force. This cannot be undone.',
  '独立复验还没有完成。你还没有提交自己的独立意见，所以这里不说明他人是否评审过。': 'The independent review is not finished. You have not given your own independent opinion yet, so this does not say whether others have.', '原有的独立复验不再算数：所用的样本已泄露，或所用的判断标准不合格、已不能使用。需要重新独立复验。': 'The earlier independent review no longer counts: its sample leaked, or the standard it used does not qualify or can no longer be used. It needs a new independent review.',
  '严重反例 {} 需要重新测试通过。': 'The critical counterexample {} has to be tested again and pass.', '有严重反例需要重新测试通过。': 'A critical counterexample has to be tested again and pass.', '回归样本 {} 需要测试通过。': 'The regression sample {} has to be tested and pass.', '有回归样本需要测试通过。': 'A regression sample has to be tested and pass.',
  '关联了反例 {}。': 'Counterexample {} is linked to it.',
  '评审里有必须通过的用例，需要两位独立评审人在同一个样本上分别通过。': 'The review has cases that must pass, so two independent reviewers each have to pass them on the same sample.', '已到复验日期。请重新独立复验，并写明新的复验日期。': 'The date for a new review has come. Record a new independent review and give a new date.', '延后复验日期前，需要在这个环境里重新独立复验。': 'Before the date is put off, it needs a new independent review in this environment.',
  '作者本人报告过，有必须通过的用例没过。这不会自动阻止使用，请先核对。': 'The author reported that a case that must pass has failed. This does not stop its use automatically. Check it first.',
  设为推荐: 'Recommend', 暂停推荐: 'Pause the recommendation', 回退到旧版: 'Roll back to an older version', 停用: 'Retire', '{}（已暂停）': '{} (paused)', '当前 {}，改为 {}': 'Now: {t}. After: {t}', '{}（{}）': '{} ({t})', 首次设置: 'Set for the first time',
  '旧版本现在也不可用。确认后只会暂停推荐，不会回退。': 'The older version cannot be used now either. Confirming only pauses the recommendation. It does not roll back.', '有必要资料你无权查看。': 'You do not have permission to see a required asset.', '必要资料 {} 不可用。': 'Required asset {} is not available.', '必要资料还没有通过复验。': 'A required asset has not passed independent review yet.',
  '一并加载的资料当前不可用。': 'An asset loaded with it is not available now.', '必要资料 {} 待核实或需要复验。': 'Required asset {} is waiting to be verified or needs a new review.', '必要的能力版本还没有通过复验。': 'A required capability version has not passed independent review yet.', '独立评审有分歧，需要第三位复核人裁定。': 'Independent reviewers disagree. A third reviewer has to rule.',
  '有样本未通过独立复验。': 'A sample failed independent review.', '有必须通过的用例没过，不能用其他分数抵消。请提交新版本。': 'A case that must pass has failed. Other scores cannot make up for it. Submit a new version.', '有关键问题尚未解决。': 'A critical issue is not resolved.', '这个版本已停用、已退役，或尚未提交。': 'This version was retired or suspended, or has not been submitted yet.', '已到复验日期。': 'The date for a new review has come.',
  '还没有独立真人复验通过。': 'No independent person has recorded it as passed yet.', '它依赖的资料还没有批准，请先处理那些资料。': 'Something it needs is not approved yet. Deal with that first.',
  '环境信息不完整，不能沿用其他环境的结论。': 'The information about the environment is incomplete. Conclusions from other environments do not carry over.', '这个环境里还没有独立真人复验通过。': 'No independent person has recorded it as passed in this environment yet.', '独立复验还没有覆盖保留样本。': 'No independent review covers a holdout sample yet.',
  '该组合已隔离，重新独立复验通过后才能恢复。': 'This combination is quarantined. It can return only after it passes a new independent review.', '该组合需要先重新复验。': 'This combination needs a new review first.', '这个版本没有登记适用于该任务。': 'This version is not registered for this task.',
  撤销许可: 'Revoke a license', 收窄许可: 'Allow less under a license', 修改名称: 'Change the name',
  '确认后，这份许可下的所有版本立即不能再使用，也不能恢复这份许可。已经读到或下载的内容无法收回。': 'As soon as you confirm, no version under this license can be used any more, and the license cannot be brought back. What was already read or downloaded cannot be taken back.',
  '{}已经做好的导出会失效，已经读到或下载的内容无法收回。': '{t} Finished exports become invalid. What was already read or downloaded cannot be taken back.',
  隔离: 'Quarantine', '确认后立即停止推荐，也不会换成别的版本。重新独立复验通过，并由维护人再次推荐后才能恢复。': 'It is no longer recommended as soon as you confirm, and nothing takes its place. It comes back only after it has passed a new independent review and a maintainer recommends it again.',
  '这个组织现在不接收新内容，这次没有提交。查找和使用方法照常。请不要重试，也不要申请更多权限。': 'This organization takes no new content now. Nothing was submitted. Finding and using methods works as usual. Do not try again and do not ask for more rights.',
  '需要新的邀请。': 'It takes a new invitation.',
  '组织正在核对成员和授权，暂时只有所有者可以进入。': 'The organization is checking its members and authorizations. For now only owners can enter.',
  '这里不列出你维护的内容，也不列出你可以下载的版本。': 'What you look after and what you may download is not listed here.',
  '你已经看过别人的意见，所以这次检查只作参考，不算独立检查。': 'You have read what others said, so this check counts for reference only and not as an independent one.',
  '这项功能目前关闭，这次没有执行。': 'This is switched off at the moment. This call did nothing.',
  '你和这个组织的维护人、所有者': 'You and the maintainers and owners of this organization', 你和这个组织的所有者: 'You and the owners of this organization',
  '不显示你的名字，但组织人少或内容有线索时，别人可能猜到是你。你可以随时撤回，文字会清除。': 'Your name is not shown, but in a small organization or from the content somebody may guess that it is you. You can take it back at any time; the text is then erased.',

  '现在没有可以处理它的人。它会一直等着，不会给更多人看。': 'Nobody can deal with it at the moment. It goes on waiting and is shown to nobody else.',
  '仅限语言：{}': 'Only for languages: {}', '仅限市场：{}': 'Only for markets: {}',
  '维护人对这件事的决定：{}。只适用于这件事，不是组织规定。': 'What a maintainer decided for this matter: {}. It is only for this matter and no rule of the organization.', '维护人决定了这件事，文字已经清除。它只适用于这件事，不是组织规定。': 'A maintainer decided this matter, and the text is erased. It was only for this matter and is no rule of the organization.',
  '当时的答复是“{}”（第 {} 版），现在已经不再有效。现在请用“{}”（第 {} 版）。': 'You were answered with “{}” (version {}). It no longer holds. Use “{}” (version {}) now.', '当时的答复是“{}”（第 {} 版），现在已经不再有效。需要的话，可以再问一次。': 'You were answered with “{}” (version {}). It no longer holds. You can ask again if you need to.', '已有方法：“{}”（第 {} 版）。后来有了新版本，现在请用“{}”（第 {} 版）。': 'There is a method: “{}” (version {}). It has a newer version since: use “{}” (version {}) now.', '已有方法：“{}”（第 {} 版）。后来的版本已经停用，请用这一版。': 'There is a method: “{}” (version {}). The later version was stopped, so use this one.', '用“{}”也能找到“{}”（第 {} 版）。后来有了新版本，现在请用“{}”（第 {} 版）。': 'The wording “{}” also finds “{}” (version {}). It has a newer version since: use “{}” (version {}) now.', '用“{}”也能找到“{}”（第 {} 版）。后来的版本已经停用，请用这一版。': 'The wording “{}” also finds “{}” (version {}). The later version was stopped, so use this one.', '适用条件已经改正：“{}”（第 {} 版）。后来有了新版本，现在请用“{}”（第 {} 版）。': 'The conditions were corrected: “{}” (version {}). It has a newer version since: use “{}” (version {}) now.', '适用条件已经改正：“{}”（第 {} 版）。后来的版本已经停用，请用这一版。': 'The conditions were corrected: “{}” (version {}). The later version was stopped, so use this one.', '这是当时的答复，现在已经不再有效。': 'This was the answer then. It no longer holds.',
  '当时的答复是“{}”（第 {} 版），现在已经不再有效。后来的“{}”（第 {} 版）现在暂停，等负责人看过。请先不要使用。': 'You were answered with “{}” (version {}). It no longer holds. The later “{}” (version {}) is held until whoever looks after it has looked. Do not use it for now.', '当时的答复是“{}”（第 {} 版），现在暂停，等负责人看过。现在请用“{}”（第 {} 版）。': 'You were answered with “{}” (version {}). It is held until whoever looks after it has looked. Use “{}” (version {}) now.', '当时的答复是“{}”（第 {} 版），现在暂停，等负责人看过。请先不要使用。': 'You were answered with “{}” (version {}). It is held until whoever looks after it has looked. Do not use it for now.', '当时的答复是“{}”（第 {} 版），现在仍然可以使用。后来的版本暂停，等负责人看过。': 'You were answered with “{}” (version {}), and it can still be used. The later version is held until whoever looks after it has looked.', '当时的答复是“{}”（第 {} 版），现在仍然可以使用。后来的版本已经过期。': 'You were answered with “{}” (version {}), and it can still be used. The later version has run out.', '这是当时的答复，现在暂停，等负责人看过。': 'This was the answer then. It is held until whoever looks after it has looked.',
  '答复只发给提出这个问题的人。': 'The answer goes only to the person who asked this.', '答复只发给提出这些问题的人。': 'The answer goes only to the people who asked these.',
  '这份内容同时成为整个组织的做法，会一直有效，直到有人改正或停用它。以后问同一件事的同事会直接查到它。': 'What it says also becomes the way the whole organization works. It stays in force until somebody corrects or stops it, and colleagues with the same matter find it by themselves.',
  '它写着只到 {}，已经过去了，所以什么都没有改。请问本人，新的到什么时候为止，把他说的日期写进 valid_until，再调用一次。没有期限，就写 null。': 'It says that it holds only until {}, which has passed, so nothing was changed. Ask your agent to prepare it again with the day until when it holds now, or with no end.',
  '它写着只到 {}，已经过去了，所以什么都没有改。请退回给提交的人，写上新的日期再交一次。': 'It says that it holds only until {}, which has passed, so nothing was changed. Return it to whoever sent it, to be sent again with a new day.',
  '这份内容从 {} 起才生效，现在还不能用来答复问题。请去掉 answers 先提交，生效以后再用 send_reply 答复。': 'This is in force only from {}, so it cannot answer a question yet. Hand it in alone, and answer once it is in force.',
  '问题问的是语言 {}、市场 {}，这个方法不适用。请换一个适用的方法，或先提出修订，批准以后再答复。': 'The question is about the language {} and the market {}, and this method does not hold for both. Choose a method that does, or suggest a change first and answer once it is approved.',
  '问题问的是语言 {}，这个方法不适用。请换一个适用的方法，或先提出修订，批准以后再答复。': 'The question is about the language {}, and this method does not hold for it. Choose a method that does, or suggest a change first and answer once it is approved.', '问题问的是市场 {}，这个方法不适用。请换一个适用的方法，或先提出修订，批准以后再答复。': 'The question is about the market {}, and this method does not hold for it. Choose a method that does, or suggest a change first and answer once it is approved.',
  请提问的人补充: 'Ask the person for more', 合并处理: 'Deal with them together', 答复: 'Answer', 清除文字: 'Erase the text',
  '已有方法：{}': 'There is a method: {}', '用“{}”也能找到“{}”。': 'The wording "{}" also finds "{}".', '适用条件已经改正：{}': 'The conditions were corrected: {}', '依据互相矛盾，先保留疑点。': 'The evidence contradicts itself. It stays open.', '目前还没有现成的方法。': 'There is no method for this yet.', '修订已提出，还没有批准。': 'A correction has been proposed and is not approved yet.',
  '合并后一起答复。提问的人不会知道有别人问过。只有能处理问题的人看到你写的理由。': 'They get one answer together. Whoever asked does not learn that somebody else asked too. Only those who can deal with questions see your reason.',
  '这个问题的文字会全部清除，不能恢复。提问的人会看到文字已被清除，可以重新写。': 'All text of this question is erased and cannot be restored. Whoever asked sees that it was erased and may write it again.',
  '提问的人和能看到这个问题的维护人、所有者会看到你写的内容。请不要写客户资料，也不要提到别人看不到的方法。': 'Whoever asked, and the maintainers and owners who can see this question, will see what you wrote. Leave out customer data, and do not mention a method that others cannot see.',
  '你写的内容和维护人的答复都会清除，不能恢复。已经有人看过的内容无法收回。': 'What you wrote and the answers of maintainers are erased and cannot be restored. What somebody has already read cannot be taken back.',
  '有人正在处理。': 'Somebody is looking at it.', '已处理，目前没有你能查看的方法。': 'Dealt with. There is no method that you can see at the moment.',
  '维护人想多了解一些，请看最后一条。可以补充，也可以不管。': 'A maintainer would like to know more, see the last entry. You may add something or leave it.', '维护人清除了文字，里面可能有不该提交的内容。仍想问的话，请重新写。': 'A maintainer erased the text. It may have held something that should not be sent. If you still want to ask, write it again.',
  '已交给组织处理。这不代表已有答案，也不会自动变成方法。': 'The organization has it now. That is not an answer yet, and it does not become a method by itself.',
  '你请这位同事决定的事，已经有 {} 件还没有答复。请等答复，或先撤回一件。': 'This colleague has {} open requests from you already. Wait for an answer, or take one back first.', '你请同事决定的事，已经有 {} 件还没有答复。请等答复，或先撤回一件。': 'You have {} open requests to colleagues already. Wait for an answer, or take one back first.', '一天最多发出 {} 件。请明天再来。': 'At most {} can be sent in a day. Try again tomorrow.',
  '每人一天最多发送 {} 份反馈。': 'You can send at most {} texts a day to the A2A.FUN team.',
  '你已经有 {} 个还没有答复的问题。请等答复，或先撤回一个。': 'You already have {} questions without an answer. Wait for one, or take a question back first.', '一天最多留下或补充 {} 次。请明天再来。': 'You can leave or add to questions at most {} times a day. Come back tomorrow.', '答复之前最多补充 {} 次。请等维护人回应。': 'You can add at most {} times before an answer. Wait for a maintainer to reply.',
  '能查看这条内容的成员会看到这是你写的。需要检查它的人，交出自己的结论后才看到。组织导出的资料里也有你的名字。': 'Members who can read this will see that you wrote it. Whoever has to check it sees your name only after giving their own opinion. Your name is also in what the organization exports.',
  '现在组织里还没有第二位维护人。提交以后，要由另一位维护人接受和批准，同事才能用它。可以先邀请一位，或把一位成员设为维护人：{}': 'This organization has no second maintainer yet. Once this is submitted, another maintainer has to accept and approve it before colleagues can use it. You can invite one first, or make a member one: {}',
  '一次最多邀请 {} 位。请分几次邀请。': 'You can invite at most {} people at once. Do it in several rounds.',
  '批准后，这个反例会和新版本一起显示给能读到它的人。': 'After approval, this counterexample is shown with the new version to everybody who may read it.',
  '你参与了必要资料 {}，不能自己批准。请先由其他维护人或组织所有者单独批准它。': 'You took part in the required part {}, so you cannot approve it yourself. Another maintainer or an owner has to approve it by itself first.',
  '必要资料 {} 不由你维护，不能在这里一起批准。请先由它的维护人或组织所有者单独批准它。': 'You do not maintain the required part {}, so it cannot be approved along with this. Its maintainer or an owner has to approve it by itself first.',
  '你在本组织的访问立即结束。已接受的版本保留，并继续显示你的名字。你发出的反馈、问题记录、回访结果、工作流的检查说明和试用方法的结果也会保留。你留下的提问，和你提交的、还没有人接受的提案会撤回，文字会清除。你复查旧工作时写的备注会清除。你已经读到、复制或下载到本地的内容无法远程收回。': 'Your access to this organization ends at once. Versions already accepted are kept and go on showing your name. What you sent is kept too: feedback, issue records, results of follow-ups, notes on workflow checks, and results of trying out a method. Questions you left, and your proposals that nobody has accepted yet, are withdrawn, and their text is erased. Notes you wrote when you looked at old work again are erased. What you have already read, copied or downloaded cannot be taken back.',
  '删掉就找不回来了。里面的内容和改动记录里的内容都会清掉，只留下名字、用途，还有谁在什么时候留过、改过。备份里的最多 {} 天后也会没有。已经读到或下载的收不回来。': 'Nothing brings it back. All that stands in it and in the record of its changes goes. Only its name, what it is for, and who kept or changed it when are left. Backups lose it after at most {} days. What somebody has read or downloaded already cannot be taken back.',
  '内容删除后，备份最多再保留 {} 天': 'After the content is deleted, backups are kept for {} days at most',
  '确认后不会马上删除任何内容。保留期满后，成员不能再查看，由服务运营方删除内容。删除前可以取消注销。需要的资料请先导出。': 'Nothing is deleted right after you confirm. When the period is over, members can no longer read the content, and the service operator deletes it. The closure can be cancelled until the content is deleted. Export what you need first.',
  '新的维护人批准新版本、处理修改建议。': 'The new maintainer approves new versions and decides on suggested changes.',
  '新的维护人也能给自己和别人开通它的受限版本的访问权限，包括你看不到的版本。': 'The new maintainer can also give themselves and others access to its restricted versions, including those you cannot see.',
  '已有的版本和历史不变。': 'Versions and history stay as they are.',
  '原来的维护人会收到提醒。': 'The maintainer until now is told.',
  '其留下的提问和还没有接受的提案（如有）会一起撤回，文字会清除。': 'Questions they left and proposals of theirs that nobody has accepted yet, if any, are withdrawn with them, and their text is erased.',
  '其请同事决定的事（如有）也会一起撤回，文字会清除。': 'What they asked colleagues to decide, if anything, ends when they leave too, and its text is erased.',
  '你对同事请你决定的事的答复，会留给对方。': 'What you answered to colleagues who asked you to decide something stays with them.',
  '你留下的提问，和你提交的、还没有人接受的提案也会撤回，文字会清除。': 'Questions you left, and your proposals that nobody has accepted yet, are withdrawn too, and their text is erased.',
  '这个组织正在注销，你是最后一位所有者。你退出后，没有人能再取消注销，保留期满后内容由服务运营方删除。': 'This organization is being closed, and you are its last owner. Once you leave, nobody can cancel that any more, and the service operator deletes the content when the period is over.',
  '这个组织已注销，保留期已满，内容不能再查看，等服务运营方删除。所有者在删除之前仍可以让智能体取消注销。': 'This organization was closed and its period is over. Its content can no longer be read and waits for the service operator to delete it. Until then an owner can still have their agent cancel the closure.',
  '你和能看到原版本的维护人。另外，已有成员可以看这项内容的全部版本，也会看到这一版': 'You, and maintainers who can see the earlier version. Also, some members already have access to all versions of this and will see this one too',
  '你和维护人。同事查到原来那一条时，也会看到这条改法，标着还没确认': 'You and the maintainers. Colleagues who look up the one in use see this correction too, marked as not confirmed yet',
  '你和维护人。另外，已有成员可以看这项内容的全部版本，也会看到这一版': 'You and the maintainers. Also, some members already have access to all versions of this and will see this one too',
  '你、{}和这项资产的维护人。另外，已有成员可以看这项内容的全部版本，也会看到这一版': 'You, {} and the maintainer of this asset. Also, some members already have access to all versions of this and will see this one too',
}
const HOLE = /\{t?\}/g
/** Most words first, so that a mere form such as "a: b" is tried last. */
const holes = Object.entries(SAYS).filter(([zh]) => zh.includes('{}')).sort(([a], [b]) => b.replaceAll('{}', '').length - a.replaceAll('{}', '').length).map(([zh, en]) => ({ zh, parts: en.split(HOLE), ours: (en.match(HOLE) ?? []).map((m) => m === '{t}'), re: new RegExp(`^${zh.split('{}').join('([^]+)')}$`) }))
/** A text that we do not know is nobody's to translate, and no word of ours. */
const asItIs = (s: string): Said => new Said(['', ''], [s]), whole = (en: string): Said => new Said([en], [])
/** A sentence of ours that names a person. A name may hold any words and marks, so it is put in rather than looked for. */
export function sayingAbout(s: string, name: string): Said {
  const found = holes.find(({ zh }) => zh.split('{}').join(name) === s)
  return found ? new Said(found.parts, found.ours.map(() => name)) : asItIs(s)
}
export const sayAbout = (s: string, name: string): string => plain(sayingAbout(s, name))
/** Several fixed versions, or several words of ours, in a row, with the comma of the language. */
const inARow = (s: string): Said | undefined => {
  const all = s.split('、'), ours = all.every((x) => own(SAYS, x) !== undefined)
  return all.length > 1 && (ours || all.every((x) => /^[\w.:-]+@\d+$/.test(x))) ? e`${all.flatMap((x, i) => (i ? [e`, `, x] : [x]).map((y) => (y === x && ours ? saying(x) : y)))}` : undefined
}
/** Only for texts whose other parts are ours or a version: the parts are found by their marks. */
function around(s: string, among = holes): Said | undefined {
  for (const { re, parts, ours } of among) { const found = re.exec(s); if (found) return new Said(parts, ours.map((x, i) => (x ? inARow(found[i + 1]!) ?? saying(found[i + 1]!) : found[i + 1]!))) }
  return undefined
}
/** Two texts of ours, one after the other, the first one ending with its sentence. */
const inSentences = (s: string): Said | undefined => {
  for (const { index } of s.matchAll(/。(?=.)/g)) { const [a, b] = [s.slice(0, index + 1), s.slice(index + 1)].map((x) => own(SAYS, x)); if (a !== undefined && b !== undefined) return e`${whole(a)} ${whole(b)}` }
  return undefined
}
export const saying = (s: string): Said => { const known = own(SAYS, s); return known !== undefined ? whole(known) : inSentences(s) ?? around(s) ?? asItIs(s) }
export const say = (s: string): string => plain(saying(s))
/** One whole sentence of ours. A single word or a mere form, such as "a: b", could be somebody's own. */
export const sentenceOf = (s: string): Said | undefined => {
  if (!s.endsWith('。')) return undefined
  const known = own(PROBLEMS, s) ?? own(SAYS, s)
  return known !== undefined ? whole(known) : around(s, holes.filter((h) => h.zh.endsWith('。')))
}
/** "provider model revision · client version（how we know）". Names in it may hold anything, so only what must be ours is translated. */
export function sayingEnvironment(s: string): Said {
  const [, names, known] = /^([^]*)（(已核实|客户端自报)）$/.exec(s) ?? []
  if (names === undefined) return saying(s)
  const all = names.split(' · '), sure = all.length === 2 ? 0 : all.length - 1
  return e`${all.flatMap((p, i) => { const x = i >= sure && p.endsWith(' 版本未知') ? e`${p.slice(0, -5)} version unknown` : p; return i ? [e` · `, x] : [x] })} (${saying(known!)})`
}
export const sayEnvironment = (s: string): string => plain(sayingEnvironment(s))

/** Operations that change something or are sensitive, by title. `commit_share` has its own on the page. */
export const TITLES: Record<string, string> = {
  请一位同事决定一件事: 'Ask one colleague to decide', 答复同事请你决定的事: 'Answer what a colleague asks of you',
  '答复同事，或退回、拒绝提案': 'Answer a colleague, or send back or reject a proposal', 收回一次退回: 'Undo sending a proposal back',
  让暂停的方法继续使用: 'Resume a held version',
  把还在等的用起来: 'Put in use what still waits', 留下整张表或长文: 'Keep a table or long text', 彻底删除一份共用的表格或长文: 'Erase a shared table or long text for good', 检查和批准: 'Check and approve', 替所有者填好一件事: 'Fill in something for an owner to press',
  创建组织: 'Create an organization', 接受邀请: 'Accept an invitation', 拒绝邀请: 'Decline an invitation', 邀请成员: 'Invite a member', 撤销邀请: 'Withdraw an invitation', 调整成员权限: 'Change a member\'s permissions', 移除成员: 'Remove a member', 退出组织: 'Leave an organization', 选择内容由谁维护: 'Choose who looks after an item', 调整组织开关: 'Change organization switches',
  申请注销组织: 'Request closure of the organization', 取消注销组织: 'Cancel closure of the organization', 为本次会话选择或换一个组织: "Choose or switch this session's organization", 启用已批准的组织会话: 'Start the approved organization session', 结束本次组织会话: 'End this organization session', 结束留下的组织会话: 'End an organization session that was left open', 停用一个客户端连接: 'Disconnect a client', 停止自动查找: 'Stop looking things up automatically',
  预览要共享的内容: 'Preview what will be shared', 用反例提出修改: 'Propose a change with a counterexample', 取消共享: 'Cancel sharing', 提交已确认的提案: 'Submit a confirmed proposal', 提交提案: 'Submit a proposal', 撤回提案: 'Withdraw a proposal', 处理提案: 'Decide on a proposal', 处理相互矛盾的依据: 'Settle contradicting evidence', 管理许可: 'Manage a license',
  授予访问权限: 'Grant access', 收回访问权限: 'Revoke access', 查看谁有访问权限: 'See who has access', 立即停用一个版本: 'Stop a version at once', 新建能力: 'Create a capability', 发布能力新版本: 'Publish a new version of a capability', 关联两个固定版本: 'Link two fixed versions', 记录评审意见: 'Record a review', 裁定评审分歧: 'Rule on a disagreement between reviews', 批准资料版本: 'Approve an asset version', 登记样本泄露: 'Mark a review sample as leaked',
  更改推荐版本: 'Change the recommended version', 紧急暂停推荐: 'Pause a recommendation at once', 登记当前模型环境: 'Register the model environment', 核实模型环境: 'Verify a model environment', 发布能力的交付形式: 'Publish a delivery form of a capability', 登记一次对照评测: 'Register a comparative evaluation', 为一次评测运行预留额度: 'Reserve budget for an evaluation run',
  上报一次评测结果: 'Report the result of an evaluation run', 核对未知的评测费用: 'Settle an unknown evaluation cost', 记录适配处置: 'Record an adaptation decision', 登记一次失败或纠错: 'Record a failure or a correction', 关闭问题并安排回访: 'Close an issue and plan a follow-up', 拆分问题: 'Split an issue', 登记回访或重看结果: 'Record a follow-up or a look at old work', 登记来源已变化: 'Record that a source has changed', 登记采用: 'Record a use', 登记人工检查: 'Record a human check', 反馈使用结果: 'Give feedback on a use',
  批准业务连接: 'Approve a business connection', '暂停、恢复、换密钥或撤销业务连接': 'Pause, resume, rekey or revoke a business connection', 预检业务文件: 'Check a business file', 确认导入业务文件: 'Import a business file', 登记批次结果: 'Record the outcome of a batch', 设置贡献提醒: 'Set contribution reminders', 登记试验: 'Register a trial', 登记任务机会: 'Register a task opportunity',
  标记样本污染: 'Mark a sample as contaminated', 登记任务结果: 'Record a task result', 登记试验成本: 'Record the cost of a trial', 给维护人或所有者留下问题: 'Leave a question for the maintainers or owners', '向 A2A.FUN 团队反馈': 'Tell the A2A.FUN team', '告诉 A2A.FUN 团队现在好了没有': 'Tell the A2A.FUN team if it works now', '撤回给 A2A.FUN 团队的反馈': 'Withdraw feedback to the A2A.FUN team', 撤回自己的问题: 'Take back my question', 处理成员留下的问题: 'Deal with a question of a member', 导出组织资料: 'Export the organization\'s assets', 查看导出状态: 'See the status of an export', 查看导出记录: 'See past exports', 取消导出: 'Cancel an export',
}

/** What each code means, for a message that has no English of its own. */
export const CODES: Record<Code, string> = {
  UNAUTHENTICATED: 'You are not signed in, or the sign-in is no longer valid.', FORBIDDEN: 'This is not allowed.', UNTRUSTED_SESSION: 'This client cannot keep sessions apart, so it may not do this.', ORG_NOT_SELECTED: 'No organization is selected.', CONFIRMATION_REQUIRED: 'This needs your confirmation first.',
  NOT_FOUND: 'This was not found, or you do not have access to it.', CONFLICT: 'This does not fit the current state.', IDEMPOTENCY_CONFLICT: 'The same request key was used for different content.', BASELINE_CONFLICT: 'The version this builds on has changed.', LAST_OWNER: 'An organization must keep at least one owner.', NEW_SESSION_REQUIRED: 'This needs a new session.',
  INVALID: 'The request is not valid.', UNSUPPORTED_CONTENT: 'This kind of content is not accepted.', SENSITIVE_CONTENT: 'The content holds something that must not be uploaded.', NOT_READY: 'This is not ready yet.', PRECONDITION: 'A condition for this is not met.', QUOTA: 'A limit was reached.', BUDGET: 'The budget does not allow this.', UNAVAILABLE: 'This is not available right now.', INTERNAL: 'Something went wrong in the service.',
}
export const PROBLEMS: Record<string, string> = {
  '这份内容的有效期已经过了，不能用来答复问题。请改正有效期，或去掉 answers。': 'This has run out, so it cannot answer a question. Ask your agent to correct until when it is valid, or to leave the question out.',
  '这份内容现在还不能使用，或者已经过期，所以没有生效，问题也没有答复。请去掉 answers 重新预览，能用以后再用 send_reply 答复。': 'This cannot be used now, or has run out, so nothing is in force and nothing was answered. Ask your agent to prepare it again without the question.',
  '只有维护人或所有者可以答复成员的问题。请去掉 answers。': 'Only maintainers and owners can answer the questions of members. Your agent has to leave the question out.',
  '这份内容不会随这次确认马上在整个组织生效，所以不能同时答复问题。请去掉 answers 先提交，生效以后再用 send_reply 答复。': 'This is not in force for the whole organization with this yes, so it cannot answer a question. Hand it in alone, and answer once it is in force.',
  '这个问题或你的权限在预览以后有变化，所以规定没有生效，问题也没有答复。请重新预览并确认。': 'The question or your permissions changed since the preview, so nothing is in force and nothing was answered. Ask your agent to prepare it again.',
  '只有组织的所有者可以导出组织的资料。': 'Only an owner of the organization can export its content.', '只有组织的所有者可以管理许可。': 'Only an owner of the organization can manage licenses.', '只有组织的维护人和所有者可以打开这一页。': 'Only maintainers and owners of the organization can open this page.',
  '没有改动。': 'You changed nothing.', '对方在你确认后离开并重新加入过，请重新预览并确认。': 'This person left and joined again in between. Look it over again.', '你确认之后，业务数据有变化。请重新预览并确认。': 'The business data has changed in between. Look it over again.', '你确认之后，目标版本的组成或可用状态有变化。请重新查看并确认。': 'What the version consists of, or whether it can be used, has changed in between. Look it over again.', '日期写得不完整。': 'The date is not complete.', '请至少选择一种用途。': 'Choose at least one use.', '请选择对方可以做什么。': 'Choose what they may do.', '请选择退回到哪个版本。': 'Choose the version to go back to.',
  '这个版本已停用，请不要继续使用。': 'This version was stopped. Do not use it any further.',
  // signing in
  '登录服务没有配置。': 'The sign-in service is not configured.', '登录服务暂时不可用，请稍后再试。': 'The sign-in service is not available right now. Try again later.', '登录已过期或已使用，请重新开始。': 'This sign-in has expired or was already used. Start again.', '登录没有完成，请重新开始。': 'The sign-in was not completed. Start again.',
  '登录请求无效，请重新开始。': 'The sign-in request is not valid. Start again.', '请选择一个演示账号。': 'Choose a demo account.', '登录已过期，请重新打开链接。': 'Your sign-in has expired. Open the link again.',
  // the pages themselves
  '请求来源不正确，请在原页面操作。': 'The request came from the wrong place. Use the original page.', '页面已失效，请重新打开后再试。': 'This page is no longer valid. Open it again and try once more.', '请选择同意或拒绝。': 'Choose to agree or refuse.', '没有找到可访问的内容。': 'Nothing was found that you can access.', '没有这个页面。': 'There is no such page.',
  '这次授权已过期或不属于当前浏览器，请回到你的智能体重新发起。': 'This authorization has expired or does not belong to this browser. Go back to your agent and start again.', '请选择这个连接使用哪个组织。': 'Choose which organization this connection uses.', '这次授权已经处理过，请回到你的智能体。': 'This authorization was already answered. Go back to your agent.', '智能体的登记不存在，请重新发起连接。': 'The agent is not registered. Start the connection again.', '没有找到可访问的组织。': 'No organization was found that you can access.',
  '组织内的权限已变化，请回到智能体重新预览。': 'Permissions in the organization have changed. Go back to your agent and preview again.', '一次处理的太多，请分几次。': 'This is too many at once. Do them in several turns.',
  '内容已变化，请重新打开后再核对。': 'The content has changed. Open the page again and check it once more.', '这个连接已断开。': 'This connection was ended.', '你在该组织的访问已变化。': 'Your access to this organization has changed.',
  // choosing, joining or creating an organization, and one's own connections
  '你后来关闭了自动查找，所以没有照原来的同意继续。请重新选择。': 'You switched automatic lookup off since, so your earlier agreement was not used. Choose again.',
  '请填写组织名称：1 到 120 个字，不能只有空格，也不能含有不可见的字符。': 'Enter a name for the organization: 1 to 120 characters, not only spaces, and no invisible characters.', '你填写了新组织的名称，但没有选中“创建新组织”。请选中它，或者清空名称。': 'You typed a name for a new organization but did not select “Create a new organization”. Select that, or clear the name.',
  '你已经创建过同名组织，无需重复创建。': 'You already created an organization with this name. There is no need to create it again.', '目前只有获准的人可以创建组织。请联系服务的运营者，或请已有组织邀请你加入。': 'For now only approved people can create organizations. Contact whoever runs this service, or ask an existing organization to invite you.',
  '这份邀请已被撤销。': 'This invitation was withdrawn.', '这份邀请已经处理过。': 'This invitation was already answered.', '这份邀请已过期，请联系邀请人重新发送。': 'This invitation has expired. Ask the person who invited you to send a new one.', '你已经是该组织的成员。': 'You are already a member of this organization.',
  '组织正在核对成员和授权，请稍后再接受邀请。': 'The organization is checking its members and authorizations. Accept the invitation later.', '组织已暂停写入，请稍后再接受邀请。': 'The organization has paused writing. Accept the invitation later.', '请选择要做什么。': 'Choose what to do.',
  // exports and connection keys
  '这个导出已过期，请重新导出。': 'This export has expired. Export again.', '导出还没有准备好。': 'The export is not ready yet.', '这个导出已失效，请重新导出。': 'This export is no longer valid. Export again.', '组织已暂停导出。': 'The organization has paused exports.', '权限已变化，这个导出已失效，请重新导出。': 'Permissions have changed and this export is no longer valid. Export again.',
  '下载凭据已使用或已过期，请重新获取。': 'This download was already used or has expired. Open the download page again.', '导出文件暂时无法读取，请稍后重试。': 'The export file cannot be read right now. Try again later.', '密钥只显示一次。如已丢失，请更换密钥。': 'The key is shown only once. If it is lost, replace it with a new key.', '业务连接未启用。': 'Business connections are not enabled.',
  // deciding, checking, approving and inviting on the pages under /do
  '一个版本不能关联自己。': 'A version cannot be linked to itself.',
  '你参与了这个版本，不能自己批准。请联系组织所有者或其他维护人。': 'You took part in this version, so you cannot approve it yourself. Ask an owner or another maintainer.',
  '你在当前组织没有执行此操作的权限。': 'You do not have permission to do this in this organization.',
  '你已不是当前组织的所有者。': 'You are no longer an owner of this organization.',
  '你已没有原版本的审核权限，请由它的维护人处理。': 'You may no longer review the version this builds on. Its maintainer has to decide.',
  '你没有被指定评审这个版本。': 'You were not asked to check this version.',
  '你确认之后，复验意见有变化。请重新查看并确认。': 'The checks have changed since you confirmed. Look at it again and confirm.',
  '你确认之后，评审对象已有变化。请重新查看并确认。': 'What you checked has changed since you confirmed. Look at it again and confirm.',
  '内容与已批准的依据矛盾，需要由维护人决定。请退回，并请提交人改由维护人审核。': 'It contradicts something already approved, so a maintainer has to decide. Send it back and ask for a maintainer to review it.',
  '内容带有其他组织的标记或引用，不能提交到当前组织。': 'The content carries a mark or reference of another organization and cannot be submitted here.',
  '内容过长，请只保留需要共享的部分。': 'The content is too long. Keep only what needs to be shared.',
  '内容还不完整，不能接受。请退回并说明需要补充什么。': 'It is incomplete and cannot be accepted. Send it back and say what to add.',
  '内容里有不应上传的信息，请删除后重试。': 'The text holds something that must not be uploaded. Remove it and try again.',
  '内容里有密钥、本机文件路径或聊天原文，请删除后重试。': 'The text holds a key, a private path or a copied conversation. Remove it and try again.',
  '请核对对方的邮箱：写得不完整，或者里面有不支持的字符。': 'Check their email address: it is incomplete, or it has characters that are not supported.',
  '你还没有加入任何组织，所以还不能邀请别人。请先在你的智能体里连接 A2A.FUN，并在授权页面创建组织。': 'You do not belong to any organization yet, so you cannot invite others. First connect A2A.FUN in your agent and create an organization on the authorization page.',
  '只有组织的所有者可以邀请成员和调整权限。': 'Only an owner of the organization can invite people and change permissions.',
  '只有这项资产的维护人或指定检查人可以处理。': 'Only the maintainer of this asset or the chosen reviewer can decide on it.',
  '只能批准候选版本。': 'Only a version that waits for approval can be approved.',
  '复验日期必须晚于现在。': 'The date for the next review must be in the future.',
  '对方已经加入。如需移出，请使用移除成员。': 'This person has joined already. To take them out, remove them as a member.',
  '对方已经是当前组织的成员。': 'This person is already a member of this organization.',
  '引用必须写明固定版本，例如 asset:skill@2。': 'A reference must name one fixed version, such as asset:skill@2.',
  '指定的读者都已离开组织或无权查看原版本。请退回，由提交人重新选择读者。': 'None of the chosen readers can read it any more. Send it back so that new readers can be chosen.',
  '接受时不需要退回原因。': 'Accepting needs no reason for sending back.',
  '提交人已无权扩大原版本的可见范围，请由这项资产的维护人处理。': 'The person who sent this may no longer open it to more people. The maintainer of this asset has to decide.',
  '提交后基线已更新，请退回并基于新版本重新提交。': 'A newer version was approved in the meantime. Send this back so that it can be based on the new one.',
  '提案已有变化，请重新查看。': 'The proposal has changed. Look at it again.',
  '提案已经处理过，请重新查看。': 'The proposal was already decided. Look at it again.',
  '旧版本不能替代新版本。': 'An older version cannot replace a newer one.',
  '更正后的类型与原类型相同。': 'The corrected type is the same as before.',
  '更正类型时请退回，不要拒绝。': 'To correct the type, send it back instead of rejecting it.',
  '替代关系只连接同类版本，不能设为必要或可选依赖。': 'Only versions of the same kind can replace each other, and this cannot be a dependency.',
  '有一项没有填写，或格式不对。请检查后再试。': 'Something is missing or has the wrong form. Check it and try again.',
  '有必过用例未运行，不能记为通过。': 'A case that must pass was not tried, so this cannot be recorded as passed.',
  '没有实际运行的用例，只能记为未运行。': 'No case was really tried, so there is no verdict to record.',
  '没有找到这个环境，请先登记。': 'This environment was not found. Register it first.',
  '没有找到这份许可。请先用 list_licenses 查看可用的许可。': 'This license was not found.',
  '用例编号重复。': 'Two examples have the same name.',
  '目前只接收静态说明，不接收脚本或二进制内容。': 'Only written instructions are accepted, no scripts or binary content.',
  '组织的存储额度已用完，暂时不能新增内容。读取不受影响。': 'The organization has used up its storage, so nothing can be added for now. Reading still works.',
  '翻页位置已失效，请重新搜索。': 'This place in the list is no longer valid. Search again.',
  '能力版本通过 set_default 确认。这里只批准单份资料，例如 skill@2。': 'Only single assets, such as skill@2, are approved here.',
  '许可已不允许导出，请退回重新确认。': 'The license no longer allows export. Send it back to be confirmed again.',
  '评分规则必须写明固定版本，例如 judgment@1。': 'Choose the standard you judged by.',
  '评分规则必须是一条判断标准，要写明标准、正例和反例。': 'What you judge by must be a judgment, with criteria and examples that pass and fail.',
  '请使用固定版本，例如 skill@2。': 'Use one fixed version, such as skill@2.',
  '只有检查通过，才能同时批准。没有通过的话，请选“只登记我的检查”。': 'Both can only be done together when the check passes. If it does not, choose “Only record my check”.',
  '请写明你用哪个真实例子试的。': 'Say which real example you tried it on.',
  '请写明实际内容，不要使用占位文字。': 'Write what you really mean, not a placeholder.',
  '请用文字写明理由，不能只写分数。': 'Give your reasons in words. A score alone is not enough.',
  '请选择一位成员。': 'Choose a member.', '请选择内容保留多久。': 'Choose how long the content shall be kept.', '组织里还有其他成员，不能在这里注销。请重新打开这一页。': 'Others belong to this organization, so it cannot be closed here. Open this page again.',
  '请选择由谁维护。': 'Choose who looks after it.', '只有组织的所有者可以移除成员和选择内容由谁维护。': 'Only an owner of the organization can remove members and say who looks after what.', '你还没有加入任何组织。': 'You do not belong to any organization yet.',
  '对方还没有维护人权限，请先调整权限。': 'This person is not a maintainer yet. Change that first.',
  '请选择一种权限。': 'Choose what they may do.',
  '请选择你的结论。': 'Choose your verdict.',
  '还不能恢复。': 'It cannot be brought back yet.',
  '还不能批准。': 'It cannot be approved yet.',
  '这一步刚才已经完成。请重新打开这一页查看。': 'This step was already done a moment ago. Open the page again to see it.',
  '这个样本的答案已经泄露，请换一个新样本。': 'The answers of this example have become known. Use a new example.',
  '这个版本目前不能使用，请重新搜索并选择。': 'This version cannot be used now. Search again and choose another.',
  '这份许可目前无效，请换一份。': 'This license is not valid now. Choose another one.',
  '这是组织的最后一位所有者。请先把所有者权限移交给其他成员，或走组织注销流程。': 'This is the last owner of the organization. First make another member an owner.',
  '这条依赖会形成循环，未写入。': 'This would make versions depend on each other in a circle. It was not saved.',
  '这条判断标准的许可不包含内部复核，不能用来评审。': 'The license of this standard does not allow internal reviews.',
  '这条判断标准目前不能使用，请换用已批准并在有效期内的标准。': 'This standard cannot be used now. Choose one that is approved and still valid.',
  '这条判断标准目前不能用来评审：它自己或它依赖的资料评审有分歧、评审已失效，或有未解决的问题。请换用另一条标准，或先重新独立评审它。': 'This standard cannot be used for checks now, because its own check is disputed, no longer counts or has an open problem. Choose another one, or have it checked again first.',
  '这条替代关系会形成循环，未写入。': 'These versions would replace each other in a circle. It was not saved.',
  '这种关系不能指向这一类内容，请换一种关系或目标。': 'This kind of link cannot point to this kind of content.',
  '这项内容由指定的维护人负责。请联系维护人或组织所有者。': 'A chosen maintainer looks after this. Ask them or an owner.',
  '退回或拒绝修改建议时，请用 reason_code 选明原因。': 'Choose the main reason for sending back or rejecting.',
  '邀请对象请只填一项：user_id 或 email。': 'Name the person in one way only.',
  '内容刚刚有变化，还没有执行。请重新核对。': 'The content has just changed. Nothing was done. Please check it again.',
  // questions that members leave, and how a report went
  '请选择一个方法。': 'Choose a method.', '请选择留哪一份。': 'Choose the one that stays.', '请写出具体内容。': 'Write something definite.', '请选择你看到了什么。': 'Choose what you saw.', '请写出想问的内容。': 'Write what you want to ask.', '请写明任务类型，例如 subtitle_check。': 'Give the kind of work, such as subtitle_check.',
  '补充时不能改任务类型、谁能看到或相关版本。需要改的话，请撤回后重新留下。': 'What you add cannot change the kind of work, who can see it or the version it is about. For that, take the question back and leave it again.',
  '另一位维护人刚刚接手了这个问题。你可以处理下一个，或等他放回。': 'Another maintainer has just taken this question. Take the next one, or wait until it is released.', '这个问题刚刚有变化，请重新查看后再处理。': 'This question has just changed. Look at it again before you deal with it.', '这个问题已经答复。': 'This question has been answered.', '这两个问题已经在一起处理。': 'These two questions are already dealt with together.',
  '请写明答复的结果 outcome。': 'Choose what the answer is.', '这一步的内容不对，请按 needs 和 may_have 填写。': 'Something is missing, or does not belong here.', '只能合并同一类工作、同样的人能看到、相关版本也相同的问题。': 'Only questions about the same kind of work, for the same people and about the same version can be dealt with together.',
  '只能用整个组织都能看到、现在可以使用的已批准版本来答复。': 'An answer can only name an approved version that the whole organization can see and may use now.', '用这个说法还找不到这个方法。请先提出修订，把它加进 details.search_words 或任务类型，批准以后再这样答复。': 'This wording does not find that method yet. First suggest a change that adds it to the search words or to the kinds of work of the method. Answer like this once it is approved.',
  '请先在安全页面核对并确认。': 'Look it over and confirm it on the trusted page first.', '只有回访人、维护人或所有者可以登记。': 'Only the person who follows up, the maintainer or an owner can record this.', '这个问题没有关闭，不需要回访。': 'This report is not closed, so there is nothing to follow up.', '这个问题没有安排回访。': 'No follow-up was planned for this report.', '已经登记过回访结果。': 'How it went is recorded already.',
  '观察期还没有结束。': 'The time for watching it is not over yet.', '回访用 issue_id，结果是 held、not_observed 或 recurred；重看旧工作用 use_id，结果是 no_impact、corrected 或 cannot_tell。两种只能选一种。': 'Say how it went with one of the answers on this page.', '请写明看了什么、结果怎样。': 'Write what you looked at and how it went.', '说明里含有不应上传的内容。': 'The text holds something that should not be sent.',
  // requests of any kind
  '内容超过大小限制。': 'The content is larger than allowed.', '请求格式不正确。': 'The request is not in the right format.', '服务暂时出错。': 'Something went wrong in the service.', '内容嵌套过深。': 'The content is nested too deeply.', '请求过于频繁，请稍后再试。': 'Too many requests. Try again later.', '请求的主机名不正确。': 'The request used the wrong host name.', '不接受来自其他网站的请求。': 'Requests from other websites are not accepted.',
  '不接受压缩的请求体。': 'Compressed request bodies are not accepted.', '不接受压缩的请求体，请直接发送 JSON。': 'Compressed request bodies are not accepted. Send plain JSON.', '一次发送的消息过多，请分开发送。每次最多十条，其中 tools/list 最多一条。': 'Too many messages at once. Send them separately: at most ten together, and only one tools/list among them.', '请求体只接受 UTF-8。': 'Request bodies must be UTF-8.', '请求体里的值过多，请分成几次发送。': 'The request body holds too many values. Send it in several parts.',
  '并发冲突，请重试。': 'Two changes happened at the same time. Try again.', '服务已暂停写入，请稍后再试。': 'The service has paused writing. Try again later.', '处理时间过长，已停止。请缩小范围后再试。': 'This took too long and was stopped. Ask for less at a time and try again.',
  '服务现在很忙，这次没有执行。请稍后重试。': 'The service is very busy right now. This was not done. Try again in a moment.',
  '服务运营方已暂停整个服务的写入，这次没有执行。登录、查找和阅读照常，撤销授权、停用内容和移除成员也照常。恢复以后请重新操作。': 'The operator has paused writing for the whole service. This was not done. Signing in, searching and reading still work, and so do revoking access, suspending content and removing members. Do it again once writing is resumed.', '记录已存在。': 'The record already exists.', '引用的内容不存在或不可访问。': 'Something this refers to does not exist or cannot be accessed.', '输入值不符合要求。': 'A value is not acceptable.',
  '没有这个操作。': 'There is no such operation.', '没有这个接口。': 'There is no such API address.', '令牌不能放在网址里，请使用 Authorization 头。': 'A token must not be part of the address. Use the Authorization header.', '请先授权连接。': 'Authorize the connection first.', '授权无效或已过期，请重新授权。': 'The authorization is not valid or has expired. Authorize again.',
  '此连接已撤销，请重新授权。': 'This connection was revoked. Authorize again.', '授权范围不足，请重新授权。': 'The authorization does not cover this. Authorize again.', '这个连接固定使用一个组织，不接受会话句柄。': 'This connection always uses one organization and does not accept a session handle.', '当前授权对应的组织已改变。请新开会话再继续，没有执行任何操作。': 'The current authorization now belongs to another organization. Open a new session to continue. Nothing was done.',
}
/** An error message for a page, also as agents are told it. One that has no translation follows the meaning of its code, in its own words. */
export const problemOf = (code: Code, message: string): Said => {
  const known = own(PROBLEMS, message) ?? own(MESSAGES, message)
  return known !== undefined ? whole(known) : say(message) === message ? e`${whole(CODES[code])} ${message}` : saying(message)
}
export const problem = (code: Code, message: string): string => plain(problemOf(code, message))
