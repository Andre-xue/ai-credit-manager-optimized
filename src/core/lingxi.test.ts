// v0.1.713 DUP-01/06/07 测试归并：原版本号测试文件（lingxi686.test.ts、lingxi690.test.ts）
// 按功能合并到本文件，断言原样保留（行为用例测行为、界面/源码守卫归并保留）。
import { extractCredential, wholeJarFallback } from './checkinLogin'
import { platformMeta } from './checkinPlatforms'
import { lingxiCookieHeader } from './tokenCheckin'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// ===== 合并自 lingxi686.test.ts（断言不变）=====
{
// 686 回归守卫：灵犀真机登录成功未捕获——只认 wps_sid，kdocs 登录下发的
// kso_sid 等会话 cookie 探不到 wps_sid 就永远等不到。改整罐抓取任一会话。
const rust = readFileSync(new URL('../../desktop/src-tauri/src/lib.rs', import.meta.url), 'utf8')

describe('686 灵犀捕获入池', () => {
  it('整罐模式 wps_sid/kso_sid 任一即捕获，桌面 Rust 同口径', () => {
    const cfg = platformMeta('lingxi').login!
    expect(cfg.mode).toBe('whole')
    expect(cfg.requiredAny).toEqual(['wps_sid', 'kso_sid'])
    expect(extractCredential(cfg, [{ name: 'kso_sid', value: 'abc' }, { name: 'uid', value: '1' }]))
      .toContain('kso_sid=abc')
    expect(extractCredential(cfg, [{ name: 'uid', value: '1' }])).toBeNull()
    expect(rust).toContain('mode_whole: true, cookie_names: &[], cookie_name_suffixes: &[], success_path_prefixes: &[], required_any: &["wps_sid", "kso_sid"]')
  })
  it('签到 Cookie 头：整罐整串带上，裸值拼 wps_sid', () => {
    expect(lingxiCookieHeader('kso_sid=abc; uid=1')).toBe('kso_sid=abc; uid=1')
    expect(lingxiCookieHeader('abc123')).toBe('wps_sid=abc123')
  })
})
}

// ===== 合并自 lingxi690.test.ts（断言不变）=====
{
// 690 回归守卫：灵犀真机微信扫码登录成功（余额 1284 可见）关窗仍 0 账号，
// 可读 cookie 清单无 kso_sid/wps_sid、停在 lingxi.kdocs.cn——会话 cookie
// 在父域 .kdocs.cn/.wps.cn 且 HttpOnly，cookies_for_url 精确 host 探不到。
const rust = readFileSync(new URL('../../desktop/src-tauri/src/lib.rs', import.meta.url), 'utf8')
const android = readFileSync(new URL('../../plugins/acm-login-capture/android/src/main/java/com/aicube/logincapture/LoginCaptureActivity.kt', import.meta.url), 'utf8')

describe('690 灵犀父域会话捕获', () => {
  it('探测地址补父域 kdocs.cn/wps.cn，前端与桌面 Rust 同口径', () => {
    const cfg = platformMeta('lingxi').login!
    expect(cfg.cookieUrls).toContain('https://kdocs.cn/')
    expect(cfg.cookieUrls).toContain('https://wps.cn/')
    expect(rust).toContain('"https://kdocs.cn/", "https://wps.cn/"')
  })

  it('桌面捕获 cookies() 全量读（含 HttpOnly）按白名单域过滤、父域优先去重', () => {
    expect(rust).toContain('w.cookies()')
    expect(rust).toContain('host_allowed(&dom, cfg.allowed_hosts)')
    expect(rust).toContain('jar.sort_by_key(|(_, _, dom)| dom.len())')
  })

  it('关窗/超时恢复：有已登录证据整罐交前端验证，窗内手动抓取按钮', () => {
    expect(rust).toContain('last_pairs')
    expect(rust).toContain('acm_capture_now')
    expect(rust).toContain('已登录，抓取凭据')
    expect(android).toContain('loggedEvidence()')
    expect(android).toContain('baselineGatePassed')
    expect(android).toContain('已登录，抓取凭据')
  })

  it('不含 IndexedDB CryptoKey 拦截注入；692 起 macOS 登录窗专用持久 data store', () => {
    expect(rust).not.toContain('NO_WEBCRYPTO')
    // 700 口径更新：灵犀保留 692 平台 store（防钥匙串窗），其余平台每账号 store
    expect(rust).toContain('Some(slot) if platform != "lingxi"')
    expect(rust).toContain('_ => login_data_store_id(&platform)')
    // 非 macOS 仍 incognito
    expect(rust).toContain('#[cfg(not(target_os = "macos"))]')
  })

  it('前端兜底：required 读不到但有 uid 登录证据时整罐交验证，无证据仍 null', () => {
    const cfg = platformMeta('lingxi').login!
    expect(wholeJarFallback(cfg, 'uid=123; foo=bar')).toBe('uid=123; foo=bar')
    expect(wholeJarFallback(cfg, 'foo=bar')).toBeNull()
    expect(wholeJarFallback(cfg, '')).toBeNull()
  })
})
}
