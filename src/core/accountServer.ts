// 自建账号系统 · App 端客户端（v0.1.557 一期）：
// 邮箱密码登录 / 邮箱验证码注册（人工审核）/ 邀请码直通 / 扫码登录 / Passkey 绑定 /
// /data 同步通道。与 WorkBuddy 云登录并列、不取代。
// v0.1.564：管理员审核已全端摘除——App 公开发布，管理入口不进客户端；
// 审核走服务器 /admin 网页，本模块不再保存管理员令牌、不再调 /admin 接口。
//
// 服务端：https://cube.xandr.asia（/auth、/data、/admin），接口口径见
// ~/workspace/ai-cube-account-server/README.md。服务器地址仅本机可改（localStorage），
// 默认值与 551 的中转默认同源。
//
// 凭据口径：access/refresh 令牌一律以设备密钥加密（deviceKey 的 L1 密文）
// 只存本机 localStorage，绝不进云同步/备份；与保险箱主密码体系完全分开，账号密码
// 本身从不落盘（登录成功后立即丢弃，只留令牌）。
//
// 传输口径（与 altSync 的 WebDAV 同一收口）：桌面端走 Rust plugin_http（绕开 WebView
// CORS——服务端未发 CORS 头）、安卓原生端走 CapacitorHttp、网页版走 fetch（跨源时
// 受服务端 CORS 缺失限制，属已知出入，错误会如实透出）。

import { parsePayload, type ChannelIO } from './altSync'
import type { SyncPayload } from './sync'
import { encryptLocalSecret, decryptLocalSecret, isLocalCipher } from './deviceKey'
import { isDesktopApp, isNativeApp } from './openExternal'
import { withDirectFallback, DirectFallbackError } from './directFallback'
import { directHttpRequest, privateHttpIp } from './directHttpNative'

// ---------------- 基础配置 ----------------

export const ACCOUNT_DEFAULT_BASE = 'https://cube.xandr.asia'
const BASE_KEY = 'acm.account.baseUrl.v1'
const SESSION_KEY = 'acm.account.session.v1'

export interface AccountBaseUrlCheck {
  ok: boolean
  /** 归一化后的地址（ok 时） */
  url: string
  /** 完整主机（含端口，保存前展示给用户确认） */
  host: string
  error?: string
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

/**
 * 账号服务器地址校验（v0.1.707，SEC-13）：此前任意字符串都接受，
 * 登录令牌与同步数据会发往该地址。口径：默认只 https；http 只许本机
 * 回环（本地调试）；非本机 http 一律拒绝；地址不得带账号密码/查询串/
 * 片段。传空 = 恢复默认。
 */
export function validateAccountBaseUrl(v: string | null | undefined): AccountBaseUrlCheck {
  const raw = (v ?? '').trim()
  if (!raw) return { ok: true, url: ACCOUNT_DEFAULT_BASE, host: new URL(ACCOUNT_DEFAULT_BASE).host }
  let u: URL
  try { u = new URL(raw) } catch {
    return { ok: false, url: '', host: '', error: '服务器地址不是合法 URL（示例：https://cube.xandr.asia）' }
  }
  if (u.username || u.password) {
    return { ok: false, url: '', host: u.host, error: '服务器地址不能带账号密码' }
  }
  if (u.search || u.hash) {
    return { ok: false, url: '', host: u.host, error: '服务器地址不能带查询参数或 # 片段' }
  }
  if (u.protocol === 'http:') {
    if (!LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) {
      return { ok: false, url: '', host: u.host, error: `非本机服务器必须用 https（当前主机 ${u.host} 是 http，登录令牌与同步数据会明文传输，已拒绝保存）` }
    }
  } else if (u.protocol !== 'https:') {
    return { ok: false, url: '', host: u.host, error: '服务器地址只支持 https（本机调试可用 http://127.0.0.1）' }
  }
  const url = (u.origin + u.pathname).replace(/\/+$/, '')
  return { ok: true, url, host: u.host }
}

export function getAccountBaseUrl(): string {
  try {
    const v = localStorage.getItem(BASE_KEY)
    if (v && v.trim()) {
      const check = validateAccountBaseUrl(v)
      // 存量不合规地址（旧版存入的非本机 http 等）不再使用：回落默认，
      // 界面经 accountBaseUrlIssue 明示，不静默把令牌发往明文地址
      if (check.ok) return check.url
    }
  } catch { /* 忽略 */ }
  return ACCOUNT_DEFAULT_BASE
}

/** 存量地址不合规时的人话说明（合规/未设置返回空串），界面明示用 */
export function accountBaseUrlIssue(): string {
  try {
    const v = localStorage.getItem(BASE_KEY)
    if (!v || !v.trim()) return ''
    const check = validateAccountBaseUrl(v)
    return check.ok ? '' : `已保存的服务器地址不合规（${check.error}），当前已回落默认 ${ACCOUNT_DEFAULT_BASE}，请改成 https 后重新保存`
  } catch { return '' }
}

/** 设置服务器地址覆盖（仅本机）；传空恢复默认。不合规抛错明示原因。 */
export function setAccountBaseUrlOverride(v: string | null): string {
  const check = validateAccountBaseUrl(v)
  if (!check.ok) throw new Error(check.error)
  try {
    if (v && v.trim()) localStorage.setItem(BASE_KEY, check.url)
    else localStorage.removeItem(BASE_KEY)
  } catch { /* 忽略 */ }
  return getAccountBaseUrl()
}

// ---------------- 类型 ----------------

export interface CubeUser {
  id: string
  email: string
  status: string
  createdAt: string
  identities: Record<string, string | null>
  oauth: string[]
  passkeyCount: number
}

export interface AccountProviders {
  email: boolean
  telegram: boolean
  /** Telegram bot 用户名（服务端 getMe 缓存或 config 兜底）；缺失时网页版 widget 入口隐藏、桥入口保留 */
  telegramBot?: string
  oauth: string[]
  passkey: boolean
  qr: boolean
  phoneSms: boolean
}

/** 服务端错误：message 是服务端给的人话（直接展示），detail 留原始响应供展开查看 */
export class AccountApiError extends Error {
  status: number
  detail: string
  constructor(status: number, message: string, detail = '') {
    super(message)
    this.status = status
    this.detail = detail
  }
}

// ---------------- 纯逻辑（单测覆盖） ----------------

export type AuthTab = 'password' | 'register' | 'qr'

/** 登录弹窗展示哪些页签：邮箱密码/注册是基本盘；扫码按 providers.qr 决定，不放假入口 */
export function visibleAuthTabs(providers: AccountProviders | null): AuthTab[] {
  const tabs: AuthTab[] = ['password', 'register']
  if (providers?.qr) tabs.push('qr')
  return tabs
}

/** 未开放登录方式的人话名单（弹窗底部如实标注「暂未开放」用） */
export function unavailableMethods(providers: AccountProviders | null): string[] {
  if (!providers) return []
  const out: string[] = []
  if (!providers.phoneSms) out.push('手机号短信')
  if (!providers.telegram) out.push('Telegram')
  if (!providers.oauth || providers.oauth.length === 0) out.push('第三方账号（GitHub / Gitee / Google / Microsoft）')
  return out
}

/** 注册结果文案：pending 必须把「等审核」说清，active（邀请码直通）提示可直接登录 */
export function registerOutcomeMessage(status: string): string {
  if (status === 'pending') return '已提交，等管理员审核通过后可登录'
  if (status === 'active') return '注册成功，现在可以用邮箱和密码登录'
  return `注册已提交（状态：${status}）`
}

/** 账号请求统一超时（毫秒）：三端传输都按这个数掐断，不许无限等（560） */
export const ACCOUNT_HTTP_TIMEOUT_MS = 15000

/** 传输层失败分类：timeout（超时/被中止） vs connect（连不上、连接被断等其余网络失败） */
export function classifyAccountNetworkError(e: unknown): 'timeout' | 'connect' {
  const name = (e as { name?: string } | null)?.name ?? ''
  const msg = (e instanceof Error ? e.message : String(e ?? '')).toLowerCase()
  if (name === 'AbortError' || /timeout|timed out|超时|abort/.test(msg)) return 'timeout'
  return 'connect'
}

/**
 * 把传输层抛出的原始错误（英文/平台原文）翻成人话 AccountApiError（560）：
 * - 已是 AccountApiError（服务端业务错误，如 401「邮箱或密码不正确」）→ 原样透传，绝不覆盖；
 * - 超时一类 → 「连接账号服务器超时」；其余网络失败 → 「连不上账号服务器」；
 *   两类都在文案后带一句代理提示（真机实证：代理/VPN 把域名甩去节点是最常见诱因），
 *   原始错误收进 detail 供展开查看，不直出。
 */
export function accountNetworkError(e: unknown, host: string): AccountApiError {
  if (e instanceof AccountApiError) return e
  // 561：域名路径与 IP 直连两条都失败——文案按主路径失败分类（超时/连不上），
  // 明说已试过直连，两条原文都进 detail，不让用户以为没做过兜底尝试。
  if (e instanceof DirectFallbackError) {
    const base = accountNetworkError(e.primaryError, host)
    const directRaw = e.directError instanceof Error ? e.directError.message : String(e.directError ?? '')
    return new AccountApiError(0, `${base.message}（已自动尝试 IP 直连，仍连不上）`, `${base.detail} | IP 直连失败：${directRaw}`)
  }
  const raw = e instanceof Error ? e.message : String(e ?? '')
  if (e instanceof SyntaxError) return new AccountApiError(0, '账号服务器响应无法解析，请稍后重试', raw)
  const hint = `若这台设备开着代理/VPN 软件，请确认 ${host || 'cube.xandr.asia'} 走直连，或先关掉代理再试`
  if (classifyAccountNetworkError(e) === 'timeout') {
    return new AccountApiError(0, `连接账号服务器超时（${Math.round(ACCOUNT_HTTP_TIMEOUT_MS / 1000)} 秒内没响应），请检查网络后重试。${hint}`, raw)
  }
  return new AccountApiError(0, `连不上账号服务器，请检查网络后重试。${hint}`, raw)
}

/**
 * Passkey 绑定入口显隐（560）：WebAuthn 要求页面 origin 与 RP ID 同域，桌面（Tauri）/
 * 手机（Capacitor 原生）的页面源是本机地址，与账号服务器域名永远对不上，点了一定失败，
 * 不放假入口——只有网页版且页面域名与账号服务器域名一致时才给「绑定 Passkey」按钮。
 */
export function passkeyBindVisible(input: { desktop: boolean; native: boolean; pageHostname: string; baseHostname: string }): boolean {
  if (input.desktop || input.native) return false
  return !!input.pageHostname && !!input.baseHostname && input.pageHostname === input.baseHostname
}

/** 非网页同源环境下 Passkey 行的人话说明（不放按钮） */
export function passkeyWebOnlyNote(baseHostname: string): string {
  return `Passkey 只能在网页版（${baseHostname || 'cube.xandr.asia'}）绑定和使用，桌面/手机端请用密码或扫码登录`
}

/** WebAuthn 创建失败的人话映射（560）：DOMException 英文原文翻成中文原因，原文收进 detail */
export function passkeyCreateError(e: unknown): AccountApiError {
  const raw = e instanceof Error ? e.message : String(e ?? '')
  const name = (e as { name?: string } | null)?.name ?? ''
  let msg = 'Passkey 创建失败，请重试'
  if (name === 'NotAllowedError') msg = 'Passkey 创建被取消或超时了，请重试并在系统弹窗里确认'
  else if (name === 'InvalidStateError') msg = '这台设备上已经绑定过这个账号的 Passkey 了'
  else if (name === 'SecurityError' || /origin|rp id|rpid/i.test(raw)) msg = '当前页面域名与账号服务器对不上，Passkey 只能在网页版里绑定'
  else if (name === 'NotSupportedError') msg = '当前设备或浏览器不支持 Passkey'
  return new AccountApiError(0, msg, raw)
}

/** 从扫码内容里取票据：aicube://login?ticket=XXX 或裸票据串；取不到返回 null */
export function parseQrTicket(content: string): string | null {
  const s = (content ?? '').trim()
  if (!s) return null
  const m = s.match(/[?&]ticket=([A-Za-z0-9_-]+)/)
  if (m) return m[1]
  if (/^[A-Za-z0-9_-]{16,}$/.test(s)) return s
  return null
}

export function b64urlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function bytesToB64url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// ---------------- HTTP 传输（三端收口） ----------------

interface HttpResult { status: number; text: string }

function isLoopbackUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase()
    return h === 'localhost' || h === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
  } catch { return false }
}

/**
 * 三端传输的唯一出口（560）：任何传输层抛错（超时/连不上/连接被断/TLS 等）
 * 都在这里统一翻成人话 AccountApiError 再往外抛，调用方不再见到英文原文；
 * HTTP 状态码级的业务错误不在这里处理（走 errFromResult 透传服务端人话）。
 * 三端超时统一 ACCOUNT_HTTP_TIMEOUT_MS（15 秒）：桌面经 plugin_http 的
 * timeoutMs 参数让 reqwest 掐断（共享客户端全局 120 秒对登录太长）、安卓走
 * CapacitorHttp 的 connect/read timeout、网页 fetch 走 AbortController。
 * 561 起经 directFallback 编排：域名路径网络失败自动改走 IP 直连（桌面经
 * plugin_http 的 resolveIp 钉址、安卓经 AcmDirectHttp 原生插件），拿到任何
 * HTTP 响应都不兜底；两条都失败时 accountNetworkError 注明已试直连。
 */
async function rawHttp(method: string, url: string, headers: Record<string, string>, bodyText?: string): Promise<HttpResult> {
  let host = ''
  try { host = new URL(url).hostname } catch { /* 地址异常时提示文案用默认域名兜底 */ }
  try {
    return await withDirectFallback({
      url,
      primaryTimeoutMs: ACCOUNT_HTTP_TIMEOUT_MS,
      runPrimary: timeoutMs => rawHttpInner(method, url, headers, bodyText, { timeoutMs }),
      runDirect: (ip, timeoutMs) => rawHttpInner(method, url, headers, bodyText, { timeoutMs, directIp: ip }),
    })
  } catch (e) {
    throw accountNetworkError(e, host)
  }
}

async function rawHttpInner(
  method: string, url: string, headers: Record<string, string>, bodyText?: string,
  opts: { timeoutMs?: number; directIp?: string } = {},
): Promise<HttpResult> {
  const timeoutMs = opts.timeoutMs ?? ACCOUNT_HTTP_TIMEOUT_MS
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string, a?: Record<string, unknown>) => Promise<string> } }
  if (typeof window !== 'undefined' && w.__TAURI_INTERNALS__?.invoke) {
    const raw = await w.__TAURI_INTERNALS__.invoke('plugin_http', {
      url, method, headersJson: JSON.stringify(headers), body: bodyText ?? null,
      allowRemoteHttp: isLoopbackUrl(url),
      timeoutMs,
      resolveIp: opts.directIp ?? null,
    })
    const parsed = JSON.parse(raw) as { status: number; body: string }
    return { status: parsed.status, text: parsed.body }
  }
  if (isNativeApp()) {
    // 安卓直连：CapacitorHttp 改不了 DNS，走原生插件钉 IP（TLS 仍验域名）
    if (opts.directIp) return directHttpRequest({ url, method, headers, bodyText, ip: opts.directIp, timeoutMs })
    // 704：自建局域网 http 账号服务走原生插件私网通道（NSC 已禁全局明文）
    const privIp = privateHttpIp(url)
    if (privIp) return directHttpRequest({ url, method, headers, bodyText, ip: privIp, timeoutMs, allowPrivate: true })
    const { CapacitorHttp } = await import('@capacitor/core')
    const res = await CapacitorHttp.request({
      url, method, headers, data: bodyText,
      connectTimeout: timeoutMs, readTimeout: timeoutMs, responseType: 'text',
    })
    return { status: res.status, text: typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '') }
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { method, headers, body: bodyText, signal: ctrl.signal })
    return { status: res.status, text: await res.text() }
  } finally { clearTimeout(timer) }
}

function errFromResult(r: HttpResult): AccountApiError {
  let msg = ''
  try {
    const obj = JSON.parse(r.text) as { error?: string }
    if (obj && typeof obj.error === 'string') msg = obj.error
  } catch { /* 非 JSON 响应 */ }
  if (!msg) msg = r.status === 0 ? '连不上账号服务器，请检查网络' : `账号服务器返回 ${r.status}`
  return new AccountApiError(r.status, msg, r.text.slice(0, 500))
}

// ---------------- 会话存储（令牌本地加密） ----------------

interface StoredSession { access: string; refresh: string; user: CubeUser }

let memAccess: string | null = null
let memUser: CubeUser | null = null

function causeText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

async function saveSession(access: string, refresh: string, user: CubeUser): Promise<void> {
  memAccess = access
  memUser = user
  try {
    const stored: StoredSession = {
      access: await encryptLocalSecret(access),
      refresh: await encryptLocalSecret(refresh),
      user,
    }
    localStorage.setItem(SESSION_KEY, JSON.stringify(stored))
    // 回读校验（559）：落盘后必须读得回、且 refresh 解密与原值一致才算保存成功；
    // 旧写法吞掉写入失败只留内存态，会出现「界面报登录成功、重启就掉线」的自相矛盾。
    const back = await loadStoredSession()
    if (!back) throw new Error('保存后读回为空')
    if ((await decryptLocalSecret(back.refresh)) !== refresh) throw new Error('保存后读回不一致')
  } catch (e) {
    // 保存失败如实抛错并回滚内存/存量会话，不许谎报登录成功
    memAccess = null
    memUser = null
    try { localStorage.removeItem(SESSION_KEY) } catch { /* 忽略 */ }
    throw new Error(`登录会话没能保存到本机（${causeText(e)}），本次登录不生效，请重试`)
  }
}

async function loadStoredSession(): Promise<StoredSession | null> {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const stored = JSON.parse(raw) as StoredSession
    if (!stored || !isLocalCipher(stored.refresh)) return null
    return stored
  } catch { return null }
}

export function clearSession(): void {
  memAccess = null
  memUser = null
  try { localStorage.removeItem(SESSION_KEY) } catch { /* 忽略 */ }
}

/** 是否存有会话（同步判断，供同步框架决定是否挂载账号通道；令牌有效性由请求时刷新保证） */
export function hasAccountSession(): boolean {
  try { return !!localStorage.getItem(SESSION_KEY) } catch { return false }
}

export function cachedAccountUser(): CubeUser | null { return memUser }

async function getAccessToken(): Promise<string | null> {
  if (memAccess) return memAccess
  const stored = await loadStoredSession()
  if (!stored) return null
  try {
    memAccess = await decryptLocalSecret(stored.access)
    memUser = stored.user
    return memAccess
  } catch { return null }
}

// ---------------- 带鉴权请求（401 自动刷新一次） ----------------

let refreshFlight: Promise<boolean> | null = null

async function doRefresh(): Promise<boolean> {
  const stored = await loadStoredSession()
  if (!stored) return false
  let refresh: string
  try { refresh = await decryptLocalSecret(stored.refresh) } catch { return false }
  const r = await rawHttp('POST', `${getAccountBaseUrl()}/auth/refresh`,
    { 'Content-Type': 'application/json' }, JSON.stringify({ refreshToken: refresh }))
  if (r.status < 200 || r.status >= 300) return false
  try {
    const obj = JSON.parse(r.text) as { accessToken: string; refreshToken: string; user: CubeUser }
    await saveSession(obj.accessToken, obj.refreshToken, obj.user)
    return true
  } catch { return false }
}

function refreshOnce(): Promise<boolean> {
  if (!refreshFlight) {
    refreshFlight = doRefresh().finally(() => { refreshFlight = null })
  }
  return refreshFlight
}

interface ReqOpts { body?: unknown; bodyText?: string; auth?: boolean }

async function accountRequest(method: string, path: string, opts: ReqOpts = {}): Promise<HttpResult> {
  const headers: Record<string, string> = {}
  const bodyText = opts.bodyText ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined)
  if (bodyText !== undefined) headers['Content-Type'] = path === '/data/state' && method === 'PUT'
    ? 'application/json; charset=utf-8' : 'application/json'
  const send = async (): Promise<HttpResult> => {
    const h = { ...headers }
    if (opts.auth) {
      const tok = await getAccessToken()
      if (tok) h['Author' + 'ization'] = `Bearer ${tok}`
    }
    return rawHttp(method, `${getAccountBaseUrl()}${path}`, h, bodyText)
  }
  let r = await send()
  if (opts.auth && r.status === 401) {
    // access 过期：刷新（saveSession 会把新令牌写进内存缓存）后重发一次
    if (await refreshOnce()) r = await send()
    if (r.status === 401) {
      clearSession()
      throw new AccountApiError(401, '登录已失效，请重新登录', r.text.slice(0, 500))
    }
  }
  return r
}

async function apiJson<T>(method: string, path: string, opts: ReqOpts = {}): Promise<T> {
  const r = await accountRequest(method, path, opts)
  if (r.status < 200 || r.status >= 300) throw errFromResult(r)
  try { return JSON.parse(r.text) as T } catch { throw new AccountApiError(r.status, '账号服务器响应无法解析', r.text.slice(0, 500)) }
}

// ---------------- 设备信息 ----------------

export function accountDevice(): { name: string; platform: string } {
  if (isDesktopApp()) return { name: '桌面端', platform: 'desktop' }
  if (isNativeApp()) return { name: '安卓手机', platform: 'android' }
  return { name: '网页端', platform: 'web' }
}

// ---------------- 账号接口 ----------------

export async function fetchProviders(): Promise<AccountProviders> {
  const r = await apiJson<{ providers: AccountProviders }>('GET', '/auth/providers')
  return r.providers
}

export async function sendRegisterCode(email: string): Promise<{ devMode: boolean }> {
  const r = await apiJson<{ sent: boolean; devMode?: boolean }>('POST', '/auth/code/send', { body: { email, purpose: 'register' } })
  return { devMode: !!r.devMode }
}

export async function registerAccount(input: {
  email: string; password: string; code: string; inviteCode?: string
  /** 可选登记资料（仅登记、供管理员人工审核，不是登录验证方式）：填了才透传 */
  phone?: string; wechat?: string; qq?: string; telegram?: string
}): Promise<{ status: string; message: string }> {
  const body: Record<string, unknown> = { email: input.email, password: input.password, code: input.code }
  if (input.inviteCode?.trim()) body.inviteCode = input.inviteCode.trim()
  if (input.phone?.trim()) body.phone = input.phone.trim()
  if (input.wechat?.trim()) body.wechat = input.wechat.trim()
  if (input.qq?.trim()) body.qq = input.qq.trim()
  if (input.telegram?.trim()) body.telegram = input.telegram.trim()
  const r = await apiJson<{ status: string; message: string }>('POST', '/auth/register', { body })
  return { status: r.status, message: r.message }
}

/** 改登记资料（已登录态）：phone/wechat/qq/telegram 四项，value 传 null 为清空 */
export async function bindIdentity(type: 'phone' | 'wechat' | 'qq' | 'telegram', value: string | null): Promise<CubeUser> {
  const r = await apiJson<{ user: CubeUser }>('POST', '/auth/bind', { auth: true, body: { type, value } })
  memUser = r.user
  return r.user
}

interface TokenBundle { accessToken: string; refreshToken: string; user: CubeUser }

async function adoptTokens(t: TokenBundle): Promise<CubeUser> {
  await saveSession(t.accessToken, t.refreshToken, t.user)
  return t.user
}

export async function loginWithPassword(email: string, password: string): Promise<CubeUser> {
  const t = await apiJson<TokenBundle>('POST', '/auth/login', { body: { email, password, device: accountDevice() } })
  return adoptTokens(t)
}

export async function logoutAccount(): Promise<void> {
  try { await apiJson('POST', '/auth/logout', { auth: true }) } catch { /* 服务端登出失败也清本地 */ }
  clearSession()
}

/** 启动时恢复会话：有存量令牌则拉 /auth/me 校验（401 自动刷新），失效返回 null 并清会话 */
export async function restoreAccountSession(): Promise<CubeUser | null> {
  const stored = await loadStoredSession()
  if (!stored) return null
  memUser = stored.user
  try {
    const r = await apiJson<{ user: CubeUser }>('GET', '/auth/me', { auth: true })
    memUser = r.user
    return r.user
  } catch { return null }
}

export async function fetchMyDevices(): Promise<{ id: string; device?: { name?: string; platform?: string }; createdAt: string; lastActiveAt: string; current: boolean }[]> {
  const r = await apiJson<{ devices: { id: string; device?: { name?: string; platform?: string }; createdAt: string; lastActiveAt: string; current: boolean }[] }>('GET', '/auth/devices', { auth: true })
  return r.devices
}

// ---------------- 扫码登录 ----------------

export async function qrCreate(): Promise<{ ticket: string; qrContent: string; expiresInSeconds: number }> {
  return apiJson('POST', '/auth/qr/create', { body: { device: accountDevice() } })
}

export async function qrStatus(ticket: string): Promise<string> {
  const r = await apiJson<{ status: string }>('GET', `/auth/qr/status?ticket=${encodeURIComponent(ticket)}`)
  return r.status
}

export async function qrExchange(ticket: string): Promise<CubeUser> {
  const t = await apiJson<TokenBundle>('POST', '/auth/qr/exchange', { body: { ticket } })
  return adoptTokens(t)
}

/** 手机端确认一张待登录票据（须已登录自建账号） */
export async function qrConfirm(ticket: string): Promise<void> {
  await apiJson('POST', '/auth/qr/confirm', { auth: true, body: { ticket } })
}

// ---------------- Telegram 登录 / 绑定（v0.1.573） ----------------

/** Telegram Login Widget / oauth.telegram.org 回跳共用的已验签字段集 */
export interface TelegramAuthPayload {
  id: number
  first_name?: string
  last_name?: string
  username?: string
  photo_url?: string
  auth_date: number
  hash: string
}

/** Telegram 尚未绑定的专属人话：服务端 thirdPartySignIn 的「未提供邮箱」原文只留详情 */
export const TELEGRAM_UNBOUND_MESSAGE =
  '这个 Telegram 还没有绑定过魔方账号。请先用邮箱登录，在「设置 → 账户与数据 → 自建账号」里绑定 Telegram，之后就能用它直接登录了'

/** Telegram 错误收口：未绑定 → 专属人话；其余（待审核等）透传服务端人话 */
export function telegramErrorMessage(e: unknown): string {
  if (e instanceof AccountApiError) {
    if (e.message.includes('未提供邮箱')) return TELEGRAM_UNBOUND_MESSAGE
    return e.message
  }
  return e instanceof Error ? e.message : String(e)
}

/** 把 AccountApiError 换成映射后的人话（保留状态码与详情）；其余异常原样 */
function telegramErrorFrom(e: unknown): unknown {
  if (e instanceof AccountApiError) {
    const msg = telegramErrorMessage(e)
    if (msg !== e.message) return new AccountApiError(e.status, msg, e.detail)
  }
  return e
}

/**
 * 官方 widget 入口是否可用（同 Passkey 口径）：仅网页版、且页面域名与账号基址域名一致时，
 * widget 的 origin 校验才过；桌面/手机（localhost 源）一律走浏览器桥。
 */
export function telegramWidgetVisible(input: {
  telegram: boolean
  telegramBot?: string
  desktop: boolean
  native: boolean
  pageHostname: string
  baseHostname: string
}): boolean {
  if (!input.telegram || !input.telegramBot) return false
  if (input.desktop || input.native) return false
  if (!input.pageHostname || !input.baseHostname) return false
  return input.pageHostname === input.baseHostname
}

/** 网页版 widget 登录：payload → /auth/telegram/login → 与邮箱登录相同的落盘路径 */
export async function telegramLogin(payload: TelegramAuthPayload): Promise<CubeUser> {
  try {
    const t = await apiJson<TokenBundle>('POST', '/auth/telegram/login', {
      body: { ...payload, device: accountDevice() },
    })
    return adoptTokens(t)
  } catch (e) {
    throw telegramErrorFrom(e)
  }
}

/** 网页版 widget 绑定：payload → /auth/telegram/bind → 回最新 user */
export async function telegramBind(payload: TelegramAuthPayload): Promise<CubeUser> {
  try {
    const r = await apiJson<{ bound: boolean; user: CubeUser }>('POST', '/auth/telegram/bind', { auth: true, body: { ...payload } })
    memUser = r.user
    return r.user
  } catch (e) {
    throw telegramErrorFrom(e)
  }
}

/** 桥：建一次性 ticket（bind 须带会话）→ { ticket, authUrl } */
export async function telegramTicketStart(purpose: 'login' | 'bind'): Promise<{ ticket: string; authUrl: string }> {
  try {
    const r = await apiJson<{ ticket: string; authUrl: string }>('POST', '/auth/telegram/ticket', {
      auth: purpose === 'bind',
      body: { purpose, device: accountDevice() },
    })
    return { ticket: r.ticket, authUrl: r.authUrl }
  } catch (e) {
    throw telegramErrorFrom(e)
  }
}

export type TicketPollResult = { status: 'pending' } | { status: 'done'; user: CubeUser }

/** 桥：轮询 ticket；done 时 login 结果（扁平 tokens）走落盘、bind 结果刷新内存 user */
export async function telegramTicketPoll(ticket: string): Promise<TicketPollResult> {
  try {
    const r = await apiJson<{ status: string; accessToken?: string; refreshToken?: string; user?: CubeUser }>('POST', '/auth/telegram/ticket/poll', { body: { ticket } })
    if (r.status === 'pending') return { status: 'pending' }
    if (r.accessToken && r.refreshToken && r.user) {
      return { status: 'done', user: await adoptTokens({ accessToken: r.accessToken, refreshToken: r.refreshToken, user: r.user }) }
    }
    if (r.user) { memUser = r.user; return { status: 'done', user: r.user } }
    return { status: 'pending' }
  } catch (e) {
    throw telegramErrorFrom(e)
  }
}

// ---------------- Telegram 机器人深链验证（v0.1.574） ----------------
// 浏览器桥在没登录过 Telegram 的浏览器里会要求输手机号；深链流改走 Telegram
// 客户端：建一次性 code → 打开 t.me/<bot>?start=<code> 直达机器人对话 →
// 用户点 Start 后服务端经 webhook 完成绑定/登录 → App 轮询领结果。

/** 机器人深链建票结果：deepLink 在手机上直达 Telegram 客户端 */
export interface TelegramBotTicket {
  code: string
  botUsername: string
  deepLink: string
}

/** 机器人绑定建票（须带会话） */
export async function telegramBindTicketStart(): Promise<TelegramBotTicket> {
  try {
    const r = await apiJson<TelegramBotTicket>('POST', '/auth/telegram/bind-ticket', { auth: true, body: {} })
    return { code: r.code, botUsername: r.botUsername, deepLink: r.deepLink }
  } catch (e) {
    throw telegramErrorFrom(e)
  }
}

/** 机器人绑定轮询；done 时刷新内存 user（与桥 bind 形状一致） */
export async function telegramBindTicketPoll(code: string): Promise<TicketPollResult> {
  try {
    const r = await apiJson<{ status: string; user?: CubeUser }>('POST', '/auth/telegram/bind-ticket/poll', { auth: true, body: { code } })
    if (r.status === 'pending') return { status: 'pending' }
    if (r.user) { memUser = r.user; return { status: 'done', user: r.user } }
    return { status: 'pending' }
  } catch (e) {
    throw telegramErrorFrom(e)
  }
}

/** 机器人登录建票 */
export async function telegramLoginTicketStart(): Promise<TelegramBotTicket> {
  try {
    const r = await apiJson<TelegramBotTicket>('POST', '/auth/telegram/login-ticket', { body: { device: accountDevice() } })
    return { code: r.code, botUsername: r.botUsername, deepLink: r.deepLink }
  } catch (e) {
    throw telegramErrorFrom(e)
  }
}

/** 机器人登录轮询；done 时扁平 tokens 走与邮箱登录相同的落盘路径，未绑定翻专属人话 */
export async function telegramLoginTicketPoll(code: string): Promise<TicketPollResult> {
  try {
    const r = await apiJson<{ status: string; accessToken?: string; refreshToken?: string; user?: CubeUser }>('POST', '/auth/telegram/login-ticket/poll', { body: { code } })
    if (r.status === 'pending') return { status: 'pending' }
    if (r.accessToken && r.refreshToken && r.user) {
      return { status: 'done', user: await adoptTokens({ accessToken: r.accessToken, refreshToken: r.refreshToken, user: r.user }) }
    }
    return { status: 'pending' }
  } catch (e) {
    throw telegramErrorFrom(e)
  }
}

// ---------------- Telegram 机器人派活（v0.1.575） ----------------

export interface BotPendingTask {
  id: string
  text: string
  status: 'queued' | 'running'
  cancelRequested: boolean
  createdAt: number
  /** v0.1.576：机器人消息里指定的执行者名（服务端解析，未指定时不带） */
  agentName?: string
  /** v0.1.576：机器人消息里指定的核实者名 */
  verifierName?: string
}

/** 拉机器人待派任务（queued + 待取消的 running） */
export async function botTasksPending(): Promise<BotPendingTask[]> {
  const r = await apiJson<{ tasks: BotPendingTask[] }>('GET', '/bot/tasks/pending', { auth: true })
  return Array.isArray(r.tasks) ? r.tasks : []
}

/** 回报机器人任务状态（done 带纯文本结果摘要，failed 带人话原因） */
export async function botTaskReportStatus(id: string, status: 'running' | 'done' | 'failed' | 'cancelled', extra?: { result?: string; error?: string }): Promise<void> {
  await apiJson('POST', `/bot/tasks/${encodeURIComponent(id)}/status`, {
    auth: true,
    body: { status, ...(extra?.result ? { result: extra.result } : {}), ...(extra?.error ? { error: extra.error } : {}) },
  })
}

// ---------------- OAuth 登录 / 绑定桥（v0.1.573） ----------------

/** provider 键 → 展示标签；未知键首字母大写兜底 */
export const OAUTH_PROVIDER_LABELS: Record<string, string> = {
  github: 'GitHub',
  gitee: 'Gitee',
  google: 'Google',
  microsoft: 'Microsoft',
}
export function oauthProviderLabel(provider: string): string {
  return OAUTH_PROVIDER_LABELS[provider] || (provider ? provider.charAt(0).toUpperCase() + provider.slice(1) : provider)
}

/** 服务端已配置、但当前账号尚未绑定的 provider 列表（账号区显示「绑定」按钮用） */
export function unboundOAuthProviders(user: CubeUser | null | undefined, providers: AccountProviders | null | undefined): string[] {
  if (!providers) return []
  const bound = new Set(user?.oauth || [])
  return providers.oauth.filter((p) => !bound.has(p))
}

/** OAuth 桥：建一次性 ticket（bind 须带会话）→ { ticket, startUrl } */
export async function oauthTicketStart(provider: string, purpose: 'login' | 'bind'): Promise<{ ticket: string; startUrl: string }> {
  const r = await apiJson<{ ticket: string; startUrl: string }>('POST', '/auth/oauth/ticket', {
    auth: purpose === 'bind',
    body: { provider, purpose, device: accountDevice() },
  })
  return { ticket: r.ticket, startUrl: r.startUrl }
}

/** OAuth 桥：轮询 ticket；错误（待审核等服务端人话）如实透出 */
export async function oauthTicketPoll(ticket: string): Promise<TicketPollResult> {
  const r = await apiJson<{ status: string; accessToken?: string; refreshToken?: string; user?: CubeUser }>('POST', '/auth/oauth/ticket/poll', { body: { ticket } })
  if (r.status === 'pending') return { status: 'pending' }
  if (r.accessToken && r.refreshToken && r.user) {
    return { status: 'done', user: await adoptTokens({ accessToken: r.accessToken, refreshToken: r.refreshToken, user: r.user }) }
  }
  if (r.user) { memUser = r.user; return { status: 'done', user: r.user } }
  return { status: 'pending' }
}

// ---------------- ticket 轮询状态机（Telegram / OAuth 共用） ----------------

/** 用户主动取消轮询时 done 抛此错（组件据此静默收尾，不弹错误） */
export class TicketFlowCancelledError extends Error {
  constructor() {
    super('已取消')
    this.name = 'TicketFlowCancelledError'
  }
}

export interface TicketFlowHandle {
  done: Promise<CubeUser>
  cancel: () => void
  /** App 切回前台时立即补一轮 poll */
  pollNow: () => void
}

/**
 * 通用轮询内核：每 intervalMs 轮询一次，timeoutMs 超时停；业务错误（服务端回了
 * HTTP 错误）立即停并抛；传输层失败（status 0）等下一轮。pollFn 可注入便于单测。
 */
export function runPollFlow(
  pollFn: (ticket: string) => Promise<TicketPollResult>,
  ticket: string,
  opts: { intervalMs?: number; timeoutMs?: number } = {},
): TicketFlowHandle {
  const intervalMs = opts.intervalMs ?? 2000
  const timeoutMs = opts.timeoutMs ?? 5 * 60 * 1000
  let cancelled = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight = false
  const startedAt = Date.now()
  let resolveDone: (u: CubeUser) => void = () => {}
  let rejectDone: (e: unknown) => void = () => {}
  const done = new Promise<CubeUser>((res, rej) => { resolveDone = res; rejectDone = rej })

  const stop = () => { if (timer) { clearTimeout(timer); timer = null } }
  const fail = (e: unknown) => { stop(); rejectDone(e) }

  const schedule = () => {
    if (cancelled) return
    if (Date.now() - startedAt >= timeoutMs) {
      fail(new AccountApiError(0, '等待超时，请重新发起'))
      return
    }
    stop()
    timer = setTimeout(() => { void tick() }, intervalMs)
  }
  const tick = async () => {
    if (cancelled || inFlight) return
    inFlight = true
    try {
      const r = await pollFn(ticket)
      inFlight = false
      if (cancelled) return
      if (r.status === 'done') { stop(); resolveDone(r.user); return }
      schedule()
    } catch (e) {
      inFlight = false
      if (cancelled) return
      // 业务错误立即停；传输层失败（status 0）不放弃，等下一轮
      if (e instanceof AccountApiError && e.status !== 0) { fail(e); return }
      schedule()
    }
  }

  schedule()
  return {
    done,
    cancel: () => {
      if (cancelled) return
      cancelled = true
      stop()
      rejectDone(new TicketFlowCancelledError())
    },
    pollNow: () => { void tick() },
  }
}

/** Telegram 桥轮询：错误已在 telegramTicketPoll 内收口映射 */
export function runTelegramTicketFlow(ticket: string, opts: { intervalMs?: number; timeoutMs?: number } = {}): TicketFlowHandle {
  return runPollFlow(telegramTicketPoll, ticket, opts)
}

/** OAuth 桥轮询：错误透传服务端人话 */
export function runOAuthTicketFlow(ticket: string, opts: { intervalMs?: number; timeoutMs?: number } = {}): TicketFlowHandle {
  return runPollFlow(oauthTicketPoll, ticket, opts)
}

/** Telegram 机器人绑定轮询：错误已在 telegramBindTicketPoll 内收口映射 */
export function runTelegramBotBindFlow(code: string, opts: { intervalMs?: number; timeoutMs?: number } = {}): TicketFlowHandle {
  return runPollFlow(telegramBindTicketPoll, code, opts)
}

/** Telegram 机器人登录轮询：错误已在 telegramLoginTicketPoll 内收口映射 */
export function runTelegramBotLoginFlow(code: string, opts: { intervalMs?: number; timeoutMs?: number } = {}): TicketFlowHandle {
  return runPollFlow(telegramLoginTicketPoll, code, opts)
}

// ---------------- Passkey 绑定（已登录后） ----------------

/**
 * 绑定 Passkey：走服务端 register/options → 浏览器 WebAuthn 创建凭据 → verify。
 * 当前设备/浏览器不支持 WebAuthn 时给人话错误；服务端校验不过（如 App 内置页面
 * 的来源与服务域名不一致）时透传服务端人话，不假装成功。
 */
export async function bindPasskey(name?: string): Promise<CubeUser> {
  const nav = navigator as Navigator & { credentials?: CredentialsContainer }
  if (typeof window === 'undefined' || !('PublicKeyCredential' in window) || !nav.credentials?.create) {
    throw new Error('当前设备或浏览器不支持 Passkey，请在系统浏览器里打开网页版再绑定')
  }
  const opts = await apiJson<{
    challenge: string
    rp: { id: string; name: string }
    user: { id: string; name: string; displayName: string }
    pubKeyCredParams: { type: string; alg: number }[]
    attestation?: string
    authenticatorSelection?: Record<string, string>
    timeout?: number
  }>('POST', '/auth/passkey/register/options', { auth: true, body: {} })
  let cred: Credential | null
  try {
    cred = await nav.credentials.create({
      publicKey: {
        challenge: b64urlToBytes(opts.challenge) as BufferSource,
        rp: opts.rp,
        user: {
          id: new TextEncoder().encode(opts.user.id) as BufferSource,
          name: opts.user.name,
          displayName: opts.user.displayName,
        },
        pubKeyCredParams: opts.pubKeyCredParams as PublicKeyCredentialParameters[],
        attestation: (opts.attestation ?? 'none') as AttestationConveyancePreference,
        authenticatorSelection: opts.authenticatorSelection as AuthenticatorSelectionCriteria,
        timeout: opts.timeout ?? 60000,
      },
    })
  } catch (e) {
    // WebAuthn 的 DOMException 是英文原文，一律经人话映射再抛（原文进 detail，560）
    throw passkeyCreateError(e)
  }
  if (!cred) throw new AccountApiError(0, 'Passkey 创建被取消或超时了，请重试并在系统弹窗里确认')
  const resp = (cred as PublicKeyCredential).response as AuthenticatorAttestationResponse
  const r = await apiJson<{ user: CubeUser }>('POST', '/auth/passkey/register/verify', {
    auth: true,
    body: {
      attestationObject: bytesToB64url(resp.attestationObject),
      clientDataJSON: bytesToB64url(resp.clientDataJSON),
      ...(name ? { name } : {}),
    },
  })
  if (memUser) memUser = r.user
  return r.user
}

// ---------------- /data 同步通道 ----------------

/** 自建账号同步通道：与 WebDAV / iCloud 并列接入 altSync 的 syncChannel（静默覆盖、新盖旧） */
export function accountIO(): ChannelIO {
  return {
    key: 'account',
    read: async (): Promise<SyncPayload | null> => {
      const r = await accountRequest('GET', '/data/state', { auth: true })
      if (r.status === 404) return null
      if (r.status < 200 || r.status >= 300) throw errFromResult(r)
      const payload = parsePayload(r.text)
      if (!payload) throw new Error('账号服务器上的同步数据格式不正确')
      return payload
    },
    write: async (payload: SyncPayload): Promise<void> => {
      const r = await accountRequest('PUT', '/data/state', { auth: true, bodyText: JSON.stringify(payload) })
      if (r.status < 200 || r.status >= 300) throw errFromResult(r)
    },
  }
}

export async function fetchDataInfo(): Promise<{ exists: boolean; size: number; updatedAt: string | null }> {
  return apiJson('GET', '/data/info', { auth: true })
}
