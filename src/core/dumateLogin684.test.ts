// v0.1.684 回归守卫：DuMate 登录成功进控制台但账号不入池，再点登录获取
// 报 "a webview with label `checkin-login` already exists"（683 真机录屏）。
// 根因一：682 把 bce-sessionid 列为必备，但它在 WKWebView 的
// cookies_for_url(console/www) 里读不到，登录成功也永远等不到两件齐全，
// 窗口不自动关、账号不入池。改 bce-user-info 必备 + CAS 会话标记任一，
// 探测地址扩到 bce 根域/passport/接口路径，整罐交验证接口裁决。
// 根因二：旧登录窗关闭异步/被切后台，固定 label 重建直接 already exists。
// 改新窗 label 带代次唯一、开窗前关所有旧登录窗，前端 already exists 重试。
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { platformMeta } from './checkinPlatforms'
import { extractCredential } from './checkinLogin'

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
