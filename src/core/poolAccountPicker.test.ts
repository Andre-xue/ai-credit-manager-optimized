import { describe, it, expect, beforeEach } from 'vitest'
import { poolPickerPlatformOf, listPoolPickerAccounts, poolPickerUsableCount } from './poolAccountPicker'
import { loadPinnedCurrent, savePinnedCurrent } from './poolCore'

const store = new Map<string, string>()
beforeEach(() => {
  store.clear()
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
  }
})

describe('模型弹窗账号池选单独账户（v0.1.669）', () => {
  it('平台键映射：四池平台认得，非池平台不出现账户行', () => {
    expect(poolPickerPlatformOf('wbpool')).toBe('workbuddy')
    expect(poolPickerPlatformOf('pool:marvis')).toBe('marvis')
    expect(poolPickerPlatformOf('pool:autoclaw')).toBe('autoclaw')
    expect(poolPickerPlatformOf('pool:doubao')).toBe('doubao')
    expect(poolPickerPlatformOf('pool:teleagent')).toBe('teleagent')
    expect(poolPickerPlatformOf('pool:minimax')).toBe('minimax')
    expect(poolPickerPlatformOf('up:zen')).toBeNull()
    expect(poolPickerPlatformOf('own:x')).toBeNull()
  })

  it('WorkBuddy：余额/失效置灰/停用置灰，备注名优先', () => {
    localStorage.setItem('acm.wbpool.v1', JSON.stringify({ accounts: [
      { id: 'a', label: '主号', uid: '1', cipher: 'x' },
      { id: 'b', label: '小号', uid: '2', cipher: 'x' },
      { id: 'c', label: '备用号', uid: '3', cipher: 'x' },
    ] }))
    localStorage.setItem('acm.wbpool.state.v1', JSON.stringify({
      a: { creditRemain: 12480 }, b: { revoked: true },
    }))
    localStorage.setItem('acm.accountSettings.v1', JSON.stringify({ 'workbuddy:c': { disabled: true } }))
    localStorage.setItem('acm.pool.remarkName.v1', JSON.stringify({ 'workbuddy:a': '主力号' }))
    const list = listPoolPickerAccounts('workbuddy')
    expect(list[0]).toMatchObject({ name: '主力号', balanceValue: '12,480', balanceKey: '积分', status: 'ok', disabled: false })
    expect(list[1]).toMatchObject({ balanceKey: '已失效', status: 'bad', disabled: true })
    expect(list[2]).toMatchObject({ balanceKey: '已停用', status: 'off', disabled: true })
    expect(poolPickerUsableCount('workbuddy')).toBe(1)
  })

  it('Marvis：QQ/微信标注、万格式、需重登置灰', () => {
    localStorage.setItem('acm.marvispool.v1', JSON.stringify([
      { id: 'm1', label: '7785', loginType: '1', cipher: 'x', wallet: { avail: 10000000 } },
      { id: 'm2', label: '主微', loginType: '2', cipher: 'x', needsRelogin: true },
    ]))
    const list = listPoolPickerAccounts('marvis')
    expect(list[0]).toMatchObject({ name: '7785 · QQ', balanceValue: '1000.0', balanceKey: '万', disabled: false })
    expect(list[1]).toMatchObject({ name: '主微 · 微信', balanceKey: '已失效', disabled: true })
  })

  it('AutoClaw：手机号打码、国际站标注、钱包积分', () => {
    localStorage.setItem('acm.autoclawpool.v1', JSON.stringify([
      { id: 'a1', label: '13812345678', site: 'cn', cipher: 'x', wallet: { total: 10000 } },
      { id: 'a2', label: 'intl-user', site: 'intl', cipher: 'x' },
    ]))
    const list = listPoolPickerAccounts('autoclaw')
    expect(list[0]).toMatchObject({ name: '138****5678', balanceValue: '10,000', balanceKey: '积分' })
    expect(list[1]).toMatchObject({ name: 'intl-user · 国际', balanceKey: '余额未知', status: 'ok' })
  })

  it('天翼/MiniMax：读余额缓存，不再写死余额未知（674）', () => {
    localStorage.setItem('acm.tokenpool.v1', JSON.stringify({ teleagent: [
      { id: 't1', label: '天翼主号', cipher: 'x', balance: 8100, balanceAt: 1 },
      { id: 't2', label: '天翼小号', cipher: 'x' },
    ] }))
    localStorage.setItem('acm.mmpool.v1', JSON.stringify({ accounts: [
      { id: 'mm1', label: 'MiniMax 主号', uid: '1', cipher: 'x', balance: 12345, balanceAt: 1 },
    ] }))
    expect(listPoolPickerAccounts('teleagent')[0]).toMatchObject({ balanceValue: '8,100', balanceKey: '积分' })
    expect(listPoolPickerAccounts('teleagent')[1]).toMatchObject({ balanceKey: '余额未知' })
    expect(listPoolPickerAccounts('minimax')[0]).toMatchObject({ balanceValue: '12,345', balanceKey: '积分' })
  })

  it('固定选择每平台一份、互不串（复用 pinnedCurrent）', () => {
    savePinnedCurrent('workbuddy', 'a')
    savePinnedCurrent('marvis', 'm1')
    expect(loadPinnedCurrent('workbuddy')).toBe('a')
    expect(loadPinnedCurrent('marvis')).toBe('m1')
    savePinnedCurrent('workbuddy', null)
    expect(loadPinnedCurrent('workbuddy')).toBeNull()
    expect(loadPinnedCurrent('marvis')).toBe('m1')
  })
})
