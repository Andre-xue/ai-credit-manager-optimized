// v0.1.713 DUP-01/06/07 测试归并：原版本号测试文件（security705.test.ts、security707.test.ts）
// 按功能合并到本文件，断言原样保留（行为用例测行为、界面/源码守卫归并保留）。
import {
  validateAccountBaseUrl,
  setAccountBaseUrlOverride,
  getAccountBaseUrl,
  accountBaseUrlIssue,
  ACCOUNT_DEFAULT_BASE,
} from './accountServer'
import {
  MASTER_PASSWORD_MIN_LENGTH,
  assessMasterPasswordStrength,
  initVault,
  verifyVault,
  changeMasterPassword,
  resetVault,
} from './crypto'
import { resolveDeviceKeyMaterial, type DeviceKeyStoreDeps } from './deviceKey'
import { createEncryptedJsonStore } from './encryptedLocal'
import { loadGatewayToken, saveGatewayToken } from './gateway'
import { saveMailCache, loadMailCache, clearMailCaches, hydrateMailCaches } from './mail'
import {
  ensureMcpCommandApproved,
  isMcpCommandApproved,
  mcpCommandFingerprint,
  type McpServerConfig,
} from './mcp'
import { keepUnlockedEnabled, migrateKeepUnlockedDefault } from './persistentUnlock'
import {
  PLUGIN_KEY_PLACEHOLDER,
  substitutePluginKey,
  scrubPluginKey,
  containsPluginKeyPlaceholder,
} from './pluginRuntime'
import { saveRemoteHost, loadRemoteHost, type RemoteHostRecord } from './remoteAccess'
import { hydrateRemoteSelf, readRemoteSelf } from './remoteSelf'
import { saveState } from './store'
import { webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  vi,
} from 'vitest'

// ===== 合并自 security705.test.ts（断言不变）=====
{
// v0.1.705 安全修复批4：SEC-05 保持解锁默认关（新用户）/存量保留、
// SEC-06 设备密钥桌面文件化、SEC-14 敏感文件 0600/0700、
// SEC-21 旧混淆副本启动强制迁移、SEC-11 主密码新设最短 12 位+强度提示。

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




const PREF = 'acm.vault.keepUnlocked.v1'
const MARKER = 'acm.vault.keepUnlocked.migrated.v1'

beforeEach(() => { localStorage.clear() })

describe('SEC-05 保持解锁默认关：只影响新用户，存量不锁人', () => {
  it('新用户（无偏好、无保险箱、无托管副本）默认关', () => {
    expect(keepUnlockedEnabled()).toBe(false)
  })

  it('新用户迁移落默认关 + 迁移标记，重复迁移幂等', () => {
    expect(migrateKeepUnlockedDefault()).toBe(false)
    expect(localStorage.getItem(PREF)).toBe('0')
    expect(localStorage.getItem(MARKER)).toBe('1')
    expect(migrateKeepUnlockedDefault()).toBe(false)
    expect(keepUnlockedEnabled()).toBe(false)
  })

  it('存量在用（已建保险箱、无偏好记录）保留开启，迁移写 1 不锁人', () => {
    localStorage.setItem('acm.vault.verify', 'iv:cipher:600000')
    expect(keepUnlockedEnabled()).toBe(true)
    expect(migrateKeepUnlockedDefault()).toBe(true)
    expect(localStorage.getItem(PREF)).toBe('1')
    expect(localStorage.getItem(MARKER)).toBe('1')
  })

  it('存量在用（已有托管副本/原生绑定、无偏好）保留开启', () => {
    localStorage.setItem('acm.vault.keepAliveCopy.v1', 'L1.iv:cipher')
    expect(keepUnlockedEnabled()).toBe(true)
    localStorage.clear()
    localStorage.setItem('acm.vault.keepAliveBound', '1')
    expect(keepUnlockedEnabled()).toBe(true)
  })

  it('存量已明确设置原样保留：关的不被迁移打开、开的不被关', () => {
    localStorage.setItem('acm.vault.verify', 'iv:cipher:600000')
    localStorage.setItem(PREF, '0')
    expect(migrateKeepUnlockedDefault()).toBe(false)
    expect(localStorage.getItem(PREF)).toBe('0')
    localStorage.setItem(PREF, '1')
    localStorage.removeItem('acm.vault.verify')
    expect(migrateKeepUnlockedDefault()).toBe(true)
    expect(localStorage.getItem(PREF)).toBe('1')
  })

  it('新用户明确打开后开启（偏好 1 优先于无存量信号）', () => {
    migrateKeepUnlockedDefault()
    localStorage.setItem(PREF, '1')
    expect(keepUnlockedEnabled()).toBe(true)
  })
})

describe('SEC-11 主密码新设最短 12 位 + 强度提示，存量不锁', () => {
  it('最短长度为 12，11 位新设/改密被拒', async () => {
    expect(MASTER_PASSWORD_MIN_LENGTH).toBe(12)
    resetVault()
    await expect(initVault('12345678901')).rejects.toThrow(/至少 12 位/)
    await initVault('123456789012')
    await expect(changeMasterPassword('123456789012', 'short-new-1', [])).rejects.toThrow(/至少 12 位/)
  })

  it('强度评估：太短不可用、长混合更强、弱模式不给高分', () => {
    expect(assessMasterPasswordStrength('abc123').ok).toBe(false)
    expect(assessMasterPasswordStrength('abc123').label).toBe('太短')
    expect(assessMasterPasswordStrength('abcdefghijkl').ok).toBe(true)
    expect(assessMasterPasswordStrength('abcdefghijkl').score).toBe(1)
    expect(assessMasterPasswordStrength('Correct-Horse-Battery-9!').score).toBe(3)
    expect(assessMasterPasswordStrength('aaaaaaaaaaaaaaaaaaaa').score).toBeLessThan(2)
    expect(assessMasterPasswordStrength('short').hint).toContain('离线猜测')
  })

  it('存量短密码照常验证解锁（verify 无长度门，不锁存量）', async () => {
    // 手工造存量保险箱（8 位旧密码），验证路径不得因新规矩拒绝
    resetVault()
    const salt = webcrypto.getRandomValues(new Uint8Array(16))
    const baseKey = await webcrypto.subtle.importKey('raw', new TextEncoder().encode('legacy8x'), 'PBKDF2', false, ['deriveKey'])
    const key = await webcrypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: salt as BufferSource, iterations: 600_000, hash: 'SHA-256' },
      baseKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    )
    const iv = webcrypto.getRandomValues(new Uint8Array(12))
    const cipher = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, new TextEncoder().encode('acm-verify'))
    const b64 = (b: ArrayBuffer | Uint8Array) => Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString('base64')
    localStorage.setItem('acm.vault.salt', b64(salt))
    localStorage.setItem('acm.vault.verify', b64(iv) + ':' + b64(cipher) + ':600000')
    expect(await verifyVault('legacy8x')).toBe(true)
  })
})

describe('SEC-06 设备密钥桌面文件化解析', () => {
  const KEY_A = Buffer.alloc(32, 1).toString('base64')
  const KEY_B = Buffer.alloc(32, 2).toString('base64')
  function deps(over: Partial<DeviceKeyStoreDeps>): DeviceKeyStoreDeps & { file: string | null; local: string | null } {
    const s: DeviceKeyStoreDeps & { file: string | null; local: string | null } = {
      file: null as string | null,
      local: null as string | null,
      readFile: async () => s.file,
      writeFile: async (v: string) => { s.file = v },
      readLocal: () => s.local,
      writeLocal: (v: string) => { s.local = v },
      removeLocal: () => { s.local = null },
      generate: () => KEY_B,
      ...over,
    }
    return s
  }

  it('文件已有密钥：用文件密钥并删 localStorage 副本', async () => {
    const d = deps({}); d.file = KEY_A; d.local = KEY_B
    expect(await resolveDeviceKeyMaterial(d)).toBe(KEY_A)
    expect(d.local).toBeNull()
  })

  it('存量 localStorage 密钥原样迁入文件后删本地副本（密钥不变、存量密文照常解）', async () => {
    const d = deps({}); d.local = KEY_A
    expect(await resolveDeviceKeyMaterial(d)).toBe(KEY_A)
    expect(d.file).toBe(KEY_A)
    expect(d.local).toBeNull()
  })

  it('都没有才生成并写文件，不写 localStorage', async () => {
    const d = deps({})
    expect(await resolveDeviceKeyMaterial(d)).toBe(KEY_B)
    expect(d.file).toBe(KEY_B)
    expect(d.local).toBeNull()
  })

  it('文件读失败且无本地副本：抛错绝不生成新密钥（防存量密文永久解不开）', async () => {
    let generated = false
    const d = deps({
      readFile: async () => { throw new Error('io error') },
      generate: () => { generated = true; return KEY_B },
    })
    await expect(resolveDeviceKeyMaterial(d)).rejects.toThrow('io error')
    expect(generated).toBe(false)
  })

  it('文件读失败但有本地副本：回落本地副本继续可用', async () => {
    const d = deps({ readFile: async () => { throw new Error('io error') } })
    d.local = KEY_A
    expect(await resolveDeviceKeyMaterial(d)).toBe(KEY_A)
  })
})

describe('SEC-14/05/11 源码口径（权限、明示、文档区分）', () => {
  const root = join(__dirname, '..', '..')
  const rust = readFileSync(join(root, 'desktop/src-tauri/src/lib.rs'), 'utf8')
  const app = readFileSync(join(root, 'src/App.tsx'), 'utf8')
  const persistence = readFileSync(join(root, 'src/core/persistence.ts'), 'utf8')
  const readme = readFileSync(join(root, 'README.md'), 'utf8')

  it('Rust 敏感文件 0600、目录 0700、临时文件创建即收紧、Windows 降级明示', () => {
    expect(rust).toContain('from_mode(0o600)')
    expect(rust).toContain('from_mode(0o700)')
    expect(rust).toContain('opts.mode(0o600)')
    expect(rust).toContain('Windows 降级明示')
    expect(rust).toContain('"device-key" => "device-key.json"')
    expect(rust).toContain('persistence_backup_write')
  })

  it('persistence 镜像走 Rust 专用命令，不再 plugin-fs 直写', () => {
    expect(persistence).toContain("inv('persistence_backup_write'")
    expect(persistence).not.toContain('fs.writeTextFile')
  })

  it('界面明示保持解锁不等于主密码保护、默认关闭、完整备份含密文', () => {
    expect(app).toContain('保持解锁不等于主密码保护')
    expect(app).toContain('默认关闭，打开才生效')
    expect(app).toContain('完整备份含 Key 加密密文')
    expect(app).toContain('migrateKeepUnlockedDefault()')
    expect(app).toContain('assessMasterPasswordStrength')
  })

  it('README 区分完整备份（含密文）与普通导出（不含密钥材料）', () => {
    expect(readme).toContain('完整备份与云同步含 Key 密文')
    expect(readme).toContain('普通 CSV 导出不含密钥材料')
    expect(readme).not.toContain('所有格式都不含密钥')
    expect(readme).toContain('保持解锁不等于主密码保护')
  })
})
}

// ===== 合并自 security707.test.ts（断言不变）=====
{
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
}
