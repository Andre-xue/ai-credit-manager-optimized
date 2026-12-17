import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import {
  SELECTOR_PLATFORMS, isSelectorPlatformVisible, setSelectorPlatformVisible,
  selectorPlatformIdsOfOptionKey, isOptionHiddenBySelector,
} from './modelSelectorVisibility'

// v0.1.672 设置页平台显示开关：默认全开、关掉只挡选择器、AutoClaw 双站任一开即显示
beforeAll(() => {
  if (!(globalThis as unknown as Record<string, unknown>).localStorage) {
    const m = new Map<string, string>()
    ;(globalThis as unknown as Record<string, unknown>).localStorage = {
      getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
      setItem: (k: string, v: string) => { m.set(k, v) },
      removeItem: (k: string) => { m.delete(k) },
      clear: () => m.clear(),
    }
  }
  if (!(globalThis as unknown as Record<string, unknown>).window) {
    ;(globalThis as unknown as Record<string, unknown>).window = { dispatchEvent: () => true }
  }
})

describe('modelSelectorVisibility672', () => {
  beforeEach(() => { localStorage.clear() })

  it('清单国内 10 / 国外 2，与预览一致', () => {
    expect(SELECTOR_PLATFORMS.filter(p => p.region === 'cn')).toHaveLength(10)
    expect(SELECTOR_PLATFORMS.filter(p => p.region === 'intl').map(p => p.id))
      .toEqual(['autoclaw-intl', 'qoder-intl'])
  })

  it('默认全开，关掉后只挡该平台选项', () => {
    expect(isSelectorPlatformVisible('marvis')).toBe(true)
    expect(isOptionHiddenBySelector('marvis:auto')).toBe(false)
    setSelectorPlatformVisible('marvis', false)
    expect(isSelectorPlatformVisible('marvis')).toBe(false)
    expect(isOptionHiddenBySelector('marvis:auto')).toBe(true)
    expect(isOptionHiddenBySelector('wbpool:glm')).toBe(false)
    setSelectorPlatformVisible('marvis', true)
    expect(isOptionHiddenBySelector('marvis:auto')).toBe(false)
  })

  it('AutoClaw 国内/国际同池：任一开显示、两站都关才隐藏', () => {
    setSelectorPlatformVisible('autoclaw', false)
    expect(isOptionHiddenBySelector('autoclaw:auto')).toBe(false)
    setSelectorPlatformVisible('autoclaw-intl', false)
    expect(isOptionHiddenBySelector('autoclaw:auto')).toBe(true)
  })

  it('非账号池选项不受开关管', () => {
    expect(selectorPlatformIdsOfOptionKey('own:abc')).toBeNull()
    expect(selectorPlatformIdsOfOptionKey('up:zen:x')).toBeNull()
    expect(isOptionHiddenBySelector('own:abc')).toBe(false)
  })

  it('天翼/MiniMax/豆包/WorkBuddy 前缀映射齐', () => {
    expect(selectorPlatformIdsOfOptionKey('teleagent:chat-pro')).toEqual(['teleagent'])
    expect(selectorPlatformIdsOfOptionKey('minimax:M4')).toEqual(['minimax'])
    expect(selectorPlatformIdsOfOptionKey('doubao:x')).toEqual(['doubao'])
    expect(selectorPlatformIdsOfOptionKey('wbpool:x')).toEqual(['workbuddy'])
  })
})
