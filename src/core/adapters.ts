// 插件化数据源适配器。
// 合规约束：仅调用官方只读端点；不使用 Cookie / 会话令牌；不模拟登录；不执行领取动作。
// 桌面端（Tauri）走 Rust 代理以绕过 CORS，且端点在后端白名单校验，防止开放代理。
import { stripUrlParams, isNetworkErrorText, friendlyNetworkError } from './networkError'
import type { CreditUnit, DataSourceAdapter } from './types'
import { PROVIDER_MAP } from '../data/providers'
import {
  buildInferbaseAccountData, fetchInferbaseAccountData, INFERBASE_API_BASE,
  INFERBASE_FREE_LIMITS, type InferbaseAccountData,
} from './inferbase'

interface UsageResult {
  used: number
  total?: number
  unit: CreditUnit
  remaining?: number
  symbol?: string
  detail?: string
  label?: string
}

/** parse 的统一产物：用量型给 used/total；余额型给 remaining（并镜像 total=remaining, used=0） */
export interface ParsedUsage {
  used: number
  total?: number
  remaining?: number
  symbol?: string
  detail?: string
  label?: string
}

interface Endpoint {
  url: string
  unit?: CreditUnit
  parse: (json: any) => ParsedUsage
}

/** 接口通了但结构对不上时，带一截原始返回，方便用户截图反馈后适配 */
function shapeError(name: string, j: any): Error {
  return new Error(`${name}接口返回结构无法识别（${JSON.stringify(j)?.slice(0, 120) ?? ''}），请截图反馈以便适配`)
}

/** DeepSeek：GET /user/balance → balance_infos[0]（金额为字符串，currency CNY/USD） */
export function parseDeepseekBalance(j: any): ParsedUsage {
  const info = j?.balance_infos?.[0]
  const total = Number.parseFloat(info?.total_balance)
  if (!info || !Number.isFinite(total)) throw shapeError('DeepSeek 余额', j)
  const sym = info.currency === 'USD' ? '$' : '¥'
  const topped = Number.parseFloat(info.topped_up_balance)
  const granted = Number.parseFloat(info.granted_balance)
  const parts: string[] = []
  if (Number.isFinite(topped)) parts.push(`充值 ${sym}${topped}`)
  if (Number.isFinite(granted) && granted > 0) parts.push(`赠金 ${sym}${granted}`)
  return { used: 0, total, remaining: total, symbol: sym, detail: parts.join(' · ') || undefined }
}

/** Kimi/Moonshot：GET /v1/users/me/balance → data.available_balance（人民币） */
export function parseMoonshotBalance(j: any): ParsedUsage {
  const d = j?.data
  const avail = Number(d?.available_balance)
  if (!d || !Number.isFinite(avail)) throw shapeError('Kimi 余额', j)
  const voucher = Number(d?.voucher_balance)
  return {
    used: 0, total: avail, remaining: avail, symbol: '¥',
    detail: Number.isFinite(voucher) && voucher > 0 ? `含代金券 ¥${voucher}` : undefined,
  }
}

/**
 * 已实测确认官方未向普通 API Key 开放余额查询的平台（给出明确原因，避免用户对着 404 报错猜）。
 * GLM：2026-11-20 用真实 Key 实测 GET open.bigmodel.cn/api/paas/v4/balance 返回 404（该地址不存在）；
 * 此前「假 Key 得 401」只是网关鉴权过滤器先行拦截，并非端点存在。余额只能在智谱控制台看。
 * 硅基流动：余额接口 GET /v1/user/info 已于 2026-08-14 被官方下线（HTTP 410、code 20092），
 * 无替代的 API Key 余额接口（聊天/生图/视频调用不受影响），故 2026-11-28 起摘除自动查余额。
 */
export const NO_BALANCE_API_NOTE: Record<string, string> = {
  glm: '智谱 GLM 未向 API Key 开放余额查询接口，请在智谱控制台查看余额后手动录入额度',
  siliconflow: '硅基流动已于 2026 年 8 月下线余额查询接口，暂时无法自动获取余额，请到 cloud.siliconflow.cn 控制台查看，或手动录入',
  oneai: 'One AI API Key 无公开余额接口，请在官网控制台（oneaiapikey.com）查看余额与用量后手动录入额度；App 内仅有本机调用估算，不代表官方余额',
  anyapi: 'AnyAPI.ai 无公开余额接口，请在官网控制台（anyapi.ai）查看余额与用量后手动录入额度；App 内仅有本机调用估算，不代表官方余额',
  moma: '移动云 MoMA 无公开余额接口，请在 MoMA 控制台（ecloud.10086.cn）查看余额与用量后手动录入额度；App 内仅有本机调用估算，不代表官方余额',
  tokenrouter: 'TokenRouter 无公开余额接口，免费额度未公布，请在官网控制台（tokenrouter.com）查看余额与用量后手动录入额度；App 内仅有本机调用估算，不代表官方余额',
}

/** OpenRouter：GET /api/v1/auth/key → data{usage, limit}（美元；limit 为 null 表示无上限） */
export function parseOpenrouterKeyInfo(j: any): ParsedUsage {
  const d = j?.data
  if (!d) throw shapeError('OpenRouter 额度', j)
  const usage = Number(d.usage ?? 0)
  if (d.limit === null || d.limit === undefined) {
    return { used: usage, label: `已用 $${usage} · 该 Key 无额度上限` }
  }
  const limit = Number(d.limit)
  return { used: usage, total: limit, remaining: Math.max(0, limit - usage), symbol: '$', detail: `总额度 $${limit}` }
}

/**
 * Inferbase：余额（GET /credits）+ 用量（GET /usage）+ 交易（GET /credits/transactions），
 * 基址是完整形态 https://api.inferbase.ai/api/v1/inference（相对 /v1 这三个端点是 404）。
 * 余额进额度看板；用量聚合成明细（本月请求数、近 24h 请求/花费对照免费档每日托管限额）；
 * 任一可选部分失败都把真实原因拼进 detail，不静默吞掉。
 */
export function parseInferbaseBalance(data: InferbaseAccountData): ParsedUsage {
  const fmt = (n: number, d = 2) => n.toLocaleString('zh-CN', { maximumFractionDigits: d })
  const parts: string[] = []
  const { credits, usage, transactions } = data
  if (credits.availableUsd !== undefined && credits.availableUsd !== credits.balanceUsd) parts.push(`可用 $${fmt(credits.availableUsd)}`)
  if (credits.grantedUsd !== undefined && credits.grantedUsd > 0) parts.push(`赠送 $${fmt(credits.grantedUsd)}`)
  if (credits.purchasedUsd !== undefined && credits.purchasedUsd > 0) parts.push(`充值 $${fmt(credits.purchasedUsd)}`)
  if (credits.heldUsd !== undefined && credits.heldUsd > 0) parts.push(`冻结 $${fmt(credits.heldUsd)}`)
  if (usage) {
    if (usage.monthRequests !== undefined) {
      parts.push(`本月请求 ${usage.monthRequests} / ${INFERBASE_FREE_LIMITS.monthlyRequests.toLocaleString()} 次`)
    } else if (usage.rowsReturned > 0) {
      parts.push(`用量日志 ${usage.rowsReturned} 条`)
    }
    if (usage.last24hRequests !== undefined) {
      parts.push(`近 24h 请求 ${usage.last24hRequests} 次（托管上限 ${INFERBASE_FREE_LIMITS.dailyManagedRequests}/天）· 花费 $${fmt(usage.last24hCostUsd ?? 0, 4)}（托管额度 $${INFERBASE_FREE_LIMITS.dailyManagedCreditUsd}/天）`)
    }
    if (usage.failedRequests > 0) parts.push(`失败请求 ${usage.failedRequests} 次`)
  }
  if (transactions && transactions.count > 0) {
    parts.push(`交易 ${transactions.count} 条${transactions.latestText ? ` · 最近：${transactions.latestText}` : ''}`)
  }
  for (const e of data.partialErrors) parts.push(e)
  return {
    used: 0, total: credits.balanceUsd, remaining: credits.balanceUsd, symbol: '$',
    detail: parts.join(' · ') || undefined,
  }
}

/** 桌面组合 JSON（{credits, usage, transactions}）→ ParsedUsage（fetchUsage 的 inferbase 专用路径不经此处，留作端点表解析器） */
export function parseInferbaseCombined(j: any): ParsedUsage {
  return parseInferbaseBalance(buildInferbaseAccountData(j as any))
}

/** 官方只读用量/余额端点白名单（Web 直连；桌面端后端有对应白名单） */
const API_ENDPOINTS: Record<string, Endpoint> = {
  openai: {
    url: 'https://api.openai.com/v1/organization/usage/completions',
    parse: (j) => ({ used: j.total_usage ?? 0 }),
  },
  anthropic: {
    url: 'https://api.anthropic.com/v1/usage',
    parse: (j) => ({ used: j.data?.reduce((s: number, d: any) => s + (d.input_tokens || 0) + (d.output_tokens || 0), 0) ?? 0 }),
  },
  deepseek: { url: 'https://api.deepseek.com/user/balance', unit: 'currency', parse: parseDeepseekBalance },
  kim: { url: 'https://api.moonshot.cn/v1/users/me/balance', unit: 'currency', parse: parseMoonshotBalance },
  openrouter: { url: 'https://openrouter.ai/api/v1/auth/key', unit: 'currency', parse: parseOpenrouterKeyInfo },
  // url 仅作端点登记（supported 判定）：实际拉取走 fetchInferbaseAccountData 的三端点组合
  inferbase: { url: INFERBASE_API_BASE, unit: 'currency', parse: parseInferbaseCombined },
}

/**
 * 选择器去重：同一物理 Key（同平台 + 同密钥指纹）被重复添加时只保留第一条。
 * 无指纹的条目按自身 id 区分，永不误伤不同账户。
 */
export function dedupeSameKeyAccounts<T extends { id: string; providerId: string; keyFingerprint?: string }>(list: T[]): T[] {
  const seen = new Set<string>()
  return list.filter(a => {
    const k = a.keyFingerprint ? `${a.providerId}|${a.keyFingerprint}` : `id|${a.id}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/**
 * 把未知异常转成可读文案。Tauri 命令失败时 invoke 以「纯字符串」reject，
 * e.message 取不到会把真实原因吞掉只剩兜底文案（实测踩坑），这里统一兼容。
 */
export function errorText(e: unknown, fallback: string): string {
  const raw = typeof e === 'string' && e.trim() ? e
    : e instanceof Error && e.message ? e.message
    : typeof (e as { message?: unknown })?.message === 'string' ? (e as { message: string }).message : ''
  if (!raw) return fallback
  // 719：展示层兜底——网络原文人话化，其余只剥 URL 参数不糊脸
  return isNetworkErrorText(raw) ? friendlyNetworkError(raw) : stripUrlParams(raw)
}

/** 把 fetchUsage 的结果格式化成一行可读文案（添加账户弹窗 / Key 列表刷新共用） */
export function formatUsageBalance(r: UsageResult): string {
  if (r.label) return r.label
  if (r.remaining !== undefined) {
    const sym = r.symbol ?? '¥'
    const num = r.remaining.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
    return `剩余 ${sym}${num}${r.detail ? ` · ${r.detail}` : ''}`
  }
  return `剩余 ${Math.max(0, (r.total ?? r.used) - r.used).toLocaleString()} ${r.unit}`
}

/** 检测是否运行在 Tauri 桌面端 */
function inTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/** 调用 Tauri 后端代理命令（动态读取，Web 端不会执行） */
async function tauriProxyUsage(providerId: string, apiKey: string): Promise<any> {
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string, args: Record<string, unknown>) => Promise<any> } }
  if (!w.__TAURI_INTERNALS__?.invoke) throw new Error('桌面端代理不可用，请升级应用')
  return w.__TAURI_INTERNALS__.invoke('proxy_usage', { provider: providerId, apiKey })
}

export function getAdapter(providerId: string): DataSourceAdapter {
  const p = PROVIDER_MAP[providerId]
  const endpoint = API_ENDPOINTS[providerId]
  return {
    providerId,
    mode: p?.modes[0] ?? 'manual',
    // 能否查余额只看是否有官方端点：平台目录的 modes 是「用量录入方式」标记（多为 manual），不能拿来当余额接口的开关
    supported: !!endpoint,
    usageUrl: p?.usageUrl ?? p?.officialUrl ?? '#',
    async fetchUsage(apiKey: string): Promise<UsageResult> {
      if (!endpoint) throw new Error(NO_BALANCE_API_NOTE[providerId] ?? `${p?.name ?? providerId} 无公开只读用量 API，请到官方页面查看后手动录入`)
      if (providerId === 'inferbase') {
        // 三端点组合拉取（桌面走 Rust 组合分支、手机走原生层、网页直连），错误带状态归类原文
        try {
          return { ...parseInferbaseBalance(await fetchInferbaseAccountData(apiKey)), unit: 'currency' }
        } catch (e) {
          throw new Error(errorText(e, 'Inferbase 余额查询失败'))
        }
      }

      let data: any
      if (inTauri()) {
        // 桌面端：由 Rust 后端请求官方端点，无 CORS 限制
        data = await tauriProxyUsage(providerId, apiKey)
      } else {
        // Web/手机端：直连官方接口（手机走原生网络层；Web 可能因 CORS 失败）
        const res = await fetch(endpoint.url, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        })
        if (!res.ok) {
          const snippet = (await res.text().catch(() => '')).slice(0, 140)
          throw new Error(`官方接口返回 ${res.status}${snippet ? `：${snippet}` : ''}。请确认 Key 正确；Web 端受 CORS 限制时建议使用桌面端或手动录入`)
        }
        data = await res.json()
      }
      const parsed = endpoint.parse(data)
      return { ...parsed, unit: endpoint.unit ?? 'token' }
    },
  }
}

export function listApiProviders(): string[] {
  return Object.keys(API_ENDPOINTS)
}

export function isDesktopProxyAvailable(): boolean {
  return inTauri()
}
