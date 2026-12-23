import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  Bot, Play, Square, Copy, Trash2, ShieldAlert, FolderLock, Settings2, LayoutList,
  CheckCircle2, XCircle, Clock3, Hourglass, Hand, ExternalLink, Repeat, ClipboardCheck,
  History, Trophy, Swords, FolderOpen, Paperclip, FolderPlus, FileText, Image as ImageIcon, Music, Video, Maximize2,
  LayoutTemplate, Pencil, Plus,
} from 'lucide-react'
import type { Account } from '../core/types'
import {
  AGENT_REGISTRY, agentDef, agentAvailability, buildCliInvocation, humanizeAgentError, buildShellEnv,
  parseDelegation, pickStartable, isHeavyTask, quotaGate, capCheck, parseCliUsage,
  loadAgentSettings, saveAgentSettings, loadAgentTasks, saveAgentTasks,
  loadDispatchDraft, saveDispatchDraft, resolveDispatchDraft, nextCardWorkdirOnSettingsChange, type AgentDispatchDraft,
  loadAgentLedger, saveAgentLedger, summarizeLedger, ledgerSpentSince,
  effectiveDispatch, multiAccountCapable, pickEntryLru, resolveBotExecutor, resolveBotVerifier,
  isAgentHidden, isAgentSelectable, agentSelectBlockReasons, dispatchTargetOptions, resolveDispatchTargetPreview, taskBoardGroup,
  parseSessionId, tierLabel, nativeEntryId,
  markAgentVerified, loginStateText, entryKeyEnvPairs, entryCredDecision, dshEntryKeyState, entryDisplayName, setEntryIdentity,
  type AgentDef, type AgentSettings, type AgentTask, type AgentTaskAttachment, type AgentLedgerEntry, type AgentDetectResult,
  type AgentAccountEntry,
} from '../core/agents'
import {
  classifyRelayFailure, pickRelayCandidate, buildRelayContextPack, relayTitle,
  buildMasterPrompt, parseMasterPlan, resolvePlanAgent, buildReviewPrompt, parseReviewVerdict,
} from '../core/agentRelay'
import {
  agentDetect, agentLaunchApp, agentRunStart, agentRunPoll, agentRunStop, agentRunCapture, agentClipboardWrite,
  agentVaultBaseline, agentVaultPoll, agentVaultList, agentVaultRestore, agentVaultDeleteEntries, agentVaultPrune,
  agentVaultStats, agentVaultDeleteBaseline, agentAccountsProbe,
  entryProbeIn, agentAgyUnlockKeychain, agentGitInfo, agentWorktreeAdd, agentWorktreeDiff,
  agentAttachmentWrite, agentProjectImport, agentTaskResultList, agentOpenExternalPath, listInstalledApps,
  type VaultStatsResult, type AgentAccountStatus, type AgentAccountProbeIn, type AgentTaskResultList, type InstalledAppInfo,
} from '../core/agentBridge'
import { AttachmentPicker } from './AttachmentPicker'
import { decodeAttachmentText, fileToAttachment, formatSize, isTextAttachment, type PickedAttachment } from '../core/attachments'
import { parseBinaryDocument } from '../core/documentParse'
import { extractVideoFrames, transcribeAudioAttachment } from '../core/mediaUnderstand'
import {
  AGENT_ATTACHMENT_MAX_BYTES, AGENT_ATTACHMENT_MAX_FILES, attachmentKindFor, attachmentKindLabel, attachmentOnlyText,
  buildAgentAttachmentPrompt, raceAttachmentBlock, type AgentExtractedBlock,
} from '../core/agentTaskAttachments'
import {
  pickRaceCandidates, raceSpeed, raceFreeShare, last7DaysTrend,
  type RaceCandidateInput,
} from '../core/agentRace'
import { AgentSessionsPanel, type SessionImportPayload } from './AgentSessionsPanel'
import { AgentRaceCompare } from './AgentRaceCompare'
import { MarkdownInline, MarkdownText } from './MarkdownText'
import { parseCliOutput, parseCliIdentity, cleanRawTailForDisplay } from '../core/agentOutput'
import { runDelivery, deliveryPresentation, deliveryChipLabel, createBridgeDeliveryProvider } from '../core/agentDelivery'
import { WORKSHOP_SKILLS, buildSkillTaskText, type WorkshopSkill } from '../core/workshopSkills'
import { buildUsageView, buildModelChoices, usageBarItems } from '../core/agentUsageView'
import { entryQuotaView, agentQuotaView, quotaHint, loadQuotaCache } from '../core/agentQuota'
import { DEVECO_FALLBACK_MODELS, DEVECO_VARIANTS, parseDevecoModels, resolveDevecoModel, devecoCaptureNote } from '../core/deveco'
import { AGENT_MODEL_SPECS, parseAgentModelList } from '../core/agentModels'
import {
  claimSessionPrune, getAgentWorkbenchCache, getDetectInFlight, isAgentDetectFresh, mergeDetectResults,
  setAgentWorkbenchCache, setDetectInFlight, shouldRefreshDetectBeforeDispatch, type AgentWorkbenchCache,
} from '../core/agentWorkbenchCache'
import type { QuotaSnapshot } from '../core/types'
import { loadProbeStore } from '../core/probeCenter'
import { onLocalStoreHydrated } from '../core/localStore'
import {
  formatBytes, formatDuration, mergeVaultUsage, splitVaultUsage, loadPruneLog, savePruneLog, planVaultPurge,
  type VaultEntry, type VaultPruneLog,
} from '../core/agentVault'
import { isDesktopApp } from '../core/openExternal'
import { isNativeApp, registerRemoteTaskHandlers, type RemoteTaskHandlers } from '../core/remoteAccess'
import {
  confirmRemotePairing, getRemoteSnapshot, rejectRemotePairing,
  setRemoteAuditSink, subscribeRemoteHost, syncRemoteHostWithSettings,
} from '../core/remoteHost'
import { RemotePhoneView } from './RemotePhoneView'
import {
  BOT_DISPATCH_POLL_MS, botDispatchTick, loadBotDispatchEnabled,
  loadBotDispatchMap, saveBotDispatchMap, type BotLocalTaskState,
} from '../core/botDispatch'
import { botTaskReportStatus, botTasksPending, hasAccountSession } from '../core/accountServer'
import { decryptSecret, verifyVault } from '../core/crypto'
import { resolveVaultPassword, tryKeychainAutoUnlock, VAULT_KEY_CANCELLED_ERROR } from '../core/persistentUnlock'
import { enginesFor } from '../data/engines'
import { PROVIDER_MAP } from '../data/providers'
import { AgentSettingsPanel } from './AgentSettingsPanel'
import {
  BUILTIN_SCRIPT_TEMPLATES, SCRIPT_TEMPLATE_CATEGORIES, firstPlaceholderRange, heavyModeLabel, inputAfterTemplateBadgeClose,
  loadCustomScriptTemplates, removeCustomScriptTemplate, resolveTemplateAgent, saveCustomScriptTemplates,
  upsertCustomScriptTemplate, validateScriptTemplateInput, type ScriptTemplate, type ScriptTemplateHeavyMode,
  parsePlaceholders, applyPlaceholderValues, replacePlaceholderInText, unfilledPlaceholders,
  loadRecentTemplateApps, rememberTemplateApp,
} from '../core/scriptTemplates'
import {
  UNINSTALL_FLOW_TEMPLATE, advanceUninstallFlow, buildUninstallScanPrompts, buildUninstallTrashPrompt,
  loadUninstallFlows, saveUninstallFlows, uninstallFlowSteps, visibleUninstallFlows, dismissUninstallFlow,
  type FlowChecklistGroup, type UninstallFlow,
} from '../core/scriptFlows'

type View = 'board' | 'vault' | 'settings' | 'sessions' | 'compare'

const STATUS_META: Record<AgentTask['status'], { label: string; cls: string }> = {
  queued: { label: '排队', cls: 'q' },
  'queued-heavy': { label: '排队等重活锁', cls: 'q' },
  'waiting-approval': { label: '等你放行', cls: 'wait' },
  'waiting-relay': { label: '等你确认接力', cls: 'wait' },
  running: { label: '运行中', cls: 'run' },
  manual: { label: '已打开 · 待粘贴', cls: 'man' },
  done: { label: '完成', cls: 'done' },
  failed: { label: '失败', cls: 'fail' },
  stopped: { label: '已停止', cls: 'stop' },
  unresolved: { label: '待处理', cls: 'unres' },
}

type TaskBoardFilter = 'all' | 'running' | 'pending' | 'completed'

const SETTLE_OPEN_KEY = 'acm.agents.settleOpen.v1'
const TASK_FILTER_KEY = 'acm.agents.taskFilter.v1'

function loadSettleOpen(): boolean {
  try { return localStorage.getItem(SETTLE_OPEN_KEY) === '1' } catch { return false }
}

function loadTaskBoardFilter(): TaskBoardFilter {
  try {
    const v = localStorage.getItem(TASK_FILTER_KEY)
    return v === 'running' || v === 'pending' || v === 'completed' ? v : 'all'
  } catch { return 'all' }
}

interface ReviewRun {
  runId: string
  cursor: number
  output: string[]
  reviewerId: string
  reviewerName: string
  kind: 'account' | 'shell'
  entryId?: string
  entryLabel?: string
  startedAt: number
}

let uidSeq = 0
const uid = () => `task-${Date.now()}-${++uidSeq}`

function AttachmentKindIcon({ kind }: { kind: AgentTaskAttachment['kind'] }) {
  if (kind === 'image' || kind === 'frame') return <ImageIcon size={13} />
  if (kind === 'audio') return <Music size={13} />
  if (kind === 'video') return <Video size={13} />
  if (kind === 'project') return <FolderPlus size={13} />
  if (kind === 'document' || kind === 'text') return <FileText size={13} />
  return <Paperclip size={13} />
}

function pendingAttachmentStatus(a: PickedAttachment): string {
  const kind = attachmentKindFor(a.name, a.mime)
  const ext = a.name.split('.').pop()?.toLowerCase() ?? ''
  if (kind === 'image') return '图片'
  if (kind === 'audio') return '待转写'
  if (kind === 'video') return '待抽帧'
  if (ext === 'doc') return '未解析格式'
  if (kind === 'text' || ext === 'pdf' || ext === 'docx' || isTextAttachment(a)) return '待解析正文'
  if (kind === 'document') return '未解析格式'
  return '文件'
}

export function AgentWorkbench({ accounts, quotas, sessionPwd, notify, onUnlocked, onAutoUnlocked, onAudit, onOpenAudit }: {
  accounts: Account[]
  /** v0.1.538：AppState 额度快照（账户卡/派活选择器的剩余额度与 Key 管理同源） */
  quotas: QuotaSnapshot[]
  sessionPwd: string
  notify: (m: string, kind?: 'ok' | 'err') => void
  /** v0.1.543：远程访问的一切操作经此进审计日志（App 的 audit 回调） */
  onAudit?: (action: string, detail?: string) => void
  /** v0.1.543：远程访问卡的审计入口（跳设置 · 审计日志） */
  onOpenAudit?: () => void
  /** v0.1.518：原地解锁框验密成功后把密码按 manual 态接管进 App 会话（App 既有
   *  effect 会按「保持解锁」开关把主密码写进系统钥匙串，供以后启动自动恢复） */
  onUnlocked?: (pwd: string) => void
  /** v0.1.518：钥匙串静默恢复成功后把密码按 auto 态接管进 App 会话 */
  onAutoUnlocked?: (pwd: string) => void
}) {
  const desktop = isDesktopApp()
  const [view, setView] = useState<View>('board')
  const [settings, setSettings] = useState<AgentSettings>(() => loadAgentSettings())
  // v0.1.538：账号型额度探测结果的本机缓存（与设置卡共用同一份口径，只存百分比）
  const [quotaCache] = useState(loadQuotaCache)
  // v0.1.582：首屏先用会话缓存渲染，探测后台回填；重挂载不再从空状态等探测
  const [initialCache] = useState<AgentWorkbenchCache>(() => getAgentWorkbenchCache())
  const [detectMap, setDetectMap] = useState<Record<string, AgentDetectResult>>(initialCache.detectMap)
  const [tasks, setTasks] = useState<AgentTask[]>(() => loadAgentTasks())
  const [ledger, setLedger] = useState<AgentLedgerEntry[]>(() => loadAgentLedger())
  const [vaultEntries, setVaultEntries] = useState<VaultEntry[]>(initialCache.vaultEntries)
  const [vaultStats, setVaultStats] = useState<VaultStatsResult>(initialCache.vaultStats)
  const [pruneLog, setPruneLog] = useState<VaultPruneLog | null>(() => loadPruneLog())
  const [cleanConfirmId, setCleanConfirmId] = useState<string | null>(null)
  // v0.1.627：一键删除全部备份确认弹窗 + 执行中态
  const [vaultPurgeOpen, setVaultPurgeOpen] = useState(false)
  const [vaultPurgeBusy, setVaultPurgeBusy] = useState(false)
  const [vaultEntriesExpanded, setVaultEntriesExpanded] = useState(false)
  const [accountStatus, setAccountStatus] = useState<Record<string, AgentAccountStatus>>(initialCache.accountStatus)
  const [detectPending, setDetectPending] = useState(() => desktop && !isAgentDetectFresh(initialCache.fullDetectAt, Date.now()))
  // v0.1.626：DevEco 模型清单动态拉取（deveco models），拉不到回落内置两模型并标注
  const [devecoModels, setDevecoModels] = useState<{ models: string[]; fromFallback: boolean; note: string }>({ models: [...DEVECO_FALLBACK_MODELS], fromFallback: true, note: '' })
  const devecoCliPath = detectMap.deveco?.cliPath ?? ''
  useEffect(() => {
    if (!desktop || !devecoCliPath) return
    let alive = true
    void agentRunCapture('deveco', ['models'], '', 20000)
      .then(r => {
        if (!alive) return
        const parsed = parseDevecoModels(r.lines.join('\n'))
        const note = devecoCaptureNote('deveco models', r)
          || (parsed.fromFallback ? 'deveco models 输出里没解析到模型行' : '')
        setDevecoModels({ ...parsed, note })
      })
      .catch((e: unknown) => {
        if (alive) setDevecoModels({ models: [...DEVECO_FALLBACK_MODELS], fromFallback: true, note: devecoCaptureNote('deveco models', null, e instanceof Error ? e.message : String(e)) })
      })
    return () => { alive = false }
  }, [desktop, devecoCliPath])
  // v0.1.717：其他 Agent 模型清单动态拉取（agy/opencode/pi），选中目标时拉
  const [dynModels, setDynModels] = useState<Record<string, string[]>>({})
  // v0.1.519（①）：派活卡草稿快照（挂载时读一次；恢复口径见 resolveDispatchDraft）
  const [initialDraft] = useState<AgentDispatchDraft>(() =>
    resolveDispatchDraft(loadDispatchDraft(), loadAgentSettings().vault.workdir))
  const [entryPick, setEntryPick] = useState<string>(initialDraft.entryPick)
  // v0.1.509（A–D）：# 面板原生命令/技能的待生效选择、交接弹窗、用量弹层
  const [pendingReview, setPendingReview] = useState(false)
  const [skillPick, setSkillPick] = useState<WorkshopSkill | null>(null)
  const [handoverFor, setHandoverFor] = useState<AgentTask | null>(null)
  const [hovKey, setHovKey] = useState('')
  const [hovModelId, setHovModelId] = useState('')
  const [usageOpen, setUsageOpen] = useState(false)
  const [settleOpen, setSettleOpen] = useState(loadSettleOpen)
  const [taskFilter, setTaskFilter] = useState<TaskBoardFilter>(loadTaskBoardFilter)
  const [completedExpanded, setCompletedExpanded] = useState(false)
  const usage = useMemo(() => buildUsageView(ledger, loadProbeStore()), [ledger])
  // v0.1.512（②）：赛马模式与付费放行面板、对比层定位
  const [raceMode, setRaceMode] = useState(false)
  const [raceNotice, setRaceNotice] = useState<{ text: string; plain?: boolean } | null>(null)
  const [raceApproval, setRaceApproval] = useState<{
    text: string; repo: string
    chosen: Array<RaceCandidateInput & { speed: { basis: string } }>
    needsApproval: Array<RaceCandidateInput & { speed: { basis: string } }>
  } | null>(null)
  const [compareRaceId, setCompareRaceId] = useState<string | null>(null)
  const [input, setInput] = useState(initialDraft.input)
  const [targetAgent, setTargetAgent] = useState<string>(initialDraft.targetAgent)
  useEffect(() => {
    const spec = AGENT_MODEL_SPECS[targetAgent]
    if (!desktop || !spec?.listArgs || dynModels[targetAgent]) return
    let alive = true
    void agentRunCapture(targetAgent, spec.listArgs, '', 20000)
      .then(r => { if (alive) setDynModels(prev => ({ ...prev, [targetAgent]: parseAgentModelList(r.lines.join('\n')) })) })
      .catch(() => { if (alive) setDynModels(prev => ({ ...prev, [targetAgent]: [] })) })
    return () => { alive = false }
  }, [desktop, targetAgent, dynModels])
  const [workdir, setWorkdir] = useState(initialDraft.workdir)
  const [heavyMode, setHeavyMode] = useState<'auto' | 'heavy' | 'light'>(initialDraft.heavyMode)
  const [outsideOk, setOutsideOk] = useState(initialDraft.outsideOk)
  // v0.1.581：派活附件（普通文件 + 项目文件夹/zip）；提交时先落盘再建任务
  const [pendingAttachments, setPendingAttachments] = useState<PickedAttachment[]>([])
  const [pendingProject, setPendingProject] = useState<{ kind: 'folder' | 'zip'; sourcePath: string; name: string } | null>(null)
  const [attachPickerOpen, setAttachPickerOpen] = useState(false)
  const [dispatchBusy, setDispatchBusy] = useState(false)
  const [expandOpen, setExpandOpen] = useState(false)
  const [projectMenuOpen, setProjectMenuOpen] = useState(false)
  // v0.1.586：脚本模板（预置 + 自定义）；应用只填派活卡，不自动派活
  const [customTemplates, setCustomTemplates] = useState<ScriptTemplate[]>(() => loadCustomScriptTemplates())
  const [templateOpen, setTemplateOpen] = useState(false)
  const [templateNotice, setTemplateNotice] = useState('')
  const [appliedTemplate, setAppliedTemplate] = useState<{ id: string; name: string; text: string; flowKind?: 'uninstall-app' } | null>(null)
  // v0.1.589：占位符补全（字段值实时替换正文）+ 应用选择器 + 流程模板记录
  const [placeholderValues, setPlaceholderValues] = useState<Record<string, string>>({})
  const [fillAlert, setFillAlert] = useState(false)
  const [installedApps, setInstalledApps] = useState<InstalledAppInfo[]>([])
  const [appsLoadError, setAppsLoadError] = useState('')
  const [recentApps, setRecentApps] = useState<string[]>(() => loadRecentTemplateApps())
  const [selectedAppPath, setSelectedAppPath] = useState('')
  const [appPickerOpen, setAppPickerOpen] = useState(false)
  const fillFieldRefs = useRef(new Map<string, HTMLInputElement>())
  const [flows, setFlows] = useState<UninstallFlow[]>(() => loadUninstallFlows())
  const [templateForm, setTemplateForm] = useState<null | {
    id?: string; name: string; text: string; agentId: string; heavyMode: ScriptTemplateHeavyMode; method: string; desc: string
  }>(null)
  const [templateFormError, setTemplateFormError] = useState('')
  const templateNoticeTimerRef = useRef<number | null>(null)
  const [resultMap, setResultMap] = useState<Record<string, AgentTaskResultList>>({})
  const [changesOpen, setChangesOpen] = useState<Record<string, boolean>>({})
  const [, setNowTick] = useState(0)
  // v0.1.518：派活取 Key 时的原地解锁框（密码输入/错误提示/校验中）
  const [unlockPromptOpen, setUnlockPromptOpen] = useState(false)
  const [unlockInput, setUnlockInput] = useState('')
  const [unlockError, setUnlockError] = useState('')
  const [unlockBusy, setUnlockBusy] = useState(false)

  const tasksRef = useRef(tasks)
  tasksRef.current = tasks
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const accountsRef = useRef(accounts)
  accountsRef.current = accounts
  const quotasRef = useRef(quotas)
  quotasRef.current = quotas
  const sessionPwdRef = useRef(sessionPwd)
  sessionPwdRef.current = sessionPwd
  const detectMapRef = useRef(detectMap)
  detectMapRef.current = detectMap
  const accountStatusRef = useRef(accountStatus)
  accountStatusRef.current = accountStatus
  const ledgerRef = useRef(ledger)
  ledgerRef.current = ledger
  const vaultEntriesRef = useRef(vaultEntries)
  vaultEntriesRef.current = vaultEntries
  const reviewRunsRef = useRef(new Map<string, ReviewRun>())
  // v0.1.512（②）：赛马交叉审查的运行表（key = 被审任务 id）与已发起标记（防重复发起）
  const raceReviewRunsRef = useRef(new Map<string, ReviewRun>())
  const raceReviewStartedRef = useRef(new Set<string>())
  const cursorsRef = useRef(new Map<string, number>())
  const outputsRef = useRef(new Map<string, string[]>())
  const startingRef = useRef(new Set<string>())
  const stoppedRef = useRef(new Set<string>())
  const baselinedRef = useRef(new Set<string>())
  const vaultPolledAtRef = useRef(new Map<string, number>())
  const resultFetchedRef = useRef(new Set<string>())
  const sessionStartRef = useRef(Date.now())

  // v0.1.519（①）：原先有个 [targetAgent] effect 在换目标时把 entryPick 重置为
  // auto——它会把草稿恢复的条目选择、以及 # 面板点别家条目刚设好的 entryPick
  // 一并冲掉。改为只在目标下拉的 onChange 里显式重置（真正的用户换人动作）。

  // v0.1.519（①）：草稿即时落盘——字段一变先更新快照，250ms 防抖写文件层；
  // 组件卸载（切换模块）时立即冲刷，刚敲完字就切走也不丢。
  const draftRef = useRef<AgentDispatchDraft>(initialDraft)
  useEffect(() => {
    draftRef.current = { input, targetAgent, entryPick, workdir, heavyMode, outsideOk }
    const t = window.setTimeout(() => saveDispatchDraft(draftRef.current), 250)
    return () => window.clearTimeout(t)
  }, [input, targetAgent, entryPick, workdir, heavyMode, outsideOk])
  useEffect(() => () => { saveDispatchDraft(draftRef.current) }, [])

  // v0.1.558（③）：工作目录双向同步——事实源是设置里的保险箱默认工作目录
  // （vault.workdir，远程派活校验认它），派活卡字段是镜像。此前卡上改了
  // 不回写、远程派活被 vault 校验拦住，用户在两处之间被坑（真机实证）。
  // 口径：卡失焦/回车确认 → 回写 vault.workdir；设置侧改动 → 卡没分叉过
  // （值仍等于上次对齐值）才跟随，分叉了不打断（下次失焦再对齐）。
  const workdirRef = useRef(workdir)
  workdirRef.current = workdir
  const syncedWorkdirRef = useRef(loadAgentSettings().vault.workdir)
  const commitCardWorkdir = useCallback(() => {
    const v = workdirRef.current
    if (v === settingsRef.current.vault.workdir) { syncedWorkdirRef.current = v; return }
    syncedWorkdirRef.current = v
    setSettings(prev => (prev.vault.workdir === v ? prev : { ...prev, vault: { ...prev.vault, workdir: v } }))
  }, [])
  useEffect(() => {
    const sv = settings.vault.workdir
    const next = nextCardWorkdirOnSettingsChange(workdirRef.current, syncedWorkdirRef.current, sv)
    if (next !== workdirRef.current) setWorkdir(next)
    if (workdirRef.current === syncedWorkdirRef.current) syncedWorkdirRef.current = sv
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.vault.workdir])

  useEffect(() => { saveAgentSettings(settings) }, [settings])
  useEffect(() => { saveUninstallFlows(flows) }, [flows])
  useEffect(() => { saveAgentTasks(tasks) }, [tasks])
  useEffect(() => { saveAgentLedger(ledger) }, [ledger])

  // v0.1.581：带附件任务结束后读取结果目录，任务卡展示交付文件
  useEffect(() => {
    if (!desktop) return
    const terminal = new Set(['done', 'failed', 'stopped', 'unresolved'])
    for (const task of tasks) {
      if (!task.attachments?.length || !task.workdir || !terminal.has(task.status)) continue
      const resultTaskId = task.resultDir?.split('/').pop() || task.id
      const key = `${task.id}:${resultTaskId}:${task.endedAt ?? 0}`
      if (resultFetchedRef.current.has(key)) continue
      resultFetchedRef.current.add(key)
      void agentTaskResultList(resultTaskId, task.workdir)
        .then(list => setResultMap(prev => ({ ...prev, [task.id]: list })))
        .catch(() => setResultMap(prev => ({ ...prev, [task.id]: { dir: '', relativeDir: task.resultDir ?? '', total: 0, totalBytes: 0, files: [] } })))
    }
  }, [desktop, tasks])

  // v0.1.510：文件层对账完成后重读三份数据 + 清理记录——首屏先用 localStorage
  // 镜像渲染，文件（事实源）到达后纠正，更新重置存储时靠这一步恢复开关/任务/账本
  useEffect(() => onLocalStoreHydrated(() => {
    setSettings(loadAgentSettings())
    setTasks(loadAgentTasks())
    setFlows(loadUninstallFlows())
    setLedger(loadAgentLedger())
    setPruneLog(loadPruneLog())
    // v0.1.519（①）：文件层对账后按「草稿优先」重套派活卡六字段——首屏镜像里
    // 没草稿时不能让设置默认工作目录把文件里的草稿盖掉（旧版此处只回填默认目录）。
    const d = resolveDispatchDraft(loadDispatchDraft(), loadAgentSettings().vault.workdir)
    setInput(d.input); setTargetAgent(d.targetAgent); setEntryPick(d.entryPick)
    setWorkdir(d.workdir); setHeavyMode(d.heavyMode); setOutsideOk(d.outsideOk)
    syncedWorkdirRef.current = loadAgentSettings().vault.workdir
  }), [])

  const updateTask = useCallback((id: string, patch: Partial<AgentTask>) => {
    setTasks(prev => prev.map(t => (t.id === id ? { ...t, ...patch } : t)))
  }, [])

  const addLedger = useCallback((e: AgentLedgerEntry) => {
    setLedger(prev => [e, ...prev].slice(0, 500))
  }, [])

  const refreshVault = useCallback(async () => {
    const [list, stats] = await Promise.all([agentVaultList(), agentVaultStats()])
    setVaultEntries(list)
    setVaultStats(stats)
    setAgentWorkbenchCache({ vaultEntries: list, vaultStats: stats, vaultAt: Date.now() })
  }, [])

  /** 执行清理并把结果记一行（视图里展示最近一次清理记录） */
  const runPrune = useCallback(async (trigger: string) => {
    const s = settingsRef.current
    const removed = await agentVaultPrune(s.vault.retentionDays, s.vault.capGB * 1024 * 1024 * 1024)
    if (removed > 0) {
      const rec = { at: Date.now(), removed, trigger }
      savePruneLog(rec)
      setPruneLog(rec)
    }
    void refreshVault()
    return removed
  }, [refreshVault])

  const refreshAccountStatus = useCallback(async () => {
    // 多账户条目登录态探测（只查凭据文件/状态目录在不在）；无条目的单账户 Agent 用合成原生条目探测
    const probes: AgentAccountProbeIn[] = []
    for (const e of settingsRef.current.accounts) {
      const d = agentDef(e.agentId)
      if (d) { const p = entryProbeIn(d, e); if (p) probes.push(p) }
    }
    for (const d of AGENT_REGISTRY) {
      if (!multiAccountCapable(d)) {
        const p = entryProbeIn(d, { id: nativeEntryId(d.id), credDir: 'native' })
        if (p) probes.push(p)
      }
    }
    if (!probes.length) return getAgentWorkbenchCache()
    const statuses = await agentAccountsProbe(probes)
    const smap: Record<string, AgentAccountStatus> = {}
    for (const st of statuses) smap[st.entryId] = st
    accountStatusRef.current = smap
    setAccountStatus(smap)
    return setAgentWorkbenchCache({ accountStatus: smap })
  }, [])

  const applyDetect = useCallback((results: AgentDetectResult[], mode: 'fast' | 'full') => {
    const merged = mergeDetectResults(detectMapRef.current, results, mode)
    detectMapRef.current = merged
    setDetectMap(merged)
    return setAgentWorkbenchCache({
      detectMap: merged,
      detectAt: Date.now(),
      ...(mode === 'full' ? { fullDetectAt: Date.now() } : {}),
    })
  }, [])

  /** 把模块缓存同步回当前实例（重挂载后复用在途探测时，旧实例的 setState 已失效） */
  const syncDetectFromCache = useCallback(() => {
    const c = getAgentWorkbenchCache()
    detectMapRef.current = c.detectMap
    setDetectMap(c.detectMap)
    accountStatusRef.current = c.accountStatus
    setAccountStatus(c.accountStatus)
    setDetectPending(false)
    return c
  }, [])

  const runDetect = useCallback(async (): Promise<AgentWorkbenchCache> => {
    if (!desktop) return getAgentWorkbenchCache()
    const existing = getDetectInFlight()
    if (existing) {
      await existing
      return syncDetectFromCache()
    }
    const probes = AGENT_REGISTRY.map(a => ({
      id: a.id, appNames: a.appNames, bundleIds: a.bundleIds, cliNames: a.cliNames,
    }))
    const run = (async () => {
      setDetectPending(true)
      try {
        // 先快速探测回填首屏，再完整补全（shell which/mdfind/版本行都在完整层）
        applyDetect(await agentDetect(probes, 'fast'), 'fast')
        applyDetect(await agentDetect(probes, 'full'), 'full')
        return await refreshAccountStatus()
      } finally {
        setDetectPending(false)
      }
    })()
    setDetectInFlight(run)
    try { return await run } finally {
      if (getDetectInFlight() === run) setDetectInFlight(null)
    }
  }, [desktop, applyDetect, refreshAccountStatus, syncDetectFromCache])

  /** 派活前新鲜度闸门：完整探测超过 60 秒或尚未完成时，先等一轮刷新再判定。 */
  const ensureFreshDetect = useCallback(async (): Promise<AgentWorkbenchCache> => {
    if (!desktop) return getAgentWorkbenchCache()
    if (!shouldRefreshDetectBeforeDispatch(getAgentWorkbenchCache(), Date.now())) {
      return getAgentWorkbenchCache()
    }
    return runDetect()
  }, [desktop, runDetect])

  useEffect(() => {
    if (!desktop) return
    // 首屏已用缓存渲染；缓存新鲜时不重跑探测，过期才后台分级刷新；
    // 上一轮探测还在途时复用它（完成后把缓存同步回本实例）
    if (!isAgentDetectFresh(getAgentWorkbenchCache().fullDetectAt, Date.now()) || getDetectInFlight()) {
      void runDetect()
    }
    void refreshVault()
    // 保险箱清理与打开页面无关：每会话最多一次，延后到空闲时执行
    if (claimSessionPrune()) {
      const idle = window as unknown as { requestIdleCallback?: (cb: () => void) => number }
      if (idle.requestIdleCallback) idle.requestIdleCallback(() => { void runPrune('启动自动清理') })
      else window.setTimeout(() => { void runPrune('启动自动清理') }, 1500)
    }
  }, [desktop, runDetect, refreshVault, runPrune])

  // 运行中任务的耗时刷新
  useEffect(() => {
    const t = window.setInterval(() => {
      if (tasksRef.current.some(x => x.status === 'running')) setNowTick(n => n + 1)
    }, 1000)
    return () => window.clearInterval(t)
  }, [])

  // ---- v0.1.518：派活取 Key 的按需解锁（静默恢复 → 原地弹框 → 自动续跑） ----
  // Ethan 定案：不许再把用户赶去 Key 页解锁再重派。编排决策在 persistentUnlock
  // 的 resolveVaultPassword（单测覆盖）；这里负责弹框与会话接管。
  const onUnlockedRef = useRef(onUnlocked)
  onUnlockedRef.current = onUnlocked
  const onAutoUnlockedRef = useRef(onAutoUnlocked)
  onAutoUnlockedRef.current = onAutoUnlocked
  const unlockPromiseRef = useRef<Promise<string | null> | null>(null)
  const unlockResolveRef = useRef<((pwd: string | null) => void) | null>(null)
  const ensuredPwdRef = useRef('')
  // 会话被上锁后清掉本组件缓存的密码，下次取 Key 重新走一遍编排
  useEffect(() => { if (!sessionPwd) ensuredPwdRef.current = '' }, [sessionPwd])

  /** 原地弹解锁框：并发派活共用同一个框、同一份等待；成功返回密码，取消返回 null */
  const promptVaultUnlock = useCallback((): Promise<string | null> => {
    if (!unlockPromiseRef.current) {
      unlockPromiseRef.current = new Promise<string | null>(resolve => { unlockResolveRef.current = resolve })
      setUnlockInput('')
      setUnlockError('')
      setUnlockPromptOpen(true)
    }
    return unlockPromiseRef.current
  }, [])

  const settleUnlockPrompt = useCallback((pwd: string | null) => {
    const resolve = unlockResolveRef.current
    unlockResolveRef.current = null
    unlockPromiseRef.current = null
    setUnlockPromptOpen(false)
    setUnlockInput('')
    setUnlockError('')
    resolve?.(pwd)
  }, [])

  /** 解锁框确认：验主密码（与各页既有解锁同一条 verifyVault），通过才接管会话并续跑刚才的派活 */
  const submitUnlockPrompt = useCallback(async () => {
    const pwd = unlockInput
    if (!pwd || unlockBusy) return
    setUnlockBusy(true)
    try {
      const ok = await verifyVault(pwd)
      if (!ok) { setUnlockError('主密码错误，请重新输入'); return }
      onUnlockedRef.current?.(pwd)
      settleUnlockPrompt(pwd)
    } finally { setUnlockBusy(false) }
  }, [unlockInput, unlockBusy, settleUnlockPrompt])

  /** 取 Key 前拿到主密码：会话/缓存已有直接用；没有先静默试钥匙串恢复，再原地弹框 */
  const ensureVaultPwd = useCallback(async (): Promise<string | null> => {
    const known = sessionPwdRef.current || ensuredPwdRef.current
    if (known) return known
    const outcome = await resolveVaultPassword('', { recover: tryKeychainAutoUnlock, prompt: promptVaultUnlock })
    if (outcome.status !== 'ready') return null
    ensuredPwdRef.current = outcome.pwd
    if (outcome.via === 'recovered') onAutoUnlockedRef.current?.(outcome.pwd)
    return outcome.pwd
  }, [promptVaultUnlock])

  /** 供 Key 环境构建（派活与审查共用）：绑定账户时解密注入，Key 只进子进程环境变量 */
  const buildRunEnv = useCallback(async (def: AgentDef, st: AgentSettings, modelOverride?: string): Promise<{ envPairs: Array<[string, string]> } | { error: string }> => {
    const binding = st.bindings[def.id]
    if (binding?.kind === 'account') {
      const acct = accountsRef.current.find(a => a.id === binding.accountId)
      if (!acct?.encryptedKey) return { error: '绑定的账户不存在或没有 Key，已取消派活' }
      const pwd = await ensureVaultPwd()
      if (!pwd) return { error: VAULT_KEY_CANCELLED_ERROR }
      let plain = ''
      try { plain = await decryptSecret(acct.encryptedKey, pwd) } catch { return { error: '解密绑定账户的 Key 失败，已取消派活' } }
      const modelId = modelOverride ?? enginesFor(acct.providerId)[0]?.id
      return { envPairs: Object.entries(buildShellEnv(binding, acct, plain, modelId, def.id)) }
    }
    return { envPairs: Object.entries(buildShellEnv(binding, undefined, undefined, undefined, def.id)) }
  }, [ensureVaultPwd])

  /** v0.1.517：DSH 条目 Key 注入——条目绑了 Key 管理的 DeepSeek 账户时，解密后以
   *  DEEPSEEK_API_KEY 注入子进程环境（官方路线认这个变量，2026-11-28 真机验通）。
   *  没绑定返回空（照常派活：用户可能已在 DSH 网页版模型页存过 Key，失败再走人话指引）。
   *  Key 只进子进程环境，不落盘、不进日志（要记也只记变量名）。 */
  const buildDshEntryEnv = useCallback(async (entry: AgentAccountEntry | undefined): Promise<{ pairs: Array<[string, string]> } | { error: string }> => {
    const binding = entry?.keyBinding
    if (!entry || binding?.kind !== 'account') return { pairs: [] }
    const acct = accountsRef.current.find(a => a.id === binding.accountId)
    if (!acct?.encryptedKey) return { error: '条目绑定的 DeepSeek 账户不存在或没有 Key，已取消派活（到设置 · Agent 管理的 DSH 条目里重新绑定）' }
    const pwd = await ensureVaultPwd()
    if (!pwd) return { error: VAULT_KEY_CANCELLED_ERROR }
    let plain = ''
    try { plain = await decryptSecret(acct.encryptedKey, pwd) } catch { return { error: '解密绑定账户的 Key 失败，已取消派活' } }
    return { pairs: entryKeyEnvPairs(entry, plain) }
  }, [ensureVaultPwd])

  /** 多账户条目解析：定条目 + 凭据目录环境变量。未登录（探测确定）/ 凭据目录
   *  真的不在了时给出 error，绝不拿其他账户顶替——用错账户比停住更糟。
   *  v0.1.533：状态改「派活当下现查」这一个条目，不再吃页面挂载时的探测快照：
   *  快照里没有设置页里刚新建的条目，旧实现把状态缺失误报成「读不到该账户的
   *  凭据目录」秒拒派活（2026-11-29 真机实证：全新未登录的 agy 隔离条目目录
   *  明明在、记录也在，却 0ms 被拒）。裁决口径在 entryCredDecision（纯函数）：
   *  目录真缺失与还没登录分开报，后者带该条目的终端登录命令全文。 */
  const resolveEntryCred = useCallback(async (def: AgentDef, preferredEntryId?: string):
    Promise<{ entry?: AgentAccountEntry; pairs: Array<[string, string]>; error?: string }> => {
    if (!multiAccountCapable(def)) return { pairs: [] }
    const st = settingsRef.current
    const entry = st.accounts.find(e => e.id === preferredEntryId && e.agentId === def.id)
      ?? pickEntryLru(st.accounts.filter(e => e.agentId === def.id))
    if (!entry) return { pairs: [] }
    let status = accountStatusRef.current[entry.id]
    const probeIn = entryProbeIn(def, entry)
    if (probeIn) {
      const [fresh] = await agentAccountsProbe([probeIn])
      if (fresh) {
        status = fresh
        setAccountStatus(prev => ({ ...prev, [fresh.entryId]: fresh }))
      }
    }
    const decision = entryCredDecision(def, entry, status)
    if (!decision.ok) return { entry, pairs: [], error: decision.error }
    // env 型注入凭据目录变量；home 型（Antigravity）注入 HOME=<条目目录>
    return { entry, pairs: decision.pairs }
  }, [])

  const touchEntryUsed = useCallback((entryId: string) => {
    setSettings(prev => ({ ...prev, accounts: prev.accounts.map(e => (e.id === entryId ? { ...e, lastUsedAt: Date.now() } : e)) }))
  }, [])

  /** v0.1.512（④）：HOME 型条目（Antigravity 隔离账户）派活前先解锁它自己的钥匙串
   *  （重启/睡醒后会锁上）；原生条目与 env 型条目不需要。失败返回人话原因、调用方停住。 */
  const ensureEntryUnlocked = useCallback(async (def: AgentDef, entry?: AgentAccountEntry): Promise<string | null> => {
    if (def.credIsolation !== 'home' || !entry || entry.credDir !== 'isolated') return null
    try {
      await agentAgyUnlockKeychain(entry.id)
      return null
    } catch (e) {
      return e instanceof Error ? e.message : String(e)
    }
  }, [])

  /** 派生任务（接力 / 主控子任务）过闸：付费账户先停住等放行；超上限落待处理，不静默丢弃 */
  const prepareDerivedTask = useCallback((base: AgentTask): AgentTask => {
    const st = settingsRef.current
    const def = agentDef(base.agentId)
    if (!def) return { ...base, status: 'unresolved', note: '目标 Agent 定义丢失' }
    const gate = quotaGate(st, def, st.bindings[base.agentId], accountsRef.current)
    if (gate.decision === 'approval') return { ...base, status: 'waiting-approval', approvalReason: gate.reason }
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0)
    const cap = capCheck(st, ledgerSpentSince(ledgerRef.current, startOfDay.getTime()), ledgerSpentSince(ledgerRef.current, sessionStartRef.current))
    if (cap === 'over-stop') {
      return { ...base, status: 'unresolved', note: '已达到额度护栏上限（单会话/每日），已停住；到设置 · 额度护栏调整上限后，点任务卡上的「换人」或重新派发' }
    }
    return base
  }, [])

  /** 沿接力链回溯收集整条链的任务（从当前任务到源头） */
  const relayChainOf = useCallback((orig: AgentTask): AgentTask[] => {
    const chain: AgentTask[] = []
    const seen = new Set<string>()
    let cur: AgentTask | undefined = orig
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id)
      chain.push(cur)
      cur = cur.relayFromId ? tasksRef.current.find(t => t.id === cur!.relayFromId) : undefined
    }
    return chain
  }, [])

  /** 真正执行接力：打包上下文 → 生成接棒任务（过闸入队）→ 原任务标「已接力 → XX」 */
  const doRelay = useCallback(async (orig: AgentTask, candidateId: string, reasonLabel: string, opts?: { entryId?: string; modelLabel?: string; modelTargetId?: string }) => {
    const candDef = agentDef(candidateId)
    if (!candDef) return
    // 条目级接力：同平台换账户续跑——接棒条目不能是原条目本身；换账户后会话不通用，走上下文打包
    let succEntryId: string | undefined
    let succEntryLabel: string | undefined
    if (multiAccountCapable(candDef)) {
      const cands = settingsRef.current.accounts.filter(e => e.agentId === candDef.id && e.enabled)
      const entry = opts?.entryId
        ? cands.find(e => e.id === opts.entryId)
        : candDef.id === orig.agentId
          ? pickEntryLru(cands.filter(e => e.id !== orig.accountEntryId))
          : pickEntryLru(cands)
      if (!entry && candDef.id === orig.agentId) {
        updateTask(orig.id, {
          status: 'unresolved', relayProposal: undefined,
          note: `无人可接力：${candDef.name} 没有其他已启用的账户条目可换（同平台换账户续跑需要至少两个条目）`,
        })
        return
      }
      succEntryId = entry?.id
      succEntryLabel = entry ? entryDisplayName(entry) : undefined
    }
    const chain = relayChainOf(orig)
    const root = chain[chain.length - 1] ?? orig
    const chainIds = new Set(chain.map(t => t.id))
    const freshEntries = await agentVaultList().catch(() => vaultEntriesRef.current)
    const changedFiles = [...new Set(freshEntries.filter(e => chainIds.has(e.taskId)).map(e => e.originalPath))]
    const outputText = (outputsRef.current.get(orig.id) ?? orig.output).join('\n')
    const packInput = {
      originalText: root.text,
      originalTitle: root.title ?? root.text,
      fromAgentName: orig.agentName,
      reason: reasonLabel,
      workdir: orig.workdir,
      output: outputText,
      changedFiles,
      lastStatus: orig.status === 'manual' || orig.relayFromStatus === 'manual'
        ? '桌面应用已打开待粘贴，用户标记额度耗尽'
        : `失败（退出码 ${orig.exitCode ?? '—'}）`,
    }
    // 交接指定模型：仅当接棒者是空壳型且绑定的正是该模型所属的自有账户时，引擎 id 才注入 env 真生效
    let hovEngineId: string | undefined
    if (opts?.modelTargetId?.startsWith('own:')) {
      const parts = opts.modelTargetId.split(':')
      const binding = settingsRef.current.bindings[candDef.id]
      if (binding?.kind === 'account' && binding.accountId === parts[1] && parts[2]) hovEngineId = parts[2]
    }
    const successor = prepareDerivedTask({
      id: uid(), text: buildRelayContextPack(packInput), title: relayTitle(packInput),
      agentId: candDef.id, agentName: candDef.name, kind: candDef.kind,
      workdir: orig.workdir, heavy: orig.heavy, outsideOk: orig.outsideOk,
      attachments: root.attachments, resultDir: root.resultDir,
      status: 'queued', output: [], createdAt: Date.now(),
      relayFromId: orig.id, relayReason: reasonLabel,
      accountEntryId: succEntryId, accountEntryLabel: succEntryLabel,
      handoverModel: opts?.modelLabel, handoverEngineId: hovEngineId,
      note: opts?.modelLabel ? `交接指定模型：${opts.modelLabel}${hovEngineId ? '（已按指定模型派活）' : '（接棒者用自身账号/默认模型时，此指定仅作记录）'}` : undefined,
      // 同 Agent 同条目续跑才走 resume 带会话（当前候选规则下同条目不入选，此为兜底接线）；换账户/换人走上下文包
      sessionId: candDef.id === orig.agentId && succEntryId !== undefined && succEntryId === orig.accountEntryId ? orig.sessionId : undefined,
    })
    const wasManual = orig.status === 'manual' || orig.relayFromStatus === 'manual'
    if (wasManual) {
      const now = Date.now()
      addLedger({
        id: `led-${orig.id}`, taskId: orig.id, agentId: orig.agentId, agentName: orig.agentName, kind: orig.kind,
        agentEntryId: orig.accountEntryId, agentEntryLabel: orig.accountEntryLabel,
        startedAt: orig.startedAt ?? now, endedAt: now, durationMs: now - (orig.startedAt ?? now),
        status: 'manual', costYuan: null,
      })
    }
    const origStatus: AgentTask['status'] = orig.status === 'waiting-relay'
      ? (orig.relayFromStatus === 'manual' ? 'stopped' : (orig.relayFromStatus ?? 'failed'))
      : wasManual ? 'stopped' : orig.status
    setTasks(prev => [successor, ...prev.map(t => (t.id === orig.id
      ? {
          ...t, relayToId: successor.id, relayProposal: undefined, handedOver: true,
          status: origStatus, endedAt: t.endedAt ?? Date.now(),
          note: `已${reasonLabel === '手动交接' ? '交接' : '接力'} → ${candDef.name}${succEntryLabel ? ` · ${succEntryLabel}` : ''}（${reasonLabel}）`,
        }
      : t))])
    notify(`已接力：${orig.agentName} → ${candDef.name} 续跑`)
  }, [addLedger, prepareDerivedTask, relayChainOf, updateTask])

  /** 接力决策：按设置模式自动接力或停住询问；无人可接落「待处理」并写明每个跳过原因 */
  const considerRelay = useCallback((orig: AgentTask, reasonLabel: string) => {
    const st = settingsRef.current
    const chainTasks = relayChainOf(orig)
    const usedEntryIds = new Set(chainTasks.map(t => t.accountEntryId).filter(Boolean))
    const used = chainTasks.map(t => t.agentId).filter(id => {
      const d = agentDef(id)
      if (!d || !multiAccountCapable(d) || id !== orig.agentId) return true
      // 原 Agent 多账户且还有没用过的已启用条目 → 同平台换账户续跑仍可选，不算已用
      return !st.accounts.some(e => e.agentId === id && e.enabled && !usedEntryIds.has(e.id))
    })
    const avail = (id: string) => {
      const d = agentDef(id)
      return d ? agentAvailability(d, detectMapRef.current[id], st, accountsRef.current, st.accounts) : null
    }
    const pick = pickRelayCandidate(st.relay.chain, used, AGENT_REGISTRY, avail, st.hiddenPlatforms ?? [])
    if (!pick.candidateId) {
      const reasons = pick.skipped.length
        ? pick.skipped.map(s => `${s.agentName}：${s.reason}`).join('；')
        : '接力链是空的（到设置 · 接力与调度里添加接棒者）'
      const od = agentDef(orig.agentId)
      const usedLabels = od && multiAccountCapable(od)
        ? [...new Set(chainTasks.filter(t => t.agentId === orig.agentId).map(t => t.accountEntryLabel).filter(Boolean))]
        : []
      const entryNote = usedLabels.length ? `；${od!.name} 已用过的账户条目：${usedLabels.join('、')}` : ''
      updateTask(orig.id, { status: 'unresolved', relayProposal: undefined, note: `无人可接力：${reasons}${entryNote}` })
      return
    }
    if (st.relay.mode === 'auto') {
      void doRelay(orig, pick.candidateId, reasonLabel)
      return
    }
    const changed = vaultEntriesRef.current.filter(e => e.taskId === orig.id).length
    updateTask(orig.id, {
      status: 'waiting-relay',
      relayFromStatus: orig.status,
      relayProposal: {
        candidateId: pick.candidateId, candidateName: pick.candidateName ?? pick.candidateId,
        reason: reasonLabel,
        skipped: pick.skipped.map(s => ({ agentName: s.agentName, reason: s.reason })),
        changedFiles: changed,
      },
    })
  }, [doRelay, relayChainOf, updateTask])

  const confirmRelay = useCallback((task: AgentTask) => {
    if (task.relayProposal) void doRelay(task, task.relayProposal.candidateId, task.relayProposal.reason)
  }, [doRelay])

  const cancelRelay = useCallback((task: AgentTask) => {
    updateTask(task.id, {
      status: task.relayFromStatus ?? 'failed', relayProposal: undefined,
      note: '已取消接力（可在任务卡上再次「换人续跑」）',
    })
  }, [updateTask])

  /** 主控拆活回填：解析主控输出 → 生成子任务；解析失败回落整单派给主控 */
  const handleMasterPlan = useCallback((task: AgentTask, outputText: string) => {
    const goal = task.planFor ?? task.text
    const items = parseMasterPlan(outputText)
    if (!items) {
      const fallback = prepareDerivedTask({
        id: uid(), text: goal, title: task.title, agentId: task.agentId, agentName: task.agentName, kind: task.kind,
        workdir: task.workdir, heavy: isHeavyTask(goal), outsideOk: task.outsideOk,
        attachments: task.attachments, resultDir: task.resultDir,
        status: 'queued', output: [], createdAt: Date.now(),
      })
      setTasks(prev => [fallback, ...prev.map(t => (t.id === task.id
        ? { ...t, planGroupId: task.id, note: '拆活输出没能解析成子任务清单，已回落：整单派给主控直接执行' }
        : t))])
      return
    }
    const st = settingsRef.current
    const readyList = AGENT_REGISTRY.filter(a => {
      const d = agentDef(a.id)
      return d && isAgentSelectable(st.enabled, st.hiddenPlatforms, a.id)
        && agentAvailability(d, detectMapRef.current[a.id], st, accountsRef.current, st.accounts).state === 'ready'
    })
    const subs: AgentTask[] = []
    for (const item of items) {
      let execDef = resolvePlanAgent(item, readyList)
      if (!execDef) execDef = readyList.find(a => a.id === task.agentId) ?? readyList[0] ?? null
      const subText = task.attachments?.length
        ? buildAgentAttachmentPrompt({ userText: item.task, taskId: task.resultDir?.split('/').pop() || task.id, attachments: task.attachments })
        : item.task
      const base: AgentTask = {
        id: uid(), text: subText, title: item.title,
        agentId: execDef?.id ?? task.agentId, agentName: execDef?.name ?? task.agentName,
        kind: execDef?.kind ?? task.kind,
        workdir: item.workdir || task.workdir, heavy: item.heavy ?? isHeavyTask(item.task),
        outsideOk: task.outsideOk, attachments: task.attachments, resultDir: task.resultDir,
        status: 'queued', output: [], createdAt: Date.now(),
        planGroupId: task.id,
      }
      subs.push(execDef ? prepareDerivedTask(base) : { ...base, status: 'unresolved', note: '没有可用的执行者（主控建议的与已启用的 Agent 都不可用）' })
    }
    setTasks(prev => [...subs, ...prev.map(t => (t.id === task.id
      ? { ...t, planGroupId: task.id, note: `已拆为 ${items.length} 个子任务，见任务板` }
      : t))])
    notify(`主控已拆活：${items.length} 个子任务入队`)
  }, [prepareDerivedTask])

  /** 交叉审查发起：把目标 + 输出摘要 + 改动清单递给审查者 CLI；失败如实标在任务卡上 */
  const maybeStartReview = useCallback(async (task: AgentTask, outputText: string) => {
    const st = settingsRef.current
    // v0.1.576：本单指定了核实者（机器人派活）时以本单为准，不改全局设置
    if (!st.master.crossReview && !task.forceReview && !task.reviewerAgentId) return
    const fail = (reason: string, reviewerName?: string) =>
      updateTask(task.id, { review: { state: 'failed', reviewerName, reason } })
    const reviewerId = task.reviewerAgentId || st.master.reviewerAgentId
    if (!reviewerId) { fail('未选择审查者（到设置 · 主控与审查里选一个）'); return }
    const rDef = agentDef(reviewerId)
    if (!rDef) { fail('审查者不是可真派活的无头/CLI 型 Agent'); return }
    // 全局审查者双开关不合格时按不可用如实标注；本单显式指定核实者（机器人派活）不受隐藏影响，未启用/未安装仍拦
    const reviewerBlockReasons = agentSelectBlockReasons(detectMapRef.current[reviewerId], !!st.enabled[reviewerId], isAgentHidden(st.hiddenPlatforms, reviewerId))
      .filter(r => !(task.reviewerAgentId && r === '已隐藏'))
    if (reviewerBlockReasons.length) { fail(`审查者不可用：${reviewerBlockReasons.join('、')}（在 Agent 管理里恢复显示并打开启用开关后可用）`, rDef.name); return }
    if (effectiveDispatch(rDef, detectMapRef.current[reviewerId]) !== 'cli') { fail('审查者不是可真派活的无头/CLI 型 Agent'); return }
    if (reviewerId === task.agentId) { fail('审查者与执行者是同一个，已跳过', rDef.name); return }
    const avail = agentAvailability(rDef, detectMapRef.current[reviewerId], st, accountsRef.current, st.accounts)
    if (avail.state !== 'ready') { fail(`审查者不可用：${avail.reason}`, rDef.name); return }
    updateTask(task.id, { review: { state: 'running', reviewerName: rDef.name } })
    const envRes = await buildRunEnv(rDef, st)
    if ('error' in envRes) { fail(envRes.error, rDef.name); return }
    let reviewEnvPairs = envRes.envPairs
    let reviewEntry: AgentAccountEntry | undefined
    if (rDef.headlessCli) {
      const cred = await resolveEntryCred(rDef)
      if (cred.error) { fail(cred.error, rDef.name); return }
      reviewEntry = cred.entry
      if (reviewEntry) touchEntryUsed(reviewEntry.id)
      reviewEnvPairs = [...reviewEnvPairs, ...cred.pairs]
      const unlockErr = await ensureEntryUnlocked(rDef, reviewEntry)
      if (unlockErr) { fail(unlockErr, rDef.name); return }
    }
    const changedFiles = [...new Set(vaultEntriesRef.current.filter(e => e.taskId === task.id).map(e => e.originalPath))]
    const prompt = buildReviewPrompt({
      taskText: task.planFor ?? task.text, taskTitle: task.title,
      agentName: task.agentName, output: outputText, changedFiles,
    })
    // v0.1.517：审查者是 DSH 时同样注入条目绑定的 Key（官方路线）
    if (rDef.id === 'dsh') {
      const keyEnv = await buildDshEntryEnv(reviewEntry)
      if ('error' in keyEnv) { fail(keyEnv.error, rDef.name); return }
      reviewEnvPairs = [...reviewEnvPairs, ...keyEnv.pairs]
    }
    const inv = buildCliInvocation(rDef.id, prompt, undefined, rDef.id === 'deveco' ? { workdir: task.workdir || undefined, model: resolveDevecoModel(settingsRef.current.agentModels?.deveco?.model, devecoModels.models), variant: settingsRef.current.agentModels?.deveco?.variant ?? '' } : { model: settingsRef.current.agentModels?.[rDef.id]?.model })
    if (!inv) { fail('审查者没有 CLI 派活方式', rDef.name); return }
    const runId = `review-${task.id}`
    try {
      await agentRunStart(runId, inv.command, inv.args, task.workdir, reviewEnvPairs)
      reviewRunsRef.current.set(task.id, {
        runId, cursor: 0, output: [], reviewerId: rDef.id, reviewerName: rDef.name, kind: rDef.kind,
        entryId: reviewEntry?.id, entryLabel: reviewEntry ? entryDisplayName(reviewEntry) : undefined, startedAt: Date.now(),
      })
    } catch (e) {
      fail(`审查启动失败：${e instanceof Error ? e.message : String(e)}`, rDef.name)
    }
  }, [buildRunEnv, updateTask, resolveEntryCred, touchEntryUsed, buildDshEntryEnv, ensureEntryUnlocked])

  /** v0.1.512（②）：赛马两版都完成后互相交叉审查——A 审 B、B 审 A，结论落在被审任务的
   *  raceReview 上（对比层与任务卡共用），费用记审查者名下。审查者在被审者的 worktree 里
   *  跑（能看到真实改动）；任一版没完成就不审，不拿审查结论掩盖失败。 */
  const startRaceReviews = useCallback(async (pair: AgentTask[]) => {
    const donePair = pair.filter(t => t.status === 'done')
    if (donePair.length !== 2) return
    for (const target of donePair) {
      if (raceReviewStartedRef.current.has(target.id)) continue
      raceReviewStartedRef.current.add(target.id)
      const reviewerTask = donePair.find(t => t.id !== target.id)!
      const rDef = agentDef(reviewerTask.agentId)
      const fail = (reason: string) => updateTask(target.id, {
        raceReview: { state: 'failed', reviewerName: rDef?.name, reason },
      })
      if (!rDef) { fail('审查者定义丢失'); continue }
      updateTask(target.id, { raceReview: { state: 'running', reviewerName: rDef.name } })
      const envRes = await buildRunEnv(rDef, settingsRef.current)
      if ('error' in envRes) { fail(envRes.error); continue }
      let envPairs = envRes.envPairs
      let rEntry: AgentAccountEntry | undefined
      if (rDef.headlessCli) {
        const cred = await resolveEntryCred(rDef, reviewerTask.accountEntryId)
        if (cred.error) { fail(cred.error); continue }
        rEntry = cred.entry
        if (rEntry) touchEntryUsed(rEntry.id)
        envPairs = [...envPairs, ...cred.pairs]
        const unlockErr = await ensureEntryUnlocked(rDef, rEntry)
        if (unlockErr) { fail(unlockErr); continue }
      }
      let changedFiles: string[] = []
      if (target.raceWorktree) {
        try { changedFiles = (await agentWorktreeDiff(target.raceWorktree)).changedFiles } catch { changedFiles = [] }
      }
      const outputText = (outputsRef.current.get(target.id) ?? target.output).join('\n')
      const prompt = buildReviewPrompt({
        taskText: target.text, taskTitle: target.title, agentName: target.agentName,
        output: outputText, changedFiles,
      })
      // v0.1.517：赛马审查者是 DSH 时同样注入条目绑定的 Key
      if (rDef.id === 'dsh') {
        const keyEnv = await buildDshEntryEnv(rEntry)
        if ('error' in keyEnv) { fail(keyEnv.error); continue }
        envPairs = [...envPairs, ...keyEnv.pairs]
      }
      const inv = buildCliInvocation(rDef.id, prompt, undefined, rDef.id === 'deveco' ? { workdir: target.raceWorktree ?? target.workdir, model: resolveDevecoModel(settingsRef.current.agentModels?.deveco?.model, devecoModels.models), variant: settingsRef.current.agentModels?.deveco?.variant ?? '' } : { model: settingsRef.current.agentModels?.[rDef.id]?.model })
      if (!inv) { fail('审查者没有 CLI 派活方式'); continue }
      const runId = `race-review-${target.id}`
      try {
        await agentRunStart(runId, inv.command, inv.args, target.raceWorktree ?? target.workdir, envPairs)
        raceReviewRunsRef.current.set(target.id, {
          runId, cursor: 0, output: [], reviewerId: rDef.id, reviewerName: rDef.name, kind: rDef.kind,
          entryId: rEntry?.id, entryLabel: rEntry ? entryDisplayName(rEntry) : undefined, startedAt: Date.now(),
        })
      } catch (e) {
        fail(`审查启动失败：${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }, [buildRunEnv, resolveEntryCred, touchEntryUsed, ensureEntryUnlocked, buildDshEntryEnv, updateTask])

  /** 赛马收尾判定：一件任务到终局后看对手——两件都终局且都完成才发起交叉审查 */
  const maybeFinishRace = useCallback((finished: AgentTask, status: AgentTask['status']) => {
    if (!finished.raceId) return
    const sibling = tasksRef.current.find(t => t.raceId === finished.raceId && t.id !== finished.id)
    if (!sibling) return
    if (!['done', 'failed', 'stopped', 'unresolved'].includes(sibling.status)) return
    if (status === 'done' && sibling.status === 'done') {
      void startRaceReviews([{ ...finished, status }, sibling])
    }
  }, [startRaceReviews])

  const finalizeCliTask = useCallback(async (task: AgentTask, exitCode: number) => {
    const now = Date.now()
    if (baselinedRef.current.has(task.id)) {
      await agentVaultPoll(task.id).catch(() => null)
      baselinedRef.current.delete(task.id)
      void refreshVault()
    }
    const outputText = (outputsRef.current.get(task.id) ?? task.output).join('\n')
    const usage = parseCliUsage(outputText)
    const wasStopped = stoppedRef.current.has(task.id)
    stoppedRef.current.delete(task.id)
    const status = wasStopped ? 'stopped' : exitCode === 0 ? 'done' : 'failed'
    const binding = settingsRef.current.bindings[task.agentId]
    const acct = binding?.kind === 'account' ? accountsRef.current.find(a => a.id === binding.accountId) : undefined
    addLedger({
      id: `led-${task.id}`, taskId: task.id, agentId: task.agentId, agentName: task.agentName, kind: task.kind,
      agentEntryId: task.accountEntryId, agentEntryLabel: task.accountEntryLabel,
      accountId: acct?.id, accountLabel: acct ? (acct.label || PROVIDER_MAP[acct.providerId]?.name || acct.providerId) : undefined,
      startedAt: task.startedAt ?? now, endedAt: now, durationMs: now - (task.startedAt ?? now),
      status, costYuan: null,
      costUsd: usage ? usage.costUsd : null,
      inputTokens: usage?.inputTokens, outputTokens: usage?.outputTokens,
    })
    updateTask(task.id, {
      status, endedAt: now, exitCode,
      note: wasStopped ? '已被你停止' : exitCode === 0 ? undefined : (humanizeAgentError(outputText, {
        anthropicOnly: agentDef(task.agentId)?.anthropicOnly,
        boundNonAnthropic: binding?.kind === 'account' && acct?.providerId !== 'anthropic',
      }) || `进程退出码 ${exitCode}`),
    })
    // v0.1.511（②）：钥匙串保管登录态的 Agent 首次派活成功 → 落「已验证」标记，
    // 设置页/条目不再常年显示「读不到」、更不会误以为没登录（标记随 settings 落盘）
    if (status === 'done') {
      const doneDef = agentDef(task.agentId)
      if (doneDef?.credProbeMissing === 'unknown') {
        setSettings(prev => {
          if (prev.verifiedAgents?.[task.agentId]) return prev
          const next = markAgentVerified(prev, task.agentId, Date.now())
          saveAgentSettings(next)
          return next
        })
      }
      // v0.1.515（②）：初始化事件若自带账号身份（公开字段），打码后存到条目上，条目行就能看出登的是哪个账号。
      // 三家当前版本事件流均无身份字段（查证见 agentOutput.parseCliIdentity），取不到就不存、不硬凑。
      if (task.accountEntryId) {
        const ident = parseCliIdentity(task.agentId, outputText.split('\n'))
        if (ident) {
          setSettings(prev => {
            const next = setEntryIdentity(prev, task.accountEntryId!, ident)
            if (next === prev) return prev
            saveAgentSettings(next)
            return next
          })
        }
      }
    }
    // 二期联动（主控拆活回填 / 额度类失败接力 / 完成后的交叉审查）
    if (status === 'done' && task.planFor) {
      handleMasterPlan(task, outputText)
    } else if (status === 'failed') {
      const rel = classifyRelayFailure(outputText, exitCode)
      if (rel) considerRelay({ ...task, status, exitCode }, rel.label)
    } else if (status === 'done') {
      void maybeStartReview(task, outputText)
    }
    // v0.1.512（②）：赛马收尾——两版都到终局后互相交叉审查（结论进对比层）
    if (task.raceId) maybeFinishRace(task, status)
  }, [addLedger, refreshVault, updateTask, handleMasterPlan, considerRelay, maybeStartReview, maybeFinishRace])

  /** 第三档送达（兜底）：复制任务 → 打开应用 → 等窗口就绪自动粘贴（粘贴前校验前台 +
   *  确认输入框焦点，见 agentDelivery / Rust paste_deliver）→ 按设置决定是否连回车发送。
   *  degradeReason 给定时（第一档无头直派失败降级），最终文案如实带上降级说明，绝不假装无头成功。 */
  const deliverToApp = useCallback(async (task: AgentTask, def: AgentDef, degradeReason?: string) => {
    // v0.1.511（⑥）：降级原因先落到任务的持久字段 note——此前只拼在最终 delivery.note 里，
    // 中间覆盖 dispatch/tier 的 updateTask 把它冲得不可见（Codex 真机实证：卡上只剩
    // 「粘贴送达（兜底）」徽标，用户不知道为什么没走无头直派）。原因先人话化再落盘，
    // 且下面每一次 updateTask 都不再清它；最终 delivery.note 也继续带同一句。
    const humanReason = degradeReason ? (humanizeAgentError(degradeReason) || degradeReason) : ''
    const degradeNote = degradeReason
      ? `无头直派失败：${humanReason}，已降级为粘贴送达（兜底）`
      : ''
    if (degradeNote) updateTask(task.id, { note: degradeNote })
    let copied = await agentClipboardWrite(task.text)
    if (!copied) {
      try { await navigator.clipboard?.writeText(task.text); copied = true } catch { copied = false }
    }
    if (copied) {
      updateTask(task.id, { delivery: { state: 'copied', note: '任务已复制到剪贴板，正在打开应用…', at: Date.now() } })
    }
    const ok = await agentLaunchApp(def.appNames, def.bundleIds)
    if (!ok) {
      updateTask(task.id, {
        status: 'failed', endedAt: Date.now(), delivery: undefined,
        note: `${degradeNote ? `${degradeNote}，降级粘贴也没能打开应用。` : ''}没能打开 ${def.name}（可能未安装或被系统拦截）${copied ? '；任务已复制到剪贴板，手动打开应用后按 ⌘V 粘贴发送即可' : '，请手动打开后粘贴任务'}`,
      })
      return
    }
    updateTask(task.id, {
      status: 'manual', dispatch: 'open', tier: 3,
      delivery: { state: 'delivering', note: `已打开 ${def.name}，正在等它的窗口就绪后自动粘贴…`, at: Date.now() },
    })
    const provider = createBridgeDeliveryProvider(def.appNames, def.bundleIds, task.text)
    const result = await runDelivery(provider, { autoSend: settingsRef.current.delivery.autoSend })
    const pres = deliveryPresentation(result, def.name)
    const note = degradeNote ? `${degradeNote}。${pres.note}` : pres.note
    // 送达期间用户可能已标记完成 / 放弃 / 接力走了：只给仍停在待粘贴的卡回填。
    // 守卫必须在 setTasks 的 updater 里用最新状态判——快速送达（首轮即就绪 /
    // 无权限秒回）时 tasksRef 还没刷进 manual 状态，用 ref 判会把结果误丢，
    // 卡片永远停在「送达中」（verify509 实测坐实）。
    setTasks(prev => prev.map(t => (t.id === task.id && t.status === 'manual' && !t.relayToId)
      ? { ...t, delivery: { state: pres.state, note, at: Date.now() } }
      : t))
  }, [updateTask])

  const startTask = useCallback(async (task: AgentTask) => {
    if (startingRef.current.has(task.id)) return
    startingRef.current.add(task.id)
    const def = agentDef(task.agentId)
    const st = settingsRef.current
    try {
      if (!def) { updateTask(task.id, { status: 'failed', note: 'Agent 定义丢失' }); return }
      // v0.1.582：开跑前若探测缓存过期/未补全，先等一轮完整探测（533 现查口径不回退）
      const fresh = await ensureFreshDetect()
      const det = fresh.detectMap[task.agentId] ?? detectMapRef.current[task.agentId]
      const eff = effectiveDispatch(def, det) ?? def.dispatch
      updateTask(task.id, { status: 'running', startedAt: Date.now(), note: undefined, dispatch: eff, tier: eff === 'cli' ? 1 : 3 })
      if (eff === 'open') {
        // v0.1.511（⑥修订，Ethan 定）：无头型 Agent 彻底取消自动降档粘贴——命令未装就
        // 直接拦下、卡上写明先一键安装（主控拆活/接力派生的任务不走 submit 门控，
        // 在这一层兜底）；粘贴送达只留给本来就只有粘贴档的 Agent（WorkBuddy/Qoder 等）
        if (def.headlessCli) {
          updateTask(task.id, {
            status: 'failed', endedAt: Date.now(),
            note: `${def.cliNames[0]} 命令未安装：无头型派活只走命令、不降级粘贴。先一键安装命令再派活（下方按钮或设置 · Agent 管理）`,
          })
          return
        }
        // 第三档（兜底）：只有粘贴档的 Agent，命令不在、只有桌面应用时走粘贴送达
        await deliverToApp(task, def)
        return
      }
      // v0.1.512（②）：赛马任务开跑前先建自己的 worktree（独立分支、隔离目录），之后
      // 保险箱基线与子进程都落在这个 worktree 里；建不起来如实失败，绝不在主仓库里跑
      let effWorkdir = task.workdir
      if (task.raceId && !task.raceWorktree && task.raceRepo && task.raceSlot) {
        const slot = task.raceSlot.toLowerCase()
        const branch = `acm-race/${task.raceId}-${slot}`
        const repoBase = task.raceRepo.replace(/\/+$/, '')
        const cut = repoBase.lastIndexOf('/')
        const parent = cut > 0 ? repoBase.slice(0, cut) : '/'
        const repoName = repoBase.slice(cut + 1) || 'repo'
        const wt = `${parent}/${repoName}.acm-worktrees/${task.raceId}-${slot}`
        try {
          await agentWorktreeAdd(task.raceRepo, branch, wt)
        } catch (e) {
          updateTask(task.id, { status: 'failed', endedAt: Date.now(), note: `赛马工作区没建起来：${e instanceof Error ? e.message : String(e)}` })
          return
        }
        updateTask(task.id, { raceWorktree: wt, raceBranch: branch, workdir: wt })
        effWorkdir = wt
      }
      // 第一档无头 / 空壳 CLI：先建保险箱基线（安全底线，失败就不跑）
      if (st.vault.enabled && effWorkdir) {
        try {
          await agentVaultBaseline(task.id, def.id, def.name, task.text.slice(0, 60), effWorkdir)
          baselinedRef.current.add(task.id)
        } catch (e) {
          updateTask(task.id, { status: 'failed', endedAt: Date.now(), note: `文件保险箱建基线失败，已取消派活：${e instanceof Error ? e.message : String(e)}` })
          return
        }
      }
      // 供 Key：绑定账户时解密注入（Key 只进子进程环境变量）
      const envRes = await buildRunEnv(def, st, task.handoverEngineId)
      if ('error' in envRes) {
        updateTask(task.id, { status: 'failed', endedAt: Date.now(), note: envRes.error })
        return
      }
      let envPairs = envRes.envPairs
      // 多账户：定条目 + 凭据目录注入；未登录 / 读不到目录如实停住，绝不换账户顶替
      if (def.headlessCli) {
        const cred = await resolveEntryCred(def, task.accountEntryId)
        if (cred.error) {
          updateTask(task.id, { status: 'failed', endedAt: Date.now(), note: cred.error })
          return
        }
        if (cred.entry) {
          if (!task.accountEntryId) updateTask(task.id, { accountEntryId: cred.entry.id, accountEntryLabel: entryDisplayName(cred.entry) })
          touchEntryUsed(cred.entry.id)
          envPairs = [...envPairs, ...cred.pairs]
          // v0.1.512（④）：HOME 型条目派活前解锁它自己的钥匙串（失败如实停住）
          const unlockErr = await ensureEntryUnlocked(def, cred.entry)
          if (unlockErr) {
            updateTask(task.id, { status: 'failed', endedAt: Date.now(), note: unlockErr })
            return
          }
          // v0.1.517：DSH 条目绑了 Key → DEEPSEEK_API_KEY 注入（与上面的 DSH_HOME
          // 目录注入并存互不影响）；解密失败如实停住，绝不无 Key 硬派
          if (def.id === 'dsh') {
            const keyEnv = await buildDshEntryEnv(cred.entry)
            if ('error' in keyEnv) {
              updateTask(task.id, { status: 'failed', endedAt: Date.now(), note: keyEnv.error })
              return
            }
            envPairs = [...envPairs, ...keyEnv.pairs]
          }
        }
      }
      // v0.1.517：DSH 不再带 511 的账号路线覆盖层（--patch），走默认 official 路线
      // v0.1.626：DevEco 带 --dir/-m/--variant/-f 附件（模型快照优先，缺省用当前设置）
      const devecoPick = settingsRef.current.agentModels?.deveco
      const inv = buildCliInvocation(def.id, task.text, task.sessionId, def.id === 'deveco' ? {
        workdir: effWorkdir || undefined,
        model: resolveDevecoModel(task.modelId ?? devecoPick?.model, devecoModels.models),
        variant: task.variant ?? devecoPick?.variant ?? '',
        files: (task.attachments ?? []).filter(a => a.kind !== 'project').map(a => a.path).filter(Boolean),
      } : { model: task.modelId ?? settingsRef.current.agentModels?.[def.id]?.model })
      if (!inv) { updateTask(task.id, { status: 'failed', endedAt: Date.now(), note: '该 Agent 没有 CLI 派活方式' }); return }
      try {
        await agentRunStart(task.id, inv.command, inv.args, effWorkdir, envPairs)
        cursorsRef.current.set(task.id, 0)
        outputsRef.current.set(task.id, [])
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        // v0.1.511（⑥修订）：启动失败一律如实失败——无头型绝不自动降级去打开桌面应用
        // 粘贴；失败原因人话化后落卡常驻，修复动作（去登录/一键安装）由卡上按钮承接
        const human = humanizeAgentError(msg)
        updateTask(task.id, { status: 'failed', endedAt: Date.now(), note: human || `启动失败：${msg}` })
      }
    } finally {
      startingRef.current.delete(task.id)
    }
  }, [updateTask, buildRunEnv, deliverToApp, resolveEntryCred, touchEntryUsed, buildDshEntryEnv, ensureEntryUnlocked, ensureFreshDetect, devecoModels])

  // 调度：排队任务按并行上限 + 重活锁启动
  useEffect(() => {
    const startable = pickStartable(tasks, settings.parallel.maxParallel)
    for (const id of startable) {
      const t = tasks.find(x => x.id === id)
      if (t) void startTask(t)
    }
  }, [tasks, settings.parallel.maxParallel, startTask])

  // 轮询运行中 CLI 任务的输出 + 保险箱 diff
  useEffect(() => {
    if (!desktop) return
    const timer = window.setInterval(async () => {
      const running = tasksRef.current.filter(t => t.status === 'running' && (t.dispatch ?? agentDef(t.agentId)?.dispatch) === 'cli')
      for (const task of running) {
        const cursor = cursorsRef.current.get(task.id) ?? 0
        const poll = await agentRunPoll(task.id, cursor)
        cursorsRef.current.set(task.id, poll.next)
        if (poll.lines.length) {
          const acc = [...(outputsRef.current.get(task.id) ?? []), ...poll.lines]
          outputsRef.current.set(task.id, acc.slice(-2000))
          setTasks(prev => prev.map(t => (t.id === task.id
            ? { ...t, output: [...t.output, ...poll.lines].slice(-300) }
            : t)))
          // 无头会话 id 捕获（同账户续跑时走 resume）
          if (!task.sessionId && agentDef(task.agentId)?.headlessCli) {
            const sid = parseSessionId(poll.lines.join('\n'))
            if (sid) updateTask(task.id, { sessionId: sid })
          }
        }
        if (baselinedRef.current.has(task.id)) {
          const last = vaultPolledAtRef.current.get(task.id) ?? 0
          if (Date.now() - last > 4000) {
            vaultPolledAtRef.current.set(task.id, Date.now())
            const r = await agentVaultPoll(task.id)
            if (r.backedUp > 0) void refreshVault()
          }
        }
        if (!poll.running && poll.exitCode !== null) {
          const fresh = tasksRef.current.find(t => t.id === task.id)
          if (fresh && fresh.status === 'running') {
            // v0.1.511（⑥修订）：无头接口失败（版本差异改了参数等）也只如实失败、
            // 不再降级粘贴——统一走 finalizeCliTask（内含保险箱 diff 收尾与人话原因）
            void finalizeCliTask(fresh, poll.exitCode)
          }
        }
      }
      // 交叉审查的运行轮询：结论回填任务卡，费用记审查者名下；审查失败不动原任务完成态
      for (const [taskId, rr] of [...reviewRunsRef.current.entries()]) {
        const poll = await agentRunPoll(rr.runId, rr.cursor)
        rr.cursor = poll.next
        if (poll.lines.length) rr.output.push(...poll.lines)
        if (!poll.running && poll.exitCode !== null) {
          reviewRunsRef.current.delete(taskId)
          const outText = rr.output.join('\n')
          const usage = parseCliUsage(outText)
          const binding = settingsRef.current.bindings[rr.reviewerId]
          const acct = binding?.kind === 'account' ? accountsRef.current.find(a => a.id === binding.accountId) : undefined
          addLedger({
            id: `led-${taskId}-review`, taskId, agentId: rr.reviewerId, agentName: rr.reviewerName, kind: rr.kind,
            agentEntryId: rr.entryId, agentEntryLabel: rr.entryLabel,
            accountId: acct?.id, accountLabel: acct ? (acct.label || PROVIDER_MAP[acct.providerId]?.name || acct.providerId) : undefined,
            startedAt: rr.startedAt, endedAt: Date.now(), durationMs: Date.now() - rr.startedAt,
            status: poll.exitCode === 0 ? 'done' : 'failed', costYuan: null,
            costUsd: usage ? usage.costUsd : null,
            inputTokens: usage?.inputTokens, outputTokens: usage?.outputTokens,
          })
          if (poll.exitCode !== 0) {
            updateTask(taskId, { review: { state: 'failed', reviewerName: rr.reviewerName, reason: `审查进程退出码 ${poll.exitCode}` } })
          } else {
            const verdict = parseReviewVerdict(outText)
            if (verdict) {
              updateTask(taskId, { review: { state: verdict.verdict, reviewerName: rr.reviewerName, points: verdict.points } })
            } else {
              updateTask(taskId, { review: { state: 'failed', reviewerName: rr.reviewerName, reason: '审查者没有给出可解析的结论' } })
            }
          }
        }
      }
      // v0.1.512（②）：赛马交叉审查轮询——结论回填被审任务的 raceReview，费用记审查者名下
      for (const [taskId, rr] of [...raceReviewRunsRef.current.entries()]) {
        const poll = await agentRunPoll(rr.runId, rr.cursor)
        rr.cursor = poll.next
        if (poll.lines.length) rr.output.push(...poll.lines)
        if (!poll.running && poll.exitCode !== null) {
          raceReviewRunsRef.current.delete(taskId)
          const outText = rr.output.join('\n')
          const usage = parseCliUsage(outText)
          const binding = settingsRef.current.bindings[rr.reviewerId]
          const acct = binding?.kind === 'account' ? accountsRef.current.find(a => a.id === binding.accountId) : undefined
          addLedger({
            id: `led-${taskId}-race-review`, taskId, agentId: rr.reviewerId, agentName: rr.reviewerName, kind: rr.kind,
            agentEntryId: rr.entryId, agentEntryLabel: rr.entryLabel,
            accountId: acct?.id, accountLabel: acct ? (acct.label || PROVIDER_MAP[acct.providerId]?.name || acct.providerId) : undefined,
            startedAt: rr.startedAt, endedAt: Date.now(), durationMs: Date.now() - rr.startedAt,
            status: poll.exitCode === 0 ? 'done' : 'failed', costYuan: null,
            costUsd: usage ? usage.costUsd : null,
            inputTokens: usage?.inputTokens, outputTokens: usage?.outputTokens,
          })
          if (poll.exitCode !== 0) {
            updateTask(taskId, { raceReview: { state: 'failed', reviewerName: rr.reviewerName, reason: `审查进程退出码 ${poll.exitCode}` } })
          } else {
            const verdict = parseReviewVerdict(outText)
            if (verdict) {
              updateTask(taskId, { raceReview: { state: verdict.verdict, reviewerName: rr.reviewerName, points: verdict.points } })
            } else {
              updateTask(taskId, { raceReview: { state: 'failed', reviewerName: rr.reviewerName, reason: '审查者没有给出可解析的结论' } })
            }
          }
        }
      }
    }, 900)
    return () => window.clearInterval(timer)
  }, [desktop, finalizeCliTask, refreshVault, addLedger, updateTask, deliverToApp])

  const availOf = useCallback((id: string) => {
    const def = agentDef(id)
    if (!def) return null
    return agentAvailability(def, detectMap[id], settings, accounts, settings.accounts)
  }, [detectMap, settings, accounts])

  const readyAgents = useMemo(
    () => AGENT_REGISTRY.filter(a => isAgentSelectable(settings.enabled, settings.hiddenPlatforms, a.id) && availOf(a.id)?.state === 'ready'),
    [availOf, settings.enabled, settings.hiddenPlatforms],
  )
  const targetOpts = dispatchTargetOptions(readyAgents, settings.hiddenPlatforms, targetAgent, settings.enabled)
  const parsedDispatch = parseDelegation(input)
  const masterId = settings.master.masterAgentId
  const masterUnavailableReason = masterId && !readyAgents.some(a => a.id === masterId)
    ? (agentSelectBlockReasons(detectMap[masterId], !!settings.enabled[masterId], isAgentHidden(settings.hiddenPlatforms, masterId)).join('、')
      || availOf(masterId)?.reason || '未就绪')
    : undefined
  const dispatchPreview = detectPending ? null : resolveDispatchTargetPreview({
    targetAgent,
    parsedAgentId: parsedDispatch.agentId,
    parsedAgentReady: parsedDispatch.agentId ? availOf(parsedDispatch.agentId)?.state === 'ready' : false,
    readyAgents,
    detectMap,
    masterAgentId: masterId,
    masterUnavailableReason,
  })
  // v0.1.589：补全字段填入不算「已修改」——与套用补全值后的期望文本比对
  const templatePlaceholders = useMemo(
    () => (appliedTemplate ? parsePlaceholders(appliedTemplate.text) : []),
    [appliedTemplate],
  )
  const appliedTemplateModified = !!appliedTemplate
    && input !== applyPlaceholderValues(appliedTemplate.text, placeholderValues)
  useEffect(() => {
    if (input === '') { setAppliedTemplate(null); setPlaceholderValues({}); setSelectedAppPath('') }
  }, [input])
  // 应用名选择器：模板带「应用名」占位符时才拉已装应用列表；失败如实回退手动输入
  useEffect(() => {
    if (!templatePlaceholders.includes('应用名')) return
    if (!desktop) { setAppsLoadError('非桌面端没有已装应用列表，请手动输入应用名'); return }
    let alive = true
    listInstalledApps()
      .then(apps => { if (alive) { setInstalledApps(apps); setAppsLoadError(apps.length ? '' : '没读到已装应用，可手动输入应用名') } })
      .catch(() => { if (alive) setAppsLoadError('已装应用列表读取失败，可手动输入应用名') })
    return () => { alive = false }
  }, [desktop, templatePlaceholders])
  useEffect(() => () => {
    if (templateNoticeTimerRef.current) window.clearTimeout(templateNoticeTimerRef.current)
  }, [])
  const templateAgentLabel = (agentId: string) => (agentId === 'auto' ? '自动' : agentDef(agentId)?.name ?? agentId)
  const showTemplateNotice = (text: string) => {
    setTemplateNotice(text)
    if (templateNoticeTimerRef.current) window.clearTimeout(templateNoticeTimerRef.current)
    templateNoticeTimerRef.current = window.setTimeout(() => setTemplateNotice(''), 2000)
  }
  const focusFirstFillField = (names: string[]) => {
    window.setTimeout(() => {
      const first = names.map(n => fillFieldRefs.current.get(n)).find(Boolean)
      if (first) { first.focus(); first.select(); return }
      const el = dispatchInputRef.current
      if (!el) return
      el.focus()
      const range = firstPlaceholderRange(el.value)
      if (range) el.setSelectionRange(range[0], range[1])
      else el.setSelectionRange(el.value.length, el.value.length)
    }, 0)
  }
  const applyScriptTemplate = (template: ScriptTemplate) => {
    const resolution = resolveTemplateAgent(template, readyAgents.map(a => a.id))
    setInput(template.text)
    setAppliedTemplate({ id: template.id, name: template.name, text: template.text })
    setPlaceholderValues({})
    setSelectedAppPath('')
    setFillAlert(false)
    setTargetAgent(resolution.targetAgent)
    setEntryPick('auto')
    setHeavyMode(template.heavyMode)
    setRaceMode(false)
    setRaceNotice(null)
    setRaceApproval(null)
    setTemplateOpen(false)
    setTemplateForm(null)
    setTemplateFormError('')
    showTemplateNotice(resolution.fellBack
      ? `已应用「${template.name}」· 建议 Agent ${templateAgentLabel(template.agentId)} 当前不可用，已切换到自动`
      : `已应用「${template.name}」· 已切换到 ${templateAgentLabel(resolution.targetAgent)}`)
    focusFirstFillField(parsePlaceholders(template.text))
  }
  // v0.1.589：流程模板套用——只填派活卡，点派活才启动流程（两步并行查询→确认门→移到废纸篓）
  const applyUninstallFlowTemplate = () => {
    const resolution = resolveTemplateAgent({ agentId: 'dsh' }, readyAgents.map(a => a.id))
    setInput(UNINSTALL_FLOW_TEMPLATE.text)
    setAppliedTemplate({ id: UNINSTALL_FLOW_TEMPLATE.id, name: UNINSTALL_FLOW_TEMPLATE.name, text: UNINSTALL_FLOW_TEMPLATE.text, flowKind: 'uninstall-app' })
    setPlaceholderValues({})
    setSelectedAppPath('')
    setFillAlert(false)
    setTargetAgent(resolution.targetAgent)
    setEntryPick('auto')
    setHeavyMode('light')
    setRaceMode(false)
    setRaceNotice(null)
    setRaceApproval(null)
    setTemplateOpen(false)
    setTemplateForm(null)
    setTemplateFormError('')
    showTemplateNotice(resolution.fellBack
      ? `已应用「${UNINSTALL_FLOW_TEMPLATE.name}」· 建议 Agent DSH 当前不可用，启动流程时改用其他 CLI 型 Agent`
      : `已应用「${UNINSTALL_FLOW_TEMPLATE.name}」· 已切换到 ${templateAgentLabel(resolution.targetAgent)}`)
    focusFirstFillField(parsePlaceholders(UNINSTALL_FLOW_TEMPLATE.text))
  }
  // v0.1.589：补全字段改动实时替换正文对应占位符/上次填入值
  const onPlaceholderChange = (name: string, value: string, appPath?: string) => {
    setInput(prev => replacePlaceholderInText(prev, name, placeholderValues[name] ?? '', value))
    setPlaceholderValues(prev => ({ ...prev, [name]: value }))
    if (name === '应用名') setSelectedAppPath(appPath ?? '')
    if (fillAlert) setFillAlert(false)
  }
  const focusNextFillField = (name: string) => {
    const idx = templatePlaceholders.indexOf(name)
    const next = templatePlaceholders.slice(idx + 1).map(n => fillFieldRefs.current.get(n)).find(Boolean)
    if (next) { next.focus(); next.select() }
  }
  /** 派活校验：正文仍含未填占位符时拦下，高亮补全行并定位第一个未填字段。 */
  const blockedByPlaceholders = (): boolean => {
    const unfilled = unfilledPlaceholders(input)
    if (!unfilled.length) return false
    setFillAlert(true)
    notify(`还有占位符没填：${unfilled.join('、')}，填好再派活`, 'err')
    focusFirstFillField(unfilled)
    return true
  }
  // v0.1.588/589：徽标 × 同时清徽标、补全行与模板草稿，焦点回输入框；Agent / 轻重保持已切换状态
  const clearAppliedTemplate = () => {
    setInput(prev => inputAfterTemplateBadgeClose(prev, appliedTemplate))
    setAppliedTemplate(null)
    setPlaceholderValues({})
    setSelectedAppPath('')
    setFillAlert(false)
    window.setTimeout(() => {
      const el = dispatchInputRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(0, 0)
    }, 0)
  }
  const openNewTemplateForm = () => {
    setTemplateFormError('')
    setTemplateForm({ name: '', text: input, agentId: targetAgent, heavyMode, method: '直接执行', desc: '' })
  }
  const openEditTemplateForm = (template: ScriptTemplate) => {
    setTemplateFormError('')
    setTemplateForm({
      id: template.id, name: template.name, text: template.text, agentId: template.agentId,
      heavyMode: template.heavyMode, method: template.method, desc: template.desc,
    })
  }
  const saveTemplateForm = () => {
    if (!templateForm) return
    const error = validateScriptTemplateInput(templateForm)
    if (error) { setTemplateFormError(error); return }
    const next: ScriptTemplate = {
      id: templateForm.id ?? `custom-${Date.now().toString(36)}`,
      name: templateForm.name.trim(),
      desc: templateForm.desc.trim() || templateForm.method.trim() || '自定义模板',
      category: '我的模板',
      text: templateForm.text.trim(),
      agentId: templateForm.agentId,
      heavyMode: templateForm.heavyMode,
      method: templateForm.method.trim() || '直接执行',
      custom: true,
    }
    const updated = upsertCustomScriptTemplate(customTemplates, next)
    setCustomTemplates(updated)
    saveCustomScriptTemplates(updated)
    setTemplateForm(null)
    setTemplateFormError('')
    notify(templateForm.id ? '模板已更新' : '模板已保存')
  }
  const deleteCustomTemplate = (id: string) => {
    const updated = removeCustomScriptTemplate(customTemplates, id)
    setCustomTemplates(updated)
    saveCustomScriptTemplates(updated)
    if (templateForm?.id === id) setTemplateForm(null)
    notify('模板已删除')
  }

  // ---------------- v0.1.589：卸载流程 ----------------
  const flowTaskSnapshots = useCallback((): Record<string, { status: string; note?: string; output: string[] }> => {
    const map: Record<string, { status: string; note?: string; output: string[] }> = {}
    for (const t of tasksRef.current) map[t.id] = { status: t.status, note: t.note, output: t.output }
    return map
  }, [])
  // 流程阶段推进：两步查询都完成才进确认门；任一步失败如实停住（不静默跳过）
  useEffect(() => {
    setFlows(prev => {
      let changed = false
      const next = prev.map(f => {
        const advanced = advanceUninstallFlow(f, flowTaskSnapshots())
        if (advanced) { changed = true; return advanced }
        return f
      })
      return changed ? next : prev
    })
  }, [tasks, flowTaskSnapshots])

  const makeFlowTask = (def: AgentDef, text: string, title: string, approvalReason?: string | undefined): AgentTask => {
    let task: AgentTask = {
      id: uid(), text, title, agentId: def.id, agentName: def.name, kind: def.kind,
      workdir: workdir.trim(), heavy: false, outsideOk: true,
      status: approvalReason ? 'waiting-approval' : 'queued',
      output: [], createdAt: Date.now(),
      note: '卸载流程任务：文件保险箱只覆盖工作目录，本流程靠确认门 + 移到废纸篓兜底',
      ...(approvalReason ? { approvalReason } : {}),
    }
    if (multiAccountCapable(def)) {
      const entry = pickEntryLru(settings.accounts.filter(e => e.agentId === def.id))
      if (entry) task = { ...task, accountEntryId: entry.id, accountEntryLabel: entryDisplayName(entry) }
    }
    return task
  }

  /** 流程共用的派活前置：新鲜探测后挑 CLI 型 Agent + 额度护栏（与普通派活同规）。 */
  const flowDispatchGate = async (preferredAgentId?: string | undefined) => {
    const fresh = await ensureFreshDetect()
    const availNow = (id: string) => {
      const d = agentDef(id)
      return d ? agentAvailability(d, fresh.detectMap[id], settingsRef.current, accountsRef.current, settingsRef.current.accounts) : null
    }
    const cliReady = AGENT_REGISTRY.filter(a =>
      isAgentSelectable(settings.enabled, settings.hiddenPlatforms, a.id)
      && availNow(a.id)?.state === 'ready'
      && effectiveDispatch(a, fresh.detectMap[a.id]) === 'cli')
    const def = cliReady.find(a => a.id === preferredAgentId) ?? cliReady.find(a => a.id === 'dsh') ?? cliReady[0]
    if (!def) return { error: '没有可用的 CLI 型 Agent：卸载流程需要能跑命令的 Agent，先到设置 · Agent 管理启用并完成绑定' } as const
    const gate = quotaGate(settings, def, settings.bindings[def.id], accounts)
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0)
    const cap = capCheck(settings, ledgerSpentSince(ledger, startOfDay.getTime()), ledgerSpentSince(ledger, sessionStartRef.current))
    if (gate.decision !== 'approval' && cap === 'over-stop') {
      return { error: '已达到额度护栏上限（单会话/每日），流程未启动；到设置 · 额度护栏调整上限后再试' } as const
    }
    return { def, approvalReason: gate.decision === 'approval' ? gate.reason : undefined } as const
  }

  const startUninstallFlow = async () => {
    const appName = (placeholderValues['应用名'] ?? '').trim()
    if (!appName) { setFillAlert(true); notify('先在补全行选好要卸载的应用', 'err'); focusFirstFillField(['应用名']); return }
    const gateRes = await flowDispatchGate(targetAgent !== 'auto' ? targetAgent : undefined)
    if ('error' in gateRes) { notify(gateRes.error ?? '流程派活前置检查失败', 'err'); return }
    const { def, approvalReason } = gateRes
    const prompts = buildUninstallScanPrompts(appName, selectedAppPath || undefined)
    const filesTask = makeFlowTask(def, prompts.files, `卸载流程 · 查项目/残留文件（${appName}）`, approvalReason)
    const settingsTask = makeFlowTask(def, prompts.settings, `卸载流程 · 查本机设置（${appName}）`, approvalReason)
    const flow: UninstallFlow = {
      id: `flow-${Date.now().toString(36)}-${++uidSeq}`, kind: 'uninstall-app',
      appName, appPath: selectedAppPath || undefined, agentId: def.id, phase: 'scanning',
      filesTaskId: filesTask.id, settingsTaskId: settingsTask.id,
      createdAt: Date.now(), updatedAt: Date.now(),
    }
    setFlows(prev => [flow, ...prev])
    setTasks(prev => [settingsTask, filesTask, ...prev])
    setInput(''); setAppliedTemplate(null); setPlaceholderValues({}); setSelectedAppPath('')
    notify(approvalReason
      ? `卸载流程已建好：两路查询停在任务卡等你放行（付费账户），放行后并行开跑`
      : `卸载流程已启动：${def.name} 两路并行查询中，查完会停在清单等你确认`)
  }

  const confirmFlowTrash = async (flow: UninstallFlow) => {
    const checked = (flow.checklist ?? []).filter(i => i.checked)
    if ((flow.checklist?.length ?? 0) > 0 && checked.length === 0) {
      notify('至少勾选一项再确认；不勾选的不会被处理', 'err')
      return
    }
    const gateRes = await flowDispatchGate(flow.agentId)
    if ('error' in gateRes) { notify(gateRes.error ?? '流程派活前置检查失败', 'err'); return }
    const { def, approvalReason } = gateRes
    const trashTask = makeFlowTask(def, buildUninstallTrashPrompt(flow), `卸载流程 · 移到废纸篓并复扫（${flow.appName}）`, approvalReason)
    setTasks(prev => [trashTask, ...prev])
    setFlows(prev => prev.map(f => (f.id === flow.id
      ? { ...f, phase: 'trashing' as const, trashTaskId: trashTask.id, confirmOpen: false, error: undefined, failedStep: undefined, updatedAt: Date.now() }
      : f)))
    notify(approvalReason ? '已确认清单：删除步停在任务卡等你放行（付费账户）' : '已确认清单：只处理已勾选项，移到废纸篓后复扫汇报')
  }

  const retryFlowStep = async (flow: UninstallFlow) => {
    const step = flow.failedStep
    if (!step) return
    const gateRes = await flowDispatchGate(flow.agentId)
    if ('error' in gateRes) { notify(gateRes.error ?? '流程派活前置检查失败', 'err'); return }
    const { def, approvalReason } = gateRes
    const prompts = buildUninstallScanPrompts(flow.appName, flow.appPath)
    const task = step === 'trash'
      ? makeFlowTask(def, buildUninstallTrashPrompt(flow), `卸载流程 · 移到废纸篓并复扫（${flow.appName}）`, approvalReason)
      : makeFlowTask(def, step === 'files' ? prompts.files : prompts.settings,
        `卸载流程 · ${step === 'files' ? '查项目/残留文件' : '查本机设置'}（${flow.appName}）`, approvalReason)
    setTasks(prev => [task, ...prev])
    setFlows(prev => prev.map(f => (f.id === flow.id
      ? {
          ...f, phase: step === 'trash' ? 'trashing' as const : 'scanning' as const,
          error: undefined, failedStep: undefined, updatedAt: Date.now(),
          ...(step === 'files' ? { filesTaskId: task.id } : step === 'settings' ? { settingsTaskId: task.id } : { trashTaskId: task.id }),
        }
      : f)))
    notify('已重试该步')
  }

  const cancelFlow = (flow: UninstallFlow) => {
    for (const id of [flow.filesTaskId, flow.settingsTaskId, flow.trashTaskId]) {
      const t = id ? tasksRef.current.find(x => x.id === id) : undefined
      if (t && t.status === 'running') void stopTask(t)
      else if (t && (t.status === 'queued' || t.status === 'waiting-approval')) {
        updateTask(t.id, { status: 'stopped', endedAt: Date.now(), note: '卸载流程已取消' })
      }
    }
    setFlows(prev => prev.map(f => (f.id === flow.id ? { ...f, phase: 'cancelled' as const, updatedAt: Date.now() } : f)))
    notify('卸载流程已取消，未确认的删除不会执行')
  }

  // # 补全：输入末尾正在打 #token 时弹出可委派列表（只列已启用且可用的）
  const hashMatch = input.match(/(^|\s)#([^\s#]*)$/)
  const pickerList = hashMatch
    ? readyAgents.filter(a => a.name.toLowerCase().startsWith(hashMatch[2].toLowerCase()) || a.id.startsWith(hashMatch[2].toLowerCase()))
    : []
  // v0.1.509（A）：# 面板三组——①委派 Agent 细到账户条目 ②原生命令 ③工坊技能（清单读工坊同一份注册表）
  const hashQuery = (hashMatch?.[2] ?? '').toLowerCase()
  const pickerEntries = hashMatch
    ? pickerList.filter(a => multiAccountCapable(a)).flatMap(a =>
        settings.accounts.filter(e => e.agentId === a.id && e.enabled).map(e => ({ agent: a, entry: e })))
    : []
  const pickerCommands = hashMatch
    ? [
        { id: 'compact', name: '压缩上下文', desc: '把最近一件任务的记录打包成上下文摘要（接 508 上下文打包）' },
        { id: 'review', name: '审查', desc: '下一件任务完成后强制交叉审查一次（接 508 交叉审查）' },
      ].filter(c => hashQuery === '' || c.name.includes(hashQuery))
    : []
  const pickerSkills = hashMatch ? WORKSHOP_SKILLS.filter(sk => sk.name.toLowerCase().includes(hashQuery)) : []
  // v0.1.511（⑨）：# 面板方向与高度——向上弹时不得盖页签、不得被窗口顶部裁行；
  // 上方空间不足就改向下弹，高度按可用空间封顶、面板内滚动
  const pickerVisible = pickerList.length > 0 || pickerEntries.length > 0 || pickerCommands.length > 0 || pickerSkills.length > 0
  const inputWrapRef = useRef<HTMLDivElement>(null)
  const dispatchInputRef = useRef<HTMLTextAreaElement>(null)
  const [pickerDir, setPickerDir] = useState<{ down: boolean; maxH: number }>({ down: false, maxH: 320 })
  useEffect(() => {
    if (!pickerVisible || !inputWrapRef.current) return
    const r = inputWrapRef.current.getBoundingClientRect()
    const tabsEl = document.querySelector('.aw-tabs')
    const limitTop = (tabsEl ? tabsEl.getBoundingClientRect().bottom : 0) + 8
    const spaceAbove = Math.max(0, r.top - limitTop)
    const spaceBelow = Math.max(0, window.innerHeight - r.bottom - 12)
    const CAP = 320
    if (spaceAbove >= CAP) setPickerDir({ down: false, maxH: CAP })
    else if (spaceBelow > spaceAbove) setPickerDir({ down: true, maxH: Math.max(140, Math.min(CAP, spaceBelow)) })
    else setPickerDir({ down: false, maxH: Math.max(140, spaceAbove) })
  }, [pickerVisible, input])
  // v0.1.585：派活输入框随内容自动增高（3 行起步、上限 min(320px, 40vh)、超限框内滚动），不用原生拉伸柄
  useEffect(() => {
    const adjust = () => {
      const el = dispatchInputRef.current
      if (!el) return
      el.style.height = 'auto'
      const cap = Math.min(320, window.innerHeight * 0.4)
      el.style.height = `${Math.min(Math.max(el.scrollHeight + 2, 87), cap)}px`
    }
    adjust()
    window.addEventListener('resize', adjust)
    return () => window.removeEventListener('resize', adjust)
  }, [input])
  useEffect(() => {
    if (!expandOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setExpandOpen(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [expandOpen])
  // v0.1.511（⑧）：用量浮层点外部关闭
  const usageBarRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!usageOpen) return
    const onDown = (e: MouseEvent) => {
      if (usageBarRef.current && !usageBarRef.current.contains(e.target as Node)) setUsageOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [usageOpen])
  useEffect(() => {
    try { localStorage.setItem(SETTLE_OPEN_KEY, settleOpen ? '1' : '0') } catch { /* 本机偏好写失败不影响使用 */ }
  }, [settleOpen])
  useEffect(() => {
    try { localStorage.setItem(TASK_FILTER_KEY, taskFilter) } catch { /* 本机偏好写失败不影响使用 */ }
  }, [taskFilter])
  const openHandover = (task: AgentTask) => { setHovKey(''); setHovModelId(''); setHandoverFor(task) }

  const noVaultCoverage = !settings.vault.enabled || !workdir.trim()

  /** 原生命令「压缩上下文」：最近一件任务的记录经 508 上下文打包，生成一件摘要任务派给原 Agent（不可用则主控/首个可用） */
  const dispatchCompact = () => {
    const latest = tasksRef.current.find(t => t.output || t.status === 'done' || t.status === 'failed')
    if (!latest) { notify('还没有可压缩的任务记录', 'err'); return }
    let target = agentDef(latest.agentId)
    if (!target || availOf(target.id)?.state !== 'ready') {
      target = (settings.master.masterAgentId && isAgentSelectable(settings.enabled, settings.hiddenPlatforms, settings.master.masterAgentId)
        ? agentDef(settings.master.masterAgentId) : undefined) ?? readyAgents[0]
    }
    if (!target || availOf(target.id)?.state !== 'ready') { notify('没有可用的 Agent 来执行压缩', 'err'); return }
    const pack = buildRelayContextPack({
      originalText: latest.text, originalTitle: latest.title ?? latest.text, fromAgentName: latest.agentName,
      reason: '压缩上下文', workdir: latest.workdir,
      output: (outputsRef.current.get(latest.id) ?? latest.output).join('\n'),
      changedFiles: [], lastStatus: latest.status,
    })
    const task: AgentTask = {
      id: uid(),
      text: `请把下面这份任务记录压缩成一份简洁的上下文摘要（包含：原始目标、已完成的工作、改动过的文件、未完成的事项），供后续接力使用：\n\n${pack}`,
      title: `上下文压缩（自：${(latest.title ?? latest.text).slice(0, 40)}）`,
      agentId: target.id, agentName: target.name, kind: target.kind,
      workdir: latest.workdir, heavy: false, outsideOk: latest.outsideOk,
      status: 'queued', output: [], createdAt: Date.now(),
    }
    setTasks(prev => [task, ...prev])
    notify('已派「压缩上下文」任务')
  }

  const hasDispatchAttachments = pendingAttachments.length > 0 || !!pendingProject

  const addPickedAttachments = useCallback((items: PickedAttachment[]) => {
    if (!items.length) return
    setPendingAttachments(prev => {
      const room = Math.max(0, AGENT_ATTACHMENT_MAX_FILES - prev.length)
      const accepted = items.slice(0, room)
      const skipped = items.length - accepted.length
      if (skipped > 0) notify(`附件最多 ${AGENT_ATTACHMENT_MAX_FILES} 个，已跳过 ${skipped} 个`, 'err')
      return [...prev, ...accepted]
    })
  }, [notify])

  const addDispatchFiles = useCallback(async (files: File[]) => {
    if (!files.length) return
    const picked: PickedAttachment[] = []
    for (const file of files) {
      if (file.size > AGENT_ATTACHMENT_MAX_BYTES) {
        notify(`「${file.name}」超过 8MB，已跳过`, 'err')
        continue
      }
      try { picked.push(await fileToAttachment(file)) } catch { notify(`「${file.name}」读取失败，已跳过`, 'err') }
    }
    addPickedAttachments(picked)
  }, [addPickedAttachments, notify])

  const pickProjectFolder = useCallback(async () => {
    if (!desktop) { notify('项目上传仅桌面端可用', 'err'); return }
    try {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const picked = await open({ directory: true, multiple: false, title: '选择要上传的项目文件夹' })
      if (typeof picked === 'string' && picked) {
        setPendingProject({ kind: 'folder', sourcePath: picked, name: picked.split(/[\\/]/).pop() || picked })
      }
    } catch (e) { notify(`选择项目文件夹失败：${e instanceof Error ? e.message : String(e)}`, 'err') }
  }, [desktop, notify])

  const pickProjectZip = useCallback(async () => {
    if (!desktop) { notify('项目上传仅桌面端可用', 'err'); return }
    try {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const picked = await open({ directory: false, multiple: false, title: '选择项目 zip 包', filters: [{ name: 'Zip', extensions: ['zip'] }] })
      if (typeof picked === 'string' && picked) {
        setPendingProject({ kind: 'zip', sourcePath: picked, name: picked.split(/[\\/]/).pop() || picked })
      }
    } catch (e) { notify(`选择项目 zip 失败：${e instanceof Error ? e.message : String(e)}`, 'err') }
  }, [desktop, notify])

  const resolveTranscribeKey = useCallback(async (acct: Account): Promise<string | null> => {
    const pwd = sessionPwdRef.current
    if (!pwd || !acct.encryptedKey) return null
    try { return await decryptSecret(acct.encryptedKey, pwd) } catch { return null }
  }, [])

  const prepareDispatchAttachments = useCallback(async (taskId: string, wd: string): Promise<{ attachments: AgentTaskAttachment[]; extracted: AgentExtractedBlock[] }> => {
    const metas: AgentTaskAttachment[] = []
    const extracted: AgentExtractedBlock[] = []
    for (const att of pendingAttachments) {
      const written = await agentAttachmentWrite(taskId, wd, att.name, att.base64)
      const kind = attachmentKindFor(att.name, att.mime)
      const meta: AgentTaskAttachment = {
        name: att.name, relativePath: written.relativePath, path: written.path,
        size: written.size, mime: att.mime, kind,
      }
      const ext = att.name.split('.').pop()?.toLowerCase() ?? ''
      if (kind === 'text' || isTextAttachment(att)) {
        const text = decodeAttachmentText(att)
        meta.note = text ? '已解析正文' : '无可读正文'
        extracted.push(text ? { name: att.name, text } : { name: att.name, note: '（文本附件无可读内容）' })
      } else if (ext === 'pdf' || ext === 'docx') {
        try {
          const bin = atob(att.base64)
          const bytes = new Uint8Array(bin.length)
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
          const parsed = await parseBinaryDocument(att.name, bytes.buffer as ArrayBuffer)
          meta.note = ext === 'pdf' && parsed.pages ? `已解析正文（${parsed.pages} 页）` : '已解析正文'
          extracted.push({ name: att.name, text: parsed.text })
        } catch (e) {
          extracted.push({ name: att.name, note: `（${ext.toUpperCase()} 解析失败：${e instanceof Error ? e.message : String(e)}；完整文件在附件区）` })
        }
      } else if (ext === 'doc') {
        meta.note = '旧版 .doc 未解析，只提供文件路径'
        extracted.push({ name: att.name, note: '（旧版 .doc 未解析，AI 只能看到文件路径）' })
      } else if (kind === 'audio') {
        const r = await transcribeAudioAttachment(att, { accounts, resolveKey: resolveTranscribeKey })
        if (r.kind === 'ok') {
          meta.note = `已转写（${r.via}）`
          extracted.push({ name: att.name, text: r.text })
        } else if (r.kind === 'unavailable') {
          meta.note = '待转写：没有可用的转写账户'
          extracted.push({ name: att.name, note: '（音频未转写：没有可用的转写账户；完整文件在附件区）' })
        } else {
          meta.note = `转写失败：${r.error}`
          extracted.push({ name: att.name, note: `（音频转写失败：${r.error}；完整文件在附件区）` })
        }
      } else if (kind === 'video') {
        try {
          const r = await extractVideoFrames(att)
          const framePaths: string[] = []
          const base = att.name.replace(/\.[^.]+$/, '') || 'video'
          for (let i = 0; i < r.frames.length; i++) {
            const b64 = r.frames[i].split(',')[1] ?? ''
            if (!b64) continue
            const fw = await agentAttachmentWrite(taskId, wd, `${base}-frame-${i + 1}.jpg`, b64)
            framePaths.push(fw.relativePath)
            metas.push({ name: `${base}-frame-${i + 1}.jpg`, relativePath: fw.relativePath, path: fw.path, size: fw.size, mime: 'image/jpeg', kind: 'frame', note: `视频「${att.name}」抽帧` })
          }
          meta.note = framePaths.length ? `已抽 ${framePaths.length} 帧` : '抽帧失败：未取到帧'
          extracted.push({ name: att.name, note: framePaths.length ? `（已抽帧为图片：${framePaths.join('、')}；完整视频在附件区）` : '（视频抽帧失败：未取到帧；完整文件在附件区）' })
        } catch (e) {
          const reason = e instanceof Error ? e.message : String(e)
          meta.note = `抽帧失败：${reason}`
          extracted.push({ name: att.name, note: `（视频抽帧失败：${reason}；完整文件在附件区）` })
        }
      } else if (kind === 'image') {
        meta.note = '图片文件已落盘，请按相对路径查看'
      } else if (kind === 'document') {
        meta.note = '该文档格式未解析，只提供文件路径'
        extracted.push({ name: att.name, note: '（该文档格式未解析，AI 只能看到文件路径）' })
      }
      metas.push(meta)
    }
    if (pendingProject) {
      const imported = await agentProjectImport(taskId, wd, pendingProject.sourcePath, pendingProject.kind)
      metas.push({
        name: imported.sourceName || pendingProject.name,
        relativePath: imported.relativePath,
        path: imported.path,
        size: imported.totalBytes,
        mime: pendingProject.kind === 'zip' ? 'application/zip' : 'inode/directory',
        kind: 'project',
        fileCount: imported.fileCount,
        totalBytes: imported.totalBytes,
        skipped: imported.skipped,
        note: `项目副本已导入：${imported.fileCount} 个文件，共 ${formatSize(imported.totalBytes)}${imported.skipped ? `，跳过 ${imported.skipped} 项（符号链接/重目录等）` : ''}；请先浏览目录结构再修改`,
      })
      extracted.push({ name: imported.sourceName || pendingProject.name, note: `（项目副本位于 ${imported.relativePath}，共 ${imported.fileCount} 个文件；请先读取目录结构与关键文件）` })
    }
    return { attachments: metas, extracted }
  }, [accounts, pendingAttachments, pendingProject, resolveTranscribeKey])

  const submit = async () => {
    if (dispatchBusy) return
    if (blockedByPlaceholders()) return
    // v0.1.589：流程模板点派活启动流程（两步并行查询），不走单任务派活
    if (appliedTemplate?.flowKind === 'uninstall-app') { await startUninstallFlow(); return }
    const parsed = parseDelegation(input)
    if (parsed.unknownToken) { notify(`没有叫 #${parsed.unknownToken} 的 Agent，请从 # 列表里选`, 'err'); return }
    const rawText = (parsed.agentId ? parsed.taskText : input).trim()
    const effectiveRaw = attachmentOnlyText(rawText, hasDispatchAttachments)
    const taskText = skillPick ? buildSkillTaskText(skillPick, effectiveRaw) : effectiveRaw
    if (!taskText) { notify('先写下要派的活', 'err'); return }
    // 派活选择器里选中的 Agent 后来被隐藏/停用：拦下提示改选；任务里显式写 #Agent名 指定不受隐藏影响（未启用仍会被可用性拦下）
    if (!parsed.agentId && targetAgent !== 'auto' && !isAgentSelectable(settings.enabled, settings.hiddenPlatforms, targetAgent)) {
      const hd = agentDef(targetAgent)
      const reasons: string[] = []
      if (isAgentHidden(settings.hiddenPlatforms, targetAgent)) reasons.push('已隐藏')
      if (!settings.enabled[targetAgent]) reasons.push('未启用')
      notify(`${hd?.name ?? targetAgent} ${reasons.join('、')}，请改选自动或其他 Agent；恢复显示并打开启用开关后可选`, 'err')
      return
    }
    if (hasDispatchAttachments && !desktop) { notify('附件派活仅桌面端可用', 'err'); return }
    if (hasDispatchAttachments && !workdir.trim()) { notify('添加附件需要先填写工作目录，附件会保存到工作目录的任务附件区', 'err'); return }
    // v0.1.582：派活判定用新鲜探测——缓存过期或补全未完成时先等一轮完整刷新
    const fresh = await ensureFreshDetect()
    const availNow = (id: string) => {
      const d = agentDef(id)
      return d ? agentAvailability(d, fresh.detectMap[id], settingsRef.current, accountsRef.current, settingsRef.current.accounts) : null
    }
    const readyNow = AGENT_REGISTRY.filter(a => isAgentSelectable(settings.enabled, settings.hiddenPlatforms, a.id) && availNow(a.id)?.state === 'ready')
    let agentId = parsed.agentId
    if (!agentId) {
      if (targetAgent !== 'auto') agentId = targetAgent
      else if (settings.master.masterAgentId && isAgentSelectable(settings.enabled, settings.hiddenPlatforms, settings.master.masterAgentId)
        && availNow(settings.master.masterAgentId)?.state === 'ready') agentId = settings.master.masterAgentId
      else agentId = readyNow[0]?.id ?? null
    }
    if (!agentId) { notify('没有可委派的 Agent：先到设置 · Agent 管理启用并完成绑定', 'err'); return }
    const def = agentDef(agentId)!
    const avail = availNow(agentId)
    if (avail?.state !== 'ready') { notify(`${def.name} 现在不可委派：${avail?.reason ?? '未就绪'}`, 'err'); return }
    if (noVaultCoverage && !outsideOk) {
      notify(settings.vault.enabled ? '未填工作目录：本次任务没有文件保险箱覆盖，请先勾选风险确认' : '文件保险箱已关闭：请先勾选风险确认（改动不可还原）', 'err')
      return
    }
    const heavy = isHeavyTask(taskText, heavyMode === 'auto' ? undefined : heavyMode === 'heavy')
    const taskId = uid()
    let base: AgentTask = {
      id: taskId, text: taskText, agentId, agentName: def.name, kind: def.kind,
      workdir: workdir.trim(), heavy, outsideOk: noVaultCoverage ? outsideOk : false,
      status: 'queued', output: [], createdAt: Date.now(),
      ...(pendingReview ? { forceReview: true } : {}),
      // v0.1.626：DevEco 模型/强度快照定格在本单
      ...(agentId === 'deveco' ? {
        modelId: resolveDevecoModel(settings.agentModels?.deveco?.model, devecoModels.models),
        variant: settings.agentModels?.deveco?.variant ?? '',
      } : settings.agentModels?.[agentId]?.model ? { modelId: settings.agentModels[agentId].model } : {}),
      ...(skillPick ? { title: `【技能 · ${skillPick.name}】${effectiveRaw.split('\n')[0].slice(0, 48)}` } : {}),
    }
    // 主控不合格（已隐藏/未启用/未安装或不可用）时自动回退到第一个可用并在任务卡标注（不静默换人）
    if (!parsed.agentId && targetAgent === 'auto' && settings.master.masterAgentId
      && agentId !== settings.master.masterAgentId) {
      const masterId = settings.master.masterAgentId
      const masterReasons = agentSelectBlockReasons(fresh.detectMap[masterId], !!settings.enabled[masterId], isAgentHidden(settings.hiddenPlatforms, masterId))
      const masterAvail = availNow(masterId)
      if (masterReasons.length || masterAvail?.state !== 'ready') {
        const masterName = agentDef(masterId)?.name ?? masterId
        const reasonText = masterReasons.length ? masterReasons.join('、') : (masterAvail?.reason ?? '未就绪')
        base = { ...base, note: `主控 ${masterName} 当前不可用（${reasonText}），已回退到 ${def.name} 直接执行（未拆活）` }
      }
    }
    // 主控拆活（二期）：没写 #、没指定委派对象、落到 CLI 型主控时，先递给主控拆成子任务清单；
    // 桌面型主控只能人工拆活，整单打开它（设置里已明示），行为与一期一致。
    // 多账户落定：界面选了具体条目就用它，否则按最久未用自动选（# 指定也一样）
    if (multiAccountCapable(def)) {
      const explicit = targetAgent === agentId && entryPick !== 'auto'
        ? settings.accounts.find(e => e.id === entryPick && e.agentId === agentId && e.enabled)
        : undefined
      const entry = explicit ?? pickEntryLru(settings.accounts.filter(e => e.agentId === agentId))
      if (entry) base = { ...base, accountEntryId: entry.id, accountEntryLabel: entryDisplayName(entry) }
    }
    const viaMaster = !parsed.agentId && targetAgent === 'auto'
      && !!settings.master.masterAgentId && agentId === settings.master.masterAgentId
    if (viaMaster && effectiveDispatch(def, fresh.detectMap[agentId]) === 'cli') {
      base = {
        ...base,
        text: buildMasterPrompt(taskText, readyNow.map(a => a.name)),
        title: taskText.split('\n')[0].slice(0, 60),
        planFor: taskText,
        heavy: false,
      }
    }
    // 上限检查（按已记账本金额）：附件落盘前先拦，避免护栏停住时白写文件；
    // 付费放行口径不变——需放行的任务仍先落盘再进 waiting-approval。
    const gate = quotaGate(settings, def, settings.bindings[agentId], accounts)
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0)
    const cap = capCheck(settings, ledgerSpentSince(ledger, startOfDay.getTime()), ledgerSpentSince(ledger, sessionStartRef.current))
    if (gate.decision !== 'approval' && cap === 'over-stop') { notify('已达到额度护栏上限（单会话/每日），本次派活已停住；到设置 · 额度护栏调整上限后再派', 'err'); return }
    // v0.1.581：附件必须在进入 waiting-approval/queued 前落盘；任务记录只存元数据
    if (hasDispatchAttachments) {
      setDispatchBusy(true)
      try {
        const prepared = await prepareDispatchAttachments(taskId, workdir.trim())
        const finalText = buildAgentAttachmentPrompt({ userText: taskText, taskId, attachments: prepared.attachments, extracted: prepared.extracted })
        base = {
          ...base,
          text: viaMaster ? buildMasterPrompt(finalText, readyNow.map(a => a.name)) : finalText,
          planFor: viaMaster ? finalText : base.planFor,
          title: base.title ?? (rawText ? rawText.split('\n')[0].slice(0, 60) : `附件任务（${prepared.attachments.length} 项）`),
          attachments: prepared.attachments,
          resultDir: `AI-Cube-Result/${taskId}`,
        }
      } catch (e) {
        notify(`附件准备失败：${e instanceof Error ? e.message : String(e)}`, 'err')
        return
      } finally {
        setDispatchBusy(false)
      }
    }
    // 额度护栏：付费账户先停住等放行
    if (gate.decision === 'approval') {
      setTasks(prev => [{ ...base, status: 'waiting-approval', approvalReason: gate.reason }, ...prev])
      setInput(''); setAppliedTemplate(null); setSkillPick(null); setPendingReview(false); setPendingAttachments([]); setPendingProject(null)
      notify('已停住：这次派活要花付费账户的钱，请在任务卡上放行')
      return
    }
    if (cap === 'over-notify') notify('提醒：Agent 花费已超过你设的上限，本次仍继续派活')
    setTasks(prev => [base, ...prev])
    setInput(''); setAppliedTemplate(null); setSkillPick(null); setPendingReview(false); setPendingAttachments([]); setPendingProject(null)
  }

  /** v0.1.512（①）：导入会话续跑——生成带原会话 id 的任务，派活时走各家 resume 形式 */
  const importSession = (p: SessionImportPayload) => {
    const def = agentDef(p.agentId)
    if (!def) return
    const entry = settings.accounts.find(e => e.id === p.entryId && e.agentId === p.agentId)
    const task: AgentTask = {
      id: uid(), text: p.prompt,
      title: `导入会话续跑：${p.title.slice(0, 44)}`,
      agentId: def.id, agentName: def.name, kind: def.kind,
      workdir: p.cwd, heavy: false, outsideOk: p.outsideOk,
      status: 'queued', output: [], createdAt: Date.now(),
      sessionId: p.sessionId,
      accountEntryId: entry?.id, accountEntryLabel: entry ? entryDisplayName(entry) : undefined,
      note: `从 ${def.name} 本地存档导入（会话 ${p.sessionId.slice(0, 8)}…），用原会话上下文续跑`,
    }
    setTasks(prev => [task, ...prev])
    setView('board')
    notify(`已导入 ${def.name} 的会话，排队续跑中`)
  }

  /** v0.1.512（②）：建一对赛马任务（同题、双槽位），开跑时各自建 worktree 并行执行 */
  const createRaceTasks = (text: string, repo: string, racers: Array<RaceCandidateInput & { speed: { basis: string } }>) => {
    const raceId = `race-${Date.now().toString(36)}-${++uidSeq}`
    const made: AgentTask[] = racers.slice(0, 2).map((c, i) => {
      const def = agentDef(c.agentId)!
      const other = racers[1 - i]
      return {
        id: uid(), text, title: `赛马 · ${text.split('\n')[0].slice(0, 48)}`,
        agentId: def.id, agentName: def.name, kind: def.kind,
        workdir: repo, heavy: false, outsideOk: noVaultCoverage ? outsideOk : false,
        status: 'queued' as const, output: [], createdAt: Date.now(),
        raceId, raceSlot: (i === 0 ? 'A' : 'B') as 'A' | 'B', raceRepo: repo,
        accountEntryId: c.entryId, accountEntryLabel: c.entryLabel,
        note: `赛马对手：${other.agentName}${other.entryLabel ? ` · ${other.entryLabel}` : ''}；入选依据：${c.speed.basis}`,
      }
    })
    setTasks(prev => [...made, ...prev])
    setInput(''); setAppliedTemplate(null); setSkillPick(null); setPendingReview(false)
    setRaceApproval(null); setRaceNotice(null)
    notify(`赛马开始：${made[0].agentName} vs ${made[1].agentName}，两版完成后先互相审查、再并排对比`)
  }

  /** v0.1.512（②）赛马发起：仅 git 仓库、显式点赛马才走；选人由实测速度挑最快的两个
   *  免费选手；免费不够两个时把付费候选摆出来等放行，绝不静默跑付费。 */
  const submitRace = async () => {
    if (blockedByPlaceholders()) return
    const raceBlock = raceAttachmentBlock(hasDispatchAttachments, true)
    if (raceBlock) { setRaceNotice({ text: raceBlock, plain: true }); return }
    const parsed = parseDelegation(input)
    if (parsed.unknownToken) { notify(`没有叫 #${parsed.unknownToken} 的 Agent，请从 # 列表里选`, 'err'); return }
    if (parsed.agentId) {
      setRaceNotice({ text: '赛马的选手由实测速度自动挑，不接受 # 指定；要指定单个 Agent 请切回普通派活。' })
      return
    }
    const text = input.trim()
    if (!text) { notify('先写下要派的活', 'err'); return }
    const repo = workdir.trim()
    if (!repo) {
      setRaceNotice({ text: '赛马要先填工作目录：得是一个 git 仓库，两边各开一份隔离工作区（worktree）并行跑同一个任务。' })
      return
    }
    if (noVaultCoverage && !outsideOk) {
      notify(settings.vault.enabled ? '未填工作目录：赛马没有文件保险箱覆盖，请先勾选风险确认' : '文件保险箱已关闭：请先勾选风险确认（赛马的改动也靠保险箱兜底）', 'err')
      return
    }
    const info = await agentGitInfo(repo)
    if (!info.isRepo) {
      setRaceNotice({ text: '这个目录不是 git 仓库，赛马走不了（赛马靠 git worktree 隔离两份代码）。普通派活有文件保险箱兜底，可以照常派。', plain: true })
      return
    }
    // 选手池：已就绪且能无头派活的 Agent、条目级展开；费用类别如实标注
    // v0.1.582：赛马选人同样先过新鲜度闸门，不用过期缓存选人
    const fresh = await ensureFreshDetect()
    const readyNow = AGENT_REGISTRY.filter(a => {
      const d = agentDef(a.id)
      return d && isAgentSelectable(settingsRef.current.enabled, settingsRef.current.hiddenPlatforms, a.id)
        && agentAvailability(d, fresh.detectMap[a.id], settingsRef.current, accountsRef.current, settingsRef.current.accounts).state === 'ready'
    })
    const cands: RaceCandidateInput[] = []
    for (const def of readyNow) {
      if (effectiveDispatch(def, fresh.detectMap[def.id]) !== 'cli') continue
      const binding = settings.bindings[def.id]
      const paid = def.kind === 'shell' && binding?.kind === 'account'
      const acct = paid && binding?.kind === 'account' ? accounts.find(a => a.id === binding.accountId) : undefined
      const paidLabel = paid ? (acct ? (acct.label || PROVIDER_MAP[acct.providerId]?.name || acct.providerId) : '已绑定的付费账户') : undefined
      if (multiAccountCapable(def)) {
        for (const e of settings.accounts.filter(x => x.agentId === def.id && x.enabled)) {
          cands.push({ agentId: def.id, agentName: def.name, entryId: e.id, entryLabel: entryDisplayName(e), cost: paid ? 'paid' : 'free', paidLabel })
        }
      } else {
        cands.push({ agentId: def.id, agentName: def.name, cost: paid ? 'paid' : 'free', paidLabel })
      }
    }
    const probe = loadProbeStore()
    const pick = pickRaceCandidates(cands, c => {
      const b = settings.bindings[c.agentId]
      return raceSpeed(c.agentId, ledgerRef.current, probe, b?.kind === 'account' ? b.accountId : undefined)
    })
    if (pick.shortReason) { setRaceNotice({ text: pick.shortReason }); return }
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0)
    const cap = capCheck(settings, ledgerSpentSince(ledger, startOfDay.getTime()), ledgerSpentSince(ledger, sessionStartRef.current))
    if (cap === 'over-stop') { notify('已达到额度护栏上限（单会话/每日），赛马已停住；到设置 · 额度护栏调整上限后再发起', 'err'); return }
    if (pick.needsApproval.length) {
      // 免费选手不够两个：付费候选单独摆出来，等用户放行了才凑齐开赛
      setRaceApproval({ text, repo, chosen: pick.chosen, needsApproval: pick.needsApproval })
      return
    }
    createRaceTasks(text, repo, pick.chosen)
  }

  const stopTask = async (task: AgentTask) => {
    stoppedRef.current.add(task.id)
    await agentRunStop(task.id)
    // 进程表条目已被移除，轮询拿不到退出码，这里直接按「已停止」结算
    const fresh = tasksRef.current.find(t => t.id === task.id)
    if (fresh && fresh.status === 'running') void finalizeCliTask(fresh, -1)
  }

  const approveTask = (task: AgentTask) => updateTask(task.id, { status: 'queued', approvalReason: undefined, note: '已放行（付费账户）' })
  const rejectTask = (task: AgentTask) => updateTask(task.id, { status: 'stopped', endedAt: Date.now(), note: '未放行，已取消' })

  // v0.1.543 远程访问（Mac 侧）：注册远程任务处理器（权限面由 remoteAccess
  // 白名单收口，本处只提供派活/看板/结果/放行四件事）、接审计、按存档开关
  // 恢复监听。远程派活走精简口径：第一个已启用且可命令行派活的 Agent、
  // 工作目录用保险箱设置；过额度护栏（付费绑定落待放行，与本机派活同规）。
  const onAuditRef = useRef(onAudit)
  onAuditRef.current = onAudit
  useEffect(() => {
    if (!desktop) return
    setRemoteAuditSink((action, detail) => onAuditRef.current?.(action, detail))
    const remoteHandlers: RemoteTaskHandlers = {
      list: async () => ({
        tasks: tasksRef.current.slice(0, 50).map(t => ({
          id: t.id, title: t.title || t.text.slice(0, 60), status: t.status,
          agentName: t.agentName, createdAt: t.createdAt, endedAt: t.endedAt ?? null,
          note: t.note ?? '',
        })),
      }),
      result: async (taskId) => {
        const t = tasksRef.current.find(x => x.id === taskId)
        if (!t) throw new Error('任务不存在或已被清理')
        // v0.1.558（④）：与桌面任务卡同一套最终答案提取——手机只渲染
        // finalAnswer，原始事件流尾巴单独回传供折叠查看。此前直接回尾巴
        // 80 行原文，答案被 JSON/thinking 埋掉（真机实证）。
        const rawTail = t.output.slice(-80).join('\n').slice(-6000)
        const parsed = parseCliOutput(t.agentId, t.output)
        const answerFallback = !parsed.finalText
        return {
          id: t.id, title: t.title || t.text.slice(0, 60), status: t.status, agentName: t.agentName,
          output: rawTail, note: t.note ?? '',
          finalAnswer: parsed.finalText || cleanRawTailForDisplay(rawTail),
          rawTail, answerFallback,
          approvalReason: t.approvalReason ?? '',
        }
      },
      create: async (rawText, entryId, opts) => {
        const text = rawText.trim()
        if (!text) throw new Error('任务内容为空')
        const st = settingsRef.current
        // v0.1.576：机器人指定执行者/核实者——按名字解析注册表条目，解析失败
        // 如实抛人话（机器人侧回报失败），绝不静默改派默认 Agent。
        let specifiedDef: AgentDef | undefined
        let specifiedEntry: AgentAccountEntry | undefined
        let specifiedReviewerId: string | undefined
        if (opts?.agentName) {
          const r = resolveBotExecutor(opts.agentName, st)
          if (!r.ok) throw new Error(r.error)
          specifiedDef = r.def
          specifiedEntry = r.entry
        }
        if (opts?.verifierName) {
          const v = resolveBotVerifier(opts.verifierName, st)
          if (!v.ok) throw new Error(v.error)
          specifiedReviewerId = v.agentId
        }
        // v0.1.558（⑦）：手机可指定派给哪个条目——逐项校验给人话，不合法不许
        // 静默换人；不带 entryId 时维持现行「第一个已启用可派活条目」。
        let entry = entryId ? st.accounts.find(e => e.id === entryId) : undefined
        // v0.1.626：手机选 DevEco（无条目型，entryId=agent:deveco）——双开关校验同口径
        if (!specifiedDef && entryId === 'agent:deveco') {
          if (isAgentHidden(st.hiddenPlatforms, 'deveco')) throw new Error('DevEco Code 在 Mac 上已隐藏，请刷新后重新选')
          if (!st.enabled.deveco) throw new Error('DevEco Code 的平台开关在 Mac 上没有打开，请先在 Mac 工作台启用，或换一个')
          specifiedDef = agentDef('deveco')
          entry = undefined
        }
        if (specifiedDef) {
          entry = specifiedEntry
        } else if (entryId) {
          if (!entry) throw new Error('你选的 Agent 条目在 Mac 上找不到了，请刷新后重新选')
          if (isAgentHidden(st.hiddenPlatforms, entry.agentId)) throw new Error(`「${entryDisplayName(entry)}」在 Mac 上已隐藏，请刷新后重新选`)
          if (!st.enabled[entry.agentId]) throw new Error(`「${entryDisplayName(entry)}」的平台开关在 Mac 上没有打开，请先在 Mac 工作台启用，或换一个`)
          if (!entry.enabled) throw new Error(`「${entryDisplayName(entry)}」在 Mac 上没有启用，请先在 Mac 工作台启用，或换一个`)
          const ed = agentDef(entry.agentId)
          if (!ed || (ed.dispatch !== 'cli' && !ed.headlessCli)) throw new Error(`「${entryDisplayName(entry)}」不能命令行派活，请换一个`)
        } else {
          entry = st.accounts.find(e => {
            if (!e.enabled || !isAgentSelectable(st.enabled, st.hiddenPlatforms, e.agentId)) return false
            const d = agentDef(e.agentId)
            return !!d && (d.dispatch === 'cli' || d.headlessCli)
          })
        }
        if (!specifiedDef && !entry) throw new Error('Mac 上没有已启用、可命令行派活的 Agent；请先在 Mac 工作台启用一个')
        const def = specifiedDef ?? agentDef(entry!.agentId)!
        if (st.vault.enabled && !st.vault.workdir) {
          throw new Error('Mac 上还没设默认工作目录，远程派活已停住；请先在 Mac 上：工作台 → 设置 → 权限与保险箱 → 默认工作目录 里填好')
        }
        const base: AgentTask = {
          id: uid(), text, title: text.split('\n')[0].slice(0, 60),
          agentId: def.id, agentName: entry ? entryDisplayName(entry) : def.name, kind: def.kind,
          workdir: st.vault.workdir || '', heavy: false, outsideOk: !st.vault.enabled,
          status: 'queued', output: [], createdAt: Date.now(),
          ...(entry ? { accountEntryId: entry.id } : {}),
          ...(def.id === 'deveco' ? {
            modelId: resolveDevecoModel(st.agentModels?.deveco?.model, devecoModels.models),
            variant: st.agentModels?.deveco?.variant ?? '',
          } : st.agentModels?.[def.id]?.model ? { modelId: st.agentModels[def.id].model } : {}),
          ...(specifiedReviewerId ? { reviewerAgentId: specifiedReviewerId, forceReview: true } : {}),
          ...(opts?.source ? { source: opts.source } : {}),
          ...(opts?.botTaskId ? { botTaskId: opts.botTaskId } : {}),
        }
        const gated = prepareDerivedTask(base)
        setTasks(prev => [gated, ...prev].slice(0, 100))
        return { taskId: gated.id, status: gated.status, agentName: gated.agentName }
      },
      approve: async (taskId) => {
        const t = tasksRef.current.find(x => x.id === taskId)
        if (!t) throw new Error('任务不存在或已被清理')
        if (t.status !== 'waiting-approval') throw new Error('该任务不在待放行状态')
        approveTask(t)
        return { taskId: t.id, status: 'queued' }
      },
      reject: async (taskId) => {
        const t = tasksRef.current.find(x => x.id === taskId)
        if (!t) throw new Error('任务不存在或已被清理')
        if (t.status !== 'waiting-approval') throw new Error('该任务不在待放行状态')
        rejectTask(t)
        return { taskId: t.id, status: 'stopped' }
      },
      // v0.1.558（⑥）：远程删除——仅已结束状态可删，其余一律拒绝给人话
      // （删除动作本身经 remoteHost 进审计日志）。
      delete: async (taskId) => {
        const t = tasksRef.current.find(x => x.id === taskId)
        if (!t) throw new Error('任务不存在或已被清理')
        const DELETABLE = ['done', 'failed', 'stopped', 'unresolved']
        if (!DELETABLE.includes(t.status)) {
          if (t.status === 'waiting-approval') throw new Error('这个任务还在等你放行，先拒绝它再删')
          throw new Error('任务还没结束（排队/运行中），不能删除；先停掉它再删')
        }
        setTasks(prev => prev.filter(x => x.id !== taskId))
        return { taskId, deleted: true }
      },
      // v0.1.558（⑦）：派活候选——已启用且可命令行派活的条目；额度小字
      // 按 538 桌面同款口径（entryQuotaView + quotaHint）在 Mac 侧算成
      // 字符串回传，手机只展示，不重复实现额度逻辑。
      agents: async () => ({
        agents: settingsRef.current.accounts
          .filter(e => {
            if (!e.enabled || !isAgentSelectable(settingsRef.current.enabled, settingsRef.current.hiddenPlatforms, e.agentId)) return false
            const d = agentDef(e.agentId)
            return !!d && (d.dispatch === 'cli' || d.headlessCli)
          })
          .map(e => {
            const def = agentDef(e.agentId)!
            const hint = quotaHint(entryQuotaView(def, e, quotasRef.current, quotaCache, Date.now()))
            return {
              entryId: e.id, entryLabel: entryDisplayName(e), agentName: def.name,
              quotaText: hint?.text ?? '',
            }
          })
          // v0.1.626：DevEco 无账户条目（单账户现有登录），手机远程派活目标单独补上；
          // 双开关（显示+启用）与命令已装才出现，entryId 用 agent: 前缀与条目区分
          .concat((() => {
            const def = agentDef('deveco')!
            if (!isAgentSelectable(settingsRef.current.enabled, settingsRef.current.hiddenPlatforms, 'deveco')) return []
            if (!detectMapRef.current.deveco?.cliPath) return []
            const hint = quotaHint(agentQuotaView(def, undefined, nativeEntryId('deveco'), quotasRef.current, quotaCache, Date.now()))
            return [{ entryId: 'agent:deveco', entryLabel: '默认（现有登录）', agentName: def.name, quotaText: hint?.text ?? '' }]
          })()),
      }),
    }
    registerRemoteTaskHandlers(remoteHandlers)
    // v0.1.575 Telegram 机器人派活：每 10 秒领一次服务器队列，经上面同一套
    // 派活路径建卡（护栏/保险箱/工作目录同规），终态回报结果摘要。开关关或
    // 未登录账号时本轮直接跳过；轮询失败静默重试。
    const botDeps = {
      isEnabled: async () => loadBotDispatchEnabled() && await hasAccountSession(),
      fetchPending: botTasksPending,
      createTask: async (text: string, botTaskId: string, specify?: { agentName?: string; verifierName?: string }) => {
        const r = await remoteHandlers.create(text, undefined, {
          source: 'telegram' as const, botTaskId,
          agentName: specify?.agentName, verifierName: specify?.verifierName,
        }) as { taskId: string }
        return { taskId: r.taskId }
      },
      getLocalTask: (taskId: string): BotLocalTaskState | null => {
        let t = tasksRef.current.find(x => x.id === taskId)
        if (!t) return null
        // 接力后跟随到接棒任务的终态再回报
        while (t.relayToId) {
          const next = tasksRef.current.find(x => x.id === t!.relayToId)
          if (!next) break
          t = next
        }
        const rawTail = t.output.slice(-80).join('\n').slice(-6000)
        const parsed = parseCliOutput(t.agentId, t.output)
        const summary = t.status === 'done'
          ? (parsed.finalText || cleanRawTailForDisplay(rawTail))
          : (t.note || parsed.finalText || cleanRawTailForDisplay(rawTail))
        return { status: t.status, summary }
      },
      cancelLocalTask: async (taskId: string) => {
        const t = tasksRef.current.find(x => x.id === taskId)
        if (!t) return false
        if (t.status === 'waiting-approval') { rejectTask(t); return true }
        if (t.status === 'queued' || t.status === 'queued-heavy' || t.status === 'waiting-relay') {
          updateTask(t.id, { status: 'stopped', endedAt: Date.now(), note: '已从 Telegram 取消' })
          return true
        }
        if (t.status === 'running') { await stopTask(t); return true }
        return ['done', 'failed', 'stopped', 'unresolved'].includes(t.status)
      },
      reportStatus: botTaskReportStatus,
      loadMap: loadBotDispatchMap,
      saveMap: saveBotDispatchMap,
    }
    void botDispatchTick(botDeps)
    const botTimer = window.setInterval(() => { void botDispatchTick(botDeps) }, BOT_DISPATCH_POLL_MS)
    void syncRemoteHostWithSettings()
    return () => { window.clearInterval(botTimer); registerRemoteTaskHandlers(null); setRemoteAuditSink(null) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desktop])

  // 配对确认（Mac 人工确认是配对完成的必要一环）：订阅主机快照
  const remoteSnap = useSyncExternalStore(subscribeRemoteHost, getRemoteSnapshot)

  const completeManualTask = (task: AgentTask) => {
    const now = Date.now()
    addLedger({
      id: `led-${task.id}`, taskId: task.id, agentId: task.agentId, agentName: task.agentName, kind: task.kind,
      agentEntryId: task.accountEntryId, agentEntryLabel: task.accountEntryLabel,
      startedAt: task.startedAt ?? now, endedAt: now, durationMs: now - (task.startedAt ?? now),
      status: 'manual', costYuan: null,
    })
    updateTask(task.id, { status: 'done', endedAt: now, note: '已在应用内完成（手动标记）' })
  }

  const summary = useMemo(() => summarizeLedger(ledger), [ledger])
  const settleShare = useMemo(() => raceFreeShare(ledger), [ledger])
  const settleTrend = useMemo(() => last7DaysTrend(ledger, Date.now()), [ledger])
  const settleMaxCount = Math.max(1, ...settleTrend.map(d => d.count))
  const settleCells = [
    { value: summary.totalTokens ? summary.totalTokens.toLocaleString() : '—', label: '已上报 tokens' },
    ...(summary.totalCostUsd ? [{ value: `$${summary.totalCostUsd.toFixed(4)}`, label: 'CLI 上报金额（美元原值）' }] : []),
    ...(summary.totalCostYuan ? [{ value: `¥${summary.totalCostYuan.toFixed(2)}`, label: '魔方记账金额' }] : []),
  ]
  const settleMoneyNotes = [
    ...(!summary.totalCostUsd ? ['CLI 上报金额暂无数据'] : []),
    ...(!summary.totalCostYuan ? ['魔方记账金额暂无数据'] : []),
  ]
  const runningCount = tasks.filter(t => t.status === 'running').length
  // v0.1.627：一键删除全部备份计划（运行中/排队/待放行任务的备份受保护跳过）
  const vaultPurgePlan = planVaultPurge(
    vaultEntries, vaultStats.baselines,
    new Set(tasks.filter(t => ['queued', 'queued-heavy', 'running', 'waiting-approval', 'waiting-relay'].includes(t.status)).map(t => t.id)),
  )
  const runVaultPurge = async () => {
    if (vaultPurgeBusy) return
    setVaultPurgeBusy(true)
    try {
      let removed = 0
      if (vaultPurgePlan.entryIds.length) removed += await agentVaultDeleteEntries(vaultPurgePlan.entryIds)
      let freed = 0
      for (const taskId of vaultPurgePlan.baselineTaskIds) {
        freed += await agentVaultDeleteBaseline(taskId).catch(() => 0)
      }
      setVaultPurgeOpen(false)
      notify(`已删除全部备份：版本记录 ${removed} 条、基线镜像 ${vaultPurgePlan.baselineCount} 个，预计释放 ${formatBytes(vaultPurgePlan.bytes)}${freed ? `（基线实测释放 ${formatBytes(freed)}）` : ''}${vaultPurgePlan.protectedEntries + vaultPurgePlan.protectedBaselines > 0 ? '；运行中任务的备份已保护保留' : ''}`)
      void refreshVault()
    } catch (e) {
      notify(`删除备份失败：${e instanceof Error ? e.message : String(e)}`, 'err')
    } finally {
      setVaultPurgeBusy(false)
    }
  }
  const taskGroupCounts = useMemo(() => {
    const counts = { all: tasks.length, running: 0, pending: 0, completed: 0 }
    for (const t of tasks) counts[taskBoardGroup(t.status)]++
    return counts
  }, [tasks])
  const activeBoardTasks = tasks.filter(t => taskBoardGroup(t.status) !== 'completed')
  const completedBoardTasks = tasks.filter(t => taskBoardGroup(t.status) === 'completed')
  const filteredBoardTasks = taskFilter === 'all'
    ? activeBoardTasks
    : tasks.filter(t => taskBoardGroup(t.status) === taskFilter)

  if (!desktop) {
    // v0.1.543：安卓端走远程模式（连家里 Mac 派活/看结果/放行）；Web 端不做远程
    if (isNativeApp()) return (
      <RemotePhoneView speechDeps={{
        accounts,
        resolveKey: async (acct) => {
          const pwd = sessionPwdRef.current
          if (!pwd || !acct.encryptedKey) return null
          try { return await decryptSecret(acct.encryptedKey, pwd) } catch { return null }
        },
      }} />
    )
    return (
      <div className="aw-wrap">
        <div className="aw-card aw-empty">
          <Bot size={28} />
          <h3>Agent 工作台需要桌面端</h3>
          <p>派活要拉起你电脑上的 Agent 应用与命令行工具，网页版做不到。手机上可用安卓版魔方远程连回家里 Mac 派活；网页版请在 Mac 桌面端打开本页。</p>
        </div>
      </div>
    )
  }

  return (
    <div className="aw-wrap">
      {remoteSnap.pairConfirm && (
        <div className="aw-modal-backdrop">
          <div className="aw-modal" role="dialog" aria-label="远程配对确认">
            <h4>有设备要配对这台 Mac</h4>
            <p className="aw-modal-text">
              设备「{remoteSnap.pairConfirm.deviceName || '未命名设备'}」已输对配对码（经{remoteSnap.pairConfirm.via === 'relay' ? '中转' : '局域网'}）。
              只有你在这里点「允许配对」，它才能远程派活、看任务与放行；不认识就点拒绝。
            </p>
            <div className="aw-modal-actions">
              <button className="btn" onClick={() => void rejectRemotePairing()}>拒绝</button>
              <button className="btn primary" onClick={() => void confirmRemotePairing()}>允许配对</button>
            </div>
          </div>
        </div>
      )}
      <div className="aw-topbar">
        <div className="aw-tabs">
          <button className={view === 'board' ? 'on' : ''} onClick={() => setView('board')}><LayoutList size={14} /> 任务板</button>
          <button className={view === 'vault' ? 'on' : ''} onClick={() => setView('vault')}><FolderLock size={14} /> 文件保险箱{vaultEntries.length ? `（${vaultEntries.length}）` : ''}</button>
          <button className={view === 'sessions' ? 'on' : ''} onClick={() => setView('sessions')}><History size={14} /> 导入会话</button>
          <button className={view === 'settings' ? 'on' : ''} onClick={() => setView('settings')}><Settings2 size={14} /> 设置</button>
        </div>
        <span className="aw-topnote">运行中 {runningCount} / 并行上限 {settings.parallel.maxParallel}</span>
      </div>

      {/* v0.1.518：派活取 Key 的原地解锁框——钥匙串静默恢复失败后才出现；解锁成功
          自动续跑刚才那次派活，取消才把「已取消」文案落到任务卡上 */}
      {unlockPromptOpen && (
        <div className="aw-modal-backdrop" onClick={() => { if (!unlockBusy) settleUnlockPrompt(null) }}>
          <div className="aw-modal" style={{ width: 'min(420px, 92vw)' }} onClick={e => e.stopPropagation()}>
            <h3>解锁保险箱</h3>
            <p className="aw-note">这次派活要用到绑定账户的 Key，输一次主密码解锁，解锁后会自动继续刚才的派活。</p>
            <div className="aw-modal-label">主密码</div>
            <input
              className="aw-modal-select" type="password" autoFocus value={unlockInput}
              onChange={e => { setUnlockInput(e.target.value); setUnlockError('') }}
              onKeyDown={e => { if (e.key === 'Enter') void submitUnlockPrompt() }}
              placeholder="输入保险箱主密码"
            />
            {unlockError && <p className="aw-note" style={{ color: 'var(--danger, #d33)' }}>{unlockError}</p>}
            <div className="aw-modal-actions">
              <button className="btn sm" disabled={unlockBusy} onClick={() => settleUnlockPrompt(null)}>取消</button>
              <button className="btn sm primary" disabled={!unlockInput || unlockBusy} onClick={() => void submitUnlockPrompt()}>
                {unlockBusy ? '验证中…' : '解锁并继续派活'}
              </button>
            </div>
          </div>
        </div>
      )}

      {view === 'settings' && (
        <AgentSettingsPanel
          settings={settings} onChange={setSettings} accounts={accounts} quotas={quotas} detectMap={detectMap} detectPending={detectPending} ledger={ledger}
          onRedetect={() => void runDetect()} vaultEntries={vaultEntries}
          onPruneNow={() => { void runPrune('手动清理') }}
          notify={notify}
          onOpenAudit={onOpenAudit}
        />
      )}

      {view === 'sessions' && (
        <AgentSessionsPanel
          settings={settings} detectMap={detectMap} accountStatus={accountStatus}
          onImported={importSession}
          onGoSettings={() => setView('settings')}
        />
      )}

      {view === 'compare' && compareRaceId && (
        <AgentRaceCompare
          raceId={compareRaceId} tasks={tasks} updateTask={updateTask} notify={notify}
          onBack={() => setView('board')}
        />
      )}

      {view === 'vault' && (
        <div className="aw-card">
          <div className="aw-card-head">
            <span>备份条目（仅本机 ~/.ai-credit-manager/agent-vault/，保留 {settings.vault.retentionDays} 天 / 上限 {settings.vault.capGB}GB，超限自动清最旧）</span>
            <span>
              <button
                className="btn sm"
                disabled={vaultPurgePlan.entryCount + vaultPurgePlan.baselineCount === 0}
                onClick={() => setVaultPurgeOpen(true)}
              ><Trash2 size={13} /> 删除全部备份</button>{' '}
              <button className="btn sm" onClick={() => void refreshVault()}>刷新</button>
            </span>
          </div>
          {(() => {
            const capBytes = settings.vault.capGB * 1024 * 1024 * 1024
            const totalBytes = vaultStats.totalBytes || vaultEntries.reduce((s, e) => s + e.size, 0)
            const pct = capBytes > 0 ? Math.min(100, Math.round((totalBytes / capBytes) * 100)) : 0
            const { visibleRows: usageRows, zeroCount } = splitVaultUsage(mergeVaultUsage(vaultEntries, vaultStats.baselines))
            const cleanable = (taskId: string) => {
              const t = tasks.find(x => x.id === taskId)
              if (!t) return true
              return !['queued', 'queued-heavy', 'running', 'waiting-approval', 'waiting-relay'].includes(t.status)
            }
            return (
              <div className="aw-vault-usage">
                <div className="aw-vault-usage-head">
                  <span>保险箱总占用 <b>{formatBytes(totalBytes)}</b> / 上限 {settings.vault.capGB}GB（含基线镜像与版本记录）</span>
                  <span className="aw-note">{pct}%</span>
                </div>
                <div className="aw-progress"><div style={{ width: `${pct}%` }} /></div>
                {pruneLog && (
                  <div className="aw-note">最近一次清理：{new Date(pruneLog.at).toLocaleString()} · 清掉 {pruneLog.removed} 条过期/超限记录（{pruneLog.trigger}）</div>
                )}
                {(usageRows.length > 0 || zeroCount > 0) && (
                  <>
                    {usageRows.length > 0 && <div className="aw-note">按任务占用（清理基线只删该任务的基线镜像，版本记录保留、仍可一键还原）：</div>}
                    {usageRows.map(u => (
                      <div key={u.taskId} className="aw-vault-row">
                        <div className="aw-vault-main">
                          <div className="aw-vault-path">{u.taskTitle || '任务'}</div>
                          <div className="aw-note">
                            {u.agentName} · 基线镜像 {formatBytes(u.baselineBytes)} · 版本记录 {u.entryCount} 条 / {formatBytes(u.entriesBytes)} · 合计 {formatBytes(u.totalBytes)}
                          </div>
                        </div>
                        {u.baselineBytes > 0 && cleanable(u.taskId) && (
                          cleanConfirmId === u.taskId ? (
                            <>
                              <button className="btn sm primary" onClick={async () => {
                                const freed = await agentVaultDeleteBaseline(u.taskId)
                                setCleanConfirmId(null)
                                notify(`已清理基线：释放 ${formatBytes(freed)}（版本记录未动）`)
                                void refreshVault()
                              }}>确认清理基线</button>
                              <button className="btn sm ghost" onClick={() => setCleanConfirmId(null)}>取消</button>
                            </>
                          ) : (
                            <button className="btn sm" onClick={() => setCleanConfirmId(u.taskId)}>清理基线</button>
                          )
                        )}
                        {u.baselineBytes > 0 && !cleanable(u.taskId) && <span className="aw-note">任务未结束，基线保留中</span>}
                      </div>
                    ))}
                    {zeroCount > 0 && <div className="aw-note">另有 {zeroCount} 个任务未产生备份占用</div>}
                  </>
                )}
              </div>
            )
          })()}
          {vaultEntries.length === 0 && <div className="aw-note">还没有备份。给 CLI 型 Agent 派活并让它改动工作目录里的文件后，被改/被删文件的上一版会出现在这里。</div>}
          {(vaultEntriesExpanded ? vaultEntries : vaultEntries.slice(0, 20)).map(e => (
            <div key={e.id} className="aw-vault-row">
              <div className="aw-vault-main">
                <div className="aw-vault-path">{e.originalPath}</div>
                <div className="aw-note">
                  {new Date(e.createdAt).toLocaleString()} · {e.agentName} · {e.taskTitle || '任务'} · {formatBytes(e.size)}
                  {e.kind === 'pre-restore' ? ' · 还原前备份' : ' · 上一版'}
                </div>
              </div>
              <button className="btn sm" onClick={async () => {
                try {
                  await agentVaultRestore(e.id)
                  notify(`已还原：${e.originalPath}（还原前的当前版也已备份）`)
                  void refreshVault()
                } catch (err) { notify(`还原失败：${err instanceof Error ? err.message : String(err)}`, 'err') }
              }}>一键还原</button>
              <button className="btn sm ghost" onClick={async () => { await agentVaultDeleteEntries([e.id]); void refreshVault() }} aria-label="删除条目"><Trash2 size={13} /></button>
            </div>
          ))}
          {vaultEntries.length > 20 && (
            <button className="btn sm ghost" onClick={() => setVaultEntriesExpanded(v => !v)}>
              {vaultEntriesExpanded ? '收起' : `展开全部 ${vaultEntries.length} 条`}
            </button>
          )}
          {vaultPurgeOpen && (
            <div className="aw-modal-backdrop" onClick={() => { if (!vaultPurgeBusy) setVaultPurgeOpen(false) }}>
              <div className="aw-modal" role="dialog" aria-label="删除全部备份确认" onClick={e => e.stopPropagation()}>
                <h4>删除全部备份？</h4>
                <p className="aw-modal-text">
                  将删除版本记录 <b>{vaultPurgePlan.entryCount} 条</b>、基线镜像 <b>{vaultPurgePlan.baselineCount} 个</b>，
                  共约 <b>{formatBytes(vaultPurgePlan.bytes)}</b>。删除后这些文件的上一版<b>不可还原</b>，请确认不再需要。
                  {vaultPurgePlan.protectedEntries + vaultPurgePlan.protectedBaselines > 0 && (
                    <>运行中/排队任务的备份受保护，本次跳过（版本记录 {vaultPurgePlan.protectedEntries} 条、基线 {vaultPurgePlan.protectedBaselines} 个），任务结束后可再删。</>
                  )}
                </p>
                <div className="aw-modal-actions">
                  <button className="btn" disabled={vaultPurgeBusy} onClick={() => setVaultPurgeOpen(false)}>取消</button>
                  <button className="btn primary" disabled={vaultPurgeBusy} onClick={() => void runVaultPurge()}>
                    {vaultPurgeBusy ? '删除中…' : '确认删除全部'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {view === 'board' && (
        <>
          {!settings.vault.enabled && (
            <div className="aw-risk"><ShieldAlert size={15} /> 文件保险箱已关闭：Agent 以最大权限自动执行，文件改动<b>不可还原</b>。建议到设置 · 权限与保险箱重新打开。</div>
          )}
          <div className="aw-card aw-dispatch"
            onDragOver={e => { if (desktop) e.preventDefault() }}
            onDrop={e => {
              if (!desktop) return
              const files = Array.from(e.dataTransfer.files)
              if (files.length) { e.preventDefault(); void addDispatchFiles(files) }
            }}>
            <div className="aw-dispatch-row">
              <select className="aw-target" value={targetAgent} onChange={e => { setTargetAgent(e.target.value); setEntryPick('auto') }} disabled={raceMode} title={raceMode ? '赛马模式：选手由实测速度自动挑' : '委派给（# 指定优先）'}>
                <option value="auto">自动（主控/第一个可用）</option>
                {targetOpts.map(o => <option key={o.id} value={o.id} disabled={o.disabled}>{o.label}</option>)}
              </select>
              <input className="aw-workdir" type="text" placeholder="让 Agent 干活的项目文件夹，如 /Users/andre/项目"
                value={workdir} onChange={e => setWorkdir(e.target.value)}
                onBlur={commitCardWorkdir}
                onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
              {desktop && (
                <button className="btn sm aw-workdir-pick" onClick={() => {
                  void (async () => {
                    try {
                      const { open } = await import('@tauri-apps/plugin-dialog')
                      const picked = await open({ directory: true, multiple: false, title: '选择让 Agent 干活的项目文件夹' })
                      if (typeof picked === 'string' && picked) {
                        setWorkdir(picked)
                        // 选文件夹是明确确认动作：与失焦同口径立即回写默认工作目录
                        syncedWorkdirRef.current = picked
                        setSettings(prev => (prev.vault.workdir === picked ? prev : { ...prev, vault: { ...prev.vault, workdir: picked } }))
                      }
                    } catch { notify('打开文件夹选择失败，可以直接把路径粘贴到输入框里', 'err') }
                  })()
                }}><FolderOpen size={13} /> 选择</button>
              )}
              <select className="aw-heavy" value={heavyMode} onChange={e => setHeavyMode(e.target.value as typeof heavyMode)} title="重活判定">
                <option value="auto">自动判定轻重</option>
                <option value="heavy">这是重活（构建/测试/打包）</option>
                <option value="light">这是轻活</option>
              </select>
              <button className="btn sm aw-template-open" onClick={() => { setTemplateOpen(true); setTemplateForm(null); setTemplateFormError('') }} disabled={dispatchBusy}>
                <LayoutTemplate size={13} /> 脚本模板
              </button>
            </div>
            {templateNotice && <div className="aw-template-notice" role="status">{templateNotice}</div>}
            {!raceMode && dispatchPreview && <div className="aw-note aw-target-preview">{dispatchPreview.text}</div>}
            {(() => {
              const selDef = targetAgent !== 'auto' ? agentDef(targetAgent) : undefined
              if (!selDef || !multiAccountCapable(selDef)) return null
              const entries = settings.accounts.filter(e => e.agentId === selDef.id && e.enabled)
              if (entries.length < 2) return null
              return (
                <div className="aw-entry-row">
                  <span className="aw-entry-label">用哪个账户：</span>
                  <button className={`aw-entry-chip ${entryPick === 'auto' ? 'on' : ''}`} onClick={() => setEntryPick('auto')}>自动（最久未用）</button>
                  {entries.map(e => {
                    // v0.1.538：行内小字额度提示（与设置卡同一数据源：agentQuota 视图模型）
                    const hint = quotaHint(entryQuotaView(selDef, e, quotas, quotaCache, Date.now()))
                    const hintEl = hint ? <span className={`aw-entry-q ${hint.tone}`}> · {hint.text}</span> : null
                    // v0.1.517：DSH 条目不看登录态（官方 API 路线无登录概念），看 Key 配置状态
                    if (selDef.id === 'dsh') {
                      const ks = dshEntryKeyState(e, ledger.some(l => l.agentEntryId === e.id && l.status === 'done'))
                      return (
                        <button key={e.id} className={`aw-entry-chip ${entryPick === e.id ? 'on' : ''}`} onClick={() => setEntryPick(e.id)}>
                          {entryDisplayName(e)} · {ks.text}{hintEl}
                        </button>
                      )
                    }
                    const login = accountStatus[e.id]?.login
                    const chipText = loginStateText(login, {
                      probeMissing: selDef.credProbeMissing,
                      verifiedAt: settings.verifiedAgents?.[selDef.id],
                    })
                    return (
                      <button key={e.id} className={`aw-entry-chip ${entryPick === e.id ? 'on' : ''}`} onClick={() => setEntryPick(e.id)}>
                        {entryDisplayName(e)}{login === 'yes' ? ' · 已登录' : login === 'no' ? ' · 未登录'
                          : settings.verifiedAgents?.[selDef.id] ? ' · 已验证'
                          : login === 'unknown' && selDef.credProbeMissing === 'unknown' ? ' · 待派活验证'
                          : login ? ` · ${chipText}` : ''}{hintEl}
                      </button>
                    )
                  })}
                </div>
              )
            })()}
            {targetAgent === 'deveco' && (
              <div className="aw-entry-row">
                <span className="aw-entry-label">DevEco 模型：</span>
                <select
                  className="aw-target"
                  value={resolveDevecoModel(settings.agentModels?.deveco?.model, devecoModels.models)}
                  onChange={e => setSettings(prev => {
                    const next = { ...prev, agentModels: { ...(prev.agentModels ?? {}), deveco: { ...(prev.agentModels?.deveco ?? {}), model: e.target.value } } }
                    saveAgentSettings(next)
                    return next
                  })}
                  title="DevEco 内置免费模型（deveco models 动态拉取）"
                >
                  {devecoModels.models.map(m => <option key={m} value={m}>{m.replace(/^deveco\//, '')}（Free）</option>)}
                </select>
                <span className="aw-entry-label">思考强度：</span>
                <select
                  className="aw-target"
                  value={settings.agentModels?.deveco?.variant ?? ''}
                  onChange={e => setSettings(prev => {
                    const next = { ...prev, agentModels: { ...(prev.agentModels ?? {}), deveco: { ...(prev.agentModels?.deveco ?? {}), variant: e.target.value } } }
                    saveAgentSettings(next)
                    return next
                  })}
                  title="--variant 思考强度；模型不支持时派活会如实报错"
                >
                  {DEVECO_VARIANTS.map(v => <option key={v || 'default'} value={v}>{v || '默认'}</option>)}
                </select>
                {devecoModels.fromFallback && <span className="aw-note">模型清单未拉到，显示内置清单{devecoModels.note ? `（${devecoModels.note}）` : ''}</span>}
              </div>
            )}
            {targetAgent !== 'deveco' && AGENT_MODEL_SPECS[targetAgent] && (() => {
              const spec = AGENT_MODEL_SPECS[targetAgent]
              const models = dynModels[targetAgent]?.length ? dynModels[targetAgent] : spec.fallback
              const cur = settings.agentModels?.[targetAgent]?.model ?? ''
              return (
                <div className="aw-entry-row">
                  <span className="aw-entry-label">{agentDef(targetAgent)?.name} 模型：</span>
                  <select className="aw-target" value={cur} title={spec.note}
                    onChange={e => setSettings(prev => {
                      const next = { ...prev, agentModels: { ...(prev.agentModels ?? {}), [targetAgent]: { ...(prev.agentModels?.[targetAgent] ?? {}), model: e.target.value } } }
                      saveAgentSettings(next)
                      return next
                    })}>
                    <option value="">默认（以 App/CLI 内为准）</option>
                    {models.map(m => <option key={m} value={m}>{m}</option>)}
                    {!!cur && !models.includes(cur) && <option value={cur}>{cur}</option>}
                  </select>
                  <span className="aw-note">{spec.note}{spec.listArgs && dynModels[targetAgent] && !dynModels[targetAgent].length ? '；清单未拉到（未登录或 CLI 未装）' : ''}</span>
                </div>
              )
            })()}
            {targetAgent === 'dsh' && (
              <div className="aw-entry-row"><span className="aw-note">DSH 没有 --model 参数，模型在 DSH 自己设置里选（或绑账户注入），魔方不造假下拉。</span></div>
            )}
            {appliedTemplate && templatePlaceholders.length > 0 && (
              <div className={`aw-fill-row ${fillAlert ? 'alert' : ''}`}>
                <span className="aw-fill-label">补全模板信息</span>
                {templatePlaceholders.map(name => {
                  const value = placeholderValues[name] ?? ''
                  const filled = !!value.trim()
                  if (name !== '应用名') {
                    return (
                      <label key={name} className={`aw-fill-field ${filled ? 'filled' : ''}`}>
                        <span>{name}</span>
                        <input
                          ref={el => { if (el) fillFieldRefs.current.set(name, el); else fillFieldRefs.current.delete(name) }}
                          value={value} placeholder={`填${name}`}
                          onChange={e => onPlaceholderChange(name, e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); focusNextFillField(name) } }}
                        />
                        {filled && <small>已填</small>}
                      </label>
                    )
                  }
                  const query = value.trim().toLowerCase()
                  const recentShown = recentApps.filter(a => !query || a.toLowerCase().includes(query))
                  const appsShown = installedApps.filter(a => !query || a.name.toLowerCase().includes(query)).slice(0, 30)
                  return (
                    <label key={name} className={`aw-fill-field aw-app-field ${filled ? 'filled' : ''}`}>
                      <span>{name}</span>
                      <span className="aw-app-picker">
                        <input
                          ref={el => { if (el) fillFieldRefs.current.set(name, el); else fillFieldRefs.current.delete(name) }}
                          value={value} placeholder="选择或输入应用名"
                          onChange={e => onPlaceholderChange(name, e.target.value)}
                          onFocus={() => setAppPickerOpen(true)}
                          onBlur={() => window.setTimeout(() => setAppPickerOpen(false), 150)}
                          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); focusNextFillField(name) } }}
                        />
                        {appPickerOpen && (recentShown.length > 0 || appsShown.length > 0) && (
                          <span className="aw-app-dropdown">
                            {recentShown.length > 0 && <span className="aw-app-group">最近使用</span>}
                            {recentShown.map(appName => (
                              <button key={`recent-${appName}`} onMouseDown={e => {
                                e.preventDefault()
                                const hit = installedApps.find(a => a.name === appName)
                                onPlaceholderChange(name, appName, hit?.path ?? '')
                                setRecentApps(rememberTemplateApp(appName))
                                setAppPickerOpen(false)
                              }}>
                                <b>{appName}</b>
                              </button>
                            ))}
                            {appsShown.length > 0 && <span className="aw-app-group">已装应用</span>}
                            {appsShown.map(app => (
                              <button key={app.path} onMouseDown={e => {
                                e.preventDefault()
                                onPlaceholderChange(name, app.name, app.path)
                                setRecentApps(rememberTemplateApp(app.name))
                                setAppPickerOpen(false)
                              }}>
                                <b>{app.name}</b><small>{app.path}</small>
                              </button>
                            ))}
                          </span>
                        )}
                      </span>
                      {filled && <small>已填</small>}
                      {appsLoadError && <small className="aw-fill-error">{appsLoadError}</small>}
                    </label>
                  )
                })}
              </div>
            )}
            <div className="aw-input-wrap" ref={inputWrapRef}>
              <textarea
                ref={dispatchInputRef}
                className={`aw-input ${appliedTemplate ? 'has-template-badge' : ''}`} rows={3} value={input}
                placeholder="写下要派的活，打 # 可指定 Agent（如：#Pi 把 src 里的日志改成英文）"
                onChange={e => setInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit() }}
                onPaste={e => {
                  if (!desktop) return
                  const files = Array.from(e.clipboardData.files)
                  if (files.length) { e.preventDefault(); void addDispatchFiles(files) }
                }}
              />
              {appliedTemplate && (
                <span className="aw-template-badge">
                  模板：{appliedTemplate.name}{appliedTemplateModified ? ' · 已修改' : ''}
                  <button aria-label="清除模板和输入内容" title="清除模板和输入内容" onClick={clearAppliedTemplate}>×</button>
                </span>
              )}
              <button className="aw-input-expand" onClick={() => setExpandOpen(true)}><Maximize2 size={12} /> 展开</button>
              {expandOpen && (
                <div className="aw-modal-backdrop" onClick={() => setExpandOpen(false)}>
                  <div className="aw-modal aw-input-modal" onClick={e => e.stopPropagation()}>
                    <div className="aw-input-modal-head">
                      <h3>展开编辑</h3>
                      <span className="aw-note">Cmd/Ctrl+Enter 直接派活</span>
                    </div>
                    <div className="aw-note aw-input-modal-info">
                      {dispatchPreview ? dispatchPreview.text : detectPending ? '正在检测本机 Agent…' : '暂无可确认的派活目标'}
                      {` · 附件/项目 ${pendingAttachments.length + (pendingProject ? 1 : 0)} 项`}
                    </div>
                    <textarea
                      className="aw-input aw-input-expanded" value={input} autoFocus
                      placeholder="写下要派的活，打 # 可指定 Agent（如：#Pi 把 src 里的日志改成英文）"
                      onChange={e => setInput(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                          setExpandOpen(false)
                          void (raceMode ? submitRace() : submit())
                        }
                      }}
                      onPaste={e => {
                        if (!desktop) return
                        const files = Array.from(e.clipboardData.files)
                        if (files.length) { e.preventDefault(); void addDispatchFiles(files) }
                      }}
                    />
                    <div className="aw-modal-actions">
                      <button className="btn primary" onClick={() => setExpandOpen(false)}>完成</button>
                    </div>
                  </div>
                </div>
              )}
              {pickerVisible && (
                <div className={`aw-picker ${pickerDir.down ? 'down' : ''}`} style={{ maxHeight: pickerDir.maxH }}>
                  {(pickerList.length > 0 || pickerEntries.length > 0) && <div className="aw-picker-group">委派 Agent</div>}
                  {pickerList.map(a => (
                    <button key={a.id} onClick={() => setInput(prev => prev.replace(/(^|\s)#([^\s#]*)$/, `$1#${a.name} `))}>
                      <b>{a.name}</b><span>{a.kind === 'account' ? '账号登录型 · 免 Key' : '空壳型 · 供 Key'}</span>
                    </button>
                  ))}
                  {pickerEntries.map(({ agent, entry }) => {
                    const hint = quotaHint(entryQuotaView(agent, entry, quotas, quotaCache, Date.now()))
                    return (
                      <button key={`${agent.id}:${entry.id}`} onClick={() => { setTargetAgent(agent.id); setEntryPick(entry.id); setInput(prev => prev.replace(/(^|\s)#([^\s#]*)$/, `$1#${agent.name} `)) }}>
                        <b>{agent.name} · {entryDisplayName(entry)}</b><span>账户条目{hint ? ` · ${hint.text}` : ''}</span>
                      </button>
                    )
                  })}
                  {pickerCommands.length > 0 && <div className="aw-picker-group">原生命令</div>}
                  {pickerCommands.map(c => (
                    <button key={c.id} onClick={() => { setInput(prev => prev.replace(/(^|\s)#([^\s#]*)$/, '$1')); if (c.id === 'compact') dispatchCompact(); else setPendingReview(true) }}>
                      <b>{c.name}</b><span>{c.desc}</span>
                    </button>
                  ))}
                  {pickerSkills.length > 0 && <div className="aw-picker-group">工坊技能</div>}
                  {pickerSkills.map(sk => (
                    <button key={sk.id} onClick={() => { setSkillPick(sk); setInput(prev => prev.replace(/(^|\s)#([^\s#]*)$/, '$1')) }}>
                      <b>{sk.name}</b><span>工坊技能 · 选中后写下具体任务，派活时按该技能口径执行</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            {(skillPick || pendingReview) && (
              <div className="aw-pick-chips">
                {skillPick && <span className="aw-pick-chip">工坊技能 · {skillPick.name}<button onClick={() => setSkillPick(null)}>×</button></span>}
                {pendingReview && <span className="aw-pick-chip">下一件任务将强制交叉审查<button onClick={() => setPendingReview(false)}>×</button></span>}
              </div>
            )}
            {templateOpen && (
              <div className="aw-modal-backdrop" onClick={() => { setTemplateOpen(false); setTemplateForm(null) }}>
                <div className="aw-modal aw-template-modal" onClick={e => e.stopPropagation()}>
                  <div className="aw-template-head">
                    <div>
                      <h3>脚本模板</h3>
                      <div className="aw-note">点模板只填派活卡并切换 Agent / 轻重，不会自动派活。</div>
                    </div>
                    <button className="btn sm ghost" onClick={() => { setTemplateOpen(false); setTemplateForm(null) }}>关闭</button>
                  </div>
                  {templateForm ? (
                    <div className="aw-template-form">
                      <label>
                        <span>模板名</span>
                        <input value={templateForm.name} onChange={e => setTemplateForm({ ...templateForm, name: e.target.value })} placeholder="如：整理截图" />
                      </label>
                      <label className="aw-template-form-wide">
                        <span>模板内容</span>
                        <textarea value={templateForm.text} onChange={e => setTemplateForm({ ...templateForm, text: e.target.value })} placeholder="写模板文本，可用 {{占位符}} 留给应用后填写" rows={5} />
                      </label>
                      <label>
                        <span>建议 Agent</span>
                        <select value={templateForm.agentId} onChange={e => setTemplateForm({ ...templateForm, agentId: e.target.value })}>
                          <option value="auto">自动</option>
                          {AGENT_REGISTRY.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                        </select>
                      </label>
                      <label>
                        <span>轻重</span>
                        <select value={templateForm.heavyMode} onChange={e => setTemplateForm({ ...templateForm, heavyMode: e.target.value as ScriptTemplateHeavyMode })}>
                          <option value="auto">自动轻重</option>
                          <option value="light">轻活</option>
                          <option value="heavy">重活</option>
                        </select>
                      </label>
                      <label>
                        <span>处理方式</span>
                        <input value={templateForm.method} onChange={e => setTemplateForm({ ...templateForm, method: e.target.value })} placeholder="如：先预览再执行" />
                      </label>
                      <label>
                        <span>说明（可选）</span>
                        <input value={templateForm.desc} onChange={e => setTemplateForm({ ...templateForm, desc: e.target.value })} placeholder="卡片上的一句话说明" />
                      </label>
                      {templateFormError && <div className="aw-template-error">{templateFormError}</div>}
                      <div className="aw-modal-actions">
                        <button className="btn sm" onClick={() => { setTemplateForm(null); setTemplateFormError('') }}>取消</button>
                        <button className="btn sm primary" onClick={saveTemplateForm}>{templateForm.id ? '保存修改' : '保存模板'}</button>
                      </div>
                    </div>
                  ) : (
                    <div className="aw-template-groups">
                      {SCRIPT_TEMPLATE_CATEGORIES.map(category => {
                        const items = category === '我的模板' ? customTemplates : BUILTIN_SCRIPT_TEMPLATES.filter(t => t.category === category)
                        return (
                          <section key={category} className="aw-template-group">
                            <div className="aw-template-group-head">
                              <b>{category}</b>
                              {category === '我的模板' && (
                                <button className="btn sm" onClick={openNewTemplateForm}><Plus size={12} /> 新增模板</button>
                              )}
                            </div>
                            {items.length === 0 ? (
                              <div className="aw-note">还没有自定义模板，点“新增模板”把常用派活存下来。</div>
                            ) : (
                              <div className="aw-template-grid">
                                {items.map(template => (
                                  <div key={template.id} className="aw-template-card">
                                    <button className="aw-template-card-main" onClick={() => applyScriptTemplate(template)}>
                                      <b>{template.name}</b>
                                      <span>{template.desc || template.method}</span>
                                      <small>{templateAgentLabel(template.agentId)} · {heavyModeLabel(template.heavyMode)} · {template.method}</small>
                                    </button>
                                    {template.custom && (
                                      <span className="aw-template-card-actions">
                                        <button aria-label={`编辑 ${template.name}`} onClick={() => openEditTemplateForm(template)}><Pencil size={12} /></button>
                                        <button aria-label={`删除 ${template.name}`} onClick={() => deleteCustomTemplate(template.id)}><Trash2 size={12} /></button>
                                      </span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </section>
                        )
                      })}
                      <section className="aw-template-group">
                        <div className="aw-template-group-head"><b>流程模板</b></div>
                        <div className="aw-template-grid">
                          <div className="aw-template-card">
                            <button className="aw-template-card-main" onClick={applyUninstallFlowTemplate}>
                              <b>{UNINSTALL_FLOW_TEMPLATE.name}</b>
                              <span>{UNINSTALL_FLOW_TEMPLATE.desc}</span>
                              <small>并行查询 → 确认清单 → 移到废纸篓</small>
                            </button>
                          </div>
                        </div>
                      </section>
                    </div>
                  )}
                </div>
              </div>
            )}
            {desktop && (
              <div className="aw-attach-box">
                <div className="aw-attach-row">
                  <button className="btn sm" onClick={() => setAttachPickerOpen(true)} disabled={dispatchBusy}><Paperclip size={13} /> 添加附件</button>
                  <span className="aw-project-wrap">
                    <button className="btn sm" onClick={() => setProjectMenuOpen(o => !o)} disabled={dispatchBusy}><FolderPlus size={13} /> 添加项目</button>
                    {projectMenuOpen && (
                      <span className="aw-project-menu">
                        <button onClick={() => { setProjectMenuOpen(false); void pickProjectFolder() }}>项目文件夹</button>
                        <button onClick={() => { setProjectMenuOpen(false); void pickProjectZip() }}>项目 zip 包</button>
                      </span>
                    )}
                  </span>
                  {pendingAttachments.map((a, i) => (
                    <span className="aw-attach-chip" key={`${a.name}-${i}`}>
                      {a.mime.startsWith('image/') ? <img src={a.dataUrl} alt="" /> : <AttachmentKindIcon kind={attachmentKindFor(a.name, a.mime)} />}
                      <span className="aw-attach-name">{a.name}</span>
                      <span className="aw-attach-size">{pendingAttachmentStatus(a)} · {formatSize(a.size)}</span>
                      <button aria-label={`移除 ${a.name}`} onClick={() => setPendingAttachments(prev => prev.filter((_, x) => x !== i))}>×</button>
                    </span>
                  ))}
                  {pendingProject && (
                    <span className="aw-attach-chip project">
                      <FolderPlus size={13} />
                      <span className="aw-attach-name">{pendingProject.name}</span>
                      <span className="aw-attach-size">{pendingProject.kind === 'zip' ? '项目 zip · 派活时解压' : '项目文件夹 · 派活时复制'}</span>
                      <button aria-label="移除项目" onClick={() => setPendingProject(null)}>×</button>
                    </span>
                  )}
                </div>
              </div>
            )}
            <div className="aw-dispatch-foot">
              <span className="aw-dispatch-note-line">
                {noVaultCoverage ? (
                  <>
                    <label className="aw-ack">
                      <input type="checkbox" checked={outsideOk} onChange={e => setOutsideOk(e.target.checked)} />
                      {settings.vault.enabled
                        ? '我知道：未填工作目录，本次任务没有保险箱覆盖，Agent 可能写入任何位置'
                        : '我知道：保险箱已关闭，本次任务的文件改动不可还原'}
                    </label>
                    {desktop && <span className="aw-note">附件和项目会复制到任务区，Agent 改副本，原项目不直接修改（可拖拽/粘贴，最多 {AGENT_ATTACHMENT_MAX_FILES} 个，单个 8MB）。</span>}
                  </>
                ) : (
                  <span className="aw-note">
                    {desktop ? `附件和项目会复制到任务区，Agent 改副本，原项目不直接修改（可拖拽/粘贴，最多 ${AGENT_ATTACHMENT_MAX_FILES} 个，单个 8MB）；` : ''}
                    保险箱已覆盖工作目录：开跑前存基线，改动可还原；目录外写入不在覆盖内。
                  </span>
                )}
              </span>
              <span className="aw-dispatch-actions">
                <span className="aw-seg" role="group" aria-label="派活方式">
                  <button className={!raceMode ? 'on' : ''} onClick={() => { setRaceMode(false); setRaceNotice(null); setRaceApproval(null) }}>普通派活</button>
                  <button className={raceMode ? 'on' : ''} onClick={() => {
                    setRaceMode(true)
                    const block = raceAttachmentBlock(hasDispatchAttachments, true)
                    if (block) setRaceNotice({ text: block, plain: true })
                  }}><Swords size={12} /> 赛马</button>
                </span>
                {raceMode
                  ? <button className="btn primary" onClick={() => void submitRace()}><Swords size={14} /> 开始赛马</button>
                  : <button className="btn primary" onClick={() => void submit()} disabled={dispatchBusy}><Play size={14} /> {dispatchBusy ? '正在准备附件…' : '派活'}</button>}
              </span>
            </div>
            {raceMode && !raceApproval && (
              <div className="aw-note">赛马：同一个任务让实测最快的两个选手各开一份隔离工作区（git worktree）并行做，完成后先互相审查、再并排对比由你点选胜出合并。只走免费路线，要动付费会先停住问你。</div>
            )}
            {raceNotice && (
              <div className="aw-note warn">
                {raceNotice.text}
                {raceNotice.plain && (
                  <button className="btn sm" style={{ marginLeft: 8 }} onClick={() => { setRaceMode(false); setRaceNotice(null); void submit() }}>改用普通派活</button>
                )}
                <button className="btn sm ghost" onClick={() => setRaceNotice(null)}>知道了</button>
              </div>
            )}
            {raceApproval && (
              <div className="aw-approval">
                <div>
                  <Hand size={14} /> 免费选手不够两个。已按实测速度选好：
                  {raceApproval.chosen.map(c => `${c.agentName}${c.entryLabel ? ` · ${c.entryLabel}` : ''}（${c.speed.basis}）`).join('、') || '（无）'}
                  ；再补一个最快的就得用付费路线：
                  {raceApproval.needsApproval.map(c => `${c.agentName}（绑定付费账户「${c.paidLabel ?? '付费账户'}」，按量计费）`).join('、')}。
                  放行后两边一起开跑，付费选手的费用记在它绑定的账户上。
                </div>
                <div className="aw-approval-btns">
                  <button className="btn sm primary" onClick={() => createRaceTasks(raceApproval.text, raceApproval.repo, [...raceApproval.chosen, ...raceApproval.needsApproval])}>放行并开始赛马</button>
                  <button className="btn sm" onClick={() => setRaceApproval(null)}>不放行</button>
                </div>
              </div>
            )}
            {detectPending && (
              <div className="aw-note">正在检测本机 Agent，派活卡可先填写，状态马上回填。</div>
            )}
            {readyAgents.length === 0 && !detectPending && (
              <div className="aw-note warn">当前没有可委派的 Agent：到「设置 · Agent 管理」启用已安装的 Agent（空壳型还需绑定 Key / 免费路线 / 自身登录）。</div>
            )}
            <div className="aw-usagebar" ref={usageBarRef}>
              <button className="aw-usage-main" onClick={() => setUsageOpen(o => !o)}>
                {usageBarItems(usage).map(item => <span key={item}>{item}</span>)}
                <span className="aw-usage-toggle">{usageOpen ? '收起用量' : '用量详情'}</span>
              </button>
              {usageOpen && (
                <div className="aw-usage-pop">
                  <div>上下文占用：{usage.contextPct == null ? '暂无数据' : `${usage.contextPct.toFixed(1)}%`}（账本已记录输入+输出共 {usage.contextTokens} tokens）</div>
                  <div>输出速度：最近 {usage.lastTps == null ? '暂无数据' : `${usage.lastTps.toFixed(1)} tok/s`} · 平均 {usage.avgTps == null ? '暂无数据' : `${usage.avgTps.toFixed(1)} tok/s`}</div>
                  <div>首字延迟（探测中心样本）：{usage.ttftMs == null ? '暂无数据' : `${Math.round(usage.ttftMs)} ms`}</div>
                  <div>缓存命中：最近 暂无数据 · 平均 暂无数据（现有数据源没有缓存统计，不编造）</div>
                  <div>输入 tokens：{usage.inputTokens} · 输出 tokens：{usage.outputTokens} · 缓存读取 tokens：暂无数据</div>
                  <div>费用估算：${usage.costUsd.toFixed(4)}{usage.costYuan ? ` / ¥${usage.costYuan.toFixed(4)}` : ''}（账本累计，CLI 自报原值）</div>
                </div>
              )}
            </div>
          </div>

          {attachPickerOpen && (
            <AttachmentPicker
              onConfirm={items => { addPickedAttachments(items); setAttachPickerOpen(false) }}
              onClose={() => setAttachPickerOpen(false)}
              notify={m => notify(m, 'err')}
            />
          )}

          {visibleUninstallFlows(flows).slice(0, 3).map(flow => {
            const snapshots = flowTaskSnapshots()
            const steps = uninstallFlowSteps(flow, snapshots)
            const trashTask = flow.trashTaskId ? tasks.find(t => t.id === flow.trashTaskId) : undefined
            const groupLabel: Record<FlowChecklistGroup, string> = { app: '应用本体', files: '项目/残留文件', settings: '本机设置' }
            const checkedCount = (flow.checklist ?? []).filter(i => i.checked).length
            return (
              <div key={flow.id} className="aw-card aw-flow">
                <div className="aw-flow-head">
                  <b>卸载流程 · {flow.appName}</b>
                  <span className={`aw-flow-phase ${flow.phase}`}>
                    {flow.phase === 'scanning' ? '并行查询中' : flow.phase === 'awaiting-confirm' ? '等你确认清单'
                      : flow.phase === 'trashing' ? '移到废纸篓中' : flow.phase === 'done' ? '已完成' : '已停住'}
                  </span>
                  {flow.phase !== 'done' ? (
                    <button className="btn sm ghost" onClick={() => cancelFlow(flow)}>取消流程</button>
                  ) : (
                    <button className="btn sm ghost" title="关闭这张完成卡（记住已关闭，不再显示）" onClick={() => setFlows(prev => dismissUninstallFlow(prev, flow.id, Date.now()))}>关闭</button>
                  )}
                </div>
                <div className="aw-flow-steps">
                  {steps.map((s, i) => (
                    <span key={s.id} className="aw-flow-step-wrap">
                      {i > 0 && <span className="aw-flow-arrow">→</span>}
                      <span className={`aw-flow-step ${s.state}`}>{s.label}</span>
                    </span>
                  ))}
                </div>
                <div className="aw-note">文件保险箱只覆盖工作目录；本流程靠确认门 + 移到废纸篓兜底，未勾选项绝不处理。</div>
                {flow.phase === 'failed' && (
                  <div className="aw-flow-error">
                    <span>{flow.error || '该步未完成'}</span>
                    <button className="btn sm primary" onClick={() => void retryFlowStep(flow)}>重试该步</button>
                  </div>
                )}
                {flow.phase === 'awaiting-confirm' && !flow.confirmOpen && (
                  <button className="btn sm primary" onClick={() => setFlows(prev => prev.map(f => (f.id === flow.id ? { ...f, confirmOpen: true } : f)))}>重新打开清单</button>
                )}
                {flow.phase === 'awaiting-confirm' && flow.confirmOpen && (
                  <div className="aw-flow-checklist">
                    {(flow.checklist?.length ?? 0) === 0 ? (
                      <>
                        <div className="aw-note warn">没能从查询结果里解析出结构化路径清单，下面是两步原文。确认后只会处理原文中明确标为可安全清理的路径，不确定的跳过。</div>
                        <details className="aw-flow-raw"><summary>查项目/残留文件原文</summary><pre>{flow.rawFiles}</pre></details>
                        <details className="aw-flow-raw"><summary>查本机设置原文</summary><pre>{flow.rawSettings}</pre></details>
                      </>
                    ) : (
                      (['app', 'files', 'settings'] as FlowChecklistGroup[]).map(group => {
                        const items = (flow.checklist ?? []).filter(i => i.group === group)
                        if (!items.length) return null
                        return (
                          <div key={group} className="aw-flow-group">
                            <b>{groupLabel[group]}</b>
                            {items.map(item => (
                              <label key={item.id} className={`aw-flow-item ${item.uncertain ? 'uncertain' : ''}`}>
                                <input type="checkbox" checked={item.checked} onChange={() => setFlows(prev => prev.map(f => (f.id === flow.id
                                  ? { ...f, checklist: (f.checklist ?? []).map(i => (i.id === item.id ? { ...i, checked: !i.checked } : i)) }
                                  : f)))} />
                                <span className="aw-flow-path">{item.path}</span>
                                {item.sizeText && <span className="aw-flow-size">{item.sizeText}</span>}
                                {item.uncertain && <span className="aw-flow-skip">归属不确定 · 默认跳过</span>}
                              </label>
                            ))}
                          </div>
                        )
                      })
                    )}
                    <div className="aw-flow-actions">
                      <button className="btn sm primary" onClick={() => void confirmFlowTrash(flow)}>
                        确认移到废纸篓{(flow.checklist?.length ?? 0) > 0 ? `（已勾选 ${checkedCount} 项）` : ''}
                      </button>
                      <button className="btn sm" onClick={() => setFlows(prev => prev.map(f => (f.id === flow.id ? { ...f, confirmOpen: false } : f)))}>取消确认</button>
                    </div>
                  </div>
                )}
                {flow.phase === 'done' && trashTask && (
                  <details className="aw-flow-raw" open>
                    <summary>复扫汇报</summary>
                    <pre>{trashTask.output.slice(-30).join('\n')}</pre>
                  </details>
                )}
              </div>
            )
          })}

          <div className="aw-card aw-settle">
            <button className="aw-settle-summary" onClick={() => setSettleOpen(o => !o)} aria-expanded={settleOpen}>
              <span>结算卡（本机账本）· {summary.totalTasks} 个任务 · {summary.totalTokens.toLocaleString()} tokens · 免费路线 {settleShare.pct == null ? '暂无数据' : `${settleShare.pct}%`}</span>
              <span className="aw-settle-toggle">{settleOpen ? '收起' : '展开'}</span>
            </button>
            {settleOpen && (
              <>
                <div className={`aw-settle-grid cols-${settleCells.length}`}>
                  {settleCells.map(cell => <div key={cell.label}><b>{cell.value}</b><span>{cell.label}</span></div>)}
                </div>
                {settleMoneyNotes.length > 0 && <div className="aw-note aw-settle-money-note">{settleMoneyNotes.join('；')}</div>}
                <div className="aw-settle-dash">
                  <div className="aw-ratio">
                    <div className="aw-ratio-head">
                      <span>免费路线占比（按任务数）</span>
                      <span className="aw-note">{settleShare.pct == null ? '暂无数据' : `${settleShare.freeTasks} / ${settleShare.totalTasks} 个任务 · ${settleShare.pct}%`}</span>
                    </div>
                    <div className="aw-progress"><div style={{ width: `${settleShare.pct ?? 0}%` }} /></div>
                    <div className="aw-note">账号型自有额度 + 免费路线/自身登录绑定的任务算免费路线；绑付费账户的任务不算。</div>
                  </div>
                  <div className="aw-trend">
                    <div className="aw-ratio-head"><span>近 7 日任务量</span></div>
                    {settleShare.totalTasks === 0
                      ? <div className="aw-note">近 7 日暂无任务记录</div>
                      : (
                        <div className="aw-trend-bars">
                          {settleTrend.map(d => (
                            <div key={d.label} className="aw-trend-col" title={`${d.label}：${d.count} 个任务`}>
                              <span className="aw-trend-num">{d.count}</span>
                              {d.count > 0 && <div className="aw-trend-bar" style={{ height: `${Math.max(4, Math.round((d.count / settleMaxCount) * 36))}px` }} />}
                              <span className="aw-trend-label">{d.label}</span>
                            </div>
                          ))}
                        </div>
                      )}
                  </div>
                </div>
            {summary.byAgent.length > 0 && (
              <div className="aw-settle-list">
                {summary.byAgent.map(a => (
                  <div key={a.agentId} className="aw-settle-row">
                    <span>{a.agentName}</span>
                    <span className="aw-note">{a.tasks} 个任务 · {formatDuration(a.durationMs)}{a.tokens ? ` · ${a.tokens.toLocaleString()} tokens` : ''}{a.costUsd ? ` · $${a.costUsd.toFixed(4)}` : ''}</span>
                  </div>
                ))}
              </div>
            )}
            {summary.byAccount.length > 0 && (
              <div className="aw-settle-list">
                <div className="aw-note">按账户（空壳型供 Key）</div>
                {summary.byAccount.map(a => (
                  <div key={a.accountId} className="aw-settle-row">
                    <span>{a.accountLabel}</span>
                    <span className="aw-note">{a.tasks} 个任务{a.tokens ? ` · ${a.tokens.toLocaleString()} tokens` : ' · CLI 未上报用量'}{a.costUsd ? ` · $${a.costUsd.toFixed(4)}` : ''}</span>
                  </div>
                ))}
              </div>
            )}
            {summary.accountKindAgents.length > 0 && (
              <div className="aw-settle-list">
                <div className="aw-note">自有额度 · 不计入魔方账本（账号登录型，只记任务数与时长）</div>
                {summary.accountKindAgents.map(a => (
                  <div key={a.agentId} className="aw-settle-row">
                    <span>{a.agentName}</span>
                    <span className="aw-note">{a.tasks} 个任务 · {formatDuration(a.durationMs)}</span>
                  </div>
                ))}
              </div>
            )}
              </>
            )}
          </div>

          <div className="aw-tasks">
            {tasks.length === 0 && <div className="aw-card aw-note">还没有任务。在上方写下要派的活，点「派活」。</div>}
            {tasks.length > 0 && (
              <div className="aw-task-filter" role="group" aria-label="任务状态筛选">
                {([
                  ['all', `全部 ${taskGroupCounts.all}`],
                  ['running', `运行中 ${taskGroupCounts.running}`],
                  ['pending', `待处理 ${taskGroupCounts.pending}`],
                  ['completed', `已完成 ${taskGroupCounts.completed}`],
                ] as Array<[TaskBoardFilter, string]>).map(([value, label]) => (
                  <button key={value} className={taskFilter === value ? 'on' : ''} onClick={() => setTaskFilter(value)}>{label}</button>
                ))}
              </div>
            )}
            {handoverFor && (() => {
              const orig = handoverFor
              const options: Array<{ key: string; label: string; agentId: string; entryId?: string }> = []
              for (const a of readyAgents) {
                if (multiAccountCapable(a)) {
                  for (const e of settings.accounts.filter(x => x.agentId === a.id && x.enabled)) {
                    if (a.id === orig.agentId && e.id === orig.accountEntryId) continue
                    options.push({ key: `${a.id}::${e.id}`, label: `${a.name} · ${entryDisplayName(e)}`, agentId: a.id, entryId: e.id })
                  }
                } else if (a.id !== orig.agentId) {
                  options.push({ key: a.id, label: a.name, agentId: a.id })
                }
              }
              const models = buildModelChoices(loadProbeStore())
              const platforms = [...new Set(models.map(m => m.platformName))]
              return (
                <div className="aw-modal-backdrop" onClick={() => setHandoverFor(null)}>
                  <div className="aw-modal" onClick={e => e.stopPropagation()}>
                    <h3>交接任务</h3>
                    <p className="aw-note">把「{orig.title ?? orig.text}」交给另一个 Agent / 账户续跑：原任务卡只读保留并标注已交接，新任务带（续）与上下文包。</p>
                    <div className="aw-modal-label">先选目标 Agent（多账户细到条目）</div>
                    {options.length === 0 && <p className="aw-note">暂无其他可交接的 Agent（都未就绪，或只有当前这一个）。</p>}
                    {options.map(o => (
                      <label key={o.key} className="aw-modal-opt">
                        <input type="radio" name="hov-agent" checked={hovKey === o.key} onChange={() => setHovKey(o.key)} /> {o.label}
                      </label>
                    ))}
                    <div className="aw-modal-label">再选模型（来自探测中心目录，已按平台分组、去重、带实测状态）</div>
                    <select className="aw-modal-select" value={hovModelId} onChange={e => setHovModelId(e.target.value)}>
                      <option value="">不指定（接棒者默认）</option>
                      {platforms.map(pl => (
                        <optgroup key={pl} label={pl}>
                          {models.filter(m => m.platformName === pl).map(m => (
                            <option key={m.id} value={m.id}>{m.label}（{m.status === 'ok' ? '实测可用' : m.status === 'bad' ? '实测不可用' : '未测'}）</option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    {models.length === 0 && <p className="aw-note">探测中心暂无模型目录（还没测过任何模型），可以先不指定模型。</p>}
                    <div className="aw-modal-actions">
                      <button className="btn" onClick={() => setHandoverFor(null)}>取消</button>
                      <button className="btn primary" disabled={!hovKey} onClick={() => {
                        const opt = options.find(o => o.key === hovKey)
                        if (!opt) return
                        const model = models.find(m => m.id === hovModelId)
                        setHandoverFor(null)
                        void doRelay(orig, opt.agentId, '手动交接', { entryId: opt.entryId, modelLabel: model?.label, modelTargetId: hovModelId || undefined })
                      }}>确认交接</button>
                    </div>
                  </div>
                </div>
              )
            })()}
            {(() => {
              const renderTask = (task: AgentTask) => {
              const meta = STATUS_META[task.status]
              const elapsed = task.startedAt ? (task.endedAt ?? Date.now()) - task.startedAt : 0
              return (
                <div key={task.id} className={`aw-card aw-task ${task.status === 'running' ? 'running' : ''}`}>
                  <div className="aw-task-head">
                    <b className="aw-task-agent">{task.agentName}</b>
                    {task.accountEntryLabel && <span className="aw-task-entry">· {task.accountEntryLabel}</span>}
                    {(() => {
                      const tt = task.tier ?? (task.dispatch ? (task.dispatch === 'cli' ? 1 : 3) : null)
                      return tt ? <span className={`aw-tier t${tt}`}>{tierLabel(tt as 1 | 3)}</span> : null
                    })()}
                    {task.source === 'telegram' && <span className="aw-tag">来自 Telegram</span>}
                    {task.raceId && <span className="aw-tag heavy"><Swords size={11} /> 赛马 {task.raceSlot}</span>}
                    {task.raceOutcome === 'winner' && <span className="aw-tag ok"><Trophy size={11} /> 胜出（已合并）</span>}
                    {task.raceOutcome === 'loser' && <span className="aw-tag off">落选（已清理）</span>}
                    <span className={`aw-status ${meta.cls}`}>{meta.label}</span>
                    {task.delivery && deliveryChipLabel(task.delivery.state) && (
                      <span className="aw-status dlv">{deliveryChipLabel(task.delivery.state)}</span>
                    )}
                    {task.heavy && <span className="aw-tag heavy">重活</span>}
                    <span className="aw-note">{new Date(task.createdAt).toLocaleTimeString()}{task.startedAt ? ` · ${formatDuration(elapsed)}` : ''}</span>
                    <span className="aw-task-actions">
                      {(task.status === 'done' || task.status === 'failed' || task.status === 'stopped' || task.status === 'unresolved') && (
                        <button className="btn sm ghost" onClick={() => setTasks(prev => prev.filter(t => t.id !== task.id))} aria-label="删除记录"><Trash2 size={13} /></button>
                      )}
                    </span>
                  </div>
                  {task.title ? (
                    <>
                      <div className="aw-task-text">{task.title}</div>
                      <details className="aw-details">
                        <summary>{task.relayFromId ? '上下文包（递给接棒者的完整说明）' : task.planFor ? '拆活提示（递给主控的）' : '任务说明'}</summary>
                        <div className="aw-note aw-details-body">{task.text}</div>
                      </details>
                    </>
                  ) : (
                    <div className="aw-task-text">{task.text}</div>
                  )}
                  {task.relayFromId && (() => {
                    const src = tasks.find(t => t.id === task.relayFromId)
                    return <div className="aw-note">接力自 {src?.agentName ?? '上一棒'}{task.relayReason ? ` · 原因：${task.relayReason}` : ''}（上下文已打包递交）</div>
                  })()}
                  {task.relayToId && (() => {
                    const dst = tasks.find(t => t.id === task.relayToId)
                    return <div className="aw-note">已接力 → {dst?.agentName ?? '接棒者'}（在任务板上续跑）</div>
                  })()}
                  {task.workdir && <div className="aw-note">工作目录：{task.workdir}</div>}
                  {task.attachments && task.attachments.length > 0 && (
                    <div className="aw-task-attachments">
                      <div className="aw-task-attachments-head">附件 {task.attachments.length} 项{task.resultDir ? ` · 结果目录：${task.resultDir}` : ''}</div>
                      {task.attachments.map((a, i) => (
                        <div className="aw-task-attachment" key={`${a.relativePath}-${i}`}>
                          <AttachmentKindIcon kind={a.kind} />
                          <span className="aw-task-attachment-name">{a.name}</span>
                          <span className="aw-note">{attachmentKindLabel(a.kind)} · {a.kind === 'project' ? `${a.fileCount ?? 0} 个文件 · ${formatSize(a.totalBytes ?? a.size)}` : formatSize(a.size)} · {a.relativePath}{a.note ? ` · ${a.note}` : ''}</span>
                        </div>
                      ))}
                      {['done', 'failed', 'stopped', 'unresolved'].includes(task.status) && (() => {
                        const result = resultMap[task.id]
                        const resultTaskId = task.resultDir?.split('/').pop() || task.id
                        const changedEntries = vaultEntries.filter(e => e.taskId === task.id || e.taskId === resultTaskId)
                        const showChanges = !!changesOpen[task.id]
                        return (
                          <div className="aw-task-results">
                            <div className="aw-task-results-head">
                              <span>结果文件</span>
                              <span className="aw-task-results-actions">
                                <button className="btn sm" onClick={() => void agentOpenExternalPath(result?.dir || '')} disabled={!result?.dir}><FolderOpen size={13} /> 打开结果文件夹</button>
                                <button className="btn sm" onClick={() => { setChangesOpen(prev => ({ ...prev, [task.id]: !prev[task.id] })); void refreshVault() }}>查看改动</button>
                                <button className="btn sm ghost" onClick={() => {
                                  void agentTaskResultList(resultTaskId, task.workdir)
                                    .then(list => setResultMap(prev => ({ ...prev, [task.id]: list })))
                                    .catch(e => notify(`读取结果目录失败：${e instanceof Error ? e.message : String(e)}`, 'err'))
                                }}>刷新结果</button>
                              </span>
                            </div>
                            {!result && <div className="aw-note">正在读取结果目录…</div>}
                            {result && result.total === 0 && <div className="aw-note">未在结果目录发现交付文件；仍可看任务输出与保险箱改动记录。</div>}
                            {result && result.total > 0 && (
                              <>
                                <div className="aw-note">共 {result.total} 个文件，合计 {formatSize(result.totalBytes)}{result.files.length < result.total ? `（仅显示前 ${result.files.length} 个）` : ''}</div>
                                {result.files.map(f => (
                                  <div className="aw-task-result-file" key={f.path}>
                                    <FileText size={13} />
                                    <span className="aw-task-result-name">{f.relativePath}</span>
                                    <span className="aw-note">{formatSize(f.size)}</span>
                                    <button className="btn sm ghost" onClick={() => void agentOpenExternalPath(f.path)}>打开</button>
                                  </div>
                                ))}
                              </>
                            )}
                            {showChanges && (
                              <div className="aw-task-changes">
                                {changedEntries.length === 0 && <div className="aw-note">文件保险箱里暂无该任务的改动记录。</div>}
                                {changedEntries.map(e => (
                                  <div className="aw-task-result-file" key={e.id}>
                                    <FileText size={13} />
                                    <span className="aw-task-result-name">{e.originalPath}</span>
                                    <span className="aw-note">{formatBytes(e.size)} · {e.kind === 'pre-restore' ? '还原前备份' : '上一版'}</span>
                                    <button className="btn sm ghost" onClick={async () => {
                                      try {
                                        await agentVaultRestore(e.id)
                                        notify(`已还原：${e.originalPath}（还原前的当前版也已备份）`)
                                        void refreshVault()
                                      } catch (err) { notify(`还原失败：${err instanceof Error ? err.message : String(err)}`, 'err') }
                                    }}>一键还原</button>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )
                      })()}
                    </div>
                  )}
                  {task.approvalReason && task.status === 'waiting-approval' && (
                    <div className="aw-approval">
                      <div><Hand size={14} /> {task.approvalReason}</div>
                      <div className="aw-approval-btns">
                        <button className="btn sm primary" onClick={() => approveTask(task)}>放行并启动</button>
                        <button className="btn sm" onClick={() => rejectTask(task)}>不放行</button>
                      </div>
                    </div>
                  )}
                  {task.status === 'waiting-relay' && task.relayProposal && (
                    <div className="aw-approval">
                      <div><Repeat size={14} /> {task.agentName} 停在这里了（{task.relayProposal.reason}）。按接力链，下一个接棒的是 <b>{task.relayProposal.candidateName}</b>。</div>
                      <div className="aw-note">将带过去：原任务全文、工作目录、输出摘要、已改文件清单（{task.relayProposal.changedFiles} 个，上一版都在保险箱里）。</div>
                      {task.relayProposal.skipped.length > 0 && (
                        <div className="aw-note">链上排在前面但被跳过的：{task.relayProposal.skipped.map(s => `${s.agentName}（${s.reason}）`).join('；')}</div>
                      )}
                      <div className="aw-approval-btns">
                        <button className="btn sm primary" onClick={() => confirmRelay(task)}>确认接力给 {task.relayProposal.candidateName}</button>
                        <button className="btn sm" onClick={() => cancelRelay(task)}>不接力</button>
                      </div>
                    </div>
                  )}
                  {task.note && <div className="aw-note warn">{task.note}</div>}
                  {task.delivery && (
                    <div className={`aw-delivery ${task.delivery.state}`}>{task.delivery.note}</div>
                  )}
                  {task.review && (
                    <div className={`aw-review ${task.review.state}`}>
                      <ClipboardCheck size={14} />
                      {task.review.state === 'running' && <span>交叉审查中（审查者：{task.review.reviewerName}）…</span>}
                      {task.review.state === 'pass' && <span>审查通过（{task.review.reviewerName}）{task.review.points ? <>：<MarkdownInline text={task.review.points} /></> : ''}</span>}
                      {task.review.state === 'issues' && <span>审查发现问题（{task.review.reviewerName}）：{task.review.points ? <MarkdownInline text={task.review.points} /> : '未给出要点'}</span>}
                      {task.review.state === 'failed' && <span>审查未完成：{task.review.reason}</span>}
                    </div>
                  )}
                  {task.raceReview && (
                    <div className={`aw-review ${task.raceReview.state}`}>
                      <ClipboardCheck size={14} />
                      {task.raceReview.state === 'running' && <span>赛马交叉审查中（对手 {task.raceReview.reviewerName} 在审这一版）…</span>}
                      {task.raceReview.state === 'pass' && <span>赛马对手审查通过（{task.raceReview.reviewerName}）{task.raceReview.points ? <>：<MarkdownInline text={task.raceReview.points} /></> : ''}</span>}
                      {task.raceReview.state === 'issues' && <span>赛马对手审查发现问题（{task.raceReview.reviewerName}）：{task.raceReview.points ? <MarkdownInline text={task.raceReview.points} /> : '未给出要点'}</span>}
                      {task.raceReview.state === 'failed' && <span>赛马交叉审查未完成：{task.raceReview.reason}</span>}
                    </div>
                  )}
                  {!task.review && settings.master.crossReview && (task.dispatch ?? agentDef(task.agentId)?.dispatch) === 'open'
                    && (task.status === 'manual' || task.status === 'done') && (
                    <div className="aw-note">桌面型任务不支持自动审查（没有可审的输出）</div>
                  )}
                  {task.output.length > 0 && (() => {
                    // v0.1.511（④）：主区域只给人话——进度行 + 最终答复；无头 CLI 的 JSON
                    // 事件流不再整段糊卡，原文折叠进「原始输出」（默认收起）。失败原因走
                    // humanizeAgentError 人话行（解析器抽出的 errorText 优先于卡上 note）。
                    const parsed = parseCliOutput(task.agentId, task.output)
                    const humanFail = task.status === 'failed'
                      ? (humanizeAgentError(parsed.errorText) || task.note || '')
                      : ''
                    const progressTail = parsed.progress.slice(-12)
                    return (
                      <>
                        {progressTail.length > 0 && (
                          <div className="aw-progress-lines">
                            {progressTail.map((p, i) => <div key={i}>{p}</div>)}
                          </div>
                        )}
                        {parsed.finalText && (
                          <div className="aw-final">
                            <MarkdownText className="aw-md" text={parsed.finalText} />
                            <div className="aw-wave" aria-hidden="true" />
                          </div>
                        )}
                        {humanFail && <div className="aw-note warn">{humanFail}</div>}
                        <details className="aw-raw">
                          <summary>原始输出</summary>
                          <pre className="aw-output">{task.output.slice(-60).join('\n')}</pre>
                        </details>
                      </>
                    )
                  })()}
                  <div className="aw-task-btns">
                    {task.raceId && (() => {
                      const sib = tasks.find(t => t.raceId === task.raceId && t.id !== task.id)
                      const term = (s: AgentTask['status']) => ['done', 'failed', 'stopped', 'unresolved'].includes(s)
                      return sib && term(task.status) && term(sib.status) ? (
                        <button className="btn sm" onClick={() => { setCompareRaceId(task.raceId!); setView('compare') }}><Swords size={13} /> 看赛马对比</button>
                      ) : null
                    })()}
                    {task.status === 'running' && (task.dispatch ?? agentDef(task.agentId)?.dispatch) === 'cli' && (
                      <button className="btn sm" onClick={() => void stopTask(task)}><Square size={13} /> 停止</button>
                    )}
                    {(task.status === 'failed' || task.status === 'stopped' || task.status === 'unresolved') && !task.relayToId && !task.handedOver && (
                      <button className="btn sm" onClick={() => openHandover(task)}><Repeat size={13} /> 换人</button>
                    )}
                    {task.status === 'failed' && /还没登录|登录态/.test(task.note ?? '') && (
                      <button className="btn sm" onClick={() => setView('settings')}>去登录</button>
                    )}
                    {task.status === 'failed' && /未安装|命令不存在/.test(task.note ?? '') && (
                      <button className="btn sm" onClick={() => setView('settings')}>一键安装</button>
                    )}
                    {task.status === 'manual' && (
                      <>
                        <button className="btn sm" onClick={() => { void navigator.clipboard?.writeText(task.text).then(() => notify('任务文本已复制，去应用里粘贴')) }}><Copy size={13} /> 复制任务</button>
                        <button className="btn sm primary" onClick={() => completeManualTask(task)}><CheckCircle2 size={13} /> 标记完成</button>
                        {!task.relayToId && !task.handedOver && (
                          <button className="btn sm" onClick={() => openHandover(task)}><Repeat size={13} /> 换人</button>
                        )}
                        <button className="btn sm ghost" onClick={() => updateTask(task.id, { status: 'stopped', endedAt: Date.now(), note: '已放弃（手动关闭）' })}><XCircle size={13} /> 放弃</button>
                      </>
                    )}
                    {task.status === 'queued' && <span className="aw-note"><Hourglass size={12} /> 等待空位（并行上限 {settings.parallel.maxParallel}，重活全局 1 个）</span>}
                    {task.status === 'running' && (task.dispatch ?? agentDef(task.agentId)?.dispatch) === 'open' && <span className="aw-note"><ExternalLink size={12} /> 正在打开应用…</span>}
                    {task.status === 'waiting-approval' && <span className="aw-note"><Clock3 size={12} /> 已停住，不放行不会启动、不会扣费</span>}
                  </div>
                </div>
              )
              }
              return (
                <>
                  {filteredBoardTasks.map(renderTask)}
                  {taskFilter === 'all' && completedBoardTasks.length > 0 && (
                    <button className="aw-completed-fold" onClick={() => setCompletedExpanded(o => !o)} aria-expanded={completedExpanded}>
                      <span>已完成 {completedBoardTasks.length} 个</span>
                      <span>{completedExpanded ? '收起' : '展开'}</span>
                    </button>
                  )}
                  {taskFilter === 'all' && completedExpanded && completedBoardTasks.map(renderTask)}
                </>
              )
            })()}
          </div>
        </>
      )}
    </div>
  )
}
