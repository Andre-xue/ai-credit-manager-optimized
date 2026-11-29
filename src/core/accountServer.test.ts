import { describe, expect, it, beforeEach } from 'vitest'
import { webcrypto } from 'node:crypto'

// deviceKey 加密需要 WebCrypto（Node 环境补齐，与 altSync.test.ts 同口径）
if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
}

// vitest 为 node 环境：补一个内存版 localStorage
const memStore = new Map<string, string>()
;(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => memStore.get(k) ?? null,
  setItem: (k: string, v: string) => { memStore.set(k, String(v)) },
  removeItem: (k: string) => { memStore.delete(k) },
  clear: () => memStore.clear(),
  key: (i: number) => [...memStore.keys()][i] ?? null,
  get length() { return memStore.size },
}

import {
  visibleAuthTabs, unavailableMethods, registerOutcomeMessage, parseQrTicket,
  b64urlToBytes, bytesToB64url, getAccountBaseUrl, setAccountBaseUrlOverride,
  hasAccountSession, clearSession, ACCOUNT_DEFAULT_BASE,
  saveAdminToken, loadAdminToken, clearAdminToken,
  type AccountProviders,
} from './accountServer'
import { isLocalCipher } from './deviceKey'

const fullProviders: AccountProviders = { email: true, telegram: true, oauth: ['github'], passkey: true, qr: true, phoneSms: true }
const bareProviders: AccountProviders = { email: true, telegram: false, oauth: [], passkey: true, qr: true, phoneSms: false }
const noQrProviders: AccountProviders = { ...bareProviders, qr: false }

describe('accountServer.visibleAuthTabs（providers 驱动显隐，不放假入口）', () => {
  it('providers 未加载时只给邮箱密码/注册两页签', () => {
    expect(visibleAuthTabs(null)).toEqual(['password', 'register'])
  })
  it('qr 开放时带扫码页签，未开放时不出现', () => {
    expect(visibleAuthTabs(bareProviders)).toEqual(['password', 'register', 'qr'])
    expect(visibleAuthTabs(noQrProviders)).toEqual(['password', 'register'])
  })
})

describe('accountServer.unavailableMethods', () => {
  it('未加载时不乱报；全开时为空', () => {
    expect(unavailableMethods(null)).toEqual([])
    expect(unavailableMethods(fullProviders)).toEqual([])
  })
  it('未配置的方式如实列出（短信/Telegram/第三方）', () => {
    const list = unavailableMethods(bareProviders)
    expect(list.some(s => s.includes('手机号短信'))).toBe(true)
    expect(list.some(s => s.includes('Telegram'))).toBe(true)
    expect(list.some(s => s.includes('第三方'))).toBe(true)
  })
})

describe('accountServer.registerOutcomeMessage', () => {
  it('pending 必须写明等管理员审核', () => {
    expect(registerOutcomeMessage('pending')).toBe('已提交，等管理员审核通过后可登录')
  })
  it('active（邀请码直通）提示可直接登录', () => {
    expect(registerOutcomeMessage('active')).toContain('现在可以用邮箱和密码登录')
  })
})

describe('accountServer.parseQrTicket', () => {
  it('解析 aicube://login?ticket= 内容', () => {
    expect(parseQrTicket('aicube://login?ticket=AbC_123-xyz789DEF0')).toBe('AbC_123-xyz789DEF0')
  })
  it('裸票据串直通；垃圾内容返回 null', () => {
    expect(parseQrTicket('AbC_123-xyz789DEF0')).toBe('AbC_123-xyz789DEF0')
    expect(parseQrTicket('https://example.com/whatever')).toBeNull()
    expect(parseQrTicket('')).toBeNull()
    expect(parseQrTicket('短')).toBeNull()
  })
})

describe('accountServer.b64url 往返', () => {
  it('字节 ↔ base64url 无损（含 +/= 边界字节）', () => {
    const bytes = new Uint8Array([0, 1, 250, 251, 252, 253, 254, 255, 66, 66])
    const s = bytesToB64url(bytes)
    expect(s).not.toMatch(/[+/=]/)
    expect([...b64urlToBytes(s)]).toEqual([...bytes])
  })
})

describe('accountServer 服务器地址（仅本机覆盖）', () => {
  beforeEach(() => { localStorage.clear() })
  it('默认 cube.xandr.asia；覆盖后读回且去尾斜杠；清空恢复默认', () => {
    expect(getAccountBaseUrl()).toBe(ACCOUNT_DEFAULT_BASE)
    expect(setAccountBaseUrlOverride('http://127.0.0.1:26171/')).toBe('http://127.0.0.1:26171')
    expect(getAccountBaseUrl()).toBe('http://127.0.0.1:26171')
    expect(setAccountBaseUrlOverride('')).toBe(ACCOUNT_DEFAULT_BASE)
  })
})

describe('accountServer 会话与管理员令牌存储（设备密钥加密、不进明文）', () => {
  beforeEach(() => { localStorage.clear(); clearSession() })
  it('无会话时 hasAccountSession 为 false', () => {
    expect(hasAccountSession()).toBe(false)
  })
  it('管理员令牌落盘为 L1 密文、读回明文一致、清除后为空', async () => {
    await saveAdminToken('test-admin-token-xyz')
    const raw = localStorage.getItem('acm.account.admin.v1') ?? ''
    expect(isLocalCipher(raw)).toBe(true)
    expect(raw).not.toContain('test-admin-token-xyz')
    expect(await loadAdminToken()).toBe('test-admin-token-xyz')
    clearAdminToken()
    expect(await loadAdminToken()).toBe('')
  })
})
