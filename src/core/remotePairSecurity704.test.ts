// 704 安全批3（SEC-03/04/08/16/22/23）回归：配对码、信封结果、设备证明、
// 私网明文判定、Android NSC 口径与 Rust 侧源码口径。
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  generatePairCode, normalizePairCode, formatPairCode, PAIR_CODE_ALPHABET,
  generateEcdhKeyPair, deriveSharedKeyBytes, importAesKey,
  sealPairResult, openPairResult, isSealedPairResult,
  deviceProof, verifyDeviceProof, sha256Hex,
} from './remoteAccess'
import { isPrivateDirectHost, isPrivateLanHost } from './remoteClient'
import { privateHttpIp } from './directHttpNative'

describe('SEC-16 配对码 8 位字母数字', () => {
  it('生成码只含易读字符集、长度 8、无易混淆字符', () => {
    for (let i = 0; i < 200; i++) {
      const code = generatePairCode()
      expect(code).toHaveLength(8)
      for (const ch of code) expect(PAIR_CODE_ALPHABET).toContain(ch)
      expect(code).not.toMatch(/[01IO]/)
    }
  })
  it('归一化去连字符/空格转大写；旧 6 位数字码不变（兼容旧 Mac）', () => {
    expect(normalizePairCode('abcd-efgh')).toBe('ABCDEFGH')
    expect(normalizePairCode(' ab cd ')).toBe('ABCD')
    expect(normalizePairCode('012345')).toBe('012345')
    expect(formatPairCode('ABCDEFGH')).toBe('ABCD-EFGH')
    expect(formatPairCode('012345')).toBe('012345')
  })
})

describe('SEC-04 配对结果 ECDH 信封', () => {
  it('信封外看不到令牌；发起方私钥可解；第三方私钥解不开', async () => {
    const phone = await generateEcdhKeyPair()
    const mac = await generateEcdhKeyPair()
    const rawKey = await deriveSharedKeyBytes(mac.privateKey, phone.publicKeyB64)
    const sealed = await sealPairResult(await importAesKey(rawKey), mac.publicKeyB64, {
      deviceId: 'dev-1', token: 'SECRET-TOKEN', relayBox: 'box',
    })
    expect(isSealedPairResult(sealed)).toBe(true)
    expect(JSON.stringify(sealed)).not.toContain('SECRET-TOKEN')
    const opened = await openPairResult(phone, sealed as unknown as Record<string, unknown>)
    expect(opened.result.token).toBe('SECRET-TOKEN')
    expect(opened.result.macPubKey).toBe(mac.publicKeyB64)
    const attacker = await generateEcdhKeyPair()
    await expect(openPairResult(attacker, sealed as unknown as Record<string, unknown>)).rejects.toThrow()
  })
  it('旧 Mac 明文结果兼容直读', async () => {
    const phone = await generateEcdhKeyPair()
    const mac = await generateEcdhKeyPair()
    const opened = await openPairResult(phone, { deviceId: 'd', token: 't', macPubKey: mac.publicKeyB64 })
    expect(opened.result.token).toBe('t')
    expect(opened.rawKey).toHaveLength(32)
  })
})

describe('SEC-03 设备证明不含令牌本体', () => {
  it('证明可验、绑载荷与时间窗、错令牌/过期不过', async () => {
    const token = 'device-token-xyz'
    const tokenHash = await sha256Hex(token)
    const payloadHash = await sha256Hex('iv.data')
    const ts = 1_700_000_000_000
    const proof = await deviceProof(token, 'dev-1', payloadHash, ts)
    expect(proof).not.toContain(token)
    expect(await verifyDeviceProof(tokenHash, 'dev-1', payloadHash, ts, proof, ts + 1000)).toBe(true)
    // 换载荷重放不过
    expect(await verifyDeviceProof(tokenHash, 'dev-1', await sha256Hex('other'), ts, proof, ts)).toBe(false)
    // 过期不过
    expect(await verifyDeviceProof(tokenHash, 'dev-1', payloadHash, ts, proof, ts + 121_000)).toBe(false)
    // 错设备不过
    expect(await verifyDeviceProof(tokenHash, 'dev-2', payloadHash, ts, proof, ts)).toBe(false)
  })
})

describe('SEC-08 私网明文判定', () => {
  it('RFC1918/Tailscale/回环可直连，公网与 Clash TUN 不可', () => {
    for (const h of ['192.168.1.20', '10.0.0.5', '172.16.0.5', '172.31.255.1', '100.64.0.1', '100.127.0.1', '127.0.0.1', 'localhost']) {
      expect(isPrivateDirectHost(h), h).toBe(true)
    }
    for (const h of ['8.8.8.8', '198.18.0.1', '172.32.0.1', '100.128.0.1', 'example.com']) {
      expect(isPrivateDirectHost(h), h).toBe(false)
    }
    expect(isPrivateLanHost('100.64.0.1')).toBe(false) // CGNAT 不绑 Wi-Fi
  })
  it('privateHttpIp 只认私网 http 字面量', () => {
    expect(privateHttpIp('http://192.168.1.20:18923/remote/ping')).toBe('192.168.1.20')
    expect(privateHttpIp('http://100.100.1.2:18923/')).toBe('100.100.1.2')
    expect(privateHttpIp('http://8.8.8.8/')).toBeNull()
    expect(privateHttpIp('https://192.168.1.20/')).toBeNull()
    expect(privateHttpIp('http://example.com/')).toBeNull()
  })
})

describe('源码口径（Rust/Android）', () => {
  const rust = readFileSync('desktop/src-tauri/src/lib.rs', 'utf8')
  it('SEC-03 远程监听不再绑 0.0.0.0，来源过滤私网', () => {
    expect(rust).not.toContain('TcpListener::bind(("0.0.0.0", port))')
    expect(rust).toContain('remote_is_private_ip(peer.ip())')
    expect(rust).toContain('remote_bind_addrs')
  })
  it('SEC-22 未鉴权 ping 不带 MAC，鉴权后才回', () => {
    const ping = rust.slice(rust.indexOf('path == "/remote/ping"'), rust.indexOf('path == "/remote/pair/request"'))
    expect(ping).toContain('remote_device_auth')
    expect(ping.indexOf('remote_device_auth')).toBeLessThan(ping.indexOf('body["macAddr"]'))
  })
  it('SEC-23 配对限速且不丢最旧', () => {
    expect(rust).toContain('pair_attempts')
    expect(rust).not.toContain('keys.len() - 32')
    expect(rust).toContain('statusSecretHash')
  })
  it('SEC-08 Android NSC 全局禁明文、插件私网校验', () => {
    const py = readFileSync('assets/inject-android-cleartext.py', 'utf8')
    expect(py).toContain('<base-config cleartextTrafficPermitted="false" />')
    expect(py).not.toContain('<base-config cleartextTrafficPermitted="true" />')
    const kt = readFileSync('plugins/acm-direct-http/android/src/main/java/com/aicube/directhttp/DirectHttpPlugin.kt', 'utf8')
    expect(kt).toContain('isPrivateDirect')
    expect(kt).toContain('rawHttpRequest')
  })
})
