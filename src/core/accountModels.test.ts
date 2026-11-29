// 手动添加模型（v0.1.541）：存储 CRUD + 有效目录合并口径
import { describe, it, expect, beforeEach } from 'vitest'
import {
  loadAccountModels, saveAccountModels, accountModelsOf,
  loadManualModels, manualModelsOf, addManualModel, removeManualModel,
} from './accountModels'

class MemStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}
;(globalThis as any).localStorage = new MemStorage()

beforeEach(() => { localStorage.clear() })

describe('手动添加模型存储', () => {
  it('添加/读取/删除闭环，显示名可选', () => {
    expect(addManualModel('acc1', { id: 'moonshot-v1-8k-vision-preview' })).toBe(true)
    expect(addManualModel('acc1', { id: 'custom-x', name: '自定义 X' })).toBe(true)
    expect(manualModelsOf('acc1')).toEqual([
      { id: 'moonshot-v1-8k-vision-preview' },
      { id: 'custom-x', name: '自定义 X' },
    ])
    removeManualModel('acc1', 'custom-x')
    expect(manualModelsOf('acc1')).toEqual([{ id: 'moonshot-v1-8k-vision-preview' }])
    removeManualModel('acc1', 'moonshot-v1-8k-vision-preview')
    expect(loadManualModels()).toEqual({})
  })

  it('同账户同 id 重复添加被拒；空 id 被拒；跨账户互不影响', () => {
    expect(addManualModel('acc1', { id: 'm1' })).toBe(true)
    expect(addManualModel('acc1', { id: 'm1' })).toBe(false)
    expect(addManualModel('acc1', { id: '  ' })).toBe(false)
    expect(addManualModel('acc2', { id: 'm1' })).toBe(true)
    expect(manualModelsOf('acc2')).toEqual([{ id: 'm1' }])
  })

  it('存量坏数据不炸：非数组/坏条目被过滤', () => {
    localStorage.setItem('acm.manualModels.v1', JSON.stringify({ a: 'nope', b: [{ id: 1 }, { id: 'ok' }, null, { id: 'ok' }] }))
    expect(loadManualModels()).toEqual({ b: [{ id: 'ok' }] })
  })
})

describe('有效目录合并（accountModelsOf）', () => {
  it('拉取 ∪ 手动，手动追加在后', () => {
    saveAccountModels('acc1', ['moonshot-v1-8k', 'moonshot-v1-32k'])
    addManualModel('acc1', { id: 'moonshot-v1-8k-vision-preview' })
    expect(accountModelsOf('acc1')).toEqual(['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-8k-vision-preview'])
  })

  it('同 id 以拉取为准：手动条目让位但保留，拉取目录变化后自动回来', () => {
    addManualModel('acc1', { id: 'vision-x' })
    saveAccountModels('acc1', ['vision-x', 'chat-y'])
    // 拉取里已有 vision-x → 有效目录只出现一次（拉取位置）
    expect(accountModelsOf('acc1')).toEqual(['vision-x', 'chat-y'])
    // 手动条目仍在存储里
    expect(manualModelsOf('acc1')).toEqual([{ id: 'vision-x' }])
    // 重新拉取后目录里没了 vision-x → 手动条目自动回到有效目录
    saveAccountModels('acc1', ['chat-y'])
    expect(accountModelsOf('acc1')).toEqual(['chat-y', 'vision-x'])
  })

  it('重新拉取不丢手动条目', () => {
    addManualModel('acc1', { id: 'manual-1' })
    saveAccountModels('acc1', ['a'])
    saveAccountModels('acc1', ['b', 'c'])
    expect(manualModelsOf('acc1')).toEqual([{ id: 'manual-1' }])
    expect(accountModelsOf('acc1')).toEqual(['b', 'c', 'manual-1'])
    expect(loadAccountModels()['acc1']?.models).toEqual(['b', 'c'])
  })
})
