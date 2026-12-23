// v0.1.713 DUP-05 收敛完成：原生生物识别只留一套
// @capgo/capacitor-native-biometric——验证（openExternal 的 isAvailable/
// verifyIdentity）与钥匙串凭据（本文件 + persistentUnlock 保持解锁）同库，
// @aparajita/capacitor-biometric-auth 已移除；capgo 同时补进 android 依赖，
// 原生插件真正进 APK（此前只在根 package.json，cap sync 发现不到，钥匙串
// 通道在安卓上一直静默失败、靠 openExternal 验证+本地副本回落）。
// 凭据门控口径：保险箱/云账号凭据用 accessControl=BIOMETRY_ANY 存、
// getSecureCredentials 读（弹窗与解密密码学绑定）；普通 get/setCredentials
// 不弹窗（仅 Keystore 加密的应用私有存储），只许 persistentUnlock 的静默
// 保持解锁用，绝不用于「读出即已验证」的场景。
// 指纹/面容登录（仅安卓/iOS 原生端）：把云账号的账号+密码存进系统钥匙串
// （Android Keystore / iOS Keychain），读取时必须先通过生物识别验证。
// 密码不经过 localStorage、不进云同步；桌面/Web 端全部函数安全地返回不可用。

import { isNativeApp } from './openExternal'

const SERVER = 'acm.cloud.account'
const BOUND_KEY = 'acm.biometric.bound'

async function plugin() {
  const mod = await import('@capgo/capacitor-native-biometric')
  return mod.NativeBiometric
}

// AccessControl.BIOMETRY_ANY=2（capgo 枚举）：凭据硬件门控、新增指纹录入不失效。
// 用数值常量避免每次调用都先 await 动态 import 枚举；与库 definitions.d.ts 对齐，
// biometric.test.ts 有守卫断言数值与库一致。
const AccessControl = { BIOMETRY_ANY: 2 } as const

/** 本机是否支持生物识别（指纹/面容） */
export async function biometricAvailable(): Promise<boolean> {
  if (!isNativeApp()) return false
  try {
    const r = await (await plugin()).isAvailable({ useFallback: false })
    return !!r.isAvailable
  } catch { return false }
}

/** 是否已绑定过指纹登录（本地标记；真正的凭据在系统钥匙串里） */
export function biometricBound(): boolean {
  try { return localStorage.getItem(BOUND_KEY) === '1' } catch { return false }
}

/** 把账号密码存入系统钥匙串（密码登录成功后调用，静默绑定/刷新） */
export async function bindBiometricCredentials(username: string, password: string): Promise<boolean> {
  if (!isNativeApp()) return false
  try {
    await (await plugin()).setCredentials({ username, password, server: SERVER, accessControl: AccessControl.BIOMETRY_ANY, title: '验证身份以绑定指纹登录', negativeButtonText: '取消' })
    try { localStorage.setItem(BOUND_KEY, '1') } catch { /* 忽略 */ }
    return true
  } catch { return false }
}

/** 弹生物识别验证并取回钥匙串里的账号密码；用户取消/失败返回 null */
export async function readBiometricCredentials(): Promise<{ username: string; password: string } | null> {
  if (!isNativeApp()) return null
  try {
    const c = await (await plugin()).getSecureCredentials({ server: SERVER, title: '验证身份以指纹登录', negativeButtonText: '取消' })
    if (c?.username && c?.password) return { username: c.username, password: c.password }
    return null
  } catch { return null }
}

/** 解除绑定（保存的密码失效时调用） */
export async function unbindBiometric(): Promise<void> {
  try { localStorage.removeItem(BOUND_KEY) } catch { /* 忽略 */ }
  if (!isNativeApp()) return
  try { await (await plugin()).deleteCredentials({ server: SERVER }) } catch { /* 忽略 */ }
}

// ===== 保险箱主密码（原生端）：存系统钥匙串，读取必须先过生物验证 =====
// 取代原生端「localStorage 混淆存储」：密码只在系统钥匙串里，读出即代表刚通过指纹/人脸。
const VAULT_SERVER = 'acm.vault.master'
const VAULT_BOUND_KEY = 'acm.vault.bioNative'

/** 把保险箱主密码存入系统钥匙串（开启指纹解锁/改密/解锁成功时刷新） */
export async function bindVaultPasswordNative(password: string): Promise<boolean> {
  if (!isNativeApp()) return false
  try {
    await (await plugin()).setCredentials({ username: 'master', password, server: VAULT_SERVER, accessControl: AccessControl.BIOMETRY_ANY, title: '验证身份以开启指纹解锁', negativeButtonText: '取消' })
    try { localStorage.setItem(VAULT_BOUND_KEY, '1') } catch { /* 忽略 */ }
    return true
  } catch { return false }
}

/** 本机是否已把保险箱密码存入钥匙串 */
export function vaultPasswordNativeBound(): boolean {
  try { return localStorage.getItem(VAULT_BOUND_KEY) === '1' } catch { return false }
}

/** 弹生物验证并从钥匙串取回保险箱主密码；取消/失败返回 null */
export async function readVaultPasswordNative(): Promise<string | null> {
  return (await readVaultPasswordNativeDetailed()).password
}

// capgo BiometricAuthError.USER_CANCEL=16 / SYSTEM_CANCEL=15 / APP_CANCEL=11：
// 用户主动取消时不再回落二次弹窗；条目失效（21 无受保护凭据、指纹变更等）
// 才回落「验证+本地副本」救援路径。
const CANCEL_CODES = new Set(['11', '15', '16'])
async function readVaultPasswordNativeDetailed(): Promise<{ password: string | null; cancelled: boolean }> {
  if (!isNativeApp() || !vaultPasswordNativeBound()) return { password: null, cancelled: false }
  try {
    const c = await (await plugin()).getSecureCredentials({ server: VAULT_SERVER, title: '验证身份以解锁保险箱', negativeButtonText: '取消' })
    return { password: c?.password || null, cancelled: false }
  } catch (e) {
    const code = String((e as { code?: unknown })?.code ?? '')
    return { password: null, cancelled: CANCEL_CODES.has(code) }
  }
}

/** 解除钥匙串绑定（切换回密码解锁/重置保险箱时调用） */
export async function unbindVaultPasswordNative(): Promise<void> {
  try { localStorage.removeItem(VAULT_BOUND_KEY) } catch { /* 忽略 */ }
  if (!isNativeApp()) return
  try { await (await plugin()).deleteCredentials({ server: VAULT_SERVER }) } catch { /* 忽略 */ }
}

/**
 * 生物解锁保险箱的统一取密：
 * 原生端优先钥匙串（读出即已验证）；桌面/Web 走系统生物验证 + 本地设备密钥
 * 加密副本（v0.1.569 起走 loadBiometricPassword 异步载入，含旧混淆存量迁移）。
 * 返回 null 表示未通过验证或没有已保存的凭据。
 */
export async function resolveBiometricVaultPassword(reason: string): Promise<string | null> {
  const native = await readVaultPasswordNativeDetailed()
  if (native.password) return native.password
  if (native.cancelled) return null // 已弹过一次且用户取消，不再二次弹窗
  const { biometricAuth } = await import('./openExternal')
  const { loadBiometricPassword } = await import('./crypto')
  if (!(await biometricAuth(reason))) return null
  return loadBiometricPassword()
}
