import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseXhxBalance } from './tokenCheckin'

// 699 回归：2126 余额显示 0（此前 3218）、领取窗未登录要扫码，
// 5420=3218、3793=6297 正常。根因：2126 凭据失效时余额接口回错误
// 形态无 available_points，旧代码 num(undefined)=0 假 0 覆盖缓存，
// 状态还判待手动领取开窗假装注入成功。修复：余额深挖字段、认不出
// undefined、user_info 验活判失效明示重登、0 不覆盖正余额缓存、
// 领取窗自动点「领取积分」直达滑块。

describe('699 小浣熊余额解析', () => {
  it('标准形态 available_points', () => {
    expect(parseXhxBalance({ code: 0, data: { available_points: 3218 } })).toBe(3218)
  })
  it('嵌套/变体字段深挖', () => {
    expect(parseXhxBalance({ data: { points: { availablePoints: '6297' } } })).toBe(6297)
    expect(parseXhxBalance({ data: { total_points: 100 } })).toBe(100)
  })
  it('错误形态认不出返回 undefined 不编造 0', () => {
    expect(parseXhxBalance({ code: 200001, message: 'token expired' })).toBeUndefined()
    expect(parseXhxBalance({ success: false, data: null })).toBeUndefined()
    expect(parseXhxBalance({})).toBeUndefined()
  })
  it('真 0 仍认', () => {
    expect(parseXhxBalance({ data: { available_points: 0 } })).toBe(0)
  })
})

describe('699 0 不覆盖正余额缓存', () => {
  it('tokenPool/mmPool/wbPool 均有守卫', () => {
    const tp = readFileSync(new URL('./tokenPool.ts', import.meta.url), 'utf8')
    const mm = readFileSync(new URL('./mmPool.ts', import.meta.url), 'utf8')
    const wb = readFileSync(new URL('./wbPool.ts', import.meta.url), 'utf8')
    expect(tp).toContain('balance === 0 && typeof entry.balance')
    expect(mm).toContain('balance === 0 && typeof entry.balance')
    expect(wb).toContain('summary.totalRemain === 0')
  })
  it('cacheTokenBalance 实测：3218 不被 0 冲掉', async () => {
    const m = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      get length() { return m.size },
      key: (i: number) => [...m.keys()][i] ?? null,
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => { m.set(k, String(v)) },
      removeItem: (k: string) => { m.delete(k) },
      clear: () => m.clear(),
    })
    ;(globalThis as any).window = {}
    vi.resetModules()
    const tp = await import('./tokenPool')
    const meta = await tp.addTokenAccount('xiaohuanxiong', '2126', 'tok-a')
    tp.cacheTokenBalance('xiaohuanxiong', meta.id, 3218)
    tp.cacheTokenBalance('xiaohuanxiong', meta.id, 0)
    expect(tp.listTokenMeta('xiaohuanxiong')[0].balance).toBe(3218)
    tp.cacheTokenBalance('xiaohuanxiong', meta.id, undefined)
    expect(tp.listTokenMeta('xiaohuanxiong')[0].balance).toBe(3218)
    tp.cacheTokenBalance('xiaohuanxiong', meta.id, 3518)
    expect(tp.listTokenMeta('xiaohuanxiong')[0].balance).toBe(3518)
  })
})

describe('699 失效判定与领取窗', () => {
  it('余额认不出+身份查不到判登录失效明示重登', () => {
    const s = readFileSync(new URL('./tokenCheckin.ts', import.meta.url), 'utf8')
    expect(s).toContain('小浣熊登录已失效（余额与身份接口都查不到）')
    expect(s).toContain('balance: undefined')
  })
  it('队列失效账号不开窗、明示、其他账号照常', () => {
    const s = readFileSync(new URL('./xhxManualClaim.ts', import.meta.url), 'utf8')
    expect(s).toContain('凭据失效（unknown）不开领取窗')
    expect(s).toContain('凭据已失效、页面未登录，扫码重新登录一次')
  })
  it('桌面+安卓领取窗自动点领取积分直达滑块', () => {
    const rs = readFileSync(new URL('../../desktop/src-tauri/src/lib.rs', import.meta.url), 'utf8')
    const kt = readFileSync(new URL('../../plugins/acm-login-capture/android/src/main/java/com/aicube/logincapture/LoginCaptureActivity.kt', import.meta.url), 'utf8')
    expect(rs).toContain("et==='领取积分'")
    expect(kt).toContain("et==='领取积分'")
  })
  it('卡片余额查不到回落缓存不明示 0', () => {
    const s = readFileSync(new URL('../components/CheckinTool.tsx', import.meta.url), 'utf8')
    expect(s).toContain('r.status?.balance ?? r.meta.balance')
    expect(s).toContain('s.status?.balance ?? s.meta.balance')
  })
})
