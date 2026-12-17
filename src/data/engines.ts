// 主流模型引擎目录（兜底参考数据）。
// 优先通过平台 /v1/models 接口动态拉取该 Key 实际可用的引擎；此目录仅在拉取失败时使用。
// 数据依据官方平台文档核对（2026-11）：Kimi K3.1/K3、DeepSeek V4.1、Qwen4/3.8、GLM4.6 等。
// 引擎 id 为该平台 OpenAI 兼容接口的 model 参数；multiplier 为相对参考倍率（用于排序，非实时价格）。
// 排序：倍率升序；同倍率按名称。

export interface Engine {
  /** 该平台 API 的 model 参数值 */
  id: string
  /** 展示名 */
  name: string
  /** 相对 token 消耗倍率（参考） */
  multiplier: number
  /** 是否支持推理等级 */
  reasoning?: boolean
  /** 标签：折扣/订阅优先等（仅展示，参考） */
  tag?: '夜间折扣' | '订阅优先' | '新模型' | '高性价比'
  /** 是否需要订阅才能用 */
  subscription?: boolean
  /** 是否为该平台当前旗舰（默认优先选中） */
  flagship?: boolean
  /** 官方下线日期（YYYY-MM-DD），仅作提示、不影响可用性 */
  sunset?: string
  /** 目录接口自带的用途介绍（动态目录带回时填，悬停卡优先展示；无则按功能分类生成） */
  description?: string
}

/** 按 providerId 索引的引擎目录；未收录的平台返回空数组，UI 提示手动输入引擎名 */
export const ENGINE_CATALOG: Record<string, Engine[]> = {
  // Moonshot Kimi（依据 platform.moonshot.cn/docs/models，2026-11：
  // moonshot-v1 系列与 kimi-k2/k2.5 均已下线；当前主线为 K3.1 / K3）
  kim: [
    { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro', multiplier: 1.20, reasoning: true, tag: '新模型', flagship: true },
    { id: 'kimi-k3.1-pro-highspeed', name: 'K3.1 Pro 高速版', multiplier: 1.60, reasoning: true, tag: '新模型' },
    { id: 'kimi-k3', name: 'Kimi K3', multiplier: 0.75, reasoning: true },
    // 以下为过渡期仍可用的旧模型（官方标注逐步下线，供存量用户迁移使用）
    { id: 'kimi-k2.7-code', name: 'Kimi K2.7 Code', multiplier: 0.45, tag: '夜间折扣' },
    { id: 'kimi-k2.7-code-highspeed', name: 'K2.7 Code 高速版', multiplier: 0.90 },
    { id: 'kimi-k2.6', name: 'Kimi K2.6', multiplier: 0.55 },
  ],
  // 通义千问（qwen.ai：旧 qwen3-235b/qwen-plus 等已由 Qwen3.8/4 系列取代）
  qwen: [
    { id: 'qwen4-max', name: 'Qwen4 Max', multiplier: 1.30, reasoning: true, tag: '新模型', flagship: true },
    { id: 'qwen3.8-flash', name: 'Qwen3.8 Flash', multiplier: 0.18, reasoning: true, tag: '高性价比' },
    { id: 'qwen3.8-max', name: 'Qwen3.8 Max', multiplier: 1.00, reasoning: true },
    { id: 'qwen3.7-plus', name: 'Qwen3.7 Plus', multiplier: 0.45 },
    { id: 'qwen3-max', name: 'Qwen3 Max', multiplier: 0.80, reasoning: true },
    { id: 'qwen3-turbo', name: 'Qwen3 Turbo', multiplier: 0.12, tag: '高性价比' },
  ],
  // Inferbase（智能路由网关：auto 由网关按策略选模型；其余 id 与 GET /models 实时目录一致，
  // 账户页/对话页会再用公开模型列表刷新全量 100+ 模型，这里只放默认路线与常用款）
  inferbase: [
    { id: 'auto', name: 'Inferbase Auto（智能路由）', multiplier: 0, flagship: true },
    { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', multiplier: 0 },
    { id: 'openai-gpt-oss-120b', name: 'GPT-OSS 120B', multiplier: 0 },
  ],
  // One AI API Key（官方免费模型页 2026-11-25 实查：免费车道 id 以 :free 结尾、共享每天
  // 100 次请求 + 500 万 tokens；账户页/对话页会再用 GET /v1/models 按 Key 动态刷新全量，
  // 这里只放冒烟默认款与常用免费款。付费款走 $10 注册额度/充值，不在免费档口径内）
  oneai: [
    { id: 'gpt-6-luna:free', name: 'GPT-6 Luna（免费）', multiplier: 0, flagship: true },
    { id: 'moonshotai-kimi-k3.1-pro:free', name: 'Kimi K3.1 Pro（免费）', multiplier: 0, reasoning: true },
    { id: 'nvidia-deepseek-v4-1-flash:free', name: 'DeepSeek V4.1 Flash（免费）', multiplier: 0 },
    { id: 'deepseek-v4-flash-0731:free', name: 'DeepSeek V4 Flash 0731（免费）', multiplier: 0 },
    { id: 'qwen-qwen3.8-27b:free', name: 'Qwen3.8 27B（免费）', multiplier: 0 },
    { id: 'z-ai-glm-5.3:free', name: 'GLM 5.3（免费）', multiplier: 0, reasoning: true },
    { id: 'minimaxai-minimax-m3-1-flash:free', name: 'MiniMax M3.1 Flash（免费）', multiplier: 0 },
    { id: 'llama-3.3-70b-instruct:free', name: 'Llama 3.3 70B（免费）', multiplier: 0 },
  ],
  // AnyAPI.ai（v0.1.435）：不在此预置目录——官网没有可核实的免费模型 id 清单，
  // 模型全量以 GET /v1/models 按用户 Key 动态拉取为准，冒烟通过的模型记在验证记录里
  // 作默认对话模型（见 core/anyapi.ts 的 pickAnyApiSmokeModel / getAnyApiSmokeModel）。
  // 移动云 MoMA（v0.1.456）：同样不在此预置目录——模型全量以 GET /v1/models 按用户 Key
  // 动态拉取为准，冒烟通过的模型（优先九天自营）记在验证记录里作默认对话模型
  // （见 core/moma.ts 的 pickMomaSmokeModel / getMomaSmokeModel）。
  // TokenRouter（v0.1.514）：与上面两家相反——只用精选短名单（平台全量 100+ 不拉），
  // 与 core/tokenrouter.ts 的 TOKENROUTER_MODELS 同一份清单：两个免费模型倍率 0 置顶，
  // 付费版倍率按其平台标价折算的相对参考值（约 $0.075–0.08/$0.30 每百万 tokens）。
  // 免费名单轮换时两处要一起改（tokenrouter.test 有一致性断言）。
  tokenrouter: [
    { id: 'deepseek/deepseek-v4.1-flash-1017-free', name: 'DeepSeek V4.1 Flash 1017（免费）', multiplier: 0, flagship: true },
    { id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', name: 'Nemotron 3 Nano Omni 30B（免费）', multiplier: 0, reasoning: true },
    { id: 'deepseek/deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash 1017（付费）', multiplier: 0.15 },
  ],
  // DeepSeek（api-docs.deepseek.com：deepseek-chat/reasoner 已于 2026-07-24 下线）
  deepseek: [
    { id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', multiplier: 0.15, tag: '高性价比', flagship: true },
    { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', multiplier: 0.66, reasoning: true },
  ],
  // OpenAI（v0.1.590：o3 已于 2026-12-11 下线、o4-mini 已于 2026-10-23 下线，
  // 预置改由接班模型替换；gpt-4o / 4o-mini / 4.1 / 4.1-mini 定于 2027-01-14 下线，
  // 目前仍可用，只标下线日期、不换。gpt-4.1 仍是旗舰，到 2027-01-14 再交接。）
  openai: [
    { id: 'gpt-4o-mini', name: 'GPT-4o mini', multiplier: 0.15, tag: '高性价比', sunset: '2027-01-14' },
    { id: 'gpt-4.1-mini', name: 'GPT-4.1 mini', multiplier: 0.20, sunset: '2027-01-14' },
    { id: 'gpt-4o', name: 'GPT-4o', multiplier: 0.75, sunset: '2027-01-14' },
    { id: 'gpt-4.1', name: 'GPT-4.1', multiplier: 0.90, flagship: true, sunset: '2027-01-14' },
    // gpt-5.6-terra 倍率 2.00（Ethan 2026-12-12 定，新价 $2/$12；旧 o4-mini 的 0.60 低估已废弃）
    { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra', multiplier: 2.00, reasoning: true, tag: '新模型' },
    { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', multiplier: 1.50, reasoning: true, tag: '新模型' },
  ],
  // 智谱 GLM（当前主线 5.3 系列，2026-11-29 按 docs.bigmodel.cn 模型文档核对：
  // glm-5.3 为现行旗舰、glm-5.3-flash/flashx 均为官方在列的 Model Code）
  // 注意：GLM-5.4（2026-11-23 上线）只有 Coding Plan 订阅、独立 API 未开放、
  // 官方文档未收录，任何 API Key 都调不到——不要加进预置，等官方开放 API
  // 并收录文档后再补（v0.1.539 注记，防以后误加）。
  glm: [
    { id: 'glm-5.3', name: 'GLM-5.3', multiplier: 1.00, reasoning: true, tag: '新模型', flagship: true },
    { id: 'glm-5.3-flashx', name: 'GLM-5.3 FlashX', multiplier: 0.18, reasoning: true },
    { id: 'glm-5.3-flash', name: 'GLM-5.3 Flash', multiplier: 0.12, reasoning: true, tag: '高性价比' },
    { id: 'glm-4.5-flash', name: 'GLM-4.5 Flash', multiplier: 0.08, tag: '高性价比' },
    { id: 'glm-4.5-air', name: 'GLM-4.5 Air', multiplier: 0.20 },
    { id: 'glm-4.6', name: 'GLM-4.6', multiplier: 0.85, reasoning: true },
    { id: 'glm-4.5', name: 'GLM-4.5', multiplier: 0.60, reasoning: true },
    { id: 'glm-4.5-x', name: 'GLM-4.5 X', multiplier: 0.95, reasoning: true, tag: '订阅优先' },
    // CogView 生图（v0.1.527 接入）：型号经智谱官方文档核实（2026-11-28）——
    // cogview-4 为现行稳定别名、cogview-4-250304 为版本快照；走 /images/generations，
    // 不是聊天模型：功能分类归生图组（core/modelFunctions 名录），探测中心不拿
    // 聊天请求给它冒烟（isChatProbeCandidate 已排除 cogview）。
    { id: 'cogview-4', name: 'CogView-4（生图）', multiplier: 0.30 },
    { id: 'cogview-4-250304', name: 'CogView-4 250304（生图）', multiplier: 0.30 },
  ],
  // Anthropic Claude
  anthropic: [
    { id: 'claude-3-5-haiku', name: 'Claude 3.5 Haiku', multiplier: 0.25, tag: '高性价比' },
    { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', multiplier: 0.90, reasoning: true, flagship: true },
    { id: 'claude-3-7-sonnet', name: 'Claude 3.7 Sonnet', multiplier: 0.85, reasoning: true },
    { id: 'claude-opus-4', name: 'Claude Opus 4', multiplier: 1.50, reasoning: true },
  ],
  // Google Gemini
  gemini: [
    { id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash Lite', multiplier: 0.06, tag: '高性价比' },
    { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', multiplier: 0.15, reasoning: true },
    { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', multiplier: 0.80, reasoning: true, flagship: true },
  ],
  // MiniMax
  minimax: [
    { id: 'MiniMax-Text-01', name: 'MiniMax Text 01', multiplier: 0.35 },
    { id: 'abab6.5s-chat', name: 'abab6.5s Chat', multiplier: 0.20 },
    { id: 'MiniMax-M1', name: 'MiniMax M1', multiplier: 0.60, reasoning: true, tag: '新模型' },
  ],
  // 阶跃星辰
  stepfun: [
    { id: 'step-3-mini', name: 'Step 3 Mini', multiplier: 0.12, tag: '高性价比' },
    { id: 'step-3', name: 'Step 3', multiplier: 0.55, reasoning: true },
    { id: 'step-2', name: 'Step 2', multiplier: 0.40 },
  ],
  // 百川
  baichuan: [
    { id: 'Baichuan4-Turbo', name: 'Baichuan4 Turbo', multiplier: 0.18, tag: '高性价比' },
    { id: 'Baichuan4', name: 'Baichuan4', multiplier: 0.45 },
    { id: 'Baichuan3-Turbo', name: 'Baichuan3 Turbo', multiplier: 0.10 },
  ],
  // 豆包 / 火山方舟
  doubao: [
    { id: 'doubao-lite', name: '豆包 Lite', multiplier: 0.08, tag: '高性价比' },
    { id: 'doubao-pro', name: '豆包 Pro', multiplier: 0.45 },
    { id: 'doubao-thinking', name: '豆包 Thinking', multiplier: 0.60, reasoning: true },
  ],
  // xAI Grok
  xai: [
    { id: 'grok-3-mini', name: 'Grok 3 Mini', multiplier: 0.20, reasoning: true },
    { id: 'grok-3', name: 'Grok 3', multiplier: 0.95, reasoning: true },
  ],
  // Mistral
  mistral: [
    { id: 'mistral-small', name: 'Mistral Small', multiplier: 0.10, tag: '高性价比' },
    { id: 'mistral-medium', name: 'Mistral Medium', multiplier: 0.40 },
    { id: 'mistral-large', name: 'Mistral Large', multiplier: 0.85, reasoning: true },
  ],
}

/**
 * 已下线引擎的接班映射（v0.1.590）：存档里还选着旧模型 id 时按此迁移，
 * 而不是回落到分类首个模型。未收录的 id 原样返回。
 */
export const RETIRED_ENGINE_MIGRATION: Record<string, string> = {
  'o3': 'gpt-6.2-sol',
  'o4-mini': 'gpt-5.6-terra',
}

export function migrateRetiredEngineId(id: string): string {
  return RETIRED_ENGINE_MIGRATION[id] ?? id
}

/** 取某平台的引擎（按倍率升序）。未收录返回空 */
export function enginesFor(providerId: string): Engine[] {
  const list = ENGINE_CATALOG[providerId] ?? []
  return [...list].sort((a, b) => a.multiplier - b.multiplier)
}

/**
 * 把动态拉取的模型 id 列表转为 Engine：
 * 内置目录有记录则复用其倍率/标签/推理标记；没有则给默认倍率 0.50 并标记新模型。
 * 始终按倍率升序——内置已知的在前（低倍率优先），未知模型在后。
 */
export function enginesFromRemote(providerId: string, ids: string[]): Engine[] {
  const known = new Map((ENGINE_CATALOG[providerId] ?? []).map(e => [e.id, e]))
  const result: Engine[] = ids.map(id => {
    const hit = known.get(id)
    if (hit) return hit
    // 从 id 推断展示名：k3.1-pro → K3.1 Pro
    const name = id
      .replace(/^(kimi|deepseek|qwen|glm|gpt|claude|gemini|moonshot)-?/i, m => m.toUpperCase().replace('-', ' '))
      .replace(/[-_]/g, ' ')
      .replace(/\b\w/g, c => c.toUpperCase())
    return { id, name, multiplier: 0.50, tag: '新模型' }
  })
  return result.sort((a, b) => a.multiplier - b.multiplier || a.name.localeCompare(b.name))
}

/** 平台是否有内置引擎目录 */
export function hasCatalog(providerId: string): boolean {
  return (ENGINE_CATALOG[providerId]?.length ?? 0) > 0
}

export type EngineListSource = 'remote' | 'cache' | 'builtin'

/**
 * 账户的有效引擎清单与来源（v0.1.531 统一口径）：助手下拉、探测目标、引擎面板
 * 都只认这一份，不许各用各的——
 *   ① 本次会话刚实时拉到的 /v1/models（remoteIds）最优先；
 *   ② 其次已拉取过的账户目录缓存（Key 管理健康检查/拉取写入的 accountModels）；
 *   ③ 都没有才回落内置预置目录（builtin）。
 * 531 前的病：助手在没有会话密码时直接回落预置，与 Key 管理拉到的目录两张皮
 * （Ethan 的 Kimi：编辑弹窗目录 5 个、助手下拉却是另外 5 个预置款）。
 */
export function effectiveEnginesFor(
  providerId: string,
  remoteIds: readonly string[] | null | undefined,
  cachedIds: readonly string[] | null | undefined,
): { engines: Engine[]; source: EngineListSource } {
  if (remoteIds && remoteIds.length) return { engines: enginesFromRemote(providerId, [...remoteIds]), source: 'remote' }
  if (cachedIds && cachedIds.length) return { engines: enginesFromRemote(providerId, [...cachedIds]), source: 'cache' }
  return { engines: enginesFor(providerId), source: 'builtin' }
}

/**
 * 模型 id 是否可作「聊天探测」候选（v0.1.464，AI 助手探测可用性用）：聚合型
 * /v1/models 列表混有语音/生图/视频/向量/重排/安全分类等非对话模型，拿它们
 * 发 chat 请求只会换回 400 model_not_found 并污染结论，一律跳过。按模型名
 * 特征判定：语音（cosyvoice/sensevoice/tts/asr）、生图（image/flux/diffusers/
 * kolors）、视频（seedance/wan+数字/video）、向量/重排（embedding/bge/rerank）、
 * 安全分类（guard）、ocr。视觉（-vl）与 omni 多模态模型在多数平台能正常走
 * chat 接口，不在此列；MoMA 另有更严的 isMomaChatCandidate（core/moma）。
 */
const NON_CHAT_PROBE_RE = /(cosyvoice|sensevoice|tts|asr|image|flux|diffusers|kolors|cogview|seedance|wan\s?\d|video|embedding|bge|rerank|guard|ocr)/i

export function isChatProbeCandidate(id: string): boolean {
  return typeof id === 'string' && id.length > 0 && !NON_CHAT_PROBE_RE.test(id)
}

/** 推理等级：界面四档 → SDK reasoning_effort */
export type ReasoningLevel = 'Off' | 'Low' | 'High' | 'Max'
export const REASONING_LEVELS: ReasoningLevel[] = ['Off', 'Low', 'High', 'Max']

/** 各等级的中文说明（悬停提示 / 手机点选提示） */
export const REASONING_DESC: Record<ReasoningLevel, string> = {
  Off: '关闭推理：直接作答，速度最快、消耗最低，适合简单问答',
  Low: '轻度推理：少量思考，速度与质量均衡，适合日常问题',
  High: '深度推理：充分思考，答案更严谨，适合复杂问题与代码',
  Max: '极限推理：最长时间思考，质量优先，消耗最高，适合高难度任务',
}
export function toReasoningEffort(level: ReasoningLevel): 'minimal' | 'low' | 'medium' | 'high' | undefined {
  switch (level) {
    case 'Off': return undefined
    case 'Low': return 'minimal'
    case 'High': return 'medium'
    case 'Max': return 'high'
  }
}

/**
 * AI 思考模式全局映射（设置页开关 → 默认推理等级）。
 * 开启：默认 High（深度推理 medium），关闭：Off。
 * AI 聊天用此作为新对话默认值（仍可在输入框单独调整）；文档问答等无独立 UI 的模块直接用此 effort。
 */
export function defaultReasoningLevel(thinkingMode?: boolean): ReasoningLevel {
  return thinkingMode ? 'High' : 'Off'
}
export function globalReasoningEffort(thinkingMode?: boolean): 'minimal' | 'low' | 'medium' | 'high' | undefined {
  return toReasoningEffort(defaultReasoningLevel(thinkingMode))
}
