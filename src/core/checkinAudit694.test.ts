import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { summarizeCheckinRun } from './checkinRun'

const token = readFileSync(new URL('./tokenCheckin.ts', import.meta.url), 'utf8')
const checkin = readFileSync(new URL('./checkin.ts', import.meta.url), 'utf8')
const run = readFileSync(new URL('./checkinRun.ts', import.meta.url), 'utf8')
const pool = readFileSync(new URL('./tokenPool.ts', import.meta.url), 'utf8')

describe('694 七平台签到审计硬化', () => {
  it('小浣熊未到账是待手动领取不是失败', () => {
    expect(token).toContain('daily_point_claim')
    expect(token).toContain("state: 'unavailable', message: `今日 300 积分待手动领取") // 699 带余额未知注记
    expect(token).toContain('type=income')
    expect(token).not.toContain('服务端 00:00 自动发放，登录已续期')
    expect(run).toContain("outcome: 'pending'")
    const s = summarizeCheckinRun({ at: Date.now(), items: [
      { label: '商汤小浣熊 · a', outcome: 'pending', message: '待手动领取' },
      { label: '豆包 · a', outcome: 'claimed', message: '+600', points: 600 },
    ] })
    expect(s).toContain('1 个待手动领取')
    expect(s).not.toContain('失败')
  })

  it('WorkBuddy 成功判定不再缺字段默认成功', () => {
    expect(checkin).not.toContain('data.success !== false')
    expect(checkin).toContain('data.success === true || credit > 0')
    expect(checkin).toContain('状态回查确认')
  })

  it('灵犀/DuMate/天翼领取后回读确认', () => {
    expect(token).toContain('状态回查仍未签到')
    expect(token).toContain('状态回查仍未到账')
    expect(token).toContain('after.balance - before.balance')
  })

  it('小浣熊同号重登按用户 id 去重', () => {
    expect(token).toContain('export async function xhxUserId')
    expect(pool).toContain("platform === 'xiaohuanxiong'")
    expect(pool).toContain('xhxUserId(old) === uid')
  })
})
