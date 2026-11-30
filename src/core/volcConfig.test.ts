import { describe, it, expect, beforeEach } from 'vitest'
import { webcrypto } from 'node:crypto'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })

class MemStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}
;(globalThis as any).localStorage = new MemStorage()

import {
  getVolcConfig, loadVolcConfig, saveVolcConfig, clearVolcConfig, hasRealtimeConfig, DEFAULT_VOLC_CONFIG,
} from './volcConfig'

/** 旧版 XOR 混淆的编码（复刻 v0.1.569 前的存量格式，用于迁移测试） */
function legacyObfuscate(s: string): string {
  const SALT = 'acm-volc-2026'
  let out = ''
  for (let i = 0; i < s.length; i++) out += String.fromCharCode(s.charCodeAt(i) ^ SALT.charCodeAt(i % SALT.length))
  return btoa(unescape(encodeURIComponent(out)))
}

describe('火山引擎语音配置', () => {
  beforeEach(() => clearVolcConfig())

  it('无配置时返回默认值', () => {
    expect(getVolcConfig()).toEqual(DEFAULT_VOLC_CONFIG)
    expect(hasRealtimeConfig()).toBe(false)
  })

  it('保存后 Token 走 L1 设备密钥密文存储，读取可还原', async () => {
    await saveVolcConfig({ ...DEFAULT_VOLC_CONFIG, appId: '123456', accessToken: 'secret-token-abc' })
    const raw = localStorage.getItem('acm.volc.config.v1')!
    expect(raw).not.toContain('secret-token-abc')
    expect(raw).toContain('accessTokenEnc')
    expect(JSON.parse(raw).accessTokenEnc.startsWith('L1.')).toBe(true)
    expect(getVolcConfig().accessToken).toBe('secret-token-abc')
    expect((await loadVolcConfig()).accessToken).toBe('secret-token-abc')
  })

  it('中英文混排 Token 往返正确', async () => {
    await saveVolcConfig({ ...DEFAULT_VOLC_CONFIG, appId: 'a', accessToken: '令牌-ABC-中文-123' })
    expect((await loadVolcConfig()).accessToken).toBe('令牌-ABC-中文-123')
  })

  it('有 APP ID + Token 时 hasRealtimeConfig 为真', async () => {
    expect(hasRealtimeConfig()).toBe(false)
    await saveVolcConfig({ ...DEFAULT_VOLC_CONFIG, appId: '123' })
    expect(hasRealtimeConfig()).toBe(false)
    await saveVolcConfig({ ...DEFAULT_VOLC_CONFIG, appId: '123', accessToken: 'tk' })
    expect(hasRealtimeConfig()).toBe(true)
  })

  it('清空后恢复默认', async () => {
    await saveVolcConfig({ ...DEFAULT_VOLC_CONFIG, appId: '123', accessToken: 'tk' })
    clearVolcConfig()
    expect(getVolcConfig()).toEqual(DEFAULT_VOLC_CONFIG)
  })

  it('旧 XOR 混淆存量首次异步读即解出并迁移为 L1 密文', async () => {
    localStorage.setItem('acm.volc.config.v1', JSON.stringify({
      appId: '123456', accessTokenEnc: legacyObfuscate('legacy-volc-token'),
      realtimeVoice: '', clonedSpeakerId: '', resourceId: 'volc.speech.dialog',
      wsUrl: 'wss://openspeech.bytedance.com/api/v3/realtime/dialog',
    }))
    const cfg = await loadVolcConfig()
    expect(cfg.accessToken).toBe('legacy-volc-token')
    expect(cfg.appId).toBe('123456')
    const stored = JSON.parse(localStorage.getItem('acm.volc.config.v1')!)
    expect(stored.accessTokenEnc.startsWith('L1.')).toBe(true)
    expect(stored.accessTokenEnc).not.toBe(legacyObfuscate('legacy-volc-token'))
    expect(getVolcConfig().accessToken).toBe('legacy-volc-token')
    expect(hasRealtimeConfig()).toBe(true)
  })
})
