/**
 * v0.1.606 模型搜索联想（Ethan 定版）：输入 d/de 即联想全部含该字母/组合的模型，
 * 中文名同样适用。跨全部已添加平台 + 免费来源，不限当前分类/平台。
 * 匹配：模型名 / id / 平台名子串（不分大小写，中文子串）；排序：名称前缀命中
 * 优先，其次 id 前缀，再按名称。纯函数，索引由 AIView 组装。
 */
export interface SuggestEntry {
  /** 唯一键（optionKey + engineId + category） */
  id: string
  name: string
  modelId: string
  platformName: string
  category: string
  optionKey: string
  platformKey: string
  engineId?: string
  accountId?: string
}

export function suggestModels(entries: SuggestEntry[], query: string, limit = 50): SuggestEntry[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const scored: { e: SuggestEntry; rank: number }[] = []
  for (const e of entries) {
    const name = e.name.toLowerCase()
    const mid = e.modelId.toLowerCase()
    const plat = e.platformName.toLowerCase()
    let rank = -1
    if (name.startsWith(q)) rank = 0
    else if (mid.startsWith(q)) rank = 1
    else if (name.includes(q)) rank = 2
    else if (mid.includes(q)) rank = 3
    else if (plat.includes(q)) rank = 4
    if (rank >= 0) scored.push({ e, rank })
  }
  scored.sort((a, b) => a.rank - b.rank || a.e.name.localeCompare(b.e.name))
  return scored.slice(0, limit).map(x => x.e)
}
