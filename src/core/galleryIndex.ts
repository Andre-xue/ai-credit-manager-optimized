import type { Account } from './types'
import { decryptSecret } from './crypto'
import { callChat } from './providerCall'
import { chatUpstream } from './upstreamFree'
import { classifyModelPurpose } from './modelPurpose'
import type { FreeAiOption } from './freeAi'
import type { WorkshopRoute } from './workshopChat'
import { PROVIDER_MAP } from '../data/providers'
import { classifyModelFunction } from './modelFunctions'

/**
 * AI 图库索引（v0.1.343）：用看图模型给每张图片/每个视频首帧生成中文描述+标签，
 * 存本机 IndexedDB（acm-gallery-db/captions，按路径+mtime 失效），搜索时按描述命中。
 * 打标走工坊同款路线（上游免费/自有账户），但只收看图模型；云端免费路线暂不走（其多模态通道未验）。
 */
export interface CaptionRec { path: string; mtime: number; text: string; model: string; at: number }

const DB_NAME = 'acm-gallery-db'
const STORE = 'captions'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'path' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export async function loadCaptions(): Promise<Map<string, CaptionRec>> {
  const map = new Map<string, CaptionRec>()
  try {
    const db = await openDb()
    const all = await new Promise<CaptionRec[]>((resolve, reject) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll()
      req.onsuccess = () => resolve((req.result as CaptionRec[]) ?? [])
      req.onerror = () => reject(req.error)
    })
    for (const r of all) if (r && r.path) map.set(r.path, r)
  } catch { /* 索引库不可用时按未索引处理 */ }
  return map
}

export async function saveCaption(rec: CaptionRec): Promise<void> {
  try {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(STORE, 'readwrite').objectStore(STORE).put(rec)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  } catch { /* 保存失败不阻塞索引流程 */ }
}

/** 模型是否能看图（v0.1.527 口径改版）：消费功能分类（core/modelFunctions）
 * 与探测中心实测，不再另起一套判断——
 * - 探测实测 visionOk 最高优先：与分类冲突时以实测为准（调用方传入）；
 * - 分类判为「文本（视图）」→ 能看图；判为嵌入/重排 → 永远不能（v0.1.393
 *   历史结论：Qwen3-VL-Embedding/Reranker 只出向量/排序、不出文字描述，
 *   选了也索引不了，菜单里直接不列——分类规则已按此结论把它们归到
 *   嵌入/重排组，这里再兜一层）；
 * - 其余保留历史实测名单兜底（gpt-4o/claude/gemini 等多模态聊天模型功能组
 *   是「文本（文字）」但确实能看图，历史结论不推翻）。 */
export function isVisionModelId(id: string, probeVisionOk?: boolean): boolean {
  if (probeVisionOk !== undefined) return probeVisionOk
  const fn = classifyModelFunction(undefined, id).fn
  if (fn === 'embedding' || fn === 'rerank') return false
  if (fn === 'vision') return true
  if (classifyModelPurpose(id).tags.includes('看图')) return true
  return /gpt-4o|gpt-5|claude|gemini|internvl|llava|minicpm-v|glm-4v|qwen[^ ]*vl|step-1v|moonshot[^ ]*vision/i.test(id)
}

/** 视觉能力的来源标注（v0.1.540）：菜单里如实标注每个候选模型的看图能力是
 * 怎么判出来的——真读图实测 / 分类名录 / 模型名规则 / 手动改类。
 * 不是看图模型返回 null。口径与 isVisionModelId 完全一致（同一判定链）。 */
export type VisionSource = '实测' | '名录' | '规则' | '手动'
export function visionSourceOf(id: string, probeVisionOk?: boolean): VisionSource | null {
  if (!isVisionModelId(id, probeVisionOk)) return null
  if (probeVisionOk === true) return '实测'
  const v = classifyModelFunction(undefined, id)
  if (v.fn === 'vision') return v.source === '实测' ? '实测' : v.source
  // 分类没判视觉、靠历史名单/正则兜底命中的，一律记「规则」
  return '规则'
}

const TAG_PROMPT = '请用中文描述这张图片（视频取的是首帧）：第一行写一句不超过30字的画面描述；第二行以「标签：」开头，写 5-8 个便于检索的关键词（空格分隔），覆盖人物、场景、物体、颜色、氛围。只输出这两行，不要解释。'

/** 给一张图（data URL）打标，返回描述+标签文本 */
/** 模型 id 归一化键（v0.1.540）：同一模型在不同来源写法不同——带/不带命名空间
 * 前缀（Qwen/Qwen3-VL-… 与 Qwen3-VL-…）、免费聚合的 -free/:free 后缀、大小写。
 * 去重与「是否已配置」判定都按归一化键比，避免同模型因写法差异重复出现。 */
export function normModelKey(id: string): string {
  let s = (id ?? '').trim().toLowerCase()
  s = s.split('/').pop() ?? s
  s = s.replace(/[:_-]free$/, '')
  return s
}

/** 自有账户下「能看图」的模型逐个列成路线（v0.1.354）：账户本身配置的模型（acct.label）
 * 已由基础路线覆盖，这里只补同一账户还能调的其他看图模型。
 * v0.1.393：接口返回的模型 id 可能重复，且账户配置的模型就是 label 本身
 * （旧比较 m !== acct.label 永远为真、拦不住），这里按 id 去重并排除已配置的。
 * v0.1.540：已配置判定加归一化键——label 里是短名、接口返回带命名空间全名时
 * （如 label=Qwen3-VL-8B-Instruct 而目录返回 Qwen/Qwen3-VL-8B-Instruct），
 * 旧 endsWith 比对拦不住、配置模型会被枚举再列一遍，与基础路线同屏重复。 */
export function accountVisionRoutes(acct: Account, models: string[], probeVisionOf?: (modelId: string) => boolean | undefined): WorkshopRoute[] {
  const providerName = PROVIDER_MAP[acct.providerId]?.name ?? acct.providerId
  const labelSegs = new Set(acct.label.split('·').map(t => normModelKey(t)).filter(Boolean))
  const isConfigured = (m: string) => acct.label === m || acct.label.endsWith(`· ${m}`) || labelSegs.has(normModelKey(m))
  const seen = new Set<string>()
  const out: WorkshopRoute[] = []
  for (const m of models) {
    if (seen.has(m) || isConfigured(m) || !isVisionModelId(m, probeVisionOf?.(m))) continue
    seen.add(m)
    out.push({ kind: 'account' as const, key: `acct:${acct.id}:${m}`, label: `自有 · ${providerName} · ${m}`, accountId: acct.id, modelId: m })
  }
  return out
}

/** 路线身份（v0.1.540）：菜单去重按「模型身份」而不是 label 文案——
 * 同一模型经基础路线与逐账户枚举两路到达时 label 格式不同（基础路线是账户
 * 原始 label、枚举是「自有 · 平台 · 模型」），旧版按 label 判重拦不住；
 * 同一平台被加成多个账户（共用一把 Key 的生图/视频/聊天三条目）时，每个账户
 * 各贡献一份同名枚举路线，身份相同只留一行；免费模型经 Zen/Kilo 两条聚合
 * 通道到达时 id 写法不同，按归一化键判同。 */
export function visionRouteIdentity(route: WorkshopRoute, freeOptions: FreeAiOption[] = []): string {
  if (route.kind === 'wbpool') return 'wbpool'
  if (route.kind === 'free') return `free:${normModelKey(visionRouteModelId(route, freeOptions))}`
  const mid = route.modelId ?? route.engine ?? (route.label.split('·').pop()?.trim() ?? route.label)
  // 枚举路线 label 固定为「自有 · 平台名 · 模型」：取平台名作跨账户判同的依据；
  // 其他形态的 label（基础路线）按账户自身判，避免误并不同账户的同名模型。
  const parts = route.label.split('·').map(t => t.trim())
  const scope = parts.length >= 3 && parts[0] === '自有' ? `prov:${parts[1]}` : `acct:${route.accountId}`
  return `${scope}:${normModelKey(mid)}`
}

/** 路线去重（v0.1.393 按 label；v0.1.540 改按模型身份，见 visionRouteIdentity）。 */
export function dedupeVisionRoutes(routes: WorkshopRoute[], freeOptions: FreeAiOption[] = []): WorkshopRoute[] {
  const seen = new Set<string>()
  return routes.filter(r => {
    const id = visionRouteIdentity(r, freeOptions)
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

/** 看图模型一句话简介（v0.1.393，文案与 Ethan 确认过）：按模型 id 关键词匹配；
 * 未知的新模型给通用文案，不留空。顺序有讲究：Thinking 版先于具体型号匹配，
 * 因为 Thinking 版的简介是不推荐、与型号无关。 */
export function describeVisionModel(modelId: string): string {
  const id = modelId.toLowerCase()
  if (/embedding/i.test(id)) return '只把图文转成向量，不出文字，不能索引'
  if (/rerank/i.test(id)) return '只给图文相关性打分排序，不出文字，不能索引'
  if (/paddleocr/i.test(id)) return '百度飞桨模型，专长认图里的文字，描述场景比较干'
  if (/nemotron/i.test(id)) return '英伟达轻量多模态小模型，免费、快，但能力一般，免费档易限速'
  if (/thinking/i.test(id)) return '回答前先推理，慢、费 token，贴标签用不上'
  if (/captioner/i.test(id)) return '专门写图注的版本，最对口，描述最贴合图片内容'
  if (/qwen3-vl-8b-instruct/i.test(id)) return '通义 8B 视觉模型，轻快便宜，描述够用，性价比最高'
  if (/qwen3-vl-32b-instruct/i.test(id)) return '通义 32B 视觉模型，看图描述能力强，质量好，速度中等'
  if (/qwen3-vl-30b-a3b-instruct/i.test(id)) return '30B 混合专家模型，质量接近 32B 但更快更便宜'
  if (/qwen3-omni-30b-a3b-instruct/i.test(id)) return '通义全模态模型，文字图片音频视频都能处理，描述能力强'
  if (/qwen[^ ]*vl|qwen[^ ]*omni/i.test(id)) return '通义视觉模型，可看图描述'
  return '视觉模型，可看图描述'
}

/** 取路线对应的模型 id（简介用）：免费路线查 freeOptions；自有账户用
 * modelId/engine；基础路线没有 modelId 时从 label 文本里匹配（label 含模型 id）。 */
export function visionRouteModelId(route: WorkshopRoute, freeOptions: FreeAiOption[]): string {
  if (route.kind === 'free') return freeOptions.find(o => `free:${o.key}` === route.key)?.modelId ?? route.label
  if (route.kind === 'wbpool') return route.label
  return route.modelId ?? route.engine ?? route.label
}

export async function visionTagImage(params: {
  route: WorkshopRoute
  freeOptions: FreeAiOption[]
  accounts: Account[]
  sessionPwd: string
  imageDataUrl: string
}): Promise<string> {
  const { route, freeOptions, accounts, sessionPwd, imageDataUrl } = params
  const messages = [
    { role: 'system', content: '你是图片标注助手，只输出描述与标签。' },
    {
      role: 'user',
      content: [
        { type: 'text', text: TAG_PROMPT },
        { type: 'image_url', image_url: { url: imageDataUrl } },
      ],
    },
  ] as unknown as { role: string; content: string }[]

  if (route.kind === 'free') {
    const opt = freeOptions.find(o => `free:${o.key}` === route.key)
    if (!opt) throw new Error('所选免费模型已不可用，请换一个')
    if (opt.source === 'cloud') throw new Error('云端免费模型暂不支持看图打标，请换带看图能力的免费模型或自有账户')
    if (opt.source === 'apisfree') throw new Error('APIsFreeLLM 是纯文本通道，不支持看图打标，请换带看图能力的免费模型或自有账户')
    const text = await chatUpstream(opt.source, opt.modelId, messages)
    if (!text.trim()) throw new Error('模型没有返回描述')
    return text.trim()
  }
  if (route.kind === 'wbpool') throw new Error('账号池暂不支持看图打标，请选免费看图模型或自有账户')
  const acct = accounts.find(a => a.id === route.accountId)
  if (!acct) throw new Error('所选账户不存在')
  if (!sessionPwd) throw new Error('保险箱未解锁，无法使用自有账户（可改用免费模型）')
  if (!acct.encryptedKey) throw new Error('该账户没有保存的密钥')
  const key = await decryptSecret(acct.encryptedKey, sessionPwd)
  const r = await callChat(acct, key, messages, route.modelId ?? route.engine)
  if (!r.ok) throw new Error(r.error || r.text || '调用失败')
  return r.text.trim()
}

/** 索引失败记录（v0.1.540）：单张失败的原因要常驻在图库页（失败汇总区），
 * 不能只靠一闪而过的 toast。本机 localStorage 存最近 200 条，按 path 判重。 */
export interface IndexFailRec { path: string; name: string; reason: string; at: number }
const INDEX_FAILS_KEY = 'acm.gallery.indexFails.v1'
export const INDEX_FAILS_LIMIT = 200

export function loadIndexFails(): IndexFailRec[] {
  try {
    const v = JSON.parse(localStorage.getItem(INDEX_FAILS_KEY) ?? '[]') as unknown
    if (!Array.isArray(v)) return []
    return v.filter((r): r is IndexFailRec => !!r && typeof r === 'object'
      && typeof (r as IndexFailRec).path === 'string' && typeof (r as IndexFailRec).reason === 'string')
  } catch { return [] }
}

export function saveIndexFails(list: IndexFailRec[]): void {
  try { localStorage.setItem(INDEX_FAILS_KEY, JSON.stringify(list.slice(0, INDEX_FAILS_LIMIT))) } catch { /* 忽略 */ }
}

/** 记一条失败（同 path 覆盖旧原因，最新置顶） */
export function mergeIndexFail(list: IndexFailRec[], rec: IndexFailRec): IndexFailRec[] {
  return [rec, ...list.filter(r => r.path !== rec.path)].slice(0, INDEX_FAILS_LIMIT)
}

/** 某张索引成功后清掉它的失败记录 */
export function clearIndexFail(list: IndexFailRec[], path: string): IndexFailRec[] {
  return list.filter(r => r.path !== path)
}

/** 搜索命中：查询按空格/逗号分词，每个词都要在「文件名 + AI 描述」里出现（不分大小写） */
export function captionMatches(name: string, caption: string | undefined, query: string): boolean {
  const hay = `${name} ${caption ?? ''}`.toLowerCase()
  const tokens = query.toLowerCase().split(/[\s,，、]+/).filter(Boolean)
  return tokens.length > 0 && tokens.every(t => hay.includes(t))
}
