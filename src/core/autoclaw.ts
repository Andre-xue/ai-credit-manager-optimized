import { writePref, readPref } from './localStore'
import { orderAccountsByStrategy, loadPinnedCurrent, loadPoolDefaultModel } from './poolCore'
import { encryptLocalSecret, decryptStoredSecret } from './deviceKey'
import { httpCall, parseJson } from './checkin'
import { md5Hex } from './marvis'
import { recordPoolUsage } from './poolCore'

/**
 * AutoClaw 账户池渠道（v0.1.639）：依据 xdpool 审计协议事实独立实现。
 * OpenAI 形网关 + md5 签名 + 必带 system 前缀；国内/国际双站不同账号；
 * 钱包五桶。非公开接口冒充，可能封号/改版失效；凭据只存本机加密。
 * 登录：国内短信验证码（官方 agent-login）+ 粘贴 token 兜底；
 * 国际站 Z.ai OAuth 上游未解，只提供粘贴，不留假按钮。
 */

const APP_ID = '100003'
const APP_KEY = '38d2391985e2369a5fb8227d8e6cd5e5'
const SOURCE_ID = 'autoclaw'
const SYSTEM_PREFIX = 'You are AutoClaw. Answer the user directly and concisely'

export interface AutoclawSite { id: 'cn' | 'intl'; name: string; apiBase: string }
export const AUTOCLAW_SITES: AutoclawSite[] = [
  { id: 'cn', name: 'AutoClaw 国内', apiBase: 'https://autoglm-acceleration-api.zhipuai.cn' },
  { id: 'intl', name: 'AutoClaw 国际', apiBase: 'https://autoglm-api.autoglm.ai' },
]
export const siteOf = (id: string): AutoclawSite => AUTOCLAW_SITES.find(s => s.id === id) ?? AUTOCLAW_SITES[0]

export const AUTOCLAW_MODELS = [
  { id: 'zai_glm-5.3-flash', name: 'GLM-5.3-Flash', free: true },
  { id: 'zaicoding_glm-5.3', name: 'GLM-5.3 编程', free: false },
  { id: 'zai_auto', name: 'Auto', free: false },
  { id: 'zai_auto-fast', name: 'Auto 快速', free: false },
]

const WALLET_LABELS: Record<string, string> = {
  reward: '奖励积分', daily: '每日积分', subscription: '签约积分', fuel_pack: '加油包积分', other: '其他积分',
}

export interface AutoclawSecret {
  site: 'cn' | 'intl'
  accessToken: string
  refreshToken?: string
  nickname?: string
  /** 登录手机号（仅本机加密存，界面打码显示，重登预填用） */
  phone?: string
  expiresAt?: number
  /** 上次成功登录/续期时间（674 保活与失效复核用，旧账号无此字段） */
  lastRefreshAt?: number
}

/** 手机号打码：138****5678；非手机号原样 */
export function maskPhoneLabel(label: string): string {
  const m = /^(1[3-9]\d)(\d{4})(\d{4})$/.exec(label.trim())
  return m ? `${m[1]}****${m[3]}` : label
}

export interface AutoclawWallet {
  buckets: { type: string; label: string; balance: number }[]
  total: number
  fetchedAt: number
}

export interface AutoclawAccountMeta {
  id: string
  label: string
  site: 'cn' | 'intl'
  wallet?: AutoclawWallet
  walletError?: string
  cooldownUntil?: number
  lastError?: string
  needsRelogin?: boolean
}

interface Entry extends AutoclawAccountMeta { cipher: string }
const KEY = 'acm.autoclawpool.v1'
const PHONE_HISTORY_KEY = 'acm.autoclaw.phoneHistory.v1'
const DEVICE_KEY = 'acm.autoclaw.device'

function readFile(): Entry[] {
  try {
    const v = JSON.parse(readPref(KEY) ?? '[]') as Entry[]
    return Array.isArray(v) ? v : []
  } catch { return [] }
}
function writeFile(list: Entry[]): void {
  try { writePref(KEY, JSON.stringify(list)) } catch { /* 忽略 */ }
}
export function listAutoclawAccounts(): AutoclawAccountMeta[] {
  return readFile().map(({ cipher: _c, ...m }) => m)
}
export function hasAutoclawAccounts(): boolean { return readFile().length > 0 }

function deviceId(): string {
  let d = ''
  try { d = readPref(DEVICE_KEY) ?? '' } catch { /* 忽略 */ }
  if (!d) {
    d = crypto.randomUUID()
    // 674：device_id 进文件层备份，localStorage 被更新重置时不换设备身份
    // （换 device_id 续期会被上游当第二台机器拒绝，误判登录过期）
    try { writePref(DEVICE_KEY, d) } catch { /* 忽略 */ }
  }
  return d
}

export async function upsertAutoclawAccount(secret: AutoclawSecret, existingId?: string): Promise<{ meta: AutoclawAccountMeta; updated: boolean }> {
  const label = maskPhoneLabel(secret.nickname || `${siteOf(secret.site).name}账号`)
  const cipher = await encryptLocalSecret(JSON.stringify(secret))
  // 674：加密 await 期间别的账号可能刚续期/登录落盘，必须回读最新名单再写，
  // 否则整表回写旧名单把别人的新 token 回滚成旧的，下次续期必吃终态误标失效。
  const list = readFile()
  const existing = existingId ? list.find(a => a.id === existingId) : list.find(a => a.site === secret.site && (a.label === label || (secret.phone && a.label === secret.phone)))
  if (existing) {
    existing.cipher = cipher
    existing.label = label
    existing.site = secret.site
    existing.needsRelogin = false
    existing.lastError = undefined
    existing.walletError = undefined
    existing.cooldownUntil = undefined
    writeFile(list)
    const { cipher: _c, ...meta } = existing
    return { meta, updated: true }
  }
  const entry: Entry = {
    id: `ac-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
    label, site: secret.site, cipher,
  }
  list.push(entry)
  writeFile(list)
  const { cipher: _c, ...meta } = entry
  return { meta, updated: false }
}

/** 重登预填手机号：新账号存 secret.phone，旧账号 label 即手机号 */
export async function autoclawAccountPhone(id: string): Promise<string> {
  const secret = await loadSecret(id)
  if (secret?.phone) return secret.phone
  const label = readFile().find(a => a.id === id)?.label ?? ''
  return /^1[3-9]\d{9}$/.test(label) ? label : ''
}

export function removeAutoclawAccount(id: string): void {
  // 662：删账号不清历史手机号，方便日后快速发码重登
  writeFile(readFile().filter(a => a.id !== id))
}

/** 历史登录手机号合并：新号置顶、去重、只留合法国内手机号、上限 10 */
export function mergePhoneHistory(list: string[], phone: string): string[] {
  const trimmed = phone.trim()
  const valid = list.filter(x => /^1[3-9]\d{9}$/.test(x))
  const merged = /^1[3-9]\d{9}$/.test(trimmed) ? [trimmed, ...valid.filter(x => x !== trimmed)] : valid
  return [...new Set(merged)].slice(0, 10)
}

/** 历史手机号仅本机加密存（deviceKey L1 密文），界面打码显示 */
export async function listAutoclawPhoneHistory(): Promise<string[]> {
  try {
    const cipher = readPref(PHONE_HISTORY_KEY)
    if (!cipher) return []
    const v = JSON.parse(await decryptStoredSecret(cipher)) as unknown
    return Array.isArray(v) ? mergePhoneHistory(v.filter((x): x is string => typeof x === 'string'), '') : []
  } catch { return [] }
}

export async function recordAutoclawPhoneHistory(phone: string): Promise<string[]> {
  const next = mergePhoneHistory(await listAutoclawPhoneHistory(), phone)
  try { writePref(PHONE_HISTORY_KEY, await encryptLocalSecret(JSON.stringify(next))) } catch { /* 存不下不拦登录 */ }
  return next
}

async function loadSecret(id: string): Promise<AutoclawSecret | null> {
  const entry = readFile().find(a => a.id === id)
  if (!entry) return null
  try {
    const v = JSON.parse(await decryptStoredSecret(entry.cipher)) as AutoclawSecret
    return v && v.accessToken ? v : null
  } catch { return null }
}

function patchMeta(id: string, patch: Partial<AutoclawAccountMeta>): void {
  const list = readFile()
  const e = list.find(a => a.id === id)
  if (!e) return
  Object.assign(e, patch)
  writeFile(list)
}

// ---------------- 签名与头 ----------------

export function autoclawSign(timestamp: string): string {
  return md5Hex(`${APP_ID}&${timestamp}&${APP_KEY}`)
}

function apiHeaders(secret: AutoclawSecret): Record<string, string> {
  const ts = String(Date.now())
  return {
    Authorization: `Bearer ${secret.accessToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'x-app-id': APP_ID,
    'x-timestamp': ts,
    'x-sign': autoclawSign(ts),
    'x-source-id': SOURCE_ID,
    'x-client-version': '2.1.1',
  }
}

function authHeaders(): Record<string, string> {
  const sec = String(Math.floor(Date.now() / 1000))
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'x-auth-appid': APP_ID,
    'x-auth-timestamp': sec,
    'x-auth-sign': autoclawSign(sec),
    'x-lang': 'zh-CN',
    'x-channel': 'official',
  }
}

export function jwtExpiryMs(token: string): number | undefined {
  try {
    const part = token.split('.')[1]
    if (!part) return undefined
    const payload = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: unknown }
    return typeof payload.exp === 'number' ? payload.exp * 1000 : undefined
  } catch { return undefined }
}

export function parseAutoclawPaste(input: string): { accessToken?: string; refreshToken?: string } {
  const text = input.trim()
  if (!text) return {}
  if (text.startsWith('{')) {
    try {
      const j = JSON.parse(text) as Record<string, unknown>
      const access = j.accessToken ?? j.access_token ?? j.token
      const refresh = j.refreshToken ?? j.refresh_token
      return {
        ...(typeof access === 'string' && access ? { accessToken: access.replace(/^Bearer\s+/i, '') } : {}),
        ...(typeof refresh === 'string' && refresh ? { refreshToken: refresh.replace(/^Bearer\s+/i, '') } : {}),
      }
    } catch { return {} }
  }
  let access: string | undefined
  let refresh: string | undefined
  for (const line of text.split('\n')) {
    const m = /^([A-Za-z_]+)\s*[:=]\s*(.+)$/.exec(line.trim())
    if (!m) continue
    const key = m[1].toLowerCase()
    const value = m[2].replace(/^Bearer\s+/i, '').trim()
    if (key === 'accesstoken' || key === 'access_token' || key === 'token') access = value
    if (key === 'refreshtoken' || key === 'refresh_token') refresh = value
  }
  if (access || refresh) return { accessToken: access, refreshToken: refresh }
  return { accessToken: text.replace(/^Bearer\s+/i, '') }
}

// ---------------- 登录 ----------------

export async function autoclawSendCode(phone: string): Promise<void> {
  const trimmed = phone.trim()
  if (!/^1[3-9]\d{9}$/.test(trimmed)) throw new Error('手机号格式不正确')
  const res = await httpCall('POST', `${siteOf('cn').apiBase}/userapi/v1/agent-send-code`, authHeaders(),
    JSON.stringify({ phone: trimmed, source_id: SOURCE_ID, device_id: deviceId() }))
  const json = parseJson(res.text)
  const code = Number(json?.code ?? 0)
  if (res.status !== 200 || (code !== 0 && code !== 200)) {
    throw new Error(`验证码发送失败（HTTP ${res.status}）：${String(json?.msg ?? res.text.slice(0, 200))}`)
  }
}

export async function autoclawLoginWithCode(phone: string, code: string): Promise<{ meta: AutoclawAccountMeta; updated: boolean }> {
  const trimmedPhone = phone.trim()
  const trimmedCode = code.trim()
  if (!/^1[3-9]\d{9}$/.test(trimmedPhone)) throw new Error('手机号格式不正确')
  if (!/^\d+$/.test(trimmedCode)) throw new Error('验证码必须是纯数字')
  const res = await httpCall('POST', `${siteOf('cn').apiBase}/userapi/v1/agent-login`, authHeaders(),
    JSON.stringify({ phone: trimmedPhone, code: Number(trimmedCode), source_id: SOURCE_ID, device_id: deviceId() }))
  const json = parseJson(res.text)
  const data = (json?.data ?? {}) as Record<string, unknown>
  const access = typeof data.access_token === 'string' ? data.access_token.replace(/^Bearer\s+/i, '') : ''
  if (!access) throw new Error(`登录失败（HTTP ${res.status}）：${String(json?.msg ?? res.text.slice(0, 200))}`)
  const declared = typeof data.expires_at === 'number' ? data.expires_at
    : typeof data.expires_in === 'number' ? Math.floor(Date.now() / 1000) + data.expires_in : undefined
  const secret: AutoclawSecret = {
    site: 'cn',
    accessToken: access,
    refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token.replace(/^Bearer\s+/i, '') : undefined,
    nickname: typeof data.user_name === 'string' && data.user_name ? data.user_name
      : typeof data.user_phone === 'string' ? data.user_phone : trimmedPhone,
    phone: trimmedPhone,
    expiresAt: declared !== undefined ? (declared < 1e10 ? declared * 1000 : declared) : jwtExpiryMs(access),
    lastRefreshAt: Date.now(),
  }
  const saved = await upsertAutoclawAccount(secret)
  await recordAutoclawPhoneHistory(trimmedPhone)
  try { await refreshAutoclawWallet(saved.meta.id) } catch { /* 已标注 */ }
  return saved
}

export async function autoclawAddByPaste(site: 'cn' | 'intl', paste: string): Promise<{ meta: AutoclawAccountMeta; updated: boolean }> {
  const parsed = parseAutoclawPaste(paste)
  if (!parsed.accessToken) throw new Error('没认出 access token，请粘贴 token 或含 accessToken/refreshToken 的 JSON')
  const secret: AutoclawSecret = {
    site, accessToken: parsed.accessToken, refreshToken: parsed.refreshToken,
    expiresAt: jwtExpiryMs(parsed.accessToken),
    lastRefreshAt: Date.now(),
  }
  const saved = await upsertAutoclawAccount(secret)
  // 粘贴凭据先验钱包，验不过删掉不留假账号
  try {
    await refreshAutoclawWallet(saved.meta.id)
  } catch (e) {
    if (!saved.updated) removeAutoclawAccount(saved.meta.id)
    throw new Error(`凭据验证失败，未保存：${e instanceof Error ? e.message : String(e)}`)
  }
  return saved
}

// ---------------- 续期 / 钱包 ----------------

const refreshInflight = new Map<string, Promise<AutoclawSecret>>()
function refreshSecret(id: string, secret: AutoclawSecret): Promise<AutoclawSecret> {
  const pending = refreshInflight.get(id)
  if (pending) return pending
  const run = doRefreshSecret(id, secret).finally(() => { refreshInflight.delete(id) })
  refreshInflight.set(id, run)
  return run
}

/** 到期前多久开始续期（674 照 Marvis 口径，5 分钟余量太薄） */
export const AUTOCLAW_REFRESH_MARGIN_MS = 30 * 60 * 1000
/** 保活周期：App 运行期间每个账号至少这么久续期一次，refresh token 不等 access 过期才用 */
export const AUTOCLAW_KEEPALIVE_MS = 90 * 60 * 1000

/**
 * 解析续期响应（674 纯函数可测）：蛇形/驼峰、data/data.data/顶层、expires_in
 * 字符串秒数与 expires_at 绝对时间都认；HTTP 200 但业务码非 0/200 是失败不是成功。
 * 此前只认 data.access_token：形状一变就把已轮换的 refresh token 当失败再撞
 * 第二端点，下一轮旧 refresh 已作废，三账号一起误报登录过期。
 */
export function parseAutoclawRefresh(
  json: Record<string, unknown> | null,
  secret: AutoclawSecret,
  now = Date.now(),
): { ok: boolean; code: number; next?: AutoclawSecret } {
  const code = Number(json?.code ?? json?.ret ?? 0)
  if (!json || (code !== 0 && code !== 200)) return { ok: false, code }
  const layers = [json.data, (json.data as Record<string, unknown> | undefined)?.data, json]
    .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object')
  const pick = (...keys: string[]): string => {
    for (const layer of layers) for (const k of keys) {
      const v = layer[k]
      if (typeof v === 'string' && v) return v.replace(/^Bearer\s+/i, '')
    }
    return ''
  }
  const access = pick('access_token', 'accessToken', 'token')
  if (!access) return { ok: false, code }
  const refresh = pick('refresh_token', 'refreshToken') || secret.refreshToken
  let expiresAt: number | undefined
  for (const layer of layers) {
    const expIn = Number(layer.expires_in ?? layer.expiresIn ?? 0)
    const expAt = Number(layer.expires_at ?? layer.expiresAt ?? layer.access_token_expire_time ?? 0)
    if (expIn > 0) { expiresAt = now + expIn * 1000; break }
    if (expAt > 1e12) { expiresAt = expAt; break }
    if (expAt > 1e9) { expiresAt = expAt * 1000; break }
  }
  return {
    ok: true, code,
    next: { ...secret, accessToken: access, refreshToken: refresh, expiresAt: expiresAt ?? jwtExpiryMs(access), lastRefreshAt: now },
  }
}

async function doRefreshSecret(id: string, passed: AutoclawSecret): Promise<AutoclawSecret> {
  // 674 照 Marvis 665/671：以存储里最新一份为准，调用方手里的可能是保活/同步
  // 刚轮换前的旧 refresh token，拿旧的去续必被拒并误标失效；终态时回读复核，
  // token 已被别人换新就用新 token 重试，两次都终态才标 needsRelogin。
  let secret = (await loadSecret(id)) ?? passed
  const tried = new Set<string>()
  for (;;) {
    if (!secret.refreshToken) {
      patchMeta(id, { needsRelogin: true, lastError: '凭据已过期且无 refresh token，请重新登录' })
      throw new Error('AutoClaw 凭据已过期，请重新登录')
    }
    tried.add(secret.refreshToken)
    let lastError = ''
    let terminal = true
    for (const path of ['/userapi/v1/refresh', '/agent-refresh']) {
      let res: { status: number; text: string }
      try {
        res = await httpCall('POST', `${siteOf(secret.site).apiBase}${path}`, authHeaders(),
          JSON.stringify({ refresh_token: secret.refreshToken, source_id: SOURCE_ID, device_id: deviceId() }))
      } catch (e) {
        // 网络瞬时失败不判需重登，换端点/下轮保活再试
        terminal = false
        lastError = e instanceof Error ? e.message : String(e)
        continue
      }
      const json = parseJson(res.text)
      const parsed = parseAutoclawRefresh(json, secret)
      if (parsed.next) {
        // 续期期间用户刚重新登录：旧会话续出的 token 不能覆盖新登录（671 同口径）
        const latest = await loadSecret(id)
        if (latest && (latest.refreshToken !== secret.refreshToken || latest.accessToken !== secret.accessToken)
          && (latest.lastRefreshAt ?? 0) > (secret.lastRefreshAt ?? 0)) {
          patchMeta(id, { needsRelogin: false, lastError: undefined, walletError: undefined })
          return latest
        }
        await upsertAutoclawAccount(parsed.next, id)
        return parsed.next
      }
      lastError = `HTTP ${res.status}：${String(json?.msg ?? json?.message ?? res.text.slice(0, 160))}`
      // 网络/5xx/业务码异常是暂时失败，不判需重登；只有鉴权类拒绝才终态
      if (![400, 401, 403].includes(res.status)) terminal = false
    }
    if (terminal) {
      const latest = await loadSecret(id)
      if (latest?.refreshToken && (!tried.has(latest.refreshToken) || latest.accessToken !== secret.accessToken)) {
        secret = latest
        continue
      }
      patchMeta(id, { needsRelogin: true, lastError: `续期失败，请重新登录（${lastError}）` })
      throw new Error(`AutoClaw 续期失败，请重新登录（${lastError}）`)
    }
    throw new Error(`AutoClaw 续期暂时失败，稍后重试（${lastError}）`)
  }
}

async function ensureFresh(id: string): Promise<AutoclawSecret> {
  const secret = await loadSecret(id)
  if (!secret) throw new Error('AutoClaw 凭据读不出，请重新登录')
  if (secret.expiresAt && secret.expiresAt - Date.now() < AUTOCLAW_REFRESH_MARGIN_MS) return refreshSecret(id, secret)
  return secret
}

/** 保活是否到期：快过期、或距上次续期超过保活周期（旧账号无记录视为到期，先续一次验活） */
export function autoclawKeepaliveDue(secret: AutoclawSecret, now = Date.now(), jitterMs = 0): boolean {
  if (!secret.refreshToken) return false
  if (secret.expiresAt && secret.expiresAt - now < AUTOCLAW_REFRESH_MARGIN_MS) return true
  if (!secret.lastRefreshAt) return true
  return now - secret.lastRefreshAt + jitterMs >= AUTOCLAW_KEEPALIVE_MS
}

/** 跨端错峰：同一账号在不同设备保活时点错开，避免两端同分钟轮换 refresh token 互相作废 */
export function autoclawKeepaliveJitterMs(id: string, device: string): number {
  let h = 0
  const seed = `${device}:${id}`
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0
  return (h % 20) * 60 * 1000
}

let autoclawKeepaliveRunning = false
/** 已对哪一版凭据做过失效标记复核（id -> 版本指纹），同版只复核一次防风控 */
const autoclawReloginRechecked = new Map<string, string>()
/**
 * 保活一轮（674，App 运行期间每分钟调用，照 Marvis 665）：此前 AutoClaw 没有
 * 保活，闲置到 access/refresh 一起过期才发现，三账号经常一起误报登录过期。
 * 到期账号逐个续期串行；已标需重登的用钱包实测复核一次自愈（误标可恢复，
 * 真失效保持标记），同版凭据只复核一次。
 */
export async function autoclawKeepaliveTick(now = Date.now()): Promise<number> {
  if (autoclawKeepaliveRunning) return 0
  autoclawKeepaliveRunning = true
  let renewed = 0
  try {
    for (const meta of listAutoclawAccounts()) {
      const secret = await loadSecret(meta.id)
      if (!secret) continue
      if (meta.needsRelogin) {
        const version = `${secret.lastRefreshAt ?? 0}:${secret.expiresAt ?? 0}:${secret.accessToken.slice(-8)}`
        if (autoclawReloginRechecked.get(meta.id) !== version) {
          autoclawReloginRechecked.set(meta.id, version)
          try { await refreshAutoclawWallet(meta.id); renewed++ } catch { /* 标记保持 */ }
        }
        continue
      }
      // 678：鉴权拒绝冷却到期自动复核（此前冷却 30 分钟到期没人再验，
      // 保活又要等 90 分钟周期，三账号一直挂冷却状态）。钱包实测会先
      // 续期再查，通了清冷却与错误，仍拒绝则重新进冷却。
      if (meta.cooldownUntil && meta.cooldownUntil <= now) {
        try { await refreshAutoclawWallet(meta.id); renewed++ } catch { /* 已重新标注冷却/失效 */ }
        continue
      }
      if (!autoclawKeepaliveDue(secret, now, autoclawKeepaliveJitterMs(meta.id, deviceId()))) continue
      try { await refreshSecret(meta.id, secret); renewed++ } catch { /* 已按终态/非终态分别标注 */ }
    }
  } finally { autoclawKeepaliveRunning = false }
  return renewed
}

export function parseAutoclawWallet(body: Record<string, unknown> | null, now = Date.now()): AutoclawWallet | null {
  if (!body) return null
  const data = body.data
  const rows = Array.isArray(data) ? data
    : Array.isArray((data as Record<string, unknown> | undefined)?.wallets) ? (data as Record<string, unknown>).wallets as unknown[]
    : null
  if (!rows) return null
  const buckets: AutoclawWallet['buckets'] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const r = row as Record<string, unknown>
    const type = String(r.walletType ?? r.type ?? 'other')
    const balance = Number(r.balance ?? r.amount ?? 0)
    if (!Number.isFinite(balance)) continue
    buckets.push({ type, label: WALLET_LABELS[type] ?? type, balance })
  }
  return { buckets, total: buckets.reduce((a, b) => a + b.balance, 0), fetchedAt: now }
}

export async function refreshAutoclawWallet(id: string): Promise<AutoclawWallet> {
  try {
    let secret = await ensureFresh(id)
    const fetchWallet = async (sec: AutoclawSecret) => {
      const ts = String(Date.now())
      const headers = {
        Authorization: `Bearer ${sec.accessToken}`,
        Accept: 'application/json',
        'x-app-id': APP_ID, 'x-timestamp': ts, 'x-sign': autoclawSign(ts), 'x-source-id': SOURCE_ID,
      }
      return httpCall('GET', `${siteOf(sec.site).apiBase}/agent-assetmgr/api/v2/wallets?biz_app_id=${SOURCE_ID}`, headers, undefined, { directFallback: true })
    }
    let res = await fetchWallet(secret)
    // 401 先自动续期重试一次（651），续不上才判需重登
    if (res.status === 401 && secret.refreshToken) {
      secret = await refreshSecret(id, secret)
      res = await fetchWallet(secret)
      // 678：刚续出的 token 上游可能还没生效（传播延迟），三账号一起
      // 鉴权拒绝冷却多半是这个。隔 1.5 秒再验一次，还 401 才进冷却。
      if (res.status === 401) {
        await new Promise(r => setTimeout(r, 1500))
        res = await fetchWallet(secret)
      }
    }
    const wallet = parseAutoclawWallet(parseJson(res.text))
    if (!wallet) {
      // 674：续期已成功仍 401 多半风控/上游抖动，冷却自动重试，不误标需重登；
      // 只有续期终态失败才标 needsRelogin（doRefreshSecret 内，照 Marvis 口径）
      if (res.status === 401) patchMeta(id, { cooldownUntil: Date.now() + 30 * 60 * 1000, lastError: '上游鉴权拒绝，已冷却 30 分钟后自动重试' })
      throw new Error(`钱包查询失败（HTTP ${res.status}）：${res.text.slice(0, 200)}`)
    }
    patchMeta(id, { wallet, walletError: undefined, lastError: undefined, needsRelogin: false, cooldownUntil: undefined })
    return wallet
  } catch (e) {
    patchMeta(id, { walletError: e instanceof Error ? e.message : String(e) })
    throw e
  }
}

export async function refreshAllAutoclawWallets(): Promise<void> {
  for (const a of listAutoclawAccounts()) {
    try { await refreshAutoclawWallet(a.id) } catch { /* 已标注 */ }
  }
}

/** 解析 autoclaw-model-config 响应（data[] / data.models[]，routeModelId 为准） */
export function parseAutoclawCatalog(body: Record<string, unknown> | null): { id: string; name: string; free: boolean }[] {
  const data = body?.data
  const rows = Array.isArray(data) ? data
    : Array.isArray((data as { models?: unknown } | undefined)?.models) ? (data as { models: unknown[] }).models : []
  const out: { id: string; name: string; free: boolean }[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const r = row as Record<string, unknown>
    const id = String(r.routeModelId ?? r.id ?? r.model ?? '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    const name = String(r.name ?? r.displayName ?? id)
    out.push({ id, name: name || id, free: r.free === true })
  }
  return out
}

/**
 * 拉最新模型清单（654，接口据 xdpool 克隆 autoclawCatalog）：
 * GET {site}/autoclaw-proxy/proxy/autoclaw-model-config，签名头同聊天。
 * 免费 flash 不在远端目录里，写死清单补缺；拉不到抛错由目录层回落。
 */
export async function fetchAutoclawCatalogModels(): Promise<{ id: string; name: string; free: boolean }[]> {
  const accounts = listAutoclawAccounts().filter(a => !a.needsRelogin)
  if (!accounts.length) throw new Error('AutoClaw 账号池是空的')
  let lastError = ''
  for (const meta of accounts) {
    try {
      let secret = await ensureFresh(meta.id)
      const url = `${siteOf(secret.site).apiBase}/autoclaw-proxy/proxy/autoclaw-model-config`
      let res = await httpCall('GET', url, apiHeaders(secret), undefined, { directFallback: true })
      if (res.status === 401 && secret.refreshToken) {
        secret = await refreshSecret(meta.id, secret)
        res = await httpCall('GET', url, apiHeaders(secret), undefined, { directFallback: true })
      }
      if (res.status !== 200) { lastError = `HTTP ${res.status}`; continue }
      const remote = parseAutoclawCatalog(parseJson(res.text))
      if (!remote.length) { lastError = '目录为空'; continue }
      const seen = new Set(remote.map(m => m.id))
      return [...remote, ...AUTOCLAW_MODELS.filter(m => !seen.has(m.id))]
    } catch (e) { lastError = e instanceof Error ? e.message : String(e) }
  }
  throw new Error(`AutoClaw 模型目录没拉到（${lastError || '无可用账号'}）`)
}

// ---------------- 聊天 ----------------

export function buildAutoclawMessages(messages: { role: string; content: string }[]): { role: string; content: string }[] {
  const system = messages.find(m => m.role === 'system')?.content ?? ''
  const rest = messages.filter(m => m.role !== 'system')
  return [{ role: 'system', content: system ? `${SYSTEM_PREFIX}\n\n${system}` : SYSTEM_PREFIX }, ...rest]
}

/**
 * 解析聊天响应（668）：SSE delta 的 content 与 reasoning_content/reasoning 都认，
 * 非流式 JSON 的 message.content 也认，SSE/JSON 里的 error 原文透出。
 * 此前只认 delta.content：思考模型只吐推理、或上游回非流式 JSON 时，
 * 明明调用成功却被判「调用失败」进暂时不可用。
 */
export function parseAutoclawChatResponse(text: string): { content: string; reasoning: string; errorMessage?: string } {
  let content = ''
  let reasoning = ''
  let errorMessage: string | undefined
  const eat = (j: Record<string, unknown>) => {
    const err = j.error
    if (err && typeof err === 'object') {
      const m = (err as Record<string, unknown>).message
      if (typeof m === 'string' && m) errorMessage = m
    } else if (typeof err === 'string' && err) errorMessage = err
    const choices = j.choices
    if (!Array.isArray(choices)) return
    for (const choice of choices) {
      if (!choice || typeof choice !== 'object') continue
      const c = choice as Record<string, unknown>
      for (const part of [c.delta, c.message]) {
        if (!part || typeof part !== 'object') continue
        const d = part as Record<string, unknown>
        if (typeof d.content === 'string') content += d.content
        if (typeof d.reasoning_content === 'string') reasoning += d.reasoning_content
        else if (typeof d.reasoning === 'string') reasoning += d.reasoning
      }
    }
  }
  let sawSse = false
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t.startsWith('data:')) continue
    sawSse = true
    const payload = t.slice(5).trim()
    if (!payload || payload === '[DONE]') continue
    try { eat(JSON.parse(payload) as Record<string, unknown>) } catch { /* 跳过坏帧 */ }
  }
  if (!sawSse) {
    const j = parseJson(text)
    if (j) eat(j)
  }
  return { content, reasoning, ...(errorMessage ? { errorMessage } : {}) }
}

export type AutoclawFailKind = 'auth' | 'quota' | 'rate' | 'server' | 'network' | 'other'
export interface AutoclawFailure { label: string; status?: number; kind: AutoclawFailKind; message: string }

/** 单账号失败分类（668）：只有 401 才是登录态失效；403 在本池是额度/权限
 *  （聊天侧一直按冷却处理），此前错误文案带 HTTP 403 被通用分类判成
 *  「密钥失效」挂 24 小时，钱包同 token 明明正常。 */
export function classifyAutoclawFailure(status: number | undefined, message: string): AutoclawFailKind {
  const low = message.toLowerCase()
  if (status === 401) return 'auth'
  if (status === 429 || /rate[_\s]?limit|限流|too many requests/.test(low)) return 'rate'
  if (status === 403 || /insufficient|quota|余额不足|额度不足|积分不足|欠费|out of credits?/.test(low)) return 'quota'
  if (status !== undefined && status >= 500) return 'server'
  if (/failed to fetch|network|load failed|网络|econn|enotfound|dns|cors|connect/.test(low)) return 'network'
  if (/登录态过期|凭据已过期|续期失败|请重新登录/.test(message)) return 'auth'
  return 'other'
}

/** 全部账号失败时挑代表错误（668）：此前只报最后一个账号的错误，
 *  末位账号登录态过期就把整个模型标「密钥失效」，哪怕其他账号是额度问题。
 *  优先级 quota/rate/server/network/other 在前，auth 垫底——只有全部账号
 *  都是登录态失效才报 auth。 */
export function pickAutoclawFailure(failures: readonly AutoclawFailure[]): AutoclawFailure | undefined {
  const order: AutoclawFailKind[] = ['quota', 'rate', 'server', 'network', 'other', 'auth']
  for (const kind of order) {
    const hit = failures.find(f => f.kind === kind)
    if (hit) return hit
  }
  return failures[0]
}

export async function autoclawChat(
  messages: { role: string; content: string }[],
  opts: { model?: string; onDelta?: (d: string) => void },
): Promise<{ text: string; accountLabel: string }> {
  const accounts = listAutoclawAccounts().filter(a => !a.needsRelogin)
  if (!accounts.length) throw new Error('AutoClaw 账号池是空的，先到 账号/签到添加 AutoClaw 账号')
  const now = Date.now()
  const ordered = orderAccountsByStrategy(accounts, 'autoclaw', a => ({ avail: a.wallet?.total }))
  const failures: AutoclawFailure[] = []
  for (const meta of ordered) {
    if (meta.id !== loadPinnedCurrent('autoclaw') && (meta.cooldownUntil ?? 0) > now && ordered.some(a => (a.cooldownUntil ?? 0) <= now)) continue
    const model = opts.model || loadPoolDefaultModel('autoclaw', meta.id) || AUTOCLAW_MODELS[0].id
    try {
      let secret = await ensureFresh(meta.id)
      const body = JSON.stringify({ model: model, messages: buildAutoclawMessages(messages), stream: true })
      let res = await httpCall('POST', `${siteOf(secret.site).apiBase}/autoclaw-proxy/proxy/autoclaw/chat/completions`,
        { ...apiHeaders(secret), Accept: 'text/event-stream' }, body)
      // 401 先自动续期重试一次（651）
      if (res.status === 401 && secret.refreshToken) {
        secret = await refreshSecret(meta.id, secret)
        res = await httpCall('POST', `${siteOf(secret.site).apiBase}/autoclaw-proxy/proxy/autoclaw/chat/completions`,
          { ...apiHeaders(secret), Accept: 'text/event-stream' }, body)
        // 678：新 token 传播延迟隔 1.5 秒再验一次（401 未产生生成，安全）
        if (res.status === 401) {
          await new Promise(r => setTimeout(r, 1500))
          res = await httpCall('POST', `${siteOf(secret.site).apiBase}/autoclaw-proxy/proxy/autoclaw/chat/completions`,
            { ...apiHeaders(secret), Accept: 'text/event-stream' }, body)
        }
      }
      const parsed = parseAutoclawChatResponse(res.text)
      // 668：只有推理没有正文也算调用成功（思考模型截断/只吐推理），
      // 不再误判调用失败；正文优先，推理兜底展示
      const content = parsed.content || parsed.reasoning
      if (res.status === 200 && content && !parsed.errorMessage) {
        if (opts.onDelta) opts.onDelta(content)
        patchMeta(meta.id, { lastError: undefined, walletError: undefined, needsRelogin: false, cooldownUntil: undefined })
        recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: `AutoClaw·${maskPhoneLabel(meta.label)}`, model: model, ok: true, attempt: 1, chars: content.length })
        return { text: content, accountLabel: maskPhoneLabel(meta.label) }
      }
      // 674：续期后仍 401 不误标需重登（照 Marvis），冷却后保活/下次调用再验
      if (res.status === 401) patchMeta(meta.id, { cooldownUntil: Date.now() + 30 * 60 * 1000, lastError: '上游鉴权拒绝，已冷却 30 分钟后自动重试' })
      else if (res.status === 403 || res.status === 429) patchMeta(meta.id, { cooldownUntil: Date.now() + 30 * 60 * 1000, lastError: '额度不足或限流，冷却 30 分钟' })
      const detail = parsed.errorMessage ?? res.text.slice(0, 200)
      const message = `AutoClaw ${maskPhoneLabel(meta.label)} 失败（HTTP ${res.status}）：${detail}`
      failures.push({ label: maskPhoneLabel(meta.label), status: res.status, kind: classifyAutoclawFailure(res.status, detail), message })
      recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: `AutoClaw·${maskPhoneLabel(meta.label)}`, model: model, ok: false, attempt: 1, chars: 0 })
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      failures.push({ label: maskPhoneLabel(meta.label), kind: classifyAutoclawFailure(undefined, message), message })
      recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: `AutoClaw·${maskPhoneLabel(meta.label)}`, model: model, ok: false, attempt: 1, chars: 0 })
    }
  }
  const picked = pickAutoclawFailure(failures)
  if (!picked) throw new Error('AutoClaw 全部账号不可用')
  const brief = failures.map(f => `${f.label}：${f.message}`).join('；').slice(0, 400)
  // probeKind 结构化分类给探测中心：403=quota 不许再被通用规则判密钥失效
  throw Object.assign(new Error(failures.length > 1 ? `${picked.message}（全部账号失败：${brief}）` : picked.message), { probeKind: picked.kind })
}
