// 模型分类体系：沟通「添加账户备注」与「AI 页模型下拉」两处的分类。
// 备注里用 [分类] 前缀（复用 noteCategory 提取），AI 页据此过滤账户列表。
//
// v0.1.527 类型体系重定版（Ethan 2026-11-28 定案）：
// - 新清单（Key 管理与 AI 助手共用显示名）：通用型 / 文本（文字）型 /
//   文本（视图）型 / 生图型 / 视频型 / 语音（配置）型 / 外接型 / 嵌入型 / 重排序型。
// - 旧值映射：对话型→文本（文字）型、视觉型→文本（视图）型、文本型→文本（文字）型。
//   映射只发生在读取侧（categoryFromNote / categoryForModel / noteCategory），
//   存量备注不批量改写；用户下次编辑保存时自然落新名。旧版本 App 读到新名
//   [文本（文字）型] 时其 categoryFromNote 的 /文本/ 回退会归到文本型/通用型，
//   不崩、不丢账户（云同步兼容口径）。
// - 本地服务不设类型：本地型只保留解析（存量本地账户备注），不进可选清单；
//   助手里本地模型维持「开关即权威」（v0.1.291 定案），按功能归类出现。
// - 语音（配置）型：存储标识仍为历史值 '语音配置(APP)'（isVoiceConfigAccount
//   按此前缀识别存量数据），仅显示名改为「语音（配置）型」。
//
// v0.1.530 类型清单单一数据源（Ethan 2026-11-29 截图定案）：527 时编辑弹窗的
// 类型下拉独缺「语音（配置）型」——根源是清单多处各存一份。本版立
// ACCOUNT_TYPE_CATEGORIES 为九类规范清单（唯一数据源）：添加/编辑弹窗下拉、
// Key 管理类型筛选都直接消费它；AI 助手清单由 MODEL_CATEGORIES 派生（见下）；
// 翻译大分组是功能分组（不枚举类型全集），只经 noteCategory 读类型名。
// 存储口径不变：选中「语音（配置）型」时 buildNote 仍写历史前缀
// [语音配置(APP)]，读取侧 categoryFromNote 经 mapLegacyCategoryName 归一回
// 显示名，往返一致；本地型仍不进规范清单（本地不单设类型）。

/** 账户类型规范清单（九类，单一数据源）：Key 管理与 AI 助手共用的显示名全集 */
export const ACCOUNT_TYPE_CATEGORIES = ['通用型', '文本（文字）型', '文本（视图）型', '生图型', '视频型', '语音（配置）型', '外接型', '嵌入型', '重排序型'] as const
export type AccountTypeCategory = typeof ACCOUNT_TYPE_CATEGORIES[number]

/** 添加/编辑账户时可选的账户类型 = 规范九类（v0.1.530 起含语音（配置）型） */
export const NOTE_CATEGORIES = ACCOUNT_TYPE_CATEGORIES
export type NoteCategory = AccountTypeCategory | '本地型'

/**
 * AI 页模型分类：规范九类去掉「语音（配置）型」（语音账户在助手里走专用标识
 * VOICE_CONFIG_CATEGORY、不进可见分类），再加本地型（开关即权威）与免费模型
 * （平台内置，伪分类）。内容与规范清单的对应关系由单测锁定（modelCategories530）。
 */
export const MODEL_CATEGORIES = ['通用型', '文本（文字）型', '文本（视图）型', '生图型', '视频型', '外接型', '嵌入型', '重排序型', '本地型', '免费模型'] as const
export type ModelCategory = typeof MODEL_CATEGORIES[number]

/** 分类用途说明与图标（用于信息卡与提示） */
export const CATEGORY_META: Record<ModelCategory, { desc: string; icon: string; canChat: boolean }> = {
  通用型: { desc: '你在 API Key 管理页保存的全部自有模型', icon: '✨', canChat: true },
  '文本（文字）型': { desc: '文本对话与文本处理，支持 AI 语音通话模式', icon: '💬', canChat: true },
  '文本（视图）型': { desc: '能看图理解的文本模型（多模态）', icon: '👁️', canChat: true },
  生图型: { desc: '文生图 / 图生图，如 CogView、即梦', icon: '🎨', canChat: false },
  视频型: { desc: '文生视频 / 图生视频，如可灵、Runway', icon: '🎬', canChat: false },
  外接型: { desc: '国外小众中转平台接入的 Key（TokenRouter、One AI 等）', icon: '🔌', canChat: true },
  嵌入型: { desc: '把文本/图文转成向量的嵌入模型', icon: '🧲', canChat: false },
  重排序型: { desc: '对检索候选按相关性重排的模型', icon: '↕️', canChat: false },
  本地型: { desc: '本机部署的模型，需本地服务地址', icon: '🖥️', canChat: true },
  免费模型: { desc: '平台内置免密钥模型（Auto/Hy4 等）', icon: '⚡', canChat: true },
}

/** 语音配置专用分类的存储标识（历史值，不改，避免存量识别失效） */
export const VOICE_CONFIG_CATEGORY = '语音配置(APP)'
/** 语音配置类型的显示名（v0.1.527 新清单） */
export const VOICE_CONFIG_DISPLAY = '语音（配置）型'

/** 是否为语音配置专用账户（按 providerId 或 note 前缀判定；v0.1.530 起显示名前缀同认） */
export function isVoiceConfigAccount(providerId?: string, note?: string): boolean {
  if (providerId === 'voice-config') return true
  if (!note) return false
  const s = note.trimStart()
  return s.startsWith(`[${VOICE_CONFIG_CATEGORY}]`) || s.startsWith(`[${VOICE_CONFIG_DISPLAY}]`)
}

/**
 * 旧类型名 → 新类型名映射（单一事实源）：导入/粘贴/存量备注里的旧前缀
 * 都经这里归一。未知值原样返回（不吞数据）。
 */
export function mapLegacyCategoryName(raw: string): string {
  const s = raw.trim()
  switch (s) {
    case '对话型': return '文本（文字）型'
    case '视觉型': return '文本（视图）型'
    case '文本型': return '文本（文字）型'
    case VOICE_CONFIG_CATEGORY: return VOICE_CONFIG_DISPLAY
    default: return s
  }
}

/** 备注头部（[x] 内或冒号前一段）→ 备注分类（含旧值映射与关键词回退） */
function headToNoteCategory(head: string): NoteCategory {
  const mapped = mapLegacyCategoryName(head)
  const exact = (NOTE_CATEGORIES as readonly string[]).find(c => c === mapped)
  if (exact) return exact as NoteCategory
  if (mapped === '本地型') return '本地型'
  // 兼容简称与旧备注
  if (/生图|图片|绘图|image|画图/i.test(head)) return '生图型'
  if (/视频|video/i.test(head)) return '视频型'
  if (/嵌入|embedding/i.test(head)) return '嵌入型'
  if (/重排|rerank/i.test(head)) return '重排序型'
  if (/外接|中转/i.test(head)) return '外接型'
  if (/对话|chat|聊天|文本/i.test(head)) return '文本（文字）型'
  if (/视觉|看图|vision/i.test(head)) return '文本（视图）型'
  if (/本地|local/i.test(head)) return '本地型'
  return '通用型'
}

/** 备注 → 分类（添加/编辑弹窗与各业务页共用） */
export function categoryFromNote(note?: string): NoteCategory {
  if (!note) return '通用型'
  const s = note.trim()
  const bracket = s.match(/^\[([^\]]+)\]/)
  const head = (bracket ? bracket[1] : s.split(/[:：\/\s]/)[0]).trim()
  return headToNoteCategory(head)
}

/**
 * 拆备注为 {分类, 补充说明}：剥离 [类型] 前缀后剩余文字全保留作补充说明。
 * v0.1.527 修复：旧实现按冒号再切一刀，「[对话型] 30天」这类无冒号备注的
 * 补充说明会被整段丢掉；现在前缀之后有什么留什么，一个字不丢。
 */
export function splitNote(note?: string): { category: NoteCategory; extra: string } {
  const s = (note ?? '').trim()
  if (!s) return { category: '通用型', extra: '' }
  const bracket = s.match(/^\[([^\]]+)\]\s*/)
  if (bracket) return { category: headToNoteCategory(bracket[1].trim()), extra: s.slice(bracket[0].length).trim() }
  return { category: headToNoteCategory(s.split(/[:：\/\s]/)[0].trim()), extra: '' }
}

/**
 * 生成备注文本：[分类] + 用户补充说明。
 * v0.1.530：分类值空间是九类显示名，唯语音（配置）型的存储前缀仍写历史值
 * [语音配置(APP)]（存量识别口径不变），读取侧再归一回显示名，往返一致。
 */
export function buildNote(category: NoteCategory, extra?: string): string {
  const stored = category === VOICE_CONFIG_DISPLAY ? VOICE_CONFIG_CATEGORY : category
  const tail = extra?.trim()
  return tail ? `[${stored}] ${tail}` : `[${stored}]`
}

/** AI 页用：备注 → 模型分类。语音配置返回专用标识，不进可见分类。 */
export function categoryForModel(note?: string): ModelCategory | typeof VOICE_CONFIG_CATEGORY {
  if (!note) return '通用型'
  const s = note.trim()
  if (s.startsWith(`[${VOICE_CONFIG_CATEGORY}]`)) return VOICE_CONFIG_CATEGORY
  const bracket = s.match(/^\[([^\]]+)\]/)
  const head = (bracket ? bracket[1] : s.split(/[:：\/\s]/)[0]).trim()
  const mapped = mapLegacyCategoryName(head)
  // v0.1.530：头部是语音显示名（[语音（配置）型]）时同样归专用标识
  if (mapped === VOICE_CONFIG_DISPLAY) return VOICE_CONFIG_CATEGORY
  const exact = (MODEL_CATEGORIES as readonly string[]).find(c => c === mapped)
  if (exact) return exact as ModelCategory
  if (/生图|图片|绘图|image|画图/i.test(head)) return '生图型'
  if (/视频|video/i.test(head)) return '视频型'
  if (/嵌入|embedding/i.test(head)) return '嵌入型'
  if (/重排|rerank/i.test(head)) return '重排序型'
  if (/外接|中转/i.test(head)) return '外接型'
  if (/对话|chat|聊天|文本/i.test(head)) return '文本（文字）型'
  if (/视觉|看图|vision/i.test(head)) return '文本（视图）型'
  if (/本地|local/i.test(head)) return '本地型'
  return '通用型'
}

/**
 * 能走聊天/文本路线的账户类型（翻译/工坊/文档问答等文本工具的账户口径）：
 * 通用、文本（文字）、文本（视图）（多模态也能聊）、外接（中转批本质是聊天
 * 接口）四类。生图/视频/嵌入/重排四类不进文本工具（与 527 前「通用/对话」
 * 口径等价扩展：旧 [视觉型] 备注此前归通用型、旧外接平台账户此前多标
 * 对话型/通用型，都在文本工具里用着，不能因改名掉出去）。
 */
export function isChatCategory(cat: string): boolean {
  return cat === '通用型' || cat === '文本（文字）型' || cat === '文本（视图）型' || cat === '外接型'
}

/**
 * 外接型平台（Ethan 定性）：从国外小众平台接入的中转批——TokenRouter、
 * One AI、Inferbase、AnyAPI.ai、APIsFreeLLM（无账户形态，此处仅留名）与
 * 自定义端点。这批平台的新账户默认类型为外接型（用户可手动改）；大厂官方
 * 与 DeepSeek/Kimi/GLM/硅基流动/MoMA 等主流平台不算外接。
 */
export const EXTERNAL_PROVIDER_IDS: ReadonlySet<string> = new Set([
  'tokenrouter', 'oneai', 'inferbase', 'anyapi', 'custom-endpoint',
])

export function isExternalProvider(providerId?: string): boolean {
  return !!providerId && EXTERNAL_PROVIDER_IDS.has(providerId)
}

/** 账户的默认类型：外接平台→外接型，其余→通用型（添加账户弹窗初值口径） */
export function defaultCategoryForProvider(providerId?: string): NoteCategory {
  return isExternalProvider(providerId) ? '外接型' : '通用型'
}

/** 选择模型七分类（v0.1.646 Ethan 拍板）：免费型/账号池/通用型/文字型/文图型/图视型/外接型 */
export const MODEL_BUCKETS = ['免费型', '账号池', '通用型', '文字型', '文图型', '图视型', '外接型'] as const
export type ModelBucket = typeof MODEL_BUCKETS[number]
const POOL_KEY_PREFIXES = ['wbpool:', 'marvis:', 'autoclaw:', 'doubao:', 'teleagent:', 'minimax:']
/** 选项归桶：池模型→账号池；生图/视频→图视型；看图理解→文图型；免Key/免费额度→免费型 */
export function bucketOfOption(o: { key: string; category: string; free?: boolean; vision?: boolean }): ModelBucket {
  if (POOL_KEY_PREFIXES.some(p => o.key.startsWith(p))) return '账号池'
  if (o.category === '生图型' || o.category === '视频型') return '图视型'
  if (o.category === '文本（视图）型' || o.vision) return '文图型'
  if (o.free || o.category === '免费模型') return '免费型'
  if (o.category === '外接型') return '外接型'
  if (o.category === '文本（文字）型') return '文字型'
  return '通用型'
}
/** 旧分类存档迁移到七分类 */
export function bucketOfSavedCategory(saved: string | undefined): ModelBucket {
  if (saved && (MODEL_BUCKETS as readonly string[]).includes(saved)) return saved as ModelBucket
  switch (saved) {
    case '免费模型': return '免费型'
    case '文本（文字）型': return '文字型'
    case '文本（视图）型': return '文图型'
    case '生图型': case '视频型': return '图视型'
    case '外接型': return '外接型'
    default: return '免费型'
  }
}
/** 图视型/文图型行内标注，不误标 */
export function bucketTagOf(o: { key: string; category: string; free?: boolean; vision?: boolean }): string | null {
  if (o.category === '生图型') return '生图'
  if (o.category === '视频型') return '视频'
  if (o.category === '文本（视图）型' || o.vision) return '看图理解'
  return null
}
