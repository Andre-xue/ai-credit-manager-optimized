// v0.1.682 回归守卫：百度 DuMate 登录凭据验证没通过「未知错误」。
// 根因：此前只认 bce-user-info 就关窗抓取，半套 cookie（缺 HttpOnly 的
// bce-sessionid 会话）验证必失败；且 bce-user-info 值带引号/URL 编码时
// csrftoken 头没解码，服务端回 success=false，文案又被吞成「未知错误」。
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { platformMeta } from './checkinPlatforms'
import { extractCredential } from './checkinLogin'
import { dumateCsrfToken, dumateErrorText } from './tokenCheckin'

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
