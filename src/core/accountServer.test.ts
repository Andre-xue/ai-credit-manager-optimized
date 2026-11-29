import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { webcrypto } from 'node:crypto'

// 559 回归：可控的加密失败开关（默认关，其余用例走真实 deviceKey）
const encryptGate = vi.hoisted(() => ({ fail: false }))
vi.mock('./deviceKey', async (importActual) => {
  const actual = await importActual<typeof import('./deviceKey')>()
  return {
    ...actual,
    encryptLocalSecret: async (plain: string): Promise<string> => {
      if (encryptGate.fail) throw new Error('模拟加密失败')
      return actual.encryptLocalSecret(plain)
    },
  }
})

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
  loginWithPassword, cachedAccountUser, type CubeUser,
  classifyAccountNetworkError, accountNetworkError, AccountApiError,
  passkeyBindVisible, passkeyWebOnlyNote, passkeyCreateError,
  type AccountProviders,
} from './accountServer'
import { isLocalCipher } from './deviceKey'
import { DirectFallbackError } from './directFallback'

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

// 559 回归：保存失败必须如实抛错，不许吞错后让 UI 谎报「已保存」
const lsObj = globalThis.localStorage as unknown as { setItem: (k: string, v: string) => void }
let origSetItem: ((k: string, v: string) => void) | null = null
function patchSetItem(fn: (k: string, v: string) => void) {
  if (!origSetItem) origSetItem = lsObj.setItem
  lsObj.setItem = fn
}
function restoreSetItem() {
  if (origSetItem) { lsObj.setItem = origSetItem; origSetItem = null }
}

describe('accountServer.saveAdminToken 保存失败如实抛错（559 回归）', () => {
  beforeEach(() => { localStorage.clear(); clearSession(); encryptGate.fail = false })
  afterEach(() => { restoreSetItem(); encryptGate.fail = false })

  it('localStorage.setItem 抛错 → 抛带人话原因的错、读回为空', async () => {
    patchSetItem(() => { throw new Error('QuotaExceededError') })
    await expect(saveAdminToken('tok-1')).rejects.toThrow('管理员令牌没能保存到本机')
    expect(await loadAdminToken()).toBe('')
  })

  it('加密失败 → 抛错且不落盘', async () => {
    encryptGate.fail = true
    await expect(saveAdminToken('tok-2')).rejects.toThrow('管理员令牌没能保存到本机')
    expect(localStorage.getItem('acm.account.admin.v1')).toBeNull()
    expect(await loadAdminToken()).toBe('')
  })

  it('setItem 静默丢弃（写入不生效）→ 回读校验拦下并抛错', async () => {
    patchSetItem(() => { /* 静默丢弃 */ })
    await expect(saveAdminToken('tok-3')).rejects.toThrow('校验没通过')
    expect(await loadAdminToken()).toBe('')
  })
})

describe('accountServer 会话保存失败如实抛错（559 同病：防「登录成功但重启掉线」）', () => {
  const fakeUser: CubeUser = {
    id: 'u1', email: 'a@b.c', status: 'active', createdAt: '2026-11-29T00:00:00Z',
    identities: {}, oauth: [], passkeyCount: 0,
  }
  const g = globalThis as unknown as { window?: unknown; fetch?: unknown }
  let origFetch: unknown

  beforeEach(() => {
    localStorage.clear(); clearSession(); encryptGate.fail = false
    g.window = {}
    origFetch = g.fetch
    g.fetch = async () => ({
      status: 200,
      text: async () => JSON.stringify({ accessToken: 'acc-x', refreshToken: 'ref-x', user: fakeUser }),
    })
  })
  afterEach(() => { restoreSetItem(); g.fetch = origFetch; delete g.window })

  it('会话落盘失败 → 登录如实失败、不留内存/存量会话', async () => {
    const realSet = lsObj.setItem
    patchSetItem((k, v) => {
      if (k === 'acm.account.session.v1') throw new Error('模拟写入失败')
      realSet(k, v)
    })
    await expect(loginWithPassword('a@b.c', 'pw')).rejects.toThrow('登录会话没能保存到本机')
    expect(hasAccountSession()).toBe(false)
    expect(cachedAccountUser()).toBeNull()
  })

  it('对照：落盘正常时登录成功且会话在位', async () => {
    const user = await loginWithPassword('a@b.c', 'pw')
    expect(user.email).toBe('a@b.c')
    expect(hasAccountSession()).toBe(true)
    clearSession()
    expect(hasAccountSession()).toBe(false)
  })
})

describe('accountServer 网络错误人话化（560：超时/连不上/业务错误透传）', () => {
  it('分类：AbortError 与 timeout 字样 → timeout；connection closed → connect', () => {
    const abort = new Error('The operation was aborted'); abort.name = 'AbortError'
    expect(classifyAccountNetworkError(abort)).toBe('timeout')
    expect(classifyAccountNetworkError(new Error('request timed out after 15s'))).toBe('timeout')
    expect(classifyAccountNetworkError(new Error('connection closed'))).toBe('connect')
    expect(classifyAccountNetworkError(new Error('Failed to fetch'))).toBe('connect')
  })

  it('超时 → 「连接账号服务器超时」+ 代理提示，原文进 detail 不直出', () => {
    const e = accountNetworkError(new Error('The operation timed out'), 'cube.xandr.asia')
    expect(e).toBeInstanceOf(AccountApiError)
    expect(e.message).toContain('连接账号服务器超时')
    expect(e.message).toContain('代理/VPN')
    expect(e.message).toContain('cube.xandr.asia 走直连')
    expect(e.message).not.toContain('timed out')
    expect(e.detail).toBe('The operation timed out')
  })

  it('连接关闭 → 「连不上账号服务器」+ 代理提示，英文原文只进 detail', () => {
    const e = accountNetworkError(new Error('connection closed'), 'cube.xandr.asia')
    expect(e.message).toContain('连不上账号服务器')
    expect(e.message).toContain('代理/VPN')
    expect(e.message).not.toContain('connection closed')
    expect(e.detail).toBe('connection closed')
  })

  it('服务端业务错误（AccountApiError）原样透传，绝不被人话化覆盖', () => {
    const biz = new AccountApiError(401, '邮箱或密码不正确', '{"error":"邮箱或密码不正确"}')
    const e = accountNetworkError(biz, 'cube.xandr.asia')
    expect(e).toBe(biz)
    expect(e.status).toBe(401)
    expect(e.message).toBe('邮箱或密码不正确')
  })

  it('561：域名+直连两条都失败 → 人话注明已试直连，两条原文进 detail', () => {
    const both = new DirectFallbackError('cube.xandr.asia', new Error('connection closed'), new Error('tls handshake failed'))
    const e = accountNetworkError(both, 'cube.xandr.asia')
    expect(e.message).toContain('连不上账号服务器')
    expect(e.message).toContain('已自动尝试 IP 直连')
    expect(e.message).toContain('代理/VPN')
    expect(e.detail).toContain('connection closed')
    expect(e.detail).toContain('tls handshake failed')
  })
})

describe('accountServer.passkeyBindVisible 入口显隐四态（560）', () => {
  const host = 'cube.xandr.asia'
  it('桌面（Tauri）→ 不给按钮', () => {
    expect(passkeyBindVisible({ desktop: true, native: false, pageHostname: host, baseHostname: host })).toBe(false)
  })
  it('手机原生（Capacitor）→ 不给按钮', () => {
    expect(passkeyBindVisible({ desktop: false, native: true, pageHostname: host, baseHostname: host })).toBe(false)
  })
  it('网页版且同源 → 给按钮', () => {
    expect(passkeyBindVisible({ desktop: false, native: false, pageHostname: host, baseHostname: host })).toBe(true)
  })
  it('网页版但异源（页面域名与服务器域名不一致）→ 不给按钮', () => {
    expect(passkeyBindVisible({ desktop: false, native: false, pageHostname: 'localhost', baseHostname: host })).toBe(false)
    expect(passkeyBindVisible({ desktop: false, native: false, pageHostname: '', baseHostname: host })).toBe(false)
  })
  it('人话说明带域名与替代登录方式', () => {
    const note = passkeyWebOnlyNote(host)
    expect(note).toContain('Passkey 只能在网页版（cube.xandr.asia）')
    expect(note).toContain('密码或扫码登录')
  })
})

describe('accountServer.passkeyCreateError WebAuthn 失败人话化（560）', () => {
  it('NotAllowedError → 被取消或超时，原文进 detail', () => {
    const raw = new Error('The operation either timed out or was not allowed'); raw.name = 'NotAllowedError'
    const e = passkeyCreateError(raw)
    expect(e.message).toContain('被取消或超时')
    expect(e.detail).toContain('timed out or was not allowed')
  })
  it('origin/RP ID 不符 → 只能在网页版绑定的人话', () => {
    const e = passkeyCreateError(new Error('The origin of the document is not authorized for the provided RP ID'))
    expect(e.message).toContain('只能在网页版里绑定')
    expect(e.message).not.toContain('origin of the document')
  })
  it('InvalidStateError → 已绑定过', () => {
    const raw = new Error('already exists'); raw.name = 'InvalidStateError'
    expect(passkeyCreateError(raw).message).toContain('已经绑定过')
  })
})
