// 711 远程直连 TLS 回归：指纹钉扎判定、传输口径、host.ping E2E
// 下发指纹、Rust/Android 源码口径（自签只认指纹、不全局信任、
// 已迁移设备明文闩锁、明文回落必须明示）。
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  isTlsFingerprint, normalizeTlsFingerprint, formatTlsFingerprint,
  pairFingerprintDecision, executeRemoteRequest,
  registerRemoteTlsFingerprintProvider,
  type RemoteHostRecord,
} from './remoteAccess'
import { directBaseUrl, transportForHost, pinnedTransport, PLAIN_TRANSPORT } from './remoteClient'

const FP = 'ab'.repeat(32)
const FP2 = 'cd'.repeat(32)

describe('711 指纹形状与展示', () => {
  it('64 位 hex 合法；非法一律归一化为空', () => {
    expect(isTlsFingerprint(FP)).toBe(true)
    expect(isTlsFingerprint(FP.toUpperCase())).toBe(true)
    expect(normalizeTlsFingerprint(FP.toUpperCase())).toBe(FP)
    expect(normalizeTlsFingerprint('xyz')).toBe('')
    expect(normalizeTlsFingerprint(undefined)).toBe('')
    expect(normalizeTlsFingerprint('ab'.repeat(31))).toBe('')
  })
  it('分组展示每 4 位一组', () => {
    expect(formatTlsFingerprint(FP)).toBe(Array(16).fill('abab').join(' '))
    expect(formatTlsFingerprint('bad')).toBe('')
  })
})

describe('711 配对指纹核对（握手捕获 vs 信封下发）', () => {
  it('一致才钉扎', () => {
    expect(pairFingerprintDecision(FP, FP)).toEqual({ ok: true, pin: FP })
  })
  it('不一致拒绝保存（疑似中间人）', () => {
    const d = pairFingerprintDecision(FP, FP2)
    expect(d.ok).toBe(false)
    if (!d.ok) expect(d.error).toContain('中间人')
  })
  it('信封无指纹 = 旧 Mac 明文配对，不钉扎', () => {
    expect(pairFingerprintDecision('', undefined)).toEqual({ ok: true, pin: '' })
    expect(pairFingerprintDecision(FP, '')).toEqual({ ok: true, pin: '' })
  })
  it('中转配对无捕获：信封指纹直接钉扎', () => {
    expect(pairFingerprintDecision('', FP)).toEqual({ ok: true, pin: FP })
  })
})

describe('711 直连传输口径', () => {
  const host = (tlsFingerprint?: string) => ({ tlsFingerprint } as RemoteHostRecord)
  it('有钉扎只走 https；无钉扎默认明文口径（迁移判定另行收口）', () => {
    expect(transportForHost(host(FP))).toEqual({ tls: true, pin: FP, capture: false })
    expect(transportForHost(host(undefined))).toEqual(PLAIN_TRANSPORT)
    expect(transportForHost(host('bad'))).toEqual(PLAIN_TRANSPORT)
    expect(transportForHost(null)).toEqual(PLAIN_TRANSPORT)
  })
  it('directBaseUrl 按 tls 拼 scheme', () => {
    expect(directBaseUrl('192.168.1.20', 18923, true)).toBe('https://192.168.1.20:18923')
    expect(directBaseUrl('192.168.1.20', 18923)).toBe('http://192.168.1.20:18923')
    expect(pinnedTransport(FP.toUpperCase()).pin).toBe(FP)
  })
})

describe('711 host.ping 经 E2E 通道下发指纹', () => {
  it('注册提供者后 ping 响应带指纹；未注册为空', async () => {
    registerRemoteTlsFingerprintProvider(() => FP)
    const r = await executeRemoteRequest({ id: '1', action: 'host.ping' }, 'relay')
    expect(r.ok).toBe(true)
    expect((r.data as { tlsFingerprint: string }).tlsFingerprint).toBe(FP)
    registerRemoteTlsFingerprintProvider(null)
    const r2 = await executeRemoteRequest({ id: '2', action: 'host.ping' }, 'direct')
    expect((r2.data as { tlsFingerprint: string }).tlsFingerprint).toBe('')
  })
})

describe('711 源码口径守卫', () => {
  const rust = readFileSync('desktop/src-tauri/src/lib.rs', 'utf8')
  const directHttp = readFileSync(
    'plugins/acm-direct-http/android/src/main/java/com/aicube/directhttp/DirectHttpPlugin.kt', 'utf8')
  const screenSession = readFileSync(
    'plugins/acm-screen-remote/android/src/main/java/com/aicube/screenremote/ScreenSession.kt', 'utf8')
  const client = readFileSync('src/core/remoteClient.ts', 'utf8')

  it('Rust：自签证书本机生成、0600 落盘、指纹钉扎校验器、明文闩锁', () => {
    expect(rust).toContain('remote_tls_generate_cert')
    expect(rust).toContain('remote-tls.json')
    expect(rust).toContain('write_sensitive_file_atomic(&path, &record)')
    expect(rust).toContain('struct PinVerifier')
    expect(rust).toContain('TLS_PIN_MISMATCH')
    expect(rust).toContain('remote_plain_allowed')
    expect(rust).toContain('PlainLatched')
    // 同端口首字节分流，关明文回 426 明示
    expect(rust).toContain('first[0] == 0x16')
    expect(rust).toContain('426 Upgrade Required')
  })
  it('Android：只认指纹、不全局信任自签', () => {
    expect(directHttp).toContain('PinTrustManager')
    expect(directHttp).toContain('TLS_PIN_MISMATCH')
    expect(screenSession).toContain('tlsFingerprint')
    expect(screenSession).toContain('TLS_PIN_MISMATCH')
    // 不许出现无条件放行的信任管理器写法
    expect(directHttp).not.toMatch(/checkServerTrusted\([^)]*\)\s*\{\s*\}/)
    expect(screenSession).not.toMatch(/checkServerTrusted\([^)]*\)\s*\{\s*\}/)
  })
  it('手机侧：钉扎后不回落明文、迁移待确认直连禁用', () => {
    expect(client).toContain('已钉扎证书指纹，拒绝明文直连')
    expect(client).toContain('pending-confirm')
    expect(client).toContain('checkTlsMigration')
    expect(client).toContain('confirmTlsPin')
  })
})
