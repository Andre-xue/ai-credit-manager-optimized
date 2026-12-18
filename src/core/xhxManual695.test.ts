import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { extractXhxCookies } from './xhxManualClaim'

const core = readFileSync(new URL('./xhxManualClaim.ts', import.meta.url), 'utf8')
const rust = readFileSync(new URL('../../desktop/src-tauri/src/lib.rs', import.meta.url), 'utf8')
const wb = readFileSync(new URL('./wbPool.ts', import.meta.url), 'utf8')
const token = readFileSync(new URL('./tokenCheckin.ts', import.meta.url), 'utf8')
const checkinTool = readFileSync(new URL('../components/CheckinTool.tsx', import.meta.url), 'utf8')
const points = readFileSync(new URL('../components/PointsAutoTool.tsx', import.meta.url), 'utf8')
const androidPlugin = readFileSync(new URL('../../plugins/acm-login-capture/android/src/main/java/com/aicube/logincapture/LoginCapturePlugin.kt', import.meta.url), 'utf8')
const androidActivity = readFileSync(new URL('../../plugins/acm-login-capture/android/src/main/java/com/aicube/logincapture/LoginCaptureActivity.kt', import.meta.url), 'utf8')

describe('695 小浣熊一键手动领取', () => {
  it('凭据只提取 xhx_token / raccoon_token 注入', () => {
    expect(extractXhxCookies('abc123')).toEqual([{ name: 'xhx_token', value: 'abc123' }])
    expect(extractXhxCookies('xhx_token=t1; other=x; pre_raccoon_token=t2')).toEqual([
      { name: 'xhx_token', value: 't1' }, { name: 'pre_raccoon_token', value: 't2' },
    ])
    expect(extractXhxCookies('other=x')).toEqual([])
    expect(extractXhxCookies('')).toEqual([])
  })

  it('队列检测到账关窗串下一个，关窗未领不误报', () => {
    expect(core).toContain('runXhxManualClaimQueue')
    expect(core).toContain("st?.state === 'claimed'")
    expect(core).toContain('closeXhxManualClaimWindow')
    expect(core).toContain('继续下一个')
    expect(core).toContain('未检测到到账')
    expect(core).toContain('recordCheckinOutcome')
  })

  it('桌面领取窗写死域名与 cookie 名，清 cookie 逐账号隔离', () => {
    expect(rust).toContain('fn open_xhx_manual_claim')
    expect(rust).toContain('fn close_xhx_manual_claim')
    expect(rust).toContain('.domain("xiaohuanxiong.com")')
    expect(rust).toContain('clear_login_cookies(&w)')
    expect(rust).toContain('open_xhx_manual_claim, close_xhx_manual_claim')
  })

  it('安卓同口径手动领取与关窗', () => {
    expect(androidPlugin).toContain('fun manualClaim')
    expect(androidPlugin).toContain('fun closeManualClaim')
    expect(androidActivity).toContain('finishManual')
    expect(androidActivity).toContain('injectCookies')
  })

  it('详情有领取入口（696 主页仅名称，领取入口在明细）', () => {
    expect(points).toContain('nameOnly')
    expect(checkinTool).toContain('逐个领取')
    expect(checkinTool).toContain('去领取')
  })

  it('WorkBuddy 逐账号余额合并进状态，失败回落缓存明示', () => {
    expect(wb).toContain('poolCredits(pwd)')
    expect(wb).toContain('status.balance = ci.summary.totalRemain')
    expect(wb).toContain('余额为上次查询缓存')
    expect(wb).toContain('余额查询失败')
  })

  it('令牌平台 0 余额不再被吞成未查询', () => {
    expect(token).not.toContain('balance: st.total || undefined')
    expect(token).not.toContain('balance: st.totalClaimed || undefined')
    expect(token).not.toContain('balance: st.balance || undefined')
    expect(token).toContain('totalClaimedKnown')
    expect(token).toContain('balanceKnown')
  })
})

describe('695 WorkBuddy 收益与四项奖励核实', () => {
  const checkin = readFileSync(new URL('./checkin.ts', import.meta.url), 'utf8')
  const run = readFileSync(new URL('./checkinRun.ts', import.meta.url), 'utf8')
  const jobs = readFileSync(new URL('./pointsAuto.ts', import.meta.url), 'utf8')
  it('已签带服务端 dailyCredit 实际值，留痕记 points', () => {
    expect(checkin).toContain('今日已签到 +${points} 积分')
    expect(run).toContain("items.push({ label, outcome: 'already', message: st.message, points: st.points })")
    expect(points).toContain('ledger.todayPoints + checkinGain')
    expect(points).toContain("t('签到')} +{Math.round(checkinGain)}")
  })
  it('四项奖励条件明示', () => {
    expect(jobs).toContain('无直接积分：点亮连登')
    expect(jobs).toContain('任务达标后领奖')
    expect(jobs).toContain('未到档位当天 +0 属正常')
    expect(jobs).toContain('出发不给分，旅行回收时领')
    expect(jobs).toContain('未到可兑换档位，+0 属正常')
  })
  it('已记账账号详情强制已签，待签计数排除', () => {
    expect(run).toContain('export function reconcileCheckinStatus')
    expect(run).toContain('todayClaimedInRun')
    expect(checkinTool).toContain("reconcileCheckinStatus(`MiniMax · ${s.meta.label}`, s.status)")
    expect(checkinTool).toContain("reconcileCheckinStatus(`WorkBuddy · ${s.meta.label}`, s.status)")
  })
})

describe('695 DuMate 异常透原文不误判失效', () => {
  it('嵌套 message/code 都透出，无原文带字段与截断响应', async () => {
    const { dumateErrorText } = await import('./tokenCheckin')
    expect(dumateErrorText({ success: false, result: { message: '参数错误', code: 'PARAM' } }, 200)).toContain('参数错误')
    expect(dumateErrorText({ success: false, result: { message: '参数错误', code: 'PARAM' } }, 200)).not.toContain('重新登录')
    expect(dumateErrorText({ success: false, foo: 1 }, 200)).toContain('字段 success,foo')
    expect(dumateErrorText({ success: false, foo: 1 }, 200)).toContain('未判定为登录失效')
    expect(dumateErrorText({ success: false, message: '登录已过期', code: 401 }, 200)).toContain('请重新登录')
  })
})
