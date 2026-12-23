import { encryptSecret, initVault } from './crypto'
import {
  buildProviderInfos,
  pickTranslatorEngine,
  enabledProviderSummaries,
  formatDurationMs,
  loadProviderPrefs,
  saveProviderPref,
  saveProviderModelPref,
  loadTranslatorEngineKey,
  saveTranslatorEngineKey,
  loadGroupPrefs,
  saveGroupPref,
  providerGroupOf,
  isTranslatableModel,
  withProviderEnabled,
  withGroupEnabled,
  withModelEnabled,
  withProviderModel,
  withModelMs,
  TRANSLATOR_PROVIDERS_KEY,
  TRANSLATOR_ENGINE_KEY,
  TRANSLATOR_GROUPS_KEY,
  measureProviderMs,
  modelNotFoundReason,
  type TranslatorProviderInfo,
} from './translatorProviders'
import { Account } from './types'
import { WorkshopRouteData } from './workshopChat'
import {
  describe,
  it,
  expect,
  beforeEach,
  vi,
  afterEach,
} from 'vitest'

// 内存版 localStorage polyfill（node 环境，与其他 core 测试同款）
class MemStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}
;(globalThis as any).localStorage = new MemStorage()
;(globalThis as any).window = globalThis




function acct(id: string, providerId: string, label: string): Account {
  return { id, providerId, label, mode: 'api', createdAt: '2026-01-01', updatedAt: '2026-01-01' } as Account
}

function fixture(): { data: WorkshopRouteData; accounts: Account[] } {
  const accounts = [acct('a1', 'deepseek', 'DeepSeek 官方'), acct('a2', 'moma', 'MoMA')]
  const data: WorkshopRouteData = {
    freeOptions: [
      { key: 'up:kilo:m1', label: 'KiloMock', group: 'Kilo 免费通道', source: 'kilo', modelId: 'm1' },
      { key: 'zen:m2', label: 'ZenMock', group: 'Zen 免费通道', source: 'zen' as never, modelId: 'm2' },
    ],
    routes: [
      { kind: 'free', key: 'free:up:kilo:m1', label: '免费 · KiloMock' },
      { kind: 'free', key: 'free:zen:m2', label: '免费 · ZenMock' },
      { kind: 'account', key: 'acct:a1', label: 'DeepSeek 官方', accountId: 'a1', engine: 'deepseek-flash' },
      { kind: 'account', key: 'acct:a2', label: 'MoMA（MoMA 待实测，未启用）', accountId: 'a2', engine: 'jiutian-35b', disabledReason: 'MoMA 待实测' },
      { kind: 'wbpool', key: 'wbpool', label: 'WorkBuddy 账号池' },
    ],
  }
  return { data, accounts }
}

describe('v0.1.477 buildProviderInfos', () => {
  it('全部来源列全：免费路线逐条、自有账户、账号池；默认全启用', () => {
    const { data, accounts } = fixture()
    const infos = buildProviderInfos(data, accounts, {})
    expect(infos.map(i => i.key)).toEqual(['free:up:kilo:m1', 'free:zen:m2', 'acct:a1', 'acct:a2', 'wbpool'])
    expect(infos.every(i => i.enabled)).toBe(true)
  })

  it('自有账户模型选项来自引擎目录，偏好 modelId 写入执行路线', () => {
    const { data, accounts } = fixture()
    const infos = buildProviderInfos(data, accounts, { 'acct:a1': { modelId: 'deepseek-v4-pro' } })
    const ds = infos.find(i => i.key === 'acct:a1')!
    expect(ds.modelOptions.length).toBeGreaterThan(1)
    expect(ds.modelOptions).toContain('deepseek-v4-pro')
    expect(ds.modelId).toBe('deepseek-v4-pro')
    expect(ds.route.kind === 'account' && ds.route.modelId).toBe('deepseek-v4-pro')
  })

  it('偏好 modelId 不在目录里时回落到默认模型，不硬塞', () => {
    const { data, accounts } = fixture()
    const infos = buildProviderInfos(data, accounts, { 'acct:a1': { modelId: 'no-such-model' } })
    const ds = infos.find(i => i.key === 'acct:a1')!
    expect(ds.modelId).not.toBe('no-such-model')
    expect(ds.modelOptions).toContain(ds.modelId)
  })

  it('无目录平台（MoMA）模型单项固定，门槛原因如实带出，标签用账户名不带后缀', () => {
    const { data, accounts } = fixture()
    const infos = buildProviderInfos(data, accounts, {})
    const moma = infos.find(i => i.key === 'acct:a2')!
    expect(moma.modelOptions).toEqual(['jiutian-35b'])
    expect(moma.disabledReason).toBe('MoMA 待实测')
    expect(moma.label).toBe('MoMA')
  })

  it('启用开关与测速耗时从偏好回填', () => {
    const { data, accounts } = fixture()
    const infos = buildProviderInfos(data, accounts, {
      'free:zen:m2': { enabled: false },
      'acct:a1': { ms: 900 },
    })
    expect(infos.find(i => i.key === 'free:zen:m2')!.enabled).toBe(false)
    expect(infos.find(i => i.key === 'acct:a1')!.ms).toBe(900)
  })
})

describe('v0.1.477 pickTranslatorEngine', () => {
  it('用户选中的已启用服务商优先（哪怕不是最快）', () => {
    const { data, accounts } = fixture()
    const infos = buildProviderInfos(data, accounts, { 'free:up:kilo:m1': { ms: 300 }, 'acct:a1': { ms: 5000 } })
    expect(pickTranslatorEngine(infos, 'acct:a1')!.key).toBe('acct:a1')
  })

  it('选中项被关掉时回落到已启用里实测最快者', () => {
    const { data, accounts } = fixture()
    const infos = buildProviderInfos(data, accounts, {
      'acct:a1': { enabled: false, ms: 100 },
      'free:up:kilo:m1': { ms: 2400 },
      'free:zen:m2': { ms: 800 },
    })
    expect(pickTranslatorEngine(infos, 'acct:a1')!.key).toBe('free:zen:m2')
  })

  it('没有任何测速数据时取第一个已启用', () => {
    const { data, accounts } = fixture()
    const infos = buildProviderInfos(data, accounts, { 'free:up:kilo:m1': { enabled: false } })
    expect(pickTranslatorEngine(infos, '')!.key).toBe('free:zen:m2')
  })

  it('一个都没启用返回 null（调用方如实提示，不偷换）', () => {
    const { data, accounts } = fixture()
    const prefs = Object.fromEntries(infos0Keys().map(k => [k, { enabled: false }]))
    const infos = buildProviderInfos(data, accounts, prefs)
    expect(pickTranslatorEngine(infos, '')).toBeNull()
    function infos0Keys() { return data.routes.map(r => r.key) }
  })
})

describe('v0.1.477 enabledProviderSummaries（小窗下拉过滤）', () => {
  it('关掉的服务商不出现在摘要里，耗时带出', () => {
    const { data, accounts } = fixture()
    const infos = buildProviderInfos(data, accounts, {
      'free:zen:m2': { enabled: false },
      'acct:a1': { ms: 900 },
    })
    const sums = enabledProviderSummaries(infos)
    expect(sums.map(s => s.key)).toEqual(['free:up:kilo:m1', 'acct:a1', 'acct:a2', 'wbpool'])
    expect(sums.find(s => s.key === 'acct:a1')!.ms).toBe(900)
    expect(sums.find(s => s.key === 'free:up:kilo:m1')!.ms).toBeUndefined()
  })
})

describe('v0.1.480 大分组归属（按 Key 管理备注分类）', () => {
  it('providerGroupOf：账号池/免费路线定组，自有账户看备注分类', () => {
    expect(providerGroupOf('wbpool')).toBe('pool')
    expect(providerGroupOf('free')).toBe('free')
    expect(providerGroupOf('account', '通用型')).toBe('general')
    expect(providerGroupOf('account', '免费')).toBe('free')
    expect(providerGroupOf('account', '对话型')).toBe('chat')
    expect(providerGroupOf('account', '未分类')).toBe('chat')
    expect(providerGroupOf('account', undefined)).toBe('chat')
  })

  it('buildProviderInfos 按账户备注分到大组：MoMA[通用型]→通用、DeepSeek[对话型]→对话', () => {
    const { data } = fixture()
    const accounts = [
      { ...acct('a1', 'deepseek', 'DeepSeek 官方'), note: '[对话型] 日常' },
      { ...acct('a2', 'moma', 'MoMA'), note: '[通用型] 聚合' },
    ]
    const infos = buildProviderInfos(data, accounts, {})
    expect(infos.find(i => i.key === 'acct:a2')!.group).toBe('general')
    expect(infos.find(i => i.key === 'acct:a1')!.group).toBe('chat')
    expect(infos.find(i => i.key === 'wbpool')!.group).toBe('pool')
    expect(infos.find(i => i.key === 'free:zen:m2')!.group).toBe('free')
  })
})

describe('v0.1.480 组总开关：关组整体隐匿、引擎回落、全关零启用', () => {
  it('关掉对话组：DeepSeek 不进摘要、引擎回落到其他组最快者', () => {
    const { data, accounts } = fixture()
    const infos = buildProviderInfos(data, accounts, {
      'acct:a1': { ms: 100 }, 'free:zen:m2': { ms: 800 }, 'free:up:kilo:m1': { ms: 2400 },
    }, { chat: false })
    const ds = infos.find(i => i.key === 'acct:a1')!
    expect(ds.groupEnabled).toBe(false)
    expect(ds.listed).toBe(false)
    expect(ds.enabled).toBe(true) // 组内单开关状态保留，不被组开关改写
    expect(enabledProviderSummaries(infos).map(s => s.key)).not.toContain('acct:a1')
    expect(pickTranslatorEngine(infos, 'acct:a1')!.key).toBe('free:zen:m2')
  })

  it('全部组都关：摘要为空、引擎为 null（小窗走零启用提示态）', () => {
    const { data, accounts } = fixture()
    const infos = buildProviderInfos(data, accounts, {}, { free: false, pool: false, general: false, chat: false })
    expect(enabledProviderSummaries(infos)).toEqual([])
    expect(pickTranslatorEngine(infos, '')).toBeNull()
  })

  it('组开关偏好存取：缺省全开、关后读回', () => {
    localStorage.clear()
    expect(loadGroupPrefs()).toEqual({})
    saveGroupPref('general', false)
    expect(loadGroupPrefs()).toEqual({ general: false })
    expect(JSON.parse(localStorage.getItem(TRANSLATOR_GROUPS_KEY)!)).toEqual({ general: false })
  })
})

describe('v0.1.480 只展示能翻译的模型（469 分类口径）', () => {
  it('isTranslatableModel：对话模型可见，视觉/生图/语音/向量/重排/安全不可见', () => {
    expect(isTranslatableModel('deepseek-chat')).toBe(true)
    expect(isTranslatableModel('jiutian-35b-256k-chat')).toBe(true)
    expect(isTranslatableModel('gpt-4o-mini')).toBe(true)
    expect(isTranslatableModel('Qwen3-VL-8B-Instruct')).toBe(false)
    expect(isTranslatableModel('qwen-image')).toBe(false)
    expect(isTranslatableModel('cosyvoice-v2')).toBe(false)
    expect(isTranslatableModel('sensevoice-small')).toBe(false)
    expect(isTranslatableModel('text-embedding-v4')).toBe(false)
    expect(isTranslatableModel('bge-reranker-v2')).toBe(false)
    expect(isTranslatableModel('jiutian-safe-40b')).toBe(false)
    expect(isTranslatableModel('doubao-seedance-1-0')).toBe(false)
  })

  it('逐模型偏好：关掉全部模型 → 平台不 listed；关掉选定模型 → 回落下一个可用模型', () => {
    const { data, accounts } = fixture()
    const first = buildProviderInfos(data, accounts, {})
    const ds = first.find(i => i.key === 'acct:a1')!
    const allOff = Object.fromEntries(ds.modelOptions.map(id => [id, { enabled: false }]))
    const infos = buildProviderInfos(data, accounts, { 'acct:a1': { models: allOff } })
    const ds2 = infos.find(i => i.key === 'acct:a1')!
    expect(ds2.listed).toBe(false)
    expect(enabledProviderSummaries(infos).map(s => s.key)).not.toContain('acct:a1')

    const selOff = buildProviderInfos(data, accounts, {
      'acct:a1': { modelId: ds.modelOptions[0], models: { [ds.modelOptions[0]]: { enabled: false } } },
    })
    const ds3 = selOff.find(i => i.key === 'acct:a1')!
    expect(ds3.modelId).not.toBe(ds.modelOptions[0])
    expect(ds3.models.find(m => m.id === ds3.modelId)!.enabled).toBe(true)
    expect(ds3.listed).toBe(true)
  })

  it('逐模型耗时：saveProviderModelPref 深合并、buildProviderInfos 回填到模型行', () => {
    localStorage.clear()
    saveProviderModelPref('acct:a1', 'deepseek-v4-pro', { ms: 777 })
    saveProviderPref('acct:a1', { enabled: false })
    const prefs = loadProviderPrefs()
    expect(prefs['acct:a1'].models).toEqual({ 'deepseek-v4-pro': { ms: 777 } })
    expect(prefs['acct:a1'].enabled).toBe(false)
    const { data, accounts } = fixture()
    const infos = buildProviderInfos(data, accounts, prefs)
    const ds = infos.find(i => i.key === 'acct:a1')!
    expect(ds.models.find(m => m.id === 'deepseek-v4-pro')!.ms).toBe(777)
    expect(ds.models.every(m => m.visible)).toBe(true) // DeepSeek 目录全是对话模型，无隐藏
    expect(ds.hiddenCount).toBe(0)
  })
})

describe('v0.1.480 本地补丁助手（界面即时重算口径）', () => {
  it('withGroupEnabled/withModelEnabled/withProviderModel/withModelMs 口径与 build 一致', () => {
    const { data, accounts } = fixture()
    const infos = buildProviderInfos(data, accounts, { 'acct:a1': { ms: 100 }, 'free:zen:m2': { ms: 800 } })
    const ds = infos.find(i => i.key === 'acct:a1')!
    expect(withGroupEnabled(ds, false).listed).toBe(false)
    expect(withGroupEnabled(ds, false).enabled).toBe(true)
    const allOff = ds.modelOptions.reduce((acc, id) => withModelEnabled(acc, id, false), ds)
    expect(allOff.listed).toBe(false)
    const picked = withProviderModel(ds, ds.modelOptions[1])
    expect(picked.modelId).toBe(ds.modelOptions[1])
    expect(picked.route.kind === 'account' && picked.route.modelId).toBe(ds.modelOptions[1])
    const measured = withModelMs(ds, ds.modelOptions[0], 432)
    expect(measured.models.find(m => m.id === ds.modelOptions[0])!.ms).toBe(432)
    expect(withProviderEnabled(ds, false).listed).toBe(false)
  })
})

describe('v0.1.477 偏好存取与耗时格式', () => {
  beforeEach(() => { localStorage.clear() })

  it('saveProviderPref 合并写入、loadProviderPrefs 读回', () => {
    saveProviderPref('acct:a1', { enabled: false })
    saveProviderPref('acct:a1', { ms: 1234 })
    expect(loadProviderPrefs()['acct:a1']).toEqual({ enabled: false, ms: 1234 })
    expect(JSON.parse(localStorage.getItem(TRANSLATOR_PROVIDERS_KEY)!)).toHaveProperty('acct:a1')
  })

  it('引擎选择键存取', () => {
    expect(loadTranslatorEngineKey()).toBe('')
    saveTranslatorEngineKey('free:zen:m2')
    expect(loadTranslatorEngineKey()).toBe('free:zen:m2')
    expect(localStorage.getItem(TRANSLATOR_ENGINE_KEY)).toBe('free:zen:m2')
  })

  it('formatDurationMs：亚秒给毫秒、秒级一位小数', () => {
    expect(formatDurationMs(240)).toBe('240ms')
    expect(formatDurationMs(900)).toBe('900ms')
    expect(formatDurationMs(1000)).toBe('1.0s')
    expect(formatDurationMs(25426)).toBe('25.4s')
  })
})

// ===== 合并自 translatorProviders539.test.ts（断言不变）=====
{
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
}
