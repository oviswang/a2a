export function isPlaceholder(v: unknown): boolean
export function substantive(v: unknown): boolean
/** `executable: false` leaves out scripts. `stored: true` is for what was approved earlier: it asks for secrets and scripts, not for what only new text has to keep to. */
export function scan(value: unknown, opts?: { executable?: boolean; stored?: boolean }, path?: string, key?: string): { rule: string; path: string }[]
/** True for text that opens with a SKILL.md header asking for tools in advance. */
export function grantsTools(text: string): boolean
/** True for a command that loads a package and runs it without asking. */
export function runsUnasked(text: string): boolean
/** Pattern (flag u) of one joiner that a word needs. */
export const JOINER: string
/** `mark` in place of each invisible or direction character; line breaks, emoji and the joiners of a script stay. */
export function markHidden(text: string, mark: (c: string) => string): string
/** Invisible and direction characters written out as \u escapes; line breaks, ordinary emoji and the joiners of a script stay. */
export function spellOut(text: string): string
/** The same content without U+200B and U+FEFF, at any depth. */
export function tidy<T>(v: T): T
/** Text in which nothing is left that a client would run or load by itself. */
export function breakUp(text: string): string
export function loadedNames(text: string): string[]
