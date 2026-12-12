/**
 * 免费车道增强（v0.1.610，P0.5，借 dsh-our-free-model 的免费车道思路独立实现）：
 * Zen/Kilo 额度断路器（真实 429 开窗、窗内本地拒绝并明示恢复时间、换出口手动清窗）、
 * 拒因分类、每对话稳定会话隔离。combo 正文前失败切换由 freeChain 的
 * markEmitted 语义承载（正文增量前失败整段丢弃切下一条，已出正文不重发）。
 */
import type { UpstreamSource } from './upstreamFree'

const BREAKER_KEY = 'acm.freeLane.breaker.v1'
const SESSION_KEY = 'acm.freeLane.sessions.v1'
export const LANE_BREAKER_DEFAULT_MS = 6 * 3600_000

export interface LaneBreaker { until: number; reason: string; openedAt: number }

function readBreakers(): Partial<Record<UpstreamSource, LaneBreaker>> {
  try { return JSON.parse(localStorage.getItem(BREAKER_KEY) ?? '{}') as Partial<Record<UpstreamSource, LaneBreaker>> }
  catch { return {} }
}

function writeBreakers(m: Partial<Record<UpstreamSource, LaneBreaker>>): void {
  try { localStorage.setItem(BREAKER_KEY, JSON.stringify(m)) } catch { /* 忽略 */ }
}

/** 断路器是否开窗中；开窗返回恢复时刻与原因（本地拒绝，不再撞墙烧请求） */
export function laneBreakerState(source: UpstreamSource, now = Date.now()): LaneBreaker | null {
  const b = readBreakers()[source]
  return b && b.until > now ? b : null
}

/** 真实 429 开窗：Retry-After 优先，缺省 6 小时（免费池按出口限额的经验窗） */
export function openLaneBreaker(source: UpstreamSource, retryAfterSec?: number, now = Date.now()): LaneBreaker {
  const until = now + (retryAfterSec && retryAfterSec > 0 ? retryAfterSec * 1000 : LANE_BREAKER_DEFAULT_MS)
  const b: LaneBreaker = {
    until,
    openedAt: now,
    reason: `免费额度限流，断路器开窗至 ${new Date(until).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}（换出口后可在账户池页清窗重试）`,
  }
  const m = readBreakers()
  m[source] = b
  writeBreakers(m)
  return b
}

/** 换出口后手动清窗（界面明示按钮，不自动探测烧额度） */
export function clearLaneBreaker(source: UpstreamSource): void {
  const m = readBreakers()
  delete m[source]
  writeBreakers(m)
}

export function allLaneBreakers(now = Date.now()): Partial<Record<UpstreamSource, LaneBreaker>> {
  const m = readBreakers()
  const out: Partial<Record<UpstreamSource, LaneBreaker>> = {}
  for (const k of Object.keys(m) as UpstreamSource[]) {
    if (m[k] && m[k]!.until > now) out[k] = m[k]
  }
  return out
}

// ---------------- 拒因分类 ----------------

export type LaneRefusalKind = 'region' | 'rate' | 'auth' | 'model' | 'server' | 'timeout' | 'other'

export const LANE_REFUSAL_LABEL: Record<LaneRefusalKind, string> = {
  region: '地区受限', rate: '免费额度限流', auth: '鉴权被拒', model: '模型不路由',
  server: '上游异常', timeout: '响应超时', other: '调用失败',
}

/** 拒因分类：region/model 是「已声明但不路由」，与 5xx/429/超时不判死分开报 */
export function classifyLaneRefusal(status: number, text: string): LaneRefusalKind {
  const low = text.toLowerCase()
  if (/region|not available in your (country|region)|geo|地区|区域.*(不支持|受限)/.test(low)) return 'region'
  if (/model_not_found|no such model|model.*(not found|not available|does not exist)|模型.*(不存在|不可用|未找到)/.test(low)) return 'model'
  if (status === 429 || /rate.?limit|freeusagelimit|too many|限流/.test(low)) return 'rate'
  if (status === 401 || status === 403 || /unauthor|forbidden|invalid.*key/.test(low)) return 'auth'
  if (/timeout|timed out|超时/.test(low)) return 'timeout'
  if (status >= 500) return 'server'
  return 'other'
}

export function parseRetryAfterSec(text: string): number | undefined {
  const m = /retry[-_\s]?after["\s:]*(\d+)/i.exec(text)
  return m ? Number(m[1]) : undefined
}

// ---------------- 会话隔离 ----------------

/**
 * 每对话映射稳定上游会话 id（仅本机）：同对话多轮同会话（保上游缓存/限额口径），
 * 不同对话互不串。无对话键时用 'global' 并由调用方明示。
 */
export function laneSessionId(source: UpstreamSource, conversationKey: string): string {
  const key = `${source}:${conversationKey || 'global'}`
  try {
    const map = JSON.parse(localStorage.getItem(SESSION_KEY) ?? '{}') as Record<string, string>
    if (!map[key]) {
      map[key] = `acm-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`
      const keys = Object.keys(map)
      if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete map[k]
      localStorage.setItem(SESSION_KEY, JSON.stringify(map))
    }
    return map[key]
  } catch { return `acm-${source}-global` }
}
