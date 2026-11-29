import { beforeEach, describe, expect, it } from 'vitest'
import {
  createPairingSession, pairingConfirm, pairingReject, pairingStateAt, pairingTryCode,
  executeRemoteRequest, registerRemoteTaskHandlers, remoteAuthorize,
  generateEcdhKeyPair, deriveSharedKeyBytes, importAesKey, encryptEnvelope, decryptEnvelope,
  loadRemoteDevices, saveRemoteDevices, loadDispatchQueue, enqueueDispatch,
  PAIR_MAX_ATTEMPTS,
} from './remoteAccess'

class MemStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}
;(globalThis as unknown as { localStorage: MemStorage }).localStorage = new MemStorage()

const T0 = 1_700_000_000_000

describe('配对状态机（v0.1.543）', () => {
  it('码对了也只是 code-ok：没有 Mac 确认不算配对完成', () => {
    const s = createPairingSession('hash-good', T0)
    const r = pairingTryCode(s, 'hash-good', '我的手机', 'PUBKEY', T0 + 1000)
    expect(r.result).toBe('code-ok')
    expect(r.session.state).toBe('code-ok')
    expect(pairingStateAt(r.session, T0 + 2000)).toBe('code-ok') // 仍未 confirmed
    const confirmed = pairingConfirm(r.session, T0 + 3000)
    expect(confirmed.state).toBe('confirmed')
  })

  it('确认只能从 code-ok 态发生（没输对码不能直接确认）', () => {
    const s = createPairingSession('hash-good', T0)
    expect(pairingConfirm(s, T0 + 1000).state).toBe('waiting')
  })

  it('码过期：5 分钟后尝试一律 expired，确认也无效', () => {
    const s = createPairingSession('hash-good', T0)
    const late = T0 + 5 * 60_000 + 1
    expect(pairingStateAt(s, late)).toBe('expired')
    const r = pairingTryCode(s, 'hash-good', '手机', 'PK', late)
    expect(r.result).toBe('expired')
    const okFirst = pairingTryCode(s, 'hash-good', '手机', 'PK', T0 + 1000).session
    expect(pairingConfirm(okFirst, late).state).toBe('code-ok') // 过期后确认不生效（stateAt 派生为 expired）
    expect(pairingStateAt(okFirst, late)).toBe('expired')
  })

  it('输错 5 次锁定：前 4 次 bad-code，第 5 次 locked，之后对码也不接受', () => {
    let s = createPairingSession('hash-good', T0)
    for (let i = 1; i < PAIR_MAX_ATTEMPTS; i++) {
      const r = pairingTryCode(s, 'hash-bad', '手机', 'PK', T0 + i * 1000)
      expect(r.result).toBe('bad-code')
      s = r.session
      expect(s.attempts).toBe(i)
    }
    const fifth = pairingTryCode(s, 'hash-bad', '手机', 'PK', T0 + 5000)
    expect(fifth.result).toBe('locked')
    expect(fifth.session.state).toBe('locked')
    const after = pairingTryCode(fifth.session, 'hash-good', '手机', 'PK', T0 + 6000)
    expect(after.result).toBe('closed')
  })

  it('拒绝后会话关闭', () => {
    const s = pairingTryCode(createPairingSession('h', T0), 'h', '手机', 'PK', T0 + 1).session
    const rej = pairingReject(s)
    expect(rej.state).toBe('rejected')
    expect(pairingTryCode(rej, 'h', '手机', 'PK', T0 + 2).result).toBe('closed')
  })
})

describe('远程权限面（白名单之外一律拒）', () => {
  it('只允许六个动作', () => {
    for (const a of ['host.ping', 'task.list', 'task.result', 'task.create', 'task.approve', 'task.reject']) {
      expect(remoteAuthorize(a)).toBe(true)
    }
  })

  it('改设置 / 看 Key 明文 / 解锁保险箱 / 删任务等一律拒绝', () => {
    for (const a of ['settings.update', 'key.reveal', 'key.list', 'vault.unlock', 'task.delete', 'task.stop', 'shell.exec', '']) {
      expect(remoteAuthorize(a)).toBe(false)
    }
  })

  it('executeRemoteRequest 对越权动作直接回错误、不触达处理器', async () => {
    let touched = false
    registerRemoteTaskHandlers({
      list: async () => { touched = true; return [] },
      result: async () => { touched = true; return null },
      create: async () => { touched = true; return null },
      approve: async () => { touched = true; return null },
      reject: async () => { touched = true; return null },
    })
    const r = await executeRemoteRequest({ id: 'r1', action: 'key.reveal', payload: {} })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('不在远程允许范围内')
    expect(touched).toBe(false)
    registerRemoteTaskHandlers(null)
  })

  it('工作台未注册处理器时如实回错误（不假装成功）', async () => {
    registerRemoteTaskHandlers(null)
    const r = await executeRemoteRequest({ id: 'r2', action: 'task.list' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('未打开')
  })
})

describe('设备撤销（令牌失效的数据基础）', () => {
  beforeEach(() => { localStorage.clear() })

  it('撤销 = 设备记录删除，之后按 id 查不到、令牌哈希无处可验', () => {
    saveRemoteDevices([
      { id: 'dev-1', name: '手机 A', pairedAt: 1, tokenHash: 'h1', keyCipher: 'c1' },
      { id: 'dev-2', name: '手机 B', pairedAt: 2, tokenHash: 'h2', keyCipher: 'c2' },
    ])
    expect(loadRemoteDevices()).toHaveLength(2)
    saveRemoteDevices(loadRemoteDevices().filter(d => d.id !== 'dev-1'))
    const left = loadRemoteDevices()
    expect(left).toHaveLength(1)
    expect(left[0].id).toBe('dev-2')
    expect(left.find(d => d.id === 'dev-1')).toBeUndefined()
  })
})

describe('E2EE 信封（ECDH 派生 + AES-GCM 往返）', () => {
  it('双方派生同一密钥、密文可解且中转看不到明文', async () => {
    const a = await generateEcdhKeyPair()
    const b = await generateEcdhKeyPair()
    const ka = await deriveSharedKeyBytes(a.privateKey, b.publicKeyB64)
    const kb = await deriveSharedKeyBytes(b.privateKey, a.publicKeyB64)
    expect(Buffer.from(ka).toString('hex')).toBe(Buffer.from(kb).toString('hex'))
    const keyA = await importAesKey(ka)
    const keyB = await importAesKey(kb)
    const env = await encryptEnvelope(keyA, JSON.stringify({ action: 'task.create', text: '秘密任务' }))
    expect(env.data).not.toContain('秘密任务')
    const plain = await decryptEnvelope(keyB, env)
    expect(JSON.parse(plain).text).toBe('秘密任务')
  })

  it('错误密钥解不开（抛错）', async () => {
    const a = await generateEcdhKeyPair()
    const b = await generateEcdhKeyPair()
    const c = await generateEcdhKeyPair()
    const ka = await importAesKey(await deriveSharedKeyBytes(a.privateKey, b.publicKeyB64))
    const kc = await importAesKey(await deriveSharedKeyBytes(c.privateKey, b.publicKeyB64))
    const env = await encryptEnvelope(ka, 'hello')
    await expect(decryptEnvelope(kc, env)).rejects.toThrow()
  })
})

describe('手机离线派活队列', () => {
  beforeEach(() => { localStorage.clear() })

  it('入队后可读回、顺序保留', () => {
    enqueueDispatch('任务一')
    enqueueDispatch('任务二')
    const q = loadDispatchQueue()
    expect(q.map(x => x.text)).toEqual(['任务一', '任务二'])
  })
})
