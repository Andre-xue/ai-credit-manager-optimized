import { describe, it, expect, afterEach } from 'vitest'
import { isNativeApp } from './openExternal'

// v0.1.548 回归防线：isNativeApp 只认 Capacitor 8 的真实全局形状
// （isNativePlatform()/getPlatform()）。Capacitor 8 没有 isNative 属性——
// 547 曾误判 .isNative 导致安卓真机恒 false、整个手机壳不生效。
const g = globalThis as unknown as Record<string, unknown>

function setCapacitor(cap: unknown) {
  if (cap === undefined) delete g.window
  else g.window = { Capacitor: cap }
}

afterEach(() => { delete g.window })

describe('isNativeApp（Capacitor 8 真实形状）', () => {
  it('Cap8 形状 + android → true', () => {
    setCapacitor({ isNativePlatform: () => true, getPlatform: () => 'android' })
    expect(isNativeApp()).toBe(true)
  })
  it('Cap8 形状 + ios → true', () => {
    setCapacitor({ isNativePlatform: () => true, getPlatform: () => 'ios' })
    expect(isNativeApp()).toBe(true)
  })
  it('isNativePlatform 为 true 但 platform=web → false', () => {
    setCapacitor({ isNativePlatform: () => true, getPlatform: () => 'web' })
    expect(isNativeApp()).toBe(false)
  })
  it('isNativePlatform() 返回 false → false', () => {
    setCapacitor({ isNativePlatform: () => false, getPlatform: () => 'web' })
    expect(isNativeApp()).toBe(false)
  })
  it('只有旧形状 isNative（无 isNativePlatform）→ false（547 真机 bug 的回归断言）', () => {
    setCapacitor({ isNative: true, getPlatform: () => 'android' })
    expect(isNativeApp()).toBe(false)
  })
  it('没有 Capacitor 全局 → false', () => {
    setCapacitor({})
    expect(isNativeApp()).toBe(false)
    setCapacitor(undefined)
    expect(isNativeApp()).toBe(false)
  })
  it('isNativePlatform 不是函数 → false', () => {
    setCapacitor({ isNativePlatform: true, getPlatform: () => 'android' })
    expect(isNativeApp()).toBe(false)
  })
})
