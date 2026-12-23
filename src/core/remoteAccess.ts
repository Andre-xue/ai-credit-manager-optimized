// 远程访问核心（v0.1.543）：手机（安卓端）远程连家里 Mac 的 Agent 工作台——
// 派活、看任务板与结果、点放行确认。定调：比 CodexHost 更好用、更安全。
//
// 安全口径（硬性，逐条对应实现）：
// ① 端到端加密：配对时 ECDH 交换公钥派生 AES-GCM 密钥，业务消息全程密文；
//    自建中转（Nodaroo relay）只转发密文信封、看不到内容；密钥只存两端本机
//    （deviceKey 加密落盘），不进云同步/备份。
// ② 配对码 8 位字母数字（32 字符集拒绝采样，704）、5 分钟有效、输错 5 次
//    锁定，且码对了还必须 Mac 端人工点确认才
//    完成配对（pairing 状态机，纯函数可测）。
// ③ 已配对设备可即时撤销：撤销即删设备记录 + 通知 Rust 侧刷新设备表，
//    旧令牌立即失效。
// ④ 远程权限面是白名单：只有 task.list / task.result / task.create /
//    task.approve / task.reject / host.ping 六个动作，其余（改设置、看 Key
//    明文、解锁保险箱…）一律拒绝——remoteAuthorize 是唯一判定点。
// ⑤ 总开关关 = Rust 监听根本不启动（开关即权威），见 remoteHost 的启停。
// 本模块只放纯逻辑与存储；传输（局域网 Rust 服务 / relay 轮询）在
// remoteHost（Mac 侧）与 remoteClient（手机侧）。
import { decryptLocalSecret, encryptLocalSecret, isLocalCipher } from './deviceKey'
import { createEncryptedJsonStore } from './encryptedLocal'

// ---------- 常量 ----------
export const REMOTE_DEFAULT_PORT = 18923
export const REMOTE_DEFAULT_RELAY = 'https://cube.xandr.asia'
export const PAIR_CODE_TTL_MS = 5 * 60_000
export const PAIR_MAX_ATTEMPTS = 5

// ---------- 权限面（白名单） ----------
export const REMOTE_ALLOWED_ACTIONS = new Set([
  'host.ping', 'task.list', 'task.result', 'task.create', 'task.approve', 'task.reject',
  // 屏幕远程（v0.1.546）：只许「问一句能不能看画面」，画面流本身走直连帧
  // 通道（令牌鉴权 + 同一把共享密钥封帧），不经消息通道、不经中转。
  'screen.request',
  // v0.1.558：任务删除（仅已结束、Mac 侧校验+审计）、派活候选 Agent 列表
  // （只读元信息：条目名/Agent 名/额度小字，无任何凭据）、结果朗读合成
  // （手机把要读的文字发来、Mac 用 Edge 免费音色合成回传 mp3——手机
  // WebView 直连微软 WSS 已实证不可靠，改走这条已验通的原生路径）。
  'task.delete', 'task.agents', 'tts.synthesize',
])

/** 远程动作授权：白名单之外一律拒绝（改设置/看 Key/解锁等永远进不来） */
export function remoteAuthorize(action: string): boolean {
  return REMOTE_ALLOWED_ACTIONS.has(action)
}

// ---------- Mac 侧设置与设备 ----------
export interface RemoteSettings {
  enabled: boolean
  port: number
  relayEnabled: boolean
  relayBase: string
  /** 本机中转盒子 id（能力凭据：随机 32 hex，知道才能往盒子里投递） */
  relayBox: string
  tailscaleAddr: string
  /** 屏幕远程总开关（v0.1.546）：关 = 捕获与推流彻底停，与任务级远程分开开关 */
  screenEnabled: boolean
  /** 允许控制（true）/ 仅观看（false）：仅观看时输入在 Rust 层一律丢弃 */
  screenControl: boolean
  /** 711：允许旧版明文直连（旧手机/旧桌面兼容）。默认开并在设置卡
   * 明示风险；已完成 TLS 迁移的设备被 Rust 闩锁、明文一律拒绝，
   * 与本开关无关。全部设备升级后应关掉，只收 TLS。 */
  allowPlainDirect?: boolean
}

export interface RemoteDevice {
  id: string
  name: string
  pairedAt: number
  /** 设备令牌的 sha256 hex（Mac 只存哈希，令牌本体只在手机上） */
  tokenHash: string
  /** E2E 共享密钥（base64 raw AES key）经 deviceKey 加密后的密文 */
  keyCipher: string
  /** 711：该设备已完成 TLS 迁移（经 TLS 鉴权成功），明文闩锁 */
  tlsSeen?: boolean
}

const MAC_KEY = 'acm.remote.mac.v1'

export function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes)
  crypto.getRandomValues(arr)
  return [...arr].map(b => b.toString(16).padStart(2, '0')).join('')
}

interface MacRemoteRecord { settings?: Partial<RemoteSettings>; devices?: RemoteDevice[] }

// v0.1.707（SEC-09）：Mac 侧记录含 relayBox 能力凭据、手机侧记录含设备
// 令牌本体，此前明文 JSON 存 localStorage；改设备密钥加密存，存量明文
// 首次 hydrate 迁成密文。未 hydrate 前的合并保存先 hydrate 再落，
// 绝不以空表覆盖存量设备/配对记录。
const macStore = createEncryptedJsonStore<MacRemoteRecord>(MAC_KEY, () => ({}))

function macCipherPending(): boolean {
  if (macStore.isHydrated()) return false
  try { const raw = localStorage.getItem(MAC_KEY); return !!raw && isLocalCipher(raw) } catch { return false }
}

/** 解密并迁移 Mac 侧远程记录；远程启动/同步设置前先 await */
export async function hydrateRemoteMac(): Promise<void> { await macStore.hydrate() }

export function loadRemoteSettings(): RemoteSettings {
  const dflt: RemoteSettings = {
    enabled: false, port: REMOTE_DEFAULT_PORT, relayEnabled: true,
    relayBase: REMOTE_DEFAULT_RELAY, relayBox: '', tailscaleAddr: '',
    screenEnabled: false, screenControl: true,
  }
  return { ...dflt, ...(macStore.load().settings ?? {}) }
}

export function saveRemoteSettings(s: RemoteSettings): void {
  if (macCipherPending()) { void macStore.hydrate().then(() => saveRemoteSettings(s)).catch(() => {}); return }
  macStore.save({ settings: s, devices: macStore.load().devices ?? [] })
}

export function loadRemoteDevices(): RemoteDevice[] {
  const devices = macStore.load().devices
  return Array.isArray(devices) ? devices : []
}

export function saveRemoteDevices(devices: RemoteDevice[]): void {
  if (macCipherPending()) { void macStore.hydrate().then(() => saveRemoteDevices(devices)).catch(() => {}); return }
  macStore.save({ settings: macStore.load().settings ?? loadRemoteSettings(), devices })
}

// ---------- 配对状态机（纯函数） ----------
export type PairingState = 'waiting' | 'code-ok' | 'confirmed' | 'rejected' | 'expired' | 'locked'

export interface PairingSession {
  /** sha256 hex（配对码）——Mac 侧不存明文码 */
  codeHash: string
  createdAt: number
  expiresAt: number
  attempts: number
  state: PairingState
  deviceName: string
  devicePubKey: string
}

export function createPairingSession(codeHash: string, now: number): PairingSession {
  return {
    codeHash, createdAt: now, expiresAt: now + PAIR_CODE_TTL_MS,
    attempts: 0, state: 'waiting', deviceName: '', devicePubKey: '',
  }
}

/** 当前有效状态（把已过期的 waiting/code-ok 派生为 expired） */
export function pairingStateAt(s: PairingSession, now: number): PairingState {
  if ((s.state === 'waiting' || s.state === 'code-ok') && now > s.expiresAt) return 'expired'
  return s.state
}

/**
 * 手机提交配对码：码错计数 +1、满 5 次锁定；码对进入 code-ok（还差 Mac 点
 * 确认这一步，绝不直接配对成功）。会话已终结/过期时不接受新尝试。
 */
export function pairingTryCode(
  s: PairingSession,
  attemptCodeHash: string,
  deviceName: string,
  devicePubKey: string,
  now: number,
): { session: PairingSession; result: 'code-ok' | 'bad-code' | 'locked' | 'expired' | 'closed' } {
  const cur = pairingStateAt(s, now)
  if (cur === 'expired') return { session: { ...s, state: 'expired' }, result: 'expired' }
  if (cur !== 'waiting') return { session: s, result: 'closed' }
  if (attemptCodeHash === s.codeHash) {
    return { session: { ...s, state: 'code-ok', deviceName, devicePubKey }, result: 'code-ok' }
  }
  const attempts = s.attempts + 1
  if (attempts >= PAIR_MAX_ATTEMPTS) {
    return { session: { ...s, attempts, state: 'locked' }, result: 'locked' }
  }
  return { session: { ...s, attempts }, result: 'bad-code' }
}

/** Mac 端人工确认：只有 code-ok 态能确认（码对 + 人点，缺一不可） */
export function pairingConfirm(s: PairingSession, now: number): PairingSession {
  if (pairingStateAt(s, now) !== 'code-ok') return s
  return { ...s, state: 'confirmed' }
}

export function pairingReject(s: PairingSession): PairingSession {
  if (s.state !== 'code-ok' && s.state !== 'waiting') return s
  return { ...s, state: 'rejected' }
}

// SEC-16（704）：8 位字母数字配对码。字符集 32 个易读字符（去掉 0/O/1/I
// 等易混淆），熵 40 bit（旧 6 位数字约 20 bit）；拒绝采样消除取模偏差：
// 字节 >= 224（32 的最大整倍数）丢弃重抽。显示分组 XXXX-XXXX 便于抄读，
// 输入归一化去连字符/空格并转大写；旧版 6 位数字码归一化后原样保留，
// 新手机仍可配旧 Mac。
export const PAIR_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const PAIR_CODE_LENGTH = 8

export function generatePairCode(): string {
  const out: string[] = []
  const limit = 256 - (256 % PAIR_CODE_ALPHABET.length)
  while (out.length < PAIR_CODE_LENGTH) {
    const buf = crypto.getRandomValues(new Uint8Array(PAIR_CODE_LENGTH * 2))
    for (const b of buf) {
      if (b >= limit) continue // 拒绝采样：不取模硬凑，保均匀
      out.push(PAIR_CODE_ALPHABET[b % PAIR_CODE_ALPHABET.length])
      if (out.length >= PAIR_CODE_LENGTH) break
    }
  }
  return out.join('')
}

/** 配对码归一化：去分隔符/空格、转大写（旧 6 位数字码不变） */
export function normalizePairCode(input: string): string {
  return (input ?? '').replace(/[\s-]/g, '').toUpperCase()
}

/** 显示分组：8 位显示 XXXX-XXXX，其余原样 */
export function formatPairCode(code: string): string {
  const c = normalizePairCode(code)
  return c.length === PAIR_CODE_LENGTH ? `${c.slice(0, 4)}-${c.slice(4)}` : c
}

// ---------- 哈希 / 令牌 ----------
export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** 生成设备令牌（32 字节随机，base64url）——只在配对确认时下发一次 */
export function generateDeviceToken(): string {
  return b64urlEncode(crypto.getRandomValues(new Uint8Array(32)))
}

// ---------- base64 工具 ----------
export function b64Encode(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

export function b64Decode(b64: string): Uint8Array {
  const s = atob(b64)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

export function b64urlEncode(bytes: Uint8Array): string {
  return b64Encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function b64urlDecode(s: string): Uint8Array {
  return b64Decode(s.replace(/-/g, '+').replace(/_/g, '/'))
}

// ---------- E2EE：ECDH 配对 + AES-GCM 信封 ----------
export interface RemoteKeyPair {
  privateKey: CryptoKey
  /** SPKI base64（发给对方派生共享密钥） */
  publicKeyB64: string
}

export async function generateEcdhKeyPair(): Promise<RemoteKeyPair> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const spki = await crypto.subtle.exportKey('spki', kp.publicKey)
  return { privateKey: kp.privateKey, publicKeyB64: b64Encode(new Uint8Array(spki)) }
}

/** 由对方公钥 + 本方私钥派生共享 AES-GCM 密钥（原始 32 字节） */
export async function deriveSharedKeyBytes(privateKey: CryptoKey, peerPublicKeyB64: string): Promise<Uint8Array> {
  const peer = await crypto.subtle.importKey(
    'spki', b64Decode(peerPublicKeyB64) as BufferSource,
    { name: 'ECDH', namedCurve: 'P-256' }, false, [],
  )
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, privateKey, 256)
  return new Uint8Array(bits)
}

export async function importAesKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw as BufferSource, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
}

export interface RemoteEnvelope { v: 1; iv: string; data: string }

export async function encryptEnvelope(key: CryptoKey, plaintext: string): Promise<RemoteEnvelope> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext))
  return { v: 1, iv: b64Encode(iv), data: b64Encode(new Uint8Array(ct)) }
}

export async function decryptEnvelope(key: CryptoKey, env: RemoteEnvelope): Promise<string> {
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64Decode(env.iv) as BufferSource }, key, b64Decode(env.data) as BufferSource,
  )
  return new TextDecoder().decode(pt)
}

// ---------- SEC-03/04（704）：令牌不走明文 + 配对结果信封 ----------
// 设备令牌本体永不再出现在任何传输里（直连/中转/屏幕握手）：手机用
// sha256(token) 作 HMAC 密钥，对 deviceId|时间戳|载荷哈希 出证明；Mac
// 侧只存 tokenHash，正好可验 HMAC 而无需令牌本体。旁路观察者截到证明
// 无法反推令牌，时间窗（±120 秒）+ 载荷绑定防重放。旧客户端仍发令牌
// 本体时 Mac 兼容接受（升级过渡），新客户端一律只发证明。
export const DEVICE_PROOF_WINDOW_MS = 120_000

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(Math.floor(hex.length / 2))
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

async function hmacHex(keyBytes: Uint8Array, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', keyBytes as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** 手机侧：生成设备证明（不含令牌本体）。payloadHashHex 绑定本次载荷 */
export async function deviceProof(token: string, deviceId: string, payloadHashHex: string, ts: number): Promise<string> {
  const tokenHash = await sha256Hex(token)
  return hmacHex(hexToBytes(tokenHash), `acm-remote-proof:${deviceId}:${ts}:${payloadHashHex}`)
}

/** Mac 前端（中转路径）：用存量 tokenHash 验证明，含时间窗 */
export async function verifyDeviceProof(
  tokenHash: string, deviceId: string, payloadHashHex: string, ts: number, proof: string, now: number,
): Promise<boolean> {
  if (!proof || !Number.isFinite(ts) || Math.abs(now - ts) > DEVICE_PROOF_WINDOW_MS) return false
  const expected = await hmacHex(hexToBytes(tokenHash), `acm-remote-proof:${deviceId}:${ts}:${payloadHashHex}`)
  if (expected.length !== proof.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ proof.charCodeAt(i)
  return diff === 0
}

// ---------- TLS 指纹钉扎（711） ----------
/** 指纹是否合法形状（64 位小写 hex） */
export function isTlsFingerprint(x: unknown): x is string {
  return typeof x === 'string' && /^[0-9a-f]{64}$/.test(x.toLowerCase())
}

/** 指纹归一化（小写）；非法返回空串 */
export function normalizeTlsFingerprint(x: unknown): string {
  return isTlsFingerprint(x) ? (x as string).toLowerCase() : ''
}

/** 指纹分组展示（每 4 位一组，便于与 Mac 屏幕核对） */
export function formatTlsFingerprint(fp: string): string {
  const f = normalizeTlsFingerprint(fp)
  return f ? f.replace(/(.{4})(?=.)/g, '$1 ') : ''
}

/**
 * 配对指纹核对（纯函数）：直连配对时 TLS 握手捕获的指纹必须与
 * ECDH 信封里 Mac 下发的指纹一致才钉扎；信封无指纹 = 旧 Mac
 * 明文配对（不钉扎、界面明示）；不一致 = 疑似中间人，拒绝保存。
 */
export function pairFingerprintDecision(
  captured: string,
  sealed: unknown,
): { ok: true; pin: string } | { ok: false; error: string } {
  const sealedFp = normalizeTlsFingerprint(sealed)
  const capturedFp = normalizeTlsFingerprint(captured)
  if (!sealedFp) return { ok: true, pin: '' }
  if (!capturedFp) {
    // 中转配对没有握手捕获：信封经配对码+人工确认认证，直接钉扎
    return { ok: true, pin: sealedFp }
  }
  if (capturedFp !== sealedFp) {
    return { ok: false, error: '配对时握手到的证书指纹与 Mac 在加密信封里下发的不一致，疑似中间人，已拒绝保存配对：请确认连的是自家网络后重试' }
  }
  return { ok: true, pin: sealedFp }
}

let tlsFingerprintProvider: (() => string) | null = null
/** remoteHost 注册本机 TLS 指纹提供者（host.ping 经 E2E 通道下发，
 * 旧设备迁移核对的信任依据；明文 ping 里的指纹不作依据） */
export function registerRemoteTlsFingerprintProvider(fn: (() => string) | null): void {
  tlsFingerprintProvider = fn
}
export function getRemoteTlsFingerprint(): string {
  try { return normalizeTlsFingerprint(tlsFingerprintProvider?.() ?? '') } catch { return '' }
}

/**
 * 配对结果信封（704）：含设备令牌的 result 用 ECDH 派生共享密钥加密，
 * 明文外只留 macPubKey（手机派生密钥所需，本身非秘密）。第三方即使
 * 拿到 pairingId 轮询到 result，也解不开、取不到令牌。
 */
export interface SealedPairResult { v: 2; macPubKey: string; envelope: RemoteEnvelope }

export async function sealPairResult(
  sharedKey: CryptoKey, macPubKey: string, result: Record<string, unknown>,
): Promise<SealedPairResult> {
  return { v: 2, macPubKey, envelope: await encryptEnvelope(sharedKey, JSON.stringify(result)) }
}

export function isSealedPairResult(x: unknown): x is SealedPairResult {
  const o = x as Partial<SealedPairResult> | null
  return !!o && o.v === 2 && typeof o.macPubKey === 'string' && !!o.envelope
}

/** 手机侧打开配对结果：信封版解密取令牌；旧 Mac 明文版兼容直读 */
export async function openPairResult(
  kp: RemoteKeyPair, raw: Record<string, unknown>,
): Promise<{ result: Record<string, unknown>; rawKey: Uint8Array }> {
  if (isSealedPairResult(raw)) {
    const rawKey = await deriveSharedKeyBytes(kp.privateKey, raw.macPubKey)
    const key = await importAesKey(rawKey)
    const result = JSON.parse(await decryptEnvelope(key, raw.envelope)) as Record<string, unknown>
    return { result: { ...result, macPubKey: raw.macPubKey }, rawKey }
  }
  const rawKey = await deriveSharedKeyBytes(kp.privateKey, String(raw.macPubKey ?? ''))
  return { result: raw, rawKey }
}

/** 共享密钥落盘口径：raw base64 经 deviceKey 加密（仅本机可解） */
export async function sealSharedKey(raw: Uint8Array): Promise<string> {
  return encryptLocalSecret(b64Encode(raw))
}

export async function unsealSharedKey(cipher: string): Promise<CryptoKey> {
  const rawB64 = await decryptLocalSecret(cipher)
  return importAesKey(b64Decode(rawB64))
}

/**
 * 取共享密钥的 raw 字节（屏幕远程帧通道用）：Mac 侧下发给 Rust 内存封帧、
 * 手机侧下发给原生解码插件——都只在本机进程内传递，永不落盘、不出设备。
 */
export async function unsealSharedKeyRaw(cipher: string): Promise<Uint8Array> {
  const rawB64 = await decryptLocalSecret(cipher)
  return b64Decode(rawB64)
}

// ---------- 协议消息 ----------
export interface RemoteRequest { id: string; action: string; payload?: Record<string, unknown> }
export interface RemoteResponse { id: string; ok: boolean; data?: unknown; error?: string }

export interface RemoteTaskHandlers {
  list: () => Promise<unknown>
  result: (taskId: string) => Promise<unknown>
  /** entryId（v0.1.558）：手机指定派给哪个条目；缺省 = Mac 侧自动选第一个可用。
   * opts（v0.1.575）：机器人派活标注来源与服务端任务 id */
  create: (text: string, entryId?: string, opts?: { source?: 'telegram'; botTaskId?: string; agentName?: string; verifierName?: string }) => Promise<unknown>
  approve: (taskId: string) => Promise<unknown>
  reject: (taskId: string) => Promise<unknown>
  /** 删除任务（v0.1.558）：仅已结束状态可删，Mac 侧校验并给人话 */
  delete: (taskId: string) => Promise<unknown>
  /** 派活候选（v0.1.558）：已启用且可命令行派活的条目 + 额度小字（字符串） */
  agents: () => Promise<unknown>
}

let taskHandlers: RemoteTaskHandlers | null = null
/** AgentWorkbench 挂载时注册任务处理器（远程派活/看板/放行的执行面） */
export function registerRemoteTaskHandlers(h: RemoteTaskHandlers | null): void { taskHandlers = h }
export function getRemoteTaskHandlers(): RemoteTaskHandlers | null { return taskHandlers }

// ---------- 屏幕远程（v0.1.546）：会话请求决策 ----------
/** 中转拒绝视频的人话原因（手机端在中转通道下点开画面时也用同一句） */
export const SCREEN_RELAY_REJECT_MESSAGE =
  '自建中转带不动视频流：中转服务器的带宽只够转发任务数据，屏幕远程只能走局域网或 Tailscale 直连（派活、看任务板走中转没问题）'

export interface ScreenCastStateLike {
  state: string // off / starting / live / permission-missing / error
  message?: string
  width?: number
  height?: number
}

export interface ScreenSessionInfo {
  control: boolean
  width: number
  height: number
  protocol: 1
}

/**
 * 屏幕会话请求决策（纯函数）：手机经消息通道问「能不能看画面」，Mac 按
 * 当前真实状态回——可以（带控制档位与画面尺寸）或明确不行及原因。
 * 中转通道的拒绝在 executeRemoteRequest 里先于本函数（via==='relay'）。
 */
export function screenRequestDecision(input: {
  remoteEnabled: boolean
  screenEnabled: boolean
  controlAllowed: boolean
  cast: ScreenCastStateLike | null
}): { ok: true; data: ScreenSessionInfo } | { ok: false; error: string } {
  if (!input.remoteEnabled) return { ok: false, error: 'Mac 上的远程访问总开关是关的' }
  if (!input.screenEnabled) {
    return { ok: false, error: 'Mac 上没有打开「屏幕远程」：请在 Mac 的 Agent 工作台 → 设置 → 远程访问里打开屏幕远程开关' }
  }
  const cast = input.cast
  if (!cast || cast.state === 'off') return { ok: false, error: 'Mac 的屏幕捕获没有在运行，请在 Mac 上把屏幕远程关掉再打开' }
  if (cast.state === 'starting') return { ok: false, error: 'Mac 的屏幕捕获正在启动，请稍等几秒再连' }
  if (cast.state === 'permission-missing') {
    return { ok: false, error: 'Mac 还没给 AI 魔方「屏幕录制」权限：请在 Mac 的系统设置 → 隐私与安全性 → 屏幕录制里开启，然后重试' }
  }
  if (cast.state === 'error') return { ok: false, error: `Mac 的屏幕捕获出错：${cast.message || '未知原因'}` }
  if (cast.state === 'live') {
    return {
      ok: true,
      data: { control: input.controlAllowed, width: cast.width ?? 0, height: cast.height ?? 0, protocol: 1 },
    }
  }
  return { ok: false, error: `Mac 的屏幕捕获状态异常（${cast.state}）` }
}

export type RemoteScreenHandler = (via: 'direct' | 'relay') => Promise<{ ok: boolean; data?: unknown; error?: string }>
let screenHandler: RemoteScreenHandler | null = null
/** remoteHost 注册屏幕会话处理器（决策数据只有 Mac 主机侧齐全） */
export function registerRemoteScreenHandler(h: RemoteScreenHandler | null): void { screenHandler = h }
export function getRemoteScreenHandler(): RemoteScreenHandler | null { return screenHandler }

// ---------- 结果朗读合成（v0.1.558）：手机借 Mac 的原生 Edge 通道 ----------
/** 单次合成文本上限：手机朗读按 ≤180 字分片调用，留足余量即可；超了截断不如拒绝清楚 */
export const REMOTE_TTS_MAX_CHARS = 600

export type RemoteTtsHandler = (text: string, voice: string) => Promise<{ audioB64: string }>
let ttsHandler: RemoteTtsHandler | null = null
/** remoteHost 注册朗读合成处理器（Mac 侧走 Rust edge_tts_synthesize） */
export function registerRemoteTtsHandler(h: RemoteTtsHandler | null): void { ttsHandler = h }
export function getRemoteTtsHandler(): RemoteTtsHandler | null { return ttsHandler }

/**
 * 执行一个已解密的远程请求：先过权限白名单，再分发到任务处理器。
 * 授权失败与未知动作都回明确错误，绝不穿透到任何其他能力。
 * via 区分消息来源通道：屏幕请求经中转一律明确拒绝（中转带不动视频流）。
 */
export async function executeRemoteRequest(req: RemoteRequest, via: 'direct' | 'relay' = 'direct'): Promise<RemoteResponse> {
  if (!remoteAuthorize(req.action)) {
    return { id: req.id, ok: false, error: '该操作不在远程允许范围内' }
  }
  if (req.action === 'host.ping') {
    // 711：经 E2E 加密通道下发本机 TLS 指纹，旧设备迁移时与握手
    // 捕获指纹核对（只有真 Mac 能产生这条加密响应）
    return { id: req.id, ok: true, data: { pong: true, tlsFingerprint: getRemoteTlsFingerprint() } }
  }
  if (req.action === 'screen.request') {
    if (via === 'relay') return { id: req.id, ok: false, error: SCREEN_RELAY_REJECT_MESSAGE }
    if (!screenHandler) return { id: req.id, ok: false, error: 'Mac 上的屏幕远程未就绪' }
    const r = await screenHandler(via)
    return { id: req.id, ok: r.ok, data: r.data, error: r.error }
  }
  if (req.action === 'tts.synthesize') {
    // 朗读合成不依赖工作台任务处理器（remoteHost 注册，与屏幕处理器同级）
    if (!ttsHandler) return { id: req.id, ok: false, error: 'Mac 上的朗读合成未就绪' }
    const text = String(req.payload?.text ?? '').trim()
    const voice = String(req.payload?.voice ?? '').trim()
    if (!text) return { id: req.id, ok: false, error: '要朗读的内容是空的' }
    if (text.length > REMOTE_TTS_MAX_CHARS) return { id: req.id, ok: false, error: '单次朗读内容太长，请分段' }
    if (!voice) return { id: req.id, ok: false, error: '没有指定朗读音色' }
    try {
      const r = await ttsHandler(text, voice)
      return { id: req.id, ok: true, data: r }
    } catch (e) {
      return { id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }
  const h = taskHandlers
  if (!h) return { id: req.id, ok: false, error: 'Mac 上的 Agent 工作台未打开，暂时无法处理' }
  try {
    switch (req.action) {
      case 'task.list': return { id: req.id, ok: true, data: await h.list() }
      case 'task.result': return { id: req.id, ok: true, data: await h.result(String(req.payload?.taskId ?? '')) }
      case 'task.create': {
        const entryId = typeof req.payload?.entryId === 'string' && req.payload.entryId ? req.payload.entryId : undefined
        return { id: req.id, ok: true, data: await h.create(String(req.payload?.text ?? ''), entryId) }
      }
      case 'task.approve': return { id: req.id, ok: true, data: await h.approve(String(req.payload?.taskId ?? '')) }
      case 'task.reject': return { id: req.id, ok: true, data: await h.reject(String(req.payload?.taskId ?? '')) }
      case 'task.delete': return { id: req.id, ok: true, data: await h.delete(String(req.payload?.taskId ?? '')) }
      case 'task.agents': return { id: req.id, ok: true, data: await h.agents() }
      default: return { id: req.id, ok: false, error: '未知动作' }
    }
  } catch (e) {
    return { id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

// ---------- 手机侧：配对记录与离线队列 ----------
export interface RemoteHostRecord {
  deviceId: string
  macName: string
  /** 设备令牌（只存手机本机；Mac 侧只存其哈希） */
  token: string
  keyCipher: string
  lanAddr: string
  tailscaleAddr: string
  relayBase: string
  relayBox: string
  port: number
  pairedAt: number
  /** Mac 网卡硬件地址（v0.1.556）：Mac 随 /remote/ping 告诉手机，只用于
   * 局域网唤醒（WoL）。只存手机本机这条记录里、不进云同步；旧版本配对
   * 的记录没有这个字段，连上局域网探测一次就会自动补上。 */
  macAddr?: string
  /** 711：Mac TLS 证书指纹钉扎（sha256 hex）。配对信封下发或迁移
   * 确认后落盘；有值时直连只走 https 且原生层只认该指纹，失败
   * 绝不回落明文。无值 = 旧配对/旧 Mac，走迁移确认或明文明示。 */
  tlsFingerprint?: string
}

const PHONE_KEY = 'acm.remote.phone.v1'
const QUEUE_KEY = 'acm.remote.queue.v1'

const phoneStore = createEncryptedJsonStore<RemoteHostRecord | null>(PHONE_KEY, () => null)

/** 解密并迁移手机侧配对记录（含设备令牌）；远程页挂载/发请求前先 await */
export async function hydrateRemoteHost(): Promise<RemoteHostRecord | null> {
  await phoneStore.hydrate()
  return loadRemoteHost()
}

export function loadRemoteHost(): RemoteHostRecord | null {
  const p = phoneStore.load()
  return p && p.deviceId ? p : null
}

export function saveRemoteHost(rec: RemoteHostRecord | null): void {
  if (rec) phoneStore.save(rec)
  else phoneStore.clear()
}

export interface QueuedDispatch { id: string; text: string; queuedAt: number }

export function loadDispatchQueue(): QueuedDispatch[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY)
    const arr = raw ? JSON.parse(raw) as QueuedDispatch[] : []
    return Array.isArray(arr) ? arr : []
  } catch { return [] }
}

export function saveDispatchQueue(q: QueuedDispatch[]): void {
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q.slice(-50))) } catch { /* 忽略 */ }
}

export function enqueueDispatch(text: string): QueuedDispatch[] {
  const q = [...loadDispatchQueue(), { id: `q-${Date.now().toString(36)}-${randomHex(3)}`, text, queuedAt: Date.now() }]
  saveDispatchQueue(q)
  return q
}

/** 是否为安卓原生端（Capacitor）：Web 端不做远程、桌面端是被连方 */
export function isNativeApp(): boolean {
  try {
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
    return !!cap?.isNativePlatform?.()
  } catch { return false }
}
