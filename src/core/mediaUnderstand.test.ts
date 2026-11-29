import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Account } from './types'
import type { PickedAttachment } from './attachments'

vi.mock('./providerCall', () => ({ callTranscribe: vi.fn() }))
vi.mock('./asr', () => ({
  cloudAsrConfigured: () => false,
  transcribeWithDashScope: async () => '',
}))

import {
  isVideoAttachment, isAudioAttachment, planFrameCount, frameTimes,
  capTranscriptText, transcribeAudioAttachment, prepareMediaAttachments,
  type TranscribeDeps,
} from './mediaUnderstand'
import { callTranscribe } from './providerCall'

const mockTranscribe = vi.mocked(callTranscribe)

const att = (name: string, mime: string, kind: PickedAttachment['kind'] = 'file'): PickedAttachment => ({
  name, mime, size: 100, dataUrl: `data:${mime};base64,QUJD`, base64: 'QUJD', kind,
})

const acct = (providerId: string, label = providerId): Account => ({
  id: `a-${providerId}`, providerId, label, mode: 'api',
  encryptedKey: 'enc', apiUrl: 'https://example.com/v1', createdAt: '1', updatedAt: '1',
})

const deps = (over: Partial<TranscribeDeps> = {}): TranscribeDeps => ({
  accounts: [],
  resolveKey: async () => 'KEY',
  dashScopeConfigured: () => false,
  dashScopeTranscribe: async () => '',
  ...over,
})

beforeEach(() => { mockTranscribe.mockReset() })

describe('媒体附件识别', () => {
  it('按 mime 识别视频/音频', () => {
    expect(isVideoAttachment(att('a.mp4', 'video/mp4'))).toBe(true)
    expect(isVideoAttachment(att('a.webm', 'video/webm'))).toBe(true)
    expect(isVideoAttachment(att('a.mp3', 'audio/mpeg'))).toBe(false)
    expect(isAudioAttachment(att('a.mp3', 'audio/mpeg'))).toBe(true)
    expect(isAudioAttachment(att('a.m4a', 'audio/mp4'))).toBe(true)
    expect(isAudioAttachment(att('a.png', 'image/png'))).toBe(false)
  })
})

describe('抽帧计划', () => {
  it('短视频 4 帧、随时长递增、封顶 8 帧', () => {
    expect(planFrameCount(3)).toBe(4)
    expect(planFrameCount(9.9)).toBe(4)
    expect(planFrameCount(10)).toBe(5)
    expect(planFrameCount(29)).toBe(5)
    expect(planFrameCount(30)).toBe(6)
    expect(planFrameCount(60)).toBe(7)
    expect(planFrameCount(119)).toBe(7)
    expect(planFrameCount(120)).toBe(8)
    expect(planFrameCount(3600)).toBe(8)
  })
  it('时长异常回落 4 帧', () => {
    expect(planFrameCount(0)).toBe(4)
    expect(planFrameCount(NaN)).toBe(4)
    expect(planFrameCount(Infinity)).toBe(4)
  })
  it('抽帧时刻均匀分布且两端内缩', () => {
    expect(frameTimes(8, 4)).toEqual([1, 3, 5, 7])
    const ts = frameTimes(100, 8)
    expect(ts.length).toBe(8)
    expect(ts.every(t => t > 0 && t < 100)).toBe(true)
    expect(frameTimes(0, 4)).toEqual([])
    expect(frameTimes(NaN, 4)).toEqual([])
  })
})

describe('转写正文封顶', () => {
  it('12000 字以内原样、超长截断并标注', () => {
    expect(capTranscriptText('短文本')).toBe('短文本')
    const long = '字'.repeat(12001)
    const capped = capTranscriptText(long)
    expect(capped.startsWith('字'.repeat(12000))).toBe(true)
    expect(capped).toContain('已截断')
  })
})

describe('音频转写路线', () => {
  it('无账户、无百炼配置 → unavailable（不假装转写）', async () => {
    const r = await transcribeAudioAttachment(att('a.mp3', 'audio/mpeg'), deps())
    expect(r.kind).toBe('unavailable')
    expect(mockTranscribe).not.toHaveBeenCalled()
  })
  it('硅基流动账户可用 → 走账户转写端点、带 SenseVoice 模型', async () => {
    mockTranscribe.mockResolvedValue('你好，这是录音')
    const r = await transcribeAudioAttachment(att('a.mp3', 'audio/mpeg'), deps({ accounts: [acct('siliconflow', '硅基流动')] }))
    expect(r).toEqual({ kind: 'ok', text: '你好，这是录音', via: '硅基流动' })
    expect(mockTranscribe).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'siliconflow' }), 'KEY', expect.anything(), 'FunAudioLLM/SenseVoiceSmall')
  })
  it('保险箱未解锁（resolveKey 返回 null）→ 跳过账户路线、回落百炼', async () => {
    const r = await transcribeAudioAttachment(att('a.mp3', 'audio/mpeg'), deps({
      accounts: [acct('siliconflow')],
      resolveKey: async () => null,
      dashScopeConfigured: () => true,
      dashScopeTranscribe: async () => '百炼转写结果',
    }))
    expect(r).toEqual({ kind: 'ok', text: '百炼转写结果', via: '百炼语音识别' })
    expect(mockTranscribe).not.toHaveBeenCalled()
  })
  it('账户路线报错 → 透出真实原因（不吞成泛化文案）', async () => {
    mockTranscribe.mockRejectedValue(new Error('接口返回 401：[InvalidApiKey] bad key'))
    const r = await transcribeAudioAttachment(att('a.mp3', 'audio/mpeg'), deps({ accounts: [acct('siliconflow')] }))
    expect(r.kind).toBe('error')
    if (r.kind === 'error') expect(r.error).toContain('InvalidApiKey')
  })
  it('非转写平台账户不参与（deepseek 账户被忽略）', async () => {
    const r = await transcribeAudioAttachment(att('a.mp3', 'audio/mpeg'), deps({ accounts: [acct('deepseek')] }))
    expect(r.kind).toBe('unavailable')
    expect(mockTranscribe).not.toHaveBeenCalled()
  })
})

describe('prepareMediaAttachments', () => {
  it('音频转写成功 → 块带 [音频转写:文件名] 标注、提示已转写', async () => {
    mockTranscribe.mockResolvedValue('开会内容摘要')
    const out = await prepareMediaAttachments([att('录音.mp3', 'audio/mpeg')], deps({ accounts: [acct('siliconflow')] }))
    expect(out.blocks).toEqual(['[音频转写:录音.mp3] 开会内容摘要'])
    expect(out.notices.some(n => n.includes('已转写为文字发送'))).toBe(true)
    expect(out.frames).toEqual([])
  })
  it('无转写账户 → 块如实标注未转写、提示「没有可用的转写账户，已按文件名发送」', async () => {
    const out = await prepareMediaAttachments([att('录音.mp3', 'audio/mpeg')], deps())
    expect(out.blocks[0]).toContain('没有可用的转写账户')
    expect(out.notices).toContain('没有可用的转写账户，已按文件名发送')
  })
  it('视频抽帧失败（node 环境无 document）→ 回落占位块、不抛错', async () => {
    const out = await prepareMediaAttachments([att('片.mp4', 'video/mp4')], deps())
    expect(out.framedVideos).toBe(0)
    expect(out.blocks[0]).toContain('视频抽帧失败')
    expect(out.blocks[0]).toContain('AI 只能看到文件名')
    expect(out.notices[0]).toContain('已按文件名发送')
  })
  it('图片/文本附件不被本管线处理', async () => {
    const out = await prepareMediaAttachments([att('图.png', 'image/png'), att('文.txt', 'text/plain')], deps())
    expect(out.blocks).toEqual([])
    expect(out.frames).toEqual([])
  })
})
