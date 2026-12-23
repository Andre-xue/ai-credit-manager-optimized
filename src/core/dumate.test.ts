// v0.1.713 DUP-01/06/07 测试归并：原版本号测试文件（dumateLoginWin680.test.ts、dumateLogin682.test.ts、dumateLogin684.test.ts、dumate686.test.ts、dumateBalance693.test.ts）
// 按功能合并到本文件，断言原样保留（行为用例测行为、界面/源码守卫归并保留）。
import { extractCredential, slimDumateCredential } from './checkinLogin'
import { platformMeta } from './checkinPlatforms'
import { dumateCsrfToken, dumateErrorText, dumateBalanceFromQuota } from './tokenCheckin'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// ===== 合并自 dumateLoginWin680.test.ts（断言不变）=====
{
// 680 回归守卫：DuMate 登录窗右侧扫码区被裁切——该平台窗口加宽+最小尺寸，
// 登录窗居中且可缩放，其余平台尺寸不变。
describe('680 DuMate 登录窗尺寸', () => {
  const lib = readFileSync(new URL('../../desktop/src-tauri/src/lib.rs', import.meta.url), 'utf8')

  it('dumate 1320 宽、最小 1180，扫码区不裁切', () => {
    expect(lib).toContain('if platform == "dumate"')
    expect(lib).toContain('(1320.0, 840.0, 1180.0, 700.0)')
    expect(lib).toContain('(1080.0, 760.0, 880.0, 600.0)')
  })

  it('登录窗居中、最小尺寸、缩放热键', () => {
    const seg = lib.slice(lib.indexOf('&win_label, tauri::WebviewUrl::External'))
    expect(seg.slice(0, 600)).toContain('.min_inner_size(min_w, min_h)')
    expect(seg.slice(0, 600)).toContain('.center()')
    expect(seg.slice(0, 600)).toContain('.zoom_hotkeys_enabled(true)')
  })
})
}

// ===== 合并自 dumateLogin682.test.ts（断言不变）=====
{
// v0.1.682 回归守卫：百度 DuMate 登录凭据验证没通过「未知错误」。
// 根因：此前只认 bce-user-info 就关窗抓取，半套 cookie（缺 HttpOnly 的
// bce-sessionid 会话）验证必失败；且 bce-user-info 值带引号/URL 编码时
// csrftoken 头没解码，服务端回 success=false，文案又被吞成「未知错误」。





const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')

describe('682 DuMate 登录凭据验证', () => {
  const cfg = platformMeta('dumate').login!

  it('bce-user-info 必备 + 会话标记任一才抓（684 放宽，见 dumateLogin684）', () => {
    expect(cfg.requiredAll).toEqual(['bce-user-info'])
    expect(cfg.requiredAny).toContain('bce-sessionid')
    expect(extractCredential(cfg, [{ name: 'bce-user-info', value: 'c' }])).toBeNull()
    expect(extractCredential(cfg, [{ name: 'bce-sessionid', value: 's' }])).toBeNull()
    expect(extractCredential(cfg, [
      { name: 'bce-sessionid', value: 's' }, { name: 'bce-user-info', value: 'c' },
    ])).toBe('bce-sessionid=s; bce-user-info=c')
  })

  it('csrftoken 解码去引号', () => {
    expect(dumateCsrfToken('bce-sessionid=s; bce-user-info="abc"')).toBe('abc')
    expect(dumateCsrfToken('bce-user-info=%22abc%22')).toBe('abc')
    expect(dumateCsrfToken('bce-user-info=abc')).toBe('abc')
  })

  it('失败文案透出原文与 code，不再未知错误', () => {
    expect(dumateErrorText({ success: false, message: { global: '登录已过期' }, code: 401 }, 200))
      .toContain('登录已过期（code 401，HTTP 200）')
    expect(dumateErrorText({ success: false, message: '会话失效' }, 200)).toContain('会话失效')
    expect(dumateErrorText({ success: false, message: '会话失效' }, 200)).toContain('请重新登录')
    expect(dumateErrorText({ success: false }, 500)).toContain('HTTP 500')
    expect(dumateErrorText({ success: false }, 500)).not.toContain('未知错误')
  })

  it('桌面 Rust 与安卓同样要求两件齐全', () => {
    const rust = read('../../desktop/src-tauri/src/lib.rs')
    expect(rust).toContain('required_all: &["bce-user-info"]')
    expect(rust).toContain('"bce-sessionid", "bce-session", "SIGNIN_UC"')
    const kt = read('../../plugins/acm-login-capture/android/src/main/java/com/aicube/logincapture/LoginCaptureActivity.kt')
    expect(kt).toContain('requiredAll.all { it in names }')
  })
})
}

// ===== 合并自 dumateLogin684.test.ts（断言不变）=====
{
// v0.1.684 回归守卫：DuMate 登录成功进控制台但账号不入池，再点登录获取
// 报 "a webview with label `checkin-login` already exists"（683 真机录屏）。
// 根因一：682 把 bce-sessionid 列为必备，但它在 WKWebView 的
// cookies_for_url(console/www) 里读不到，登录成功也永远等不到两件齐全，
// 窗口不自动关、账号不入池。改 bce-user-info 必备 + CAS 会话标记任一，
// 探测地址扩到 bce 根域/passport/接口路径，整罐交验证接口裁决。
// 根因二：旧登录窗关闭异步/被切后台，固定 label 重建直接 already exists。
// 改新窗 label 带代次唯一、开窗前关所有旧登录窗，前端 already exists 重试。




const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')

describe('684 DuMate 登录入池 + 登录窗 label 残留', () => {
  const cfg = platformMeta('dumate').login!

  it('会话标记任一即可抓，不再卡 bce-sessionid 一条', () => {
    for (const mark of ['bce-sessionid', 'bce-session', 'SIGNIN_UC', 'bce-login-display-name']) {
      expect(extractCredential(cfg, [
        { name: 'bce-user-info', value: 'c' }, { name: mark, value: 's' },
      ]), mark).toContain('bce-user-info=c')
    }
    // 只有 bce-user-info（登录前游客态）仍不抓
    expect(extractCredential(cfg, [{ name: 'bce-user-info', value: 'c' }])).toBeNull()
    expect(cfg.cookieUrls).toContain('https://bce.baidu.com/')
    expect(cfg.cookieUrls?.some(u => u.includes('/api/dumate/'))).toBe(true)
  })

  it('桌面登录窗 label 带代次唯一且先关旧窗', () => {
    const rust = read('../../desktop/src-tauri/src/lib.rs')
    expect(rust).toContain('let win_label = format!("{CHECKIN_LOGIN_LABEL}-{gen}");')
    expect(rust).toContain('label.starts_with(CHECKIN_LOGIN_LABEL)')
    expect(rust).not.toContain('WebviewWindowBuilder::new(&app, CHECKIN_LOGIN_LABEL')
    expect(rust).toContain('required_any: &["bce-sessionid", "bce-session", "SIGNIN_UC", "bce-login-display-name"]')
  })

  it('前端 already exists 自动重试一次', () => {
    const ts = read('./checkinLogin.ts')
    expect(ts).toContain("msg.includes('already exists')")
  })
})

describe('684 WPS 灵犀登录窗白屏', () => {
  it('国内入口 lingxi.kdocs.cn 且 kdocs.cn 在白名单', () => {
    const cfg = platformMeta('lingxi').login!
    expect(cfg.loginUrl).toBe('https://lingxi.kdocs.cn/')
    expect(cfg.allowedHosts).toContain('kdocs.cn')
    const rust = read('../../desktop/src-tauri/src/lib.rs')
    expect(rust).toContain('login_url: "https://lingxi.kdocs.cn/"')
    expect(rust).toContain('allowed_hosts: &["kdocs.cn", "wps.cn"')
  })
})
}

// ===== 合并自 dumate686.test.ts（断言不变）=====
{
// 686 回归守卫：DuMate 登录成功报「账号没存进去」——整罐 cookie 凭据大、
// 落盘写失败被静默吞。凭据瘦身 + 落盘回读校验 + 加密后回读名单再写。
const tokenPool = readFileSync(new URL('./tokenPool.ts', import.meta.url), 'utf8')
const localStore = readFileSync(new URL('./localStore.ts', import.meta.url), 'utf8')

describe('686 DuMate 捕获入池', () => {
  it('689：小体积整罐保留防瘦身误删必需 cookie；大体积才瘦身', () => {
    const cred = 'bce-user-info=abc; bce-sessionid=xyz; BDUSS=bd; H_PS_PSSID=123; BA_HECTOR=zz; delPer=0; SIGNIN_UC=uc'
    expect(slimDumateCredential(cred)).toBe(cred)
    const slim = slimDumateCredential(cred + '; pad=' + 'x'.repeat(7000))
    expect(slim).toContain('bce-user-info=abc')
    expect(slim).toContain('bce-sessionid=xyz')
    expect(slim).toContain('BDUSS=bd')
    expect(slim).toContain('SIGNIN_UC=uc')
    expect(slim).not.toContain('H_PS_PSSID')
    expect(slim).not.toContain('BA_HECTOR')
  })
  it('add/update 加密后回读名单，落盘回读校验不静默丢', () => {
    expect(tokenPool).toContain('encryptLocalSecret(slimWholeJarCredential(platform, secret.trim()))') // 691 保存侧瘦身
    expect(tokenPool).toContain('账号保存失败：本地存储写入未生效')
    expect(localStore).toContain('export function writePref(key: string, value: string | null): boolean')
  })
})
}

// ===== 合并自 dumateBalance693.test.ts（断言不变）=====
{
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
}
