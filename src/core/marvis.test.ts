import {
  md5Hex,
  parseMarvisCallback,
  parseMarvisSse,
  parseMarvisWallet,
  parseSetCookies,
  marvisAuthorizeUrl,
  marvisBusinessHeaders,
  marvisSignature,
  MARVIS_MODELS,
  type MarvisSecret,
  newMarvisGuid,
} from './marvis'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('marvis md5', () => {
  it('known vectors', () => {
    expect(md5Hex('')).toBe('d41d8cd98f00b204e9800998ecf8427e')
    expect(md5Hex('abc')).toBe('900150983cd24fb0d6963f7d28e17f72')
    expect(md5Hex('The quick brown fox jumps over the lazy dog')).toBe('9e107d9d372bb6826bd81d3542a419d6')
  })
})

describe('marvis login helpers', () => {
  it('authorize urls carry fixed redirect', () => {
    expect(marvisAuthorizeUrl('qq', 'a'.repeat(32))).toContain('graph.qq.com')
    expect(marvisAuthorizeUrl('wx', 'a'.repeat(32))).toContain('open.weixin.qq.com')
    expect(decodeURIComponent(marvisAuthorizeUrl('qq', 'a'.repeat(32)))).toContain('login_type=QC')
    // 真实注册 ID（638 写错：微信 AppID 参数错误、QQ 100008）
    expect(marvisAuthorizeUrl('qq', 'a'.repeat(32))).toContain('client_id=1903794758')
    expect(marvisAuthorizeUrl('wx', 'a'.repeat(32))).toContain('appid=wxb650708317d56f88')
    expect(decodeURIComponent(marvisAuthorizeUrl('wx', 'a'.repeat(32)))).toContain('login_type=WX')
    const qqState = new URL(marvisAuthorizeUrl('qq', 'a'.repeat(32))).searchParams.get('state')!
    expect(qqState).toBe('a'.repeat(32)) // 689 QQ state 也带每账号 guid
    
  })
  it('parses callback only with code', () => {
    expect(parseMarvisCallback('https://yybadaccess.3g.qq.com/marvis_client_login/marvis_oauth?code=XYZ&state=0.12345')).toEqual({ code: 'XYZ', state: '0.12345' })
    expect(parseMarvisCallback('https://graph.qq.com/oauth2.0/authorize')).toBeNull()
  })
  it('parses merged set-cookie', () => {
    const c = parseSetCookies('openid=abc; Path=/; expires=Wed, 01 Jan 2027 00:00:00 GMT, accesstoken=tok; Path=/, refreshtoken=ref; Path=/, nickname=%E5%B0%8F%E6%98%8E; Path=/')
    expect(c.openid).toBe('abc')
    expect(c.accesstoken).toBe('tok')
    expect(c.refreshtoken).toBe('ref')
    // 671：cookie 值原样保留（昵称在 exchange 时才解码），token 不许被解码改形
    expect(c.nickname).toBe('%E5%B0%8F%E6%98%8E')
  })
  it('同名 cookie 只认第一个、token 编码形态原样保留（671 登录成功仍标失效）', () => {
    const c = parseSetCookies('openid=oid; Path=/, accesstoken=a%2Fb%3D; Path=/, accesstoken=stale; Path=/, refreshtoken=r%2Bx; Path=/, refreshtoken=; Path=/')
    expect(c.accesstoken).toBe('a%2Fb%3D')
    expect(c.refreshtoken).toBe('r%2Bx')
  })
})

describe('marvis business signature', () => {
  it('signs the request body, not an empty string (648 wallet 403)', () => {
    const secret: MarvisSecret = {
      openid: 'oid', accessToken: 'tok', refreshToken: 'ref', nickname: '',
      loginType: '2', guid: 'a'.repeat(32), expiresAt: 0,
    }
    const h = marvisBusinessHeaders(secret, '{}')
    expect(h['Ual-Access-Signature']).toBe(marvisSignature('{}', h['Ual-Access-Timestamp'], h['Ual-Access-Nonce']))
    expect(h['Ual-Access-Signature']).not.toBe(marvisSignature('', h['Ual-Access-Timestamp'], h['Ual-Access-Nonce']))
    expect(h.Accept).toBe('*/*')
    expect(h['Content-Type']).toBe('application/json; charset=utf-8')
    expect(h['Ual-Access-Openid']).toBe('oid')
    expect(h['Ual-Access-Login-Type']).toBe('2')
  })
})

describe('marvis wallet/sse', () => {
  it('parses wallet with estimated reset', () => {
    const w = parseMarvisWallet({ data: { total_tokens: 10000000, used_tokens: 123, avail_tokens: 9999877, frozen_tokens: 0 } }, Date.parse('2026-12-14T12:00:00+08:00'))
    expect(w?.avail).toBe(9999877)
    expect(w?.resetEstimated).toBe(true)
    expect(new Date(w!.resetAt).toISOString()).toBe('2026-12-14T16:00:00.000Z')
  })
  it('parses sse content and usage', () => {
    const r = parseMarvisSse('data: {"choices":[{"delta":{"content":"你"}}]}\ndata: {"choices":[{"delta":{"content":"好"}}],"usage":{"prompt_tokens":3,"completion_tokens":2}}\ndata: [DONE]\n')
    expect(r.content).toBe('你好')
    expect(r.prompt).toBe(3)
  })
  it('models are slots', () => {
    expect(MARVIS_MODELS[0].id).toBe('main-auto')
    expect(MARVIS_MODELS.length).toBe(8)
  })
})

describe('parseMarvisExpiry / isMarvisAuthFailure（654 登录态误判修复）', () => {
  const now = 1_800_000_000_000
  it('epoch 秒/毫秒、时长秒都解析到未来', async () => {
    const { parseMarvisExpiry } = await import('./marvis')
    expect(parseMarvisExpiry(String(now / 1000 + 7200), 'wx', now)).toBe(now + 7200_000)
    expect(parseMarvisExpiry(String(now + 7200_000), 'wx', now)).toBe(now + 7200_000)
    expect(parseMarvisExpiry('7200', 'wx', now)).toBe(now + 7200_000)
  })
  it('过去时间/空值回落，不一登录就过期', async () => {
    const { parseMarvisExpiry } = await import('./marvis')
    expect(parseMarvisExpiry(String(now / 1000 - 10), 'wx', now)).toBe(now + 2 * 3600 * 1000)
    expect(parseMarvisExpiry(undefined, 'qq', now)).toBe(now + 30 * 24 * 3600 * 1000)
    expect(parseMarvisExpiry('abc', 'wx', now)).toBe(now + 2 * 3600 * 1000)
  })
  it('鉴权失败判定只认 401/403 与 -101/-107/4100403', async () => {
    const { isMarvisAuthFailure } = await import('./marvis')
    expect(isMarvisAuthFailure(401, null)).toBe(true)
    expect(isMarvisAuthFailure(200, { code: -107 })).toBe(true)
    expect(isMarvisAuthFailure(200, { code: 4100403 })).toBe(true)
    expect(isMarvisAuthFailure(500, { code: -1 })).toBe(false)
    expect(isMarvisAuthFailure(200, { code: 0 })).toBe(false)
  })
})

describe('Marvis 续期保活（665 凌晨登录晚上失效）', () => {
  const now = 1_800_000_000_000
  const secret = {
    openid: 'oid', accessToken: 'old-access', refreshToken: 'old-refresh', nickname: '',
    loginType: '2' as const, guid: 'a'.repeat(32), expiresAt: now + 30 * 24 * 3600 * 1000,
  }
  it('expires_in 字符串秒数解析，空 refresh 保留旧值', async () => {
    const { parseMarvisRefresh } = await import('./marvis')
    const r = parseMarvisRefresh({ code: 0, user_info: { access_token: 'new-access', refresh_token: '', expires_in: '7200' } }, secret, now)
    expect(r.next?.accessToken).toBe('new-access')
    expect(r.next?.refreshToken).toBe('old-refresh')
    expect(r.next?.expiresAt).toBe(now + 7200_000)
    expect(r.next?.lastRefreshAt).toBe(now)
  })
  it('没给有效期按 2 小时封顶，不沿用 QQ 30 天高估', async () => {
    const { parseMarvisRefresh } = await import('./marvis')
    const r = parseMarvisRefresh({ code: 0, user_info: {} }, secret, now)
    expect(r.next?.expiresAt).toBe(now + 2 * 3600 * 1000)
  })
  it('驼峰字段与绝对过期时间都认', async () => {
    const { parseMarvisRefresh } = await import('./marvis')
    const r = parseMarvisRefresh({ code: 0, user_info: { accessToken: 'a2', refreshToken: 'r2', access_token_expire_time: String(now / 1000 + 7200) } }, secret, now)
    expect(r.next?.accessToken).toBe('a2')
    expect(r.next?.refreshToken).toBe('r2')
    expect(r.next?.expiresAt).toBe(now + 7200_000)
  })
  it('-107/-101 终态，非终态码不判终态', async () => {
    const { parseMarvisRefresh } = await import('./marvis')
    expect(parseMarvisRefresh({ code: -107 }, secret, now).terminal).toBe(true)
    expect(parseMarvisRefresh({ code: -101 }, secret, now).terminal).toBe(true)
    expect(parseMarvisRefresh({ code: -109 }, secret, now).terminal).toBe(false)
    expect(parseMarvisRefresh({ code: 500 }, secret, now).next).toBeUndefined()
  })
  it('保活到期判定：快过期/超周期/无记录都到期，新鲜不到期', async () => {
    const { marvisKeepaliveDue, MARVIS_KEEPALIVE_MS } = await import('./marvis')
    expect(marvisKeepaliveDue({ expiresAt: now + 10 * 60 * 1000, lastRefreshAt: now }, now)).toBe(true)
    expect(marvisKeepaliveDue({ expiresAt: now + 30 * 24 * 3600 * 1000, lastRefreshAt: now - MARVIS_KEEPALIVE_MS }, now)).toBe(true)
    expect(marvisKeepaliveDue({ expiresAt: now + 30 * 24 * 3600 * 1000 }, now)).toBe(true)
    expect(marvisKeepaliveDue({ expiresAt: now + 2 * 3600 * 1000, lastRefreshAt: now }, now)).toBe(false)
  })
  it('钱包 success 空数据判软失败需强制续期，真钱包/真错误不误判（678 QQ data:null）', async () => {
    const { isMarvisWalletEmptySuccess } = await import('./marvis')
    expect(isMarvisWalletEmptySuccess(200, { code: 0, msg: 'success', data: null })).toBe(true)
    expect(isMarvisWalletEmptySuccess(200, { code: 0, data: {} })).toBe(true)
    expect(isMarvisWalletEmptySuccess(200, { code: 0, data: { total_tokens: 10000000, avail_tokens: 10000000 } })).toBe(false)
    expect(isMarvisWalletEmptySuccess(200, { code: -107, data: null })).toBe(false)
    expect(isMarvisWalletEmptySuccess(403, { code: 0, data: null })).toBe(false)
    expect(isMarvisWalletEmptySuccess(200, null)).toBe(false)
  })
  it('跨端错峰抖动在 0–20 分钟内且同设备稳定', async () => {
    const { marvisKeepaliveJitterMs } = await import('./marvis')
    const j = marvisKeepaliveJitterMs('mv-1', 'a'.repeat(32))
    expect(j).toBeGreaterThanOrEqual(0)
    expect(j).toBeLessThan(20 * 60 * 1000)
    expect(marvisKeepaliveJitterMs('mv-1', 'a'.repeat(32))).toBe(j)
  })
})

// ===== 合并自 marvis678.test.ts（断言不变）=====
{
// 678 回归守卫：Marvis QQ 钱包 data:null 误标失效 + 微信账号反复失效
const marvis = readFileSync(new URL('./marvis.ts', import.meta.url), 'utf8')
const localStore = readFileSync(new URL('./localStore.ts', import.meta.url), 'utf8')
const autoclaw = readFileSync(new URL('./autoclaw.ts', import.meta.url), 'utf8')

describe('678 Marvis 钱包空数据与落盘串行', () => {
  it('钱包成功空数据强制续期重试，续期成功仍空不清缓存不标失效', () => {
    expect(marvis).toContain('isMarvisWalletEmptySuccess(res.status, json)')
    expect(marvis).toContain('needsRelogin: false, lastError: undefined, walletError:')
    expect(marvis).toContain('if (cached) return cached')
  })
  it('prefs 整表落盘串行且快照执行时现读，防旧快照回滚新 token', () => {
    expect(localStore).toContain('queuePersist')
    expect(localStore).toContain('persistChain = persistChain.then(run, run)')
  })
  it('AutoClaw 鉴权拒绝冷却到期保活自动复核，钱包成功清冷却', () => {
    expect(autoclaw).toContain('meta.cooldownUntil <= now')
    expect(autoclaw).toContain('needsRelogin: false, cooldownUntil: undefined')
  })
  it('hydrate 后镜像独有设备身份补落文件，不换 device_id/guid', () => {
    expect(localStore).toContain('镜像里有、文件里没有的键')
  })
})
}

// ===== 合并自 marvis686.test.ts（断言不变）=====
{
// 686 回归守卫：Marvis 6 账号共用本机 guid，服务端按设备单会话互踢，
// 重登十分钟 QQ3+微信2 又失效、只剩最后登录的 1 个。改每账号独立 guid。
const marvis = readFileSync(new URL('./marvis.ts', import.meta.url), 'utf8')

describe('686 Marvis 每账号独立 guid', () => {
  it('newMarvisGuid 每次生成不同的 32 位 hex', () => {
    const a = newMarvisGuid()
    const b = newMarvisGuid()
    expect(a).toMatch(/^[0-9a-f]{32}$/)
    expect(b).toMatch(/^[0-9a-f]{32}$/)
    expect(a).not.toBe(b)
  })
  it('登录捕获用新 guid，不再共用本机 marvisGuid', () => {
    const capture = marvis.slice(marvis.indexOf('captureMarvisCallback'))
    expect(capture).toContain('const guid = newMarvisGuid()')
    expect(capture).not.toContain('const guid = marvisGuid()')
  })
})
}
