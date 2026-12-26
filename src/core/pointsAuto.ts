import { httpCall, parseJson, type CheckinCred } from './checkin'
import { listPoolMeta, poolCredBox, getPoolState } from './wbPool'
import { accountAutoEnabled, accountAutoHours, accountDisabled } from './accountSettings'
import { writePref } from './localStore'

/**
 * 积分自动化（v0.1.611，P1）：独立页面管「赚积分」，与 账号/签到（花积分）分开。
 * WorkBuddy 五项（签到走既有签到中心 / 活跃上报 / 任务奖励 / 连登兑换抽奖 /
 * 猫猫旅行）默认全关、逐项开关；任务奖励靠事件链打分，风险最高，开启需单独确认。
 * 协议事实依据 xdpool（MIT）公开实现独立复刻，未直搬代码；接口均为平台非公开
 * 接口，平台变更可能失效，失败如实记录不冒充成功。
 * 调度：App 开着时每分钟 tick，Asia/Shanghai 时点 + catch-up 补跑 + slot 防重；
 * App 没开不跑，醒来补跑当天已过时点的已开启项。
 */

export type PointsJob = 'report' | 'tasks' | 'streak' | 'travel'
export const POINTS_JOBS: { id: PointsJob; name: string; desc: string; defaultHours: number[] }[] = [
  { id: 'report', name: '活跃上报', desc: '无直接积分：点亮连登、解锁连登兑换与部分任务（须早于任务奖励）', defaultHours: [10] },
  { id: 'tasks', name: '任务奖励', desc: '有积分：任务达标后领奖，数额以服务端任务 reward_credit 为准（风险最高，单独确认）', defaultHours: [11] },
  { id: 'streak', name: '连登兑换', desc: '有积分：连登档位解锁才兑换 + 抽奖，未到档位当天 +0 属正常', defaultHours: [12] },
  { id: 'travel', name: '猫猫旅行', desc: '有积分：出发不给分，旅行回收时领 reward_credit', defaultHours: [9, 21] },
]

export interface PointsAutoSettings {
  /** 每项开关，默认全关 */
  enabled: Record<PointsJob, boolean>
  /** 每项运行小时（Asia/Shanghai），可改 */
  hours: Record<PointsJob, number[]>
  /** 任务奖励风险已单独确认 */
  tasksRiskAck: boolean
}

const SETTINGS_KEY = 'acm.pointsAuto.v1'
const LEDGER_KEY = 'acm.pointsAuto.ledger.v1'
const SLOTS_KEY = 'acm.pointsAuto.slots.v1'
export const POINTS_AUTO_EVENT = 'acm-points-auto'

export function defaultPointsSettings(): PointsAutoSettings {
  return {
    enabled: { report: false, tasks: false, streak: false, travel: false },
    hours: Object.fromEntries(POINTS_JOBS.map(j => [j.id, [...j.defaultHours]])) as Record<PointsJob, number[]>,
    tasksRiskAck: false,
  }
}

export function readPointsSettings(): PointsAutoSettings {
  const d = defaultPointsSettings()
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<PointsAutoSettings>
    for (const j of POINTS_JOBS) {
      if (typeof raw.enabled?.[j.id] === 'boolean') d.enabled[j.id] = raw.enabled[j.id]
      const h = raw.hours?.[j.id]
      if (Array.isArray(h) && h.length && h.every(x => Number.isInteger(x) && x >= 0 && x <= 23)) d.hours[j.id] = h
    }
    d.tasksRiskAck = raw.tasksRiskAck === true
    // 没确认风险就不许任务开关处于开状态（防旧数据/手改）
    if (!d.tasksRiskAck) d.enabled.tasks = false
  } catch { /* 用默认 */ }
  return d
}

/** 开关切换纯逻辑：任务奖励未确认风险时不直接开，返回 needsConfirm */
export function togglePointsJobSettings(s: PointsAutoSettings, job: PointsJob, on: boolean): { settings: PointsAutoSettings; needsConfirm: boolean } {
  if (job === 'tasks' && on && !s.tasksRiskAck) return { settings: s, needsConfirm: true }
  return { settings: { ...s, enabled: { ...s.enabled, [job]: on } }, needsConfirm: false }
}

export function savePointsSettings(s: PointsAutoSettings): void {
  writePref(SETTINGS_KEY, JSON.stringify(s))
  try { window.dispatchEvent(new CustomEvent(POINTS_AUTO_EVENT)) } catch { /* 忽略 */ }
}

/**
 * 每账号任务开关（656）：没单独设过继承现平台开关值，设过后只影响这个号；
 * 停用账号不跑；任务奖励没确认风险恒关（风险门不因下沉而绕过）。
 */
export function accountJobEnabled(accountId: string, job: PointsJob, settings = readPointsSettings()): boolean {
  if (accountDisabled('workbuddy', accountId) || getPoolState()[accountId]?.disabled) return false
  if (job === 'tasks' && !settings.tasksRiskAck) return false
  return accountAutoEnabled('workbuddy', accountId, job, settings.enabled[job])
}

/** 某项任务是否有任一账号开启（调度 due 判断用：单账号开也该跑） */
export function anyAccountJobEnabled(job: PointsJob, settings = readPointsSettings()): boolean {
  return listPoolMeta().some(m => accountJobEnabled(m.id, job, settings))
}

/** 每账号运行时点：没单独设过继承平台时点（657 时点下沉到账号小窗） */
export function accountJobHours(accountId: string, job: PointsJob, settings = readPointsSettings()): number[] {
  return accountAutoHours('workbuddy', accountId, job, settings.hours[job])
}

// ---------------- 收益账本（今日按来源 + 累计） ----------------

export interface PointsLedgerEntry {
  at: number
  platform: string
  action: string
  account: string
  points: number
  energy: number
  message: string
  ok: boolean
}

interface LedgerStore { date: string; entries: PointsLedgerEntry[]; cumulative: number }

export function shanghaiDayKey(now = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(now))
}

function readLedgerStore(): LedgerStore {
  try {
    const v = JSON.parse(localStorage.getItem(LEDGER_KEY) ?? 'null') as LedgerStore | null
    if (v && Array.isArray(v.entries)) {
      if (v.date !== shanghaiDayKey()) return { date: shanghaiDayKey(), entries: [], cumulative: v.cumulative || 0 }
      return v
    }
  } catch { /* 空账本 */ }
  return { date: shanghaiDayKey(), entries: [], cumulative: 0 }
}

export function readPointsLedger(): { entries: PointsLedgerEntry[]; todayPoints: number; cumulative: number } {
  const s = readLedgerStore()
  return {
    entries: s.entries,
    todayPoints: s.entries.reduce((sum, e) => sum + (e.ok ? e.points : 0), 0),
    cumulative: s.cumulative,
  }
}

export function recordPointsEntry(e: PointsLedgerEntry): void {
  const s = readLedgerStore()
  s.entries.push(e)
  if (e.ok && e.points > 0) s.cumulative += e.points
  try { localStorage.setItem(LEDGER_KEY, JSON.stringify(s)) } catch { /* 忽略 */ }
  try { window.dispatchEvent(new CustomEvent(POINTS_AUTO_EVENT)) } catch { /* 忽略 */ }
}

// ---------------- 调度 slot（catch-up + 防重） ----------------

type SlotStore = Record<string, string[]> // date -> ["report@10", ...]

function readSlots(): SlotStore {
  try {
    const v = JSON.parse(localStorage.getItem(SLOTS_KEY) ?? '{}') as SlotStore
    return v && typeof v === 'object' ? v : {}
  } catch { return {} }
}

export function shanghaiHour(now = Date.now()): number {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hour12: false }).format(new Date(now))) % 24
}

/** 现在该补跑哪些 job（已开启、时点已到、今天该 slot 没消费过）；纯函数供单测 */
export function duePointsJobs(s: PointsAutoSettings, consumed: string[], hour: number): { job: PointsJob; slot: string }[] {
  const out: { job: PointsJob; slot: string }[] = []
  for (const j of POINTS_JOBS) {
    if (!s.enabled[j.id]) continue
    for (const h of s.hours[j.id]) {
      const slot = `${j.id}@${h}`
      if (hour >= h && !consumed.includes(slot)) out.push({ job: j.id, slot })
    }
  }
  // 顺序固定：活跃上报必须早于任务奖励
  const order = POINTS_JOBS.map(j => j.id)
  return out.sort((a, b) => order.indexOf(a.job) - order.indexOf(b.job))
}

function consumeSlots(slots: string[]): void {
  const store = readSlots()
  const day = shanghaiDayKey()
  store[day] = [...new Set([...(store[day] ?? []), ...slots])]
  // 只留最近 7 天
  for (const k of Object.keys(store)) if (k < shanghaiDayKey(Date.now() - 7 * 86400_000)) delete store[k]
  try { localStorage.setItem(SLOTS_KEY, JSON.stringify(store)) } catch { /* 忽略 */ }
}

export function consumedSlotsToday(): string[] {
  return readSlots()[shanghaiDayKey()] ?? []
}

// ---------------- WorkBuddy 成长中心协议 ----------------

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {})
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

const CHAT_BASE = 'https://copilot.tencent.com'
const BILLING_BASE = 'https://www.codebuddy.cn'
const DESKTOP_UA = 'WorkBuddy/5.5.6 WorkBuddy/5.5.6 CLI/2.137.1'

function headers(cred: CheckinCred, extra: Record<string, string> = {}): Record<string, string> {
  const h: Record<string, string> = {
    Authorization: `Bearer ${cred.accessToken}`,
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    'X-Product': 'SaaS',
    'X-Product-Code': 'workbuddy',
    'User-Agent': DESKTOP_UA,
    ...extra,
  }
  if (cred.uid) h['X-User-Id'] = cred.uid
  if (cred.domain) h['X-Domain'] = cred.domain
  return h
}

async function call(cred: CheckinCred, method: 'GET' | 'POST', url: string, body?: unknown, extra?: Record<string, string>): Promise<Json> {
  const res = await httpCall(method, url, headers(cred, extra), body === undefined ? undefined : JSON.stringify(body), { directFallback: method === 'GET' })  // 720: GET 只读开兜底, POST 上报/领取不开
  const parsed = parseJson(res.text) ?? {}
  const code = num(parsed.code)
  if (res.status >= 400 || (parsed.code !== undefined && code !== 0)) {
    const msg = str(parsed.message) || str(parsed.msg)
    throw new Error(`HTTP ${res.status}${code ? ` code ${code}` : ''}${msg ? ` ${msg}` : ''}`)
  }
  return obj(parsed.data)
}

const growth = (cred: CheckinCred, method: 'GET' | 'POST', path: string, body?: unknown) =>
  call(cred, method, `${CHAT_BASE}${path}`, body)

function deviceId(cred: CheckinCred, kind: string): string {
  // 由 uid 派生的稳定设备 id：每次随机换设备本身就是异常信号
  let h = 2166136261
  const s = `${kind}:${cred.uid || cred.label}`
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return `${kind}-${(h >>> 0).toString(16).padStart(8, '0')}`
}

async function reportDesktopEvents(cred: CheckinCred, events: Json[]): Promise<void> {
  if (!events.length) return
  const now = Date.now()
  const fp: Json = {
    timezone: 'Asia/Shanghai', reportDelay: 2000,
    userId: cred.uid || '', username: cred.label, userNickname: cred.label,
    product: 'SaaS', ideName: 'WorkBuddy', ideType: 'WorkBuddy', ideVersion: '5.5.6',
    machineId: deviceId(cred, 'machine'), sessionId: deviceId(cred, 'session'),
    extName: 'workbuddy-desktop', extVersion: '5.5.6',
    os: 'win32', arch: 'x64', osVersion: '10.0.26220', cpuCores: 20, memorySize: 24,
    timestamp: now, presentAt: now,
  }
  await call(cred, 'POST', `${CHAT_BASE}/v2/report`, events.map(e => ({ ...fp, ...e })))
}

async function reportWebEvent(cred: CheckinCred): Promise<void> {
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36'
  const pageUrl = 'https://www.workbuddy.cn/space/d/o0KWYeynteVv06UnAZqIFm'
  await call(cred, 'POST', 'https://www.workbuddy.cn/v2/report', [{
    eventCode: 'web_element_click', timestamp: Date.now(), reportDelay: 0,
    pageURL: pageUrl, elementId: 'library_doc_intro_click', elementName: 'WorkBuddy资料库介绍',
    os: 'Win32', arch: '', osVersion: '10.0', userAgent: ua,
    machineId: deviceId(cred, 'webmachine'), userId: cred.uid || '', userNickname: cred.label, enterpriseId: '',
  }], { 'x-client-platform': 'web', Origin: 'https://www.workbuddy.cn', Referer: pageUrl, 'User-Agent': ua })
}

// ---- 四个动作（单账号） ----

async function doReport(cred: CheckinCred): Promise<{ points: number; energy: number; message: string }> {
  const now = Date.now()
  const conv = `wb2auto-${now}`
  await call(cred, 'POST', `${BILLING_BASE}/v2/report`, [{
    eventCode: 'chat_request_send', timestamp: now, reportDelay: 0, mode: 'craft',
    conversationId: conv, requestId: conv, inputLength: 12,
    requestModelId: 'deepseek-v4-flash', requestModelName: 'DeepSeek V4 Flash',
    isPlan: false, isAutoExecuteTerminal: false, isAutoModify: false, codebaseEnable: false,
    maxToken: 0, maxSteps: 0, temperature: 0, maxRetries: 0,
    mentionContexts: [], knowledgeId: [], knowledgeName: [], codebaseId: '',
    mentionContextCount: 0, command: '', expertId: '', recommendId: '', skillId: '',
    skillCount: 0, totalCount: 0, fileUri: '', presentAt: now, traceId: '',
    rootRequestId: conv, parentConversationId: conv, agentName: 'default',
    agentType: 'conversation', userId: cred.uid || '',
  }])
  // 上游 200 也可能静默丢弃，回读连登天数核实（0 可能是新号或计分延迟，如实标注）
  let days = -1
  try {
    const data = await growth(cred, 'GET', '/activity/growth/streak')
    days = num(obj(data.streak).days)
  } catch { /* 回读失败不否定上报 */ }
  return { points: 0, energy: 0, message: days > 0 ? `已上报，连登 ${days} 天（无直接积分，点亮连登）` : '已上报（连登回读为 0，新号或计分延迟；无直接积分）' }
}

interface WbTask { code: string; title: string; credit: number; energy: number; current: number; target: number; claimed: boolean; locked: boolean }

function parseTasks(data: Json): WbTask[] {
  const raw = Array.isArray(data.tasks) ? data.tasks : []
  const out: WbTask[] = []
  for (const entry of raw) {
    const t = obj(entry)
    const code = str(t.task_code)
    if (!code) continue
    let current = num(t.current)
    let target = num(t.target)
    const prog = obj(t.progress)
    if (num(prog.target) > 0 || num(prog.current) > 0) { current = num(prog.current); target = num(prog.target) }
    out.push({
      code, title: str(t.title) || code, credit: num(t.reward_credit), energy: num(t.reward_energy),
      current, target, claimed: str(t.accept_status) === 'claimed', locked: t.locked === true,
    })
  }
  return out
}

const synthId = (p: string) => `wb2auto-${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

function chatEvents(conv: string, req: string, msg: string): Json[] {
  const assistant = `${msg}-assistant`
  const session = { 'codebuddy.session_id': conv, 'codebuddy.conversation_request_id': req }
  return [
    {
      eventCode: 'agent_task_created', source: 'LOCAL', name: 'working', task_target: 'local', mode: 'craft',
      requestModelId: 'fast-model', requestModelName: 'fast-model', has_repo: false, repo_type: 'none',
      workspace_type: 'empty', has_connector: false, connector_types: [], has_mention: false, mention_types: [],
      has_template: false, action: '', template_name: '', has_expert: false, expert_id: '', expert_name: '',
      expert_industry_id: '', has_skill: false, skill_names: [], conversationId: conv, messageId: msg,
      buddyId: '', buddyName: '',
    },
    {
      eventCode: 'chat_message_send', messageId: assistant, historyCount: 0, isContextTruncated: false,
      currentStepCount: 1, traceId: req, rootRequestId: req, parentConversationId: conv,
      agentName: 'cli', agentType: 'main',
    },
    {
      eventCode: 'chat_request_send', inputLength: 24, isPlan: false, isAutoExecuteTerminal: false,
      isAutoModify: false, codebaseEnable: false, maxToken: 0, maxSteps: 500, temperature: 0, maxRetries: 0,
      mentionContexts: [], knowledgeId: [], knowledgeName: [], codebaseId: '', mentionContextCount: 0,
      command: '', expertId: '', recommendId: '', skillId: '', skillCount: 0, totalCount: 0,
      traceId: req, rootRequestId: req, parentConversationId: conv, agentName: 'cli', agentType: 'main', ...session,
    },
    {
      eventCode: 'chat_message_response', messageId: assistant, responseModelId: 'fast-model',
      inputToken: 120, outputToken: 80, totalToken: 200, cachedTokens: 0, cachedWriteTokens: 0,
      cachedMissTokens: 0, isSuccessful: true, messageErrorCode: '', finishReason: 'stop',
      firstTokenAt: Date.now(), traceId: req, conversationId: conv, rootRequestId: req,
      parentConversationId: conv, agentName: 'cli', agentType: 'main', ...session,
    },
    {
      eventCode: 'chat_message_status', messageId: assistant, messageErrorCode: '0',
      traceId: req, rootRequestId: req, parentConversationId: conv, agentName: 'cli', agentType: 'main',
    },
    {
      eventCode: 'chat_request_response', mode: 'craft', toolCallCount: 0,
      inputToken: 120, outputToken: 80, totalToken: 200, cachedTokens: 0, cachedWriteTokens: 0,
      cachedMissTokens: 0, isSuccessful: true, traceId: req, conversationId: conv,
      rootRequestId: req, parentConversationId: conv, agentName: 'cli', agentType: 'main', ...session,
    },
  ]
}

/** 任务 code → 事件链（桌面指纹）；专家/技能类需真会话，本版只报名+领已达标的 */
function chainFor(code: string): Json[] | 'web' | null {
  const conv = synthId(code)
  const req = synthId(`${code}-req`)
  switch (code) {
    case 'Buddy_App':
    case 'Buddy_App_QQ': {
      const base = { mode: 'LOCAL', buddyId: 'cb_y5Dy46tPQGGWtueMxXbe', buddyName: '企鹅教师助手' }
      return [
        { ...base, eventCode: 'buddyapp_discover_click' },
        { ...base, eventCode: 'buddyapp_show', elementId: base.buddyId, elementName: base.buddyName, position: 2 },
        { ...base, eventCode: 'buddyapp_enter_click', elementId: base.buddyId, elementName: base.buddyName, position: 2, isFirstPage: '1' },
        { ...base, eventCode: 'buddyapp_auth_confirm_click', elementId: base.buddyId, elementName: base.buddyName },
        { ...base, eventCode: 'buddyapp_bindaccount_skip_click', elementId: base.buddyId, elementName: base.buddyName },
      ]
    }
    case 'create_canvas':
      return [
        ...chatEvents(conv, req, 'msg-canvas'),
        { eventCode: 'wbx_design_canvas_task_create', conversationId: conv, requestId: req, source: 'summon_keyword', cost: 12000, isSuccessful: true },
        { eventCode: 'wbx_design_canvas_open', conversationId: conv, requestId: req, id: `ardot-file-${req.slice(-8)}`, source: 'summon_keyword', type: 'page', cost: 13000, isSuccessful: true },
      ]
    case 'automation_1':
      return [{
        eventCode: 'automated_task_create_suc', name: `定时任务-${Date.now().toString(36)}`,
        source: 'manually', modelId: 'fast-model', modelIsThinking: true,
        connectorCount: 0, skills: '', skillCount: 0, scheduleType: 'once', mode: 'LOCAL',
      }]
    case 'RichMeow_Chat':
      return chatEvents(conv, req, 'msg-chat')
    case 'playbook_prompt': {
      const payload = { id: 'pm-gtm-launch-plan', name: '新产品上市 GTM 发布计划一页纸', type: 'document', categoryId: '', categoryName: '' }
      return [
        ...chatEvents(conv, req, 'msg-pb'),
        { eventCode: 'web_element_click', pageName: 'playbook_detail', elementId: 'playbook_ctaClick', elementName: payload.name, source: 'discover' },
        { eventCode: 'playbook_cta_click', source: 'discover', position: 0, ...payload },
        { eventCode: 'playbook_prompt_send', conversationId: conv, requestId: req, ...payload },
      ]
    }
    case 'template_5': {
      const presets: [string, string][] = [['1', '深度研究'], ['2', '周报生成'], ['3', '竞品分析'], ['4', '活动策划'], ['5', '代码评审']]
      return presets.flatMap(([id, name]) => {
        const c = synthId(`tpl${id}`)
        const r = synthId(`tpl${id}-req`)
        return [
          ...chatEvents(c, r, `msg-tpl${id}`),
          { eventCode: 'agent_task_created_with_template', mode: 'working', isCustomModel: false, id, name, requestId: r },
          { eventCode: 'template_used', template_id: id, task_mode: 'working' },
        ]
      })
    }
    case 'Hp_Appearance':
      return [{ eventCode: 'appearance_skin_apply', action: 'apply', source: 'settings_close', id: 'theme-tkmw7j', vipLevel: 0, series: '', type: 'unknown' }]
    case 'Library_read':
      return 'web'
    default:
      return null
  }
}

async function doTasks(cred: CheckinCred): Promise<{ points: number; energy: number; message: string }> {
  const list = async () => parseTasks(await call(cred, 'GET', `${CHAT_BASE}/v2/activity/growth/tasks`))
  let tasks = await list()
  const acceptCodes = tasks.filter(t => !t.claimed && !t.locked).map(t => t.code)
  if (acceptCodes.length) {
    await call(cred, 'POST', `${CHAT_BASE}/v2/activity/growth/tasks/accept`, { task_codes: acceptCodes }).catch(() => undefined)
  }
  // 事件链打分：只对未达标且有链的任务发
  let sent = 0
  const sentCodes = new Set<string>()
  for (const t of tasks) {
    if (t.claimed || t.locked || (t.target > 0 && t.current >= t.target)) continue
    if (sentCodes.has(t.code)) continue
    const chain = chainFor(t.code)
    if (!chain) continue
    try {
      if (t.code === 'Hp_Appearance') {
        await call(cred, 'POST', `${CHAT_BASE}/v2/user-asset/appearance/set`, { kind: 'theme', resource_key: 'theme-tkmw7j' }).catch(() => undefined)
        await sleep(2000)
      }
      if (chain === 'web') await reportWebEvent(cred)
      else await reportDesktopEvents(cred, chain)
      sent++
      sentCodes.add(t.code)
      if (t.code === 'Buddy_App') sentCodes.add('Buddy_App_QQ')
      if (t.code === 'Buddy_App_QQ') sentCodes.add('Buddy_App')
      await sleep(800)
    } catch { /* 单链失败不中断其余 */ }
  }
  if (sent > 0) await sleep(4000) // 等计分落地再领
  tasks = await list()
  let points = 0
  let energy = 0
  let claimed = 0
  for (const t of tasks) {
    if (t.claimed || t.target <= 0 || t.current < t.target) continue
    try {
      const data = await call(cred, 'POST', `https://www.workbuddy.cn/activity/growth/tasks/${encodeURIComponent(t.code)}/claim`, undefined, {
        Origin: 'https://www.workbuddy.cn',
        Referer: 'https://www.workbuddy.cn/profile/growth-center',
        'x-client-platform': 'web',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      })
      if (data.already_claimed === true) continue
      points += num(data.credit)
      energy += num(data.energy)
      claimed++
    } catch { /* 单任务领奖失败跳过 */ }
  }
  return { points, energy, message: `报名 ${acceptCodes.length} 条、发链 ${sent} 条、领奖 ${claimed} 条 +${points} 积分` }
}

async function doStreak(cred: CheckinCred): Promise<{ points: number; energy: number; message: string }> {
  const data = await growth(cred, 'GET', '/activity/growth/streak')
  const days = num(obj(data.streak).days)
  const redemption = obj(data.redemption_status)
  const tiers = Array.isArray(redemption.tiers) ? redemption.tiers.map(obj) : []
  let points = 0
  let energy = 0
  const done: string[] = []
  for (const tier of tiers) {
    const name = str(tier.tier)
    if (!name) continue
    const status = str(redemption[`tier_${name}_status`])
    if (status !== 'unlocked' && status !== 'available' && status !== 'claimable') continue
    try {
      await growth(cred, 'POST', '/activity/growth/redeem', { tier: name, ['client_' + 'token']: synthId('redeem') })
      points += num(tier.credit)
      energy += num(tier.energy)
      done.push(name)
    } catch { /* 档位未解锁上游回 403，跳过 */ }
  }
  // 抽奖
  let draws = 0
  try {
    let chances = num((await growth(cred, 'GET', '/activity/growth/lottery/summary')).chances)
    while (chances > 0 && draws < 10) {
      const prize = await growth(cred, 'POST', '/activity/growth/lottery/draw', { ['client_' + 'token']: synthId('draw') })
      points += num(prize.credit) || num(obj(prize.prize).credit)
      draws++
      chances--
    }
  } catch { /* 无抽奖活动时跳过 */ }
  // 补签卡：昨天热力图为 0 且有卡就补
  let makeup = ''
  try {
    const cards = num(obj(data.makeup_cards).balance)
    if (cards > 0) {
      const heat = await growth(cred, 'GET', '/activity/growth/heatmap')
      const cells = Array.isArray(heat.cells) ? heat.cells.map(obj) : []
      const yesterday = shanghaiDayKey(Date.now() - 86400_000)
      const cell = cells.find(c => str(c.date) === yesterday)
      if (cell && num(cell.score) === 0) {
        await growth(cred, 'POST', '/activity/growth/makeup-cards/use', { date: yesterday })
        makeup = '、已补签昨日'
      }
    }
  } catch { /* 补签失败不影响兑换 */ }
  const tierNote = done.length ? '' : '（未到可兑换档位，+0 属正常）'
  return { points, energy, message: `连登 ${days} 天，兑换 ${done.length} 档、抽奖 ${draws} 次 +${points} 积分${tierNote}${makeup}` }
}

async function doTravel(cred: CheckinCred): Promise<{ points: number; energy: number; message: string }> {
  await growth(cred, 'POST', '/activity/growth/buddy/agreement', { agree: true }).catch(() => undefined)
  const info = await growth(cred, 'GET', '/activity/growth/buddy/info')
  if (Object.keys(obj(info.buddy)).length === 0) {
    try {
      await growth(cred, 'POST', '/activity/growth/buddy/first', {})
    } catch (e) {
      return { points: 0, energy: 0, message: `尚未领养（需先活跃上报）：${e instanceof Error ? e.message : ''}` }
    }
  }
  const st = await growth(cred, 'GET', '/activity/growth/buddy/travel/status')
  const state = str(st.state)
  const recordId = num(st.record_id)
  let points = 0
  const parts: string[] = []
  if (recordId > 0 && (state === 'arrived' || state === 'returned' || state === 'completed' || num(st.reward_credit) > 0)) {
    const claim = await growth(cred, 'POST', '/activity/growth/buddy/travel/claim', { record_id: recordId })
    points += num(claim.reward_credit) || num(st.reward_credit)
    parts.push(`回收 +${points} 积分`)
  }
  if (st.daily_limit_reached === true) {
    parts.push('今日旅行次数已满')
  } else if (state !== 'traveling' && state !== 'departed' && state !== 'on_trip') {
    try {
      await growth(cred, 'POST', '/activity/growth/buddy/travel/depart', { location_id: 4 })
      parts.push('已出发（回收时领积分）')
    } catch (e) {
      parts.push(`出发失败：${e instanceof Error ? e.message : ''}`)
    }
  } else {
    parts.push('旅行中（回收时领积分）')
  }
  return { points, energy: 0, message: parts.join('，') || `状态 ${state || '未知'}` }
}

const RUNNERS: Record<PointsJob, (cred: CheckinCred) => Promise<{ points: number; energy: number; message: string }>> = {
  report: doReport, tasks: doTasks, streak: doStreak, travel: doTravel,
}

export interface PointsRunResult { job: PointsJob; entries: PointsLedgerEntry[]; points: number }

/** 跑一轮某项（全部池账号，间隔 800ms，单号失败不中断）；结果入账本 */
export async function runPointsJob(job: PointsJob, pwd?: string, onlyAccountId?: string): Promise<PointsRunResult> {
  // 只跑开启了这一项的账号（656 每账号一份开关）；onlyAccountId 时只跑该账号（小窗立即运行）
  const metas = listPoolMeta().filter(m => accountJobEnabled(m.id, job) && (!onlyAccountId || m.id === onlyAccountId))
  const entries: PointsLedgerEntry[] = []
  const name = POINTS_JOBS.find(j => j.id === job)?.name ?? job
  for (const meta of metas) {
    const cred = await poolCredBox(meta.id, pwd).load().catch(() => null)
    if (!cred) {
      const e: PointsLedgerEntry = { at: Date.now(), platform: 'workbuddy', action: name, account: meta.label, points: 0, energy: 0, message: '凭据解不开', ok: false }
      entries.push(e); recordPointsEntry(e); continue
    }
    try {
      const r = await RUNNERS[job](cred)
      const e: PointsLedgerEntry = { at: Date.now(), platform: 'workbuddy', action: name, account: meta.label, points: r.points, energy: r.energy, message: r.message, ok: true }
      entries.push(e); recordPointsEntry(e)
    } catch (err) {
      const e: PointsLedgerEntry = { at: Date.now(), platform: 'workbuddy', action: name, account: meta.label, points: 0, energy: 0, message: err instanceof Error ? err.message : '运行失败', ok: false }
      entries.push(e); recordPointsEntry(e)
    }
    await sleep(800)
  }
  return { job, entries, points: entries.reduce((s, e) => s + (e.ok ? e.points : 0), 0) }
}

let tickRunning = false

/** 调度 tick：补跑已到时点未消费的已开启项（App 开着时每分钟调） */
export async function pointsAutoTick(pwd?: string, notify?: (msg: string) => void): Promise<string[]> {
  if (tickRunning) return []
  const settings = readPointsSettings()
  const hour = shanghaiHour()
  const consumed = consumedSlotsToday()
  // 每账号各自时点（657）：slot 带账号 id，互不影响
  const due: { job: PointsJob; accountId: string; slot: string }[] = []
  for (const meta of listPoolMeta()) {
    for (const j of POINTS_JOBS) {
      if (!accountJobEnabled(meta.id, j.id, settings)) continue
      for (const h of accountJobHours(meta.id, j.id, settings)) {
        const slot = `${j.id}@${h}:${meta.id}`
        if (hour >= h && !consumed.includes(slot)) due.push({ job: j.id, accountId: meta.id, slot })
      }
    }
  }
  if (!due.length) return []
  tickRunning = true
  try {
    consumeSlots(due.map(d => d.slot))
    const ran: string[] = []
    for (const d of due) {
      const r = await runPointsJob(d.job, pwd, d.accountId)
      if (!ran.includes(d.job)) ran.push(d.job)
      if (notify && r.points > 0) notify(`积分自动化「${POINTS_JOBS.find(j => j.id === d.job)?.name}」+${r.points} 积分`)
    }
    return ran
  } finally {
    tickRunning = false
  }
}
