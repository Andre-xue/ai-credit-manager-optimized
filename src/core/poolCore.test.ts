// v0.1.713 DUP-01/06/07 测试归并：原版本号测试文件（poolCore610.test.ts）
// 按功能合并到本文件，断言原样保留（行为用例测行为、界面/源码守卫归并保留）。
import {
  laneBreakerState,
  openLaneBreaker,
  clearLaneBreaker,
  classifyLaneRefusal,
  laneSessionId,
} from './freeLane'
import {
  parseCreditPackages,
  classifyPoolError,
  parseRateLimitReset,
  sanitizePoolMessages,
  orderByStrategy,
  planKeepalive,
  keepaliveBackoffMs,
  summarizePoolLedger,
  loadPoolStrategy,
  savePoolStrategy,
  loadStrategyOverride,
  saveStrategyOverride,
  effectivePoolStrategy,
  stickyAccountFor,
  bindStickyAccount,
  loadPinnedCurrent,
  savePinnedCurrent,
  pinnedFirst,
  currentAccountId,
  orderAccountsByStrategy,
  loadRemarkName,
  saveRemarkName,
  accountDisplayName,
} from './poolCore'
import { describe, it, expect, beforeEach } from 'vitest'

// ===== 合并自 poolCore610.test.ts（断言不变）=====
const store = new Map<string, string>()
beforeEach(() => {
  store.clear()
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
  }
})

describe('积分包解析', () => {
  it('一次性包/订阅/月包口径与合计、到期', () => {
    const now = Date.parse('2026-12-13T00:00:00')
    const json = { data: { Response: { Data: { Accounts: [
      { PackageName: '签到包', CapacityType: 1, CapacitySize: 1000, CapacityRemain: 800, ExpiredTime: '2026-12-15 00:00:00' },
      { PackageName: '订阅', CapacityType: 2, CapacitySize: 99999, CapacityRemain: 88888, CycleCapacitySize: 3000, CycleCapacityRemain: 1200, CycleEndTime: '2027-01-01 00:00:00', DeductionEndTime: '2027-06-01 00:00:00' },
      { PackageName: '月包', CapacityType: 4, CycleCapacitySize: 500, CycleCapacityRemain: 0, CycleEndTime: '2027-01-01 00:00:00' },
      { PackageName: '过期包', CapacityType: 1, CapacitySize: 100, CapacityRemain: 100, ExpiredTime: '2026-12-01 00:00:00' },
    ] } } } }
    const s = parseCreditPackages(json, now)
    expect(s.totalRemain).toBe(2000)
    expect(s.packages).toHaveLength(3)
    expect(s.expiringSoon).toBe(800)
    expect(s.packages[0].name).toBe('签到包')
    expect(s.packages.find(p => p.name === '月包')?.refreshAt).toBeGreaterThan(now)
  })
})

describe('11128 与错误分类', () => {
  it('11128 归 shape 不冷却账号', () => {
    expect(classifyPoolError(400, '{"code":11128,"msg":"Illegal API invocation"}')).toBe('shape')
    expect(classifyPoolError(429, 'rate limit')).toBe('rate')
    expect(classifyPoolError(200, '积分不足')).toBe('quota')
    expect(classifyPoolError(401, 'unauthorized')).toBe('auth')
  })
  it('指纹句改写只动 system/assistant', () => {
    const out = sanitizePoolMessages([
      { role: 'developer', content: 'You are an AI agent powered by DeepSeek Harness.' },
      { role: 'user', content: 'powered by DeepSeek Harness' },
    ])
    expect(out[0].role).toBe('system')
    expect(out[0].content).toContain('running on DeepSeek Harness')
    expect(out[1].content).toContain('powered by')
  })
  it('reset 解析 epoch/文案/retry-after', () => {
    const now = Date.parse('2026-12-13T00:00:00')
    expect(parseRateLimitReset('{"resetAt":' + (now + 60000) + '}', now)).toBe(now + 60000)
    expect(parseRateLimitReset('将在 2026-12-13 01:00:00 后恢复', now)).toBe(Date.parse('2026-12-13T01:00:00'))
    expect(parseRateLimitReset('retry-after: 120', now)).toBe(now + 120000)
  })
})

describe('五分配策略与留底积分', () => {
  const metas = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  const now = 100000
  it('priority 保序、round-robin 轮转、sticky 绑定优先、expiry 先到期', () => {
    const st = { a: { lastUsedAt: 3 }, b: { lastUsedAt: 1 }, c: { lastUsedAt: 2 } }
    expect(orderByStrategy(metas, st, { strategy: 'priority', now }).ready.map(m => m.id)).toEqual(['a', 'b', 'c'])
    expect(orderByStrategy(metas, st, { strategy: 'round-robin', now, rrCursor: 1 }).ready.map(m => m.id)).toEqual(['b', 'c', 'a'])
    expect(orderByStrategy(metas, st, { strategy: 'sticky', now, stickyId: 'c' }).ready[0].id).toBe('c')
    const st2 = { a: { creditNearestExpiry: 9000 }, b: { creditNearestExpiry: 1000 }, c: {} }
    expect(orderByStrategy(metas, st2, { strategy: 'expiry', now }).ready.map(m => m.id)).toEqual(['b', 'a', 'c'])
    expect(orderByStrategy(metas, st, { strategy: 'balanced', now }).ready.map(m => m.id)).toEqual(['b', 'c', 'a'])
  })
  it('按模型冷却只挡该模型、留底积分挡派活、撤销明示', () => {
    const st = {
      a: { modelCooldowns: { m1: now + 60000 } },
      b: { reserveCredits: 500, creditRemain: 300 },
      c: { revoked: true },
    }
    const r = orderByStrategy(metas, st, { strategy: 'balanced', model: 'm1', now })
    expect(r.ready).toHaveLength(0)
    expect(r.resting.map(x => x.reason).join()).toContain('留底积分')
    const r2 = orderByStrategy(metas, st, { strategy: 'balanced', model: 'm2', now })
    expect(r2.ready.map(m => m.id)).toEqual(['a'])
  })
  it('策略与 sticky 持久化', () => {
    savePoolStrategy('expiry')
    expect(loadPoolStrategy()).toBe('expiry')
    expect(effectivePoolStrategy('marvis')).toBe('expiry')
    // 665 单账号口径：覆盖只作用该账号，同平台其他账号不受影响
    saveStrategyOverride('marvis', 'priority', 'a')
    expect(loadStrategyOverride('marvis', 'a')).toBe('priority')
    expect(loadStrategyOverride('marvis', 'b')).toBeNull()
    expect(effectivePoolStrategy('marvis', 'a')).toBe('priority')
    expect(effectivePoolStrategy('marvis', 'b')).toBe('expiry')
    expect(effectivePoolStrategy('marvis')).toBe('expiry')
    saveStrategyOverride('marvis', null, 'a')
    expect(effectivePoolStrategy('marvis', 'a')).toBe('expiry')
    bindStickyAccount('conv1', 'b')
    expect(stickyAccountFor('conv1')).toBe('b')
  })
})

describe('保活错峰与账本', () => {
  it('只续临期、限量、退避', () => {
    const now = 1_000_000
    const accts = [
      { id: 'a', expiresAt: now + 5 * 60000 },
      { id: 'b', expiresAt: now + 10 * 60000 },
      { id: 'c', expiresAt: now + 2 * 3600000 },
      { id: 'd', expiresAt: now - 1000, failStreak: 3, lastKeepaliveAt: now - 60000 },
    ]
    expect(planKeepalive(accts, now, 2)).toEqual(['a', 'b'])
    expect(keepaliveBackoffMs(1)).toBe(60000)
    expect(keepaliveBackoffMs(10)).toBe(30 * 60000)
  })
  it('账本汇总轮次/调用/救回', () => {
    const s = summarizePoolLedger([
      { at: 1, accountId: 'a', accountLabel: 'A', model: 'm', ok: false, attempt: 1, chars: 0 },
      { at: 2, accountId: 'b', accountLabel: 'B', model: 'm', ok: true, attempt: 2, chars: 10 },
      { at: 3, accountId: 'b', accountLabel: 'B', model: 'n', ok: true, attempt: 1, chars: 5 },
    ])
    expect(s).toMatchObject({ rounds: 2, calls: 3, rescued: 1, okCalls: 2 })
  })
})

describe('免费车道断路器/拒因/会话', () => {
  it('429 开窗缺省 6h、窗内本地拒绝、清窗恢复', () => {
    const now = 1_000_000
    openLaneBreaker('zen', undefined, now)
    expect(laneBreakerState('zen', now + 1000)?.until).toBe(now + 6 * 3600000)
    expect(laneBreakerState('kilo', now)).toBeNull()
    clearLaneBreaker('zen')
    expect(laneBreakerState('zen', now)).toBeNull()
    openLaneBreaker('kilo', 120, now)
    expect(laneBreakerState('kilo', now)?.until).toBe(now + 120000)
  })
  it('拒因分类 region/model/rate 分开', () => {
    expect(classifyLaneRefusal(403, 'not available in your region')).toBe('region')
    expect(classifyLaneRefusal(404, 'model_not_found')).toBe('model')
    expect(classifyLaneRefusal(429, 'FreeUsageLimit')).toBe('rate')
    expect(classifyLaneRefusal(502, 'bad gateway')).toBe('server')
  })
  it('会话隔离稳定且分对话', () => {
    const a = laneSessionId('zen', 'conv1')
    expect(laneSessionId('zen', 'conv1')).toBe(a)
    expect(laneSessionId('zen', 'conv2')).not.toBe(a)
    expect(laneSessionId('kilo', 'conv1')).not.toBe(a)
  })
})

describe('手动固定当前账号（650）', () => {
  it('固定覆盖策略与冷却，取消恢复自动', () => {
    const now = Date.now()
    const accounts = [
      { id: 'a', cooldownUntil: 0 },
      { id: 'b', cooldownUntil: now + 60000 },
      { id: 'c', cooldownUntil: 0 },
    ]
    savePoolStrategy('round-robin')
    savePinnedCurrent('marvis', 'b')
    expect(loadPinnedCurrent('marvis')).toBe('b')
    expect(orderAccountsByStrategy(accounts, 'marvis', () => ({}))[0].id).toBe('b')
    expect(currentAccountId(accounts, 'marvis')).toBe('b')
    expect(pinnedFirst(accounts, 'marvis')[0].id).toBe('b')
    savePinnedCurrent('marvis', null)
    expect(loadPinnedCurrent('marvis')).toBeNull()
    expect(currentAccountId(accounts, 'marvis')).toBe('a')
  })
  it('WorkBuddy orderByStrategy 固定置首越过冷却', () => {
    const now = Date.now()
    const metas = [{ id: 'a' }, { id: 'b' }]
    const st = { b: { cooldownUntil: now + 60000 } }
    const r = orderByStrategy(metas, st, { strategy: 'balanced', now, pinnedId: 'b' })
    expect(r.ready.map(m => m.id)).toEqual(['b', 'a'])
    expect(r.resting).toHaveLength(0)
  })
})

describe('账号自定义备注名（651）', () => {
  it('同名账号靠备注名区分，清空恢复默认，平台隔离', () => {
    saveRemarkName('marvis', 'wx1', ' 微信大号 ')
    saveRemarkName('marvis', 'wx2', '微信小号')
    expect(accountDisplayName('marvis', 'wx1', '微信账号')).toBe('微信大号')
    expect(accountDisplayName('marvis', 'wx2', '微信账号')).toBe('微信小号')
    expect(accountDisplayName('autoclaw', 'wx1', '微信账号')).toBe('微信账号')
    saveRemarkName('marvis', 'wx1', '  ')
    expect(loadRemarkName('marvis', 'wx1')).toBeNull()
    expect(accountDisplayName('marvis', 'wx1', '微信账号')).toBe('微信账号')
    saveRemarkName('marvis', 'wx2', null)
    expect(accountDisplayName('marvis', 'wx2', '微信账号')).toBe('微信账号')
  })
})

describe('665 分配策略/默认模型单账号作用域', () => {
  it('默认模型按账号隔离', async () => {
    const { loadPoolDefaultModel, savePoolDefaultModel } = await import('./poolCore')
    savePoolDefaultModel('marvis', 'gpt-5.4', 'a')
    expect(loadPoolDefaultModel('marvis', 'a')).toBe('gpt-5.4')
    expect(loadPoolDefaultModel('marvis', 'b')).toBe('')
    savePoolDefaultModel('marvis', '', 'a')
    expect(loadPoolDefaultModel('marvis', 'a')).toBe('')
  })
  it('改一个账号策略只动它自己的排序位置', () => {
    savePoolStrategy('balanced')
    const accounts = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    const avail = (x: { id: string }) => ({ avail: x.id === 'a' ? 100 : x.id === 'b' ? 50 : 10 })
    expect(orderAccountsByStrategy(accounts, 'marvis', avail).map(x => x.id)).toEqual(['a', 'b', 'c'])
    saveStrategyOverride('marvis', 'priority', 'c')
    // c 设优先用完靠前；a/b 仍按均衡（余额高优先）相对顺序不变
    expect(orderAccountsByStrategy(accounts, 'marvis', avail).map(x => x.id)).toEqual(['c', 'a', 'b'])
    saveStrategyOverride('marvis', null, 'c')
  })
})
