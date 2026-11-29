import { PROVIDER_MAP } from '../data/providers'

// 开窗按钮回显文案组装（v0.1.543 根治 541/542 遗留：模型段被整段丢弃；
// Ethan 09:41 点选扩为四段）。
// 定版口径：回显恒为「平台 · 类型 · 模型 · 推理档位」四段，任何一段不许缺失。
// 542 前的实现用 .filter(Boolean) 拼段：自有账户的 engineId 是会话内状态、
// 重启后为空，模型名算出空串就被整段滤掉（Ethan 09:36 截图「DeepSeek ·
// 推理 High」）。这里把每段的回落链收成纯函数：
//   模型段（自有账户）：清单显示名 → 点选/存档回显名（id 一致才用）→ 原始
//     engineId → 占位「未选模型」
//   模型段（其余平台）：选项模型名 → 占位
//   类型段：已选模型所属分类（与悬浮窗顶部类型标签条同一数据源，即选项的
//     category：免费模型/通用型/文本（文字）型…）→ 存档类型 → 「通用」；
//     呈现时去掉尾字「型」（文本（文字）型 → 文本（文字）、生图型 → 生图）。
// 平台名与模型名同名时照常两段都显示（不做同名去重）。
export const POP_ECHO_NO_MODEL = '未选模型'
export const POP_ECHO_NO_PLATFORM = '未选平台'
export const POP_ECHO_FALLBACK_TYPE = '通用'

/**
 * 平台段简称（仅开窗按钮回显用，Ethan 09:46 定）：providers 数据侧 echoName
 * 优先（如硅基流动→硅基、OpenRouter→OR、TokenRouter→TR），缺省回落平台名
 * 本身（多数平台名已短）。APIsFreeLLM 是免费通道的平台名（不在 providers
 * 目录里），单独映射 FreeLLM。悬浮窗平台列等其他界面不走这里、保持全名。
 */
export function popEchoPlatformName(platformName: string, providerId?: string | null): string {
  if (providerId) {
    const def = PROVIDER_MAP[providerId]
    if (def?.echoName) return def.echoName
  }
  if (platformName === 'APIsFreeLLM') return 'FreeLLM'
  return platformName
}

/** 推理段只显示状态词（Ethan 09:46 定）：Off 显示「关闭」，其余就是档位词本身 */
export function popEchoReasoningLabel(level: string): string {
  return level === 'Off' ? '关闭' : level
}

export interface PopEchoModelInput {
  isAccount: boolean
  /** 自有账户：当前清单里已选引擎的显示名（find 不到为 null） */
  selectedEngineName?: string | null
  /** 自有账户：当前 engineId（可为空串） */
  engineId?: string
  /** 自有账户：点选时/存档恢复的回显名（id 与 engineId 一致才可用） */
  engineEcho?: { id: string; name: string } | null
  /** 其余平台：已选选项的模型名（平台不匹配/未选为 null） */
  optionModelName?: string | null
}

/** 模型段文案：按回落链取值，永不返回空串 */
export function popEchoModelName(input: PopEchoModelInput): string {
  if (input.isAccount) {
    if (input.selectedEngineName) return input.selectedEngineName
    if (input.engineId && input.engineEcho && input.engineEcho.id === input.engineId && input.engineEcho.name) {
      return input.engineEcho.name
    }
    if (input.engineId) return input.engineId
    return POP_ECHO_NO_MODEL
  }
  if (input.optionModelName) return input.optionModelName
  return POP_ECHO_NO_MODEL
}

/** 类型段文案：分类名去掉尾字「型」；分类与存档都未知时回落「通用」，永不空。
 * 注意「免费模型」尾字虽是「型」但那是「模型」的型、不是类型后缀，不剥。 */
export function popEchoTypeLabel(category: string | null | undefined, savedType?: string | null): string {
  const raw = (category && category.trim()) || (savedType && savedType.trim()) || ''
  if (!raw) return POP_ECHO_FALLBACK_TYPE
  return raw.length > 2 && raw.endsWith('型') && !raw.endsWith('模型') ? raw.slice(0, -1) : raw
}

export interface PopEchoSegments {
  platform: string
  type: string
  model: string
  reasoning: string
}

/** 四段回显的各段文案（UI 用小字标签样式单独渲染类型段，故先分段再拼） */
export function popEchoSegments(input: {
  platformName: string
  category?: string | null
  savedType?: string | null
  model: PopEchoModelInput
  reasoningLabel: string
}): PopEchoSegments {
  // v0.1.547 空段根治（Ethan 手机录屏实证坏例「免费模型 · 免费模型 · · 关闭」）：
  // 选了分类但未选具体模型/平台时，调用方曾拿分类名兜底平台段、模型段又落空，
  // 四段里两段重复一段空。这里在组装层兜死：每段先 trim，空段一律换占位；
  // 平台段与分类名相同（未选平台时被分类名冒充）一律换「未选平台」占位。
  const catRaw = (input.category ?? '').trim() || (input.savedType ?? '').trim()
  let platform = (input.platformName ?? '').trim()
  if (!platform || (catRaw && platform === catRaw)) platform = POP_ECHO_NO_PLATFORM
  const model = popEchoModelName(input.model).trim() || POP_ECHO_NO_MODEL
  const reasoning = (input.reasoningLabel ?? '').trim() || '关闭'
  return {
    platform,
    type: popEchoTypeLabel(input.category, input.savedType),
    model,
    reasoning,
  }
}

/** 完整四段回显文本：「平台 · 类型 · 模型 · 推理 X」 */
export function composePopEcho(input: Parameters<typeof popEchoSegments>[0]): string {
  const s = popEchoSegments(input)
  return [s.platform, s.type, s.model, s.reasoning].join(' · ')
}
