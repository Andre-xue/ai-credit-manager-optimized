import { describe, expect, it, beforeEach, vi } from 'vitest'
import {
  parseDohAnswer, isPublicIpv4, isNetworkClassError, isIpLiteral,
  withDirectFallback, resolveDirectIp, queryDohIps,
  directModeIp, markDirectMode, clearDirectMode, resetDirectModeCache,
  DirectFallbackError, PINNED_DIRECT_IPS,
  DIRECT_MODE_TTL_MS, DIRECT_PRIMARY_CAP_MS,
} from './directFallback'

const URL_OK = 'https://cube.xandr.asia/auth/login'
const GOOD_IP = '62.234.126.236'

describe('directFallback.isPublicIpv4（DoH 答案严格公网过滤）', () => {
  it('真公网地址放行', () => {
    expect(isPublicIpv4('62.234.126.236')).toBe(true)
    expect(isPublicIpv4('223.5.5.5')).toBe(true)
    expect(isPublicIpv4('8.8.8.8')).toBe(true)
  })
  it('内网/回环/链路本地/CGNAT 一律拒绝', () => {
    for (const ip of ['192.168.1.1', '10.0.0.5', '172.16.0.9', '172.31.255.255', '127.0.0.1', '169.254.1.1', '100.64.0.1', '0.0.0.0']) {
      expect(isPublicIpv4(ip)).toBe(false)
    }
  })
  it('保留/文档/基准段拒绝（含 198.18 fake-ip 段）', () => {
    for (const ip of ['198.18.0.12', '198.19.255.1', '192.0.2.1', '198.51.100.1', '203.0.113.1', '224.0.0.1', '240.0.0.1']) {
      expect(isPublicIpv4(ip)).toBe(false)
    }
  })
  it('形状不对的不是 IPv4', () => {
    for (const ip of ['', 'abc', '1.2.3', '1.2.3.4.5', '256.1.1.1', '::1', 'cube.xandr.asia']) {
      expect(isPublicIpv4(ip)).toBe(false)
    }
  })
})

describe('directFallback.parseDohAnswer（正常/空/异常）', () => {
  it('正常响应：只取 A 记录、CNAME 跳过、去重', () => {
    const json = {
      Answer: [
        { name: 'cube.xandr.asia', type: 5, TTL: 300, data: 'alias.example.com' },
        { name: 'cube.xandr.asia', type: 1, TTL: 300, data: GOOD_IP },
        { name: 'cube.xandr.asia', type: 1, TTL: 300, data: GOOD_IP },
      ],
    }
    expect(parseDohAnswer(json)).toEqual([GOOD_IP])
  })
  it('答案里混内网 IP 被过滤掉（防污染钉内网）', () => {
    const json = { Answer: [{ type: 1, data: '192.168.31.48' }, { type: 1, data: '198.18.0.99' }] }
    expect(parseDohAnswer(json)).toEqual([])
  })
  it('空/缺字段/垃圾输入都返回 []', () => {
    expect(parseDohAnswer({})).toEqual([])
    expect(parseDohAnswer({ Answer: [] })).toEqual([])
    expect(parseDohAnswer(null)).toEqual([])
    expect(parseDohAnswer('not json')).toEqual([])
    expect(parseDohAnswer({ Answer: [{ type: 1, data: 'not-an-ip' }] })).toEqual([])
  })
})

describe('directFallback.isNetworkClassError（触发分类）', () => {
  it('超时/连接被断/拒连/DNS 等传输错误 → 网络类（触发兜底）', () => {
    expect(isNetworkClassError(new Error('The operation timed out'))).toBe(true)
    expect(isNetworkClassError(new Error('connection closed'))).toBe(true)
    expect(isNetworkClassError(new Error('请求失败：error sending request'))).toBe(true)
    expect(isNetworkClassError(new TypeError('Failed to fetch'))).toBe(true)
  })
  it('响应解析错误（SyntaxError）→ 非网络类（路径已通，不兜底）', () => {
    expect(isNetworkClassError(new SyntaxError('Unexpected token'))).toBe(false)
    const named = new Error('bad json'); named.name = 'SyntaxError'
    expect(isNetworkClassError(named)).toBe(false)
  })
})

describe('directFallback 模式缓存（10 分钟过期）', () => {
  beforeEach(() => resetDirectModeCache())
  it('标记后 TTL 内命中、过期后回落 null 并清掉', () => {
    const t0 = 1_000_000
    markDirectMode('cube.xandr.asia', GOOD_IP, t0)
    expect(directModeIp('cube.xandr.asia', t0 + 1000)).toBe(GOOD_IP)
    expect(directModeIp('CUBE.XANDR.ASIA', t0 + DIRECT_MODE_TTL_MS - 1)).toBe(GOOD_IP)
    expect(directModeIp('cube.xandr.asia', t0 + DIRECT_MODE_TTL_MS + 1)).toBeNull()
    expect(directModeIp('cube.xandr.asia', t0 + 1000)).toBeNull()
  })
  it('clearDirectMode 立即失效；未标记主机为 null', () => {
    markDirectMode('a.example.com', '1.2.3.4')
    clearDirectMode('a.example.com')
    expect(directModeIp('a.example.com')).toBeNull()
    expect(directModeIp('never.example.com')).toBeNull()
  })
})

describe('directFallback.resolveDirectIp（DoH 优先、内置 IP 仅限指定域名）', () => {
  it('DoH 有结果 → 用 DoH 的 IP（source=doh）', async () => {
    const r = await resolveDirectIp('cube.xandr.asia', async () => ['1.2.3.4'])
    expect(r).toEqual({ ip: '1.2.3.4', source: 'doh' })
  })
  it('DoH 全空 → cube.xandr.asia 用内置 IP（source=pinned）', async () => {
    const r = await resolveDirectIp('cube.xandr.asia', async () => [])
    expect(r).toEqual({ ip: PINNED_DIRECT_IPS['cube.xandr.asia'], source: 'pinned' })
    expect(PINNED_DIRECT_IPS['cube.xandr.asia']).toBe('62.234.126.236')
  })
  it('DoH 全空 → 其它主机绝不套内置 IP，返回 null', async () => {
    expect(await resolveDirectIp('dav.jianguoyun.com', async () => [])).toBeNull()
    expect(await resolveDirectIp('sub.cube.xandr.asia', async () => [])).toBeNull()
  })
  it('DoH 抛错与 IP 字面量主机都安全返回 null（IP 主机不解析）', async () => {
    expect(await resolveDirectIp('other.example.com', async () => { throw new Error('doh down') })).toBeNull()
    expect(await resolveDirectIp('62.234.126.236', async () => ['1.1.1.1'])).toBeNull()
  })
})

describe('directFallback.queryDohIps（两家竞速语义）', () => {
  it('一家先回非空即用，另一家失败不影响', async () => {
    const fetchJson = vi.fn(async (url: string) => {
      if (url.includes('223.5.5.5')) return { Answer: [{ type: 1, data: GOOD_IP }] }
      throw new Error('doh.pub down')
    })
    expect(await queryDohIps('cube.xandr.asia', fetchJson)).toEqual([GOOD_IP])
  })
  it('先回空答案不算赢，等另一家非空', async () => {
    const fetchJson = vi.fn(async (url: string) => {
      if (url.includes('223.5.5.5')) return { Answer: [] }
      return { Answer: [{ type: 1, data: '1.2.3.4' }] }
    })
    expect(await queryDohIps('cube.xandr.asia', fetchJson)).toEqual(['1.2.3.4'])
  })
  it('两家全失败 → []', async () => {
    const fetchJson = vi.fn(async () => { throw new Error('down') })
    expect(await queryDohIps('cube.xandr.asia', fetchJson)).toEqual([])
  })
})

describe('directFallback.withDirectFallback（编排与触发计数）', () => {
  beforeEach(() => resetDirectModeCache())
  const resolveIp = async () => ({ ip: GOOD_IP, source: 'doh' })

  it('主路径拿到响应（哪怕业务错误状态码）→ 直连尝试为 0', async () => {
    const runPrimary = vi.fn(async () => ({ status: 401, text: '邮箱或密码不正确' }))
    const runDirect = vi.fn(async () => ({ status: 200, text: '' }))
    const r = await withDirectFallback({ url: URL_OK, eligible: true, primaryTimeoutMs: 15000, runPrimary, runDirect, resolveIp })
    expect(r.status).toBe(401)
    expect(runDirect).not.toHaveBeenCalled()
  })

  it('主路径网络失败 → DoH 解析后直连重试一次成功，且主路径超时被收紧到 6 秒', async () => {
    const primaryTimeouts: number[] = []
    const runPrimary = vi.fn(async (t: number) => { primaryTimeouts.push(t); throw new Error('connection closed') })
    const runDirect = vi.fn(async () => ({ status: 200, text: 'ok' }))
    const r = await withDirectFallback({ url: URL_OK, eligible: true, primaryTimeoutMs: 15000, runPrimary, runDirect, resolveIp })
    expect(r.status).toBe(200)
    expect(runDirect).toHaveBeenCalledTimes(1)
    expect(runDirect).toHaveBeenCalledWith(GOOD_IP, 15000)
    expect(primaryTimeouts).toEqual([DIRECT_PRIMARY_CAP_MS])
  })

  it('直连成功后记模式缓存：下一次先直连、主路径零尝试', async () => {
    const runPrimary = vi.fn(async () => { throw new Error('connection closed') })
    const runDirect = vi.fn(async () => ({ status: 200, text: 'ok' }))
    const plan = { url: URL_OK, eligible: true, primaryTimeoutMs: 15000, runPrimary, runDirect, resolveIp }
    await withDirectFallback(plan)
    expect(runPrimary).toHaveBeenCalledTimes(1)
    await withDirectFallback(plan)
    expect(runPrimary).toHaveBeenCalledTimes(1)
    expect(runDirect).toHaveBeenCalledTimes(2)
  })

  it('缓存的直连失效（网络失败）→ 清缓存并回探域名路径', async () => {
    markDirectMode('cube.xandr.asia', GOOD_IP)
    const runPrimary = vi.fn(async () => ({ status: 200, text: 'via domain' }))
    const runDirect = vi.fn(async () => { throw new Error('connection refused') })
    const r = await withDirectFallback({ url: URL_OK, eligible: true, primaryTimeoutMs: 15000, runPrimary, runDirect, resolveIp })
    expect(r.text).toBe('via domain')
    expect(directModeIp('cube.xandr.asia')).toBeNull()
  })

  it('非网络错误（SyntaxError）→ 不触发兜底、原样抛', async () => {
    const boom = new SyntaxError('Unexpected token')
    const runPrimary = vi.fn(async () => { throw boom })
    const runDirect = vi.fn(async () => ({ status: 200, text: '' }))
    await expect(withDirectFallback({ url: URL_OK, eligible: true, primaryTimeoutMs: 15000, runPrimary, runDirect, resolveIp })).rejects.toBe(boom)
    expect(runDirect).not.toHaveBeenCalled()
  })

  it('两条都网络失败 → DirectFallbackError（主/直连原文都在）', async () => {
    const runPrimary = vi.fn(async () => { throw new Error('connection closed') })
    const runDirect = vi.fn(async () => { throw new Error('tls handshake failed') })
    const err = await withDirectFallback({ url: URL_OK, eligible: true, primaryTimeoutMs: 15000, runPrimary, runDirect, resolveIp }).catch(e => e)
    expect(err).toBeInstanceOf(DirectFallbackError)
    expect(err.host).toBe('cube.xandr.asia')
    expect((err.primaryError as Error).message).toBe('connection closed')
    expect((err.directError as Error).message).toBe('tls handshake failed')
    expect(err.message).toBe('connection closed')
  })

  it('解析不到 IP → 抛主路径原错，不试直连', async () => {
    const runPrimary = vi.fn(async () => { throw new Error('dns failed') })
    const runDirect = vi.fn(async () => ({ status: 200, text: '' }))
    await expect(withDirectFallback({
      url: URL_OK, eligible: true, primaryTimeoutMs: 15000, runPrimary, runDirect,
      resolveIp: async () => null,
    })).rejects.toThrow('dns failed')
    expect(runDirect).not.toHaveBeenCalled()
  })

  it('eligible=false → 只走主路径且用完整超时', async () => {
    const timeouts: number[] = []
    const runPrimary = vi.fn(async (t: number) => { timeouts.push(t); return { status: 200, text: '' } })
    const runDirect = vi.fn(async () => ({ status: 200, text: '' }))
    await withDirectFallback({ url: URL_OK, eligible: false, primaryTimeoutMs: 15000, runPrimary, runDirect, resolveIp })
    expect(timeouts).toEqual([15000])
    expect(runDirect).not.toHaveBeenCalled()
  })
})

describe('directFallback.isIpLiteral', () => {
  it('IPv4/IPv6 字面量与域名分得清', () => {
    expect(isIpLiteral('62.234.126.236')).toBe(true)
    expect(isIpLiteral('::1')).toBe(true)
    expect(isIpLiteral('cube.xandr.asia')).toBe(false)
  })
})
