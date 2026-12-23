// v0.1.710（SEC-15）：桌面端任意域名请求走 Rust 代理，不再靠 CSP
// connect-src 裸 https: 放行。桌面 CSP 已收敛为枚举白名单（见
// scripts/gen-desktop-csp.mjs），用户自配端点（TTS 代理、弹幕源、
// 中转服务器、自定义播放列表）与平台返回的临时媒体地址域名不可枚举，
// 这类请求在桌面端一律经 plugin_http / plugin_http_b64 /
// plugin_http_media（Rust 侧 SSRF 校验）发出；非桌面端返回 null，
// 调用方回落原 fetch / CapacitorHttp 路径，行为不变。

interface TauriInternals {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<string>
}

function tauriInvoke(): TauriInternals['invoke'] | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__?.invoke
}

export function isDesktopHttpAvailable(): boolean {
  return !!tauriInvoke()
}

export interface DesktopHttpTextResult {
  status: number
  text: string
  headers: Record<string, string>
}

/** 桌面端文本请求（plugin_http）；非桌面端返回 null。超时竞速：invoke 不可
 * abort，超时后忽略迟到结果并抛 AbortError 形状的错误，调用方口径不变。 */
export async function desktopHttpText(
  url: string,
  method: string,
  headers: Record<string, string> = {},
  body?: string,
  timeoutMs?: number,
): Promise<DesktopHttpTextResult | null> {
  const invoke = tauriInvoke()
  if (!invoke) return null
  const req = invoke('plugin_http', {
    url, method,
    headersJson: JSON.stringify(headers ?? {}),
    body: body ?? null,
    timeoutMs: timeoutMs ?? null,
  })
  const raw = timeoutMs
    ? await Promise.race([
        req,
        new Promise<never>((_, rej) => globalThis.setTimeout(() => {
          const e = new Error('请求超时'); e.name = 'AbortError'; rej(e)
        }, timeoutMs)),
      ])
    : await req
  const parsed = JSON.parse(raw) as { status: number; body: string; headers?: Record<string, string> }
  return { status: parsed.status, text: parsed.body ?? '', headers: parsed.headers ?? {} }
}

export interface DesktopHttpBlobResult {
  status: number
  blob: Blob
  contentType: string
}

/** 桌面端二进制请求（plugin_http_b64，响应 base64 回传）；非桌面端返回 null。 */
export async function desktopHttpBlob(
  url: string,
  headers: Record<string, string> = {},
): Promise<DesktopHttpBlobResult | null> {
  const invoke = tauriInvoke()
  if (!invoke) return null
  const raw = await invoke('plugin_http_b64', {
    url, method: 'GET',
    headersJson: JSON.stringify(headers ?? {}),
    body: null,
  })
  const parsed = JSON.parse(raw) as { status: number; bodyBase64: string; headers?: Record<string, string> }
  const hdrs = parsed.headers ?? {}
  const ctKey = Object.keys(hdrs).find(k => k.toLowerCase() === 'content-type')
  const contentType = ctKey ? hdrs[ctKey].split(';')[0].trim() : ''
  const bin = atob(parsed.bodyBase64 ?? '')
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return { status: parsed.status, blob: new Blob([bytes], { type: contentType }), contentType }
}

/** 桌面端媒体/播放列表文本请求（plugin_http_media，放行公网 http 流地址，
 * 与 plugin_http 的「http 仅本机」不同）；非桌面端返回 null。
 * maxBytes 透传 Rust 侧封顶（默认 256KB，播放列表需放大）。 */
export async function desktopHttpMediaText(
  url: string,
  headers: Record<string, string> = {},
  maxBytes?: number,
): Promise<DesktopHttpTextResult | null> {
  const invoke = tauriInvoke()
  if (!invoke) return null
  const raw = await invoke('plugin_http_media', {
    url,
    headersJson: JSON.stringify(headers ?? {}),
    maxBytes: maxBytes ?? null,
  })
  const parsed = JSON.parse(raw) as { status: number; body: string; headers?: Record<string, string> }
  return { status: parsed.status, text: parsed.body ?? '', headers: parsed.headers ?? {} }
}
