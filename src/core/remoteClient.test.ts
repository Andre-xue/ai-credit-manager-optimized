import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  parseRemoteAddr, directBaseUrl, pingRemoteDetailed, pairViaDirect,
  PairError, PAIR_UNREACHABLE_HINT, type PairingUi,
} from './remoteClient'

describe('parseRemoteAddr（v0.1.549 配对地址归一化）', () => {
  it('纯 IP：无端口用默认 18923', () => {
    expect(parseRemoteAddr('192.168.1.20')).toEqual({ host: '192.168.1.20', port: 18923 })
  })

  it('IP:端口：输入里的端口优先（真机翻车写法）', () => {
    expect(parseRemoteAddr('198.18.0.1:18932')).toEqual({ host: '198.18.0.1', port: 18932 })
    expect(parseRemoteAddr('192.168.1.20:18923')).toEqual({ host: '192.168.1.20', port: 18923 })
  })

  it('带 scheme / 路径：剥掉协议与路径再解析', () => {
    expect(parseRemoteAddr('http://192.168.1.20:18932')).toEqual({ host: '192.168.1.20', port: 18932 })
    expect(parseRemoteAddr('https://192.168.1.20:18932/remote/ping')).toEqual({ host: '192.168.1.20', port: 18932 })
    expect(parseRemoteAddr('192.168.1.20:18932/')).toEqual({ host: '192.168.1.20', port: 18932 })
  })

  it('带空格：首尾空格容忍', () => {
    expect(parseRemoteAddr('  192.168.1.20:18932  ')).toEqual({ host: '192.168.1.20', port: 18932 })
    expect(parseRemoteAddr(' 192.168.1.20 ')).toEqual({ host: '192.168.1.20', port: 18923 })
  })

  it('主机名与方括号 IPv6 也可解析', () => {
    expect(parseRemoteAddr('my-mac.local:18932')).toEqual({ host: 'my-mac.local', port: 18932 })
    expect(parseRemoteAddr('[fd00::1]:18932')).toEqual({ host: 'fd00::1', port: 18932 })
  })

  it('非法串返回 null（由 UI 给人话提示）', () => {
    expect(parseRemoteAddr('')).toBeNull()
    expect(parseRemoteAddr('   ')).toBeNull()
    expect(parseRemoteAddr('192.168.1.20:abc')).toBeNull()
    expect(parseRemoteAddr('192.168.1.20:99999')).toBeNull()
    expect(parseRemoteAddr('192.168 .1.20')).toBeNull()
    expect(parseRemoteAddr(':18932')).toBeNull()
    expect(parseRemoteAddr('fd00::1')).toBeNull() // 裸 IPv6 不解析
  })
})

const jsonRes = (status: number, body: string) => ({ status, text: async () => body })

describe('pingRemoteDetailed（v0.1.554 带原文连通性探测）', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('ping 通：返回 ok 与延迟', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(200, '{"ok":true}')))
    const r = await pingRemoteDetailed('192.168.1.20', 18923)
    expect(r.ok).toBe(true)
  })

  it('ping 被拒（防火墙挡的典型形态）：ok=false 且 detail 带传输原文', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Failed to fetch') }))
    const r = await pingRemoteDetailed('192.168.1.20', 18923)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.detail).toContain('/remote/ping')
      expect(r.detail).toContain('Failed to fetch')
    }
  })

  it('ping 回非 200：detail 带 HTTP 状态', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(500, 'boom')))
    const r = await pingRemoteDetailed('192.168.1.20', 18923)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.detail).toContain('HTTP 500')
  })
})

describe('pairViaDirect（v0.1.554 配对前 ping 预检 + 分因报错）', () => {
  afterEach(() => vi.unstubAllGlobals())
  const ui = (): PairingUi & { seen: string[] } => {
    const seen: string[] = []
    return { seen, onStatus: s => { seen.push(s) } }
  }

  it('ping 不通：抛 PairError，主文案含防火墙指引、detail 是原文，且先报 connecting', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Failed to fetch') }))
    const u = ui()
    const err = await pairViaDirect('192.168.1.20', 18923, '123456', '测试手机', u).catch(e => e)
    expect(err).toBeInstanceOf(PairError)
    expect(err.message).toBe(PAIR_UNREACHABLE_HINT)
    expect(err.message).toContain('防火墙')
    expect(err.message).toContain('不使用代理的网址')
    expect(err.detail).toContain('Failed to fetch')
    expect(u.seen[0]).toBe('connecting')
  })

  it('ping 通但码错：报「配对码不正确」，不许混成连不上/防火墙文案', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/remote/ping')) return jsonRes(200, '{"ok":true}')
      if (url.endsWith('/remote/pair/request')) return jsonRes(200, '{"ok":true,"status":"pending"}')
      if (url.endsWith('/remote/pair/status')) return jsonRes(200, '{"status":"bad-code"}')
      throw new Error('unexpected url ' + url)
    }))
    const u = ui()
    const err = await pairViaDirect('192.168.1.20', 18923, '000000', '测试手机', u).catch(e => e)
    expect(err).toBeInstanceOf(PairError)
    expect(err.message).toContain('配对码不正确')
    expect(err.message).not.toContain('防火墙')
    expect(u.seen).toContain('sent')
  })
})

describe('directBaseUrl（配对 URL 只含一个端口段）', () => {
  it('用 parseRemoteAddr 的产物拼 URL：只有一个冒号端口段', () => {
    const p = parseRemoteAddr('198.18.0.1:18932')!
    const url = `${directBaseUrl(p.host, p.port)}/remote/pair/request`
    expect(url).toBe('http://198.18.0.1:18932/remote/pair/request')
    // 端口数字只出现一次、且不存在双端口拼接（旧 bug 形态 :18932:18923）
    expect(url.match(/:18932/g)).toHaveLength(1)
    expect(url).not.toContain(':18923')
    expect(url.split('://')[1].split('/')[0].match(/:/g)).toHaveLength(1)
  })

  it('IPv6 host 自动加方括号', () => {
    expect(directBaseUrl('fd00::1', 18923)).toBe('http://[fd00::1]:18923')
  })
})
