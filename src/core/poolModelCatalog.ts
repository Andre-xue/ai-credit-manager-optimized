import { poolModels, WB_FALLBACK_MODELS, listPoolMeta } from './wbPool'
import { MARVIS_MODELS, fetchMarvisCatalogModels, listMarvisAccounts } from './marvis'
import { AUTOCLAW_MODELS, fetchAutoclawCatalogModels, listAutoclawAccounts } from './autoclaw'
import { DOUBAO_MODELS, fetchDoubaoCatalogModels, listDoubaoAccounts } from './doubaoPool'
import {
  fetchTeleagentModels, fetchLingxiModels, fetchDumateModels,
  fetchXiaohuanxiongModels, fetchQoderModels, fetchMinimaxModels,
} from './platformModelFetch'
import { listTokenMeta } from './tokenPool'
import { listMmMeta } from './mmPool'

/**
 * 账号池模型目录自动获取（v0.1.654，Ethan 2026-12-15 拍板）：
 * 每平台打开自动拉、缓存一天、拉不到回落写死清单、平台设置「刷新模型」手动拉；
 * 拉到的清单进 AI 助手同步更新（POOL_MODELS_EVENT 广播）。
 * 接口口径（回 xdpool 克隆核对）：
 * - WorkBuddy：既有目录接口 /console/enterprises/personal/models（poolModels）
 * - AutoClaw：GET /autoclaw-proxy/proxy/autoclaw-model-config（xdpool autoclawCatalog）
 * - 豆包：无目录接口，菜单内嵌在 /chat/ 页 modeSelectData（xdpool doubao-menu）
 * - Marvis：无目录接口（网关 /v1/models 实测 404），八槽位写死并明示原因。
 * - 天翼：无公开目录接口（需桌面客户端签名），官方清单写死并明示原因。
 * - MiniMax：官方 api.minimax.cn/v1/models，拉不到读官方文档模型列表页。
 */

export type PoolCatalogPlatform =
  | 'workbuddy' | 'marvis' | 'autoclaw' | 'doubao'
  | 'teleagent' | 'lingxi' | 'dumate' | 'xiaohuanxiong'
  | 'qoder-cn' | 'qoder-intl' | 'minimax'
export const POOL_CATALOG_PLATFORMS: PoolCatalogPlatform[] = [
  'workbuddy', 'marvis', 'autoclaw', 'doubao',
  'teleagent', 'lingxi', 'dumate', 'xiaohuanxiong', 'qoder-cn', 'qoder-intl', 'minimax',
]
/** 有聊天路由进 AI 助手的池平台（其余平台目录只在平台详情展示/选默认，不造假发送入口） */
export const POOL_CHAT_PLATFORMS: PoolCatalogPlatform[] = ['workbuddy', 'marvis', 'autoclaw', 'doubao', 'teleagent', 'minimax']

export interface PoolCatalogModel { id: string; name: string; note?: string; desc?: string }
export interface PoolCatalogResult {
  models: PoolCatalogModel[]
  /** live=本次/缓存的真目录；fallback=写死清单（拉不到或池空） */
  source: 'live' | 'fallback'
  /** 真目录拉取时间（fallback 为 0） */
  fetchedAt: number
  /** 写死清单的更新时间（fallback 时明示，不假装实时） */
  fallbackAt: string
  error?: string
}

export const POOL_MODELS_EVENT = 'acm-pool-models'
export const POOL_MODELS_TTL_MS = 24 * 60 * 60 * 1000
const CACHE_PREFIX = 'acm.poolModels.v1.'

/** 写死清单更新时间（拉不到时界面明示「写死清单 · 日期」） */
export const POOL_FALLBACK_AT: Record<PoolCatalogPlatform, string> = {
  workbuddy: '2026-12-15', marvis: '2026-12-15', autoclaw: '2026-12-15', doubao: '2026-12-15',
  teleagent: '2026-12-15', lingxi: '2026-11-30', dumate: '2026-12-03',
  xiaohuanxiong: '2026-09-16', 'qoder-cn': '2026-12-15', 'qoder-intl': '2026-12-15',
  minimax: '2026-12-15',
}

export function poolCatalogFallback(platform: PoolCatalogPlatform): PoolCatalogModel[] {
  switch (platform) {
    case 'workbuddy': return WB_FALLBACK_MODELS.map(m => ({ id: m.id, name: m.name, note: m.credits || undefined }))
    case 'marvis': return MARVIS_MODELS.map(m => ({ id: m.id, name: m.name, note: m.context || undefined }))
    case 'autoclaw': return AUTOCLAW_MODELS.map(m => ({ id: m.id, name: m.name, note: m.free ? '免费' : undefined }))
    case 'doubao': return DOUBAO_MODELS.map(m => ({ id: m.id, name: m.name, note: m.rate || undefined }))
    // 天翼：Ethan 2026-12-15 官方清单（智能/旗舰/极速倍率 + Xing 限免 + Qwen/Kimi）
    // + 桌面端实测的轻量/轻速（dsh-connect-teleagent）
    case 'teleagent': return [
      { id: 'chat-pro', name: '智能', note: '≈0.6×' },
      { id: 'chat-flagship', name: '旗舰', note: '≈1.0×' },
      { id: 'chat-flash', name: '极速', note: '≈0.2×' },
      { id: 'Xing4.1-Preview', name: 'Xing4.1-Preview', note: '限时免费' },
      { id: 'Qwen4-Max', name: 'Qwen4-Max', note: '≈2.1×' },
      { id: 'Kimi K3.1 Pro', name: 'Kimi K3.1 Pro', note: '≈4.3×' },
      { id: 'chat-lite', name: '轻量', note: '0.5×' },
      { id: 'chat-nano', name: '轻速', note: '0.1×' },
    ]
    // 灵犀：plans 目录实测 14 模型（dsh-plugin-lingxi 2026-11-30）
    case 'lingxi': return [
      { id: 'deepseek-v4.1-flash', name: 'deepseek-v4.1-flash', note: '≈0.12×' },
      { id: 'deepseek-v4-pro-0813', name: 'deepseek-v4-pro-0813', note: '0.40×' },
      { id: 'qwen3.8_flash', name: 'qwen3.8_flash', note: '≈0.08×' },
      { id: 'qwen4_max', name: 'qwen4_max', note: '0.65×' },
      { id: 'mimo-v2.6-pro', name: 'mimo-v2.6-pro', note: '0.10×' },
      { id: 'GLM-5.4', name: 'GLM-5.4', note: '≈0.75×' },
      { id: 'GLM-5.3-Flash', name: 'GLM-5.3-Flash', note: '≈0.11×' },
      { id: 'GLM-5.3', name: 'GLM-5.3', note: '≈0.75×' },
      { id: 'minimax_m3', name: 'minimax_m3', note: '0.20×' },
      { id: 'doubao_seed_2_1_pro_260628', name: 'doubao_seed_2_1_pro', note: '≈0.50×' },
      { id: 'kimi-k3', name: 'kimi-k3', note: '1.60×' },
      { id: 'kimi-k3.1-pro', name: 'kimi-k3.1-pro', note: '≈1.10×' },
      { id: 'hy4', name: 'hy4', note: '0.40×' },
      { id: 'hy4-flash', name: 'hy4-flash', note: '0.04×' },
    ]
    // DuMate：网关目录实测快照（magpie-dumate-plus 2026-12-03）
    case 'dumate': return [
      'deepseek-v41-flash', 'deepseek-v4-pro', 'deepseek-v4-flash-0731',
      'glm-53', 'glm-53-flash', 'kimi-k3', 'kimi-k31',
      'qwen3.8-max', 'qwen38-flash', 'qwen3.5-397b-a17b',
      'doubao-seed-2-0-pro', 'ernie-4.5-turbo-vl-32k', 'model-text',
    ].map(id => ({ id, name: id }))
    // 小浣熊：model_catalog 真机复核（dsh-raccoon-connect 2026-09-16）
    case 'xiaohuanxiong': return [
      { id: 'sn-sensenova-6-8-flash-lite', name: 'SenseNova-6.8-Flash-Lite', note: '限时免费' },
      { id: 'sn-glm-5-3', name: 'GLM-5-3', note: '0.75×' },
      { id: 'sn-kimi-k3', name: 'Kimi-K3', note: '1×' },
      { id: 'sn-glm-5-3-flash', name: 'GLM-5-3-Flash', note: '0.1×' },
      { id: 'sn-deepseek-v4-pro', name: 'DeepSeek-V4-Pro-0813', note: '0.5×' },
    ]
    // Qoder：官方文档模型选择器表（2026-12-15 核对，国内/国际同表、国际多档位）
    case 'qoder-cn': return [
      { id: 'Auto', name: 'Auto', note: '0.3×' },
      { id: 'Fast', name: 'Fast（快速）', note: '0.6×' },
      { id: 'Qwen4-Max', name: 'Qwen4-Max', note: '0.4×' },
      { id: 'Qwen3.8-Max', name: 'Qwen3.8-Max', note: '0.5×' },
      { id: 'Qwen3.8-Flash', name: 'Qwen3.8-Flash', note: '0.1×' },
      { id: 'DeepSeek-V4-Pro', name: 'DeepSeek-V4-Pro', note: '0.5×' },
      { id: 'DeepSeek-Flash', name: 'DeepSeek-Flash', note: '0.1×' },
      { id: 'GLM-5.3', name: 'GLM-5.3', note: '0.8×' },
      { id: 'GLM-5.3-Flash', name: 'GLM-5.3-Flash', note: '0.1×' },
      { id: 'Kimi-K3.1-Pro', name: 'Kimi-K3.1-Pro', note: '1.0×' },
      { id: 'Kimi-K2.8-Preview', name: 'Kimi-K2.8-Preview', note: '0.8×' },
      { id: 'Step-5-Preview', name: 'Step-5-Preview', note: '0.3×' },
      { id: 'MiniMax-M3.1-Flash', name: 'MiniMax-M3.1-Flash', note: '0.1×' },
    ]
    case 'qoder-intl': return [
      { id: 'Auto', name: 'Auto', note: '≈0.3×' },
      { id: 'Ultimate', name: '极致（Ultimate）', note: '≈2.0×' },
      { id: 'Fast', name: '快速（Fast）', note: '≈0.6×' },
      { id: 'Efficient', name: '经济（Efficient）', note: '限时免费' },
      { id: 'Qwen4-Max', name: 'Qwen4-Max', note: '0.4×' },
      { id: 'Qwen3.8-Max', name: 'Qwen3.8-Max', note: '0.5×' },
      { id: 'Qwen3.8-Flash', name: 'Qwen3.8-Flash', note: '0.1×' },
      { id: 'DeepSeek-V4-Pro', name: 'DeepSeek-V4-Pro', note: '0.5×' },
      { id: 'DeepSeek-Flash', name: 'DeepSeek-Flash', note: '0.1×' },
      { id: 'GLM-5.3', name: 'GLM-5.3', note: '0.8×' },
      { id: 'GLM-5.3-Flash', name: 'GLM-5.3-Flash', note: '0.1×' },
      { id: 'Kimi-K3.1-Pro', name: 'Kimi-K3.1-Pro', note: '1.0×' },
      { id: 'Kimi-K2.8-Preview', name: 'Kimi-K2.8-Preview', note: '0.8×' },
      { id: 'MiniMax-M3.1-Flash', name: 'MiniMax-M3.1-Flash', note: '0.1×' },
    ]
    // MiniMax：官方文档语言模型节（2026-12-15 核，M2.5/M2.7 已下线删除）
    case 'minimax': return [
      { id: 'MiniMax-M4', name: 'MiniMax M4' },
      { id: 'MiniMax-M4-Highspeed', name: 'MiniMax M4-Highspeed' },
      { id: 'MiniMax-M3.1-Flash', name: 'MiniMax M3.1-Flash' },
      { id: 'MiniMax-M3', name: 'MiniMax M3' },
      { id: 'DeepSeek-Flash', name: 'DeepSeek-Flash' },
    ]
  }
}

export function poolCatalogHasAccounts(platform: PoolCatalogPlatform): boolean {
  switch (platform) {
    case 'workbuddy': return listPoolMeta().length > 0
    case 'marvis': return listMarvisAccounts().length > 0
    case 'autoclaw': return listAutoclawAccounts().length > 0
    case 'doubao': return listDoubaoAccounts().length > 0
    case 'minimax': return listMmMeta().length > 0
    default: return listTokenMeta(platform).length > 0
  }
}

interface CacheEntry { at: number; models: PoolCatalogModel[] }
function readCache(platform: PoolCatalogPlatform): CacheEntry | null {
  try {
    const v = JSON.parse(localStorage.getItem(CACHE_PREFIX + platform) ?? 'null') as CacheEntry | null
    if (!v || typeof v.at !== 'number' || !Array.isArray(v.models) || !v.models.length) return null
    return v
  } catch { return null }
}
function writeCache(platform: PoolCatalogPlatform, models: PoolCatalogModel[], at: number): void {
  try { localStorage.setItem(CACHE_PREFIX + platform, JSON.stringify({ at, models })) } catch { /* 忽略 */ }
}

/** 同步读当前清单：一天内缓存优先，否则写死清单（助手首屏不等网络） */
export function currentPoolModels(platform: PoolCatalogPlatform, now = Date.now()): PoolCatalogResult {
  const cache = readCache(platform)
  if (cache && now - cache.at < POOL_MODELS_TTL_MS) {
    return { models: cache.models, source: 'live', fetchedAt: cache.at, fallbackAt: POOL_FALLBACK_AT[platform] }
  }
  return { models: poolCatalogFallback(platform), source: 'fallback', fetchedAt: 0, fallbackAt: POOL_FALLBACK_AT[platform] }
}

async function fetchLive(platform: PoolCatalogPlatform, sessionPwd?: string): Promise<PoolCatalogModel[]> {
  switch (platform) {
    case 'workbuddy': {
      const ms = await poolModels(sessionPwd, true)
      if (!ms.length) throw new Error('WorkBuddy 模型目录没拉到')
      return ms.map(m => ({ id: m.id, name: m.name, note: m.credits || undefined }))
    }
    case 'marvis': return (await fetchMarvisCatalogModels()).map(m => ({ id: m.id, name: m.name, note: m.context || undefined }))
    case 'autoclaw': return (await fetchAutoclawCatalogModels()).map(m => ({ id: m.id, name: m.name, note: m.free ? '免费' : undefined }))
    case 'doubao': return (await fetchDoubaoCatalogModels()).map(m => ({ id: m.id, name: m.name, note: m.rate || undefined }))
    case 'teleagent': return fetchTeleagentModels()
    case 'lingxi': return fetchLingxiModels()
    case 'dumate': return fetchDumateModels()
    case 'xiaohuanxiong': return fetchXiaohuanxiongModels()
    case 'qoder-cn': return fetchQoderModels('qoder-cn')
    case 'qoder-intl': return fetchQoderModels('qoder-intl')
    case 'minimax': return fetchMinimaxModels(sessionPwd)
  }
}

const inflight = new Map<PoolCatalogPlatform, Promise<PoolCatalogResult>>()

/**
 * 打开平台/助手时调用：缓存一天内直接用；过期或 force（手动「刷新模型」）才拉。
 * 拉不到不覆盖旧缓存：有旧缓存用旧缓存（标 error），没有才回落写死清单。
 */
export function refreshPoolModels(
  platform: PoolCatalogPlatform,
  opts: { force?: boolean; sessionPwd?: string; now?: number } = {},
): Promise<PoolCatalogResult> {
  const now = opts.now ?? Date.now()
  const cache = readCache(platform)
  if (!opts.force && cache && now - cache.at < POOL_MODELS_TTL_MS) {
    return Promise.resolve({ models: cache.models, source: 'live', fetchedAt: cache.at, fallbackAt: POOL_FALLBACK_AT[platform] })
  }
  if (!poolCatalogHasAccounts(platform)) {
    return Promise.resolve({ models: poolCatalogFallback(platform), source: 'fallback', fetchedAt: 0, fallbackAt: POOL_FALLBACK_AT[platform], error: '账号池是空的' })
  }
  const pending = inflight.get(platform)
  if (pending && !opts.force) return pending
  const task: Promise<PoolCatalogResult> = (async (): Promise<PoolCatalogResult> => {
    try {
      const models = await fetchLive(platform, opts.sessionPwd)
      const at = Date.now()
      writeCache(platform, models, at)
      try {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent(POOL_MODELS_EVENT, { detail: { platform } }))
        }
      } catch { /* 忽略 */ }
      return { models, source: 'live', fetchedAt: at, fallbackAt: POOL_FALLBACK_AT[platform] }
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      if (cache) return { models: cache.models, source: 'live', fetchedAt: cache.at, fallbackAt: POOL_FALLBACK_AT[platform], error }
      return { models: poolCatalogFallback(platform), source: 'fallback', fetchedAt: 0, fallbackAt: POOL_FALLBACK_AT[platform], error }
    } finally {
      inflight.delete(platform)
    }
  })()
  inflight.set(platform, task)
  return task
}
