// v0.1.713 DUP-05 生物识别收敛行为测试：原生端只留 capgo 一套。
// 钉住：验证不回落设备 PIN（useFallback:false）、保险箱/云账号凭据走生物
// 门控存取（accessControl=BIOMETRY_ANY + getSecureCredentials，普通
// getCredentials 不弹窗绝不用于「读出即已验证」）、取消不二次弹窗、
// 条目失效回落「验证+本地副本」、类型中文名映射、单库依赖守卫。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const h = vi.hoisted(() => ({
  calls: [] as { method: string; opts?: unknown }[],
  isAvailableResult: { isAvailable: true, biometryType: 3 },
  verifyError: null as unknown,
  secureCreds: null as { username: string; password: string } | null,
  secureError: null as unknown,
  setError: null as unknown,
}))

vi.mock('@capgo/capacitor-native-biometric', () => ({
  NativeBiometric: {
    isAvailable: async (opts?: unknown) => { h.calls.push({ method: 'isAvailable', opts }); return h.isAvailableResult },
    verifyIdentity: async (opts?: unknown) => { h.calls.push({ method: 'verifyIdentity', opts }); if (h.verifyError) throw h.verifyError },
    setCredentials: async (opts?: unknown) => { h.calls.push({ method: 'setCredentials', opts }); if (h.setError) throw h.setError },
    getSecureCredentials: async (opts?: unknown) => {
      h.calls.push({ method: 'getSecureCredentials', opts })
      if (h.secureError) throw h.secureError
      return h.secureCreds
    },
    getCredentials: async (opts?: unknown) => { h.calls.push({ method: 'getCredentials', opts }); return { username: 'x', password: 'plain-must-not-be-used' } },
    deleteCredentials: async (opts?: unknown) => { h.calls.push({ method: 'deleteCredentials', opts }) },
  },
}))

import { biometricAvailable, biometricAuth, biometricLabel, biometryLabelForType } from './openExternal'
import {
  bindVaultPasswordNative, readVaultPasswordNative, resolveBiometricVaultPassword,
  bindBiometricCredentials, readBiometricCredentials, vaultPasswordNativeBound,
} from './biometric'
import { saveBiometricPassword, clearBiometricPassword, __resetBiometricCacheForTest } from './crypto'

const g = globalThis as unknown as Record<string, unknown>
function setNative(on: boolean) {
  if (on) g.window = { Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' } }
  else delete g.window
}
if (!g.localStorage) {
  const m = new Map<string, string>()
  g.localStorage = {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => { m.set(k, v) },
    removeItem: (k: string) => { m.delete(k) },
    clear: () => m.clear(),
  }
}
const ls = () => g.localStorage as { clear(): void; setItem(k: string, v: string): void }

beforeEach(() => {
  h.calls = []
  h.isAvailableResult = { isAvailable: true, biometryType: 3 }
  h.verifyError = null; h.secureCreds = null; h.secureError = null; h.setError = null
  ls().clear(); clearBiometricPassword(); __resetBiometricCacheForTest()
  setNative(true)
})
afterEach(() => setNative(false))

describe('713 单库收敛守卫', () => {
  it('根与安卓依赖都只有 capgo、无 aparajita；capgo 在安卓依赖里（原生插件进 APK）', () => {
    const root = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    const android = JSON.parse(readFileSync(join(process.cwd(), 'android/package.json'), 'utf8'))
    expect(root.dependencies['@capgo/capacitor-native-biometric']).toBeTruthy()
    expect(root.dependencies['@aparajita/capacitor-biometric-auth']).toBeUndefined()
    expect(android.dependencies['@capgo/capacitor-native-biometric']).toBeTruthy()
    expect(android.dependencies['@aparajita/capacitor-biometric-auth']).toBeUndefined()
  })
  it('源码不再 import aparajita', () => {
    for (const f of ['src/core/openExternal.ts', 'src/core/biometric.ts', 'src/core/persistentUnlock.ts']) {
      expect(readFileSync(join(process.cwd(), f), 'utf8')).not.toContain("from '@aparajita")
      expect(readFileSync(join(process.cwd(), f), 'utf8')).not.toContain("import('@aparajita")
    }
  })
})

describe('713 验证与可用性（capgo）', () => {
  it('biometricAvailable 走 isAvailable 且 useFallback:false（设备 PIN 不算可用）', async () => {
    expect(await biometricAvailable()).toBe(true)
    expect(h.calls).toEqual([{ method: 'isAvailable', opts: { useFallback: false } }])
    h.isAvailableResult = { isAvailable: false, biometryType: 0 }
    expect(await biometricAvailable()).toBe(false)
  })
  it('biometricAuth 走 verifyIdentity：标题=reason、取消文案、永不回落设备凭据', async () => {
    expect(await biometricAuth('验证身份以清空全部业务数据')).toBe(true)
    expect(h.calls).toEqual([{
      method: 'verifyIdentity',
      opts: { title: '验证身份以清空全部业务数据', negativeButtonText: '取消', useFallback: false },
    }])
    h.verifyError = Object.assign(new Error('cancel'), { code: '16' })
    expect(await biometricAuth()).toBe(false)
  })
  it('类型中文名映射（含 MULTIPLE）', async () => {
    expect(biometryLabelForType(2)).toBe('人脸')
    expect(biometryLabelForType(4)).toBe('人脸')
    expect(biometryLabelForType(1)).toBe('指纹')
    expect(biometryLabelForType(3)).toBe('指纹')
    expect(biometryLabelForType(5)).toBe('虹膜')
    expect(biometryLabelForType(6)).toBe('指纹/人脸')
    expect(biometryLabelForType(0)).toBe('生物识别')
    expect(biometryLabelForType(7)).toBe('生物识别')
    h.isAvailableResult = { isAvailable: true, biometryType: 4 }
    expect(await biometricLabel()).toBe('人脸')
  })
  it('非原生端：可用性 false、验证 false、标签触控 ID，不碰插件', async () => {
    setNative(false)
    expect(await biometricAvailable()).toBe(false)
    expect(await biometricAuth()).toBe(false)
    expect(await biometricLabel()).toBe('触控 ID')
    expect(h.calls).toEqual([])
  })
})

describe('713 保险箱凭据生物门控', () => {
  it('绑定用 accessControl=BIOMETRY_ANY(2) 存，成功才打已绑定标记', async () => {
    expect(await bindVaultPasswordNative('master-pwd-123')).toBe(true)
    expect(vaultPasswordNativeBound()).toBe(true)
    const set = h.calls.find(c => c.method === 'setCredentials')
    expect(set?.opts).toMatchObject({ username: 'master', server: 'acm.vault.master', accessControl: 2 })
  })
  it('绑定失败（弱生物识别不支持门控等）不打标记、返回 false', async () => {
    h.setError = new Error('no strong biometry')
    expect(await bindVaultPasswordNative('master-pwd-123')).toBe(false)
    expect(vaultPasswordNativeBound()).toBe(false)
  })
  it('读取走 getSecureCredentials（弹窗绑定），绝不走无弹窗的 getCredentials', async () => {
    await bindVaultPasswordNative('master-pwd-123')
    h.calls = []
    h.secureCreds = { username: 'master', password: 'master-pwd-123' }
    expect(await readVaultPasswordNative()).toBe('master-pwd-123')
    expect(h.calls.map(c => c.method)).toEqual(['getSecureCredentials'])
  })
  it('未绑定不弹窗直接 null', async () => {
    expect(await readVaultPasswordNative()).toBeNull()
    expect(h.calls).toEqual([])
  })
  it('云账号凭据同样门控存取', async () => {
    expect(await bindBiometricCredentials('user@example.com', 'cloud-pwd')).toBe(true)
    expect(h.calls.find(c => c.method === 'setCredentials')?.opts)
      .toMatchObject({ server: 'acm.cloud.account', accessControl: 2 })
    h.secureCreds = { username: 'user@example.com', password: 'cloud-pwd' }
    expect(await readBiometricCredentials()).toEqual({ username: 'user@example.com', password: 'cloud-pwd' })
    expect(h.calls.some(c => c.method === 'getCredentials')).toBe(false)
  })
})

describe('713 resolveBiometricVaultPassword 编排', () => {
  it('钥匙串读出即返回，不再二次验证', async () => {
    await bindVaultPasswordNative('master-pwd-123')
    h.calls = []
    h.secureCreds = { username: 'master', password: 'master-pwd-123' }
    expect(await resolveBiometricVaultPassword('验证身份以解锁保险箱')).toBe('master-pwd-123')
    expect(h.calls.map(c => c.method)).toEqual(['getSecureCredentials'])
  })
  it('用户取消（code 16）直接 null，不二次弹窗', async () => {
    await bindVaultPasswordNative('master-pwd-123')
    await saveBiometricPassword('local-copy-pwd')
    h.calls = []
    h.secureError = Object.assign(new Error('user cancel'), { code: '16' })
    expect(await resolveBiometricVaultPassword('验证身份以解锁保险箱')).toBeNull()
    expect(h.calls.map(c => c.method)).toEqual(['getSecureCredentials'])
  })
  it('条目失效（code 21 无受保护凭据）回落验证+本地副本', async () => {
    await bindVaultPasswordNative('master-pwd-123')
    await saveBiometricPassword('local-copy-pwd')
    h.calls = []
    h.secureError = Object.assign(new Error('No protected credentials found'), { code: '21' })
    expect(await resolveBiometricVaultPassword('验证身份以解锁保险箱')).toBe('local-copy-pwd')
    expect(h.calls.map(c => c.method)).toEqual(['getSecureCredentials', 'verifyIdentity'])
  })
  it('未绑定原生条目：验证通过后走本地副本（旧安卓实际路径不回归）', async () => {
    await saveBiometricPassword('local-copy-pwd')
    expect(await resolveBiometricVaultPassword('验证身份以解锁保险箱')).toBe('local-copy-pwd')
    expect(h.calls.map(c => c.method)).toEqual(['verifyIdentity'])
  })
  it('验证不通过返回 null', async () => {
    await saveBiometricPassword('local-copy-pwd')
    h.verifyError = Object.assign(new Error('fail'), { code: '10' })
    expect(await resolveBiometricVaultPassword('验证身份以解锁保险箱')).toBeNull()
  })
})
