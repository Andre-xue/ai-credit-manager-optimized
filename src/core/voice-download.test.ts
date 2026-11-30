import { describe, it, expect, beforeEach, vi } from 'vitest'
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

// 切断 ttsDirect 的重依赖链（本文件只测配置存储）
vi.mock('./ttsDirect', () => ({ ttsSynthesizeDirect: async () => '' }))

import {
  getTtsConfig, loadTtsConfig, saveTtsConfig, clearTtsConfig, hasTtsConfig, hasStoredTtsApiKey,
} from './voice-download'

const CONFIG_KEY = 'acm.tts.provider.config'

/** 旧版 XOR 混淆的编码（复刻 v0.1.569 前的存量格式，用于迁移测试） */
function legacyObfuscate(s: string): string {
  const SALT = 'acm-tts-2026'
  let out = ''
  for (let i = 0; i < s.length; i++) out += String.fromCharCode(s.charCodeAt(i) ^ SALT.charCodeAt(i % SALT.length))
  return btoa(unescape(encodeURIComponent(out)))
}

describe('TTS 供应商配置存储（v0.1.569 设备密钥加密）', () => {
  beforeEach(() => { localStorage.clear(); clearTtsConfig() })

  it('保存后 apiKey 走 L1 设备密钥密文，读回一致', async () => {
    await saveTtsConfig({ provider: 'aliyun', endpoint: '', mode: 'direct', apiKey: 'sk-aliyun-123' })
    const stored = JSON.parse(localStorage.getItem(CONFIG_KEY)!)
    expect(stored.apiKeyEnc.startsWith('L1.')).toBe(true)
    expect(JSON.stringify(stored)).not.toContain('sk-aliyun-123')
    expect((await loadTtsConfig()).apiKey).toBe('sk-aliyun-123')
    expect(getTtsConfig().apiKey).toBe('sk-aliyun-123')
    expect(hasTtsConfig()).toBe(true)
    expect(hasStoredTtsApiKey()).toBe(true)
  })

  it('旧 XOR 混淆存量首次异步读即解出并迁移为 L1 密文', async () => {
    localStorage.setItem(CONFIG_KEY, JSON.stringify({
      provider: 'aliyun', endpoint: '', mode: 'direct', apiKeyEnc: legacyObfuscate('sk-legacy-key'),
    }))
    const cfg = await loadTtsConfig()
    expect(cfg.apiKey).toBe('sk-legacy-key')
    const stored = JSON.parse(localStorage.getItem(CONFIG_KEY)!)
    expect(stored.apiKeyEnc.startsWith('L1.')).toBe(true)
    expect(stored.apiKeyEnc).not.toBe(legacyObfuscate('sk-legacy-key'))
    expect(getTtsConfig().apiKey).toBe('sk-legacy-key')
    expect(hasTtsConfig()).toBe(true)
  })

  it('清空后无 Key 在位', async () => {
    await saveTtsConfig({ provider: 'aliyun', endpoint: '', mode: 'direct', apiKey: 'sk-x' })
    clearTtsConfig()
    expect(hasStoredTtsApiKey()).toBe(false)
    expect((await loadTtsConfig()).apiKey ?? '').toBe('')
  })
})
