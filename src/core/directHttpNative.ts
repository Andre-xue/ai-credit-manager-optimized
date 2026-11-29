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
  }): Promise<{ status: number; data: string }>
}

export const AcmDirectHttp = registerPlugin<AcmDirectHttpPlugin>('AcmDirectHttp')

export interface DirectHttpRequestOpts {
  url: string
  method: string
  headers?: Record<string, string>
  bodyText?: string
  ip: string
  timeoutMs: number
}

/** 经指定 IP 直连发一次请求（TLS 校验仍按 URL 域名）；失败抛原生错误原文，由调用方按网络错误处理 */
export async function directHttpRequest(opts: DirectHttpRequestOpts): Promise<{ status: number; text: string }> {
  if (!isNativeApp()) throw new Error('IP 直连只能在安卓 App 里用')
  const r = await AcmDirectHttp.request({
    url: opts.url,
    method: opts.method,
    headers: opts.headers,
    data: opts.bodyText,
    ip: opts.ip,
    connectTimeoutMs: opts.timeoutMs,
    readTimeoutMs: opts.timeoutMs,
  })
  return { status: r.status, text: r.data }
}
