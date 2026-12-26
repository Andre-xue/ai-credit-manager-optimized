import { httpCall, parseJson } from './checkin'

/**
 * Qoder 便捷登录（v0.1.679）：官方客户端同款 PKCE 设备授权，替代手动生成
 * PAT 再粘贴。点「登录获取」打开官方账号页（国内 qoder.cn / 国际 qoder.com
 * 的 /device/selectAccounts），用户登录授权后轮询 openapi 拿 device token，
 * 自动入池；device token 本身就是活动/签到接口的 Bearer（与 PAT 换 job
 * token 同一接口），过期用 refresh token 续期并回写（轮换单次使用）。
 * 协议形状研读自公开实现（pi-provider-qoder MIT / magpie qoder 插件，
 * 均为官方 CLI 行为的记录），独立实现。PAT 粘贴保留为兜底。
 */

export type QoderPlatformId = 'qoder-cn' | 'qoder-intl'

export function isQoderPlatform(id: string): id is QoderPlatformId {
  return id === 'qoder-cn' || id === 'qoder-intl'
}

interface QoderSite { openapi: string; deviceLoginUrl: string; clientId: string }

const SITES: Record<QoderPlatformId, QoderSite> = {
  // client_id 为官方 CLI 在设备授权里发送的生产值（国内/国际同值）
  'qoder-cn': {
    openapi: 'https://openapi.qoder.com.cn',
    deviceLoginUrl: 'https://qoder.cn/device/selectAccounts',
    clientId: 'e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb',
  },
  'qoder-intl': {
    openapi: 'https://openapi.qoder.sh',
    deviceLoginUrl: 'https://qoder.com/device/selectAccounts',
    clientId: 'e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb',
  },
}

export function qoderOpenapiBase(id: QoderPlatformId): string {
  return SITES[id].openapi
}

export function qoderClientId(id: QoderPlatformId): string {
  return SITES[id].clientId
}

// ---------------- 凭据包（存进 tokenPool 的 secret 字符串） ----------------

const BUNDLE_PREFIX = 'qoder-device:'

export interface QoderDeviceCred {
  token: string
  refresh: string
  /** device token 过期时刻（ms epoch），0 = 未知 */
  expiresAt: number
  userId: string
  machineId: string
}

export function serializeQoderDeviceCred(cred: QoderDeviceCred): string {
  return BUNDLE_PREFIX + JSON.stringify({ v: 1, ...cred })
}

/** 解析设备登录凭据包；PAT 等其它形态返回 null */
export function parseQoderDeviceCred(secret: string): QoderDeviceCred | null {
  const s = secret.trim()
  if (!s.startsWith(BUNDLE_PREFIX)) return null
  try {
    const j = JSON.parse(s.slice(BUNDLE_PREFIX.length)) as Partial<QoderDeviceCred>
    if (!j || typeof j.token !== 'string' || !j.token) return null
    return {
      token: j.token,
      refresh: typeof j.refresh === 'string' ? j.refresh : '',
      expiresAt: typeof j.expiresAt === 'number' && Number.isFinite(j.expiresAt) ? j.expiresAt : 0,
      userId: typeof j.userId === 'string' ? j.userId : '',
      machineId: typeof j.machineId === 'string' ? j.machineId : '',
    }
  } catch { return null }
}

// ---------------- 设备授权 ----------------

function b64url(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function randomUuid(): string {
  const c = globalThis.crypto
  if (typeof c?.randomUUID === 'function') return c.randomUUID()
  const b = new Uint8Array(16)
  c.getRandomValues(b)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** 官方 CLI 设备授权页 URL（参数集与顺序照 CLI 形状） */
export function buildQoderDeviceLoginUrl(id: QoderPlatformId, challenge: string, nonce: string, machineId: string): string {
  const site = SITES[id]
  const params = new URLSearchParams({
    sourceType: 'CLI',
    challenge,
    challenge_method: 'S256',
    nonce,
    machine_id: machineId,
    client_id: site.clientId,
  })
  return `${site.deviceLoginUrl}?${params.toString()}`
}

export interface QoderDeviceFlow { authUrl: string; nonce: string; verifier: string; machineId: string }

export async function beginQoderDeviceLogin(id: QoderPlatformId): Promise<QoderDeviceFlow> {
  const rand = new Uint8Array(32)
  crypto.getRandomValues(rand)
  const verifier = b64url(rand)
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const challenge = b64url(new Uint8Array(digest))
  const nonce = randomUuid()
  const machineId = randomUuid()
  return { authUrl: buildQoderDeviceLoginUrl(id, challenge, nonce, machineId), nonce, verifier, machineId }
}

/** device token 过期时刻：expires_at 日期/epoch 优先，其次 expires_in（秒），都没有按 1 天 */
export function parseQoderDeviceExpiry(json: Record<string, unknown>, now = Date.now()): number {
  const raw = json.expires_at ?? json.expire_time
  if (typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw.trim()))) {
    const n = Number(raw)
    if (n > 0) {
      const at = n < 1e12 ? n * 1000 : n
      if (at > now) return at
    }
  } else if (typeof raw === 'string' && raw.trim()) {
    const at = Date.parse(raw.trim())
    if (!Number.isNaN(at) && at > now) return at
  }
  const secs = Number(json.expires_in)
  if (Number.isFinite(secs) && secs > 0) return now + secs * 1000
  return now + 24 * 3600_000
}

export interface QoderDeviceLoginResult { secret: string; label: string }

/** 轮询一次设备授权；null = 用户还没在官方页确认 */
export async function pollQoderDeviceLogin(id: QoderPlatformId, flow: QoderDeviceFlow): Promise<QoderDeviceLoginResult | null> {
  const site = SITES[id]
  const url = `${site.openapi}/api/v1/deviceToken/poll?nonce=${encodeURIComponent(flow.nonce)}&verifier=${encodeURIComponent(flow.verifier)}&challenge_method=S256`
  const res = await httpCall('GET', url, { accept: 'application/json', 'user-agent': 'Qoder' })
  const json = parseJson(res.text)
  const token = typeof json?.token === 'string' ? json.token.trim() : ''
  if (!token) return null // 待确认（202/404）或瞬时失败，继续轮询到超时
  const cred: QoderDeviceCred = {
    token,
    refresh: typeof json?.refresh_token === 'string' ? json.refresh_token : '',
    expiresAt: parseQoderDeviceExpiry(json ?? {}),
    userId: typeof json?.user_id === 'string' ? json.user_id : '',
    machineId: flow.machineId,
  }
  // 尽力拿账号名做备注，失败不阻塞登录
  let label = ''
  try {
    const info = await qoderUserInfo(id, token)
    if (info.userId && !cred.userId) cred.userId = info.userId
    label = info.name || info.email
  } catch { /* 忽略 */ }
  return { secret: serializeQoderDeviceCred(cred), label }
}

async function qoderUserInfo(id: QoderPlatformId, token: string): Promise<{ userId: string; name: string; email: string }> {
  const res = await httpCall('GET', `${SITES[id].openapi}/api/v1/userinfo`, {
    accept: 'application/json', authorization: `Bearer ${token}`,
    'cosy-clienttype': '10', 'user-agent': 'Qoder',
  }, undefined, { directFallback: true })
  const json = parseJson(res.text) ?? {}
  const s = (v: unknown) => (typeof v === 'string' ? v : '')
  return { userId: s(json.id), name: s(json.name) || s(json.username), email: s(json.email) }
}

/** 用 refresh token 换新 device token 对（轮换：旧 refresh 只能用一次，调用方必须回写新包） */
export async function refreshQoderDeviceCred(id: QoderPlatformId, cred: QoderDeviceCred): Promise<QoderDeviceCred> {
  if (!cred.refresh) throw new Error('Qoder 登录已失效，请重新登录')
  const res = await httpCall('POST', `${SITES[id].openapi}/api/v1/deviceToken/refresh`, {
    accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'Qoder',
  }, JSON.stringify({ refresh_token: cred.refresh }))
  const json = parseJson(res.text)
  const token = typeof json?.token === 'string' ? json.token.trim()
    : typeof json?.device_token === 'string' ? json.device_token.trim() : ''
  if (res.status === 401 || res.status === 403) throw new Error('Qoder 登录已失效，请重新登录')
  if (res.status >= 400 || !token) throw new Error(`Qoder 登录续期失败（HTTP ${res.status}），请重新登录`)
  return {
    ...cred,
    token,
    refresh: typeof json?.refresh_token === 'string' && json.refresh_token ? json.refresh_token : cred.refresh,
    expiresAt: parseQoderDeviceExpiry(json ?? {}),
  }
}
