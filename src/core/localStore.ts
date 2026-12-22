// 本机关键数据文件存储（v0.1.510）
// 背景：Agent 工作台的设置/任务/账本与静默更新开关等关键本机数据原存 WebView
// localStorage，App 更新换包时这块存储被重置（2026-11-27 实报：507 上开过的
// Agent 开关装 508 后全关、任务记录消失）。桌面端改以实体文件为事实源：
// ~/.ai-credit-manager/local-store/*.json（Rust local_store_read/write，
// 更新只换 .app 包、动不到）；localStorage 退为镜像——每次写同步镜像、
// 启动 hydrate 时文件覆盖镜像。非桌面端（网页/安卓）无文件层，行为不变。
import { isDesktopApp } from './openExternal'

export type LocalStoreName = 'agents-settings' | 'agents-tasks' | 'agents-ledger' | 'agents-vault-prune-log' | 'agents-draft' | 'agents-hidden-sessions' | 'agents-flows' | 'vault-keepalive'

const STORE_KEY: Record<LocalStoreName, string> = {
  'agents-settings': 'acm.agents.settings.v1',
  'agents-tasks': 'acm.agents.tasks.v1',
  'agents-ledger': 'acm.agents.ledger.v1',
  'agents-vault-prune-log': 'acm.agents.vaultPruneLog.v1',
  // v0.1.519：派活卡草稿（切换模块/重启不丢）与导入会话隐藏名单（仅本机）
  'agents-draft': 'acm.agents.draft.v1',
  'agents-hidden-sessions': 'acm.agents.hiddenSessions.v1',
  // v0.1.589：流程模板记录（步骤任务 id + 确认清单，切页/重启恢复阶段）
  'agents-flows': 'acm.agents.flows.v1',
  // v0.1.525：桌面「保持解锁」主密码托管副本（内容是 deviceKey 的 L1 密文，
  // 由 persistentUnlock 管理；绝不进云同步/备份，与其余本机存储同口径）
  'vault-keepalive': 'acm.vault.keepAliveCopy.v1',
}

/**
 * prefs 文件收纳的本机偏好键（仅本机、更新丢了要重设的开关/模式/更新状态类）。
 * 清单口径：开关类 + 更新偏好类 + 仅本机定版的模式类；不扩散到全部 acm.* 键。
 * 各键的日常读写仍走原 helper（读 localStorage），hydrate 负责文件↔镜像对账，
 * 写点经 writePref 同步落盘。
 */
export const PREFS_KEYS = [
  'acm.update.autoEnabled.v1', // 静默更新开关（本版点名必入）
  'acm.update.pending.v1', // 待安装更新状态（更新链关键状态）
  'acm.update.justUpdated.v1', // 「已更新到 vX」一次性标记
  'acm.vault.keepUnlocked.v1', // 在这台设备上保持解锁
  'acm.vault.keepUnlocked.migrated.v1', // 705 默认关迁移标记（区分新用户与存量在用，见 persistentUnlock）
  'acm.checkin.auto.v1', // 自动签到开关
  'acm.checkin.scheduleTime.v1', // 自动签到每日调度时间（656 统一设置页）
  'acm.accountSettings.v1', // 每账号自动化/停用/留底（656 设置下沉）
  'acm.pointsAuto.v1', // 积分自动化开关与时点（仅本机）
  'acm.comfyui.scanDesktop', // ComfyUI 扫描覆盖 Desktop（仅本机）
  'acm.comfyui.launchDesktop', // ComfyUI 拉起 Desktop（仅本机）
  'acm.moma.freeOnly.v1', // MoMA 只显示免费通道（仅本机）
  'acm.watch.showAdult.v1', // 18+ 页签显隐（仅本机）
  'acm.freeChain.mode.v1', // 免费路线模式（自动/锁定）
  'acm.lang', // 界面语言（仅本机定版）
  // v0.1.655 账号池/签到凭据文件层备份：更新重置 localStorage 时恢复，账号不丢
  'acm.marvispool.v1', 'acm.autoclawpool.v1', 'acm.autoclaw.phoneHistory.v1', 'acm.tokenpool.v1',
  'acm.marvis.guid', 'acm.autoclaw.device', // 674 设备身份进文件层，重置 localStorage 不换身份误判过期
  'acm.mmpool.v1', 'acm.wbpool.v1', 'acm.wbpool.state.v1',
] as const

type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>

function invokeFn(): InvokeFn | null {
  if (!isDesktopApp()) return null
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: InvokeFn } }
  return w.__TAURI_INTERNALS__?.invoke ?? null
}

const cache = new Map<LocalStoreName, string | null>()
let hydrated = false
let hydratePromise: Promise<void> | null = null
const listeners = new Set<() => void>()

export function isLocalStoreHydrated(): boolean { return hydrated }

/** hydrate 完成后回调（已完成则立即回调）；返回取消订阅函数 */
export function onLocalStoreHydrated(fn: () => void): () => void {
  if (hydrated) { fn(); return () => { /* 已执行 */ } }
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

function lsGet(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

// 691：镜像（localStorage）写入失败的真实原因留痕。690 真机灵犀凭据抓到
// 却报「账号保存失败：本地存储写入未生效」——代码链上该错误只在 writePref
// 返回 false（lsSet 抛异常）或同步回读不一致时抛出，同步回读不可能被并发
// 改写，故必是 setItem 抛异常，WKWebView 下即配额超限。此前异常被吞、
// 只剩「可能空间不足」的猜测文案，且 persistPrefs 从镜像现读整表，镜像
// 写不下时文件层也拿不到新值，桌面文件事实源形同虚设。
export interface MirrorWriteError { key: string; name: string; message: string; at: number }
let lastMirrorErr: MirrorWriteError | null = null
export function lastMirrorWriteError(): MirrorWriteError | null { return lastMirrorErr }

/** 可弃缓存键：配额不够时先清这些可重拉的缓存，给凭据/设置让路（691）。 */
const DISPOSABLE_CACHE_KEYS = [
  'acm.githubRank.v3', 'acm.skillLib.v4', 'acm.freegames.cache.v1',
  'acm.mail.cache.v1', 'acm.modelinfo.civitai.v1', 'acm.upstreamFree.v1',
  'acm.watch.playlistCache.v1', 'acm.watch.health.v1', 'acm.steam.deals.v1',
  'acm.steam.detail.v1', 'acm.steam.meta.v1', 'acm_agent_catalog_cache_v1',
  'acm.agentQuota.v1',
]
const DISPOSABLE_CACHE_PREFIXES = ['acm.readmeZh.', 'acm.githubRank.', 'acm.skillLib.']

function lsKeys(): string[] {
  try {
    const out: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k) out.push(k)
    }
    return out
  } catch { return [] }
}

/** 清可弃缓存腾配额，返回约释放字节数（键+值字符数估算）。 */
export function evictDisposableCaches(): number {
  let freed = 0
  for (const k of lsKeys()) {
    if ((PREFS_KEYS as readonly string[]).includes(k)) continue
    if (!DISPOSABLE_CACHE_KEYS.includes(k) && !DISPOSABLE_CACHE_PREFIXES.some(p => k.startsWith(p))) continue
    try {
      const v = localStorage.getItem(k)
      freed += k.length + (v?.length ?? 0)
      localStorage.removeItem(k)
    } catch { /* 单键失败不阻断 */ }
  }
  return freed
}

/** 镜像占用概览（只报键名与体积，不报值），供保存失败时透出真实占用。 */
export function localStorageUsage(): { totalBytes: number; top: { key: string; bytes: number }[] } {
  const entries = lsKeys().map(k => ({ key: k, bytes: k.length + (lsGet(k)?.length ?? 0) }))
  entries.sort((a, b) => b.bytes - a.bytes)
  return { totalBytes: entries.reduce((n, e) => n + e.bytes, 0), top: entries.slice(0, 3) }
}

function lsSet(key: string, v: string): boolean {
  try { localStorage.setItem(key, v); return true } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e))
    lastMirrorErr = { key, name: err.name || 'Error', message: err.message || String(e), at: Date.now() }
    // 配额超限：先清可弃缓存再重试一次，凭据不该被排行/README 缓存挤掉
    if (/quota/i.test(err.name) || /quota/i.test(err.message)) {
      if (evictDisposableCaches() > 0) {
        try { localStorage.setItem(key, v); return true } catch (e2) {
          const err2 = e2 instanceof Error ? e2 : new Error(String(e2))
          lastMirrorErr = { key, name: err2.name || 'Error', message: err2.message || String(e2), at: Date.now() }
        }
      }
    }
    return false /* 镜像写不下不阻断，文件为准 */
  }
}
function lsDel(key: string): void {
  try { localStorage.removeItem(key) } catch { /* ignore */ }
}

/** 读一份数据：hydrate 后以文件缓存为准；hydrate 前先读 localStorage 镜像兜底（首屏不空等） */
export function readLocalStore(name: LocalStoreName): string | null {
  if (cache.has(name)) return cache.get(name) ?? null
  return lsGet(STORE_KEY[name])
}

/**
 * 写一份数据：更新缓存 + localStorage 镜像 + 桌面端落文件。
 * hydrate 完成前不动文件（防首屏旧镜像覆盖文件里的新数据），hydrate 时统一对账。
 * 落盘失败只留 console 痕：内存缓存与镜像仍在，本次运行不丢，下次启动再对账。
 */
export function writeLocalStore(name: LocalStoreName, content: string): void {
  cache.set(name, content)
  lsSet(STORE_KEY[name], content)
  if (!hydrated) return
  const inv = invokeFn()
  if (!inv) return
  // 678：与 prefs 同一串行队列，防并发落盘乱序旧盖新
  queuePersist(async () => {
    try { await inv('local_store_write', { name, content }) }
    catch (e) { console.warn(`[localStore] ${name} 落盘失败（本次运行靠内存与本地镜像，重启后可能回退）`, e) }
  })
}

/**
 * 删一份数据：清缓存 + localStorage 镜像 + 桌面端删实体文件。
 * 与 writeLocalStore 不同，删除是显式意图（关「保持解锁」清托管副本），不等
 * hydrate：只要 invoke 通道在就立即删文件，避免 hydrate 前的删除被随后文件
 * 对账复活成本地残留（文件已删时 hydrate 读到 null，镜像也已清，不会迁移）。
 * 删失败只留 console 痕：缓存与镜像已清，本次运行内读不到，下次启动再对账。
 */
export function deleteLocalStore(name: LocalStoreName): void {
  cache.set(name, null)
  lsDel(STORE_KEY[name])
  const inv = invokeFn()
  if (!inv) return
  inv('local_store_delete', { name }).catch(e => {
    console.warn(`[localStore] ${name} 删除落盘失败（本次运行靠缓存与镜像，重启后可能回退）`, e)
  })
}

/**
 * 691 溢出层：镜像写不下（配额超限且清缓存后仍不够）的 prefs 值暂存内存，
 * 读路径与文件落盘都以它为准，桌面端文件层照样落盘、重启 hydrate 恢复；
 * 镜像能写下时不进溢出层，避免与镜像分叉（510 的教训只针对无条件缓存）。
 */
const prefsOverflow = new Map<string, string | null>()
/** 本窗口写过的 prefs 键（691 多窗口防盖：persist 合并文件时只认本窗口脏键
 * 的当前值，其余键以文件为准，防迷你窗用旧镜像整表盖掉主窗刚存的凭据） */
const dirtyPrefsKeys = new Set<string>()

/**
 * prefs 读：溢出层优先（镜像写不下的最新值），其余直接读 localStorage 镜像
 * ——同运行期内它就是共享真值（主窗/迷你窗共用同一份 localStorage），
 * hydrate 已在启动时把文件值对账进来。
 */
export function readPref(key: string): string | null {
  if (prefsOverflow.has(key)) {
    const v = prefsOverflow.get(key)
    if (v != null) return v
    // 本窗口删过该键，但镜像里又出现值 = 另一窗口/直写重写了，以镜像为准
    return lsGet(key)
  }
  return lsGet(key)
}

function writePrefInternal(key: string, value: string | null): { mirror: boolean; persist: Promise<boolean | null> } {
  if (!(PREFS_KEYS as readonly string[]).includes(key)) return { mirror: false, persist: Promise.resolve(null) }
  dirtyPrefsKeys.add(key)
  let mirror: boolean
  if (value == null) {
    lsDel(key)
    prefsOverflow.set(key, null)
    mirror = true
  } else {
    mirror = lsSet(key, value)
    if (mirror) prefsOverflow.delete(key)
    else prefsOverflow.set(key, value)
  }
  return { mirror, persist: persistPrefs() }
}

/** prefs 写（value=null 表示删除）：同步 localStorage 镜像，hydrate 后整表落文件。
 * 返回镜像是否写成；镜像写不下时值进溢出层、文件层仍落盘，读路径不受影响。
 * 需要当场确认落盘的凭据类调用方走 writePrefDurable。 */
export function writePref(key: string, value: string | null): boolean {
  return writePrefInternal(key, value).mirror
}

export interface PrefDurableResult {
  /** 镜像或文件层至少一处确认写成 */
  ok: boolean
  mirror: boolean
  /** true=文件已落盘，false=文件写失败，null=无文件层（安卓/网页）或未 hydrate */
  file: boolean | null
  /** 镜像写入异常原文（配额等），无异常为 undefined */
  mirrorError?: string
}

/** 691 耐久写：等文件落盘队列完成再回报，凭据保存据此判定成败并透出明因，
 * 不再只看镜像——桌面端镜像配额满时文件层仍能把账号存住。 */
export async function writePrefDurable(key: string, value: string | null): Promise<PrefDurableResult> {
  const { mirror, persist } = writePrefInternal(key, value)
  const file = await persist
  const err = !mirror && lastMirrorErr?.key === key ? `${lastMirrorErr.name}: ${lastMirrorErr.message}` : undefined
  return { ok: mirror || file === true, mirror, file, mirrorError: err }
}

// 678：落盘串行队列。prefs 是整表快照，保活续期/登录短时间连写多次时
// 并发 invoke 可能乱序完成，旧快照盖掉新文件，重启 hydrate 文件赢把刚
// 续出的新 token 回滚成旧的，下次续期吃 -107 误标失效（Marvis 微信
// 账号反复失效、AutoClaw 同病）。串行执行且快照在执行时现读镜像，
// 最后一次写的一定是最新整表。
let persistChain: Promise<unknown> = Promise.resolve()
let persistPending = 0
function queuePersist<T>(task: () => Promise<T>): Promise<T | undefined> {
  persistPending++
  const run = async (): Promise<T | undefined> => {
    try { return await task() } catch { return undefined /* 落盘失败已在 task 内留痕 */ } finally { persistPending-- }
  }
  if (persistPending === 1) {
    // 队列空闲时同步启动（invoke 当场发出），只在已有落盘在途时排队串行
    persistChain = run()
    return persistChain as Promise<T | undefined>
  }
  persistChain = persistChain.then(run, run)
  return persistChain as Promise<T | undefined>
}

/** 整表落文件：镜像与溢出层合并（溢出层是镜像写不下的最新值，必须带上，
 * 否则桌面文件事实源永远拿不到配额满时写入的凭据，691 灵犀真机根因）。
 * 返回 true=已落盘，false=写失败，null=无文件层/未 hydrate。 */
function persistPrefs(): Promise<boolean | null> {
  if (!hydrated) return Promise.resolve(null)
  const inv = invokeFn()
  if (!inv) return Promise.resolve(null)
  return queuePersist(async () => {
    // 691 多窗口合并：先读文件现值，本窗口没写过的键以文件为准（另一窗口
    // 刚存的凭据可能只在文件+其溢出层，本窗口镜像是旧表，整表盖写会丢账号）；
    // 本窗口写过的键以当前值（溢出层优先）为准，删除也只认本窗口脏键。
    let fileObj: Record<string, unknown> = {}
    try {
      const raw = await inv<string | null>('local_store_read', { name: 'prefs' })
      if (raw != null) {
        const p = JSON.parse(raw) as unknown
        if (p && typeof p === 'object') fileObj = p as Record<string, unknown>
      }
    } catch { /* 读不到文件就按镜像+溢出层整表写，与旧行为一致 */ }
    const obj: Record<string, string> = {}
    for (const k of PREFS_KEYS) {
      if (dirtyPrefsKeys.has(k) || prefsOverflow.has(k)) {
        const v = readPref(k)
        if (v != null) obj[k] = v
      } else if (typeof fileObj[k] === 'string') {
        obj[k] = fileObj[k] as string
      } else {
        const v = lsGet(k)
        if (v != null) obj[k] = v
      }
    }
    const dirtySnapshot = new Set(dirtyPrefsKeys)
    try {
      await inv('local_store_write', { name: 'prefs', content: JSON.stringify(obj) })
      // 落盘成功后清脏：之后其它窗口更新同键时，本窗口合并以文件为准不回盖
      for (const k of dirtySnapshot) {
        if ((readPref(k) ?? undefined) === obj[k]) dirtyPrefsKeys.delete(k)
      }
      return true
    } catch (e) {
      console.warn('[localStore] prefs 落盘失败（本次运行靠本地镜像，重启后可能回退）', e)
      return false
    }
  }).then(r => r ?? false)
}

/**
 * 启动时调用一次（App 挂载）：把文件事实源对账进缓存与 localStorage 镜像。
 * 口径：文件有 → 文件赢（覆盖镜像）；文件无 → localStorage 旧值一次性迁移落盘；
 * 文件读失败/损坏 → 回落 localStorage 镜像并留痕，绝不静默丢数据、不崩。
 * 完成后通知订阅者（Agent 工作台据此重读三份数据，首屏镜像与文件不一致时纠正）。
 */
export function hydrateLocalStore(): Promise<void> {
  if (hydratePromise) return hydratePromise
  hydratePromise = (async () => {
    const inv = invokeFn()
    if (inv) {
      for (const name of Object.keys(STORE_KEY) as LocalStoreName[]) {
        const key = STORE_KEY[name]
        try {
          const content = await inv<string | null>('local_store_read', { name })
          if (content != null) {
            cache.set(name, content)
            lsSet(key, content)
          } else {
            const legacy = lsGet(key)
            if (legacy != null) {
              cache.set(name, legacy)
              try { await inv('local_store_write', { name, content: legacy }) }
              catch (e) { console.warn(`[localStore] ${name} 旧值迁移落盘失败`, e) }
            } else {
              cache.set(name, null)
            }
          }
        } catch (e) {
          console.warn(`[localStore] ${name} 文件读取失败，回落本地镜像`, e)
          cache.set(name, lsGet(key))
        }
      }
      try {
        const raw = await inv<string | null>('local_store_read', { name: 'prefs' })
        if (raw != null) {
          let obj: Record<string, unknown> = {}
          try {
            const p = JSON.parse(raw) as unknown
            if (p && typeof p === 'object') obj = p as Record<string, unknown>
          } catch { console.warn('[localStore] prefs 文件损坏，回落本地镜像') }
          for (const k of PREFS_KEYS) {
            const v = obj[k]
            // 691：文件值写不进镜像（配额满）时进溢出层，读路径仍以文件为准，
            // 不让镜像里的旧表把文件里的新凭据盖回去
            if (typeof v === 'string' && !lsSet(k, v)) prefsOverflow.set(k, v)
          }
          // 678：镜像里有、文件里没有的键（hydrate 前生成的 Marvis guid /
          // AutoClaw device_id 等设备身份）补落文件，否则下次 localStorage
          // 被更新重置就换设备身份，续期被上游当第二台机器拒绝、三账号
          // 一起鉴权拒绝冷却。文件已有的键仍以文件为准（上面已覆盖镜像）。
          hydrated = true
          await persistPrefs()
        } else {
          hydrated = true // 先置位，persistPrefs 才肯落盘（把现有镜像整表迁移）
          await persistPrefs()
        }
      } catch (e) {
        console.warn('[localStore] prefs 文件读取失败，回落本地镜像', e)
      }
    }
    hydrated = true
    listeners.forEach(fn => { try { fn() } catch { /* 单个订阅者异常不阻断其余 */ } })
    listeners.clear()
  })()
  return hydratePromise
}
