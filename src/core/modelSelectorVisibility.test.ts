// v0.1.713 DUP-01/06/07 测试归并：原版本号测试文件（modelSelectorVisibility672.test.ts、poolAcctPop670.test.ts）
// 按功能合并到本文件，断言原样保留（行为用例测行为、界面/源码守卫归并保留）。
import {
  SELECTOR_PLATFORMS,
  isSelectorPlatformVisible,
  setSelectorPlatformVisible,
  selectorPlatformIdsOfOptionKey,
  isOptionHiddenBySelector,
} from './modelSelectorVisibility'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
} from 'vitest'

// ===== 合并自 modelSelectorVisibility672.test.ts（断言不变）=====
{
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
}

// ===== 合并自 poolAcctPop670.test.ts（断言不变）=====
{
// 701 取代 670 小窗：选择模型三层（分类卡→平台卡网格一屏→账号池多账号
// 单独账号层，自动分配卡保留，Ethan 选单独一层不要模型上方紧凑小卡；
// A 只显示名称不带数量）。单账号跳过账号层直达模型。



const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
const aiView = read('src/components/AIView.tsx')
const styles = read('src/styles.css')

describe('701 选择模型三层卡片', () => {
  it('主页只显示七分类卡，点分类进平台层', () => {
    expect(aiView).toContain("useState<'cat' | 'plat' | 'acct' | 'model'>('cat')")
    expect(aiView).toContain("setCategory(c); setPickerLayer('plat')")
    expect(aiView).toContain('ai-picker-grid')
    expect(styles).toContain('.ai-picker-grid')
  })

  it('平台卡网格一屏、只显示名称不带数量', () => {
    expect(aiView).toContain('const pickPlatformCard')
    expect(aiView).toContain('onClick={() => pickPlatformCard(g)}')
    expect(aiView).not.toContain('poolUsableBadge')
    expect(aiView).not.toContain('platformCapsules')
  })

  it('账号池多账号单独账号层：自动分配卡+账号卡选模型/账号设置', () => {
    expect(aiView).toContain("listPoolPickerAccounts(pp).length > 1")
    expect(aiView).toContain("setPickerLayer('acct')")
    expect(aiView).toContain("t('自动分配')")
    expect(aiView).toContain('<AccountCard')
    expect(aiView).toContain('choosePoolAccount(a.id); setPickerLayer')
    expect(aiView).not.toContain('poolAccountPopup')
  })

  it('底部固定条保留，面包屑逐层返回', () => {
    expect(aiView).toContain('poolAccountFoot')
    expect(aiView).toContain("t('切回自动')")
    expect(aiView).toContain("t('全部分类')")
    expect(aiView).toContain("t('全部账号')")
  })
})
}
