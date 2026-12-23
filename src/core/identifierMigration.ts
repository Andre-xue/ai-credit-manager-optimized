// v0.1.712（SEC-26）：桌面应用标识 com.example.ai-credit-manager →
// asia.xandr.aicube。Rust 侧在 Builder/WebView 打开新标识存储之前把旧
// 标识目录 merge-copy 到新目录（desktop/src-tauri/src/identifier_migration.rs），
// 报告落 ~/.ai-credit-manager/identifier-migration.json；本模块只负责读
// 报告、决定是否弹窗明示、确认后回写 acknowledged。
//
// 安卓 applicationId（com.example.aicredit）本版保留不改：安卓改包名等于
// 全新应用——同签名也无法覆盖安装、旧包私有数据（WebView 存储、
// Preferences 镜像、配对与设备密钥）新包读不到（不同 uid、无共享存储
// 通道），应用内更新会装出第二个空数据 App 与旧包并存。切换前需先发
// 过渡版：确认云同步/备份完整并引导导出，再换包名卸载重装。本版安卓
// 照常覆盖更新、数据不动，SEC-26 安卓半边留待过渡版，明示不冒充已改。

import { isDesktopApp } from './openExternal'

export interface IdentifierMigrationReport {
  oldId: string
  newId: string
  status: 'migrated' | 'partial' | 'failed' | 'no-legacy'
  at: number
  acknowledged: boolean
  copiedFiles: number
  copiedBytes: number
  skippedExisting: number
  errors: string[]
  labels?: string[]
  legacyPaths?: string[]
  launchAgentsFixed?: number
}

type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>

function invokeFn(): InvokeFn | null {
  if (!isDesktopApp()) return null
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: InvokeFn } }
  return w.__TAURI_INTERNALS__?.invoke ?? null
}

/** 是否需要弹窗：有旧数据迁过（成/败都算）且用户未确认；全新安装不打扰。 */
export function shouldShowMigrationNotice(r: IdentifierMigrationReport | null): boolean {
  if (!r || r.acknowledged) return false
  return r.status === 'migrated' || r.status === 'partial' || r.status === 'failed'
}

export interface MigrationNotice {
  title: string
  lines: string[]
  failed: boolean
}

/** 弹窗文案（纯函数可单测）：成败、旧目录保留、权限重授、钥匙串/重登提醒。 */
export function migrationNotice(r: IdentifierMigrationReport): MigrationNotice {
  const failed = r.status !== 'migrated'
  const lines: string[] = []
  if (r.status === 'migrated') {
    lines.push(`应用标识已更换为 ${r.newId}，旧标识下的本机数据已自动迁移（${r.copiedFiles} 个文件），主数据目录 ~/.ai-credit-manager 不受影响。`)
  } else if (r.status === 'partial') {
    lines.push(`应用标识已更换为 ${r.newId}，旧数据只迁移成功一部分（${r.copiedFiles} 个文件，${r.errors.length} 处失败），下次启动会自动重试补齐。`)
  } else {
    lines.push(`应用标识已更换为 ${r.newId}，但旧数据迁移失败，下次启动会自动重试。`)
  }
  if (r.legacyPaths?.length) {
    lines.push(`旧目录原样保留未删，可作备份：${r.legacyPaths.join('；')}`)
  }
  if (failed && r.errors.length) {
    lines.push(`失败详情：${r.errors.slice(0, 3).join('；')}`)
  }
  lines.push('macOS 按应用标识认权限：辅助功能、屏幕录制、麦克风、相机、语音识别、通知在首次使用对应功能时需重新授权一次。')
  lines.push('个别平台登录窗可能需重新登录一次；若弹出系统钥匙串密码窗，是旧标识的 WebCrypto 主密钥在被读取，可取消后重登该平台。')
  return {
    title: failed ? '应用标识已更换，数据迁移未完全成功' : '应用标识已更换，数据已迁移',
    lines,
    failed,
  }
}

export async function fetchMigrationReport(): Promise<IdentifierMigrationReport | null> {
  const inv = invokeFn()
  if (!inv) return null
  try {
    return await inv<IdentifierMigrationReport | null>('identifier_migration_status')
  } catch {
    return null
  }
}

export async function ackMigrationReport(): Promise<void> {
  const inv = invokeFn()
  if (!inv) return
  try { await inv('identifier_migration_ack') } catch { /* 确认失败下次再弹，不阻断 */ }
}
