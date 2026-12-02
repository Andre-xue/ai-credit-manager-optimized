// Telegram 机器人派活（v0.1.575）：桌面端轮询账号服务器的机器人任务队列，
// 经既有工作台派活路径（remoteAccess 任务处理器）建任务，终态回报结果摘要。
// 轮询/回报失败一律静默重试，不弹错、不打扰用户。
import type { BotPendingTask } from './accountServer'

export const BOT_DISPATCH_MAP_KEY = 'acm.botdispatch.v1'
export const BOT_DISPATCH_ENABLED_KEY = 'acm.botdispatch.enabled.v1'
export const BOT_DISPATCH_POLL_MS = 10_000
export const BOT_RESULT_MAX_CHARS = 1500

export type BotReportStatus = 'running' | 'done' | 'failed' | 'cancelled'

export interface BotLocalTaskState {
  /** 本地任务当前状态（工作台状态词） */
  status: string
  /** 终态时的纯文本结果摘要（done）或失败原因（failed） */
  summary?: string
}

export interface BotDispatchDeps {
  /** 开关与登录门控：false 时本轮直接跳过（不发请求） */
  isEnabled: () => boolean | Promise<boolean>
  fetchPending: () => Promise<BotPendingTask[]>
  /** 建工作台任务：返回本地任务 id；处理器未就绪（工作台未打开）返回 null 表示稍后重试；
   * 真实失败（无可用 Agent 等）抛错，引擎据此回报 failed */
  createTask: (text: string, botTaskId: string, specify?: { agentName?: string; verifierName?: string }) => Promise<{ taskId: string } | null>
  getLocalTask: (taskId: string) => BotLocalTaskState | null
  /** 取消本地任务（排队/待放行直接停，运行中杀进程）；成功返回 true */
  cancelLocalTask: (taskId: string) => Promise<boolean>
  reportStatus: (botTaskId: string, status: BotReportStatus, extra?: { result?: string; error?: string }) => Promise<void>
  loadMap: () => Record<string, string>
  saveMap: (m: Record<string, string>) => void
}

/** 本地状态 → 机器人回报状态；null = 非终态继续等 */
export function mapLocalStatus(local: BotLocalTaskState): { status: BotReportStatus; result?: string; error?: string } | null {
  switch (local.status) {
    case 'done':
      return { status: 'done', result: (local.summary || '').slice(0, BOT_RESULT_MAX_CHARS) }
    case 'failed':
    case 'unresolved':
      return { status: 'failed', error: (local.summary || '任务执行失败').slice(0, 500) }
    case 'stopped':
      return { status: 'cancelled' }
    default:
      return null
  }
}

export function loadBotDispatchMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(BOT_DISPATCH_MAP_KEY)
    const p = raw ? JSON.parse(raw) as Record<string, string> : {}
    return p && typeof p === 'object' ? p : {}
  } catch { return {} }
}

export function saveBotDispatchMap(m: Record<string, string>): void {
  try { localStorage.setItem(BOT_DISPATCH_MAP_KEY, JSON.stringify(m)) } catch { /* 忽略 */ }
}

export function loadBotDispatchEnabled(): boolean {
  try { return localStorage.getItem(BOT_DISPATCH_ENABLED_KEY) !== '0' } catch { return true }
}

export function saveBotDispatchEnabled(on: boolean): void {
  try { localStorage.setItem(BOT_DISPATCH_ENABLED_KEY, on ? '1' : '0') } catch { /* 忽略 */ }
}

/**
 * 一轮轮询：领取新任务建卡、处理取消请求、回报终态。
 * 任何一步失败都静默（下轮重试），映射只在回报成功后才移除。
 */
export async function botDispatchTick(deps: BotDispatchDeps): Promise<void> {
  try {
    if (!(await deps.isEnabled())) return
    const pending = await deps.fetchPending()
    const map = { ...deps.loadMap() }
    let mapChanged = false
    const pendingById = new Map(pending.map(t => [t.id, t]))

    // 1) 新任务：建卡并回报 running
    for (const t of pending) {
      if (t.status !== 'queued' || map[t.id]) continue
      try {
        const created = await deps.createTask(t.text, t.id, { agentName: t.agentName, verifierName: t.verifierName })
        if (!created) continue // 工作台未就绪，下轮再试（服务端保持 queued）
        map[t.id] = created.taskId
        mapChanged = true
        await deps.reportStatus(t.id, 'running')
      } catch (e) {
        // 真实建卡失败（无可用 Agent / 工作目录未设等）：如实回报 failed，不静默吞
        try {
          await deps.reportStatus(t.id, 'failed', { error: e instanceof Error ? e.message : '派活失败' })
        } catch { /* 回报也失败则下轮重试建卡 */ }
      }
    }

    // 2) 已映射任务：取消请求优先，其次终态回报
    for (const [botId, localId] of Object.entries(map)) {
      const remote = pendingById.get(botId)
      if (remote?.cancelRequested) {
        try {
          const ok = await deps.cancelLocalTask(localId)
          if (ok) {
            await deps.reportStatus(botId, 'cancelled')
            delete map[botId]
            mapChanged = true
          }
        } catch { /* 下轮重试 */ }
        continue
      }
      const local = deps.getLocalTask(localId)
      if (!local) continue // 本地任务被删/未加载：保持映射，等它出现或人工处理
      const mapped = mapLocalStatus(local)
      if (!mapped) continue
      try {
        await deps.reportStatus(botId, mapped.status, { result: mapped.result, error: mapped.error })
        delete map[botId]
        mapChanged = true
      } catch { /* 下轮重试回报 */ }
    }

    if (mapChanged) deps.saveMap(map)
  } catch {
    // 轮询整体失败（网络/未登录等）：静默，下轮重试
  }
}
