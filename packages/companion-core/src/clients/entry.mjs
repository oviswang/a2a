/** Of an entry in the client's own list of connections, only its address and arguments are looked at, and nothing of it is kept or sent. */
const place = (v) => { try { const u = new URL(v); return `${u.origin}${u.pathname.replace(/\/+$/, '')}` } catch { return null } }
/** Whether an entry leads to the service: by its address, or through a helper program that got the address as an argument, also inside a longer one. */
export const leadsTo = (href, { url, args }) => [url, ...[args].flat()].some((v) => typeof v === 'string' && v.split(/[\s"'\\,]+/).some((x) => place(x) === place(href)))
