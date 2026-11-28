import { describe, it, expect, beforeEach } from 'vitest'
import {
  classifyModelFunction, functionDistribution, distributionText, groupByFunction,
  functionForAccountCategory, loadFunctionOverrides, saveFunctionOverride,
  functionOverrideKey, type ModelFunction,
} from './modelFunctions'

class MemStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}
;(globalThis as any).localStorage = new MemStorage()

beforeEach(() => { localStorage.clear() })

describe('classifyModelFunction 名录层', () => {
  it('GLM CogView 现行型号 → 生图/名录（智谱官方文档核实）', () => {
    expect(classifyModelFunction('glm', 'cogview-4')).toEqual({ fn: 'image', source: '名录' })
    expect(classifyModelFunction('glm', 'cogview-4-250304')).toEqual({ fn: 'image', source: '名录' })
  })
  it('MoMA 沿 172 条分类表：九天对话→chat、bge→embedding、VL→vision', () => {
    expect(classifyModelFunction('moma', 'jiutian-75b-chat').fn).toBe('chat')
    expect(classifyModelFunction('moma', 'bge-m3').fn).toBe('embedding')
    expect(classifyModelFunction('moma', 'qwen3-vl-8b').fn).toBe('vision')
    expect(classifyModelFunction('moma', 'jiutian-75b-chat').source).toBe('名录')
  })
  it('TokenRouter 精选短名单（名录）全归对话：nemotron-omni 不被 omni 规则带去视觉', () => {
    const v = classifyModelFunction('tokenrouter', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free')
    expect(v).toEqual({ fn: 'chat', source: '名录' })
    // 存量 custom-endpoint 形态接的同一批模型同样命中名录（按 id 精确匹配）
    expect(classifyModelFunction('custom-endpoint', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free')).toEqual({ fn: 'chat', source: '名录' })
    // 不在名单里的 omni 模型仍按规则走视觉
    expect(classifyModelFunction('siliconflow', 'nemotron-3-nano-omni-30b').fn).toBe('vision')
  })
})

describe('classifyModelFunction 规则层', () => {
  const cases: [string, ModelFunction][] = [
    ['deepseek-v4.1-flash-1017-free', 'chat'],
    ['glm-4.6', 'chat'],
    ['qwen3-vl-8b-instruct', 'vision'],
    ['qwen3-vl-embedding-8b', 'embedding'], // 名字带 VL 但只出向量（图库历史结论）
    ['qwen3-vl-reranker-8b', 'rerank'],
    ['bge-reranker-v2', 'rerank'],
    ['text-embedding-v4', 'embedding'],
    ['flux-1-dev', 'image'],
    ['qwen-image', 'image'],
    ['doubao-seedance-1-0', 'video'],
    ['wan2.2-ti2v', 'video'],
    ['cosyvoice-v2', 'tts'],
    ['whisper-large-v3', 'asr'],
    ['sensevoice-small', 'asr'],
    ['nemotron-3-nano-omni-30b', 'vision'],
  ]
  for (const [id, fn] of cases) {
    it(`${id} → ${fn}`, () => {
      const v = classifyModelFunction('siliconflow', id)
      expect(v.fn).toBe(fn)
      expect(v.source).toBe('规则')
    })
  }
  it('认不出的落未分类，不硬猜', () => {
    // 平台用中性值：deepseek 自 531 起有硬规矩（全系文字型），不再适合当「任意平台」样本
    expect(classifyModelFunction('someplatform', 'zzz-unknown-9000')).toEqual({ fn: 'other', source: '规则' })
    expect(classifyModelFunction('someplatform', '')).toEqual({ fn: 'other', source: '规则' })
  })
})

describe('classifyModelFunction 实测层覆盖', () => {
  it('visionOk=true 把文字模型抬进视图组（实测）', () => {
    expect(classifyModelFunction('siliconflow', 'deepseek-chat', { visionOk: true })).toEqual({ fn: 'vision', source: '实测' })
  })
  it('平台硬规矩（v0.1.531）：DeepSeek 官方全系钉死文字型，visionOk 假阳性推翻不了', () => {
    // 531 根因回归：Ethan 真机上 deepseek-flash 被被动假阳性 visionOk 抬进视图组
    expect(classifyModelFunction('deepseek', 'deepseek-flash', { visionOk: true })).toEqual({ fn: 'chat', source: '名录' })
    expect(classifyModelFunction('deepseek', 'deepseek-v4-pro', { visionOk: true }).fn).toBe('chat')
    expect(classifyModelFunction('deepseek', 'deepseek-chat', { visionOk: true }).fn).toBe('chat')
    expect(classifyModelFunction('deepseek', 'deepseek-flash').fn).toBe('chat')
    // 手动改类仍高于硬规矩（用户明确纠正时以用户为准）
    saveFunctionOverride('deepseek', 'deepseek-flash', 'vision')
    expect(classifyModelFunction('deepseek', 'deepseek-flash', { visionOk: true })).toEqual({ fn: 'vision', source: '手动' })
    saveFunctionOverride('deepseek', 'deepseek-flash', null)
    // 硬规矩只管 DeepSeek 官方：同名模型在别家不受影响
    expect(classifyModelFunction('siliconflow', 'deepseek-flash', { visionOk: true }).fn).toBe('vision')
    expect(classifyModelFunction(undefined, 'deepseek-flash', { visionOk: true }).fn).toBe('vision')
  })
  it('visionOk=false 把规则判视觉的模型打回文字组（实测）', () => {
    expect(classifyModelFunction('siliconflow', 'qwen3-vl-8b-instruct', { visionOk: false })).toEqual({ fn: 'chat', source: '实测' })
  })
  it('chatOk=true 把未分类抬进文字组；chatOk=false 不降级既有结论', () => {
    expect(classifyModelFunction('x', 'zzz-unknown-9000', { chatOk: true })).toEqual({ fn: 'chat', source: '实测' })
    expect(classifyModelFunction('glm', 'cogview-4', { chatOk: false })).toEqual({ fn: 'image', source: '名录' })
  })
})

describe('手动改类（仅本机持久）', () => {
  it('改类后优先于名录/规则/实测，清除后恢复自动判定', () => {
    saveFunctionOverride('glm', 'cogview-4', 'chat')
    expect(loadFunctionOverrides()[functionOverrideKey('glm', 'cogview-4')]).toBe('chat')
    expect(classifyModelFunction('glm', 'cogview-4', { visionOk: true })).toEqual({ fn: 'chat', source: '手动' })
    saveFunctionOverride('glm', 'cogview-4', null)
    expect(classifyModelFunction('glm', 'cogview-4')).toEqual({ fn: 'image', source: '名录' })
  })
  it('按平台+模型 id 隔离：同名模型在别的平台不受影响', () => {
    saveFunctionOverride('glm', 'cogview-4', 'chat')
    expect(classifyModelFunction('siliconflow', 'cogview-4').fn).toBe('image')
  })
})

describe('functionDistribution / distributionText', () => {
  it('按功能计数并按固定组序输出', () => {
    const ids = ['deepseek-chat', 'deepseek-reasoner', 'cogview-4', 'qwen3-vl-8b', 'bge-m3', 'zzz-1']
    expect(functionDistribution('glm', ids)).toEqual([
      { fn: 'chat', count: 2 },
      { fn: 'vision', count: 1 },
      { fn: 'image', count: 1 },
      { fn: 'embedding', count: 1 },
      { fn: 'other', count: 1 },
    ])
    expect(distributionText('glm', ids)).toBe('文本（文字） 2 · 文本（视图） 1 · 生图 1 · 嵌入 1 · 未分类 1')
  })
  it('空列表 → 空分布', () => {
    expect(functionDistribution('glm', [])).toEqual([])
    expect(distributionText('glm', [])).toBe('')
  })
})

describe('groupByFunction / functionForAccountCategory', () => {
  it('组序按 FUNCTION_ORDER，priority 组置顶，组内保序', () => {
    const items = [
      { id: 'a', fn: 'image' as ModelFunction },
      { id: 'b', fn: 'chat' as ModelFunction },
      { id: 'c', fn: 'image' as ModelFunction },
      { id: 'd', fn: 'vision' as ModelFunction },
    ]
    const groups = groupByFunction(items, x => x.fn, 'image')
    expect(groups.map(g => g.fn)).toEqual(['image', 'chat', 'vision'])
    expect(groups[0].items.map(x => x.id)).toEqual(['a', 'c'])
  })
  it('账户类型 → 置顶功能组', () => {
    expect(functionForAccountCategory('生图型')).toBe('image')
    expect(functionForAccountCategory('文本（视图）型')).toBe('vision')
    expect(functionForAccountCategory('嵌入型')).toBe('embedding')
    expect(functionForAccountCategory('重排序型')).toBe('rerank')
    expect(functionForAccountCategory('通用型')).toBe('chat')
    expect(functionForAccountCategory('外接型')).toBe('chat')
  })
})
