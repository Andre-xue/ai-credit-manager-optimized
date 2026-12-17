// v0.1.670 回归守卫：模型弹窗账户选择默认隐藏（669 常驻账户行 Ethan
// 圈改）——点平台胶囊才弹账号选择小窗，桌面弹窗+手机抽屉同口径；
// 选完/遮罩/Esc 只关小窗，底部已固定条保留。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
const aiView = read('src/components/AIView.tsx')
const styles = read('src/styles.css')

describe('670 账户选择默认隐藏、点平台弹小窗', () => {
  it('常驻账户行删除（桌面+手机都不渲染）', () => {
    expect(aiView).not.toContain('poolAccountRow')
    expect(aiView).not.toContain('ai-pool-acct-row')
    expect(styles).not.toContain('.ai-pool-acct-row')
  })

  it('平台胶囊点击统一走 pickPlatformCapsule 并弹账号小窗', () => {
    expect(aiView).toContain('const pickPlatformCapsule')
    expect(aiView).toContain('onClick={() => pickPlatformCapsule(g)}')
    expect(aiView).toContain("category === '账号池' ? poolPickerPlatformOf(g.platformKey) : null")
    expect(aiView).toContain('setPoolAcctPop({ platformKey: g.platformKey, platformName: g.platformName })')
    expect(aiView).toContain('{poolAccountPopup}')
  })

  it('小窗选账号写 pinnedCurrent 并关闭，失效/停用置灰', () => {
    expect(aiView).toContain('savePinnedCurrent(poolAcctPopPlatform, id)')
    expect(aiView).toContain('ai-pool-acct-pop-backdrop')
    expect(aiView).toContain('disabled={a.disabled}')
    expect(styles).toContain('.ai-pool-acct-pop-backdrop')
    expect(styles).toContain('z-index:320')
  })

  it('Esc/模型弹窗关闭只关小窗层级正确，底部固定条保留', () => {
    expect(aiView).toContain('if (poolAcctPopRef.current) setPoolAcctPop(null)')
    expect(aiView).toContain('if (!modelOpen) setPoolAcctPop(null)')
    expect(aiView).toContain('poolAccountFoot')
    expect(aiView).toContain("t('切回自动')")
  })
})
