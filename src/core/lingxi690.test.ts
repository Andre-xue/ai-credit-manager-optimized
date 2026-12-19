import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { platformMeta } from './checkinPlatforms'
import { wholeJarFallback } from './checkinLogin'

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
