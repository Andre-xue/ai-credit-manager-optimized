import { describe, expect, it, beforeEach, beforeAll } from 'vitest'
import { readRemoteSelf, formatRemoteId, verifyRemotePassword } from './remoteSelf'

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

  it('密码校验按当前模式', () => {
    const self = readRemoteSelf()
    expect(verifyRemotePassword(self, self.randomPwd)).toBe(true)
    expect(verifyRemotePassword(self, 'wrong')).toBe(false)
  })
})
