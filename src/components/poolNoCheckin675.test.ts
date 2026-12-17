// v0.1.675 回归守卫：积分签到不出现在账户池（Ethan 圈改 MiniMax 详情：
// 待签到/可签到 +400/签到按钮/全部签到）。只留积分自动化，全平台同口径：
// 账户池详情（CheckinTool poolEntry）+ WorkBuddy/豆包池面板 + 账户池主页卡
// + 账号小窗（自动化/今日收益只在积分入口 compact）。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
const pool = read('src/components/AccountPoolTool.tsx')
const checkin = read('src/components/CheckinTool.tsx')
const points = read('src/components/PointsAutoTool.tsx')
const wb = read('src/components/WbPoolTool.tsx')
const doubao = read('src/components/DoubaoPoolPanel.tsx')
const acct = read('src/components/AccountSettings.tsx')
const detail = read('src/components/PlatformDetail.tsx')

describe('675 账户池不见积分签到', () => {
  it('账户池入口传 poolEntry，积分自动化入口传 pointsEntry 不传 poolEntry', () => {
    expect(pool).toContain('onlyPlatform={pid} poolEntry')
    expect(points).toContain('onlyPlatform={meta.id} pointsEntry')
    expect(points).not.toContain('poolEntry')
  })

  it('CheckinTool 三家全部签到/签到按钮/自动化都受 poolEntry 守卫', () => {
    expect(checkin).toContain("{!hideCheckin && claimable > 0 && (")
    expect(checkin).toContain("{!poolEntry && wbClaimable > 0 && (")
    expect(checkin).toContain("{!poolEntry && mmClaimable > 0 && (")
    expect(checkin).toContain("{!hideCheckin && r.status?.state === 'claimable' && (")
    expect(checkin).toContain("actions={!poolEntry && s.status?.state === 'claimable' ? (")
    expect(checkin.match(/automation=\{(hideCheckin|poolEntry) \? undefined/g)).toHaveLength(3)
    expect(checkin).toContain('hideCheckin={poolEntry}')
  })

  it('账户池卡面状态是可用/异常，不再待签到/可签到文案', () => {
    // poolEntry 分支状态只用可用，签到文案只在非 pool 分支
    expect(checkin.match(/t\('可用'\)/g)?.length).toBeGreaterThanOrEqual(3)
    expect(checkin).toContain("hideCheckin\n                  ? (r.error ? t('异常') : r.status ? t('可用') : '…')")
  })

  it('WorkBuddy/豆包池面板无签到按钮、无自动化、无签到状态行', () => {
    expect(wb).not.toContain('poolClaimOne')
    expect(wb).not.toContain('automation=')
    expect(wb).not.toContain("t('签到')")
    expect(wb).not.toContain('info.status.message')
    expect(doubao).not.toContain('automation=')
    expect(doubao).not.toContain('checkinAutoItem')
  })

  it('账户池主页卡无待签/已签/每日签到，只留余额真值+当前账号', () => {
    expect(pool).not.toContain('signFoot')
    expect(pool).not.toContain('signedToday')
    expect(pool).not.toContain("t('每日签到')")
    expect(pool).not.toContain("t('{n} 待签到'")
    expect(pool).toContain("unit: t('合计积分')")
    expect(pool).toContain('poolFoot(cur ? accountDisplayName(pid, cur.id, cur.label) : \'\')')
  })

  it('账号小窗自动化+今日收益只在积分入口（compact）', () => {
    expect(acct).toContain('props.compact && !!automation?.length')
    expect(acct).toContain('props.compact && (() => {')
  })

  it('SummaryRow 死签到 props 已删（pending/全部签到）', () => {
    expect(detail).not.toContain('claimLabel')
    expect(detail).not.toContain('待签到')
  })

  it('积分自动化侧签到保留：全部签到/签到按钮/待签到仍在 CheckinTool', () => {
    expect(checkin).toContain('全部签到（{claimable}）')
    expect(checkin).toContain('全部签到（{wbClaimable}）')
    expect(checkin).toContain('全部签到（{mmClaimable}）')
    expect(checkin).toContain("t('待签到')")
  })
})
