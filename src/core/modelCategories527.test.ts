import { describe, it, expect } from 'vitest'
import {
  categoryFromNote, categoryForModel, splitNote, buildNote, mapLegacyCategoryName,
  isExternalProvider, defaultCategoryForProvider, isChatCategory, NOTE_CATEGORIES,
} from './modelCategories'
import { noteCategory } from './io'

describe('v0.1.527 类型体系重定版：旧值映射', () => {
  it('mapLegacyCategoryName：对话型→文本（文字）型、视觉型→文本（视图）型、文本型→文本（文字）型', () => {
    expect(mapLegacyCategoryName('对话型')).toBe('文本（文字）型')
    expect(mapLegacyCategoryName('视觉型')).toBe('文本（视图）型')
    expect(mapLegacyCategoryName('文本型')).toBe('文本（文字）型')
    expect(mapLegacyCategoryName('通用型')).toBe('通用型')
    expect(mapLegacyCategoryName('图像生成')).toBe('图像生成') // 未知值原样保留，不吞数据
  })
  it('categoryFromNote 读存量旧备注自动映射', () => {
    expect(categoryFromNote('[对话型] 日常')).toBe('文本（文字）型')
    expect(categoryFromNote('[视觉型] 看图')).toBe('文本（视图）型')
    expect(categoryFromNote('[生图型] 绘图')).toBe('生图型')
    expect(categoryFromNote('[外接型] 中转')).toBe('外接型')
    expect(categoryFromNote('[嵌入型] 向量')).toBe('嵌入型')
    expect(categoryFromNote('[重排序型] 重排')).toBe('重排序型')
    expect(categoryFromNote(undefined)).toBe('通用型')
  })
  it('categoryForModel 同口径映射（AI 助手分类）', () => {
    expect(categoryForModel('[对话型] 日常')).toBe('文本（文字）型')
    expect(categoryForModel('[视觉型] 看图')).toBe('文本（视图）型')
    expect(categoryForModel('[文本型] 补全')).toBe('文本（文字）型')
  })
  it('io.noteCategory（筛选/导入口径）同步映射', () => {
    expect(noteCategory('[对话型] 日常')).toBe('文本（文字）型')
    expect(noteCategory('[视觉型] 看图')).toBe('文本（视图）型')
    expect(noteCategory('对话型: 日常')).toBe('文本（文字）型')
    expect(noteCategory('[图像生成] xx')).toBe('图像生成')
  })
  it('新清单不含本地型/语音配置（本地不单设类型）', () => {
    expect(NOTE_CATEGORIES).not.toContain('本地型' as never)
    expect(NOTE_CATEGORIES).toEqual(['通用型', '文本（文字）型', '文本（视图）型', '生图型', '视频型', '外接型', '嵌入型', '重排序型'])
  })
})

describe('splitNote：剥前缀归类型、剩余文字留备注别丢字', () => {
  it('「[对话型] 30天」→ 类型映射 + 补充说明「30天」完整保留（旧实现会丢）', () => {
    expect(splitNote('[对话型] 30天')).toEqual({ category: '文本（文字）型', extra: '30天' })
  })
  it('生图模型 id 在补充说明里原样保留', () => {
    expect(splitNote('[生图型] Kwai-Kolors/Kolors')).toEqual({ category: '生图型', extra: 'Kwai-Kolors/Kolors' })
  })
  it('带冒号的补充说明不被切碎', () => {
    expect(splitNote('[通用型] 备注: 带冒号的内容')).toEqual({ category: '通用型', extra: '备注: 带冒号的内容' })
  })
  it('无前缀/空备注', () => {
    expect(splitNote('')).toEqual({ category: '通用型', extra: '' })
    expect(splitNote(undefined)).toEqual({ category: '通用型', extra: '' })
    expect(splitNote('[视频型]')).toEqual({ category: '视频型', extra: '' })
  })
  it('buildNote ↔ splitNote 往返一致', () => {
    const note = buildNote('文本（文字）型', '日常用')
    expect(note).toBe('[文本（文字）型] 日常用')
    expect(splitNote(note)).toEqual({ category: '文本（文字）型', extra: '日常用' })
  })
})

describe('外接型判定（Ethan 定性：国外小众中转批）', () => {
  it('中转批平台默认外接型', () => {
    for (const id of ['tokenrouter', 'oneai', 'inferbase', 'anyapi', 'custom-endpoint']) {
      expect(isExternalProvider(id)).toBe(true)
      expect(defaultCategoryForProvider(id)).toBe('外接型')
    }
  })
  it('大厂官方与主流平台不算外接', () => {
    for (const id of ['deepseek', 'kim', 'glm', 'siliconflow', 'moma', 'openai', 'anthropic', 'openrouter']) {
      expect(isExternalProvider(id)).toBe(false)
      expect(defaultCategoryForProvider(id)).toBe('通用型')
    }
    expect(defaultCategoryForProvider(undefined)).toBe('通用型')
  })
})

describe('isChatCategory：文本工具的账户口径', () => {
  it('通用/文本（文字）/文本（视图）/外接可走文本路线', () => {
    for (const c of ['通用型', '文本（文字）型', '文本（视图）型', '外接型']) expect(isChatCategory(c)).toBe(true)
    for (const c of ['生图型', '视频型', '嵌入型', '重排序型', '本地型']) expect(isChatCategory(c)).toBe(false)
  })
})
