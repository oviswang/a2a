/**
 * node scripts/answer-descriptions.ts > tests/releases/<commit>.json
 * What this code tells clients about its answers, one operation a line and without the texts. Kept for every release that was live: a conversation
 * that is open during an update goes on checking the answers of the new release against it. See tests/integration/open-conversation.test.ts.
 */
import { allOps } from '#domain/registry.ts'
import { toolFor } from '#service/tools.ts'

const bare = (v: unknown): unknown => Array.isArray(v) ? v.map(bare) : !v || typeof v !== 'object' ? v
  // "description" is also the name of a field: then it holds a schema, not a text.
  : Object.fromEntries(Object.entries(v).filter(([k, x]) => k !== 'description' || typeof x !== 'string').map(([k, x]) => [k, bare(x)]))
const lines = allOps.filter((o) => !o.httpOnly).map((o) => `${JSON.stringify(o.name)}:${JSON.stringify(bare(toolFor(o).outputSchema!.properties!['data']))}`)
console.log(`{\n${lines.join(',\n')}\n}`)
