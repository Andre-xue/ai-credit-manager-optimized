// 本机朗读 · 手机侧封装（v0.1.558）：远程结果朗读的兜底通道。Mac 合成
// （Edge 音色，经远程通道）不可达时，RemotePhoneView 明确告知用户后改走
// 这里——安卓系统 TextToSpeech 离线出声（原生插件 acm-tts）。不走
// WebView speechSynthesis（vivo 等 ROM 上不可靠）。仅安卓原生端可用；
// 其余环境 isAvailable 恒 false，调用方据此给人话而不是假装能读。
import { registerPlugin } from '@capacitor/core'
import { isNativeApp } from './remoteAccess'

export interface AcmTtsPlugin {
  isAvailable(): Promise<{ available: boolean }>
  speak(options: { text: string }): Promise<void>
  stop(): Promise<void>
}

export const AcmTts = registerPlugin<AcmTtsPlugin>('AcmTts')

/** 本机朗读是否可用（非原生端直接 false，不发插件调用） */
export async function nativeTtsAvailable(): Promise<boolean> {
  if (!isNativeApp()) return false
  try {
    const r = await AcmTts.isAvailable()
    return !!r.available
  } catch { return false }
}

/** 朗读一片文本：说完才 resolve（顺序推进由调用方控制）；失败抛人话 Error */
export async function nativeTtsSpeak(text: string): Promise<void> {
  if (!isNativeApp()) throw new Error('本机朗读只能在安卓 App 里用')
  try {
    await AcmTts.speak({ text })
  } catch (e) {
    throw new Error(e instanceof Error ? e.message : String(e))
  }
}

/** 立即停声（挂起的 speak 会被插件放行，调用方靠代次计数收尾） */
export async function nativeTtsStop(): Promise<void> {
  if (!isNativeApp()) return
  try { await AcmTts.stop() } catch { /* 已停则忽略 */ }
}
