// 跨端持久化保障：把关键 localStorage 数据镜像到「真正的本机存储」，
// 目的：即使应用更新/重装导致 WebView 的 localStorage 被清空，也能在启动时恢复，
// 实现"只有本人主动退出才清除；更新安装新包不会清空数据"。
// - 手机（Capacitor）：用 Preferences（SharedPreferences/NSUserDefaults）。
// - 桌面（Tauri）：经 Rust 专用命令写到 appDataDir 下的 acm-local-backup.json
//   （v0.1.705 SEC-14：落盘 0600、目录 0700，存量文件读时一并收紧；此前
//   plugin-fs writeTextFile 按默认 umask 创建）。镜像含保险箱盐与校验记录，
//   与密文同机时可离线猜主密码，权限收紧只防其他本机用户，不防本机用户本人。
// - Web：无原生存储，降级为无操作（浏览器 localStorage 本身随域名持久）。

import { isNativeApp, isDesktopApp } from './openExternal'

// v0.1.285 安全收口：以下三类敏感项**不再镜像**到明文文件/Preferences——
// - acm.vault.bioPwd：指纹解锁存的主密码副本（v0.1.569 起为设备密钥加密，仍是可还原的主密码副本），与密文+盐同文件即等于保险箱全量泄露；
// - workbuddy-cloud.session：云登录会话令牌，泄露即账号被接管；
// - acm.volc.config.v1：火山语音 Token（v0.1.569 起为设备密钥加密，仍是凭据本体）。
// 代价：WebView 存储被清后需重输一次主密码、重登一次云端，远小于全量泄露风险。
// 旧镜像文件里已有的这些键在 restore 时也不会再被读回（下方恢复逻辑只认 KEYS），
// 且下一次 backup 写出的新文件不再包含它们，旧文件会被整体覆盖。
const KEYS = [
  'acm.state.v1',
  'acm.vault.salt',
  'acm.vault.verify',
  'acm.ai.history.v1',
  'acm.ai.conversationId',
  'acm.ai.model',
  'acm.sync.lastAt',
  'acm.sync.remoteVersion',
  'acm.sync.clientId',
  // 语音配置：不在云同步内，更新后必须保留
  'acm.tts.provider.config',
  'acm.tts.clonedVoice',
  'acm.tts.clonedVoices.v2',
] as const


// ---------- 桌面（Tauri）----------
// 705：只走 Rust 专用命令（路径在 Rust 侧固定为 appDataDir/acm-local-backup.json，
// 前端不传路径；落盘 0600/目录 0700、读时收紧存量文件权限）。invoke 通道
// 不在（非桌面壳）时安全无操作，不回落无权限控制的直写。
type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>
function desktopInvoke(): InvokeFn | null {
  if (!isDesktopApp()) return null
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: InvokeFn } }
  return w.__TAURI_INTERNALS__?.invoke ?? null
}

async function backupToDesktop(): Promise<void> {
  const inv = desktopInvoke()
  if (!inv) return
  try {
    const data: Record<string, string> = { __at: new Date().toISOString() }
    for (const key of KEYS) {
      const val = localStorage.getItem(key)
      if (val !== null) data[key] = val
    }
    await inv('persistence_backup_write', { content: JSON.stringify(data) })
  } catch { /* 忽略：下个周期再写 */ }
}

async function restoreFromDesktop(): Promise<void> {
  const inv = desktopInvoke()
  if (!inv) return
  try {
    const text = await inv<string | null>('persistence_backup_read')
    if (!text) return
    const data = JSON.parse(text) as Record<string, string>
    for (const key of KEYS) {
      if (localStorage.getItem(key) !== null) continue  // 本地已有，不覆盖
      if (typeof data[key] === 'string') localStorage.setItem(key, data[key])
    }
  } catch { /* 忽略 */ }
}

async function clearDesktopBackup(): Promise<void> {
  const inv = desktopInvoke()
  if (!inv) return
  try { await inv('persistence_backup_delete') } catch { /* 忽略 */ }
}

// ---------- 手机（Capacitor）----------
async function backupToCapacitor(): Promise<void> {
  try {
    const { Preferences } = await import('@capacitor/preferences')
    for (const key of KEYS) {
      const val = localStorage.getItem(key)
      if (val !== null) await Preferences.set({ key, value: val })
    }
    await Preferences.set({ key: 'acm.backup.at', value: new Date().toISOString() })
  } catch { /* 忽略 */ }
}

async function restoreFromCapacitor(): Promise<void> {
  try {
    const { Preferences } = await import('@capacitor/preferences')
    for (const key of KEYS) {
      if (localStorage.getItem(key) !== null) continue
      const { value } = await Preferences.get({ key })
      if (value != null) localStorage.setItem(key, value)
    }
  } catch { /* 忽略 */ }
}

async function clearCapacitorBackup(): Promise<void> {
  try {
    const { Preferences } = await import('@capacitor/preferences')
    for (const key of KEYS) await Preferences.remove({ key })
    const keyList = (await Preferences.keys()).keys
    for (const k of keyList) if (k.startsWith('workbuddy-cloud.session')) await Preferences.remove({ key: k })
    await Preferences.remove({ key: 'acm.backup.at' })
  } catch { /* 忽略 */ }
}

// ---------- 统一入口 ----------
export async function backupToNative(): Promise<void> {
  if (isDesktopApp()) return backupToDesktop()
  if (isNativeApp()) return backupToCapacitor()
}

export async function restoreFromNative(): Promise<void> {
  if (isDesktopApp()) return restoreFromDesktop()
  if (isNativeApp()) return restoreFromCapacitor()
}

export async function clearNativeBackup(): Promise<void> {
  if (isDesktopApp()) return clearDesktopBackup()
  if (isNativeApp()) return clearCapacitorBackup()
}
