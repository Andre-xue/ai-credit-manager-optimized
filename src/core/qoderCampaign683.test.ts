import { describe, expect, it } from 'vitest'
import { qoderCampaignList, qoderCampaignsUrl, qoderPickCampaign } from './tokenCheckin'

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
