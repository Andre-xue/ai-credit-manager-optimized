import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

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
    const seg = lib.slice(lib.indexOf('CHECKIN_LOGIN_LABEL, tauri::WebviewUrl::External'))
    expect(seg.slice(0, 600)).toContain('.min_inner_size(min_w, min_h)')
    expect(seg.slice(0, 600)).toContain('.center()')
    expect(seg.slice(0, 600)).toContain('.zoom_hotkeys_enabled(true)')
  })
})
