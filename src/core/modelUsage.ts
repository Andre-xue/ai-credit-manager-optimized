// 模型悬停卡「用途介绍」（v0.1.673，Ethan 圈改：介绍要说清模型能做什么）。
// 真值口径：目录接口自带 description 时原样（清洗/截断）展示；没有目录文案时，
// 只按已核实的功能分类（modelFunctions）与模型名里明示的特征（推理/代码/翻译/
// OCR/快速档/自动路由等）拼用途句，不编造具体强项、参数或官方定位。
import type { ModelFunction } from './modelFunctions'

export interface ModelUsageInput {
  id: string
  name?: string
  fn: ModelFunction
  /** 目录接口自带的介绍文案（有则优先原样展示） */
  catalogDesc?: string
  /** 预置目录标注的推理支持（Engine.reasoning） */
  reasoning?: boolean
}

/** 清洗目录介绍：去 HTML/链接/多余空白，截断到卡片可读长度；无实质内容返回 undefined */
export function cleanCatalogDesc(raw?: string): string | undefined {
  if (!raw) return undefined
  const text = raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length < 8) return undefined
  return text.length > 220 ? `${text.slice(0, 220).trimEnd()}…` : text
}

const FN_USAGE: Record<ModelFunction, string> = {
  chat: '适合日常对话、问答、写作改写、摘要整理与文本处理。',
  vision: '能看图理解，适合图片问答、截图/图表解读，并可继续文字对话。',
  image: '用于根据文字描述生成图片，或按要求编辑图片。',
  video: '用于根据文字或图片生成视频片段。',
  tts: '用于把文字合成为语音朗读。',
  asr: '用于把语音或录音转写成文字。',
  embedding: '用于把文本转成向量，供语义检索、知识库召回与相似度匹配使用，不能直接对话。',
  rerank: '用于对检索到的候选结果按相关性重新排序，提升搜索/知识库命中质量，不能直接对话。',
  other: '目录未提供用途说明，当前只能确认它在该平台的模型清单中；选用前请以平台说明为准。',
}

/**
 * 用途介绍一句：目录文案优先；否则功能分类打底，再叠加模型名明示的特征。
 * 特征只认名字/预置标记里写明的（coder/code、reasoning/thinking、flash/fast、
 * mt/translate、ocr、auto 路由），不从品牌名推断强项。
 */
export function modelUsageText(input: ModelUsageInput): string {
  return modelUsageParts(input).join('')
}

/** 用途介绍分段（每段独立走 i18n；目录文案为单段原样展示） */
export function modelUsageParts(input: ModelUsageInput): string[] {
  const desc = cleanCatalogDesc(input.catalogDesc)
  if (desc) return [desc]
  const hay = `${input.id} ${input.name ?? ''}`.toLowerCase()
  // 专用模型先于通用功能句：翻译/OCR 即使归在文字组，用途也应说清本职
  if (/\bocr\b|paddleocr|ocr-/.test(hay)) return ['用于识别图片、扫描件或截图中的文字，把版面内容转成可编辑文本。']
  if (/hy-mt|translate|translation|(^|[-_/ ])mt\d/.test(hay)) return ['专用翻译模型，用于多语言文本互译，保留原意与格式。']
  if (/(^|[-_/ ])auto($|[-_/ ])|智能路由/.test(hay)) return ['自动路由档：由平台按任务自动挑选实际模型，适合不想逐个挑模型时直接用。']
  let text = FN_USAGE[input.fn]
  if (input.fn === 'chat' || input.fn === 'vision' || input.fn === 'other') {
    const extra: string[] = []
    if (/coder|code|coding|编程/.test(hay)) extra.push('名称标注偏代码，适合写代码、改代码与解释报错。')
    if (input.reasoning || /reasoning|thinking|qwq|deepthink|-r1\b|r1-|推理/.test(hay)) extra.push('带推理能力，适合数学、逻辑分析与复杂多步问题。')
    if (/flash|fast|turbo|lite|mini|nano|快速|极速|轻量|轻速/.test(hay)) extra.push('快速/轻量档，适合高频问答与批量文本处理。')
    return [text, ...extra]
  }
  return [text]
}
