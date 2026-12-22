import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'

// 内存版 localStorage polyfill（与其他 core 测试同款）
class MemStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}
;(globalThis as any).localStorage = new MemStorage()
;(globalThis as any).window = globalThis

import type { Account } from './types'
import type { WorkshopRouteData } from './workshopChat'
import {
  buildProviderInfos, measureProviderMs, modelNotFoundReason, loadProviderPrefs,
  type TranslatorProviderInfo,
} from './translatorProviders'
import { encryptSecret, initVault } from './crypto'

function acct(id: string, providerId: string, label: string, extra: Partial<Account> = {}): Account {
  return { id, providerId, label, mode: 'api', createdAt: '2026-01-01', updatedAt: '2026-01-01', ...extra } as Account
}

function accountData(route: Record<string, unknown>): WorkshopRouteData {
  return { freeOptions: [], routes: [route as never] } as WorkshopRouteData
}

describe('v0.1.539 翻译面板目录数据源（与 531 统一）', () => {
  beforeEach(() => { (localStorage as any).clear() })

  it('Kimi 账户有自有目录缓存时只列缓存里的真实模型，不串预置的聚合名单', () => {
    const accounts = [acct('k1', 'kim', 'Kimi')]
    const data = accountData({ kind: 'account', key: 'acct:k1', label: 'Kimi', accountId: 'k1' })
    const cached = { k1: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k', 'moonshot-v1-8k-vision-preview'] }
    const info = buildProviderInfos(data, accounts, {}, {}, cached).find(p => p.key === 'acct:k1')!
    // 清单成员只来自该账户缓存（顺序按 effectiveEnginesFor 既定排序，与助手菜单同口径）
    expect([...info.modelOptions].sort()).toEqual([...cached.k1].sort())
    expect(info.modelOptions).not.toContain('kimi-k3.1-pro')
    expect(cached.k1).toContain(info.modelId)
  })

  it('无缓存又无预置的账户（硅基流动形态）：清单为空、当前模型为空，绝不拿账户名当模型', () => {
    const accounts = [acct('s1', 'siliconflow', '硅基流动')]
    const data = accountData({ kind: 'account', key: 'acct:s1', label: '硅基流动', accountId: 's1' })
    const info = buildProviderInfos(data, accounts, {}, {}, {})[0]
    expect(info.modelOptions).toEqual([])
    expect(info.models).toEqual([])
    expect(info.modelId).toBe('')
    expect(info.listed).toBe(false)
  })

  it('原选模型被平台拒绝（bad）时：不再挂当前模型、如实带出 modelBad、回落可用模型', () => {
    const accounts = [acct('a1', 'deepseek', 'DeepSeek 官方')]
    const data = accountData({ kind: 'account', key: 'acct:a1', label: 'DeepSeek 官方', accountId: 'a1', engine: 'deepseek-flash' })
    const infos = buildProviderInfos(data, accounts, {
      'acct:a1': { modelId: 'deepseek-v4-pro', models: { 'deepseek-v4-pro': { bad: '模型不存在（平台回 404）' } } },
    })
    const info = infos.find(p => p.key === 'acct:a1')!
    expect(info.modelId).not.toBe('deepseek-v4-pro')
    expect(info.modelId).toBe('deepseek-flash')
    expect(info.modelBad).toEqual({ id: 'deepseek-v4-pro', reason: '模型不存在（平台回 404）' })
    expect(info.models.find(m => m.id === 'deepseek-v4-pro')?.bad).toContain('模型不存在')
    expect(info.listed).toBe(true)
  })
})

describe('v0.1.539 modelNotFoundReason（只认带 model 语境的拒绝）', () => {
  it('硅基流动 400 信封（code 20012 + Model does not exist）命中并带状态码', () => {
    expect(modelNotFoundReason(new Error('接口返回 400：[20012] Model does not exist. Please check it carefully.'))).toContain('400')
  })
  it('无关错误不误标', () => {
    expect(modelNotFoundReason(new Error('接口返回 404：Not Found'))).toBeNull()
    expect(modelNotFoundReason(new Error('接口返回 429：rate limit exceeded'))).toBeNull()
    expect(modelNotFoundReason(new Error('测速超时（15 秒内没有响应）'))).toBeNull()
  })
})

function sseOkResponse(): Response {
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"你"}}]}\n\n'))
      c.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

async function measureFixture(modelId: string) {
  await initVault('password1234')
  const encryptedKey = await encryptSecret('sk-test', 'password1234')
  const account = acct('m1', 'tokenrouter', 'TokenRouter', {
    apiUrl: 'https://api.tokenrouter.com/v1', encryptedKey,
  })
  const provider = {
    key: 'acct:m1', label: 'TokenRouter', kind: 'account',
    modelId, modelOptions: [modelId], enabled: true,
    route: { kind: 'account', key: 'acct:m1', label: 'TokenRouter', accountId: 'm1' },
    group: 'general', groupEnabled: true, models: [], hiddenCount: 0, listed: true,
  } as unknown as TranslatorProviderInfo
  return { account, provider }
}

describe('v0.1.539 测速（关思考 / 首字延迟 / 15 秒硬超时 / 归属与 bad 标记）', () => {
  beforeEach(() => { (localStorage as any).clear() })
  afterEach(() => { vi.unstubAllGlobals() })

  it('请求体 model 为真实 id、stream:true、DeepSeek 系关思考且不带 reasoning_effort', async () => {
    const { account, provider } = await measureFixture('deepseek/deepseek-v4.1-flash-1017')
    let lastBody: Record<string, unknown> | null = null
    const fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
      lastBody = JSON.parse(init.body)
      return sseOkResponse()
    })
    vi.stubGlobal('fetch', fetchMock)
    const ms = await measureProviderMs({ accounts: [account], sessionPwd: 'password1234', provider, freeOptions: [] })
    expect(typeof ms).toBe('number')
    expect(lastBody!.model).toBe('deepseek/deepseek-v4.1-flash-1017')
    expect(lastBody!.stream).toBe(true)
    expect(lastBody!.thinking).toEqual({ type: 'disabled' })
    expect('reasoning_effort' in lastBody!).toBe(false)
    expect(lastBody!.max_tokens).toBe(32)
    // 耗时记在被测的账户+模型名下
    expect(loadProviderPrefs()['acct:m1']?.models?.['deepseek/deepseek-v4.1-flash-1017']?.ms).toBe(ms)
  })

  it('没有可选模型时不发请求、抛人话提示', async () => {
    const { account, provider } = await measureFixture('')
    const fetchMock = vi.fn(async () => sseOkResponse())
    vi.stubGlobal('fetch', fetchMock)
    await expect(measureProviderMs({ accounts: [account], sessionPwd: 'password1234', provider, freeOptions: [] }))
      .rejects.toThrow(/还没有可选的文本模型/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('超时如实标注「测速超时」，不停在测速中', async () => {
    const { account, provider } = await measureFixture('deepseek/deepseek-v4.1-flash-1017')
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => { /* 永不返回 */ })))
    await expect(measureProviderMs({ accounts: [account], sessionPwd: 'password1234', provider, freeOptions: [], timeoutMs: 60 }))
      .rejects.toThrow(/测速超时/)
  })

  it('平台以模型不存在拒绝时，把 bad 记到该账户+模型名下', async () => {
    const { account, provider } = await measureFixture('deepseek/deepseek-v4.1-flash-1017')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ error: { code: 'model_not_found', message: 'The requested model does not exist' } }),
      { status: 404, headers: { 'content-type': 'application/json' } },
    )))
    await expect(measureProviderMs({ accounts: [account], sessionPwd: 'password1234', provider, freeOptions: [] }))
      .rejects.toThrow(/404/)
    const pref = loadProviderPrefs()['acct:m1']?.models?.['deepseek/deepseek-v4.1-flash-1017']
    expect(pref?.bad).toContain('模型不存在')
    expect(pref?.ms).toBeUndefined()
  })

  it('账户级不可用（disabledReason）抛账户级错误，不记 bad、不冒充模型失败', async () => {
    const { account, provider } = await measureFixture('deepseek/deepseek-v4.1-flash-1017')
    const gated = { ...provider, disabledReason: '移动云 MoMA 额度不足冷却中' }
    const fetchMock = vi.fn(async () => sseOkResponse())
    vi.stubGlobal('fetch', fetchMock)
    const err = await measureProviderMs({ accounts: [account], sessionPwd: 'password1234', provider: gated, freeOptions: [] })
      .catch((e: unknown) => e) as { accountLevel?: boolean; message: string }
    expect(err.message).toContain('冷却中')
    expect(err.accountLevel).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(loadProviderPrefs()['acct:m1']?.models?.['deepseek/deepseek-v4.1-flash-1017']?.bad).toBeUndefined()
  })
})
