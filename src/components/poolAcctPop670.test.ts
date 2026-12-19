// 701 取代 670 小窗：选择模型三层（分类卡→平台卡网格一屏→账号池多账号
// 单独账号层，自动分配卡保留，Ethan 选单独一层不要模型上方紧凑小卡；
// A 只显示名称不带数量）。单账号跳过账号层直达模型。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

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
