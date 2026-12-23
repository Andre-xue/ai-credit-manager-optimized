// v0.1.710（SEC-15）：桌面任意域名请求走 Rust 代理的助手口径
import { describe, it, expect, afterEach } from 'vitest'
import { desktopHttpText, desktopHttpBlob, desktopHttpMediaText, isDesktopHttpAvailable } from './desktopHttp'

function stubInvoke(fn: ((cmd: string, args?: Record<string, unknown>) => Promise<string>) | null) {
  const g = globalThis as unknown as { window: Record<string, unknown> }
  if (!g.window) g.window = {}
  if (fn) g.window.__TAURI_INTERNALS__ = { invoke: fn }
  else delete g.window.__TAURI_INTERNALS__
}

afterEach(() => { stubInvoke(null) })

describe('desktopHttp（SEC-15）', () => {
  it('非桌面端返回 null，调用方回落 fetch', async () => {
    stubInvoke(null)
    expect(isDesktopHttpAvailable()).toBe(false)
    expect(await desktopHttpText('https://example.com/x', 'GET')).toBeNull()
    expect(await desktopHttpBlob('https://example.com/x.png')).toBeNull()
    expect(await desktopHttpMediaText('http://example.com/list.m3u')).toBeNull()
  })

  it('文本请求走 plugin_http 并透传超时', async () => {
    const calls: Array<[string, Record<string, unknown> | undefined]> = []
    stubInvoke(async (cmd, args) => {
      calls.push([cmd, args])
      return JSON.stringify({ status: 201, body: '{"ok":true}', headers: { 'x-a': '1' } })
    })
    const r = await desktopHttpText('https://tts.example.com/clone', 'POST', { 'Content-Type': 'application/json' }, '{}', 5000)
    expect(r).toEqual({ status: 201, text: '{"ok":true}', headers: { 'x-a': '1' } })
    expect(calls[0][0]).toBe('plugin_http')
    expect(calls[0][1]?.timeoutMs).toBe(5000)
    expect(calls[0][1]?.body).toBe('{}')
  })

  it('二进制请求走 plugin_http_b64 并还原 Blob 与类型', async () => {
    stubInvoke(async cmd => {
      expect(cmd).toBe('plugin_http_b64')
      return JSON.stringify({ status: 200, bodyBase64: btoa('abc'), headers: { 'Content-Type': 'audio/mpeg; charset=binary' } })
    })
    const r = await desktopHttpBlob('https://cdn.example.com/a.mp3')
    expect(r?.status).toBe(200)
    expect(r?.contentType).toBe('audio/mpeg')
    expect(r?.blob.type).toBe('audio/mpeg')
    expect(r?.blob.size).toBe(3)
  })

  it('播放列表请求走 plugin_http_media 并透传封顶', async () => {
    const calls: Array<[string, Record<string, unknown> | undefined]> = []
    stubInvoke(async (cmd, args) => {
      calls.push([cmd, args])
      return JSON.stringify({ status: 200, body: '#EXTM3U', headers: {} })
    })
    const r = await desktopHttpMediaText('http://iptv.example.com/cn.m3u', {}, 8 * 1024 * 1024)
    expect(r?.text).toBe('#EXTM3U')
    expect(calls[0][0]).toBe('plugin_http_media')
    expect(calls[0][1]?.maxBytes).toBe(8 * 1024 * 1024)
  })
})
