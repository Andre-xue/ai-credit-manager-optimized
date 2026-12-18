import {
  hasCheckinCred, loadCheckinCred, getCheckinStatus, claimCheckin,
  getWorkbuddyStatus, claimWorkbuddy, getMinimaxStatus, claimMinimax,
  type CheckinStatus,
} from './checkin'
import { listPoolMeta, poolCredBox, migrateLegacyWorkbuddyCred, poolAccountStatuses, getPoolState } from './wbPool'
import { listMmMeta, mmCredBox, migrateLegacyMinimaxCred, mmAccountStatuses } from './mmPool'
import { getPlatformEnabled, platformMeta, POINTS_TOKEN_PLATFORM_IDS, TOKEN_PLATFORM_IDS } from './checkinPlatforms'
import { listTokenMeta, loadTokenSecret, hasAnyTokenAccounts, cacheTokenBalance, updateTokenAccountSecret } from './tokenPool'
import { getTokenStatus, claimToken } from './tokenCheckin'
import { getBiometricPassword } from './crypto'
import { hasLegacyOperationalCreds } from './credMigration'
import { writePref } from './localStore'
import { accountAutoEnabled, accountDisabled } from './accountSettings'

/**
 * 一键签到 / 自动签到（v0.1.362）：把所有已连接来源（MiniMax 单账号 + WorkBuddy
 * 账号池每个号）逐个查状态、可领就领，结果汇总并留痕到本机存储——
 * 菜单栏迷你窗直接读留痕展示，也可自己发起（全程不打开主窗口）。
 * 自动签到偏好只存本机；v0.1.470 起凭据是设备本地密钥加密，执行不再需要
 * 解锁保险箱；只有还没迁移的旧版凭据（主密码加密）才需要密码（会话或指纹副本）。
 */

export interface CheckinRunItem {
  label: string
  outcome: 'claimed' | 'already' | 'pending' | 'error'
  message: string
  points?: number
}

export interface CheckinRun { at: number; items: CheckinRunItem[] }

const RUN_KEY = 'acm.checkin.lastRun.v1'
export const AUTO_KEY = 'acm.checkin.auto.v1'

export function readLastCheckinRun(): CheckinRun | null {
  try {
    const v = JSON.parse(localStorage.getItem(RUN_KEY) ?? 'null') as CheckinRun | null
    return v && typeof v.at === 'number' && Array.isArray(v.items) ? v : null
  } catch { return null }
}

/**
 * 清空本机签到留痕（v0.1.426）：只清 acm.checkin.lastRun.v1 这一条显示记录，
 * 不碰任何凭据与账号。两处（签到页 / 迷你窗）同读同一份记录：跨窗靠
 * localStorage 的 storage 事件，同窗靠 'acm-checkin-done'，清一处两处都空。
 * 注意：清空后今日守卫 checkinRunIsToday 读不到记录，自动签到下一 tick 会
 * 重新跑一次当天签到——各平台只会返回「已领」，不会重复领积分，留痕会以
 * 「已签到」的形式重新出现。这是清留痕的固有后果，不是 bug。
 */
export function clearLastCheckinRun(): void {
  try { localStorage.removeItem(RUN_KEY) } catch { /* 忽略 */ }
  try { window.dispatchEvent(new CustomEvent('acm-checkin-done')) } catch { /* 忽略 */ }
}

export function checkinRunIsToday(run: CheckinRun | null): boolean {
  if (!run) return false
  const d = new Date(run.at)
  const now = new Date()
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
}

export function getAutoCheckinEnabled(): boolean {
  try { return localStorage.getItem(AUTO_KEY) === '1' } catch { return false }
}

export function setAutoCheckinEnabled(v: boolean): void {
  writePref(AUTO_KEY, v ? '1' : '0')
}

/** 每日调度时间（656 统一设置页）：到点后打开 App / tick 才跑自动签到。
 * 默认 00:05 ≈ 既有「打开 App 就跑」，不改变老用户行为；可选时点与预览一致。 */
export const CHECKIN_SCHEDULE_TIMES = ['00:05', '08:00', '09:00', '12:00'] as const
const SCHEDULE_KEY = 'acm.checkin.scheduleTime.v1'
export function getCheckinScheduleTime(): string {
  try {
    const v = localStorage.getItem(SCHEDULE_KEY)
    return (CHECKIN_SCHEDULE_TIMES as readonly string[]).includes(v ?? '') ? v! : '00:05'
  } catch { return '00:05' }
}
export function setCheckinScheduleTime(v: string): void {
  if ((CHECKIN_SCHEDULE_TIMES as readonly string[]).includes(v)) writePref(SCHEDULE_KEY, v)
}
/** 现在是否已到今日调度时间（本地时区） */
export function checkinScheduleDue(now = new Date(), time = getCheckinScheduleTime()): boolean {
  const [h, m] = time.split(':').map(Number)
  return now.getHours() * 60 + now.getMinutes() >= h * 60 + m
}

/**
 * 每账号是否参与批量/自动签到（656）：停用跳过；自动化开关每账号一份，
 * 没单独设过继承现平台开关值。逐个账号的手动签到不受影响（不走这里）。
 */
export function accountCheckinEnabled(platform: string, accountId: string): boolean {
  if (accountDisabled(platform, accountId)) return false
  if (platform === 'workbuddy' && getPoolState()[accountId]?.disabled) return false
  return accountAutoEnabled(platform, accountId, 'checkin',
    getPlatformEnabled(platform as Parameters<typeof getPlatformEnabled>[0]))
}

/**
 * 自动签到取密码（v0.1.421）：会话密码优先；锁定时会话密码是 ''（不是 null），
 * 必须用 `||` 而非 `??` 落到指纹副本——`'' ?? copy` 仍是 ''，372「锁定也能签」
 * 在自动路径上就是这么坏的。迷你窗手动签到一直用的就是 `||`。
 */
export function resolveAutoCheckinPassword(sessionPwd: string): string | null {
  return sessionPwd || getBiometricPassword()
}

export type AutoCheckinTickResult = 'ran' | 'skipped-disabled' | 'skipped-nosource' | 'skipped-today' | 'skipped-nopwd'

/**
 * 自动签到 tick 一次（v0.1.421：从 App.tsx 抽出，便于单测钉住守卫与密码来源）。
 * 抛错时由调用方静默吞掉（失败原因在迷你窗/签到页手动刷新时呈现），与旧行为一致；
 * 通知只在保险箱已解锁时弹（锁定时用指纹副本静默签，不弹通知），与旧行为一致。
 */
export async function autoCheckinTick(sessionPwd: string, notify?: (msg: string) => void): Promise<AutoCheckinTickResult> {
  if (!getAutoCheckinEnabled() || !checkinScheduleDue()) return 'skipped-disabled'
  if (!hasCheckinSources()) return 'skipped-nosource'
  if (checkinRunIsToday(readLastCheckinRun())) return 'skipped-today'
  const pwd = resolveAutoCheckinPassword(sessionPwd)
  // 470：凭据已迁本地加密时没密码照样跑；只有旧版凭据未迁且没密码才跳过
  if (!pwd && hasLegacyOperationalCreds()) return 'skipped-nopwd'
  const run = await runAllCheckins(pwd ?? undefined)
  if (sessionPwd && notify) notify(`自动签到完成：${summarizeCheckinRun(run)}`)
  return 'ran'
}

/**
 * 全平台待签到数（v0.1.552）：与签到页完全同一口径——逐个来源查实时状态，
 * 数 state === 'claimable' 的账号（WorkBuddy 池 / MiniMax 池 / 令牌类平台）。
 * 签到页打开时各区块就是这么数的；这里供 App 层角标（手机底部导航签到格、
 * 手机看板「今日待签到」卡）使用，不另立统计。单个来源查询失败只少算该来源，
 * 不整体抛错（与签到页各区块独立失败一致）。
 */
export async function countPendingCheckins(pwd?: string): Promise<number> {
  let n = 0
  try {
    for (const s of await poolAccountStatuses(pwd)) {
      if (s.status?.state === 'claimable' && !todayClaimedInRun(`WorkBuddy · ${s.meta.label}`)) n++
      else if (s.status?.state === 'claimed') recordAlreadyClaimed(`WorkBuddy · ${s.meta.label}`, s.status.message, s.status.points)
    }
  } catch { /* 该来源不可用时不计 */ }
  try {
    for (const s of await mmAccountStatuses(pwd)) {
      if (s.status?.state === 'claimable' && !todayClaimedInRun(`MiniMax · ${s.meta.label}`)) n++
      else if (s.status?.state === 'claimed') recordAlreadyClaimed(`MiniMax · ${s.meta.label}`, s.status.message, s.status.points)
    }
  } catch { /* 该来源不可用时不计 */ }
  for (const pid of POINTS_TOKEN_PLATFORM_IDS) {
    for (const meta of listTokenMeta(pid)) {
      try {
        const secret = await loadTokenSecret(pid, meta.id, pwd)
        if (!secret) continue
        const st = await getTokenStatus(pid, secret, { onSecretRotated: ns => updateTokenAccountSecret(pid, meta.id, ns).then(() => undefined) })
        cacheTokenBalance(pid, meta.id, st.balance)
        if (st.state === 'claimable' && !todayClaimedInRun(`${platformMeta(pid).name} · ${meta.label}`)) n++
        else if (st.state === 'claimed') recordAlreadyClaimed(`${platformMeta(pid).name} · ${meta.label}`, st.message, st.points)
      } catch { /* 单个账号状态失败不计 */ }
    }
  }
  return n
}

/** 有没有任何已连接的签到来源 */
export function hasCheckinSources(): boolean {
  return hasCheckinCred('minimax') || hasCheckinCred('workbuddy')
    || listPoolMeta().length > 0 || listMmMeta().length > 0 || hasAnyTokenAccounts()
}

/**
 * 逐个来源签到。密码不对（凭据全部解不开）时整体抛错，不产生误导性的逐项失败。
 */
export async function runAllCheckins(pwd?: string): Promise<CheckinRun> {
  // 旧单账号凭据先迁进多账号存储（签到页/池页没打开过时自动签到也能覆盖到）
  await migrateLegacyWorkbuddyCred(pwd).catch(() => false)
  await migrateLegacyMinimaxCred(pwd).catch(() => false)
  // 先探一次密码对不对：任一已存凭据能解开即视为正确
  let probed = false
  if (hasCheckinCred('minimax')) {
    if (await loadCheckinCred('minimax', pwd)) probed = true
  }
  if (!probed) {
    for (const meta of listPoolMeta()) {
      if (await poolCredBox(meta.id, pwd).load()) { probed = true; break }
    }
  }
  if (!probed) {
    for (const meta of listMmMeta()) {
      if (await mmCredBox(meta.id, pwd).load()) { probed = true; break }
    }
  }
  if (!probed) {
    outer: for (const pid of TOKEN_PLATFORM_IDS) {
      for (const meta of listTokenMeta(pid)) {
        if (await loadTokenSecret(pid, meta.id, pwd)) { probed = true; break outer }
      }
    }
  }
  if (!probed && hasCheckinSources()) throw new Error('主密码不正确，凭据解不开')

  const items: CheckinRunItem[] = []
  // MiniMax 多账号（平台开关关掉时批量签到跳过该平台）
  for (const meta of listMmMeta()) {
    if (!accountCheckinEnabled('minimax', meta.id)) continue
    const box = mmCredBox(meta.id, pwd)
    const label = `MiniMax · ${meta.label}`
    try {
      const st = await getMinimaxStatus(box)
      if (st.state === 'claimable') {
        const r = await claimMinimax(box)
        items.push({ label, outcome: 'claimed', message: r.message, points: r.points })
      } else if (st.state === 'claimed') {
        items.push({ label, outcome: 'already', message: st.message, points: st.points })
      } else if (st.state === 'unavailable') {
        // 694：待手动领取/待发放不是失败（如小浣熊滑块领取），不计失败待重试
        items.push({ label, outcome: 'pending', message: st.message })
      } else {
        items.push({ label, outcome: 'error', message: st.message })
      }
    } catch (e) {
      items.push({ label, outcome: 'error', message: e instanceof Error ? e.message : '签到失败' })
    }
  }
  // 迁移没成功时兜底走旧单账号路径
  if (getPlatformEnabled('minimax') && !listMmMeta().length && hasCheckinCred('minimax')) {
    try {
      const st = await getCheckinStatus('minimax', pwd)
      if (st.state === 'claimable') {
        const r = await claimCheckin('minimax', pwd)
        items.push({ label: 'MiniMax Code', outcome: 'claimed', message: r.message, points: r.points })
      } else if (st.state === 'claimed') {
        items.push({ label: 'MiniMax Code', outcome: 'already', message: st.message })
      } else {
        items.push({ label: 'MiniMax Code', outcome: 'error', message: st.message })
      }
    } catch (e) {
      items.push({ label: 'MiniMax Code', outcome: 'error', message: e instanceof Error ? e.message : '签到失败' })
    }
  }
  for (const meta of listPoolMeta()) {
    if (!accountCheckinEnabled('workbuddy', meta.id)) continue
    const box = poolCredBox(meta.id, pwd)
    const label = `WorkBuddy · ${meta.label}`
    try {
      const st = await getWorkbuddyStatus(box)
      if (st.state === 'claimable') {
        const r = await claimWorkbuddy(box)
        items.push({ label, outcome: 'claimed', message: r.message, points: r.points })
      } else if (st.state === 'claimed') {
        items.push({ label, outcome: 'already', message: st.message, points: st.points })
      } else if (st.state === 'unavailable') {
        // 694：待手动领取/待发放不是失败（如小浣熊滑块领取），不计失败待重试
        items.push({ label, outcome: 'pending', message: st.message })
      } else {
        items.push({ label, outcome: 'error', message: st.message })
      }
    } catch (e) {
      items.push({ label, outcome: 'error', message: e instanceof Error ? e.message : '签到失败' })
    }
  }
  // 令牌类平台（豆包 / 灵犀 / DuMate / 小浣熊 / 天翼 AI；Qoder 免费不可领不跑）
  for (const pid of POINTS_TOKEN_PLATFORM_IDS) {
    const meta0 = platformMeta(pid)
    for (const meta of listTokenMeta(pid)) {
      if (!accountCheckinEnabled(pid, meta.id)) continue
      const label = `${meta0.name} · ${meta.label}`
      try {
        const secret = await loadTokenSecret(pid, meta.id, pwd)
        if (!secret) { items.push({ label, outcome: 'error', message: '凭据解不开（主密码不对或凭据损坏）' }); continue }
        const rotate = { onSecretRotated: (ns: string) => updateTokenAccountSecret(pid, meta.id, ns).then(() => undefined) }
        const st = await getTokenStatus(pid, secret, rotate)
        cacheTokenBalance(pid, meta.id, st.balance)
        if (st.state === 'claimable') {
          const r = await claimToken(pid, await loadTokenSecret(pid, meta.id, pwd) ?? secret, rotate)
          items.push({ label, outcome: 'claimed', message: r.message, points: r.points })
        } else if (st.state === 'claimed') {
          items.push({ label, outcome: 'already', message: st.message, points: st.points })
        } else if (st.state === 'unavailable') {
          items.push({ label, outcome: 'pending', message: st.message })
        } else {
          items.push({ label, outcome: 'error', message: st.message })
        }
      } catch (e) {
        items.push({ label, outcome: 'error', message: e instanceof Error ? e.message : '签到失败' })
      }
    }
  }
  const run: CheckinRun = { at: Date.now(), items }
  saveCheckinRun(run)
  return run
}

function saveCheckinRun(run: CheckinRun): void {
  try { localStorage.setItem(RUN_KEY, JSON.stringify(run)) } catch { /* 忽略 */ }
  // 跨窗靠 localStorage 的 storage 事件；同窗（主窗口内自动签到完成时签到页正开着）靠这个自定义事件
  try { window.dispatchEvent(new CustomEvent('acm-checkin-done')) } catch { /* 忽略 */ }
}

/**
 * 把一次手动领取的结果并入今日留痕：主页面里逐个签、全部签也走这里，
 * 这样菜单栏迷你窗和签到页看到的是同一份记录，双向同步。
 */
/**
 * 状态实测已签时补记留痕（671）：在别处签过/自动签到留痕缺失时，主页与提醒
 * 只读留痕会误报待签到。已记过同标签非错误项则不重复写，避免事件刷新循环。
 */
export function recordAlreadyClaimed(label: string, message: string, points?: number): boolean {
  const prev = readLastCheckinRun()
  const existing = checkinRunIsToday(prev) ? prev?.items.find(i => i.label === label && i.outcome !== 'error') : undefined
  // 695：旧留痕没记 points（如 WorkBuddy 已签只记 message）时补记积分，
  // 主页今日收益才算得进签到 100/账号；已有 points 不重复改
  if (existing && (existing.points !== undefined || points === undefined)) return false
  recordCheckinOutcome({ label, outcome: 'already', message, points })
  return true
}

/**
 * 695 状态同步：今日留痕已记 claimed/already（无论何处签到、今日收益已
 * 记账）时，详情状态强制已签——服务端状态接口滞后/字段并存返回 claimable
 * 不能把已到账账号打回待签到（MiniMax +400 已到账详情仍待签、全部签到
 * 按钮还在）。全平台同口径，按钮计数都从 reconciled 状态算。
 */
export function todayClaimedInRun(label: string): boolean {
  const run = readLastCheckinRun()
  return checkinRunIsToday(run) && !!run?.items.some(i => i.label === label && (i.outcome === 'claimed' || i.outcome === 'already'))
}

export function reconcileCheckinStatus(label: string, status: CheckinStatus): CheckinStatus {
  if (status.state === 'claimed') return status
  const run = readLastCheckinRun()
  if (!checkinRunIsToday(run)) return status
  const item = run?.items.find(i => i.label === label && (i.outcome === 'claimed' || i.outcome === 'already'))
  if (!item) return status
  return {
    ...status,
    state: 'claimed',
    message: item.message || status.message,
    points: item.points ?? status.points,
  }
}

export function recordCheckinOutcome(item: CheckinRunItem): void {
  const prev = readLastCheckinRun()
  const base: CheckinRun = checkinRunIsToday(prev) && prev ? prev : { at: Date.now(), items: [] }
  const items = base.items.filter(i => i.label !== item.label)
  items.push(item)
  saveCheckinRun({ at: Date.now(), items })
}

/** 一行摘要，给通知/迷你窗标题用 */
export function summarizeCheckinRun(run: CheckinRun): string {
  const claimed = run.items.filter(i => i.outcome === 'claimed')
  const points = claimed.reduce((s, i) => s + (i.points ?? 0), 0)
  const errors = run.items.filter(i => i.outcome === 'error').length
  const pending = run.items.filter(i => i.outcome === 'pending').length
  if (!run.items.length) return '没有已连接的签到账号'
  const parts: string[] = []
  if (claimed.length) parts.push(`新领 ${claimed.length} 个${points ? `（+${points} 积分）` : ''}`)
  const already = run.items.length - claimed.length - errors - pending
  if (already) parts.push(`${already} 个已签到`)
  if (pending) parts.push(`${pending} 个待手动领取`)
  if (errors) parts.push(`${errors} 个失败`)
  return parts.join('，') || '签到完成'
}
