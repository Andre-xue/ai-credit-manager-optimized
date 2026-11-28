import { describe, it, expect } from 'vitest'
import { makeVisionCode, visionReplyProvesReading, visionChallengePrompt, VISION_CODE_LENGTH } from './visionProbe'

describe('视觉真读图校验（v0.1.531）', () => {
  it('验证码：定长、只用易认字符集（无 0/O/1/l/I）', () => {
    for (let i = 0; i < 50; i++) {
      const code = makeVisionCode()
      expect(code).toHaveLength(VISION_CODE_LENGTH)
      expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]+$/)
    }
    // 注入确定性 random：全 0 → 全取字符集首字
    expect(makeVisionCode(() => 0)).toBe('A'.repeat(VISION_CODE_LENGTH))
  })
  it('复述校验：完整复述（可带前后缀/标点/小写）才算真读图', () => {
    expect(visionReplyProvesReading('K7PX2', 'K7PX2')).toBe(true)
    expect(visionReplyProvesReading('验证码是：k7px2', 'K7PX2')).toBe(true)
    expect(visionReplyProvesReading('K7 PX2', 'K7PX2')).toBe(true)
  })
  it('复述校验：答不出/只对部分/答别的 → 不算读图（防蒙对与忽略图片的假成功）', () => {
    expect(visionReplyProvesReading('我看不到图片', 'K7PX2')).toBe(false)
    expect(visionReplyProvesReading('K7PX', 'K7PX2')).toBe(false)
    expect(visionReplyProvesReading('AB3D9', 'K7PX2')).toBe(false)
    expect(visionReplyProvesReading('', 'K7PX2')).toBe(false)
    expect(visionReplyProvesReading(null, 'K7PX2')).toBe(false)
    expect(visionReplyProvesReading('K7PX2', '')).toBe(false)
  })
  it('校验提问只要求复述验证码本身', () => {
    expect(visionChallengePrompt('K7PX2')).toContain('只回复那串验证码')
  })
})
