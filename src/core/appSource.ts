// v0.1.715 DUP-04：App.tsx 拆分后，源码守卫测试统一经此读取
// 「原 App.tsx 的全部代码」= App.tsx + src/components/app/ 下拆分模块拼接，
// 断言口径与拆分前只读 App.tsx 完全一致。新增拆分模块时登记到
// APP_SPLIT_FILES，否则 appSource.test.ts 的目录对照守卫会红。
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export const APP_SPLIT_DIR = join(process.cwd(), 'src/components/app')

export const APP_SPLIT_FILES = [
  'shared.tsx',
  'sidebarHistory.tsx',
  'dashboard.tsx',
  'keys.tsx',
  'unlockModals.tsx',
  'usage.tsx',
  'accountForms.tsx',
  'dataModals.tsx',
  'settings.tsx',
] as const

export function readAppSource(): string {
  const app = readFileSync(join(process.cwd(), 'src/App.tsx'), 'utf8')
  const parts = APP_SPLIT_FILES.map((f) => readFileSync(join(APP_SPLIT_DIR, f), 'utf8'))
  return [app, ...parts].join('\n')
}

export function listAppSplitFiles(): string[] {
  return readdirSync(APP_SPLIT_DIR).filter((f) => f.endsWith('.tsx')).sort()
}
