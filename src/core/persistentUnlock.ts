// 本机长期解锁（v0.1.486 立项，桌面托管通道 v0.1.525 改本机文件副本）。
//
// 定案边界（不可变）：
// - API Key 本身继续用主密码（WebCrypto PBKDF2+AES-GCM）加密，密文与云同步/备份载荷一律不动。
// - 本模块只把「解密能力」托管在本机：手动解锁一次后，把主密码存进本机托管
//   副本（桌面=设备密钥加密的本机文件、移动端=系统钥匙串），启动时静默读回并
//   通过保险箱校验后恢复 Key 使用能力，免去每次重启 App 输主密码。
// - 存的只有主密码本身，且只存本机：绝不进云同步或备份。
// - v0.1.705（SEC-05/06）：新用户默认关（存量保留，见 keepUnlockedEnabled）；
//   桌面设备密钥改存 local-store/device-key.json（0600），不进系统钥匙串——
//   525 定案下自签证书更新后读钥匙串条目会弹系统密码窗，绝不引入；边界是
//   能以本机用户身份读文件的人仍可还原，保持解锁不等于主密码保护（界面明示）。
// - 通道（v0.1.525 起桌面改道）：桌面端走本机文件副本——主密码用 deviceKey 设备
//   密钥加密（L1 密文）存进 510 的文件存储（vault-keepalive），不再进系统 login
//   钥匙串。486 的桌面 keyring 托管（service ai-cube-vault）已废弃：App 是自签
//   证书，系统按签名认人，每次更新后读旧条目必弹「输入钥匙串 login 的密码」窗
//   且无「始终允许」，Ethan 2026-11-28 定案「不要再有这个」+「敏感操作只许保险
//   箱主密码与指纹、永不验证系统密码」；旧钥匙串条目不读不删、直接弃用。
//   安卓/iOS 仍走 @capgo/capacitor-native-biometric 的钥匙串（专用 server，与
//   指纹解锁条目分开）。v0.1.713 核实并修正旧注释：普通 get/setCredentials
//   不弹生物验证（Keystore 加密的应用私有存储），这正是保持解锁「启动静默
//   恢复」的设计（auto 态，敏感操作另有 step-up 把关，与桌面文件副本同级）；
//   生物门控存取（accessControl+getSecureCredentials）只用于 biometric.ts
//   的保险箱/云账号凭据。capgo 自 713 起补进 android 依赖真正进 APK，此前
//   安卓上该通道静默失败、保持解锁在手机上实际未生效。网页版没有托管通道，
//   全部函数安全返回不可用、保持现状。
//
// 解锁态分两种（step-up 边界，单测钉死）：
// - manual：本会话内当场验过（密码/指纹）——看明文、删 Key 数据按既有口径直接放行。
// - auto：启动时从本机托管副本静默恢复——「用 Key 本身」的场景（聊天/健康检查/网关/生图）
//   直接可用，但看明文、删 Key 数据必须当场再验一次（requiresStepUp）。

import { isDesktopApp, isNativeApp } from './openExternal'
import { isVaultInitialized, verifyVault } from './crypto'
import { readPref, writePref, readLocalStore, writeLocalStore, deleteLocalStore, hydrateLocalStore, isLocalStoreHydrated } from './localStore'
import { encryptLocalSecret, decryptLocalSecret, isLocalCipher } from './deviceKey'

export type UnlockKind = 'none' | 'manual' | 'auto'

const PREF_KEY = 'acm.vault.keepUnlocked.v1'
const MIGRATED_KEY = 'acm.vault.keepUnlocked.migrated.v1'
const NATIVE_SERVER = 'acm.vault.keepalive'
const NATIVE_BOUND_KEY = 'acm.vault.keepAliveBound'

/**
 * 存量在用信号（705 迁移判定）：保险箱已建、或已有托管副本/原生绑定。
 * 这类用户此前在「默认开」口径下使用，默认改关时必须保留开启、不锁人；
 * 无任何信号 = 新用户（或尚未建保险箱），默认关。
 */
function hasLegacyUnlockSignal(): boolean {
  try {
    if (isVaultInitialized()) return true
    return !!localStorage.getItem('acm.vault.keepAliveCopy.v1')
      || localStorage.getItem(NATIVE_BOUND_KEY) === '1'
  } catch { return false }
}

/**
 * 「在这台设备上保持解锁」开关（仅本机，不进云同步/备份；prefs 文件兜底）。
 * v0.1.705（SEC-05）：新用户默认关——无偏好记录且无存量信号时返回 false，
 * 须用户在设置里明确打开；存量已明确设置（'1'/'0'）原样保留，无偏好但
 * 已在用（保险箱已建/已有托管副本）继续开启，迁移标记落盘后口径不变。
 * 读失败时回落存量信号判定：已建保险箱者不因读失败被锁，新用户不误开。
 */
export function keepUnlockedEnabled(): boolean {
  try {
    const pref = readPref(PREF_KEY)
    if (pref === '1') return true
    if (pref === '0') return false
    return hasLegacyUnlockSignal()
  } catch { return hasLegacyUnlockSignal() }
}

/**
 * 705 一次性迁移（App 启动、localStore 文件对账完成后调用，防 prefs 文件里
 * 的存量偏好还没对账进来就误判新用户并回写覆盖）：
 * - 已有明确偏好 → 只补迁移标记，偏好原样；
 * - 无偏好 + 存量信号 → 写入 '1' 保留开启（不锁存量）；
 * - 无偏好 + 无信号（新用户）→ 写入 '0' 默认关，须明确打开才托管主密码。
 * 返回迁移后的开关状态。重复调用幂等（标记已在且偏好已定则不重写）。
 */
export function migrateKeepUnlockedDefault(): boolean {
  try {
    const pref = readPref(PREF_KEY)
    if (pref === '1' || pref === '0') {
      if (readPref(MIGRATED_KEY) !== '1') writePref(MIGRATED_KEY, '1')
      return pref === '1'
    }
    const legacy = hasLegacyUnlockSignal()
    writePref(PREF_KEY, legacy ? '1' : '0')
    writePref(MIGRATED_KEY, '1')
    return legacy
  } catch { return keepUnlockedEnabled() }
}

export function setKeepUnlockedPref(on: boolean): void {
  writePref(PREF_KEY, on ? '1' : '0')
}

/** 当前平台有没有「保持解锁」托管通道（桌面 Tauri 本机文件 / 原生 App 系统钥匙串）；网页版没有 */
export function keychainAvailable(): boolean {
  return isDesktopApp() || isNativeApp()
}

/** 自动解锁态能不能直接「用 Key 本身」（聊天/健康检查/本地网关/生图/视频等） */
export function canUseKeyMaterial(kind: UnlockKind): boolean {
  return kind !== 'none'
}

/**
 * 看 Key 明文 / 删除 Key 数据是否必须当场再验一次：
 * 只有自动解锁态需要 step-up；手动验证过的会话内按既有口径不再加烦。
 */
export function requiresStepUp(kind: UnlockKind): boolean {
  return kind === 'auto'
}

// ---- 托管后端（可注入替身供单测/无头验证） ----
export interface KeychainBackend {
  get(): Promise<string | null>
  set(password: string): Promise<boolean>
  remove(): Promise<void>
}

// ---- 桌面端：本机文件副本后端（v0.1.525，替代 486 的系统钥匙串 keyring 托管） ----
// 副本内容 = deviceKey 设备密钥加密的主密码（L1 密文），存 510 文件存储
// vault-keepalive；明文主密码绝不落盘。解密失败/内容不是 L1 密文一律按无副本
// 处理（返回 null），不抛错打扰启动流程。
export interface KeepaliveCopyStore {
  read(): string | null
  write(content: string): void
  remove(): void
  /** 读之前确保文件事实源已对账（桌面端接 hydrate；单测替身可不实现） */
  ready?(): Promise<void>
}

/** 副本解码决策（纯逻辑+解密，可单测）：空/非 L1/解不开 → null */
export async function decodeKeepaliveCopy(content: string | null): Promise<string | null> {
  if (!content || !isLocalCipher(content)) return null
  try { return (await decryptLocalSecret(content)) || null } catch { return null }
}

/** 由一份本机存储通道组装文件副本后端（桌面实装与单测替身共用同一套决策） */
export function createFileCopyBackend(store: KeepaliveCopyStore): KeychainBackend {
  return {
    async get() {
      try { await store.ready?.() } catch { /* 对账失败回落镜像读，不阻断 */ }
      return decodeKeepaliveCopy(store.read())
    },
    async set(password) {
      try { store.write(await encryptLocalSecret(password)); return true } catch { return false }
    },
    async remove() {
      try { store.remove() } catch { /* 删不掉不阻断 */ }
    },
  }
}

const desktopBackend: KeychainBackend = createFileCopyBackend({
  read: () => readLocalStore('vault-keepalive'),
  write: (content) => writeLocalStore('vault-keepalive', content),
  remove: () => deleteLocalStore('vault-keepalive'),
  // 启动自动解锁可能跑在 hydrate 之前：先等文件对账，读到的才是文件事实源
  ready: async () => { if (!isLocalStoreHydrated()) await hydrateLocalStore() },
})

function nativeBound(): boolean {
  try { return localStorage.getItem(NATIVE_BOUND_KEY) === '1' } catch { return false }
}

const nativeBackend: KeychainBackend = {
  async get() {
    // 没写过条目时直接返回 null，避免启动时无谓地弹生物验证
    if (!nativeBound()) return null
    try {
      const { NativeBiometric } = await import('@capgo/capacitor-native-biometric')
      const c = await NativeBiometric.getCredentials({ server: NATIVE_SERVER })
      return c?.password || null
    } catch { return null }
  },
  async set(password) {
    try {
      const { NativeBiometric } = await import('@capgo/capacitor-native-biometric')
      await NativeBiometric.setCredentials({ username: 'master', password, server: NATIVE_SERVER })
      try { localStorage.setItem(NATIVE_BOUND_KEY, '1') } catch { /* 忽略 */ }
      return true
    } catch { return false }
  },
  async remove() {
    try { localStorage.removeItem(NATIVE_BOUND_KEY) } catch { /* 忽略 */ }
    try {
      const { NativeBiometric } = await import('@capgo/capacitor-native-biometric')
      await NativeBiometric.deleteCredentials({ server: NATIVE_SERVER })
    } catch { /* 忽略 */ }
  },
}

let backendOverride: KeychainBackend | null = null
/** 仅供单测/无头验证注入钥匙串替身 */
export function __setKeychainBackendForTest(b: KeychainBackend | null): void {
  backendOverride = b
}

function backend(): KeychainBackend | null {
  if (backendOverride) return backendOverride
  if (isDesktopApp()) return desktopBackend
  if (isNativeApp()) return nativeBackend
  return null
}

/** 把主密码存入本机托管副本（手动解锁成功后调用）。无通道/失败返回 false，不打扰用户 */
export async function keychainStoreMasterPassword(password: string): Promise<boolean> {
  const b = backend()
  if (!b || !password) return false
  return b.set(password)
}

/** 从本机托管副本读回主密码（不做校验）；无副本/无通道返回 null */
export async function keychainReadMasterPassword(): Promise<string | null> {
  const b = backend()
  if (!b) return null
  return b.get()
}

/** 删除本机托管副本（关开关/重置保险箱/副本失效时调用） */
export async function keychainDeleteMasterPassword(): Promise<void> {
  const b = backend()
  if (!b) return
  await b.remove()
}

/**
 * 启动自动解锁：开关开 + 保险箱已建 + 托管副本存在且能通过保险箱校验
 * → 返回主密码（调用方据此恢复 Key 使用能力，记 unlockKind='auto'）。
 * 任一不满足返回 null，静默回落手动解锁流程，不报错、不循环弹。
 * 保险箱已建但条目解不开（改过密码又没同步更新、导入了别台设备的备份等）
 * → 条目已失效，顺手删掉，避免每次启动白试。
 * 保险箱尚未建（云端材料可能稍后才到）时不删条目，留待材料齐后手动解锁刷新。
 */
export async function tryKeychainAutoUnlock(): Promise<string | null> {
  if (!keepUnlockedEnabled()) return null
  if (!isVaultInitialized()) return null
  const pwd = await keychainReadMasterPassword()
  if (!pwd) return null
  if (await verifyVault(pwd)) return pwd
  await keychainDeleteMasterPassword()
  return null
}

/**
 * 「保持解锁」开关变更的统一处理：
 * - 关：立即删除托管副本，之后回到重启需输密码。
 * - 开：只记偏好；副本在下次手动解锁成功时写入（若当前会话已手动解锁，
 *   调用方可顺手用会话密码立即补写）。
 */
export async function applyKeepUnlockedChange(on: boolean): Promise<void> {
  setKeepUnlockedPref(on)
  if (!on) await keychainDeleteMasterPassword()
}

/**
 * v0.1.518：按需取主密码的决策编排（工作台派活取 Key 用；Ethan 2026-11-28 定案：
 * 取 Key 时不许先把用户赶去 Key 页解锁再重派）。
 * 顺序：会话已有密码 → 直接用；没有 → 先静默重试一次托管副本自动恢复（与启动
 * 恢复同一条 tryKeychainAutoUnlock）；仍没有 → 由调用方原地弹解锁框，解锁成功
 * 续跑、用户取消才落「已取消」报错。本函数只做决策（可单测），接管会话与弹框
 * 由调用方按 via 分工：via='recovered' 时调用方把密码按 auto 态接管进会话；
 * via='prompt' 时弹框成功路径已按 manual 态完成接管（含「保持解锁」开时的
 * 托管副本写入，由 App 既有 effect 统一处理）。
 */
export type VaultPasswordResolution =
  | { status: 'ready'; pwd: string; via: 'session' | 'recovered' | 'prompt' }
  | { status: 'cancelled' }

/** 用户取消解锁后才落到任务卡上的如实说法（不许拿它当未解锁时的第一反应） */
export const VAULT_KEY_CANCELLED_ERROR = '已取消：保险箱没解锁，取不出绑定账户的 Key'

export async function resolveVaultPassword(current: string, deps: {
  recover: () => Promise<string | null>
  prompt: () => Promise<string | null>
}): Promise<VaultPasswordResolution> {
  if (current) return { status: 'ready', pwd: current, via: 'session' }
  const recovered = await deps.recover().catch(() => null)
  if (recovered) return { status: 'ready', pwd: recovered, via: 'recovered' }
  const prompted = await deps.prompt().catch(() => null)
  if (prompted) return { status: 'ready', pwd: prompted, via: 'prompt' }
  return { status: 'cancelled' }
}

/**
 * 改主密码成功后的托管副本生命周期：开关开则把副本换成新密码（下次启动用新
 * 密码自动解锁）；开关关则确保副本不存在。旧副本若留着，启动校验必然失败被
 * 清，这里主动同步更新，省去一次无谓的失败尝试。
 */
export async function refreshKeychainAfterPasswordChange(newPassword: string): Promise<void> {
  if (!keepUnlockedEnabled()) {
    await keychainDeleteMasterPassword()
    return
  }
  await keychainStoreMasterPassword(newPassword)
}
