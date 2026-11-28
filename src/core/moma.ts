// 移动云 MoMA 接入（v0.1.456）：中国移动大模型聚合平台（模型广场），第 61 个平台。
// OpenAI 兼容、API Key 账户，要能真实调用。接入做法照 AnyAPI（v0.1.435）同构。
//
// 官方口径（移动云活动页 + MoMA 官方帮助文档，2026-11-26 实查；公开侧沙箱复核见下）：
// - 模型广场按量网关 Base：https://zhenze-huhehaote.cmecloud.cn/v1（华北-呼和浩特资源池），
//   Bearer 认证；一个 Key 适用于模型广场所有模型（控制台「API Key 管理」页创建，约 1 分钟生效）。
// - GET /v1/models 公开可达：2026-11-26 沙箱实测无 Key 返回 200、172 个模型
//   （OpenAI 格式 {object:"list",data:[{id,...}]}，含语音/生图/视频/视觉等非对话模型，
//   owned_by 为空、无自营标记字段）——模型列表证明不了 Key 有效，Key 有效性以聊天冒烟为准。
// - POST /v1/chat/completions 无 Key 实测 401：
//   {"error":{"code":"1001","message":"Authentication parameter not received in Header,
//   unable to authenticate"}}——错误信封与 OpenAI 同构（error.message）。
// - 自营模型 = 中国移动自研「九天」系列（列表实见 JIUTIAN-75B-32K、JIUTIAN-75B-8K-Chat、
//   jiutian-236b-256k-chat、jiutian-35b-256k-chat 等；jiutian-safe-* 是安全分类模型，
//   不作对话冒烟）。冒烟优先挑九天对话模型：2500 万免费试用仅覆盖部分自营模型，
//   挑自营便于 Ethan 实测时核对冒烟扣的是试用额度还是按量余额。
//
// 无公开余额接口（硬约束）：官方没有给 API Key 用的余额/剩余额度查询端点（只有查已用量的
// OpenAPI，还是另一套凭据），不接自动查余额、不单独做用量接口。额度看板沿用手动录入
// （adapters 的 NO_BALANCE_API_NOTE 会明确提示）；App 内只按本机实际发出的调用做
// 请求/token 计数，界面一律标注「本机估算」。
//
// 启用门槛（与 Inferbase / One AI / AnyAPI 同口径，Ethan 拍板）：必须先用 Ethan 自己的
// Key 在 App 内实测调用成功后才启用。冒烟 = Key 管理页健康检查（查 /v1/models + 从返回
// 列表里挑一个模型发一条测试消息），通过后按账户 + Key 指纹存本机（不进云同步）才启用；
// 未通过前一律「待实测（未启用）」、发送零调用，失败显示真实原因。换 Key 回到待实测。
// 只用 Ethan 自己的 Key：不做多账号池、不绕限额、不共享 Key。
//
// 与免费四平台的关键区别（红线）：MoMA 默认是按量付费平台，不进 433 自动切换链的
// 免费候选——链只在免费路线间切的口径不变；2500 万免费试用也不改变这条口径。
// 它只作为普通平台账户被手动直选（AI 助手选账户、工坊路线选账户）。
//
// 另两条红线（别接错线）：只接模型广场按量网关。不接 Coding Plan（路径 coding-plan-token，
// 其文档明文禁止在编程工具之外调 API）与 Token Plan（路径 tokenplan / tokenplan-personal，
// 个人版是 MobileClaw 手机号登录制、没有给外部 App 的通用 Key）的任何地址；双 11 活动的
// 「1 亿 Token」是 MobileClaw 客户端内额度（仅可用于 MobileClaw 产品），导不出来，不接、
// 不给它做签到入口。
import type { Account } from './types'
import { utcDayKey } from './oneai'
import { writePref } from './localStore'

export const MOMA_PROVIDER_ID = 'moma'
export const MOMA_BASE = 'https://zhenze-huhehaote.cmecloud.cn/v1'

/** 平台口径文案（如实标注，不编造价格/限额数字：官方未公布网关单价表在本机侧不可见） */
export function momaLimitsText(): string {
  return '移动云 MoMA（模型广场）：OpenAI 兼容，一个 Key 通吃模型广场 300+ 模型（以 GET /v1/models 按你的 Key 动态拉取为准，不预置）。默认按量付费；另有独立的 2500 万免费试用（控制台模型广场领取，30 天有效，仅部分自营模型，支持 API 调用）——健康检查冒烟优先挑九天自营模型，是否扣试用额度请在控制台核对。无公开余额接口，余额请在 MoMA 控制台查看后手动录入，App 内只有本机调用估算。MoMA 是付费平台，不进入免费路线自动切换链'
}

/** 供门槛/路线消费的健康状态（与 AnyApiRouteState 同口径） */
export type MomaRouteState =
  | 'available'           // 可用（冒烟通过且最近检查正常）
  | 'rate_limited'        // 限流（429，按 Retry-After 冷却，无则 60 秒）
  | 'quota_exceeded'      // 额度不足（402 / 余额不足）
  | 'auth_invalid'        // 密钥失效（401/403）
  | 'network_error'       // 网络不通（含 CORS 被拦）
  | 'model_unavailable'   // 模型不可用（模型不存在/下线）
  | 'pending_verification'// 待实测（未做真实冒烟，未启用）
  | 'error'               // 其他异常（保留原文）

export const MOMA_STATE_LABEL: Record<MomaRouteState, string> = {
  available: '可用',
  rate_limited: '限流',
  quota_exceeded: '额度不足',
  auth_invalid: '密钥失效',
  network_error: '网络不通',
  model_unavailable: '模型不可用',
  pending_verification: '待实测（未启用）',
  error: '异常',
}

export class MomaApiError extends Error {
  status?: number
  state: MomaRouteState
  retryAfterSec?: number
  constructor(message: string, state: MomaRouteState, status?: number, retryAfterSec?: number) {
    super(message)
    this.name = 'MomaApiError'
    this.state = state
    this.status = status
    this.retryAfterSec = retryAfterSec
  }
}

/**
 * 「网关不认此模型」的强特征（v0.1.464）：网关对不在聊天端点上的模型回
 * 400 {"error":{"code":"model_not_found","message":"The requested model is not
 * available on this endpoint."}}（2026-11-27 沙箱无 Key 实测同款报文——模型
 * 校验先于鉴权）。旧归类只认「not found」（带空格）/「unavailable」，对官方
 * 实际措辞（下划线 code + "is not available"）完全失配、落进兜底 error；且
 * model 判定排在额度/限流之后，文案里只要沾上 quota 类词就会被误判成额度
 * 不足并给账户上 10 分钟冷却。故 model 判定一律最先做、只认强特征。
 */
export const MOMA_MODEL_NOT_FOUND_RE = /model_not_found|model.*(?:not found|not available|does not exist|no such model)|no such model|模型(?:不存在|不可用|未找到|已下线)/i

/**
 * 「额度/余额类」的原文证据（v0.1.539）：HTTP 402 只说明「要付费」，网关完全
 * 可能因套餐未开通/模型按量未授权等其他原因回 402——没有 code/message 里的
 * 额度证据不许定性额度不足（2026-11-29 真机：免费试用近乎全满仍被 402 一口
 * 咬定额度不足并冷却 10 分钟，464 定案的同类复发）。
 */
export const MOMA_QUOTA_EVIDENCE_RE = /insufficient|quota|balance|arrears|余额不足|额度不足|欠费/i

/** 从 HTTP 状态 + 官方错误原文归类状态（错误信封 {error:{code,message}}，401 实测 code 1001） */
export function classifyMomaHttp(status: number, message: string, retryAfterSec?: number): MomaApiError {
  const msg = message || `MoMA 接口返回 ${status}`
  let state: MomaRouteState = 'error'
  if ((status === 400 || status === 404) && MOMA_MODEL_NOT_FOUND_RE.test(msg)) state = 'model_unavailable'
  else if (status === 401 || status === 403) state = 'auth_invalid'
  else if (status === 402 && MOMA_QUOTA_EVIDENCE_RE.test(msg)) state = 'quota_exceeded'
  else if (status === 429) state = 'rate_limited'
  else if (status === 404 && /model/i.test(msg)) state = 'model_unavailable'
  return new MomaApiError(`MoMA 接口返回 ${status}：${msg}`, state, status, retryAfterSec)
}

/** 任意错误 → 状态（聊天走 callChat 时错误是文本，靠原文归类，原文不丢） */
export function momaStateFromError(e: unknown): MomaRouteState {
  if (e instanceof MomaApiError) return e.state
  const msg = e instanceof Error ? e.message : String(e ?? '')
  // 网关不认此模型必须最先归类：不许落进额度/限流（更不许因此给账户上冷却）
  if (MOMA_MODEL_NOT_FOUND_RE.test(msg)) return 'model_unavailable'
  if (/401|403|authentication|unauthenticated|unable to authenticate|invalid api key|unauthorized|密钥/i.test(msg)) return 'auth_invalid'
  // v0.1.539：裸状态码 402 不是额度证据（同 classifyMomaHttp 口径），只认原文
  // 里的额度/余额类措辞；无证据的 402 落兜底 error、不上冷却
  if (MOMA_QUOTA_EVIDENCE_RE.test(msg)) return 'quota_exceeded'
  if (/429|rate.?limit|too many requests|限流/i.test(msg)) return 'rate_limited'
  if (/model.*(not found|does not exist|unavailable|不存在|不可用)|404/i.test(msg)) return 'model_unavailable'
  if (/failed to fetch|network|load failed|cors|网络|桌面代理不可用|请求失败/i.test(msg)) return 'network_error'
  return 'error'
}

export function momaErrorText(e: unknown): string {
  if (e instanceof MomaApiError) {
    return e.retryAfterSec ? `${e.message}（建议 ${e.retryAfterSec} 秒后重试）` : e.message
  }
  return e instanceof Error ? e.message : String(e ?? '未知错误')
}

// ---------------- 429 / 额度冷却口径 ----------------

export const MOMA_RATE_COOLDOWN_MS = 60_000      // 429 无 Retry-After 时的缺省冷却
export const MOMA_QUOTA_COOLDOWN_MS = 10 * 60_000 // 额度不足冷却（网关未公布恢复口径）

export interface MomaCooldown { until: number; reason: string }

/**
 * 限流/额度冷却到哪一刻：有 Retry-After 用 Retry-After；没有时——限流按 60 秒
 * （与 433 切换链缺省口径一致）、额度不足按 10 分钟，reason 写明网关未公布恢复口径，
 * 不编造官方重置时间。
 */
export function momaCooldownFor(state: MomaRouteState, retryAfterSec: number | undefined, nowMs: number): MomaCooldown | null {
  if (state !== 'rate_limited' && state !== 'quota_exceeded') return null
  if (retryAfterSec && retryAfterSec > 0) {
    return { until: nowMs + retryAfterSec * 1000, reason: `按服务端 Retry-After 冷却 ${retryAfterSec} 秒` }
  }
  if (state === 'rate_limited') {
    return { until: nowMs + MOMA_RATE_COOLDOWN_MS, reason: '无 Retry-After，限流冷却 60 秒（网关未公布具体限额）' }
  }
  return { until: nowMs + MOMA_QUOTA_COOLDOWN_MS, reason: '额度不足冷却 10 分钟（网关未公布额度恢复口径）' }
}

function parseRetryAfterSec(msg: string): number | undefined {
  const m = msg.match(/retry[-\s]?after[\s:：]*(\d+)/i) ?? msg.match(/建议\s*(\d+)\s*秒后重试/)
  return m ? Number(m[1]) : undefined
}

// ---------------- 路线运行状态（冷却/密钥失效，仅本机） ----------------

const ROUTE_STATE_KEY = 'acm.moma.routeState.v1'

export interface MomaRouteRuntime {
  cooldownUntil: number
  cooldownReason?: string
  authInvalid?: boolean
  lastState?: MomaRouteState
  lastError?: string
  updatedAt: number
}

function loadRouteStateMap(): Record<string, MomaRouteRuntime> {
  try {
    const raw = localStorage.getItem(ROUTE_STATE_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' ? parsed as Record<string, MomaRouteRuntime> : {}
  } catch { return {} }
}

function saveRouteStateMap(map: Record<string, MomaRouteRuntime>): void {
  try { localStorage.setItem(ROUTE_STATE_KEY, JSON.stringify(map)) } catch { /* 忽略 */ }
}

export function getMomaRouteRuntime(accountId: string): MomaRouteRuntime | undefined {
  return loadRouteStateMap()[accountId]
}

/**
 * 一次调用失败后记录运行状态：限流/额度写冷却，401/403 标记密钥失效（停自动重试）。
 * v0.1.539：probe=true（健康检查冒烟等探测性调用）只记 lastState/lastError 供
 * 展示，绝不写冷却/失效标记——探测失败不许把翻译的当前引擎按账户级打入冷却
 * （与 504 探测退避口径对齐：探测有自己的退避，不借账户冷却）；只有真实调用
 * 的额度/限流/鉴权失败才触发既有冷却规则。
 */
export function recordMomaRouteFailure(accountId: string, e: unknown, nowMs: number = Date.now(), opts?: { probe?: boolean }): MomaRouteRuntime {
  const state = momaStateFromError(e)
  const text = momaErrorText(e)
  const map = loadRouteStateMap()
  const prev = map[accountId] ?? { cooldownUntil: 0, updatedAt: 0 }
  const next: MomaRouteRuntime = { ...prev, lastState: state, lastError: text.slice(0, 200), updatedAt: nowMs }
  if (opts?.probe) {
    map[accountId] = next
    saveRouteStateMap(map)
    return next
  }
  if (state === 'auth_invalid') {
    next.authInvalid = true
    next.cooldownUntil = 0
    next.cooldownReason = undefined
  } else {
    const cd = momaCooldownFor(state, parseRetryAfterSec(text), nowMs)
    if (cd) { next.cooldownUntil = cd.until; next.cooldownReason = cd.reason }
  }
  map[accountId] = next
  saveRouteStateMap(map)
  return next
}

/** 一次真实调用成功后清掉冷却/失效标记 */
export function recordMomaRouteSuccess(accountId: string): void {
  const map = loadRouteStateMap()
  if (!map[accountId]) return
  delete map[accountId]
  saveRouteStateMap(map)
}

// ---------------- 本机用量估算（仅本机，按 UTC 日切分，沿用 434 口径） ----------------

const USAGE_KEY = 'acm.moma.usage.v1'

export interface MomaLocalUsage { day: string; requests: number; tokens: number }

function loadUsageMap(): Record<string, MomaLocalUsage> {
  try {
    const raw = localStorage.getItem(USAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' ? parsed as Record<string, MomaLocalUsage> : {}
  } catch { return {} }
}

/** 记一次本机调用（请求 +1；tokens 只记响应 usage 里真实返回的总数，没返回就不记，不编造） */
export function recordMomaLocalUsage(accountId: string, tokens: number, nowMs: number = Date.now()): MomaLocalUsage {
  const day = utcDayKey(nowMs)
  const map = loadUsageMap()
  const cur = map[accountId]
  const next: MomaLocalUsage = cur && cur.day === day
    ? { day, requests: cur.requests + 1, tokens: cur.tokens + Math.max(0, Math.floor(tokens) || 0) }
    : { day, requests: 1, tokens: Math.max(0, Math.floor(tokens) || 0) }
  map[accountId] = next
  try { localStorage.setItem(USAGE_KEY, JSON.stringify(map)) } catch { /* 忽略 */ }
  return next
}

/** 读今日（UTC）估算；跨日自动归零（返回零值，不改存储） */
export function loadMomaLocalUsage(accountId: string, nowMs: number = Date.now()): MomaLocalUsage {
  const day = utcDayKey(nowMs)
  const cur = loadUsageMap()[accountId]
  return cur && cur.day === day ? cur : { day, requests: 0, tokens: 0 }
}

/** 界面展示文案：一律标注「本机估算」；官方口径（按量计费/试用额度）以控制台为准 */
export function momaEstimateText(accountId: string, nowMs: number = Date.now()): string {
  const u = loadMomaLocalUsage(accountId, nowMs)
  return `本机估算：今日（UTC）已用 ${u.requests} 次请求 · 约 ${u.tokens.toLocaleString()} tokens（仅统计本机经 App 发出的调用；按量计费金额与 2500 万免费试用额度的消耗以 MoMA 控制台为准）`
}

// ---------------- 冒烟模型挑选（从 /v1/models 真实返回里挑，不编造） ----------------

/**
 * 模型广场的公开列表混有非对话模型，这些不能作对话冒烟/探测，先剔除。剔除只是
 * 「不拿它发聊天请求」，不影响用户在模型列表里看到它们。判定规则（按模型名特征，
 * 对照 2026-11-27 实拉的 172 条目录逐类核过）：
 * - 语音合成/识别：cosyvoice / sensevoice / tts / asr（如 qwen3-tts-flash、aitc-qwen3-asr）
 * - 生图：image / flux / diffusers / kolors（如 qwen-image、Flux.1-dev）
 * - 视频：seedance / wan+数字 / video / happyhorse（如 doubao-seedance、wan2.2-ti2v、
 *   cmiot/kitchen-video-detection-model、happyhorse-1.1-t2v）
 * - 向量/重排：embedding / bge / rerank（如 text-embedding-v4、bge-m3、bge-reranker）
 * - 安全分类：guard / jiutian-safe（如 Qwen3Guard-Gen、jiutian-safe-40b）
 * - 视觉/多模态/实时/翻译专用：-vl- / qwen+数字-vl / omni / realtime / qwen-mt /
 *   livetranslate（纯文本聊天探测不拿它们，口径与 456 冒烟一致）
 * - ocr
 */
const MOMA_NON_CHAT_RE = /(cosyvoice|sensevoice|flux|seedance|wan\s?\d|image|asr|tts|guard|jiutian-safe|embedding|rerank|ocr|diffusers|-vl-|qwen\d?-vl|bge|video|happyhorse|realtime|omni|kolors|qwen-mt|livetranslate)/i

export function isMomaChatCandidate(id: string): boolean {
  return typeof id === 'string' && id.length > 0 && !MOMA_NON_CHAT_RE.test(id)
}

/** 是否移动云自营（九天系列）：/v1/models 无服务商字段，能坐实的只有九天品牌本身 */
export function isMomaSelfOperated(id: string): boolean {
  return typeof id === 'string' && /jiutian/i.test(id)
}

/**
 * 模型列表计费标注（v0.1.464，只标能坐实的）：九天 = 移动云自营、可用 2500 万
 * 免费试用额度（仅自营可抵扣，官方口径）；其余一律如实注「可能走按量付费」，
 * 不许靠前缀猜自营/合作归属（公开目录无服务商字段）。
 */
export function momaModelBillingNote(id: string): string {
  return isMomaSelfOperated(id) ? '移动云自营 · 可用免费试用额度' : '可能走按量付费'
}

/**
 * AI 助手「探测可用性」的 MoMA 探测顺序（v0.1.464）：九天对话模型最先（自营、
 * 烧免费试用、最可能在统一地址上真通），其次其他九天，其余保持原顺序。
 * 旧探测按名称字母序取前 12 个，172 个模型里排在前面的全是 asr/bge/视频/语音
 * 与合作池模型，九天根本轮不到——这是「探测全红」的主因之一。
 */
export function orderMomaProbeModels(ids: string[]): string[] {
  const jiutianChat = ids.filter(id => isMomaSelfOperated(id) && /chat/i.test(id))
  const jiutianRest = ids.filter(id => isMomaSelfOperated(id) && !/chat/i.test(id))
  const rest = ids.filter(id => !isMomaSelfOperated(id))
  return [...jiutianChat, ...jiutianRest, ...rest]
}

/**
 * 从 Key 实际可调用的模型列表里挑冒烟/默认对话模型：
 * 1) 自营优先——中国移动自研「九天」系列对话模型（jiutian 且带 chat，其次任意 jiutian），
 *    因为 2500 万免费试用仅覆盖部分自营模型，冒烟扣哪份额度要能核对；
 * 2) id 带 free 标记的；3) 开源权重家族；4) 列表第一个对话候选。
 * 挑中的 id 必然来自官方真实返回，不在代码里写死模型名（示例 id 只出现在注释里）。
 */
export function pickMomaSmokeModel(models: string[]): string | undefined {
  const ids = models.filter(isMomaChatCandidate)
  if (!ids.length) return undefined
  const jiutianChat = ids.find(id => /jiutian/i.test(id) && /chat/i.test(id))
  if (jiutianChat) return jiutianChat
  const jiutian = ids.find(id => /jiutian/i.test(id))
  if (jiutian) return jiutian
  const free = ids.find(id => /free/i.test(id))
  if (free) return free
  const open = ids.find(id => /(llama|gemma|mistral|mixtral|qwen|deepseek|phi|falcon)/i.test(id))
  if (open) return open
  return ids[0]
}

// ---------------- 模型列表治理（v0.1.469：全量分类 / 后台轮测 / 免费通道开关） ----------------

/**
 * 全量功能分类（九组）：对话组与 464 的 isMomaChatCandidate 严格一致（同一判定，
 * 不另立口径）；非对话部分再按模型名特征细分。分类只决定「怎么展示、要不要 ping」：
 * 非对话模型只分类展示、永不发聊天请求（沿用 464 口径）。
 */
export type MomaModelCategory = 'chat' | 'vision' | 'image' | 'tts' | 'asr' | 'embedding' | 'rerank' | 'safety' | 'other'

export const MOMA_CATEGORY_ORDER: MomaModelCategory[] = ['chat', 'vision', 'image', 'tts', 'asr', 'embedding', 'rerank', 'safety', 'other']

export const MOMA_CATEGORY_LABEL: Record<MomaModelCategory, string> = {
  // v0.1.527：分组显示名对齐类型新清单口径（文本（文字）/文本（视图）/嵌入/重排序）
  chat: '文本（文字）', vision: '文本（视图）', image: '生图', tts: '语音合成', asr: '语音识别',
  embedding: '嵌入', rerank: '重排序', safety: '安全', other: '其他',
}

export function classifyMomaModel(id: string): MomaModelCategory {
  if (isMomaChatCandidate(id)) return 'chat'
  if (/guard|jiutian-safe/i.test(id)) return 'safety'
  if (/rerank/i.test(id)) return 'rerank'
  if (/embedding|bge/i.test(id)) return 'embedding'
  if (/asr|sensevoice/i.test(id)) return 'asr'
  if (/tts|cosyvoice/i.test(id)) return 'tts'
  if (/image|flux/i.test(id)) return 'image'
  if (/-vl-|qwen\d?-vl|gui-plus/i.test(id)) return 'vision'
  return 'other' // 视频（seedance/wan/happyhorse/video）、omni/realtime、翻译（qwen-mt/livetranslate）等
}

/**
 * 可自动轮测的模型：只有九天自营对话模型。自动测试 = 真实 chat 调用、会产生
 * 消耗——九天走 2500 万免费试用额度（官方口径仅自营可抵扣），所以自动轮测
 * 只许碰这一组；合作对话模型 ping 一次就是一次按量调用，不许自动测、不许进
 * 任何批量入口，只能由用户逐个点「测试」并确认后才发（见界面确认弹窗）。
 */
export function isMomaAutoTestable(id: string): boolean {
  return isMomaSelfOperated(id) && classifyMomaModel(id) === 'chat'
}

// ---------------- 模型实测结果缓存（仅本机，按账户 + Key 指纹隔离） ----------------

export interface MomaModelTest { ok: boolean; ms: number; error?: string; testedAt: number }

const MODEL_TESTS_KEY = 'acm.moma.modelTests.v1'

interface MomaModelTestStore { fingerprint?: string; results: Record<string, MomaModelTest> }

function loadModelTestStore(accountId: string): MomaModelTestStore | undefined {
  try {
    const raw = localStorage.getItem(MODEL_TESTS_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    const store = parsed && typeof parsed === 'object' ? (parsed as Record<string, MomaModelTestStore>)[accountId] : undefined
    return store && typeof store === 'object' && store.results && typeof store.results === 'object' ? store : undefined
  } catch { return undefined }
}

/** 读某账户的模型实测缓存；Key 指纹对不上（换过 Key）→ 视作无缓存（旧结果不许冒充新 Key 的实测） */
export function loadMomaModelTests(account: Pick<Account, 'id' | 'keyFingerprint'>): Record<string, MomaModelTest> {
  const store = loadModelTestStore(account.id)
  if (!store || (store.fingerprint ?? undefined) !== (account.keyFingerprint ?? undefined)) return {}
  return store.results
}

/** 记一条模型实测结果（逐个落盘：轮测中途关窗也不丢已测的） */
export function saveMomaModelTest(account: Pick<Account, 'id' | 'keyFingerprint'>, modelId: string, result: MomaModelTest): void {
  try {
    const raw = localStorage.getItem(MODEL_TESTS_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    const map: Record<string, MomaModelTestStore> = parsed && typeof parsed === 'object' ? parsed : {}
    const prev = loadMomaModelTests(account)
    map[account.id] = { fingerprint: account.keyFingerprint ?? undefined, results: { ...prev, [modelId]: result } }
    localStorage.setItem(MODEL_TESTS_KEY, JSON.stringify(map))
  } catch { /* 存储不可用时只是不缓存，不影响本次界面显示 */ }
}

// ---------------- 「只显示免费通道」开关（仅本机偏好） ----------------

const FREE_ONLY_KEY = 'acm.moma.freeOnly.v1'

/** 默认开：只显示九天自营（免费试用覆盖范围），合作模型整组隐藏 */
export function loadMomaFreeOnly(): boolean {
  try { return localStorage.getItem(FREE_ONLY_KEY) !== '0' } catch { return true }
}

export function saveMomaFreeOnly(v: boolean): void {
  writePref(FREE_ONLY_KEY, v ? '1' : '0')
}

// ---------------- 分组与排序（纯函数，界面与单测共用） ----------------

export interface MomaModelGroup { category: MomaModelCategory; ids: string[] }

/**
 * 按功能分组（组序按 MOMA_CATEGORY_ORDER，空组不返回）：
 * - 对话组：已测的按测速 ms 从快到慢（可用与不可用都按实测耗时排，失败原因在
 *   条目上如实标注），未测的排后面按名称；
 * - 其他组：一律按名称排。
 */
export function groupMomaModels(ids: string[], tests: Record<string, MomaModelTest>): MomaModelGroup[] {
  const byCat = new Map<MomaModelCategory, string[]>()
  for (const id of ids) {
    const cat = classifyMomaModel(id)
    const arr = byCat.get(cat) ?? []
    arr.push(id)
    byCat.set(cat, arr)
  }
  const groups: MomaModelGroup[] = []
  for (const cat of MOMA_CATEGORY_ORDER) {
    const arr = byCat.get(cat)
    if (!arr?.length) continue
    if (cat === 'chat') {
      arr.sort((a, b) => {
        const ta = tests[a]; const tb = tests[b]
        if (ta && tb) return ta.ms - tb.ms || a.localeCompare(b)
        if (ta) return -1
        if (tb) return 1
        return a.localeCompare(b)
      })
    } else {
      arr.sort((a, b) => a.localeCompare(b))
    }
    groups.push({ category: cat, ids: arr })
  }
  return groups
}

// ---------------- 启用门槛（冒烟验证记录，仅本机） ----------------

const VERIFY_KEY = 'acm.moma.verification.v1'

export interface MomaVerification {
  fingerprint?: string
  status: 'verified' | 'failed'
  state: MomaRouteState
  message: string
  /** 冒烟实际用通的模型 id（来自 /v1/models 真实返回）；启用后作默认对话模型 */
  smokeModel?: string
  checkedAt: number
}

function loadVerifyMap(): Record<string, MomaVerification> {
  try {
    const raw = localStorage.getItem(VERIFY_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' ? parsed as Record<string, MomaVerification> : {}
  } catch { return {} }
}

export function recordMomaVerification(
  account: Pick<Account, 'id' | 'keyFingerprint'>,
  status: 'verified' | 'failed',
  state: MomaRouteState,
  message: string,
  smokeModel?: string,
): void {
  try {
    const map = loadVerifyMap()
    map[account.id] = { fingerprint: account.keyFingerprint, status, state, message, smokeModel, checkedAt: Date.now() }
    localStorage.setItem(VERIFY_KEY, JSON.stringify(map))
  } catch { /* 存储不可用时路线保持未启用，符合门槛 */ }
  if (status === 'verified') recordMomaRouteSuccess(account.id)
}

/** 冒烟通过时实际用通的模型（仅已验证记录才返回）；未验证/失败返回 undefined */
export function getMomaSmokeModel(accountId: string): string | undefined {
  const rec = loadVerifyMap()[accountId]
  return rec?.status === 'verified' ? rec.smokeModel : undefined
}

export interface MomaGate { enabled: boolean; state: MomaRouteState; message: string }

export const MOMA_PENDING_MESSAGE =
  '移动云 MoMA 待实测（未启用）：先到「Key 管理」页对这个账户点健康检查——会用你自己的 Key 做一次真实冒烟（查 /v1/models 模型列表 + 优先挑九天自营模型发一条测试消息），通过后才启用；未通过前不会调用它。现在可直接改用其他路线。'

/**
 * 路线是否可用：冒烟通过且 Key 指纹未变、且不在限流冷却中、且未被标记密钥失效，才 enabled。
 * 换 Key 后自动回到待实测；冷却/失效的真实原因写在 message 里，不静默放行。
 * 注意：MoMA 是按量付费平台，本门槛只管「手动直选时能不能发」，它不进自动切换链。
 */
export function momaGate(account: Pick<Account, 'id' | 'providerId' | 'keyFingerprint'>, nowMs: number = Date.now()): MomaGate {
  if (account.providerId !== MOMA_PROVIDER_ID) return { enabled: true, state: 'available', message: '' }
  const rec = loadVerifyMap()[account.id]
  if (!rec || (rec.fingerprint ?? undefined) !== (account.keyFingerprint ?? undefined)) {
    return { enabled: false, state: 'pending_verification', message: MOMA_PENDING_MESSAGE }
  }
  if (rec.status !== 'verified') {
    return {
      enabled: false,
      state: rec.state,
      message: `移动云 MoMA 冒烟未通过（${MOMA_STATE_LABEL[rec.state]}）：${rec.message}。修正后到「Key 管理」页重新点健康检查；现在可直接改用其他路线。`,
    }
  }
  const rt = getMomaRouteRuntime(account.id)
  if (rt?.authInvalid) {
    return {
      enabled: false, state: 'auth_invalid',
      message: `移动云 MoMA 密钥失效，已停止自动重试：${rt.lastError ?? ''}。请确认 Key 后到「Key 管理」页重新点健康检查；现在可直接改用其他路线。`,
    }
  }
  if (rt && rt.cooldownUntil > nowMs) {
    const state = rt.lastState === 'quota_exceeded' ? 'quota_exceeded' : 'rate_limited'
    return {
      enabled: false, state,
      message: `移动云 MoMA ${MOMA_STATE_LABEL[state]}冷却中：${rt.cooldownReason ?? ''}（至 ${new Date(rt.cooldownUntil).toISOString()}）；最近失败：${rt.lastError ?? ''}。现在可直接改用其他路线。`,
    }
  }
  return { enabled: true, state: 'available', message: rec.message }
}
