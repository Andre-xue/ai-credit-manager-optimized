// v0.1.660：WorkBuddy 目录接口全量 38 条（含生图/视频/旧模型），
// 官方可用清单是 payload agents 里 cli 白名单（14 个）。过滤守卫。
import { describe, it, expect } from 'vitest'
import { filterWbCatalog } from './wbPool'

const chat = (id: string, extra: Record<string, unknown> = {}) => ({
  id, name: id, credits: 'x0.10', maxInputTokens: 1000, maxOutputTokens: 100, ...extra,
})

describe('660 WorkBuddy 官方可用清单过滤', () => {
  it('只留 cli 白名单并按白名单顺序', () => {
    const models = [chat('old-1'), chat('hy4std'), chat('glm-5.3'), chat('auto')]
    const agents = [{ name: 'other', models: ['old-1'] }, { name: 'cli', models: ['auto', 'hy4std', 'glm-5.3'] }]
    expect(filterWbCatalog(models, agents).map(m => m.id)).toEqual(['auto', 'hy4std', 'glm-5.3'])
  })

  it('生图/视频（无 token 上限）与 disabled 删除', () => {
    const models = [
      chat('hy4std'),
      { id: 'kling-video-v3', name: 'Kling-Video-V3' },
      { id: 'hunyuan-image', name: 'Hunyuan Image Alpha' },
      chat('gone', { disabled: true }),
    ]
    const agents = [{ name: 'cli', models: ['hy4std', 'kling-video-v3', 'hunyuan-image', 'gone'] }]
    expect(filterWbCatalog(models, agents).map(m => m.id)).toEqual(['hy4std'])
  })

  it('无白名单时回落可用条目、去重；无 token 字段不全删', () => {
    const models = [{ id: 'a', name: 'A' }, { id: 'a', name: 'A2' }, { id: 'b', name: 'B' }]
    expect(filterWbCatalog(models, undefined).map(m => m.id)).toEqual(['a', 'b'])
    expect(filterWbCatalog(models, [{ name: 'cli', models: ['zzz'] }]).map(m => m.id)).toEqual(['a', 'b'])
  })
})
