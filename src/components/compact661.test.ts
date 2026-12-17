// v0.1.661 回归守卫：积分自动化入口账号设置小窗删备注名区与平台设置区
// （分配策略/池默认模型），只留启用+自动化+今日收益；账户池入口完整不变。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
const acct = read('src/components/AccountSettings.tsx')
const checkin = read('src/components/CheckinTool.tsx')
const points = read('src/components/PointsAutoTool.tsx')
const pool = read('src/components/AccountPoolTool.tsx')

describe('661 积分自动化小窗精简', () => {
  it('备注名/留底/设为当前/平台设置都受 compact 守卫', () => {
    expect(acct).toContain('{!props.compact && (\n        <div className="set-row">\n          <span className="set-label">{t(\'备注名\')}')
    expect(acct).toContain('{!props.compact && reserve && (')
    expect(acct).toContain('{!props.compact && showPin && (')
    expect(acct).toContain('{!props.compact && (POOL_CATALOG_PLATFORMS as string[]).includes(platform) && (')
  })

  it('启用两入口都在；自动化+今日收益只在积分入口（675 账户池不见积分签到）', () => {
    expect(acct).toContain("t('启用')")
    expect(acct).toContain("t('自动化')")
    expect(acct).toContain("t('今日收益')")
    expect(acct).toContain('props.compact && !!automation?.length')
    expect(acct).toContain('props.compact && (() => {')
  })

  it('只有积分自动化入口传 pointsEntry，账户池入口不传', () => {
    expect(points).toContain('onlyPlatform={meta.id} pointsEntry')
    expect(pool).not.toContain('pointsEntry')
    // CheckinTool 三处账号卡（token/WorkBuddy/MiniMax）都透传
    expect(checkin.match(/compact=\{(compact|pointsEntry)\}/g)).toHaveLength(4) // 三处账号卡 + TokenPlatformSection 透传
    expect(checkin).toContain('compact={pointsEntry} hideCheckin={poolEntry} hideLogin={pointsEntry}')
  })
})

describe('661 今日收益卡日期标签', () => {
  it('每卡带上海日期标签（账本条目/签到运行时间戳）', () => {
    expect(acct).toContain('date: shanghaiDayKey(e.at).slice(5)')
    expect(acct).toContain('date: shanghaiDayKey(last?.at).slice(5)')
    expect(acct).toContain('<span className="earn-date">{c.date}</span>')
    expect(read('src/styles.css')).toContain('.earn-date{')
  })
})

describe('661 小窗顶部四列统一高度基线对齐', () => {
  const styles = read('src/styles.css')
  it('标签同高、控件区与输入/下拉/按钮同高 40px、列拉伸齐底', () => {
    expect(styles).toContain('.acct-top-grid .set-label{flex:none;height:20px;line-height:20px}')
    expect(styles).toContain('min-height:40px;align-items:center')
    expect(styles).toContain('.acct-top-grid .set-ctl textarea,.acct-top-grid .set-ctl select,.acct-top-grid .set-ctl input{flex:1;min-width:0;height:40px')
    expect(styles).toContain('.acct-top-grid .set-ctl .btn{flex:none;white-space:nowrap;height:40px')
    expect(styles).toContain('align-items:stretch}')
  })
})
