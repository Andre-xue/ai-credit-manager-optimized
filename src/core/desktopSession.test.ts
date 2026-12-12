import { describe, expect, it } from 'vitest'
import { codecFromAnnexB, keyInput, mouseInput, parseSignalingAddr } from './desktopSession'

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
    expect(keyInput('F5')).toBeNull()
    expect(keyInput('Shift')).toBeNull()
  })

  it('信令地址校验', () => {
    expect(parseSignalingAddr({ addr: '192.168.1.10:18923' })).toBe('192.168.1.10:18923')
    expect(parseSignalingAddr({ addr: 'evil.example.com:18923' })).toBeNull()
    expect(parseSignalingAddr(null)).toBeNull()
    expect(parseSignalingAddr({})).toBeNull()
  })
})
