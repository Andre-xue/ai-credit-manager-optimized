// 免费 AI 模型（供 AI 翻译等模块复用 AI 助手的免费来源）：
// 1) 上游免费通道 Zen / Kilo（免 Key 匿名直连，清单缓存 6 小时）；
// 2) APIsFreeLLM 兜底通道（v0.1.433，免 Key；仅在用户开启且真实测活通过后才出现）。
// v0.1.563：原「云端免费」来源（WorkBuddy 云端模型路线）已整条摘除，本模块不再
// 依赖任何云账号登录。
// 过滤规则：只保留能做文本对话的模型——嵌入（embedding）与语音（audio）类不能翻译，直接剔除；
// 视觉语言（VL）模型保留（文本对话照常可用）。

import { fetchUpstreamFreeModels, chatUpstream, UPSTREAM_LABEL, type UpstreamModel, type UpstreamSource } from './upstreamFree'
import { detectModelCapability, capabilityChatCapable } from './modelCapability'
import { apisFreeReady, chatApisFree, APISFREE_MODEL } from './apisFree'

export interface FreeAiOption {
  key: string
  label: string
  group: 'Zen 免费通道' | 'Kilo 免费通道' | 'APIsFreeLLM 兜底通道'
  source: UpstreamSource | 'apisfree'
  modelId: string
}

/** 该模型能否直接用于翻译（文本对话）：嵌入/语音类不行 */
export function isTranslatableFreeModel(modelId: string): boolean {
  const cap = detectModelCapability(modelId).capability
  return cap !== 'embedding' && cap !== 'audio'
}

/** 合并两路来源为选项列表（纯函数，便于测试） */
export function buildFreeAiOptions(upstream: UpstreamModel[]): FreeAiOption[] {
  const out: FreeAiOption[] = []
  for (const m of upstream) {
    if (!isTranslatableFreeModel(m.id)) continue
    out.push({
      key: `up:${m.source}:${m.id}`,
      label: `${m.name} · ${UPSTREAM_LABEL[m.source]}`,
      group: m.source === 'zen' ? 'Zen 免费通道' : 'Kilo 免费通道',
      source: m.source,
      modelId: m.id,
    })
  }
  return out
}

/**
 * 只要文本对话的（文档问答等场景）：在翻译过滤（剔除嵌入/语音）之上再剔除
 * 图像/视频生成类——与 AI 助手聊天列表同一口径（capabilityChatCapable）。
 */
export function filterChatCapableFreeOptions(opts: FreeAiOption[]): FreeAiOption[] {
  return opts.filter(o => capabilityChatCapable(detectModelCapability(o.modelId).capability))
}

/** 拉取全部免费 AI 模型选项；单路失败不影响其他路 */
export async function loadFreeAiOptions(): Promise<FreeAiOption[]> {
  let upstream: UpstreamModel[] = []
  try { upstream = await fetchUpstreamFreeModels() } catch { /* 网络失败：上游组为空 */ }
  const out = buildFreeAiOptions(upstream)
  // APIsFreeLLM 兜底：只有用户开启且在自己网络下真实测活通过后才列出，未测通不出现、不冒充可用
  if (apisFreeReady()) {
    out.push({ key: `apisfree:${APISFREE_MODEL}`, label: `${APISFREE_MODEL} · APIsFreeLLM`, group: 'APIsFreeLLM 兜底通道', source: 'apisfree', modelId: APISFREE_MODEL })
  }
  return out
}

/** 用所选免费模型完成一次对话（翻译场景：system 提示 + 单条文本）。
 * opts（v0.1.473）：onPartial 为流式增量回调预留——现存路线传输层均为非流式、
 * 不回调（原云端流式路线已于 v0.1.563 摘除）；reasoningEffort 透传上游（压思考耗时）。 */
export async function freeAiChat(
  opt: FreeAiOption, system: string, text: string,
  opts?: { onPartial?: (full: string) => void; reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high' },
): Promise<string> {
  if (opt.source === 'apisfree') {
    return chatApisFree([
      { role: 'system', content: system },
      { role: 'user', content: text },
    ])
  }
  return chatUpstream(opt.source, opt.modelId, [
    { role: 'system', content: system },
    { role: 'user', content: text },
  ], opts?.reasoningEffort)
}

export interface FreeAiTestResult { ok: boolean; ms: number; error?: string }

/** 把测活失败的原始错误归成一句人话原因 */
export function classifyFreeTestError(e: unknown): string {
  const msg = ((e as Error)?.message ?? String(e ?? '')).slice(0, 200)
  const low = msg.toLowerCase()
  if (/freeusagelimit|quota|额度|insufficient|429|rate.?limit|限流/.test(low)) return '免费额度已耗尽或被限流'
  if (/timeout|timed out|超时/.test(low)) return '响应超时'
  if (/refused|policy|child_safety|拒绝/.test(low)) return `上游拒绝请求：${msg.slice(0, 80)}`
  if (/401|403|unauthor/.test(low)) return '上游接口拒绝访问'
  if (/network|fetch|网络|econn|dns|connect/.test(low)) return '网络不通'
  return msg.slice(0, 80) || '未知错误'
}

/**
 * 免费模型测活（v0.1.317）：发一句最小请求验证真能跑通——免费清单「在列」不等于
 * 「能用」（如 Zen 免费池耗尽时列表照常返回、调用全失败）。选中模型时先测这个，
 * 结果直接告诉用户，免得发了正式消息才发现是死的。
 */
export async function testFreeAiOption(opt: FreeAiOption, timeoutMs = 15000): Promise<FreeAiTestResult> {
  const t0 = Date.now()
  try {
    const text = await Promise.race([
      freeAiChat(opt, '你是一个连通性测试程序，只需按要求回复。', '请只回复两个字：可用'),
      new Promise<never>((_, rej) => { setTimeout(() => rej(new Error('响应超时')), timeoutMs) }),
    ])
    if (!text.trim()) return { ok: false, ms: Date.now() - t0, error: '接口返回为空' }
    return { ok: true, ms: Date.now() - t0 }
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: classifyFreeTestError(e) }
  }
}
