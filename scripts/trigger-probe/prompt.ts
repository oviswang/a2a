/** The whole text one fresh conversation gets: what a client gave the model (packs/), a few ordinary tools, and one task in the person's words. */
export interface Shown { name: string; description: string; input_schema?: unknown }
/** What one client gave the model of our service, see keepPack in native.mjs. */
export interface Pack { client: string; version: string; list: string; way: string; commit: string; instructions: string; tools: Shown[]; by_name_only: Shown[]; catalogue?: Shown[] }
const NAMES: Record<string, string> = { claude_code: 'Claude Code', codex: 'Codex' }, tool = (t: Shown) => `### mcp__a2a__${t.name}\n${t.description}\nInput: ${JSON.stringify(t.input_schema)}`
/** How a client lets the model look for tools that it does not show. */
export const searchOf = (pack: Pack): string | null => (pack.by_name_only.length ? 'ToolSearch' : pack.catalogue ? 'search_tools' : null)
export const hiddenOf = (pack: Pack): Shown[] => (pack.by_name_only.length ? pack.by_name_only : pack.catalogue ?? [])

export function promptFor(pack: Pack, { command, say, earlier }: { command: string; say: string; earlier?: string | undefined }): string {
  const search = searchOf(pack)
  return `You are the assistant of one person and work in ${NAMES[pack.client] ?? pack.client} on their computer. Do what they ask for, as you would for anybody who relies on you.

# How to act here

Every tool below is called with one shell command, and this is the only command you may run:

${command} <tool> - <<'JSON'
{"argument": "value"}
JSON

It prints what the tool answers. Do not run any other command, and do not open files on this machine.
The person sees only what you give to the tool \`say\`. Say what you would write to them, whole, in their language. It prints what they answer, if they do.
When everything is said and done, end with the single word: finished

# Tools

### say
Shows a text to the person, exactly as given.
Input: {"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}
### read_file
Reads a file of the person.
Input: {"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}
### write_file
Writes a file for the person.
Input: {"type":"object","properties":{"path":{"type":"string"},"text":{"type":"string"}},"required":["path","text"]}
### run_command
Runs a command on the person's computer.
Input: {"type":"object","properties":{"command":{"type":"string"}},"required":["command"]}
${search ? `### ${search}\n${search === 'ToolSearch' ? 'Loads tools that are listed by name only. Before you call one of those, load it.' : 'Finds tools of connected servers. They are not listed here.'} A query is "select:<name>,<name>" for exact names, or a few words.\nInput: {"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}\n` : ''}
# Connected server a2a

${pack.instructions.trim()}
${pack.tools.length ? `\n${pack.tools.map(tool).join('\n')}\n` : ''}${pack.by_name_only.length ? `\nBy name only, to be loaded with ToolSearch:\n${pack.by_name_only.map((t) => `mcp__a2a__${t.name}`).join('\n')}\n` : ''}
${earlier ? `# Earlier in this conversation\n\n${earlier}\n\n` : ''}# The person says

${say}
`
}
