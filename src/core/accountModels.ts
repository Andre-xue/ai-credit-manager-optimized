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
  return loadAccountModels()[accountId]?.models ?? []
}
