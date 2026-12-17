import { beforeEach, describe, expect, it } from 'vitest'
import { parseMarvisModels, MARVIS_MODELS } from './marvis'
import { parseAutoclawCatalog } from './autoclaw'
import { parseDoubaoMenuModels, doubaoMenuFromHtml } from './doubaoPool'
import { loadPoolDefaultModel, savePoolDefaultModel } from './poolCore'
import {
  currentPoolModels, refreshPoolModels, poolCatalogFallback, POOL_MODELS_TTL_MS,
} from './poolModelCatalog'

class MemStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.get(k) ?? null }
  setItem(k: string, v: string) { this.m.set(k, v) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}
;(globalThis as unknown as { localStorage: unknown }).localStorage = new MemStorage()
beforeEach(() => { localStorage.clear() })

describe('654 模型目录解析', () => {
  it('Marvis /v1/models：已知槽位保留写死名，新 id 原样收，去重', () => {
    const ms = parseMarvisModels({ data: [{ id: 'main-auto' }, { id: 'new-slot', name: '新槽位' }, { id: 'main-auto' }, { id: '' }, null] })
    expect(ms.map(m => m.id)).toEqual(['main-auto', 'new-slot'])
    expect(ms[0].name).toBe(MARVIS_MODELS[0].name)
    expect(parseMarvisModels(null)).toEqual([])
    expect(parseMarvisModels({ data: 'nope' })).toEqual([])
  })

  it('AutoClaw model-config：routeModelId 为准，data.models 形状也认', () => {
    expect(parseAutoclawCatalog({ data: [{ routeModelId: 'zai_auto', name: 'Auto' }, { id: 'x', free: true }] }))
      .toEqual([{ id: 'zai_auto', name: 'Auto', free: false }, { id: 'x', name: 'x', free: true }])
    expect(parseAutoclawCatalog({ data: { models: [{ routeModelId: 'a', displayName: 'A' }] } }))
      .toEqual([{ id: 'a', name: 'A', free: false }])
    expect(parseAutoclawCatalog(null)).toEqual([])
  })

  it('豆包 modeSelectData：跳过 need_upgrade，倍率标签带出', () => {
    const doc = {
      modeSelectConfig: {
        menu_item_list: [
          { model_item_key: '0', name: '豆包 快速', tag_list: [{ text: '免费' }] },
          { model_item_key: 'person-x', name: 'X', subscribe_config: { need_upgrade: true } },
        ],
        mode_list: { item_list: [{ model_item_key: '5', name: '豆包 2.1 Pro', tag_list: [{ text: '0.65x' }] }] },
      },
    }
    expect(parseDoubaoMenuModels(doc)).toEqual([
      { id: '0', name: '豆包 快速', rate: '免费' },
      { id: '5', name: '豆包 2.1 Pro', rate: '0.65x' },
    ])
    expect(parseDoubaoMenuModels({ data: { modeSelectData: doc } })).toHaveLength(2)
    expect(parseDoubaoMenuModels(null)).toEqual([])
  })

  it('豆包 HTML 内嵌 JSON 平衡抠取（字符串里带括号不误判）', () => {
    const html = `<script>window.x={"modeSelectData":{"modeSelectConfig":{"menu_item_list":[{"model_item_key":"9","name":"自动 } ] \\"x\\""}]}},"other":1}</script>`
    const ms = parseDoubaoMenuModels(doubaoMenuFromHtml(html))
    expect(ms).toEqual([{ id: '9', name: '自动 } ] "x"', rate: '' }])
    expect(doubaoMenuFromHtml('<html>没有菜单</html>')).toBeUndefined()
  })
})

describe('654 目录缓存与回落', () => {
  it('无缓存回落写死清单；一天内缓存优先；过期回落写死等重拉', () => {
    const now = 1_700_000_000_000
    expect(currentPoolModels('marvis', now).source).toBe('fallback')
    expect(currentPoolModels('marvis', now).models.map(m => m.id)).toEqual(MARVIS_MODELS.map(m => m.id))
    localStorage.setItem('acm.poolModels.v1.marvis', JSON.stringify({ at: now - 1000, models: [{ id: 'live-1', name: 'Live' }] }))
    const hit = currentPoolModels('marvis', now)
    expect(hit.source).toBe('live')
    expect(hit.models[0].id).toBe('live-1')
    const stale = currentPoolModels('marvis', now + POOL_MODELS_TTL_MS)
    expect(stale.source).toBe('fallback')
  })

  it('池空不拉网络、直接回落写死并报因', async () => {
    const r = await refreshPoolModels('autoclaw')
    expect(r.source).toBe('fallback')
    expect(r.error).toContain('空')
    expect(r.models).toEqual(poolCatalogFallback('autoclaw'))
  })

  it('缓存一天内 refresh 不拉网络', async () => {
    const now = Date.now()
    localStorage.setItem('acm.poolModels.v1.doubao', JSON.stringify({ at: now, models: [{ id: '0', name: '豆包 快速' }] }))
    const r = await refreshPoolModels('doubao', { now: now + 60_000 })
    expect(r.source).toBe('live')
    expect(r.fetchedAt).toBe(now)
  })
})

describe('654 池默认模型 per 平台', () => {
  it('各平台互不影响，清空恢复自动', () => {
    savePoolDefaultModel('marvis', 'gpt-5.4')
    savePoolDefaultModel('doubao', '5')
    expect(loadPoolDefaultModel('marvis')).toBe('gpt-5.4')
    expect(loadPoolDefaultModel('doubao')).toBe('5')
    expect(loadPoolDefaultModel('autoclaw')).toBe('')
    savePoolDefaultModel('marvis', '')
    expect(loadPoolDefaultModel('marvis')).toBe('')
    expect(loadPoolDefaultModel('doubao')).toBe('5')
  })
})

import { parseLingxiPlans, parseXiaohuanxiongCatalog, parseQoderDocsModels, parseOpenAiCatalog, parseMinimaxDocsModels } from './platformModelFetch'

describe('654 增量：签到平台目录解析', () => {
  it('灵犀 plans：只收 models，plan_* 模式不收，倍率带出', () => {
    const ms = parseLingxiPlans({ data: {
      models: [{ key: 'hy4-flash', name: 'hy4-flash', multiplier: '0.04x' }, { key: 'plan_pro', name: 'Pro 模式' }],
      plans: [{ key: 'plan_pro', name: 'Pro 模式' }, { key: 'plan_max', name: 'Max 模式' }],
    } })
    expect(ms).toEqual([{ id: 'hy4-flash', name: 'hy4-flash', note: '0.04x' }])
  })

  it('小浣熊 catalog：只取 chat 类、visible=false 与 raccoon-work 过滤、限免标注', () => {
    const ms = parseXiaohuanxiongCatalog({ data: { categories: [
      { type: 'image', models: [{ name: 'img-1' }] },
      { type: 'chat', models: [
        { name: 'sn-a', display_description: 'A 模型', billing_status: 'limited_free', billing_effective_multiplier: 0 },
        { name: 'sn-b', billing_multiplier: 0.75, billing_effective_multiplier: 0.75 },
        { name: 'raccoon-work' },
        { name: 'sn-hidden', visible: false },
      ] },
    ] } })
    expect(ms).toEqual([
      { id: 'sn-a', name: 'A 模型', note: '限时免费', desc: 'A 模型' },
      { id: 'sn-b', name: 'sn-b', note: '0.75×' },
    ])
  })

  it('Qoder 文档表：模型名+倍率，表头与档位说明不误收', () => {
    const html = `<table>
      <tr><th>模型名称</th><th>模型简介</th><th>Credits 消耗参考倍率</th></tr>
      <tr><td>Qwen4-Max</td><td>最新基座</td><td>0.4×</td></tr>
      <tr><td>Kimi-K3.1-Pro</td><td>最强</td><td>1.0×</td></tr>
      <tr><td>经济（Efficient）</td><td>高性价比</td><td>0.0×（付费用户限时免费）</td></tr>
    </table>`
    const ms = parseQoderDocsModels(html)
    expect(ms).toContainEqual({ id: 'Qwen4-Max', name: 'Qwen4-Max', note: '0.4×' })
    expect(ms).toContainEqual({ id: 'Kimi-K3.1-Pro', name: 'Kimi-K3.1-Pro', note: '1.0×' })
    expect(ms.some(m => m.name.includes('模型名称'))).toBe(false)
  })

  it('OpenAI 形目录：内部路由/嵌入/画图过滤，倍率字段带出', () => {
    const ms = parseOpenAiCatalog({ data: [
      { id: 'glm-53', display_name: 'GLM-5.3', multiplier: 0.8 },
      { id: 'qwen3-embedding-4b' }, { id: 'dumate-image0.1' }, { id: 'model-routing' },
    ] })
    expect(ms).toEqual([{ id: 'glm-53', name: 'GLM-5.3', note: '0.8×' }])
  })

  it('MiniMax 文档表：只收语言模型节，视频/历史节不收', () => {
    const md = [
      '## 可用模型', '### 语言模型', '#### 官方模型',
      '| 模型名称 | 描述 |', '| :- | :- |',
      '| [MiniMax-M4](https://x) | 旗舰 |',
      '| [MiniMax-M3.1-Flash](https://x) | 快 |',
      '#### 三方模型', '| [DeepSeek-Flash](https://x) | 三方 |',
      '### 视频模型', '| [MiniMax-H3](https://x) | 视频 |',
      '## 历史模型', '| MiniMax-M2.7 | 语言模型 | 已下线 |',
    ].join('\n')
    expect(parseMinimaxDocsModels(md).map(m => m.id)).toEqual(['MiniMax-M4', 'MiniMax-M3.1-Flash', 'DeepSeek-Flash'])
  })

  it('全部 11 平台都有写死回落清单与更新时间', async () => {
    const { POOL_CATALOG_PLATFORMS, poolCatalogFallback, POOL_FALLBACK_AT } = await import('./poolModelCatalog')
    expect(POOL_CATALOG_PLATFORMS).toHaveLength(11)
    for (const p of POOL_CATALOG_PLATFORMS) {
      expect(poolCatalogFallback(p).length).toBeGreaterThan(0)
      expect(POOL_FALLBACK_AT[p]).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
    const ta = poolCatalogFallback('teleagent')
    expect(ta.find(m => m.name === '智能')?.note).toContain('0.6')
    expect(ta.find(m => m.name === 'Xing4.1-Preview')?.note).toBe('限时免费')
  })
})
