// 同步载荷层：整份本地数据（含加密密钥密文与保险箱材料）作为单个 JSON 载荷在各同步
// 通道间搬运。载荷口径全通道一致：网关令牌与界面语言永不离开本机、本地模型账户默认
// 不进同步。实际传输由 altSync 的文件通道（WebDAV / iCloud Drive / 自建账号 /data）
// 承担；WorkBuddy 托管云通道已于 v0.1.562 摘除（托管云长期停机、登录为死入口）。

import type { AppState } from './types'
import { isLocalProvider } from './types'
import type { KeyBackupFile } from './keyBackup'
import { getVaultSyncMaterial, applyVaultSyncMaterial, type VaultSyncMaterial } from './crypto'
import { mergeAudit } from './auditLog'
import type { PoolSyncBundle } from './poolSync'

const LAST_SYNC_KEY = 'acm.sync.lastAt'
const MAX_CLOUD_BACKUPS = 20

/** 云端快照备份：整份状态的时间点副本，与同步镜像互补——同步防丢、快照防改错可回滚 */
export interface StateSnapshot {
  id: string
  createdAt: string
  /** 产生快照的设备标识 */
  clientId: string
  note?: string
  state: AppState
  vault: VaultSyncMaterial
}

export interface SyncPayload {
  appState: AppState
  vault: VaultSyncMaterial
  /** 删除 API Key 前的密文备份（自包含，可恢复） */
  keyBackups?: KeyBackupFile[]
  /** 云端快照备份列表（旧→新），普通同步只保留不改动 */
  stateSnapshots?: StateSnapshot[]
  /** 平台账户整包（v0.1.664）：主密码加密密文，见 poolSync.ts；未启用/未解锁时原样保留远端包 */
  poolBundle?: PoolSyncBundle
  /** 客户端写入时间戳 */
  clientAt: string
  /** 写入端标识，用于识别是不是自己刚推的，避免回环拉取 */
  clientId: string
}

export function errMsg(error: unknown): string {
  // 云 SDK 的错误结构不固定：可能是 Error、{message}、{error:{message}}、
  // 或 message 本身又是个对象。深度提取可读文本，避免显示 [object Object]。
  const seen = new Set<unknown>()
  const pick = (v: unknown, depth: number): string => {
    if (v == null || depth > 4 || seen.has(v)) return ''
    seen.add(v)
    if (typeof v === 'string') return v.trim()
    if (typeof v === 'number' || typeof v === 'boolean') return String(v)
    if (v instanceof Error) return pick(v.message, depth + 1) || v.name
    if (Array.isArray(v)) return v.map(x => pick(x, depth + 1)).filter(Boolean).join('; ')
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>
      for (const k of ['message', 'msg', 'error_description', 'error', 'hint', 'details', 'detail', 'code']) {
        const s = pick(o[k], depth + 1)
        if (s && s !== '[object Object]') return s
      }
      // 兜底：安全序列化
      try {
        const s = JSON.stringify(o)
        if (s && s !== '{}') return s.slice(0, 200)
      } catch { /* ignore */ }
    }
    return ''
  }
  return pick(error, 0) || '未知错误（请检查网络或云同步登录状态）'
}

/** 生成一个稳定的本机标识（同一浏览器/App 安装内不变） */
export function getClientId(): string {
  const KEY = 'acm.sync.clientId'
  try {
    let id = localStorage.getItem(KEY)
    if (!id) {
      id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
      localStorage.setItem(KEY, id)
    }
    return id
  } catch {
    return `fallback-${Date.now()}`
  }
}

/** 把远端载荷应用到本地：先应用保险箱材料，再以远端数据为准整体覆盖本地。 */
export function applyPayload(payload: SyncPayload, local: AppState): AppState {
  if (payload.vault) applyVaultSyncMaterial(payload.vault)
  try { localStorage.setItem(LAST_SYNC_KEY, payload.clientAt) } catch { /* 忽略 */ }
  // 审计日志跨端合并（不能被覆盖丢失）：先把本地与云端按 id 并集，后面统一挂回结果
  const audit = mergeAudit(local.audit, payload.appState.audit)
  payload = { ...payload, appState: { ...payload.appState, audit } }
  // 云端默认不含本地模型：把本机已有的本地模型账户与其关联数据保留下来；
  // 若云端已包含同一账户（用户开启了「同步本地模型账户」），以云端为准，不重复保留
  const remoteIds = new Set(payload.appState.accounts.map(a => a.id))
  const localAccounts = local.accounts.filter(a => isLocalProvider(a.providerId) && !remoteIds.has(a.id))
  // 界面语言只认本机的；网关令牌 v0.1.707 起不在状态里（加密存本机
  // 专用键），合并结果一律剔除，远端旧状态带入的明文令牌不落地
  const withLocalToken = (s: AppState): AppState => ({
    ...s,
    settings: { ...s.settings, gatewayToken: undefined, language: local.settings.language },
  })
  if (!localAccounts.length) return withLocalToken(payload.appState)
  const localIds = new Set(localAccounts.map(a => a.id))
  return withLocalToken({
    ...payload.appState,
    accounts: [...payload.appState.accounts, ...localAccounts],
    quotas: [...payload.appState.quotas, ...local.quotas.filter(q => localIds.has(q.accountId))],
    usage: [...payload.appState.usage, ...local.usage.filter(u => localIds.has(u.accountId))],
    checkins: [...payload.appState.checkins, ...local.checkins.filter(c => !!c.accountId && localIds.has(c.accountId))],
  })
}

/** 为同步剥离本机专属内容（全通道共用口径）：网关令牌永不离开本机、
 * 界面语言仅本机；本地模型账户默认不进同步（includeLocal 时才带上） */
export function strippedSyncState(appState: AppState, includeLocal = false): AppState {
  const localIds = new Set(includeLocal ? [] : appState.accounts.filter(a => isLocalProvider(a.providerId)).map(a => a.id))
  const noTokenState: AppState = { ...appState, settings: { ...appState.settings, gatewayToken: undefined, language: undefined } }
  if (!localIds.size) return noTokenState
  return {
    ...noTokenState,
    accounts: noTokenState.accounts.filter(a => !localIds.has(a.id)),
    quotas: noTokenState.quotas.filter(q => !localIds.has(q.accountId)),
    usage: noTokenState.usage.filter(u => !localIds.has(u.accountId)),
    checkins: noTokenState.checkins.filter(c => !c.accountId || !localIds.has(c.accountId)),
  }
}

/** 纯函数构建同步载荷（不落库）：WebDAV / iCloud Drive / 自建账号文件通道用（v0.1.352）。
 * keyBackups 与云端快照与远端已有内容合并保留，普通通道同步不许把它们冲掉 */
export function prepareSyncPayload(appState: AppState, remotePrev: SyncPayload | null | undefined, opts?: { includeLocal?: boolean; newBackups?: KeyBackupFile[]; poolBundle?: PoolSyncBundle }): SyncPayload {
  const backups = [...(remotePrev?.keyBackups ?? []), ...(opts?.newBackups ?? [])].slice(-MAX_CLOUD_BACKUPS)
  return {
    appState: strippedSyncState(appState, opts?.includeLocal),
    vault: getVaultSyncMaterial(),
    keyBackups: backups,
    stateSnapshots: remotePrev?.stateSnapshots ?? [],
    poolBundle: opts?.poolBundle ?? remotePrev?.poolBundle,
    clientAt: new Date().toISOString(),
    clientId: getClientId(),
  }
}

export function getLastSyncAt(): string | null {
  try { return localStorage.getItem(LAST_SYNC_KEY) } catch { return null }
}
