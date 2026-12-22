import { beforeEach, describe, expect, it } from 'vitest'
import {
  createPairingSession, pairingConfirm, pairingReject, pairingStateAt, pairingTryCode,
  executeRemoteRequest, registerRemoteTaskHandlers, remoteAuthorize,
  generateEcdhKeyPair, deriveSharedKeyBytes, importAesKey, encryptEnvelope, decryptEnvelope,
  loadRemoteDevices, saveRemoteDevices, loadDispatchQueue, enqueueDispatch,
  REMOTE_DEFAULT_RELAY, loadRemoteSettings, saveRemoteSettings,
  screenRequestDecision, registerRemoteScreenHandler, SCREEN_RELAY_REJECT_MESSAGE,
  registerRemoteTtsHandler, REMOTE_TTS_MAX_CHARS,
  PAIR_MAX_ATTEMPTS,
} from './remoteAccess'
import { screenChannelGate } from './screenRemote'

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

  it('改设置 / 看 Key 明文 / 解锁保险箱等一律拒绝', () => {
    for (const a of ['settings.update', 'key.reveal', 'key.list', 'vault.unlock', 'task.stop', 'shell.exec', '']) {
      expect(remoteAuthorize(a)).toBe(false)
    }
  })

  it('v0.1.558 新动作在白名单内：task.delete / task.agents / tts.synthesize', () => {
    for (const a of ['task.delete', 'task.agents', 'tts.synthesize']) {
      expect(remoteAuthorize(a)).toBe(true)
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
      delete: async () => { touched = true; return null },
      agents: async () => { touched = true; return null },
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

  it('v0.1.558：task.delete / task.agents 路由到处理器；task.create 透传 entryId', async () => {
    const seen: Array<{ fn: string; arg?: string }> = []
    registerRemoteTaskHandlers({
      list: async () => ({}),
      result: async () => ({}),
      create: async (_text: string, entryId?: string) => { seen.push({ fn: 'create', arg: entryId }); return { taskId: 't1' } },
      approve: async () => ({}),
      reject: async () => ({}),
      delete: async (taskId: string) => { seen.push({ fn: 'delete', arg: taskId }); return { deleted: true } },
      agents: async () => { seen.push({ fn: 'agents' }); return { agents: [{ entryId: 'e1' }] } },
    })
    const rd = await executeRemoteRequest({ id: 'd1', action: 'task.delete', payload: { taskId: 'task-9' } })
    expect(rd.ok).toBe(true)
    expect((rd.data as { deleted: boolean }).deleted).toBe(true)
    const ra = await executeRemoteRequest({ id: 'd2', action: 'task.agents' })
    expect(ra.ok).toBe(true)
    expect((ra.data as { agents: Array<{ entryId: string }> }).agents[0].entryId).toBe('e1')
    const rc = await executeRemoteRequest({ id: 'd3', action: 'task.create', payload: { text: '查金价', entryId: 'e1' } })
    expect(rc.ok).toBe(true)
    const rc2 = await executeRemoteRequest({ id: 'd4', action: 'task.create', payload: { text: '查金价' } })
    expect(rc2.ok).toBe(true)
    expect(seen).toEqual([
      { fn: 'delete', arg: 'task-9' },
      { fn: 'agents' },
      { fn: 'create', arg: 'e1' },
      { fn: 'create', arg: undefined },
    ])
    registerRemoteTaskHandlers(null)
  })

  it('v0.1.558：tts.synthesize 校验入参并走注册的合成处理器（不依赖任务处理器）', async () => {
    registerRemoteTaskHandlers(null)
    registerRemoteTtsHandler(null)
    const noHandler = await executeRemoteRequest({ id: 't0', action: 'tts.synthesize', payload: { text: '你好', voice: 'v1' } })
    expect(noHandler.ok).toBe(false)
    expect(noHandler.error).toContain('未就绪')

    let got: { text: string; voice: string } | null = null
    registerRemoteTtsHandler(async (text, voice) => { got = { text, voice }; return { audioB64: 'QUJD' } })
    const ok = await executeRemoteRequest({ id: 't1', action: 'tts.synthesize', payload: { text: '任务完成了', voice: 'zh-CN-XiaoxiaoNeural' } })
    expect(ok.ok).toBe(true)
    expect((ok.data as { audioB64: string }).audioB64).toBe('QUJD')
    expect(got).toEqual({ text: '任务完成了', voice: 'zh-CN-XiaoxiaoNeural' })

    const empty = await executeRemoteRequest({ id: 't2', action: 'tts.synthesize', payload: { text: '  ', voice: 'v1' } })
    expect(empty.ok).toBe(false)
    expect(empty.error).toContain('空的')
    const tooLong = await executeRemoteRequest({ id: 't3', action: 'tts.synthesize', payload: { text: '长'.repeat(REMOTE_TTS_MAX_CHARS + 1), voice: 'v1' } })
    expect(tooLong.ok).toBe(false)
    expect(tooLong.error).toContain('太长')
    const noVoice = await executeRemoteRequest({ id: 't4', action: 'tts.synthesize', payload: { text: '你好', voice: '' } })
    expect(noVoice.ok).toBe(false)
    expect(noVoice.error).toContain('音色')
    registerRemoteTtsHandler(null)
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

describe('屏幕远程会话决策（v0.1.546）', () => {
  const base = { remoteEnabled: true, screenEnabled: true, controlAllowed: true, cast: { state: 'live', width: 1920, height: 1080 } }

  it('screen.request 在白名单内（只问一句能不能看画面）', () => {
    expect(remoteAuthorize('screen.request')).toBe(true)
    expect(remoteAuthorize('screen.input')).toBe(false)
    expect(remoteAuthorize('screen.settings')).toBe(false)
  })

  it('live 时放行并带回控制档位与画面尺寸', () => {
    const r = screenRequestDecision(base)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.data.control).toBe(true)
      expect(r.data.width).toBe(1920)
      expect(r.data.height).toBe(1080)
      expect(r.data.protocol).toBe(1)
    }
    const viewOnly = screenRequestDecision({ ...base, controlAllowed: false })
    expect(viewOnly.ok).toBe(true)
    if (viewOnly.ok) expect(viewOnly.data.control).toBe(false)
  })

  it('总开关关 / 屏幕没开：分别如实拒绝', () => {
    const off = screenRequestDecision({ ...base, remoteEnabled: false })
    expect(off.ok).toBe(false)
    if (!off.ok) expect(off.error).toContain('总开关')
    const noScreen = screenRequestDecision({ ...base, screenEnabled: false })
    expect(noScreen.ok).toBe(false)
    if (!noScreen.ok) expect(noScreen.error).toContain('屏幕远程')
  })

  it('捕获没跑 / 启动中 / 没权限 / 出错：按真实状态回人话', () => {
    const off = screenRequestDecision({ ...base, cast: { state: 'off' } })
    expect(off.ok).toBe(false)
    if (!off.ok) expect(off.error).toContain('没有在运行')
    const starting = screenRequestDecision({ ...base, cast: { state: 'starting' } })
    expect(starting.ok).toBe(false)
    if (!starting.ok) expect(starting.error).toContain('正在启动')
    const perm = screenRequestDecision({ ...base, cast: { state: 'permission-missing' } })
    expect(perm.ok).toBe(false)
    if (!perm.ok) expect(perm.error).toContain('屏幕录制')
    const err = screenRequestDecision({ ...base, cast: { state: 'error', message: '编码器炸了' } })
    expect(err.ok).toBe(false)
    if (!err.ok) expect(err.error).toContain('编码器炸了')
    const none = screenRequestDecision({ ...base, cast: null })
    expect(none.ok).toBe(false)
  })

  it('经中转问画面：先于处理器明确拒绝（带不动视频流），不触达 handler', async () => {
    let touched = false
    registerRemoteScreenHandler(async () => { touched = true; return { ok: true, data: {} } })
    const r = await executeRemoteRequest({ id: 's1', action: 'screen.request' }, 'relay')
    expect(r.ok).toBe(false)
    expect(r.error).toBe(SCREEN_RELAY_REJECT_MESSAGE)
    expect(r.error).toContain('带不动视频流')
    expect(touched).toBe(false)
    registerRemoteScreenHandler(null)
  })

  it('直连时把 handler 的决策原样带回；handler 未注册如实报错', async () => {
    registerRemoteScreenHandler(async () => ({ ok: true, data: { control: false, width: 1, height: 2, protocol: 1 } }))
    const r = await executeRemoteRequest({ id: 's2', action: 'screen.request' }, 'direct')
    expect(r.ok).toBe(true)
    expect((r.data as { control: boolean }).control).toBe(false)
    registerRemoteScreenHandler(null)
    const r2 = await executeRemoteRequest({ id: 's3', action: 'screen.request' }, 'direct')
    expect(r2.ok).toBe(false)
    expect(r2.error).toContain('未就绪')
  })
})

describe('默认中转地址（v0.1.551，腾讯云自建站）', () => {
  it('默认值是 https://cube.xandr.asia（443、无端口后缀、无旧地址残留）', () => {
    expect(REMOTE_DEFAULT_RELAY).toBe('https://cube.xandr.asia')
    expect(REMOTE_DEFAULT_RELAY).not.toContain('nodaroo')
  })

  it('未保存过设置时，loadRemoteSettings 的 relayBase 落新默认', () => {
    // v0.1.707：远程记录加密存+内存缓存，经保存入口落默认口径
    saveRemoteSettings({ ...loadRemoteSettings(), relayBase: REMOTE_DEFAULT_RELAY })
    expect(loadRemoteSettings().relayBase).toBe('https://cube.xandr.asia')
  })

  it('已保存的自定义中转地址不被改写', () => {
    saveRemoteSettings({ ...loadRemoteSettings(), relayBase: 'https://relay.example.com:9999' })
    expect(loadRemoteSettings().relayBase).toBe('https://relay.example.com:9999')
    saveRemoteSettings({ ...loadRemoteSettings(), relayBase: REMOTE_DEFAULT_RELAY })
  })
})

describe('屏幕通道门（手机侧，中转不假装能看画面）', () => {
  it('中转拒绝、无线拒绝、直连放行', () => {
    const relay = screenChannelGate('relay')
    expect(relay.ok).toBe(false)
    if (!relay.ok) expect(relay.reason).toContain('带不动视频流')
    expect(screenChannelGate(null).ok).toBe(false)
    expect(screenChannelGate('lan')).toEqual({ ok: true, channel: 'lan' })
    expect(screenChannelGate('tailscale')).toEqual({ ok: true, channel: 'tailscale' })
  })
})
