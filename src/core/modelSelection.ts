// AI 助手完整模型选择的持久化（v0.1.543，Ethan 09:39 定：记住上次选中的模型）。
// 此前只有选项 key 走 saveModel（acm.ai.model）存了下来，自有账户的引擎
// 选择（engineId/归属账户/回显名）与推理档位都是会话内状态——退出应用再
// 打开、或切到别的模块再切回来，平台还在、模型却回到默认/空回显。
// 这里把完整选择存一份本机记录（与 saveModel 同口径：localStorage、仅本机、
// 不进云同步）：分类、平台、模型 key、引擎 id、归属账户、回显名、推理档位。
// AIView 挂载时以此初始化各状态，目录到达后再按归属对账核对。
export interface SavedModelSelection {
  category: string
  platformKey: string
  modelKey: string
  engineId: string
  engineOwnerId: string
  engineName: string
  reasoning: string
  /** 已选模型所属类型（分类名，如「文本（文字）型」）：回显四段里的类型段
   * 在目录/选项未恢复前先按它显示（v0.1.543 四段回显增量） */
  typeName: string
}

export const MODEL_SELECTION_KEY = 'acm.ai.selection.v1'

export const EMPTY_MODEL_SELECTION: SavedModelSelection = {
  category: '', platformKey: '', modelKey: '', engineId: '', engineOwnerId: '', engineName: '', reasoning: '', typeName: '',
}

export function loadModelSelection(): SavedModelSelection | null {
  try {
    const raw = localStorage.getItem(MODEL_SELECTION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<SavedModelSelection>
    if (!parsed || typeof parsed !== 'object') return null
    const str = (v: unknown) => (typeof v === 'string' ? v : '')
    return {
      category: str(parsed.category),
      platformKey: str(parsed.platformKey),
      modelKey: str(parsed.modelKey),
      engineId: str(parsed.engineId),
      engineOwnerId: str(parsed.engineOwnerId),
      engineName: str(parsed.engineName),
      reasoning: str(parsed.reasoning),
      typeName: str(parsed.typeName),
    }
  } catch { return null }
}

export function saveModelSelection(sel: SavedModelSelection): void {
  try { localStorage.setItem(MODEL_SELECTION_KEY, JSON.stringify(sel)) } catch { /* 忽略 */ }
}

export function clearModelSelection(): void {
  try { localStorage.removeItem(MODEL_SELECTION_KEY) } catch { /* 忽略 */ }
}
