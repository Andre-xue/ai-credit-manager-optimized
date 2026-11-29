import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearModelSelection, loadModelSelection, saveModelSelection, MODEL_SELECTION_KEY,
} from './modelSelection'

class MemStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}
;(globalThis as unknown as { localStorage: MemStorage }).localStorage = new MemStorage()

describe('modelSelection（v0.1.543：记住上次选中的模型）', () => {
  beforeEach(() => { localStorage.clear() })

  it('完整选择存取往返一致', () => {
    const sel = {
      category: '通用型', platformKey: 'own:acct-1', modelKey: 'own:acct-1',
      engineId: 'deepseek-v4.1-flash', engineOwnerId: 'acct-1',
      engineName: 'DeepSeek V4.1 Flash', reasoning: 'High', typeName: '通用型',
    }
    saveModelSelection(sel)
    expect(loadModelSelection()).toEqual(sel)
  })

  it('无存档返回 null', () => {
    expect(loadModelSelection()).toBeNull()
  })

  it('坏 JSON / 非对象返回 null 不抛', () => {
    localStorage.setItem(MODEL_SELECTION_KEY, '{broken')
    expect(loadModelSelection()).toBeNull()
    localStorage.setItem(MODEL_SELECTION_KEY, '42')
    expect(loadModelSelection()).toBeNull()
  })

  it('字段缺失/类型不对时回落空串（部分存档可恢复）', () => {
    localStorage.setItem(MODEL_SELECTION_KEY, JSON.stringify({ modelKey: 'own:a', engineId: 7 }))
    const sel = loadModelSelection()
    expect(sel?.modelKey).toBe('own:a')
    expect(sel?.engineId).toBe('')
    expect(sel?.reasoning).toBe('')
  })

  it('clear 后回到 null', () => {
    saveModelSelection({
      category: '', platformKey: '', modelKey: 'x', engineId: '', engineOwnerId: '', engineName: '', reasoning: '', typeName: '',
    })
    clearModelSelection()
    expect(loadModelSelection()).toBeNull()
  })
})
