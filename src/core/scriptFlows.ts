// v0.1.589：流程模板（本版只做内置「卸载应用（查清再删）」）。
// 流程 = 多个普通工作台任务 + 一个确认门：阶段一两步并行只读查询，两步都完成
// 才合并清单等用户勾选确认；确认后阶段二才派活移到废纸篓。删除步在确认前
// 永远锁定，流程状态落本机存储，切页/重启后按任务 id 恢复到对应阶段。
import { readLocalStore, writeLocalStore} from './localStore'

export type UninstallFlowPhase = 'scanning' | 'awaiting-confirm' | 'trashing' | 'done' | 'failed' | 'cancelled'
export type FlowChecklistGroup = 'app' | 'files' | 'settings'

export interface FlowChecklistItem {
id: string
path: string
sizeText?: string
group: FlowChecklistGroup
/** 归属不确定：默认不勾选，确认时跳过 */
uncertain: boolean
checked: boolean
}

export interface UninstallFlow {
id: string
kind: 'uninstall-app'
appName: string
/** 应用选择器选中的.app 路径（手动输入时为空） */
appPath?: string
agentId: string
phase: UninstallFlowPhase
filesTaskId?: string
settingsTaskId?: string
trashTaskId?: string
/** 失败停在哪一步（files / settings / trash），重试只重跑该步 */
failedStep?: 'files' | 'settings' | 'trash'
error?: string
checklist?: FlowChecklistItem[]
/** 两步查询原文（清单解析不到时展示，不编造路径） */
rawFiles?: string
rawSettings?: string
/** 确认门是否展开（取消确认后收起，流程停在清单可重新打开） */
confirmOpen?: boolean
createdAt: number
updatedAt: number
}

export const UNINSTALL_FLOW_TEMPLATE = {
id: 'flow-uninstall-app',
name: '卸载应用（查清再删）',
desc: '并行查项目文件与本机设置，确认清单后移到废纸篓',
text: '卸载应用流程：查清 {{应用名}} 的项目/残留文件与本机设置，合并清单确认后把已勾选项移到废纸篓。',
}

export function loadUninstallFlows(): UninstallFlow[] {
try {
const raw = readLocalStore('agents-flows')
if (!raw) return []
const parsed = JSON.parse(raw) as unknown
if (!Array.isArray(parsed)) return []
return parsed.filter((f): f is UninstallFlow =>
!!f && typeof f === 'object' && (f as UninstallFlow).kind === 'uninstall-app' && typeof (f as UninstallFlow).id === 'string')
} catch {
return []
}
}

export function saveUninstallFlows(flows: readonly UninstallFlow[]): void {
writeLocalStore('agents-flows', JSON.stringify(flows.slice(0, 20)))
}

const STRUCTURED_RULE = [
'输出要求（务必遵守，方便我合并清单）：',
'- 每项一行，格式：绝对路径 | 大小 | 确定 或 不确定',
'- 路径用绝对路径（不要 ~ 缩写）；大小写清单位（如 12 MB）；拿不准的写「未知」',
'- 归属拿不准的标「不确定」并在行尾用一句话说明理由',
'- 只列真实存在、你亲自核对过的路径，不要猜测或编造',
].join('\n')

export function buildUninstallScanPrompts(appName: string, appPath?: string): { files: string; settings: string} {
const target = appPath? `${appName}（${appPath}）`: appName
const files = [
`请只读检查 Mac 上 ${target} 的项目与残留文件，只查不删：扫描 Application Support、Caches、Logs、Containers、Group Containers、Saved Application State 以及与它相关的项目/数据目录，列出与它相关的文件和目录。`,
'不要删除、移动或修改任何文件，也不要退出该应用。',
STRUCTURED_RULE,
].join('\n')
const settings = [
`请只读检查 Mac 上 ${target} 在本机留下的设置，只查不删：扫描 Preferences 偏好设置、LaunchAgents/LaunchDaemons、登录项、钥匙串条目（只列名称不读内容）、扩展与插件注册、以及应用本体路径本身。`,
'不要删除、移动或修改任何文件，不要改动任何系统设置，也不要退出该应用。',
STRUCTURED_RULE,
].join('\n')
return { files, settings}
}

const PATH_RE = /(?:~|\/)[^\s|，。；、"'`<>[\]{}()（）]+/g
const SIZE_RE = /(\d+(?:\.\d+)?\s*(?:TB|GB|MB|KB|B|字节))/i
const UNCERTAIN_RE = /不确定|需确认|不建议|归属不明|无法确认|跳过/

function groupOf(path: string, source: 'files' | 'settings', appPath?: string): FlowChecklistGroup {
if (appPath && path === appPath) return 'app'
if (/^\/Applications\/[^/]+\.app\/?$/.test(path) || /^\/System\/Applications\//.test(path)) return 'app'
return source === 'settings'? 'settings': 'files'
}

function extractFromOutput(output: string, source: 'files' | 'settings', appPath: string | undefined, into: Map<string, FlowChecklistItem>): void {
for (const line of output.split('\n')) {
// 结构化行「路径 | 大小 | 确定」优先：路径段可含空格（Application Support 等）
const structured = line.split('|')[0]?.trim() ?? ''
const paths = /^(?:~|\/)/.test(structured) ? [structured] : line.match(PATH_RE)
if (!paths) continue
const size = line.match(SIZE_RE)?.[1]?.replace(/\s+/g, ' ')
const uncertain = UNCERTAIN_RE.test(line)
for (const rawPath of paths) {
const path = rawPath.replace(/[.:：]+$/, '')
if (path.length < 2 || path === '/') continue
const existing = into.get(path)
if (existing) {
existing.uncertain = existing.uncertain || uncertain
existing.checked =!existing.uncertain
if (!existing.sizeText && size) existing.sizeText = size
continue
}
into.set(path, {
id: `chk-${into.size}-${path}`,
path,
sizeText: size,
group: groupOf(path, source, appPath),
uncertain,
checked:!uncertain,
})
}
}
}

/** 从两步查询输出提取合并清单：结构化行优先逐行解析路径；应用本体已知时恒入清单。 */
export function extractUninstallChecklist(
filesOutput: string,
settingsOutput: string,
appPath?: string,
): FlowChecklistItem[] {
const map = new Map<string, FlowChecklistItem>()
if (appPath) {
map.set(appPath, { id: `chk-app-${appPath}`, path: appPath, group: 'app', uncertain: false, checked: true})
}
extractFromOutput(filesOutput, 'files', appPath, map)
extractFromOutput(settingsOutput, 'settings', appPath, map)
const order: Record<FlowChecklistGroup, number> = { app: 0, files: 1, settings: 2}
return [...map.values()].sort((a, b) => order[a.group] - order[b.group] || a.path.localeCompare(b.path))
}

export function buildUninstallTrashPrompt(flow: Pick<UninstallFlow, 'appName' | 'appPath' | 'checklist' | 'rawFiles' | 'rawSettings'>): string {
const checked = (flow.checklist?? []).filter(i => i.checked)
const lines: string[] = [
`请卸载 Mac 上的 ${flow.appName}：先退出该应用（正在运行时先正常退出，退不掉就停下来汇报，不要强杀后继续删）。`,
]
if (checked.length > 0) {
lines.push('只把下面已确认的路径移到废纸篓（用 Finder 移到废纸篓的方式，不要永久删除、不要用 rm）：')
for (const item of checked) lines.push(`- ${item.path}${item.sizeText? `（${item.sizeText}）`: ''}`)
lines.push('清单之外的路径一律不处理；某条路径不存在或移不动就跳过并单独汇报，不要扩大范围。')
} else {
lines.push('下面是两路只读查询的原文。只把原文中明确标为可安全清理/确定的路径移到废纸篓（用 Finder 移到废纸篓的方式，不要永久删除、不要用 rm）；标为不确定、需确认或没写清的路径一律跳过。')
lines.push(`\n${flow.rawFiles?? ''}`)
lines.push(`\n${flow.rawSettings?? ''}`)
}
lines.push('移完后复扫一遍：确认已处理路径不在原处，汇报移走了哪些路径、各自大小、哪些跳过了及原因。')
return lines.join('\n')
}

export interface FlowTaskSnapshot {
status: string
note?: string
output: string[]
}

const FAILED_STATUSES = new Set(['failed', 'stopped', 'unresolved'])

/**
* 流程阶段推进（纯逻辑）：扫描期任一步失败即停在该步并带真实原因；
* 两步都完成才生成清单进确认门；删除步完成即流程完成。
* 返回 null 表示本轮无变化。
*/
export function advanceUninstallFlow(flow: UninstallFlow, tasks: Record<string, FlowTaskSnapshot | undefined>): UninstallFlow | null {
if (flow.phase === 'scanning') {
const files = flow.filesTaskId? tasks[flow.filesTaskId]: undefined
const settings = flow.settingsTaskId? tasks[flow.settingsTaskId]: undefined
for (const [step, task] of [['files', files], ['settings', settings]] as const) {
if (task && FAILED_STATUSES.has(task.status)) {
return {
...flow, phase: 'failed', failedStep: step, updatedAt: Date.now(),
error: task.note || task.output.slice(-3).join(' ') || '该步任务未完成',
}
}
}
if (files?.status === 'done' && settings?.status === 'done') {
const rawFiles = files.output.join('\n')
const rawSettings = settings.output.join('\n')
return {
...flow, phase: 'awaiting-confirm', confirmOpen: true, updatedAt: Date.now(),
rawFiles, rawSettings,
checklist: extractUninstallChecklist(rawFiles, rawSettings, flow.appPath),
}
}
return null
}
if (flow.phase === 'trashing') {
const trash = flow.trashTaskId? tasks[flow.trashTaskId]: undefined
if (!trash) return null
if (trash.status === 'done') return {...flow, phase: 'done', updatedAt: Date.now()}
if (FAILED_STATUSES.has(trash.status)) {
return {
...flow, phase: 'failed', failedStep: 'trash', updatedAt: Date.now(),
error: trash.note || trash.output.slice(-3).join(' ') || '删除步任务未完成',
}
}
return null
}
return null
}

export type FlowStepState = 'done' | 'running' | 'waiting' | 'idle' | 'failed'

/** 流程卡五步状态：查项目文件 / 查本机设置（并行）→ 确认清单 → 移到废纸篓 → 复扫汇报。 */
export function uninstallFlowSteps(flow: UninstallFlow, tasks: Record<string, FlowTaskSnapshot | undefined>): Array<{ id: string; label: string; state: FlowStepState}> {
const scanState = (taskId?: string): FlowStepState => {
const t = taskId? tasks[taskId]: undefined
if (!t) return 'idle'
if (t.status === 'done') return 'done'
if (FAILED_STATUSES.has(t.status)) return 'failed'
return 'running'
}
const files = scanState(flow.filesTaskId)
const settings = scanState(flow.settingsTaskId)
const confirm: FlowStepState = flow.phase === 'awaiting-confirm'? 'waiting'
: flow.phase === 'trashing' || flow.phase === 'done'? 'done'
: flow.phase === 'failed' && flow.failedStep === 'trash'? 'done': 'idle'
const trash: FlowStepState = flow.phase === 'done'? 'done'
: flow.phase === 'trashing'? 'running'
: flow.phase === 'failed' && flow.failedStep === 'trash'? 'failed': 'idle'
return [
{ id: 'files', label: '查项目/残留文件', state: files},
{ id: 'settings', label: '查本机设置', state: settings},
{ id: 'confirm', label: '确认清单', state: confirm},
{ id: 'trash', label: '移到废纸篓', state: trash},
{ id: 'rescan', label: '复扫汇报', state: flow.phase === 'done'? 'done': trash === 'running'? 'running': 'idle'},
]
}
