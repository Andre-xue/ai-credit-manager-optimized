import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

vi.mock('./edgeTts', () => ({
  getEdgeVoiceId: () => 'zh-CN-XiaoxiaoNeural',
  synthesizeEdgeMp3: vi.fn(),
}))

import { splitSpeechChunks, speakResultAloud, stopResultAloud, isResultAloudActive } from './resultReadAloud'
import { synthesizeEdgeMp3 } from './edgeTts'

const synth = synthesizeEdgeMp3 as unknown as ReturnType<typeof vi.fn>

/** 可控的假 Audio：play 后挂起，由测试手动 emitEnded 推进 */
class FakeAudio {
  static instances: FakeAudio[] = []
  src = ''
  paused = false
  private listeners = new Map<string, Array<() => void>>()
  constructor() { FakeAudio.instances.push(this) }
  addEventListener(type: string, fn: () => void) {
    const arr = this.listeners.get(type) ?? []
    arr.push(fn)
    this.listeners.set(type, arr)
  }
  removeEventListener() { /* 测试不需要 */ }
  play() { return Promise.resolve() }
  pause() { this.paused = true }
  emitEnded() { for (const fn of this.listeners.get('ended') ?? []) fn() }
}

const flush = async (rounds = 6) => { for (let i = 0; i < rounds; i++) await new Promise(r => setTimeout(r, 0)) }

describe('splitSpeechChunks 朗读分片', () => {
  it('空文本返回空数组', () => {
    expect(splitSpeechChunks('')).toEqual([])
    expect(splitSpeechChunks('   ')).toEqual([])
  })

  it('短文本单片', () => {
    expect(splitSpeechChunks('你好，这是一个结果。')).toEqual(['你好，这是一个结果。'])
  })

  it('多句短句合并成一片（不超上限）', () => {
    const out = splitSpeechChunks('第一句。第二句！第三句？', 180)
    expect(out).toEqual(['第一句。第二句！第三句？'])
  })

  it('多句累计超上限时按句分片且每片不超长', () => {
    const one = '这是一个比较长的句子用来占位凑长度。' // 18 字
    const text = one.repeat(8)
    const out = splitSpeechChunks(text, 40)
    expect(out.length).toBeGreaterThan(1)
    for (const c of out) expect(c.length).toBeLessThanOrEqual(40)
    expect(out.join('')).toBe(text)
  })

  it('无标点长串硬切且内容不丢', () => {
    const text = 'a'.repeat(500)
    const out = splitSpeechChunks(text, 180)
    expect(out.map(c => c.length)).toEqual([180, 180, 140])
    expect(out.join('')).toBe(text)
  })

  it('超长句在弱标点处切开', () => {
    const text = '甲'.repeat(100) + '，' + '乙'.repeat(100) + '。'
    const out = splitSpeechChunks(text, 120)
    expect(out.length).toBe(2)
    expect(out[0].endsWith('，')).toBe(true)
    expect(out.join('')).toBe(text)
  })
})

describe('speakResultAloud 播放状态机', () => {
  beforeEach(() => {
    FakeAudio.instances = []
    synth.mockReset()
    synth.mockResolvedValue(new ArrayBuffer(8))
    vi.stubGlobal('Audio', FakeAudio)
  })
  afterEach(() => {
    stopResultAloud()
    vi.unstubAllGlobals()
  })

  it('播完自动回调 end 并复位，合成走 Edge 音色', async () => {
    const states: string[] = []
    const p = speakResultAloud('任务完成了。', s => states.push(s))
    await flush()
    expect(synth).toHaveBeenCalledTimes(1)
    expect(synth.mock.calls[0][0]).toContain('任务完成了')
    expect(synth.mock.calls[0][1]).toBe('zh-CN-XiaoxiaoNeural')
    expect(states).toEqual(['start'])
    expect(isResultAloudActive()).toBe(true)
    FakeAudio.instances[0].emitEnded()
    await p
    expect(states).toEqual(['start', 'end'])
    expect(isResultAloudActive()).toBe(false)
  })

  it('多片顺序播放：前一片播完才合成下一片', async () => {
    const text = '第一句结果。' + '第二句结果。'.repeat(1) + '第' + '三'.repeat(200) + '句。'
    const p = speakResultAloud(text, () => {})
    await flush()
    expect(synth).toHaveBeenCalledTimes(1)
    FakeAudio.instances[0].emitEnded()
    await flush()
    expect(synth).toHaveBeenCalledTimes(2)
    // 停掉收尾，避免悬挂
    stopResultAloud()
    await p
  })

  it('播放中 stop：静默结束、不再合成下一片、不回调 end', async () => {
    const states: string[] = []
    const longText = '结果一。' + '果'.repeat(300) + '。'
    const p = speakResultAloud(longText, s => states.push(s))
    await flush()
    expect(states).toEqual(['start'])
    stopResultAloud()
    await p
    await flush()
    expect(synth).toHaveBeenCalledTimes(1)
    expect(states).toEqual(['start'])
    expect(isResultAloudActive()).toBe(false)
    expect(FakeAudio.instances[0].paused).toBe(true)
  })

  it('合成失败回调 error 并带原因', async () => {
    synth.mockRejectedValue(new Error('Edge 音色连接失败（网络不通或微软接口变更）'))
    const states: Array<[string, string?]> = []
    await speakResultAloud('有内容。', (s, m) => states.push([s, m]))
    expect(states).toEqual([['error', 'Edge 音色连接失败（网络不通或微软接口变更）']])
    expect(isResultAloudActive()).toBe(false)
  })

  it('空内容直接 error、不调合成', async () => {
    const states: Array<[string, string?]> = []
    await speakResultAloud('**', (s, m) => states.push([s, m]))
    expect(states).toEqual([['error', '没有可朗读的内容']])
    expect(synth).not.toHaveBeenCalled()
  })
})

describe('v0.1.558（⑤）：朗读通道——经 Mac 合成优先、失败明示回落本机', () => {
  beforeEach(() => {
    FakeAudio.instances = []
    synth.mockReset()
    synth.mockResolvedValue(new ArrayBuffer(8))
    vi.stubGlobal('Audio', FakeAudio)
  })
  afterEach(() => {
    stopResultAloud()
    vi.unstubAllGlobals()
  })

  it('注入 synthesize 成功：走它合成、onChannel 报 mac、不碰默认直连', async () => {
    const remoteSynth = vi.fn(async () => new ArrayBuffer(8))
    const channels: string[] = []
    const states: string[] = []
    const p = speakResultAloud('任务完成了。', s => states.push(s), {
      synthesize: remoteSynth,
      onChannel: ch => channels.push(ch),
    })
    await flush()
    expect(remoteSynth).toHaveBeenCalledTimes(1)
    expect(synth).not.toHaveBeenCalled() // 默认 synthesizeEdgeMp3 不该被调
    FakeAudio.instances[0].emitEnded()
    await p
    expect(channels).toEqual(['mac'])
    expect(states).toEqual(['start', 'end'])
  })

  it('Mac 合成失败 + 有本机兜底：onChannel 带原因报 local、本机逐片读完回调 end', async () => {
    const remoteSynth = vi.fn(async () => { throw new Error('Mac 不可达') })
    const localSpeak = vi.fn(async (_text: string) => {})
    const channels: Array<[string, string?]> = []
    const states: string[] = []
    await speakResultAloud('任务完成了。', s => states.push(s), {
      synthesize: remoteSynth,
      localSpeak,
      localStop: () => {},
      onChannel: (ch, reason) => channels.push([ch, reason]),
    })
    expect(channels).toEqual([['local', 'Mac 不可达']])
    expect(localSpeak).toHaveBeenCalledTimes(1)
    expect(localSpeak.mock.calls[0][0]).toContain('任务完成了')
    expect(states).toEqual(['start', 'end'])
    expect(isResultAloudActive()).toBe(false)
  })

  it('Mac 合成失败 + 无本机兜底：如实 error，不假装切换', async () => {
    const remoteSynth = vi.fn(async () => { throw new Error('Mac 合成炸了') })
    const channels: string[] = []
    const states: Array<[string, string?]> = []
    await speakResultAloud('有内容。', (s, m) => states.push([s, m]), {
      synthesize: remoteSynth,
      onChannel: ch => channels.push(ch),
    })
    expect(channels).toEqual([])
    expect(states).toEqual([['error', 'Mac 合成炸了']])
  })

  it('本机朗读进行中 stop：localStop 被连带调用', async () => {
    const remoteSynth = vi.fn(async () => { throw new Error('连不上') })
    let releaseLocal: (() => void) | null = null
    const localSpeak = vi.fn(() => new Promise<void>(res => { releaseLocal = res }))
    const localStop = vi.fn(() => { releaseLocal?.() })
    const p = speakResultAloud('任务完成了。', () => {}, {
      synthesize: remoteSynth, localSpeak, localStop,
    })
    await flush()
    expect(localSpeak).toHaveBeenCalledTimes(1)
    stopResultAloud()
    expect(localStop).toHaveBeenCalledTimes(1)
    await p
    expect(isResultAloudActive()).toBe(false)
  })
})
