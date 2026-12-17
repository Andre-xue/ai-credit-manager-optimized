/**
 * 模型弹窗账号池选单独账户（v0.1.669 照预览还原；v0.1.670 改默认
 * 隐藏——点平台胶囊才弹账号选择小窗）：
 * 自动分配（按策略）或固定某个单独账户；固定选择每平台一份，复用既有 pinnedCurrent
 * （与账号设置小窗「设为当前」同一份，调用排序固定置首、覆盖策略与冷却）。
 * 这里只汇总各池已缓存的账号名/余额/状态，不发网络请求、不编造余额。
 */
import { accountDisabled, accountReserveCredits } from './accountSettings'
import { accountDisplayName } from './poolCore'
import { listPoolMeta, getPoolState } from './wbPool'
import { listMarvisAccounts } from './marvis'
import { listAutoclawAccounts, maskPhoneLabel } from './autoclaw'
import { listDoubaoAccounts } from './doubaoPool'
import { listTokenMeta, loadTokenSecret, cacheTokenBalance } from './tokenPool'
import { listMmMeta, mmAccountStatuses } from './mmPool'
import { getTokenStatus } from './tokenCheckin'

export type PoolPickerPlatform = 'workbuddy' | 'marvis' | 'autoclaw' | 'doubao' | 'teleagent' | 'minimax'
export type PoolPickerStatus = 'ok' | 'warn' | 'bad' | 'off'

export interface PoolPickerAccount {
  id: string
  name: string
  /** 余额数值段（已格式化）；状态文案走 balanceKey */
  balanceValue?: string
  /** 余额单位/状态文案的 i18n 键（积分/万/已失效/已停用/余额未知…） */
  balanceKey?: string
  /** 豆包额度已用百分比（balanceKey='已用 {n}%' 时用） */
  balancePct?: number
  status: PoolPickerStatus
  /** 已失效/已停用：置灰不可选（预览口径） */
  disabled: boolean
}

/** 模型弹窗平台键 → 账号池平台（非池平台回 null，账号小窗不弹） */
export function poolPickerPlatformOf(platformKey: string): PoolPickerPlatform | null {
  if (platformKey === 'wbpool') return 'workbuddy'
  if (platformKey === 'pool:marvis') return 'marvis'
  if (platformKey === 'pool:autoclaw') return 'autoclaw'
  if (platformKey === 'pool:doubao') return 'doubao'
  if (platformKey === 'pool:teleagent') return 'teleagent'
  if (platformKey === 'pool:minimax') return 'minimax'
  return null
}

const fmtNum = (n: number) => Math.round(n).toLocaleString('en-US')
const fmtWan = (n: number) => (n >= 10000
  ? { balanceValue: (n / 10000).toFixed(1), balanceKey: '万' }
  : { balanceValue: fmtNum(n), balanceKey: undefined })

function lowBalance(platform: PoolPickerPlatform, id: string, avail: number | undefined): boolean {
  if (avail === undefined) return false
  const reserve = accountReserveCredits(platform, id)
  return avail <= 0 || (reserve !== undefined && avail <= reserve)
}

export function listPoolPickerAccounts(platform: PoolPickerPlatform, now = Date.now()): PoolPickerAccount[] {
  if (platform === 'workbuddy') {
    const state = getPoolState()
    return listPoolMeta().map(m => {
      const st = state[m.id] ?? {}
      const name = accountDisplayName(platform, m.id, m.label)
      if (accountDisabled(platform, m.id) || st.disabled) {
        return { id: m.id, name, balanceKey: '已停用', status: 'off' as const, disabled: true }
      }
      if (st.revoked) {
        return { id: m.id, name, balanceKey: '已失效', status: 'bad' as const, disabled: true }
      }
      const warn = (st.cooldownUntil ?? 0) > now || lowBalance(platform, m.id, st.creditRemain)
      return {
        id: m.id, name,
        ...(st.creditRemain !== undefined
          ? { balanceValue: fmtNum(st.creditRemain), balanceKey: '积分' }
          : { balanceKey: '余额未知' }),
        status: warn ? 'warn' as const : 'ok' as const, disabled: false,
      }
    })
  }
  if (platform === 'marvis') {
    return listMarvisAccounts().map(m => {
      const kind = m.loginType === '1' ? 'QQ' : '微信'
      const base = accountDisplayName(platform, m.id, m.label)
      const name = base.includes(kind) ? base : `${base} · ${kind}`
      if (accountDisabled(platform, m.id)) {
        return { id: m.id, name, balanceKey: '已停用', status: 'off' as const, disabled: true }
      }
      if (m.needsRelogin) {
        return { id: m.id, name, balanceKey: '已失效', status: 'bad' as const, disabled: true }
      }
      const warn = (m.cooldownUntil ?? 0) > now || lowBalance(platform, m.id, m.wallet?.avail)
      return {
        id: m.id, name,
        ...(m.wallet ? fmtWan(m.wallet.avail) : { balanceKey: '余额未知' }),
        status: warn ? 'warn' as const : 'ok' as const, disabled: false,
      }
    })
  }
  if (platform === 'autoclaw') {
    return listAutoclawAccounts().map(m => {
      const base = accountDisplayName(platform, m.id, maskPhoneLabel(m.label))
      const name = m.site === 'intl' && !base.includes('国际') ? `${base} · 国际` : base
      if (accountDisabled(platform, m.id)) {
        return { id: m.id, name, balanceKey: '已停用', status: 'off' as const, disabled: true }
      }
      if (m.needsRelogin) {
        return { id: m.id, name, balanceKey: '已失效', status: 'bad' as const, disabled: true }
      }
      const warn = (m.cooldownUntil ?? 0) > now || lowBalance(platform, m.id, m.wallet?.total)
      return {
        id: m.id, name,
        ...(m.wallet ? { balanceValue: fmtNum(m.wallet.total), balanceKey: '积分' } : { balanceKey: '余额未知' }),
        status: warn ? 'warn' as const : 'ok' as const, disabled: false,
      }
    })
  }
  if (platform === 'teleagent' || platform === 'minimax') {
    const metas = platform === 'teleagent' ? listTokenMeta('teleagent') : listMmMeta()
    return metas.map(m => {
      const name = accountDisplayName(platform, m.id, m.label)
      if (accountDisabled(platform, m.id)) {
        return { id: m.id, name, balanceKey: '已停用', status: 'off' as const, disabled: true }
      }
      // 674：读状态查询落下的余额缓存（天翼/MiniMax 此前写死余额未知）
      const warn = lowBalance(platform, m.id, m.balance)
      return {
        id: m.id, name,
        ...(typeof m.balance === 'number'
          ? { balanceValue: fmtNum(m.balance), balanceKey: '积分' }
          : { balanceKey: '余额未知' }),
        status: warn ? 'warn' as const : 'ok' as const, disabled: false,
      }
    })
  }
  return listDoubaoAccounts().map(m => {
    const name = accountDisplayName(platform, m.id, m.label)
    if (accountDisabled(platform, m.id)) {
      return { id: m.id, name, balanceKey: '已停用', status: 'off' as const, disabled: true }
    }
    const win = m.quota?.windows[0]
    if (!win) {
      return { id: m.id, name, balanceKey: '额度未查询', status: 'warn' as const, disabled: false }
    }
    const pct = Math.round(win.usedPercent)
    return {
      id: m.id, name, balanceKey: '已用 {n}%', balancePct: pct,
      status: pct >= 90 ? 'warn' as const : 'ok' as const, disabled: false,
    }
  })
}

/** 平台胶囊上的可用账号数（预览「N 个可用」，失效/停用不计） */
export function poolPickerUsableCount(platform: PoolPickerPlatform): number {
  return listPoolPickerAccounts(platform).filter(a => !a.disabled).length
}

/**
 * 小窗打开时补查天翼/MiniMax 余额（674）：缓存没有或超过 10 分钟才发请求，
 * 查到落缓存供 listPoolPickerAccounts 读；失败静默保留旧缓存/未知，不编造。
 */
export async function refreshPoolPickerBalances(platform: PoolPickerPlatform): Promise<boolean> {
  if (platform === 'minimax') {
    const stale = listMmMeta().some(m => typeof m.balance !== 'number' || Date.now() - (m.balanceAt ?? 0) > 10 * 60 * 1000)
    if (!stale) return false
    await mmAccountStatuses().catch(() => [])
    return true
  }
  if (platform !== 'teleagent') return false
  let changed = false
  for (const m of listTokenMeta('teleagent')) {
    if (typeof m.balance === 'number' && Date.now() - (m.balanceAt ?? 0) <= 10 * 60 * 1000) continue
    try {
      const secret = await loadTokenSecret('teleagent', m.id)
      if (!secret) continue
      const st = await getTokenStatus('teleagent', secret)
      if (typeof st.balance === 'number') { cacheTokenBalance('teleagent', m.id, st.balance); changed = true }
    } catch { /* 保留旧缓存 */ }
  }
  return changed
}
