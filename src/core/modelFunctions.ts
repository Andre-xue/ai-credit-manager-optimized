// 模型按功能自动分类（v0.1.527 核心）：给任意平台的任意模型 id 定功能组。
//
// 三层来源 + 手动纠正（优先级从高到低）：
//   0) 手动：用户在 Key 管理里改过类，按「平台+模型 id」记在本机，永久优先；
//   0.5) 平台硬规矩：无视觉 API 的官方平台（DeepSeek）全系钉死文字型，实测不许推翻（v0.1.531）；
//   1) 实测：探测中心的结果（chat/vision）覆盖下面两层；vision 只认真读图校验
//      （core/visionProbe 验证码复述）坐实的结论，普通带图发送不再产生视觉结论（v0.1.531）；
//   2) 名录：已核实的静态名录（MoMA 172 条分类表、智谱 CogView 官方型号等）；
//   3) 规则：模型名启发（复用/扩展 isVisionModelId 一脉的命名特征）。
// 三层都认不出的落「未分类」（other），不硬猜。每处展示都带来源标注。
//
// 注意与 modelCapability.ts 的区别：那边按「账户 label」粗判账户能不能聊天；
// 这边按「单个模型」细判功能组，两者口径独立、互不替代。
import { classifyMomaModel } from './moma'
import { TOKENROUTER_MODELS } from './tokenrouter'

export type ModelFunction = 'chat' | 'vision' | 'image' | 'video' | 'tts' | 'asr' | 'embedding' | 'rerank' | 'other'

export const FUNCTION_ORDER: ModelFunction[] = ['chat', 'vision', 'image', 'video', 'tts', 'asr', 'embedding', 'rerank', 'other']

/** 功能组显示名：与账户类型新清单同名口径（文本（文字）/文本（视图）…） */
export const FUNCTION_LABEL: Record<ModelFunction, string> = {
  chat: '文本（文字）',
  vision: '文本（视图）',
  image: '生图',
  video: '视频',
  tts: '语音合成',
  asr: '语音识别',
  embedding: '嵌入',
  rerank: '重排序',
  other: '未分类',
}

export type FunctionSource = '手动' | '实测' | '名录' | '规则'

export interface FunctionVerdict {
  fn: ModelFunction
  source: FunctionSource
}

// ---------------- 第 2 层：已核实名录 ----------------
// 智谱 CogView 生图型号（2026-11-28 查智谱官方文档核实：cogview-4 为现行
// 稳定别名、cogview-4-250304 为版本快照；接口 POST /images/generations）。
const VERIFIED_IMAGE_IDS: ReadonlySet<string> = new Set(['cogview-4', 'cogview-4-250304'])

function catalogVerdict(providerId: string | undefined, id: string): ModelFunction | null {
  const lower = id.toLowerCase()
  // MoMA：沿 469 已核实的 172 条分类表（同一判定，不另立口径）
  if (providerId === 'moma') {
    const c = classifyMomaModel(id)
    switch (c) {
      case 'chat': return 'chat'
      case 'vision': return 'vision'
      case 'image': return 'image'
      case 'tts': return 'tts'
      case 'asr': return 'asr'
      case 'embedding': return 'embedding'
      case 'rerank': return 'rerank'
      default: return 'other' // safety / other（视频、omni、翻译等混杂，名录只坐实到这）
    }
  }
  // TokenRouter 精选短名单（514 已核实）整表都是对话模型：名单内的
  // nemotron-omni 虽带 omni 字样，在该平台就是按对话模型精选的，名录层
  // 优先于规则层（513 的 -free 置顶口径也建立在这份名单的对话定位上）。
  // 按 id 精确匹配不限平台：这批 id 是网关全路径写法、唯一标识模型本身，
  // 且 Ethan 的存量账户是 514 前以 custom-endpoint 形态接的同一批模型。
  if (TOKENROUTER_MODELS.some(m => m.id === id)) return 'chat'
  if (VERIFIED_IMAGE_IDS.has(lower)) return 'image'
  return null
}

/**
 * 平台硬规矩（v0.1.531）：某些官方平台根本没有视觉 API 模型，其名下模型
 * 一律文本（文字）——实测层不许推翻（531 的教训：被动假阳性曾把 DeepSeek
 * V4.1 Flash 抬进视图组）。只有在此登记过的视觉型号才豁免；平台将来真出
 * 视觉模型时往对应集合里加 id 即可。手动改类仍高于本规矩（在主函数里先判）。
 * DeepSeek 官方（providers id 'deepseek'，api.deepseek.com）：截至 531 核实
 * 其 API 模型（deepseek-flash / deepseek-v4-pro / deepseek-chat 系）全是
 * 纯文字、无任何视觉型号，故集合为空。
 */
const HARD_TEXT_ONLY_PROVIDERS: Record<string, ReadonlySet<string>> = {
  deepseek: new Set<string>(),
}

/** 命中平台硬规矩时返回 'chat'（该平台此模型被钉死为文字型），否则 null */
export function hardTextOnlyVerdict(providerId: string | undefined, modelId: string): ModelFunction | null {
  if (!providerId) return null
  const visionIds = HARD_TEXT_ONLY_PROVIDERS[providerId]
  if (!visionIds) return null
  return visionIds.has(modelId.trim().toLowerCase()) ? null : 'chat'
}

// ---------------- 第 3 层：模型名规则 ----------------
// 顺序即优先级：重排先于嵌入（bge-reranker 是重排不是嵌入）；嵌入/重排
// 先于视觉（Qwen3-VL-Embedding/Reranker 名字带 VL 但只出向量/排序——图库
// 393 的历史结论，别被 VL 骗了）；生图先于视觉（qwen-image 不是看图模型）；
// omni/vl 归视觉（多模态理解）。
const RULES: { re: RegExp; fn: ModelFunction }[] = [
  { re: /rerank/i, fn: 'rerank' },
  { re: /embedding|embed|bge-|e5-|gte-|minilm|nomic-embed|text-embedding/i, fn: 'embedding' },
  { re: /seedance|wan\s?\d|happyhorse|cogvideo|video|sora|kling|hailuo|runway|pika|ti2v|t2v|i2v/i, fn: 'video' },
  { re: /cogview|flux|kolors|diffusion|sdxl|dall-e|imagen|ideogram|seedream|qwen-image|gpt-image|image/i, fn: 'image' },
  { re: /asr|whisper|sensevoice|paraformer|speech-to-text/i, fn: 'asr' },
  { re: /tts|cosyvoice|text-to-speech/i, fn: 'tts' },
  { re: /-vl-|-vl\b|vl-|vision|omni|llava|internvl|minicpm-v|glm-4v|step-1v|moondream|pixtral/i, fn: 'vision' },
  { re: /guard|-safe|ocr/i, fn: 'other' },
  { re: /deepseek|glm-|gpt-|gpt|claude|gemini|qwen|kimi|moonshot|llama|mistral|mixtral|gemma|phi-|yi-|command|hunyuan|doubao|ernie|spark|baichuan|internlm|step-|minimax|abab|chat|flash|turbo/i, fn: 'chat' },
]

function ruleVerdict(id: string): ModelFunction | null {
  for (const r of RULES) if (r.re.test(id)) return r.fn
  return null
}

// ---------------- 手动改类（仅本机） ----------------
export const FN_OVERRIDES_KEY = 'acm.modelFnOverrides.v1'

export function functionOverrideKey(providerId: string | undefined, modelId: string): string {
  return `${providerId ?? ''}:${modelId}`
}

export function loadFunctionOverrides(): Record<string, ModelFunction> {
  try {
    const raw = localStorage.getItem(FN_OVERRIDES_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const out: Record<string, ModelFunction> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && (FUNCTION_ORDER as string[]).includes(v)) out[k] = v as ModelFunction
    }
    return out
  } catch { return {} }
}

export function saveFunctionOverride(providerId: string | undefined, modelId: string, fn: ModelFunction | null): void {
  try {
    const all = loadFunctionOverrides()
    const key = functionOverrideKey(providerId, modelId)
    if (fn) all[key] = fn
    else delete all[key]
    localStorage.setItem(FN_OVERRIDES_KEY, JSON.stringify(all))
  } catch { /* 本机存储不可用时不阻塞 */ }
}

// ---------------- 主分类函数 ----------------
export interface ProbeFacts {
  /** 探测中心实测：聊天请求真通过 */
  chatOk?: boolean
  /** 探测中心实测：视觉（带图聊天）结果；false = 实测看不了图 */
  visionOk?: boolean
}

export function classifyModelFunction(
  providerId: string | undefined,
  modelId: string,
  probe?: ProbeFacts,
  overrides?: Record<string, ModelFunction>,
): FunctionVerdict {
  const id = (modelId ?? '').trim()
  if (!id) return { fn: 'other', source: '规则' }
  // 0) 手动改类：用户明确纠正过，永久优先
  const ov = (overrides ?? loadFunctionOverrides())[functionOverrideKey(providerId, id)]
  if (ov) return { fn: ov, source: '手动' }
  // 0.5) 平台硬规矩：无视觉 API 的官方平台（DeepSeek）全系钉死文字型，
  //      实测层（曾被被动假阳性污染）不许推翻；来源记「名录」（平台级核实结论）。
  const hard = hardTextOnlyVerdict(providerId, id)
  if (hard) return { fn: hard, source: '名录' }
  // 2)+3) 名录 → 规则
  let base: FunctionVerdict = { fn: 'other', source: '规则' }
  const cat = catalogVerdict(providerId, id)
  if (cat) base = { fn: cat, source: '名录' }
  else {
    const r = ruleVerdict(id)
    if (r) base = { fn: r, source: '规则' }
  }
  // 1) 实测覆盖：视觉实测结论双向生效（测通→视觉组；规则说是视觉但实测
  //    看不了图→回落文字组）；聊天实测只把「未分类」抬进文字组，不推翻
  //    已有名录/规则结论（聊天失败原因太多，不据此降级）。
  if (probe) {
    if (probe.visionOk === true && (base.fn === 'chat' || base.fn === 'vision' || base.fn === 'other')) {
      return { fn: 'vision', source: '实测' }
    }
    if (probe.visionOk === false && base.fn === 'vision') {
      return { fn: 'chat', source: '实测' }
    }
    if (probe.chatOk === true && base.fn === 'other') {
      return { fn: 'chat', source: '实测' }
    }
  }
  return base
}

/** 账户类型 → 助手第三段应置顶的功能组 */
export function functionForAccountCategory(category: string): ModelFunction {
  switch (category) {
    case '文本（视图）型': return 'vision'
    case '生图型': return 'image'
    case '视频型': return 'video'
    case '嵌入型': return 'embedding'
    case '重排序型': return 'rerank'
    default: return 'chat' // 通用型 / 文本（文字）型 / 外接型 / 本地型
  }
}

/** 一批模型按功能分组（保持组内原序；组序按 FUNCTION_ORDER，priority 组置顶） */
export function groupByFunction<T>(
  items: readonly T[],
  fnOf: (item: T) => ModelFunction,
  priority?: ModelFunction,
): { fn: ModelFunction; items: T[] }[] {
  const byFn = new Map<ModelFunction, T[]>()
  for (const it of items) {
    const fn = fnOf(it)
    const arr = byFn.get(fn)
    if (arr) arr.push(it)
    else byFn.set(fn, [it])
  }
  const order = [...FUNCTION_ORDER]
  if (priority) {
    const i = order.indexOf(priority)
    if (i > 0) { order.splice(i, 1); order.unshift(priority) }
  }
  return order.filter(fn => byFn.has(fn)).map(fn => ({ fn, items: byFn.get(fn)! }))
}

/** 功能分布计数（按 FUNCTION_ORDER 输出非零组） */
export function functionDistribution(
  providerId: string | undefined,
  modelIds: readonly string[],
  probeOf?: (modelId: string) => ProbeFacts | undefined,
  overrides?: Record<string, ModelFunction>,
): { fn: ModelFunction; count: number }[] {
  const counts = new Map<ModelFunction, number>()
  for (const id of modelIds) {
    const { fn } = classifyModelFunction(providerId, id, probeOf?.(id), overrides)
    counts.set(fn, (counts.get(fn) ?? 0) + 1)
  }
  return FUNCTION_ORDER.filter(fn => counts.has(fn)).map(fn => ({ fn, count: counts.get(fn)! }))
}

/** 分布计数的人话短串：「文本（文字） 12 · 生图 3 · 未分类 2」 */
export function distributionText(
  providerId: string | undefined,
  modelIds: readonly string[],
  probeOf?: (modelId: string) => ProbeFacts | undefined,
  overrides?: Record<string, ModelFunction>,
): string {
  return functionDistribution(providerId, modelIds, probeOf, overrides)
    .map(d => `${FUNCTION_LABEL[d.fn]} ${d.count}`)
    .join(' · ')
}
