/** Which field of a form a refusal is about, so that the page can say so at the field and start there. */
import type { AppError } from '#core/errors.ts'

/** What a form calls a field, where the operation has another name for it. */
const CALLED: Record<string, string> = {
  user_id: 'member', permissions: 'level', sample_digest: 'sample', rubric_ref: 'rubric', valid_until: 'until', revalidate_at: 'until', to_revision: 'to', delivery: 'form', task_scope: 'task', env_id: 'env', with_question_id: 'with', cases: 'sample',
  // A license hands in its name and its uses as one list.
  'purpose.0': 'label',
}
/** Refusals of one field that name none. */
export const ABOUT: Record<string, string> = {
  '请用文字写明理由，不能只写分数。': 'reasons', '退回或拒绝修改建议时，请用 reason_code 选明原因。': 'reason_code', '这条判断标准目前不能使用，请换用已批准并在有效期内的标准。': 'rubric', '这条判断标准的许可不包含内部复核，不能用来评审。': 'rubric', '结束时间必须晚于开始时间。': 'until', '复验日期必须晚于现在。': 'until', '结束时间必须在将来。': 'until',
  '只能回退到曾经验证过的旧版本。': 'to', '请写明目标版本。': 'to', '这个交付方式不属于目标版本。': 'form', '对方已经是当前组织的成员。': 'email', '只能用整个组织都能看到、现在可以使用的已批准版本来答复。': 'ref', '用这个说法还找不到这个方法。请先提出修订，把它加进 details.search_words 或任务类型，批准以后再这样答复。': 'name', '请写出想问的内容。': 'text',
}
/** The first one, if it is about any. An operation names it in one of several ways: alone, among findings or problems, or as "/reasons minLength". */
export function fieldOf(error: AppError): string | undefined {
  const d = error.details ?? {}, first = ['findings', 'problems'].map((k) => (Array.isArray(d[k]) ? (d[k] as unknown[])[0] : undefined)).find((x) => x !== undefined)
  const named = d['field'] ?? (typeof first === 'string' ? first : (first as { field?: unknown } | undefined)?.field ?? (first as { path?: unknown } | undefined)?.path)
  if (typeof named !== 'string') return ABOUT[error.message]
  const [, at = '', missing] = /^(\S*)(?: required:(\w+))?/.exec(named)!, path = [...at.split(/[/.]/), missing ?? ''].filter(Boolean)
  return CALLED[path.slice(0, 2).join('.')] ?? (path[0] === 'purpose' && Number(path[1]) > 0 ? 'other' : CALLED[path[0] ?? ''] ?? path[0])
}
