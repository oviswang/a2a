import { isPlaceholder, scan } from '#contracts/content-checks.mjs'
import { fail } from '#core/errors.ts'

/** Same content rules as the Companion, applied again before storing. Findings name rules, never the text. */
export function checkText(value: unknown, field: string, substantive = true): void {
  const found = scan(value, { executable: false }, `/${field}`)
  if (found.length) fail('SENSITIVE_CONTENT', '内容里有不应上传的信息，请删除后重试。', { findings: found })
  if (substantive && isPlaceholder(value)) fail('INVALID', '请写明实际内容，不要使用占位文字。', { field })
}
