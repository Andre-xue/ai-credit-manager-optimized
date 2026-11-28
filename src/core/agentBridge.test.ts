import { describe, it, expect } from 'vitest'
import { splitAgySetupError } from './agentBridge'

// v0.1.528：setup 失败文案拆分（人话常驻 + 系统原话折叠），与 Rust 报错格式配对
describe('splitAgySetupError', () => {
  it('按「系统原话」标记拆成人话与原话两段', () => {
    const msg = '钥匙串没有建成，这个账户没有添加成功。本次新建的条目目录与密码文件已自动清理，不会留下半成品。请稍后重新添加这个账户；若反复出现，请把这条报错发给开发者\n系统原话：\n建钥匙串：Swift 小助手直建失败：OSStatus -25299：errSecDuplicateKeychain'
    const { head, raw } = splitAgySetupError(msg)
    expect(head).toContain('没有添加成功')
    expect(head).toContain('已自动清理')
    expect(head).not.toContain('系统原话')
    expect(raw).toContain('OSStatus -25299')
    expect(raw).toContain('建钥匙串')
  })

  it('没有系统原话标记时整段都是人话、无 raw', () => {
    const { head, raw } = splitAgySetupError('仅桌面端可用')
    expect(head).toBe('仅桌面端可用')
    expect(raw).toBeUndefined()
  })

  it('原话为空白时不给 raw（不显示空的展开区）', () => {
    const { head, raw } = splitAgySetupError('人话部分\n系统原话：\n   ')
    expect(head).toBe('人话部分')
    expect(raw).toBeUndefined()
  })
})
