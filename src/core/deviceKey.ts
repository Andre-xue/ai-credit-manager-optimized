import { decryptSecret } from './crypto'
import { isDesktopApp } from './openExternal'

/**
 * 设备本地密钥加密（v0.1.470）：运营凭据（Epic 设备授权、签到凭据、邮箱凭据、
 * 账号池凭据、TMDB Key 等）不再用保险箱主密码加密，改用一把只存在本机的
 * 随机密钥加密——功能不再被保险箱解锁门槛拦住。
 *
 * 口径（Ethan 2026-11-27 定案）：只有 API Key 管理里「查看 Key 明文」与
 * 「删除 Key 数据」两处继续用主密码/指纹解锁；API Key 本身仍是主密码加密、
 * 仍进云同步，本模块绝不碰账户 Key。
 *
 * 安全边界（已向 Ethan 明示并接受）：本地密钥与密文同在本机，能以本机用户
 * 身份读文件/存储的人就能解开——它防的是密文被单独捡走/同步泄露，不防能
 * 操作这台电脑的人。运营凭据一律只存本机、绝不进云同步/备份。
 *
 * v0.1.705（SEC-06）：桌面端设备密钥不再放 localStorage，改存
 * ~/.ai-credit-manager/local-store/device-key.json（Rust local_store_write
 * 落盘 0600、目录 0700），与密文分开存放；存量 localStorage 密钥首次使用
 * 时原样迁入文件后删 localStorage 副本（密钥不变，存量 L1 密文照常解）。
 * 不进系统钥匙串：525 定案——自签证书更新后系统按签名当新 App，读旧条目
 * 必弹「输入钥匙串 login 的密码」窗且无「始终允许」，绝不引入系统密码窗。
 * 网页/移动端无此文件层，仍在 WebView localStorage（移动端靠系统沙盒），
 * 边界在设置界面与 README 明示。
 * v0.1.706（BUG-03）：设备密钥进恢复镜像（桌面镜像文件 0600 与
 * device-key.json 同级、安卓 Preferences 应用私有），WebView 存储被清
 * 后镜像恢复密钥、存量 L1 照常解；密钥与镜像都丢而密文还在时绝不
 * 静默生成新密钥，抛 DEVICE_KEY_MISSING 明示重新登录，用户确认才重置。
 *
 * 密文格式：新格式带 `L1.` 前缀（`L1.<iv b64>:<cipher b64>`），与保险箱旧
 * 格式（无前缀的 `<iv>:<cipher>`）可机械区分，迁移逻辑据此判定。
 */

const DEVICE_KEY_KEY = 'acm.device.key.v1'
/** 706 BUG-03：设备密钥进恢复镜像时用的键名（桌面镜像文件 0600 / 安卓
 * Preferences 应用私有存储；桌面恢复时写回 local-store/device-key.json，
 * 不落 localStorage）。 */
export const DEVICE_KEY_STORAGE_KEY = DEVICE_KEY_KEY
export const LOCAL_CIPHER_PREFIX = 'L1.'

/** 706 BUG-03：设备密钥缺失但存量 L1 密文还在时抛此错，绝不静默生成
 * 新密钥（新密钥解不开存量凭据，静默生成等于把「需重新登录」伪装成
 * 凭据失效）。界面据 code 明示重新登录，用户确认后才重置新密钥。 */
export const DEVICE_KEY_MISSING = 'DEVICE_KEY_MISSING'
export function deviceKeyMissingError(): Error {
  const e = new Error('设备密钥缺失，存量登录凭据无法解密，需要重新登录各账号（确认重置设备密钥后重新登录）')
  ;(e as Error & { code?: string }).code = DEVICE_KEY_MISSING
  return e
}
export function isDeviceKeyMissingError(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { code?: string }).code === DEVICE_KEY_MISSING
}

/** 可能含 L1 运营凭据密文的本机键（706 BUG-03 孤儿密文探测清单） */
export const LOCAL_CIPHER_STORAGE_KEYS = [
  'acm.tokenpool.v1', 'acm.marvispool.v1', 'acm.autoclawpool.v1',
  'acm.mmpool.v1', 'acm.wbpool.v1', 'acm.checkin.creds.v1',
  'acm.mail.accounts.v1', 'acm.mail.oauthClients.v1',
  'acm.vault.bioPwd', 'acm.vault.keepAliveCopy.v1',
  'acm.volc.config.v1', 'acm.tts.provider.config', 'acm.tts.proxySecret.v1',
  'acm.webdav.config.v1', 'acm.icloudsync.v1', 'acm.account.session.v1',
  'acm.steam.account.v1', 'acm.freegames.epic.v1', 'acm.watch.tmdb.v1',
  'acm.remote.mac.v1', 'acm.remote.phone.v1',
  // v0.1.707（SEC-09/17/18）：远程桌面密码、网关令牌、邮件缓存改 L1 加密
  'acm.remoteDesktop.self.v1', 'acm.gateway.token.v1',
  'acm.mail.cache.v1', 'acm.mail.bodies.v1',
] as const

const LOCAL_CIPHER_RE = /L1\.[A-Za-z0-9+/=_-]{8,}:/

/** 本机是否还有解不开的存量 L1 密文（设备密钥缺失时据此拒绝静默生成） */
export function hasOrphanLocalCiphertext(
  getItem: (key: string) => string | null = (k) => { try { return localStorage.getItem(k) } catch { return null } },
): boolean {
  for (const k of LOCAL_CIPHER_STORAGE_KEYS) {
    const v = getItem(k)
    if (v && LOCAL_CIPHER_RE.test(v)) return true
  }
  return false
}

const enc = new TextEncoder()
const dec = new TextDecoder()

function toBase64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s)
}

function fromBase64(b64: string): Uint8Array {
  const s = atob(b64)
  const bytes = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i)
  return bytes
}

let deviceKeyPromise: Promise<CryptoKey> | null = null

function isValidRawKey(raw: string | null): raw is string {
  if (!raw) return false
  try { return fromBase64(raw).length === 32 } catch { return false }
}

export interface DeviceKeyStoreDeps {
  /** 桌面文件层读（null=文件不存在）；抛错=读失败，与不存在严格区分 */
  readFile: () => Promise<string | null>
  writeFile: (raw: string) => Promise<void>
  readLocal: () => string | null
  writeLocal: (raw: string) => void
  removeLocal: () => void
  generate: () => string
  /** 706 BUG-03：存量 L1 密文还在时返回 true——此时绝不生成新密钥，
   * 抛 DEVICE_KEY_MISSING 明示重新登录（用户确认重置走 resetDeviceKeyExplicit） */
  hasOrphanCiphertext?: () => boolean
}

/**
 * 设备密钥材料解析（705，可单测）：文件层优先；存量 localStorage 密钥原样
 * 迁入文件后删本地副本；都没有才生成并写文件（写失败回落 localStorage，
 * 不让功能因文件层故障不可用，但留痕）。
 * 文件读失败且无本地副本时抛错、绝不生成新密钥——那会让存量 L1 密文
 * （含保持解锁托管副本）永久解不开；调用方下次重试。
 */
export async function resolveDeviceKeyMaterial(deps: DeviceKeyStoreDeps): Promise<string> {
  let fileRaw: string | null
  try { fileRaw = await deps.readFile() } catch (e) {
    const local = deps.readLocal()
    if (isValidRawKey(local)) return local
    throw e instanceof Error ? e : new Error('设备密钥文件读取失败')
  }
  if (isValidRawKey(fileRaw)) {
    if (deps.readLocal() != null) deps.removeLocal()
    return fileRaw
  }
  const local = deps.readLocal()
  if (isValidRawKey(local)) {
    try { await deps.writeFile(local); deps.removeLocal() }
    catch { /* 迁入失败先继续用本地副本，下次启动再迁，不阻断 */ }
    return local
  }
  if (deps.hasOrphanCiphertext?.()) throw deviceKeyMissingError()
  const raw = deps.generate()
  try {
    await deps.writeFile(raw)
    // 多窗口同时首启生成竞态：回读文件，若另一窗口的密钥已落盘则以文件为准，
    // 避免本窗口缓存一把与文件不同的密钥、写出日后解不开的密文
    const back = await deps.readFile().catch(() => null)
    if (isValidRawKey(back) && back !== raw) return back
  } catch {
    console.warn('[deviceKey] 设备密钥文件写入失败，回落 localStorage（权限边界见 deviceKey.ts 头注）')
    try { deps.writeLocal(raw) } catch { /* 存不下也先用内存里的这把 */ }
  }
  return raw
}

function desktopInvoke(): (<T>(cmd: string, args?: Record<string, unknown>) => Promise<T>) | null {
  if (!isDesktopApp()) return null
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T> } }
  return w.__TAURI_INTERNALS__?.invoke ?? null
}

/** 取（或首次生成）设备密钥。桌面存 0600 文件、其余存 localStorage，永不导出。 */
function getDeviceKey(): Promise<CryptoKey> {
  if (!deviceKeyPromise) {
    deviceKeyPromise = (async () => {
      const inv = desktopInvoke()
      let raw: string
      if (inv) {
        raw = await resolveDeviceKeyMaterial({
          readFile: () => inv<string | null>('local_store_read', { name: 'device-key' }),
          writeFile: async (v) => { await inv('local_store_write', { name: 'device-key', content: v }) },
          readLocal: () => { try { return localStorage.getItem(DEVICE_KEY_KEY) } catch { return null } },
          writeLocal: (v) => localStorage.setItem(DEVICE_KEY_KEY, v),
          removeLocal: () => { try { localStorage.removeItem(DEVICE_KEY_KEY) } catch { /* ignore */ } },
          generate: () => toBase64(crypto.getRandomValues(new Uint8Array(32))),
          hasOrphanCiphertext: () => hasOrphanLocalCiphertext(),
        })
      } else {
        const existing = (() => { try { return localStorage.getItem(DEVICE_KEY_KEY) } catch { return null } })()
        if (isValidRawKey(existing)) {
          raw = existing
        } else {
          // 706 BUG-03：此前密钥缺失/损坏时静默生成新密钥，存量 L1 凭据
          // 全部解不开还伪装成凭据失效。存量密文还在就抛错明示重新登录，
          // 用户确认重置（resetDeviceKeyExplicit）后才生成。
          if (hasOrphanLocalCiphertext()) throw deviceKeyMissingError()
          raw = toBase64(crypto.getRandomValues(new Uint8Array(32)))
          try { localStorage.setItem(DEVICE_KEY_KEY, raw) } catch { /* 存不下也先用内存里的这把 */ }
        }
      }
      return crypto.subtle.importKey('raw', fromBase64(raw) as BufferSource, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    })()
    // 解析失败不缓存坏 promise，下次调用重试（文件层恢复后可自愈）
    deviceKeyPromise.catch(() => { deviceKeyPromise = null })
  }
  return deviceKeyPromise
}

/**
 * 706 BUG-03 镜像备份用：读当前设备密钥材料（桌面读 0600 文件、其余读
 * localStorage），没有/损坏返回 null。不触发生成。
 */
export async function peekDeviceKeyMaterial(): Promise<string | null> {
  const inv = desktopInvoke()
  let readError: unknown = null
  if (inv) {
    try {
      const fileRaw = await inv<string | null>('local_store_read', { name: 'device-key' })
      if (isValidRawKey(fileRaw)) return fileRaw
    } catch (e) { readError = e }
  }
  try {
    const local = localStorage.getItem(DEVICE_KEY_KEY)
    if (isValidRawKey(local)) return local
  } catch { /* ignore */ }
  // 文件读失败与文件不存在严格区分：读失败抛错，调用方不得据此判缺失/重置
  if (readError) throw readError instanceof Error ? readError : new Error('设备密钥文件读取失败')
  return null
}

/**
 * 706 BUG-03 镜像恢复用：把镜像里的设备密钥写回本机（桌面写 0600 文件、
 * 其余写 localStorage）。本机已有有效密钥时绝不覆盖（覆盖会让现有 L1
 * 密文解不开）；镜像材料无效返回 false。
 */
export async function restoreDeviceKeyMaterial(raw: string): Promise<boolean> {
  if (!isValidRawKey(raw)) return false
  const current = await peekDeviceKeyMaterial()
  if (current) return current === raw
  const inv = desktopInvoke()
  if (inv) {
    await inv('local_store_write', { name: 'device-key', content: raw })
    try { localStorage.removeItem(DEVICE_KEY_KEY) } catch { /* ignore */ }
  } else {
    localStorage.setItem(DEVICE_KEY_KEY, raw)
  }
  deviceKeyPromise = null
  return true
}

/**
 * 706 BUG-03 用户确认重置：设备密钥已丢失、存量 L1 凭据解不开时，
 * 用户在界面确认「重置并重新登录」后才生成新密钥。旧密文仍解不开，
 * 各账号重新登录后以新密钥重存。
 */
export async function resetDeviceKeyExplicit(): Promise<void> {
  const raw = toBase64(crypto.getRandomValues(new Uint8Array(32)))
  const inv = desktopInvoke()
  if (inv) {
    await inv('local_store_write', { name: 'device-key', content: raw })
    try { localStorage.removeItem(DEVICE_KEY_KEY) } catch { /* ignore */ }
  } else {
    localStorage.setItem(DEVICE_KEY_KEY, raw)
  }
  deviceKeyPromise = null
}

/** 本地密钥加密（运营凭据专用）。 */
export async function encryptLocalSecret(plaintext: string): Promise<string> {
  const key = await getDeviceKey()
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, enc.encode(plaintext))
  return LOCAL_CIPHER_PREFIX + toBase64(iv) + ':' + toBase64(cipher)
}

/** 本地密钥解密；输入不是 L1 格式时抛错。 */
export async function decryptLocalSecret(ciphertext: string): Promise<string> {
  if (!isLocalCipher(ciphertext)) throw new Error('不是本地密钥密文')
  const [ivB64, cipherB64] = ciphertext.slice(LOCAL_CIPHER_PREFIX.length).split(':')
  const key = await getDeviceKey()
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(ivB64) as BufferSource },
    key,
    fromBase64(cipherB64) as BufferSource,
  )
  return dec.decode(plain)
}

export function isLocalCipher(v: unknown): v is string {
  return typeof v === 'string' && v.startsWith(LOCAL_CIPHER_PREFIX)
}

/** 是否为保险箱旧格式密文（无 L1 前缀、形如 iv:cipher）。空值不算。 */
export function isLegacyCipher(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0) return false
  if (v.startsWith(LOCAL_CIPHER_PREFIX)) return false
  return v.includes(':')
}

/**
 * 统一解密入口（运营凭据各存储共用）：
 * - L1 本地密文 → 本地密钥解，不需要主密码；
 * - 旧格式 → 有 pwd 时用主密码解（调用方负责随后回写为本地密文完成迁移）；
 *   没 pwd 时抛 LEGACY_CRED_LOCKED 错误，界面据此提示「一次性迁移解锁」。
 */
export const LEGACY_CRED_LOCKED = 'LEGACY_CRED_LOCKED'

export async function decryptStoredSecret(ciphertext: string, pwd?: string): Promise<string> {
  if (isLocalCipher(ciphertext)) return decryptLocalSecret(ciphertext)
  if (pwd) return decryptSecret(ciphertext, pwd)
  const e = new Error('这份凭据还是旧版加密，需要解锁一次完成迁移，之后不再需要密码')
  ;(e as Error & { code?: string }).code = LEGACY_CRED_LOCKED
  throw e
}

export function isLegacyLockedError(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { code?: string }).code === LEGACY_CRED_LOCKED
}

/**
 * 把一份旧格式密文迁成本地密文：已是本地格式返回 null（无需迁移）；
 * 旧格式用主密码解开再本地加密返回新密文；密码不对抛错（调用方计数失败）。
 */
export async function migrateCipherValue(ciphertext: string, pwd: string): Promise<string | null> {
  if (!isLegacyCipher(ciphertext)) return null
  const plain = await decryptSecret(ciphertext, pwd)
  return encryptLocalSecret(plain)
}
