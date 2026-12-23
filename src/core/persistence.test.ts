// v0.1.713 DUP-01/06/07 测试归并：原版本号测试文件（dataLoss706.test.ts）
// 按功能合并到本文件，断言原样保留（行为用例测行为、界面/源码守卫归并保留）。
import {
  resolveDeviceKeyMaterial,
  hasOrphanLocalCiphertext,
  isDeviceKeyMissingError,
  DEVICE_KEY_STORAGE_KEY,
} from './deviceKey'
import { MIRROR_KEYS } from './persistence'
import {
  loadState,
  saveState,
  saveStateDebounced,
  flushState,
  getStateCorruption,
  getStateSaveIssue,
  isStateSaveBlocked,
  confirmRebuildState,
  restoreStateFromRaw,
  listCorruptStateBackups,
  CORRUPT_STATE_BACKUP_KEY,
} from './store'
import { type AppState } from './types'
import { persistFreshXhxSecret } from './xhxManualClaim'
import { readFileSync } from 'node:fs'
import { describe, it, expect, beforeEach } from 'vitest'

// ===== 合并自 dataLoss706.test.ts（断言不变）=====
// v0.1.706 安全修复批5 数据丢失：BUG-01 状态损坏冻结保存+原始副本、
// BUG-02 saveState 配额捕获+清可弃缓存重试+不假装保存、
// BUG-03 设备密钥进恢复镜像+缺失不静默生成、BUG-04 小浣熊保存成功才提示。

class MemStorage {
  private m = new Map<string, string>()
  /** 返回 true 的键 setItem 抛配额错 */
  quotaFail: ((key: string) => boolean) | null = null
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) {
    if (this.quotaFail?.(k)) {
      const e = new Error('quota exceeded')
      e.name = 'QuotaExceededError'
      throw e
    }
    this.m.set(k, v)
  }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
  key(i: number) { return [...this.m.keys()][i] ?? null }
  get length() { return this.m.size }
}
const storage = new MemStorage()
;(globalThis as unknown as Record<string, unknown>).localStorage = storage

const fresh = (): AppState => ({
  version: 1, accounts: [], quotas: [], checkins: [], benefitMarks: [], usage: [],
  settings: { vaultInitialized: false, monthlyBudget: 200, checkinReminder: true, checkinProviders: [], alertDays: 7, defaultUnit: 'credit', unlockMethod: 'password', unitPrices: {} },
} as AppState)

describe('706 BUG-01 状态损坏不被空数据覆盖', () => {
  beforeEach(() => { storage.clear(); storage.quotaFail = null })

  it('解析失败：保留原始副本、冻结自动保存、原键一字不动', () => {
    const corrupt = '{"accounts":[{"id":"a1"'
    storage.setItem('acm.state.v1', corrupt)
    const s = loadState()
    expect(s.accounts).toEqual([])
    expect(getStateCorruption()?.raw).toBe(corrupt)
    expect(getStateCorruption()?.backupSaved).toBe(true)
    expect(listCorruptStateBackups().map(x => x.raw)).toContain(corrupt)
    expect(isStateSaveBlocked()).toBe(true)
    // 自动保存/防抖/flush 一律不写
    expect(saveState(fresh())).toBe(false)
    saveStateDebounced(fresh())
    expect(flushState()).toBe(false)
    expect(storage.getItem('acm.state.v1')).toBe(corrupt)
    expect(getStateSaveIssue()?.kind).toBe('blocked-corrupt')
    // 清理模块状态供后续用例
    expect(confirmRebuildState(fresh())).toBe(true)
  })

  it('非对象 JSON（数组/字符串）同样判损坏冻结', () => {
    storage.setItem('acm.state.v1', '["x"]')
    loadState()
    expect(isStateSaveBlocked()).toBe(true)
    expect(storage.getItem('acm.state.v1')).toBe('["x"]')
    expect(confirmRebuildState(fresh())).toBe(true)
    expect(isStateSaveBlocked()).toBe(false)
  })

  it('用户确认重建才覆盖，原始副本仍保留可导出', () => {
    const corrupt = 'not-json{{{'
    storage.setItem('acm.state.v1', corrupt)
    loadState()
    const cur = fresh()
    cur.settings.monthlyBudget = 999
    expect(confirmRebuildState(cur)).toBe(true)
    expect(JSON.parse(storage.getItem('acm.state.v1')!).settings.monthlyBudget).toBe(999)
    expect(getStateCorruption()).toBeNull()
    expect(listCorruptStateBackups().map(x => x.raw)).toContain(corrupt)
    expect(saveState(fresh())).toBe(true)
  })

  it('从镜像恢复：校验通过才覆盖并解除冻结，镜像也坏则不写', () => {
    storage.setItem('acm.state.v1', '{"broken"')
    loadState()
    expect(restoreStateFromRaw('also-broken')).toBeNull()
    expect(storage.getItem('acm.state.v1')).toBe('{"broken"')
    expect(isStateSaveBlocked()).toBe(true)
    const mirror = fresh()
    mirror.settings.monthlyBudget = 777
    const restored = restoreStateFromRaw(JSON.stringify(mirror))
    expect(restored?.settings.monthlyBudget).toBe(777)
    expect(isStateSaveBlocked()).toBe(false)
    expect(loadState().settings.monthlyBudget).toBe(777)
  })

  it('备份键存不下（配额满）时明示 backupSaved=false，原键仍保留', () => {
    const corrupt = '{"accounts":['
    storage.setItem('acm.state.v1', corrupt)
    storage.quotaFail = k => k === CORRUPT_STATE_BACKUP_KEY
    loadState()
    expect(getStateCorruption()?.backupSaved).toBe(false)
    expect(storage.getItem('acm.state.v1')).toBe(corrupt)
    storage.quotaFail = null
    expect(confirmRebuildState(fresh())).toBe(true)
  })
})

describe('706 BUG-02 saveState 配额处理', () => {
  beforeEach(() => { storage.clear(); storage.quotaFail = null })

  it('配额满先清可弃缓存重试成功（691 口径），不误删凭据键', () => {
    storage.setItem('acm.githubRank.v3', 'x'.repeat(1000))
    storage.setItem('acm.readmeZh.foo', 'y'.repeat(1000))
    storage.setItem('acm.tokenpool.v1', '{"keep":true}')
    let stateWrites = 0
    storage.quotaFail = k => k === 'acm.state.v1' && ++stateWrites === 1
    expect(saveState(fresh())).toBe(true)
    expect(storage.getItem('acm.githubRank.v3')).toBeNull()
    expect(storage.getItem('acm.readmeZh.foo')).toBeNull()
    expect(storage.getItem('acm.tokenpool.v1')).toBe('{"keep":true}')
    expect(getStateSaveIssue()).toBeNull()
  })

  it('清缓存后仍写不下：返回 false 明示未保存，不抛错不假装', () => {
    storage.setItem('acm.state.v1', JSON.stringify(fresh()))
    storage.quotaFail = k => k === 'acm.state.v1'
    const cur = fresh()
    cur.settings.monthlyBudget = 555
    expect(saveState(cur)).toBe(false)
    expect(getStateSaveIssue()?.kind).toBe('quota')
    expect(getStateSaveIssue()?.message).toContain('未保存')
    // 磁盘仍是旧值，没有假装保存成功
    expect(JSON.parse(storage.getItem('acm.state.v1')!).settings.monthlyBudget).toBe(200)
    // 空间恢复后重试成功并清问题
    storage.quotaFail = null
    expect(saveState(cur)).toBe(true)
    expect(getStateSaveIssue()).toBeNull()
    expect(JSON.parse(storage.getItem('acm.state.v1')!).settings.monthlyBudget).toBe(555)
  })

  it('防抖保存失败保留 pending，flush 重试', async () => {
    storage.quotaFail = k => k === 'acm.state.v1'
    saveStateDebounced(fresh())
    await new Promise(r => setTimeout(r, 300))
    expect(getStateSaveIssue()?.kind).toBe('quota')
    storage.quotaFail = null
    expect(flushState()).toBe(true)
    expect(storage.getItem('acm.state.v1')).not.toBeNull()
    expect(getStateSaveIssue()).toBeNull()
  })
})

describe('706 BUG-03 设备密钥进镜像/缺失不静默生成', () => {
  it('镜像键含设备密钥，不含 bioPwd/volc（285 口径不变）', () => {
    expect(MIRROR_KEYS).toContain(DEVICE_KEY_STORAGE_KEY)
    expect(MIRROR_KEYS).toContain('acm.state.v1')
    expect(MIRROR_KEYS).not.toContain('acm.vault.bioPwd')
    expect(MIRROR_KEYS).not.toContain('acm.volc.config.v1')
  })

  it('孤儿 L1 密文探测只认凭据键里的 L1 形态', () => {
    const get = (map: Record<string, string>) => (k: string) => map[k] ?? null
    expect(hasOrphanLocalCiphertext(get({ 'acm.tokenpool.v1': '{"x":{"cipher":"L1.abcdefgh:xyz"}}' }))).toBe(true)
    expect(hasOrphanLocalCiphertext(get({ 'acm.tokenpool.v1': '{"x":{"cipher":"plain"}}' }))).toBe(false)
    expect(hasOrphanLocalCiphertext(get({}))).toBe(false)
  })

  it('文件与本地都无密钥但存量密文还在：抛 DEVICE_KEY_MISSING 不生成', async () => {
    let generated = false
    await expect(resolveDeviceKeyMaterial({
      readFile: async () => null,
      writeFile: async () => { /* noop */ },
      readLocal: () => null,
      writeLocal: () => { /* noop */ },
      removeLocal: () => { /* noop */ },
      generate: () => { generated = true; return 'x' },
      hasOrphanCiphertext: () => true,
    })).rejects.toSatisfy((e: unknown) => isDeviceKeyMissingError(e))
    expect(generated).toBe(false)
  })

  it('无存量密文的新用户照常生成（不误拦首启）', async () => {
    const raw = Buffer.alloc(32, 7).toString('base64')
    let written = ''
    const out = await resolveDeviceKeyMaterial({
      readFile: async () => null,
      writeFile: async v => { written = v },
      readLocal: () => null,
      writeLocal: () => { /* noop */ },
      removeLocal: () => { /* noop */ },
      generate: () => raw,
      hasOrphanCiphertext: () => false,
    })
    expect(out).toBe(raw)
    expect(written).toBe(raw)
  })

  it('源码口径：损坏停备份保镜像、桌面镜像密钥写回文件、界面弹窗/横幅齐全', () => {
    const persistence = readFileSync(new URL('./persistence.ts', import.meta.url), 'utf8')
    expect(persistence).toContain('isStateSaveBlocked()')
    expect(persistence).toContain('restoreDeviceKeyMaterial')
    expect(persistence).toContain('peekDeviceKeyMaterial')
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8')
    expect(app).toContain('导出原始副本')
    expect(app).toContain('从镜像恢复')
    expect(app).toContain('确认重建')
    expect(app).toContain('设备密钥缺失，存量登录凭据无法解密，需要重新登录各账号')
    expect(app).toContain('重试保存')
  })
})

describe('706 BUG-04 小浣熊新凭据保存判定', () => {
  it('保存成功才更新内存并提示已保存', async () => {
    const acc = { id: 'a1', label: '小浣熊一号', secret: 'old' }
    const msgs: string[] = []
    const ok = await persistFreshXhxSecret({
      acc, freshSecret: 'new', save: async () => true, notify: m => msgs.push(m),
    })
    expect(ok).toBe(true)
    expect(acc.secret).toBe('new')
    expect(msgs[0]).toContain('已保存')
  })

  it('保存返回失败：保留旧凭据，明示未保存', async () => {
    const acc = { id: 'a1', label: '小浣熊一号', secret: 'old' }
    const msgs: string[] = []
    const ok = await persistFreshXhxSecret({
      acc, freshSecret: 'new', save: async () => false, notify: m => msgs.push(m),
    })
    expect(ok).toBe(false)
    expect(acc.secret).toBe('old')
    expect(msgs[0]).toContain('保存失败')
    expect(msgs[0]).toContain('保留旧凭据')
    expect(msgs[0]).not.toContain('已保存，下次')
  })

  it('保存抛错：保留旧凭据并透出原因原文', async () => {
    const acc = { id: 'a1', label: '小浣熊一号', secret: 'old' }
    const msgs: string[] = []
    const ok = await persistFreshXhxSecret({
      acc, freshSecret: 'new',
      save: async () => { throw new Error('QuotaExceededError: full') },
      notify: m => msgs.push(m),
    })
    expect(ok).toBe(false)
    expect(acc.secret).toBe('old')
    expect(msgs[0]).toContain('QuotaExceededError: full')
  })
})
