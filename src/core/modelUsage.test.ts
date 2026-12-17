import { describe, expect, it } from 'vitest'
import { cleanCatalogDesc, modelUsageText } from './modelUsage'

describe('modelUsageText（v0.1.673 悬停卡用途介绍）', () => {
  it('截图同款：硅基 Qwen 文字模型说清能做什么', () => {
    const s = modelUsageText({ id: 'Qwen/Qwen3.6-27B', name: 'QWEN/Qwen3.6 27B', fn: 'chat' })
    expect(s).toContain('对话')
    expect(s).toContain('写作')
  })
  it('目录文案优先原样（清洗 HTML/链接）', () => {
    expect(modelUsageText({
      id: 'x', fn: 'chat',
      catalogDesc: '<p>A vision-language model for document understanding.</p> https://example.com',
    })).toBe('A vision-language model for document understanding.')
  })
  it('看图/生图/嵌入/重排各说本职，嵌入明示不能对话', () => {
    expect(modelUsageText({ id: 'qwen-vl', fn: 'vision' })).toContain('看图')
    expect(modelUsageText({ id: 'cogview-4', fn: 'image' })).toContain('生成图片')
    expect(modelUsageText({ id: 'bge-m3', fn: 'embedding' })).toContain('不能直接对话')
    expect(modelUsageText({ id: 'bge-reranker', fn: 'rerank' })).toContain('重新排序')
  })
  it('名字明示特征才叠加：代码/推理/快速/翻译/OCR/自动路由', () => {
    expect(modelUsageText({ id: 'qwen-coder', fn: 'chat' })).toContain('写代码')
    expect(modelUsageText({ id: 'deepseek-reasoning', fn: 'chat' })).toContain('推理')
    expect(modelUsageText({ id: 'glm-flash', fn: 'chat' })).toContain('快速')
    expect(modelUsageText({ id: 'hy-mt2', fn: 'chat' })).toContain('翻译')
    expect(modelUsageText({ id: 'paddleocr-vl', fn: 'vision' })).toContain('识别')
    expect(modelUsageText({ id: 'auto', fn: 'chat' })).toContain('自动')
    // 普通模型不编强项
    expect(modelUsageText({ id: 'some-model-7b', fn: 'chat' })).not.toContain('代码')
  })
  it('未分类如实说明目录未提供用途，不硬猜', () => {
    expect(modelUsageText({ id: 'mystery', fn: 'other' })).toContain('未提供用途说明')
  })
  it('cleanCatalogDesc：过短/空返回 undefined，长文截断', () => {
    expect(cleanCatalogDesc('')).toBeUndefined()
    expect(cleanCatalogDesc('short')).toBeUndefined()
    expect(cleanCatalogDesc('x'.repeat(300))!.length).toBeLessThanOrEqual(221)
  })
})
