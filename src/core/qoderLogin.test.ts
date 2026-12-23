// v0.1.713 DUP-01/06/07 测试归并：原版本号测试文件（qoderLogin679.test.ts、qoderCampaign683.test.ts）
// 按功能合并到本文件，断言原样保留（行为用例测行为、界面/源码守卫归并保留）。
import {
  buildQoderDeviceLoginUrl,
  parseQoderDeviceCred,
  parseQoderDeviceExpiry,
  serializeQoderDeviceCred,
} from './qoderLogin'
import { qoderCampaignList, qoderCampaignsUrl, qoderPickCampaign } from './tokenCheckin'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// ===== 合并自 qoderLogin679.test.ts（断言不变）=====
{
describe('679 Qoder 便捷登录（设备授权替代粘贴 PAT）', () => {
  it('国内/国际授权页与官方 CLI 形状一致', () => {
    const cn = new URL(buildQoderDeviceLoginUrl('qoder-cn', 'CH', 'NONCE', 'MID'))
    expect(cn.origin + cn.pathname).toBe('https://qoder.cn/device/selectAccounts')
    expect(cn.searchParams.get('sourceType')).toBe('CLI')
    expect(cn.searchParams.get('challenge')).toBe('CH')
    expect(cn.searchParams.get('challenge_method')).toBe('S256')
    expect(cn.searchParams.get('nonce')).toBe('NONCE')
    expect(cn.searchParams.get('machine_id')).toBe('MID')
    expect(cn.searchParams.get('client_id')).toBeTruthy()
    const intl = new URL(buildQoderDeviceLoginUrl('qoder-intl', 'CH', 'NONCE', 'MID'))
    expect(intl.origin + intl.pathname).toBe('https://qoder.com/device/selectAccounts')
  })

  it('凭据包往返；PAT 不是设备包', () => {
    const cred = { token: 'dt-x', refresh: 'rt-x', expiresAt: 123, userId: 'u1', machineId: 'm1' }
    expect(parseQoderDeviceCred(serializeQoderDeviceCred(cred))).toEqual(cred)
    expect(parseQoderDeviceCred('pt-abc')).toBeNull()
    expect(parseQoderDeviceCred('qoder-device:{bad')).toBeNull()
  })

  it('过期时刻：expires_at 日期优先，expires_in 按秒', () => {
    const now = Date.parse('2026-12-17T00:00:00Z')
    expect(parseQoderDeviceExpiry({ expires_at: '2026-12-18T00:00:00Z' }, now)).toBe(Date.parse('2026-12-18T00:00:00Z'))
    expect(parseQoderDeviceExpiry({ expires_in: 3600 }, now)).toBe(now + 3600_000)
    expect(parseQoderDeviceExpiry({}, now)).toBe(now + 24 * 3600_000)
  })

  it('界面主按钮登录获取、粘贴 PAT 降兜底；续期回写接线', () => {
    const tool = readFileSync(new URL('../components/CheckinTool.tsx', import.meta.url), 'utf8')
    expect(tool).toContain('beginQoderDeviceLogin')
    expect(tool).toContain("t('粘贴 PAT')")
    expect(tool).toContain('onSecretRotated')
    const run = readFileSync(new URL('./checkinRun.ts', import.meta.url), 'utf8')
    expect(run).toContain('onSecretRotated')
    const tc = readFileSync(new URL('./tokenCheckin.ts', import.meta.url), 'utf8')
    expect(tc).toContain('refreshQoderDeviceCred')
    expect(tc).toContain('parseQoderDeviceCred')
  })
})
}

// ===== 合并自 qoderCampaign683.test.ts（断言不变）=====
{
describe('Qoder 签到活动识别（683）', () => {
  it('活动列表带 forceRefresh，防缓存空列表误报无活动', () => {
    expect(qoderCampaignsUrl('qoder-cn')).toBe('https://openapi.qoder.com.cn/sash/api/v1/me/campaigns?forceRefresh=true')
    expect(qoderCampaignsUrl('qoder-intl')).toBe('https://openapi.qoder.sh/sash/api/v1/me/campaigns?forceRefresh=true')
  })
  it('CLAIMABLE 不被 startAt/endAt 窗口过滤掉', () => {
    const now = Date.parse('2026-12-17T12:00:00+08:00')
    const pick = qoderPickCampaign([
      { campaignId: 'x', actionType: 'VIEW_DETAILS', claimStatus: 'CLAIMED' },
      { campaignId: 'y', actionType: 'CLAIM_BENEFIT', claimStatus: 'CLAIMABLE', startAt: '2026-12-16T10:00:00+08:00', endAt: '2026-12-17T09:59:00+08:00', benefit: { kind: 'CREDITS', amount: 100 } },
    ], now)
    expect(pick.kind).toBe('claimable')
    expect(pick.amount).toBe(100)
    expect(pick.campaign?.campaignId).toBe('y')
  })
  it('本轮已领认 claimed，上一轮已领认未刷新', () => {
    const now = Date.parse('2026-12-17T12:00:00+08:00')
    expect(qoderPickCampaign([{ actionType: 'CLAIM_BENEFIT', claimStatus: 'CLAIMED', startAt: '2026-12-17T10:00:00+08:00', benefit: { amount: 100 } }], now).kind).toBe('claimed')
    expect(qoderPickCampaign([{ actionType: 'CLAIM_BENEFIT', claimStatus: 'CLAIMED', startAt: '2026-12-16T10:00:00+08:00', benefit: { amount: 100 } }], now).kind).toBe('not-refreshed')
    expect(qoderPickCampaign([], now).kind).toBe('none')
  })
  it('列表容错提取三种形状', () => {
    expect(qoderCampaignList({ campaigns: [{ campaignId: 'a' }] })).toHaveLength(1)
    expect(qoderCampaignList({ data: { campaigns: [{ campaignId: 'b' }] } })).toHaveLength(1)
    expect(qoderCampaignList({ data: [{ campaignId: 'c' }] })).toHaveLength(1)
    expect(qoderCampaignList(null)).toEqual([])
  })
})
}
