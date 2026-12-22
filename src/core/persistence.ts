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
import { isStateSaveBlocked } from './store'
import { DEVICE_KEY_STORAGE_KEY, peekDeviceKeyMaterial, restoreDeviceKeyMaterial } from './deviceKey'

// v0.1.285 安全收口：以下三类敏感项**不再镜像**到明文文件/Preferences——
// - acm.vault.bioPwd：指纹解锁存的主密码副本（v0.1.569 起为设备密钥加密，仍是可还原的主密码副本），与密文+盐同文件即等于保险箱全量泄露；
// - workbuddy-cloud.session：云登录会话令牌，泄露即账号被接管；
// - acm.volc.config.v1：火山语音 Token（v0.1.569 起为设备密钥加密，仍是凭据本体）。
// 代价：WebView 存储被清后需重输一次主密码、重登一次云端，远小于全量泄露风险。
// 旧镜像文件里已有的这些键在 restore 时也不会再被读回（下方恢复逻辑只认 KEYS），
// 且下一次 backup 写出的新文件不再包含它们，旧文件会被整体覆盖。
//
// v0.1.706 BUG-03：设备密钥（acm.device.key.v1）进恢复镜像。此前镜像能
// 恢复账户密文与保险箱材料却不含设备密钥，存储被清后新生成的密钥解不开
// 全部 L1 运营凭据（邮箱/账号池/保持解锁副本）且静默失败。镜像与密文
// 同级保护（桌面 0600 文件、安卓应用私有 Preferences），与 705 桌面
// device-key.json 0600 口径对齐；桌面备份从 device-key.json 读、恢复写回
// 该文件，不落 localStorage。bioPwd/volc 仍不镜像（285 口径不变）：恢复后
// 凭据本体不在镜像里，设备密钥单独泄露解不开不在场的密文。
const KEYS = [
  'acm.state.v1',
  'acm.vault.salt',
  'acm.vault.verify',
  DEVICE_KEY_STORAGE_KEY,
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

/** 镜像键清单（单测口径：设备密钥必须在内、bioPwd/volc 必须不在） */
export const MIRROR_KEYS: readonly string[] = KEYS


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

async function readDesktopMirror(inv: InvokeFn): Promise<Record<string, string> | null> {
  try {
    const text = await inv<string | null>('persistence_backup_read')
    if (!text) return null
    const data = JSON.parse(text) as Record<string, string>
    return data && typeof data === 'object' ? data : null
  } catch { return null }
}

async function backupToDesktop(): Promise<void> {
  const inv = desktopInvoke()
  if (!inv) return
  // 706 BUG-01：状态损坏未处理期间停备份——镜像是恢复来源，绝不能被
  // 损坏原始串/空状态整表覆盖
  if (isStateSaveBlocked()) return
  try {
    const data: Record<string, string> = { __at: new Date().toISOString() }
    for (const key of KEYS) {
      if (key === DEVICE_KEY_STORAGE_KEY) continue // 桌面从 device-key.json 读，见下
      const val = localStorage.getItem(key)
      if (val !== null) data[key] = val
    }
    // 706 BUG-03：设备密钥从 0600 文件进镜像；本机密钥暂时读不到时保留
    // 旧镜像里的那份，不用「缺失」覆盖恢复来源（状态键同理）
    const deviceKey = await peekDeviceKeyMaterial().catch(() => null)
    if (deviceKey) data[DEVICE_KEY_STORAGE_KEY] = deviceKey
    if (!data[DEVICE_KEY_STORAGE_KEY] || !data['acm.state.v1']) {
      const old = await readDesktopMirror(inv)
      if (old) {
        if (!data[DEVICE_KEY_STORAGE_KEY] && typeof old[DEVICE_KEY_STORAGE_KEY] === 'string') {
          data[DEVICE_KEY_STORAGE_KEY] = old[DEVICE_KEY_STORAGE_KEY]
        }
        if (!data['acm.state.v1'] && typeof old['acm.state.v1'] === 'string') {
          data['acm.state.v1'] = old['acm.state.v1']
        }
      }
    }
    await inv('persistence_backup_write', { content: JSON.stringify(data) })
  } catch { /* 忽略：下个周期再写 */ }
}

async function restoreFromDesktop(): Promise<void> {
  const inv = desktopInvoke()
  if (!inv) return
  try {
    const data = await readDesktopMirror(inv)
    if (!data) return
    for (const key of KEYS) {
      if (key === DEVICE_KEY_STORAGE_KEY) continue // 写回 device-key.json，见下
      if (localStorage.getItem(key) !== null) continue  // 本地已有，不覆盖
      if (typeof data[key] === 'string') localStorage.setItem(key, data[key])
    }
    // 706 BUG-03：镜像设备密钥写回 0600 文件（本机已有有效密钥时不覆盖）
    if (typeof data[DEVICE_KEY_STORAGE_KEY] === 'string') {
      await restoreDeviceKeyMaterial(data[DEVICE_KEY_STORAGE_KEY]).catch(() => false)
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
  // 706 BUG-01：状态损坏未处理期间停备份，保住镜像恢复来源
  if (isStateSaveBlocked()) return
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

/**
 * 706 BUG-01：只读镜像内容（不应用），供状态损坏弹窗判断「从镜像恢复」
 * 是否可用并取镜像状态串。无镜像/网页版返回 null。
 */
export async function readNativeMirror(): Promise<Record<string, string> | null> {
  if (isDesktopApp()) {
    const inv = desktopInvoke()
    return inv ? readDesktopMirror(inv) : null
  }
  if (isNativeApp()) {
    try {
      const { Preferences } = await import('@capacitor/preferences')
      const out: Record<string, string> = {}
      for (const key of KEYS) {
        const { value } = await Preferences.get({ key })
        if (value != null) out[key] = value
      }
      return Object.keys(out).length ? out : null
    } catch { return null }
  }
  return null
}
