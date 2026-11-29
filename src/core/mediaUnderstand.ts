// 附件理解管线（v0.1.542）：让视频/音频附件真正进 AI 上下文。
// 此前视频/音频附件能选不能懂——发送时只有文件名占位。本模块：
// - 视频：前端 <video> + canvas 抽帧（不依赖本机装任何工具，全端同一路径），
//   帧作为图片走既有多模态发送路径；抽帧失败如实标注原因、回落文件名占位。
// - 音频：转写走已有能力——优先账户体系里已接入的转写端点（硅基流动
//   SenseVoice / GLM ASR，OpenAI 兼容 /audio/transcriptions），其次语音配置
//   里的百炼 ASR（asr.ts）。不新接平台、不新增 Key、不在本机跑转写模型
//   （M1 8GB 约束：抽帧只做解码取帧，转写一律云端）。
// 本模块只负责「准备」：产出帧图片、上下文字块与要给用户的提示文案，
// 发送口径（callByCategory/providerCall/streamChat）一概不改。

import type { Account } from './types'
import type { PickedAttachment } from './attachments'
import { cloudAsrConfigured, transcribeWithDashScope } from './asr'
import { callTranscribe } from './providerCall'

export function isVideoAttachment(a: PickedAttachment): boolean {
  return a.mime.startsWith('video/') || a.kind === 'video'
}

export function isAudioAttachment(a: PickedAttachment): boolean {
  return a.mime.startsWith('audio/')
}

/** 抽帧数：短视频（<10s）4 帧，随时长递增、封顶 8 帧 */
export function planFrameCount(durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 4
  if (durationSec < 10) return 4
  if (durationSec < 30) return 5
  if (durationSec < 60) return 6
  if (durationSec < 120) return 7
  return 8
}

/** 抽帧时刻：时长内均匀分布，两端内缩半格，避免取到首帧黑屏/尾帧结束帧 */
export function frameTimes(durationSec: number, n: number): number[] {
  if (!Number.isFinite(durationSec) || durationSec <= 0 || n <= 0) return []
  return Array.from({ length: n }, (_, i) => (durationSec * (i + 0.5)) / n)
}

/** 单帧最长边：与图片附件同一量级，控制多模态请求体积 */
const FRAME_MAX_EDGE = 1280

function base64ToBlob(base64: string, mime: string): Blob {
  const bin = atob(base64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime || 'application/octet-stream' })
}

function waitEvent(target: HTMLVideoElement, ok: string, err: string, ms: number, what: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error(`${what}超时`)) }, ms)
    const onOk = () => { cleanup(); resolve() }
    const onErr = () => { cleanup(); reject(new Error(`${what}失败`)) }
    const cleanup = () => {
      clearTimeout(timer)
      target.removeEventListener(ok, onOk)
      target.removeEventListener(err, onErr)
    }
    target.addEventListener(ok, onOk)
    target.addEventListener(err, onErr)
  })
}

/**
 * 从视频附件抽帧，返回 JPEG data URL 列表。
 * 解码失败/格式不支持时抛 Error（人话原因），调用方回落占位、消息照常发送。
 */
export async function extractVideoFrames(a: PickedAttachment): Promise<{ frames: string[]; duration: number }> {
  if (typeof document === 'undefined') throw new Error('当前环境不支持视频抽帧')
  const url = URL.createObjectURL(base64ToBlob(a.base64, a.mime))
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.src = url
  try {
    await waitEvent(video, 'loadedmetadata', 'error', 20000, '读取视频信息')
    // 部分 WebM（录制流）metadata 里 duration 为 Infinity：seek 到极大值逼浏览器算出真实时长
    if (!Number.isFinite(video.duration) || video.duration <= 0) {
      const onDur = new Promise<void>(resolve => {
        const h = () => { video.removeEventListener('durationchange', h); resolve() }
        video.addEventListener('durationchange', h)
        setTimeout(resolve, 3000)
      })
      try { video.currentTime = Number.MAX_SAFE_INTEGER } catch { /* 忽略，走兜底 */ }
      await onDur
    }
    const duration = video.duration
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('读不到视频时长（文件可能已损坏）')
    if (!video.videoWidth || !video.videoHeight) throw new Error('视频解码失败（格式不受支持）')
    const scale = Math.min(1, FRAME_MAX_EDGE / Math.max(video.videoWidth, video.videoHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(2, Math.round(video.videoWidth * scale))
    canvas.height = Math.max(2, Math.round(video.videoHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('当前环境不支持视频抽帧')
    const frames: string[] = []
    for (const t of frameTimes(duration, planFrameCount(duration))) {
      const seeked = waitEvent(video, 'seeked', 'error', 10000, '视频抽帧')
      video.currentTime = Math.min(t, Math.max(0, duration - 0.05))
      await seeked
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
      frames.push(canvas.toDataURL('image/jpeg', 0.82))
    }
    if (!frames.length) throw new Error('视频抽帧失败（未取到任何帧）')
    return { frames, duration }
  } catch (e) {
    if (e instanceof Error && /视频|抽帧/.test(e.message)) throw e
    throw new Error(`视频解码失败（格式不受支持）：${(e as Error)?.message ?? e}`)
  } finally {
    video.removeAttribute('src')
    try { video.load() } catch { /* 忽略 */ }
    URL.revokeObjectURL(url)
  }
}

// ---------- 音频转写 ----------

/** 账户体系里可作转写后端的平台（已接入、OpenAI 兼容转写端点）→ 转写模型 */
export const ASR_ACCOUNT_MODELS: Record<string, string> = {
  siliconflow: 'FunAudioLLM/SenseVoiceSmall',
  glm: 'glm-asr-2512',
}

export interface TranscribeDeps {
  accounts: Account[]
  /** 解密账户 Key；保险箱未解锁/解密失败返回 null（该路线视为不可用，不报错） */
  resolveKey: (acct: Account) => Promise<string | null>
  /** 以下两项仅供测试注入，生产走 asr.ts */
  dashScopeConfigured?: () => boolean
  dashScopeTranscribe?: (audioDataUrl: string) => Promise<string>
}

export type TranscribeOutcome =
  | { kind: 'ok'; text: string; via: string }
  | { kind: 'unavailable' }
  | { kind: 'error'; error: string }

/**
 * 音频附件转写：按「账户转写端点 → 百炼语音配置」顺序找可用路线。
 * 前置条件不满足（无账户/未解锁/未配置）静默跳过；真正发起请求后失败
 * 记下真实原因继续试下一条；全部试完仍失败回最后一个真实原因。
 * 一条路线都没试成 → unavailable（调用方提示「没有可用的转写账户」）。
 */
export async function transcribeAudioAttachment(a: PickedAttachment, deps: TranscribeDeps): Promise<TranscribeOutcome> {
  let lastError = ''
  let attempted = false
  const asrAccounts = deps.accounts.filter(acct => !!ASR_ACCOUNT_MODELS[acct.providerId] && !!acct.encryptedKey)
  for (const acct of asrAccounts) {
    const key = await deps.resolveKey(acct).catch(() => null)
    if (!key) continue
    attempted = true
    try {
      const text = await callTranscribe(acct, key, a, ASR_ACCOUNT_MODELS[acct.providerId])
      if (text.trim()) return { kind: 'ok', text: text.trim(), via: acct.label }
      lastError = '转写接口未返回文本'
    } catch (e) {
      lastError = (e as Error)?.message ?? String(e)
    }
  }
  const dsConfigured = (deps.dashScopeConfigured ?? cloudAsrConfigured)()
  if (dsConfigured) {
    attempted = true
    try {
      const text = await (deps.dashScopeTranscribe ?? transcribeWithDashScope)(a.dataUrl)
      if (text.trim()) return { kind: 'ok', text: text.trim(), via: '百炼语音识别' }
      lastError = '转写接口未返回文本'
    } catch (e) {
      lastError = (e as Error)?.message ?? String(e)
    }
  }
  if (!attempted) return { kind: 'unavailable' }
  return { kind: 'error', error: lastError || '转写失败' }
}

/** 转写正文封顶：与文档解析同一 12000 字口径 */
export function capTranscriptText(text: string): string {
  return text.length > 12000 ? `${text.slice(0, 12000)}\n…（内容过长，已截断）` : text
}

// ---------- 发送前准备（AIView 调用） ----------

export interface PreparedMedia {
  /** 抽出的视频帧（data URL），并入本条消息的图片列表 */
  frames: string[]
  /** 追加进 aiText 的上下文字块（视频标注/音频转写/失败标注） */
  blocks: string[]
  /** 要给用户看的非阻塞提示（notify） */
  notices: string[]
  /** 成功抽帧的视频数（供调用方判断是否要提示「当前模型非视觉」） */
  framedVideos: number
}

/**
 * 处理附件里的视频/音频：视频抽帧、音频转写。
 * 单个附件失败只影响它自己：块里如实标注、消息照常发送，绝不整条拦截。
 */
export async function prepareMediaAttachments(attachments: PickedAttachment[], deps: TranscribeDeps): Promise<PreparedMedia> {
  const out: PreparedMedia = { frames: [], blocks: [], notices: [], framedVideos: 0 }
  for (const a of attachments) {
    if (isVideoAttachment(a)) {
      try {
        const { frames } = await extractVideoFrames(a)
        out.frames.push(...frames)
        out.framedVideos += 1
        out.blocks.push(`----- 视频附件：${a.name}（已抽 ${frames.length} 帧作为图片发送） -----`)
        out.notices.push(`视频「${a.name}」已抽 ${frames.length} 帧发送`)
      } catch (e) {
        const reason = (e as Error)?.message ?? String(e)
        out.blocks.push(`----- 视频附件：${a.name} -----\n（视频抽帧失败：${reason}，AI 只能看到文件名）`)
        out.notices.push(`视频「${a.name}」抽帧失败：${reason}，已按文件名发送`)
      }
    } else if (isAudioAttachment(a)) {
      const r = await transcribeAudioAttachment(a, deps)
      if (r.kind === 'ok') {
        out.blocks.push(`[音频转写:${a.name}] ${capTranscriptText(r.text)}`)
        out.notices.push(`音频「${a.name}」已转写为文字发送`)
      } else if (r.kind === 'unavailable') {
        out.blocks.push(`[音频附件:${a.name}]（没有可用的转写账户，未能转写，AI 只能看到文件名）`)
        out.notices.push('没有可用的转写账户，已按文件名发送')
      } else {
        out.blocks.push(`[音频附件:${a.name}]（音频转写失败：${r.error}，AI 只能看到文件名）`)
        out.notices.push(`音频「${a.name}」转写失败：${r.error}，已按文件名发送`)
      }
    }
  }
  return out
}
