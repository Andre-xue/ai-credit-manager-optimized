// v0.1.658 回归守卫：平台详情页底部「今日收益」折叠区已删（657 只把
// 收益加进每账号小窗、漏删 652 模板的 EarningsFold 调用，真机仍可见）。
// 今日收益明细只在每账号设置小窗；账户池/积分自动化两入口、桌面+手机
// 共用同一套组件，源码级断言防折叠区再被加回。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
const platformDetail = read('src/components/PlatformDetail.tsx')
const accountPool = read('src/components/AccountPoolTool.tsx')
const pointsAuto = read('src/components/PointsAutoTool.tsx')
const accountSettings = read('src/components/AccountSettings.tsx')
const styles = read('src/styles.css')

describe('658 平台详情删今日收益折叠区', () => {
  it('EarningsFold 组件与两入口调用全部删除', () => {
    for (const src of [platformDetail, accountPool, pointsAuto]) {
      expect(src).not.toContain('EarningsFold')
    }
    expect(accountPool).not.toContain('const earnings =')
  })

  it('账号小窗 portal 到壳层、限宽不溢出（不被侧边栏遮挡）', () => {
    expect(accountSettings).toContain('createPortal')
    expect(accountSettings).toContain("document.querySelector('.app-shell')")
    expect(styles).toContain('max-width:calc(100vw - 40px)')
    expect(styles).toContain('.acct-modal .set-ctl{min-width:0}')
  })

  it('小窗紧凑排：顶部等宽无空白、自动化一项一行', () => {
    expect(styles).toContain('.acct-top-grid .set-label{flex:none;height:20px;line-height:20px}')
    expect(styles).toContain('repeat(auto-fit,minmax(min(100%,150px),1fr))')
    expect(styles).toContain('.auto-card{border:1px solid var(--border);border-radius:14px;padding:8px 12px;display:flex;flex-direction:row')
    expect(accountSettings).not.toContain('auto-card-head')
    expect(accountSettings).not.toContain('auto-card-ctl')
  })

  it('每账号设置小窗内的今日收益明细保留', () => {
    expect(accountSettings).toContain("t('今日收益')")
    expect(accountSettings).toContain('earn-strip')
  })
})
