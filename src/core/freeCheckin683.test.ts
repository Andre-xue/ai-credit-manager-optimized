import { describe, expect, it } from 'vitest'
import { CHECKIN_PLATFORMS, POINTS_PLATFORMS, POINTS_TOKEN_PLATFORM_IDS } from './checkinPlatforms'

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
