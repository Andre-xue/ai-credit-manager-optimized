import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  shouldShowMigrationNotice,
  migrationNotice,
  type IdentifierMigrationReport,
} from './identifierMigration'

// v0.1.712（SEC-26）：桌面标识 asia.xandr.aicube + 存量迁移明示；
// 安卓包名本版保留（改名=新应用无法覆盖、旧私有数据读不到），守卫钉死。

const base: IdentifierMigrationReport = {
  oldId: 'com.example.ai-credit-manager',
  newId: 'asia.xandr.aicube',
  status: 'migrated',
  at: 0,
  acknowledged: false,
  copiedFiles: 42,
  copiedBytes: 1024,
  skippedExisting: 0,
  errors: [],
  legacyPaths: ['/Users/u/Library/WebKit/com.example.ai-credit-manager'],
}

describe('SEC-26 迁移弹窗判定', () => {
  it('迁移成功/部分/失败且未确认 → 弹窗；已确认/全新安装/无报告 → 不弹', () => {
    expect(shouldShowMigrationNotice(base)).toBe(true)
    expect(shouldShowMigrationNotice({ ...base, status: 'partial' })).toBe(true)
    expect(shouldShowMigrationNotice({ ...base, status: 'failed' })).toBe(true)
    expect(shouldShowMigrationNotice({ ...base, acknowledged: true })).toBe(false)
    expect(shouldShowMigrationNotice({ ...base, status: 'no-legacy', acknowledged: true })).toBe(false)
    expect(shouldShowMigrationNotice(null)).toBe(false)
  })

  it('成功文案含新标识、文件数、旧目录保留与权限重授提醒', () => {
    const n = migrationNotice(base)
    expect(n.failed).toBe(false)
    const text = n.lines.join('\n')
    expect(text).toContain('asia.xandr.aicube')
    expect(text).toContain('42 个文件')
    expect(text).toContain('旧目录原样保留未删')
    expect(text).toContain('重新授权')
    expect(text).toContain('钥匙串')
  })

  it('失败文案明示重试与失败详情，不声称已迁移', () => {
    const n = migrationNotice({ ...base, status: 'failed', copiedFiles: 0, errors: ['复制 X 失败：权限'] })
    expect(n.failed).toBe(true)
    const text = n.lines.join('\n')
    expect(text).toContain('迁移失败')
    expect(text).toContain('自动重试')
    expect(text).toContain('复制 X 失败')
  })
})

describe('SEC-26 标识守卫', () => {
  const root = join(__dirname, '..', '..')
  it('桌面 tauri identifier 已换新标识', () => {
    const conf = JSON.parse(readFileSync(join(root, 'desktop/src-tauri/tauri.conf.json'), 'utf8'))
    expect(conf.identifier).toBe('asia.xandr.aicube')
  })

  it('安卓 appId 本版保留旧包名（过渡版前不冒充已改）', () => {
    const conf = JSON.parse(readFileSync(join(root, 'android/capacitor.config.json'), 'utf8'))
    expect(conf.appId).toBe('com.example.aicredit')
  })

  it('Rust 迁移在 Builder 之前执行且新旧标识常量与配置一致', () => {
    const lib = readFileSync(join(root, 'desktop/src-tauri/src/lib.rs'), 'utf8')
    const mig = readFileSync(join(root, 'desktop/src-tauri/src/identifier_migration.rs'), 'utf8')
    expect(mig).toContain('OLD_DESKTOP_ID: &str = "com.example.ai-credit-manager"')
    expect(mig).toContain('NEW_DESKTOP_ID: &str = "asia.xandr.aicube"')
    const runAt = lib.indexOf('identifier_migration::run_before_builder()')
    const builderAt = lib.indexOf('tauri::Builder::default()')
    expect(runAt).toBeGreaterThan(-1)
    expect(builderAt).toBeGreaterThan(runAt)
  })
})
