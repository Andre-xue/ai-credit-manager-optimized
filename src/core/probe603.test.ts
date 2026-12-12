import { describe, it, expect } from 'vitest'
import { classifyChainError } from './freeChain'
import { classifyProbeError, probeState, probeAvailSummary, unavailableTargets, type ProbeTarget, type ProbeResult } from './probeCenter'
import { freeKindOfAccountModel } from './freeCatalog'
import { extractChatText } from './providerCall'

describe('603 错误映射：无原文证据不标额度不足', () => {
  it('裸 402 → other', () => { expect(classifyChainError(new Error('接口返回 402')).kind).toBe('other') })
  it('402 带余额原文 → quota', () => { expect(classifyChainError(new Error('402 余额不足')).kind).toBe('quota') })
  it('Zen FreeUsageLimit/429 → rate 不是 quota', () => {
    expect(classifyChainError(new Error('429 FreeUsageLimit exceeded')).kind).toBe('rate')
    expect(classifyProbeError(new Error('429 FreeUsageLimit')).kind).toBe('rate')
  })
  it('400 model_not_found → model', () => { expect(classifyProbeError(new Error('400 model_not_found')).kind).toBe('model') })
  it('空响应/5xx 各归其类', () => {
    expect(classifyProbeError(new Error('接口未返回文本内容')).kind).toBe('empty')
    expect(classifyProbeError(new Error('接口返回 503')).kind).toBe('server')
  })
  it('原始报错随分类带出', () => { expect(classifyProbeError(new Error('503 upstream boom')).rawError).toContain('boom') })
})

const T = (id: string): ProbeTarget => ({ id, name: id, platformName: 'P', platformKey: 'p', group: 'free', autoProbe: true })
const R = (ok: boolean, at: number): ProbeResult => ({ ok, source: 'active', checkedAt: at, latencySamples: [], attempts: 1, successes: ok ? 1 : 0, failStreak: ok ? 0 : 1 })

describe('603 过期降级', () => {
  const now = 100 * 3600_000
  it('>24h 失败 → stale，不进不可用清单', () => {
    expect(probeState(R(false, now - 25 * 3600_000), now)).toBe('stale')
    expect(unavailableTargets([T('a')], { a: R(false, now - 25 * 3600_000) })).toHaveLength(0)
  })
  it('24h 内失败仍 bad，计数摘要分开', () => {
    const s = probeAvailSummary([T('a'), T('b'), T('c'), T('d')], { a: R(true, now), b: R(false, now - 1000), c: R(false, now - 30 * 3600_000) }, now)
    expect(s).toEqual({ ok: 1, stale: 1, bad: 1, untested: 1 })
  })
})

describe('603 MoMA 试用口径与硅基空响应', () => {
  it('JIUTIAN-75B-32K 不标试用，jiutian chat 标试用', () => {
    expect(freeKindOfAccountModel('moma', 'JIUTIAN-75B-32K')).toBeNull()
    expect(freeKindOfAccountModel('moma', 'jiutian-35b-256k-chat')).toBe('trial')
    expect(freeKindOfAccountModel('moma', 'jiutian-safe-40b-chat')).toBeNull()
  })
  it('reasoning_content 兜底不报空', () => {
    expect(extractChatText({ choices: [{ message: { content: '', reasoning_content: 'OK' } }] })).toBe('OK')
    expect(extractChatText({ choices: [{ message: { content: [{ text: 'hi' }] } }] })).toBe('hi')
  })
})

import { popGeomAfterSidebarRestore } from './modelPopGeom'
describe('604 点把手展开侧边栏弹窗右移', () => {
  it('左缘贴侧边栏右缘+12，超视口 clamp', () => {
    expect(popGeomAfterSidebarRestore({ x: 8, y: 40, w: 600, h: 500 }, 252, 1400, 900).x).toBe(264)
    expect(popGeomAfterSidebarRestore({ x: 8, y: 40, w: 600, h: 500 }, 252, 800, 900).x).toBe(192)
    expect(popGeomAfterSidebarRestore({ x: 500, y: 40, w: 600, h: 500 }, 252, 1400, 900).x).toBe(500)
  })
})
