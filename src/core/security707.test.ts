import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// v0.1.707 安全修复批6：SEC-10 写文件目录限制/open 收敛、SEC-09 远程
// 凭据加密、SEC-12 插件 Key 宿主代发、SEC-13 账号服务器 HTTPS、
// SEC-17 网关令牌加密、SEC-18 邮件缓存加密、SEC-24 MCP 首次确认+审计。

beforeAll(() => {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
  if (!(globalThis as unknown as Record<string, unknown>).localStorage) {
    const m = new Map<string, string>()
    ;(globalThis as unknown as Record<string, unknown>).localStorage = {
      getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
      setItem: (k: string, v: string) => { m.set(k, v) },
      removeItem: (k: string) => { m.delete(k) },
      clear: () => m.clear(),
      key: (i: number) => [...m.keys()][i] ?? null,
      get length() { return m.size },
    }
  }
})

import { createEncryptedJsonStore } from './encryptedLocal'
import { hydrateRemoteSelf, readRemoteSelf } from './remoteSelf'
import { saveRemoteHost, loadRemoteHost, type RemoteHostRecord } from './remoteAccess'
import { loadGatewayToken, saveGatewayToken } from './gateway'
import {
  validateAccountBaseUrl, setAccountBaseUrlOverride, getAccountBaseUrl,
  accountBaseUrlIssue, ACCOUNT_DEFAULT_BASE,
} from './accountServer'
import {
  PLUGIN_KEY_PLACEHOLDER, substitutePluginKey, scrubPluginKey, containsPluginKeyPlaceholder,
} from './pluginRuntime'
import { ensureMcpCommandApproved, isMcpCommandApproved, mcpCommandFingerprint, type McpServerConfig } from './mcp'
import { saveMailCache, loadMailCache, clearMailCaches, hydrateMailCaches } from './mail'
import { saveState } from './store'

beforeEach(() => { localStorage.clear() })

describe('SEC-09/17/18 加密本机存储：存量明文迁移、落盘只见密文', () => {
  it('存量明文同步可读，hydrate 后迁成 L1 密文且不含明文', async () => {
    localStorage.setItem('acm.test.enc', JSON.stringify({ secret: 'plain-secret-1' }))
    const store = createEncryptedJsonStore<{ secret: string }>('acm.test.enc', () => ({ secret: '' }))
    expect(store.load().secret).toBe('plain-secret-1')
    await store.hydrate()
    const raw = localStorage.getItem('acm.test.enc') ?? ''
    expect(raw.startsWith('L1.')).toBe(true)
    expect(raw).not.toContain('plain-secret-1')
    // 新实例（模拟重启）hydrate 后解回原文
    const store2 = createEncryptedJsonStore<{ secret: string }>('acm.test.enc', () => ({ secret: '' }))
    expect(store2.load().secret).toBe('')
    expect((await store2.hydrate()).secret).toBe('plain-secret-1')
  })

  it('save 落盘为密文，clear 连落盘一起清', async () => {
    const store = createEncryptedJsonStore<{ v: string }>('acm.test.enc2', () => ({ v: '' }))
    store.save({ v: 'top-secret-2' })
    await store.flush()
    const raw = localStorage.getItem('acm.test.enc2') ?? ''
    expect(raw.startsWith('L1.')).toBe(true)
    expect(raw).not.toContain('top-secret-2')
    store.clear()
    await store.flush()
    expect(localStorage.getItem('acm.test.enc2')).toBeNull()
  })

  it('随身桌面存量明文 fixedPwd 迁移加密且密码不变', async () => {
    localStorage.setItem('acm.remoteDesktop.self.v1', JSON.stringify({
      id: '123456789', fixedPwd: 'fixed-secret', randomPwd: 'rand-secret', mode: 'fixed',
    }))
    const self = await hydrateRemoteSelf()
    expect(self.fixedPwd).toBe('fixed-secret')
    expect(readRemoteSelf().id).toBe('123456789')
    await vi.waitFor(() => {
      const raw = localStorage.getItem('acm.remoteDesktop.self.v1') ?? ''
      expect(raw.startsWith('L1.')).toBe(true)
      expect(raw).not.toContain('fixed-secret')
    })
  })

  it('手机配对记录（含设备令牌）落盘为密文', async () => {
    const rec = {
      deviceId: 'dev-1', macName: 'Mac', token: 'device-token-secret', keyCipher: 'L1.x:y',
      lanAddr: '192.168.1.2', tailscaleAddr: '', relayBase: '', relayBox: 'box', port: 18923, pairedAt: 1,
    } as RemoteHostRecord
    saveRemoteHost(rec)
    expect(loadRemoteHost()?.deviceId).toBe('dev-1')
    await vi.waitFor(() => {
      const raw = localStorage.getItem('acm.remote.phone.v1') ?? ''
      expect(raw.startsWith('L1.')).toBe(true)
      expect(raw).not.toContain('device-token-secret')
    })
    saveRemoteHost(null)
  })

  it('网关令牌加密存专用键，状态落盘剔除明文令牌', async () => {
    saveGatewayToken('gateway-secret')
    expect(await loadGatewayToken()).toBe('gateway-secret')
    await vi.waitFor(() => {
      const raw = localStorage.getItem('acm.gateway.token.v1') ?? ''
      expect(raw.startsWith('L1.')).toBe(true)
      expect(raw).not.toContain('gateway-secret')
    })
    const ok = saveState({ settings: { gatewayToken: 'gateway-secret' } } as never)
    expect(ok).toBe(true)
    expect(localStorage.getItem('acm.state.v1') ?? '').not.toContain('gateway-secret')
    saveGatewayToken('')
  })

  it('邮件缓存加密落盘，clear 后内存与落盘都清', async () => {
    saveMailCache({
      acc1: {
        folders: [], caps: '', updatedAt: 1,
        messages: [{
          key: 'k1', uid: 1, folder: 'INBOX', from: 'a@b.c', to: '', subject: '邮件主题秘密',
          date: 1, snippet: '正文片段秘密', flags: [], hasAttach: false, size: 1, category: 'personal',
        } as never],
      },
    })
    expect(loadMailCache().acc1.messages).toHaveLength(1)
    await vi.waitFor(() => {
      const raw = localStorage.getItem('acm.mail.cache.v1') ?? ''
      expect(raw.startsWith('L1.')).toBe(true)
      expect(raw).not.toContain('邮件主题秘密')
    })
    await hydrateMailCaches()
    clearMailCaches()
    expect(loadMailCache()).toEqual({})
    await vi.waitFor(() => expect(localStorage.getItem('acm.mail.cache.v1')).toBeNull())
  })
})

describe('SEC-13 账号服务器地址：只 https、本机回环可 http', () => {
  it('https 合法并给出完整主机；空恢复默认', () => {
    const c = validateAccountBaseUrl('https://cube.example.com:8443/')
    expect(c.ok).toBe(true)
    expect(c.host).toBe('cube.example.com:8443')
    expect(c.url).toBe('https://cube.example.com:8443')
    expect(validateAccountBaseUrl('').url).toBe(ACCOUNT_DEFAULT_BASE)
  })

  it('非本机 http 拒绝保存并明示主机', () => {
    const c = validateAccountBaseUrl('http://192.168.1.10:26171')
    expect(c.ok).toBe(false)
    expect(c.error).toContain('192.168.1.10:26171')
    expect(() => setAccountBaseUrlOverride('http://example.com')).toThrow(/https/)
    expect(getAccountBaseUrl()).toBe(ACCOUNT_DEFAULT_BASE)
  })

  it('本机回环 http 可用（本地调试）', () => {
    expect(setAccountBaseUrlOverride('http://127.0.0.1:26171/')).toBe('http://127.0.0.1:26171')
    expect(setAccountBaseUrlOverride('')).toBe(ACCOUNT_DEFAULT_BASE)
  })

  it('带账号密码/查询串/非法 URL 拒绝', () => {
    expect(validateAccountBaseUrl('https://user:pwd@example.com').ok).toBe(false)
    expect(validateAccountBaseUrl('https://example.com/?x=1').ok).toBe(false)
    expect(validateAccountBaseUrl('不是地址').ok).toBe(false)
    expect(validateAccountBaseUrl('ftp://example.com').ok).toBe(false)
  })

  it('存量不合规地址回落默认并明示，不把令牌发往明文地址', () => {
    localStorage.setItem('acm.account.baseUrl.v1', 'http://evil.example.com')
    expect(getAccountBaseUrl()).toBe(ACCOUNT_DEFAULT_BASE)
    expect(accountBaseUrlIssue()).toContain('已回落默认')
  })
})

describe('SEC-12 插件 Key 宿主代发：插件只见占位符', () => {
  it('占位符替换与响应回显擦除', () => {
    expect(substitutePluginKey(`Bearer ${PLUGIN_KEY_PLACEHOLDER}`, 'sk-real')).toBe('Bearer sk-real')
    expect(scrubPluginKey('echo sk-real end', 'sk-real')).toBe(`echo ${PLUGIN_KEY_PLACEHOLDER} end`)
    expect(containsPluginKeyPlaceholder(`x${PLUGIN_KEY_PLACEHOLDER}y`)).toBe(true)
    expect(containsPluginKeyPlaceholder('plain')).toBe(false)
  })

  it('源码口径：进沙箱的是占位符不是真实 Key，安装页明示代发口径', () => {
    const runtime = readFileSync(join(process.cwd(), 'src/core/pluginRuntime.ts'), 'utf8')
    expect(runtime).toContain('apiKey: PLUGIN_KEY_PLACEHOLDER')
    expect(runtime).not.toContain('providerId, apiKey,')
    const view = readFileSync(join(process.cwd(), 'src/components/PluginsView.tsx'), 'utf8')
    expect(view).toContain('Key 本体不交给插件')
    expect(view).toContain('宿主代发')
  })
})

describe('SEC-24 MCP 首次启动确认', () => {
  const cfg: McpServerConfig = { id: 'm1', name: '测试', transport: 'stdio', command: 'npx', args: ['-y', 'pkg'] }

  it('首次未确认拒绝启动，确认后记住，改参数重新确认', async () => {
    expect(isMcpCommandApproved(cfg)).toBe(false)
    await expect(ensureMcpCommandApproved(cfg, async () => false)).rejects.toThrow(/未经确认/)
    expect(isMcpCommandApproved(cfg)).toBe(false)
    let asked = 0
    await ensureMcpCommandApproved(cfg, async () => { asked++; return true })
    expect(asked).toBe(1)
    expect(isMcpCommandApproved(cfg)).toBe(true)
    await ensureMcpCommandApproved(cfg, async () => { asked++; return true })
    expect(asked).toBe(1)
    const changed = { ...cfg, args: ['-y', 'other-pkg'] }
    expect(mcpCommandFingerprint(changed)).not.toBe(mcpCommandFingerprint(cfg))
    expect(isMcpCommandApproved(changed)).toBe(false)
  })

  it('http 型不走命令确认', async () => {
    await ensureMcpCommandApproved(
      { id: 'm2', name: '远程', transport: 'http', url: 'https://example.com/mcp' },
      async () => { throw new Error('不应弹窗') },
    )
  })
})

describe('SEC-10/24 Rust 源码口径', () => {
  const lib = readFileSync(join(process.cwd(), 'desktop/src-tauri/src/lib.rs'), 'utf8')

  it('四个文件命令都过目录白名单校验', () => {
    expect(lib.match(/checked_write_dir\(&dir\)/g)?.length).toBeGreaterThanOrEqual(4)
    expect(lib).toContain('fn dir_within_allowed')
    expect(lib).toContain('canonicalize')
  })

  it('登记入口只有系统选目录与 iCloud 固定目录，前端无登记命令', () => {
    expect(lib.match(/register_allowed_dir\(/g)?.length).toBeGreaterThanOrEqual(3)
    expect(lib).not.toContain('fn register_allowed_dir_cmd')
    expect(lib).not.toMatch(/generate_handler!\[[^\]]*register_allowed_dir/)
  })

  it('open_external_path 过收敛校验，MCP 启动写审计日志', () => {
    expect(lib).toContain('checked_open_path(&path)')
    expect(lib).toContain('fn mcp_audit_log')
    expect(lib).toContain('mcp_audit_log(&id, &command, &args)')
  })
})
