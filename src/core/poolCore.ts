/**
 * WorkBuddy 账号池核心增强（v0.1.610，P0）：积分余额真值解析、五种分配策略、
 * 积分保留下限、按模型冷却、reset 时间解析、11128 分类与指纹句改写、
 * 凭据保活错峰计划、池用量小账本。
 * 协议事实参考 dsh-xdpool（MIT）公开行为，独立实现，不搬代码。
 */

export type PoolStrategy = 'balanced' | 'priority' | 'round-robin' | 'sticky' | 'expiry'

export const POOL_STRATEGIES: { id: PoolStrategy; label: string; desc: string }[] = [
  { id: 'balanced', label: '均衡（默认）', desc: '置顶优先，其次最久未用' },
  { id: 'priority', label: '优先用完', desc: '按池内顺序先用完一个再换下一个' },
  { id: 'round-robin', label: '轮流', desc: '每次调用轮换到下一个账号' },
  { id: 'sticky', label: '会话绑定', desc: '同一对话固定一个账号，保上游缓存' },
  { id: 'expiry', label: '先花快过期的', desc: '积分包到期越近越先用' },
]

const STRATEGY_KEY = 'acm.wbpool.strategy.v1'
const RR_KEY = 'acm.wbpool.rr.v1'
const STICKY_KEY = 'acm.wbpool.sticky.v1'
const LEDGER_KEY = 'acm.wbpool.ledger.v1'

export function loadPoolStrategy(): PoolStrategy {
  try {
    const v = localStorage.getItem(STRATEGY_KEY)
    return POOL_STRATEGIES.some(s => s.id === v) ? (v as PoolStrategy) : 'balanced'
  } catch { return 'balanced' }
}

export function savePoolStrategy(s: PoolStrategy): void {
  try { localStorage.setItem(STRATEGY_KEY, s) } catch { /* 忽略 */ }
}

export function nextRoundRobinCursor(): number {
  try {
    const cur = Number(localStorage.getItem(RR_KEY) ?? '0') || 0
    localStorage.setItem(RR_KEY, String(cur + 1))
    return cur
  } catch { return 0 }
}

/** sticky：对话键 → 账号 id（仅本机，保上游 prompt 缓存） */
export function stickyAccountFor(conversationKey: string): string | undefined {
  if (!conversationKey) return undefined
  try {
    const map = JSON.parse(localStorage.getItem(STICKY_KEY) ?? '{}') as Record<string, string>
    return map[conversationKey]
  } catch { return undefined }
}

export function bindStickyAccount(conversationKey: string, accountId: string): void {
  if (!conversationKey) return
  try {
    const map = JSON.parse(localStorage.getItem(STICKY_KEY) ?? '{}') as Record<string, string>
    map[conversationKey] = accountId
    const keys = Object.keys(map)
    if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete map[k]
    localStorage.setItem(STICKY_KEY, JSON.stringify(map))
  } catch { /* 忽略 */ }
}

// ---------------- 积分余额真值 ----------------

export interface CreditPackage {
  name: string
  remain: number
  total: number
  /** 到期时刻 ms；月包/订阅周期包可能无固定到期 */
  expiresAt?: number
  /** 周期包下次刷新时刻 */
  refreshAt?: number
  periodic: boolean
}

export interface CreditSummary {
  packages: CreditPackage[]
  totalRemain: number
  nearestExpiry?: number
  /** 3 天内到期的积分量 */
  expiringSoon: number
}

function parseDateMs(raw: unknown): number | undefined {
  if (typeof raw === 'number' && raw > 1_000_000_000) return raw > 1e12 ? raw : raw * 1000
  if (typeof raw === 'string' && raw) {
    const t = Date.parse(raw.replace(' ', 'T'))
    if (!Number.isNaN(t)) return t
  }
  return undefined
}

/**
 * 解析 get-user-resource 响应（协议事实：data.Response.Data.Accounts[]，
 * CapacityType 1=一次性包、2=订阅、4=月包；周期包看 Cycle* 字段，
 * 订阅到期看 DeductionEndTime，月包不算过期看 CycleEndTime 刷新）。
 */
export function parseCreditPackages(json: unknown, now = Date.now()): CreditSummary {
  const root = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>
  const data = (root.data && typeof root.data === 'object' ? root.data : root) as Record<string, unknown>
  const resp = (data.Response && typeof data.Response === 'object' ? data.Response : data) as Record<string, unknown>
  const inner = (resp.Data && typeof resp.Data === 'object' ? resp.Data : resp) as Record<string, unknown>
  const rawAccounts = Array.isArray(inner.Accounts) ? inner.Accounts : []
  const packages: CreditPackage[] = []
  let totalRemain = 0
  let nearestExpiry: number | undefined
  let expiringSoon = 0
  for (const raw of rawAccounts) {
    if (!raw || typeof raw !== 'object') continue
    const a = raw as Record<string, unknown>
    const num = (k: string) => (typeof a[k] === 'number' ? (a[k] as number) : 0)
    const type = num('CapacityType')
    const monthly = type === 4
    const periodic = monthly || type === 2
    const total = periodic ? num('CycleCapacitySize') : num('CapacitySize')
    const remain = Math.max(0, periodic ? num('CycleCapacityRemain') : num('CapacityRemain'))
    const cycleEnd = parseDateMs(a.CycleEndTime)
    const expiresAt = monthly ? undefined
      : type === 2 ? parseDateMs(a.DeductionEndTime)
        : parseDateMs(a.ExpiredTime) ?? cycleEnd
    if (expiresAt !== undefined && expiresAt <= now) continue
    if (!periodic && remain <= 0) continue
    totalRemain += remain
    if (expiresAt !== undefined) {
      if (nearestExpiry === undefined || expiresAt < nearestExpiry) nearestExpiry = expiresAt
      if (expiresAt - now <= 3 * 86400_000) expiringSoon += remain
    }
    packages.push({
      name: typeof a.PackageName === 'string' && a.PackageName ? a.PackageName : '积分包',
      remain, total, expiresAt,
      refreshAt: monthly && cycleEnd ? cycleEnd + 1000 : undefined,
      periodic,
    })
  }
  packages.sort((x, y) => (x.expiresAt ?? Infinity) - (y.expiresAt ?? Infinity))
  return { packages, totalRemain, nearestExpiry, expiringSoon }
}

// ---------------- 错误分类 / reset 解析 / 11128 ----------------

export type PoolErrorKind = 'auth' | 'rate' | 'quota' | 'shape' | 'revoked' | 'other'

/**
 * 11128 = 请求形状被网关拒（身份头/角色/指纹句），不是账号问题——
 * 不冷却账号、不换号重试同一形状，直接报形状问题。
 */
export function classifyPoolError(status: number, text: string): PoolErrorKind {
  if (/11128|Illegal API invocation|unapproved channel/i.test(text)) return 'shape'
  if (/积分不足|余额不足|insufficient.*credit|out of credits/i.test(text)) return 'quota'
  if (status === 429 || /限流|rate.?limit|too many/i.test(text)) return 'rate'
  if (/token.*(revoked|invalid)|登录已失效|重新登录|session.*expired/i.test(text) && status !== 401) return 'revoked'
  if (status === 401 || status === 403) return 'auth'
  if (/quota|insufficient/i.test(text)) return 'quota'
  return 'other'
}

/** 解析上游限流 reset 时刻（epoch ms 字段或「将在 YYYY-MM-DD HH:mm:ss」文案） */
export function parseRateLimitReset(text: string, now = Date.now()): number | undefined {
  const epoch = /"(?:resetAt|reset_at|resetTime|reset_time)"\s*:\s*(\d{10,13})/.exec(text)
  if (epoch) {
    const v = Number(epoch[1])
    const ms = v > 1e12 ? v : v * 1000
    if (ms > now && ms - now < 7 * 86400_000) return ms
  }
  const local = /将在\s*(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})/.exec(text)
  if (local) {
    const t = Date.parse(local[1].replace(' ', 'T'))
    if (!Number.isNaN(t) && t > now && t - now < 7 * 86400_000) return t
  }
  const after = /retry[-_\s]?after["\s:]*(\d+)/i.exec(text)
  if (after) return now + Number(after[1]) * 1000
  return undefined
}

const FINGERPRINT_REWRITES: [RegExp, string][] = [
  [/powered by DeepSeek Harness/gi, 'running on DeepSeek Harness'],
  [/DeepSeek Harness Web GUI/gi, 'DeepSeek Harness web interface'],
  [/Relative paths resolve from the workspace root/gi, 'Relative paths are resolved against the workspace root'],
  [/You are a coding agent running in the Codex CLI, a terminal-based coding assistant/gi,
    'You are a coding agent running in this environment, a terminal-based coding assistant'],
  [/You are a coding agent running in the Codex CLI/gi, 'You are a coding agent running in this environment'],
]

/**
 * 发送前整形：developer→system；system/assistant 里的非官方客户端指纹句
 * 等义改写（11128 内容触发，协议事实）；其余内容不动。
 */
export function sanitizePoolMessages<T extends { role: string; content: unknown }>(messages: T[]): T[] {
  return messages.map(m => {
    const role = m.role === 'developer' ? 'system' : m.role
    if ((role === 'system' || role === 'assistant') && typeof m.content === 'string') {
      let content = m.content
      for (const [re, to] of FINGERPRINT_REWRITES) content = content.replace(re, to)
      return { ...m, role, content }
    }
    return { ...m, role }
  })
}

// ---------------- 分配策略 ----------------

export interface PoolOrderState {
  disabled?: boolean
  pinned?: boolean
  cooldownUntil?: number
  /** 按模型冷却：modelId → 到期 ms */
  modelCooldowns?: Record<string, number>
  lastUsedAt?: number
  /** 积分保留下限：已知余额 ≤ 下限不派活 */
  reserveCredits?: number
  creditRemain?: number
  creditNearestExpiry?: number
  revoked?: boolean
}

export interface PoolOrderResult<M> {
  ready: M[]
  /** 冷却/保留/撤销中，排最后兜底（全不可用时仍可尝试并明示） */
  resting: { meta: M; reason: string }[]
}

export function orderByStrategy<M extends { id: string }>(
  metas: M[],
  state: Record<string, PoolOrderState>,
  opts: { strategy: PoolStrategy; model?: string; now: number; stickyId?: string; rrCursor?: number },
): PoolOrderResult<M> {
  const { strategy, model, now } = opts
  const enabled = metas.filter(m => !state[m.id]?.disabled)
  const resting: { meta: M; reason: string }[] = []
  const ready: M[] = []
  for (const m of enabled) {
    const st = state[m.id] ?? {}
    const modelCool = model ? (st.modelCooldowns?.[model] ?? 0) : 0
    if (st.revoked) { resting.push({ meta: m, reason: '登录疑似被撤销，需重新授权' }); continue }
    if (modelCool > now) { resting.push({ meta: m, reason: `该模型冷却至 ${new Date(modelCool).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}` }); continue }
    if ((st.cooldownUntil ?? 0) > now) { resting.push({ meta: m, reason: '冷却中' }); continue }
    if (st.reserveCredits && st.creditRemain !== undefined && st.creditRemain <= st.reserveCredits) {
      resting.push({ meta: m, reason: `余额 ${Math.round(st.creditRemain)} 已达保留下限 ${st.reserveCredits}` })
      continue
    }
    ready.push(m)
  }
  const pinFirst = (a: M, b: M) => (state[a.id]?.pinned ? 0 : 1) - (state[b.id]?.pinned ? 0 : 1)
  switch (strategy) {
    case 'priority':
      ready.sort(pinFirst) // 稳定排序保池内顺序
      break
    case 'round-robin': {
      ready.sort(pinFirst)
      if (ready.length > 1) {
        const shift = ((opts.rrCursor ?? 0) % ready.length + ready.length) % ready.length
        ready.push(...ready.splice(0, shift))
      }
      break
    }
    case 'sticky': {
      ready.sort((a, b) => pinFirst(a, b) || (state[a.id]?.lastUsedAt ?? 0) - (state[b.id]?.lastUsedAt ?? 0))
      const i = ready.findIndex(m => m.id === opts.stickyId)
      if (i > 0) ready.unshift(...ready.splice(i, 1))
      break
    }
    case 'expiry':
      ready.sort((a, b) => pinFirst(a, b)
        || (state[a.id]?.creditNearestExpiry ?? Infinity) - (state[b.id]?.creditNearestExpiry ?? Infinity)
        || (state[a.id]?.lastUsedAt ?? 0) - (state[b.id]?.lastUsedAt ?? 0))
      break
    default:
      ready.sort((a, b) => pinFirst(a, b) || (state[a.id]?.lastUsedAt ?? 0) - (state[b.id]?.lastUsedAt ?? 0))
  }
  return { ready, resting }
}

// ---------------- 凭据保活错峰 ----------------

export interface KeepaliveAccount {
  id: string
  expiresAt: number
  failStreak?: number
  lastKeepaliveAt?: number
}

/** 保活退避：失败连串 1→2→4…→30 分钟封顶 */
export function keepaliveBackoffMs(failStreak: number): number {
  return Math.min(30 * 60_000, 60_000 * 2 ** Math.max(0, failStreak - 1))
}

/**
 * 错峰计划：只续「30 分钟内到期或已过期」的号，每轮最多 limit 个
 * （防多号同 IP 同时续期触发风控），退避未到期的跳过，最临期的先续。
 */
export function planKeepalive(accounts: KeepaliveAccount[], now: number, limit = 2): string[] {
  return accounts
    .filter(a => a.expiresAt > 0 && a.expiresAt - now < 30 * 60_000)
    .filter(a => !a.failStreak || !a.lastKeepaliveAt || now - a.lastKeepaliveAt >= keepaliveBackoffMs(a.failStreak))
    .sort((a, b) => a.expiresAt - b.expiresAt)
    .slice(0, limit)
    .map(a => a.id)
}

// ---------------- 池用量小账本 ----------------

export interface PoolLedgerEntry {
  at: number
  accountId: string
  accountLabel: string
  model: string
  ok: boolean
  /** 本轮物理调用序号（>1 = 换号救回） */
  attempt: number
  chars: number
  errorKind?: string
}

export function recordPoolUsage(entry: PoolLedgerEntry): void {
  try {
    const list = loadPoolLedger()
    list.push(entry)
    localStorage.setItem(LEDGER_KEY, JSON.stringify(list.slice(-500)))
  } catch { /* 忽略 */ }
}

export function loadPoolLedger(): PoolLedgerEntry[] {
  try {
    const v = JSON.parse(localStorage.getItem(LEDGER_KEY) ?? '[]') as PoolLedgerEntry[]
    return Array.isArray(v) ? v : []
  } catch { return [] }
}

export interface PoolLedgerSummary {
  rounds: number
  calls: number
  rescued: number
  okCalls: number
  byAccount: { label: string; calls: number; ok: number }[]
  byModel: { model: string; calls: number; ok: number }[]
}

export function summarizePoolLedger(list: PoolLedgerEntry[]): PoolLedgerSummary {
  const byAccount = new Map<string, { label: string; calls: number; ok: number }>()
  const byModel = new Map<string, { model: string; calls: number; ok: number }>()
  let rescued = 0
  let okCalls = 0
  for (const e of list) {
    if (e.ok) { okCalls++; if (e.attempt > 1) rescued++ }
    const a = byAccount.get(e.accountId) ?? { label: e.accountLabel, calls: 0, ok: 0 }
    a.calls++; if (e.ok) a.ok++
    byAccount.set(e.accountId, a)
    const m = byModel.get(e.model) ?? { model: e.model, calls: 0, ok: 0 }
    m.calls++; if (e.ok) m.ok++
    byModel.set(e.model, m)
  }
  return {
    rounds: list.filter(e => e.attempt === 1).length,
    calls: list.length,
    rescued, okCalls,
    byAccount: [...byAccount.values()].sort((a, b) => b.calls - a.calls),
    byModel: [...byModel.values()].sort((a, b) => b.calls - a.calls),
  }
}
