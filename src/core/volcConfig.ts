// 火山引擎语音配置：端到端实时语音 + 声音复刻共用的凭据与音色设置。
// 说明：App 为本地优先架构，配置存本机 localStorage；Access Token 自 v0.1.569
// 起走设备密钥加密（deviceKey，L1. 密文）存储——此前是 XOR 固定盐混淆，明文
// 等价（安全审计 LOW）。配置只在本机，从不上传、不进云同步。
// 两种能力都要求用户在火山引擎控制台开通对应服务并拿到 APP ID / Access Token。

import { encryptLocalSecret, decryptLocalSecret, isLocalCipher } from './deviceKey'

const CONFIG_KEY = 'acm.volc.config.v1'

export interface VolcConfig {
  /** 火山 APP ID（旧版控制台叫 AppId） */
  appId: string
  /** 火山 Access Token */
  accessToken: string
  /** 端到端实时语音使用的音色（如 Vivi2.0 对应的 voice_type）；留空用火山默认 */
  realtimeVoice: string
  /** 声音复刻后拿到的 speaker_id（用于 TTS 合成） */
  clonedSpeakerId: string
  /** 端到端 WebSocket 资源 ID（默认 volc.speech.dialog，一般不用改） */
  resourceId: string
  /** 端到端 WS 地址 */
  wsUrl: string
}

export const DEFAULT_VOLC_CONFIG: VolcConfig = {
  appId: '', accessToken: '', realtimeVoice: '', clonedSpeakerId: '',
  resourceId: 'volc.speech.dialog',
  wsUrl: 'wss://openspeech.bytedance.com/api/v3/realtime/dialog',
}

type StoredVolcConfig = Partial<VolcConfig> & { accessTokenEnc?: string }

// 旧 XOR 混淆的解码（仅用于迁移存量）：异或固定盐 + base64。
const LEGACY_SALT = 'acm-volc-2026'
function decodeLegacyToken(s: string): string {
  if (!s) return ''
  try {
    const out = decodeURIComponent(escape(atob(s)))
    let res = ''
    for (let i = 0; i < out.length; i++) res += String.fromCharCode(out.charCodeAt(i) ^ LEGACY_SALT.charCodeAt(i % LEGACY_SALT.length))
    return res
  } catch { return '' }
}

// deviceKey 加解密是异步的，而存量调用有同步读点，故与 crypto 的指纹副本同法：
// 解密结果缓存在模块内存里，saveVolcConfig 同步先更新缓存；同步读在缓存未
// 就绪且存量是旧 XOR 值时可同步解出并触发异步迁移；L1 密文须走 loadVolcConfig。
let tokenCache: string | undefined = undefined // undefined = 未载入

function readStored(): StoredVolcConfig | null {
  try {
    const raw = localStorage.getItem(CONFIG_KEY)
    if (!raw) return null
    return JSON.parse(raw) as StoredVolcConfig
  } catch { return null }
}

function plainFields(obj: StoredVolcConfig): Omit<VolcConfig, 'accessToken'> {
  return {
    appId: obj.appId ?? '',
    realtimeVoice: obj.realtimeVoice ?? '',
    clonedSpeakerId: obj.clonedSpeakerId ?? '',
    resourceId: obj.resourceId || DEFAULT_VOLC_CONFIG.resourceId,
    wsUrl: obj.wsUrl || DEFAULT_VOLC_CONFIG.wsUrl,
  }
}

function writeStored(fields: Omit<VolcConfig, 'accessToken'>, accessTokenEnc: string): void {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify({ ...fields, accessTokenEnc }))
  } catch { /* 隐私模式写入失败忽略 */ }
}

/** 存量里有没有 Token（不解密，只看在位：L1 密文 / 旧 XOR / 远古明文字段任一非空） */
function storedTokenPresent(obj: StoredVolcConfig): boolean {
  return !!(obj.accessTokenEnc || obj.accessToken)
}

/**
 * 同步读（签名不变）：非敏感字段照常返回；Token 优先用缓存，其次同步解旧
 * XOR 存量（并触发异步迁移）；存量是 L1 密文且缓存未就绪时先返回空，
 * 须确切值的调用方走 loadVolcConfig。
 */
export function getVolcConfig(): VolcConfig {
  const obj = readStored()
  if (!obj) return { ...DEFAULT_VOLC_CONFIG }
  let accessToken = ''
  if (tokenCache !== undefined) accessToken = tokenCache
  else if (obj.accessToken) { accessToken = obj.accessToken; tokenCache = accessToken; void loadVolcConfig() }
  else if (obj.accessTokenEnc && !isLocalCipher(obj.accessTokenEnc)) { accessToken = decodeLegacyToken(obj.accessTokenEnc); tokenCache = accessToken; void loadVolcConfig() }
  else if (obj.accessTokenEnc) { void loadVolcConfig() }
  return { ...plainFields(obj), accessToken }
}

/**
 * 异步读全量（Token 确切值）：L1 密文走 deviceKey 解密，解不开则清掉坏密文、
 * 按未配置处理（界面会如实显示 Token 为空待重填，不拿密文当 Token 用）；
 * 旧 XOR / 远古明文存量解出后立即以 L1 重存完成迁移（幂等）。
 */
export async function loadVolcConfig(): Promise<VolcConfig> {
  const obj = readStored()
  if (!obj) { tokenCache = ''; return { ...DEFAULT_VOLC_CONFIG } }
  const fields = plainFields(obj)
  const enc = obj.accessTokenEnc ?? ''
  let accessToken = ''
  let rewrite: string | null = null // null = 不重写；'' = 清掉坏密文；其余 = 迁移后的 L1
  if (obj.accessToken) {
    accessToken = obj.accessToken
    rewrite = accessToken ? await encryptLocalSecret(accessToken).catch(() => null) : ''
  } else if (enc && isLocalCipher(enc)) {
    try { accessToken = await decryptLocalSecret(enc) }
    catch { accessToken = ''; rewrite = '' }
  } else if (enc) {
    accessToken = decodeLegacyToken(enc)
    rewrite = accessToken ? await encryptLocalSecret(accessToken).catch(() => null) : ''
  }
  tokenCache = accessToken
  if (rewrite !== null) writeStored(fields, rewrite)
  return { ...fields, accessToken }
}

/** 保存（异步：Token 落盘前先经 deviceKey 加密）。缓存同步先行更新。 */
export async function saveVolcConfig(c: VolcConfig): Promise<void> {
  tokenCache = c.accessToken
  const enc = c.accessToken ? await encryptLocalSecret(c.accessToken).catch(() => '') : ''
  writeStored(plainFields(c), enc)
}

export function clearVolcConfig(): void {
  tokenCache = ''
  try { localStorage.removeItem(CONFIG_KEY) } catch { /* ignore */ }
}

/** 端到端实时语音是否可配置（有 APP ID + Token；Token 只判在位、不解密） */
export function hasRealtimeConfig(): boolean {
  const obj = readStored()
  if (!obj?.appId?.trim()) return false
  if (tokenCache !== undefined) return !!tokenCache.trim()
  return storedTokenPresent(obj)
}
