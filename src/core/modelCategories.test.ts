// v0.1.713 DUP-01/06/07 测试归并：原版本号测试文件（modelCategories527.test.ts、modelCategories530.test.ts、modelBuckets646.test.ts）
// 按功能合并到本文件，断言原样保留（行为用例测行为、界面/源码守卫归并保留）。
import { noteCategory } from './io'
import { keyCategories } from './keyFilters'
import {
  categoryFromNote,
  categoryForModel,
  splitNote,
  buildNote,
  mapLegacyCategoryName,
  isExternalProvider,
  defaultCategoryForProvider,
  isChatCategory,
  NOTE_CATEGORIES,
  ACCOUNT_TYPE_CATEGORIES,
  MODEL_CATEGORIES,
  VOICE_CONFIG_CATEGORY,
  VOICE_CONFIG_DISPLAY,
  isVoiceConfigAccount,
  MODEL_BUCKETS,
  bucketOfOption,
  bucketOfSavedCategory,
  bucketTagOf,
} from './modelCategories'
import { type Account } from './types'
import { describe, it, expect } from 'vitest'

// ===== 合并自 modelCategories527.test.ts（断言不变）=====
{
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
  it('新清单不含本地型（本地不单设类型）；语音（配置）型自 v0.1.530 起进规范清单（见 modelCategories530.test）', () => {
    expect(NOTE_CATEGORIES).not.toContain('本地型' as never)
    expect(NOTE_CATEGORIES).toContain('语音（配置）型')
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
}

// ===== 合并自 modelCategories530.test.ts（断言不变）=====
{
// v0.1.530：类型清单单一数据源锁定。背景：527 时编辑弹窗下拉独缺「语音（配置）型」
// （清单多处各存一份）。本文件锁死：规范清单恰九类含语音（配置）型；添加/编辑
// 弹窗与 Key 管理筛选消费的清单都与规范清单一致；助手侧子集由规范清单派生；
// 语音类型的存储前缀往返一致，防止再悄悄漏类。
describe('v0.1.530 规范清单（单一数据源）', () => {
  it('规范清单恰为九类、含语音（配置）型、不含本地型', () => {
    expect(ACCOUNT_TYPE_CATEGORIES).toEqual([
      '通用型', '文本（文字）型', '文本（视图）型', '生图型', '视频型',
      '语音（配置）型', '外接型', '嵌入型', '重排序型',
    ])
    expect(ACCOUNT_TYPE_CATEGORIES).toHaveLength(9)
    expect(ACCOUNT_TYPE_CATEGORIES).toContain(VOICE_CONFIG_DISPLAY)
    expect(ACCOUNT_TYPE_CATEGORIES as readonly string[]).not.toContain('本地型')
  })

  it('添加/编辑弹窗的清单（NOTE_CATEGORIES）与规范清单是同一份', () => {
    expect(NOTE_CATEGORIES).toBe(ACCOUNT_TYPE_CATEGORIES)
    expect(NOTE_CATEGORIES).toEqual([...ACCOUNT_TYPE_CATEGORIES])
  })

  it('助手侧 MODEL_CATEGORIES = 规范九类 − 语音（配置）型 + 本地型 + 免费模型（子集派生口径）', () => {
    const derived = [...ACCOUNT_TYPE_CATEGORIES.filter(c => c !== VOICE_CONFIG_DISPLAY), '本地型', '免费模型']
    expect([...MODEL_CATEGORIES]).toEqual(derived)
    expect(MODEL_CATEGORIES as readonly string[]).not.toContain(VOICE_CONFIG_DISPLAY)
  })

  it('Key 管理类型筛选清单 = 规范九类 ∪ 实际出现类型，语音账户在场时不重复、计数口径一致', () => {
    const voiceAcct: Account = {
      id: 'a-voice', providerId: 'voice-config', label: '阿里云（语音配置APP）', mode: 'api',
      note: '[语音配置(APP)] 阿里云', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    }
    const fromAccounts = keyCategories([voiceAcct])
    // 筛选匹配口径（io.noteCategory）把存量语音备注归一到显示名
    expect(fromAccounts).toEqual([VOICE_CONFIG_DISPLAY])
    expect(noteCategory(voiceAcct.note)).toBe(VOICE_CONFIG_DISPLAY)
    const filterList = Array.from(new Set([...NOTE_CATEGORIES, ...fromAccounts]))
    expect(filterList).toEqual([...ACCOUNT_TYPE_CATEGORIES])
  })
})

describe('v0.1.530 语音（配置）型读写往返', () => {
  it('存量备注 [语音配置(APP)] → categoryFromNote/splitNote 归一到显示名', () => {
    expect(categoryFromNote('[语音配置(APP)] 阿里云')).toBe('语音（配置）型')
    expect(splitNote('[语音配置(APP)] 阿里云 · 百炼')).toEqual({ category: '语音（配置）型', extra: '阿里云 · 百炼' })
  })

  it('buildNote(语音（配置）型) 仍写历史存储前缀，往返不丢', () => {
    const note = buildNote('语音（配置）型', '阿里云 · 百炼')
    expect(note).toBe('[语音配置(APP)] 阿里云 · 百炼')
    expect(splitNote(note)).toEqual({ category: '语音（配置）型', extra: '阿里云 · 百炼' })
    expect(categoryFromNote(note)).toBe('语音（配置）型')
  })

  it('九类逐个 buildNote ↔ splitNote 往返一致', () => {
    for (const c of ACCOUNT_TYPE_CATEGORIES) {
      const note = buildNote(c, '备注x')
      expect(splitNote(note)).toEqual({ category: c, extra: '备注x' })
      expect(categoryFromNote(note)).toBe(c)
    }
  })

  it('助手口径：语音备注（新旧前缀）都归专用标识、不进可见分类', () => {
    expect(categoryForModel('[语音配置(APP)] 阿里云')).toBe(VOICE_CONFIG_CATEGORY)
    expect(categoryForModel('[语音（配置）型] 阿里云')).toBe(VOICE_CONFIG_CATEGORY)
    expect(isVoiceConfigAccount(undefined, '[语音（配置）型] 阿里云')).toBe(true)
    expect(isVoiceConfigAccount('voice-config', '[通用型] x')).toBe(true)
  })

  it('语音（配置）型不算聊天类（文本工具口径不变）；默认类型口径不变', () => {
    expect(isChatCategory('语音（配置）型')).toBe(false)
    expect(defaultCategoryForProvider('glm')).toBe('通用型')
    expect(defaultCategoryForProvider('tokenrouter')).toBe('外接型')
  })
})
}

// ===== 合并自 modelBuckets646.test.ts（断言不变）=====
{
describe('模型七分类 (646)', () => {
  it('清单与归桶', () => {
    expect([...MODEL_BUCKETS]).toEqual(['免费型', '账号池', '通用型', '文字型', '文图型', '图视型', '外接型'])
    expect(bucketOfOption({ key: 'wbpool:x', category: '免费模型' })).toBe('账号池')
    expect(bucketOfOption({ key: 'marvis:x', category: '免费模型' })).toBe('账号池')
    expect(bucketOfOption({ key: 'up:zen:x', category: '免费模型', free: true })).toBe('免费型')
    expect(bucketOfOption({ key: 'own:a', category: '文本（视图）型' })).toBe('文图型')
    expect(bucketOfOption({ key: 'own:a', category: '生图型' })).toBe('图视型')
    expect(bucketOfOption({ key: 'own:a', category: '视频型' })).toBe('图视型')
    expect(bucketOfOption({ key: 'own:a', category: '文本（文字）型' })).toBe('文字型')
    expect(bucketOfOption({ key: 'own:a', category: '外接型' })).toBe('外接型')
    expect(bucketOfOption({ key: 'local:x', category: '本地型' })).toBe('通用型')
  })
  it('标注与旧存档迁移', () => {
    expect(bucketTagOf({ key: 'own:a', category: '生图型' })).toBe('生图')
    expect(bucketTagOf({ key: 'own:a', category: '视频型' })).toBe('视频')
    expect(bucketTagOf({ key: 'own:a', category: '文本（视图）型' })).toBe('看图理解')
    expect(bucketTagOf({ key: 'own:a', category: '通用型' })).toBeNull()
    expect(bucketOfSavedCategory('免费模型')).toBe('免费型')
    expect(bucketOfSavedCategory('生图型')).toBe('图视型')
    expect(bucketOfSavedCategory('账号池')).toBe('账号池')
    expect(bucketOfSavedCategory(undefined)).toBe('免费型')
  })
})
}
