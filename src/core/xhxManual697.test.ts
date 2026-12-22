import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dumateErrorText } from './tokenCheckin'

const core = readFileSync(new URL('./xhxManualClaim.ts', import.meta.url), 'utf8')
const rust = readFileSync(new URL('../../desktop/src-tauri/src/lib.rs', import.meta.url), 'utf8')
const points = readFileSync(new URL('../components/PointsAutoTool.tsx', import.meta.url), 'utf8')
const poolPoints = readFileSync(new URL('../components/PoolPointsTool.tsx', import.meta.url), 'utf8')
const androidActivity = readFileSync(new URL('../../plugins/acm-login-capture/android/src/main/java/com/aicube/logincapture/LoginCaptureActivity.kt', import.meta.url), 'utf8')

describe('697 小浣熊领取窗免扫码', () => {
  it('桌面初始化脚本注入 localStorage 登录态，cookie 非 HttpOnly 回读后导航', () => {
    expect(rust).toContain('initialization_script(&init_script)')
    expect(rust).toContain('localStorage.setItem(ks[i],t)')
    expect(rust).toContain('.http_only(false)')
    expect(rust).toContain('acm_xhx_probe')
    expect(rust).toContain('"credential": fresh_cred')
  })
  it('扫码新凭据验证后回存账户池，未登录明示', () => {
    expect(core).toContain('winResult.credential')
    // 706 BUG-04：回存走 persistFreshXhxSecret，保存成功才更新内存提示
    expect(core).toContain('persistFreshXhxSecret({')
    expect(core).toContain("save: (id, secret) => updateTokenAccountSecret('xiaohuanxiong', id, secret)")
    expect(core).toContain('下次领取免扫码')
    expect(core).toContain('页面仍未登录')
  })
  it('安卓同口径注入存储并回传新凭据', () => {
    expect(androidActivity).toContain('onPageStarted')
    expect(androidActivity).toContain('localStorage.setItem(ks[i],t)')
    expect(androidActivity).toContain('freshCred')
  })
})

describe('697 DuMate redirect 判失效人话化', () => {
  it('redirect 到 login.bce 判登录失效，不糊 URL 原文', () => {
    const msg = dumateErrorText(
      { success: false, result: { redirect: 'https://login.bce.baidu.com?redirect=console.bce.baidu.com' } }, 200)
    expect(msg).toContain('登录已失效')
    expect(msg).toContain('重新登录')
    expect(msg).not.toContain('login.bce.baidu.com')
    expect(msg).not.toContain('未判定')
  })
})

describe('697 积分自动化主页清理', () => {
  it('汇总条整条清除，标题旁国内/国外胶囊清除', () => {
    expect(points).not.toContain('立即运行全部')
    expect(points).not.toContain("t('待运行')")
    expect(poolPoints).not.toContain("regionLabel === '国内').length}</span>")
    expect(points).toContain('nameOnly')
  })
})
