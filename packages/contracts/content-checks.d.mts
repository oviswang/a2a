export function isPlaceholder(v: unknown): boolean
export function substantive(v: unknown): boolean
export function scan(value: unknown, opts?: { executable?: boolean }, path?: string, key?: string): { rule: string; path: string }[]
/** Invisible and direction characters written out as \u escapes; line breaks and ordinary emoji stay. */
export function spellOut(text: string): string
