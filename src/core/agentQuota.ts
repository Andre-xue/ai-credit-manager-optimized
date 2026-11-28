// v0.1.538：Agent 账户额度显示的数据层——设置 · Agent 管理的账户卡与派活
// 选择器共用同一套口径（预览 zhang-hu-shi-yong-yu-sheng-yu-e-du-yu-lan 定版）。
//
// 已用：工作台自有账本（agents-ledger）按条目 / 按 Agent 聚合——任务数、
// 累计时长、CLI 自报 Token（账本里有才显示，没有就不出现，绝不估算）。
//
// 剩余：分平台，绝不编数字——
//  ① 绑 Key 型（条目或空壳型绑了 Key 管理账户）：绑定账户的余额快照
//     （AppState.quotas 的 latestQuota，与 Key 管理同源同格式）；从未成功
//     获取过 → 「余额未获取」，不显示 0。
//  ② 账号型（Antigravity / Codex / WorkBuddy / Qoder 等）：官方未开放
//     第三方查询，只给灰字口径（见下方 Antigravity 取证结论）。
//
// —— Antigravity 额度探测取证结论（2026-11-29，公开资料核查）——
// 社区工具确有在用 Google Code Assist 系内部端点（cloudcode-pa.googleapis.com
// 的 v1internal:retrieveUserQuota、daily-cloudcode-pa 的 retrieveUserQuotaSummary），
// 响应形状见 parseRetrieveUserQuota 的注释。但 Google 官方开发者论坛的官方
// 答复明文：第三方软件读取/复用用户 Antigravity OAuth 令牌调用额度端点违反
// 其服务条款与 FAQ、可致账号停用；且不存在公开只读额度 API，个人账户实际
// 请求会回 403 SERVICE_DISABLED。故本 App 不读令牌、不发这个请求——探测
// 结论恒为「官方未开放查询」，卡片落灰字。解析器与缓存通路保留：一旦官方
// 将来开放正规查询面，探测结果按同一形状落缓存即可直接渲染进度条。
import type { AgentAccountEntry, AgentDef, AgentLedgerEntry, KeyBinding } from './agents'
import type { QuotaSnapshot } from './types'
import { latestQuota } from './store'

// ---------------- 已用（账本聚合） ----------------

export interface UsageAggregate {
  tasks: number
  ms: number
  weekTasks: number
  weekMs: number
  /** CLI 自报 Token 合计（入+出）；账本里一条都没有 Token 数据时为 null（界面不显示这一项） */
  tokens: number | null
}

/** 本地周起点：周一 00:00 */
export function weekStartMs(now: number): number {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  const dow = (d.getDay() + 6) % 7 // 周一 = 0
  return d.getTime() - dow * 86400000
}

export function aggregateUsage(entries: readonly AgentLedgerEntry[], now: number): UsageAggregate {
  const ws = weekStartMs(now)
  let tasks = 0, ms = 0, weekTasks = 0, weekMs = 0, tokens = 0, hasTokens = false
  for (const e of entries) {
    tasks++; ms += e.durationMs || 0
    if (e.startedAt >= ws) { weekTasks++; weekMs += e.durationMs || 0 }
    if (e.inputTokens != null || e.outputTokens != null) {
      hasTokens = true
      tokens += (e.inputTokens ?? 0) + (e.outputTokens ?? 0)
    }
  }
  return { tasks, ms, weekTasks, weekMs, tokens: hasTokens ? tokens : null }
}

/** 按条目聚合（多账户条目的账本归因键 agentEntryId） */
export function entryUsage(ledger: readonly AgentLedgerEntry[], entryId: string, now: number): UsageAggregate {
  return aggregateUsage(ledger.filter(e => e.agentEntryId === entryId), now)
}

/** 按 Agent 聚合（单账户 / 空壳型平台级口径） */
export function agentUsage(ledger: readonly AgentLedgerEntry[], agentId: string, now: number): UsageAggregate {
  return aggregateUsage(ledger.filter(e => e.agentId === agentId), now)
}

/** Token 数展示：1234 → 1.2K、1234567 → 1.23M（只做量级缩写，不改数值含义） */
export function formatTokenCount(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1000000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K`
  return `${(n / 1000000).toFixed(2).replace(/\.?0+$/, '')}M`
}

// ---------------- 剩余：绑 Key 型（余额快照同源） ----------------

const UNIT_LABEL: Record<QuotaSnapshot['unit'], string> = {
  credit: '积分', token: 'Tokens', request: '次', currency: '元', day: '天',
}

export interface BoundBalance { remaining: number; text: string }

/** 绑定账户的剩余额度：与 Key 管理同一口径（最新快照 total − used）；
 *  从未有过快照返回 null（界面显示「余额未获取」，不显示 0） */
export function boundBalance(quotas: readonly QuotaSnapshot[], accountId: string): BoundBalance | null {
  const q = latestQuota([...quotas], accountId)
  if (!q) return null
  const remaining = q.total - q.used
  return { remaining, text: `${remaining.toLocaleString()} ${UNIT_LABEL[q.unit]}` }
}

// ---------------- 剩余：账号型（探测结论 + 缓存通路） ----------------

export interface QuotaBar {
  id: 'gemini' | 'third'
  label: string
  /** 剩余百分比 0–100（整数） */
  remainingPct: number
  resetAt?: string
}

/** 探测成功结果的本机缓存（键 = 条目 id；原生条目用其条目 id）。
 *  只存百分比与重置时间，绝不存任何令牌（与社区工具的缓存口径一致）。 */
export const AGENT_QUOTA_CACHE_KEY = 'acm.agentQuota.v1'
export const AGENT_QUOTA_TTL_MS = 30 * 60 * 1000

export interface QuotaCacheEntry { at: number; bars: QuotaBar[] }

export function loadQuotaCache(): Record<string, QuotaCacheEntry> {
  try {
    const raw = localStorage.getItem(AGENT_QUOTA_CACHE_KEY)
    const obj = raw ? JSON.parse(raw) as Record<string, QuotaCacheEntry> : {}
    return obj && typeof obj === 'object' ? obj : {}
  } catch { return {} }
}

export function saveQuotaCacheEntry(cache: Record<string, QuotaCacheEntry>, key: string, entry: QuotaCacheEntry): Record<string, QuotaCacheEntry> {
  const next = { ...cache, [key]: entry }
  try { localStorage.setItem(AGENT_QUOTA_CACHE_KEY, JSON.stringify(next)) } catch { /* 存不下不影响显示 */ }
  return next
}

/** 缓存新鲜（30 分钟内）才用；过期视为没有（落灰字，不拿旧数字冒充现状） */
export function freshCachedBars(cache: Record<string, QuotaCacheEntry>, key: string, now: number): QuotaBar[] | null {
  const c = cache[key]
  if (!c || now - c.at > AGENT_QUOTA_TTL_MS || !Array.isArray(c.bars) || c.bars.length === 0) return null
  return c.bars
}

/** retrieveUserQuota 响应解析（形状依据公开资料：Gemini CLI 开源代码的
 *  RetrieveUserQuotaResponse——buckets[] 每项含 modelId / remainingFraction /
 *  resetTime；OpenUsage 文档亦同）。按模型族聚合：同族取最小剩余（最先卡住
 *  的那个决定整族可用量，与社区工具 ag-usage 的聚合口径一致）。
 *  形状对不上 / 没有可用 bucket → null（调用方落灰字，绝不凑数）。 */
export function parseRetrieveUserQuota(json: unknown): QuotaBar[] | null {
  if (!json || typeof json !== 'object') return null
  const buckets = (json as { buckets?: unknown }).buckets
  if (!Array.isArray(buckets)) return null
  let gemini: { frac: number; resetAt?: string } | null = null
  let third: { frac: number; resetAt?: string } | null = null
  for (const b of buckets) {
    if (!b || typeof b !== 'object') continue
    const { modelId, remainingFraction, resetTime } = b as { modelId?: unknown; remainingFraction?: unknown; resetTime?: unknown }
    if (typeof modelId !== 'string' || typeof remainingFraction !== 'number' || !Number.isFinite(remainingFraction)) continue
    const id = modelId.toLowerCase()
    const slot = /claude|gpt|oss/.test(id) ? 'third' : id.includes('gemini') ? 'gemini' : null
    if (!slot) continue
    const cur = slot === 'gemini' ? gemini : third
    if (!cur || remainingFraction < cur.frac) {
      const v = { frac: remainingFraction, resetAt: typeof resetTime === 'string' ? resetTime : undefined }
      if (slot === 'gemini') gemini = v; else third = v
    }
  }
  const bars: QuotaBar[] = []
  if (gemini) bars.push({ id: 'gemini', label: 'Gemini 周额度', remainingPct: Math.max(0, Math.min(100, Math.round(gemini.frac * 100))), resetAt: gemini.resetAt })
  if (third) bars.push({ id: 'third', label: '第三方模型周额度', remainingPct: Math.max(0, Math.min(100, Math.round(third.frac * 100))), resetAt: third.resetAt })
  return bars.length ? bars : null
}

/** 账号型灰字文案（定版口径：不显示任何数字） */
export function grayQuotaText(def: AgentDef): string {
  if (def.id === 'antigravity') return '官方未开放查询 · 以 Antigravity App 内显示为准'
  if (def.id === 'codex-desktop') return '官方未开放查询 · 以 Codex App 内显示为准'
  return `官方未开放查询 · 以 ${def.name} 内显示为准`
}

// ---------------- 统一视图模型（卡片与派活选择器共用） ----------------

export type QuotaView =
  | { kind: 'bars'; bars: QuotaBar[] }
  | { kind: 'balance'; text: string }
  | { kind: 'balance-missing' }
  | { kind: 'unknown'; text: string }
  | { kind: 'none' }

function bindingView(
  binding: KeyBinding | undefined,
  def: AgentDef,
  quotas: readonly QuotaSnapshot[],
): QuotaView | null {
  if (!binding) return null
  if (binding.kind === 'account') {
    const b = boundBalance(quotas, binding.accountId)
    return b ? { kind: 'balance', text: b.text } : { kind: 'balance-missing' }
  }
  if (binding.kind === 'self') return { kind: 'unknown', text: grayQuotaText(def) }
  return { kind: 'none' } // free：免费路线没有单一账户余额可显示
}

/** 条目级剩余额度视图：条目绑 Key → 余额；账号型条目 → 缓存进度条或灰字；
 *  无绑定且非账号型（如未绑定的 DSH）→ none（卡上不出现额度区） */
export function entryQuotaView(
  def: AgentDef,
  entry: AgentAccountEntry,
  quotas: readonly QuotaSnapshot[],
  cache: Record<string, QuotaCacheEntry>,
  now: number,
): QuotaView {
  const bv = bindingView(entry.keyBinding, def, quotas)
  if (bv) return bv
  // DSH 条目是「绑 Key 型」（keyBinding 为 DSH 专用，见 AgentAccountEntry）：
  // 未绑定时没有剩余额度来源，不套账号型的灰字口径
  if (def.id === 'dsh') return { kind: 'none' }
  if (def.kind === 'account') {
    const bars = freshCachedBars(cache, entry.id, now)
    if (bars) return { kind: 'bars', bars }
    return { kind: 'unknown', text: grayQuotaText(def) }
  }
  return { kind: 'none' }
}

/** 平台级剩余额度视图（空壳型的供 Key 绑定 / 单账户卡） */
export function agentQuotaView(
  def: AgentDef,
  binding: KeyBinding | undefined,
  nativeEntryKey: string,
  quotas: readonly QuotaSnapshot[],
  cache: Record<string, QuotaCacheEntry>,
  now: number,
): QuotaView {
  const bv = bindingView(binding, def, quotas)
  if (bv) return bv
  if (def.kind === 'account') {
    const bars = freshCachedBars(cache, nativeEntryKey, now)
    if (bars) return { kind: 'bars', bars }
    return { kind: 'unknown', text: grayQuotaText(def) }
  }
  return { kind: 'none' }
}

/** 派活选择器行内小字：与卡片同一视图模型派生，文案按定版口径 */
export function quotaHint(view: QuotaView): { text: string; tone: 'ok' | 'warn' | 'bad' | 'muted' } | null {
  switch (view.kind) {
    case 'bars': {
      const min = Math.min(...view.bars.map(b => b.remainingPct))
      if (min <= 0) return { text: '已耗尽', tone: 'bad' }
      return { text: `剩余 ${min}%`, tone: min <= 20 ? 'warn' : 'ok' }
    }
    case 'balance': return { text: `余额 ${view.text}`, tone: 'ok' }
    case 'balance-missing': return { text: '余额未获取', tone: 'muted' }
    case 'unknown': return { text: '额度以官方为准', tone: 'muted' }
    case 'none': return null
  }
}
