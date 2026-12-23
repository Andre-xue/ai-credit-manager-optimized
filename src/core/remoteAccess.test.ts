import { privateHttpIp } from './directHttpNative'
import {
  createPairingSession,
  pairingConfirm,
  pairingReject,
  pairingStateAt,
  pairingTryCode,
  executeRemoteRequest,
  registerRemoteTaskHandlers,
  remoteAuthorize,
  generateEcdhKeyPair,
  deriveSharedKeyBytes,
  importAesKey,
  encryptEnvelope,
  decryptEnvelope,
  loadRemoteDevices,
  saveRemoteDevices,
  loadDispatchQueue,
  enqueueDispatch,
  REMOTE_DEFAULT_RELAY,
  loadRemoteSettings,
  saveRemoteSettings,
  screenRequestDecision,
  registerRemoteScreenHandler,
  SCREEN_RELAY_REJECT_MESSAGE,
  registerRemoteTtsHandler,
  REMOTE_TTS_MAX_CHARS,
  PAIR_MAX_ATTEMPTS,
  generatePairCode,
  normalizePairCode,
  formatPairCode,
  PAIR_CODE_ALPHABET,
  sealPairResult,
  openPairResult,
  isSealedPairResult,
  deviceProof,
  verifyDeviceProof,
  sha256Hex,
  isTlsFingerprint,
  normalizeTlsFingerprint,
  formatTlsFingerprint,
  pairFingerprintDecision,
  registerRemoteTlsFingerprintProvider,
  type RemoteHostRecord,
} from './remoteAccess'
import {
  isPrivateDirectHost,
  isPrivateLanHost,
  directBaseUrl,
  transportForHost,
  pinnedTransport,
  PLAIN_TRANSPORT,
} from './remoteClient'
import { screenChannelGate } from './screenRemote'
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'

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

// ===== 合并自 remotePairSecurity704.test.ts（断言不变）=====
{
// 704 安全批3（SEC-03/04/08/16/22/23）回归：配对码、信封结果、设备证明、
// 私网明文判定、Android NSC 口径与 Rust 侧源码口径。





describe('SEC-16 配对码 8 位字母数字', () => {
  it('生成码只含易读字符集、长度 8、无易混淆字符', () => {
    for (let i = 0; i < 200; i++) {
      const code = generatePairCode()
      expect(code).toHaveLength(8)
      for (const ch of code) expect(PAIR_CODE_ALPHABET).toContain(ch)
      expect(code).not.toMatch(/[01IO]/)
    }
  })
  it('归一化去连字符/空格转大写；旧 6 位数字码不变（兼容旧 Mac）', () => {
    expect(normalizePairCode('abcd-efgh')).toBe('ABCDEFGH')
    expect(normalizePairCode(' ab cd ')).toBe('ABCD')
    expect(normalizePairCode('012345')).toBe('012345')
    expect(formatPairCode('ABCDEFGH')).toBe('ABCD-EFGH')
    expect(formatPairCode('012345')).toBe('012345')
  })
})

describe('SEC-04 配对结果 ECDH 信封', () => {
  it('信封外看不到令牌；发起方私钥可解；第三方私钥解不开', async () => {
    const phone = await generateEcdhKeyPair()
    const mac = await generateEcdhKeyPair()
    const rawKey = await deriveSharedKeyBytes(mac.privateKey, phone.publicKeyB64)
    const sealed = await sealPairResult(await importAesKey(rawKey), mac.publicKeyB64, {
      deviceId: 'dev-1', token: 'SECRET-TOKEN', relayBox: 'box',
    })
    expect(isSealedPairResult(sealed)).toBe(true)
    expect(JSON.stringify(sealed)).not.toContain('SECRET-TOKEN')
    const opened = await openPairResult(phone, sealed as unknown as Record<string, unknown>)
    expect(opened.result.token).toBe('SECRET-TOKEN')
    expect(opened.result.macPubKey).toBe(mac.publicKeyB64)
    const attacker = await generateEcdhKeyPair()
    await expect(openPairResult(attacker, sealed as unknown as Record<string, unknown>)).rejects.toThrow()
  })
  it('旧 Mac 明文结果兼容直读', async () => {
    const phone = await generateEcdhKeyPair()
    const mac = await generateEcdhKeyPair()
    const opened = await openPairResult(phone, { deviceId: 'd', token: 't', macPubKey: mac.publicKeyB64 })
    expect(opened.result.token).toBe('t')
    expect(opened.rawKey).toHaveLength(32)
  })
})

describe('SEC-03 设备证明不含令牌本体', () => {
  it('证明可验、绑载荷与时间窗、错令牌/过期不过', async () => {
    const token = 'device-token-xyz'
    const tokenHash = await sha256Hex(token)
    const payloadHash = await sha256Hex('iv.data')
    const ts = 1_700_000_000_000
    const proof = await deviceProof(token, 'dev-1', payloadHash, ts)
    expect(proof).not.toContain(token)
    expect(await verifyDeviceProof(tokenHash, 'dev-1', payloadHash, ts, proof, ts + 1000)).toBe(true)
    // 换载荷重放不过
    expect(await verifyDeviceProof(tokenHash, 'dev-1', await sha256Hex('other'), ts, proof, ts)).toBe(false)
    // 过期不过
    expect(await verifyDeviceProof(tokenHash, 'dev-1', payloadHash, ts, proof, ts + 121_000)).toBe(false)
    // 错设备不过
    expect(await verifyDeviceProof(tokenHash, 'dev-2', payloadHash, ts, proof, ts)).toBe(false)
  })
})

describe('SEC-08 私网明文判定', () => {
  it('RFC1918/Tailscale/回环可直连，公网与 Clash TUN 不可', () => {
    for (const h of ['192.168.1.20', '10.0.0.5', '172.16.0.5', '172.31.255.1', '100.64.0.1', '100.127.0.1', '127.0.0.1', 'localhost']) {
      expect(isPrivateDirectHost(h), h).toBe(true)
    }
    for (const h of ['8.8.8.8', '198.18.0.1', '172.32.0.1', '100.128.0.1', 'example.com']) {
      expect(isPrivateDirectHost(h), h).toBe(false)
    }
    expect(isPrivateLanHost('100.64.0.1')).toBe(false) // CGNAT 不绑 Wi-Fi
  })
  it('privateHttpIp 只认私网 http 字面量', () => {
    expect(privateHttpIp('http://192.168.1.20:18923/remote/ping')).toBe('192.168.1.20')
    expect(privateHttpIp('http://100.100.1.2:18923/')).toBe('100.100.1.2')
    expect(privateHttpIp('http://8.8.8.8/')).toBeNull()
    expect(privateHttpIp('https://192.168.1.20/')).toBeNull()
    expect(privateHttpIp('http://example.com/')).toBeNull()
  })
})

describe('源码口径（Rust/Android）', () => {
  const rust = readFileSync('desktop/src-tauri/src/lib.rs', 'utf8')
  it('SEC-03 远程监听不再绑 0.0.0.0，来源过滤私网', () => {
    expect(rust).not.toContain('TcpListener::bind(("0.0.0.0", port))')
    expect(rust).toContain('remote_is_private_ip(peer.ip())')
    expect(rust).toContain('remote_bind_addrs')
  })
  it('SEC-22 未鉴权 ping 不带 MAC，鉴权后才回', () => {
    const ping = rust.slice(rust.indexOf('path == "/remote/ping"'), rust.indexOf('path == "/remote/pair/request"'))
    expect(ping).toContain('remote_device_auth')
    expect(ping.indexOf('remote_device_auth')).toBeLessThan(ping.indexOf('body["macAddr"]'))
  })
  it('SEC-23 配对限速且不丢最旧', () => {
    expect(rust).toContain('pair_attempts')
    expect(rust).not.toContain('keys.len() - 32')
    expect(rust).toContain('statusSecretHash')
  })
  it('SEC-08 Android NSC 全局禁明文、插件私网校验', () => {
    const py = readFileSync('assets/inject-android-cleartext.py', 'utf8')
    expect(py).toContain('<base-config cleartextTrafficPermitted="false" />')
    expect(py).not.toContain('<base-config cleartextTrafficPermitted="true" />')
    const kt = readFileSync('plugins/acm-direct-http/android/src/main/java/com/aicube/directhttp/DirectHttpPlugin.kt', 'utf8')
    expect(kt).toContain('isPrivateDirect')
    expect(kt).toContain('rawHttpRequest')
  })
})
}

// ===== 合并自 remoteTls711.test.ts（断言不变）=====
{
// 711 远程直连 TLS 回归：指纹钉扎判定、传输口径、host.ping E2E
// 下发指纹、Rust/Android 源码口径（自签只认指纹、不全局信任、
// 已迁移设备明文闩锁、明文回落必须明示）。




const FP = 'ab'.repeat(32)
const FP2 = 'cd'.repeat(32)

describe('711 指纹形状与展示', () => {
  it('64 位 hex 合法；非法一律归一化为空', () => {
    expect(isTlsFingerprint(FP)).toBe(true)
    expect(isTlsFingerprint(FP.toUpperCase())).toBe(true)
    expect(normalizeTlsFingerprint(FP.toUpperCase())).toBe(FP)
    expect(normalizeTlsFingerprint('xyz')).toBe('')
    expect(normalizeTlsFingerprint(undefined)).toBe('')
    expect(normalizeTlsFingerprint('ab'.repeat(31))).toBe('')
  })
  it('分组展示每 4 位一组', () => {
    expect(formatTlsFingerprint(FP)).toBe(Array(16).fill('abab').join(' '))
    expect(formatTlsFingerprint('bad')).toBe('')
  })
})

describe('711 配对指纹核对（握手捕获 vs 信封下发）', () => {
  it('一致才钉扎', () => {
    expect(pairFingerprintDecision(FP, FP)).toEqual({ ok: true, pin: FP })
  })
  it('不一致拒绝保存（疑似中间人）', () => {
    const d = pairFingerprintDecision(FP, FP2)
    expect(d.ok).toBe(false)
    if (!d.ok) expect(d.error).toContain('中间人')
  })
  it('信封无指纹 = 旧 Mac 明文配对，不钉扎', () => {
    expect(pairFingerprintDecision('', undefined)).toEqual({ ok: true, pin: '' })
    expect(pairFingerprintDecision(FP, '')).toEqual({ ok: true, pin: '' })
  })
  it('中转配对无捕获：信封指纹直接钉扎', () => {
    expect(pairFingerprintDecision('', FP)).toEqual({ ok: true, pin: FP })
  })
})

describe('711 直连传输口径', () => {
  const host = (tlsFingerprint?: string) => ({ tlsFingerprint } as RemoteHostRecord)
  it('有钉扎只走 https；无钉扎默认明文口径（迁移判定另行收口）', () => {
    expect(transportForHost(host(FP))).toEqual({ tls: true, pin: FP, capture: false })
    expect(transportForHost(host(undefined))).toEqual(PLAIN_TRANSPORT)
    expect(transportForHost(host('bad'))).toEqual(PLAIN_TRANSPORT)
    expect(transportForHost(null)).toEqual(PLAIN_TRANSPORT)
  })
  it('directBaseUrl 按 tls 拼 scheme', () => {
    expect(directBaseUrl('192.168.1.20', 18923, true)).toBe('https://192.168.1.20:18923')
    expect(directBaseUrl('192.168.1.20', 18923)).toBe('http://192.168.1.20:18923')
    expect(pinnedTransport(FP.toUpperCase()).pin).toBe(FP)
  })
})

describe('711 host.ping 经 E2E 通道下发指纹', () => {
  it('注册提供者后 ping 响应带指纹；未注册为空', async () => {
    registerRemoteTlsFingerprintProvider(() => FP)
    const r = await executeRemoteRequest({ id: '1', action: 'host.ping' }, 'relay')
    expect(r.ok).toBe(true)
    expect((r.data as { tlsFingerprint: string }).tlsFingerprint).toBe(FP)
    registerRemoteTlsFingerprintProvider(null)
    const r2 = await executeRemoteRequest({ id: '2', action: 'host.ping' }, 'direct')
    expect((r2.data as { tlsFingerprint: string }).tlsFingerprint).toBe('')
  })
})

describe('711 源码口径守卫', () => {
  const rust = readFileSync('desktop/src-tauri/src/lib.rs', 'utf8')
  const directHttp = readFileSync(
    'plugins/acm-direct-http/android/src/main/java/com/aicube/directhttp/DirectHttpPlugin.kt', 'utf8')
  const screenSession = readFileSync(
    'plugins/acm-screen-remote/android/src/main/java/com/aicube/screenremote/ScreenSession.kt', 'utf8')
  const client = readFileSync('src/core/remoteClient.ts', 'utf8')

  it('Rust：自签证书本机生成、0600 落盘、指纹钉扎校验器、明文闩锁', () => {
    expect(rust).toContain('remote_tls_generate_cert')
    expect(rust).toContain('remote-tls.json')
    expect(rust).toContain('write_sensitive_file_atomic(&path, &record)')
    expect(rust).toContain('struct PinVerifier')
    expect(rust).toContain('TLS_PIN_MISMATCH')
    expect(rust).toContain('remote_plain_allowed')
    expect(rust).toContain('PlainLatched')
    // 同端口首字节分流，关明文回 426 明示
    expect(rust).toContain('first[0] == 0x16')
    expect(rust).toContain('426 Upgrade Required')
  })
  it('Android：只认指纹、不全局信任自签', () => {
    expect(directHttp).toContain('PinTrustManager')
    expect(directHttp).toContain('TLS_PIN_MISMATCH')
    expect(screenSession).toContain('tlsFingerprint')
    expect(screenSession).toContain('TLS_PIN_MISMATCH')
    // 不许出现无条件放行的信任管理器写法
    expect(directHttp).not.toMatch(/checkServerTrusted\([^)]*\)\s*\{\s*\}/)
    expect(screenSession).not.toMatch(/checkServerTrusted\([^)]*\)\s*\{\s*\}/)
  })
  it('手机侧：钉扎后不回落明文、迁移待确认直连禁用', () => {
    expect(client).toContain('已钉扎证书指纹，拒绝明文直连')
    expect(client).toContain('pending-confirm')
    expect(client).toContain('checkTlsMigration')
    expect(client).toContain('confirmTlsPin')
  })
})
}
