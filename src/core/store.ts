import type { AppState, Account, QuotaSnapshot, CheckinRecord, UsageEvent, AccountMode, BenefitMark } from './types'

const STORAGE_KEY = 'acm.state.v1'

export function todayISO(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function emptyState(): AppState {
  return {
    version: 1,
    accounts: [],
    quotas: [],
    checkins: [],
    benefitMarks: [],
    usage: [],
    settings: {
      vaultInitialized: false, monthlyBudget: 200, checkinReminder: true, checkinProviders: [],
      alertDays: 7, defaultUnit: 'credit', backupReminder: true, backupReminderDays: 7,
      unlockMethod: 'password',
      uiStyle: 'claude', uiMotion: true,
      unitPrices: {},
      // 本地服务默认全开；8G 内存由工具函数在首次使用时收敛为仅开一个
      localServices: { ollama: true, comfyui: true, lmstudio: true },
    },
  }
}

export function loadState(): AppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return emptyState()
    const parsed = JSON.parse(raw) as AppState
    const merged: AppState = {
      ...emptyState(),
      ...parsed,
      settings: { ...emptyState().settings, ...(parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {}) },
    }
    // v0.1.539（N1）：本机存储被写坏时数组字段可能不是数组，渲染期 .map/.filter
    // 会直接抛错——合并后逐个 Array.isArray 兜底，非数组一律回落空数组
    // （导入路径的形状校验在 importState，两条路径互不替代）。
    const asArray = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])
    merged.accounts = asArray(merged.accounts)
    merged.quotas = asArray(merged.quotas)
    merged.checkins = asArray(merged.checkins)
    merged.benefitMarks = asArray(merged.benefitMarks)
    merged.usage = asArray(merged.usage)
    // v0.1.539（M2/M4）：存量若已超保留上限，加载时一并收敛（只裁最旧的）
    if (merged.usage.length > USAGE_EVENT_LIMIT) merged.usage = merged.usage.slice(-USAGE_EVENT_LIMIT)
    if (merged.benefitMarks.length > BENEFIT_MARK_LIMIT) merged.benefitMarks = merged.benefitMarks.slice(-BENEFIT_MARK_LIMIT)
    return merged
  } catch {
    return emptyState()
  }
}

export function saveState(state: AppState): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingState: AppState | null = null

/** 防抖持久化：频繁 setState 时避免每次都同步 JSON.stringify + 主线程 IO */
export function saveStateDebounced(state: AppState): void {
  pendingState = state
  if (saveTimer !== null) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    if (pendingState) saveState(pendingState)
    pendingState = null
    saveTimer = null
  }, 250)
}

/** 立即落盘（页面隐藏/卸载、关键操作后调用），避免防抖窗口内丢失 */
export function flushState(): void {
  if (saveTimer !== null) { clearTimeout(saveTimer); saveTimer = null }
  if (pendingState) { saveState(pendingState); pendingState = null }
}

/** 局部更新设置项 */
export function updateSettings(state: AppState, patch: Partial<AppState['settings']>): AppState {
  return { ...state, settings: { ...state.settings, ...patch } }
}

/** 清空业务数据（保留设置与保险箱状态） */
export function clearAllData(state: AppState): AppState {
  return { ...state, accounts: [], quotas: [], checkins: [], usage: [], benefitMarks: [] }
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export function addAccount(
  state: AppState,
  input: { providerId: string; label: string; mode: AccountMode; encryptedKey?: string; keyFingerprint?: string; apiUrl?: string; note?: string },
): AppState {
  const now = new Date().toISOString()
  const account: Account = { id: uid('acc'), ...input, createdAt: now, updatedAt: now }
  // 新账户放到最前（API Key 管理页置顶显示）
  return { ...state, accounts: [account, ...state.accounts] }
}

/** 局部更新账户（编辑名称/API 地址/备注/密钥等） */
export function updateAccount(state: AppState, accountId: string, patch: Partial<Account>): AppState {
  return {
    ...state,
    accounts: state.accounts.map(a => a.id === accountId ? { ...a, ...patch, updatedAt: new Date().toISOString() } : a),
  }
}

export function removeAccount(state: AppState, accountId: string): AppState {
  return {
    ...state,
    accounts: state.accounts.filter((a) => a.id !== accountId),
    quotas: state.quotas.filter((q) => q.accountId !== accountId),
    usage: state.usage.filter((u) => u.accountId !== accountId),
    checkins: state.checkins.filter((c) => c.accountId !== accountId),
  }
}

/** 每个账户保留的最近快照数量上限（用于用量速度预测） */
export const QUOTA_HISTORY_LIMIT = 90

/**
 * 追加一条额度快照。保留历史（上限 QUOTA_HISTORY_LIMIT），以便计算消耗速度。
 * 取当前额度请用 latestQuota()，不要用 quotas.find()。
 */
export function upsertQuota(state: AppState, quota: Omit<QuotaSnapshot, 'id' | 'capturedAt' | 'source'> & { source?: QuotaSnapshot['source'] }): AppState {
  const snapshot: QuotaSnapshot = {
    id: uid('q'),
    capturedAt: new Date().toISOString(),
    source: quota.source ?? 'manual',
    ...quota,
  }
  const history = [...state.quotas, snapshot].sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))
  // 仅对该账户裁剪，保留其他账户历史
  const mine = history.filter((q) => q.accountId === quota.accountId)
  if (mine.length <= QUOTA_HISTORY_LIMIT) return { ...state, quotas: history }
  const trimmedIds = new Set(mine.slice(-QUOTA_HISTORY_LIMIT).map((q) => q.id))
  return { ...state, quotas: history.filter((q) => q.accountId !== quota.accountId || trimmedIds.has(q.id)) }
}

/** 取账户最新额度快照（按 capturedAt，时间相同时取数组中靠后的） */
export function latestQuota(quotas: QuotaSnapshot[], accountId: string): QuotaSnapshot | undefined {
  let latest: QuotaSnapshot | undefined
  let latestIdx = -1
  quotas.forEach((q, idx) => {
    if (q.accountId !== accountId) return
    if (!latest || q.capturedAt > latest.capturedAt || (q.capturedAt === latest.capturedAt && idx > latestIdx)) {
      latest = q
      latestIdx = idx
    }
  })
  return latest
}

export function toggleCheckin(state: AppState, providerId: string, accountId?: string): AppState {
  const date = todayISO()
  const existing = state.checkins.find(
    (c) => c.providerId === providerId && c.date === date && (accountId ? c.accountId === accountId : !c.accountId),
  )
  if (existing) {
    return {
      ...state,
      checkins: state.checkins.map((c) => (c.id === existing.id ? { ...c, done: !c.done } : c)),
    }
  }
  const record: CheckinRecord = { id: uid('ci'), providerId, accountId, date, done: true }
  return { ...state, checkins: [...state.checkins, record] }
}

/** 福利标记保留上限（v0.1.539 M4）：按天追加、无裁剪会随年限单调增长；
 * 与 AUDIT_CAP 同口径按总量封顶只裁最旧——「一次性」标记数量极少，不会误伤 */
export const BENEFIT_MARK_LIMIT = 1000

/** 标记福利为"本人已处理"（daily 按当天记录，其他类型只记一次） */
export function markBenefit(state: AppState, benefitId: string, kind: 'daily' | 'other'): AppState {
  const date = todayISO()
  const exists = state.benefitMarks.some(m =>
    m.benefitId === benefitId && (kind === 'daily' ? m.date === date : true),
  )
  if (exists) return state
  const marks = [...state.benefitMarks, { benefitId, date }]
  return { ...state, benefitMarks: marks.length > BENEFIT_MARK_LIMIT ? marks.slice(-BENEFIT_MARK_LIMIT) : marks }
}

/** 用量事件保留上限（v0.1.539 M2）：每次 API 调用/签到都追加一条，原先零
 * 裁剪——AppState 每次保存整份序列化且参与云同步，体积随年限单调增长。
 * 按总量封顶只裁最旧（与 quotas 的 QUOTA_HISTORY_LIMIT、审计 AUDIT_CAP 同
 * 口径），用量页的历史聚合只依赖近期数据，不受影响 */
export const USAGE_EVENT_LIMIT = 5000

export function addUsageEvent(state: AppState, event: Omit<UsageEvent, 'id'>): AppState {
  const usage = [...state.usage, { ...event, id: uid('u') }]
  return { ...state, usage: usage.length > USAGE_EVENT_LIMIT ? usage.slice(-USAGE_EVENT_LIMIT) : usage }
}

export function exportState(state: AppState): string {
  // 导出不含加密密钥与校验位，避免保险箱被离线爆破
  const safe: AppState = {
    ...state,
    accounts: state.accounts.map(({ encryptedKey: _ek, keyFingerprint: _kf, ...rest }) => rest),
    // 密钥不随备份迁移，保险箱状态也必须重置，否则跨设备导入后 UI 矛盾
    settings: { ...state.settings, vaultInitialized: false },
  }
  return JSON.stringify(safe, null, 2)
}

/**
 * 账户条目基础形状校验（v0.1.535）：只验最小集——是对象、id/providerId/label/mode
 * 类型正确；createdAt/updatedAt 等历史备份可能缺失的字段不验，避免误伤旧格式。
 * 返回 null 表示通过，否则返回问题描述。
 */
export function accountShapeProblem(a: unknown): string | null {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return '不是有效的账户对象'
  const r = a as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id) return '缺少账户 id'
  if (typeof r.providerId !== 'string' || !r.providerId) return '缺少 providerId'
  if (typeof r.label !== 'string') return 'label 不是文字'
  if (typeof r.mode !== 'string' || !r.mode) return '缺少 mode'
  return null
}

/** 附属数组的坏条目（非对象）直接剔除，不整单拒绝 */
function keepObjectEntries(v: unknown): unknown[] {
  if (!Array.isArray(v)) return []
  return v.filter(x => !!x && typeof x === 'object' && !Array.isArray(x))
}

export function importState(json: string): AppState {
  const parsed = JSON.parse(json) as Partial<AppState> | null
  if (!parsed || typeof parsed !== 'object' || !parsed.accounts || !Array.isArray(parsed.accounts)) {
    throw new Error('文件格式不正确')
  }
  // 账户是核心数据：任一条形状坏了整单拒绝并指出位置，不静默吞
  for (let i = 0; i < parsed.accounts.length; i++) {
    const problem = accountShapeProblem(parsed.accounts[i])
    if (problem) throw new Error(`文件格式不正确：第 ${i + 1} 条账户${problem}，已取消导入`)
  }
  // 兼容早期版本：确保所有数组字段存在
  return {
    version: parsed.version ?? 1,
    accounts: parsed.accounts,
    quotas: keepObjectEntries(parsed.quotas) as AppState['quotas'],
    checkins: keepObjectEntries(parsed.checkins) as AppState['checkins'],
    benefitMarks: keepObjectEntries((parsed as any).benefitMarks) as AppState['benefitMarks'],
    usage: keepObjectEntries(parsed.usage) as AppState['usage'],
    settings: { ...emptyState().settings, ...(parsed.settings ?? {}) },
  }
}

/** 按 benefitId+date 去重合并福利标记 */
function mergeBenefitMarks(local: BenefitMark[], incoming: BenefitMark[]): BenefitMark[] {
  const key = (m: BenefitMark) => `${m.benefitId}@${m.date}`
  const seen = new Set(local.map(key))
  return [...local, ...incoming.filter(m => !seen.has(key(m)))]
}

/** 按 id 去重合并两份状态（导入用）：本地数据优先，追加导入中的新条目 */
export function mergeState(local: AppState, incoming: AppState): AppState {
  const byId = <T extends { id: string }>(a: T[], b: T[]): T[] => {
    const seen = new Set(a.map(x => x.id))
    return [...a, ...b.filter(x => !seen.has(x.id))]
  }
  const inSettings = incoming.settings ?? emptyState().settings
  return {
    version: Math.max(local.version ?? 1, incoming.version ?? 1),
    accounts: byId(local.accounts, incoming.accounts),
    quotas: byId(local.quotas, incoming.quotas),
    checkins: byId(local.checkins, incoming.checkins),
    usage: byId(local.usage, incoming.usage),
    benefitMarks: mergeBenefitMarks(local.benefitMarks ?? [], incoming.benefitMarks ?? []),
    settings: {
      ...inSettings,
      ...local.settings,
      // 单价校准表取并集，本地值优先
      unitPrices: { ...(inSettings.unitPrices ?? {}), ...(local.settings.unitPrices ?? {}) },
      monthlyBudget: Math.max(local.settings.monthlyBudget, inSettings.monthlyBudget),
    },
  }
}
