import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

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

import { keepUnlockedEnabled, migrateKeepUnlockedDefault } from './persistentUnlock'
import {
  MASTER_PASSWORD_MIN_LENGTH, assessMasterPasswordStrength,
  initVault, verifyVault, changeMasterPassword, resetVault,
} from './crypto'
import { resolveDeviceKeyMaterial, type DeviceKeyStoreDeps } from './deviceKey'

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
