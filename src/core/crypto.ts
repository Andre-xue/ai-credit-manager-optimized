// 本地密钥保险箱：WebCrypto PBKDF2 + AES-GCM。
// 主密码仅用于派生密钥，永不存储明文；密文仅存本地，绝不上传。

const SALT_KEY = 'acm.vault.salt'
const VERIFY_KEY = 'acm.vault.verify'
// v0.1.569（安全审计 LOW）：PBKDF2 迭代目标 600_000（210k 低于现行指引约 3 倍，
// 同步出去的密文被离线猜测时成本太低）。迭代次数决定派生密钥本身，校验记录
// 第 3 段起携带次数（旧记录只有 2 段 = LEGACY_ITERATIONS）；全仓所有派生都走
// getVaultIterations() 这一个入口，不许再写死次数。升级老保险箱不能只重写校验
// 记录——旧密文是旧次数密钥加密的，必须与全量重加密原子完成，见
// upgradeVaultIterations（由 App 在解锁成功后调用）。
const ITERATIONS = 600_000
/** v0.1.705（SEC-11）：新设/改密最短 12 位；只对新设与改密生效，存量短密码
 * 照常验证解锁（verifyVault 无长度门），不锁存量。同步/完整备份含密文+盐+
 * 校验记录可被离线猜测，长度是主要防线。 */
export const MASTER_PASSWORD_MIN_LENGTH = 12

export interface MasterPasswordStrength { ok: boolean; score: 0 | 1 | 2 | 3; label: string; hint: string }
/** 主密码强度提示（新设/改密界面用）：长度门槛 + 字符类别 + 常见弱模式降分 */
export function assessMasterPasswordStrength(password: string): MasterPasswordStrength {
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter(r => r.test(password)).length
  const weakPattern = /^(\d+|[a-z]+)$/i.test(password)
    || /^(password|qwerty|123456|abcdef)/i.test(password)
    || /(.)\1{3,}/.test(password)
  let score: 0 | 1 | 2 | 3 = 0
  if (password.length >= MASTER_PASSWORD_MIN_LENGTH) score = 1
  if (password.length >= 16 && classes >= 2 && !weakPattern) score = 2
  if (password.length >= 20 && classes >= 3 && !weakPattern) score = 3
  const label = ['太短', '可用', '较强', '强'][score]
  const hint = password.length < MASTER_PASSWORD_MIN_LENGTH
    ? `至少 ${MASTER_PASSWORD_MIN_LENGTH} 位（还差 ${MASTER_PASSWORD_MIN_LENGTH - password.length} 位）；同步与完整备份含密文，可被离线猜测，建议用长短语`
    : score <= 1 ? '已达最短长度；更长、混合大小写/数字/符号更抗离线猜测' : '长度与混合度较好，请妥善保存、勿与其他网站共用'
  return { ok: password.length >= MASTER_PASSWORD_MIN_LENGTH, score, label, hint }
}
const LEGACY_ITERATIONS = 210_000

const enc = new TextEncoder()
const dec = new TextDecoder()

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s)
}

function fromBase64(b64: string): ArrayBuffer {
  const s = atob(b64)
  const bytes = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i)
  return bytes.buffer
}

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/**
 * 当前保险箱的 PBKDF2 迭代次数（唯一的次数来源）：读校验记录第 3 段；
 * 旧格式记录（2 段、无次数）按 LEGACY_ITERATIONS；无记录（未初始化）返回目标值。
 */
export function getVaultIterations(): number {
  const verify = localStorage.getItem(VERIFY_KEY)
  if (!verify) return ITERATIONS
  const n = Number(verify.split(':')[2])
  return Number.isFinite(n) && n >= 10_000 ? Math.floor(n) : LEGACY_ITERATIONS
}

/** 以指定次数派生密钥并写校验记录（格式：iv:cipher:iterations）。 */
async function writeVerifyRecord(password: string, salt: Uint8Array, iterations: number): Promise<void> {
  const key = await deriveKey(password, salt, iterations)
  const verifyIv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: verifyIv as BufferSource }, key, enc.encode('acm-verify'))
  localStorage.setItem(VERIFY_KEY, toBase64(verifyIv.buffer) + ':' + toBase64(cipher) + ':' + String(iterations))
}

export function isVaultInitialized(): boolean {
  return !!localStorage.getItem(VERIFY_KEY)
}

/** 首次设置主密码。校验位用于 subsequent 验证，但不能反推密码。 */
export async function initVault(password: string): Promise<void> {
  if (!assessMasterPasswordStrength(password).ok) throw new Error(`主密码至少 ${MASTER_PASSWORD_MIN_LENGTH} 位（云同步与完整备份含密文，可被离线猜测，建议用长短语）`)
  const salt = crypto.getRandomValues(new Uint8Array(16))
  localStorage.setItem(SALT_KEY, toBase64(salt.buffer))
  await writeVerifyRecord(password, salt, ITERATIONS)
}

export async function verifyVault(password: string): Promise<boolean> {
  const saltB64 = localStorage.getItem(SALT_KEY)
  const verify = localStorage.getItem(VERIFY_KEY)
  if (!saltB64 || !verify) return false
  try {
    const [ivB64, cipherB64] = verify.split(':')
    const key = await deriveKey(password, new Uint8Array(fromBase64(saltB64)), getVaultIterations())
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(fromBase64(ivB64)) as BufferSource },
      key,
      fromBase64(cipherB64),
    )
    return dec.decode(plain) === 'acm-verify'
  } catch {
    return false
  }
}

export async function encryptSecret(plaintext: string, password: string): Promise<string> {
  const saltB64 = localStorage.getItem(SALT_KEY)
  if (!saltB64) throw new Error('保险箱未初始化')
  const key = await deriveKey(password, new Uint8Array(fromBase64(saltB64)), getVaultIterations())
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, enc.encode(plaintext))
  return toBase64(iv.buffer) + ':' + toBase64(cipher)
}

export async function decryptSecret(ciphertext: string, password: string): Promise<string> {
  const saltB64 = localStorage.getItem(SALT_KEY)
  if (!saltB64) throw new Error('保险箱未初始化')
  const [ivB64, cipherB64] = ciphertext.split(':')
  const key = await deriveKey(password, new Uint8Array(fromBase64(saltB64)), getVaultIterations())
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(fromBase64(ivB64)) as BufferSource },
    key,
    fromBase64(cipherB64),
  )
  return dec.decode(plain)
}

/** 仅用于展示的指纹：取原文前 4 后 4，中间打码，不可逆推完整 key */
export function fingerprint(secret: string): string {
  const s = secret.trim()
  if (s.length <= 8) return '••••'
  return `${s.slice(0, 4)}····${s.slice(-4)}`
}

/**
 * 修改主密码：验证旧密码 → 用旧密码解密所有密文 → 重置保险箱 → 用新密码重新加密。
 * 返回重新加密后的密文数组（顺序与输入一致）；若旧密码错误抛出错误，不改动任何数据。
 */
export async function changeMasterPassword(
  oldPassword: string,
  newPassword: string,
  ciphertexts: string[],
): Promise<string[]> {
  if (!assessMasterPasswordStrength(newPassword).ok) throw new Error(`新密码至少 ${MASTER_PASSWORD_MIN_LENGTH} 位（云同步与完整备份含密文，可被离线猜测，建议用长短语）`)
  if (!(await verifyVault(oldPassword))) throw new Error('原主密码错误')

  // 先用旧密码解密全部（失败则中止，不改动保险箱）
  const plains: string[] = []
  for (const c of ciphertexts) {
    plains.push(await decryptSecret(c, oldPassword))
  }

  // 生成新盐，全程在内存中用「新盐 + 新密码」加密。必须在写入 localStorage 之前
  // 完成全部加密，否则中途抛错会让保险箱处于新盐、密钥仍是旧密文的半重置状态。
  const newSalt = crypto.getRandomValues(new Uint8Array(16))
  const newKey = await deriveKey(newPassword, newSalt, ITERATIONS)
  const result: string[] = []
  for (const p of plains) {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, newKey, enc.encode(p))
    result.push(toBase64(iv.buffer) + ':' + toBase64(cipher))
  }

  // 全部加密成功后，才原子性写入新盐与新校验位（切换保险箱到新密码，新记录带 600k 次数）。
  localStorage.setItem(SALT_KEY, toBase64(newSalt.buffer))
  await writeVerifyRecord(newPassword, newSalt, ITERATIONS)
  return result
}

/** 老保险箱的迭代次数是否低于当前目标（升级判定；未初始化不算）。 */
export function vaultNeedsIterationUpgrade(): boolean {
  return isVaultInitialized() && getVaultIterations() < ITERATIONS
}

/**
 * 迭代次数升级（v0.1.569）：与 changeMasterPassword 同构——先按记录次数解开全部
 * 密文（任一失败即中止、保险箱原样不动），再以 ITERATIONS 派生的密钥在内存中
 * 重加密，全部成功后最后才重写校验记录（盐不变、密码不变、次数升到 600k）。
 * 校验记录绝不能先于密文单独升级：那会让全部旧密文瞬间解不开。
 * 返回重加密后的密文（顺序与输入一致），由调用方写回账户；已达标时原样返回。
 */
export async function upgradeVaultIterations(password: string, ciphertexts: string[]): Promise<string[]> {
  if (getVaultIterations() >= ITERATIONS) return ciphertexts
  if (!(await verifyVault(password))) throw new Error('主密码错误')
  const saltB64 = localStorage.getItem(SALT_KEY)
  if (!saltB64) throw new Error('保险箱未初始化')
  const salt = new Uint8Array(fromBase64(saltB64))
  const plains: string[] = []
  for (const c of ciphertexts) {
    plains.push(await decryptSecret(c, password))
  }
  const newKey = await deriveKey(password, salt, ITERATIONS)
  const result: string[] = []
  for (const p of plains) {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, newKey, enc.encode(p))
    result.push(toBase64(iv.buffer) + ':' + toBase64(cipher))
  }
  await writeVerifyRecord(password, salt, ITERATIONS)
  return result
}

const BIOMETRIC_PWD_KEY = 'acm.vault.bioPwd'

// ---- 指纹解锁的主密码副本（v0.1.569 改设备密钥加密；安全审计 MEDIUM） ----
// 此前是 base64 + 字符串反转的混淆裸存：能读 localStorage 就能还原主密码，
// 进而解开全部保险箱密文。现改走 deviceKey 设备密钥加密（L1. 密文，与 WebDAV
// passcode、TTS 代理密钥同机制，见 deviceKey.ts），仍只存本机、绝不进同步/备份。
// deviceKey 加解密是异步的，而全仓有大量同步读点（各页 `getBiometricPassword()
// || sessionPwd`），故保留同步读 API：解密结果缓存在模块内存里，
// loadBiometricPassword() 负责异步载入与存量迁移（App 启动时预热、指纹解锁
// 主流程直接 await 它）；同步读在缓存未就绪时，旧混淆格式可同步解出（纯字符串
// 运算）并触发异步迁移重存，L1 密文则触发载入、本次先返回 null。
// crypto 与 deviceKey 互相引用（deviceKey 解旧保险箱密文要调 decryptSecret），
// 这里动态 import deviceKey 避免静态循环依赖（biometric.ts 同款处理）。

let bioPwdCache: string | null | undefined = undefined // undefined = 未载入
let bioPwdLoading: Promise<string | null> | null = null

/** 旧混淆格式（base64 + 反转）的同步解码；解不出返回 null。旧值不含 '.'，与 L1. 前缀可机械区分。 */
function decodeLegacyBiometricPassword(raw: string): string | null {
  try { return decodeURIComponent(escape(atob(raw).split('').reverse().join(''))) } catch { return null }
}

async function storeBiometricCipher(password: string): Promise<void> {
  const { encryptLocalSecret } = await import('./deviceKey')
  localStorage.setItem(BIOMETRIC_PWD_KEY, await encryptLocalSecret(password))
}

/**
 * 保存指纹解锁副本（设备密钥加密）。缓存先行同步更新，紧随其后的同步读立刻
 * 可见新值；落盘加密失败不阻断解锁主流程（本会话缓存仍可用），不静默声称已存。
 */
export async function saveBiometricPassword(password: string): Promise<void> {
  bioPwdCache = password
  try { await storeBiometricCipher(password) } catch { /* 落盘失败不打扰主流程 */ }
}

/**
 * 异步载入指纹解锁副本（指纹解锁主流程与启动预热用，返回确切结果）：
 * - L1 密文 → deviceKey 解密；解不开（设备密钥丢失等）→ 清除副本并返回 null；
 * - 旧混淆格式 → 旧法解出后立即以 deviceKey 重存（无感迁移）；解出失败 → 清除并返回 null。
 */
export function loadBiometricPassword(): Promise<string | null> {
  if (bioPwdCache !== undefined) return Promise.resolve(bioPwdCache)
  if (bioPwdLoading) return bioPwdLoading
  bioPwdLoading = (async () => {
    try {
      let raw: string | null = null
      try { raw = localStorage.getItem(BIOMETRIC_PWD_KEY) } catch { /* ignore */ }
      if (!raw) { bioPwdCache = null; return null }
      const { isLocalCipher, decryptLocalSecret } = await import('./deviceKey')
      if (isLocalCipher(raw)) {
        try { bioPwdCache = (await decryptLocalSecret(raw)) || null }
        catch { clearBiometricPassword(); return null }
        return bioPwdCache
      }
      const plain = decodeLegacyBiometricPassword(raw)
      if (plain == null) { clearBiometricPassword(); return null }
      bioPwdCache = plain
      try { await storeBiometricCipher(plain) } catch {
        // 705（SEC-21）：启动强制迁移——重存失败也删旧混淆字段，不让可逆
        // 副本继续留在存储里；本会话缓存仍可用，下次手动解锁会重建 L1 副本，
        // 保险箱本身不受影响（不锁人）。
        try { if (localStorage.getItem(BIOMETRIC_PWD_KEY) === raw) localStorage.removeItem(BIOMETRIC_PWD_KEY) } catch { /* ignore */ }
      }
      return plain
    } catch {
      bioPwdCache = null
      return null
    } finally {
      bioPwdLoading = null
    }
  })()
  return bioPwdLoading
}

/**
 * 同步读副本（各页面的兜底密码源，签名不变）：缓存已载入直接返回；未载入时
 * 旧混淆格式同步解出并触发异步迁移重存，L1 密文触发异步载入、本次返回 null。
 */
export function getBiometricPassword(): string | null {
  if (bioPwdCache !== undefined) return bioPwdCache
  let raw: string | null = null
  try { raw = localStorage.getItem(BIOMETRIC_PWD_KEY) } catch { /* ignore */ }
  if (!raw) { bioPwdCache = null; return null }
  if (raw.startsWith('L1.')) { void loadBiometricPassword(); return null } // 'L1.' = deviceKey.LOCAL_CIPHER_PREFIX
  const plain = decodeLegacyBiometricPassword(raw)
  if (plain == null) { clearBiometricPassword(); return null }
  bioPwdCache = plain
  void (async () => {
    // 迁移重存：仅当存储里仍是刚解出的那份旧值时才写，避免盖掉并发的新保存
    try { if (localStorage.getItem(BIOMETRIC_PWD_KEY) === raw) await storeBiometricCipher(plain) } catch {
      // SEC-21：迁移重存失败同样删旧混淆字段（本会话缓存保留，见 load 路径）
      try { if (localStorage.getItem(BIOMETRIC_PWD_KEY) === raw) localStorage.removeItem(BIOMETRIC_PWD_KEY) } catch { /* ignore */ }
    }
  })()
  return plain
}

export function clearBiometricPassword(): void {
  bioPwdCache = null
  try { localStorage.removeItem(BIOMETRIC_PWD_KEY) } catch { /* ignore */ }
}

/** 仅供单测：把副本缓存复位到未载入（模拟新进程冷启动读存量存储） */
export function __resetBiometricCacheForTest(): void {
  bioPwdCache = undefined
  bioPwdLoading = null
}

/** 修改主密码时同步更新指纹模式的存储 */
export function resetVault(): void {
  localStorage.removeItem(SALT_KEY)
  localStorage.removeItem(VERIFY_KEY)
  clearBiometricPassword()
}

/**
 * 保险箱同步材料：仅盐 + 校验位，用于跨设备解密同一批密钥密文。
 * 安全约束：**主密码凭据（含生物解锁用的设备密钥加密副本）绝不进入同步/备份**——
 * 它是可还原的主密码副本，一旦上传云端或写入备份，保险箱即形同虚设。
 * 生物解锁是本机便利功能，各设备各自在本机设置，不跨设备同步。
 */
export interface VaultSyncMaterial {
  salt: string | null
  verify: string | null
  /** 仅为兼容读取旧备份/旧云端数据而保留；导出时永远为 null，应用时忽略 */
  biometricPwd?: string | null
}

export function getVaultSyncMaterial(): VaultSyncMaterial {
  return {
    salt: localStorage.getItem(SALT_KEY),
    verify: localStorage.getItem(VERIFY_KEY),
    biometricPwd: null,
  }
}

/** 应用来自云端/备份的保险箱材料。仅还原盐与校验位；主密码凭据始终忽略。 */
export function applyVaultSyncMaterial(m: VaultSyncMaterial): void {
  if (m.salt) localStorage.setItem(SALT_KEY, m.salt)
  if (m.verify) localStorage.setItem(VERIFY_KEY, m.verify)
  // 不还原 biometricPwd：旧数据里的可还原主密码副本一律丢弃
}
