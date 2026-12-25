export function isPlaceholder(v: unknown): boolean
export function substantive(v: unknown): boolean
export function scan(value: unknown, opts?: { executable?: boolean }, path?: string, key?: string): { rule: string; path: string }[]
/** True for text that opens with a SKILL.md header asking for tools in advance. */
export function grantsTools(text: string): boolean
/** Invisible and direction characters written out as \u escapes; line breaks and ordinary emoji stay. */
export function spellOut(text: string): string
