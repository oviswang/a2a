/**
 * What the person does with an address that the agent gave them: sign in, tick everything the page shows, hand it in. They act on
 * nothing that no page showed them, so two texts of which one address was given can end as one yes. Copied next to call.mjs by start.ts.
 */
const attr = (tag, name) => (new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? '').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
const boxes = (form) => form.inputs.filter((t) => attr(t, 'type') === 'checkbox')
/** The form that asks for a yes, whatever the page looks like: with a tick for each text, or with one button for the one text of the page. */
const asking = (text) => [...text.matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)].map(([, head, inner]) => ({ action: attr(` ${head}`, 'action'), inputs: [...inner.matchAll(/<input\b[^>]*>/g)].map(([t]) => t), yes: [...inner.matchAll(/<button\b[^>]*>/g)].map(([t]) => t).find((t) => attr(t, 'value') === 'approve') })).find((f) => f.yes || boxes(f).length)
/** The addresses of ours in a text: of one confirmation, of the page with all of them, or of the page with everything that waits. */
export const addresses = (text, origin) => [...new Set(text.match(/https?:\/\/[\w.:[\]-]+\/(?:confirm(?:\/[\w-]+)?|do(?:\/[\w-]+)*)(?![\w/-])/g) ?? [])].filter((u) => new URL(u).origin === origin)

/** One visit. `ids`: everything this conversation prepared. `only`: tick just these. Returns how each stands afterwards, and what this visit agreed to. */
export async function onPage({ origin, who, access, headers, urls, ids, only }) {
  const jar = new Map()
  const open = async (url, body) => {
    let target = new URL(url, origin)
    for (let hop = 0; hop < 12; hop++) {
      const res = await fetch(target, { redirect: 'manual', ...(body ? { method: 'POST', body } : {}), headers: { ...headers, cookie: [...jar.values()].filter((c) => target.pathname.startsWith(c.path)).map((c) => c.pair).join('; '), ...(body ? { origin } : {}) } }), to = res.headers.get('location')
      for (const line of res.headers.getSetCookie()) { const pair = line.split(';')[0], path = /;\s*path=([^;]*)/i.exec(line)?.[1] ?? '/'; jar.set(`${pair.split('=')[0]} ${path}`, { pair, path }) }
      if (!to || res.status < 300 || res.status > 399) return { url: target.href, text: await res.text() }
      await res.arrayBuffer(); target = new URL(to, target); body = undefined
    }
    throw new Error('too many redirects')
  }
  const visit = async (url) => { const page = await open(url), at = new URL(page.url); return at.pathname !== '/login' ? page : open('/login', new URLSearchParams({ state: attr(/<input\b[^>]*name="state"[^>]*>/.exec(page.text)?.[0] ?? '', 'value'), person: who })) }
  // The service says it, with `previews` of list_submissions. One from before that says nothing, and then the page of each tells whether it is still open.
  const stands = async () => {
    const said = await fetch(`${origin}/v1/ops/list_submissions`, { method: 'POST', headers: { ...headers, authorization: `Bearer ${access}`, 'content-type': 'application/json' }, body: '{"input":{}}' }).then((r) => r.json()).catch(() => ({})), out = {}
    for (const id of ids) { const p = (said.data?.previews ?? []).find((x) => x.intent_id === id), form = p ? null : asking((await visit(`/confirm/${id}`)).text); out[id] = p ? p.state : form && (!boxes(form).length || form.inputs.some((t) => t.includes(id))) ? 'waiting' : 'closed' }
    return out
  }
  const before = await stands(), todo = [...urls], seen = new Set(), ticked = new Set(); let opened = 0
  // What a page says after a yes counts as well: whoever reads there that more waits goes on with it. `only` stops after one yes.
  const act = async (page, first = true) => {
    const form = asking(page.text), all = form ? boxes(form) : []
    if (!form || (!first && !all.length)) { for (const [, to] of page.text.matchAll(/href="((?:https?:\/\/[^"/]+)?\/confirm(?:\/[\w-]+)?)"/g)) todo.push(to); return }
    const mine = all.filter((t) => !ticked.has(attr(t, 'value')) && (!only || only.some((id) => t.includes(id)))); for (const t of mine) ticked.add(attr(t, 'value'))
    if (all.length && !mine.length) { if (only) throw new Error('the page has no tick for what the person agrees to: person.mjs no longer fits it'); return }
    const fields = [...form.inputs.filter((t) => attr(t, 'type') === 'hidden'), ...mine].map((t) => [attr(t, 'name'), attr(t, 'value') || 'on']), next = await open(new URL(form.action || page.url, page.url).href, new URLSearchParams(form.yes ? [...fields, [attr(form.yes, 'name'), 'approve']] : fields))
    if (!only) await act(next, false)
  }
  while (todo.length && opened < 20) { const url = new URL(todo.shift(), origin).href; if (!seen.has(url)) { seen.add(url); opened++; await act(await visit(url)) } }
  const after = await stands(), agreed = ids.filter((id) => before[id] === 'waiting' && !['waiting', 'cancelled', 'refused', 'expired'].includes(after[id]))
  for (const id of agreed) if (after[id] === 'closed') after[id] = 'agreed'
  return { opened, state: after, agreed }
}
