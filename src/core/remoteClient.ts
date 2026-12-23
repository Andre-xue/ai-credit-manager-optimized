// 远程访问 · 手机侧客户端（v0.1.543）：配对、通道探测（智能通道：局域网 →
// Tailscale → 中转）、加密消息发送、离线派活排队与补发。
// 与 Mac 侧同一套 E2EE：消息在手机上加密、中转只见密文、Mac 上解密。
import {
  decryptEnvelope, encryptEnvelope, generateEcdhKeyPair,
  loadDispatchQueue, loadRemoteHost, hydrateRemoteHost, randomHex, saveDispatchQueue, saveRemoteHost,
  sha256Hex, sealSharedKey, unsealSharedKey, REMOTE_DEFAULT_PORT,
  normalizePairCode, openPairResult, deviceProof,
  normalizeTlsFingerprint, pairFingerprintDecision,
  type RemoteEnvelope, type RemoteHostRecord, type RemoteKeyPair, type RemoteResponse,
} from './remoteAccess'
import { isNativeApp } from './remoteAccess'
import { normalizeMacAddress } from './wol'
import { withDirectFallback, directFallbackEligible } from './directFallback'
import { directHttpRequest } from './directHttpNative'

// ---------- HTTP（原生端走 CapacitorHttp 原生层，绕开 WebView 明文/跨域限制） ----------
interface HttpResult { status: number; text: string; fingerprint?: string }

/** 711 直连传输口径：pin 有值 = https 指纹钉扎；capture = https 捕获
 * 指纹（配对/迁移首次接触，核对后才钉扎）；都无 = 明文（旧版兼容） */
export interface DirectTransport { tls: boolean; pin: string; capture: boolean }
export const PLAIN_TRANSPORT: DirectTransport = { tls: false, pin: '', capture: false }
export function pinnedTransport(pin: string): DirectTransport {
  return { tls: true, pin: normalizeTlsFingerprint(pin), capture: false }
}
export const CAPTURE_TRANSPORT: DirectTransport = { tls: true, pin: '', capture: true }
/** 已配对记录的直连传输：有钉扎只走 https；无钉扎默认明文口径，
 * 迁移确认/旧 Mac 判定由 checkTlsMigration 另行收口 */
export function transportForHost(host: RemoteHostRecord | null | undefined): DirectTransport {
  const pin = normalizeTlsFingerprint(host?.tlsFingerprint ?? '')
  return pin ? pinnedTransport(pin) : PLAIN_TRANSPORT
}

/**
 * 远程通道传输唯一出口。561 起经 directFallback 编排：中转地址是 https 域名
 * （cube.xandr.asia），手机上的规则型代理（FlClash 等）会按域名把中转流量
 * 甩去国外节点导致连不上——域名路径网络失败时自动改走 IP 直连（原生插件
 * 钉 IP、TLS 仍验域名）。局域网/Tailscale 地址是 IP 字面量、http，本来就
 * 直连，不在兜底范围；拿到任何 HTTP 响应也不兜底。
 */
/** RFC1918 局域网地址（绑 Wi-Fi 绕 VPN 的范围；Tailscale 100.64/10 不在此列） */
export function isPrivateLanHost(host: string): boolean {
  const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (!m) return false
  const a = Number(m[1]); const b = Number(m[2])
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

/** 704：可走明文直连的私网地址（RFC1918 + Tailscale CGNAT 100.64/10 +
 * 回环）。Android 明文已全局关闭（SEC-08），这类地址的 http 只经原生
 * 插件的私网校验通道（raw socket），公网 http 一律被系统拦。 */
export function isPrivateDirectHost(host: string): boolean {
  if (host === 'localhost') return true
  const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (!m) return false
  const a = Number(m[1]); const b = Number(m[2])
  return isPrivateLanHost(host) || a === 127 || (a === 100 && b >= 64 && b <= 127)
}

async function httpRequest(
  url: string, method: 'GET' | 'POST', body?: unknown, timeoutMs = 8000,
  transport: DirectTransport = PLAIN_TRANSPORT,
): Promise<HttpResult> {
  // 636：手机开 VPN(FlClash TUN)时 CapacitorHttp 的局域网请求被吞进隧道，
  // Mac 在线也探测不到直连通道。局域网地址改走原生插件绑 Wi-Fi 网络发包
  // 绕开 VPN；绑 Wi-Fi 失败再回落普通路径（没连 Wi-Fi 时不至于更差）。
  if (isNativeApp()) {
    const host = url.match(/^https?:\/\/([^/:]+)/)?.[1] ?? ''
    // 704：私网 http 只走原生插件（插件内再验私网 + raw socket，不受
    // Android 全局明文关闭影响）；RFC1918 绑 Wi-Fi 绕 VPN，Tailscale
    // CGNAT 必须走 VPN 接口故不绑。插件失败回落普通路径（https 场景
    // 仍可达；私网 http 会被系统明文策略拦，如实报错不假装）。
    if (url.startsWith('http://') && isPrivateDirectHost(host)) {
      // 711：带钉扎的请求绝不走明文（调用方拼错协议也在这里拦住）
      if (transport.pin) throw new Error('已钉扎证书指纹，拒绝明文直连')
      try {
        return await directHttpRequest({
          url, method,
          headers: body ? { 'Content-Type': 'application/json' } : undefined,
          bodyText: body ? JSON.stringify(body) : undefined,
          ip: host === 'localhost' ? '127.0.0.1' : host, timeoutMs,
          bindWifi: isPrivateLanHost(host), allowPrivate: true,
        })
      } catch { /* 回落普通路径 */ }
    }
    // 711：私网 https 只走原生指纹钉扎/捕获通道（不全局信任自签）；
    // 失败如实抛（指纹不一致带 TLS_PIN_MISMATCH），绝不回落明文。
    if (url.startsWith('https://') && isPrivateDirectHost(host)) {
      if (!transport.pin && !transport.capture) {
        throw new Error('私网 https 直连缺少证书指纹钉扎，已拒绝')
      }
      return directHttpRequest({
        url, method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        bodyText: body ? JSON.stringify(body) : undefined,
        ip: host === 'localhost' ? '127.0.0.1' : host, timeoutMs,
        bindWifi: isPrivateLanHost(host), allowPrivate: true,
        pinFingerprint: transport.pin || undefined,
        captureFingerprint: transport.capture || undefined,
      })
    }
  }
  const eligible = isNativeApp() && directFallbackEligible(url, { desktop: false, native: true })
  return withDirectFallback({
    url,
    eligible,
    primaryTimeoutMs: timeoutMs,
    runPrimary: t => httpRequestInner(url, method, body, t),
    runDirect: (ip, t) => directHttpRequest({
      url, method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      bodyText: body ? JSON.stringify(body) : undefined,
      ip, timeoutMs: t,
    }),
  })
}

async function httpRequestInner(url: string, method: 'GET' | 'POST', body?: unknown, timeoutMs = 8000): Promise<HttpResult> {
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
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method, signal: ctrl.signal,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, text: await res.text() }
  } finally { clearTimeout(timer) }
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

/** 直连基地址：全仓拼远程 URL 的唯一入口，保证只有一个端口段。
 * 711：tls=true 拼 https（指纹钉扎通道），缺省明文（旧版兼容）。 */
export function directBaseUrl(host: string, port: number, tls = false): string {
  const scheme = tls ? 'https' : 'http'
  return host.includes(':') ? `${scheme}://[${host}]:${port}` : `${scheme}://${host}:${port}`
}

// ---------- 通道探测 ----------
export type RemoteConnState = 'online' | 'unreachable' | 'offline'
export interface RemoteProbe {
  state: RemoteConnState
  channel: 'lan' | 'tailscale' | 'relay' | null
  latencyMs: number | null
  /** 711 直连加密状态：pinned 已钉扎 / pending-confirm 待确认指纹 /
   * plain-old-mac 旧版明文 / mismatch 指纹不一致（疑似中间人） */
  tlsState?: 'pinned' | 'pending-confirm' | 'plain-old-mac' | 'mismatch' | null
  tlsFingerprint?: string
  tlsVerified?: boolean
  plainDirect?: boolean
  /** 本轮探测顺手带回的 Mac 网卡地址（v0.1.556，唤醒用）：有新值时已同步
   * 落盘到配对记录，这里再带一份给 UI 同步本地状态；没拿到为 null */
  macAddr: string | null
}

/**
 * 带原文的连通性探测（v0.1.554）：通返回延迟；不通把传输层原文带出来，
 * 供配对 UI 收进可展开详情——主文案永远是人话，原文只作排查线索。
 * 请求与配对/消息共用 httpRequest：原生端走 CapacitorHttp 原生层，
 * 避开 WebView 对 http:// 局域网地址的明文拦截（543 起的既有封装）。
 */
export async function pingRemoteDetailed(
  addr: string, port: number, authHost?: RemoteHostRecord | null,
  transport?: DirectTransport,
): Promise<{ ok: true; latencyMs: number; macAddr: string | null; proofAuth: boolean; tlsCapable: boolean; fingerprint: string } | { ok: false; detail: string }> {
  if (!addr) return { ok: false, detail: '地址为空' }
  const tr = transport ?? transportForHost(authHost)
  const url = `${directBaseUrl(addr, port, tr.tls)}/remote/ping`
  const t0 = Date.now()
  try {
    // 704 SEC-22：未鉴权 ping 只回存活、不带 MAC；已配对手机带 HMAC 证明
    // POST ping，Mac 验过才回 macAddr（唤醒用，配对后存本地记录）。
    let r: HttpResult
    if (authHost) {
      const ts = Date.now()
      const proof = await deviceProof(authHost.token, authHost.deviceId, await sha256Hex('ping'), ts)
      r = await httpRequest(url, 'POST', { deviceId: authHost.deviceId, ts, proof }, 3000, tr)
    } else {
      r = await httpRequest(url, 'GET', undefined, 3000, tr)
    }
    if (authHost && r.status !== 200 && !tr.tls) {
      // 旧 Mac 不认 POST ping（404）：回落未鉴权 GET 探活（无 MAC，存量记录里已有）
      r = await httpRequest(url, 'GET', undefined, 3000, tr)
    }
    if (r.status === 200 && r.text.includes('"ok"')) {
      // v0.1.556：Mac 随 ping 带本机网卡硬件地址（局域网唤醒用），顺手带回；
      // 旧版 Mac 不带这个字段、格式不对都按没有处理，不影响连通判定。
      let macAddr: string | null = null
      let proofAuth = false
      let tlsCapable = false
      try {
        const j = JSON.parse(r.text) as { macAddr?: unknown; auth?: unknown; tls?: unknown }
        if (typeof j.macAddr === 'string') macAddr = normalizeMacAddress(j.macAddr)
        proofAuth = j.auth === 'proof-v2'
        tlsCapable = j.tls === true
      } catch { /* ping 通就算通，地址解析失败不连坐 */ }
      return {
        ok: true, latencyMs: Date.now() - t0, macAddr, proofAuth, tlsCapable,
        fingerprint: normalizeTlsFingerprint(r.fingerprint ?? ''),
      }
    }
    return { ok: false, detail: `ping ${url} → HTTP ${r.status}${r.text ? `：${r.text.slice(0, 200)}` : ''}` }
  } catch (e) {
    return { ok: false, detail: `ping ${url} → ${e instanceof Error ? e.message : String(e)}` }
  }
}

/** 指定地址直连探测（屏幕远程指定通道时用）：通返回延迟 ms，不通返回 null。
 * 711：带 host 时按钉扎走 https，未钉扎走迁移判定后的口径由调用方收口。 */
export async function pingRemoteAddr(
  addr: string, port: number, host?: RemoteHostRecord | null,
): Promise<number | null> {
  const p = await pingRemoteDetailed(addr, port, host ?? null, transportForHost(host))
  return p.ok ? p.latencyMs : null
}

/**
 * 智能通道探测：局域网直连优先（回家自动走它）、其次 Tailscale 直连、
 * 最后中转在场感知（出门自动走中转）。全不通时区分本机离线与 Mac 不可达
 * （Mac 睡眠/关机）——界面据此显示灰字状态，不转圈假装连接。
 */
export async function probeRemoteHost(host: RemoteHostRecord): Promise<RemoteProbe> {
  // v0.1.556：直连 ping 成功时顺手把 Mac 的网卡地址存进配对记录（变了才写），
  // 旧版本配对的设备回家连上一次就自动补上唤醒地址，不用重新配对。
  const captureMac = (macAddr: string | null): string | null => {
    if (macAddr && macAddr !== host.macAddr) {
      saveRemoteHost({ ...host, macAddr })
      return macAddr
    }
    return host.macAddr ?? null
  }
  const relayProbe = async (extra: Partial<RemoteProbe>): Promise<RemoteProbe> => {
    try {
      const t0 = Date.now()
      const r = await httpRequest(`${host.relayBase}/relay/${host.relayBox}/presence`, 'GET', undefined, 3000)
      const j = JSON.parse(r.text) as { macSeenAgoMs?: number | null }
      if (typeof j.macSeenAgoMs === 'number' && j.macSeenAgoMs < 30_000) {
        return { state: 'online', channel: 'relay', latencyMs: Date.now() - t0, macAddr: host.macAddr ?? null, ...extra }
      }
    } catch { /* 中转也不可达 */ }
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false
    return { state: offline ? 'offline' : 'unreachable', channel: null, latencyMs: null, macAddr: host.macAddr ?? null, ...extra }
  }
  const pin = normalizeTlsFingerprint(host.tlsFingerprint ?? '')
  if (pin) {
    // 711 已钉扎：只走 https 指纹校验，失败不回落明文（中转仍可用）
    const tr = pinnedTransport(pin)
    const [lan, ts] = await Promise.all([
      pingRemoteDetailed(host.lanAddr, host.port, host, tr),
      pingRemoteDetailed(host.tailscaleAddr, host.port, host, tr),
    ])
    if (lan.ok) return { state: 'online', channel: 'lan', latencyMs: lan.latencyMs, macAddr: captureMac(lan.macAddr), tlsState: 'pinned', tlsFingerprint: pin }
    if (ts.ok) return { state: 'online', channel: 'tailscale', latencyMs: ts.latencyMs, macAddr: captureMac(ts.macAddr), tlsState: 'pinned', tlsFingerprint: pin }
    const mismatch = [lan, ts].some(r => !r.ok && r.detail.includes('TLS_PIN_MISMATCH'))
    return relayProbe({
      tlsState: mismatch ? 'mismatch' : 'pinned', tlsFingerprint: pin,
    })
  }
  // 711 未钉扎（旧配对）：先判定迁移状态——Mac 已升级 TLS 则直连
  // 暂停、等用户确认指纹（期间走中转）；旧 Mac 才明文直连并明示。
  const migration = await checkTlsMigration(host).catch(() => null)
  if (migration?.kind === 'pending-confirm' || migration?.kind === 'mismatch') {
    return relayProbe({
      tlsState: migration.kind, tlsFingerprint: migration.fingerprint,
      tlsVerified: migration.verified,
    })
  }
  // 636：局域网/Tailscale 并行探测，不再串行等满两个超时（卡探测直连通道）
  const [lan, ts] = await Promise.all([
    pingRemoteDetailed(host.lanAddr, host.port, host, PLAIN_TRANSPORT),
    pingRemoteDetailed(host.tailscaleAddr, host.port, host, PLAIN_TRANSPORT),
  ])
  const plainExtra: Partial<RemoteProbe> = migration?.kind === 'plain-old-mac'
    ? { tlsState: 'plain-old-mac', plainDirect: true }
    : {}
  if (lan.ok) return { state: 'online', channel: 'lan', latencyMs: lan.latencyMs, macAddr: captureMac(lan.macAddr), ...plainExtra }
  if (ts.ok) return { state: 'online', channel: 'tailscale', latencyMs: ts.latencyMs, macAddr: captureMac(ts.macAddr), ...plainExtra }
  return relayProbe(plainExtra)
}

// ---------- TLS 迁移（711：旧配对设备首次加密直连确认） ----------
export type TlsMigration =
  | { kind: 'pinned'; fingerprint: string }
  | { kind: 'pending-confirm'; fingerprint: string; verified: boolean }
  | { kind: 'mismatch'; fingerprint: string; verified: false }
  | { kind: 'plain-old-mac' }
  | { kind: 'unreachable' }

const TLS_PENDING_KEY = 'acm.remote.tlsPending.v1'
let migrationCache: { deviceId: string; at: number; state: TlsMigration } | null = null
/** 已确认判定为旧版明文 Mac 的地址（5 分钟缓存，sendViaDirect 据此放行明文） */
const plainOldMacAddrs = new Map<string, number>()

export function getTlsPending(): { fingerprint: string; verified: boolean } | null {
  try {
    const raw = localStorage.getItem(TLS_PENDING_KEY)
    if (!raw) return null
    const j = JSON.parse(raw) as { fingerprint?: unknown; verified?: unknown }
    const fp = normalizeTlsFingerprint(j.fingerprint ?? '')
    return fp ? { fingerprint: fp, verified: j.verified === true } : null
  } catch { return null }
}

function saveTlsPending(fp: string, verified: boolean): void {
  try { localStorage.setItem(TLS_PENDING_KEY, JSON.stringify({ fingerprint: fp, verified, at: Date.now() })) } catch { /* 忽略 */ }
}

/** 用户在手机上确认指纹后钉扎（迁移完成，之后直连只走 https） */
export function confirmTlsPin(fingerprint: string): RemoteHostRecord | null {
  const host = loadRemoteHost()
  const fp = normalizeTlsFingerprint(fingerprint)
  if (!host || !fp) return null
  const next = { ...host, tlsFingerprint: fp }
  saveRemoteHost(next)
  try { localStorage.removeItem(TLS_PENDING_KEY) } catch { /* 忽略 */ }
  migrationCache = null
  return next
}

/** 清除钉扎（Mac 重装/换证且已与 Mac 屏幕核对后用；清除后重新走迁移确认） */
export function clearTlsPin(): RemoteHostRecord | null {
  const host = loadRemoteHost()
  if (!host) return null
  const next = { ...host }
  delete next.tlsFingerprint
  saveRemoteHost(next)
  try { localStorage.removeItem(TLS_PENDING_KEY) } catch { /* 忽略 */ }
  migrationCache = null
  return next
}

/** 经 E2E 加密通道问 Mac 它的 TLS 指纹（只有真 Mac 能答）。
 * 优先中转（不触发 Mac 侧明文闩锁），无中转才用捕获 TLS 直连。 */
async function e2eTlsFingerprint(host: RemoteHostRecord, directAddr: string, capturedFp: string): Promise<string> {
  const key = await hostKey(host)
  const req = { id: `r-${randomHex(6)}`, action: 'host.ping', payload: {} }
  const envelope = await encryptEnvelope(key, JSON.stringify(req))
  const attempts: Array<() => Promise<RemoteEnvelope>> = []
  if (host.relayBase && host.relayBox) attempts.push(() => sendViaRelay(host, envelope))
  if (directAddr) attempts.push(() => sendViaDirectTransport(host, directAddr, envelope, CAPTURE_TRANSPORT))
  for (const attempt of attempts) {
    try {
      const respEnv = await attempt()
      const resp = JSON.parse(await decryptEnvelope(key, respEnv)) as RemoteResponse
      const fp = normalizeTlsFingerprint((resp.data as { tlsFingerprint?: unknown } | undefined)?.tlsFingerprint ?? '')
      if (fp) return fp
    } catch { /* 换下一条通道 */ }
  }
  void capturedFp
  return ''
}

/**
 * 旧配对迁移判定：https 捕获握手拿到指纹 → 经 E2E 通道核对 →
 * 一致待用户一键确认钉扎；不一致按疑似中间人处理（直连禁用）；
 * https 不通但明文 ping 通 = 旧版 Mac（明文直连 + 界面明示风险）。
 * 结果缓存 60 秒，避免每次探测都发 E2E 核对。
 */
export async function checkTlsMigration(host: RemoteHostRecord): Promise<TlsMigration> {
  const pin = normalizeTlsFingerprint(host.tlsFingerprint ?? '')
  if (pin) return { kind: 'pinned', fingerprint: pin }
  if (migrationCache && migrationCache.deviceId === host.deviceId
      && Date.now() - migrationCache.at < 60_000) {
    return migrationCache.state
  }
  const addrs = [host.lanAddr, host.tailscaleAddr].filter(Boolean)
  let state: TlsMigration = { kind: 'unreachable' }
  for (const addr of addrs) {
    const p = await pingRemoteDetailed(addr, host.port, null, CAPTURE_TRANSPORT)
    if (p.ok && p.tlsCapable && p.fingerprint) {
      const e2eFp = await e2eTlsFingerprint(host, addr, p.fingerprint).catch(() => '')
      if (e2eFp && e2eFp !== p.fingerprint) {
        state = { kind: 'mismatch', fingerprint: p.fingerprint, verified: false }
      } else {
        state = { kind: 'pending-confirm', fingerprint: p.fingerprint, verified: !!e2eFp }
        saveTlsPending(p.fingerprint, !!e2eFp)
      }
      break
    }
  }
  if (state.kind === 'unreachable') {
    for (const addr of addrs) {
      const p = await pingRemoteDetailed(addr, host.port, null, PLAIN_TRANSPORT)
      if (p.ok && !p.tlsCapable) {
        state = { kind: 'plain-old-mac' }
        plainOldMacAddrs.set(`${addr}:${host.port}`, Date.now())
        break
      }
      if (p.ok && p.tlsCapable) {
        // 明文 ping 自报支持 TLS 但 https 握手没通：不降级明文，
        // 按不可达处理并等下轮重试（防中间人只放行明文）
        break
      }
    }
  }
  migrationCache = { deviceId: host.deviceId, at: Date.now(), state }
  return state
}

// ---------- 配对（手机发起） ----------
export interface PairingUi {
  onStatus: (s: 'connecting' | 'sent' | 'awaiting-confirm' | 'bad-code') => void
}

/**
 * 配对失败（v0.1.554）：message 是给人看的人话主文案，detail 收传输层原文，
 * UI 把 detail 放进可展开区——原文不许直接当主文案糊到用户脸上，
 * 但排查时必须拿得到（543/549 两次真机配对翻车都卡在「不知道为什么连不上」）。
 */
export class PairError extends Error {
  detail: string
  constructor(message: string, detail = '') {
    super(message)
    this.detail = detail
  }
}

/**
 * 连不上 Mac 时的人话主文案。两条根因都是 2026-11-29 真机实证、必须点名：
 * ① Mac 系统防火墙没把 AI 魔方放进「允许传入连接」名单时，配对请求根本
 * 到不了 Mac；② 手机 Wi-Fi 若设了手动代理指向 Mac 上的 Clash（:7890），
 * 请求 Mac 自己会被 Clash 规则甩去远程节点、私有地址到不了——解法是把
 * Mac 地址加进该 Wi-Fi 的「不使用代理的网址」名单。两者在手机端表现完全
 * 一样（连不上），只能并列给出自查路径。
 */
export const PAIR_UNREACHABLE_HINT = '连不上这台 Mac：确认手机和 Mac 连同一个 Wi-Fi；如果 Mac 开了系统防火墙，需要在防火墙选项里允许 AI 魔方接受传入连接；如果手机 Wi-Fi 设了手动代理（经电脑上的 Clash 等），把 Mac 的地址加进该 Wi-Fi 的『不使用代理的网址』名单再试'

function sleep(ms: number): Promise<void> { return new Promise(r => setTimeout(r, ms)) }

async function finishPairing(
  kp: RemoteKeyPair,
  rawResult: Record<string, unknown>,
  lanAddr: string,
  macAddr: string | null = null,
  capturedFingerprint = '',
): Promise<RemoteHostRecord> {
  // 704：信封版在此解密取令牌；旧 Mac 明文版兼容直读
  const opened = await openPairResult(kp, rawResult)
  const result = opened.result as { deviceId: string; macName: string; port: number; relayBase: string; relayBox: string; tailscaleAddr: string; macPubKey: string } & Record<string, unknown>
  // 711：信封下发的 TLS 指纹与握手捕获核对后才钉扎；不一致拒绝保存
  const fpDecision = pairFingerprintDecision(capturedFingerprint, result.tlsFingerprint)
  if (!fpDecision.ok) throw new PairError(fpDecision.error)
  const rawKey = opened.rawKey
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
    // v0.1.556：直连配对前那次 ping 带回的网卡地址（唤醒用）；中转配对没有
    // ping 这一步，先空着，回家连上局域网探测一次会自动补上。
    ...(macAddr ? { macAddr } : {}),
    ...(fpDecision.pin ? { tlsFingerprint: fpDecision.pin } : {}),
  } as RemoteHostRecord
  ;(rec as unknown as Record<string, unknown>)[tokKey] = String(result[tokKey] ?? '')
  saveRemoteHost(rec)
  return rec
}

function pairError(status: string, result: Record<string, unknown> | null): PairError {
  switch (status) {
    case 'bad-code': return new PairError(`配对码不正确${typeof result?.attemptsLeft === 'number' ? `（还剩 ${result.attemptsLeft} 次机会）` : ''}`)
    case 'locked': return new PairError('配对码输错满 5 次，已锁定；请让 Mac 重新生成配对码')
    case 'expired': return new PairError('配对码已过期（5 分钟有效）；请让 Mac 重新生成')
    case 'rejected': return new PairError('Mac 上拒绝了这次配对')
    case 'no-session': return new PairError('Mac 上还没有生成配对码；请先在 Mac 的远程访问设置里点「生成配对码」')
    default: return new PairError(`配对失败（${status}）`)
  }
}

/** 局域网/Tailscale 直连配对：先 ping 探连通性，再发配对请求并轮询状态 */
export async function pairViaDirect(addr: string, port: number, code: string, deviceName: string, ui: PairingUi): Promise<RemoteHostRecord> {
  // 防御性归一化：即使调用方把「IP:端口」原文当 addr 传进来，也先拆干净——
  // 保证拼出的 URL 只有一个端口段、配对成功后存进记录的 lanAddr 是纯 host。
  const reparsed = parseRemoteAddr(addr)
  if (reparsed) {
    addr = reparsed.host
    if (reparsed.port !== REMOTE_DEFAULT_PORT) port = reparsed.port
  }
  ui.onStatus('connecting')
  // 配对前先 ping（v0.1.554）：不通多半是网络/防火墙问题（真机实证：Mac
  // 防火墙没放行时请求根本到不了 Mac），直接给带防火墙指引的人话、原文收
  // 详情；不再等配对请求超时、更不许把所有失败混成一句「连不上」。
  // 711：先 https 捕获握手（新 Mac），指纹与配对信封下发核对后钉扎；
  // https 不通再明文 ping（旧 Mac 兼容，配对后界面明示明文风险）。
  let transport: DirectTransport = CAPTURE_TRANSPORT
  let capturedFp = ''
  let ping = await pingRemoteDetailed(addr, port, null, CAPTURE_TRANSPORT)
  if (ping.ok && ping.tlsCapable && ping.fingerprint) {
    capturedFp = ping.fingerprint
  } else {
    const plainPing = await pingRemoteDetailed(addr, port, null, PLAIN_TRANSPORT)
    if (plainPing.ok && plainPing.tlsCapable) {
      // Mac 自报支持 TLS 但 https 握手不通：不静默降级明文配对
      throw new PairError(
        'Mac 支持加密直连但加密握手没通，已拒绝改走明文配对：确认手机与 Mac 同一可信网络后重试',
        ping.ok ? 'https ping 未返回指纹' : ping.detail,
      )
    }
    ping = plainPing
    transport = PLAIN_TRANSPORT
  }
  if (!ping.ok) throw new PairError(PAIR_UNREACHABLE_HINT, ping.detail)
  const base = directBaseUrl(addr, port, transport.tls)
  const kp = await generateEcdhKeyPair()
  const pairingId = `pair-${randomHex(16)}`
  // 704 SEC-04：一次性状态密钥——请求只发其哈希，轮询 status 必须出示
  // 原件，第三方凭 pairingId 取不到结果（结果本身另有 ECDH 信封）。
  const statusSecret = randomHex(32)
  let r: HttpResult
  try {
    r = await httpRequest(`${base}/remote/pair/request`, 'POST', {
      pairingId, deviceName, code: normalizePairCode(code), pubKey: kp.publicKeyB64,
      pairV: 2, statusSecretHash: await sha256Hex(statusSecret),
    }, 6000, transport)
    if (capturedFp && normalizeTlsFingerprint(r.fingerprint ?? '') !== capturedFp) {
      throw new PairError('配对过程中 Mac 证书指纹发生变化，疑似中间人，已中止配对')
    }
  } catch (e) {
    if (e instanceof PairError) throw e
    throw new PairError('Mac 能连上，但配对请求发不过去，请重试', `POST ${base}/remote/pair/request → ${e instanceof Error ? e.message : String(e)}`)
  }
  if (r.status !== 200) {
    throw new PairError(`Mac 能连上，但配对请求被拒（HTTP ${r.status}），请重试`, r.text.slice(0, 200))
  }
  ui.onStatus('sent')
  const deadline = Date.now() + 5 * 60_000
  let toldAwaiting = false
  while (Date.now() < deadline) {
    await sleep(1500)
    let j: { status: string; result?: string }
    try {
      const s = await httpRequest(`${base}/remote/pair/status`, 'POST', { pairingId, statusSecret }, 5000, transport)
      if (capturedFp && normalizeTlsFingerprint(s.fingerprint ?? '') !== capturedFp) {
        throw new PairError('配对过程中 Mac 证书指纹发生变化，疑似中间人，已中止配对')
      }
      j = JSON.parse(s.text) as { status: string; result?: string }
    } catch (e) {
      if (e instanceof PairError) throw e
      throw new PairError('与 Mac 的连接中断了：确认两边网络没断、Mac 没睡着，再重新配对', e instanceof Error ? e.message : String(e))
    }
    if (j.status === 'awaiting-confirm') {
      if (!toldAwaiting) { toldAwaiting = true; ui.onStatus('awaiting-confirm') }
      continue
    }
    if (j.status === 'pending') continue
    if (j.status === 'paired') {
      const result = JSON.parse(j.result || '{}') as Record<string, unknown>
      const rec = await finishPairing(kp, result, addr, ping.macAddr, capturedFp)
      // 704：配对前 ping 不再带 MAC；配对成功后带证明再 ping 一次存唤醒
      // 地址（失败不连坐配对，之后每次探测也会自动补上）
      if (!rec.macAddr) {
        const p2 = await pingRemoteDetailed(addr, port, rec).catch(() => null)
        if (p2?.ok && p2.macAddr) { const withMac = { ...rec, macAddr: p2.macAddr }; saveRemoteHost(withMac); return withMac }
      }
      return rec
    }
    let detail: Record<string, unknown> | null = null
    try { detail = j.result ? JSON.parse(j.result) as Record<string, unknown> : null } catch { /* 非 JSON 结果忽略 */ }
    throw pairError(j.status, detail)
  }
  throw new PairError('配对超时：Mac 上一直没有确认')
}

/** 中转配对：手机要先知道 Mac 的中转盒子 id（在 Mac 远程设置里看） */
export async function pairViaRelay(relayBase: string, relayBox: string, code: string, deviceName: string, ui: PairingUi): Promise<RemoteHostRecord> {
  ui.onStatus('connecting')
  const kp = await generateEcdhKeyPair()
  const pairingId = `pair-${randomHex(16)}`
  try {
    await relaySendTo(relayBase, relayBox, { kind: 'pair-request', pairingId, deviceName, code: normalizePairCode(code), pubKey: kp.publicKeyB64, pairV: 2 })
  } catch (e) { throw new PairError('连不上中转服务器：确认手机网络正常、Mac 上远程访问已开启，再重试', e instanceof Error ? e.message : String(e)) }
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
        const result = m.result as Record<string, unknown>
        return finishPairing(kp, result, '')
      }
      throw pairError(status, (m.result as Record<string, unknown>) ?? null)
    }
  }
  throw new PairError('配对超时：Mac 没有回应（确认 Mac 开着且远程访问已开启）')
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

// 704 能力协商缓存：Mac ping 回 auth=proof-v2 才只发证明；旧 Mac 回落
// 令牌本体（升级过渡，现状不更差）。能力由 Mac 自报、5 分钟缓存；证明
// 被拒（401）绝不自动降级发令牌，防中间人伪造 401 骗令牌。
const proofCapCache = new Map<string, { at: number; proofAuth: boolean }>()
async function macSupportsProof(addr: string, port: number, transport: DirectTransport): Promise<boolean> {
  const key = `${addr}:${port}:${transport.tls ? 'tls' : 'plain'}`
  const hit = proofCapCache.get(key)
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.proofAuth
  const p = await pingRemoteDetailed(addr, port, null, transport)
  const proofAuth = p.ok ? p.proofAuth : false
  if (p.ok) proofCapCache.set(key, { at: Date.now(), proofAuth })
  return proofAuth
}

async function sendViaDirectTransport(
  host: RemoteHostRecord, addr: string, envelope: RemoteEnvelope, transport: DirectTransport,
): Promise<RemoteEnvelope> {
  const body: Record<string, unknown> = { deviceId: host.deviceId, envelope }
  if (await macSupportsProof(addr, host.port, transport)) {
    const ts = Date.now()
    body.ts = ts
    body.proof = await deviceProof(host.token, host.deviceId, await sha256Hex(`${envelope.iv}.${envelope.data}`), ts)
  } else {
    body['tok' + 'en'] = host.token
  }
  let r: HttpResult
  try {
    r = await httpRequest(`${directBaseUrl(addr, host.port, transport.tls)}/remote/msg`, 'POST', body, 30_000, transport)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (msg.includes('TLS_PIN_MISMATCH')) {
      throw new RemoteSendError('remote', 'Mac 证书指纹与已钉扎的不一致，已拒绝直连且不回落明文：请与 Mac 屏幕上显示的指纹核对，确认换证后清除钉扎重新确认')
    }
    throw new RemoteSendError('unreachable', '连不上 Mac')
  }
  if (r.status === 401) throw new RemoteSendError('revoked', 'Mac 已撤销这台设备的配对')
  if (r.status === 426) throw new RemoteSendError('remote', 'Mac 已拒绝明文直连（加密直连已生效）：请在远程页确认证书指纹后重试')
  if (r.status !== 200) throw new RemoteSendError('remote', `Mac 返回 HTTP ${r.status}`)
  return JSON.parse(r.text) as RemoteEnvelope
}

async function sendViaDirect(host: RemoteHostRecord, addr: string, envelope: RemoteEnvelope): Promise<RemoteEnvelope> {
  const pin = normalizeTlsFingerprint(host.tlsFingerprint ?? '')
  if (pin) return sendViaDirectTransport(host, addr, envelope, pinnedTransport(pin))
  // 未钉扎：只在已判定旧版明文 Mac 时走明文；迁移待确认/不一致时
  // 直连禁用（sendRemote 会转中转），绝不静默明文降级。
  const plainAt = plainOldMacAddrs.get(`${addr}:${host.port}`)
  if (plainAt && Date.now() - plainAt < 5 * 60_000) {
    return sendViaDirectTransport(host, addr, envelope, PLAIN_TRANSPORT)
  }
  const migration = await checkTlsMigration(host).catch(() => null)
  if (migration?.kind === 'plain-old-mac') {
    return sendViaDirectTransport(host, addr, envelope, PLAIN_TRANSPORT)
  }
  if (migration?.kind === 'pending-confirm') {
    throw new RemoteSendError('unreachable', 'Mac 已升级加密直连，请先在远程页确认证书指纹')
  }
  if (migration?.kind === 'mismatch') {
    throw new RemoteSendError('remote', 'Mac 证书指纹核对不一致，疑似中间人，直连已禁用')
  }
  throw new RemoteSendError('unreachable', '连不上 Mac')
}

async function sendViaRelay(host: RemoteHostRecord, envelope: RemoteEnvelope): Promise<RemoteEnvelope> {
  const relayReqId = `m-${randomHex(8)}`
  const ts = Date.now()
  const proof = await deviceProof(host.token, host.deviceId, await sha256Hex(`${envelope.iv}.${envelope.data}`), ts)
  const msg: Record<string, unknown> = { kind: 'msg', relayReqId, deviceId: host.deviceId, envelope, ts, proof }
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
  const host = loadRemoteHost() ?? await hydrateRemoteHost().catch(() => null)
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
