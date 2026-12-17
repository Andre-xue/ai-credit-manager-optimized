import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { platformMeta } from './checkinPlatforms'
import { extractCredential } from './checkinLogin'
import { lingxiCookieHeader } from './tokenCheckin'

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
