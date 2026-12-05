// Agent 工作台首屏缓存（v0.1.582）：切换模块会卸载工作台组件，探测结果
// 若只放组件 state，每次进入都要等全量探测回填。缓存只活在本次 App
// 会话内（模块级变量），不落盘：安装状态以派活前的新鲜度校验为准。

import type { AgentDetectResult } from './agents'
import type { AgentAccountStatus, VaultStatsResult } from './agentBridge'
import type { VaultEntry } from './agentVault'

export const AGENT_DETECT_FRESH_MS = 60_000

export type AgentDetectMode = 'fast' | 'full'

export interface AgentWorkbenchCache {
  detectMap: Record<string, AgentDetectResult>
  accountStatus: Record<string, AgentAccountStatus>
  vaultEntries: VaultEntry[]
  vaultStats: VaultStatsResult
  detectAt: number
  fullDetectAt: number
  vaultAt: number
}

const EMPTY_STATS: VaultStatsResult = { totalBytes: 0, baselines: [] }

let cache: AgentWorkbenchCache = {
  detectMap: {},
  accountStatus: {},
  vaultEntries: [],
  vaultStats: EMPTY_STATS,
  detectAt: 0,
  fullDetectAt: 0,
  vaultAt: 0,
}

let sessionPruneDone = false

export function getAgentWorkbenchCache(): AgentWorkbenchCache {
  return cache
}

export function setAgentWorkbenchCache(patch: Partial<AgentWorkbenchCache>): AgentWorkbenchCache {
  cache = { ...cache, ...patch }
  return cache
}

/** 在途探测（模块级，v0.1.582）：组件重挂载时复用同一轮探测，
 *  不因换了组件实例就重跑一轮；完成后由调用方把缓存同步回新实例 */
let detectInFlight: Promise<AgentWorkbenchCache> | null = null

export function getDetectInFlight(): Promise<AgentWorkbenchCache> | null {
  return detectInFlight
}

export function setDetectInFlight(p: Promise<AgentWorkbenchCache> | null): void {
  detectInFlight = p
}

export function isAgentDetectFresh(at: number, now: number, ttl = AGENT_DETECT_FRESH_MS): boolean {
  return at > 0 && now - at <= ttl
}

/** 派活前是否必须先等一轮完整探测：无完整结果或完整结果超过 60 秒。 */
export function shouldRefreshDetectBeforeDispatch(
  c: Pick<AgentWorkbenchCache, 'fullDetectAt'>,
  now: number,
): boolean {
  return !isAgentDetectFresh(c.fullDetectAt, now)
}

/**
 * 合并探测结果。快速探测只做目录存在性：它说“没找到”时不能推翻缓存里
 * 已确认的安装（命令可能只在登录 shell PATH 里），等完整探测再定案；
 * 完整探测的结果直接替换。快速探测新发现的安装则立即采纳。
 */
export function mergeDetectResults(
  prev: Record<string, AgentDetectResult>,
  next: AgentDetectResult[],
  mode: AgentDetectMode,
): Record<string, AgentDetectResult> {
  const out: Record<string, AgentDetectResult> = { ...prev }
  for (const r of next) {
    const old = prev[r.id]
    if (mode === 'fast' && old?.installed && !r.installed) continue
    out[r.id] = {
      ...r,
      cliVersion: r.cliVersion || old?.cliVersion || '',
    }
  }
  return out
}

/** 启动自动清理每会话只跑一次；手动清理不走这里。 */
export function claimSessionPrune(): boolean {
  if (sessionPruneDone) return false
  sessionPruneDone = true
  return true
}

export function resetAgentWorkbenchCacheForTest(): void {
  cache = {
    detectMap: {},
    accountStatus: {},
    vaultEntries: [],
    vaultStats: EMPTY_STATS,
    detectAt: 0,
    fullDetectAt: 0,
    vaultAt: 0,
  }
  sessionPruneDone = false
}
