/**
 * The agents of our public directory. A helper program that several agents connect through may say at the sign-in which of them it serves (agent=<id>). That is what it says of
 * itself, like its name: it is shown to the person so that they can tell their connections apart, and nothing else may depend on it.
 */
import { readFileSync } from 'node:fs'
import { e, plain, type Tag, z } from './texts.ts'

/** Stored when a client gives no name. A client may also choose it, so the consent page explains it instead of translating it. */
export const UNNAMED = '未命名客户端'
const NAMES = new Map((JSON.parse(readFileSync(new URL('../../site/agents.json', import.meta.url), 'utf8')) as { agents: { id: string; name: string }[] }).agents.map((a) => [a.id, a.name.replace(/\s*[(（].*$/, '')]))
/** What was sent along, if it is one word of the directory. Anything else is as if nothing had been said: a sign-in never fails over a label. */
export const knownAgent = (said: string[]): string | undefined => (said.length === 1 && NAMES.has(said[0]!) ? said[0] : undefined)
/** Null also for an agent that has left the directory since. */
export const agentName = (id: string | null | undefined): string | null => NAMES.get(id ?? '') ?? null
/** With the name that the program itself registered, because the person may have seen that one. */
export const through = (id: string | null | undefined, called: string | null, lang: Tag): string | null => {
  const name = agentName(id), own = called && called !== UNNAMED ? called : ''
  return name && plain(lang === 'zh' ? (own ? z`${name}，通过辅助程序（${own}）` : z`${name}，通过辅助程序`) : own ? e`${name}, through a helper program (${own})` : e`${name}, through a helper program`, lang)
}
/** The helper that our join page names, under both names it uses: one for the first sign-in and one for the entry in the agent. */
export const isHelper = (called: string | null | undefined): boolean => /^MCP CLI (Client|Proxy)$/.test(called ?? '')
