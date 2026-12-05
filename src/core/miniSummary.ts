// 菜单栏迷你窗汇总口径（v0.1.587 横向标签版）：风险排序 / 角标计数 / 签到按钮状态 /
// 余额数据时间 / 工作台只读汇总 / 今日用量。纯函数便于单测，MiniView 只负责渲染。
import type { AppState, QuotaSnapshot } from './types'
import { PROVIDER_MAP } from '../data/providers'
import { predictExhaustion } from './forecast'
import type { CheckinRun } from './checkinRun'

// ---------------- 额度（货币余额，风险排序） ----------------

export type MiniCurrency = 'CNY' | 'USD' | 'unknown'

/** 快照只记 unit=currency 不记币种：按平台归类（OpenRouter/Inferbase 为美元，
 * DeepSeek/Kimi 为人民币）；其余平台币种未记录，不混入任一合计、单独标注。 */
export function miniCurrencyOf(providerId: string): MiniCurrency {
  if (providerId === 'openrouter' || providerId === 'inferbase') return 'USD'
  if (providerId === 'deepseek' || providerId === 'kim') return 'CNY'
  return 'unknown'
}

export type MiniRisk = 'exhausted' | 'low' | 'soon' | 'ok'

export interface MiniBalance {
  id: string
  name: string
  providerId: string
  remaining: number
  currency: MiniCurrency
  symbol: string
  risk: MiniRisk
  riskLabel: string
  daysLeft?: number
  capturedAt: string
}

export interface MiniBalances {
  /** 风险排序后：已耗尽 → 低余额 → 7 天内耗尽 → 正常（同档按余额升序） */
  balances: MiniBalance[]
  riskCount: number
  cnyTotal: number
  usdTotal: number
  hasUsd: boolean
  unknownCount: number
  /** 余额数据时间：所列货币快照里最新一条的 capturedAt（不是迷你窗读取时间） */
  latestCapturedAt: string | null
}

function latestOf(quotas: QuotaSnapshot[], accountId: string): QuotaSnapshot | undefined {
  let best: QuotaSnapshot | undefined
  for (const q of quotas) {
    if (q.accountId !== accountId) continue
    if (!best || q.capturedAt > best.capturedAt) best = q
  }
  return best
}

const RISK_RANK: Record<MiniRisk, number> = { exhausted: 0, low: 1, soon: 2, ok: 3 }

export function buildMiniBalances(state: AppState, now: number = Date.now()): MiniBalances {
  const threshold = state.settings.lowBalanceThreshold ?? 10
  const balances: MiniBalance[] = []
  for (const a of state.accounts) {
    const q = latestOf(state.quotas, a.id)
    if (!q || q.unit !== 'currency') continue
    const remaining = Math.max(0, q.total - q.used)
    const fc = predictExhaustion(state, a.id, now)
    const daysLeft = fc.level !== 'insufficient' ? fc.daysLeft : undefined
    let risk: MiniRisk = 'ok'
    let riskLabel = ''
    if (remaining <= 0) { risk = 'exhausted'; riskLabel = '已耗尽' }
    else if (remaining < threshold) { risk = 'low'; riskLabel = '低余额' }
    else if (daysLeft !== undefined && daysLeft <= 7) { risk = 'soon'; riskLabel = `约 ${Math.max(0, Math.ceil(daysLeft))} 天后耗尽` }
    const currency = miniCurrencyOf(a.providerId)
    balances.push({
      id: a.id,
      name: a.label || PROVIDER_MAP[a.providerId]?.name || a.providerId,
      providerId: a.providerId,
      remaining,
      currency,
      symbol: currency === 'USD' ? '$' : currency === 'CNY' ? '¥' : '',
      risk,
      riskLabel,
      daysLeft,
      capturedAt: q.capturedAt,
    })
  }
  balances.sort((x, y) => RISK_RANK[x.risk] - RISK_RANK[y.risk] || x.remaining - y.remaining)
  const latestCapturedAt = balances.reduce<string | null>(
    (m, b) => (m === null || b.capturedAt > m ? b.capturedAt : m), null)
  return {
    balances,
    riskCount: balances.filter(b => b.risk !== 'ok').length,
    cnyTotal: balances.filter(b => b.currency === 'CNY').reduce((s, b) => s + b.remaining, 0),
    usdTotal: balances.filter(b => b.currency === 'USD').reduce((s, b) => s + b.remaining, 0),
    hasUsd: balances.some(b => b.currency === 'USD'),
    unknownCount: balances.filter(b => b.currency === 'unknown').length,
    latestCapturedAt,
  }
}

// ---------------- 签到（角标与主按钮状态） ----------------

export function miniCheckinErrors(run: CheckinRun | null): number {
  return run ? run.items.filter(i => i.outcome === 'error').length : 0
}

/** 标签角标：只数今日失败项（昨天的失败不冒充今日待处理） */
export function miniCheckinBadge(run: CheckinRun | null, isToday: boolean): number {
  return isToday ? miniCheckinErrors(run) : 0
}

export type MiniCheckinPrimary = 'checkin' | 'retry' | 'done'

/** 主按钮：今日有失败突出重试；今日全签完降级；其余（没签过/非今日）正常一键签到 */
export function miniCheckinPrimary(run: CheckinRun | null, isToday: boolean): MiniCheckinPrimary {
  if (run && isToday) return miniCheckinErrors(run) > 0 ? 'retry' : 'done'
  return 'checkin'
}

// ---------------- 工作台只读汇总（原始任务 JSON，不改状态） ----------------

export interface MiniTaskLike {
  status: string
  title?: string
  text?: string
  agentName?: string
  createdAt?: number
  endedAt?: number
}

export interface MiniTasksSummary {
  running: number
  queued: number
  /** 待放行/待处理：等放行、等接力确认、无人可接 */
  pending: number
  latestDone: { label: string; status: string; at: number } | null
  total: number
}

/** 解析任务存储原文；损坏/非数组如实标记读取失败，不编造空态 */
export function parseMiniTasks(raw: string | null): { tasks: MiniTaskLike[]; readError: boolean } {
  if (raw == null || raw === '') return { tasks: [], readError: false }
  try {
    const arr = JSON.parse(raw) as unknown
    if (!Array.isArray(arr)) return { tasks: [], readError: true }
    return { tasks: arr.filter((t): t is MiniTaskLike => !!t && typeof t === 'object' && typeof (t as MiniTaskLike).status === 'string'), readError: false }
  } catch { return { tasks: [], readError: true } }
}

const PENDING_STATUSES = new Set(['waiting-approval', 'waiting-relay', 'unresolved'])
const DONE_STATUSES = new Set(['done', 'failed', 'stopped', 'manual'])

export function summarizeMiniTasks(tasks: readonly MiniTaskLike[]): MiniTasksSummary {
  let running = 0, queued = 0, pending = 0
  let latestDone: MiniTasksSummary['latestDone'] = null
  for (const t of tasks) {
    if (t.status === 'running') running++
    else if (t.status === 'queued' || t.status === 'queued-heavy') queued++
    else if (PENDING_STATUSES.has(t.status)) pending++
    if (DONE_STATUSES.has(t.status)) {
      const at = t.endedAt ?? t.createdAt ?? 0
      if (!latestDone || at > latestDone.at) {
        const label = (t.title || t.text || '任务').slice(0, 40)
        latestDone = { label: t.agentName ? `${label}（${t.agentName}）` : label, status: t.status, at }
      }
    }
  }
  return { running, queued, pending, latestDone, total: tasks.length }
}

// ---------------- 今日用量（只列有数据指标） ----------------

export interface MiniLedgerLike {
  startedAt: number
  kind?: string
  accountId?: string
  costYuan?: number | null
  inputTokens?: number
  outputTokens?: number
}

export function parseMiniLedger(raw: string | null): { entries: MiniLedgerLike[]; readError: boolean } {
  if (raw == null || raw === '') return { entries: [], readError: false }
  try {
    const arr = JSON.parse(raw) as unknown
    if (!Array.isArray(arr)) return { entries: [], readError: true }
    return { entries: arr.filter((e): e is MiniLedgerLike => !!e && typeof e === 'object' && typeof (e as MiniLedgerLike).startedAt === 'number'), readError: false }
  } catch { return { entries: [], readError: true } }
}

function localDateStr(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export interface MiniTodayUsage {
  /** 展示项（有数据才出现）：如「请求 12」「Token 34,000」「费用 ¥1.23」「免费占比 60%」 */
  items: string[]
  hasData: boolean
}

export function todayUsageSummary(state: AppState, ledger: readonly MiniLedgerLike[], now: number = Date.now()): MiniTodayUsage {
  const today = localDateStr(now)
  const events = state.usage.filter(u => u.date === today)
  const items: string[] = []
  if (events.length > 0) {
    items.push(`请求 ${events.length}`)
    const tokens = events.reduce((s, e) => s + e.inputTokens + e.outputTokens, 0)
    if (tokens > 0) items.push(`Token ${tokens.toLocaleString('zh-CN')}`)
    const cost = events.reduce((s, e) => s + e.estimatedCost, 0)
    if (cost > 0) items.push(`费用 ¥${cost.toFixed(2)}`)
  }
  const start = new Date(now); start.setHours(0, 0, 0, 0)
  const todayLedger = ledger.filter(e => e.startedAt >= start.getTime())
  if (todayLedger.length > 0) {
    // 免费占比口径与结算卡一致：账号型自有额度 + 未绑付费账户的任务占比
    const free = todayLedger.filter(e => e.kind === 'account' || !e.accountId).length
    items.push(`免费占比 ${Math.round((free / todayLedger.length) * 100)}%`)
  }
  return { items, hasData: items.length > 0 }
}

// ---------------- 免费链状态文案 ----------------

export interface MiniChainRoute { label: string; available: boolean; reason?: string }

export function freeChainStatusText(mode: 'auto' | 'locked', routes: readonly MiniChainRoute[]): string {
  if (routes.length === 0) return '免费链：暂无可用路线（未启用免费账户）'
  const ok = routes.filter(r => r.available)
  const modeText = mode === 'locked' ? '手动锁定' : '自动切换'
  if (ok.length === 0) return `免费链：${routes.length} 条路线暂不可用（${modeText}）`
  return `免费链：${ok.length}/${routes.length} 条可用（${modeText}）`
}
