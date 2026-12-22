import { describe, expect, it, beforeEach, beforeAll } from 'vitest'
import { readRemoteSelf, saveRemoteSelf, formatRemoteId, verifyRemotePassword } from './remoteSelf'

beforeAll(() => {
  if (!(globalThis as unknown as Record<string, unknown>).localStorage) {
    const m = new Map<string, string>()
    ;(globalThis as unknown as Record<string, unknown>).localStorage = {
      getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
      setItem: (k: string, v: string) => { m.set(k, v) },
      removeItem: (k: string) => { m.delete(k) },
      clear: () => m.clear(),
    }
  }
})

describe('随身桌面本机身份', () => {
  beforeEach(() => localStorage.clear())

  it('首次打开自动生成 9 位 ID 并持久保存', () => {
    const a = readRemoteSelf()
    expect(a.id).toMatch(/^\d{9}$/)
    expect(readRemoteSelf().id).toBe(a.id)
    expect(formatRemoteId(a.id)).toMatch(/^\d{3} \d{3} \d{3}$/)
  })

  it('固定密码保存/切随机再切回仍在/校验用固定密码（617 bug）', () => {
    const self = readRemoteSelf()
    saveRemoteSelf({ ...self, mode: 'fixed', fixedPwd: 'mypass88' })
    expect(readRemoteSelf().fixedPwd).toBe('mypass88')
    expect(verifyRemotePassword(readRemoteSelf(), 'mypass88')).toBe(true)
    saveRemoteSelf({ ...readRemoteSelf(), mode: 'random' })
    expect(readRemoteSelf().fixedPwd).toBe('mypass88')
    saveRemoteSelf({ ...readRemoteSelf(), mode: 'fixed' })
    expect(readRemoteSelf().fixedPwd).toBe('mypass88')
    expect(verifyRemotePassword(readRemoteSelf(), readRemoteSelf().randomPwd)).toBe(false)
  })

  it('密码校验按当前模式', () => {
    // v0.1.707：本机身份加密存+内存缓存，清 localStorage 不重置内存身份；
    // 显式切回随机模式再校验
    saveRemoteSelf({ ...readRemoteSelf(), mode: 'random' })
    const self = readRemoteSelf()
    expect(verifyRemotePassword(self, self.randomPwd)).toBe(true)
    expect(verifyRemotePassword(self, 'wrong')).toBe(false)
  })
})
