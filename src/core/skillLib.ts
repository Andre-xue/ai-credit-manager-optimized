// Skill 库（v0.1.622，预览 ai-skill-ku-yu-lan 定版）：
// 四级划分 国内/国外 → 公司 → 用途 → 功能两行 → 产品；64 个真实 Skill 按 Star 排。
// 685：只留绿色可安装的原生 Skill 产品，黄标仅提示词的网页版产品全部去除。
import { fetchStarsFile, isCacheToday, mergeSeeds } from './githubRank'

export type Region = '国内' | '国外'
export const USAGES = ['通用对话助手', '个人AI助理', '编程Agent', 'AI编辑器'] as const
export type Usage = typeof USAGES[number]
export const SKILL_FUNCS = ['开发编程', '代码审查', '文档写作', '数据分析', '视频制作', '图片设计', '办公效率', '自动化', '安全审计', '联网搜索', '下载抓取', '翻译语言', '营销运营', '学习研究'] as const
export type SkillFunc = typeof SKILL_FUNCS[number]

export interface AiProduct {
  id: string; name: string; region: Region; company: string; usage: Usage
  /** 只留原生 Skill 可一键装产品（685 黄标提示词类已去除） */
  mode: 'native'
  /** 一键装目标目录（相对 home），native 且桌面端才有 */
  installDir?: string
}
const Prod = (id: string, name: string, region: Region, company: string, usage: Usage, mode: 'native', installDir?: string): AiProduct =>
  ({ id, name, region, company, usage, mode, installDir })

export const AI_PRODUCTS: AiProduct[] = [
  Prod('claude', 'Claude', '国外', 'Anthropic', '通用对话助手', 'native'),
  Prod('workbuddy', 'WorkBuddy', '国内', '腾讯', '个人AI助理', 'native', '.workbuddy/skills'),
  Prod('muse', 'Muse', '国外', 'Meta', '个人AI助理', 'native'),
  Prod('codex', 'Codex', '国外', 'OpenAI', '编程Agent', 'native', '.codex/skills'),
  Prod('claude-code', 'Claude Code', '国外', 'Anthropic', '编程Agent', 'native', '.claude/skills'),
  Prod('antigravity', 'Antigravity', '国外', 'Google', '编程Agent', 'native', '.gemini/antigravity/skills'),
  Prod('pi', 'Pi', '国外', '开源独立', '编程Agent', 'native', '.pi/agent/skills'),
  Prod('opencode', 'OpenCode', '国外', '开源独立', '编程Agent', 'native', '.config/opencode/skills'),
  Prod('dsh', 'DSH', '国内', '开源独立', '编程Agent', 'native', '.dsh/skills'),
  Prod('cursor', 'Cursor', '国外', 'Anysphere', 'AI编辑器', 'native', '.cursor/skills'),
  Prod('windsurf', 'Windsurf', '国外', 'Cognition', 'AI编辑器', 'native', '.codeium/windsurf/skills'),
  Prod('trae', 'Trae', '国内', '字节跳动', 'AI编辑器', 'native', '.trae/skills'),
  Prod('qoder', 'Qoder', '国内', '阿里巴巴', 'AI编辑器', 'native', '.qoder/skills'),
]

export interface SkillSeed { repo: string; func: SkillFunc; desc: string; trigger: string; seedStars?: number; seedForks?: number }
export interface SkillItem extends SkillSeed { stars: number; forks: number; language: string; license: string; updatedAt: string; defaultBranch?: string }
const S = (repo: string, func: SkillFunc, desc: string, trigger: string, seedStars = 0, seedForks = 0): SkillSeed => ({ repo, func, desc, trigger, seedStars, seedForks })

export const SKILL_CATALOG: SkillSeed[] = [
  S('obra/superpowers', '开发编程', '头脑风暴、计划、TDD、审查一整套开发工作法', '用 superpowers 先做计划再动手', 337034, 30084),
  S('anthropics/skills', '开发编程', 'Anthropic 官方 Agent Skills 合集（Claude Code / Claude.ai / API）', '装官方 skills 干活', 207584, 24313),
  S('addyosmani/agent-skills', '开发编程', '生产级工程技能：规格、测试、性能、安全', '按工程技能流程做这个功能', 124446, 12966),
  S('garrytan/gstack', '代码审查', '审查、QA 与危险命令守卫，代码可信交付', '用 gstack 审查这次改动', 143828, 21358),
  S('DietrichGebert/ponytail', '开发编程', '让 Agent 像老练工程师一样少写代码', '用最省代码的方式实现', 211098, 12607),
  S('wshobson/agents', '开发编程', '插件、Agent、Skill 与命令大合集', '找个现成 agent 来做', 43532, 4608),
  S('davila7/claude-code-templates', '开发编程', 'Claude Code 组件注册表与 CLI', '装个模板组件', 34978, 4366),
  S('hesreallyhim/awesome-claude-code', '学习研究', 'Claude Code 资源精选清单', '查 Claude Code 有什么好工具', 59949, 5078),
  S('ComposioHQ/awesome-claude-skills', '学习研究', 'Claude Code / Claude.ai 等多工具 Skill 精选清单', '找现成 skill', 81558, 10275),
  S('sickn33/agentic-awesome-skills', '开发编程', '三千多个可复用 Agent Skill', '从技能库挑一个装', 51420, 7491),
  S('VoltAgent/claude-code-skills', '开发编程', '一千多个 Claude Code Skill 精选', '挑个 skill 装上', 38050, 4471),
  S('alirezarezvani/claude-skills', '办公效率', 'Claude Code 等多工具四百多个 Skill 与插件', '找办公类 skill', 31220, 4281),
  S('github/awesome-copilot', '开发编程', '社区指令、Agent、Skill 与配置合集', '装 Copilot 社区技能', 42087, 5564),
  S('trailofbits/skills', '安全审计', 'Trail of Bits 安全审计技能市场', '用安全技能审这份代码', 8793, 770),
  S('NVIDIA/SkillSpector', '安全审计', '扫描 Skill 本身的恶意模式与漏洞', '装前先扫这个 skill', 29594, 2698),
  S('alibaba/open-code-review', '代码审查', '阿里实战的代码审查工具', '审查这个 PR', 59334, 4697),
  S('coldteadotai/pr-lens', '代码审查', '快速看懂 PR 改了什么', '帮我看懂这个 PR', 2479, 107),
  S('Leonxlnx/taste-skill', '图片设计', '给编码 Agent 艺术指导与参考图品味', '界面做得有品味一点', 128823, 8737),
  S('pbakaus/impeccable', '图片设计', '设计词汇与打磨指令，去 AI 味', '把界面打磨一下', 125922, 7671),
  S('emilkowalski/skills', '图片设计', '设计师与工程师的动效/界面技能', '加个顺滑的动效', 65052, 3921),
  S('jakubkrehel/skills', '图片设计', '界面、排版、配色、无障碍技能组', '按界面规范改一版', 14070, 568),
  S('komako-workshop/stringers', '图片设计', '真实 iOS 界面风格库，换风格去 AI 味', '用 stringers 换个风格', 1077, 89),
  S('alchaincyf/huashu-design', '图片设计', '一句话出网页/App 原型/宣传图', '做一张宣传图', 32187, 3360),
  S('cathrynlavery/diagram-design', '图片设计', '编辑级图表与示意图设计', '画一张架构图', 81807, 5640),
  S('tt-a1i/archify', '文档写作', '把想法/代码库变交互图与一页答案', '把这个做成一页图', 109234, 7534),
  S('heygen-com/hyperframes', '视频制作', '开源 AI 视频剪辑，改自己的素材', '剪一条产品视频', 100931, 9612),
  S('Vincentwei1021/video-shotcraft', '视频制作', '电影感可编辑产品宣传片技能', '做条产品宣传片', 26772, 2407),
  S('zenstory-ai/drama-skills', '视频制作', 'AI 短剧漫剧：剧本分镜生图生视频剪辑', '做一集 AI 短剧', 5702, 913),
  S('UnderleveledBuilder/awesome-short-drama-skills', '视频制作', '短剧漫剧 Skill 精选与提示词', '找短剧技能', 3337, 404),
  S('alchaincyf/huashu-motion', '视频制作', '一键直出商业级产品宣传片', '出一条宣传片', 3650, 380),
  S('zhuyansen/awesome-claude-video-skills', '视频制作', 'Claude Code / Codex 视频类 Skill 与工具包精选', '找视频技能', 3795, 370),
  S('mvanhorn/last30days-skill', '联网搜索', '近 30 天全网话题研究', '最近30天大家在聊什么', 83984, 7600),
  S('Panniantong/Agent-Reach', '联网搜索', '读 B站/V2EX/GitHub/YouTube 等链接', '读一下这个链接', 119958, 10874),
  S('browser-act/skills', '下载抓取', '浏览器自动化 CLI，突破反爬', '用浏览器自动操作这个站', 6494, 359),
  S('citrolabs/ego-lite', '自动化', '为 Agent 做的快速浏览器', '打开这个网页操作', 27635, 1550),
  S('blader/humanizer', '翻译语言', '去掉文本里的 AI 生成痕迹，改写润色', '把这段改得像人写的', 80077, 6350),
  S('geekjourneyx/md2wechat-skill', '文档写作', '公众号创作发布：排版配图草稿', '发一篇公众号', 3846, 426),
  S('virgiliojr94/book-to-skill', '学习研究', '把书和文档变成可查的 Skill', '把这本书做成 skill', 40277, 4317),
  S('K-Dense-AI/scientific-agent-skills', '数据分析', '把 Agent 变成 AI 科学家', '做个文献调研', 60420, 5262),
  S('alchaincyf/nuwa-skill', '学习研究', '蒸馏任何人的思维方式成 Skill', '蒸馏一个人物视角', 40340, 5089),
  S('KKKKhazix/khazix-skills', '办公效率', '卡兹克开源 Skill 合集', '装卡兹克的技能', 23686, 2517),
  S('JimLiu/baoyu-skills', '办公效率', '宝玉的 Skill 合集', '装宝玉的技能', 28389, 3076),
  S('coreyhaines31/marketingskills', '营销运营', '营销技能：转化、文案、SEO、分析', '做一版落地页文案', 66030, 9842),
  S('Illyism/seo-skills', '营销运营', '30 个 SEO Skill', '优化这个页面的 SEO', 2386, 255),
  S('nowork-studio/notfair-plugin', '营销运营', 'SEO/GEO 与营销技能', '做 GEO 优化', 4400, 552),
  S('phuryn/pm-skills', '办公效率', '产品经理技能市场一百多个', '写一份 PRD', 28730, 2909),
  S('career-ops-hq/career-ops', '办公效率', 'AI 求职 Agent：扫职位评分投递', '帮我找工作投递', 88179, 16043),
  S('OthmanAdi/planning-with-files', '办公效率', '用文件做计划的 Markdown 技能', '用文件规划这个任务', 28539, 2353),
  S('Ar9av/obsidian-wiki', '办公效率', '用 Obsidian 建第二大脑', '整理我的笔记库', 3971, 393),
  S('googleworkspace/cli', '办公效率', 'Google Workspace API 命令行', '查我的日历和邮件', 32747, 2040),
  S('antonbabenko/terraform-skill', '自动化', 'Terraform/OpenTofu 测试与 CI 技能', '写 Terraform 模块', 2533, 234),
  S('addyosmani/web-quality-skills', '代码审查', '按 Lighthouse 优化网页质量', '优化网页性能', 3267, 278),
  S('EL4CTEO/blender-skills', '图片设计', 'Blender 专业工作流技能', '用 Blender 做个模型', 5817, 554),
  S('scenario-labs/skills', '图片设计', '生成图片视频音频 3D 素材', '生成一组素材', 5059, 490),
  S('oil-oil/oil-ui', '图片设计', 'UI 设计技能：探索方向出稿', '探索几个 UI 方向', 4575, 270),
  S('plugin87/ux-ui-agent-skills', '图片设计', '设计系统技能组', '建一套设计系统', 3307, 322),
  S('iart-ai/motion-skills', '视频制作', '56 个动效技能', '给页面加动效', 3012, 348),
  S('Jakeschincariol/linkedin-agent-skill', '营销运营', '运营 LinkedIn 账号的技能组', '写一条 LinkedIn 帖子', 4467, 739),
  S('rebelytics/one-skill-to-rule-them-all', '开发编程', '改进 Skill 本身的元技能', '优化这个 skill', 4177, 427),
  S('parcadei/Continuous-Claude-v3', '开发编程', 'Claude Code 上下文管理与账本', '保持长任务上下文', 3960, 306),
  S('davepoon/buildwithclaude', '学习研究', 'Claude Code Skill/Agent/命令一站式枢纽', '搜个现成技能', 3861, 875),
  S('wondelai/skills', '营销运营', '商业营销 UX 编程框架技能', '用框架分析这个产品', 3407, 337),
  S('rohitg00/pro-workflow', '开发编程', '从纠正中学习的自纠正记忆', '记住这次的纠正', 2986, 300),
  S('alchaincyf/huashu-skills', '办公效率', '花叔全部开源 Skill 总目录', '装花叔的技能', 2427, 322),
]

export interface SkillFilter { region: Region | '全部'; company: string; usage: Usage | '全部'; func: SkillFunc | '全部'; productId: string; query: string }

export function productsInScope(f: Pick<SkillFilter, 'region' | 'company' | 'usage'>): AiProduct[] {
  return AI_PRODUCTS.filter(p =>
    (f.region === '全部' || p.region === f.region)
    && (f.company === '全部' || p.company === f.company)
    && (f.usage === '全部' || p.usage === f.usage))
}

export function companiesInScope(region: Region | '全部'): { name: string; region: Region; count: number }[] {
  const map = new Map<string, { name: string; region: Region; count: number }>()
  for (const p of AI_PRODUCTS) {
    if (region !== '全部' && p.region !== region) continue
    const cur = map.get(p.company) ?? { name: p.company, region: p.region, count: 0 }
    cur.count++; map.set(p.company, cur)
  }
  return [...map.values()]
}

/** Skill 对当前产品范围的可用性：库里只留可一键装的原生工具 */
export function skillModeInScope(products: AiProduct[]): 'native' {
  void products
  return 'native'
}

export function filterSkills(items: SkillItem[], f: SkillFilter): SkillItem[] {
  const q = f.query.trim().toLowerCase()
  return items
    .filter(it => (f.func === '全部' || it.func === f.func)
      && (!q || it.repo.toLowerCase().includes(q) || it.desc.includes(q)))
    .sort((a, b) => b.stars - a.stars)
}

export const SKILL_PAGE_SIZE = 9
export function skillPage<T>(items: T[], page: number): { pageItems: T[]; pages: number; page: number } {
  const pages = Math.max(1, Math.ceil(items.length / SKILL_PAGE_SIZE))
  const p = Math.min(Math.max(1, page), pages)
  return { pageItems: items.slice((p - 1) * SKILL_PAGE_SIZE, p * SKILL_PAGE_SIZE), pages, page: p }
}

// v2：623 换 stars.json 数据源，旧缓存（fork 全 0）作废重拉
const CACHE_KEY = 'acm.skillLib.v4' // v4：689 标注/简介修正后旧缓存作废重拉，防真机仍看旧标注
export interface SkillCache { at: number; dataAt: number; items: SkillItem[] }
export function loadSkillCache(): SkillCache | null {
  try { const raw = localStorage.getItem(CACHE_KEY); return raw ? JSON.parse(raw) as SkillCache : null } catch { return null }
}
export { isCacheToday }

function toItem(seed: SkillSeed, m?: { stars: number; forks: number; language: string; license: string; updatedAt: string; defaultBranch?: string }): SkillItem {
  return { ...seed, stars: m?.stars ?? seed.seedStars ?? 0, forks: m?.forks ?? seed.seedForks ?? 0, language: m?.language ?? '', license: m?.license ?? '', updatedAt: m?.updatedAt ?? '', defaultBranch: m?.defaultBranch }
}
export function seedSkillItems(): SkillItem[] { return SKILL_CATALOG.map(s => toItem(s)) }

export const SKILL_TOTAL_CAP = 150
/** 校验自动发现 Skill 条目：功能类/仓库名不合规直接丢 */
export function sanitizeSkillDiscovered(raw: unknown): SkillSeed[] {
  if (!Array.isArray(raw)) return []
  const out: SkillSeed[] = []
  for (const d of raw as Partial<SkillSeed>[]) {
    if (!d || typeof d.repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(d.repo)) continue
    if (!SKILL_FUNCS.includes(d.func as SkillFunc)) continue
    out.push({
      repo: d.repo, func: d.func as SkillFunc,
      desc: typeof d.desc === 'string' && d.desc ? d.desc : d.repo.split('/')[1],
      trigger: typeof d.trigger === 'string' && d.trigger ? d.trigger : `用 ${d.repo.split('/')[1]} 技能`,
    })
  }
  return out
}

export interface SkillFetchResult { items: SkillItem[]; dataAt: number; date: string }
/** 拉 raw stars.json 取星数+642 自动发现 Skill（人工优先）；失败由调用方用缓存/种子兜底 */
export async function fetchSkillItems(force = false): Promise<SkillFetchResult> {
  const file = await fetchStarsFile(force)
  const dataAt = Date.parse(file.updatedAt) || Date.now()
  const date = file.date
  const seeds = mergeSeeds(SKILL_CATALOG, sanitizeSkillDiscovered(file.skillDiscovered), SKILL_TOTAL_CAP,
    repo => file.repos[repo.toLowerCase()]?.stars ?? 0)
  const items = seeds.map(s => toItem(s, file.repos[s.repo.toLowerCase()]))
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), dataAt, items })) } catch { /* 缓存失败不挡展示 */ }
  return { items, dataAt, date }
}

/** 安装命令（可复制）：原生工具走 skills CLI */
export function installCommand(item: SkillItem, product: AiProduct): string {
  return `npx skills add ${item.repo} -g -a ${product.id}`
}

/** codeload 下载地址（625）：分支来自 stars.json defaultBranch；无分支走 zip/HEAD。
 * 旧写法 zip/refs/heads/HEAD 必 404。桌面端 Rust 同口径构造，此处钉住形状。 */
export function skillZipUrl(repo: string, branch?: string): string {
  const b = (branch ?? '').trim()
  if (!b || b === 'HEAD' || !/^[A-Za-z0-9._/-]+$/.test(b) || b.split('/').some(seg => !seg || seg === '.' || seg === '..')) {
    return `https://codeload.github.com/${repo}/zip/HEAD`
  }
  return `https://codeload.github.com/${repo}/zip/refs/heads/${b}`
}

export interface SkillAudit { skills: string[]; files: number; risks: string[]; targetDir: string }
/** 一键装（桌面端）：dryRun=true 只下载审权限，false 真写入目标目录 */
export async function installSkillDesktop(repo: string, product: AiProduct, dryRun: boolean, branch?: string): Promise<SkillAudit> {
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke: (c: string, a: unknown) => Promise<unknown> } }
  if (!w.__TAURI_INTERNALS__) throw new Error('一键装需桌面端，手机/网页请复制安装命令')
  const raw = await w.__TAURI_INTERNALS__.invoke('skill_install', { repo, tool: product.id, dryRun, branch: branch ?? '' }) as string
  return JSON.parse(raw) as SkillAudit
}

/** 已核实适用工具（686，证据为各仓库 README 明文，2026-12-17 核）：
 * anthropics/skills 官方 README「Try in Claude Code, Claude.ai, and the API」，
 * 此前按 anthropic 字样误标成只有 Claude（聊天版）；
 * Composio 清单明文 Claude.ai/Claude Code/Codex/Cursor/Antigravity/Windsurf；
 * alirezarezvani 明文 Works with Claude Code/Codex/Cursor/Windsurf/OpenCode/Antigravity 等；
 * zhuyansen 明文 Claude Code、Codex；buildwithclaude 明文 extend Claude Code。 */
const VERIFIED_FIT: Record<string, string[]> = {
  'anthropics/skills': ['claude-code', 'claude'],
  'composiohq/awesome-claude-skills': ['claude-code', 'claude', 'codex', 'cursor', 'antigravity', 'windsurf'],
  'alirezarezvani/claude-skills': ['claude-code', 'codex', 'cursor', 'windsurf', 'opencode', 'antigravity'],
  'zhuyansen/awesome-claude-video-skills': ['claude-code', 'codex'],
  'davepoon/buildwithclaude': ['claude-code'],
}

/** 适用工具标注（保真，686 修口径）：已核实仓库按 README 证据；
 * 其余只认仓库名/简介明文的产品名。裸 claude/anthropic 不是 Claude 聊天版的证据
 * （Skill 生态里多指 Claude Code，作者名更不能推断），无明文返回空标未核实，不编造。 */
export function skillFitTools(item: Pick<SkillSeed, 'repo' | 'desc'>): AiProduct[] {
  const verified = VERIFIED_FIT[item.repo.toLowerCase()]
  if (verified) return verified.map(id => AI_PRODUCTS.find(p => p.id === id)).filter((p): p is AiProduct => !!p)
  const text = `${item.repo} ${item.desc}`.toLowerCase()
  const ids: string[] = []
  if (/claude[- ]code/.test(text)) ids.push('claude-code')
  if (/claude\.ai/.test(text)) ids.push('claude')
  if (/workbuddy/.test(text)) ids.push('workbuddy')
  if (/\bmuse\b/.test(text)) ids.push('muse')
  if (/\bcodex\b/.test(text)) ids.push('codex')
  if (/antigravity/.test(text)) ids.push('antigravity')
  if (/opencode/.test(text)) ids.push('opencode')
  if (/\bdsh\b/.test(text)) ids.push('dsh')
  if (/cursor/.test(text)) ids.push('cursor')
  if (/windsurf/.test(text)) ids.push('windsurf')
  if (/\btrae\b/.test(text)) ids.push('trae')
  if (/qoder/.test(text)) ids.push('qoder')
  return ids.map(id => AI_PRODUCTS.find(p => p.id === id)).filter((p): p is AiProduct => !!p)
}
