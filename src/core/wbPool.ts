import { writePref, readPref } from './localStore'
import { encryptLocalSecret, decryptStoredSecret, isLegacyCipher, migrateCipherValue } from './deviceKey'
import {
  effectivePoolStrategy, nextRoundRobinCursor, stickyAccountFor, bindStickyAccount,
  parseCreditPackages, classifyPoolError, parseRateLimitReset, sanitizePoolMessages,
  orderByStrategy, planKeepalive, recordPoolUsage, loadPinnedCurrent, loadPoolDefaultModel, type CreditSummary,
} from './poolCore'
import {
  httpCall, parseJson, workbuddyRefresh, getWorkbuddyStatus, claimWorkbuddy,
  hasCheckinCred, loadCheckinCred, clearCheckinCred,
  type CheckinCred, type CheckinStatus, type CredBox,
} from './checkin'

/**
 * WorkBuddy 账号池（v0.1.359，一期）：多个 WorkBuddy 账号经 OAuth 授权入池，
 * 对外当一个模型来源用——对话请求按顺序轮换账号，限流/积分不足自动冷却并切换，
 * token 过期自动续期。做法参考开源项目 dsh-xdpool（MIT）的公开协议行为，独立实现。
 *
 * 凭据：每个账号的 token 用保险箱主密码单独加密，只存本机（不云同步——
 * refresh token 会轮换，多设备同时刷新会互相作废，池子天然是单设备概念）。
 * 池状态（停用/置顶/冷却/最近错误）是非秘密数据，明文存本机。
 */

const POOL_KEY = 'acm.wbpool.v1'
const STATE_KEY = 'acm.wbpool.state.v1'
const MODEL_KEY = 'acm.wbpool.model'

export interface PoolAccountMeta { id: string; label: string; uid: string }
interface PoolEntry extends PoolAccountMeta { cipher: string }
export interface PoolAccountState {
  disabled?: boolean
  pinned?: boolean
  cooldownUntil?: number
  lastError?: string
  lastUsedAt?: number
  /** v0.1.610 按模型冷却 modelId→到期 ms */
  modelCooldowns?: Record<string, number>
  /** 留底积分（已知余额 ≤ 下限不派活） */
  reserveCredits?: number
  creditRemain?: number
  creditNearestExpiry?: number
  creditCheckedAt?: number
  revoked?: boolean
  keepaliveFailStreak?: number
  lastKeepaliveAt?: number
}

interface PoolFile { accounts: PoolEntry[] }

function readPoolFile(): PoolFile {
  try {
    const v = JSON.parse(readPref(POOL_KEY) ?? '{}') as PoolFile
    return { accounts: Array.isArray(v.accounts) ? v.accounts : [] }
  } catch { return { accounts: [] } }
}

function writePoolFile(f: PoolFile): void {
  try { writePref(POOL_KEY, JSON.stringify(f)) } catch { /* 忽略 */ }
}

export function listPoolMeta(): PoolAccountMeta[] {
  return readPoolFile().accounts.map(({ id, label, uid }) => ({ id, label, uid }))
}

export function hasPoolAccounts(): boolean {
  return readPoolFile().accounts.length > 0
}

export async function addPoolAccount(cred: CheckinCred, _pwd?: string): Promise<PoolAccountMeta> {
  const f = readPoolFile()
  const id = cred.uid || `wb-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
  const meta: PoolAccountMeta = { id, label: cred.label || 'WorkBuddy 账号', uid: cred.uid }
  const cipher = await encryptLocalSecret(JSON.stringify(cred))
  const existing = f.accounts.findIndex(a => a.id === id)
  if (existing >= 0) f.accounts[existing] = { ...meta, cipher }
  else f.accounts.push({ ...meta, cipher })
  writePoolFile(f)
  return meta
}

export function removePoolAccount(id: string): void {
  const f = readPoolFile()
  f.accounts = f.accounts.filter(a => a.id !== id)
  writePoolFile(f)
  const st = readPoolState()
  delete st[id]
  writePoolState(st)
}

export function poolCredBox(id: string, pwd?: string): CredBox {
  return {
    load: async () => {
      const entry = readPoolFile().accounts.find(a => a.id === id)
      if (!entry) return null
      try {
        const cred = JSON.parse(await decryptStoredSecret(entry.cipher, pwd)) as CheckinCred
        if (!cred || !cred.accessToken) return null
        // 旧格式靠主密码解开后顺手回写本地密文（惰性迁移）：直接走 save 回写
        if (isLegacyCipher(entry.cipher)) {
          const f = readPoolFile()
          const e2 = f.accounts.find(a => a.id === id)
          if (e2) { e2.cipher = await encryptLocalSecret(JSON.stringify(cred)); writePoolFile(f) }
        }
        return cred
      } catch { return null }
    },
    save: async cred => {
      const f = readPoolFile()
      const entry = f.accounts.find(a => a.id === id)
      if (!entry) return
      entry.cipher = await encryptLocalSecret(JSON.stringify(cred))
      if (cred.label) entry.label = cred.label
      if (cred.uid) entry.uid = cred.uid
      writePoolFile(f)
    },
  }
}

/** 池里还有几份旧格式密文没迁（v0.1.470 迁移审计用） */
export function countLegacyPoolCreds(): number {
  return readPoolFile().accounts.filter(a => isLegacyCipher(a.cipher)).length
}

/** 把池里旧格式密文批量迁成本地密文；返回成功迁移数（幂等） */
export async function migratePoolCreds(pwd: string): Promise<number> {
  const f = readPoolFile()
  let n = 0
  for (const a of f.accounts) {
    if (!isLegacyCipher(a.cipher)) continue
    try {
      const next = await migrateCipherValue(a.cipher, pwd)
      if (next) { a.cipher = next; n++ }
    } catch { /* 跳过 */ }
  }
  if (n) writePoolFile(f)
  return n
}

/** 把签到页时代的单个 WorkBuddy 凭据迁进池子（只迁一次，迁完删旧存储防分叉） */
export async function migrateLegacyWorkbuddyCred(pwd?: string): Promise<boolean> {
  if (hasPoolAccounts() || !hasCheckinCred('workbuddy')) return false
  const cred = await loadCheckinCred('workbuddy', pwd)
  if (!cred) return false
  await addPoolAccount(cred, pwd)
  clearCheckinCred('workbuddy')
  return true
}

// ---------------- 池状态（非秘密） ----------------

type PoolStateMap = Record<string, PoolAccountState>

function readPoolState(): PoolStateMap {
  try { return JSON.parse(readPref(STATE_KEY) ?? '{}') as PoolStateMap } catch { return {} }
}

function writePoolState(st: PoolStateMap): void {
  try { writePref(STATE_KEY, JSON.stringify(st)) } catch { /* 忽略 */ }
}

export function getPoolState(): PoolStateMap { return readPoolState() }

export function patchPoolState(id: string, patch: PoolAccountState): void {
  const st = readPoolState()
  st[id] = { ...st[id], ...patch }
  writePoolState(st)
}

/** 候选顺序：置顶优先，其次最久未用；停用剔除，冷却中的排最后（全冷却时仍可兜底尝试） */
export function orderPoolCandidates(
  metas: PoolAccountMeta[], state: PoolStateMap, now: number,
): { ready: PoolAccountMeta[]; cooling: PoolAccountMeta[] } {
  const r = orderByStrategy(metas, state, { strategy: 'balanced', now, pinnedId: loadPinnedCurrent('workbuddy') })
  return { ready: r.ready, cooling: r.resting.map(x => x.meta) }
}

// ---------------- WorkBuddy 对话（池调用） ----------------

const CHAT_UA = 'CLI/2.63.2 CodeBuddy/2.63.2'

function chatBase(cred: CheckinCred): string {
  if (cred.domain && /codebuddy\.ai/i.test(cred.domain)) return 'https://www.codebuddy.ai'
  return 'https://copilot.tencent.com'
}

function billingBase(cred: CheckinCred): string {
  return cred.domain ? `https://${cred.domain}` : 'https://www.codebuddy.cn'
}

function uuid(): string {
  try { return crypto.randomUUID() } catch {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = (Math.random() * 16) | 0
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
    })
  }
}

function chatHeaders(cred: CheckinCred): Record<string, string> {
  const origin = billingBase(cred)
  return {
    Accept: 'application/json, text/plain, */*',
    'X-Requested-With': 'XMLHttpRequest',
    Origin: origin,
    Referer: `${origin}/`,
    'User-Agent': CHAT_UA,
    'Content-Type': 'application/json',
    Authorization: `Bearer ${cred.accessToken}`,
    ...(cred.uid ? { 'X-User-Id': cred.uid } : { 'X-No-User-Id': '1' }),
    'X-No-Enterprise-Id': '1',
    ...(cred.domain ? { 'X-Domain': cred.domain } : { 'X-No-Department-Info': '1' }),
    'X-Product': 'SaaS',
    'X-IDE-Name': 'WorkBuddy',
    'X-IDE-Type': 'WorkBuddy',
    'X-IDE-Version': '5.5.6',
    'X-Conversation-ID': uuid(),
    'X-Conversation-Request-ID': uuid(),
    'X-Conversation-Message-ID': uuid(),
    'acp-connection-id': uuid(),
    'X-Request-ID': uuid(),
    'X-Agent-Intent': 'craft',
    'X-Agent-Purpose': 'conversation',
    'X-Private-Data': 'true',
    'x-codebuddy-request': '1',
  }
}

/** 从聊天响应里提正文：接口强制流式（SSE），也兼容普通 JSON */
export function extractCompletionText(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('{')) {
    const body = parseJson(trimmed)
    const choices = body?.choices as { message?: { content?: unknown } }[] | undefined
    const content = choices?.[0]?.message?.content
    if (typeof content === 'string') return content
  }
  let out = ''
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t.startsWith('data:')) continue
    const payload = t.slice(5).trim()
    if (!payload || payload === '[DONE]') continue
    const chunk = parseJson(payload)
    const choices = chunk?.choices as { delta?: { content?: unknown }; message?: { content?: unknown } }[] | undefined
    const delta = choices?.[0]?.delta?.content ?? choices?.[0]?.message?.content
    if (typeof delta === 'string') out += delta
  }
  return out
}

export type ChatErrorKind = 'auth' | 'rate' | 'quota' | 'other'

export function classifyChatError(status: number, text: string): ChatErrorKind {
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'rate'
  if (/积分不足|余额不足|quota|insufficient/i.test(text)) return 'quota'
  if (/限流|rate.?limit|too many/i.test(text)) return 'rate'
  return 'other'
}

export interface PoolChatResult { text: string; accountId: string; accountLabel: string; model: string }
export interface PoolChatMessage { role: string; content: unknown }

export function getPoolModelPref(): string {
  try { return localStorage.getItem(MODEL_KEY) ?? '' } catch { return '' }
}

/** 池模型偏好变化的同窗广播事件名（v0.1.544：签到中心与翻译面板两处选择器共用同一偏好） */
export const POOL_MODEL_PREF_EVENT = 'acm-wbpool-model-pref'

export function setPoolModelPref(model: string): void {
  try { localStorage.setItem(MODEL_KEY, model) } catch { /* 忽略 */ }
  // 同窗广播：storage 事件在同文档不触发，两处选择器靠这个事件即时同步
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(POOL_MODEL_PREF_EVENT, { detail: model }))
    }
  } catch { /* 忽略 */ }
}

/** 订阅池模型偏好变化（同窗广播 + 跨窗 storage 事件），返回退订函数 */
export function onPoolModelPrefChange(cb: (model: string) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onEvt = () => cb(getPoolModelPref())
  const onStorage = (e: StorageEvent) => { if (e.key === MODEL_KEY) cb(getPoolModelPref()) }
  window.addEventListener(POOL_MODEL_PREF_EVENT, onEvt)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(POOL_MODEL_PREF_EVENT, onEvt)
    window.removeEventListener('storage', onStorage)
  }
}

export interface WbModel { id: string; name: string; credits: string }

/** id 短后缀：末 6 位起，同组内撞了就逐位加长，保证组内唯一 */
function poolModelIdSuffix(id: string, group: WbModel[]): string {
  let len = Math.min(6, id.length)
  while (len < id.length && group.some(m => m.id !== id && m.id.slice(-len) === id.slice(-len))) len++
  return id.slice(-len)
}

/**
 * 池模型选项文案（v0.1.544，签到中心与翻译面板共用同一函数，保证两处显示一致）：
 * 官方目录本身有同名不同 id 的条目（如两个「Hy4 flash」，倍率 x0.00 与 x0.03），
 * 不消歧用户分不清。不重名 → 原名不加后缀；同名 → 附倍率（如「Hy4 flash（x0.00）」），
 * 倍率也相同或缺失时再附 id 短后缀。只改文案、不动顺序与默认选中。
 */
export function poolModelOptionLabels(models: WbModel[]): Map<string, string> {
  const out = new Map<string, string>()
  const byName = new Map<string, WbModel[]>()
  for (const m of models) {
    const g = byName.get(m.name) ?? []
    g.push(m)
    byName.set(m.name, g)
  }
  for (const m of models) {
    const group = byName.get(m.name) ?? [m]
    if (group.length <= 1) { out.set(m.id, m.name); continue }
    const parts: string[] = []
    const creditsShared = group.filter(x => x.credits === m.credits).length > 1
    if (m.credits) parts.push(m.credits)
    if (!m.credits || creditsShared) parts.push(poolModelIdSuffix(m.id, group))
    out.set(m.id, `${m.name}（${parts.join(' · ')}）`)
  }
  return out
}

let modelCache: { at: number; models: WbModel[] } | null = null

/** 写死回落清单（654）：目录接口拉不到时用，id 据 xdpool 克隆实测目录；
 * 只作回落，拉到真目录即被覆盖（目录层缓存一天）。 */
export const WB_FALLBACK_MODELS: WbModel[] = [
  { id: 'auto', name: 'Auto', credits: '' },
  { id: 'hy4flash-free', name: 'Hy4 flash', credits: 'x0.00' },
  { id: 'hy4flash', name: 'Hy4 flash', credits: 'x0.03' },
  { id: 'hy4std', name: 'Hy4', credits: 'x0.29' },
  { id: 'hy3', name: 'Hy3', credits: '' },
  { id: 'deepseek-v4.1-flash', name: 'Deepseek-V4.1-Flash', credits: '' },
  { id: 'deepseek-v4-pro', name: 'Deepseek-V4-Pro', credits: '' },
]

/**
 * 官方可用清单过滤（660，Ethan 真机：接口拉到 38 个、官方才 14 个）。
 * 目录 payload 是全量条目（含生图/视频/旧模型），官方选择器只展示
 * agents 里 cli 的白名单（xdpool 克隆实测同口径：payload {models, agents}，
 * cli 白名单即官方可用清单）。过滤：①disabled 删；②无 token 上限的
 * 生图/视频条目删（字段存在时才按此过滤，防接口改形全删）；③有 cli
 * 白名单且交集非空时只留白名单并按白名单顺序；④按 id 去重。
 */
export function filterWbCatalog(rawModels: unknown, rawAgents: unknown): WbModel[] {
  const raw = Array.isArray(rawModels) ? rawModels : []
  const entries = raw.map(m => (m && typeof m === 'object' ? m : {}) as Record<string, unknown>)
    .filter(o => typeof o.id === 'string' && o.id && o.disabled !== true)
  const hasLimits = entries.some(o => typeof o.maxInputTokens === 'number' && o.maxInputTokens > 0)
  const usable = hasLimits
    ? entries.filter(o => typeof o.maxInputTokens === 'number' && o.maxInputTokens > 0
        && typeof o.maxOutputTokens === 'number' && o.maxOutputTokens > 0)
    : entries
  const byId = new Map<string, WbModel>()
  for (const o of usable) {
    const id = o.id as string
    if (!byId.has(id)) byId.set(id, {
      id,
      name: typeof o.name === 'string' && o.name ? o.name : id,
      credits: typeof o.credits === 'string' ? o.credits : '',
    })
  }
  let cliIds: string[] = []
  if (Array.isArray(rawAgents)) {
    for (const a of rawAgents) {
      const o = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>
      if (o.name === 'cli' && Array.isArray(o.models)) {
        cliIds = o.models.filter((x): x is string => typeof x === 'string')
        break
      }
    }
  }
  const whitelisted = cliIds.map(id => byId.get(id)).filter((m): m is WbModel => !!m)
  return whitelisted.length ? whitelisted : [...byId.values()]
}

/** 池可用模型目录（取第一个可用账号的目录，内存缓存 5 分钟；force 跳过缓存手动拉） */
export async function poolModels(pwd?: string, force = false): Promise<WbModel[]> {
  if (!force && modelCache && Date.now() - modelCache.at < 5 * 60 * 1000) return modelCache.models
  const metas = listPoolMeta()
  const { ready, cooling } = orderPoolCandidates(metas, readPoolState(), Date.now())
  for (const meta of [...ready, ...cooling]) {
    const cred = await poolCredBox(meta.id, pwd).load()
    if (!cred) continue
    // 660：先拉 xdpool 实测的官方目录口径（chatBase /v2/...，payload 带
    // agents cli 白名单），拉不到再回落旧 /console 口径，两边同过滤。
    const attempts: [string, Record<string, string>][] = [
      [`${chatBase(cred)}/v2/enterprises/personal/models`, {
        Authorization: `Bearer ${cred.accessToken}`, accept: 'application/json',
        Origin: billingBase(cred), Referer: `${billingBase(cred)}/`, 'User-Agent': CHAT_UA,
        ...(cred.uid ? { 'X-User-Id': cred.uid } : {}),
        ...(cred.domain ? { 'X-Domain': cred.domain } : {}),
      }],
      [`${billingBase(cred)}/console/enterprises/personal/models`, {
        Authorization: `Bearer ${cred.accessToken}`, accept: 'application/json',
        ...(cred.uid ? { 'X-User-Id': cred.uid } : {}),
        ...(cred.domain ? { 'X-Domain': cred.domain } : {}),
      }],
    ]
    for (const [url, headers] of attempts) {
      try {
        const res = await httpCall('GET', url, headers, undefined, { directFallback: true })
        if (res.status >= 400) continue
        const body = parseJson(res.text)
        const payload = (body?.data && typeof body.data === 'object' ? body.data : body) as
          { models?: unknown; agents?: unknown } | null
        const models = filterWbCatalog(payload?.models, payload?.agents)
        if (models.length) {
          modelCache = { at: Date.now(), models }
          return models
        }
      } catch { /* 换口径/下一个账号试 */ }
    }
  }
  return []
}

// ---------------- 积分余额 / 凭据保活（v0.1.610） ----------------

export interface PoolCreditInfo { meta: PoolAccountMeta; summary?: CreditSummary; error?: string }

/** 逐号积分包真值（get-user-resource，只读不耗积分）；结果缓存进池状态供 expiry 策略与留底积分 */
export async function poolCredits(pwd?: string): Promise<PoolCreditInfo[]> {
  const out: PoolCreditInfo[] = []
  const fmt = (d: Date) => {
    const p2 = (n: number) => n.toString().padStart(2, '0')
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`
  }
  for (const meta of listPoolMeta()) {
    try {
      const cred = await poolCredBox(meta.id, pwd).load()
      if (!cred) { out.push({ meta, error: '凭据解不开' }); continue }
      const now = new Date()
      const res = await httpCall('POST', `${billingBase(cred)}/v2/billing/meter/get-user-resource`, {
        Authorization: `Bearer ${cred.accessToken}`, 'Content-Type': 'application/json', accept: 'application/json',
        ...(cred.uid ? { 'X-User-Id': cred.uid } : {}),
        ...(cred.domain ? { 'X-Domain': cred.domain } : {}),
      }, JSON.stringify({
        PageNumber: 1, PageSize: 100, ProductCode: 'p_tcaca', Status: [0, 3],
        PackageEndTimeRangeBegin: fmt(now),
        PackageEndTimeRangeEnd: fmt(new Date(now.getTime() + 365 * 101 * 86400_000)),
      }), { directFallback: true })  // 720: 积分查询只读开兜底
      if (res.status >= 400) { out.push({ meta, error: `积分查询 HTTP ${res.status}` }); continue }
      const summary = parseCreditPackages(parseJson(res.text))
      // 699：解析出 0 不覆盖已有正余额缓存（字段形态变化时假 0 不冲真余额）
      const cachedRemain = readPoolState()[meta.id]?.creditRemain
      patchPoolState(meta.id, {
        creditRemain: summary.totalRemain === 0 && typeof cachedRemain === 'number' && cachedRemain > 0 ? cachedRemain : summary.totalRemain,
        creditNearestExpiry: summary.nearestExpiry,
        creditCheckedAt: Date.now(),
      })
      out.push({ meta, summary })
    } catch (e) {
      out.push({ meta, error: e instanceof Error ? e.message : '积分查询失败' })
    }
  }
  return out
}

/** 凭据保活错峰续期：每轮最多续 2 个临期号，失败退避记账；返回本轮续期结果 */
export async function runPoolKeepalive(pwd?: string): Promise<{ id: string; ok: boolean }[]> {
  const metas = listPoolMeta()
  const state = readPoolState()
  const infos: { id: string; expiresAt: number; failStreak?: number; lastKeepaliveAt?: number }[] = []
  for (const m of metas) {
    const cred = await poolCredBox(m.id, pwd).load().catch(() => null)
    if (cred) infos.push({ id: m.id, expiresAt: cred.expiresAt, failStreak: state[m.id]?.keepaliveFailStreak, lastKeepaliveAt: state[m.id]?.lastKeepaliveAt })
  }
  const due = planKeepalive(infos, Date.now(), 2)
  const out: { id: string; ok: boolean }[] = []
  for (const id of due) {
    const box = poolCredBox(id, pwd)
    try {
      const cred = await box.load()
      if (!cred?.refreshToken) throw new Error('无 refresh token')
      await box.save(await workbuddyRefresh(cred))
      patchPoolState(id, { keepaliveFailStreak: 0, lastKeepaliveAt: Date.now(), revoked: false })
      out.push({ id, ok: true })
    } catch {
      patchPoolState(id, {
        keepaliveFailStreak: (state[id]?.keepaliveFailStreak ?? 0) + 1,
        lastKeepaliveAt: Date.now(),
      })
      out.push({ id, ok: false })
    }
  }
  return out
}

/** 真流式传输：fetch SSE 增量回调；网络/CORS 失败抛错由调用方回落整段通道 */
async function streamChatFetch(
  url: string, headers: Record<string, string>, body: string,
  onDelta: (d: string) => void,
): Promise<{ status: number; text: string }> {
  const res = await fetch(url, { method: 'POST', headers, body })
  if (!res.body || res.status !== 200) return { status: res.status, text: await res.text() }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let full = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    const lines = buf.split('\n')
    buf = lines.pop() ?? ''
    for (const line of lines) {
      const t = line.trim()
      if (!t.startsWith('data:')) continue
      const payload = t.slice(5).trim()
      if (!payload || payload === '[DONE]') continue
      const chunk = parseJson(payload)
      const choices = chunk?.choices as { delta?: { content?: unknown } }[] | undefined
      const delta = choices?.[0]?.delta?.content
      if (typeof delta === 'string' && delta) { full += delta; onDelta(delta) }
    }
  }
  return { status: 200, text: full }
}

/**
 * 池对话：五分配策略排序 + 失败切换 + 按模型冷却 + 11128 形状分类 +
 * 真流式（onDelta）+ 用量账本。全部失败抛错汇总每号真实原因。
 */
export async function poolChat(
  pwd: string | undefined,
  messages: PoolChatMessage[],
  opts?: { model?: string; onDelta?: (d: string) => void; conversationKey?: string },
): Promise<PoolChatResult> {
  const metas = listPoolMeta()
  if (!metas.length) throw new Error('账号池是空的，先添加 WorkBuddy 账号')
  // 665 默认模型/分配策略每账号一份：显式选的模型优先，其次该账号自己的默认模型，
  // 再其次全局偏好（翻译面板那份），都没有走目录第一个
  let fallbackModel = opts?.model || getPoolModelPref()
  if (!fallbackModel) {
    const models = await poolModels(pwd).catch(() => [])
    fallbackModel = models[0]?.id ?? ''
  }
  if (!fallbackModel) throw new Error('拿不到 WorkBuddy 的模型目录（账号可能未登录或目录接口变更）')
  const strategy = effectivePoolStrategy('workbuddy')
  const { ready, resting } = orderByStrategy(metas, readPoolState(), {
    strategy, strategyFor: id => effectivePoolStrategy('workbuddy', id),
    model: fallbackModel, now: Date.now(),
    stickyId: opts?.conversationKey ? stickyAccountFor(opts.conversationKey) : undefined,
    rrCursor: nextRoundRobinCursor(),
    pinnedId: loadPinnedCurrent('workbuddy'),
  })
  const candidates = [...ready, ...resting.map(r => r.meta)]
  if (!candidates.length) throw new Error('账号池里的账号都被停用了')
  const errors: string[] = []
  let attemptNo = 0
  for (const meta of candidates) {
    attemptNo++
    const model = opts?.model || loadPoolDefaultModel('workbuddy', meta.id) || fallbackModel
    const body = JSON.stringify({ model, messages: sanitizePoolMessages(messages), stream: true })
    const box = poolCredBox(meta.id, pwd)
    let cred = await box.load()
    if (!cred) { errors.push(`${meta.label}：凭据解不开（旧版凭据还没迁移或凭据损坏）`); continue }
    if (cred.refreshToken && cred.expiresAt > 0 && cred.expiresAt - Date.now() < 120_000) {
      try { cred = await workbuddyRefresh(cred); await box.save(cred) } catch { /* 用旧 token 试 */ }
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      let emitted = false
      let res: { status: number; text: string }
      if (opts?.onDelta) {
        try {
          res = await streamChatFetch(`${chatBase(cred)}/v2/chat/completions`, chatHeaders(cred), body,
            d => { emitted = true; opts.onDelta!(d) })
          if (res.status === 200 && res.text.trim()) {
            patchPoolState(meta.id, { lastUsedAt: Date.now(), lastError: undefined, revoked: false })
            if (opts.conversationKey) bindStickyAccount(opts.conversationKey, meta.id)
            recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: meta.label, model, ok: true, attempt: attemptNo, chars: res.text.length })
            return { text: res.text.trim(), accountId: meta.id, accountLabel: meta.label, model }
          }
          if (emitted) throw new Error('流式输出中断（已输出部分内容，未换号重发）')
        } catch (e) {
          if (emitted) throw e
          // fetch 通道不通（CORS/网络）回落整段通道，不把传输问题记到账号头上
          res = await httpCall('POST', `${chatBase(cred)}/v2/chat/completions`, chatHeaders(cred), body)
        }
      } else {
        res = await httpCall('POST', `${chatBase(cred)}/v2/chat/completions`, chatHeaders(cred), body)
      }
      if (res.status === 200) {
        const text = extractCompletionText(res.text)
        if (text.trim()) {
          patchPoolState(meta.id, { lastUsedAt: Date.now(), lastError: undefined, revoked: false })
          if (opts?.conversationKey) bindStickyAccount(opts.conversationKey, meta.id)
          recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: meta.label, model, ok: true, attempt: attemptNo, chars: text.length })
          if (opts?.onDelta) opts.onDelta(text.trim())
          return { text: text.trim(), accountId: meta.id, accountLabel: meta.label, model }
        }
        errors.push(`${meta.label}：接口返回空内容`)
        patchPoolState(meta.id, { lastError: '接口返回空内容' })
        recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: meta.label, model, ok: false, attempt: attemptNo, chars: 0, errorKind: 'empty' })
        break
      }
      const kind = classifyPoolError(res.status, res.text)
      const brief = res.text.slice(0, 120).replace(/\s+/g, ' ')
      recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: meta.label, model, ok: false, attempt: attemptNo, chars: 0, errorKind: kind })
      if (kind === 'shape') {
        // 请求形状被拒：换号同形状必再拒，不冷却账号，直接报形状问题
        throw new Error(`请求被 WorkBuddy 网关按形状拒绝（11128，非账号问题）：${brief}`)
      }
      if (kind === 'auth' && attempt === 0 && cred.refreshToken) {
        try {
          cred = await workbuddyRefresh(cred)
          await box.save(cred)
          continue
        } catch { /* 刷新失败，走下面的失败记录 */ }
      }
      const st = readPoolState()[meta.id] ?? {}
      if (kind === 'rate') {
        const until = parseRateLimitReset(res.text) ?? Date.now() + 10 * 60 * 1000
        patchPoolState(meta.id, {
          modelCooldowns: { ...(st.modelCooldowns ?? {}), [model]: until },
          lastError: `限流（该模型冷却至 ${new Date(until).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}）`,
        })
      } else if (kind === 'quota') {
        patchPoolState(meta.id, {
          modelCooldowns: { ...(st.modelCooldowns ?? {}), [model]: Date.now() + 30 * 60 * 1000 },
          creditRemain: 0, lastError: '积分不足',
        })
      } else if (kind === 'revoked' || kind === 'auth') {
        patchPoolState(meta.id, { revoked: true, lastError: '登录疑似被撤销，请重新授权该账号' })
      } else patchPoolState(meta.id, { lastError: `HTTP ${res.status} ${brief}` })
      errors.push(`${meta.label}：HTTP ${res.status} ${brief}`)
      break
    }
  }
  const restingNote = resting.length && !ready.length
    ? `（全部账号处于冷却/保留/撤销状态：${resting.map(r => `${r.meta.label} ${r.reason}`).join('；')}）` : ''
  throw new Error(`账号池全部账号调用失败——${errors.join('；')}${restingNote}`)
}

// ---------------- 池与签到的联动 ----------------

export interface PoolAccountStatus { meta: PoolAccountMeta; status?: CheckinStatus; error?: string }

export async function poolAccountStatuses(pwd?: string): Promise<PoolAccountStatus[]> {
  const out: PoolAccountStatus[] = []
  // 695：签到状态接口不带余额，卡片恒「余额未查询」。逐账号余额走
  // get-user-resource 积分包真值（poolCredits）合并进 status.balance；
  // 查询失败回落上次缓存 creditRemain 并在 message 明示，不造假。
  const credits = await poolCredits(pwd).catch(() => [] as PoolCreditInfo[])
  const creditById = new Map(credits.map(c => [c.meta.id, c]))
  const state = readPoolState()
  for (const meta of listPoolMeta()) {
    try {
      const status = await getWorkbuddyStatus(poolCredBox(meta.id, pwd))
      const ci = creditById.get(meta.id)
      if (ci?.summary) status.balance = ci.summary.totalRemain
      else if (typeof state[meta.id]?.creditRemain === 'number') {
        status.balance = state[meta.id].creditRemain
        status.message = `${status.message}（余额为上次查询缓存${ci?.error ? `，本次查询失败：${ci.error}` : ''}）`
      } else if (ci?.error) {
        status.message = `${status.message}（余额查询失败：${ci.error}）`
      }
      out.push({ meta, status })
    } catch (e) {
      out.push({ meta, error: e instanceof Error ? e.message : '查询失败' })
    }
  }
  return out
}

export async function poolClaimOne(pwd: string | undefined, id: string): Promise<{ message: string; points: number }> {
  return claimWorkbuddy(poolCredBox(id, pwd))
}
