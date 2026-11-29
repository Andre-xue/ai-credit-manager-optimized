// 账户模型目录缓存（v0.1.527，仅本机）：健康检查 / 添加账户 / AI 助手拉到
// 某账户的 /v1/models 列表后存一份，供 Key 管理展示「功能分布计数」与
// 详情里的逐模型分类。只是展示缓存，不是事实源：拉不到时不编造，
// 界面如实显示「尚未拉取」。
export const ACCOUNT_MODELS_KEY = 'acm.accountModels.v1'

export interface AccountModelList {
  models: string[]
  fetchedAt: number
}

export function loadAccountModels(): Record<string, AccountModelList> {
  try {
    const raw = localStorage.getItem(ACCOUNT_MODELS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const out: Record<string, AccountModelList> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const rec = v as AccountModelList
      if (rec && Array.isArray(rec.models)) out[k] = { models: rec.models.filter(m => typeof m === 'string'), fetchedAt: typeof rec.fetchedAt === 'number' ? rec.fetchedAt : 0 }
    }
    return out
  } catch { return {} }
}

export function saveAccountModels(accountId: string, models: string[]): void {
  if (!accountId || !models.length) return
  try {
    const all = loadAccountModels()
    all[accountId] = { models: [...new Set(models)], fetchedAt: Date.now() }
    localStorage.setItem(ACCOUNT_MODELS_KEY, JSON.stringify(all))
  } catch { /* 本机存储不可用时不阻塞主流程 */ }
}

export function accountModelsOf(accountId: string): string[] {
  const fetched = loadAccountModels()[accountId]?.models ?? []
  // v0.1.541：有效目录 = 拉取目录 ∪ 手动添加（同 id 以拉取为准，手动条目让位
  // 但不删——拉取目录哪天又缺了它，手动条目自动回来）。消费方（助手引擎
  // 清单/探测目标、翻译服务商）都只认这份有效目录；原始拉取目录走 loadAccountModels。
  const manual = manualModelsOf(accountId).map(e => e.id).filter(id => !fetched.includes(id))
  return [...fetched, ...manual]
}

// ---------------- 手动添加模型（v0.1.541，仅本机） ----------------
// 平台 /models 没列出、但实际可调用的模型（如 Kimi 的 moonshot-v1-*-vision-preview），
// 由用户在 Key 管理编辑弹窗里按名补进账户目录。存储仅本机（与手动改类
// overrides 同口径，不云同步）；类型在添加时选定并写入手动改类 overrides，
// 之后仍可在目录列表里改类。账户重新拉取目录不动这份存储，手动条目不丢失。
export const MANUAL_MODELS_KEY = 'acm.manualModels.v1'

export interface ManualModelEntry {
  id: string
  /** 可选显示名；缺省用模型 id 本身 */
  name?: string
}

export function loadManualModels(): Record<string, ManualModelEntry[]> {
  try {
    const raw = localStorage.getItem(MANUAL_MODELS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const out: Record<string, ManualModelEntry[]> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(v)) continue
      const list: ManualModelEntry[] = []
      const seen = new Set<string>()
      for (const item of v) {
        const e = item as ManualModelEntry
        if (e && typeof e.id === 'string' && e.id.trim() && !seen.has(e.id)) {
          seen.add(e.id)
          list.push({ id: e.id, ...(typeof e.name === 'string' && e.name.trim() ? { name: e.name } : {}) })
        }
      }
      if (list.length) out[k] = list
    }
    return out
  } catch { return {} }
}

export function manualModelsOf(accountId: string): ManualModelEntry[] {
  return loadManualModels()[accountId] ?? []
}

function saveManualModels(all: Record<string, ManualModelEntry[]>): void {
  try { localStorage.setItem(MANUAL_MODELS_KEY, JSON.stringify(all)) } catch { /* 本机存储不可用时不阻塞 */ }
}

/** 添加一条手动模型；已存在（同账户同 id）返回 false */
export function addManualModel(accountId: string, entry: ManualModelEntry): boolean {
  const id = entry.id?.trim()
  if (!accountId || !id) return false
  const all = loadManualModels()
  const list = all[accountId] ?? []
  if (list.some(e => e.id === id)) return false
  all[accountId] = [...list, { id, ...(entry.name?.trim() ? { name: entry.name.trim() } : {}) }]
  saveManualModels(all)
  return true
}

/** 删除一条手动模型（只删手动条目，不动拉取目录） */
export function removeManualModel(accountId: string, modelId: string): void {
  const all = loadManualModels()
  const list = all[accountId]
  if (!list) return
  const next = list.filter(e => e.id !== modelId)
  if (next.length) all[accountId] = next
  else delete all[accountId]
  saveManualModels(all)
}
