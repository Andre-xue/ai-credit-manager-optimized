// ============================================================
// AI 助手三段选择器（分类 / 平台 / 模型）的级联分组纯逻辑（v0.1.496）。
// 第二段「平台」是对当前分类下选项的一层分组视图，不改变选项本身的
// 选择/存储语义：
// - 自有账户：每个账户自成一个平台，平台名 = 服务商简称（PROVIDER_MAP
//   shortName）；同分类里出现同名平台（同服务商多账户）时回退用账户
//   备注名区分，避免两行同名无法分辨。
// - 内置免费通道：按来源归「Zen」/「Kilo」平台；APIsFreeLLM 单独成平台。
// - 无来源标记的选项（防御兜底，正常构造路径不会产生）：归「免费通道」平台。
//   （v0.1.563 前此处是 WorkBuddy 云端免费清单，随云端路线摘除已无此来源。）
// - 本地 Ollama 模型：归「Ollama」平台。
// - 账号池平台（Marvis/AutoClaw/豆包，key 前缀 marvis:/autoclaw:/doubao:）：
//   各自成「X 账号池」平台（v0.1.667 修：此前无来源标记全落「免费通道」兜底组，
//   三家池模型混成一平台、账号池分类里冒出免费通道）。
// 第三段「模型」：自有账户平台下是该账户的引擎列表（在 AIView 里处理）；
// 其余平台下就是平台内的选项本身，展示名去掉标签里的来源后缀。
// ============================================================
import { PROVIDER_MAP } from '../data/providers'
import { UPSTREAM_LABEL, type UpstreamSource } from './upstreamFree'

export interface CascadeOptionLike {
  key: string
  label: string
  account?: { id: string; providerId: string; label: string } | null
  upstream?: UpstreamSource | undefined
  apisFree?: boolean | undefined
  localModel?: string | undefined
  wbpool?: string | undefined
}

export interface PlatformGroup<T extends CascadeOptionLike> {
  platformKey: string
  platformName: string
  options: T[]
}

/** 账号池平台（WorkBuddy 走 wbpool 标记，其余三家按 key 前缀识别，与 bucketOfOption 同口径） */
const POOL_PLATFORMS = [
  { prefix: 'marvis:', key: 'pool:marvis', name: 'Marvis 账号池', labelPrefix: 'Marvis · ' },
  { prefix: 'autoclaw:', key: 'pool:autoclaw', name: 'AutoClaw 账号池', labelPrefix: 'AutoClaw · ' },
  { prefix: 'doubao:', key: 'pool:doubao', name: '豆包账号池', labelPrefix: '豆包 · ' },
  { prefix: 'teleagent:', key: 'pool:teleagent', name: '天翼账号池', labelPrefix: '天翼 AI · ' },
  { prefix: 'minimax:', key: 'pool:minimax', name: 'MiniMax 账号池', labelPrefix: 'MiniMax · ' },
] as const
const poolPlatformOf = (key: string) => POOL_PLATFORMS.find(p => key.startsWith(p.prefix))

/** 选项所属平台的唯一键（同一平台的多个模型共享同一键） */
export function platformKeyOf(o: CascadeOptionLike): string {
  if (o.account) return `own:${o.account.id}`
  if (o.upstream) return `up:${o.upstream}`
  if (o.apisFree) return 'apisfree'
  if (o.localModel) return 'ollama'
  if (o.wbpool !== undefined) return 'wbpool'
  const pool = poolPlatformOf(o.key)
  if (pool) return pool.key
  return 'free'
}

/** 平台显示名：只给平台名，不带分类标签、不带模型名 */
export function platformNameOf(o: CascadeOptionLike): string {
  if (o.account) return PROVIDER_MAP[o.account.providerId]?.shortName ?? o.account.label
  if (o.upstream) return UPSTREAM_LABEL[o.upstream]
  if (o.apisFree) return 'APIsFreeLLM'
  if (o.localModel) return 'Ollama'
  if (o.wbpool !== undefined) return 'WorkBuddy 账号池'
  const pool = poolPlatformOf(o.key)
  if (pool) return pool.name
  return '免费通道'
}

/** 选项作为「模型」展示的名字：去掉标签里的来源后缀，只留模型名 */
export function modelNameOf(o: CascadeOptionLike): string {
  if (o.upstream) {
    const suffix = ` · ${UPSTREAM_LABEL[o.upstream]}`
    return o.label.endsWith(suffix) ? o.label.slice(0, -suffix.length) : o.label
  }
  if (o.apisFree) return o.label.split(' · ')[0]
  // 池模型标签带「平台 · 」前缀（AIView poolOptions），平台胶囊已标明平台，模型名去前缀
  const pool = poolPlatformOf(o.key)
  if (pool && o.label.startsWith(pool.labelPrefix)) return o.label.slice(pool.labelPrefix.length)
  return o.label
}

/** 模型名是否为「免费版」命名：以 -free 或 :free 结尾（不分大小写），如 deepseek-v4.1-flash-1017-free、nemotron-…:free（v0.1.513） */
export function isFreeModelName(name: string): boolean {
  const n = name.trim().toLowerCase()
  return n.endsWith('-free') || n.endsWith(':free')
}

/** 稳定分区：免费命名的排前面，组内保持原有相对顺序——只做组内重排，不打乱上游已排好的顺序（如探测排名）（v0.1.513） */
export function freeModelsFirst<T>(items: readonly T[], isFree: (item: T) => boolean): T[] {
  const free: T[] = []
  const rest: T[] = []
  for (const it of items) (isFree(it) ? free : rest).push(it)
  return [...free, ...rest]
}

/** 搜索过滤：按名字子串、不分大小写；查询为空时返回原列表副本（v0.1.513） */
export function filterModelsByQuery<T>(items: readonly T[], query: string, nameOf: (item: T) => string): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...items]
  return items.filter(it => nameOf(it).toLowerCase().includes(q))
}

export interface EngineRowsComposition<T> {
  rows: T[]
  /** 已选项不在 rows 里时单独钉顶的那一行（被搜索词/池过滤挡住时永远找得回来） */
  pinned?: T
  /** pinned 是被 poolFilter 挡在池外的已选项（如 MoMA 只显示免费通道时的已选合作模型），界面据此加注 */
  pinnedOutsidePool: boolean
}

/**
 * 自有账户第三段「引擎」列表的排序合成（v0.1.513 口径抽纯函数，v0.1.520 加池过滤）：
 * ① 池过滤先行（poolFilter，如 MoMA「只显示免费通道」只留自营）——已选项被过滤掉
 *    不静默消失，走 pinned 钉顶（499 定案：不许静默替用户换模型）；
 * ② 池内：探测不可用的只保留已选项（留原位）、其余不进主列表；
 * ③ 可用组内免费命名稳定置顶（保留探测名次），已选不可用项沉底；
 * ④ 搜索只过滤显示。
 */
export function composeEngineRows<T extends { id: string }>(args: {
  engines: readonly T[]
  selectedId: string
  query: string
  isBad: (e: T) => boolean
  isFree: (e: T) => boolean
  searchText: (e: T) => string
  poolFilter?: ((e: T) => boolean) | null
}): EngineRowsComposition<T> {
  const pool = args.poolFilter ? args.engines.filter(args.poolFilter) : [...args.engines]
  const visible = pool.filter(e => !args.isBad(e) || e.id === args.selectedId)
  const avail = visible.filter(e => !args.isBad(e))
  const badSelected = visible.filter(e => args.isBad(e))
  const ordered = [...freeModelsFirst(avail, args.isFree), ...badSelected]
  const rows = filterModelsByQuery(ordered, args.query, args.searchText)
  const pinned = args.selectedId && !rows.some(e => e.id === args.selectedId)
    ? args.engines.find(e => e.id === args.selectedId)
    : undefined
  return { rows, pinned, pinnedOutsidePool: !!pinned && !!args.poolFilter && !args.poolFilter(pinned) }
}

/** 把当前分类的选项按平台分组（保持选项与平台的首次出现顺序） */
export function groupOptionsByPlatform<T extends CascadeOptionLike>(options: readonly T[]): PlatformGroup<T>[] {
  const groups: PlatformGroup<T>[] = []
  const byKey = new Map<string, PlatformGroup<T>>()
  for (const o of options) {
    const key = platformKeyOf(o)
    let g = byKey.get(key)
    if (!g) {
      g = { platformKey: key, platformName: platformNameOf(o), options: [] }
      byKey.set(key, g)
      groups.push(g)
    }
    g.options.push(o)
  }
  // 同名平台消歧：仅自有账户平台之间同名（同服务商多账户）时，回退用账户备注名
  const nameCount = new Map<string, number>()
  for (const g of groups) nameCount.set(g.platformName, (nameCount.get(g.platformName) ?? 0) + 1)
  for (const g of groups) {
    const first = g.options[0]
    if (first?.account && (nameCount.get(g.platformName) ?? 0) > 1) {
      g.platformName = first.account.label
    }
  }
  return groups
}
