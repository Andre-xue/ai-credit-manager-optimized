import { describe, it, expect, beforeEach } from 'vitest'
import { getAiSessionPassword, setAiSessionPassword, clearAiSessionPassword } from './aiSessionCredential'

// 会话级存储的语义钉死：初始为空、写入后可读回（模拟组件卸载/重挂载后仍在）、
// 清除后回空。这是 567「切页签不重验」的地基——存储本身若不是模块级持久，
// AIView 重挂载时 useState 初始值就取不到上次验证的密码。
describe('aiSessionCredential 会话级存储', () => {
  beforeEach(() => { clearAiSessionPassword() })

  it('初始为空串', () => {
    expect(getAiSessionPassword()).toBe('')
  })

  it('写入后读回同一密码（组件重挂载场景）', () => {
    setAiSessionPassword('test1234test')
    expect(getAiSessionPassword()).toBe('test1234test')
  })

  it('重复写入以后一次为准', () => {
    setAiSessionPassword('first-pwd')
    setAiSessionPassword('second-pwd')
    expect(getAiSessionPassword()).toBe('second-pwd')
  })

  it('清除后回空', () => {
    setAiSessionPassword('test1234test')
    clearAiSessionPassword()
    expect(getAiSessionPassword()).toBe('')
  })
})
