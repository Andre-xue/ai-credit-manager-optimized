// 快照口径与本机备份偏好（v0.1.330 起）：
// - snapshotStateOf：快照/备份文件用的状态副本口径，与同步一致（剥离网关令牌与
//   界面语言；本地模型账户默认不进，除非开了同步本地账户）。
// - saveBackupToIcloudDrive：把一份完整备份文件写进 iCloud Drive 文件夹（仅桌面端）。
// - 偏好（开关/间隔/保留份数）是设备级设置，只存本机 localStorage。
// 原「云端快照」（存 WorkBuddy 托管云载荷的 stateSnapshots 列表，create/list/delete/get）
// 已随 WorkBuddy 云同步通道于 v0.1.562 一并摘除——其传输就是该通道，云停机后不可用。

import type { AppState } from './types'
import { isLocalProvider } from './types'
import { getVaultSyncMaterial } from './crypto'

const PREFS_KEY = 'acm.cloudBackup.prefs.v1'
const LAST_KEY = 'acm.cloudBackup.lastAt'

export interface CloudBackupPrefs {
  enabled: boolean
  /** 备份间隔（小时）：6 / 24 / 168 */
  intervalHours: number
  /** 保留份数：3 / 5 / 10 */
  keep: number
}

export function loadCloudBackupPrefs(): CloudBackupPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') as Partial<CloudBackupPrefs> | null
    return {
      enabled: !!raw?.enabled,
      intervalHours: [6, 24, 168].includes(raw?.intervalHours ?? 0) ? raw!.intervalHours! : 24,
      keep: [3, 5, 10].includes(raw?.keep ?? 0) ? raw!.keep! : 5,
    }
  } catch { return { enabled: false, intervalHours: 24, keep: 5 } }
}

export function saveCloudBackupPrefs(p: CloudBackupPrefs): void {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)) } catch { /* 忽略 */ }
}

export function cloudBackupLastAt(): number {
  try { return Number(localStorage.getItem(LAST_KEY) ?? 0) || 0 } catch { return 0 }
}

/** 快照用的状态副本：与同步载荷口径一致（剥令牌/语言，本地账户按设置决定） */
export function snapshotStateOf(appState: AppState): AppState {
  const includeLocal = !!appState.settings.syncLocalProviders
  const base: AppState = { ...appState, settings: { ...appState.settings, gatewayToken: undefined, language: undefined } }
  if (includeLocal) return base
  const localIds = new Set(appState.accounts.filter(a => isLocalProvider(a.providerId)).map(a => a.id))
  if (!localIds.size) return base
  return {
    ...base,
    accounts: base.accounts.filter(a => !localIds.has(a.id)),
    quotas: base.quotas.filter(q => !localIds.has(q.accountId)),
    usage: base.usage.filter(u => !localIds.has(u.accountId)),
    checkins: base.checkins.filter(c => !c.accountId || !localIds.has(c.accountId)),
  }
}

// ---------- iCloud Drive（v0.1.336，仅桌面端）：把一份完整备份文件写进系统 iCloud Drive 文件夹 ----------
// iCloud Drive 在 macOS 上就是 ~/Library/Mobile Documents/com~apple~CloudDocs 同步文件夹，写文件即上 iCloud；
// 真正的 CloudKit 容器需要苹果开发者签名+上架，本 App 的分发方式拿不到，故走文件夹路线。
type TauriInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
function tauriInvoke(): TauriInvoke | null {
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: TauriInvoke } }
  return w.__TAURI_INTERNALS__?.invoke ?? null
}

/** 保存一份完整备份到 iCloud Drive 文件夹；内容与同步载荷同构（state 已剥令牌/语言，vault 为密文） */
export async function saveBackupToIcloudDrive(appState: AppState): Promise<{ ok: boolean; path?: string; error?: string }> {
  const invoke = tauriInvoke()
  if (!invoke) return { ok: false, error: '仅桌面端可用' }
  let dir: string | null = null
  try { dir = (await invoke('icloud_drive_dir')) as string | null } catch { dir = null }
  if (!dir) return { ok: false, error: '未检测到 iCloud Drive 文件夹：请先在这台电脑登录 iCloud 并开启「iCloud 云盘」' }
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const filename = `AI魔方备份-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.json`
  const data = {
    app: 'AI Cube', kind: 'ai-cube-backup', version: 1, createdAt: now.toISOString(),
    state: snapshotStateOf(appState), vault: getVaultSyncMaterial(),
  }
  try {
    const path = (await invoke('write_file_to_dir', { dir, filename, content: JSON.stringify(data, null, 2) })) as string
    return { ok: true, path }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : '写入 iCloud Drive 失败' }
  }
}

/** 只保留最近 keep 份（列表按时间旧→新） */
export function trimSnapshots<T>(list: T[], keep: number): T[] {
  return list.slice(-Math.max(1, keep))
}

/** 自动备份是否到期（本机偏好口径：开关开且距上次自动备份超过间隔） */
export function cloudBackupDue(prefs: CloudBackupPrefs, now = Date.now()): boolean {
  if (!prefs.enabled) return false
  return now - cloudBackupLastAt() >= prefs.intervalHours * 3600_000
}
