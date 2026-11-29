// 远程任务结果朗读（v0.1.555，手机端远控）：只走 Edge 免费音色（微软云端
// 合成、无需 Key、不花钱），点「朗读」才播、再点停；长结果按句分片顺序
// 合成播放，播完自动结束并回调复位。绝不自动外放，绝不走克隆/付费音色——
// 与语音配置里选的 Edge 音色（getEdgeVoiceId）共用同一选择。
import { getEdgeVoiceId, synthesizeEdgeMp3 } from './edgeTts'
import { cleanForSpeech } from './tts'

export type ReadAloudState = 'start' | 'end' | 'error'
export type ReadAloudOnState = (s: ReadAloudState, message?: string) => void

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

/** 停止当前朗读（再点一次「朗读」按钮、关掉结果、切换任务时调用） */
export function stopResultAloud(): void {
  genCounter++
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
 */
export async function speakResultAloud(rawText: string, onState: ReadAloudOnState): Promise<void> {
  stopResultAloud()
  const gen = genCounter
  const chunks = splitSpeechChunks(cleanForSpeech(rawText ?? ''))
  if (!chunks.length) { onState('error', '没有可朗读的内容'); return }
  const mine: ActiveRead = { gen, audio: null, url: null, finishChunk: null }
  active = mine
  let started = false
  try {
    for (const chunk of chunks) {
      if (gen !== genCounter) return // 已被停或被新朗读取代：静默退出
      const buf = await synthesizeEdgeMp3(chunk, getEdgeVoiceId())
      if (gen !== genCounter) return
      await playChunk(mine, buf, () => {
        if (!started && gen === genCounter) { started = true; onState('start') }
      })
    }
    if (gen === genCounter) {
      if (active === mine) active = null
      onState('end')
    }
  } catch (e) {
    if (gen === genCounter) {
      if (active === mine) active = null
      onState('error', e instanceof Error ? e.message : String(e))
    }
  }
}
