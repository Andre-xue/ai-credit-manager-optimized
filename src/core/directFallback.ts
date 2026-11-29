// 自建服务通道 · IP 直连兜底（v0.1.561）：账号（accountServer）、同步 WebDAV
// （altSync）、远程中转（remoteClient）三条通道共用同一套兜底编排。
//
// 背景：自建服务在 cube.xandr.asia（腾讯云国内 IP），规则型代理软件
// （Clash/FlClash 等）按域名匹配规则，会把该域名甩去国外节点，节点连不回
// 国内服务器 → 域名路径网络失败（真机多次实证）。兜底口径：
// - 只有「网络类失败」（没拿到任何 HTTP 响应：超时/连接被断/拒连/DNS/TLS）
//   才兜底；服务器给了任何响应（哪怕 401/500）说明路径是通的，绝不兜底。
// - 兜底先用 DoH（阿里 223.5.5.5 / 腾讯 doh.pub，先到先用）解析真实 A 记录
//   ——DoH 走 https 且端点是 IP/大厂域名，不受本地 fake-ip 与代理域名规则
//   污染；拿到 IP 后连接换 IP、SNI/证书校验/Host 仍用原域名（桌面走
//   plugin_http 的 resolve 钉址、安卓走 AcmDirectHttp 原生插件的 OkHttp
//   自定义 Dns、URL 保持域名使 TLS 校验天然按域名）。
// - 某主机直连成功后本会话内先直连（模式缓存 10 分钟），过期回探域名路径。
// - DoH 全失败时最后一招：仅 cube.xandr.asia 用内置 IP（见 PINNED_DIRECT_IPS）。
// - 网页端不做：部署后同源、浏览器管不了 DNS/SNI 这层，eligible 恒 false。
import { isDesktopApp, isNativeApp } from './openExternal'

/** 兜底场景下主路径的失败判定上限：域名路径 6 秒没通就切直连，不让用户叠满 15+15 */
export const DIRECT_PRIMARY_CAP_MS = 6000
/** 单家 DoH 查询超时（两家并发竞速，先到先用） */
export const DOH_TIMEOUT_MS = 3000
/** 直连模式缓存：直连成功后 10 分钟内该主机先直连，过期回探域名路径 */
export const DIRECT_MODE_TTL_MS = 10 * 60 * 1000

/**
 * 最后一招的内置 IP：仅 cube.xandr.asia 专用——这是 Ethan 服务器（腾讯云
 * 轻量）当前 IP（2026-11-29 经主会话 curl --resolve 实测可用）。DoH 两家都
 * 失败时才用；其它主机绝不套用（IP 写死只对这一台服务器成立）。
 */
export const PINNED_DIRECT_IPS: Readonly<Record<string, string>> = {
  'cube.xandr.asia': '62.234.126.236',
}

// ---------------- 纯判定（单测覆盖） ----------------

export function isIpLiteral(host: string): boolean {
  const h = (host ?? '').trim().toLowerCase()
  if (!h) return false
  if (h.includes(':')) return true // IPv6（含 [::1] 去括号后）
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(h)
}

/**
 * DoH 答案的严格公网过滤：直连目标只能是真公网 IPv4。内网/回环/链路本地/
 * CGNAT/保留/文档示例/基准测试（198.18/15 fake-ip 段）一律剔除——防 DoH
 * 被污染后把流量钉到局域网目标（SSRF 面），也防 fake-ip 答案冒充真 IP。
 */
export function isPublicIpv4(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec((ip ?? '').trim())
  if (!m) return false
  const o = m.slice(1).map(Number)
  if (o.some(n => n > 255)) return false
  const [a, b] = o
  if (a === 0 || a === 10 || a === 127) return false
  if (a === 169 && b === 254) return false
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && b === 168) return false
  if (a === 100 && b >= 64 && b <= 127) return false
  if (a === 192 && b === 0 && (o[2] === 0 || o[2] === 2)) return false
  if (a === 198 && (b === 18 || b === 19)) return false
  if (a === 198 && b === 51 && o[2] === 100) return false
  if (a === 203 && b === 0 && o[2] === 113) return false
  if (a >= 224) return false
  return true
}

/** 从 DoH JSON 响应里提取 A 记录并过滤到公网 IPv4（形状不对/为空都返回 []） */
export function parseDohAnswer(json: unknown): string[] {
  const root = json as { Answer?: unknown; answer?: unknown } | null
  const arr = Array.isArray(root?.Answer) ? root.Answer : Array.isArray(root?.answer) ? root.answer : []
  const out: string[] = []
  for (const item of arr as Array<{ type?: number; data?: string }>) {
    if (item && item.type === 1 && typeof item.data === 'string' && isPublicIpv4(item.data)) {
      if (!out.includes(item.data)) out.push(item.data)
    }
  }
  return out
}

/**
 * 是否「网络类失败」：三端传输的约定是——拿到任何 HTTP 响应都走返回值
 * （{status, text}），只有没拿到响应才抛错。所以抛出的错默认就是网络类；
 * 唯一例外是响应体解析类错误（SyntaxError，如 plugin_http 回了非 JSON），
 * 那是路径已通、内容不对，重试直连无意义，不兜底。
 */
export function isNetworkClassError(e: unknown): boolean {
  if (e instanceof SyntaxError) return false
  if ((e as { name?: string } | null)?.name === 'SyntaxError') return false
  return true
}

/** 两条路径都失败时抛出：message 沿用主路径原文（各通道既有人话/详情口径不破），detail 字段供上层拼「已试直连」 */
export class DirectFallbackError extends Error {
  host: string
  primaryError: unknown
  directError: unknown
  constructor(host: string, primaryError: unknown, directError: unknown) {
    super(primaryError instanceof Error ? primaryError.message : String(primaryError ?? ''))
    this.name = 'DirectFallbackError'
    this.host = host
    this.primaryError = primaryError
    this.directError = directError
  }
}

// ---------------- 直连模式缓存（本会话内存，单测可注入 now） ----------------

const directMode = new Map<string, { ip: string; until: number }>()

export function directModeIp(host: string, now: number = Date.now()): string | null {
  const hit = directMode.get((host ?? '').toLowerCase())
  if (!hit) return null
  if (now >= hit.until) { directMode.delete((host ?? '').toLowerCase()); return null }
  return hit.ip
}

export function markDirectMode(host: string, ip: string, now: number = Date.now()): void {
  directMode.set((host ?? '').toLowerCase(), { ip, until: now + DIRECT_MODE_TTL_MS })
}

export function clearDirectMode(host: string): void {
  directMode.delete((host ?? '').toLowerCase())
}

export function resetDirectModeCache(): void {
  directMode.clear()
}

// ---------------- DoH 解析 ----------------

const DOH_URL_BUILDERS: Array<(host: string) => string> = [
  host => `https://223.5.5.5/resolve?name=${encodeURIComponent(host)}&type=A`,
  host => `https://doh.pub/dns-query?name=${encodeURIComponent(host)}&type=A`,
]

/** DoH 查询的传输：与三条通道同收口（桌面 plugin_http / 安卓 CapacitorHttp / 网页 fetch），3 秒掐断 */
async function dohFetchJson(url: string): Promise<unknown> {
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string, a?: Record<string, unknown>) => Promise<string> } }
  if (typeof window !== 'undefined' && w.__TAURI_INTERNALS__?.invoke) {
    const raw = await w.__TAURI_INTERNALS__.invoke('plugin_http', {
      url, method: 'GET', headersJson: JSON.stringify({ Accept: 'application/dns-json' }), body: null,
      allowRemoteHttp: false, timeoutMs: DOH_TIMEOUT_MS,
    })
    const parsed = JSON.parse(raw) as { status: number; body: string }
    if (parsed.status < 200 || parsed.status >= 300) throw new Error(`DoH 返回 ${parsed.status}`)
    return JSON.parse(parsed.body)
  }
  if (isNativeApp()) {
    const { CapacitorHttp } = await import('@capacitor/core')
    const res = await CapacitorHttp.request({
      url, method: 'GET', headers: { Accept: 'application/dns-json' },
      connectTimeout: DOH_TIMEOUT_MS, readTimeout: DOH_TIMEOUT_MS, responseType: 'json',
    })
    if (res.status < 200 || res.status >= 300) throw new Error(`DoH 返回 ${res.status}`)
    return typeof res.data === 'string' ? JSON.parse(res.data) : res.data
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), DOH_TIMEOUT_MS)
  try {
    const res = await fetch(url, { headers: { Accept: 'application/dns-json' }, signal: ctrl.signal })
    if (!res.ok) throw new Error(`DoH 返回 ${res.status}`)
    return await res.json()
  } finally { clearTimeout(timer) }
}

function firstFulfilled<T>(promises: Array<Promise<T>>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let pending = promises.length
    let done = false
    for (const p of promises) {
      p.then(
        v => { if (!done) { done = true; resolve(v) } },
        () => { pending -= 1; if (pending === 0 && !done) reject(new Error('全部 DoH 查询失败')) },
      )
    }
    if (pending === 0) reject(new Error('全部 DoH 查询失败'))
  })
}

/** 两家 DoH 并发竞速：先到的「非空公网 A 记录」胜出；全失败/全空返回 [] */
export async function queryDohIps(
  host: string,
  fetchJson: (url: string) => Promise<unknown> = dohFetchJson,
): Promise<string[]> {
  const attempts = DOH_URL_BUILDERS.map(build => (async () => {
    const json = await fetchJson(build(host))
    const ips = parseDohAnswer(json)
    if (!ips.length) throw new Error('DoH 无可用 A 记录')
    return ips
  })())
  try {
    return await firstFulfilled(attempts)
  } catch {
    return []
  }
}

/** 解析直连 IP：先 DoH，DoH 全空才用内置 IP（且仅限 PINNED_DIRECT_IPS 里的主机） */
export async function resolveDirectIp(
  host: string,
  query: (host: string) => Promise<string[]> = queryDohIps,
): Promise<{ ip: string; source: 'doh' | 'pinned' } | null> {
  const h = (host ?? '').trim().toLowerCase()
  if (!h || isIpLiteral(h)) return null
  const ips = await query(h).catch(() => [] as string[])
  if (ips.length) return { ip: ips[0], source: 'doh' }
  const pinned = PINNED_DIRECT_IPS[h]
  if (pinned) return { ip: pinned, source: 'pinned' }
  return null
}

// ---------------- 资格判定 ----------------

export interface DirectCaps { desktop: boolean; native: boolean }

export function currentDirectCaps(): DirectCaps {
  return { desktop: isDesktopApp(), native: isNativeApp() }
}

/**
 * 兜底资格：仅桌面/安卓原生（网页端不做）、仅 https、主机名是域名
 * （IP 字面量与 localhost 本来就直连，无需兜底）。
 */
export function directFallbackEligible(url: string, caps: DirectCaps = currentDirectCaps()): boolean {
  if (!caps.desktop && !caps.native) return false
  let u: URL
  try { u = new URL(url) } catch { return false }
  if (u.protocol !== 'https:') return false
  const host = u.hostname.toLowerCase()
  if (!host || host === 'localhost' || isIpLiteral(host)) return false
  return true
}

// ---------------- 编排 ----------------

export interface DirectFallbackPlan<T> {
  url: string
  /** 不传则按 directFallbackEligible(url) 判定；调用方传输形态特殊时可显式给 */
  eligible?: boolean
  /** 主路径的完整超时（毫秒）；兜底可用时主路径实际按 min(此值, 6 秒) 掐断先切直连 */
  primaryTimeoutMs: number
  /** 直连尝试的超时；默认与 primaryTimeoutMs 相同 */
  directTimeoutMs?: number
  runPrimary: (timeoutMs: number) => Promise<T>
  runDirect: (ip: string, timeoutMs: number) => Promise<T>
  /** 测试注入点：替换真实 DoH 解析 */
  resolveIp?: (host: string) => Promise<{ ip: string; source: string } | null>
  /** 测试注入点：替换当前时间（模式缓存过期判定） */
  now?: () => number
}

/**
 * 兜底编排（返回值语义与 runPrimary/runDirect 一致：拿到 HTTP 响应即成功返回，
 * 只有抛错才继续走兜底链）：
 * 1. 有直连模式缓存 → 先直连；直连网络失败则清缓存、回探域名路径（全超时）。
 * 2. 无缓存 → 域名路径（超时收紧到 6 秒）；成功即返回；非网络错误原样抛；
 *    网络失败 → DoH 解析（+内置 IP 最后一招）→ 直连重试一次（完整超时），
 *    成功记模式缓存；直连再网络失败 → 抛 DirectFallbackError（两条原文都在）。
 */
export async function withDirectFallback<T>(plan: DirectFallbackPlan<T>): Promise<T> {
  const eligible = plan.eligible ?? directFallbackEligible(plan.url)
  if (!eligible) return plan.runPrimary(plan.primaryTimeoutMs)
  let host = ''
  try { host = new URL(plan.url).hostname.toLowerCase() } catch { /* eligible 已保证可解析 */ }
  const now = plan.now ?? Date.now
  const directTimeout = plan.directTimeoutMs ?? plan.primaryTimeoutMs

  const cached = directModeIp(host, now())
  if (cached) {
    try {
      return await plan.runDirect(cached, directTimeout)
    } catch (e) {
      if (!isNetworkClassError(e)) throw e
      clearDirectMode(host)
      return plan.runPrimary(plan.primaryTimeoutMs)
    }
  }

  let primaryError: unknown
  try {
    return await plan.runPrimary(Math.min(plan.primaryTimeoutMs, DIRECT_PRIMARY_CAP_MS))
  } catch (e) {
    if (!isNetworkClassError(e)) throw e
    primaryError = e
  }

  const resolved = await (plan.resolveIp ?? resolveDirectIp)(host).catch(() => null)
  if (!resolved) throw primaryError
  try {
    const r = await plan.runDirect(resolved.ip, directTimeout)
    markDirectMode(host, resolved.ip, now())
    return r
  } catch (e2) {
    if (!isNetworkClassError(e2)) throw e2
    throw new DirectFallbackError(host, primaryError, e2)
  }
}
