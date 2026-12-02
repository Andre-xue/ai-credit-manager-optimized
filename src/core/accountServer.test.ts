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
  loginWithPassword, cachedAccountUser, type CubeUser,
  classifyAccountNetworkError, accountNetworkError, AccountApiError,
  passkeyBindVisible, passkeyWebOnlyNote, passkeyCreateError,
  fetchProviders, registerAccount, bindIdentity, telegramLogin, telegramTicketPoll,
  telegramBindTicketStart, telegramBindTicketPoll, telegramLoginTicketStart, telegramLoginTicketPoll,
  runTelegramBotLoginFlow,
  telegramErrorMessage, TELEGRAM_UNBOUND_MESSAGE, telegramWidgetVisible,
  oauthProviderLabel, unboundOAuthProviders, runPollFlow, TicketFlowCancelledError,
  type AccountProviders, type TicketPollResult,
} from './accountServer'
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

describe('accountServer 会话存储（设备密钥加密、不进明文）', () => {
  beforeEach(() => { localStorage.clear(); clearSession() })
  it('无会话时 hasAccountSession 为 false', () => {
    expect(hasAccountSession()).toBe(false)
  })
})

// 559 回归：保存失败必须如实抛错，不许吞错后让上层谎报成功（会话保存用）
const lsObj = globalThis.localStorage as unknown as { setItem: (k: string, v: string) => void }
let origSetItem: ((k: string, v: string) => void) | null = null
function patchSetItem(fn: (k: string, v: string) => void) {
  if (!origSetItem) origSetItem = lsObj.setItem
  lsObj.setItem = fn
}
function restoreSetItem() {
  if (origSetItem) { lsObj.setItem = origSetItem; origSetItem = null }
}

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

describe('accountServer.telegramWidgetVisible 入口显隐（573）', () => {
  const host = 'cube.xandr.asia'
  const base = { telegram: true, telegramBot: 'aicube_login_bot', desktop: false, native: false, pageHostname: host, baseHostname: host }
  it('网页版同域 + bot 已知 → 显示 widget', () => {
    expect(telegramWidgetVisible(base)).toBe(true)
  })
  it('桌面 / 原生 → 不显示（走浏览器桥）', () => {
    expect(telegramWidgetVisible({ ...base, desktop: true })).toBe(false)
    expect(telegramWidgetVisible({ ...base, native: true })).toBe(false)
  })
  it('bot 用户名缺失或 telegram 未开 → 不显示', () => {
    expect(telegramWidgetVisible({ ...base, telegramBot: undefined })).toBe(false)
    expect(telegramWidgetVisible({ ...base, telegram: false })).toBe(false)
  })
  it('网页版异源 → 不显示', () => {
    expect(telegramWidgetVisible({ ...base, pageHostname: 'localhost' })).toBe(false)
  })
})

describe('accountServer.telegramErrorMessage 未绑定人话映射（573）', () => {
  it('「未提供邮箱」原文 → 专属人话（先邮箱登录再绑定）', () => {
    const e = new AccountApiError(400, '该第三方账号未提供邮箱，无法自动创建账号；请先用邮箱注册，再在登录后绑定', '{}')
    expect(telegramErrorMessage(e)).toBe(TELEGRAM_UNBOUND_MESSAGE)
    expect(TELEGRAM_UNBOUND_MESSAGE).toContain('先用邮箱登录')
    expect(TELEGRAM_UNBOUND_MESSAGE).toContain('绑定 Telegram')
  })
  it('其余业务错误（待审核等）透传服务端人话', () => {
    const e = new AccountApiError(403, '账号待管理员审核，通过后才能登录', '')
    expect(telegramErrorMessage(e)).toBe('账号待管理员审核，通过后才能登录')
  })
  it('普通 Error 取 message', () => {
    expect(telegramErrorMessage(new Error('网络断了'))).toBe('网络断了')
  })
})

describe('accountServer OAuth 标签与未绑筛选（573）', () => {
  it('四家标签映射 + 未知键首字母大写兜底', () => {
    expect(oauthProviderLabel('github')).toBe('GitHub')
    expect(oauthProviderLabel('gitee')).toBe('Gitee')
    expect(oauthProviderLabel('google')).toBe('Google')
    expect(oauthProviderLabel('microsoft')).toBe('Microsoft')
    expect(oauthProviderLabel('gitlab')).toBe('Gitlab')
  })
  it('unboundOAuthProviders：只留已配置未绑定的', () => {
    const user: CubeUser = {
      id: 'u1', email: 'a@b.c', status: 'active', createdAt: '2026-11-29T00:00:00Z',
      identities: {}, oauth: ['github'], passkeyCount: 0,
    }
    const p: AccountProviders = { ...bareProviders, oauth: ['github', 'gitee'] }
    expect(unboundOAuthProviders(user, p)).toEqual(['gitee'])
    expect(unboundOAuthProviders(user, null)).toEqual([])
    expect(unboundOAuthProviders(null, p)).toEqual(['github', 'gitee'])
  })
})

describe('accountServer.runPollFlow 轮询状态机（573）', () => {
  const user: CubeUser = {
    id: 'u9', email: 't@b.c', status: 'active', createdAt: '2026-11-30T00:00:00Z',
    identities: {}, oauth: [], passkeyCount: 0,
  }
  const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

  it('pending 数轮后 done → resolve user', async () => {
    let n = 0
    const flow = runPollFlow(async (): Promise<TicketPollResult> => (++n >= 3 ? { status: 'done', user } : { status: 'pending' }), 'tk', { intervalMs: 5, timeoutMs: 2000 })
    await expect(flow.done).resolves.toBe(user)
    expect(n).toBe(3)
  })

  it('业务错误（HTTP 状态非 0）立即停并抛', async () => {
    let n = 0
    const flow = runPollFlow(async (): Promise<TicketPollResult> => { n++; throw new AccountApiError(400, '未绑定人话', '') }, 'tk', { intervalMs: 5, timeoutMs: 2000 })
    await expect(flow.done).rejects.toThrow('未绑定人话')
    await wait(30)
    expect(n).toBe(1)
  })

  it('传输层失败（status 0）不放弃，下一轮继续', async () => {
    let n = 0
    const flow = runPollFlow(async (): Promise<TicketPollResult> => {
      n++
      if (n < 3) throw new AccountApiError(0, '连不上', '')
      return { status: 'done', user }
    }, 'tk', { intervalMs: 5, timeoutMs: 2000 })
    await expect(flow.done).resolves.toBe(user)
    expect(n).toBe(3)
  })

  it('cancel → 抛可辨识的取消错且真停轮询', async () => {
    let n = 0
    const flow = runPollFlow(async (): Promise<TicketPollResult> => { n++; return { status: 'pending' } }, 'tk', { intervalMs: 5, timeoutMs: 5000 })
    const assertion = expect(flow.done).rejects.toBeInstanceOf(TicketFlowCancelledError)
    await wait(16)
    flow.cancel()
    await assertion
    const atCancel = n
    await wait(30)
    expect(n).toBe(atCancel)
  })

  it('超时 → 抛「等待超时」人话', async () => {
    const flow = runPollFlow(async (): Promise<TicketPollResult> => ({ status: 'pending' }), 'tk', { intervalMs: 5, timeoutMs: 25 })
    await expect(flow.done).rejects.toThrow('等待超时，请重新发起')
  })
})

describe('accountServer 573 接口封装（fetch 路由桩）', () => {
  const fakeUser: CubeUser = {
    id: 'u1', email: 'a@b.c', status: 'active', createdAt: '2026-11-29T00:00:00Z',
    identities: {}, oauth: [], passkeyCount: 0,
  }
  const g = globalThis as unknown as { window?: unknown; fetch?: unknown }
  let origFetch: unknown
  let handler: (url: string) => { status: number; body: unknown }
  let calls: { url: string; method: string; body: unknown; headers?: Record<string, string> }[]

  beforeEach(() => {
    localStorage.clear(); clearSession()
    g.window = {}
    origFetch = g.fetch
    calls = []
    handler = () => ({ status: 200, body: {} })
    g.fetch = async (url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) => {
      const body = init.body ? JSON.parse(init.body) : undefined
      calls.push({ url: String(url), method: init.method || 'GET', body, headers: init.headers })
      const r = handler(String(url))
      return { status: r.status, text: async () => JSON.stringify(r.body) }
    }
  })
  afterEach(() => { g.fetch = origFetch; delete g.window })

  it('fetchProviders 解析 telegramBot 字段', async () => {
    handler = url => url.includes('/auth/providers')
      ? { status: 200, body: { providers: { ...fullProviders, telegramBot: 'aicube_login_bot' } } }
      : { status: 404, body: { error: 'not found' } }
    const p = await fetchProviders()
    expect(p.telegramBot).toBe('aicube_login_bot')
    expect(p.telegram).toBe(true)
  })

  it('registerAccount 透传四个登记字段（空值不带、自动 trim）', async () => {
    handler = url => url.includes('/auth/register')
      ? { status: 200, body: { status: 'pending', message: 'ok' } }
      : { status: 404, body: { error: 'not found' } }
    await registerAccount({ email: 'a@b.c', password: 'password1', code: '123456', phone: ' 13800000000 ', wechat: '  ', qq: '12345', telegram: '@someone' })
    const call = calls.find(c => c.url.includes('/auth/register'))
    expect(call?.method).toBe('POST')
    const body = call?.body as Record<string, unknown>
    expect(body.phone).toBe('13800000000')
    expect(body.qq).toBe('12345')
    expect(body.telegram).toBe('@someone')
    expect('wechat' in body).toBe(false)
  })

  it('bindIdentity 走 /auth/bind 带会话并回最新 user', async () => {
    const bound = { ...fakeUser, identities: { phone: '13800000000' } }
    handler = url => {
      if (url.includes('/auth/login')) return { status: 200, body: { accessToken: 'acc-x', refreshToken: 'ref-x', user: fakeUser } }
      if (url.includes('/auth/bind')) return { status: 200, body: { user: bound } }
      return { status: 404, body: { error: 'not found' } }
    }
    await loginWithPassword('a@b.c', 'pw')
    const u = await bindIdentity('phone', '13800000000')
    expect(u.identities.phone).toBe('13800000000')
    expect(cachedAccountUser()?.identities.phone).toBe('13800000000')
    const call = calls.find(c => c.url.includes('/auth/bind'))
    expect(call?.body).toEqual({ type: 'phone', value: '13800000000' })
    expect(JSON.stringify(call?.headers || {})).toContain('acc-x')
  })

  it('telegramLogin 未绑定 → 抛专属人话而不是服务端原文', async () => {
    handler = url => url.includes('/auth/telegram/login')
      ? { status: 400, body: { error: '该第三方账号未提供邮箱，无法自动创建账号；请先用邮箱注册，再在登录后绑定' } }
      : { status: 404, body: { error: 'not found' } }
    await expect(telegramLogin({ id: 42, auth_date: 1700000000, hash: 'h' })).rejects.toThrow(TELEGRAM_UNBOUND_MESSAGE)
    expect(hasAccountSession()).toBe(false)
  })

  it('telegramTicketPoll：pending → done（扁平 tokens）落盘会话', async () => {
    let n = 0
    handler = url => {
      if (url.includes('/auth/telegram/ticket/poll')) {
        n++
        return n === 1
          ? { status: 200, body: { status: 'pending' } }
          : { status: 200, body: { status: 'done', accessToken: 'acc-t', refreshToken: 'ref-t', user: fakeUser } }
      }
      return { status: 404, body: { error: 'not found' } }
    }
    await expect(telegramTicketPoll('tk1')).resolves.toEqual({ status: 'pending' })
    const done = await telegramTicketPoll('tk1')
    expect(done.status).toBe('done')
    if (done.status === 'done') expect(done.user.email).toBe('a@b.c')
    expect(hasAccountSession()).toBe(true)
  })

  it('telegramTicketPoll：bind 形状 done 只回 user、不新建会话', async () => {
    const boundUser = { ...fakeUser, identities: { telegram: '@someone' }, oauth: ['telegram'] }
    handler = url => url.includes('/auth/telegram/ticket/poll')
      ? { status: 200, body: { status: 'done', bound: true, user: boundUser } }
      : { status: 404, body: { error: 'not found' } }
    const done = await telegramTicketPoll('tk2')
    expect(done.status).toBe('done')
    if (done.status === 'done') expect(done.user.identities.telegram).toBe('@someone')
    expect(hasAccountSession()).toBe(false)
    expect(cachedAccountUser()?.identities.telegram).toBe('@someone')
  })

  it('telegramBindTicketStart：带会话建票回深链；501 人话如实透出', async () => {
    handler = url => {
      if (url.includes('/auth/login')) return { status: 200, body: { accessToken: 'acc-x', refreshToken: 'ref-x', user: fakeUser } }
      if (url.includes('/auth/telegram/bind-ticket')) return { status: 200, body: { code: 'c0de', botUsername: 'test_bot', deepLink: 'https://t.me/test_bot?start=c0de', expiresInSeconds: 300 } }
      return { status: 404, body: { error: 'not found' } }
    }
    await loginWithPassword('a@b.c', 'pw')
    const r = await telegramBindTicketStart()
    expect(r).toEqual({ code: 'c0de', botUsername: 'test_bot', deepLink: 'https://t.me/test_bot?start=c0de' })
    const call = calls.find(c => c.url.includes('/auth/telegram/bind-ticket'))
    expect(call?.method).toBe('POST')
    expect(JSON.stringify(call?.headers || {})).toContain('acc-x')

    handler = url => url.includes('/auth/telegram/bind-ticket')
      ? { status: 501, body: { error: 'Telegram 机器人用户名尚未配置，暂时无法生成机器人链接，请改用网页验证' } }
      : { status: 404, body: { error: 'not found' } }
    await expect(telegramBindTicketStart()).rejects.toThrow('请改用网页验证')
  })

  it('telegramBindTicketPoll：pending → done 只回 user 并刷新缓存', async () => {
    const boundUser = { ...fakeUser, identities: { telegram: '@botuser' }, oauth: ['telegram'] }
    let n = 0
    handler = url => {
      if (url.includes('/auth/login')) return { status: 200, body: { accessToken: 'acc-x', refreshToken: 'ref-x', user: fakeUser } }
      if (url.includes('/auth/telegram/bind-ticket/poll')) {
        n++
        return n === 1
          ? { status: 200, body: { status: 'pending' } }
          : { status: 200, body: { status: 'done', bound: true, user: boundUser } }
      }
      return { status: 404, body: { error: 'not found' } }
    }
    await loginWithPassword('a@b.c', 'pw')
    await expect(telegramBindTicketPoll('c0de')).resolves.toEqual({ status: 'pending' })
    const done = await telegramBindTicketPoll('c0de')
    expect(done.status).toBe('done')
    if (done.status === 'done') expect(done.user.identities.telegram).toBe('@botuser')
    expect(cachedAccountUser()?.identities.telegram).toBe('@botuser')
    const call = calls.find(c => c.url.includes('/auth/telegram/bind-ticket/poll'))
    expect(call?.body).toEqual({ code: 'c0de' })
    expect(JSON.stringify(call?.headers || {})).toContain('acc-x')
  })

  it('telegramLoginTicketStart 回深链；Poll done 扁平 tokens 落盘会话', async () => {
    handler = url => {
      if (url.includes('/auth/telegram/login-ticket/poll')) return { status: 200, body: { status: 'done', accessToken: 'acc-b', refreshToken: 'ref-b', user: fakeUser } }
      if (url.includes('/auth/telegram/login-ticket')) return { status: 200, body: { code: 'l0gin', botUsername: 'test_bot', deepLink: 'https://t.me/test_bot?start=l0gin', expiresInSeconds: 300 } }
      return { status: 404, body: { error: 'not found' } }
    }
    const r = await telegramLoginTicketStart()
    expect(r.deepLink).toBe('https://t.me/test_bot?start=l0gin')
    const done = await telegramLoginTicketPoll('l0gin')
    expect(done.status).toBe('done')
    if (done.status === 'done') expect(done.user.email).toBe('a@b.c')
    expect(hasAccountSession()).toBe(true)
  })

  it('telegramLoginTicketPoll 未绑定 → 抛专属人话而不是服务端原文', async () => {
    handler = url => url.includes('/auth/telegram/login-ticket/poll')
      ? { status: 400, body: { error: '该第三方账号未提供邮箱，无法自动创建账号；请先用邮箱注册，再在登录后绑定' } }
      : { status: 404, body: { error: 'not found' } }
    await expect(telegramLoginTicketPoll('l0gin')).rejects.toThrow(TELEGRAM_UNBOUND_MESSAGE)
    expect(hasAccountSession()).toBe(false)
  })

  it('runTelegramBotLoginFlow：pending 后 done 正常收口；未绑定业务错误立即停', async () => {
    let n = 0
    handler = url => {
      if (url.includes('/auth/telegram/login-ticket/poll')) {
        n++
        return n === 1
          ? { status: 200, body: { status: 'pending' } }
          : { status: 200, body: { status: 'done', accessToken: 'acc-f', refreshToken: 'ref-f', user: fakeUser } }
      }
      return { status: 404, body: { error: 'not found' } }
    }
    const user = await runTelegramBotLoginFlow('l0gin', { intervalMs: 0, timeoutMs: 5000 }).done
    expect(user.email).toBe('a@b.c')
    expect(hasAccountSession()).toBe(true)

    clearSession()
    let m = 0
    handler = url => {
      if (url.includes('/auth/telegram/login-ticket/poll')) { m++; return { status: 400, body: { error: '该第三方账号未提供邮箱，无法自动创建账号；请先用邮箱注册，再在登录后绑定' } } }
      return { status: 404, body: { error: 'not found' } }
    }
    await expect(runTelegramBotLoginFlow('l0gin', { intervalMs: 0, timeoutMs: 5000 }).done).rejects.toThrow(TELEGRAM_UNBOUND_MESSAGE)
    expect(m).toBe(1) // 业务错误不重试
  })
})
