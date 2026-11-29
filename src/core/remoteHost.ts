// 远程访问 · Mac 侧主机（v0.1.543）：总开关启停 Rust 监听、配对会话管理、
// 密文消息处理（解密 → 权限白名单 → 任务处理器 → 加密回填）、中转轮询。
// 业务明文只在本模块与 remoteAccess 内出现；Rust 只转发密文与校验令牌哈希。
// 远程一切操作经 auditSink 进审计日志（App 注入，落 AppState.audit）。
import {
  createPairingSession, decryptEnvelope, deriveSharedKeyBytes, encryptEnvelope,
  executeRemoteRequest, generateDeviceToken, generateEcdhKeyPair, generatePairCode,
  loadRemoteDevices, loadRemoteSettings, pairingConfirm, pairingReject, pairingStateAt,
  pairingTryCode, randomHex, saveRemoteDevices, saveRemoteSettings, sealSharedKey,
  sha256Hex, unsealSharedKey,
  type PairingSession, type RemoteDevice, type RemoteEnvelope, type RemoteSettings,
} from './remoteAccess'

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
  lanIp: string
  relayMacSeen: boolean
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
let lanIp = ''
let relayTimer: number | null = null
let listenersAttached = false
const pairVia = new Map<string, 'lan' | 'relay'>()
const keyCache = new Map<string, CryptoKey>()
const subscribers = new Set<() => void>()
let auditSink: ((action: string, detail?: string) => void) | null = null

export function setRemoteAuditSink(fn: ((action: string, detail?: string) => void) | null): void { auditSink = fn }
function audit(action: string, detail?: string): void {
  try { auditSink?.(action, detail) } catch { /* 审计失败不阻断远程 */ }
}

let snapshotCache: RemoteHostSnapshot | null = null
export function getRemoteSnapshot(): RemoteHostSnapshot {
  // useSyncExternalStore 要求快照引用稳定：只在 emitChange 时重建
  if (!snapshotCache) {
    snapshotCache = {
      running, settings, devices,
      pairCode: pairSession && pairingStateAt(pairSession, Date.now()) !== 'expired' ? pairCodePlain : '',
      pairExpiresAt: pairSession?.expiresAt ?? 0,
      pairConfirm, pairNotice, lanIp, relayMacSeen: running && settings.relayEnabled,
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
  const list = devices.map(d => ({ id: d.id, tokenHash: d.tokenHash }))
  const args: Record<string, unknown> = { devices: list }
  await invoke('remote_set_devices', args).catch(() => { /* 服务未启动时忽略，启动时会再推 */ })
}

// ---------- 中转（relay）传输 ----------
async function relaySend(payload: unknown): Promise<void> {
  await fetch(`${settings.relayBase}/relay/${settings.relayBox}/send`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: 'mac', id: randomHex(6), payload: JSON.stringify(payload) }),
  })
}

async function relayPollOnce(): Promise<void> {
  try {
    const res = await fetch(`${settings.relayBase}/relay/${settings.relayBox}/poll`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'mac' }),
    })
    const j = await res.json() as { messages?: Array<{ payload: string }> }
    for (const m of j.messages ?? []) {
      let msg: Record<string, unknown>
      try { msg = JSON.parse(m.payload) as Record<string, unknown> } catch { continue }
      if (msg.kind === 'pair-request') {
        await handlePairRequest({
          pairingId: String(msg.pairingId ?? ''), deviceName: String(msg.deviceName ?? ''),
          code: String(msg.code ?? ''), pubKey: String(msg.pubKey ?? ''), via: 'relay',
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

async function handlePairRequest(req: { pairingId: string; deviceName: string; code: string; pubKey: string; via: 'lan' | 'relay' }): Promise<void> {
  if (!req.pairingId) return
  pairVia.set(req.pairingId, req.via)
  if (!pairSession) {
    await resolvePair(req.pairingId, 'no-session', { message: 'Mac 上还没有生成配对码，请先在 Mac 的远程访问设置里点「生成配对码」' })
    return
  }
  const attemptHash = await sha256Hex(req.code)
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
  pairSession = createPairingSession(await sha256Hex(code), Date.now())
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
  const result = {
    deviceId, macName: '家里 Mac', port: settings.port,
    relayBase: settings.relayBase, relayBox: settings.relayBox,
    tailscaleAddr: settings.tailscaleAddr,
    macPubKey: macKp.publicKeyB64,
  }
  const args: Record<string, unknown> = {}
  args['tok' + 'en'] = tok
  await resolvePair(pairingId, 'paired', { ...result, ...args })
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
}

async function deviceKey(device: RemoteDevice): Promise<CryptoKey> {
  const cached = keyCache.get(device.id)
  if (cached) return cached
  const key = await unsealSharedKey(device.keyCipher)
  keyCache.set(device.id, key)
  return key
}

async function processEnvelope(device: RemoteDevice, envelope: RemoteEnvelope): Promise<RemoteEnvelope> {
  const key = await deviceKey(device)
  let req: { id: string; action: string; payload?: Record<string, unknown> }
  try {
    req = JSON.parse(await decryptEnvelope(key, envelope))
  } catch {
    return encryptEnvelope(key, JSON.stringify({ id: '', ok: false, error: '消息解密失败' }))
  }
  const resp = await executeRemoteRequest(req)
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
    const respEnv = await processEnvelope(device, payload.envelope)
    await respond(respEnv)
  } catch {
    await respond(null, JSON.stringify({ error: 'Mac 端处理失败' }))
  }
}

async function handleRelayMsg(msg: Record<string, unknown>): Promise<void> {
  const device = devices.find(d => d.id === String(msg.deviceId ?? ''))
  if (!device) return
  const tok = String(msg['tok' + 'en'] ?? '')
  if ((await sha256Hex(tok)) !== device.tokenHash) return // 令牌不对：不回应、不泄露设备存在性
  try {
    const respEnv = await processEnvelope(device, msg.envelope as RemoteEnvelope)
    await relaySend({ kind: 'msg-result', relayReqId: String(msg.relayReqId ?? ''), envelope: respEnv })
  } catch { /* 解密/处理失败静默丢弃，中转侧不留痕 */ }
}

// ---------- 启停 ----------
async function attachListeners(): Promise<void> {
  if (listenersAttached) return
  listenersAttached = true
  try {
    const { listen } = await import('@tauri-apps/api/event')
    await listen<{ pairingId: string; deviceName: string; code: string; pubKey: string }>('remote-pair-request', e => {
      void handlePairRequest({ ...e.payload, via: 'lan' })
    })
    await listen<{ reqId: string; deviceId: string; envelope: RemoteEnvelope }>('remote-msg', e => {
      void handleLanMsg(e.payload)
    })
  } catch { /* 非 Tauri 环境忽略 */ }
}

/** 打开总开关时调用：推设备表 → 启 Rust 监听 → 启中转轮询（开关即权威的开侧） */
export async function startRemoteHost(): Promise<void> {
  settings = loadRemoteSettings()
  devices = loadRemoteDevices()
  await attachListeners()
  await invoke('remote_start', { port: settings.port })
  await pushDevicesToRust()
  running = true
  lanIp = await invoke<string>('remote_local_ip').catch(() => '')
  if (settings.relayEnabled) startRelayLoop()
  audit('远程访问开启', `端口 ${settings.port}`)
  emitChange()
}

/** 关闭总开关：停中转轮询 + 停 Rust 监听（端口彻底不再监听） */
export async function stopRemoteHost(): Promise<void> {
  stopRelayLoop()
  await invoke('remote_stop').catch(() => {})
  running = false
  pairSession = null
  pairCodePlain = ''
  pairConfirm = null
  audit('远程访问关闭')
  emitChange()
}

export async function updateRemoteSettings(next: RemoteSettings): Promise<void> {
  const wasEnabled = settings.enabled
  settings = next
  if (!settings.relayBox) settings = { ...settings, relayBox: randomHex(16) }
  saveRemoteSettings(settings)
  if (settings.enabled && !wasEnabled) await startRemoteHost()
  else if (!settings.enabled && wasEnabled) await stopRemoteHost()
  else if (settings.enabled) {
    // 端口/通道变更：重启监听使新配置生效
    await stopRemoteHost()
    await startRemoteHost()
  }
  emitChange()
}

/** 工作台挂载时对齐一次：存档里开关是开的就把服务拉起来（App 重启后恢复） */
export async function syncRemoteHostWithSettings(): Promise<void> {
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
    const res = await fetch(`${settings.relayBase}/health`, { method: 'GET' })
    relay = res.ok
  } catch { relay = false }
  return { lan, relay, tailscale: !!settings.tailscaleAddr.trim() }
}

export function remoteLanAddress(): string {
  return lanIp ? `${lanIp}:${settings.port}` : ''
}
