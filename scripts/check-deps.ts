/**
 * Every installed package needs a license we accept, and every direct one a stated outbound path: 'none', or a list of
 * the destinations defined in config/dependencies.json. A word like 'unknown' is not a statement.
 * Anything else is 待核查 and may not be used: the test suite and the release check both stop on it.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export interface Policy { licenses: string[]; /** Everywhere this product may connect to, and what for. */ destinations: Record<string, string>; direct: Record<string, { outbound?: unknown; why?: string }> }
export interface Lock { packages: Record<string, { version?: string; license?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }> }
export interface Finding { name: string; version: string; status: '可用' | '待核查'; reasons: string[] }

const stated = ({ destinations, direct }: Policy, name: string): boolean => {
  const { outbound, why } = direct[name] ?? {}
  return !!why && (outbound === 'none' || (Array.isArray(outbound) && outbound.length > 0 && outbound.every((d) => typeof d === 'string' && !!destinations[d])))
}

export function checkDependencies(lock: Lock, policy: Policy): Finding[] {
  const root = lock.packages[''] ?? {}, direct = new Set(Object.keys({ ...root.dependencies, ...root.devDependencies, ...root.optionalDependencies }))
  return Object.entries(lock.packages).filter(([path]) => path).map(([path, p]) => {
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length), reasons: string[] = []
    if (!p.license) reasons.push('没有许可证声明')
    else if (!policy.licenses.includes(p.license)) reasons.push(`许可证未核准：${p.license}`)
    if (direct.has(name) && path === `node_modules/${name}` && !stated(policy, name)) reasons.push('没有说明外部数据出口')
    return { name, version: p.version ?? '', status: reasons.length ? '待核查' as const : '可用' as const, reasons }
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = (p: string | URL) => JSON.parse(readFileSync(typeof p === 'string' && p.startsWith('../') ? new URL(p, import.meta.url) : p, 'utf8'))
  const all = checkDependencies(read(process.argv[2] ?? '../package-lock.json'), read('../config/dependencies.json')), open = all.filter((f) => f.status !== '可用')
  for (const f of open) console.error(`待核查 ${f.name}@${f.version}: ${f.reasons.join('；')}`)
  console.log(`${all.length} packages, ${open.length} 待核查`)
  process.exit(open.length ? 1 : 0)
}
