import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { dumateBalanceFromQuota } from './tokenCheckin'

// 693 回归守卫：Ethan 真机 DuMate 已入池 1 账号可用，但卡片不显示积分/余额。
// 根因：余额只取 loginBonusInfo 的 totalPoints（累计领取，新账号为 0）且
// `|| undefined` 把 0 吞掉；真余额接口 quota_overview 没接；令牌类卡片
// 无余额时 quota 为 undefined 整行空白（WorkBuddy/MiniMax 有「余额未查询」）。
const tokenCheckin = readFileSync(new URL('./tokenCheckin.ts', import.meta.url), 'utf8')
const checkinTool = readFileSync(new URL('../components/CheckinTool.tsx', import.meta.url), 'utf8')

describe('693 DuMate 余额查询展示', () => {
  it('quota_overview 常见字段与嵌套 result/data 都能取到余额，含 0', () => {
    expect(dumateBalanceFromQuota({ result: { availablePoints: 500 } })).toBe(500)
    expect(dumateBalanceFromQuota({ data: { remaining_points: '1200' } })).toBe(1200)
    expect(dumateBalanceFromQuota({ result: { quota: { balance: 0 } } })).toBe(0)
    expect(dumateBalanceFromQuota({ totalPoints: 1000 })).toBe(1000)
  })

  it('无可用字段返回 undefined 不造假', () => {
    expect(dumateBalanceFromQuota({ result: { totalTimes: 2, hasIssued: true } })).toBeUndefined()
    expect(dumateBalanceFromQuota(null)).toBeUndefined()
    expect(dumateBalanceFromQuota({})).toBeUndefined()
  })

  it('状态查询接 quota_overview，0 余额不被吞，查不到明示原因', () => {
    expect(tokenCheckin).toContain("'/api/dumate/points/quota_overview'")
    expect(tokenCheckin).not.toContain('balance: st.totalPoints || undefined')
    expect(tokenCheckin).toContain('余额接口未返回可用积分字段')
    expect(tokenCheckin).toContain('余额查询失败')
  })

  it('令牌类卡片无余额时显示「余额未查询」不空白', () => {
    expect(checkinTool).toContain("quota={typeof (r.status?.balance ?? r.meta.balance) === 'number'") // 699 回落缓存
    expect(checkinTool).toContain(": <span>{t('余额未查询')}</span>}")
  })
})
