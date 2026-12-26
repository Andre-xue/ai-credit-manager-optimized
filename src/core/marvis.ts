import { writePref, readPref } from './localStore'
import { orderAccountsByStrategy, loadPinnedCurrent, loadPoolDefaultModel } from './poolCore'
import { encryptLocalSecret, decryptStoredSecret } from './deviceKey'
import { httpCall, parseJson } from './checkin'
import { isNativeApp } from './openExternal'
import { withDirectFallback } from './directFallback'
import { directHttpRequest } from './directHttpNative'
const isTauri = (): boolean => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
import { recordPoolUsage } from './poolCore'

/**
 * Marvis 账户池渠道（v0.1.638）：依据 xdpool 审计的协议事实独立实现。
 * 非公开接口冒充官方客户端，可能封号/改版失效；凭据只存本机设备加密，
 * 不导入桌面登录态。单主机双鉴权：/v3/* 业务 md5 签名，/v1/chat 不签名
 * 且不能带签名头混用。
 */

export const MARVIS_BASE = 'https://yybadaccess.3g.qq.com'
const MARVIS_ACCESS_KEY = 'fpzkeTlcGLVP37qiOWd29MyaOqaJYxMi'
const MARVIS_ELECTRON_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Marvis/1.60.3300.408 Chrome/152.0.7977.130 Electron/44.7.0 Safari/537.36'
export const MARVIS_QQ_CLIENT_ID = '1903794758'
export const MARVIS_WX_APPID = 'wxb650708317d56f88'

export interface MarvisSecret {
  openid: string
  accessToken: string
  refreshToken: string
  nickname: string
  loginType: '1' | '2'
  guid: string
  expiresAt: number
  /** 上次成功续期（或登录）时间；保活按它判断是否到期刷新，旧账号无此字段视为待刷新 */
  lastRefreshAt?: number
}

export interface MarvisWallet {
  total: number
  used: number
  avail: number
  frozen: number
  resetAt: number
  resetEstimated: boolean
  fetchedAt: number
}

export interface MarvisAccountMeta {
  id: string
  label: string
  loginType: '1' | '2'
  wallet?: MarvisWallet
  walletError?: string
  cooldownUntil?: number
  lastError?: string
  needsRelogin?: boolean
}

interface MarvisEntry extends MarvisAccountMeta { cipher: string }

const KEY = 'acm.marvispool.v1'
const GUID_KEY = 'acm.marvis.guid'

function readFile(): MarvisEntry[] {
  try {
    const v = JSON.parse(readPref(KEY) ?? '[]') as MarvisEntry[]
    return Array.isArray(v) ? v : []
  } catch { return [] }
}
function writeFile(list: MarvisEntry[]): void {
  try { writePref(KEY, JSON.stringify(list)) } catch { /* 忽略 */ }
}

export function listMarvisAccounts(): MarvisAccountMeta[] {
  return readFile().map(({ cipher: _c, ...meta }) => meta)
}
export function hasMarvisAccounts(): boolean { return readFile().length > 0 }

export function marvisGuid(): string {
  let g = ''
  try { g = readPref(GUID_KEY) ?? '' } catch { /* 忽略 */ }
  if (!/^[0-9a-f]{32}$/.test(g)) {
    g = newMarvisGuid()
    // 674：guid 进文件层备份，localStorage 被更新重置时不换设备身份
    try { writePref(GUID_KEY, g) } catch { /* 忽略 */ }
  }
  return g
}

/**
 * 每账号独立设备 guid（686）：此前 6 个账号共用同一个本机 guid，服务端按
 * 设备维护单会话，后登录的账号把先登录的踢下线——真机两次都是 QQ3+微信2
 * 失效、只剩最后登录的 1 个微信号活着，重登十分钟就又失效，保活根本
 * 来不及（90 分钟周期）也不是保活的问题。每次登录生成新 guid 并存进该
 * 账号凭据，此后续期/钱包/聊天都用账号自己的 guid，账号间不再互踢；
 * 存量共用旧 guid 的账号需在新版各重登一次换独立 guid。
 */
export function newMarvisGuid(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

export async function upsertMarvisAccount(secret: MarvisSecret): Promise<{ meta: MarvisAccountMeta; updated: boolean }> {
  const label = secret.nickname || (secret.loginType === '1' ? 'QQ 账号' : '微信账号')
  const cipher = await encryptLocalSecret(JSON.stringify(secret))
  // 674：加密 await 期间别的账号可能刚续期/登录落盘，必须回读最新名单再写，
  // 否则整表回写旧名单把别人的新 token 回滚成旧的，下次续期必吃 -107 误标失效
  // （6 账号一起误报失效的共同根因之一，AutoClaw 同修）。
  const list = readFile()
  const existing = list.find(a => a.id === `mv-${secret.openid}`)
  if (existing) {
    existing.cipher = cipher
    existing.label = label
    existing.needsRelogin = false
    existing.lastError = undefined
    existing.walletError = undefined
    existing.cooldownUntil = undefined
    writeFile(list)
    const { cipher: _c, ...meta } = existing
    return { meta, updated: true }
  }
  const entry: MarvisEntry = { id: `mv-${secret.openid}`, label, loginType: secret.loginType, cipher }
  list.push(entry)
  writeFile(list)
  const { cipher: _c, ...meta } = entry
  return { meta, updated: false }
}

export function removeMarvisAccount(id: string): void {
  writeFile(readFile().filter(a => a.id !== id))
}

async function loadSecret(id: string): Promise<MarvisSecret | null> {
  const entry = readFile().find(a => a.id === id)
  if (!entry) return null
  try {
    const plain = await decryptStoredSecret(entry.cipher)
    const v = JSON.parse(plain) as MarvisSecret
    return v && v.openid && v.accessToken ? v : null
  } catch { return null }
}

function patchMeta(id: string, patch: Partial<MarvisAccountMeta>): void {
  const list = readFile()
  const e = list.find(a => a.id === id)
  if (!e) return
  Object.assign(e, patch)
  writeFile(list)
}

// ---------------- md5（WebCrypto 无 md5，业务签名需要） ----------------

const MD5_S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21]
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296))

export function md5Hex(input: string): string {
  const bytes = new TextEncoder().encode(input)
  const bitLen = bytes.length * 8
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, bitLen >>> 0, true)
  view.setUint32(padded.length - 4, Math.floor(bitLen / 4294967296), true)
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476
  const rotl = (x: number, c: number) => ((x << c) | (x >>> (32 - c))) >>> 0
  for (let off = 0; off < padded.length; off += 64) {
    const m = Array.from({ length: 16 }, (_, i) => view.getUint32(off + i * 4, true))
    let a = a0, b = b0, c = c0, d = d0
    for (let i = 0; i < 64; i++) {
      let f: number, g: number
      if (i < 16) { f = (b & c) | (~b & d); g = i }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16 }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16 }
      else { f = c ^ (b | ~d); g = (7 * i) % 16 }
      const tmp = d
      d = c
      c = b
      b = (b + rotl((a + f + MD5_K[i] + m[g]) >>> 0, MD5_S[i])) >>> 0
      a = tmp
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0
  }
  return [a0, b0, c0, d0].map(x => [0, 8, 16, 24].map(s => ((x >>> s) & 0xff).toString(16).padStart(2, '0')).join('')).join('')
}

// ---------------- 协议头 ----------------

/** /v3 业务签名：md5(请求体原文 + 时间戳 + accessKey + nonce)。签的是 body，不是空串——
 *  648 钱包/续期都传了空串，服务端验签不过回 403（xdpool marvisWallet/businessHeaders 口径）。 */
export function marvisSignature(body: string, timestamp: string, nonce: string): string {
  return md5Hex(body + timestamp + MARVIS_ACCESS_KEY + nonce)
}

export function marvisBusinessHeaders(secret: MarvisSecret, body: string): Record<string, string> {
  const ts = String(Date.now())
  const nc = String(1000 + Math.floor(Math.random() * 9000))
  return {
    Accept: '*/*',
    'Content-Type': 'application/json; charset=utf-8',
    'User-Agent': MARVIS_ELECTRON_UA,
    'Ual-Access-Businessid': 'marvis_client',
    'Ual-Access-Timestamp': ts,
    'Ual-Access-Nonce': nc,
    'Ual-Access-Signature': marvisSignature(body, ts, nc),
    'Ual-Access-Guid': secret.guid,
    'Ual-Access-Access-Token': secret.accessToken,
    'Ual-Access-Login-Type': secret.loginType,
    'Ual-Access-Openid': secret.openid,
  }
}

function randomUskey(): string {
  const bytes = new Uint8Array(376)
  crypto.getRandomValues(bytes)
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

export function marvisChatHeaders(secret: MarvisSecret): Record<string, string> {
  const ext = JSON.stringify({
    osVersion: 'Windows-10-10.0.26200', guid: secret.guid, uskey: randomUskey(), nonce: crypto.randomUUID(),
    reqScene: 1, taskType: 'user', clientVersion: '1.60.3300.765', isIoa: false,
  })
  return {
    'Content-Type': 'application/json',
    'User-Agent': 'AsyncOpenAI/Python 2.32.0',
    'X-Stainless-Lang': 'python',
    'X-Stainless-Package-Version': '2.32.0',
    'X-Stainless-OS': 'MacOS',
    'X-Stainless-Arch': 'arm64',
    'X-Stainless-Runtime': 'CPython',
    'X-Stainless-Runtime-Version': '3.12.0',
    Authorization: `Bearer ${secret.accessToken}`,
    'Ual-Access-Openid': secret.openid,
    'Ual-Access-Access-Token': secret.accessToken,
    'Ual-Access-Login-Type': secret.loginType,
    'Ual-Access-Guid': secret.guid,
    'Marvis-AgentTag': 'auto_discovery',
    'Marvis-Conversation-ID': crypto.randomUUID(),
    'Marvis-Response-ID': crypto.randomUUID(),
    'Marvis-Scene': 'preload_summary',
    'Marvis-Protocol-Version': '1000',
    'X-Device-GUID': secret.guid,
    'Ual-Access-MarvisExt': ext,
  }
}

// ---------------- 登录 ----------------

export function marvisAuthorizeUrl(kind: 'qq' | 'wx', guid: string): string {
  const redirect = encodeURIComponent(`${MARVIS_BASE}/marvis_client_login/marvis_oauth?login_type=${kind === 'qq' ? 'QC' : 'WX'}`)
  if (kind === 'qq') {
    return `https://graph.qq.com/oauth2.0/authorize?response_type=code&client_id=${MARVIS_QQ_CLIENT_ID}&redirect_uri=${redirect}&state=${guid}&which=Login&display=pc`
  }
  return `https://open.weixin.qq.com/connect/qrconnect?appid=${MARVIS_WX_APPID}&redirect_uri=${redirect}&response_type=code&scope=snsapi_login&state=${guid}`
}

export function parseMarvisCallback(url: string): { code: string; state: string } | null {
  try {
    const u = new URL(url)
    if (!u.pathname.includes('marvis_oauth')) return null
    const code = u.searchParams.get('code') ?? ''
    const state = u.searchParams.get('state') ?? ''
    return code ? { code, state } : null
  } catch { return null }
}

interface HttpFull { status: number; text: string; headers: Record<string, string> }

async function httpFullOnce(method: string, url: string, headers: Record<string, string>, body: string | undefined, timeoutMs?: number, directIp?: string): Promise<HttpFull> {
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string, a?: Record<string, unknown>) => Promise<string> } }
  if (w.__TAURI_INTERNALS__?.invoke) {
    const raw = await w.__TAURI_INTERNALS__.invoke('plugin_http', {
      url, method, headersJson: JSON.stringify(headers), body: body ?? null,
      timeoutMs: timeoutMs ?? null, resolveIp: directIp ?? null,
    })
    const parsed = JSON.parse(raw) as { status: number; body: string; headers?: Record<string, string> }
    return { status: parsed.status, text: parsed.body, headers: parsed.headers ?? {} }
  }
  if (isNativeApp()) {
    if (directIp) {
      const r = await directHttpRequest({ url, method, headers, bodyText: body, ip: directIp, timeoutMs: timeoutMs ?? 20000 })
      return { status: r.status, text: r.text, headers: {} }
    }
    const { CapacitorHttp } = await import('@capacitor/core')
    const res = await CapacitorHttp.request({
      url, method, headers, data: body, responseType: 'text',
      ...(timeoutMs ? { connectTimeout: timeoutMs, readTimeout: timeoutMs } : {}),
    })
    const hdrs: Record<string, string> = {}
    for (const [k, v] of Object.entries(res.headers ?? {})) hdrs[k.toLowerCase()] = String(v)
    return { status: res.status, text: typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? ''), headers: hdrs }
  }
  const res = await fetch(url, { method, headers, body, redirect: 'manual' })
  const hdrs: Record<string, string> = {}
  res.headers.forEach((v, k) => { hdrs[k.toLowerCase()] = v })
  return { status: res.status, text: await res.text(), headers: hdrs }
}

/** 720: readOnly=true(钱包查询)网络失败走 IP 直连兜底绕代理域名路由; 登录交换不开 */
async function httpFull(method: string, url: string, headers: Record<string, string>, body?: string, readOnly = false): Promise<HttpFull> {
  if (!readOnly) return httpFullOnce(method, url, headers, body)
  return withDirectFallback({
    url, primaryTimeoutMs: 20000,
    runPrimary: t => httpFullOnce(method, url, headers, body, t),
    runDirect: (ip, t) => httpFullOnce(method, url, headers, body, t, ip),
  })
}

export function parseSetCookies(header: string): Record<string, string> {
  const out: Record<string, string> = {}
  // 多个 Set-Cookie 被合并时以 ", name=" 分隔；值里可能含逗号的 expires 先剔除。
  // 与 xdpool 已验证口径一致：同名 cookie 只认第一个、token 值原样保留不做
  // decodeURIComponent——服务端下发的编码形态就是后续请求头要带回去的形态，
  // 解码或认后一个同名值都会让刚登录的凭据钱包/续期立刻鉴权失败（671）。
  const cleaned = header.replace(/expires=[^;,]+/gi, '')
  for (const part of cleaned.split(/,\s*(?=[A-Za-z0-9_-]+=)/)) {
    const first = part.split(';')[0]
    const eq = first.indexOf('=')
    if (eq > 0) {
      const name = first.slice(0, eq).trim().toLowerCase()
      if (!(name in out)) out[name] = first.slice(eq + 1).trim()
    }
  }
  return out
}

function safeDecodeCookie(value: string): string {
  try { return decodeURIComponent(value) } catch { return value }
}

/** access_token_expire_time 解析：epoch 秒/毫秒、时长秒都兼容；解析出过去时间视为无效回落（微信 2 小时、QQ 30 天），避免一登录就判过期反复续期。 */
export function parseMarvisExpiry(raw: string | number | undefined, kind: 'qq' | 'wx', now = Date.now()): number {
  const fallback = now + (kind === 'wx' ? 2 * 3600 * 1000 : 30 * 24 * 3600 * 1000)
  const v = Number(raw ?? 0)
  if (!Number.isFinite(v) || v <= 0) return fallback
  const at = v > 1e12 ? v : v > 1e9 ? v * 1000 : now + v * 1000
  return at > now ? at : fallback
}

export async function exchangeMarvisCode(kind: 'qq' | 'wx', code: string, state: string, guid: string): Promise<MarvisSecret> {
  const url = `${MARVIS_BASE}/marvis_client_login/marvis_oauth?login_type=${kind === 'qq' ? 'QC' : 'WX'}&code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`
  const res = await httpFull('GET', url, { Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8', 'User-Agent': MARVIS_ELECTRON_UA, 'Ual-Access-Guid': guid })
  const cookies = parseSetCookies(res.headers['set-cookie'] ?? '')
  const openid = cookies.openid ?? ''
  const accessToken = cookies.accesstoken ?? cookies.access_token ?? ''
  const refreshToken = cookies.refreshtoken ?? cookies.refresh_token ?? ''
  if (!openid || !accessToken || !refreshToken) {
    const names = Object.keys(cookies).join('、') || '无'
    const loc = res.headers.location ? `，Location=${res.headers.location.slice(0, 120)}` : ''
    throw new Error(`换取登录凭据失败（HTTP ${res.status}，已读 Cookie：${names}${loc}），请重新登录；原文：${res.text.slice(0, 200)}`)
  }
  const expiresAt = parseMarvisExpiry(cookies.access_token_expire_time, kind)
  return {
    openid, accessToken, refreshToken,
    nickname: safeDecodeCookie(cookies.nickname ?? ''),
    loginType: kind === 'qq' ? '1' : '2',
    guid, expiresAt, lastRefreshAt: Date.now(),
  }
}

/** 桌面：Rust 内嵌窗口拦截回调；安卓：WebView 插件拦截回调。返回 code/state。 */
export async function captureMarvisCallback(kind: 'qq' | 'wx'): Promise<{ code: string; state: string; guid: string }> {
  // 686：每账号独立 guid，不再共用本机 guid（共用会被服务端按设备单会话互踢）
  const guid = newMarvisGuid()
  const url = marvisAuthorizeUrl(kind, guid)
  if (isTauri()) {
    const { listen } = await import('@tauri-apps/api/event')
    const { invoke } = await import('@tauri-apps/api/core')
    return await new Promise((resolve, reject) => {
      let unlisten: (() => void) | undefined
      const timer = setTimeout(() => { unlisten?.(); reject(new Error('登录超时（5 分钟），可重试')) }, 5 * 60 * 1000)
      void listen<{ outcome: string; url?: string; error?: string }>('oauth-callback-captured', e => {
        clearTimeout(timer); unlisten?.()
        if (e.payload.outcome === 'ok' && e.payload.url) {
          const parsed = parseMarvisCallback(e.payload.url)
          if (parsed) resolve({ ...parsed, guid })
          else reject(new Error('回调里没有登录 code，可重试'))
        } else reject(new Error(e.payload.error ?? '登录窗口已关闭，可重试'))
      }).then(fn => { unlisten = fn })
      void invoke('open_oauth_capture', { url, callbackHost: 'yybadaccess.3g.qq.com', callbackPath: 'marvis_oauth', title: kind === 'qq' ? 'QQ 登录 Marvis' : '微信登录 Marvis' })
        .catch(err => { clearTimeout(timer); unlisten?.(); reject(err instanceof Error ? err : new Error(String(err))) })
    })
  }
  if (isNativeApp()) {
    const { registerPlugin } = await import('@capacitor/core')
    const plugin = registerPlugin<{ capture: (o: Record<string, unknown>) => Promise<{ cookie: string }> }>('AcmLoginCapture')
    const res = await plugin.capture({
      url, cookieUrl: url, title: kind === 'qq' ? 'QQ 登录 Marvis' : '微信登录 Marvis',
      mode: 'callback', callbackHost: 'yybadaccess.3g.qq.com', callbackPath: 'marvis_oauth',
      allowedHosts: ['graph.qq.com', 'open.weixin.qq.com', 'yybadaccess.3g.qq.com', 'qq.com', 'weixin.qq.com'],
      cookieNames: [], requiredAny: [],
    })
    const parsed = parseMarvisCallback(res.cookie)
    if (!parsed) throw new Error('回调里没有登录 code，可重试')
    return { ...parsed, guid }
  }
  throw new Error('网页版不支持 Marvis 登录，请在桌面或手机 App 里登录')
}

export async function loginMarvis(kind: 'qq' | 'wx'): Promise<{ meta: MarvisAccountMeta; updated: boolean }> {
  const { code, state, guid } = await captureMarvisCallback(kind)
  const secret = await exchangeMarvisCode(kind, code, state, guid)
  const saved = await upsertMarvisAccount(secret)
  // 登录后立刻拉钱包验证凭据真有效；失败如实标注，不删账号。
  // 验证后回读 meta：若仍被标需重新登录，不能再报「登录成功」误导（671），
  // 把真实原因抛给界面；账号与凭据已保存，保活复核或再次登录都能接上。
  try { await refreshMarvisWallet(saved.meta.id) } catch { /* 钱包错误已写入 meta */ }
  const meta = listMarvisAccounts().find(a => a.id === saved.meta.id) ?? saved.meta
  if (meta.needsRelogin) {
    throw new Error(`Marvis 登录凭据已保存，但验证仍失败：${meta.walletError || meta.lastError || '登录态已失效，请重新登录'}`)
  }
  return { meta, updated: saved.updated }
}

// ---------------- 钱包 / 续期 ----------------

export function parseMarvisWallet(body: Record<string, unknown> | null, now = Date.now()): MarvisWallet | null {
  if (!body) return null
  const data = (body.data && typeof body.data === 'object' ? body.data : body) as Record<string, unknown>
  const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' ? Number(v) || 0 : 0)
  if (data.total_tokens === undefined && data.avail_tokens === undefined) return null
  const resetRaw = num(data.reset_time ?? data.next_reset_time ?? data.reset_at ?? data.refresh_time ?? data.expire_time)
  let resetAt = resetRaw > 1e12 ? resetRaw : resetRaw > 0 ? resetRaw * 1000 : 0
  let resetEstimated = false
  if (!resetAt) {
    const bj = new Date(now + 8 * 3600 * 1000)
    bj.setUTCHours(16, 0, 0, 0)
    if (bj.getTime() <= now) bj.setUTCDate(bj.getUTCDate() + 1)
    resetAt = bj.getTime()
    resetEstimated = true
  }
  return {
    total: num(data.total_tokens), used: num(data.used_tokens),
    avail: num(data.avail_tokens), frozen: num(data.frozen_tokens),
    resetAt, resetEstimated, fetchedAt: now,
  }
}

/** 到期前多久开始续期（微信 access token 只有 2 小时，5 分钟余量太薄） */
export const MARVIS_REFRESH_MARGIN_MS = 30 * 60 * 1000
/** 保活周期：App 运行期间每个账号至少这么久续期一次，refresh token 不等 access 过期才用 */
export const MARVIS_KEEPALIVE_MS = 90 * 60 * 1000

/**
 * 解析续期响应（纯函数，可测）。
 * - token 字段蛇形/驼峰都认，空串保留旧值（只重置有效期的响应不换 token）；
 * - expires_in 可能是字符串秒数，也可能回 access_token_expire_time 绝对时间；
 * - 没给有效期时按 2 小时封顶，绝不沿用旧 expiresAt 高估（QQ 登录回 30 天、
 *   续期后实际 access 可能只有 2 小时，高估会拖到 refresh token 也死透才发现）。
 */
export function parseMarvisRefresh(
  json: Record<string, unknown> | null,
  secret: MarvisSecret,
  now = Date.now(),
): { terminal: boolean; code: number; next?: MarvisSecret } {
  const data = (json?.user_info && typeof json.user_info === 'object' ? json.user_info
    : json?.data && typeof json.data === 'object' ? json.data : json) as Record<string, unknown> | null
  const code = Number(json?.code ?? json?.ret ?? 0)
  const msg = typeof json?.msg === 'string' ? json.msg : typeof json?.message === 'string' ? json.message : ''
  const terminal = code === -107 || code === -101 || /refresh.{0,20}(expired|invalid)/i.test(msg)
  if (code !== 0) return { terminal, code }
  const pick = (...keys: string[]): string => {
    for (const k of keys) { const v = data?.[k]; if (typeof v === 'string' && v) return v }
    return ''
  }
  const access = pick('access_token', 'accessToken') || secret.accessToken
  const refresh = pick('refresh_token', 'refreshToken') || secret.refreshToken
  const rawExp = Number(data?.expires_in ?? data?.expiresIn ?? data?.access_token_expire_time ?? data?.expire_time ?? 0)
  const expiresAt = rawExp > 1e12 ? rawExp
    : rawExp > 1e9 ? rawExp * 1000
    : rawExp > 0 ? now + rawExp * 1000
    : now + 2 * 3600 * 1000
  return { terminal: false, code, next: { ...secret, accessToken: access, refreshToken: refresh, expiresAt, lastRefreshAt: now } }
}

/** 保活是否到期：快过期、或距上次续期超过保活周期（旧账号无记录视为到期，先续一次验活） */
export function marvisKeepaliveDue(
  secret: Pick<MarvisSecret, 'expiresAt' | 'lastRefreshAt'>,
  now = Date.now(),
  jitterMs = 0,
): boolean {
  if (secret.expiresAt - now < MARVIS_REFRESH_MARGIN_MS) return true
  if (!secret.lastRefreshAt) return true
  return now - secret.lastRefreshAt + jitterMs >= MARVIS_KEEPALIVE_MS
}

/** 跨端错峰：同一账号在不同设备（guid 不同）保活时点错开，避免两端同分钟轮换 refresh token 互相作废 */
export function marvisKeepaliveJitterMs(id: string, guid: string): number {
  let h = 0
  const seed = `${guid}:${id}`
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0
  return (h % 20) * 60 * 1000
}

const refreshInflight = new Map<string, Promise<MarvisSecret>>()
function refreshSecret(id: string, secret: MarvisSecret): Promise<MarvisSecret> {
  // 同号并发续期去重：refresh token 轮换时并发刷新会互相作废（-107 误判需重登）
  const pending = refreshInflight.get(id)
  if (pending) return pending
  const run = doRefreshSecret(id, secret).finally(() => { refreshInflight.delete(id) })
  refreshInflight.set(id, run)
  return run
}

async function doRefreshSecret(id: string, passed: MarvisSecret): Promise<MarvisSecret> {
  // 以存储里最新一份为准：调用方手里的可能是保活/跨端同步刚轮换前的旧 refresh token，
  // 拿旧的去续必吃 -107 并误标失效。终态时再回读一次，token 已被别人换新就用新 token 重试，
  // 两次都终态才标 needsRelogin。
  let secret = (await loadSecret(id)) ?? passed
  const tried = new Set<string>()
  for (;;) {
    tried.add(secret.refreshToken)
    const body = JSON.stringify({ userInfo: { openId: secret.openid, refreshToken: secret.refreshToken, accessToken: secret.accessToken, loginType: 'Marvis' } })
    let res: { status: number; text: string }
    try {
      res = await httpCall('POST', `${MARVIS_BASE}/marvis_client_login/marvis_refresh_token`, marvisBusinessHeaders(secret, body), body)
    } catch (e) {
      // 网络瞬时失败重试一次，不标失效
      await new Promise(r => setTimeout(r, 1500))
      try {
        res = await httpCall('POST', `${MARVIS_BASE}/marvis_client_login/marvis_refresh_token`, marvisBusinessHeaders(secret, body), body)
      } catch { throw e }
    }
    const parsed = parseMarvisRefresh(parseJson(res.text), secret)
    if (parsed.next) {
      // 续期期间用户刚重新登录保存了新凭据：旧会话续出的 token 不能覆盖新登录
      // （新登录可能已让旧会话作废，覆盖回去就成了「登录成功仍标失效」671）。
      const latest = await loadSecret(id)
      if (latest && (latest.refreshToken !== secret.refreshToken || latest.accessToken !== secret.accessToken)
        && (latest.lastRefreshAt ?? 0) > (secret.lastRefreshAt ?? 0)) {
        patchMeta(id, { needsRelogin: false, lastError: undefined, walletError: undefined })
        return latest
      }
      await upsertMarvisAccount(parsed.next)
      return parsed.next
    }
    if (parsed.terminal) {
      const latest = await loadSecret(id)
      if (latest && (!tried.has(latest.refreshToken) || latest.accessToken !== secret.accessToken)) { secret = latest; continue }
      patchMeta(id, { needsRelogin: true, lastError: '登录态已失效，请重新登录' })
      throw new Error('Marvis 登录态已失效，请重新登录')
    }
    // 非终态失败（5xx/限流/参数等）只报错不标失效，下轮保活再试
    throw new Error(`Marvis 续期失败（HTTP ${res.status}，码 ${parsed.code}）：${res.text.trim().slice(0, 200) || '响应体为空'}`)
  }
}

/**
 * 保活一轮（App 运行期间每分钟调用）：到期账号逐个续期，串行防同设备并发撞上游。
 * 已标需重登的跳过（refresh 已终态，反复撞只会触发风控）；单号失败不拖垮整轮，
 * 非终态失败不标失效，下轮再试。
 */
let keepaliveRunning = false
/** 已对哪一版凭据做过失效标记复核（id -> 版本指纹），同版只复核一次防风控 */
const reloginRechecked = new Map<string, { version: string; at: number }>()
/** 钱包空数据强制续期节流：同账号 30 分钟最多一次，防每分钟轮换 refresh token 把自己刷死（689） */
const walletForceRefreshAt = new Map<string, number>()
export async function marvisKeepaliveTick(now = Date.now()): Promise<number> {
  if (keepaliveRunning) return 0
  keepaliveRunning = true
  let renewed = 0
  try {
    for (const meta of listMarvisAccounts()) {
      const secret = await loadSecret(meta.id)
      if (!secret) continue
      if (meta.needsRelogin) {
        // 失效标记可能是旧续期竞态/整表回写回滚/跨端同步盖回来的陈旧状态
        // （671 登录成功仍标失效；674 六账号一起误报）。671 只复核新鲜凭据，
        // 标记盖上时凭据已不新鲜就永不自愈。674 改：每版凭据用钱包实测复核
        // 一次（钱包内部会先续期），通了清标记，不通保持；同版只复核一次防风控。
        // 689：复核键不能含 lastRefreshAt——钱包空数据强制续期会改它，
        // 版本每分钟都变、复核每分钟重跑、refresh token 被反复轮换刷死。
        // 同版只复核一次且两次复核至少隔 30 分钟。
        const version = `${secret.accessToken.slice(-8)}:${secret.refreshToken.slice(-8)}`
        const prev = reloginRechecked.get(meta.id)
        if ((!prev || prev.version !== version) && (!prev || now - prev.at >= 30 * 60 * 1000)) {
          reloginRechecked.set(meta.id, { version, at: now })
          try { await refreshMarvisWallet(meta.id); renewed++ } catch { /* 标记保持 */ }
        }
        continue
      }
      if (!marvisKeepaliveDue(secret, now, marvisKeepaliveJitterMs(meta.id, secret.guid))) continue
      try { await refreshSecret(meta.id, secret); renewed++ } catch { /* 已按终态/非终态分别标注 */ }
    }
  } finally { keepaliveRunning = false }
  return renewed
}

async function ensureFresh(id: string): Promise<MarvisSecret> {
  const secret = await loadSecret(id)
  if (!secret) throw new Error('Marvis 凭据读不出，请重新登录')
  if (secret.expiresAt - Date.now() < MARVIS_REFRESH_MARGIN_MS) return refreshSecret(id, secret)
  return secret
}

/** 上游鉴权失败判定（HTTP 401/403 或业务码 -101/-107/4100403） */
export function isMarvisAuthFailure(status: number, body: Record<string, unknown> | null): boolean {
  const code = Number(body?.code ?? body?.ret ?? 0)
  return status === 401 || status === 403 || code === -101 || code === -107 || code === 4100403
}

/**
 * 钱包「成功空数据」判定（678，Ethan 真机 QQ 三账号）：HTTP 200、code 0、
 * msg success，但 data:null——上游对已失效/被提前撤权的 access token 不回
 * 鉴权错误，而是软失败回空钱包。此前不算鉴权失败、QQ 本地 expiresAt 又
 * 高估 30 天不触发续期，已标失效的账号保活复核只查钱包永远自愈不了，
 * 卡面一直「需重新登录 + 钱包查询失败 data:null」。必须强制续期重试一次：
 * 续期成功即证明登录态活着，钱包仍空只算上游暂未返回数据，不标失效。
 */
export function isMarvisWalletEmptySuccess(status: number, body: Record<string, unknown> | null): boolean {
  if (status !== 200 || !body) return false
  const code = Number(body.code ?? body.ret ?? -1)
  if (code !== 0) return false
  return !parseMarvisWallet(body)
}

export async function refreshMarvisWallet(id: string): Promise<MarvisWallet> {
  try {
    let secret = await ensureFresh(id)
    const body = '{}'
    let res = await httpFull('POST', `${MARVIS_BASE}/v3/marvis_get_wallet`, marvisBusinessHeaders(secret, body), body, true)
    let json = parseJson(res.text)
    // 鉴权失败或成功空数据（678 QQ data:null 软失败）先强制续期重试一次：
    // 本地 expiresAt 可能高估（QQ 回 30 天、上游提前撤权），不能直接判需重登；
    // 续期终态失败（-107/-101）才标 needsRelogin（doRefreshSecret 内）
    let refreshed = false
    const forceDue = Date.now() - (walletForceRefreshAt.get(id) ?? 0) >= 30 * 60 * 1000
    if (!parseMarvisWallet(json) && forceDue && (isMarvisAuthFailure(res.status, json) || isMarvisWalletEmptySuccess(res.status, json))) {
      walletForceRefreshAt.set(id, Date.now())
      secret = await refreshSecret(id, secret)
      refreshed = true
      res = await httpFull('POST', `${MARVIS_BASE}/v3/marvis_get_wallet`, marvisBusinessHeaders(secret, body), body, true)
      json = parseJson(res.text)
    }
    const wallet = parseMarvisWallet(json)
    if (!wallet && refreshed && isMarvisWalletEmptySuccess(res.status, json)) {
      // 续期已成功=登录态活着，钱包仍回空数据只是上游暂未返回：
      // 清失效标记、保留上次钱包缓存，不再误报需重新登录（678）
      const cached = listMarvisAccounts().find(a => a.id === id)?.wallet
      patchMeta(id, { needsRelogin: false, lastError: undefined, walletError: '钱包暂未返回数据（上游 success 空数据），登录态已续期确认有效，稍后刷新额度' })
      if (cached) return cached
      throw new Error('钱包暂未返回数据（上游 success 空数据），登录态已续期确认有效，稍后刷新额度')
    }
    if (!wallet) {
      const code = json?.code ?? json?.ret
      const detail = res.text.trim().slice(0, 200)
        || `响应体为空（content-type=${res.headers['content-type'] ?? '无'}）`
      throw new Error(`钱包查询失败（HTTP ${res.status}${code !== undefined ? `，码 ${String(code)}` : ''}）：${detail}`)
    }
    patchMeta(id, { wallet, walletError: undefined, lastError: undefined, needsRelogin: false })
    return wallet
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    patchMeta(id, { walletError: msg })
    throw e
  }
}

export async function refreshAllMarvisWallets(): Promise<void> {
  for (const a of listMarvisAccounts()) {
    try { await refreshMarvisWallet(a.id) } catch { /* 已标注 */ }
  }
}

// ---------------- 模型与聊天 ----------------

export interface MarvisModel { id: string; name: string; context: string }
export const MARVIS_MODELS: MarvisModel[] = [
  { id: 'main-auto', name: 'Marvis 自动', context: '1M' },
  { id: 'deepseek-v4-pro-external', name: 'DeepSeek V4 Pro', context: '1M' },
  { id: 'hy3-preview-agent', name: '混元 Hy3', context: '256K' },
  { id: 'hy3-preview-agent-real', name: '混元 Hy3 真实', context: '256K' },
  { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', context: '200K' },
  { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', context: '200K' },
  { id: 'gpt-5.4', name: 'GPT-5.4', context: '256K' },
  { id: 'hunyuan-turbos-vision', name: '混元视觉', context: '32K' },
]

/** 解析 OpenAI 形 /v1/models 响应（data[].id）；形状不对回空，调用方回落写死清单 */
export function parseMarvisModels(body: Record<string, unknown> | null): MarvisModel[] {
  const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : []
  const out: MarvisModel[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const r = row as Record<string, unknown>
    const id = typeof r.id === 'string' ? r.id : typeof r.model === 'string' ? r.model : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(MARVIS_MODELS.find(m => m.id === id) ?? { id, name: typeof r.name === 'string' && r.name ? r.name : id, context: '' })
  }
  return out
}

/**
 * 拉最新模型清单（654）：xdpool 克隆里 Marvis 无目录接口、八槽位写死；
 * 网关是 OpenAI 形（/v1/chat/completions），故试 GET /v1/models。
 * 拉到则与写死清单合并（远端在前、写死补缺，槽位不丢）；拉不到抛错由目录层回落。
 */
export async function fetchMarvisCatalogModels(): Promise<MarvisModel[]> {
  // Marvis 无模型目录接口（xdpool 八槽位写死；网关 /v1/models 实测 404，
  // 2026-12-15 核）。不假探，直接说明原因，目录层回落写死八槽位并明示日期。
  throw new Error('Marvis 无模型目录接口，用内置清单')
}

export interface MarvisChatResult { text: string; accountLabel: string; usage?: { prompt: number; completion: number } }

export function parseMarvisSse(text: string): { content: string; prompt: number; completion: number; errorCode: string } {
  let content = '', prompt = 0, completion = 0, errorCode = ''
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t.startsWith('data:')) continue
    const payload = t.slice(5).trim()
    if (!payload || payload === '[DONE]') continue
    try {
      const j = JSON.parse(payload) as Record<string, unknown>
      const choices = j.choices as { delta?: { content?: string } }[] | undefined
      content += choices?.[0]?.delta?.content ?? ''
      const usage = j.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined
      if (usage) { prompt = usage.prompt_tokens ?? prompt; completion = usage.completion_tokens ?? completion }
      const err = j.error as { code?: string | number } | undefined
      if (err?.code !== undefined) errorCode = String(err.code)
      if (j.code !== undefined && Number(j.code) !== 0) errorCode = String(j.code)
    } catch { /* 跳过坏行 */ }
  }
  return { content, prompt, completion, errorCode }
}

export async function marvisChat(
  messages: { role: string; content: string }[],
  opts: { model?: string; onDelta?: (d: string) => void },
): Promise<MarvisChatResult> {
  const accounts = listMarvisAccounts().filter(a => !a.needsRelogin)
  if (!accounts.length) throw new Error('Marvis 账号池是空的，先到 账号/签到添加 Marvis 账号')
  const now = Date.now()
  const ordered = orderAccountsByStrategy(accounts, 'marvis', a => ({ avail: a.wallet?.avail, resetAt: a.wallet?.resetAt }))
  let lastError = ''
  for (const meta of ordered) {
    if (meta.id !== loadPinnedCurrent('marvis') && (meta.cooldownUntil ?? 0) > now && ordered.some(a => (a.cooldownUntil ?? 0) <= now)) continue
    // 665 默认模型每账号一份：该账号被选中时用它自己的，没设走清单第一个
    const model = opts.model || loadPoolDefaultModel('marvis', meta.id) || MARVIS_MODELS[0].id
    try {
      let secret = await ensureFresh(meta.id)
      const body = JSON.stringify({ model: model, messages, stream: true })
      let res = await httpCall('POST', `${MARVIS_BASE}/v1/chat/completions`, marvisChatHeaders(secret), body)
      let parsed = parseMarvisSse(res.text)
      // 401/4100403 先强制续期重试一次，续不上才判需重登（本地过期时间可能高估）
      if ((res.status === 401 || parsed.errorCode === '4100403') && !parsed.content) {
        secret = await refreshSecret(meta.id, secret)
        res = await httpCall('POST', `${MARVIS_BASE}/v1/chat/completions`, marvisChatHeaders(secret), body)
        parsed = parseMarvisSse(res.text)
      }
      if (res.status === 200 && parsed.content) {
        if (opts.onDelta) opts.onDelta(parsed.content)
        patchMeta(meta.id, { lastError: undefined, cooldownUntil: undefined })
        recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: `Marvis·${meta.label}`, model: model, ok: true, attempt: 1, chars: parsed.content.length })
        return { text: parsed.content, accountLabel: meta.label, usage: { prompt: parsed.prompt, completion: parsed.completion } }
      }
      const code = parsed.errorCode
      // 续期已成功（或未到续期点）仍 401/4100403：多半风控或上游抖动，不误标需重登，
      // 冷却后下轮保活/调用再验；只有续期终态失败才标 needsRelogin（doRefreshSecret 内）
      if (code === '4100403' || res.status === 401) patchMeta(meta.id, { cooldownUntil: Date.now() + 30 * 60 * 1000, lastError: '上游鉴权拒绝，已冷却 30 分钟后自动重试' })
      else if (code === '4100404') patchMeta(meta.id, { cooldownUntil: Date.now() + 30 * 60 * 1000, lastError: '风控校验，冷却 30 分钟' })
      else if (res.status === 429 || /额度|积分不足|余额不足|quota|insufficient/i.test(res.text)) patchMeta(meta.id, { cooldownUntil: Date.now() + 30 * 60 * 1000, lastError: '额度耗尽或限流，冷却 30 分钟' })
      lastError = `Marvis ${meta.label} 失败（HTTP ${res.status}${code ? `，码 ${code}` : ''}）：${res.text.slice(0, 200)}`
      recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: `Marvis·${meta.label}`, model: model, ok: false, attempt: 1, chars: 0 })
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e)
      recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: `Marvis·${meta.label}`, model: model, ok: false, attempt: 1, chars: 0 })
    }
  }
  throw new Error(lastError || 'Marvis 全部账号不可用')
}
