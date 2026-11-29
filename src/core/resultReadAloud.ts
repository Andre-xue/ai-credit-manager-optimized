// 远程任务结果朗读（v0.1.555，手机端远控）：只走 Edge 免费音色（微软云端
// 合成、无需 Key、不花钱），点「朗读」才播、再点停；长结果按句分片顺序
// 合成播放，播完自动结束并回调复位。绝不自动外放，绝不走克隆/付费音色——
// 与语音配置里选的 Edge 音色（getEdgeVoiceId）共用同一选择。
//
// v0.1.558 换路：安卓 WebView 直连微软 WSS 已实证不可靠（同协议在 Mac
// 桌面 Rust 路径试听正常），手机朗读改为优先经已配对 Mac 合成（远程
// tts.synthesize → Rust edge_tts_synthesize）后本地播放；Mac 不可达/
// 合成失败时，经 onChannel 明示后回落手机本机 TTS（原生插件），UI 显示
// 实际通道，绝不静默降档。不传 options 时保持旧行为（本机直连合成）。
import { getEdgeVoiceId, synthesizeEdgeMp3 } from './edgeTts'
import { cleanForSpeech } from './tts'

export type ReadAloudState = 'start' | 'end' | 'error'
export type ReadAloudOnState = (s: ReadAloudState, message?: string) => void

/** 朗读实际走的通道：mac = 经 Mac 合成 Edge 音色；local = 手机本机 TTS */
export type ReadAloudChannel = 'mac' | 'local'

export interface SpeakResultOptions {
  /** 经 Mac 合成取 mp3（远程通道注入）；缺省 = 本机直连 Edge 合成 */
  synthesize?: (text: string, voice: string) => Promise<ArrayBuffer>
  /** 本机 TTS 逐片朗读（原生插件注入）：说完一片 resolve 一片 */
  localSpeak?: (text: string) => Promise<void>
  /** 本机 TTS 停止（stopResultAloud 连带调用） */
  localStop?: () => void
  /** 通道明示：选定/切换通道时回调；回落本机时带失败原因，UI 必须显示 */
  onChannel?: (channel: ReadAloudChannel, fallbackReason?: string) => void
}

/**
 * 把清洗后的文本切成适合逐段合成的片段（纯函数）：先按句末标点分句，
 * 短句合并到接近上限、长句在弱标点处再切、无标点长串硬切。
 * 每片长度都不超过 maxLen，拼接各片（去空白）与原文（去空白）一致。
 */
export function splitSpeechChunks(text: string, maxLen = 180): string[] {
  const src = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!src) return []
  const sentences = src.match(/[^。！？；…]+[。！？；…]*/g) ?? [src]
  const chunks: string[] = []
  let cur = ''
  const flush = () => { if (cur.trim()) chunks.push(cur.trim()); cur = '' }
  for (const raw of sentences) {
    let s = raw.trim()
    if (!s) continue
    // 超长句：先落盘当前合并片，再在 maxLen 内找最后一个弱标点切口硬切成片
    while (s.length > maxLen) {
      flush()
      let cut = -1
      for (const p of ['，', '、', '：', ':', '；', ';', ' ']) {
        const i = s.lastIndexOf(p, maxLen)
        if (i > cut) cut = i
      }
      const at = cut > 0 ? cut + 1 : maxLen
      chunks.push(s.slice(0, at).trim())
      s = s.slice(at).trim()
    }
    if (!s) continue
    if ((cur + s).length > maxLen) flush()
    cur += s
  }
  flush()
  return chunks
}

interface ActiveRead {
  gen: number
  audio: HTMLAudioElement | null
  url: string | null
  finishChunk: (() => void) | null
}

let active: ActiveRead | null = null
let genCounter = 0
/** 本机 TTS 通道进行中时的停止钩子（stopResultAloud 连带停本机出声） */
let activeLocalStop: (() => void) | null = null

/** 停止当前朗读（再点一次「朗读」按钮、关掉结果、切换任务时调用） */
export function stopResultAloud(): void {
  genCounter++
  const stopLocal = activeLocalStop
  activeLocalStop = null
  stopLocal?.()
  const a = active
  active = null
  if (!a) return
  if (a.audio) { try { a.audio.pause() } catch { /* ignore */ } }
  if (a.url) { try { URL.revokeObjectURL(a.url) } catch { /* ignore */ } }
  a.finishChunk?.()
}

export function isResultAloudActive(): boolean { return active !== null }

/** 播放一片 mp3：onPlay 在真正开始出声时回调一次；播完 resolve，出错 reject，被停时由 stopResultAloud 提前 resolve */
function playChunk(mine: ActiveRead, buf: ArrayBuffer, onPlay: () => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false
    const done = (err?: Error) => {
      if (settled) return
      settled = true
      mine.finishChunk = null
      if (mine.url) { try { URL.revokeObjectURL(mine.url) } catch { /* ignore */ } mine.url = null }
      if (err) reject(err); else resolve()
    }
    mine.finishChunk = () => done()
    try {
      const url = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }))
      mine.url = url
      const audio = new Audio()
      mine.audio = audio
      audio.addEventListener('ended', () => done())
      audio.addEventListener('error', () => done(new Error('音频播放失败')))
      audio.src = url
      const p = audio.play()
      onPlay()
      if (p && typeof p.catch === 'function') p.catch(() => done(new Error('音频播放被系统拦截')))
    } catch (e) {
      done(e instanceof Error ? e : new Error(String(e)))
    }
  })
}

/**
 * 朗读一段文本（任务结果）：先停掉上一段，再清洗、分片、逐片合成播放。
 * onState：'start' 真正开始出声时一次；'end' 全部播完（自动复位用）；
 * 'error' 带人话原因。被 stopResultAloud 停掉时静默退出、不再回调。
 *
 * 通道（v0.1.558）：options.synthesize 在场时先走它（手机 = 经 Mac 合成）；
 * 在第一片出声之前失败且备有本机 TTS → 经 onChannel('local', 原因) 明示
 * 后整段改走本机朗读；已出声后失败不换嗓音，直接报错。options.onChannel
 * 回调实际通道供 UI 显示，不许静默降档。
 */
export async function speakResultAloud(rawText: string, onState: ReadAloudOnState, options?: SpeakResultOptions): Promise<void> {
  stopResultAloud()
  const gen = genCounter
  const chunks = splitSpeechChunks(cleanForSpeech(rawText ?? ''))
  if (!chunks.length) { onState('error', '没有可朗读的内容'); return }
  const mine: ActiveRead = { gen, audio: null, url: null, finishChunk: null }
  active = mine
  let started = false
  const synth = options?.synthesize ?? ((t: string, v: string) => synthesizeEdgeMp3(t, v))
  const runLocal = async (reason: string): Promise<void> => {
    options?.onChannel?.('local', reason)
    activeLocalStop = options?.localStop ?? null
    try {
      for (const chunk of chunks) {
        if (gen !== genCounter) return
        if (!started) { started = true; onState('start') }
        await options!.localSpeak!(chunk)
      }
      if (gen === genCounter) {
        if (active === mine) active = null
        if (activeLocalStop === (options?.localStop ?? null)) activeLocalStop = null
        onState('end')
      }
    } catch (e) {
      if (gen === genCounter) {
        if (active === mine) active = null
        onState('error', e instanceof Error ? e.message : String(e))
      }
    } finally {
      if (activeLocalStop === (options?.localStop ?? null)) activeLocalStop = null
    }
  }
  try {
    for (const chunk of chunks) {
      if (gen !== genCounter) return // 已被停或被新朗读取代：静默退出
      const buf = await synth(chunk, getEdgeVoiceId())
      if (gen !== genCounter) return
      await playChunk(mine, buf, () => {
        if (!started && gen === genCounter) {
          started = true
          if (options?.synthesize) options.onChannel?.('mac')
          onState('start')
        }
      })
    }
    if (gen === genCounter) {
      if (active === mine) active = null
      onState('end')
    }
  } catch (e) {
    if (gen !== genCounter) return
    const reason = e instanceof Error ? e.message : String(e)
    // 还没出声且有本机兜底 → 明示回落整段重读；否则如实报错
    if (!started && options?.localSpeak) { await runLocal(reason); return }
    if (active === mine) active = null
    onState('error', reason)
  }
}
