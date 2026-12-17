import { describe, expect, it } from 'vitest'
import { autoclawSign, buildAutoclawMessages, jwtExpiryMs, parseAutoclawPaste, parseAutoclawWallet, AUTOCLAW_MODELS, maskPhoneLabel, mergePhoneHistory, parseAutoclawChatResponse, classifyAutoclawFailure, pickAutoclawFailure, parseAutoclawRefresh, autoclawKeepaliveDue, autoclawKeepaliveJitterMs, type AutoclawSecret } from './autoclaw'
import { md5Hex } from './marvis'

describe('autoclaw protocol', () => {
  it('sign is md5(appId&ts&appKey)', () => {
    expect(autoclawSign('1700000000000')).toBe(md5Hex('100003&1700000000000&38d2391985e2369a5fb8227d8e6cd5e5'))
  })
  it('system prefix prepended, caller system kept', () => {
    const msgs = buildAutoclawMessages([{ role: 'system', content: '你是助手' }, { role: 'user', content: 'hi' }])
    expect(msgs[0].content.startsWith('You are AutoClaw.')).toBe(true)
    expect(msgs[0].content).toContain('你是助手')
    expect(msgs).toHaveLength(2)
  })
  it('paste shapes', () => {
    expect(parseAutoclawPaste('Bearer abc').accessToken).toBe('abc')
    expect(parseAutoclawPaste('{"accessToken":"Bearer x","refreshToken":"y"}')).toEqual({ accessToken: 'x', refreshToken: 'y' })
    expect(parseAutoclawPaste('access_token: a\nrefresh_token: b')).toEqual({ accessToken: 'a', refreshToken: 'b' })
  })
  it('wallet five buckets', () => {
    const w = parseAutoclawWallet({ data: [
      { walletType: 'reward', balance: 10 }, { walletType: 'daily', balance: 20 },
      { walletType: 'subscription', balance: 30 }, { walletType: 'fuel_pack', balance: 40 },
      { walletType: 'other', balance: 50 },
    ] })
    expect(w?.total).toBe(150)
    expect(w?.buckets.map(b => b.label)).toEqual(['奖励积分', '每日积分', '签约积分', '加油包积分', '其他积分'])
  })
  it('jwt expiry', () => {
    const payload = btoa(JSON.stringify({ exp: 2000000000 })).replace(/=/g, '')
    expect(jwtExpiryMs(`h.${payload}.s`)).toBe(2000000000000)
    expect(jwtExpiryMs('not-jwt')).toBeUndefined()
  })
  it('free flash model present', () => {
    expect(AUTOCLAW_MODELS[0]).toEqual({ id: 'zai_glm-5.3-flash', name: 'GLM-5.3-Flash', free: true })
  })
})

describe('手机号打码（651）', () => {
  it('手机号打码，非手机号原样', () => {
    expect(maskPhoneLabel('13812345678')).toBe('138****5678')
    expect(maskPhoneLabel('AutoClaw 国内账号')).toBe('AutoClaw 国内账号')
    expect(maskPhoneLabel('138****5678')).toBe('138****5678')
  })
})

describe('历史登录手机号（662）', () => {
  it('新号置顶去重、非法号过滤、上限 10', () => {
    expect(mergePhoneHistory(['13812345678', '13912345678'], '13912345678'))
      .toEqual(['13912345678', '13812345678'])
    expect(mergePhoneHistory(['abc', '13812345678'], '123')).toEqual(['13812345678'])
    const many = Array.from({ length: 12 }, (_, i) => `138123456${String(i).padStart(2, '0')}`)
    expect(mergePhoneHistory(many, '13900000000')).toHaveLength(10)
    expect(mergePhoneHistory(many, '13900000000')[0]).toBe('13900000000')
  })
})

describe('测活误判修复（668）', () => {
  it('推理流/非流式 JSON 都认成功形状，error 原文透出', () => {
    const sse = 'data: {"choices":[{"delta":{"reasoning_content":"想"}}]}\n\ndata: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]'
    expect(parseAutoclawChatResponse(sse)).toEqual({ content: 'OK', reasoning: '想' })
    expect(parseAutoclawChatResponse('{"choices":[{"message":{"content":"好"}}]}').content).toBe('好')
    expect(parseAutoclawChatResponse('data: {"error":{"message":"积分不足"}}').errorMessage).toBe('积分不足')
  })
  it('403 是额度不是密钥失效，只有 401 是 auth', () => {
    expect(classifyAutoclawFailure(403, 'forbidden')).toBe('quota')
    expect(classifyAutoclawFailure(401, 'unauthorized')).toBe('auth')
    expect(classifyAutoclawFailure(429, '')).toBe('rate')
    expect(classifyAutoclawFailure(200, '积分不足')).toBe('quota')
  })
  it('全部失败挑代表：auth 垫底，不因末位账号标密钥失效', () => {
    const picked = pickAutoclawFailure([
      { label: 'a', kind: 'quota', message: '额度' },
      { label: 'b', kind: 'auth', message: '过期' },
    ])
    expect(picked?.kind).toBe('quota')
    expect(pickAutoclawFailure([{ label: 'a', kind: 'auth', message: 'x' }])?.kind).toBe('auth')
  })
})

describe('续期误判修复（674）', () => {
  const now = 1_700_000_000_000
  const secret: AutoclawSecret = { site: 'cn', accessToken: 'old', refreshToken: 'r1', expiresAt: now, lastRefreshAt: now - 1000 }
  it('续期响应蛇形/驼峰/嵌套/字符串时长都认', () => {
    expect(parseAutoclawRefresh({ code: 0, data: { access_token: 'a2', refresh_token: 'r2', expires_in: 3600 } }, secret, now).next)
      .toMatchObject({ accessToken: 'a2', refreshToken: 'r2', expiresAt: now + 3600_000, lastRefreshAt: now })
    expect(parseAutoclawRefresh({ code: 200, data: { accessToken: 'Bearer a3', expiresIn: '7200' } }, secret, now).next)
      .toMatchObject({ accessToken: 'a3', refreshToken: 'r1', expiresAt: now + 7200_000 })
    expect(parseAutoclawRefresh({ code: 0, data: { data: { access_token: 'a4', expires_at: now / 1000 + 60 } } }, secret, now).next?.accessToken).toBe('a4')
  })
  it('业务码非 0/200 或无新 token 不是成功', () => {
    expect(parseAutoclawRefresh({ code: 40101, data: { access_token: 'a' } }, secret, now).ok).toBe(false)
    expect(parseAutoclawRefresh({ code: 0, data: {} }, secret, now).ok).toBe(false)
    expect(parseAutoclawRefresh(null, secret, now).ok).toBe(false)
  })
  it('保活到期：快过期/超周期/旧账号无记录到期，无 refresh 不保活', () => {
    expect(autoclawKeepaliveDue({ ...secret, expiresAt: now + 10 * 60_000, lastRefreshAt: now }, now)).toBe(true)
    expect(autoclawKeepaliveDue({ ...secret, expiresAt: now + 24 * 3600_000, lastRefreshAt: now - 91 * 60_000 }, now)).toBe(true)
    expect(autoclawKeepaliveDue({ ...secret, expiresAt: now + 24 * 3600_000, lastRefreshAt: undefined }, now)).toBe(true)
    expect(autoclawKeepaliveDue({ ...secret, expiresAt: now + 24 * 3600_000, lastRefreshAt: now }, now)).toBe(false)
    expect(autoclawKeepaliveDue({ ...secret, refreshToken: undefined, expiresAt: now }, now)).toBe(false)
    expect(autoclawKeepaliveJitterMs('ac-1', 'dev-a')).toBeLessThan(20 * 60_000)
  })
})
