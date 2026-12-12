import { describe, expect, it } from 'vitest'
import { adaptQuality, codecFromAnnexB, keyInput, mouseInput, parseSignalingAddr, wheelInput } from './desktopSession'

describe('随身桌面桌面主控会话', () => {
  it('SPS 拼 codec 串', () => {
    // Annex B: SPS NAL(0x67) profile 0x64 compat 0x00 level 0x28
    const frame = new Uint8Array([0, 0, 0, 1, 0x67, 0x64, 0x00, 0x28, 0xac, 0, 0, 0, 1, 0x65, 0x88])
    expect(codecFromAnnexB(frame)).toBe('avc1.640028')
    expect(codecFromAnnexB(new Uint8Array([0, 0, 0, 1, 0x65, 0x88]))).toBeNull()
  })

  it('鼠标输入归一化坐标钳制', () => {
    const v = JSON.parse(mouseInput('click', 1.4, -0.2, 'right'))
    expect(v).toMatchObject({ type: 'input', kind: 'mouse', action: 'click', x: 1, y: 0, button: 'right' })
  })

  it('键盘映射：特殊键/单字符/其余忽略', () => {
    expect(JSON.parse(keyInput('Enter')!)).toMatchObject({ kind: 'key', key: 'return' })
    expect(JSON.parse(keyInput('a')!)).toMatchObject({ kind: 'text', text: 'a' })
    expect(JSON.parse(keyInput('F5')!)).toMatchObject({ kind: 'key', key: 'f5' })
    expect(keyInput('Shift')).toBeNull()
  })

  it('组合键与滚轮映射（617）', () => {
    expect(JSON.parse(keyInput('c', { meta: true })!)).toMatchObject({ kind: 'key', key: 'c', mods: ['cmd'] })
    expect(JSON.parse(keyInput('Tab', { meta: true })!)).toMatchObject({ kind: 'key', key: 'tab', mods: ['cmd'] })
    expect(JSON.parse(keyInput('A', { shift: true })!)).toMatchObject({ kind: 'text', text: 'A' })
    expect(keyInput('Meta', { meta: true })).toBeNull()
    expect(JSON.parse(wheelInput(0.5, 0.5, 0, 9999))).toMatchObject({ kind: 'wheel', dy: 600 })
  })

  it('画质自适应升降档（617）', () => {
    expect(adaptQuality(2, 10, 0)).toBe(1)
    expect(adaptQuality(2, 30, 9)).toBe(1)
    expect(adaptQuality(1, 24, 0)).toBe(2)
    expect(adaptQuality(0, 5, 9)).toBe(0)
    expect(adaptQuality(3, 45, 0)).toBe(3)
  })

  it('信令地址校验', () => {
    expect(parseSignalingAddr({ addr: '192.168.1.10:18923' })).toBe('192.168.1.10:18923')
    expect(parseSignalingAddr({ addr: 'evil.example.com:18923' })).toBeNull()
    expect(parseSignalingAddr(null)).toBeNull()
    expect(parseSignalingAddr({})).toBeNull()
  })
})
