import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { listTokenMeta, loadTokenSecret, upsertTokenAccount } from './tokenPool'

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
