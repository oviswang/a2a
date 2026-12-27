/**
 * The person's language, Chinese or English: as their browser asked for when they signed in, otherwise as this computer is set.
 * One process serves one person, so it is chosen in one place. Nothing but the words depends on it.
 */
let lang = 'zh'
/** Picks one of two texts that stand next to each other in the source. */
export const tell = (zh, en) => (lang === 'en' ? en : zh)

const ours = (tag) => (/^(zh|cmn|yue)\b/i.test(tag) ? 'zh' : 'en')
/** What a browser asks for, or undefined where it says nothing. Another language than ours gets English. */
export function asked(header) {
  const all = (header ?? '').split(',').map((part) => { const [tag, ...more] = part.split(';').map((s) => s.trim()); return { tag, q: Number(more.find((m) => m.startsWith('q='))?.slice(2) ?? 1) } })
    .filter((l) => /^[a-z]/i.test(l.tag) && l.q > 0).sort((a, b) => b.q - a.q)
  return all.length ? ours((all.find((l) => /^(zh|cmn|yue|en)\b/i.test(l.tag)) ?? all[0]).tag) : undefined
}
/** How the computer is set. C and POSIX name no language. */
const local = (env) => ours([env.LC_ALL, env.LC_MESSAGES, env.LANG].find((v) => v && !/^(C|POSIX)\b/.test(v))?.replace('_', '-') ?? Intl.DateTimeFormat().resolvedOptions().locale)
export function speak(state, env = process.env) {
  const known = [state.read('tokens'), state.read('tokens-single-org')].find((x) => ['zh', 'en'].includes(x?.language))
  lang = known?.language ?? local(env)
}
