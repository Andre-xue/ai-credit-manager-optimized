import { describe, it, expect } from 'vitest'
import { extractCompletionText, classifyChatError, orderPoolCandidates, poolModelOptionLabels, type PoolAccountMeta, type WbModel } from './wbPool'

describe('wbPool.extractCompletionText', () => {
  it('解析 SSE 分片并拼接', () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"你好"}}]}',
      'data: {"choices":[{"delta":{"content":"，世界"}}]}',
      'data: [DONE]',
    ].join('\n')
    expect(extractCompletionText(sse)).toBe('你好，世界')
  })
  it('解析普通 JSON', () => {
    expect(extractCompletionText('{"choices":[{"message":{"content":"答案"}}]}')).toBe('答案')
  })
  it('空响应返回空串', () => {
    expect(extractCompletionText('')).toBe('')
    expect(extractCompletionText('data: [DONE]')).toBe('')
  })
})

describe('wbPool.classifyChatError', () => {
  it('鉴权/限流/额度分类', () => {
    expect(classifyChatError(401, '')).toBe('auth')
    expect(classifyChatError(429, '')).toBe('rate')
    expect(classifyChatError(400, '积分不足，请充值')).toBe('quota')
    expect(classifyChatError(500, 'boom')).toBe('other')
  })
})

describe('wbPool.orderPoolCandidates', () => {
  const metas: PoolAccountMeta[] = [
    { id: 'a', label: 'A', uid: 'a' },
    { id: 'b', label: 'B', uid: 'b' },
    { id: 'c', label: 'C', uid: 'c' },
  ]
  it('停用剔除、置顶优先、最久未用优先、冷却垫底', () => {
    const now = 1_000_000
    const { ready, cooling } = orderPoolCandidates(metas, {
      a: { lastUsedAt: 500 },
      b: { pinned: true, lastUsedAt: 900 },
      c: { cooldownUntil: now + 60000 },
    }, now)
    expect(ready.map(m => m.id)).toEqual(['b', 'a'])
    expect(cooling.map(m => m.id)).toEqual(['c'])
  })
  it('全部停用时无候选', () => {
    const { ready, cooling } = orderPoolCandidates(metas, { a: { disabled: true }, b: { disabled: true }, c: { disabled: true } }, 0)
    expect(ready).toEqual([])
    expect(cooling).toEqual([])
  })
})

describe('wbPool.poolModelOptionLabels（v0.1.544 同名消歧）', () => {
  const M = (id: string, name: string, credits = ''): WbModel => ({ id, name, credits })
  it('不重名保持原名、不加后缀（即使有倍率）', () => {
    const labels = poolModelOptionLabels([M('glm-5.3', 'GLM-5.3', 'x0.69'), M('hy4', 'Hy4', 'x0.00')])
    expect(labels.get('glm-5.3')).toBe('GLM-5.3')
    expect(labels.get('hy4')).toBe('Hy4')
  })
  it('同名不同倍率：附倍率消歧', () => {
    const labels = poolModelOptionLabels([
      M('hy4-flash-free', 'Hy4 flash', 'x0.00'),
      M('hy4-flash-paid', 'Hy4 flash', 'x0.03'),
      M('auto', 'Auto'),
    ])
    expect(labels.get('hy4-flash-free')).toBe('Hy4 flash（x0.00）')
    expect(labels.get('hy4-flash-paid')).toBe('Hy4 flash（x0.03）')
    expect(labels.get('auto')).toBe('Auto')
  })
  it('同名同倍率：再附 id 短后缀', () => {
    const labels = poolModelOptionLabels([
      M('model-aaaa111111', 'Hy4', 'x0.10'),
      M('model-bbbb222222', 'Hy4', 'x0.10'),
    ])
    expect(labels.get('model-aaaa111111')).toBe('Hy4（x0.10 · 111111）')
    expect(labels.get('model-bbbb222222')).toBe('Hy4（x0.10 · 222222）')
  })
  it('同名且都无倍率：只附 id 短后缀', () => {
    const labels = poolModelOptionLabels([
      M('id-xxx-abcdef', 'Default'),
      M('id-yyy-ghijkl', 'Default'),
    ])
    expect(labels.get('id-xxx-abcdef')).toBe('Default（abcdef）')
    expect(labels.get('id-yyy-ghijkl')).toBe('Default（ghijkl）')
  })
  it('同名里一个有倍率一个没有：有倍率的只附倍率、无倍率的附 id 后缀', () => {
    const labels = poolModelOptionLabels([
      M('m-paid-000001', 'Hy3', 'x0.05'),
      M('m-free-000002', 'Hy3', ''),
    ])
    expect(labels.get('m-paid-000001')).toBe('Hy3（x0.05）')
    expect(labels.get('m-free-000002')).toBe('Hy3（000002）')
  })
})
