// v0.1.676 回归守卫：积分自动化删添加/登录按钮全平台（含 Qoder 国际版
// 粘贴添加），账户池统一登录管理。积分侧只留签到/刷新，空态/失效引导
// 去账户池对应平台；池侧登录获取/添加/重新登录全保留。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
const checkin = read('src/components/CheckinTool.tsx')
const points = read('src/components/PointsAutoTool.tsx')
const poolPoints = read('src/components/PoolPointsTool.tsx')
const doubao = read('src/components/DoubaoPoolPanel.tsx')

describe('676 积分自动化无添加/登录按钮', () => {
  it('令牌类平台（含 Qoder 国内/国际粘贴添加）登录/添加/粘贴表单/重新登录受 hideLogin 守卫', () => {
    expect(checkin).toContain('hideLogin={pointsEntry}')
    expect(checkin).toContain('{!hideLogin && loginSupported && (') // 679 起含 Qoder 设备登录
    expect(checkin).toContain('{!hideLogin && !loginSupported && (')
    expect(checkin).toContain('{!hideLogin && isQoderPlatform(id) && (') // 粘贴 PAT 兜底同受守卫
    expect(checkin).toContain('{!hideLogin && adding && (')
    expect(checkin).toContain('{r.error && !hideLogin && loginSupported && (')
    // Qoder 国际版走令牌类通用区块，同一守卫覆盖，不单独放行
    expect(checkin).not.toContain("id === 'qoder-intl'")
  })

  it('MiniMax 添加账号与授权面板积分侧隐藏，池侧保留', () => {
    expect(checkin).toContain('{!pointsEntry && (\n            <button className="btn sm" disabled={busy === \'mm-auth\'')
    expect(checkin).toContain('{!pointsEntry && mmAuth && (')
    expect(checkin).toContain('添加账号')
  })

  it('积分主页卡无添加账号引导，空态/失效引导去账户池对应平台', () => {
    expect(points).not.toContain('添加账号')
    expect(points).toContain("t('账号在账户池统一登录管理')")
    expect(checkin).toContain("onOpenPool('workbuddy')")
    expect(checkin).toContain("onOpenPool('minimax')")
    expect(checkin).toContain('onOpenPool(effectiveTab)')
    expect(poolPoints).toContain("pid === 'doubao' ? 'doubao' : `checkin:${pid}`")
  })

  it('账户池侧登录管理保留，豆包网页提示不再指向积分自动化粘贴', () => {
    expect(checkin).toContain("t('登录获取')")
    expect(checkin).toContain("t('重新登录')")
    expect(doubao).not.toContain('积分自动化粘贴添加')
    expect(doubao).toContain('账户池登录')
  })

  it('积分侧签到保留', () => {
    expect(checkin).toContain('全部签到（{claimable}）')
    expect(checkin).toContain('全部签到（{mmClaimable}）')
  })
})
