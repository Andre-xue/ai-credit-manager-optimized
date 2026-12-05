import { describe, expect, it } from 'vitest'
import type { AgentDetectResult } from './agents'
import {
  claimSessionPrune, isAgentDetectFresh, mergeDetectResults,
  resetAgentWorkbenchCacheForTest, shouldRefreshDetectBeforeDispatch,
} from './agentWorkbenchCache'

const det = (id: string, installed: boolean, extra: Partial<AgentDetectResult> = {}): AgentDetectResult => ({
  id, installed, via: installed ? 'cli' : '', path: installed ? `/bin/${id}` : '', ...extra,
})

describe('agentWorkbenchCache（v0.1.582）', () => {
  it('新鲜度：60 秒内新鲜，超过或无时间戳需刷新', () => {
    expect(isAgentDetectFresh(1000, 61_000)).toBe(true)
    expect(isAgentDetectFresh(1000, 61_001)).toBe(false)
    expect(isAgentDetectFresh(0, 1000)).toBe(false)
    expect(shouldRefreshDetectBeforeDispatch({ fullDetectAt: 1000 }, 30_000)).toBe(false)
    expect(shouldRefreshDetectBeforeDispatch({ fullDetectAt: 1000 }, 90_000)).toBe(true)
    expect(shouldRefreshDetectBeforeDispatch({ fullDetectAt: 0 }, 1000)).toBe(true)
  })

  it('快速探测不推翻已确认安装，完整探测可改判未安装', () => {
    const prev = { pi: det('pi', true, { cliVersion: '1.0' }) }
    const fastMiss = mergeDetectResults(prev, [det('pi', false)], 'fast')
    expect(fastMiss.pi.installed).toBe(true)
    expect(fastMiss.pi.cliVersion).toBe('1.0')
    const fullMiss = mergeDetectResults(prev, [det('pi', false)], 'full')
    expect(fullMiss.pi.installed).toBe(false)
  })

  it('快速探测新发现安装立即采纳，并保留旧版本行', () => {
    const prev = { pi: det('pi', false), codex: det('codex', true, { cliVersion: '2.0' }) }
    const merged = mergeDetectResults(prev, [det('pi', true), det('codex', true)], 'fast')
    expect(merged.pi.installed).toBe(true)
    expect(merged.codex.cliVersion).toBe('2.0')
  })

  it('启动自动清理每会话只认领一次', () => {
    resetAgentWorkbenchCacheForTest()
    expect(claimSessionPrune()).toBe(true)
    expect(claimSessionPrune()).toBe(false)
  })
})
