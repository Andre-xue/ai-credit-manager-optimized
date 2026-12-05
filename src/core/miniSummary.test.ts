import { describe, it, expect } from 'vitest'
import {
  buildMiniBalances, miniCurrencyOf, miniCheckinBadge, miniCheckinPrimary,
  parseMiniTasks, summarizeMiniTasks, parseMiniLedger, todayUsageSummary, freeChainStatusText,
} from './miniSummary'
import type { AppState } from './types'
import type { CheckinRun } from './checkinRun'

function state(partial: Partial<AppState>): AppState {
  return {
    version: 1, accounts: [], quotas: [], checkins: [], usage: [], benefitMarks: [],
    settings: { lowBalanceThreshold: 10 } as AppState['settings'],
    ...partial,
  } as AppState
}

const acct = (id: string, providerId: string, label: string) => ({
  id, providerId, label, mode: 'api' as const, encryptedKey: 'x', createdAt: '', updatedAt: '',
})
const quota = (accountId: string, total: number, used: number, capturedAt: string) => ({
  id: `q-${accountId}-${capturedAt}`, accountId, unit: 'currency' as const, total, used, capturedAt, source: 'api' as const,
})

describe('buildMiniBalances（风险排序与币种合计）', () => {
  it('已耗尽→低余额→正常排序，美元单独合计不混入人民币', () => {
    const s = state({
      accounts: [acct('a1', 'kim', 'Kimi'), acct('a2', 'deepseek', 'DeepSeek'), acct('a3', 'inferbase', 'Inferbase'), acct('a4', 'openrouter', 'OpenRouter')],
      quotas: [
        quota('a1', 30, 7.81, '2026-12-05T10:00:00Z'),
        quota('a2', 10, 7.38, '2026-12-05T11:00:00Z'),
        quota('a3', 5, 5, '2026-12-05T09:00:00Z'),
        quota('a4', 20, 5, '2026-12-05T08:00:00Z'),
      ],
    })
    const r = buildMiniBalances(s, Date.parse('2026-12-05T12:00:00Z'))
    expect(r.balances.map(b => b.name)).toEqual(['Inferbase', 'DeepSeek', 'OpenRouter', 'Kimi'])
    expect(r.balances[0].risk).toBe('exhausted')
    expect(r.balances[1].risk).toBe('low')
    expect(r.riskCount).toBe(2)
    expect(r.cnyTotal).toBeCloseTo(24.81)
    expect(r.usdTotal).toBeCloseTo(15)
    expect(r.hasUsd).toBe(true)
    expect(r.latestCapturedAt).toBe('2026-12-05T11:00:00Z')
  })

  it('币种未记录的货币快照不计入合计', () => {
    const s = state({
      accounts: [acct('a1', 'custom-x', '自定义')],
      quotas: [quota('a1', 100, 0, '2026-12-05T10:00:00Z')],
    })
    const r = buildMiniBalances(s)
    expect(r.cnyTotal).toBe(0)
    expect(r.usdTotal).toBe(0)
    expect(r.unknownCount).toBe(1)
    expect(r.balances[0].symbol).toBe('')
  })

  it('无货币快照时数据时间为 null', () => {
    expect(buildMiniBalances(state({})).latestCapturedAt).toBeNull()
  })

  it('miniCurrencyOf 平台归类', () => {
    expect(miniCurrencyOf('openrouter')).toBe('USD')
    expect(miniCurrencyOf('inferbase')).toBe('USD')
    expect(miniCurrencyOf('deepseek')).toBe('CNY')
    expect(miniCurrencyOf('kim')).toBe('CNY')
    expect(miniCurrencyOf('glm')).toBe('unknown')
  })
})

describe('签到角标与主按钮', () => {
  const run = (outcomes: Array<'claimed' | 'already' | 'error'>): CheckinRun => ({
    at: Date.now(), items: outcomes.map((o, i) => ({ label: `P${i}`, outcome: o, message: '' })),
  })
  it('今日有失败：角标数失败、主按钮重试', () => {
    expect(miniCheckinBadge(run(['claimed', 'error', 'error']), true)).toBe(2)
    expect(miniCheckinPrimary(run(['claimed', 'error']), true)).toBe('retry')
  })
  it('今日全签完：主按钮降级 done', () => {
    expect(miniCheckinPrimary(run(['claimed', 'already']), true)).toBe('done')
    expect(miniCheckinBadge(run(['claimed']), true)).toBe(0)
  })
  it('非今日记录：角标 0、主按钮正常签到', () => {
    expect(miniCheckinBadge(run(['error']), false)).toBe(0)
    expect(miniCheckinPrimary(run(['error']), false)).toBe('checkin')
    expect(miniCheckinPrimary(null, false)).toBe('checkin')
  })
})

describe('工作台只读汇总', () => {
  it('运行/排队/待放行计数与最近完成', () => {
    const s = summarizeMiniTasks([
      { status: 'running' }, { status: 'queued' }, { status: 'waiting-approval' },
      { status: 'unresolved' }, { status: 'done', title: '修 bug', agentName: 'DSH', endedAt: 100 },
      { status: 'failed', text: '旧任务', endedAt: 50 },
    ])
    expect(s.running).toBe(1)
    expect(s.queued).toBe(1)
    expect(s.pending).toBe(2)
    expect(s.latestDone?.label).toContain('修 bug')
  })
  it('损坏 JSON 如实标记读取失败', () => {
    expect(parseMiniTasks('{bad').readError).toBe(true)
    expect(parseMiniTasks(null)).toEqual({ tasks: [], readError: false })
    expect(parseMiniLedger('[]').readError).toBe(false)
  })
})

describe('今日用量与免费链文案', () => {
  it('只列有数据指标', () => {
    const now = new Date('2026-12-05T12:00:00').getTime()
    const s = state({
      usage: [
        { id: 'u1', accountId: 'a1', date: '2026-12-05', inputTokens: 100, outputTokens: 50, estimatedCost: 0.5 },
        { id: 'u2', accountId: 'a1', date: '2026-12-04', inputTokens: 999, outputTokens: 999, estimatedCost: 9 },
      ],
    })
    const r = todayUsageSummary(s, [{ startedAt: now - 1000, kind: 'account' }, { startedAt: now - 2000, kind: 'shell', accountId: 'a1' }], now)
    expect(r.items).toEqual(['请求 1', 'Token 150', '费用 ¥0.50', '免费占比 50%'])
    expect(todayUsageSummary(state({}), [], now).hasData).toBe(false)
  })
  it('免费链文案区分可用/全不可用/无路线', () => {
    expect(freeChainStatusText('auto', [{ label: 'A', available: true }, { label: 'B', available: false }])).toContain('1/2 条可用')
    expect(freeChainStatusText('locked', [{ label: 'A', available: false }])).toContain('暂不可用')
    expect(freeChainStatusText('auto', [])).toContain('暂无可用路线')
  })
})
