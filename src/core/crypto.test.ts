import { describe, it, expect, beforeAll } from 'vitest'
import { webcrypto } from 'node:crypto'

// Node 环境 polyfill：WebCrypto + localStorage
beforeAll(async () => {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
  if (!(globalThis as any).localStorage) {
    const m = new Map<string, string>()
    ;(globalThis as any).localStorage = {
      getItem: (k: string) => m.has(k) ? m.get(k)! : null,
      setItem: (k: string, v: string) => { m.set(k, v) },
      removeItem: (k: string) => { m.delete(k) },
      clear: () => m.clear(),
    }
  }
})

const {
  fingerprint, isVaultInitialized, initVault, verifyVault, encryptSecret, decryptSecret,
  resetVault, changeMasterPassword, getVaultSyncMaterial, applyVaultSyncMaterial,
  saveBiometricPassword, getBiometricPassword, loadBiometricPassword, clearBiometricPassword,
  __resetBiometricCacheForTest, getVaultIterations, vaultNeedsIterationUpgrade, upgradeVaultIterations,
} = await import('./crypto')

describe('保险箱同步材料不含主密码凭据（安全回归）', () => {
  it('getVaultSyncMaterial 绝不返回可还原的主密码', async () => {
    resetVault()
    await saveBiometricPassword('super-secret-master-pwd')
    const mat = getVaultSyncMaterial()
    expect(mat.biometricPwd == null || mat.biometricPwd === '').toBe(true)
    expect(JSON.stringify(mat)).not.toContain('super-secret-master-pwd')
  })

  it('applyVaultSyncMaterial 忽略旧数据里的 biometricPwd，不还原到本机', () => {
    resetVault()
    applyVaultSyncMaterial({ salt: 's', verify: 'v', biometricPwd: 'obfuscated-old-pwd' })
    expect(getBiometricPassword()).toBeNull()
  })
})

describe('fingerprint', () => {
  it('短密钥打码', () => {
    expect(fingerprint('abc')).toBe('••••')
  })
  it('长密钥仅保留前四后四', () => {
    const f = fingerprint('sk-1234567890abcdef')
    expect(f.startsWith('sk-1')).toBe(true)
    expect(f.endsWith('cdef')).toBe(true)
    expect(f).toContain('····')
    expect(f).not.toContain('567890')
  })
})

describe('本地保险箱', () => {
  it('初始化后可校验主密码，错误密码被拒', async () => {
    resetVault()
    expect(isVaultInitialized()).toBe(false)
    await initVault('correct-password')
    expect(isVaultInitialized()).toBe(true)
    expect(await verifyVault('correct-password')).toBe(true)
    expect(await verifyVault('wrong-password')).toBe(false)
  })

  it('加密解密往返', async () => {
    resetVault()
    await initVault('mypassword12')
    const secret = 'sk-abcdefghijklmnop'
    const cipher = await encryptSecret(secret, 'mypassword12')
    expect(cipher).not.toContain(secret)
    expect(cipher.split(':')).toHaveLength(2)
    expect(await decryptSecret(cipher, 'mypassword12')).toBe(secret)
  })

  it('错误主密码解密失败', async () => {
    resetVault()
    await initVault('rightpass123')
    const cipher = await encryptSecret('secret-value', 'rightpass123')
    await expect(decryptSecret(cipher, 'wrongpass')).rejects.toThrow()
  })

  it('短主密码被拒绝', async () => {
    resetVault()
    await expect(initVault('123')).rejects.toThrow(/至少 12 位/)
  })

  it('重置后保险箱不可用', async () => {
    await initVault('abcdef991234')
    resetVault()
    expect(isVaultInitialized()).toBe(false)
    expect(await verifyVault('abcdef')).toBe(false)
  })
})

describe('changeMasterPassword', () => {
  it('修改密码后用新密码可解密，旧密码失效', async () => {
    resetVault()
    await initVault('oldpass81234')
    const cipher = await encryptSecret('sk-secret-value', 'oldpass81234')
    const [newCipher] = await changeMasterPassword('oldpass81234', 'newpass81234', [cipher])
    expect(await verifyVault('newpass81234')).toBe(true)
    expect(await verifyVault('oldpass81234')).toBe(false)
    expect(await decryptSecret(newCipher, 'newpass81234')).toBe('sk-secret-value')
    await expect(decryptSecret(newCipher, 'oldpass81234')).rejects.toThrow()
  })

  it('原密码错误时抛错且不改动保险箱', async () => {
    resetVault()
    await initVault('correctpass1')
    const cipher = await encryptSecret('secret', 'correctpass1')
    await expect(changeMasterPassword('wrongpass', 'newpassword1', [cipher])).rejects.toThrow(/原主密码错误/)
    // 保险箱仍可用原密码
    expect(await verifyVault('correctpass1')).toBe(true)
    expect(await decryptSecret(cipher, 'correctpass1')).toBe('secret')
  })

  it('新密码过短被拒绝', async () => {
    resetVault()
    await initVault('oldpass81234')
    await expect(changeMasterPassword('oldpass81234', '123', [])).rejects.toThrow(/至少 12 位/)
  })

  it('可批量重加密多条密钥', async () => {
    resetVault()
    await initVault('oldpass81234')
    const ciphers = await Promise.all(['key1', 'key2', 'key3'].map(k => encryptSecret(k, 'oldpass81234')))
    const renewed = await changeMasterPassword('oldpass81234', 'newpass81234', ciphers)
    const plains = await Promise.all(renewed.map(c => decryptSecret(c, 'newpass81234')))
    expect(plains).toEqual(['key1', 'key2', 'key3'])
  })
})

describe('指纹副本设备密钥加密（v0.1.569，审计 MEDIUM）', () => {
  const legacyObfuscate = (p: string) => btoa(unescape(encodeURIComponent(p)).split('').reverse().join(''))

  it('保存后落盘是 L1 密文（非旧混淆格式）、不含明文，载入可读回', async () => {
    resetVault()
    await saveBiometricPassword('master-pwd-569')
    const raw = localStorage.getItem('acm.vault.bioPwd')!
    expect(raw.startsWith('L1.')).toBe(true)
    expect(raw).not.toContain('master-pwd-569')
    expect(raw).not.toBe(legacyObfuscate('master-pwd-569'))
    __resetBiometricCacheForTest() // 模拟新进程：缓存清空，只能靠落盘密文
    expect(await loadBiometricPassword()).toBe('master-pwd-569')
    expect(getBiometricPassword()).toBe('master-pwd-569')
  })

  it('旧混淆存量首次载入即解出并迁移为 L1 密文', async () => {
    resetVault()
    localStorage.setItem('acm.vault.bioPwd', legacyObfuscate('legacy-master-pwd'))
    __resetBiometricCacheForTest()
    expect(await loadBiometricPassword()).toBe('legacy-master-pwd')
    const raw = localStorage.getItem('acm.vault.bioPwd')!
    expect(raw.startsWith('L1.')).toBe(true)
    __resetBiometricCacheForTest()
    expect(await loadBiometricPassword()).toBe('legacy-master-pwd')
  })

  it('旧混淆存量同步读也可解出', () => {
    resetVault()
    localStorage.setItem('acm.vault.bioPwd', legacyObfuscate('sync-legacy-pwd'))
    __resetBiometricCacheForTest()
    expect(getBiometricPassword()).toBe('sync-legacy-pwd')
  })

  it('坏值清除并返回未存', async () => {
    resetVault()
    localStorage.setItem('acm.vault.bioPwd', '!!!not-a-copy!!!')
    __resetBiometricCacheForTest()
    expect(await loadBiometricPassword()).toBeNull()
    expect(localStorage.getItem('acm.vault.bioPwd')).toBeNull()
  })

  it('清除后读不到副本', async () => {
    resetVault()
    await saveBiometricPassword('to-be-cleared')
    clearBiometricPassword()
    expect(getBiometricPassword()).toBeNull()
    expect(localStorage.getItem('acm.vault.bioPwd')).toBeNull()
  })
})

describe('PBKDF2 迭代次数（v0.1.569，审计 LOW）', () => {
  const b64 = (buf: ArrayBuffer | Uint8Array) => Buffer.from(buf instanceof Uint8Array ? buf : new Uint8Array(buf)).toString('base64')

  /** 手工造一个 210k 时代的老保险箱（2 段校验记录、无次数段） */
  async function seedLegacyVault(password: string): Promise<void> {
    const salt = webcrypto.getRandomValues(new Uint8Array(16))
    const baseKey = await webcrypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
    const key = await webcrypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: salt as BufferSource, iterations: 210_000, hash: 'SHA-256' },
      baseKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    )
    const iv = webcrypto.getRandomValues(new Uint8Array(12))
    const cipher = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, new TextEncoder().encode('acm-verify'))
    localStorage.setItem('acm.vault.salt', b64(salt))
    localStorage.setItem('acm.vault.verify', b64(iv) + ':' + b64(cipher))
  }

  it('新保险箱校验记录带 600k 次数段', async () => {
    resetVault()
    await initVault('fresh-password')
    const parts = localStorage.getItem('acm.vault.verify')!.split(':')
    expect(parts).toHaveLength(3)
    expect(parts[2]).toBe('600000')
    expect(getVaultIterations()).toBe(600_000)
    expect(vaultNeedsIterationUpgrade()).toBe(false)
  })

  it('210k 老保险箱按记录次数照常解锁与加解密', async () => {
    resetVault()
    await seedLegacyVault('legacy-password')
    expect(getVaultIterations()).toBe(210_000)
    expect(vaultNeedsIterationUpgrade()).toBe(true)
    expect(await verifyVault('legacy-password')).toBe(true)
    expect(await verifyVault('wrong-password')).toBe(false)
    const cipher = await encryptSecret('sk-legacy', 'legacy-password')
    expect(await decryptSecret(cipher, 'legacy-password')).toBe('sk-legacy')
  })

  it('解锁后升级到 600k：密文无感迁移、旧密文失效、密码不变', async () => {
    resetVault()
    await seedLegacyVault('upgrade-password')
    const cipher = await encryptSecret('sk-to-upgrade', 'upgrade-password')
    const renewed = await upgradeVaultIterations('upgrade-password', [cipher])
    expect(getVaultIterations()).toBe(600_000)
    expect(vaultNeedsIterationUpgrade()).toBe(false)
    expect(await verifyVault('upgrade-password')).toBe(true)
    expect(await decryptSecret(renewed[0], 'upgrade-password')).toBe('sk-to-upgrade')
    // 派生密钥已换代：旧密文不得再能解出（否则等于没升级）
    await expect(decryptSecret(cipher, 'upgrade-password')).rejects.toThrow()
    // 升级后新加密的密文照常可用
    const c2 = await encryptSecret('sk-after', 'upgrade-password')
    expect(await decryptSecret(c2, 'upgrade-password')).toBe('sk-after')
  })

  it('升级时密码错误抛错且保险箱保持 210k 原样', async () => {
    resetVault()
    await seedLegacyVault('keep-password')
    await expect(upgradeVaultIterations('wrong-password', [])).rejects.toThrow(/主密码错误/)
    expect(getVaultIterations()).toBe(210_000)
    expect(await verifyVault('keep-password')).toBe(true)
  })

  it('无密文的老保险箱也能升级（只重写校验记录）', async () => {
    resetVault()
    await seedLegacyVault('empty-password')
    const renewed = await upgradeVaultIterations('empty-password', [])
    expect(renewed).toEqual([])
    expect(getVaultIterations()).toBe(600_000)
    expect(await verifyVault('empty-password')).toBe(true)
  })
})
