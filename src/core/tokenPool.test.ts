// v0.1.713 DUP-01/06/07 测试归并：原版本号测试文件（tokenPoolMulti681.test.ts、tokenPool691.test.ts）
// 按功能合并到本文件，断言原样保留（行为用例测行为、界面/源码守卫归并保留）。
import { slimWholeJarCredential } from './credentialSlim'
import { listTokenMeta, loadTokenSecret, upsertTokenAccount } from './tokenPool'
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  vi,
} from 'vitest'

// ===== 合并自 tokenPoolMulti681.test.ts（断言不变）=====
{
// 681 回归：小浣熊只能添加一个账号——默认名同名去重覆盖。默认名撞名但
// 凭据不同必须新增；同凭据/真实名同名/指定 id 才更新。
beforeAll(() => {
  if (!(globalThis as unknown as Record<string, unknown>).localStorage) {
    const m = new Map<string, string>()
    ;(globalThis as unknown as Record<string, unknown>).localStorage = {
      getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
      setItem: (k: string, v: string) => { m.set(k, v) },
      removeItem: (k: string) => { m.delete(k) },
      clear: () => m.clear(),
    }
  }
  if (!(globalThis as unknown as Record<string, unknown>).window) {
    ;(globalThis as unknown as Record<string, unknown>).window = { dispatchEvent: () => true }
  }
})

beforeEach(() => { localStorage.clear() })

describe('681 令牌平台多账号添加', () => {
  it('默认名相同、凭据不同：第二个账号新增不覆盖', async () => {
    const a = await upsertTokenAccount('xiaohuanxiong', '商汤小浣熊账号', 'tok-1')
    const b = await upsertTokenAccount('xiaohuanxiong', '商汤小浣熊账号', 'tok-2')
    expect(a.updated).toBe(false)
    expect(b.updated).toBe(false)
    expect(b.meta.label).toBe('商汤小浣熊账号 2')
    const metas = listTokenMeta('xiaohuanxiong')
    expect(metas).toHaveLength(2)
    expect(await loadTokenSecret('xiaohuanxiong', metas[0].id)).toBe('tok-1')
    expect(await loadTokenSecret('xiaohuanxiong', metas[1].id)).toBe('tok-2')
  })

  it('同凭据重复登录不重复添加', async () => {
    await upsertTokenAccount('xiaohuanxiong', '商汤小浣熊账号', 'tok-1')
    const again = await upsertTokenAccount('xiaohuanxiong', '商汤小浣熊账号', 'tok-1')
    expect(again.updated).toBe(true)
    expect(listTokenMeta('xiaohuanxiong')).toHaveLength(1)
  })

  it('真实账号名同名视为同一账号更新（豆包口径）', async () => {
    await upsertTokenAccount('doubao', '张三', 'cookie-1', undefined, { dedupeByLabel: true })
    const b = await upsertTokenAccount('doubao', '张三', 'cookie-2', undefined, { dedupeByLabel: true })
    expect(b.updated).toBe(true)
    expect(listTokenMeta('doubao')).toHaveLength(1)
    expect(await loadTokenSecret('doubao', b.meta.id)).toBe('cookie-2')
  })

  it('指定 id 重新登录只更新该账号', async () => {
    const a = await upsertTokenAccount('xiaohuanxiong', '商汤小浣熊账号', 'tok-1')
    await upsertTokenAccount('xiaohuanxiong', '商汤小浣熊账号', 'tok-2')
    const r = await upsertTokenAccount('xiaohuanxiong', '商汤小浣熊账号', 'tok-1-new', a.meta.id)
    expect(r.updated).toBe(true)
    expect(listTokenMeta('xiaohuanxiong')).toHaveLength(2)
    expect(await loadTokenSecret('xiaohuanxiong', a.meta.id)).toBe('tok-1-new')
  })
})
}

// ===== 合并自 tokenPool691.test.ts（断言不变）=====
{
// 691 回归：690 真机灵犀凭据抓到却报「账号保存失败：本地存储写入未生效
// （可能空间不足）」，账户池仍 0 个。根因链：writePref 只看 localStorage
// 镜像，镜像配额满 setItem 抛 QuotaExceededError 即判失败；persistPrefs
// 又从镜像现读整表，文件事实源拿不到新值。修复：溢出层+文件层耐久写、
// 配额满先清可弃缓存、整罐凭据瘦身、失败透出异常原文与体积。

class QuotaStorage {
  private m = new Map<string, string>()
  cap = Number.POSITIVE_INFINITY
  get length() { return this.m.size }
  key(i: number) { return [...this.m.keys()][i] ?? null }
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) {
    const next = new Map(this.m)
    next.set(k, String(v))
    let total = 0
    for (const [kk, vv] of next) total += kk.length + vv.length
    if (total > this.cap) {
      const e = new Error(`Failed to execute 'setItem' on 'Storage': Setting the value of '${k}' exceeded the quota.`)
      e.name = 'QuotaExceededError'
      throw e
    }
    this.m = next
  }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}

const store = new QuotaStorage()
vi.stubGlobal('localStorage', store)

function stubDesktop(files: Record<string, string | null> = {}) {
  const fileStore: Record<string, string | null> = { ...files }
  ;(globalThis as any).window = {
    __TAURI_INTERNALS__: {
      invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
        if (cmd === 'local_store_read') return fileStore[args.name as string] ?? null
        if (cmd === 'local_store_write') { fileStore[args.name as string] = args.content as string; return null }
        if (cmd === 'local_store_delete') { fileStore[args.name as string] = null; return null }
        return null
      }),
    },
  }
  return fileStore
}

function stubWeb() {
  ;(globalThis as any).window = {}
}

async function freshModules() {
  vi.resetModules()
  const ls = await import('./localStore')
  const tp = await import('./tokenPool')
  return { ls, tp }
}

const LINGXI_JAR = `kso_sid=${'s'.repeat(200)}; uid=12345; wps_sid=${'w'.repeat(120)}; `
  + `track_a=${'t'.repeat(4000)}; track_b=${'u'.repeat(4000)}`

beforeEach(() => {
  store.clear()
  store.cap = Number.POSITIVE_INFINITY
})

describe('691 灵犀凭据保存（配额满）', () => {
  it('桌面镜像配额满：文件层接住，账号入列且凭据可读回', async () => {
    const files = stubDesktop()
    const { ls, tp } = await freshModules()
    await ls.hydrateLocalStore()
    // 不可弃的填充把镜像配额占满（模拟真机缓存+旧数据挤满 5MB）
    store.setItem('acm.someBigData.v1', 'x'.repeat(3000))
    store.cap = 3200
    const meta = await tp.addTokenAccount('lingxi', 'WPS 灵犀账号', LINGXI_JAR)
    expect(tp.listTokenMeta('lingxi').map(m => m.id)).toContain(meta.id)
    const prefs = JSON.parse(files['prefs']!)
    expect(prefs['acm.tokenpool.v1']).toContain(meta.id)
    const secret = await tp.loadTokenSecret('lingxi', meta.id)
    expect(secret).toContain('kso_sid=')
    expect(secret).toContain('uid=12345')
    // 整罐瘦身：大体积追踪 cookie 不进凭据
    expect(secret).not.toContain('track_a')
  })

  it('配额被可弃缓存占满：清缓存腾挪后镜像直接写成（安卓/网页同口径）', async () => {
    stubWeb()
    const { ls, tp } = await freshModules()
    await ls.hydrateLocalStore()
    store.setItem('acm.githubRank.v3', 'x'.repeat(6000))
    store.setItem('acm.readmeZh.foo/bar', 'y'.repeat(3000))
    store.cap = 9200
    const meta = await tp.addTokenAccount('lingxi', 'WPS 灵犀账号', 'kso_sid=abc; uid=1')
    expect(tp.listTokenMeta('lingxi').map(m => m.id)).toContain(meta.id)
    expect(store.getItem('acm.githubRank.v3')).toBeNull()
    expect(store.getItem('acm.tokenpool.v1')).toContain(meta.id)
  })

  it('无文件层且配额真满：报错透出异常原文/键名/体积，不只写可能空间不足', async () => {
    stubWeb()
    const { ls, tp } = await freshModules()
    await ls.hydrateLocalStore()
    store.setItem('acm.someBigData.v1', 'x'.repeat(3000))
    store.cap = 3100
    await expect(tp.addTokenAccount('lingxi', 'WPS 灵犀账号', 'kso_sid=abc; uid=1'))
      .rejects.toThrow(/账号保存失败：本地存储写入未生效（键 acm\.tokenpool\.v1，凭据表 [\d.]+KB，镜像写入失败（QuotaExceededError:/)
  })

  it('大凭据正常保存与回读（50KB 整罐瘦身后入池）', async () => {
    stubWeb()
    const { ls, tp } = await freshModules()
    await ls.hydrateLocalStore()
    const jar = `kso_sid=${'s'.repeat(300)}; uid=9; pad=${'p'.repeat(50000)}`
    const meta = await tp.addTokenAccount('lingxi', 'WPS 灵犀账号', jar)
    const secret = await tp.loadTokenSecret('lingxi', meta.id)
    expect(secret).toContain('kso_sid=')
    expect(secret!.length).toBeLessThan(2000)
  })

  it('多窗口：迷你窗后写偏好不盖掉主窗刚存进文件层的凭据', async () => {
    const files = stubDesktop()
    const a = await freshModules()
    await a.ls.hydrateLocalStore()
    // 迷你窗先启动（独立模块实例，共享同一 localStorage 与文件层）
    vi.resetModules()
    const mini = await import('./localStore')
    await mini.hydrateLocalStore()
    // 主窗在镜像配额满时存灵犀账号（只进溢出层+文件层）
    store.setItem('acm.someBigData.v1', 'x'.repeat(3000))
    store.cap = 3200
    const meta = await a.tp.addTokenAccount('lingxi', 'WPS 灵犀账号', LINGXI_JAR)
    expect(JSON.parse(files['prefs']!)['acm.tokenpool.v1']).toContain(meta.id)
    // 迷你窗写一个无关偏好触发整表落盘，不得用旧镜像盖掉凭据
    mini.writePref('acm.lang', 'zh')
    await vi.waitFor(() => {
      expect(JSON.parse(files['prefs']!)['acm.lang']).toBe('zh')
    })
    expect(JSON.parse(files['prefs']!)['acm.tokenpool.v1']).toContain(meta.id)
  })
})

describe('691 整罐瘦身口径', () => {
  it('灵犀/豆包大罐只留会话相关，小罐整罐保留', () => {
    expect(slimWholeJarCredential('lingxi', 'kso_sid=abc; track=1')).toBe('kso_sid=abc; track=1')
    const slim = slimWholeJarCredential('lingxi', LINGXI_JAR)
    expect(slim).toContain('kso_sid=')
    expect(slim).toContain('wps_sid=')
    expect(slim).not.toContain('track_a')
    const doubao = slimWholeJarCredential('doubao', `sessionid=${'a'.repeat(100)}; sid_tt=bb; uid_tt=cc; tt_track=${'t'.repeat(7000)}`)
    expect(doubao).toContain('sessionid=')
    expect(doubao).toContain('sid_tt=bb')
    expect(doubao).not.toContain('tt_track')
  })
})
}
