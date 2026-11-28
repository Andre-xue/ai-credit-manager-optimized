import { describe, it, expect, beforeEach } from 'vitest'

// 内存版 localStorage polyfill（与其他 core 测试同款）
class MemStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, v) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}
;(globalThis as any).localStorage = new MemStorage()

import {
  classifyMomaHttp, momaStateFromError, recordMomaRouteFailure,
  MOMA_QUOTA_COOLDOWN_MS, MOMA_RATE_COOLDOWN_MS,
} from './moma'

describe('v0.1.539 MoMA 402 证据分类与探测不冷却', () => {
  beforeEach(() => { (localStorage as any).clear() })
  const now = Date.UTC(2026, 10, 29, 0, 0, 0)

  it('402 无额度原文证据时不定性额度不足（裸状态码不是证据）', () => {
    expect(classifyMomaHttp(402, 'Payment Required').state).toBe('error')
    expect(momaStateFromError(new Error('接口返回 402：Payment Required'))).toBe('error')
  })

  it('402 带额度/余额原文证据时仍定性额度不足', () => {
    expect(classifyMomaHttp(402, 'insufficient credit').state).toBe('quota_exceeded')
    expect(classifyMomaHttp(402, '账户余额不足，请充值').state).toBe('quota_exceeded')
    expect(momaStateFromError(new Error('接口返回 402：[20001] 账户余额不足'))).toBe('quota_exceeded')
  })

  it('裸 402 的真实调用失败不写冷却；带证据的 402 才按既有口径冷却 10 分钟', () => {
    const bare = recordMomaRouteFailure('mm-402-bare', new Error('接口返回 402：Payment Required'), now)
    expect(bare.lastState).toBe('error')
    expect(bare.cooldownUntil).toBe(0)
    const quota = recordMomaRouteFailure('mm-402-quota', new Error('接口返回 402：insufficient credit'), now)
    expect(quota.lastState).toBe('quota_exceeded')
    expect(quota.cooldownUntil).toBe(now + MOMA_QUOTA_COOLDOWN_MS)
  })

  it('探测（probe）失败只记展示状态、不写账户冷却；真实调用照旧冷却', () => {
    const probe = recordMomaRouteFailure('mm-probe', new Error('接口返回 429：rate limit exceeded'), now, { probe: true })
    expect(probe.lastState).toBe('rate_limited')
    expect(probe.cooldownUntil).toBe(0)
    const real = recordMomaRouteFailure('mm-real', new Error('接口返回 429：rate limit exceeded'), now)
    expect(real.cooldownUntil).toBe(now + MOMA_RATE_COOLDOWN_MS)
  })

  it('探测失败不写密钥失效标记', () => {
    const probe = recordMomaRouteFailure('mm-probe-auth', new Error('接口返回 401：unable to authenticate'), now, { probe: true })
    expect(probe.lastState).toBe('auth_invalid')
    expect(probe.authInvalid).toBeFalsy()
    expect(probe.cooldownUntil).toBe(0)
  })
})
