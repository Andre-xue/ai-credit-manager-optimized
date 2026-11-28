import { describe, it, expect, beforeEach } from 'vitest'
import {
  loadState, addUsageEvent, markBenefit,
  USAGE_EVENT_LIMIT, BENEFIT_MARK_LIMIT,
} from './store'
import type { AppState } from './types'

// 内存版 localStorage polyfill（与其他 core 测试同款）
class MemStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, v) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}
;(globalThis as any).localStorage = new MemStorage()

const fresh = (): AppState => ({
  version: 1, accounts: [], quotas: [], checkins: [], benefitMarks: [], usage: [],
  settings: { vaultInitialized: false, monthlyBudget: 200, checkinReminder: true, checkinProviders: [], alertDays: 7, defaultUnit: 'credit', backupReminder: true, unlockMethod: 'password', unitPrices: {} },
} as AppState)

describe('v0.1.539 本机存储加固（M2/M4 裁剪 + N1 形状兜底）', () => {
  beforeEach(() => { (localStorage as any).clear() })

  it('M2：addUsageEvent 超总量上限时裁掉最旧、保留最近', () => {
    let s = fresh()
    const total = USAGE_EVENT_LIMIT + 5
    for (let i = 0; i < total; i++) {
      s = addUsageEvent(s, { accountId: 'a1', date: '2026-11-29', inputTokens: i, outputTokens: 0, estimatedCost: 0 })
    }
    expect(s.usage).toHaveLength(USAGE_EVENT_LIMIT)
    expect(s.usage[s.usage.length - 1].inputTokens).toBe(total - 1)
    expect(s.usage[0].inputTokens).toBe(5)
  })

  it('M4：markBenefit 超上限时裁剪且保留最近标记', () => {
    let s = fresh()
    const total = BENEFIT_MARK_LIMIT + 5
    for (let i = 0; i < total; i++) {
      s = markBenefit(s, `benefit-${i}`, 'other')
    }
    expect(s.benefitMarks).toHaveLength(BENEFIT_MARK_LIMIT)
    expect(s.benefitMarks[s.benefitMarks.length - 1].benefitId).toBe(`benefit-${total - 1}`)
    expect(s.benefitMarks[0].benefitId).toBe('benefit-5')
  })

  it('M2/M4 加载侧：存量超限数据在 loadState 时即收敛', () => {
    const big = fresh()
    big.usage = Array.from({ length: USAGE_EVENT_LIMIT + 1000 }, (_, i) => ({
      id: `u${i}`, accountId: 'a', date: '2026-11-29', inputTokens: i, outputTokens: 0, estimatedCost: 0,
    }))
    big.benefitMarks = Array.from({ length: BENEFIT_MARK_LIMIT + 100 }, (_, i) => ({ benefitId: `b${i}`, date: '2026-11-29' }))
    localStorage.setItem('acm.state.v1', JSON.stringify(big))
    const s = loadState()
    expect(s.usage).toHaveLength(USAGE_EVENT_LIMIT)
    expect(s.usage[s.usage.length - 1].inputTokens).toBe(USAGE_EVENT_LIMIT + 999)
    expect(s.benefitMarks).toHaveLength(BENEFIT_MARK_LIMIT)
    expect(s.benefitMarks[s.benefitMarks.length - 1].benefitId).toBe(`b${BENEFIT_MARK_LIMIT + 99}`)
  })

  it('N1：数组字段被写坏成非数组时回落空数组、不抛错', () => {
    localStorage.setItem('acm.state.v1', JSON.stringify({
      version: 1,
      accounts: { bad: true }, quotas: 'oops', checkins: 42, benefitMarks: null, usage: 'x',
      settings: { monthlyBudget: 100 },
    }))
    const s = loadState()
    expect(s.accounts).toEqual([])
    expect(s.quotas).toEqual([])
    expect(s.checkins).toEqual([])
    expect(s.benefitMarks).toEqual([])
    expect(s.usage).toEqual([])
    expect(s.settings.monthlyBudget).toBe(100)
  })

  it('N1：settings 被写坏成非对象时回落默认设置', () => {
    localStorage.setItem('acm.state.v1', JSON.stringify({ version: 1, accounts: [], settings: 'broken' }))
    const s = loadState()
    expect(typeof s.settings).toBe('object')
    expect(s.settings.monthlyBudget).toBe(200)
  })
})
