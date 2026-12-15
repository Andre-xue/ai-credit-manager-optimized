/**
 * 每账号设置（v0.1.656 设置下沉）：自动化开关 / 启用停用 / 留底积分
 * 按 platform:accountId 一份存本机。自动化开关未单独设过时继承
 * 现平台开关值（调用方传 fallback），设过后该账号独立、互不影响。
 * 备注名与固定当前沿用 poolCore 既有存储，不在这里重复。
 */
import { writePref } from './localStore'

export interface AccountSetting {
  /** 停用：分配与自动化都跳过这个号 */
  disabled?: boolean
  /** 留底积分：已知余额 ≤ 下限不派活（余额型池平台） */
  reserveCredits?: number
  /** 自动化开关 per 任务 id（checkin / report / tasks / streak / travel） */
  auto?: Record<string, boolean>
  /** 自动化运行时点 per 任务 id（小时数组，Asia/Shanghai） */
  autoHours?: Record<string, number[]>
}

const KEY = 'acm.accountSettings.v1'
export const ACCOUNT_SETTINGS_EVENT = 'acm-account-settings'

type Store = Record<string, AccountSetting>

function readStore(): Store {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Store
    return v && typeof v === 'object' ? v : {}
  } catch { return {} }
}

function writeStore(s: Store): void {
  writePref(KEY, JSON.stringify(s))
  try { window.dispatchEvent(new CustomEvent(ACCOUNT_SETTINGS_EVENT)) } catch { /* 忽略 */ }
}

const keyOf = (platform: string, accountId: string) => `${platform}:${accountId}`

export function getAccountSetting(platform: string, accountId: string): AccountSetting {
  return readStore()[keyOf(platform, accountId)] ?? {}
}

export function patchAccountSetting(platform: string, accountId: string, patch: Partial<AccountSetting>): void {
  const s = readStore()
  const k = keyOf(platform, accountId)
  const next: AccountSetting = { ...s[k], ...patch }
  if (!next.disabled) delete next.disabled
  if (!next.reserveCredits || next.reserveCredits <= 0) delete next.reserveCredits
  if (next.auto && !Object.keys(next.auto).length) delete next.auto
  if (next.autoHours && !Object.keys(next.autoHours).length) delete next.autoHours
  if (Object.keys(next).length) s[k] = next
  else delete s[k]
  writeStore(s)
}

/** 移除账号时清掉它的每账号设置，避免同 id 新号继承旧开关 */
export function clearAccountSetting(platform: string, accountId: string): void {
  const s = readStore()
  if (!(keyOf(platform, accountId) in s)) return
  delete s[keyOf(platform, accountId)]
  writeStore(s)
}

export function accountDisabled(platform: string, accountId: string): boolean {
  return getAccountSetting(platform, accountId).disabled === true
}

export function setAccountDisabled(platform: string, accountId: string, disabled: boolean): void {
  patchAccountSetting(platform, accountId, { disabled: disabled || undefined })
}

export function accountReserveCredits(platform: string, accountId: string): number | undefined {
  const v = getAccountSetting(platform, accountId).reserveCredits
  return v && v > 0 ? v : undefined
}

export function setAccountReserveCredits(platform: string, accountId: string, v: number | undefined): void {
  patchAccountSetting(platform, accountId, { reserveCredits: v && v > 0 ? v : undefined })
}

/**
 * 每账号自动化开关：单独设过用自己的，没设过继承平台开关值（fallback）。
 * 这是 656 上线时「默认继承现平台开关值、不重设」的落点。
 */
export function accountAutoEnabled(platform: string, accountId: string, job: string, fallback: boolean): boolean {
  const v = getAccountSetting(platform, accountId).auto?.[job]
  return typeof v === 'boolean' ? v : fallback
}

export function setAccountAuto(platform: string, accountId: string, job: string, on: boolean): void {
  const cur = getAccountSetting(platform, accountId)
  patchAccountSetting(platform, accountId, { auto: { ...cur.auto, [job]: on } })
}

/** 每账号自动化时点：单独设过用自己的，没设过继承平台时点（fallback） */
export function accountAutoHours(platform: string, accountId: string, job: string, fallback: number[]): number[] {
  const v = getAccountSetting(platform, accountId).autoHours?.[job]
  return Array.isArray(v) && v.length ? v : fallback
}

export function setAccountAutoHours(platform: string, accountId: string, job: string, hours: number[]): void {
  const cur = getAccountSetting(platform, accountId)
  patchAccountSetting(platform, accountId, { autoHours: { ...cur.autoHours, [job]: hours } })
}
