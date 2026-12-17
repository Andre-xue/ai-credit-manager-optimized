// 模型选择器平台显示开关（v0.1.672，预览
// zhang-hao-qian-dao-she-zhi-ping-tai-xian-shi-yu-lan 定版）：
// 账号/签到设置页「模型选择器显示」卡，国内/国外横向两列，每平台一个开关。
// 口径：默认全开；只控制 AI 助手模型选择器「账号池」里显不显示该平台，
// 不删账号、不停签到；已选模型即使平台被关也保留原位（调用方豁免已选项）。
// 尚无聊天路由的平台（灵犀/DuMate/小浣熊/Qoder）开关先存下，
// 日后进选择器时按同一份开关显示，不造假发送入口。

export type SelectorPlatformId =
  | 'workbuddy' | 'marvis' | 'autoclaw' | 'doubao' | 'teleagent' | 'minimax'
  | 'lingxi' | 'dumate' | 'xiaohuanxiong' | 'qoder-cn'
  | 'autoclaw-intl' | 'qoder-intl'

export interface SelectorPlatform {
  id: SelectorPlatformId
  name: string
  region: 'cn' | 'intl'
  short: string
  color: string
}

/** 设置卡清单（与账号/签到主页平台卡同名同色，国内 10 / 国外 2） */
export const SELECTOR_PLATFORMS: SelectorPlatform[] = [
  { id: 'workbuddy', name: 'WorkBuddy', region: 'cn', short: 'W', color: '#5b8def' },
  { id: 'marvis', name: 'Marvis', region: 'cn', short: 'M', color: '#2aa198' },
  { id: 'autoclaw', name: 'AutoClaw', region: 'cn', short: 'A', color: '#e0653a' },
  { id: 'doubao', name: '豆包', region: 'cn', short: '豆', color: '#4a7dd4' },
  { id: 'teleagent', name: '天翼 AI', region: 'cn', short: '天', color: '#d6455b' },
  { id: 'minimax', name: 'MiniMax', region: 'cn', short: 'M', color: '#c0272d' },
  { id: 'lingxi', name: 'WPS 灵犀', region: 'cn', short: 'W', color: '#e03e2d' },
  { id: 'dumate', name: '百度 DuMate', region: 'cn', short: '百', color: '#306eff' },
  { id: 'xiaohuanxiong', name: '商汤小浣熊', region: 'cn', short: '小', color: '#7a5af8' },
  { id: 'qoder-cn', name: 'Qoder（国内版）', region: 'cn', short: 'Q', color: '#3c404c' },
  { id: 'autoclaw-intl', name: 'AutoClaw 国际', region: 'intl', short: 'A', color: '#e0653a' },
  { id: 'qoder-intl', name: 'Qoder（国际版）', region: 'intl', short: 'Q', color: '#3c404c' },
]

const KEY = 'acm.modelSelector.platforms.v1'
export const SELECTOR_VISIBILITY_EVENT = 'acm-model-selector-visibility'

function readPrefs(): Partial<Record<SelectorPlatformId, boolean>> {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<Record<SelectorPlatformId, boolean>>
    return j && typeof j === 'object' ? j : {}
  } catch { return {} }
}

/** 平台是否显示在模型选择器（默认开） */
export function isSelectorPlatformVisible(id: SelectorPlatformId): boolean {
  return readPrefs()[id] !== false
}

export function setSelectorPlatformVisible(id: SelectorPlatformId, on: boolean): void {
  try {
    const prefs = readPrefs()
    prefs[id] = on
    localStorage.setItem(KEY, JSON.stringify(prefs))
  } catch { /* 忽略 */ }
  try { window.dispatchEvent(new Event(SELECTOR_VISIBILITY_EVENT)) } catch { /* 非浏览器环境 */ }
}

/**
 * 模型选项键 → 所属开关平台（非账号池选项返回 null，不受开关管）。
 * AutoClaw 国内/国际同池一个胶囊：任一站开着就显示，两站都关才隐藏。
 */
export function selectorPlatformIdsOfOptionKey(key: string): SelectorPlatformId[] | null {
  if (key.startsWith('wbpool:')) return ['workbuddy']
  if (key.startsWith('marvis:')) return ['marvis']
  if (key.startsWith('autoclaw:')) return ['autoclaw', 'autoclaw-intl']
  if (key.startsWith('doubao:')) return ['doubao']
  if (key.startsWith('teleagent:')) return ['teleagent']
  if (key.startsWith('minimax:')) return ['minimax']
  if (key.startsWith('lingxi:')) return ['lingxi']
  if (key.startsWith('dumate:')) return ['dumate']
  if (key.startsWith('xiaohuanxiong:')) return ['xiaohuanxiong']
  if (key.startsWith('qoder-cn:')) return ['qoder-cn']
  if (key.startsWith('qoder-intl:')) return ['qoder-intl']
  return null
}

/** 选项是否被显示开关挡住（已选项豁免由调用方处理，保留原位） */
export function isOptionHiddenBySelector(key: string): boolean {
  const ids = selectorPlatformIdsOfOptionKey(key)
  if (!ids) return false
  return !ids.some(id => isSelectorPlatformVisible(id))
}
