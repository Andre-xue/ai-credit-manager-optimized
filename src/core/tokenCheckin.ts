import { httpCall, parseJson, type CheckinStatus } from './checkin'
import { doubaoABogus } from './doubaoSign'
import {
  parseQoderDeviceCred, qoderClientId, refreshQoderDeviceCred,
  serializeQoderDeviceCred, type QoderDeviceCred, type QoderPlatformId,
} from './qoderLogin'

/** 凭据轮换回写（Qoder 设备登录 refresh 单次使用，续期后必须存新包） */
export interface TokenSecretOpts { onSecretRotated?: (secret: string) => Promise<void> | void }

/**
 * 令牌类平台的签到适配（v0.1.367）：豆包 / WPS 灵犀 / 百度 DuMate / 商汤小浣熊 /
 * 天翼 AI / Qoder（国内+国际）。凭据都是用户粘贴的 Cookie / Token / PAT 字符串。
 * 协议行为研读自公开项目 dsh-checkin-all（MIT）的各 provider 实现，独立实现。
 * 这些平台一律按北京时间算「今天」。
 */

export interface ClaimResult { message: string; points: number }

type Json = Record<string, unknown>

function beijingDayKey(d = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
}

function hashStr(s: string): number {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return Math.abs(h)
}

function num(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v)
}

async function callJson(method: string, url: string, headers: Record<string, string>, body?: string, readOnly = false): Promise<{ status: number; json: Json | null }> {
  const r = await httpCall(method, url, headers, body, { directFallback: readOnly })  // 720: 只读开兜底, 领取/换token不开; 天翼领取是GET故显式传参
  return { status: r.status, json: parseJson(r.text) }
}

function cookieValue(cookie: string, name: string): string {
  for (const part of cookie.split(/;\s*/)) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
  return ''
}

function normalizeCookie(raw: string): string {
  return raw.replace(/^\s*cookie\s*:\s*/i, '').replace(/[\r\n]+/g, ' ').replace(/\s*;\s*/g, '; ').replace(/;\s*$/, '').trim()
}

// ---------------- 豆包 ----------------

const DOUBAO_PARAMS: Record<string, string> = {
  version_code: '20800', language: 'zh', device_platform: 'web', doubao_device_platform: 'web',
  aid: '497858', real_aid: '497858', pkg_type: 'release_version', pc_version: '2.32.6',
  doubao_pc_version: '5.72.66', samantha_web: '1', web_platform: 'desktop', 'use-olympus-account': '1', web_tab_id: '0',
}
const DOUBAO_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36 SamanthaDoubao/2.32.6'
const DOUBAO_GROUP = 'pc_incentive_task_mvp_v3'

function doubaoUrl(base: string, secret: string): string {
  const h = String(hashStr(secret)).padStart(16, '7')
  const h2 = String(hashStr(secret + ':web')).padStart(16, '3')
  const params = new URLSearchParams({ ...DOUBAO_PARAMS, web_id: `76${h}${h2}`.slice(0, 19), tea_uuid: h.slice(0, 16), device_id: '', region: '', sys_region: '' })
  return `${base}?${params.toString()}`
}

async function doubaoPost(secret: string, base: string, body: Json): Promise<Json> {
  const { json } = await callJson('POST', doubaoUrl(base, secret), {
    Cookie: normalizeCookie(secret), 'Content-Type': 'application/json', Accept: 'application/json, text/plain, */*',
    Referer: 'chrome://doubao-chat/', 'User-Agent': DOUBAO_UA, 'Agw-Js-Conv': 'str',
  }, JSON.stringify(body), true)
  if (!json) throw new Error('豆包接口返回无法解析')
  return json
}

interface DoubaoState { checked: boolean; streak: number; reward: number; total: number | undefined; task: Json; data: Json; campaignCode: string; taskStatus: string; rewardMode: string }

async function doubaoState(secret: string): Promise<DoubaoState> {
  const body = await doubaoPost(secret, 'https://www.doubao.com/alice/ug/campaign/v3/detail/', { campaign_group_code: DOUBAO_GROUP })
  const code = num(body.code)
  if (code === 710012001) throw new Error('豆包登录已过期（Cookie 失效），重新复制一次 Cookie')
  if (code !== 0) throw new Error(`豆包任务面板返回异常：${str(body.msg ?? body.message)}（code ${code}）`)
  const data = (body.data ?? {}) as Json
  const tasks = Array.isArray(data.tasks) ? (data.tasks as Json[]) : []
  const task = tasks.find(t => t?.campaign_code === 'daily_signin' || t?.task_kind === 'daily_signin')
  if (!task) throw new Error('这个豆包账号当前没有「每日签到」任务（活动可能已结束，或该账号不在活动范围内）')
  const c = (task.daily_checkin ?? task.daily_signin ?? {}) as Json
  const reward = (c.reward ?? {}) as Json
  const progress = (data.progress ?? {}) as Json
  return {
    checked: c.checked_in_today === true,
    streak: num(c.continuous_days),
    reward: num(reward.reward_amount),
    total: progress.total_amount === undefined ? undefined : num(progress.total_amount),
    task, data,
    campaignCode: str(task.campaign_code),
    taskStatus: str(task.task_status),
    rewardMode: str(task.reward_mode),
  }
}

/** 状态读取 */
async function doubaoStatus(secret: string): Promise<CheckinStatus> {
  const st = await doubaoState(secret)
  if (st.checked) return { state: 'claimed', message: `今日已签到（连签 ${st.streak} 天）`, points: st.reward, streakDays: st.streak, balance: st.total }
  return { state: 'claimable', message: `可签到 +${st.reward || 200} 额度`, points: st.reward || 200, streakDays: st.streak, balance: st.total }
}

/**
 * 领取必须带字节安全 SDK 的 msToken/a_bogus 签名（677）：不带签名领取接口一律回
 * 710010702「系统错误」，与飞书/个人账号无关（此前误读成没有可领活动）。
 * 请求形状照官方活动页：query 参数顺序、web_id/tea_uuid 同值、UA 带 SamanExplorer，
 * msToken 取 Cookie 里已有的（登录捕获时带上），签名覆盖含 msToken 的完整 query。
 * 只发一次不重试（失败尝试可能让账号被短暂锁定）；失败后回查状态，真签上按成功。
 */
async function doubaoClaim(secret: string): Promise<ClaimResult> {
  const st = await doubaoState(secret)
  if (st.checked) return { message: '今日已签到', points: 0 }
  const cookie = normalizeCookie(secret)
  const ua = `${DOUBAO_UA} SamanExplorer`
  const h = String(hashStr(secret)).padStart(16, '7')
  const webId = `76${h}${String(hashStr(secret + ':web')).padStart(16, '3')}`.slice(0, 19)
  const enc = (v: string) => encodeURIComponent(v)
  const params: [string, string][] = [
    ['version_code', '20800'], ['language', 'zh'], ['device_platform', 'web'],
    ['doubao_device_platform', 'web'], ['aid', '497858'], ['os', ''], ['real_aid', '497858'],
    ['pkg_type', 'release_version'], ['device_id', ''], ['pc_version', '2.32.6'],
    ['doubao_pc_version', '5.72.66'], ['web_id', webId], ['tea_uuid', webId],
    ['region', ''], ['sys_region', ''], ['samantha_web', '1'], ['web_platform', 'desktop'],
    ['use-olympus-account', '1'], ['web_tab_id', crypto.randomUUID()],
    ['runtime_version', '5.72.66'], ['runtime', 'web'],
  ]
  let query = params.map(([k, v]) => `${k}=${enc(v)}`).join('&')
  const msToken = cookieValue(cookie, 'msToken')
  if (msToken) query += `&msToken=${enc(msToken)}`
  const bodyText = JSON.stringify({ scene: DOUBAO_GROUP })
  const aBogus = doubaoABogus(ua, query, bodyText)
  const { json } = await callJson('POST', `https://www.doubao.com/alice/ug/campaign/landing/checkin?${query}&a_bogus=${enc(aBogus)}`, {
    Cookie: cookie, 'Content-Type': 'application/json', Accept: 'application/json, text/plain, */*',
    Referer: 'https://www.doubao.com/pc/agent-explore?enter_method=fixed_entry',
    Origin: 'https://www.doubao.com', 'User-Agent': ua, 'Agw-Js-Conv': 'str',
  }, bodyText)
  if (!json) throw new Error('豆包接口返回无法解析')
  const code = num(json.code)
  if (code === 710012001) throw new Error('豆包登录已过期（Cookie 失效），重新登录一次')
  if (code !== 0) {
    // 报错不代表没签上：回查一次状态
    const after = await doubaoState(secret).catch(() => null)
    if (after?.checked) return { message: '今日已签到', points: after.reward }
    if (code === 710010702) throw new Error('豆包签到被服务端拒绝（系统错误，签名校验未过或账号被短暂锁定）；过 1～2 小时再试，或先在豆包客户端手动点一次签到')
    throw new Error(`豆包签到失败：${str(json.msg ?? json.message)}（code ${code}）`)
  }
  const d = (json.data ?? {}) as Json
  if (d.idempotent === true) return { message: '今日已签到', points: 0 }
  const credit = num(d.reward_amount) || st.reward
  return { message: `签到成功 +${credit} 额度`, points: credit }
}

// ---------------- WPS 灵犀 ----------------

const LINGXI_HOST = 'https://lingxi.wps.cn'
const LINGXI_HEADERS: Record<string, string> = {
  accept: 'application/json', 'content-type': 'application/json', referer: `${LINGXI_HOST}/`,
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) WPSLingxi/1.3.31 Chrome/120.0.0.0 Safari/537.36',
}

/** 686：整罐 Cookie 凭据（kdocs 登录的 kso_sid 等）整串带上交服务端裁决；
 * 裸 wps_sid 值（粘贴兜底）仍按 wps_sid= 拼。 */
export function lingxiCookieHeader(secret: string): string {
  const s = normalizeCookie(secret)
  if (s.includes('=')) return s
  return `wps_sid=${s}`
}

async function lingxiCall(secret: string, method: string, path: string, body?: string): Promise<Json> {
  // 689：登录在 lingxi.kdocs.cn 抓到的是 kdocs 域的 kso_sid，拿去调
  // lingxi.wps.cn 接口服务端不认（686 只改了抓取没改接口域，真机仍不行）。
  // 按凭据里实际有的会话 cookie 选域：kso_sid 走 kdocs，wps_sid 走 wps，
  // 首选域失败再换另一域重试一次，两边原文都透出。
  const cookie = lingxiCookieHeader(secret)
  const hosts = cookie.includes('kso_sid=') && !cookie.includes('wps_sid=')
    ? ['https://lingxi.kdocs.cn', LINGXI_HOST]
    : [LINGXI_HOST, 'https://lingxi.kdocs.cn']
  let lastErr = ''
  for (const host of hosts) {
    const { status, json } = await callJson(method, `${host}${path}`, { ...LINGXI_HEADERS, referer: `${host}/`, cookie }, body, method === 'GET')
    if (json && (!json.result || json.result === 'ok')) return json
    lastErr = json ? (str(json.hint || json.msg) || `灵犀接口报错（${str(json.result)}，HTTP ${status}，${host}）`) : `灵犀接口返回 HTTP ${status}（${host}）`
  }
  throw new Error(lastErr)
}

interface LingxiState { claimable: boolean; claimed: boolean; todayReward: number; streak: number; totalClaimed: number; totalClaimedKnown: boolean; dayNo: number }

async function lingxiState(secret: string): Promise<LingxiState> {
  const json = await lingxiCall(secret, 'GET', '/api/public/v1/tasks')
  const data = (json.data ?? {}) as Json
  const tasks = Array.isArray(data.tasks) ? (data.tasks as Json[]) : []
  const task = tasks.find(t => t?.task_key === 'daily_check_in')
  if (!task) throw new Error('灵犀的任务列表里没有每日签到（登录可能已失效）')
  const extra = (task.extra ?? {}) as Json
  const days = Array.isArray(extra.check_in_days) ? (extra.check_in_days as Json[]) : []
  const today = days.find(d => num(d.day) === num(extra.today_day))
  const taskStatus = str(task.status).toLowerCase()
  const claimedByTask = taskStatus === 'claimed' || taskStatus === 'done' || taskStatus === 'finished'
  const todayClaimed = today?.status === 'claimed'
  const claimable = !claimedByTask && !todayClaimed
  return {
    claimable,
    claimed: claimedByTask || todayClaimed,
    todayReward: num(extra.today_reward) || num(today?.reward),
    streak: num(extra.consecutive_days),
    totalClaimed: num(data.total_claimed_credits),
    totalClaimedKnown: data.total_claimed_credits !== undefined,
    dayNo: num(extra.today_day),
  }
}

async function lingxiStatus(secret: string): Promise<CheckinStatus> {
  const st = await lingxiState(secret)
  if (st.claimed) return { state: 'claimed', message: `今日已签到（连签 ${st.streak} 天）`, points: st.todayReward, streakDays: st.streak, balance: st.totalClaimedKnown ? st.totalClaimed : undefined }
  return { state: 'claimable', message: `可签到 +${st.todayReward} 智点（第 ${st.dayNo} 天）`, points: st.todayReward, streakDays: st.streak, balance: st.totalClaimedKnown ? st.totalClaimed : undefined }
}

async function lingxiClaim(secret: string): Promise<ClaimResult> {
  const before = await lingxiState(secret)
  if (before.claimed) return { message: '今日已签到', points: 0 }
  const json = await lingxiCall(secret, 'POST', '/api/public/v1/tasks/daily_check_in/claim', '{}')
  const data = (json.data ?? {}) as Json
  // 694 审计：领取后回读任务状态确认真已签，积分优先响应值、其次累计差、最后今日奖励额
  const after = await lingxiState(secret).catch(() => null)
  if (after && !after.claimed) throw new Error('灵犀领取接口已返回但状态回查仍未签到，稍后重试')
  const delta = after ? Math.max(0, after.totalClaimed - before.totalClaimed) : 0
  const points = num(data.reward_amount) || delta || before.todayReward
  return { message: `签到成功 +${points} 智点`, points }
}

// ---------------- 百度 DuMate ----------------

const DUMATE_HOST = 'https://console.bce.baidu.com'
const DUMATE_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) DuMate/1.0.89 Chrome/150.0.7871.114 Electron/43.1.1 Safari/537.36'

/** bce-user-info 兼 csrftoken：cookie 值可能带引号或 URL 编码，先解码再去引号，
 * 否则 csrftoken 头与服务端期望不一致，接口回 success=false「未知错误」（682）。 */
export function dumateCsrfToken(cookie: string): string {
  let v = cookieValue(normalizeCookie(cookie), 'bce-user-info')
  try { v = decodeURIComponent(v) } catch { /* 原样 */ }
  return v.replace(/^["']+|["']+$/g, '')
}

/** DuMate 失败文案（695）：透响应原文定位字段/鉴权，不误判失效。
 *  message 可能在 message/result/data/errorInfo 任意层，code 同理；
 *  都没有就带顶层字段名+截断原文。只在服务端明示鉴权问题
 *  （401/403/login/unauthorized/会话/登录失效）时才说登录失效。 */
export function dumateErrorText(json: Json, status: number): string {
  const layers: Json[] = []
  const collect = (v: unknown, depth: number) => {
    if (!v || typeof v !== 'object' || depth > 3) return
    const o = v as Json
    layers.push(o)
    for (const k of ['message', 'result', 'data', 'errorInfo', 'error_info', 'detail']) collect(o[k], depth + 1)
  }
  collect(json, 0)
  let text = ''
  let code = ''
  for (const o of layers) {
    if (!text) {
      text = (typeof o.message === 'string' ? o.message : '')
        || str(o.global) || str(o.msg) || str(o.error) || str(o.errorMessage) || str(o.error_msg) || str(o.hint)
    }
    if (!code) code = str(o.code ?? o.errorCode ?? o.error_code ?? o.statusCode ?? o.status_code)
    if (text && code) break
  }
  // 697 真机：success=false + message/result 里 redirect 到
  // login.bce.baidu.com——服务端明示要重新登录，此前 text 提取不到
  // 嵌套 redirect 串、落到「未判定登录失效」糊原文。深挖整包判失效，
  // 报错人话化不贴 URL 原文。
  const deepRaw = JSON.stringify(json)
  const redirectLogin = /login\.bce\.baidu\.com|passport\.baidu\.com|redirect[^"]*login/i.test(deepRaw)
  const authLike = status === 401 || status === 403
    || /^(401|403)$/.test(code)
    || redirectLogin
    || /login|unauthor|session|auth|登录|会话|未登录|失效|过期/i.test(`${text} ${code}`)
  if (redirectLogin) return 'DuMate 登录已失效（服务端要求重新登录），请在账户池重新登录该账号后再签到'
  if (text && !/^https?:\/\//i.test(text.trim())) return `${text}${code ? `（code ${code}，HTTP ${status}）` : `（HTTP ${status}）`}${authLike ? '，请重新登录' : ''}`
  const keys = Object.keys(json).slice(0, 12).join(',')
  const raw = JSON.stringify(json).slice(0, 240)
  return `DuMate 接口返回异常（HTTP ${status}${code ? `，code ${code}` : ''}，字段 ${keys || '无'}，原文 ${raw}）${authLike ? '，登录可能已失效，请重新登录' : '，未判定为登录失效'}`
}

function dumateSession(secret: string): { cookie: string; csrf: string } {
  const cookie = normalizeCookie(secret)
  const csrf = dumateCsrfToken(cookie)
  if (!csrf) throw new Error('这个 Cookie 里没有 bce-user-info，领不了（复制时要带上它）')
  // 684：会话标记任一即可（bce-sessionid 在内嵌窗可能读不到，整罐里有
  // bce-session/SIGNIN_UC 等 CAS 标记时交服务端裁决，不本地先拒）
  if (!['bce-sessionid', 'bce-session', 'SIGNIN_UC', 'bce-login-display-name'].some(n => cookieValue(cookie, n))) {
    throw new Error('这个 Cookie 里没有登录会话标记（bce-sessionid 等），请重新登录获取或复制整行 Cookie')
  }
  return { cookie, csrf }
}

async function dumateCall(secret: string, method: string, path: string, body?: string): Promise<Json> {
  const { cookie, csrf } = dumateSession(secret)
  const { status, json } = await callJson(method, `${DUMATE_HOST}${path}`, {
    accept: 'application/json', 'content-type': 'application/json', 'x-dumate-client-type': 'web',
    origin: DUMATE_HOST, referer: `${DUMATE_HOST}/`, 'user-agent': DUMATE_UA, cookie, csrftoken: csrf,
  }, body, method === 'GET')
  if (!json) throw new Error(`DuMate 接口返回 HTTP ${status}`)
  if (json.success === false) throw new Error(dumateErrorText(json, status))
  return json
}

interface DumateState { issued: boolean; totalPoints?: number; totalTimes: number }

async function dumateState(secret: string): Promise<DumateState> {
  const json = await dumateCall(secret, 'GET', '/api/dumate/points/loginBonusInfo')
  const r = (json.result ?? {}) as Json
  // 693：totalPoints 是累计领取且新账号为 0，此前 `|| undefined` 把 0 吞掉
  // 卡片不显示余额。区分「字段缺失」与「就是 0」，0 也要显示。
  const hasTotal = r.totalPoints !== undefined && r.totalPoints !== null && Number.isFinite(Number(r.totalPoints))
  return { issued: r.hasIssued === true, totalPoints: hasTotal ? num(r.totalPoints) : undefined, totalTimes: num(r.totalTimes) }
}

/** 693：从 quota_overview 积分总览响应里取可用余额。字段名无公开文档，
 * 按常见命名逐层找（result/data 嵌套），找不到返回 undefined 不造假。 */
export function dumateBalanceFromQuota(json: unknown): number | undefined {
  const keys = [
    'availablePoints', 'available_points', 'remainingPoints', 'remaining_points',
    'balancePoints', 'pointsBalance', 'availableQuota', 'remainingQuota',
    'available', 'remaining', 'balance', 'quota', 'totalPoints', 'points',
  ]
  const seen = new Set<unknown>()
  const walk = (v: unknown, depth: number): number | undefined => {
    if (!v || typeof v !== 'object' || depth > 3 || seen.has(v)) return undefined
    seen.add(v)
    const o = v as Json
    for (const k of keys) {
      const raw = o[k]
      if (raw !== undefined && raw !== null && raw !== '' && Number.isFinite(Number(raw))) return Number(raw)
    }
    for (const child of Object.values(o)) {
      const found = walk(child, depth + 1)
      if (found !== undefined) return found
    }
    return undefined
  }
  return walk(json, 0)
}

async function dumateStatus(secret: string): Promise<CheckinStatus> {
  let st: DumateState
  try {
    st = await dumateState(secret)
  } catch (e) {
    // 695：签到状态接口异常不连带余额——quota 能查就带余额返回 unknown
    // 并透原文，不误判失效、不让卡片恒「余额未查询」
    let balance: number | undefined
    try {
      balance = dumateBalanceFromQuota(await dumateCall(secret, 'GET', '/api/dumate/points/quota_overview'))
    } catch { /* 余额也查不到就只透状态原文 */ }
    return { state: 'unknown', message: e instanceof Error ? e.message : 'DuMate 状态查询失败', points: 0, streakDays: 0, balance }
  }
  // 693：真余额走 quota_overview 积分总览；查不到/解析不到时回落累计
  // totalPoints（含 0），再没有就明示原因，不造假数字。
  let balance = st.totalPoints
  let balanceNote = ''
  try {
    const quota = await dumateCall(secret, 'GET', '/api/dumate/points/quota_overview')
    const fromQuota = dumateBalanceFromQuota(quota)
    if (fromQuota !== undefined) balance = fromQuota
    else if (balance === undefined) balanceNote = '余额接口未返回可用积分字段'
  } catch (e) {
    if (balance === undefined) balanceNote = `余额查询失败：${e instanceof Error ? e.message : '接口异常'}`
  }
  const suffix = balanceNote ? `（${balanceNote}）` : ''
  if (st.issued) return { state: 'claimed', message: `今日已签到（累计 ${st.totalPoints ?? 0} 积分）${suffix}`, points: 0, streakDays: 0, balance }
  return { state: 'claimable', message: `可签到${suffix}`, points: 0, streakDays: 0, balance }
}

async function dumateClaim(secret: string): Promise<ClaimResult> {
  const before = await dumateState(secret)
  if (before.issued) return { message: '今日已签到', points: 0 }
  await dumateCall(secret, 'POST', '/api/dumate/points/loginBonus', '{}')
  let gained = 0
  // 694 审计：领取后回读 issued 确认真到账，未确认不报成功
  const after = await dumateState(secret).catch(() => null)
  if (after && !after.issued) throw new Error('DuMate 领取接口已返回但状态回查仍未到账，稍后重试')
  if (after) gained = Math.max(0, (after.totalPoints ?? 0) - (before.totalPoints ?? 0))
  return { message: gained ? `签到成功 +${gained} 积分` : '签到成功', points: gained }
}

// ---------------- 商汤小浣熊 ----------------

const XHX_HOST = 'https://xiaohuanxiong.com'
const XHX_HEADERS: Record<string, string> = {
  accept: 'application/json', 'accept-language': 'zh-CN,zh;q=0.9', origin: XHX_HOST, referer: `${XHX_HOST}/work/home`,
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
}

function xhxAuth(secret: string): { cookie: string; token: string } {
  const raw = secret.trim().replace(/^Bearer\s+/i, '')
  if (raw.includes('=')) {
    const cookie = normalizeCookie(raw)
    let token = cookieValue(cookie, 'xhx_token')
    if (!token) {
      for (const part of cookie.split(/;\s*/)) {
        const i = part.indexOf('=')
        if (i > 0 && /raccoon_token$/.test(part.slice(0, i).trim())) { token = part.slice(i + 1).trim(); break }
      }
    }
    return { cookie, token }
  }
  return { cookie: `xhx_token=${raw}`, token: raw }
}

async function xhxCall(secret: string, method: string, path: string, extraHeaders: Record<string, string> = {}, body?: string): Promise<Json> {
  const auth = xhxAuth(secret)
  const headers: Record<string, string> = { ...XHX_HEADERS, ...extraHeaders }
  if (auth.cookie) headers.cookie = auth.cookie
  if (auth.token) headers.authorization = `Bearer ${auth.token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const { status, json } = await callJson(method, `${XHX_HOST}${path}`, headers, body, method === 'GET')
  if (!json) throw new Error(`小浣熊接口返回 HTTP ${status}`)
  const code = num(json.code)
  if (status === 401 || code === 200001 || code === 200003) throw new Error('小浣熊登录已失效：重新打开 xiaohuanxiong.com 登录，把 Cookie 里的 xhx_token 复制过来')
  return json
}

/**
 * 699：小浣熊余额解析。真机账号 2126 此前 3218 显示成 0——旧代码只读
 * data.available_points，字段缺失/层级变化时 num(undefined)=0，假 0 还
 * 覆盖了余额缓存。改候选字段逐层深挖（与 DuMate/MiniMax 同口径），
 * 认不出返回 undefined（未知），绝不编造 0。
 */
export function parseXhxBalance(body: Json): number | undefined {
  const keys = [
    'available_points', 'availablePoints', 'available_balance', 'availableBalance',
    'balance_points', 'points_balance', 'remaining_points', 'remainingPoints',
    'total_points', 'totalPoints', 'balance', 'remaining', 'quota', 'points', 'available',
  ]
  const seen = new Set<unknown>()
  const queue: unknown[] = [body]
  while (queue.length) {
    const cur = queue.shift()
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue
    seen.add(cur)
    if (Array.isArray(cur)) { queue.push(...cur); continue }
    const o = cur as Json
    for (const k of keys) {
      const v = o[k]
      if (typeof v === 'number' && Number.isFinite(v)) return v
      if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
    }
    // data 层优先，其余嵌套对象随后
    if (o.data && typeof o.data === 'object') queue.unshift(o.data)
    for (const v of Object.values(o)) if (v && typeof v === 'object') queue.push(v)
  }
  return undefined
}

async function xhxTodayGrant(secret: string): Promise<{ grant: Json | null; balance: number | undefined }> {
  const balJson = await xhxCall(secret, 'GET', '/api/web/points/v1/balance')
  const billsJson = await xhxCall(secret, 'GET', '/api/web/points/v2/bills?paging.limit=20&type=income')
  const bills = (billsJson.data ?? billsJson) as Json
  const items = Array.isArray(bills.items) ? (bills.items as Json[]) : []
  const today = beijingDayKey()
  const grant = items.find(it => {
    if (it?.biz_type !== 'daily_grant') return false
    const at = str(it.grant_at || it.created_at)
    const ms = Date.parse(at)
    return Number.isFinite(ms) && beijingDayKey(new Date(ms)) === today
  }) ?? null
  return { grant, balance: parseXhxBalance(balJson) }
}

/**
 * 694：小浣熊账号身份（user_info 的 id），供入池去重——同一账号重新登录
 * 拿到新 token 时凭据不同、此前会重复添加（两账号余额同为 3218 即疑似同号）。
 * 查不到返回 ''，不阻断添加。
 */
export async function xhxUserId(secret: string): Promise<string> {
  try {
    // 身份探测不许拖住添加：2.5 秒没回就放弃去重照常添加
    const json = await Promise.race([
      xhxCall(secret, 'GET', '/api/web/auth/v1/user_info'),
      new Promise<null>(r => setTimeout(() => r(null), 2500)),
    ])
    if (!json) return ''
    const data = (json.data ?? json) as Json
    return str(data.id ?? data.user_id ?? data.uid)
  } catch { return '' }
}

async function xhxStatus(secret: string): Promise<CheckinStatus> {
  const { grant, balance } = await xhxTodayGrant(secret)
  // 699：余额字段认不出时明示未知、保留上次缓存，不显示假 0
  const balNote = balance === undefined ? '（余额接口未返回可用积分字段，显示上次缓存）' : ''
  // 699：2126 余额 0+领取窗未登录，5420/3793 正常——单账号凭据失效时
  // 余额接口回错误形态（无积分字段）、页面注入也是游客态。余额认不出且
  // 无今日到账时用 user_info 验活：查不到身份判登录失效明示重登，
  // 不再假装待手动领取开窗让用户对着未登录页扫码还不知原因。
  if (balance === undefined && !grant && !(await xhxUserId(secret))) {
    return { state: 'unknown', message: '小浣熊登录已失效（余额与身份接口都查不到），请在账户池重新登录该账号一次，登录后自动保存、下次领取免扫码', points: 0, streakDays: 0, balance: undefined }
  }
  if (grant) return { state: 'claimed', message: `今日已到账 +${num(grant.points)} 积分${balNote}`, points: num(grant.points), streakDays: 0, balance }
  // 694 核实真实机制：上游 2026-12-09 起每日 300 改手动领取
  // （daily-claim/prepare → 阿里云滑块验证码 → daily-claim），纯接口无痕票恒
  // captcha_invalid，自动签到领不了。心跳只续期不发分，此前 claimable+点签到
  // 抛「还没到账」被记 3 失败待重试是口径错误。改 unavailable 待手动领取：
  // 不计失败、不自动重试，提示去小浣熊页面过滑块领取（setting_info 为权威状态）。
  let claimState = ''
  try {
    const info = await xhxCall(secret, 'GET', '/api/web/office/v3/setting_info')
    const data = (info.data ?? info) as Json
    const dpc = (data.daily_point_claim ?? {}) as Json
    claimState = str(dpc.status).toLowerCase()
  } catch { /* setting_info 读不到不否定余额/流水结论 */ }
  if (claimState === 'claimed' || claimState === 'received' || claimState === 'done') {
    return { state: 'claimed', message: `今日已领取（服务端状态确认）${balNote}`, points: 300, streakDays: 0, balance }
  }
  return { state: 'unavailable', message: `今日 300 积分待手动领取（需在小浣熊页面过滑块验证，自动签到领不了）${balNote}`, points: 300, streakDays: 0, balance }
}

async function xhxClaim(secret: string): Promise<ClaimResult> {
  const before = await xhxTodayGrant(secret)
  if (before.grant) return { message: '今日已到账', points: 0 }
  const auth = xhxAuth(secret)
  const deviceId = (() => {
    const h = hashStr(auth.token || auth.cookie).toString(16).padStart(8, '0')
    return `${h.slice(0, 8)}-${h.slice(0, 4)}-4${h.slice(1, 4)}-a${h.slice(1, 4)}-${h}${h.slice(0, 4)}`
  })()
  await xhxCall(secret, 'POST', '/api/web/auth/v1/devices_current_heartbeat', {
    'x-client-platform': 'web', 'x-client-version': '', 'x-client-device-id': deviceId,
  }, '{}').catch(() => null)
  const after = await xhxTodayGrant(secret)
  if (after.grant) return { message: `签到成功：今日 +${num(after.grant.points)} 积分`, points: num(after.grant.points) }
  // 694：未到账不是失败——每日积分需手动滑块领取，心跳只续期
  throw new Error('今日 300 积分待手动领取：请打开小浣熊页面过滑块验证领取（登录已续期）')
}

// ---------------- 天翼 AI TeleAgent ----------------

const TA_ORIGIN = 'https://agent.teleai.com.cn'
const TA_PREFIXES = ['/meter/super-agent/user/portal', '/superCowork/sapi/user/portal']

function taAuth(secret: string): { cookie: string; token: string } {
  const raw = secret.trim().replace(/^Bearer\s+/i, '')
  if (raw.includes('=')) {
    const cookie = normalizeCookie(raw)
    let token = ''
    for (const name of ['operationToken', 'operToken', 'X-Token', 'user_token']) {
      token = cookieValue(cookie, name)
      if (token) break
    }
    return { cookie, token }
  }
  return { cookie: `operationToken=${raw}`, token: raw }
}

function taHeaders(secret: string): Record<string, string> {
  const auth = taAuth(secret)
  const headers: Record<string, string> = {
    accept: 'application/json', 'accept-language': 'zh-CN,zh;q=0.9', origin: TA_ORIGIN, referer: `${TA_ORIGIN}/teleagent`,
    'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'x-app-version': '1.0.0', 'x-os-type': 'web', 'x-channel-id': 'web', 'x-runtime-env': 'prod',
    'x-timestamp': String(Math.floor(Date.now() / 1000)),
    'x-nonce': `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`,
  }
  if (auth.cookie) headers.cookie = auth.cookie
  if (auth.token) headers['x-token'] = auth.token
  return headers
}

async function taCallBoth(secret: string, rest: string): Promise<Json> {
  let lastErr: Error | null = null
  for (const prefix of TA_PREFIXES) {
    try {
      const { status, json } = await callJson('GET', `${TA_ORIGIN}${prefix}${rest}`, taHeaders(secret), undefined, true)
      if (!json) { lastErr = new Error(`TeleAgent 接口返回 HTTP ${status}`); continue }
      const code = json.code ?? json.status
      if (status === 401 || String(code) === '4001') throw new Error('TeleAgent 登录已失效：重新登录后把 operationToken 复制过来')
      return json
    } catch (e) {
      if (e instanceof Error && /登录已失效/.test(e.message)) throw e
      lastErr = e instanceof Error ? e : new Error('请求失败')
    }
  }
  throw lastErr ?? new Error('TeleAgent 接口不可达')
}

const TA_CLAIMABLE = ['incomplete', 'not_joined', 'fixed']
const TA_CLAIMED = ['completed', 'claimed', 'received', 'done']

function taStatusOf(item: Json): 'claimable' | 'claimed' | 'other' {
  const s = str(item.action_status || item.status_text || item.status).toLowerCase()
  if (TA_CLAIMABLE.includes(s)) return 'claimable'
  if (TA_CLAIMED.includes(s)) return 'claimed'
  if (item.claimed === true) return 'claimed'
  const text = str(item.action_text || item.button_text)
  if (/已领|已领取|已完成|明日再来/.test(text)) return 'claimed'
  if (/立即领取|领取|未领取/.test(text)) return 'claimable'
  return 'other'
}

function taPointsOf(item: Json): number {
  for (const v of [item.points_amount, item.points, item.reward_points, item.points_value, item.amount]) {
    const n = num(v)
    if (n > 0) return n
  }
  return 0
}

function taClaimPath(jumpUrl: string): string {
  let path = jumpUrl.trim()
  if (!path) return ''
  if (/^https?:\/\//i.test(path)) {
    try { const u = new URL(path); path = `${u.pathname}${u.search}` } catch { /* 保持原样 */ }
  }
  if (!path.startsWith('/')) path = `/${path}`
  if (path.startsWith('/superCowork/sapi/')) path = path.slice('/superCowork/sapi'.length)
  return path
}

interface TaState { claimable: Json[]; balance: number; balanceKnown: boolean; activityCount: number; expected: number }

async function taState(secret: string): Promise<TaState> {
  const center = await taCallBoth(secret, '/companyStore/userCenter')
  const centerData = (center.data ?? {}) as Json
  const dayJson = await taCallBoth(secret, '/companyStore/v3/checkDayTask?theme=light')
  const dayData = (dayJson.data ?? {}) as Json
  const activities = (Array.isArray(dayData.activity_data) ? dayData.activity_data : Array.isArray(dayData.activityData) ? dayData.activityData : []) as Json[]
  const visible = activities.filter(a => a && a.visible !== false)
  const claimable = visible.filter(a => str(a.action_type).toLowerCase() !== 'web' && taStatusOf(a) === 'claimable' && taClaimPath(str(a.jump_url)))
  return {
    claimable,
    balance: num(centerData.current_points_balance ?? centerData.points_balance),
    balanceKnown: (centerData.current_points_balance ?? centerData.points_balance) !== undefined,
    activityCount: visible.length,
    expected: claimable.reduce((sum, a) => sum + taPointsOf(a), 0),
  }
}

async function taStatus(secret: string): Promise<CheckinStatus> {
  const st = await taState(secret)
  if (st.claimable.length) return { state: 'claimable', message: `福利社有 ${st.claimable.length} 个奖励可领（约 ${st.expected} 积分）`, points: st.expected, streakDays: 0, balance: st.balanceKnown ? st.balance : undefined }
  if (st.activityCount) return { state: 'claimed', message: `今日奖励已领完（余额 ${st.balance} 积分）`, points: 0, streakDays: 0, balance: st.balanceKnown ? st.balance : undefined }
  return { state: 'unavailable', message: '今天暂时没有可领的活动', points: 0, streakDays: 0, balance: st.balanceKnown ? st.balance : undefined }
}

async function taClaim(secret: string): Promise<ClaimResult> {
  const before = await taState(secret)
  if (!before.claimable.length) return { message: '今日奖励已领完', points: 0 }
  let points = 0
  let okCount = 0
  const failures: string[] = []
  for (const item of before.claimable) {
    const path = taClaimPath(str(item.jump_url))
    const candidates = [`${TA_ORIGIN}/superCowork/sapi${path}`, `${TA_ORIGIN}/meter/super-agent${path}`, `${TA_ORIGIN}${path}`]
    let done = false
    for (const url of candidates) {
      const { json } = await callJson('GET', url, taHeaders(secret))
      if (!json) continue
      const code = json.code ?? json.status
      if (json.success === true || code === 0 || code === 200 || code === '0' || code === '200') { done = true; break }
    }
    if (done) { okCount++; points += taPointsOf(item) } else failures.push(str(item.activity_title || item.title) || '每日奖励')
  }
  if (!okCount) throw new Error(`奖励没领到：${failures.join('、')}，稍后再试`)
  // 694 审计：回读状态确认可领项已清/余额真增，积分以余额差为准（差读不到才用活动标额）
  const after = await taState(secret).catch(() => null)
  const delta = after ? Math.max(0, after.balance - before.balance) : 0
  const gained = delta || points
  return { message: `签到成功：领到 ${okCount} 个奖励${gained ? ` +${gained} 积分` : ''}`, points: gained }
}

// ---------------- Qoder（国内 / 国际） ----------------

const QODER_BASES: Record<string, string> = {
  'qoder-cn': 'https://openapi.qoder.com.cn',
  'qoder-intl': 'https://openapi.qoder.sh',
}

async function qoderExchange(base: string, pat: string): Promise<string> {
  const { status, json } = await callJson('POST', `${base}/api/v1/jobToken/exchange`, {
    accept: 'application/json', 'content-type': 'application/json', 'cosy-clienttype': '5', 'cosy-version': '1.0.1', 'user-agent': 'Qoder',
  }, JSON.stringify({ personal_token: pat.trim() }))
  const token = str(json?.token)
  if (status >= 400 || !token) throw new Error(`Qoder 个人访问令牌无效或已过期（HTTP ${status}）`)
  return token
}

function qoderEpoch(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v >= 1e12 ? v : v * 1000
  if (typeof v === 'string' && v) { const t = Date.parse(v); return Number.isNaN(t) ? undefined : t }
  return undefined
}

/** 当前这一轮（北京时间 10:00 → 次日 09:59）的起点 */
function qoderRoundStart(now = Date.now()): number {
  const utc8 = new Date(now + 8 * 3600_000)
  const dayStart = Date.UTC(utc8.getUTCFullYear(), utc8.getUTCMonth(), utc8.getUTCDate()) - 8 * 3600_000
  return utc8.getUTCHours() >= 10 ? dayStart + 10 * 3600_000 : dayStart - 86_400_000 + 10 * 3600_000
}

interface QoderState { kind: 'claimable' | 'claimed' | 'not-refreshed' | 'none'; campaign?: Json; amount: number; token: string }

/**
 * 解析活动接口的 Bearer：设备登录包直接用 device token（679 便捷登录），
 * 快过期先续期并回写新包；粘贴的 PAT 照旧换 job token。
 */
/**
 * 设备 token 换 job token（jt-）：活动/签到接口认的是 job token，
 * 设备 token 直连 campaigns 会回 200 空列表，误报「无活动」（683 根因）。
 * 官方 CLI 同款 POST /api/v1/me/jobToken { clientId }，device token 作 Bearer。
 * 4xx 拒绝时回落设备 token（国内 CLI 本就直连），其余失败抛错不装无活动。
 */
async function qoderTradeJobToken(platform: QoderPlatformId, deviceToken: string): Promise<string | null> {
  const { status, json } = await callJson('POST', `${QODER_BASES[platform]}/api/v1/me/jobToken`, {
    accept: 'application/json', 'content-type': 'application/json',
    authorization: `Bearer ${deviceToken}`, 'cosy-clienttype': '10', 'user-agent': 'Qoder',
  }, JSON.stringify({ clientId: qoderClientId(platform) }))
  const token = str(json?.token ?? (json?.data as Json)?.token)
  if (status < 400 && token) return token
  if (status >= 400 && status < 500) return null
  throw new Error(`Qoder 登录换取活动令牌失败（HTTP ${status}），稍后再试`)
}

async function qoderBearer(platform: QoderPlatformId, secret: string, opts?: TokenSecretOpts): Promise<{ token: string; cred: QoderDeviceCred | null }> {
  const cred = parseQoderDeviceCred(secret)
  if (!cred) return { token: await qoderExchange(QODER_BASES[platform], secret.trim()), cred: null }
  let current = cred
  if (cred.refresh && cred.expiresAt > 0 && cred.expiresAt - Date.now() < 5 * 60_000) {
    current = await refreshQoderDeviceCred(platform, cred)
    await opts?.onSecretRotated?.(serializeQoderDeviceCred(current))
  }
  const job = await qoderTradeJobToken(platform, current.token)
  return { token: job ?? current.token, cred: current }
}

/** 活动列表地址：必须 forceRefresh=true，否则服务端回缓存空列表（实测协议） */
export function qoderCampaignsUrl(platform: QoderPlatformId): string {
  return `${QODER_BASES[platform]}/sash/api/v1/me/campaigns?forceRefresh=true`
}

function qoderCampaignHeaders(platform: QoderPlatformId, token: string): Record<string, string> {
  return {
    accept: 'application/json', authorization: `Bearer ${token}`,
    'cosy-clienttype': '10', 'user-agent': 'Qoder',
    'accept-language': platform === 'qoder-cn' ? 'zh-CN' : 'en-US',
    origin: platform === 'qoder-cn' ? 'https://qoder.com.cn' : 'https://qoder.com',
  }
}

async function qoderCampaigns(platform: QoderPlatformId, token: string): Promise<{ status: number; json: Json | null }> {
  return callJson('GET', qoderCampaignsUrl(platform), qoderCampaignHeaders(platform, token), undefined, true)
}

/** 活动列表容错提取：顶层 campaigns / data.campaigns / data 数组 */
export function qoderCampaignList(json: Json | null): Json[] {
  if (!json) return []
  if (Array.isArray(json.campaigns)) return json.campaigns as Json[]
  const data = json.data
  if (Array.isArray(data)) return data as Json[]
  if (data && typeof data === 'object' && Array.isArray((data as Json).campaigns)) return (data as Json).campaigns as Json[]
  return []
}

/**
 * 活动识别（683）：服务端 claimStatus 是权威——CLAIMABLE 即使 startAt/endAt
 * 不在本轮窗口内也照认（此前窗口过滤把可领活动滤成「无活动」）；
 * CLAIMED 且 startAt 在本轮起点前 = 上一轮已领、今日 10:00 未刷新。
 */
export function qoderPickCampaign(list: Json[], now = Date.now()): { kind: 'claimable' | 'claimed' | 'not-refreshed' | 'none'; campaign?: Json; amount: number } {
  const benefits = list.filter(c => c && (!c.actionType || c.actionType === 'CLAIM_BENEFIT'))
  const claimable = benefits.find(c => !c.claimStatus || String(c.claimStatus).toUpperCase() === 'CLAIMABLE')
  if (claimable) return { kind: 'claimable', campaign: claimable, amount: num((claimable.benefit as Json)?.amount) }
  const claimed = benefits.find(c => String(c.claimStatus).toUpperCase() === 'CLAIMED')
  if (claimed) {
    const start = qoderEpoch(claimed.startAt ?? claimed.beginAt)
    if (start !== undefined && start < qoderRoundStart(now)) return { kind: 'not-refreshed', amount: 0 }
    return { kind: 'claimed', campaign: claimed, amount: num((claimed.benefit as Json)?.amount) }
  }
  return { kind: 'none', amount: 0 }
}

async function qoderState(platform: QoderPlatformId, secret: string, opts?: TokenSecretOpts): Promise<QoderState> {
  let { token, cred } = await qoderBearer(platform, secret, opts)
  let { status, json } = await qoderCampaigns(platform, token)
  if ((status === 401 || status === 403) && cred?.refresh) {
    // 本地过期时刻高估/被撤权：强制续期一次再查，续不上才算登录失效
    const next = await refreshQoderDeviceCred(platform, cred)
    await opts?.onSecretRotated?.(serializeQoderDeviceCred(next))
    token = (await qoderTradeJobToken(platform, next.token)) ?? next.token
    ;({ status, json } = await qoderCampaigns(platform, token))
  }
  if (status === 401 || status === 403) throw new Error(cred ? 'Qoder 登录已失效，请重新登录' : `Qoder 登录无效（HTTP ${status}）`)
  if (status >= 400 || !json) throw new Error(`Qoder 活动列表 HTTP ${status}`)
  const pick = qoderPickCampaign(qoderCampaignList(json))
  return { ...pick, token }
}

async function qoderStatus(platform: QoderPlatformId, secret: string, opts?: TokenSecretOpts): Promise<CheckinStatus> {
  const st = await qoderState(platform, secret, opts)
  if (st.kind === 'claimable') return { state: 'claimable', message: `可领取 +${st.amount || 100} Credits`, points: st.amount || 100, streakDays: 0 }
  if (st.kind === 'claimed') return { state: 'claimed', message: '今日已领取', points: st.amount, streakDays: 0 }
  if (st.kind === 'not-refreshed') return { state: 'unavailable', message: '今日活动还没刷新（每天 10:00 换新一轮），稍后自动签', points: 0, streakDays: 0 }
  return { state: 'unavailable', message: '这个账号没有可领取的签到活动（先在 Qoder 客户端登录一次该账号）', points: 0, streakDays: 0 }
}

async function qoderClaim(platform: QoderPlatformId, secret: string, opts?: TokenSecretOpts): Promise<ClaimResult> {
  const base = QODER_BASES[platform]
  const st = await qoderState(platform, secret, opts)
  if (st.kind === 'claimed') return { message: '今日已领取', points: 0 }
  if (st.kind === 'not-refreshed') throw new Error('Qoder 今天的活动还没开始（每天 10:00 换新一轮），到点后会自动签')
  if (st.kind === 'none' || !st.campaign) throw new Error('这个 Qoder 账号没有可领取的签到活动')
  const token = st.token
  const id = encodeURIComponent(str(st.campaign.campaignId ?? st.campaign.id))
  const { status, json } = await callJson('POST', `${base}/sash/api/v1/me/campaigns/${id}/claim`, {
    ...qoderCampaignHeaders(platform, token), 'content-type': 'application/json',
  }, '{}')
  if (status === 409) return { message: '今日已领取', points: 0 }
  if (status >= 400 || !json) throw new Error(`Qoder 领取失败（HTTP ${status}）`)
  const body = (typeof json.data === 'object' && json.data !== null ? json.data : json) as Json
  if (body.replayed === true || body.result === 'ALREADY_CLAIMED' || json.result === 'ALREADY_CLAIMED') return { message: '今日已领取', points: 0 }
  if (body.status !== 'CLAIMED' && body.success !== true) throw new Error(`Qoder 签到返回异常：${JSON.stringify(json).slice(0, 120)}`)
  const amount = num((body.benefit as Json)?.amount) || st.amount
  return { message: `签到成功 +${amount} Credits`, points: amount }
}

// ---------------- 分发 ----------------

const STATUS_FNS: Record<string, (secret: string, opts?: TokenSecretOpts) => Promise<CheckinStatus>> = {
  doubao: doubaoStatus,
  lingxi: lingxiStatus,
  dumate: dumateStatus,
  xiaohuanxiong: xhxStatus,
  teleagent: taStatus,
  'qoder-cn': (s, o) => qoderStatus('qoder-cn', s, o),
  'qoder-intl': (s, o) => qoderStatus('qoder-intl', s, o),
}

const CLAIM_FNS: Record<string, (secret: string, opts?: TokenSecretOpts) => Promise<ClaimResult>> = {
  doubao: doubaoClaim,
  lingxi: lingxiClaim,
  dumate: dumateClaim,
  xiaohuanxiong: xhxClaim,
  teleagent: taClaim,
  'qoder-cn': (s, o) => qoderClaim('qoder-cn', s, o),
  'qoder-intl': (s, o) => qoderClaim('qoder-intl', s, o),
}

export function isTokenPlatform(platform: string): boolean {
  return platform in STATUS_FNS
}

export async function getTokenStatus(platform: string, secret: string, opts?: TokenSecretOpts): Promise<CheckinStatus> {
  const fn = STATUS_FNS[platform]
  if (!fn) return { state: 'unknown', message: '未知平台', points: 0, streakDays: 0 }
  try {
    return await fn(secret, opts)
  } catch (e) {
    return { state: 'unknown', message: e instanceof Error ? e.message : '查询失败', points: 0, streakDays: 0 }
  }
}

export async function claimToken(platform: string, secret: string, opts?: TokenSecretOpts): Promise<ClaimResult> {
  const fn = CLAIM_FNS[platform]
  if (!fn) throw new Error('未知平台')
  return fn(secret, opts)
}
