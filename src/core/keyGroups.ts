// Key 管理分组清单管理（v0.1.527）：分组从「随手填的文本」升级为可管理清单。
// 清单本体存 AppSettings.keyGroups（随 AppState 同步）；账户仍只存一个分组名
// （单选，不做多标签）。改名/删组时由界面层把账户的 group 字段一并改写：
// 删组只清分组名、账户回落「未分组」，绝不删账户（本模块只算清单，不动账户）。

/** 预置用途组（首次使用时种入；已有同名不重复建） */
export const PRESET_KEY_GROUPS: string[] = ['AI 助手', '工坊工具', '翻译', '图库', 'Agent 工作台', '备用']

/**
 * 生效分组清单 = 管理清单 ∪ 实际在用的组名（存量组不在清单里也要能筛能管）。
 * managed 为 undefined（从未管理过）时以预置组打底。
 */
export function effectiveKeyGroups(managed: string[] | undefined, inUse: string[]): string[] {
  const base = managed ? [...managed] : [...PRESET_KEY_GROUPS]
  const seen = new Set<string>()
  const out: string[] = []
  for (const g of [...base, ...inUse]) {
    const name = (g ?? '').trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}

/** 新建分组：返回新清单；重名/空名返回 null（界面据此提示） */
export function createKeyGroup(list: string[], name: string): string[] | null {
  const n = name.trim()
  if (!n || list.includes(n)) return null
  return [...list, n]
}

/** 改名：返回新清单；新名为空/与他组重名/旧名不存在返回 null */
export function renameKeyGroup(list: string[], oldName: string, newName: string): string[] | null {
  const n = newName.trim()
  if (!n || !list.includes(oldName)) return null
  if (n !== oldName && list.includes(n)) return null
  return list.map(g => (g === oldName ? n : g))
}

/** 删组：返回新清单；不存在返回 null */
export function deleteKeyGroup(list: string[], name: string): string[] | null {
  if (!list.includes(name)) return null
  return list.filter(g => g !== name)
}
