// v0.1.682 回归守卫：商汤小浣熊微信扫码登录不了。
// 根因：此前开官网首页、只认 xhx_token 且 cookie 一出现就关窗；登录页先下发
// 游客 token，微信还没扫完就被抓走验证不过。修复：直达官方登录页
// （product_code=work，登完回 /work/home）、放行微信授权域、认 raccoon_token
// 及带前缀旧名，且桌面/安卓都等跳回 /work 工作台才抓凭据。
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { platformMeta } from './checkinPlatforms'
import { extractCredential, extractCredentialFromString } from './checkinLogin'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')

describe('682 小浣熊微信扫码登录', () => {
  const cfg = platformMeta('xiaohuanxiong').login!

  it('直达官方登录页并放行微信域，成功页为工作台', () => {
    expect(cfg.loginUrl).toBe('https://xiaohuanxiong.com/login?product_code=work&redirect_url=%2Fwork%2Fhome')
    expect(cfg.cookieUrl).toContain('/work/home')
    expect(cfg.successPathPrefixes).toEqual(['/work'])
    expect(cfg.allowedHosts).toContain('weixin.qq.com')
    expect(cfg.allowedHosts).toContain('qq.com')
  })

  it('xhx_token / raccoon_token / 带前缀旧名都认', () => {
    expect(extractCredential(cfg, [{ name: 'xhx_token', value: 'a' }])).toBe('a')
    expect(extractCredential(cfg, [{ name: 'raccoon_token', value: 'b' }])).toBe('b')
    expect(extractCredentialFromString(cfg, 'foo_raccoon_token=c; other=1')).toBe('c')
    expect(extractCredential(cfg, [{ name: 'other', value: '1' }])).toBeNull()
  })

  it('桌面 Rust 与安卓都等跳回 /work 才抓，不被游客 token 抢先关窗', () => {
    const rust = read('../../desktop/src-tauri/src/lib.rs')
    expect(rust).toContain('login?product_code=work&redirect_url=%2Fwork%2Fhome')
    expect(rust).toContain('success_path_prefixes: &["/work"]')
    expect(rust).toContain('cookie_name_suffixes: &["raccoon_token"]')
    expect(rust).toContain('cur_path.starts_with(prefix)')

    const kt = read('../../plugins/acm-login-capture/android/src/main/java/com/aicube/logincapture/LoginCaptureActivity.kt')
    expect(kt).toContain('successPathPrefixes')
    expect(kt).toContain('onSuccessPage')
    expect(kt).toContain('cookieNameSuffixes')
    // 安卓旧逻辑 10 秒后自动跳回登录入口，会打断扫码；成功页门控平台不许跳回
    expect(kt).toContain('successPathPrefixes.isEmpty() && ticks >= 10')
  })
})
