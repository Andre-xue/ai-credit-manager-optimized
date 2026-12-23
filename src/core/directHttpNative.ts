// IP 直连 · 安卓原生传输（v0.1.561）：CapacitorHttp 改不了 DNS/SNI，自建
// 通道的直连兜底在安卓走原生插件 acm-direct-http——OkHttp 自定义 Dns 把
// 域名钉到指定 IP，URL 保持原域名，TLS 的 SNI 与证书校验天然仍按域名。
// 插件只承接兜底请求（directFallback 编排判定后才调），主路径仍走
// CapacitorHttp / plugin_http。本机形状与三条通道的 httpRequest 对齐：
// 入参 {url, method, headers, data, ip, timeout}，出参 {status, text}。
import { registerPlugin } from '@capacitor/core'
import { isNativeApp } from './openExternal'

export interface AcmDirectHttpPlugin {
  request(options: {
    url: string
    method: string
    headers?: Record<string, string>
    data?: string
    ip: string
    connectTimeoutMs?: number
    readTimeoutMs?: number
    bindWifi?: boolean
    allowPrivate?: boolean
    /** 711：私网 https 指纹钉扎（只认该指纹证书） */
    pinFingerprint?: string
    /** 711：配对/迁移首次接触捕获指纹（核对责任在调用方） */
    captureFingerprint?: boolean
  }): Promise<{ status: number; data: string; fingerprint?: string }>
}

export const AcmDirectHttp = registerPlugin<AcmDirectHttpPlugin>('AcmDirectHttp')

export interface DirectHttpRequestOpts {
  url: string
  method: string
  headers?: Record<string, string>
  bodyText?: string
  ip: string
  timeoutMs: number
  bindWifi?: boolean
  allowPrivate?: boolean
  pinFingerprint?: string
  captureFingerprint?: boolean
}

/** 经指定 IP 直连发一次请求（TLS 校验仍按 URL 域名）；失败抛原生错误原文，由调用方按网络错误处理 */
export async function directHttpRequest(opts: DirectHttpRequestOpts): Promise<{ status: number; text: string; fingerprint?: string }> {
  if (!isNativeApp()) throw new Error('IP 直连只能在安卓 App 里用')
  const r = await AcmDirectHttp.request({
    url: opts.url,
    method: opts.method,
    headers: opts.headers,
    data: opts.bodyText,
    ip: opts.ip,
    connectTimeoutMs: opts.timeoutMs,
    readTimeoutMs: opts.timeoutMs,
    bindWifi: opts.bindWifi,
    allowPrivate: opts.allowPrivate,
    pinFingerprint: opts.pinFingerprint,
    captureFingerprint: opts.captureFingerprint,
  })
  return { status: r.status, text: r.data, fingerprint: r.fingerprint }
}

/**
 * 704 SEC-08：url 为私网 http（RFC1918/Tailscale CGNAT/回环 IP 字面量）
 * 时返回目标 IP——这类请求在安卓只能走原生插件私网通道（NSC 已全局
 * 禁明文）；公网 http / https / 域名返回 null 走原路径（公网 http 会被
 * 系统拦，如实报错）。
 */
export function privateHttpIp(url: string): string | null {
  const m = url.match(/^http:\/\/([^/:]+)/i)
  if (!m) return null
  const host = m[1]
  if (host === 'localhost') return '127.0.0.1'
  const ip = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (!ip) return null
  const a = Number(ip[1]); const b = Number(ip[2])
  const priv = a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 100 && b >= 64 && b <= 127) || a === 127 || (a === 169 && b === 254)
  return priv ? host : null
}
