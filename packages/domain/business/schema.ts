/** JSON Schema fragments shared by this module's operations. */
type S = Record<string, unknown>
export const str = (max: number, extra: S = {}): S => ({ type: 'string', minLength: 1, maxLength: max, ...extra })
export const int = (min: number, max: number, extra: S = {}): S => ({ type: 'integer', minimum: min, maximum: max, ...extra })
export const orNull = (s: S): S => ({ ...s, type: [s['type'], 'null'] })
export const obj = (properties: S, required: string[] = []): S => ({ type: 'object', properties, required, additionalProperties: false })
export const when = { type: 'string', format: 'date-time', maxLength: 40 }
/** Machine identifiers, with an optional @revision. No slashes or spaces, so a path, URL or address never fits. */
export const code = str(120, { pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]*(@[0-9]+)?$' })
/** Names people chose, any script. */
export const LABEL = '^[\\p{L}\\p{N}][\\p{L}\\p{N} ._:-]*$'
export const label = str(120, { pattern: LABEL })
export const methodRef = str(100, { pattern: '^(asset|capability):[a-z0-9][a-z0-9._-]*@[1-9][0-9]{0,8}$', description: "Fixed version, for example 'asset:skill@1' or 'capability:subtitle-boundary@1'." })
export const REVISION = int(1, 1_000_000_000)
