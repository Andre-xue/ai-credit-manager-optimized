import { describe, it, expect } from 'vitest'
import {
  regionOfProvider, accountInFreeCategory, freeKindOfAccountModel,
  parseOpenRouterFreeModels, addableFreePlatforms, groupByRegion, formatFetchedAt,
} from './freeCatalog'

describe('freeCatalog 地区与入选（v0.1.602）', () => {
  it('国内平台判国内，其余判国外', () => {
    expect(regionOfProvider('deepseek')).toBe('domestic')
    expect(regionOfProvider('moma')).toBe('domestic')
    expect(regionOfProvider('siliconflow')).toBe('domestic')
    expect(regionOfProvider('openrouter')).toBe('foreign')
    expect(regionOfProvider('inferbase')).toBe('foreign')
    expect(regionOfProvider(undefined)).toBe('foreign')
  })

  it('免费分类入选：国内账户全撤（国内排只留 WorkBuddy 账号池），国外只进有免费车道的', () => {
    expect(accountInFreeCategory('glm')).toBe(false)
    expect(accountInFreeCategory('qwen')).toBe(false)
    expect(accountInFreeCategory('deepseek')).toBe(false)
    expect(accountInFreeCategory('siliconflow')).toBe(false)
    expect(accountInFreeCategory('moma')).toBe(false)
    expect(accountInFreeCategory('openrouter')).toBe(true)
    expect(accountInFreeCategory('oneai')).toBe(true)
    expect(accountInFreeCategory('openai')).toBe(false)
    expect(accountInFreeCategory('anthropic')).toBe(false)
  })

  it('账户模型免费口径：免费命名/倍率0=账户额度，MoMA 自营=试用，付费不混入', () => {
    expect(freeKindOfAccountModel('oneai', 'gpt-6-luna:free')).toBe('account')
    expect(freeKindOfAccountModel('tokenrouter', 'deepseek/deepseek-v4.1-flash-1017-free')).toBe('account')
    expect(freeKindOfAccountModel('inferbase', 'auto', 0)).toBe('account')
    expect(freeKindOfAccountModel('moma', 'jiutian-35b-256k-chat')).toBe('trial')
    expect(freeKindOfAccountModel('moma', 'deepseek-v4-flash')).toBeNull()
    expect(freeKindOfAccountModel('deepseek', 'deepseek-v4-flash', 0.15)).toBeNull()
    expect(freeKindOfAccountModel('glm', 'glm-4.5-flash', 0.08)).toBeNull()
  })
})

describe('parseOpenRouterFreeModels', () => {
  it('只保留双零价文本模型，剔除 -1 路由器/toolcall/非文本输出/付费', () => {
    const out = parseOpenRouterFreeModels({
      data: [
        { id: 'meta/muse-ember-1.1:free', name: 'Meta: Muse Ember 1.1 (free)', pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['text'] } },
        { id: 'openrouter/free', name: 'Free Router', pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['text'] } },
        { id: 'openrouter/auto', pricing: { prompt: '-1', completion: '-1' }, architecture: { output_modalities: ['text'] } },
        { id: 'scaledown/toolcall', pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['text'] } },
        { id: 'google/lyria-3-clip-preview', pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['audio'] } },
        { id: 'openai/gpt-6.3-astra', pricing: { prompt: '0.000008', completion: '0.00004' }, architecture: { output_modalities: ['text'] } },
        { id: 'half/free', pricing: { prompt: '0', completion: '0.000001' }, architecture: { output_modalities: ['text'] } },
        { id: 42 }, null, {},
      ],
    })
    expect(out.map(m => m.id)).toEqual(['meta/muse-ember-1.1:free', 'openrouter/free'])
    expect(parseOpenRouterFreeModels(null)).toEqual([])
  })
})

describe('可添加清单与分组', () => {
  it('已添加的平台不再列可添加', () => {
    const list = addableFreePlatforms(new Set(['glm', 'openrouter']))
    expect(list.some(p => p.providerId === 'glm')).toBe(false)
    expect(list.some(p => p.providerId === 'openrouter')).toBe(false)
    expect(list.some(p => p.providerId === 'qwen' && p.region === 'domestic')).toBe(true)
  })

  it('groupByRegion 国内在前、空段不出现、组内保序', () => {
    const items = [{ id: 'zen', r: 'foreign' as const }, { id: 'glm', r: 'domestic' as const }, { id: 'kilo', r: 'foreign' as const }]
    const groups = groupByRegion(items, i => i.r)
    expect(groups.map(g => g.label)).toEqual(['国内', '国外'])
    expect(groups[1].items.map(i => i.id)).toEqual(['zen', 'kilo'])
    expect(groupByRegion([], () => 'domestic' as const)).toEqual([])
  })

  it('formatFetchedAt 同日显时刻、无时间显空', () => {
    const now = new Date('2026-12-12T22:30:00').getTime()
    expect(formatFetchedAt(new Date('2026-12-12T21:05:00').getTime(), now)).toBe('21:05')
    expect(formatFetchedAt(new Date('2026-12-11T21:05:00').getTime(), now)).toBe('12-11 21:05')
    expect(formatFetchedAt(null, now)).toBe('')
  })
})
