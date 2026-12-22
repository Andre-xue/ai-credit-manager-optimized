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
 *
 * 密文格式：新格式带 `L1.` 前缀（`L1.<iv b64>:<cipher b64>`），与保险箱旧
 * 格式（无前缀的 `<iv>:<cipher>`）可机械区分，迁移逻辑据此判定。
 */

const DEVICE_KEY_KEY = 'acm.device.key.v1'
export const LOCAL_CIPHER_PREFIX = 'L1.'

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
        })
      } else {
        const existing = (() => { try { return localStorage.getItem(DEVICE_KEY_KEY) } catch { return null } })()
        raw = isValidRawKey(existing) ? existing : toBase64(crypto.getRandomValues(new Uint8Array(32)))
        if (raw !== existing) { try { localStorage.setItem(DEVICE_KEY_KEY, raw) } catch { /* 存不下也先用内存里的这把 */ } }
      }
      return crypto.subtle.importKey('raw', fromBase64(raw) as BufferSource, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    })()
    // 解析失败不缓存坏 promise，下次调用重试（文件层恢复后可自愈）
    deviceKeyPromise.catch(() => { deviceKeyPromise = null })
  }
  return deviceKeyPromise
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
