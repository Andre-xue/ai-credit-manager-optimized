// v0.1.710（DUP-03）：小程序平台目录生成化。
// src/data/providers.ts 为唯一源，生成 miniapp/utils/providers.js 中
// 标记区间内的 PROVIDERS 数组（标记外为小程序本地存储工具，手写保留）。
// 此前两处手维护、靠一致性测试比 id 集合兜底，字段（链接/备注/分类）
// 仍会漂移；现生成物与源不一致时 CI --check 直接失败。
// 用法：node scripts/gen-miniapp-providers.mjs [--check]
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const BEGIN = '// ==== 生成区开始（scripts/gen-miniapp-providers.mjs，勿手改）===='
const END = '// ==== 生成区结束 ===='

function loadCatalog() {
  let src = readFileSync(join(root, 'src/data/providers.ts'), 'utf8')
  src = src
    .replace(/^import type .*$/m, '')
    .replace('export const PROVIDERS: ProviderDefinition[] =', 'const PROVIDERS =')
    .replace(/export const PROVIDER_MAP:[^=]*=/, 'const PROVIDER_MAP =')
    .replace(/export const CATEGORY_ORDER:[^=]*=/, 'const CATEGORY_ORDER =')
    .replace(/export const CATEGORY_LABEL:[^=]*=/, 'const CATEGORY_LABEL =')
  const fn = new Function(`${src}\nreturn { PROVIDERS, CATEGORY_LABEL }`)
  return fn()
}

const q = v => `'${String(v ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`

export function generatedSection() {
  const { PROVIDERS, CATEGORY_LABEL } = loadCatalog()
  if (!Array.isArray(PROVIDERS) || PROVIDERS.length === 0) throw new Error('providers.ts 解析失败')
  const lines = PROVIDERS.map(p => {
    const cat = CATEGORY_LABEL[p.category]
    if (!cat) throw new Error(`平台 ${p.id} 分类 ${p.category} 无中文标签`)
    return `  { id:${q(p.id)}, name:${q(p.name)}, short:${q(p.shortName)}, cat:${q(cat)}, url:${q(p.usageUrl)}, checkin:${q(p.checkinUrl ?? '')}, color:${q(p.color)}, initials:${q(p.initials)}, note:${q(p.note)} },`
  })
  return [
    BEGIN,
    '// 平台目录 —— 由 src/data/providers.ts 生成（唯一源），改平台请改源文件后重跑生成脚本',
    'const PROVIDERS = [',
    ...lines,
    ']',
    END,
  ].join('\n')
}

const targetPath = join(root, 'miniapp/utils/providers.js')
const current = readFileSync(targetPath, 'utf8')
const beginIdx = current.indexOf(BEGIN)
const endIdx = current.indexOf(END)
if (beginIdx < 0 || endIdx < 0) {
  console.error('miniapp/utils/providers.js 缺生成区标记')
  process.exit(1)
}
const next = current.slice(0, beginIdx) + generatedSection() + current.slice(endIdx + END.length)
if (process.argv.includes('--check')) {
  if (next !== current) {
    console.error('小程序平台目录与 src/data/providers.ts 不一致：跑 node scripts/gen-miniapp-providers.mjs 重新生成')
    process.exit(1)
  }
  console.log('miniapp providers OK')
} else {
  writeFileSync(targetPath, next)
  console.log('miniapp providers 已生成')
}
