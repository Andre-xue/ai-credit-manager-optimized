import { describe, expect, it, beforeAll } from 'vitest'
import { webcrypto } from 'node:crypto'

if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
}
const memStore = new Map<string, string>()
;(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => memStore.get(k) ?? null,
  setItem: (k: string, v: string) => { memStore.set(k, String(v)) },
  removeItem: (k: string) => { memStore.delete(k) },
  clear: () => memStore.clear(),
  key: (i: number) => [...memStore.keys()][i] ?? null,
  get length() { return memStore.size },
}

import { initVault } from './crypto'
import { encryptLocalSecret, decryptLocalSecret, isLocalCipher } from './deviceKey'
import { buildPoolSyncBundle, applyPoolSyncBundle, poolSyncStamp } from './poolSync'

const PWD = 'master-pwd-123'

beforeAll(async () => {
  await initVault(PWD)
})

describe('poolSync 平台账户加密同步包', () => {
  it('打包只含主密码密文、不含凭据明文；解包后本机设备密钥重加密可读回', async () => {
    const secret = JSON.stringify({ openid: 'oid-1', accessToken: 'tok-secret-xyz' })
    localStorage.setItem('acm.marvispool.v1', JSON.stringify([
      { id: 'mv-oid-1', label: 'Marvis 微信', cipher: await encryptLocalSecret(secret) },
    ]))
    localStorage.setItem('acm.pool.remarkName.v1', JSON.stringify({ 'marvis:mv-oid-1': '主号' }))
    const bundle = await buildPoolSyncBundle(PWD)
    expect(bundle.cipher).not.toContain('tok-secret-xyz')
    expect(bundle.cipher).not.toContain('oid-1')
    // 模拟另一台设备：本地没有这些账号
    localStorage.removeItem('acm.marvispool.v1')
    localStorage.removeItem('acm.pool.remarkName.v1')
    await applyPoolSyncBundle(bundle, PWD)
    const entries = JSON.parse(localStorage.getItem('acm.marvispool.v1') ?? '[]') as { cipher: string }[]
    expect(entries).toHaveLength(1)
    expect(isLocalCipher(entries[0].cipher)).toBe(true)
    expect(await decryptLocalSecret(entries[0].cipher)).toBe(secret)
    expect(JSON.parse(localStorage.getItem('acm.pool.remarkName.v1') ?? '{}')['marvis:mv-oid-1']).toBe('主号')
  })

  it('包里没有的存储键在接收端删除（删账号跨端传播）', async () => {
    localStorage.removeItem('acm.marvispool.v1')
    const bundle = await buildPoolSyncBundle(PWD)
    localStorage.setItem('acm.marvispool.v1', JSON.stringify([{ id: 'mv-old', cipher: 'x' }]))
    await applyPoolSyncBundle(bundle, PWD)
    expect(localStorage.getItem('acm.marvispool.v1')).toBeNull()
  })

  it('主密码不对解包抛错且本地不动', async () => {
    localStorage.setItem('acm.tokenpool.v1', JSON.stringify([{ id: 'keep' }]))
    const bundle = await buildPoolSyncBundle(PWD)
    await expect(applyPoolSyncBundle(bundle, 'wrong-pwd-999')).rejects.toThrow()
    expect(localStorage.getItem('acm.tokenpool.v1')).toContain('keep')
  })

  it('账号增删改变指纹', () => {
    const a = poolSyncStamp()
    localStorage.setItem('acm.mmpool.v1', JSON.stringify([{ id: 'mm-1' }]))
    expect(poolSyncStamp()).not.toBe(a)
    localStorage.removeItem('acm.mmpool.v1')
  })
})
