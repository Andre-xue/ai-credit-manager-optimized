import { parseMinimaxStatus, parseMinimaxBalance, parseWorkbuddyStatus } from './checkin'
import { CHECKIN_PLATFORMS, POINTS_PLATFORMS, POINTS_TOKEN_PLATFORM_IDS } from './checkinPlatforms'
import { describe, it, expect } from 'vitest'

describe('checkin.parseMinimaxStatus', () => {
  const days = [
    { day_no: 1, is_today: false, points: 400, bonus_points: 0, status: 3 },
    { day_no: 2, is_today: false, points: 400, bonus_points: 0, status: 3 },
    { day_no: 3, is_today: true, points: 400, bonus_points: 0, status: 2 },
    { day_no: 4, is_today: false, points: 400, bonus_points: 600, status: 1 },
  ]
  it('可签到：解析今日点数与连签', () => {
    const st = parseMinimaxStatus({ base_resp: { status_code: 0 }, data: { days } })
    expect(st.state).toBe('claimable')
    expect(st.points).toBe(400)
    expect(st.streakDays).toBe(2)
    expect(st.days?.[3].points).toBe(1000)
  })
  it('已签到', () => {
    const d2 = days.map(d => d.is_today ? { ...d, status: 3 } : d)
    const st = parseMinimaxStatus({ data: { days: d2 } })
    expect(st.state).toBe('claimed')
    expect(st.streakDays).toBe(3)
  })
  it('上游错误码抛错', () => {
    expect(() => parseMinimaxStatus({ base_resp: { status_code: 1004, status_msg: 'invalid token' } })).toThrow(/1004/)
  })
  it('没有今天数据时报不可用', () => {
    expect(parseMinimaxStatus({ data: { days: [] } }).state).toBe('unavailable')
  })
  it('字段变体：is_today=1、claimed 布尔优先于可领（671 已签误报待签）', () => {
    const st = parseMinimaxStatus({ data: { days: [
      { day_no: 1, is_today: 1, points: 400, status: 2, claimed: true },
    ] } })
    expect(st.state).toBe('claimed')
  })
  it('余额形态变体都认，认不出不编造（671 第二账号余额未查询）', () => {
    expect(parseMinimaxBalance({ data: { details: [{ remaining_amount: 11000 }] } })).toBe(11000)
    expect(parseMinimaxBalance({ data: { details: [{ remaining: '400' }, { balance: 600 }] } })).toBe(1000)
    expect(parseMinimaxBalance({ data: { balance: 800 } })).toBe(800)
    expect(parseMinimaxBalance({ data: [{ available_amount: 200 }] })).toBe(200)
    expect(parseMinimaxBalance({ data: { details: [] } })).toBe(0)
    expect(parseMinimaxBalance({ data: {} })).toBeUndefined()
  })
})

describe('checkin.parseWorkbuddyStatus', () => {
  it('可签到', () => {
    const st = parseWorkbuddyStatus({ data: { todayCheckedIn: false, active: true, streakDays: 5, dailyCredit: 100 } })
    expect(st.state).toBe('claimable')
    expect(st.points).toBe(100)
    expect(st.streakDays).toBe(5)
  })
  it('已签到', () => {
    expect(parseWorkbuddyStatus({ data: { todayCheckedIn: true, dailyCredit: 100 } }).state).toBe('claimed')
  })
  it('活动未开启', () => {
    expect(parseWorkbuddyStatus({ data: { active: false } }).state).toBe('unavailable')
  })
})

// ===== 合并自 freeCheckin683.test.ts（断言不变）=====
{
describe('683 免费签到核实：积分自动化只留免费可领平台', () => {
  it('Qoder 国内/国际剔除积分自动化，账户池注册表保留', () => {
    expect(POINTS_PLATFORMS.map(p => p.id)).toEqual(
      ['workbuddy', 'minimax', 'doubao', 'xiaohuanxiong', 'teleagent', 'lingxi', 'dumate'])
    expect(CHECKIN_PLATFORMS.map(p => p.id)).toContain('qoder-cn')
    expect(CHECKIN_PLATFORMS.map(p => p.id)).toContain('qoder-intl')
    expect(POINTS_TOKEN_PLATFORM_IDS).not.toContain('qoder-cn')
    expect(POINTS_TOKEN_PLATFORM_IDS).not.toContain('qoder-intl')
  })
})
}
