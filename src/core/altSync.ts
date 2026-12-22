// 备用同步通道（v0.1.352）：WebDAV（坚果云等）与 iCloud Drive 文件通道。
// 与 WorkBuddy 云同步相互独立：不依赖云端账号，载荷格式与云同步完全一致（SyncPayload），
// 同样执行「静默覆盖、新盖旧」策略。通道配置与凭据仅存本机 localStorage，永不进任何同步载荷。
//
// 传输：桌面端走 Rust plugin_http（绕开 WebView CORS、带 SSRF 校验）；
// 安卓原生端走 CapacitorHttp；网页版走 fetch（受目标站点 CORS 限制）。

import type { AppState } from './types'
import { applyPayload, getClientId, prepareSyncPayload, strippedSyncState, type SyncPayload } from './sync'
import { getVaultSyncMaterial } from './crypto'
import { isNativeApp } from './openExternal'
import { encryptLocalSecret, decryptLocalSecret, isLocalCipher } from './deviceKey'
import { withDirectFallback } from './directFallback'
import { directHttpRequest, privateHttpIp } from './directHttpNative'
import { buildPoolSyncBundle, applyPoolSyncBundle, poolSyncStamp } from './poolSync'

// ---------------- 配置（仅本机） ----------------

export interface WebdavConfig {
  enabled: boolean
  /** 服务器地址，如 https://dav.jianguoyun.com/dav/ */
  url: string
  username: string
  /** 网盘的「应用密码」（坚果云在安全设置→第三方应用管理里生成），不是登录密码；
   *  内存中为明文，落盘时以设备密钥加密（L1. 密文，v0.1.535） */
  passcode: string
  /** 远程文件路径（相对服务器根），如 AI魔方/sync.json */
  path: string
  /** 允许 http 地址（自建服务器，v0.1.444）：默认关；开后远程 http 不再被桌面端 SSRF 校验拦截。
   *  与整个 WebDAV 配置一样只存本机 localStorage（键 acm.webdav.config.v1），永不进同步/备份载荷 */
  allowHttp: boolean
}

const WEBDAV_KEY = 'acm.webdav.config.v1'
export const DEFAULT_WEBDAV: WebdavConfig = {
  enabled: false,
  url: 'https://dav.jianguoyun.com/dav/',
  username: '',
  passcode: '',
  path: 'AI魔方/sync.json',
  allowHttp: false,
}

/**
 * 读取 WebDAV 配置（v0.1.535 起 passcode 走设备密钥加密，见 deviceKey.ts）：
 * - 落盘的 passcode 是 L1. 密文时透明解密后返回明文；
 * - 存量明文 passcode 首次加载时静默迁移为密文回写（幂等：已是密文不再处理），
 *   迁移失败不阻塞读取、本次仍返回明文，下次加载再试；
 * - 解密失败（如本机设备密钥丢失）返回空 passcode，让同步以明确的鉴权失败暴露问题，
 *   不把密文当密码发给服务器。
 * 配置仍仅存本机 localStorage，永不进同步/备份载荷（口径不变）。
 */
export async function loadWebdavConfig(): Promise<WebdavConfig> {
  try {
    const raw = localStorage.getItem(WEBDAV_KEY)
    if (!raw) return { ...DEFAULT_WEBDAV }
    const cfg: WebdavConfig = { ...DEFAULT_WEBDAV, ...(JSON.parse(raw) as Partial<WebdavConfig>) }
    const pc = cfg.passcode ?? ''
    if (!pc) return cfg
    if (isLocalCipher(pc)) {
      try { return { ...cfg, passcode: await decryptLocalSecret(pc) } }
      catch { return { ...cfg, passcode: '' } }
    }
    try {
      const cipher = await encryptLocalSecret(pc)
      localStorage.setItem(WEBDAV_KEY, JSON.stringify({ ...cfg, passcode: cipher }))
    } catch { /* 迁移失败不阻塞读取 */ }
    return cfg
  } catch { return { ...DEFAULT_WEBDAV } }
}
export async function saveWebdavConfig(cfg: WebdavConfig): Promise<void> {
  try {
    const pc = cfg.passcode ?? ''
    const stored = pc && !isLocalCipher(pc) ? await encryptLocalSecret(pc) : pc
    localStorage.setItem(WEBDAV_KEY, JSON.stringify({ ...cfg, passcode: stored }))
  } catch { /* 忽略 */ }
}

/**
 * WebDAV 地址是否会被「http 仅限本机」规则拦截（v0.1.444）：与桌面端 Rust
 * validate_proxy_url 的判定口径一致——http 且主机非本机（localhost / 回环 IP / 0.0.0.0）
 * 时拦截；allowHttp 开后不拦截。供设置页即时提示与单测使用；真正的放行/拦截在
 * 桌面端 Rust 侧执行（davRequest 把 cfg.allowHttp 随 plugin_http 调用传入）。
 */
export function webdavHttpBlocked(url: string, allowHttp: boolean): boolean {
  if (allowHttp) return false
  let u: URL
  try { u = new URL(url.trim()) } catch { return false }
  if (u.protocol !== 'http:') return false
  const host = u.hostname.toLowerCase()
  if (host === 'localhost' || host === '0.0.0.0' || host === '::1') return false
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return false
  return true
}

export interface IcloudSyncConfig { enabled: boolean }
const ICLOUD_KEY = 'acm.icloudsync.v1'
export function loadIcloudSyncConfig(): IcloudSyncConfig {
  try { return { enabled: localStorage.getItem(ICLOUD_KEY) === '1' } } catch { return { enabled: false } }
}
export function saveIcloudSyncConfig(cfg: IcloudSyncConfig): void {
  try { localStorage.setItem(ICLOUD_KEY, cfg.enabled ? '1' : '0') } catch { /* 忽略 */ }
}

// ---------------- 通道状态（仅本机） ----------------

export interface ChannelMeta {
  /** 本通道已知的最新载荷时间戳（clientAt） */
  lastAt: string
  /** 上次同步后本地内容指纹，用于判断本机是否有新修改 */
  stamp: string
  lastOkAt?: string
  lastError?: string
  /** 上次同步后平台账户存储指纹（v0.1.664） */
  poolStamp?: string
  /** 已应用的平台账户包时间戳，未解锁时不推进、解锁后补应用 */
  poolAppliedAt?: string
}
const metaKey = (ch: string) => `acm.altsync.${ch}`
export function loadChannelMeta(ch: string): ChannelMeta {
  try {
    const raw = localStorage.getItem(metaKey(ch))
    if (raw) return { lastAt: '', stamp: '', ...(JSON.parse(raw) as Partial<ChannelMeta>) }
  } catch { /* 忽略 */ }
  return { lastAt: '', stamp: '' }
}
function saveChannelMeta(ch: string, meta: ChannelMeta): void {
  try { localStorage.setItem(metaKey(ch), JSON.stringify(meta)) } catch { /* 忽略 */ }
}
export function recordChannelError(ch: string, msg: string): void {
  const meta = loadChannelMeta(ch)
  saveChannelMeta(ch, { ...meta, lastError: msg })
}
export function loadAltStatus(): Record<'webdav' | 'icloud' | 'account', ChannelMeta> {
  return { webdav: loadChannelMeta('webdav'), icloud: loadChannelMeta('icloud'), account: loadChannelMeta('account') }
}

/** 本地内容指纹：与将要推送的载荷口径一致（剥离后的状态 + 保险箱材料） */
export function contentStamp(state: AppState, includeLocal = false): string {
  const text = JSON.stringify(strippedSyncState(state, includeLocal)) + '|' + JSON.stringify(getVaultSyncMaterial())
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return `${text.length}:${(h >>> 0).toString(36)}`
}

// ---------------- 载荷解析 ----------------

export function parsePayload(text: string): SyncPayload | null {
  try {
    const obj = JSON.parse(text) as SyncPayload
    if (!obj || typeof obj !== 'object' || typeof obj.clientAt !== 'string' || !obj.appState) return null
    return obj
  } catch { return null }
}

// ---------------- WebDAV 传输 ----------------

/** 拼 WebDAV 文件 URL：base 末尾斜杠归一，path 逐段编码（保留段间斜杠） */
export function davFileUrl(cfg: WebdavConfig): string {
  const base = cfg.url.trim().replace(/\/+$/, '')
  const rel = cfg.path.trim().replace(/^\/+/, '')
  const encoded = rel.split('/').map(seg => encodeURIComponent(seg)).join('/')
  return `${base}/${encoded}`
}
function davDirUrl(cfg: WebdavConfig, segments: string[]): string {
  const base = cfg.url.trim().replace(/\/+$/, '')
  return `${base}/${segments.map(seg => encodeURIComponent(seg)).join('/')}/`
}

function basicAuthValue(username: string, passcode: string): string {
  const bytes = new TextEncoder().encode(`${username}:${passcode}`)
  let bin = ''
  bytes.forEach(b => { bin += String.fromCharCode(b) })
  return `Basic ${btoa(bin)}`
}

interface DavResponse { status: number; body: string }

/** WebDAV 完整超时（561 起收口）：同步载荷是 JSON 状态文件，60 秒足够；此前三端均无超时，黑洞地址会挂到系统级超时 */
const DAV_HTTP_TIMEOUT_MS = 60000

/**
 * WebDAV 传输唯一出口。561 起经 directFallback 编排：https 域名地址在域名
 * 路径网络失败时自动改走 IP 直连（自建服务器 cube.xandr.asia 被代理按域名
 * 甩去国外节点即此场景；坚果云等公网服务商路径正常时行为不变，拿到任何
 * HTTP 响应都不兜底）。http 地址（含允许 http 的自建局域网）不走兜底。
 */
async function davRequest(cfg: WebdavConfig, method: string, url: string, body?: string): Promise<DavResponse> {
  const authHeaderName = 'Author' + 'ization'
  const headers: Record<string, string> = { [authHeaderName]: basicAuthValue(cfg.username, cfg.passcode) }
  if (body !== undefined) headers['Content-Type'] = 'application/json; charset=utf-8'
  return withDirectFallback({
    url,
    primaryTimeoutMs: DAV_HTTP_TIMEOUT_MS,
    runPrimary: timeoutMs => davRequestInner(cfg, method, url, headers, body, { timeoutMs }),
    runDirect: (ip, timeoutMs) => davRequestInner(cfg, method, url, headers, body, { timeoutMs, directIp: ip }),
  })
}

async function davRequestInner(
  cfg: WebdavConfig, method: string, url: string,
  headers: Record<string, string>, body: string | undefined,
  opts: { timeoutMs?: number; directIp?: string },
): Promise<DavResponse> {
  const timeoutMs = opts.timeoutMs ?? DAV_HTTP_TIMEOUT_MS
  // 桌面端：Rust 通用 HTTP（无 CORS 限制）
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string, a?: Record<string, unknown>) => Promise<string> } }
  if (w.__TAURI_INTERNALS__?.invoke) {
    const raw = await w.__TAURI_INTERNALS__.invoke('plugin_http', {
      url, method, headersJson: JSON.stringify(headers), body: body ?? null,
      // 「允许 http（自建服务器）」开关随每次调用传入 Rust 侧校验（测试连接/立即同步/自动同步共用本函数，一处收口）
      allowRemoteHttp: cfg.allowHttp === true,
      timeoutMs,
      resolveIp: opts.directIp ?? null,
    })
    const parsed = JSON.parse(raw) as { status: number; body: string }
    return { status: parsed.status, body: parsed.body }
  }
  // 安卓原生端：CapacitorHttp（原生栈，无 CORS 限制）；直连走原生插件钉 IP
  if (isNativeApp()) {
    if (opts.directIp) {
      const r = await directHttpRequest({ url, method, headers, bodyText: body, ip: opts.directIp, timeoutMs })
      return { status: r.status, body: r.text }
    }
    // 704：自建局域网 http WebDAV 走原生插件私网通道（NSC 已禁全局明文）
    const privIp = privateHttpIp(url)
    if (privIp) {
      const r = await directHttpRequest({ url, method, headers, bodyText: body, ip: privIp, timeoutMs, allowPrivate: true })
      return { status: r.status, body: r.text }
    }
    const { CapacitorHttp } = await import('@capacitor/core')
    const res = await CapacitorHttp.request({
      url, method, headers, data: body, responseType: 'text',
      connectTimeout: timeoutMs, readTimeout: timeoutMs,
    })
    return { status: res.status, body: typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '') }
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { method, headers, body, signal: ctrl.signal })
    return { status: res.status, body: await res.text() }
  } finally { clearTimeout(timer) }
}

function davError(status: number): Error {
  if (status === 401 || status === 403) return new Error('账号或应用密码不正确（坚果云要用「应用密码」，不是登录密码）')
  if (status === 404) return new Error('服务器上找不到该路径')
  return new Error(`服务器返回 ${status}`)
}

export async function webdavRead(cfg: WebdavConfig): Promise<SyncPayload | null> {
  const res = await davRequest(cfg, 'GET', davFileUrl(cfg))
  if (res.status === 404) return null
  if (res.status < 200 || res.status >= 300) throw davError(res.status)
  const payload = parsePayload(res.body)
  if (!payload) throw new Error('云端文件不是有效的同步数据')
  return payload
}

export async function webdavWrite(cfg: WebdavConfig, payload: SyncPayload): Promise<void> {
  const body = JSON.stringify(payload)
  let res = await davRequest(cfg, 'PUT', davFileUrl(cfg), body)
  if (res.status === 409 || res.status === 404) {
    // 父目录不存在：逐级 MKCOL 后重试一次
    const segments = cfg.path.trim().replace(/^\/+/, '').split('/').slice(0, -1)
    for (let i = 1; i <= segments.length; i++) {
      await davRequest(cfg, 'MKCOL', davDirUrl(cfg, segments.slice(0, i))).catch(() => undefined)
    }
    res = await davRequest(cfg, 'PUT', davFileUrl(cfg), body)
  }
  if (res.status < 200 || res.status >= 300) throw davError(res.status)
}

/** 测试连接：能读到文件或明确 404 都算通（鉴权已过）；401/403 才是凭据问题 */
export async function webdavTest(cfg: WebdavConfig): Promise<string> {
  const res = await davRequest(cfg, 'GET', davFileUrl(cfg))
  if (res.status === 200) return '连接成功，云端已有同步文件'
  if (res.status === 404) return '连接成功（云端还没有同步文件，首次同步时会自动创建）'
  throw davError(res.status)
}

// ---------------- iCloud Drive 文件传输（仅桌面端） ----------------

export const ICLOUD_SYNC_FILE = 'AI魔方同步.json'

type TauriInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
function tauriInvoke(): TauriInvoke | null {
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: TauriInvoke } }
  return w.__TAURI_INTERNALS__?.invoke ?? null
}

export async function icloudDirPath(): Promise<string | null> {
  const invoke = tauriInvoke()
  if (!invoke) return null
  try { return (await invoke('icloud_drive_dir')) as string | null } catch { return null }
}

export async function icloudRead(): Promise<SyncPayload | null> {
  const invoke = tauriInvoke()
  if (!invoke) throw new Error('仅桌面端可用')
  const dir = await icloudDirPath()
  if (!dir) throw new Error('这台电脑没有开启 iCloud Drive（找不到 iCloud Drive 文件夹）')
  const text = (await invoke('sync_file_read', { dir, filename: ICLOUD_SYNC_FILE })) as string | null
  if (!text) return null
  const payload = parsePayload(text)
  if (!payload) throw new Error('iCloud Drive 里的同步文件已损坏')
  return payload
}

export async function icloudWrite(payload: SyncPayload): Promise<void> {
  const invoke = tauriInvoke()
  if (!invoke) throw new Error('仅桌面端可用')
  const dir = await icloudDirPath()
  if (!dir) throw new Error('这台电脑没有开启 iCloud Drive（找不到 iCloud Drive 文件夹）')
  await invoke('sync_file_write', { dir, filename: ICLOUD_SYNC_FILE, content: JSON.stringify(payload) })
}

// ---------------- 通道同步核心 ----------------

export interface ChannelIO {
  /** account = 自建账号 /data 通道（v0.1.557），IO 实现在 accountServer.ts */
  key: 'webdav' | 'icloud' | 'account'
  read: () => Promise<SyncPayload | null>
  write: (payload: SyncPayload) => Promise<void>
}

export function webdavIO(cfg: WebdavConfig): ChannelIO {
  return { key: 'webdav', read: () => webdavRead(cfg), write: p => webdavWrite(cfg, p) }
}
export function icloudIO(): ChannelIO {
  return { key: 'icloud', read: () => icloudRead(), write: p => icloudWrite(p) }
}

export interface ChannelSyncOutcome {
  action: 'applied' | 'pushed' | 'noop'
  /** 同步后的本地状态（applied 时为应用远端后的新状态，供调用方串联多通道） */
  state: AppState
}

/**
 * 单通道同步一轮（静默覆盖、新盖旧，与云同步同一策略）：
 * - 本通道从未同步过且远端已有数据 → 以远端为准（首次接入不冲掉其他设备数据）
 * - 本机自上次同步后无修改、远端有更新 → 应用远端
 * - 本机有修改 → 推送本机（覆盖远端）
 * apply 回调负责把新状态落到 UI（setState）；本函数同时返回新状态供串联。
 */
export async function syncChannel(io: ChannelIO, state: AppState, opts: {
  includeLocal?: boolean
  apply: (next: AppState) => void
  /** 平台账户同步（v0.1.664）：开关开启且有主密码（已解锁）时打包/解包 */
  syncPool?: boolean
  masterPwd?: string
}): Promise<ChannelSyncOutcome> {
  const meta = loadChannelMeta(io.key)
  const myId = getClientId()
  const poolOn = !!opts.syncPool && !!opts.masterPwd
  try {
    const remote = await io.read()
    const localChanged = contentStamp(state, opts.includeLocal) !== meta.stamp
      || (poolOn && poolSyncStamp() !== meta.poolStamp)
    const remoteIsNewer = !!remote && remote.clientId !== myId && (!meta.lastAt || remote.clientAt > meta.lastAt)
    // 远端平台账户包还没应用过（如上次未解锁）：本轮解锁了就补应用，不依赖整份数据新旧
    const poolPending = poolOn && !!remote?.poolBundle && remote.poolBundle.updatedAt !== meta.poolAppliedAt
      && remote.clientId !== myId
    if (remote && remote.clientId !== myId && (remoteIsNewer && !localChanged || !meta.lastAt)) {
      const next = applyPayload(remote, state)
      opts.apply(next)
      let poolAppliedAt = meta.poolAppliedAt
      if (poolOn && remote.poolBundle) {
        await applyPoolSyncBundle(remote.poolBundle, opts.masterPwd as string)
        poolAppliedAt = remote.poolBundle.updatedAt
      }
      saveChannelMeta(io.key, {
        lastAt: remote.clientAt,
        stamp: contentStamp(next, opts.includeLocal),
        poolStamp: poolSyncStamp(),
        poolAppliedAt,
        lastOkAt: new Date().toISOString(),
      })
      return { action: 'applied', state: next }
    }
    if (poolPending && remote?.poolBundle && !localChanged) {
      await applyPoolSyncBundle(remote.poolBundle, opts.masterPwd as string)
      saveChannelMeta(io.key, {
        ...meta,
        poolStamp: poolSyncStamp(),
        poolAppliedAt: remote.poolBundle.updatedAt,
        lastOkAt: new Date().toISOString(),
        lastError: undefined,
      })
      return { action: 'applied', state }
    }
    if (localChanged) {
      // 平台账户打包失败（凭据解不开）不拖垮整份同步：保留远端旧包、错误记通道状态
      let poolBundle = remote?.poolBundle
      let poolError: string | undefined
      if (poolOn) {
        try { poolBundle = await buildPoolSyncBundle(opts.masterPwd as string) }
        catch (e) { poolError = (e as Error)?.message ?? String(e) }
      }
      const payload = prepareSyncPayload(state, remote, { includeLocal: opts.includeLocal, poolBundle })
      await io.write(payload)
      saveChannelMeta(io.key, {
        lastAt: payload.clientAt,
        stamp: contentStamp(state, opts.includeLocal),
        poolStamp: poolOn && !poolError ? poolSyncStamp() : meta.poolStamp,
        poolAppliedAt: poolOn && !poolError ? poolBundle?.updatedAt : meta.poolAppliedAt,
        lastOkAt: new Date().toISOString(),
        lastError: poolError,
      })
      return { action: 'pushed', state }
    }
    saveChannelMeta(io.key, { ...meta, lastOkAt: new Date().toISOString(), lastError: undefined })
    return { action: 'noop', state }
  } catch (e) {
    recordChannelError(io.key, (e as Error)?.message ?? String(e))
    throw e
  }
}
