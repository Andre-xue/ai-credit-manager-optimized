import { describe, it, expect } from 'vitest'
import { groupOptionsByPlatform, platformKeyOf, platformNameOf, modelNameOf, isFreeModelName, freeModelsFirst, filterModelsByQuery, composeEngineRows, type CascadeOptionLike } from './modelCascade'

type Opt = CascadeOptionLike & { key: string }
const own = (id: string, providerId: string, label: string): Opt => ({
  key: `own:${id}`, label, account: { id, providerId, label },
})
const bare = (id: string, name: string): Opt => ({ key: id, label: name, account: null })
const up = (source: 'zen' | 'kilo', id: string, name: string): Opt => ({
  key: `up:${source}:${id}`, label: `${name} · ${source === 'zen' ? 'Zen' : 'Kilo'}`, account: null, upstream: source,
})
const apisFree = (): Opt => ({ key: 'apisfree:llama-3.3-70b', label: 'llama-3.3-70b · APIsFreeLLM', account: null, apisFree: true })
const local = (id: string): Opt => ({ key: `local:${id}`, label: id, account: null, localModel: id })

describe('三段选择器级联分组（v0.1.496）', () => {
  it('自有账户各自成平台，平台名取服务商简称', () => {
    const groups = groupOptionsByPlatform([own('a1', 'deepseek', 'DeepSeek 主力'), own('a2', 'moma', 'MoMA')])
    expect(groups.map(g => g.platformName)).toEqual(['DeepSeek', 'MoMA'])
    expect(groups[0].platformKey).toBe('own:a1')
    expect(groups[0].options).toHaveLength(1)
  })

  it('同服务商多账户同名时回退账户备注名消歧', () => {
    const groups = groupOptionsByPlatform([own('a1', 'deepseek', 'DeepSeek 主号'), own('a2', 'deepseek', 'DeepSeek 备用')])
    expect(groups.map(g => g.platformName)).toEqual(['DeepSeek 主号', 'DeepSeek 备用'])
  })

  it('无来源标记的免费模型归「免费通道」平台且同组（v0.1.563：原 WorkBuddy 云端组已摘除）', () => {
    const groups = groupOptionsByPlatform([bare('m1', 'Auto'), bare('m2', 'Hy4')])
    expect(groups).toHaveLength(1)
    expect(groups[0].platformKey).toBe('free')
    expect(groups[0].platformName).toBe('免费通道')
    expect(groups[0].options.map(o => o.key)).toEqual(['m1', 'm2'])
  })

  it('免费分类：Zen / Kilo / APIsFreeLLM 各自成平台，顺序按首次出现', () => {
    const groups = groupOptionsByPlatform([bare('m1', 'Auto'), up('zen', 'z1', 'MiMo'), apisFree(), up('zen', 'z2', 'GLM'), up('kilo', 'k1', 'Kimi')])
    expect(groups.map(g => g.platformName)).toEqual(['免费通道', 'Zen', 'APIsFreeLLM', 'Kilo'])
    expect(groups[1].options.map(o => o.key)).toEqual(['up:zen:z1', 'up:zen:z2'])
  })

  it('账号池三家各自成平台，不落「免费通道」兜底组（v0.1.667 分类串修复）', () => {
    const pool = (key: string, label: string): Opt => ({ key, label, account: null })
    const groups = groupOptionsByPlatform([
      pool('marvis:hunyuan-vision', 'Marvis · 混元视觉（32K）'),
      pool('marvis:auto', 'Marvis · 自动（1M）'),
      pool('autoclaw:glm', 'AutoClaw · GLM'),
      pool('doubao:seed', '豆包 · Seed'),
      pool('teleagent:chat-pro', '天翼 AI · 智能'),
      pool('minimax:MiniMax-M4', 'MiniMax · MiniMax M4'),
    ])
    expect(groups.map(g => g.platformName)).toEqual(['Marvis 账号池', 'AutoClaw 账号池', '豆包账号池', '天翼账号池', 'MiniMax 账号池'])
    expect(groups.map(g => g.platformKey)).toEqual(['pool:marvis', 'pool:autoclaw', 'pool:doubao', 'pool:teleagent', 'pool:minimax'])
    expect(groups[0].options).toHaveLength(2)
    // 模型名去掉「平台 · 」前缀，平台胶囊已标明平台
    expect(modelNameOf(pool('marvis:hunyuan-vision', 'Marvis · 混元视觉（32K）'))).toBe('混元视觉（32K）')
    expect(modelNameOf(pool('doubao:seed', '豆包 · Seed'))).toBe('Seed')
    expect(modelNameOf(pool('teleagent:chat-pro', '天翼 AI · 智能'))).toBe('智能')
  })

  it('本地模型归 Ollama 平台', () => {
    const groups = groupOptionsByPlatform([local('qwen3:8b'), local('llama3:8b')])
    expect(groups).toHaveLength(1)
    expect(groups[0].platformName).toBe('Ollama')
    expect(platformKeyOf(local('x'))).toBe('ollama')
  })

  it('模型展示名去掉来源后缀，只留模型名', () => {
    expect(modelNameOf(up('zen', 'z1', 'MiMo V2.6'))).toBe('MiMo V2.6')
    expect(modelNameOf(apisFree())).toBe('llama-3.3-70b')
    expect(modelNameOf(bare('m1', 'Auto'))).toBe('Auto')
    expect(modelNameOf(local('qwen3:8b'))).toBe('qwen3:8b')
  })

  it('平台键与平台名对各类选项稳定', () => {
    expect(platformKeyOf(own('a9', 'inferbase', 'Inferbase'))).toBe('own:a9')
    expect(platformNameOf(own('a9', 'inferbase', 'Inferbase'))).toBe('Inferbase')
    expect(platformNameOf(own('a10', 'oneai', 'One AI'))).toBe('One AI')
    expect(platformNameOf(apisFree())).toBe('APIsFreeLLM')
    expect(platformKeyOf(bare('m1', 'Auto'))).toBe('free')
  })

  it('空列表返回空分组', () => {
    expect(groupOptionsByPlatform([])).toEqual([])
  })
})

describe('模型菜单搜索与免费置顶（v0.1.513）', () => {
  it('isFreeModelName：-free / :free 结尾才算，不分大小写', () => {
    expect(isFreeModelName('deepseek/deepseek-v4.1-flash-1017-free')).toBe(true)
    expect(isFreeModelName('nvidia/nemotron-3-nano:free')).toBe(true)
    expect(isFreeModelName('GPT-4o-FREE')).toBe(true)
    expect(isFreeModelName('deepseek-v4.1-flash-1017')).toBe(false)
    expect(isFreeModelName('free-model-x')).toBe(false)
    expect(isFreeModelName('freemodel')).toBe(false)
  })

  it('freeModelsFirst：免费排前且组内顺序稳定（不打乱探测排名）', () => {
    const items = [{ n: 'a-slow' }, { n: 'b-free' }, { n: 'c-fast' }, { n: 'd:free' }]
    const out = freeModelsFirst(items, x => isFreeModelName(x.n))
    expect(out.map(x => x.n)).toEqual(['b-free', 'd:free', 'a-slow', 'c-fast'])
    expect(freeModelsFirst([] as { n: string }[], x => isFreeModelName(x.n))).toEqual([])
  })

  it('filterModelsByQuery：子串不分大小写，空查询返回全量', () => {
    const items = [{ n: 'DeepSeek-V4' }, { n: 'gpt-4o' }, { n: 'deepseek-chat-free' }]
    expect(filterModelsByQuery(items, 'deepseek', x => x.n).map(x => x.n)).toEqual(['DeepSeek-V4', 'deepseek-chat-free'])
    expect(filterModelsByQuery(items, '  ', x => x.n)).toHaveLength(3)
    expect(filterModelsByQuery(items, 'zzz', x => x.n)).toEqual([])
  })
})

describe('引擎列表合成：池过滤与已选钉顶（v0.1.520）', () => {
  type Eng = { id: string; name: string }
  const eng = (id: string): Eng => ({ id, name: id })
  const base = {
    query: '', isFree: (e: Eng) => isFreeModelName(e.id), searchText: (e: Eng) => `${e.name} ${e.id}`,
  }
  const selfOp = (e: Eng) => /jiutian/i.test(e.id)

  it('无池过滤：沿用 513 口径——免费置顶、已选不可用沉底保留、未选不可用不进列表', () => {
    const bad = new Set(['paid-bad', 'gone-bad'])
    const out = composeEngineRows({
      ...base, engines: [eng('paid-bad'), eng('a-free'), eng('gone-bad'), eng('b-ok')], selectedId: 'paid-bad',
      isBad: e => bad.has(e.id),
    })
    expect(out.rows.map(e => e.id)).toEqual(['a-free', 'b-ok', 'paid-bad'])
    expect(out.pinned).toBeUndefined()
    expect(out.pinnedOutsidePool).toBe(false)
  })

  it('无池过滤：已选被搜索词滤掉 → pinned 钉顶且不算池外', () => {
    const out = composeEngineRows({
      ...base, engines: [eng('gpt-4o'), eng('nemotron-x')], selectedId: 'gpt-4o', query: 'nemotron',
      isBad: () => false,
    })
    expect(out.rows.map(e => e.id)).toEqual(['nemotron-x'])
    expect(out.pinned?.id).toBe('gpt-4o')
    expect(out.pinnedOutsidePool).toBe(false)
  })

  it('池过滤（MoMA freeOnly）：合作模型不进 rows；已选自营照常在 rows 里', () => {
    const out = composeEngineRows({
      ...base, engines: [eng('jiutian-75b-chat'), eng('deepseek-v3'), eng('jiutian-8b-chat'), eng('qwen3-max')],
      selectedId: 'jiutian-8b-chat', isBad: () => false, poolFilter: selfOp,
    })
    expect(out.rows.map(e => e.id)).toEqual(['jiutian-75b-chat', 'jiutian-8b-chat'])
    expect(out.pinned).toBeUndefined()
  })

  it('池过滤：已选合作模型 → pinned 钉顶且 pinnedOutsidePool=true（界面加注「合作模型（可能按量付费）」）', () => {
    const out = composeEngineRows({
      ...base, engines: [eng('jiutian-75b-chat'), eng('deepseek-v3')], selectedId: 'deepseek-v3',
      isBad: () => false, poolFilter: selfOp,
    })
    expect(out.rows.map(e => e.id)).toEqual(['jiutian-75b-chat'])
    expect(out.pinned?.id).toBe('deepseek-v3')
    expect(out.pinnedOutsidePool).toBe(true)
  })

  it('池过滤：已选自营但探测不可用 → 留在 rows 沉底，不走 pinned', () => {
    const out = composeEngineRows({
      ...base, engines: [eng('jiutian-75b-chat'), eng('jiutian-8b-chat'), eng('deepseek-v3')],
      selectedId: 'jiutian-8b-chat', isBad: e => e.id === 'jiutian-8b-chat', poolFilter: selfOp,
    })
    expect(out.rows.map(e => e.id)).toEqual(['jiutian-75b-chat', 'jiutian-8b-chat'])
    expect(out.pinned).toBeUndefined()
  })

  it('池过滤关（freeOnly=false 传 null）：全量显示，与无过滤一致', () => {
    const out = composeEngineRows({
      ...base, engines: [eng('jiutian-75b-chat'), eng('deepseek-v3')], selectedId: 'deepseek-v3',
      isBad: () => false, poolFilter: null,
    })
    expect(out.rows.map(e => e.id)).toEqual(['jiutian-75b-chat', 'deepseek-v3'])
    expect(out.pinned).toBeUndefined()
  })
})
