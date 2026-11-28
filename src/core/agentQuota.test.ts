import { describe, expect, it } from 'vitest'
import {
  agentUsage, entryUsage, weekStartMs, formatTokenCount,
  boundBalance, parseRetrieveUserQuota, freshCachedBars, grayQuotaText,
  entryQuotaView, agentQuotaView, quotaHint, AGENT_QUOTA_TTL_MS, type QuotaCacheEntry,
} from './agentQuota'
import { agentDef, type AgentLedgerEntry } from './agents'
import type { QuotaSnapshot } from './types'

function le(p: Partial<AgentLedgerEntry>): AgentLedgerEntry {
  return { id: Math.random().toString(36).slice(2), taskId: 't1', agentId: 'antigravity', agentName: 'Antigravity', kind: 'account', startedAt: 0, endedAt: 1, durationMs: 0, status: 'done', costYuan: null, ...p }
}

// 固定一个周三中午（本地时区）做「现在」：2026-11-25 是周三
const NOW = new Date(2026, 10, 25, 12, 0, 0).getTime()
const THIS_WEEK = NOW - 1000 // 本周内
const LAST_WEEK = NOW - 10 * 86400000 // 上上周

describe('weekStartMs / aggregateUsage（538 已用聚合）', () => {
  it('周起点是本地周一 00:00', () => {
    const ws = weekStartMs(NOW)
    const d = new Date(ws)
    expect(d.getDay()).toBe(1)
    expect(d.getHours()).toBe(0)
    expect(ws).toBeLessThanOrEqual(NOW)
    expect(NOW - ws).toBeLessThan(7 * 86400000)
  })

  it('任务数/时长全量累计，本周只计本周；Token 有才计、没有为 null', () => {
    const entries = [
      le({ agentEntryId: 'e1', startedAt: THIS_WEEK, durationMs: 60000, inputTokens: 1000, outputTokens: 500 }),
      le({ agentEntryId: 'e1', startedAt: THIS_WEEK, durationMs: 30000 }),
      le({ agentEntryId: 'e1', startedAt: LAST_WEEK, durationMs: 90000, inputTokens: 200, outputTokens: 100 }),
      le({ agentEntryId: 'e2', startedAt: THIS_WEEK, durationMs: 5000 }),
    ]
    const u = entryUsage(entries, 'e1', NOW)
    expect(u.tasks).toBe(3)
    expect(u.ms).toBe(180000)
    expect(u.weekTasks).toBe(2)
    expect(u.weekMs).toBe(90000)
    expect(u.tokens).toBe(1800)
    const u2 = entryUsage(entries, 'e2', NOW)
    expect(u2.tasks).toBe(1)
    expect(u2.tokens).toBeNull() // 一条 Token 数据都没有 → null，界面不显示这一项
    const byAgent = agentUsage(entries, 'antigravity', NOW)
    expect(byAgent.tasks).toBe(4)
  })

  it('formatTokenCount 量级缩写', () => {
    expect(formatTokenCount(950)).toBe('950')
    expect(formatTokenCount(1234)).toBe('1.2K')
    expect(formatTokenCount(1200000)).toBe('1.2M')
  })
})

describe('boundBalance（538 绑 Key 型余额，与 Key 管理同源）', () => {
  const quotas: QuotaSnapshot[] = [
    { id: 'q1', accountId: 'a1', unit: 'currency', total: 20, used: 9.54, capturedAt: '2026-11-20T00:00:00Z', source: 'api' },
    { id: 'q2', accountId: 'a1', unit: 'currency', total: 20, used: 12, capturedAt: '2026-11-21T00:00:00Z', source: 'api' },
  ]
  it('取最新快照的 total − used 并带单位', () => {
    const b = boundBalance(quotas, 'a1')
    expect(b?.remaining).toBe(8)
    expect(b?.text).toBe('8 元')
  })
  it('从未有快照 → null（界面显示余额未获取，不显示 0）', () => {
    expect(boundBalance(quotas, 'nobody')).toBeNull()
    expect(boundBalance([], 'a1')).toBeNull()
  })
})

describe('parseRetrieveUserQuota（形状依据 Gemini CLI 开源的 RetrieveUserQuotaResponse）', () => {
  it('按模型族聚合取最小剩余，生成两条进度条数据', () => {
    const bars = parseRetrieveUserQuota({
      buckets: [
        { modelId: 'gemini-3-pro', remainingFraction: 0.96, resetTime: '2026-12-01T00:00:00Z' },
        { modelId: 'gemini-3-flash', remainingFraction: 0.8 },
        { modelId: 'claude-sonnet-4-6', remainingFraction: 0 },
        { modelId: 'gpt-oss-120b', remainingFraction: 0.5 },
        { modelId: 'some-other-model', remainingFraction: 0.3 },
      ],
    })
    expect(bars).toHaveLength(2)
    expect(bars?.[0]).toMatchObject({ id: 'gemini', label: 'Gemini 周额度', remainingPct: 80 })
    expect(bars?.[1]).toMatchObject({ id: 'third', label: '第三方模型周额度', remainingPct: 0 })
  })
  it('形状对不上 / 无可用 bucket → null', () => {
    expect(parseRetrieveUserQuota(null)).toBeNull()
    expect(parseRetrieveUserQuota({})).toBeNull()
    expect(parseRetrieveUserQuota({ buckets: [] })).toBeNull()
    expect(parseRetrieveUserQuota({ buckets: [{ modelId: 'gemini-x' }] })).toBeNull()
    expect(parseRetrieveUserQuota({ buckets: [{ modelId: 'unknown-1', remainingFraction: 0.5 }] })).toBeNull()
  })
})

describe('额度视图模型（卡片与选择器共用）', () => {
  const agy = agentDef('antigravity')!
  const codex = agentDef('codex-desktop')!
  const dsh = agentDef('dsh')!
  const entry = { id: 'ent-1', agentId: 'antigravity', label: '账号A', credDir: 'isolated' as const, enabled: true, createdAt: 1 }

  it('Antigravity 无缓存 → 灰字口径，无任何数字', () => {
    const v = entryQuotaView(agy, entry, [], {}, NOW)
    expect(v).toEqual({ kind: 'unknown', text: '官方未开放查询 · 以 Antigravity App 内显示为准' })
    expect(grayQuotaText(codex)).toBe('官方未开放查询 · 以 Codex App 内显示为准')
  })

  it('缓存新鲜 → 进度条视图；过期 → 回落灰字', () => {
    const cache: Record<string, QuotaCacheEntry> = {
      'ent-1': { at: NOW - 1000, bars: [{ id: 'gemini', label: 'Gemini 周额度', remainingPct: 96 }] },
    }
    expect(entryQuotaView(agy, entry, [], cache, NOW).kind).toBe('bars')
    expect(freshCachedBars(cache, 'ent-1', NOW + AGENT_QUOTA_TTL_MS + 1)).toBeNull()
    expect(entryQuotaView(agy, entry, [], cache, NOW + AGENT_QUOTA_TTL_MS + 1).kind).toBe('unknown')
  })

  it('绑 Key 条目 → 余额视图；绑定账户无快照 → balance-missing', () => {
    const bound = { ...entry, agentId: 'dsh', keyBinding: { kind: 'account' as const, accountId: 'a1' } }
    const quotas: QuotaSnapshot[] = [
      { id: 'q1', accountId: 'a1', unit: 'currency', total: 20.46, used: 10, capturedAt: '2026-11-21T00:00:00Z', source: 'api' },
    ]
    expect(entryQuotaView(dsh, bound, quotas, {}, NOW)).toEqual({ kind: 'balance', text: '10.46 元' })
    expect(entryQuotaView(dsh, bound, [], {}, NOW)).toEqual({ kind: 'balance-missing' })
    // 未绑定的 DSH 条目：没有剩余额度来源 → none
    expect(entryQuotaView(dsh, { ...bound, keyBinding: undefined }, quotas, {}, NOW)).toEqual({ kind: 'none' })
  })

  it('平台级：空壳型绑账户 → 余额；未绑定 → none', () => {
    const pi = agentDef('pi')!
    const quotas: QuotaSnapshot[] = [
      { id: 'q1', accountId: 'a1', unit: 'currency', total: 5, used: 1, capturedAt: '2026-11-21T00:00:00Z', source: 'api' },
    ]
    expect(agentQuotaView(pi, { kind: 'account', accountId: 'a1' }, 'native-pi', quotas, {}, NOW)).toEqual({ kind: 'balance', text: '4 元' })
    expect(agentQuotaView(pi, undefined, 'native-pi', quotas, {}, NOW)).toEqual({ kind: 'none' })
    expect(agentQuotaView(pi, { kind: 'free' }, 'native-pi', quotas, {}, NOW)).toEqual({ kind: 'none' })
  })

  it('quotaHint：耗尽红字、百分比、余额、灰字短句', () => {
    expect(quotaHint({ kind: 'bars', bars: [{ id: 'gemini', label: 'x', remainingPct: 0 }] })).toEqual({ text: '已耗尽', tone: 'bad' })
    expect(quotaHint({ kind: 'bars', bars: [{ id: 'gemini', label: 'x', remainingPct: 96 }, { id: 'third', label: 'y', remainingPct: 88 }] })).toEqual({ text: '剩余 88%', tone: 'ok' })
    expect(quotaHint({ kind: 'balance', text: '10.46 元' })).toEqual({ text: '余额 10.46 元', tone: 'ok' })
    expect(quotaHint({ kind: 'balance-missing' })).toEqual({ text: '余额未获取', tone: 'muted' })
    expect(quotaHint({ kind: 'unknown', text: 'x' })).toEqual({ text: '额度以官方为准', tone: 'muted' })
    expect(quotaHint({ kind: 'none' })).toBeNull()
  })
})
