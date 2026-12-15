import { describe, expect, it } from 'vitest'
import { autoclawSign, buildAutoclawMessages, jwtExpiryMs, parseAutoclawPaste, parseAutoclawWallet, AUTOCLAW_MODELS, maskPhoneLabel, mergePhoneHistory } from './autoclaw'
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
