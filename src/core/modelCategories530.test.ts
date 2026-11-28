import { describe, it, expect } from 'vitest'
import {
  ACCOUNT_TYPE_CATEGORIES, NOTE_CATEGORIES, MODEL_CATEGORIES,
  VOICE_CONFIG_CATEGORY, VOICE_CONFIG_DISPLAY,
  categoryFromNote, categoryForModel, splitNote, buildNote,
  isVoiceConfigAccount, isChatCategory, defaultCategoryForProvider,
} from './modelCategories'
import { noteCategory } from './io'
import { keyCategories } from './keyFilters'
import type { Account } from './types'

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
