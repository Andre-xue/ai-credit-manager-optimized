import { describe, it, expect } from 'vitest'
import { defaultReasoningLevel, globalReasoningEffort, toReasoningEffort, isChatProbeCandidate, effectiveEnginesFor, enginesFor, migrateRetiredEngineId } from './engines'

describe('有效引擎清单口径（v0.1.531）：实时 > 已拉取缓存 > 内置预置', () => {
  it('有实时拉取结果时用实时（来源 remote），不用缓存/预置', () => {
    const { engines, source } = effectiveEnginesFor('kim', ['moonshot-v1-8k'], ['kimi-k3'])
    expect(source).toBe('remote')
    expect(engines.map(e => e.id)).toEqual(['moonshot-v1-8k'])
  })
  it('无实时但有已拉取目录缓存时用缓存（来源 cache）——Kimi 两张皮回归', () => {
    const cached = ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k', 'moonshot-v1-8k-vision-preview', 'kimi-k2.6']
    const { engines, source } = effectiveEnginesFor('kim', null, cached)
    expect(source).toBe('cache')
    expect(engines.map(e => e.id).sort()).toEqual([...cached].sort())
    // 预置独有的款（缓存里没有）不许混进来
    expect(engines.some(e => e.id === 'kimi-k3.1-pro')).toBe(false)
  })
  it('实时为空数组也回落缓存；都无才用预置（来源 builtin）', () => {
    expect(effectiveEnginesFor('kim', [], ['kimi-k3']).source).toBe('cache')
    const b = effectiveEnginesFor('kim', null, null)
    expect(b.source).toBe('builtin')
    expect(b.engines).toEqual(enginesFor('kim'))
    expect(effectiveEnginesFor('kim', null, []).source).toBe('builtin')
  })
})

describe('聊天探测候选判定（v0.1.464）', () => {
  it('非对话模型不作探测候选（语音/生图/视频/向量/重排/安全分类）', () => {
    for (const id of ['CosyVoice', 'SenseVoice', 'Flux.1-dev', 'qwen-image', 'bge-m3', 'bge-reranker-v2-m3', 'text-embedding-v4', 'doubao-seedance-2.5', 'Qwen3Guard-Gen-8B', 'some-asr-model', 'some-tts-model']) {
      expect(isChatProbeCandidate(id), id).toBe(false)
    }
  })
  it('对话模型（含视觉/多模态）保留为候选', () => {
    for (const id of ['deepseek-v3', 'gpt-5', 'qwen3-vl-32b-instruct', 'qwen3-omni-flash', 'kimi-k3.1-pro']) {
      expect(isChatProbeCandidate(id), id).toBe(true)
    }
  })
})

describe('OpenAI 模型接班替换（v0.1.590）', () => {
  it('o3 / o4-mini 已从预置移除，改由 gpt-6.2-sol / gpt-5.6-terra 接班', () => {
    const openai = enginesFor('openai')
    const ids = openai.map(e => e.id)
    expect(ids).not.toContain('o3')
    expect(ids).not.toContain('o4-mini')
    const sol = openai.find(e => e.id === 'gpt-6.2-sol')!
    expect(sol.multiplier).toBe(1.50)
    expect(sol.reasoning).toBe(true)
    const terra = openai.find(e => e.id === 'gpt-5.6-terra')!
    expect(terra.multiplier).toBe(2.00)
    expect(terra.reasoning).toBe(true)
  })
  it('gpt-4.1 仍是旗舰；gpt-4o / 4o-mini / 4.1 / 4.1-mini 只标 2027-01-14 下线、不换', () => {
    const openai = enginesFor('openai')
    expect(openai.find(e => e.id === 'gpt-4.1')?.flagship).toBe(true)
    for (const id of ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini']) {
      expect(openai.find(e => e.id === id)?.sunset).toBe('2027-01-14')
    }
  })
  it('已下线引擎 id 按接班映射迁移，其他 id 原样返回', () => {
    expect(migrateRetiredEngineId('o3')).toBe('gpt-6.2-sol')
    expect(migrateRetiredEngineId('o4-mini')).toBe('gpt-5.6-terra')
    expect(migrateRetiredEngineId('gpt-4.1')).toBe('gpt-4.1')
  })
})

describe('AI 思考模式全局映射', () => {
  it('开启思考模式时默认深度推理 High / medium', () => {
    expect(defaultReasoningLevel(true)).toBe('High')
    expect(globalReasoningEffort(true)).toBe('medium')
  })
  it('关闭思考模式时默认 Off / 无 effort', () => {
    expect(defaultReasoningLevel(false)).toBe('Off')
    expect(globalReasoningEffort(false)).toBeUndefined()
    expect(defaultReasoningLevel(undefined)).toBe('Off')
    expect(globalReasoningEffort(undefined)).toBeUndefined()
  })
  it('推理等级到 effort 映射保持不变', () => {
    expect(toReasoningEffort('Off')).toBeUndefined()
    expect(toReasoningEffort('Low')).toBe('minimal')
    expect(toReasoningEffort('High')).toBe('medium')
    expect(toReasoningEffort('Max')).toBe('high')
  })
})
