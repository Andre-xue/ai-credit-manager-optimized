import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { newMarvisGuid } from './marvis'

// 686 回归守卫：Marvis 6 账号共用本机 guid，服务端按设备单会话互踢，
// 重登十分钟 QQ3+微信2 又失效、只剩最后登录的 1 个。改每账号独立 guid。
const marvis = readFileSync(new URL('./marvis.ts', import.meta.url), 'utf8')

describe('686 Marvis 每账号独立 guid', () => {
  it('newMarvisGuid 每次生成不同的 32 位 hex', () => {
    const a = newMarvisGuid()
    const b = newMarvisGuid()
    expect(a).toMatch(/^[0-9a-f]{32}$/)
    expect(b).toMatch(/^[0-9a-f]{32}$/)
    expect(a).not.toBe(b)
  })
  it('登录捕获用新 guid，不再共用本机 marvisGuid', () => {
    const capture = marvis.slice(marvis.indexOf('captureMarvisCallback'))
    expect(capture).toContain('const guid = newMarvisGuid()')
    expect(capture).not.toContain('const guid = marvisGuid()')
  })
})
