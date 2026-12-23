import { initVault, encryptSecret } from './crypto'
import {
  encryptLocalSecret,
  decryptLocalSecret,
  isLocalCipher,
  isLegacyCipher,
  decryptStoredSecret,
  migrateCipherValue,
  isLegacyLockedError,
  LOCAL_CIPHER_PREFIX,
} from './deviceKey'
import { webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
} from 'vitest'

// Node 环境 polyfill：WebCrypto + localStorage
beforeAll(() => {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
  if (!(globalThis as unknown as Record<string, unknown>).localStorage) {
    const m = new Map<string, string>()
    ;(globalThis as unknown as Record<string, unknown>).localStorage = {
      getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
      setItem: (k: string, v: string) => { m.set(k, v) },
      removeItem: (k: string) => { m.delete(k) },
      clear: () => m.clear(),
    }
  }
})



const PWD = 'test1234test'

beforeEach(() => { localStorage.clear() })

describe('deviceKey 设备本地密钥加密 (v0.1.470)', () => {
  it('本地密文带 L1. 前缀，无需任何密码即可解开', async () => {
    const c = await encryptLocalSecret('{"token":"abc"}')
    expect(c.startsWith(LOCAL_CIPHER_PREFIX)).toBe(true)
    expect(isLocalCipher(c)).toBe(true)
    expect(isLegacyCipher(c)).toBe(false)
    expect(await decryptLocalSecret(c)).toBe('{"token":"abc"}')
    expect(await decryptStoredSecret(c)).toBe('{"token":"abc"}')
  })

  it('设备密钥只生成一次并复用（换密钥会让旧密文解不开）', async () => {
    const c1 = await encryptLocalSecret('one')
    const key1 = localStorage.getItem('acm.device.key.v1')
    const c2 = await encryptLocalSecret('two')
    expect(localStorage.getItem('acm.device.key.v1')).toBe(key1)
    expect(await decryptLocalSecret(c1)).toBe('one')
    expect(await decryptLocalSecret(c2)).toBe('two')
  })

  it('旧格式（主密码）密文：给对密码能解开，不给密码抛 LEGACY_CRED_LOCKED', async () => {
    await initVault(PWD)
    const legacy = await encryptSecret('{"token":"old"}', PWD)
    expect(isLegacyCipher(legacy)).toBe(true)
    expect(await decryptStoredSecret(legacy, PWD)).toBe('{"token":"old"}')
    await expect(decryptStoredSecret(legacy)).rejects.toSatisfy(isLegacyLockedError)
    // 密码不对：AES-GCM 解不开直接抛底层错误（不是 LEGACY_CRED_LOCKED）
    const wrongErr = await decryptStoredSecret(legacy, 'wrong-pwd').catch(e => e)
    expect(wrongErr).toBeInstanceOf(Error)
    expect(isLegacyLockedError(wrongErr)).toBe(false)
  })

  it('migrateCipherValue：旧密文换成本地密文且内容不变；本地密文与错密码返回 null', async () => {
    await initVault(PWD)
    const legacy = await encryptSecret('secret-value', PWD)
    const migrated = await migrateCipherValue(legacy, PWD)
    expect(migrated).not.toBeNull()
    expect(isLocalCipher(migrated)).toBe(true)
    expect(await decryptStoredSecret(migrated!)).toBe('secret-value')
    // 已是本地密文：无需迁移
    expect(await migrateCipherValue(migrated!, PWD)).toBeNull()
    // 密码不对：抛错（调用方捕获后跳过并保留旧密文）
    await expect(migrateCipherValue(legacy, 'wrong-pwd')).rejects.toThrow()
  })

  it('本地密文被篡改后解不开（AES-GCM 完整性）', async () => {
    const c = await encryptLocalSecret('integrity')
    const tampered = c.slice(0, -4) + (c.endsWith('AAAA') ? 'BBBB' : 'AAAA')
    await expect(decryptLocalSecret(tampered)).rejects.toThrow()
  })
})

// ===== 合并自 keychain692.test.ts（断言不变）=====
{
// 692 回归守卫：Ethan 真机截图，WPS 灵犀登录窗每次弹系统钥匙串密码窗
// 「AI 魔方想要访问你的钥匙串中的密钥 AI 魔方 WebCrypto Master Key」。
// 根因：灵犀登录页把 WebCrypto 密钥存 IndexedDB，WebKit 用钥匙串主密钥
// 包裹；此前登录窗 incognito 无痕存储关窗即丢 IndexedDB，每次登录页面
// 重新生成并存密钥、每次读钥匙串主密钥。App 自身不把密钥存 IndexedDB
// （deviceKey 材料在 localStorage，importKey 仅内存）。
// 修复：macOS 登录/授权窗每平台专用持久 data store（IndexedDB 跨登录
// 保留），开窗先清 cookie 再导航登录页保多账号；非 macOS 保持 incognito。
// 不许 IndexedDB 拦截/钥匙串绕过注入。
const rust = readFileSync(new URL('../../desktop/src-tauri/src/lib.rs', import.meta.url), 'utf8')
const deviceKey = readFileSync(new URL('./deviceKey.ts', import.meta.url), 'utf8')

describe('692 钥匙串密码窗根除', () => {
  it('签到登录窗与 OAuth 窗 macOS 用专用持久 data store，非 macOS incognito', () => {
    expect(rust).toContain('fn login_data_store_id(key: &str) -> [u8; 16]')
    // 700 口径更新：有账号槽位走每账号 store，灵犀/无槽位回落 692 平台 store
    expect(rust).toContain('account_data_store_id(&platform, slot)')
    expect(rust).toContain('Some(slot) if platform != "lingxi"')
    expect(rust).toContain('_ => login_data_store_id(&platform)')
    expect(rust).toContain('builder.data_store_identifier(login_data_store_id("oauth"))')
    expect(rust).toContain('#[cfg(target_os = "macos")]')
    expect(rust).toContain('#[cfg(not(target_os = "macos"))]')
    // 每平台标识互不相同，存储互不串
    for (const id of ['acm-login-lingxi', 'acm-login-doubao', 'acm-login-dumate', 'acm-oauth-marvis']) {
      expect(rust).toContain(id)
    }
  })

  it('开窗空白页起步、清 cookie 后才导航登录/授权页（保多账号重新登录）', () => {
    expect(rust).toContain('fn clear_login_cookies(win: &tauri::WebviewWindow)')
    expect(rust).toContain('win.delete_cookie(cookie)')
    expect(rust).toContain('"about:blank"')
    expect(rust).toContain('clear_login_cookies(&w)')
    // 清 cookie 只删 cookie，不清 IndexedDB（不清 browsing data）
    expect(rust).not.toContain('clear_all_browsing_data')
  })

  it('无 IndexedDB 拦截/钥匙串绕过注入', () => {
    expect(rust).not.toContain('NO_WEBCRYPTO')
    expect(rust).not.toContain('delete window.indexedDB')
    expect(rust).not.toContain('indexedDB.open')
  })

  it('App 自身不把 CryptoKey 存 IndexedDB（设备密钥材料在 localStorage）', () => {
    expect(deviceKey).not.toContain('indexedDB')
    expect(deviceKey).toContain("localStorage.getItem(DEVICE_KEY_KEY)")
    expect(deviceKey).toContain("crypto.subtle.importKey('raw'")
  })
})
}
