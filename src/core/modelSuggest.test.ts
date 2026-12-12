import { describe, it, expect } from 'vitest'
import { suggestModels, type SuggestEntry } from './modelSuggest'

const E = (name: string, modelId: string, platformName: string, category = '文本（文字）型'): SuggestEntry => ({
  id: `${platformName}:${modelId}:${category}`, name, modelId, platformName, category,
  optionKey: 'k', platformKey: platformName,
})
const entries = [
  E('DeepSeek V4.1 Flash', 'deepseek-v4.1-flash', 'DeepSeek'),
  E('deepseek-v4.1-flash-free', 'deepseek-v4.1-flash-free', 'Zen', '免费模型'),
  E('GLM-5.3 Flash', 'glm-5.3-flash', 'GLM'),
  E('通义千问 Max', 'qwen-max', '通义'),
  E('混元 Turbo', 'hunyuan-turbo', '混元'),
]

describe('suggestModels 联想', () => {
  it('输入 d 联想所有含 d 的模型，前缀优先', () => {
    const r = suggestModels(entries, 'd')
    expect(r.map(x => x.name)).toContain('DeepSeek V4.1 Flash')
    expect(r[0].name.toLowerCase().startsWith('d')).toBe(true)
  })
  it('de 收窄且不分大小写', () => {
    const r = suggestModels(entries, 'DE')
    expect(r.length).toBe(2)
    expect(r.every(x => `${x.name} ${x.modelId}`.toLowerCase().includes('de'))).toBe(true)
  })
  it('中文子串命中中文名', () => {
    expect(suggestModels(entries, '千问').map(x => x.name)).toEqual(['通义千问 Max'])
    expect(suggestModels(entries, '混').map(x => x.platformName)).toEqual(['混元'])
  })
  it('平台名命中、无命中为空、空查询为空', () => {
    expect(suggestModels(entries, 'zen')).toHaveLength(1)
    expect(suggestModels(entries, 'zzzz')).toEqual([])
    expect(suggestModels(entries, '  ')).toEqual([])
  })
})
