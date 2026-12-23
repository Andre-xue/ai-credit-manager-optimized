// 音色文件下载管理器：本地同一时间只保留一个音色文件，避免存储空间过载。
// 切换音色时：删除旧文件 → 提示 → 下载新文件。文件存 IndexedDB（适合二进制 Blob）。
// 第三方 TTS 的密钥本地加密存储；未配置时下载入口禁用并说明。

import { ttsSynthesizeDirect } from './ttsDirect'
import { desktopHttpBlob } from './desktopHttp'
import { encryptLocalSecret, decryptLocalSecret, isLocalCipher } from './deviceKey'

const DB_NAME = 'acm-voice-db'
const STORE = 'voices'
const SLOT_KEY = 'active-voice'
const CONFIG_KEY = 'acm.tts.provider.config'

export type VoiceDownloadState = 'idle' | 'downloading' | 'ready' | 'error'

export interface VoiceFile {
  id: string
  name: string
  blob: Blob
  downloadedAt: number
}

export interface TtsProviderConfig {
  /** 第三方 TTS 服务类型；未配置为空 */
  provider: '' | 'local' | 'voicestudio' | 'qwentts' | 'aliyun' | 'volcengine' | 'tencent' | 'minimax' | 'elevenlabs'
  /** 服务端点（自建代理模式使用） */
  endpoint: string
  /** 配置模式：direct=官方 API Key 直连(免部署,推荐)；proxy=自建服务端代理 */
  mode?: 'direct' | 'proxy'
  /** 官方 API Key（直连模式使用；存储时走设备密钥加密，不落明文） */
  apiKey?: string
  secretId?: string
  secretKey?: string
}

const EMPTY_CONFIG: TtsProviderConfig = { provider: '', endpoint: '', mode: 'direct' }

// API Key 存储（v0.1.569 改设备密钥加密；安全审计 LOW）：此前是 XOR 固定盐
// 混淆（明文等价）。现走 deviceKey（L1. 密文）存进同一份 JSON 的 apiKeyEnc
// 字段，与 v0.1.535 的 WebDAV passcode 同款。密钥始终在用户本机，不上传、
// 不进云同步。deviceKey 加解密异步而存量调用有同步读点，故与 volcConfig /
// crypto 指纹副本同法：解密结果进模块缓存，save 同步先更新缓存；同步读在
// 缓存未就绪且存量是旧 XOR 值时可同步解出并触发异步迁移；L1 须走 loadTtsConfig。
const LEGACY_KEY_SALT = 'acm-tts-2026'
function decodeLegacyKey(s: string): string {
  if (!s) return ''
  try {
    const out = decodeURIComponent(escape(atob(s)))
    let res = ''
    for (let i = 0; i < out.length; i++) res += String.fromCharCode(out.charCodeAt(i) ^ LEGACY_KEY_SALT.charCodeAt(i % LEGACY_KEY_SALT.length))
    return res
  } catch { return '' }
}

type StoredTtsConfig = Partial<TtsProviderConfig> & { apiKeyEnc?: string }
let apiKeyCache: string | undefined = undefined // undefined = 未载入

function readStoredTts(): StoredTtsConfig | null {
  try {
    const raw = localStorage.getItem(CONFIG_KEY)
    if (!raw) return null
    return JSON.parse(raw) as StoredTtsConfig
  } catch { return null }
}

/** 存量里有没有 API Key（不解密，只看在位：L1 密文 / 旧 XOR / 远古明文字段任一非空） */
export function hasStoredTtsApiKey(): boolean {
  if (apiKeyCache !== undefined) return !!apiKeyCache.trim()
  const obj = readStoredTts()
  return !!(obj && (obj.apiKeyEnc || obj.apiKey))
}

/** 切换音色时的标准提示（保留原意，措辞更自然） */
export const SWITCH_NOTICE = '为避免存储空间过载，已清理原下载的音色，正在下载新音色…'

// 复用单个 IndexedDB 连接，避免每次操作 open 新连接造成资源累积（内存泄漏）
let dbPromise: Promise<IDBDatabase> | null = null
function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => { dbPromise = null; reject(req.error) }
    req.onblocked = () => { dbPromise = null; reject(new Error('IndexedDB 被其他标签页占用')) }
  })
  return dbPromise
}

/** 读取当前已下载的音色文件（只会有一个） */
export async function getActiveVoiceFile(): Promise<VoiceFile | null> {
  try {
    const db = await openDb()
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly')
      const req = tx.objectStore(STORE).get(SLOT_KEY)
      req.onsuccess = () => resolve(req.result ?? null)
      req.onerror = () => reject(req.error)
    })
  } catch { return null }
}

/** 删除当前已下载的音色文件（释放存储） */
export async function deleteActiveVoiceFile(): Promise<boolean> {
  try {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).delete(SLOT_KEY)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    return true
  } catch { return false }
}

/** 是否已有下载的音色文件 */
export async function hasDownloadedVoice(): Promise<boolean> {
  return (await getActiveVoiceFile()) !== null
}

/** 存储对象 → 对外配置形状（剥掉 apiKeyEnc 等存储字段，apiKey 用解出的明文） */
function shapeTtsConfig(obj: StoredTtsConfig, apiKey: string): TtsProviderConfig {
  const { apiKeyEnc: _enc, apiKey: _ak, ...rest } = obj
  return {
    ...EMPTY_CONFIG,
    ...rest,
    mode: obj.mode ?? 'proxy', // 老配置无 mode，按代理模式兼容
    apiKey,
  }
}

/**
 * 同步读配置（签名不变）：非敏感字段照常返回；apiKey 优先用缓存，其次同步解
 * 旧 XOR 存量（并触发异步迁移）；存量是 L1 密文且缓存未就绪时先返回空，
 * 须确切 Key 的调用方走 loadTtsConfig。存储时 apiKey 不落明文。
 */
export function getTtsConfig(): TtsProviderConfig {
  const obj = readStoredTts()
  if (!obj) return EMPTY_CONFIG
  let apiKey = ''
  if (apiKeyCache !== undefined) apiKey = apiKeyCache
  else if (obj.apiKey) { apiKey = obj.apiKey; apiKeyCache = apiKey; void loadTtsConfig() }
  else if (obj.apiKeyEnc && !isLocalCipher(obj.apiKeyEnc)) { apiKey = decodeLegacyKey(obj.apiKeyEnc); apiKeyCache = apiKey; void loadTtsConfig() }
  else if (obj.apiKeyEnc) { void loadTtsConfig() }
  return shapeTtsConfig(obj, apiKey)
}

/**
 * 异步读全量配置（apiKey 确切值）：L1 密文走 deviceKey 解密，解不开则清掉坏
 * 密文、按未配置 Key 处理（调用方会如实报「未配置 Key」，不拿密文当 Key 用）；
 * 旧 XOR / 远古明文存量解出后立即以 L1 重存完成迁移（幂等）。
 */
export async function loadTtsConfig(): Promise<TtsProviderConfig> {
  const obj = readStoredTts()
  if (!obj) { apiKeyCache = ''; return EMPTY_CONFIG }
  const enc = obj.apiKeyEnc ?? ''
  let apiKey = ''
  let rewrite: string | null = null // null = 不重写；'' = 清掉坏密文；其余 = 迁移后的 L1
  if (obj.apiKey) {
    apiKey = obj.apiKey
    rewrite = apiKey ? await encryptLocalSecret(apiKey).catch(() => null) : ''
  } else if (enc && isLocalCipher(enc)) {
    try { apiKey = await decryptLocalSecret(enc) }
    catch { apiKey = ''; rewrite = '' }
  } else if (enc) {
    apiKey = decodeLegacyKey(enc)
    rewrite = apiKey ? await encryptLocalSecret(apiKey).catch(() => null) : ''
  }
  apiKeyCache = apiKey
  if (rewrite !== null) {
    try { localStorage.setItem(CONFIG_KEY, JSON.stringify({ ...obj, apiKey: undefined, apiKeyEnc: rewrite })) } catch { /* ignore */ }
  }
  return shapeTtsConfig(obj, apiKey)
}

/** 是否已配置可用（直连模式需 provider+apiKey 在位；代理模式需 provider+endpoint；Qwen3-TTS 本地服务无需 Key/端点） */
export function hasTtsConfig(): boolean {
  const c = getTtsConfig()
  if (!c.provider) return false
  if (c.provider === 'qwentts') return true
  return c.mode === 'direct' ? hasStoredTtsApiKey() : !!c.endpoint?.trim()
}

/** 保存配置（异步：apiKey 落盘前先经 deviceKey 加密）。缓存同步先行更新。 */
export async function saveTtsConfig(c: TtsProviderConfig): Promise<void> {
  apiKeyCache = c.apiKey ?? ''
  try {
    const enc = c.apiKey ? await encryptLocalSecret(c.apiKey).catch(() => '') : ''
    localStorage.setItem(CONFIG_KEY, JSON.stringify({
      ...c,
      apiKey: undefined,
      apiKeyEnc: enc,
    }))
  } catch { /* 忽略 */ }
}

export function clearTtsConfig(): void {
  apiKeyCache = ''
  try { localStorage.removeItem(CONFIG_KEY) } catch { /* 忽略 */ }
  void saveProxySecret('')
}

// ---------------- 自建代理密钥（v0.1.535） ----------------
// 与服务端 PROXY_SECRET 对应：落盘走设备密钥加密（L1. 密文），仅本机、不进同步/备份。
const PROXY_SECRET_KEY = 'acm.tts.proxySecret.v1'

export async function loadProxySecret(): Promise<string> {
  try {
    const raw = localStorage.getItem(PROXY_SECRET_KEY)
    if (!raw) return ''
    if (!isLocalCipher(raw)) return '' // 只认密文，异常值不当密钥用
    return await decryptLocalSecret(raw)
  } catch { return '' }
}

export async function saveProxySecret(secret: string): Promise<void> {
  try {
    const s = (secret ?? '').trim()
    if (!s) { localStorage.removeItem(PROXY_SECRET_KEY); return }
    localStorage.setItem(PROXY_SECRET_KEY, await encryptLocalSecret(s))
  } catch { /* 忽略 */ }
}

/** 代理请求头：配了密钥才带 X-Proxy-Secret，没配返回空对象（服务端未设 PROXY_SECRET 时旧行为）。 */
export async function proxyAuthHeaders(): Promise<Record<string, string>> {
  const s = await loadProxySecret()
  return s ? { 'X-Proxy-Secret': s } : {}
}

/**
 * 切换并下载音色：核心互斥逻辑。
 * 1) 若已有旧音色文件 → 删除 → 通过 onNotice 提示（优化文案）
 * 2) 通过配置的 TTS endpoint 下载新音色文件
 * 3) 成功后写入单槽位（天然保证同时只有一个）
 *
 * 未配置第三方 TTS 时返回 error，界面据此置灰方言项。
 */
export async function switchVoice(
  voiceId: string,
  voiceName: string,
  onState: (s: VoiceDownloadState) => void,
  onNotice?: (msg: string) => void,
  signal?: AbortSignal,
): Promise<{ ok: boolean; error?: string }> {
  const config = await loadTtsConfig()
  const direct = config.mode === 'direct' && config.provider === 'aliyun' && !!config.apiKey?.trim()
  if (!config.provider || (!direct && !config.endpoint)) {
    return { ok: false, error: '方言音色需先配置第三方语音服务（设置 → 语音朗读）' }
  }

  // 互斥：先删除旧文件并提示
  const old = await getActiveVoiceFile()
  if (old && old.id !== voiceId) {
    await deleteActiveVoiceFile()
    onNotice?.(SWITCH_NOTICE)
  }

  onState('downloading')
  try {
    let blob: Blob
    if (direct) {
      // 直连模式：用该音色合成一句样音作本地缓存（官方无独立"音色文件"下载端点）
      const dataUri = await ttsSynthesizeDirect(config, voiceId, '你好，这是音色试听。')
      const b64 = dataUri.split(',')[1] ?? ''
      if (!b64) throw new Error('音色样音为空')
      const bin = atob(b64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      blob = new Blob([bytes], { type: 'audio/mp3' })
    } else {
      // 通过部署方的 TTS 代理端点换取音频；密钥在服务端持有，前端只传音色 id。
      const url = `${config.endpoint.replace(/\/$/, '')}/voice?provider=${encodeURIComponent(config.provider)}&voice=${encodeURIComponent(voiceId)}`
      // v0.1.710（SEC-15）：桌面端走 Rust 代理（invoke 不可 abort，取消时忽略迟到结果）
      const viaRust = await desktopHttpBlob(url, await proxyAuthHeaders())
      if (viaRust) {
        if (signal?.aborted) throw new Error('abort')
        if (viaRust.status < 200 || viaRust.status >= 300) throw new Error(`下载失败（HTTP ${viaRust.status}）`)
        blob = viaRust.blob
      } else {
        const res = await fetch(url, { signal, headers: await proxyAuthHeaders() })
        if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）`)
        blob = await res.blob()
      }
    }
    if (blob.size === 0) throw new Error('下载的音色文件为空')

    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put({ id: voiceId, name: voiceName, blob, downloadedAt: Date.now() } satisfies VoiceFile, SLOT_KEY)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    onState('ready')
    return { ok: true }
  } catch (e) {
    onState('error')
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: false, error: msg.includes('abort') ? '已取消下载' : `音色下载失败：${msg.slice(0, 80)}` }
  }
}
