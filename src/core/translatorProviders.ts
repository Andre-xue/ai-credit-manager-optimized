// 翻译服务商（v0.1.477 两段式 → v0.1.480 三层管理）：翻译助手设置页管
// 「供给」——全部可用来源（自有账户平台 + 免费路线 + WorkBuddy 账号池）按
// Key 管理的分类（备注用途）分大组（免费/账号池/通用/对话），每组带总开关、
// 组内左平台右模型逐个带启用开关与测速耗时；小窗只管「选用」——下拉只列
// 可见的服务商（平台开关开 + 所在组总开关开 + 至少有一个启用的可翻译
// 模型），每项带最近实测耗时，选中记住为翻译专用引擎（仅本机），不跟随
// AI 助手当前选择。
// Key 只在 Key 管理维护，本模块不存任何密钥；偏好（开关/模型/耗时/选中/
// 组开关）仅本机 localStorage，不云同步。
// 翻译执行走 runWorkshopRouteOnce 锁定单路线：选了哪家就用哪家，失败报
// 该家真实原因，不静默切换（Ethan 定案口径）。
// v0.1.480 模型可见性：只展示能做文本翻译的对话模型，分类口径复用 469 的
// classifyMomaModel（对话/视觉/生图/语音合成/语音识别/向量/重排/安全/其他
// 九组，按模型名特征判定）——非「对话」组一律不展示，隐藏数如实标注。

import type { Account } from './types'
import { effectiveEnginesFor } from '../data/engines'
import { PROVIDER_MAP } from '../data/providers'
import {
  loadWorkshopRoutes, runWorkshopRouteOnce, resolveWorkshopModel,
  type WorkshopRoute, type WorkshopRouteData,
} from './workshopChat'
import { accountModelsOf, loadAccountModels } from './accountModels'
import { decryptSecret } from './crypto'
import { measureChatFirstToken } from './providerCall'
import type { FreeAiOption } from './freeAi'
import { noteCategory } from './io'
import { classifyMomaModel } from './moma'

export const TRANSLATOR_PROVIDERS_KEY = 'acm.translator.providers.v1'
export const TRANSLATOR_ENGINE_KEY = 'acm.translator.engineKey.v1'
export const TRANSLATOR_GROUPS_KEY = 'acm.translator.providerGroups.v1'
/** 小窗「打开翻译设置」的一次性标记：宿主导航前置 1，翻译页挂载时消费并切到设置页签 */
export const TRANSLATOR_OPEN_SETTINGS_KEY = 'acm.translator.openSettings.v1'

export interface TranslatorModelPref {
  enabled?: boolean
  /** 该模型最近一次测速/真实翻译的端到端耗时（毫秒） */
  ms?: number
  /** v0.1.539：平台以「模型不存在」拒绝过的简短人话原因；测速/翻译成功即清 */
  bad?: string
  /** bad 的记录时间（毫秒时间戳） */
  badAt?: number
}

export interface TranslatorProviderPref {
  enabled?: boolean
  modelId?: string
  /** 最近一次测速/真实翻译的端到端耗时（毫秒，服务商级，与选中模型同步） */
  ms?: number
  /** 逐模型偏好（v0.1.480）：开关与耗时按模型分别记 */
  models?: Record<string, TranslatorModelPref>
}

export type TranslatorProviderPrefs = Record<string, TranslatorProviderPref>

/** 大分组（v0.1.480）：与 Key 管理「类型」（备注用途分类）同口径 */
export type TranslatorGroupId = 'free' | 'pool' | 'general' | 'chat'
export const TRANSLATOR_GROUPS: { id: TranslatorGroupId; label: string }[] = [
  { id: 'free', label: '免费' },
  { id: 'pool', label: '账号池' },
  // v0.1.527：分组显示名对齐账户类型新清单（通用型 / 文本（文字）型），组 id 不变
  { id: 'general', label: '通用型' },
  { id: 'chat', label: '文本（文字）型' },
]

/**
 * 服务商归哪个大组（纯函数）：账号池自成一组；免费路线归免费；自有账户看
 * Key 管理里的备注分类——含「免费」归免费、含「通用」归通用（如 MoMA 的
 * [通用型]），其余自有账户归对话（Inferbase/One AI/DeepSeek 等）。
 */
export function providerGroupOf(kind: 'free' | 'account' | 'wbpool', noteCat?: string): TranslatorGroupId {
  if (kind === 'wbpool') return 'pool'
  if (kind === 'free') return 'free'
  if (noteCat && noteCat.includes('免费')) return 'free'
  if (noteCat && noteCat.includes('通用')) return 'general'
  return 'chat'
}

/** 模型能否做文本翻译：复用 469 分类口径，只有「对话」组可译 */
export function isTranslatableModel(modelId: string): boolean {
  return classifyMomaModel(modelId) === 'chat'
}

export interface TranslatorModelInfo {
  id: string
  /** 能做文本翻译（469 分类=对话）；false 的不展示、只计入 hiddenCount */
  visible: boolean
  enabled: boolean
  ms?: number
  /** v0.1.539：已被平台以「模型不存在」拒绝（简短人话原因）；不算可用模型 */
  bad?: string
}

export interface TranslatorProviderInfo {
  /** 路线 key（free:… / acct:… / wbpool），与 workshopChat 路线同构 */
  key: string
  label: string
  kind: 'free' | 'account' | 'wbpool'
  /** 当前生效模型（自有账户可改；免费路线/账号池为固定值，池为 ''） */
  modelId: string
  /** 可选模型全集（自有账户来自引擎目录；长度 ≤1 表示固定不可改） */
  modelOptions: string[]
  enabled: boolean
  ms?: number
  /** 路线自带的不可用原因（门槛未过等），如实展示、调用时也会再报一次 */
  disabledReason?: string
  /** 执行用路线（已写入选定 modelId） */
  route: WorkshopRoute
  /** v0.1.480：大分组与组总开关状态 */
  group: TranslatorGroupId
  groupEnabled: boolean
  /** v0.1.480：逐模型明细（可见性/开关/耗时）；账号池为空数组 */
  models: TranslatorModelInfo[]
  /** v0.1.480：被过滤隐藏的非对话模型数（界面灰字如实标注） */
  hiddenCount: number
  /**
   * v0.1.480：是否进小窗下拉/可被选为引擎 = 平台开关开 + 组总开关开 +
   * （账号池恒真 | 至少一个可见且启用的模型）。设置页仍展示全部服务商。
   */
  listed: boolean
  /** v0.1.539：用户原选模型已被平台拒绝（bad）时的如实提示素材——面板据此
   * 说明「原选不可用、已暂用其他可用模型」，不静默换模型装正常 */
  modelBad?: { id: string; reason: string }
}

/** 小窗下拉用的精简摘要（经载荷传给小窗，只含 listed 的） */
export interface TranslatorProviderSummary {
  key: string
  label: string
  ms?: number
}

export function loadProviderPrefs(): TranslatorProviderPrefs {
  try {
    const raw = localStorage.getItem(TRANSLATOR_PROVIDERS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as TranslatorProviderPrefs
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch { return {} }
}

export function saveProviderPref(key: string, patch: TranslatorProviderPref): TranslatorProviderPrefs {
  const prefs = loadProviderPrefs()
  prefs[key] = { ...prefs[key], ...patch }
  try { localStorage.setItem(TRANSLATOR_PROVIDERS_KEY, JSON.stringify(prefs)) } catch { /* 忽略 */ }
  return prefs
}

/** 逐模型偏好写入（v0.1.480）：深合并 models[modelId]，不动服务商级字段 */
export function saveProviderModelPref(key: string, modelId: string, patch: TranslatorModelPref): TranslatorProviderPrefs {
  const prefs = loadProviderPrefs()
  const prev = prefs[key] ?? {}
  prefs[key] = { ...prev, models: { ...(prev.models ?? {}), [modelId]: { ...(prev.models?.[modelId] ?? {}), ...patch } } }
  try { localStorage.setItem(TRANSLATOR_PROVIDERS_KEY, JSON.stringify(prefs)) } catch { /* 忽略 */ }
  return prefs
}

/** 大组总开关偏好（v0.1.480，仅本机）：缺省全开 */
export function loadGroupPrefs(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(TRANSLATOR_GROUPS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, boolean>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch { return {} }
}

export function saveGroupPref(group: TranslatorGroupId, enabled: boolean): Record<string, boolean> {
  const prefs = loadGroupPrefs()
  prefs[group] = enabled
  try { localStorage.setItem(TRANSLATOR_GROUPS_KEY, JSON.stringify(prefs)) } catch { /* 忽略 */ }
  return prefs
}

export function loadTranslatorEngineKey(): string {
  try { return localStorage.getItem(TRANSLATOR_ENGINE_KEY) ?? '' } catch { return '' }
}

export function saveTranslatorEngineKey(k: string): void {
  try { localStorage.setItem(TRANSLATOR_ENGINE_KEY, k) } catch { /* 忽略 */ }
}

/** 耗时展示：<1s 给毫秒、≥1s 给一位小数秒（与小窗「耗时 0.9s」口径一致） */
export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function buildModels(options: string[], pref: TranslatorProviderPref): TranslatorModelInfo[] {
  return options.map(id => ({
    id,
    visible: isTranslatableModel(id),
    enabled: pref.models?.[id]?.enabled ?? true,
    ms: pref.models?.[id]?.ms,
    bad: pref.models?.[id]?.bad,
  }))
}

/** 可用 = 可见 + 启用 + 未被平台以「模型不存在」拒绝（v0.1.539 加 bad 排除） */
function isUsableModel(m: TranslatorModelInfo): boolean {
  return m.visible && m.enabled && !m.bad
}

/** 选定模型：偏好值 → 路线默认 → 第一个可用的；都没有时返回空（界面如实标注无可用模型，不拿坏值硬凑） */
function resolveModelId(models: TranslatorModelInfo[], prefModelId: string | undefined, fallback: string): string {
  const usable = (id?: string): id is string => !!id && models.some(m => m.id === id && isUsableModel(m))
  if (usable(prefModelId)) return prefModelId
  if (usable(fallback)) return fallback
  // v0.1.539：不再回落 fallback 本身——它可能正是被拒的坏模型，甚至是账户
  // 显示名，拿它当 model 发出必再挂一次（硅基流动实证）
  return models.find(isUsableModel)?.id ?? ''
}

/**
 * 路线列表 + 账户 + 偏好 → 服务商清单（纯函数，可测）。
 * 自有账户的模型选项来自引擎目录；目录未收录的平台（MoMA/AnyAPI 等）
 * 用冒烟/解析出的默认模型单项固定。免费路线每条自成一家、模型固定。
 */
export function buildProviderInfos(
  data: WorkshopRouteData,
  accounts: Account[],
  prefs: TranslatorProviderPrefs,
  groupPrefs: Record<string, boolean> = {},
  /** v0.1.539：账户模型目录缓存（accountId → 模型 id 清单）；缺省时逐账户
   * 读本机缓存。面板清单只来自「该账户自己的缓存 → 内置预置」，不跨账户 */
  cachedModels?: Record<string, string[]>,
): TranslatorProviderInfo[] {
  const out: TranslatorProviderInfo[] = []
  for (const route of data.routes) {
    const pref = prefs[route.key] ?? {}
    const enabled = pref.enabled ?? true
    if (route.kind === 'free') {
      const opt = data.freeOptions.find(o => `free:${o.key}` === route.key)
      const modelId = opt?.modelId ?? ''
      const models = buildModels(modelId ? [modelId] : [], pref)
      const group = providerGroupOf('free')
      const groupEnabled = groupPrefs[group] !== false
      out.push({
        key: route.key, label: route.label, kind: 'free',
        modelId, modelOptions: modelId ? [modelId] : [],
        enabled, ms: pref.ms, route,
        group, groupEnabled, models,
        hiddenCount: models.filter(m => !m.visible).length,
        listed: enabled && groupEnabled && models.some(isUsableModel),
      })
    } else if (route.kind === 'wbpool') {
      const group = providerGroupOf('wbpool')
      const groupEnabled = groupPrefs[group] !== false
      out.push({
        key: route.key, label: route.label, kind: 'wbpool',
        modelId: '', modelOptions: [], enabled, ms: pref.ms, route,
        group, groupEnabled, models: [], hiddenCount: 0,
        listed: enabled && groupEnabled,
      })
    } else {
      const acct = accounts.find(a => a.id === route.accountId)
      // v0.1.539：模型目录数据源与 531 统一——账户自己的目录缓存（健康检查/
      // 助手实时拉取落盘、按账户 id 隔离）优先，缓存没有才用内置预置。原先
      // 只读预置：Kimi 预置是聚合口径的 K3.1 名单，与他 Key 的真实目录
      // （moonshot-v1 系）对不上，面板列错模型、测速必 404；硅基流动根本
      // 没有预置条目、清单为空后又回落到账户显示名（见下）。
      const cachedIds = acct ? (cachedModels?.[acct.id] ?? accountModelsOf(acct.id)) : []
      const catalog = acct ? effectiveEnginesFor(acct.providerId, null, cachedIds).engines.map(e => e.id) : []
      const fallback = acct ? resolveWorkshopModel(acct, route) : (route.engine ?? '')
      // 目录为空时路线默认模型只在它本身是真实 id 时才单项保留（AnyAPI/
      // MoMA/TokenRouter 的冒烟模型即此形态）；等于账户名/平台显示名的
      // 「模型」是 resolveWorkshopModel 的旧兜底、不是真模型——曾把
      // 「硅基流动」当 model 发出被平台 400 拒绝（2026-11-29 真机实证）
      const providerDef = acct ? PROVIDER_MAP[acct.providerId] : undefined
      const fallbackIsName = !!acct && !!fallback && (
        fallback === (acct.label ?? '').trim() || fallback === providerDef?.name || fallback === providerDef?.shortName
      )
      const modelOptions = catalog.length ? catalog : (fallback && !fallbackIsName ? [fallback] : [])
      const models = buildModels(modelOptions, pref)
      const modelId = resolveModelId(models, pref.modelId, fallback)
      const group = providerGroupOf('account', acct ? noteCategory(acct.note) : undefined)
      const groupEnabled = groupPrefs[group] !== false
      const selectedMs = models.find(m => m.id === modelId)?.ms
      // 用户原选模型已被平台拒绝时如实带出，面板据此提示改选（不静默换）
      const badPref = pref.modelId ? models.find(m => m.id === pref.modelId && m.bad) : undefined
      out.push({
        key: route.key, label: acct?.label ?? route.label, kind: 'account',
        modelId, modelOptions, enabled, ms: selectedMs ?? pref.ms,
        disabledReason: route.disabledReason,
        route: modelId ? { ...route, modelId } : route,
        group, groupEnabled, models,
        hiddenCount: models.filter(m => !m.visible).length,
        listed: enabled && groupEnabled && models.some(isUsableModel),
        modelBad: badPref ? { id: badPref.id, reason: badPref.bad! } : undefined,
      })
    }
  }
  return out
}

/**
 * 派生字段重算（v0.1.480，纯函数）：开关/选模型后界面本地即时更新用，
 * 口径与 buildProviderInfos 一致（listed、选定模型回落、耗时跟随选定模型）。
 */
function recomputeProvider(info: TranslatorProviderInfo): TranslatorProviderInfo {
  const usable = info.models.filter(isUsableModel)
  let modelId = info.modelId
  if (info.kind === 'account' && !usable.some(m => m.id === modelId)) {
    // v0.1.539：当前模型不可用（关掉/被平台拒绝）时回落第一个可用模型；
    // 一个可用的都没有就置空，不再硬保留坏模型 id
    modelId = usable[0]?.id ?? ''
  }
  const selMs = info.models.find(m => m.id === modelId)?.ms
  // 原选模型的 bad 已被清除（如复测成功）时，提示素材同步消失
  const modelBad = info.modelBad && info.models.find(m => m.id === info.modelBad!.id)?.bad
    ? info.modelBad
    : undefined
  return {
    ...info,
    modelId,
    modelBad,
    ms: modelId === info.modelId ? (selMs ?? info.ms) : selMs,
    route: info.route.kind === 'account' && modelId ? { ...info.route, modelId } : info.route,
    listed: info.enabled && info.groupEnabled && (info.kind === 'wbpool' || usable.length > 0),
  }
}

export function withProviderEnabled(info: TranslatorProviderInfo, enabled: boolean): TranslatorProviderInfo {
  return recomputeProvider({ ...info, enabled })
}

export function withGroupEnabled(info: TranslatorProviderInfo, groupEnabled: boolean): TranslatorProviderInfo {
  return recomputeProvider({ ...info, groupEnabled })
}

export function withModelEnabled(info: TranslatorProviderInfo, modelId: string, enabled: boolean): TranslatorProviderInfo {
  return recomputeProvider({ ...info, models: info.models.map(m => (m.id === modelId ? { ...m, enabled } : m)) })
}

export function withProviderModel(info: TranslatorProviderInfo, modelId: string): TranslatorProviderInfo {
  return recomputeProvider({ ...info, modelId })
}

/** 模型被平台以「模型不存在」拒绝后的本地即时标注（面板测速失败时用，口径与持久化 bad 一致） */
export function withModelBad(info: TranslatorProviderInfo, modelId: string, reason: string): TranslatorProviderInfo {
  const wasSelected = info.modelId === modelId
  return recomputeProvider({
    ...info,
    models: info.models.map(m => (m.id === modelId ? { ...m, bad: reason } : m)),
    modelBad: wasSelected ? { id: modelId, reason } : info.modelBad,
  })
}

export function withModelMs(info: TranslatorProviderInfo, modelId: string, ms: number): TranslatorProviderInfo {
  // 测速成功即证明模型可用：同步清掉该模型的 bad 标记（与持久化口径一致）
  return recomputeProvider({ ...info, models: info.models.map(m => (m.id === modelId ? { ...m, ms, bad: undefined } : m)) })
}

export async function loadTranslatorProviders(accounts: Account[]): Promise<{
  providers: TranslatorProviderInfo[]
  freeOptions: FreeAiOption[]
}> {
  const data = await loadWorkshopRoutes(accounts)
  const all = loadAccountModels()
  const cachedModels: Record<string, string[]> = {}
  for (const [accountId, entry] of Object.entries(all)) cachedModels[accountId] = entry.models
  return { providers: buildProviderInfos(data, accounts, loadProviderPrefs(), loadGroupPrefs(), cachedModels), freeOptions: data.freeOptions }
}

/**
 * 当前翻译引擎（纯函数，可测）：可见（listed）里优先用户上次选中的；
 * 选中项被关掉/所在组被关/不存在时取实测最快者；没有任何测速数据时取
 * 第一个可见的。一个都不可见返回 null——调用方据此如实提示，不许偷偷
 * 用别家（组总开关关掉当前引擎所在组时即靠这条回落，v0.1.480）。
 */
export function pickTranslatorEngine(
  providers: TranslatorProviderInfo[],
  savedKey: string,
): TranslatorProviderInfo | null {
  const enabled = providers.filter(p => p.listed ?? p.enabled)
  if (!enabled.length) return null
  const saved = enabled.find(p => p.key === savedKey)
  if (saved) return saved
  const measured = enabled.filter(p => typeof p.ms === 'number')
  if (measured.length) return measured.reduce((a, b) => ((a.ms ?? Infinity) <= (b.ms ?? Infinity) ? a : b))
  return enabled[0]
}

/** 小窗载荷里的服务商摘要：只含可见（listed）的——关掉的/整组关的/无可译模型的都不出现在小窗下拉 */
export function enabledProviderSummaries(providers: TranslatorProviderInfo[]): TranslatorProviderSummary[] {
  return providers.filter(p => p.listed ?? p.enabled).map(p => ({ key: p.key, label: p.label, ms: p.ms }))
}

const MEASURE_SYSTEM = '你是专业翻译。把用户给出的文本翻译成简体中文。只输出译文，不要解释、不要加引号。'

/** 测速硬超时（v0.1.539）：超时停测并如实标注「测速超时」，不许无限停在「测速中」 */
export const MEASURE_TIMEOUT_MS = 15_000

const MODEL_NOT_FOUND_RE = /model_not_found|model does not exist|model[^"\n]{0,40}not found|not found[^"\n]{0,20}model|no such model|模型不存在|模型不可用|模型未找到/i

/**
 * 平台以「模型不存在」拒绝时的简短人话原因；不是这类错误返回 null。
 * 状态码单独出现不算数（要带 model 语境），避免把无关 404 误标坏模型；
 * 硅基流动的信封是 HTTP 400 + code 20012 + "Model does not exist"，靠措辞命中。
 */
export function modelNotFoundReason(e: unknown): string | null {
  const msg = e instanceof Error ? e.message : String(e ?? '')
  if (!MODEL_NOT_FOUND_RE.test(msg)) return null
  const status = /接口返回 (4\d\d)/.exec(msg)?.[1]
  return status ? `模型不存在（平台回 ${status}）` : '模型不存在（平台拒绝）'
}

/** 给测速套硬超时：到点 abort 在途请求（直连路径）并以「测速超时」拒绝 */
function withMeasureTimeout<T>(run: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  const ctl = new AbortController()
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      ctl.abort()
      reject(new Error(`测速超时（${Math.round(timeoutMs / 1000)} 秒内没有响应）`))
    }, timeoutMs)
    run(ctl.signal).then(
      v => { clearTimeout(timer); resolve(v) },
      e => { clearTimeout(timer); reject(e) },
    )
  })
}

/** 账户级错误标记：这类失败归账户区（详情区顶部已有展示），模型行不重复挂 */
export function markAccountLevelError(e: Error): Error {
  (e as { accountLevel?: boolean }).accountLevel = true
  return e
}
export function isAccountLevelError(e: unknown): boolean {
  return !!(e as { accountLevel?: boolean } | null)?.accountLevel
}

/**
 * 测速（v0.1.539 重写）：耗时记在被测的「账户+模型」名下（逐模型回填 +
 * 测的正是当前模型时同步服务商级），成功才回填、失败抛真实原因不写假数据。
 * 口径：首字延迟优先（测速专用请求，关思考、流式量首字）；桌面代理整段
 * 返回与免费/账号池路线执行层无增量信号时回落整段计时（短输出同量级，
 * 见 providerCall.measureChatFirstToken 注释）。全程 15 秒硬超时。
 * 平台以「模型不存在」拒绝时把 bad 记到该模型名下，面板如实标注并引导
 * 改选；账户级不可用（disabledReason，如 MoMA 冷却）抛账户级错误，面板
 * 只在账户区显示一处，不挂到某个模型行名下冒充模型级失败。
 */
export async function measureProviderMs(opts: {
  accounts: Account[]
  sessionPwd: string
  provider: TranslatorProviderInfo
  freeOptions: FreeAiOption[]
  /** v0.1.480：测指定模型（缺省测服务商当前选定模型） */
  modelId?: string
  /** 测试注入用：缺省 MEASURE_TIMEOUT_MS */
  timeoutMs?: number
}): Promise<number> {
  const provider = opts.provider
  const modelId = opts.modelId ?? provider.modelId
  const timeoutMs = opts.timeoutMs ?? MEASURE_TIMEOUT_MS
  const saveOk = (ms: number) => {
    if (modelId) saveProviderModelPref(provider.key, modelId, { ms, bad: undefined, badAt: undefined })
    if (!opts.modelId || opts.modelId === provider.modelId) saveProviderPref(provider.key, { ms })
  }
  const saveBad = (e: unknown) => {
    const bad = modelId ? modelNotFoundReason(e) : null
    if (bad && modelId) saveProviderModelPref(provider.key, modelId, { bad, badAt: Date.now() })
  }
  if (provider.kind === 'account') {
    // 没有真实模型 id 就不发请求：如实提示去拉目录（旧逻辑曾把账户显示名
    // 当 model 发出、被平台 400 拒绝）
    if (!modelId) throw new Error('该服务商还没有可选的文本模型：请先在「Key 管理」对该账户做一次健康检查，拉到模型目录后再测速')
    if (provider.disabledReason) throw markAccountLevelError(new Error(provider.disabledReason))
    const acct = opts.accounts.find(a => a.id === (provider.route.kind === 'account' ? provider.route.accountId : ''))
    if (!acct) throw new Error('所选账户不存在')
    if (!opts.sessionPwd) throw new Error('保险箱未解锁，无法测速自有账户')
    if (!acct.encryptedKey) throw new Error('该账户没有保存的密钥')
    const key = await decryptSecret(acct.encryptedKey, opts.sessionPwd)
    try {
      const { ms } = await withMeasureTimeout(
        signal => measureChatFirstToken(acct, key, modelId, [
          { role: 'system', content: MEASURE_SYSTEM },
          { role: 'user', content: 'Hello' },
        ], signal),
        timeoutMs,
      )
      saveOk(ms)
      return ms
    } catch (e) {
      saveBad(e)
      throw e
    }
  }
  // 免费路线/账号池：没有可直测的账户端点，仍走路线执行，但套同一硬超时、
  // 输出上限压到 64（只验连通与延迟）
  const route: WorkshopRoute = provider.route.kind === 'account' && modelId
    ? { ...provider.route, modelId }
    : provider.route
  try {
    const ms = await withMeasureTimeout(async () => {
      const t0 = performance.now()
      const text = await runWorkshopRouteOnce(route, {
        route,
        freeOptions: opts.freeOptions,
        accounts: opts.accounts,
        sessionPwd: opts.sessionPwd,
        system: MEASURE_SYSTEM,
        user: 'Hello',
        maxTokens: 64,
        reasoningEffort: 'minimal',
      })
      if (!text.trim()) throw new Error('测速请求返回了空译文')
      return Math.round(performance.now() - t0)
    }, timeoutMs)
    saveOk(ms)
    return ms
  } catch (e) {
    saveBad(e)
    throw e
  }
}
