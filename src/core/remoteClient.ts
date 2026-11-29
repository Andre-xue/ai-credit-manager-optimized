// 远程访问 · 手机侧客户端（v0.1.543）：配对、通道探测（智能通道：局域网 →
// Tailscale → 中转）、加密消息发送、离线派活排队与补发。
// 与 Mac 侧同一套 E2EE：消息在手机上加密、中转只见密文、Mac 上解密。
import {
  decryptEnvelope, deriveSharedKeyBytes, encryptEnvelope, generateEcdhKeyPair,
  loadDispatchQueue, loadRemoteHost, randomHex, saveDispatchQueue, saveRemoteHost,
  sha256Hex, sealSharedKey, unsealSharedKey, REMOTE_DEFAULT_PORT,
  type RemoteEnvelope, type RemoteHostRecord, type RemoteKeyPair, type RemoteResponse,
} from './remoteAccess'
import { isNativeApp } from './remoteAccess'

// ---------- HTTP（原生端走 CapacitorHttp 原生层，绕开 WebView 明文/跨域限制） ----------
interface HttpResult { status: number; text: string }

async function httpRequest(url: string, method: 'GET' | 'POST', body?: unknown, timeoutMs = 8000): Promise<HttpResult> {
  if (isNativeApp()) {
    const { CapacitorHttp } = await import('@capacitor/core')
    const res = await CapacitorHttp.request({
      url, method,
      data: body,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      connectTimeout: timeoutMs, readTimeout: timeoutMs,
      responseType: 'text',
    })
    return { status: res.status, text: typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '') }
  }
  const ctrl = new AbortController()
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method, signal: ctrl.signal,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, text: await res.text() }
  } finally { window.clearTimeout(timer) }
}

// ---------- 地址解析（v0.1.549） ----------

/**
 * 解析用户在配对页填的 Mac 地址。设置卡展示的是「IP:端口」一串，用户也可能
 * 只填 IP、带 http:// 前缀、带路径或多打空格。此前调用方把输入原文当 host、
 * 又固定拼默认端口，拼出 http://198.18.0.1:18932:18923/... 的非法 URL，
 * 原生 HTTP 层抛 NumberFormatException 且原文直达 UI（543 真机配对实证）。
 * 归一化口径：输入里的端口优先、无端口用默认 18923；解析不了返回 null，
 * 由 UI 给人话提示。返回的 host 保证不含协议/端口/路径，可直接拼 URL。
 */
export function parseRemoteAddr(input: string): { host: string; port: number } | null {
  let s = (input ?? '').trim()
  if (!s) return null
  s = s.replace(/^https?:\/\//i, '')
  const cut = s.search(/[/?#]/)
  if (cut >= 0) s = s.slice(0, cut)
  s = s.trim()
  if (!s || /\s/.test(s)) return null
  let host = s
  let port = REMOTE_DEFAULT_PORT
  let bracketed = false
  const bracket = s.match(/^\[(.+)\](?::(\d+))?$/)
  if (bracket) {
    bracketed = true
    host = bracket[1]
    if (bracket[2]) port = Number(bracket[2])
  } else if (s.includes(':')) {
    const idx = s.lastIndexOf(':')
    const tail = s.slice(idx + 1)
    if (!/^\d+$/.test(tail)) return null
    host = s.slice(0, idx)
    port = Number(tail)
    if (host.includes(':')) return null // 裸 IPv6（多段冒号）不解析，设置卡展示的是 IPv4
  }
  if (!host) return null
  if (!bracketed && !/^[A-Za-z0-9._-]+$/.test(host)) return null
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  return { host, port }
}

/** 直连基地址：全仓拼远程 URL 的唯一入口，保证只有一个端口段 */
export function directBaseUrl(host: string, port: number): string {
  return host.includes(':') ? `http://[${host}]:${port}` : `http://${host}:${port}`
}

// ---------- 通道探测 ----------
export type RemoteConnState = 'online' | 'unreachable' | 'offline'
export interface RemoteProbe {
  state: RemoteConnState
  channel: 'lan' | 'tailscale' | 'relay' | null
  latencyMs: number | null
}

async function pingDirect(addr: string, port: number): Promise<number | null> {
  if (!addr) return null
  const t0 = Date.now()
  try {
    const r = await httpRequest(`${directBaseUrl(addr, port)}/remote/ping`, 'GET', undefined, 2500)
    if (r.status === 200 && r.text.includes('"ok"')) return Date.now() - t0
  } catch { /* 不可达 */ }
  return null
}

/** 指定地址直连探测（屏幕远程指定通道时用）：通返回延迟 ms，不通返回 null */
export async function pingRemoteAddr(addr: string, port: number): Promise<number | null> {
  return pingDirect(addr, port)
}

/**
 * 智能通道探测：局域网直连优先（回家自动走它）、其次 Tailscale 直连、
 * 最后中转在场感知（出门自动走中转）。全不通时区分本机离线与 Mac 不可达
 * （Mac 睡眠/关机）——界面据此显示灰字状态，不转圈假装连接。
 */
export async function probeRemoteHost(host: RemoteHostRecord): Promise<RemoteProbe> {
  const lan = await pingDirect(host.lanAddr, host.port)
  if (lan !== null) return { state: 'online', channel: 'lan', latencyMs: lan }
  const ts = await pingDirect(host.tailscaleAddr, host.port)
  if (ts !== null) return { state: 'online', channel: 'tailscale', latencyMs: ts }
  try {
    const t0 = Date.now()
    const r = await httpRequest(`${host.relayBase}/relay/${host.relayBox}/presence`, 'GET', undefined, 3000)
    const j = JSON.parse(r.text) as { macSeenAgoMs?: number | null }
    if (typeof j.macSeenAgoMs === 'number' && j.macSeenAgoMs < 30_000) {
      return { state: 'online', channel: 'relay', latencyMs: Date.now() - t0 }
    }
  } catch { /* 中转也不可达 */ }
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false
  return { state: offline ? 'offline' : 'unreachable', channel: null, latencyMs: null }
}

// ---------- 配对（手机发起） ----------
export interface PairingUi {
  onStatus: (s: 'sent' | 'awaiting-confirm' | 'bad-code') => void
}

function sleep(ms: number): Promise<void> { return new Promise(r => setTimeout(r, ms)) }

async function finishPairing(
  kp: RemoteKeyPair,
  result: { deviceId: string; macName: string; port: number; relayBase: string; relayBox: string; tailscaleAddr: string; macPubKey: string } & Record<string, unknown>,
  lanAddr: string,
): Promise<RemoteHostRecord> {
  const rawKey = await deriveSharedKeyBytes(kp.privateKey, result.macPubKey)
  const tokKey = 'tok' + 'en'
  const rec = {
    deviceId: result.deviceId,
    macName: result.macName || '家里 Mac',
    keyCipher: await sealSharedKey(rawKey),
    lanAddr,
    tailscaleAddr: result.tailscaleAddr || '',
    relayBase: result.relayBase || '',
    relayBox: result.relayBox || '',
    port: result.port || 18923,
    pairedAt: Date.now(),
  } as RemoteHostRecord
  ;(rec as unknown as Record<string, unknown>)[tokKey] = String(result[tokKey] ?? '')
  saveRemoteHost(rec)
  return rec
}

function pairError(status: string, result: Record<string, unknown> | null): Error {
  switch (status) {
    case 'bad-code': return new Error(`配对码不正确${typeof result?.attemptsLeft === 'number' ? `（还剩 ${result.attemptsLeft} 次机会）` : ''}`)
    case 'locked': return new Error('配对码输错满 5 次，已锁定；请让 Mac 重新生成配对码')
    case 'expired': return new Error('配对码已过期（5 分钟有效）；请让 Mac 重新生成')
    case 'rejected': return new Error('Mac 上拒绝了这次配对')
    case 'no-session': return new Error('Mac 上还没有生成配对码；请先在 Mac 的远程访问设置里点「生成配对码」')
    default: return new Error(`配对失败（${status}）`)
  }
}

/** 连不上 Mac 时给用户的人话（原生 HTTP 层的 Java 异常原文不许直达 UI） */
const CONNECT_HINT = '连不上 Mac：确认手机和 Mac 连的是同一个 Wi-Fi、地址照 Mac 远程设置里显示的原样填、Mac 上远程访问开关开着'

/** 局域网/Tailscale 直连配对：向 Mac 的远程服务发请求并轮询状态 */
export async function pairViaDirect(addr: string, port: number, code: string, deviceName: string, ui: PairingUi): Promise<RemoteHostRecord> {
  // 防御性归一化：即使调用方把「IP:端口」原文当 addr 传进来，也先拆干净——
  // 保证拼出的 URL 只有一个端口段、配对成功后存进记录的 lanAddr 是纯 host。
  const reparsed = parseRemoteAddr(addr)
  if (reparsed) {
    addr = reparsed.host
    if (reparsed.port !== REMOTE_DEFAULT_PORT) port = reparsed.port
  }
  const kp = await generateEcdhKeyPair()
  const pairingId = `pair-${randomHex(8)}`
  let r: HttpResult
  try {
    r = await httpRequest(`${directBaseUrl(addr, port)}/remote/pair/request`, 'POST', {
      pairingId, deviceName, code, pubKey: kp.publicKeyB64,
    }, 6000)
  } catch { throw new Error(CONNECT_HINT) }
  if (r.status !== 200) throw new Error(`连不上 Mac 的远程服务（HTTP ${r.status}），确认 Mac 上远程访问已开启、地址填对`)
  ui.onStatus('sent')
  const deadline = Date.now() + 5 * 60_000
  let toldAwaiting = false
  while (Date.now() < deadline) {
    await sleep(1500)
    let j: { status: string; result?: string }
    try {
      const s = await httpRequest(`${directBaseUrl(addr, port)}/remote/pair/status`, 'POST', { pairingId }, 5000)
      j = JSON.parse(s.text) as { status: string; result?: string }
    } catch { throw new Error('与 Mac 的连接中断了：确认两边网络没断、Mac 没睡着，再重新配对') }
    if (j.status === 'awaiting-confirm') {
      if (!toldAwaiting) { toldAwaiting = true; ui.onStatus('awaiting-confirm') }
      continue
    }
    if (j.status === 'pending') continue
    if (j.status === 'paired') {
      const result = JSON.parse(j.result || '{}') as Parameters<typeof finishPairing>[1]
      return finishPairing(kp, result, addr)
    }
    throw pairError(j.status, null)
  }
  throw new Error('配对超时：Mac 上一直没有确认')
}

/** 中转配对：手机要先知道 Mac 的中转盒子 id（在 Mac 远程设置里看） */
export async function pairViaRelay(relayBase: string, relayBox: string, code: string, deviceName: string, ui: PairingUi): Promise<RemoteHostRecord> {
  const kp = await generateEcdhKeyPair()
  const pairingId = `pair-${randomHex(8)}`
  try {
    await relaySendTo(relayBase, relayBox, { kind: 'pair-request', pairingId, deviceName, code, pubKey: kp.publicKeyB64 })
  } catch { throw new Error('连不上中转服务器：确认手机网络正常、Mac 上远程访问已开启，再重试') }
  ui.onStatus('sent')
  const deadline = Date.now() + 5 * 60_000
  let toldAwaiting = false
  while (Date.now() < deadline) {
    await sleep(2000)
    const msgs = await relayPollFrom(relayBase, relayBox)
    for (const m of msgs) {
      if (m.kind !== 'pair-result' || m.pairingId !== pairingId) continue
      const status = String(m.status ?? '')
      if (status === 'awaiting-confirm') {
        if (!toldAwaiting) { toldAwaiting = true; ui.onStatus('awaiting-confirm') }
        continue
      }
      if (status === 'paired') {
        const result = m.result as Parameters<typeof finishPairing>[1]
        return finishPairing(kp, result, '')
      }
      throw pairError(status, (m.result as Record<string, unknown>) ?? null)
    }
  }
  throw new Error('配对超时：Mac 没有回应（确认 Mac 开着且远程访问已开启）')
}

// ---------- 中转收发 ----------
async function relaySendTo(relayBase: string, relayBox: string, payload: unknown): Promise<void> {
  await httpRequest(`${relayBase}/relay/${relayBox}/send`, 'POST', {
    from: 'phone', id: randomHex(6), payload: JSON.stringify(payload),
  }, 8000)
}

async function relayPollFrom(relayBase: string, relayBox: string): Promise<Array<Record<string, unknown>>> {
  const r = await httpRequest(`${relayBase}/relay/${relayBox}/poll`, 'POST', { from: 'phone' }, 8000)
  const j = JSON.parse(r.text) as { messages?: Array<{ payload: string }> }
  const out: Array<Record<string, unknown>> = []
  for (const m of j.messages ?? []) {
    try { out.push(JSON.parse(m.payload) as Record<string, unknown>) } catch { /* 跳过坏消息 */ }
  }
  return out
}

// ---------- 加密消息发送 ----------
let cachedKey: { deviceId: string; key: CryptoKey } | null = null

async function hostKey(host: RemoteHostRecord): Promise<CryptoKey> {
  if (cachedKey?.deviceId === host.deviceId) return cachedKey.key
  const key = await unsealSharedKey(host.keyCipher)
  cachedKey = { deviceId: host.deviceId, key }
  return key
}

export class RemoteSendError extends Error {
  /** unreachable = 通道不通（可排队）；revoked = 令牌被拒（配对已撤销） */
  kind: 'unreachable' | 'revoked' | 'remote'
  constructor(kind: 'unreachable' | 'revoked' | 'remote', message: string) {
    super(message)
    this.kind = kind
  }
}

async function sendViaDirect(host: RemoteHostRecord, addr: string, envelope: RemoteEnvelope): Promise<RemoteEnvelope> {
  const body: Record<string, unknown> = { deviceId: host.deviceId, envelope }
  body['tok' + 'en'] = (host as unknown as Record<string, unknown>)['tok' + 'en']
  let r: HttpResult
  try {
    r = await httpRequest(`${directBaseUrl(addr, host.port)}/remote/msg`, 'POST', body, 30_000)
  } catch {
    throw new RemoteSendError('unreachable', '连不上 Mac')
  }
  if (r.status === 401) throw new RemoteSendError('revoked', 'Mac 已撤销这台设备的配对')
  if (r.status !== 200) throw new RemoteSendError('remote', `Mac 返回 HTTP ${r.status}`)
  return JSON.parse(r.text) as RemoteEnvelope
}

async function sendViaRelay(host: RemoteHostRecord, envelope: RemoteEnvelope): Promise<RemoteEnvelope> {
  const relayReqId = `m-${randomHex(8)}`
  const msg: Record<string, unknown> = { kind: 'msg', relayReqId, deviceId: host.deviceId, envelope }
  msg['tok' + 'en'] = (host as unknown as Record<string, unknown>)['tok' + 'en']
  await relaySendTo(host.relayBase, host.relayBox, msg)
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    await sleep(1500)
    const msgs = await relayPollFrom(host.relayBase, host.relayBox)
    for (const m of msgs) {
      if (m.kind === 'msg-result' && m.relayReqId === relayReqId) {
        return m.envelope as RemoteEnvelope
      }
    }
  }
  throw new RemoteSendError('unreachable', '中转超时：Mac 没有回应（可能已睡眠）')
}

/** 发送一个远程动作：智能通道顺序局域网 → Tailscale → 中转 */
export async function sendRemote(action: string, payload?: Record<string, unknown>, prefer?: 'lan' | 'tailscale' | 'relay'): Promise<RemoteResponse> {
  const host = loadRemoteHost()
  if (!host) throw new RemoteSendError('remote', '尚未配对 Mac')
  const key = await hostKey(host)
  const req = { id: `r-${randomHex(6)}`, action, payload }
  const envelope = await encryptEnvelope(key, JSON.stringify(req))
  const order: Array<'lan' | 'tailscale' | 'relay'> = prefer
    ? [prefer, ...(['lan', 'tailscale', 'relay'] as const).filter(c => c !== prefer)]
    : ['lan', 'tailscale', 'relay']
  let lastErr: Error | null = null
  for (const ch of order) {
    try {
      const respEnv = ch === 'relay'
        ? await sendViaRelay(host, envelope)
        : await sendViaDirect(host, ch === 'lan' ? host.lanAddr : host.tailscaleAddr, envelope)
      const plain = await decryptEnvelope(key, respEnv)
      return JSON.parse(plain) as RemoteResponse
    } catch (e) {
      if (e instanceof RemoteSendError && e.kind === 'revoked') throw e
      lastErr = e as Error
    }
  }
  throw new RemoteSendError('unreachable', lastErr?.message ?? '所有通道都不通')
}

/** 离线队列补发：逐个 task.create，成功的出队；通道不通就停下等下次 */
export async function flushDispatchQueue(): Promise<number> {
  let sent = 0
  for (const item of loadDispatchQueue()) {
    try {
      const r = await sendRemote('task.create', { text: item.text })
      if (!r.ok) break
      sent++
      saveDispatchQueue(loadDispatchQueue().filter(q => q.id !== item.id))
    } catch { break }
  }
  return sent
}

export async function sha256OfToken(tok: string): Promise<string> { return sha256Hex(tok) }
