// v0.1.586：派活卡脚本模板（预置 + 自定义）。模板只负责把派活卡填好：
// 文本、建议 Agent、轻重与处理方式一起切换；不自动派活，占位符留给用户填。

export type ScriptTemplateHeavyMode = 'auto' | 'heavy' | 'light'
export type ScriptTemplateCategory = '系统维护' | '文件整理' | '项目开发' | '我的模板'

export interface ScriptTemplate {
  id: string
  name: string
  desc: string
  category: ScriptTemplateCategory
  text: string
  /** 建议 Agent id；'auto' 表示切回自动 */
  agentId: string
  heavyMode: ScriptTemplateHeavyMode
  /** 处理方式标签，如「只查不删」「先预览再执行」 */
  method: string
  custom?: boolean
}

export const SCRIPT_TEMPLATE_CATEGORIES: ScriptTemplateCategory[] = ['系统维护', '文件整理', '项目开发', '我的模板']

export const BUILTIN_SCRIPT_TEMPLATES: ScriptTemplate[] = [
  {
    id: 'uninstall-check',
    name: '卸载检查（只查不删）',
    desc: '先列残留清单，不动任何文件',
    category: '系统维护',
    agentId: 'dsh',
    heavyMode: 'light',
    method: '只查不删',
    text: '请检查 Mac 上 {{应用名}} 的卸载残留，只查不删：列出应用本体、LaunchAgents/LaunchDaemons、偏好设置、缓存、Application Support、日志与容器里与它相关的路径和大小，并按「可安全清理 / 需确认 / 不建议动」分组。不要删除或移动任何文件，最后给出清理建议清单。',
  },
  {
    id: 'uninstall-clean',
    name: '卸载清理（移到废纸篓）',
    desc: '按检查清单移到废纸篓，可恢复',
    category: '系统维护',
    agentId: 'dsh',
    heavyMode: 'light',
    method: '移到废纸篓',
    text: '请按上一轮卸载检查的清单清理 {{应用名}} 的残留：只把已确认可清理的路径移到废纸篓，不永久删除；遇到不确定归属的路径先跳过并单独列出。完成后汇报移走了哪些路径、各自大小，以及哪些跳过了。',
  },
  {
    id: 'cache-clean',
    name: '清理缓存残留',
    desc: '先预览清单，再清理缓存',
    category: '系统维护',
    agentId: 'antigravity',
    heavyMode: 'light',
    method: '先预览再清理',
    text: '请检查 {{应用或目录}} 的缓存与残留文件：先列出候选路径、大小和最近修改时间，给出预计可释放空间；确认后再清理明显缓存，不要动用户文档和正在使用的配置。完成后汇报清理前后空间变化。',
  },
  {
    id: 'organize-downloads',
    name: '整理下载文件夹',
    desc: '按类型归类，先预览再移动',
    category: '文件整理',
    agentId: 'dsh',
    heavyMode: 'light',
    method: '先预览再移动',
    text: '请整理 {{文件夹路径}}：先扫描文件类型、大小和修改时间，给出按类型归类的移动预览（图片、文档、压缩包、安装包、其他）；确认后再移动，不删除文件，重名时保留两份并在汇报里说明。',
  },
  {
    id: 'batch-rename',
    name: '批量重命名',
    desc: '按规则改名，先给对照表',
    category: '文件整理',
    agentId: 'dsh',
    heavyMode: 'light',
    method: '先预览再改名',
    text: '请批量重命名 {{文件夹路径}} 里的文件，规则是 {{命名规则}}：先给出旧名 → 新名对照表，检查重名和非法字符；确认后再执行，执行后汇报改了多少个、跳过了哪些。',
  },
  {
    id: 'find-duplicates',
    name: '查找重复文件',
    desc: '只报告重复组，不删除',
    category: '文件整理',
    agentId: 'antigravity',
    heavyMode: 'light',
    method: '只报告不删除',
    text: '请查找 {{文件夹路径}} 里的重复文件：按内容哈希分组，列出每组路径、大小和建议保留哪一份；只报告，不删除、不移动任何文件。',
  },
  {
    id: 'fix-error',
    name: '修复报错',
    desc: '定位根因，修复并验证',
    category: '项目开发',
    agentId: 'codex-desktop',
    heavyMode: 'heavy',
    method: '修复并验证',
    text: '请修复这个报错：{{报错原文}}。先定位根因并说明证据，再做最小修复；改完运行相关测试或构建验证，把结果和改动文件列出来。不要顺手重构无关代码。',
  },
  {
    id: 'add-tests',
    name: '补齐测试',
    desc: '给目标模块补回归测试',
    category: '项目开发',
    agentId: 'codex-desktop',
    heavyMode: 'heavy',
    method: '补测试并运行',
    text: '请给 {{模块或文件}} 补齐测试：先看现有测试风格，覆盖正常路径、边界和失败路径；不要为了过测试改业务逻辑。补完运行相关测试并汇报新增用例与结果。',
  },
  {
    id: 'code-review',
    name: '代码审查',
    desc: '只审查，不直接改代码',
    category: '项目开发',
    agentId: 'codex-desktop',
    heavyMode: 'auto',
    method: '只审查不改动',
    text: '请审查 {{文件或改动范围}}：重点看正确性、边界条件、错误处理和与现有风格的一致性。只输出问题清单（按严重程度排序，带文件和行号），不要直接修改代码。',
  },
  {
    id: 'project-health',
    name: '项目体检',
    desc: '检查构建、测试与明显风险',
    category: '项目开发',
    agentId: 'antigravity',
    heavyMode: 'heavy',
    method: '只报告不改动',
    text: '请给当前项目做一次体检：检查构建/测试是否通过、依赖与配置有没有明显风险、最近改动有没有未覆盖的边界。只报告结论和建议顺序，不直接修改代码。',
  },
]

export const CUSTOM_SCRIPT_TEMPLATES_KEY = 'acm.agent.scriptTemplates.v1'

function isHeavyMode(v: unknown): v is ScriptTemplateHeavyMode {
  return v === 'auto' || v === 'heavy' || v === 'light'
}

export function normalizeCustomScriptTemplate(raw: unknown): ScriptTemplate | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : ''
  const name = typeof r.name === 'string' ? r.name.trim() : ''
  const text = typeof r.text === 'string' ? r.text.trim() : ''
  if (!id || !name || !text) return null
  return {
    id,
    name,
    desc: typeof r.desc === 'string' ? r.desc.trim() : '',
    category: '我的模板',
    text,
    agentId: typeof r.agentId === 'string' && r.agentId.trim() ? r.agentId.trim() : 'auto',
    heavyMode: isHeavyMode(r.heavyMode) ? r.heavyMode : 'auto',
    method: typeof r.method === 'string' && r.method.trim() ? r.method.trim() : '直接执行',
    custom: true,
  }
}

export function loadCustomScriptTemplates(): ScriptTemplate[] {
  try {
    const raw = localStorage.getItem(CUSTOM_SCRIPT_TEMPLATES_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.map(normalizeCustomScriptTemplate).filter((t): t is ScriptTemplate => !!t)
  } catch {
    return []
  }
}

export function saveCustomScriptTemplates(templates: readonly ScriptTemplate[]): void {
  try {
    localStorage.setItem(CUSTOM_SCRIPT_TEMPLATES_KEY, JSON.stringify(templates.filter(t => t.custom)))
  } catch { /* 本机存储失败时不阻断派活卡使用 */ }
}

export function validateScriptTemplateInput(input: { name: string; text: string }): string | null {
  if (!input.name.trim()) return '请填写模板名'
  if (!input.text.trim()) return '请填写模板内容'
  return null
}

export function upsertCustomScriptTemplate(
  templates: readonly ScriptTemplate[],
  next: ScriptTemplate,
): ScriptTemplate[] {
  const normalized = normalizeCustomScriptTemplate(next)
  if (!normalized) return [...templates]
  const idx = templates.findIndex(t => t.id === normalized.id)
  if (idx < 0) return [...templates, normalized]
  return templates.map((t, i) => (i === idx ? normalized : t))
}

export function removeCustomScriptTemplate(templates: readonly ScriptTemplate[], id: string): ScriptTemplate[] {
  return templates.filter(t => t.id !== id)
}

export interface TemplateAgentResolution {
  targetAgent: string
  fellBack: boolean
}

/** 模板建议 Agent 只有在当前就绪候选里才真切换；否则回退自动并如实提示。 */
export function resolveTemplateAgent(
  template: Pick<ScriptTemplate, 'agentId'>,
  readyAgentIds: readonly string[],
): TemplateAgentResolution {
  if (!template.agentId || template.agentId === 'auto') return { targetAgent: 'auto', fellBack: false }
  return readyAgentIds.includes(template.agentId)
    ? { targetAgent: template.agentId, fellBack: false }
    : { targetAgent: 'auto', fellBack: true }
}

export function heavyModeLabel(mode: ScriptTemplateHeavyMode): string {
  return mode === 'heavy' ? '重活' : mode === 'light' ? '轻活' : '自动轻重'
}

/** v0.1.588：点模板徽标 × 是撤掉这份模板草稿——徽标与输入内容一起清；
 *  Agent / 轻重由调用方保持不动，不静默改回。无已应用模板时不误清手写内容。 */
export function inputAfterTemplateBadgeClose(
  currentInput: string,
  appliedTemplate: { text: string } | null,
): string {
  return appliedTemplate ? '' : currentInput
}

/** 找第一个 {{...}} 占位符的选区，应用模板后把光标落到那里等用户填。 */
export function firstPlaceholderRange(text: string): [number, number] | null {
  const m = text.match(/\{\{[^{}]+\}\}/)
  if (!m || m.index === undefined) return null
  return [m.index, m.index + m[0].length]
}

// ---------------- v0.1.589：占位符补全 ----------------

const PLACEHOLDER_RE = /\{\{\s*([^{}]+?)\s*\}\}/g

/** 解析模板正文里的占位符名（去重、保序）；空白名忽略。 */
export function parsePlaceholders(text: string): string[] {
  const names: string[] = []
  for (const m of text.matchAll(PLACEHOLDER_RE)) {
    const name = m[1].trim()
    if (name && !names.includes(name)) names.push(name)
  }
  return names
}

/** 把已填值套回模板原文：有值的占位符替换成值，没填的保留 {{名}}。 */
export function applyPlaceholderValues(templateText: string, values: Record<string, string>): string {
  return templateText.replace(PLACEHOLDER_RE, (whole, rawName: string) => {
    const v = values[rawName.trim()]
    return v && v.trim() ? v : whole
  })
}

/**
 * 补全字段改动时同步正文：正文里还有 {{名}} 就替换它；已经填过值就替换上次填入的
 * 那一处；字段清空则把占位符放回去。用户手动删掉该段时无处可换，原样返回。
 */
export function replacePlaceholderInText(
  currentText: string,
  name: string,
  previousValue: string,
  nextValue: string,
): string {
  const token = `{{${name}}}`
  const replacement = nextValue.trim() ? nextValue : token
  if (currentText.includes(token)) return currentText.split(token).join(replacement)
  if (previousValue && currentText.includes(previousValue)) {
    const idx = currentText.indexOf(previousValue)
    return currentText.slice(0, idx) + replacement + currentText.slice(idx + previousValue.length)
  }
  return currentText
}

/** 正文里还没填的占位符名（派活校验用；含手动写进正文的 {{...}}）。 */
export function unfilledPlaceholders(text: string): string[] {
  return parsePlaceholders(text)
}

export const RECENT_TEMPLATE_APPS_KEY = 'acm.agent.recentTemplateApps.v1'
export const RECENT_TEMPLATE_APPS_MAX = 5

/** 最近选过的应用名（本机记住，最新在前，上限 5 个）。 */
export function loadRecentTemplateApps(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_TEMPLATE_APPS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((v): v is string => typeof v === 'string' && !!v.trim()).slice(0, RECENT_TEMPLATE_APPS_MAX)
  } catch {
    return []
  }
}

export function rememberTemplateApp(name: string): string[] {
  const trimmed = name.trim()
  if (!trimmed) return loadRecentTemplateApps()
  const next = [trimmed, ...loadRecentTemplateApps().filter(v => v !== trimmed)].slice(0, RECENT_TEMPLATE_APPS_MAX)
  try { localStorage.setItem(RECENT_TEMPLATE_APPS_KEY, JSON.stringify(next)) } catch { /* 本机存储失败不阻断补全 */ }
  return next
}
