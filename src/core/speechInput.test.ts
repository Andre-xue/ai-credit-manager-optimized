import { describe, it, expect } from 'vitest'
import { speechCloudAvailable, joinDictationText, type SpeechCloudDeps } from './speechInput'
import type { Account } from './types'

// 测试环境无语音配置落盘 → cloudAsrConfigured() 恒 false，
// 以下用例验的全是「账户转写端点」这条 558 新接的判定路径。
const depsWith = (accounts: Array<Partial<Account>>): SpeechCloudDeps => ({
  accounts: accounts as Account[],
  resolveKey: async () => 'k',
})

describe('v0.1.558（②）：speechCloudAvailable 云端听写可用性', () => {
  it('不传 deps 且百炼未配置 → 不可用（保持旧行为下限）', () => {
    expect(speechCloudAvailable()).toBe(false)
    expect(speechCloudAvailable(undefined)).toBe(false)
  })

  it('有硅基流动账户且存了 Key → 可用（SenseVoice 端点）', () => {
    expect(speechCloudAvailable(depsWith([{ providerId: 'siliconflow', encryptedKey: 'enc' }]))).toBe(true)
  })

  it('有 GLM 账户且存了 Key → 可用（glm-asr 端点）', () => {
    expect(speechCloudAvailable(depsWith([{ providerId: 'glm', encryptedKey: 'enc' }]))).toBe(true)
  })

  it('账户没存 Key（encryptedKey 为空）→ 不可用，不许假报能转写', () => {
    expect(speechCloudAvailable(depsWith([{ providerId: 'siliconflow', encryptedKey: '' }]))).toBe(false)
    expect(speechCloudAvailable(depsWith([{ providerId: 'siliconflow' }]))).toBe(false)
  })

  it('只有不支持转写端点的平台账户 → 不可用', () => {
    expect(speechCloudAvailable(depsWith([
      { providerId: 'deepseek', encryptedKey: 'enc' },
      { providerId: 'kimi', encryptedKey: 'enc' },
    ]))).toBe(false)
  })

  it('混合账户里有一个可用即算可用', () => {
    expect(speechCloudAvailable(depsWith([
      { providerId: 'deepseek', encryptedKey: 'enc' },
      { providerId: 'glm', encryptedKey: 'enc' },
    ]))).toBe(true)
  })
})

describe('joinDictationText 听写并入（既有口径回归）', () => {
  it('空底直接用新文本；中文标点后不加空格；英文词间补空格', () => {
    expect(joinDictationText('', '你好')).toBe('你好')
    expect(joinDictationText('你好，', '世界')).toBe('你好，世界')
    expect(joinDictationText('hello', 'world')).toBe('hello world')
  })
})
