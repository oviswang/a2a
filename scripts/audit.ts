/**
 * What the files in a directory can show about the V9.1 plan. `node scripts/audit.ts [directory]` prints it as CSV.
 *   模块      未实现: none of its files are there. 未核实: some are, but files never prove that they work.
 *   生产后端  always 待核实: no file can show what runs in production.
 *   演示检查  offline programs of the reference package. Listed apart, and never counted for a module.
 * reports/gap.csv keeps the result for the starting repository in start_status; the current status there is a person's judgement.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface Row { section: '模块' | '演示检查'; module: string; status: string; evidence: string }
export const BACKEND = '生产后端'
export const MODULES: Record<string, string[]> = {
  资产发现: ['packages/domain/assets'],
  资产关联: ['packages/domain/capabilities/graph.ts'],
  能力评估: ['packages/domain/capabilities/reviews.ts'],
  模型适配: ['packages/domain/evaluation'],
  组织学习: ['packages/domain/ops/learning.ts'],
  商业价值: ['packages/domain/business', 'connectors'],
  身份与会话: ['packages/domain/ops/identity.ts', 'apps/service/oauth.ts'],
  个人端: ['packages/companion-core', 'adapters'],
  导出与恢复: ['packages/domain/exports', 'tools/restore-export.mjs'],
  试点统计: ['packages/domain/ops/pilot.ts'],
  站点: ['site/index.html'],
}
export const DEMOS: Record<string, string[]> = {
  离线样例包: ['acceptance/check_pack.py'],
  个人端示例: ['acceptance/companion_demo.py'],
  示例导出核对: ['acceptance/verify_export.py', 'fixtures/studio-export.zip', 'studio'],
}

export function audit(root: string): Row[] {
  const modules = Object.entries(MODULES).map(([module, paths]): Row => {
    const there = paths.filter((p) => existsSync(join(root, p)))
    return { section: '模块', module, status: there.length ? '未核实' : '未实现', evidence: there.join(' ') || '没有相关文件' }
  })
  const demos = Object.entries(DEMOS).map(([module, args]): Row => {
    const [program, ...rest] = args.map((a) => (a.includes('/') ? join('reference', a) : a)), found = existsSync(join(root, program!))
    const ok = found && spawnSync('python3', ['-B', program!, ...rest], { cwd: root }).status === 0
    return { section: '演示检查', module, status: !found ? '未运行' : ok ? '离线通过' : '离线失败', evidence: found ? program! : '没有样例包' }
  })
  return [...modules, { section: '模块', module: BACKEND, status: '待核实', evidence: '文件不能证明线上运行着什么' }, ...demos]
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url))
  if (!existsSync(root)) { console.error('没有这个目录'); process.exit(2) }
  console.log('section,module,status,evidence')
  for (const r of audit(root)) console.log([r.section, r.module, r.status, r.evidence].join(','))
}
