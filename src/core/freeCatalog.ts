// ============================================================
// 免费模型目录（v0.1.602）：国内 / 国外分组 + 实时清单口径。
//
// 覆盖边界（界面与交付报告同口径，不承诺字面「全网所有」）：
// - 国外：Zen / Kilo 免 Key 公共网关实时 /models 筛免费档；
//   OpenRouter 公开 /models 筛 pricing=0（清单免 Key 可拉，调用需
//   用户自己的 OpenRouter Key，未添加账户时只列「填 Key 后可用」）；
//   APIsFreeLLM 测通后出现；Inferbase / One AI / AnyAPI /
//   TokenRouter 等已添加账户按其 Key 实时目录筛免费模型。
// - 国内：不存在匿名公共网关。已添加的国内账户用其 Key 实时拉
//   /models（既有引擎目录通道），按免费命名 / 预置倍率 0 /
//   试用口径筛；未添加的国内平台列「可添加」入口与免费说明
//   （预置文案标注核查日期，额度以官方控制台为准，不编造数字）。
// 全网不存在统一的免费模型注册表，以上即为「所有」的实际边界。
// ============================================================

/** 免费来源地区：国内 / 国外（按平台运营方归属，不按模型厂商） */
export type FreeRegion = 'domestic' | 'foreign'

/** 免费口径：免 Key 公共通道 / 账户免费额度 / 试用额度 */
export type FreeKind = 'nokey' | 'account' | 'trial'

export const FREE_KIND_LABEL: Record<FreeKind, string> = {
  nokey: '免 Key',
  account: '账户免费额度',
  trial: '试用额度',
}

/** 目录内国内平台（运营方在国内；含国内聚合/云厂商） */
export const DOMESTIC_PROVIDER_IDS: ReadonlySet<string> = new Set([
  'deepseek', 'qwen', 'kim', 'doubao', 'workbuddy', 'glm', 'tencent',
  'siliconflow', 'baichuan', 'minimax', 'stepfun', 'moma', 'kling', 'hailuo',
])

export function regionOfProvider(providerId: string | undefined | null): FreeRegion {
  return providerId && DOMESTIC_PROVIDER_IDS.has(providerId) ? 'domestic' : 'foreign'
}

/**
 * 已添加账户是否进「免费模型」分类平台列（v0.1.608 Ethan 定案）：
 * - 国内排只留 WorkBuddy 账号池入口，国内账户平台胶囊全部撤下
 *   （账户本身在各自分类里照常可用，只是不再进免费分类）；
 * - 国外只进确有免费车道的平台（免费链四家 + OpenRouter 零价档 +
 *   Gemini 免费层 + Groq 免费配额），纯付费平台不冒充免费。
 */
export const FOREIGN_FREE_PROVIDER_IDS: ReadonlySet<string> = new Set([
  'inferbase', 'oneai', 'anyapi', 'tokenrouter', 'openrouter', 'gemini', 'groq',
])

export function accountInFreeCategory(providerId: string): boolean {
  return FOREIGN_FREE_PROVIDER_IDS.has(providerId)
}

/** 模型 id 是否免费命名：-free / :free 结尾（与 modelCascade.isFreeModelName 同口径，此处自包含避免循环引用） */
export function isFreeNamedModel(id: string): boolean {
  const n = id.trim().toLowerCase()
  return n.endsWith('-free') || n.endsWith(':free')
}

/**
 * 已添加账户的某个模型是否按免费口径展示，及口径类别：
 * - 免费命名（-free/:free）或预置倍率 0 → 账户免费额度；
 * - MoMA 九天自营 → 试用额度（2500 万试用仅自营，合作模型可能按量）；
 * - 其余不标免费（哪怕账户有赠送余额，模型本身是付费价，不混入）。
 */
export function freeKindOfAccountModel(
  providerId: string,
  modelId: string,
  presetMultiplier?: number | null,
): FreeKind | null {
  if (isFreeNamedModel(modelId)) return 'account'
  if (presetMultiplier === 0) return 'account'
  // v0.1.603：试用仅部分自营——只认九天对话模型（带 chat 且非 safe 分类）；
  // JIUTIAN-75B-32K 等无 chat 后缀不在试用口径内，不标试用、更不标额度不足
  if (providerId === 'moma' && /jiutian|九天/i.test(modelId) && /chat/i.test(modelId) && !/safe/i.test(modelId)) return 'trial'
  return null
}

// ---------------- OpenRouter 公开清单（pricing=0） ----------------

export interface OpenRouterFreeModel {
  id: string
  name: string
  /** OpenRouter 目录自带介绍（真值，悬停卡用途优先展示） */
  description?: string
}

/**
 * 解析 OpenRouter 公开 /models：只保留 prompt 与 completion 价都为 0、
 * 输出含文本的模型。pricing 为 -1 的路由器（openrouter/auto 等按
 * 实际模型计价）不是免费，剔除；scaledown/toolcall 只回工具调用
 * 不生成文本，剔除；生图/音乐等非文本输出剔除。
 */
export function parseOpenRouterFreeModels(json: unknown): OpenRouterFreeModel[] {
  const list: unknown[] = Array.isArray((json as { data?: unknown })?.data)
    ? ((json as { data: unknown[] }).data)
    : []
  const out: OpenRouterFreeModel[] = []
  const seen = new Set<string>()
  for (const m of list) {
    const rec = m as {
      id?: unknown; name?: unknown; description?: unknown
      pricing?: { prompt?: unknown; completion?: unknown }
      architecture?: { output_modalities?: unknown }
    }
    if (typeof rec?.id !== 'string' || !rec.id || seen.has(rec.id)) continue
    const prompt = Number(rec.pricing?.prompt)
    const completion = Number(rec.pricing?.completion)
    if (prompt !== 0 || completion !== 0) continue
    const outputs = rec.architecture?.output_modalities
    if (Array.isArray(outputs) && outputs.length && !outputs.includes('text')) continue
    if (rec.id.includes('toolcall')) continue
    seen.add(rec.id)
    out.push({ id: rec.id, name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : rec.id, description: typeof rec.description === 'string' && rec.description.trim() ? rec.description.trim() : undefined })
  }
  return out
}

// ---------------- 未添加平台「可添加」清单 ----------------

export interface AddableFreePlatform {
  providerId: string
  region: FreeRegion
  /** 免费说明（预置文案，额度数字只写已核实的，其余以官方为准） */
  freeNote: string
  kind: FreeKind
}

/** 预置文案核查日期（界面标注时效，过期以官方控制台为准） */
export const ADDABLE_FREE_CHECKED_AT = '2026-12-12'

/**
 * 可添加的免费平台：国内组 + 国外需 Key 组。说明来源为平台目录
 * note 与福利中心既有文案（src/data/providers.ts / benefits.ts），
 * 不新编额度数字。
 */
export const ADDABLE_FREE_PLATFORMS: AddableFreePlatform[] = [
  // 国内
  { providerId: 'glm', region: 'domestic', kind: 'account', freeNote: '有 Flash 系列免费模型与新用户额度，以开放平台说明为准' },
  { providerId: 'qwen', region: 'domestic', kind: 'trial', freeNote: '百炼新用户赠送免费 Token 额度，部分轻量模型长期免费，以控制台为准' },
  { providerId: 'doubao', region: 'domestic', kind: 'trial', freeNote: '火山方舟新用户可领免费 Token 额度，部分轻量模型免费调用' },
  { providerId: 'deepseek', region: 'domestic', kind: 'trial', freeNote: '新注册可能获赠额度，赠送余额优先扣除，以官方公告为准' },
  { providerId: 'siliconflow', region: 'domestic', kind: 'account', freeNote: '聚合平台，部分小模型免费调用，余额在控制台查看' },
  { providerId: 'moma', region: 'domestic', kind: 'trial', freeNote: '移动云 MoMA 有 2500 万免费试用（控制台领取，仅部分自营模型）' },
  { providerId: 'tencent', region: 'domestic', kind: 'trial', freeNote: '腾讯云混元 TokenHub，新用户通常有免费额度，以控制台为准' },
  { providerId: 'kim', region: 'domestic', kind: 'trial', freeNote: 'Kimi 开放平台按量为主，新用户额度以官方说明为准' },
  // 国外（需自己的 Key，清单实时拉取、调用走账户免费额度）
  { providerId: 'openrouter', region: 'foreign', kind: 'account', freeNote: '零价（:free）模型清单实时公开，填自己的 Key 后即可调用（每日限次）' },
  { providerId: 'gemini', region: 'foreign', kind: 'account', freeNote: 'AI Studio 永久免费层，覆盖 Flash 系列，速率限制内可调用' },
  { providerId: 'groq', region: 'foreign', kind: 'account', freeNote: '免费配额高速推理，控制台查看配额' },
  { providerId: 'inferbase', region: 'foreign', kind: 'account', freeNote: '免费档每月 5,000 次请求，免绑卡' },
  { providerId: 'oneai', region: 'foreign', kind: 'account', freeNote: '免费模型每天 100 次 + 500 万 tokens，注册送 $10 不过期' },
  { providerId: 'anyapi', region: 'foreign', kind: 'account', freeNote: '免费档每天 100,000 AnyTokens，免绑卡，仅免费模型' },
  { providerId: 'tokenrouter', region: 'foreign', kind: 'account', freeNote: '有 $0 免费模型（精选清单），第三方中转勿跑敏感内容' },
]

/** 未添加的可添加平台（已添加的 providerId 不再列） */
export function addableFreePlatforms(addedProviderIds: ReadonlySet<string>): AddableFreePlatform[] {
  return ADDABLE_FREE_PLATFORMS.filter(p => !addedProviderIds.has(p.providerId))
}

// ---------------- 平台列国内/国外分组 ----------------

export interface RegionGroup<T> {
  region: FreeRegion
  label: string
  items: T[]
}

/** 把平台组按地区分两段（国内在前），空段不出现；组内顺序保持调用方排序 */
export function groupByRegion<T>(items: readonly T[], regionOf: (item: T) => FreeRegion): RegionGroup<T>[] {
  const domestic = items.filter(i => regionOf(i) === 'domestic')
  const foreign = items.filter(i => regionOf(i) === 'foreign')
  const out: RegionGroup<T>[] = []
  if (domestic.length) out.push({ region: 'domestic', label: '国内', items: domestic })
  if (foreign.length) out.push({ region: 'foreign', label: '国外', items: foreign })
  return out
}

/** 最近拉取时间的人话展示（同日显时刻，跨日显月-日 时刻；无时间显空） */
export function formatFetchedAt(at: number | null | undefined, now = Date.now()): string {
  if (!at || !Number.isFinite(at)) return ''
  const d = new Date(at)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const sameDay = new Date(now).toDateString() === d.toDateString()
  return sameDay ? `${hh}:${mm}` : `${d.getMonth() + 1}-${d.getDate()} ${hh}:${mm}`
}
