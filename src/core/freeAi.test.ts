import { describe, it, expect } from 'vitest'
import { buildFreeAiOptions, isTranslatableFreeModel } from './freeAi'
import type { UpstreamModel } from './upstreamFree'

describe('免费 AI 模型（翻译可用性过滤）', () => {
  it('嵌入/语音类不能翻译被剔除，对话与视觉语言保留', () => {
    expect(isTranslatableFreeModel('text-embedding-3-small')).toBe(false)
    expect(isTranslatableFreeModel('nomic-embed-text')).toBe(false)
    expect(isTranslatableFreeModel('whisper-large-v3')).toBe(false)
    expect(isTranslatableFreeModel('glm-4.6')).toBe(true)
    expect(isTranslatableFreeModel('nemotron-3.5-super-vl-free')).toBe(true) // VL 可文本对话
    expect(isTranslatableFreeModel('openrouter/free')).toBe(true)
  })

  it('两路来源合并分组，不可翻译的被过滤（v0.1.563 起云端免费来源已摘除）', () => {
    const upstream: UpstreamModel[] = [
      { source: 'zen', id: 'deepseek-v4.1-flash-free', name: 'DeepSeek V4.1 Flash' },
      { source: 'kilo', id: 'openrouter/free', name: 'OpenRouter Free' },
      { source: 'zen', id: 'some-embed', name: 'Embed' },
    ]
    const opts = buildFreeAiOptions(upstream)
    expect(opts.map(o => o.key)).toEqual([
      'up:zen:deepseek-v4.1-flash-free',
      'up:kilo:openrouter/free',
    ])
    expect(opts[0].group).toBe('Zen 免费通道')
    expect(opts[0].label).toContain('Zen')
    expect(opts[1].group).toBe('Kilo 免费通道')
    expect(opts.every(o => o.source !== ('cloud' as string))).toBe(true)
  })
})

describe('filterChatCapableFreeOptions 只要文本对话（文档问答用，v0.1.311）', () => {
  it('剔除图像生成类，保留对话类', async () => {
    const { filterChatCapableFreeOptions } = await import('./freeAi')
    const opts = buildFreeAiOptions(
      [{ source: 'zen', id: 'deepseek-v4.1-flash-free', name: 'DeepSeek' }, { source: 'kilo', id: 'flux-schnell', name: 'Flux' }],
    )
    // buildFreeAiOptions 的翻译过滤会保留 flux（非嵌入/语音），文档问答再按文本对话口径剔除
    expect(opts.map(o => o.modelId)).toContain('flux-schnell')
    const chat = filterChatCapableFreeOptions(opts)
    expect(chat.map(o => o.modelId)).toEqual(['deepseek-v4.1-flash-free'])
  })
})
