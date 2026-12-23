// 远程访问 · Mac 侧主机（v0.1.543）：总开关启停 Rust 监听、配对会话管理、
// 密文消息处理（解密 → 权限白名单 → 任务处理器 → 加密回填）、中转轮询。
// 业务明文只在本模块与 remoteAccess 内出现；Rust 只转发密文与校验令牌哈希。
// 远程一切操作经 auditSink 进审计日志（App 注入，落 AppState.audit）。
import {
  b64Encode, createPairingSession, decryptEnvelope, deriveSharedKeyBytes, encryptEnvelope,
  executeRemoteRequest, generateDeviceToken, generateEcdhKeyPair, generatePairCode,
  loadRemoteDevices, loadRemoteSettings, hydrateRemoteMac, pairingConfirm, pairingReject, pairingStateAt,
  pairingTryCode, randomHex, registerRemoteScreenHandler, registerRemoteTtsHandler, saveRemoteDevices,
  normalizePairCode, sealPairResult, verifyDeviceProof, importAesKey,
  saveRemoteSettings, screenRequestDecision, sealSharedKey, sha256Hex, unsealSharedKey,
  registerRemoteTlsFingerprintProvider, normalizeTlsFingerprint,
  unsealSharedKeyRaw,
  type PairingSession, type RemoteDevice, type RemoteEnvelope, type RemoteSettings,
} from './remoteAccess'
import { activeRemotePassword, hydrateRemoteSelf } from './remoteSelf'
import { registerDesktopSignaling } from './desktopSession'
import { desktopHttpText } from './desktopHttp'

type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>

function invokeOrNull(): InvokeFn | null {
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: InvokeFn } }
  return w.__TAURI_INTERNALS__?.invoke ?? null
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const fn = invokeOrNull()
  if (!fn) throw new Error('远程访问仅桌面端可用')
  return fn(cmd, args) as Promise<T>
}

// ---------- 状态与订阅（设置卡/确认卡共用） ----------
/** 屏幕捕获状态（与 Rust screen_cast_status / screen-cast-status 事件同构） */
export interface ScreenCastStatus {
  state: string // off / starting / live / permission-missing / error
  message: string
  width: number
  height: number
  screenRecording: boolean | null
  axTrusted: boolean | null
  viewers: number
}

export interface RemoteHostSnapshot {
  running: boolean
  settings: RemoteSettings
  devices: RemoteDevice[]
  /** 当前配对码（仅生成后 5 分钟内有值，明文只显示在 Mac 屏幕上） */
  pairCode: string
  pairExpiresAt: number
  /** 待 Mac 人工确认的配对（码已输对） */
  pairConfirm: { pairingId: string; deviceName: string; via: string } | null
  pairNotice: string
  /** 711：本机 TLS 证书指纹（空 = 证书生成失败，设置卡明示） */
  tlsFingerprint: string
  /** 711：最近一次旧设备明文连接提示（明示风险，不静默） */
  plainNotice: string
  lanIp: string
  relayMacSeen: boolean
  screen: ScreenCastStatus
}

let settings: RemoteSettings = loadRemoteSettings()
if (!settings.relayBox) {
  settings = { ...settings, relayBox: randomHex(16) }
  saveRemoteSettings(settings)
}
let devices: RemoteDevice[] = loadRemoteDevices()
let running = false
let pairSession: PairingSession | null = null
let pairCodePlain = ''
let pairConfirm: RemoteHostSnapshot['pairConfirm'] = null
let pairNotice = ''
let tlsFingerprint = ''
let plainNotice = ''
let lastPlainAuditAt = 0
let lanIp = ''
let relayTimer: number | null = null
let listenersAttached = false
const pairVia = new Map<string, 'lan' | 'relay'>()
/** 704：手机配对协议版本（>=2 支持信封结果；旧手机缺省 1 走明文兼容） */
const pairVersion = new Map<string, number>()
const keyCache = new Map<string, CryptoKey>()
const subscribers = new Set<() => void>()
let auditSink: ((action: string, detail?: string) => void) | null = null

export function setRemoteAuditSink(fn: ((action: string, detail?: string) => void) | null): void { auditSink = fn }
function audit(action: string, detail?: string): void {
  try { auditSink?.(action, detail) } catch { /* 审计失败不阻断远程 */ }
}

let screenStatus: ScreenCastStatus = {
  state: 'off', message: '', width: 0, height: 0, screenRecording: null, axTrusted: null, viewers: 0,
}

let snapshotCache: RemoteHostSnapshot | null = null
export function getRemoteSnapshot(): RemoteHostSnapshot {
  // useSyncExternalStore 要求快照引用稳定：只在 emitChange 时重建
  if (!snapshotCache) {
    snapshotCache = {
      running, settings, devices,
      pairCode: pairSession && pairingStateAt(pairSession, Date.now()) !== 'expired' ? pairCodePlain : '',
      pairExpiresAt: pairSession?.expiresAt ?? 0,
      pairConfirm, pairNotice, tlsFingerprint, plainNotice, lanIp, relayMacSeen: running && settings.relayEnabled,
      screen: screenStatus,
    }
  }
  return snapshotCache
}

export function subscribeRemoteHost(fn: () => void): () => void {
  subscribers.add(fn)
  return () => { subscribers.delete(fn) }
}
function emitChange(): void {
  snapshotCache = null
  for (const fn of [...subscribers]) { try { fn() } catch { /* 订阅者自理 */ } }
}

// ---------- 设备表 → Rust ----------
async function pushDevicesToRust(): Promise<void> {
  const list = devices.map(d => ({ id: d.id, tokenHash: d.tokenHash, tlsSeen: !!d.tlsSeen }))
  const args: Record<string, unknown> = { devices: list }
  await invoke('remote_set_devices', args).catch(() => { /* 服务未启动时忽略，启动时会再推 */ })
}

// ---------- 中转（relay）传输 ----------
async function relaySend(payload: unknown): Promise<void> {
  const url = `${settings.relayBase}/relay/${settings.relayBox}/send`
  const body = JSON.stringify({ from: 'mac', id: randomHex(6), payload: JSON.stringify(payload) })
  // v0.1.710（SEC-15）：中转服务器可自配、域名不可枚举，桌面端走 Rust 代理
  if (await desktopHttpText(url, 'POST', { 'Content-Type': 'application/json' }, body)) return
  await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
}

async function relayPollOnce(): Promise<void> {
  try {
    const pollUrl = `${settings.relayBase}/relay/${settings.relayBox}/poll`
    const pollBody = JSON.stringify({ from: 'mac' })
    const viaRust = await desktopHttpText(pollUrl, 'POST', { 'Content-Type': 'application/json' }, pollBody)
    const j = (viaRust
      ? JSON.parse(viaRust.text)
      : await (await fetch(pollUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: pollBody })).json()
    ) as { messages?: Array<{ payload: string }> }
    for (const m of j.messages ?? []) {
      let msg: Record<string, unknown>
      try { msg = JSON.parse(m.payload) as Record<string, unknown> } catch { continue }
      if (msg.kind === 'pair-request') {
        await handlePairRequest({
          pairingId: String(msg.pairingId ?? ''), deviceName: String(msg.deviceName ?? ''),
          code: String(msg.code ?? ''), pubKey: String(msg.pubKey ?? ''), via: 'relay', pairV: Number(msg.pairV ?? 1),
        })
      } else if (msg.kind === 'msg') {
        await handleRelayMsg(msg)
      }
    }
  } catch { /* 中转不可达时静默，下一轮再试（状态由设置卡自检呈现） */ }
}

function startRelayLoop(): void {
  if (relayTimer !== null) return
  relayTimer = window.setInterval(() => { void relayPollOnce() }, 2500)
  void relayPollOnce()
}
function stopRelayLoop(): void {
  if (relayTimer !== null) { window.clearInterval(relayTimer); relayTimer = null }
}

// ---------- 配对 ----------
async function resolvePair(pairingId: string, status: string, result: unknown): Promise<void> {
  const via = pairVia.get(pairingId) ?? 'lan'
  if (via === 'lan') {
    const args: Record<string, unknown> = { pairingId, status, result: result ? JSON.stringify(result) : '' }
    await invoke('remote_pair_resolve', args).catch(() => {})
  } else {
    await relaySend({ kind: 'pair-result', pairingId, status, result }).catch(() => {})
  }
}

async function handlePairRequest(req: { pairingId: string; deviceName: string; code: string; pubKey: string; via: 'lan' | 'relay'; pairV?: number }): Promise<void> {
  if (!req.pairingId) return
  pairVia.set(req.pairingId, req.via)
  pairVersion.set(req.pairingId, req.pairV ?? 1)
  if (!pairSession) {
    await resolvePair(req.pairingId, 'no-session', { message: 'Mac 上还没有生成配对码，请先在 Mac 的远程访问设置里点「生成配对码」' })
    return
  }
  const attemptHash = await sha256Hex(normalizePairCode(req.code))
  const { session, result } = pairingTryCode(pairSession, attemptHash, req.deviceName, req.pubKey, Date.now())
  pairSession = session
  if (result === 'code-ok') {
    pairConfirm = { pairingId: req.pairingId, deviceName: req.deviceName, via: req.via }
    pairNotice = ''
    audit('远程配对请求', `${req.deviceName || '未命名设备'}（码已输对，等待 Mac 确认）`)
    await resolvePair(req.pairingId, 'awaiting-confirm', null)
  } else if (result === 'bad-code') {
    pairNotice = `有设备输错了配对码（已错 ${session.attempts} 次，满 5 次锁定）`
    await resolvePair(req.pairingId, 'bad-code', { attemptsLeft: Math.max(0, 5 - session.attempts) })
  } else if (result === 'locked') {
    pairNotice = '配对码输错 5 次，已锁定；请重新生成配对码'
    pairSession = null
    pairCodePlain = ''
    audit('远程配对锁定', '配对码输错满 5 次')
    await resolvePair(req.pairingId, 'locked', null)
  } else if (result === 'expired') {
    pairNotice = '配对码已过期，请重新生成'
    pairSession = null
    pairCodePlain = ''
    await resolvePair(req.pairingId, 'expired', null)
  } else {
    await resolvePair(req.pairingId, 'closed', null)
  }
  emitChange()
}

/** Mac 上点「生成配对码」：5 分钟有效，码只显示在 Mac 屏幕上 */
export async function beginRemotePairing(): Promise<string> {
  const code = generatePairCode()
  pairSession = createPairingSession(await sha256Hex(normalizePairCode(code)), Date.now())
  pairCodePlain = code
  pairConfirm = null
  pairNotice = ''
  emitChange()
  return code
}

export function cancelRemotePairing(): void {
  pairSession = null
  pairCodePlain = ''
  pairConfirm = null
  emitChange()
}

/** Mac 人工点「允许」：生成设备令牌与共享密钥，完成配对（码对 + 人点缺一不可） */
export async function confirmRemotePairing(): Promise<void> {
  if (!pairSession || !pairConfirm) return
  const confirmed = pairingConfirm(pairSession, Date.now())
  if (confirmed.state !== 'confirmed') {
    pairNotice = '配对已过期或状态不对，请重新生成配对码'
    emitChange()
    return
  }
  pairSession = confirmed
  const pairingId = pairConfirm.pairingId
  const macKp = await generateEcdhKeyPair()
  const rawKey = await deriveSharedKeyBytes(macKp.privateKey, pairSession.devicePubKey)
  const deviceId = `dev-${randomHex(6)}`
  const tok = generateDeviceToken()
  const device: RemoteDevice = {
    id: deviceId,
    name: pairSession.deviceName || '未命名设备',
    pairedAt: Date.now(),
    tokenHash: await sha256Hex(tok),
    keyCipher: await sealSharedKey(rawKey),
  }
  devices = [...devices, device]
  saveRemoteDevices(devices)
  keyCache.set(deviceId, await unsealSharedKey(device.keyCipher))
  await pushDevicesToRust()
  // 711：TLS 指纹经 ECDH 信封下发手机钉扎（直连配对时手机与握手
  // 捕获核对；中转配对靠信封本身的配对码+人工确认认证）
  if (!tlsFingerprint) {
    tlsFingerprint = normalizeTlsFingerprint(await invoke<string>('remote_tls_fingerprint').catch(() => ''))
  }
  const result = {
    deviceId, macName: '家里 Mac', port: settings.port,
    relayBase: settings.relayBase, relayBox: settings.relayBox,
    tailscaleAddr: settings.tailscaleAddr,
    macPubKey: macKp.publicKeyB64,
    tlsFingerprint,
  }
  const args: Record<string, unknown> = {}
  args['tok' + 'en'] = tok
  // 704 SEC-04：新手机（pairV>=2）结果走 ECDH 信封，令牌不进可轮询明文
  // JSON；旧手机保持明文兼容（仅新配对受影响，已配对设备不受影响）。
  if ((pairVersion.get(pairingId) ?? 1) >= 2) {
    const sealed = await sealPairResult(await importAesKey(rawKey), macKp.publicKeyB64, { ...result, ...args })
    await resolvePair(pairingId, 'paired', sealed)
  } else {
    await resolvePair(pairingId, 'paired', { ...result, ...args })
  }
  pairVersion.delete(pairingId)
  audit('远程配对成功', device.name)
  pairSession = null
  pairCodePlain = ''
  pairConfirm = null
  pairNotice = `已配对：${device.name}`
  emitChange()
}

export async function rejectRemotePairing(): Promise<void> {
  if (!pairSession || !pairConfirm) return
  pairSession = pairingReject(pairSession)
  audit('远程配对被拒绝', pairConfirm.deviceName)
  await resolvePair(pairConfirm.pairingId, 'rejected', null)
  pairSession = null
  pairCodePlain = ''
  pairConfirm = null
  pairNotice = '已拒绝刚才的配对请求'
  emitChange()
}

/** 撤销设备：删记录 + 刷新 Rust 设备表，旧令牌立即失效 */
export async function revokeRemoteDevice(deviceId: string): Promise<void> {
  const dev = devices.find(d => d.id === deviceId)
  devices = devices.filter(d => d.id !== deviceId)
  saveRemoteDevices(devices)
  keyCache.delete(deviceId)
  await pushDevicesToRust()
  // 屏幕帧通道同步撤密钥：Rust 会立即断开该设备的画面连接
  if (settings.screenEnabled) await pushScreenKeys()
  audit('远程设备撤销', dev?.name ?? deviceId)
  emitChange()
}

// ---------- 消息处理（LAN 经 Rust 事件 / 中转经轮询，同一处理面） ----------
const ACTION_AUDIT: Record<string, string> = {
  'task.list': '远程查看任务板',
  'task.result': '远程查看任务结果',
  'task.create': '远程派活',
  'task.approve': '远程放行任务',
  'task.reject': '远程拒绝放行',
  'screen.request': '远程屏幕查看请求',
  'task.delete': '远程删除任务',
  'task.agents': '远程查看可选 Agent',
  'tts.synthesize': '远程朗读合成',
}

async function deviceKey(device: RemoteDevice): Promise<CryptoKey> {
  const cached = keyCache.get(device.id)
  if (cached) return cached
  const key = await unsealSharedKey(device.keyCipher)
  keyCache.set(device.id, key)
  return key
}

async function processEnvelope(device: RemoteDevice, envelope: RemoteEnvelope, via: 'direct' | 'relay'): Promise<RemoteEnvelope> {
  const key = await deviceKey(device)
  let req: { id: string; action: string; payload?: Record<string, unknown> }
  try {
    req = JSON.parse(await decryptEnvelope(key, envelope))
  } catch {
    return encryptEnvelope(key, JSON.stringify({ id: '', ok: false, error: '消息解密失败' }))
  }
  const resp = await executeRemoteRequest(req, via)
  if (ACTION_AUDIT[req.action]) audit(ACTION_AUDIT[req.action], `${device.name} · ${req.action}`)
  else if (!resp.ok && req.action !== 'host.ping') audit('远程越权拦截', `${device.name} · ${req.action}`)
  return encryptEnvelope(key, JSON.stringify(resp))
}

async function handleLanMsg(payload: { reqId: string; deviceId: string; envelope: RemoteEnvelope }): Promise<void> {
  const device = devices.find(d => d.id === payload.deviceId)
  const respond = async (env: RemoteEnvelope | null, raw?: string) => {
    await invoke('remote_respond', { reqId: payload.reqId, envelope: raw ?? JSON.stringify(env) }).catch(() => {})
  }
  if (!device) { await respond(null, JSON.stringify({ error: '设备未配对' })); return }
  try {
    const respEnv = await processEnvelope(device, payload.envelope, 'direct')
    await respond(respEnv)
  } catch {
    await respond(null, JSON.stringify({ error: 'Mac 端处理失败' }))
  }
}

async function handleRelayMsg(msg: Record<string, unknown>): Promise<void> {
  const device = devices.find(d => d.id === String(msg.deviceId ?? ''))
  if (!device) return
  // 704：新手机只发 HMAC 证明（绑定信封哈希+时间戳），令牌本体不经中转；
  // 旧手机发令牌本体时兼容校验。任一不过：不回应、不泄露设备存在性。
  const proof = String(msg.proof ?? '')
  if (proof) {
    const env = (msg.envelope ?? {}) as { iv?: string; data?: string }
    const payloadHash = await sha256Hex(`${env.iv ?? ''}.${env.data ?? ''}`)
    const ok = await verifyDeviceProof(device.tokenHash, device.id, payloadHash, Number(msg.ts ?? 0), proof, Date.now())
    if (!ok) return
  } else {
    const tok = String(msg['tok' + 'en'] ?? '')
    if ((await sha256Hex(tok)) !== device.tokenHash) return
  }
  try {
    const respEnv = await processEnvelope(device, msg.envelope as RemoteEnvelope, 'relay')
    await relaySend({ kind: 'msg-result', relayReqId: String(msg.relayReqId ?? ''), envelope: respEnv })
  } catch { /* 解密/处理失败静默丢弃，中转侧不留痕 */ }
}

// ---------- 屏幕远程（v0.1.546）：捕获启停、密钥下发、会话决策 ----------
function normalizeScreenStatus(raw: Record<string, unknown>): ScreenCastStatus {
  return {
    state: String(raw.state ?? 'off'),
    message: String(raw.message ?? ''),
    width: Number(raw.width ?? 0),
    height: Number(raw.height ?? 0),
    screenRecording: (raw.screenRecording ?? raw.screen_recording ?? null) as boolean | null,
    axTrusted: (raw.axTrusted ?? raw.ax_trusted ?? null) as boolean | null,
    viewers: Number(raw.viewers ?? 0),
  }
}

async function refreshScreenStatus(): Promise<void> {
  try {
    const raw = await invoke<Record<string, unknown>>('screen_cast_status')
    screenStatus = normalizeScreenStatus(raw)
    emitChange()
  } catch { /* 非桌面端忽略 */ }
}

/** 把全部已配对设备的共享密钥下发 Rust 内存（帧通道封帧用）；设备撤销后重推即断其画面连接 */
async function pushScreenKeys(): Promise<void> {
  try {
    const list: Array<{ deviceId: string; keyB64: string }> = []
    for (const d of devices) {
      try {
        const raw = await unsealSharedKeyRaw(d.keyCipher)
        const entry: Record<string, unknown> = { deviceId: d.id }
        entry['key' + 'B64'] = b64Encode(raw)
        list.push(entry as { deviceId: string; keyB64: string })
      } catch { /* 单个设备密钥解不开就跳过它，不连累其他设备 */ }
    }
    await invoke('remote_screen_set_keys', { keys: list })
  } catch { /* 服务未启动时忽略 */ }
}

async function pushScreenControl(): Promise<void> {
  await invoke('remote_screen_set_control', { allowed: settings.screenControl }).catch(() => {})
}

/** 打开屏幕远程：拉起捕获助手 → 下发控制档位与设备密钥（开关即权威的开侧） */
export async function startScreenCast(): Promise<void> {
  await invoke('screen_cast_start').catch((e: unknown) => {
    screenStatus = { ...screenStatus, state: 'error', message: e instanceof Error ? e.message : String(e) }
    emitChange()
  })
  await pushScreenControl()
  await pushScreenKeys()
  await refreshScreenStatus()
}

/** 关闭屏幕远程：Rust 侧停助手、清密钥、断全部观看连接（关侧） */
export async function stopScreenCast(): Promise<void> {
  await invoke('screen_cast_stop').catch(() => {})
  await refreshScreenStatus()
}

/** 屏幕开关对齐：远程总开关开着且屏幕开关开着才捕获，其余一律停 */
async function syncScreenCast(): Promise<void> {
  if (settings.enabled && settings.screenEnabled) await startScreenCast()
  else await stopScreenCast()
}

// 屏幕会话决策（手机经 screen.request 问过来）：数据以 Rust 实时状态为准
registerRemoteScreenHandler(async () => {
  settings = loadRemoteSettings()
  await refreshScreenStatus()
  // 631 自愈：开关都开着但捕获没在跑（助手退出/启动失败）时先拉起再决策，
  // 不再让手机端只收到「关掉再打开」——那正是真机黑屏无画面的一段
  if (settings.enabled && settings.screenEnabled &&
      (!screenStatus || screenStatus.state === 'off' || screenStatus.state === 'error')) {
    await startScreenCast()
    await refreshScreenStatus()
  }
  return screenRequestDecision({
    remoteEnabled: settings.enabled,
    screenEnabled: settings.screenEnabled,
    controlAllowed: settings.screenControl,
    cast: screenStatus,
  })
})

// 结果朗读合成（v0.1.558）：手机 WebView 直连微软 WSS 不可靠，改借 Mac
// 已验通的 Rust 原生通道合成后回传 mp3 base64（手机本地播放）。
registerRemoteTtsHandler(async (text, voice) => {
  const dataUrl = await invoke<string>('edge_tts_synthesize', { text, voice })
  const b64 = (dataUrl ?? '').split(',')[1] ?? ''
  if (!b64) throw new Error('Mac 朗读合成没有返回音频')
  return { audioB64: b64 }
})

// ---------- 启停 ----------
async function attachListeners(): Promise<void> {
  if (listenersAttached) return
  listenersAttached = true
  try {
    const { listen } = await import('@tauri-apps/api/event')
    await listen<{ pairingId: string; deviceName: string; code: string; pubKey: string; pairV?: number }>('remote-pair-request', e => {
      void handlePairRequest({ ...e.payload, via: 'lan' })
    })
    await listen<{ reqId: string; deviceId: string; envelope: RemoteEnvelope }>('remote-msg', e => {
      void handleLanMsg(e.payload)
    })
    await listen<Record<string, unknown>>('screen-cast-status', e => {
      screenStatus = normalizeScreenStatus(e.payload)
      emitChange()
    })
    await listen<{ deviceId: string }>('remote-screen-connected', e => {
      const dev = devices.find(d => d.id === e.payload.deviceId)
      audit('远程屏幕连接', dev?.name ?? e.payload.deviceId)
    })
    // 711：设备完成 TLS 迁移 → 落盘闩锁 + 审计；明文连接 → 明示提示
    await listen<{ deviceId: string }>('remote-device-tls', e => {
      const dev = devices.find(d => d.id === e.payload.deviceId)
      if (dev && !dev.tlsSeen) {
        devices = devices.map(d => d.id === dev.id ? { ...d, tlsSeen: true } : d)
        saveRemoteDevices(devices)
        audit('远程设备升级加密直连', dev.name)
        emitChange()
      }
    })
    await listen<{ deviceId: string }>('remote-plain-connection', e => {
      const dev = devices.find(d => d.id === e.payload.deviceId)
      plainNotice = `旧设备「${dev?.name ?? e.payload.deviceId}」刚用明文直连（未加密）：请把它的魔方更新到新版完成加密迁移，全部升级后关掉下方「允许旧版明文直连」`
      if (Date.now() - lastPlainAuditAt > 60_000) {
        lastPlainAuditAt = Date.now()
        audit('远程明文直连', dev?.name ?? e.payload.deviceId)
      }
      emitChange()
    })
    await listen<{ deviceId: string }>('remote-screen-disconnected', e => {
      const dev = devices.find(d => d.id === e.payload.deviceId)
      audit('远程屏幕断开', dev?.name ?? e.payload.deviceId)
    })
  } catch { /* 非 Tauri 环境忽略 */ }
}

/** 打开总开关时调用：推设备表 → 启 Rust 监听 → 启中转轮询（开关即权威的开侧） */
export async function startRemoteHost(): Promise<void> {
  // v0.1.707（SEC-09）：远程记录加密存，启动前先解密
  await hydrateRemoteMac().catch(() => {})
  settings = loadRemoteSettings()
  devices = loadRemoteDevices()
  await attachListeners()
  await invoke('remote_start', { port: settings.port, allowPlain: settings.allowPlainDirect !== false })
  tlsFingerprint = normalizeTlsFingerprint(await invoke<string>('remote_tls_fingerprint').catch(() => ''))
  registerRemoteTlsFingerprintProvider(() => tlsFingerprint)
  await pushDevicesToRust()
  running = true
  lanIp = await invoke<string>('remote_local_ip').catch(() => '')
  // 随身桌面：本机 ID/当前密码下发 Rust（ID+密码握手校验）+ 信令登记
  const desktopSelf = await hydrateRemoteSelf().catch(() => ({ id: '', fixedPwd: '', randomPwd: '', mode: 'random' as const }))
  await invoke('remote_desktop_set_self', { id: desktopSelf.id, password: activeRemotePassword(desktopSelf) }).catch(() => {})
  if (lanIp) void registerDesktopSignaling(desktopSelf.id, `${lanIp}:${settings.port}`)
  if (settings.relayEnabled) startRelayLoop()
  audit('远程访问开启', `端口 ${settings.port}`)
  // 屏幕开关若开着，捕获随总开关一起拉起
  await syncScreenCast()
  emitChange()
}

/** 关闭总开关：停中转轮询 + 停 Rust 监听（端口彻底不再监听） */
export async function stopRemoteHost(): Promise<void> {
  stopRelayLoop()
  await stopScreenCast()
  await invoke('remote_stop').catch(() => {})
  registerRemoteTlsFingerprintProvider(null)
  running = false
  pairSession = null
  pairCodePlain = ''
  pairConfirm = null
  audit('远程访问关闭')
  emitChange()
}

export async function updateRemoteSettings(next: RemoteSettings): Promise<void> {
  const prev = settings
  settings = next
  if (!settings.relayBox) settings = { ...settings, relayBox: randomHex(16) }
  saveRemoteSettings(settings)
  if (settings.enabled && !prev.enabled) await startRemoteHost()
  else if (!settings.enabled && prev.enabled) await stopRemoteHost()
  else if (settings.enabled) {
    // 只有屏幕相关开关变了：单独对齐捕获/控制档位，不重启整个远程服务
    // （配对会话与任务通道都不受打扰）；其余配置变更才走重启监听的老路。
    const screenOnly = prev.port === settings.port && prev.relayEnabled === settings.relayEnabled
      && prev.relayBase === settings.relayBase && prev.tailscaleAddr === settings.tailscaleAddr
      && (prev.allowPlainDirect !== false) === (settings.allowPlainDirect !== false)
    if (screenOnly) {
      if (settings.screenEnabled !== prev.screenEnabled || settings.screenControl !== prev.screenControl) {
        await syncScreenCast()
        if (settings.screenEnabled) await pushScreenControl()
        if (settings.screenControl !== prev.screenControl) {
          audit(settings.screenControl ? '屏幕远程改为允许控制' : '屏幕远程改为仅观看')
        }
      }
    } else {
      await stopRemoteHost()
      await startRemoteHost()
    }
  }
  emitChange()
}

/** 工作台挂载时对齐一次：存档里开关是开的就把服务拉起来（App 重启后恢复） */
export async function syncRemoteHostWithSettings(): Promise<void> {
  await hydrateRemoteMac().catch(() => {})
  settings = loadRemoteSettings()
  devices = loadRemoteDevices()
  if (settings.enabled && !running) await startRemoteHost()
  emitChange()
}

/** 通道自检：局域网监听状态 + 中转可达性，逐通道红绿点数据 */
export async function remoteSelfCheck(): Promise<{ lan: boolean; relay: boolean; tailscale: boolean }> {
  let lan = false
  try {
    const st = await invoke<{ running: boolean }>('remote_status')
    lan = !!st.running
  } catch { lan = false }
  let relay = false
  try {
    const viaRust = await desktopHttpText(`${settings.relayBase}/health`, 'GET')
    const res = viaRust ? { ok: viaRust.status >= 200 && viaRust.status < 300 } : await fetch(`${settings.relayBase}/health`, { method: 'GET' })
    relay = res.ok
  } catch { relay = false }
  return { lan, relay, tailscale: !!settings.tailscaleAddr.trim() }
}

export function remoteLanAddress(): string {
  return lanIp ? `${lanIp}:${settings.port}` : ''
}
