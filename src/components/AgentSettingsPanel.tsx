import { useEffect, useMemo, useRef, useState } from 'react'
import { Bot, Repeat, ShieldCheck, FolderLock, Crown, ArrowUp, ArrowDown, RefreshCw, AlertTriangle, Trash2, Pencil, ChevronDown, SlidersHorizontal, Smartphone } from 'lucide-react'
import { RemoteAccessCard } from './RemoteAccessCard'
import type { Account, QuotaSnapshot } from '../core/types'
import {
  entryUsage, agentUsage, formatTokenCount, loadQuotaCache, entryQuotaView, agentQuotaView,
  type UsageAggregate, type QuotaView,
} from '../core/agentQuota'
import {
  AGENT_REGISTRY, agentDef, agentAvailability, multiAccountCapable, makeAccountEntry, dispatchTier, tierLabel,
  detectHasCli, detectHasApp, nativeEntryId, fillLoginGuide, buildInstallCommand, loginCommandFor,
  installStageFromLines, INSTALL_STAGE_LABEL, formatInstallElapsed, installStallHint,
  installDoneState, installNotFoundHint, INSTALL_VERIFY_GRACE_MS, claudeProtocolHint,
  bindableAccountsForAgent, bindableAccountLabel, accountBindBlockReason, kimiCodeProtocolHint, kimiCodeUnverifiedSuffix,
  masterOptions, masterDispatchNote, reviewerOptions, relayAddCandidateIds, isAgentHidden,
  loginStateText, entryDisplayName, renameAccountEntry, dshEntryKeyState,
  entryDeleteConfirmText, entryDeleteNotice,
  type AgentSettings, type AgentDetectResult, type KeyBinding, type AgentDef, type AgentLedgerEntry, type AgentAccountEntry,
} from '../core/agents'
import {
  agentAccountsProbe, agentAccountCreateDir, agentAccountDeleteDir, agentWhich, agentRunStart, agentRunPoll, agentRunStop, agentRunCapture,
  entryProbeIn, agentAgySetupEntry, agentAgyEnsureSearchList, splitAgySetupError, agentLaunchApp,
  type AgentAccountStatus, type AgentAccountProbeIn,
} from '../core/agentBridge'
import { selectPruneVictims, vaultTotals, formatBytes, formatDuration, type VaultEntry } from '../core/agentVault'
import { JellyToggle } from './agentUi'
import { DEVECO_FALLBACK_MODELS, parseDevecoModels, parseDevecoStats, parseDevecoAuthList, devecoLoginLabel, devecoCaptureNote, type DevecoLoginState } from '../core/deveco'
import { agyLoginFromModels } from '../core/agentModels'

type Cat = 'agents' | 'relay' | 'quota' | 'vault' | 'master' | 'remote'

const CATS: Array<{ id: Cat; name: string; desc: string; icon: typeof Bot }> = [
  { id: 'agents', name: 'Agent 管理', desc: '启用开关与供 Key 绑定', icon: Bot },
  { id: 'relay', name: '接力与调度', desc: '接力链与并行调度', icon: Repeat },
  { id: 'quota', name: '额度护栏', desc: '只走免费与花费上限', icon: ShieldCheck },
  { id: 'vault', name: '权限与保险箱', desc: '最大权限与文件可还原', icon: FolderLock },
  { id: 'master', name: '主控与审查', desc: '主控选择与交叉审查', icon: Crown },
  { id: 'remote', name: '远程访问', desc: '手机远程派活与放行', icon: Smartphone },
]

function bindingValue(b: KeyBinding | undefined): string {
  if (!b) return ''
  if (b.kind === 'free') return 'free'
  if (b.kind === 'self') return 'self'
  return `account:${b.accountId}`
}

function parseBinding(v: string): KeyBinding | undefined {
  if (!v) return undefined
  if (v === 'free') return { kind: 'free' }
  if (v === 'self') return { kind: 'self' }
  if (v.startsWith('account:')) return { kind: 'account', accountId: v.slice('account:'.length) }
  return undefined
}

/** v0.1.538：已用行——账本口径（总任务数 / 本周任务数 / 累计时长 / CLI 自报
 *  Token 有才显示），卡片与原有「N 件任务 · 累计」行同一位置同一数据源 */
function UsageLine({ u }: { u: UsageAggregate }) {
  return (
    <div className="aw-note">
      {u.tasks} 件任务 · 本周 {u.weekTasks} 件 · 累计 {formatDuration(u.ms)}
      {u.tokens != null && <> · CLI 自报 {formatTokenCount(u.tokens)} Token</>}
    </div>
  )
}

/** v0.1.538：额度区（定版预览口径）——绑 Key 型显示绑定账户余额 + 来源标注、
 *  从未获取显示「余额未获取」；账号型显示进度条（探测有结果时）或灰字口径，
 *  灰字态不出现任何数字；none 不渲染（卡上不出现额度区） */
function QuotaArea({ view }: { view: QuotaView }) {
  if (view.kind === 'none') return null
  if (view.kind === 'bars') {
    return (
      <div className="asp-quota" aria-label="剩余额度">
        {view.bars.map(b => {
          const tone = b.remainingPct <= 0 ? 'bad' : b.remainingPct <= 20 ? 'warn' : 'ok'
          return (
            <div key={b.id} className="asp-quota-row">
              <span className="asp-quota-label">{b.label}</span>
              <span className="asp-quota-track"><span className={`asp-quota-fill ${tone}`} style={{ width: `${b.remainingPct}%` }} /></span>
              {b.remainingPct <= 0
                ? <span className="asp-quota-pct bad">已耗尽</span>
                : <span className="asp-quota-pct">剩余 {b.remainingPct}%</span>}
            </div>
          )
        })}
      </div>
    )
  }
  if (view.kind === 'balance') {
    return (
      <div className="asp-quota">
        <div className="asp-quota-bal">剩余额度 <b>{view.text}</b></div>
        <div className="asp-quota-note">来自 Key 管理的账户余额</div>
      </div>
    )
  }
  if (view.kind === 'balance-missing') {
    return (
      <div className="asp-quota">
        <div className="asp-quota-note">余额未获取（到 Key 管理刷新一次余额后，这里会显示）</div>
      </div>
    )
  }
  return (
    <div className="asp-quota">
      <div className="asp-quota-note">{view.text}</div>
    </div>
  )
}

export function AgentSettingsPanel({ settings, onChange, accounts, quotas, detectMap, detectPending, ledger, onRedetect, vaultEntries, onPruneNow, notify, onOpenAudit }: {
  settings: AgentSettings
  onChange: (s: AgentSettings) => void
  accounts: Account[]
  /** v0.1.538：AppState 的额度快照（绑 Key 型剩余额度与 Key 管理同源） */
  quotas: QuotaSnapshot[]
  detectMap: Record<string, AgentDetectResult>
  /** v0.1.583：探测未完成时审查者候选区显示检测中，不误报为空 */
  detectPending?: boolean
  ledger: AgentLedgerEntry[]
  onRedetect: () => void
  vaultEntries: VaultEntry[]
  onPruneNow: () => void
  notify: (m: string, kind?: 'ok' | 'err') => void
  /** v0.1.543：远程访问卡的审计入口（跳设置 · 安全隐私 · 审计日志） */
  onOpenAudit?: () => void
}) {
  const [cat, setCat] = useState<Cat>('agents')
  const set = (patch: Partial<AgentSettings>) => onChange({ ...settings, ...patch })
  const vaultStats = useMemo(() => vaultTotals(vaultEntries), [vaultEntries])
  const prunePreview = useMemo(
    () => selectPruneVictims(vaultEntries, Date.now(), settings.vault.retentionDays, settings.vault.capGB * 1024 * 1024 * 1024).length,
    [vaultEntries, settings.vault.retentionDays, settings.vault.capGB],
  )
  // v0.1.584：主控/审查者候选双开关口径（显示中 + 已启用），审查者再加 effectiveDispatch 为 cli
  const reviewerOpts = reviewerOptions(detectMap, settings.master.masterAgentId, settings.master.reviewerAgentId, settings.hiddenPlatforms, settings.enabled)
  const masterOpts = masterOptions(detectMap, settings.enabled, settings.hiddenPlatforms, settings.master.masterAgentId)

  const [acctStatus, setAcctStatus] = useState<Record<string, AgentAccountStatus>>({})
  const [guide, setGuide] = useState<Record<string, string>>({})
  // v0.1.515：条目改名的行内编辑态（正在编辑的条目 id + 草稿名）
  const [editName, setEditName] = useState<{ id: string; draft: string } | null>(null)
  // v0.1.518：新建条目后自动打开改名编辑的标记（输入框换成「按 CLI 顶部账号填」的提示）
  const [freshRenameId, setFreshRenameId] = useState<string | null>(null)
  // v0.1.518：条目卡「详情」折叠的展开态（凭据目录路径收在这里，卡面不再直接露路径）
  const [detailOpen, setDetailOpen] = useState<Record<string, boolean>>({})
  // v0.1.528：添加账户（建钥匙串）失败的常驻提示——526 真机失败时只有一闪
  // 而过的 toast，用户说「没反应」；改成账户区常驻红框：人话原因（含 Rust
  // 文案里的清理说明）常驻、系统原话可展开，用户手动关闭或下次添加成功才消失
  const [addError, setAddError] = useState<{ agentId: string; head: string; raw?: string } | null>(null)
  const [addErrorRawOpen, setAddErrorRawOpen] = useState(false)
  // v0.1.518：删除隔离条目的二次确认（确认后连带删本机凭据目录，见 confirmDeleteEntry）
  const [deleteFor, setDeleteFor] = useState<AgentAccountEntry | null>(null)
  const [deleting, setDeleting] = useState(false)
  // v0.1.516：平台页签式布局——当前选中平台、显示设置面板与分区分折叠的展开态
  const [selPlatform, setSelPlatform] = useState('antigravity')
  // v0.1.629：DevEco 详情串行拉 auth list → models → stats（并行同开本地库易锁/挂），
  // 每步落定即更新；超时/非零/空输出明示原因+原文，登录徽标不再无限「检测中」
  const [devecoInfo, setDevecoInfo] = useState<{
    models: string[]; fromFallback: boolean; stats: string | null; loading: boolean
    login: DevecoLoginState; notes: string[]; raw: string
  }>({ models: [...DEVECO_FALLBACK_MODELS], fromFallback: true, stats: null, loading: false, login: 'unknown', notes: [], raw: '' })
  const [devecoProbeNonce, setDevecoProbeNonce] = useState(0)
  // v0.1.717：Antigravity 登录简化——agy models 需登录才能列模型，拿它当登录探测；
  // 已登录直接一键接入（启用），未登录打开官方 App 登录后自动轮询落定免手动刷新
  const [agyLogin, setAgyLogin] = useState<'yes' | 'no' | 'unknown' | 'checking'>('unknown')
  const [agyPolling, setAgyPolling] = useState(false)
  const probeAgyLogin = async (): Promise<'yes' | 'no' | 'unknown'> => {
    try {
      const r = await agentRunCapture('antigravity', ['models'], '', 20000)
      const st = agyLoginFromModels(r.exitCode, r.lines.join('\n'))
      setAgyLogin(st)
      return st
    } catch { setAgyLogin('unknown'); return 'unknown' }
  }
  useEffect(() => {
    if (selPlatform !== 'antigravity' || !detectMap.antigravity?.cliPath) return
    setAgyLogin('checking')
    void probeAgyLogin()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selPlatform, detectMap.antigravity?.cliPath])
  const startAgyLogin = async (def: AgentDef) => {
    await agentLaunchApp(def.appNames, def.bundleIds).catch(() => false)
    notify('已打开 Antigravity，在里面用 Google 账号登录；魔方会自动检测，登录完不用回来点刷新')
    setAgyPolling(true)
    const deadline = Date.now() + 180000
    const tick = async () => {
      const st = await probeAgyLogin()
      if (st === 'yes') {
        setAgyPolling(false)
        onChange({ ...settings, enabled: { ...settings.enabled, antigravity: true } })
        onRedetect()
        notify('Antigravity 已登录并接入，可直接派活选模型')
        return
      }
      if (Date.now() < deadline) window.setTimeout(() => void tick(), 5000)
      else { setAgyPolling(false); notify('还没检测到 Antigravity 登录，登录完点重新检测即可', 'err') }
    }
    window.setTimeout(() => void tick(), 5000)
  }
  const devecoCliPath = detectMap.deveco?.cliPath ?? ''
  useEffect(() => {
    if (selPlatform !== 'deveco') return
    if (!devecoCliPath) {
      setDevecoInfo(prev => ({ ...prev, loading: false, login: 'no-cli', notes: ['未检测到 deveco 命令'], raw: '' }))
      return
    }
    let alive = true
    setDevecoInfo(prev => ({ ...prev, loading: true, login: 'loading', notes: [], raw: '' }))
    void (async () => {
      const notes: string[] = []
      const raws: string[] = []
      const run = async (label: string, args: string[], ms: number) => {
        try {
          const r = await agentRunCapture('deveco', args, '', ms)
          const note = devecoCaptureNote(label, r)
          if (note) notes.push(note)
          if (r.lines.some(l => l.trim())) raws.push(`$ deveco ${args.join(' ')}\n${r.lines.join('\n')}`)
          return r
        } catch (e) {
          notes.push(devecoCaptureNote(label, null, e instanceof Error ? e.message : String(e)))
          return null
        }
      }
      const auth = await run('deveco auth list', ['auth', 'list'], 12000)
      if (!alive) return
      const login = auth && !auth.timedOut ? parseDevecoAuthList(auth.lines.join('\n')).state : 'unknown'
      setDevecoInfo(prev => ({ ...prev, login, notes: [...notes], raw: raws.join('\n\n') }))
      const m = await run('deveco models', ['models'], 20000)
      if (!alive) return
      const parsed = m ? parseDevecoModels(m.lines.join('\n')) : { models: [...DEVECO_FALLBACK_MODELS], fromFallback: true }
      if (parsed.fromFallback && m && !m.timedOut && m.exitCode === 0 && m.lines.some(l => l.trim())) {
        notes.push('deveco models 输出里没解析到模型行（原文见下）')
      }
      setDevecoInfo(prev => ({ ...prev, models: parsed.models, fromFallback: parsed.fromFallback, notes: [...notes], raw: raws.join('\n\n') }))
      const st = await run('deveco stats', ['stats'], 12000)
      if (!alive) return
      setDevecoInfo(prev => ({
        ...prev, loading: false,
        stats: st ? parseDevecoStats(st.lines.join('\n')) : null,
        notes: [...notes], raw: raws.join('\n\n'),
      }))
    })()
    return () => { alive = false }
  }, [selPlatform, devecoCliPath, devecoProbeNonce])
  const [displayOpen, setDisplayOpen] = useState(false)
  const [statusOpen, setStatusOpen] = useState(true)
  const [accountsOpen, setAccountsOpen] = useState(true)

  // 账户条目登录态探测（只查凭据文件在不在，绝不读内容）；单账户 Agent 用合成原生条目
  useEffect(() => {
    const probes: AgentAccountProbeIn[] = []
    for (const e of settings.accounts) {
      const d = agentDef(e.agentId)
      if (d) { const p = entryProbeIn(d, e); if (p) probes.push(p) }
    }
    for (const d of AGENT_REGISTRY) {
      if (!multiAccountCapable(d)) {
        const p = entryProbeIn(d, { id: nativeEntryId(d.id), credDir: 'native' })
        if (p) probes.push(p)
      }
    }
    // v0.1.533（问题二自愈）：533 前建的 agy 隔离条目钥匙串没登记进隔离 HOME
    // 的搜索列表，用户在终端以该 HOME 跑 agy 登录会弹「找不到钥匙串」。面板
    // 每次探测时顺手静默补登记（幂等、无弹窗、不打扰），装上 533 打开本页即
    // 愈，不用删条目重建；派活前解锁命令里还会再补一次。
    for (const e of settings.accounts) {
      if (e.agentId === 'antigravity' && e.credDir === 'isolated') void agentAgyEnsureSearchList(e.id)
    }
    if (!probes.length) return
    let cancelled = false
    void agentAccountsProbe(probes).then(statuses => {
      if (cancelled) return
      const m: Record<string, AgentAccountStatus> = {}
      for (const st of statuses) m[st.entryId] = st
      setAcctStatus(m)
    })
    return () => { cancelled = true }
  }, [settings.accounts, detectMap])

  // v0.1.511（②）：统一走 loginStateText——unknown 且凭据在钥匙串的显示「钥匙串保管…」，
  // 有派活成功标记的显示「已验证（派活成功）」，不再用误导性的「读不到」。
  const loginText = (login?: string, def?: AgentDef) => loginStateText(
    login === 'yes' || login === 'no' || login === 'unknown' ? login : undefined,
    { probeMissing: def?.credProbeMissing, verifiedAt: def ? settings.verifiedAgents?.[def.id] : undefined },
  )
  // v0.1.538：已用统计改走 agentQuota 的账本聚合（本周数/自报 Token 一并算）
  const entryStats = (entryId: string) => entryUsage(ledger, entryId, Date.now())
  // v0.1.538：账号型额度探测结果的本机缓存（只存百分比；过期自动回落灰字）
  const [quotaCache] = useState(loadQuotaCache)
  const addEntry = async (def: AgentDef) => {
    const entry = makeAccountEntry(def.id, settings.accounts, Date.now())
    let path = ''
    // v0.1.528：每次点添加先收起上次的常驻失败提示，成功后自然保持关闭
    setAddError(null)
    setAddErrorRawOpen(false)
    if (def.credIsolation === 'home') {
      // v0.1.512（④）：HOME 型条目（Antigravity）建目录时连钥匙串一起预建，
      // 建不出来就如实报错、不建半成品条目（否则登录时必弹「找不到钥匙串」）
      try {
        path = await agentAgySetupEntry(entry.id)
      } catch (e) {
        // v0.1.528：失败不许只发一闪而过的 toast——拆成人话（常驻）+ 系统
        // 原话（可展开）落在账户区红框里，用户看得见、能转述、能关闭
        const { head, raw } = splitAgySetupError(e instanceof Error ? e.message : String(e))
        setAddError({ agentId: def.id, head, raw })
        setAccountsOpen(true)
        return
      }
      if (!path) { notify('添加账户失败：条目目录没建起来', 'err'); return }
    } else {
      path = await agentAccountCreateDir(def.id, entry.id)
    }
    onChange({ ...settings, accounts: [...settings.accounts, entry] })
    setGuide(g => ({ ...g, [def.id]: `新账户「${entry.label}」的凭据目录已建好${path ? `（${path}）` : ''}。${fillLoginGuide(def, path)}` }))
    // v0.1.518：新建条目立刻打开改名编辑——三家 CLI 都不报账号身份，只能靠名字认人，
    // 趁刚建好先把名字标对（取消也不影响条目创建，日后点铅笔随时能改）
    setAccountsOpen(true)
    setFreshRenameId(entry.id)
    setEditName({ id: entry.id, draft: '' })
    notify(`已添加账户「${entry.label}」：先给它起个能认出来的名字，再按行内指引在终端登录，完后点「重新检测」确认登录态`)
  }

  // v0.1.518：删除隔离条目——先删本机凭据目录（Rust 校验路径合规），再移除设置记录；
  // 目录删失败也移除记录（不留半截状态），但如实提示登录文件还在、位置在哪
  const confirmDeleteEntry = async () => {
    const e = deleteFor
    if (!e || deleting) return
    setDeleting(true)
    const dirPath = acctStatus[e.id]?.dirPath ?? ''
    const dirDeleted = await agentAccountDeleteDir(e.agentId, e.id)
    onChange({ ...settings, accounts: settings.accounts.filter(x => x.id !== e.id) })
    setDeleteFor(null)
    setDeleting(false)
    notify(entryDeleteNotice(e, dirDeleted, dirPath), dirDeleted ? 'ok' : 'err')
  }

  // ---- 一键安装（官方路线）：确认闸 → 子进程流式输出 → 装完自动重新检测 ----
  const [npmPath, setNpmPath] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    void agentWhich('npm').then(p => { if (!cancelled) setNpmPath(p) })
    return () => { cancelled = true }
  }, [])
  const [installs, setInstalls] = useState<Record<string, { phase: 'confirm' | 'running' | 'done' | 'failed'; lines: string[]; error?: string; startedAt?: number; lastOutputAt?: number; doneAt?: number }>>({})
  const [loginOpen, setLoginOpen] = useState<Record<string, boolean>>({})
  const installCursors = useRef(new Map<string, number>())
  // v0.1.579：安装中每秒刷新已用时/停滞提示（npm 大包下载期无输出也要看得出在干活）
  const [installNow, setInstallNow] = useState(() => Date.now())
  // v0.1.580：done 后核实宽限内也要 tick，好让「正在重新检测」准时切到
  // 「未检测到命令」的诚实文案
  const anyInstallTicking = Object.values(installs).some(i => i.phase === 'running'
    || (i.phase === 'done' && installNow - (i.doneAt ?? installNow) < INSTALL_VERIFY_GRACE_MS + 1500))
  useEffect(() => {
    if (!anyInstallTicking) return
    setInstallNow(Date.now())
    const t = window.setInterval(() => setInstallNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [anyInstallTicking])
  useEffect(() => {
    const active = Object.keys(installs).filter(id => installs[id]?.phase === 'running')
    if (!active.length) return
    const timer = window.setInterval(async () => {
      for (const agentId of active) {
        const runId = `install-${agentId}`
        const poll = await agentRunPoll(runId, installCursors.current.get(agentId) ?? 0)
        installCursors.current.set(agentId, poll.next)
        if (poll.lines.length) {
          setInstalls(prev => (prev[agentId] ? { ...prev, [agentId]: { ...prev[agentId], lines: [...prev[agentId].lines, ...poll.lines].slice(-200), lastOutputAt: Date.now() } } : prev))
        }
        if (!poll.running && poll.exitCode !== null) {
          if (poll.exitCode === 0) {
            setInstalls(prev => (prev[agentId] ? { ...prev, [agentId]: { ...prev[agentId], phase: 'done', doneAt: Date.now() } } : prev))
            onRedetect()
          } else {
            setInstalls(prev => {
              const cur = prev[agentId]
              if (!cur) return prev
              const tail = [...cur.lines, ...poll.lines].slice(-2).join(' ').slice(0, 200)
              return { ...prev, [agentId]: { ...cur, phase: 'failed', error: tail || `安装进程退出码 ${poll.exitCode}` } }
            })
          }
        }
      }
    }, 700)
    return () => window.clearInterval(timer)
  }, [installs, onRedetect])

  const startInstall = async (def: AgentDef) => {
    const plan = buildInstallCommand(def)
    if (!plan) return
    installCursors.current.set(def.id, 0)
    const now = Date.now()
    setInstalls(prev => ({ ...prev, [def.id]: { phase: 'running', lines: [`$ ${plan.display}`], startedAt: now, lastOutputAt: now } }))
    try {
      await agentRunStart(`install-${def.id}`, plan.command, plan.args, '', [])
    } catch (e) {
      setInstalls(prev => ({ ...prev, [def.id]: { phase: 'failed', lines: prev[def.id]?.lines ?? [], error: `启动安装失败：${e instanceof Error ? e.message : String(e)}` } }))
    }
  }
  const stopInstall = async (def: AgentDef) => {
    await agentRunStop(`install-${def.id}`)
    setInstalls(prev => (prev[def.id] ? { ...prev, [def.id]: { ...prev[def.id], phase: 'failed', error: '已被你停止' } } : prev))
  }

  const chainOrdered = useMemo(() => {
    const chosen = settings.relay.chain.filter(id => AGENT_REGISTRY.some(a => a.id === id))
    const rest = relayAddCandidateIds(chosen, settings.hiddenPlatforms, settings.enabled)
    return { chosen, rest }
  }, [settings.relay.chain, settings.hiddenPlatforms, settings.enabled])

  const moveChain = (id: string, dir: -1 | 1) => {
    const chain = [...chainOrdered.chosen]
    const i = chain.indexOf(id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= chain.length) return
    ;[chain[i], chain[j]] = [chain[j], chain[i]]
    set({ relay: { ...settings.relay, chain } })
  }

  // ---- v0.1.516：平台页签式布局的渲染件（行为逻辑与 511 卡片版一致，只换组织方式） ----
  const hiddenPlatforms = settings.hiddenPlatforms ?? []
  const visibleDefs = AGENT_REGISTRY.filter(d => !hiddenPlatforms.includes(d.id))
  const selectedDef = visibleDefs.find(d => d.id === selPlatform) ?? visibleDefs[0]

  /** 一键安装块（确认闸 → 流式输出 → 装完自动重新检测），逻辑与旧卡片版逐字一致 */
  const renderInstallBlock = (def: AgentDef, det: AgentDetectResult | undefined) => {
    const plan = buildInstallCommand(def)
    const inst = installs[def.id]
    const hasCli = detectHasCli(det)
    if (!plan || hasCli) return null
    return (
      <div className="asp-install asp-install-card">
        {!inst && (plan.needsNpm && npmPath === ''
          ? <div className="aw-note warn">未检测到 npm：先装 Node.js（nodejs.org 官网或 brew install node），再回来一键安装</div>
          : <button className="btn sm primary" onClick={() => setInstalls(prev => ({ ...prev, [def.id]: { phase: 'confirm', lines: [] } }))}>一键安装</button>)}
        {inst?.phase === 'confirm' && (
          <div className="asp-install-confirm">
            <div className="aw-note">将要执行（官方路线，确认后才会运行）：</div>
            <code className="asp-install-cmd">{plan.display}</code>
            <div className="asp-install-btns">
              <button className="btn sm primary" onClick={() => void startInstall(def)}>确认安装</button>
              <button className="btn sm ghost" onClick={() => setInstalls(prev => { const n = { ...prev }; delete n[def.id]; return n })}>取消</button>
            </div>
          </div>
        )}
        {(inst?.phase === 'running' || inst?.phase === 'done' || inst?.phase === 'failed') && (
          <div className="asp-install-run">
            <div className="asp-install-head">
              <span>{inst.phase === 'running'
                ? `安装中 · 已用时 ${formatInstallElapsed(installNow - (inst.startedAt ?? installNow))}`
                : inst.phase === 'done'
                  ? (installDoneState(det, installNow - (inst.doneAt ?? installNow)) === 'verifying'
                    ? '安装脚本已完成，正在重新检测…'
                    : installDoneState(det, installNow - (inst.doneAt ?? installNow)) === 'found'
                      ? '安装完成，已重新检测'
                      : `安装脚本已完成，但未检测到 ${def.cliNames[0] ?? ''} 命令`)
                  : `安装失败：${inst.error ?? ''}`}</span>
              {inst.phase === 'running' && <button className="btn sm" onClick={() => void stopInstall(def)}>停止</button>}
              {inst.phase === 'failed' && <button className="btn sm" onClick={() => setInstalls(prev => ({ ...prev, [def.id]: { phase: 'confirm', lines: [] } }))}>重试</button>}
              {inst.phase === 'done' && installDoneState(det, installNow - (inst.doneAt ?? installNow)) === 'notFound' && (
                <button className="btn sm" onClick={() => {
                  setInstalls(prev => (prev[def.id] ? { ...prev, [def.id]: { ...prev[def.id], doneAt: Date.now() } } : prev))
                  onRedetect()
                }}>重新检测</button>
              )}
            </div>
            {inst.phase === 'done' && installDoneState(det, installNow - (inst.doneAt ?? installNow)) === 'notFound' && (
              <div className="asp-install-stall">{installNotFoundHint(def.cliNames[0] ?? '')}</div>
            )}
            {inst.phase === 'running' && (() => {
              const stage = INSTALL_STAGE_LABEL[installStageFromLines(inst.lines)]
              const lastLine = [...inst.lines].reverse().find(l => l.trim() && !l.startsWith('$ ')) ?? ''
              const stall = installStallHint(inst.lastOutputAt ?? inst.startedAt ?? installNow, installNow, plan.needsNpm)
              return (
                <>
                  <div className="asp-install-status">
                    <span>当前阶段：{stage}</span>
                    {lastLine && <span className="asp-install-lastline" title={lastLine}>{lastLine}</span>}
                  </div>
                  {stall && <div className="asp-install-stall">{stall}</div>}
                </>
              )
            })()}
            <pre className="asp-install-out">{inst.lines.slice(-30).join('\n')}</pre>
          </div>
        )}
      </div>
    )
  }

  /** 多账户条目卡（一户一卡）：改名（515）、身份小字、登录态、条目开关、登录指引（默认折叠） */
  const renderEntryCard = (def: AgentDef, e: AgentAccountEntry) => {
    const st = acctStatus[e.id]
    const stats = entryStats(e.id)
    const verifiedAt = settings.verifiedAgents?.[def.id]
    const keychainUnknown = st?.login === 'unknown' && def.credProbeMissing === 'unknown'
    const showGuide = st?.login !== 'yes' && !(keychainUnknown && !!verifiedAt) && !!(def.loginCommandNative || def.loginCommandIsolated)
    // v0.1.517：DSH 走官方 API 路线——没有「登录态」，只有 Key 配置状态（账本派活成功
    // 实证 = 已验证）；条目卡内直接绑 Key 管理的 DeepSeek 账户
    const isDsh = def.id === 'dsh'
    const dshState = isDsh ? dshEntryKeyState(e, ledger.some(l => l.agentEntryId === e.id && l.status === 'done')) : null
    // v0.1.582：供 Key 绑定只列合格账户（有 Key/已启用/文本类），与空壳型同口径
    const deepseekAccounts = bindableAccountsForAgent(def, accounts).filter(a => a.providerId === 'deepseek')
    const dshBinding = e.keyBinding
    const boundDshAccount = dshBinding?.kind === 'account' ? accounts.find(a => a.id === dshBinding.accountId) : undefined
    const boundDshInvalid = boundDshAccount && !deepseekAccounts.some(a => a.id === boundDshAccount.id) ? boundDshAccount : undefined
    return (
      <div key={e.id} className="asp-entry-row asp-acct-card">
        <div className="asp-acct-top">
          <div className="asp-entry-title">
            {editName?.id === e.id ? (
              <>
                <input
                  className="asp-entry-name-input"
                  value={editName.draft}
                  autoFocus
                  placeholder={freshRenameId === e.id ? '按你在 CLI 界面顶部看到的账号填，如 x998***' : e.label}
                  aria-label="条目显示名"
                  onChange={ev => setEditName({ id: e.id, draft: ev.target.value })}
                  onKeyDown={ev => {
                    if (ev.key === 'Enter') { onChange(renameAccountEntry(settings, e.id, editName.draft)); setEditName(null); if (freshRenameId === e.id) setFreshRenameId(null) }
                    if (ev.key === 'Escape') { setEditName(null); if (freshRenameId === e.id) setFreshRenameId(null) }
                  }}
                />
                <button className="btn sm" onClick={() => { onChange(renameAccountEntry(settings, e.id, editName.draft)); setEditName(null); if (freshRenameId === e.id) setFreshRenameId(null) }}>保存</button>
                <button className="btn sm ghost" onClick={() => { setEditName(null); if (freshRenameId === e.id) setFreshRenameId(null) }}>取消</button>
              </>
            ) : (
              <>
                <b>{entryDisplayName(e)}</b>
                <button className="btn sm ghost" aria-label="给条目改名" title="给这个账户起个能认出来的名字（如主号 / 小号）" onClick={() => setEditName({ id: e.id, draft: e.customLabel ?? '' })}>
                  <Pencil size={12} />
                </button>
              </>
            )}
            <span className="aw-tag off">{e.credDir === 'native' ? '原生目录' : '隔离目录'}</span>
            {dshState
              ? <span className={`asp-login ${dshState.state === 'verified' ? 'yes' : dshState.state === 'bound' ? 'unknown' : 'no'}`}>{dshState.text}</span>
              : <span className={`asp-login ${st?.login ?? 'unknown'}`}>{loginText(st?.login, def)}</span>}
          </div>
          <JellyToggle
            checked={e.enabled}
            onChange={v => onChange({ ...settings, accounts: settings.accounts.map(x => (x.id === e.id ? { ...x, enabled: v } : x)) })}
          />
          {e.credDir === 'isolated' && (
            <button className="btn sm ghost" aria-label="删除账户条目" onClick={() => setDeleteFor(e)}>
              <Trash2 size={13} />
            </button>
          )}
        </div>
        {freshRenameId === e.id && editName?.id === e.id && (
          <div className="aw-note">新账户先标个名字不会认错：按你在 CLI 界面顶部看到的账号填，如 x998***；现在不填也行，之后点铅笔随时能改。</div>
        )}
        {e.identity && <div className="aw-note">账号：{e.identity}</div>}
        <UsageLine u={stats} />
        <QuotaArea view={entryQuotaView(def, e, quotas, quotaCache, Date.now())} />
        {isDsh && (
          <>
            <label className="aw-bind">
              <span>DeepSeek Key 绑定</span>
              <select
                value={e.keyBinding?.kind === 'account' ? `account:${e.keyBinding.accountId}` : ''}
                onChange={ev => {
                  const v = ev.target.value
                  const keyBinding: KeyBinding | undefined = v.startsWith('account:') ? { kind: 'account', accountId: v.slice('account:'.length) } : undefined
                  onChange({ ...settings, accounts: settings.accounts.map(x => (x.id === e.id ? { ...x, keyBinding } : x)) })
                }}>
                <option value="">未绑定</option>
                {boundDshInvalid && (
                  <option value={`account:${boundDshInvalid.id}`} disabled>
                    {bindableAccountLabel(boundDshInvalid, accounts)}（不可用：{accountBindBlockReason(def, boundDshInvalid)}）
                  </option>
                )}
                {deepseekAccounts.map(a => (
                  <option key={a.id} value={`account:${a.id}`}>
                    {bindableAccountLabel(a, deepseekAccounts)}
                  </option>
                ))}
              </select>
            </label>
            {deepseekAccounts.length === 0 && <div className="aw-note">Key 管理里还没有 DeepSeek 账户：先到「API Key 管理」添加，再回来绑定。</div>}
            <div className="aw-note">{def.loginGuide}</div>
          </>
        )}
        {!isDsh && keychainUnknown && !verifiedAt && <div className="aw-note">登录态由系统钥匙串保管，魔方读不到，以派活结果为准；派活成功一次后这里会显示「已验证」。</div>}
        {showGuide && (
          <div className="asp-guide">
            <button className="asp-guide-toggle" aria-expanded={!!loginOpen[e.id]} onClick={() => setLoginOpen(o => ({ ...o, [e.id]: !o[e.id] }))}>
              登录指引 <ChevronDown size={14} className={`asp-chev ${loginOpen[e.id] ? 'open' : ''}`} />
            </button>
            {loginOpen[e.id] && (
              <div className="asp-login-box">
                <div className="aw-note">登录由你本人在官方流程里完成，魔方不经手账号密码。在终端运行下面这条命令登录；登录完成后，CLI 界面顶部会显示当前登录的账号，回到这里把条目改成那个名字，就不会认错；最后点上方「重新检测」：</div>
                <code className="asp-install-cmd">{loginCommandFor(def, e, st?.dirPath ?? '')}</code>
                <button className="btn sm ghost" onClick={() => { void navigator.clipboard?.writeText(loginCommandFor(def, e, st?.dirPath ?? '')); notify('登录命令已复制，去终端粘贴运行') }}>复制命令</button>
              </div>
            )}
          </div>
        )}
        {/* v0.1.518：凭据目录路径从卡面收进「详情」折叠，卡面只留名字/状态/开关/统计 */}
        {st?.dirPath && (
          <div className="asp-guide">
            <button className="asp-guide-toggle" aria-expanded={!!detailOpen[e.id]} onClick={() => setDetailOpen(o => ({ ...o, [e.id]: !o[e.id] }))}>
              详情 <ChevronDown size={14} className={`asp-chev ${detailOpen[e.id] ? 'open' : ''}`} />
            </button>
            {detailOpen[e.id] && (
              <div className="asp-login-box">
                <div className="aw-note">凭据目录（只存你本机登录产生的文件，魔方不读里面的内容）：</div>
                <div className="aw-note asp-dir">{st.dirPath}</div>
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  /** 无头型单账户卡（现行注册表暂无此型，保留旧口径渲染） */
  const renderSingleEntryCard = (def: AgentDef) => {
    const singleLogin = acctStatus[nativeEntryId(def.id)]?.login
    const verifiedAt = settings.verifiedAgents?.[def.id]
    const keychainUnknown = singleLogin === 'unknown' && def.credProbeMissing === 'unknown'
    return (
      <div className="asp-entry-row asp-acct-card">
        <div className="asp-entry-title">
          <b>默认（现有登录）</b>
          <span className="aw-tag off">仅单账户</span>
          {def.id === 'deveco'
            ? <span className={`asp-login ${devecoInfo.login === 'logged-in' ? 'yes' : devecoInfo.login === 'not-logged-in' || devecoInfo.login === 'no-cli' ? 'no' : 'unknown'}`}>{devecoLoginLabel(devecoInfo.login)}</span>
            : <span className={`asp-login ${singleLogin ?? 'unknown'}`}>{loginText(singleLogin, def)}</span>}
        </div>
        <UsageLine u={agentUsage(ledger, def.id, Date.now())} />
        <QuotaArea view={agentQuotaView(def, undefined, nativeEntryId(def.id), quotas, quotaCache, Date.now())} />
        {def.id === 'deveco' && (
          <div className="aw-note">
            <div>可用模型（{devecoInfo.loading ? '正在拉取…' : devecoInfo.fromFallback ? '内置清单，deveco models 未拉到' : 'deveco models 实时拉取'}）：{devecoInfo.models.map(m => `${m.replace(/^deveco\//, '')}（Free）`).join(' · ')}；派活卡选 DevEco Code 时可切换模型与思考强度。</div>
            {devecoInfo.login === 'not-logged-in' && <div>尚未登录华为账号：在终端运行 deveco auth login 完成登录与开发者实名后，点下方重新读取。</div>}
            {devecoInfo.login === 'unknown' && !devecoInfo.loading && <div>登录状态未确认（deveco auth list 没给出明确结果，原文见下）；派活失败时会透出官方原文。</div>}
            {devecoInfo.notes.map(n => <div key={n}>{n}</div>)}
            {devecoInfo.loading
              ? <div>正在读取登录状态 / 模型 / 本机已用统计…</div>
              : devecoInfo.stats
                ? <><div>本机已用统计（deveco stats，非官方剩余额度）：</div><pre className="asp-install-out">{devecoInfo.stats}</pre></>
                : <div>本机已用统计暂读不到，剩余额度以 DevEco 官方为准。</div>}
            {!!devecoInfo.raw && (
              <details>
                <summary>命令原文（auth list / models / stats）</summary>
                <pre className="asp-install-out">{devecoInfo.raw}</pre>
              </details>
            )}
            <button className="btn sm ghost" disabled={devecoInfo.loading} onClick={() => setDevecoProbeNonce(n => n + 1)}>重新读取</button>
          </div>
        )}
        <div className="aw-note">{def.multiAccountNote}</div>
        {keychainUnknown && !verifiedAt && <div className="aw-note">登录态由系统钥匙串保管，魔方读不到，以派活结果为准；派活成功一次后这里会显示「已验证」。</div>}
        {def.loginCommandNative && !(keychainUnknown && !!verifiedAt) && (
          <div className="asp-guide">
            <button className="asp-guide-toggle" aria-expanded={!!loginOpen[def.id]} onClick={() => setLoginOpen(o => ({ ...o, [def.id]: !o[def.id] }))}>
              登录指引 <ChevronDown size={14} className={`asp-chev ${loginOpen[def.id] ? 'open' : ''}`} />
            </button>
            {loginOpen[def.id] && (
              <div className="asp-login-box">
                <div className="aw-note">{def.loginGuide || '登录由你本人在官方流程里完成，魔方不经手账号密码。在终端运行下面这条命令完成登录，完后点上方「重新检测」：'}</div>
                <code className="asp-install-cmd">{def.loginCommandNative}</code>
                <button className="btn sm ghost" onClick={() => { void navigator.clipboard?.writeText(def.loginCommandNative ?? ''); notify('登录命令已复制，去终端粘贴运行') }}>复制命令</button>
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  /** 桌面应用型（WorkBuddy / Qoder）单账户卡：应用内登录、无凭据目录可探，如实说明 */
  const renderAppAccountCard = (def: AgentDef) => {
    const stats = entryStats(nativeEntryId(def.id))
    return (
      <div className="asp-entry-row asp-acct-card">
        <div className="asp-entry-title">
          <b>默认（现有登录）</b>
          <span className="aw-tag off">原生目录</span>
        </div>
        <UsageLine u={stats} />
        <QuotaArea view={agentQuotaView(def, undefined, nativeEntryId(def.id), quotas, quotaCache, Date.now())} />
        <div className="aw-note">使用自身登录账号（免 Key），魔方只派活与盯进度，不记细账；直接在应用里登录即可，魔方不经手账号密码。</div>
      </div>
    )
  }

  /** 平台详情整页：平台头 + 状态与说明（可折叠）+ 安装卡/账户区 */
  const renderPlatformDetail = (def: AgentDef) => {
    const det = detectMap[def.id]
    const avail = agentAvailability(def, det, settings, accounts, settings.accounts)
    const installed = !!det?.installed
    const hasCli = detectHasCli(det)
    const tier = installed ? dispatchTier(def, det) : null
    const multi = multiAccountCapable(def)
    const entries = settings.accounts.filter(e => e.agentId === def.id)
    // v0.1.582：供 Key 绑定下拉只列合格账户；旧存档绑了不合格账户时置灰保留回显
    const bindableAccounts = bindableAccountsForAgent(def, accounts)
    const boundAccount = settings.bindings[def.id]?.kind === 'account'
      ? accounts.find(a => a.id === (settings.bindings[def.id] as { accountId: string }).accountId)
      : undefined
    const boundInvalid = boundAccount && !bindableAccounts.some(a => a.id === boundAccount.id) ? boundAccount : undefined
    return (
      <div className="aw-agent-row asp-detail">
        <div className="asp-p-head">
          <span className="asp-avatar lg">{(def.name.match(/^[A-Za-z]+/)?.[0] ?? def.name).slice(0, 2)}</span>
          <div className="asp-p-head-main">
            <div className="aw-agent-title">
              <b className="asp-p-name">{def.name}</b>
              <span className={`aw-tag ${def.kind === 'account' ? 'acct' : 'shell'}`}>{def.kind === 'account' ? '账号登录型' : '空壳型'}</span>
              {def.headlessCli
                ? <span className={`aw-tag ${hasCli ? 'ok' : 'off'}`}>{hasCli ? '已安装（命令）' : detectHasApp(det) ? '未安装（命令）' : '未安装'}</span>
                : <span className={`aw-tag ${installed ? 'ok' : 'off'}`}>{installed ? `已安装${det?.cliPath ? '（命令）' : det?.appPath ? '（应用）' : det?.via === 'app' ? '（应用）' : '（命令）'}` : '未安装'}</span>}
              {tier && <span className="aw-tag tier">{tierLabel(tier)}</span>}
            </div>
            {det?.cliVersion && <div className="aw-note">{det.cliVersion}</div>}
          </div>
          <div className="asp-p-actions">
            <button className="btn sm" onClick={onRedetect}><RefreshCw size={13} /> 重新检测</button>
            <JellyToggle
              checked={!!settings.enabled[def.id]}
              disabled={!installed}
              onChange={v => set({ enabled: { ...settings.enabled, [def.id]: v } })}
            />
          </div>
        </div>

        <div className="asp-section">
          <button className="asp-sec-head" aria-expanded={statusOpen} onClick={() => setStatusOpen(o => !o)}>
            状态与说明 <ChevronDown size={15} className={`asp-chev ${statusOpen ? 'open' : ''}`} />
          </button>
          {statusOpen && (
            <div className="asp-sec-body">
              {def.headlessCli && !hasCli && detectHasApp(det) && (
                <div className="aw-note">桌面应用已安装，但无头型派活只走命令、不走粘贴送达；命令没装之前派活会被拦下。</div>
              )}
              {def.qualification && <div className="aw-note warn">{def.qualification}</div>}
              {def.id === 'antigravity' && hasCli && (
                <div className="aw-note">
                  {agyLogin === 'yes'
                    ? <>已检测到 Antigravity 登录（agy models 可列模型），不用重复登录。{settings.enabled.antigravity ? '已接入，可直接派活。' : <button className="btn sm" onClick={() => { onChange({ ...settings, enabled: { ...settings.enabled, antigravity: true } }); notify('Antigravity 已一键接入') }}>一键接入</button>}</>
                    : agyLogin === 'checking' || agyPolling
                      ? '正在检测 Antigravity 登录状态…'
                      : <>未检测到登录。点下方打开官方 Antigravity 登录一次，魔方自动检测落定，不用手动刷新。 <button className="btn sm" onClick={() => void startAgyLogin(def)}>打开 Antigravity 登录</button></>}
                </div>
              )}
              {!installed && <div className="aw-note">{def.installHint}</div>}
              {installed && def.headlessCli && !hasCli && def.cliInstallHint && (
                <div className="aw-note warn">未检测到 {def.cliNames[0]} 命令，派活会被拦下；装上命令即可无头直派：{def.cliInstallHint}</div>
              )}
              {installed && def.headlessCli && avail.state === 'ready' && <div className="aw-note">{avail.reason}，魔方只派活与盯进度，不记细账</div>}
              {installed && avail.state === 'blocked' && <div className="aw-note warn">{avail.reason}</div>}
              {installed && def.kind === 'shell' && (
                <>
                  <label className="aw-bind">
                    <span>供 Key 绑定</span>
                    <select
                      value={bindingValue(settings.bindings[def.id])}
                      onChange={e => {
                        const b = parseBinding(e.target.value)
                        const bindings = { ...settings.bindings }
                        if (b) bindings[def.id] = b; else delete bindings[def.id]
                        set({ bindings })
                      }}>
                      <option value="">未绑定（不可委派）</option>
                      {/* v0.1.580：Claude Code 只认 Anthropic 协议，免费路线不给选（旧存档选过则置灰明示不可用） */}
                      {!def.anthropicOnly && <option value="free">{def.id === 'kimi-code' ? '免费路线（自动·未验证）' : '免费路线（自动）'}</option>}
                      {def.anthropicOnly && settings.bindings[def.id]?.kind === 'free' && <option value="free" disabled>免费路线（Claude Code 不可用）</option>}
                      {def.selfLogin && <option value="self">{def.id === 'kimi-code' ? '使用自身登录（Plus 周额度）' : '使用自身登录（如订阅账号）'}</option>}
                      {boundInvalid && (
                        <option value={`account:${boundInvalid.id}`} disabled>
                          {bindableAccountLabel(boundInvalid, accounts)}（不可用：{accountBindBlockReason(def, boundInvalid)}）
                        </option>
                      )}
                      {bindableAccounts.map(a => (
                        <option key={a.id} value={`account:${a.id}`}>
                          {bindableAccountLabel(a, bindableAccounts)}{kimiCodeUnverifiedSuffix(def, a)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {/* v0.1.579：选「使用自身登录」后给出怎么登录的指引（登录由用户本人在官方流程完成） */}
                  {settings.bindings[def.id]?.kind === 'self' && def.loginGuide && (
                    <div className="asp-login-box">
                      <div className="aw-note">{def.loginGuide}</div>
                      {def.loginCommandNative && (
                        <>
                          <code className="asp-install-cmd">{def.loginCommandNative}</code>
                          <button className="btn sm ghost" onClick={() => { void navigator.clipboard?.writeText(def.loginCommandNative ?? ''); notify('登录命令已复制，去终端粘贴运行') }}>复制命令</button>
                        </>
                      )}
                    </div>
                  )}
                  {def.id === 'kimi-code' && (() => {
                    const b = settings.bindings[def.id]
                    const acct = b?.kind === 'account' ? accounts.find(a => a.id === b.accountId) : undefined
                    const hint = kimiCodeProtocolHint(def, b, acct)
                    return hint ? <div className="aw-note">{hint}</div> : null
                  })()}
                  {def.anthropicOnly && (() => {
                    const b = settings.bindings[def.id]
                    const acct = b?.kind === 'account' ? accounts.find(a => a.id === b.accountId) : undefined
                    const hint = claudeProtocolHint(def, b, acct)
                    return hint ? <div className="aw-note">{hint}</div> : null
                  })()}
                  {/* v0.1.538：空壳型平台级已用（账本按 Agent 聚合）与剩余额度（绑定的账户余额） */}
                  <UsageLine u={agentUsage(ledger, def.id, Date.now())} />
                  <QuotaArea view={agentQuotaView(def, settings.bindings[def.id], nativeEntryId(def.id), quotas, quotaCache, Date.now())} />
                </>
              )}
            </div>
          )}
        </div>

        {renderInstallBlock(def, det)}

        {installed && def.kind === 'account' && (
          <div className="asp-section">
            <button className="asp-sec-head" aria-expanded={accountsOpen} onClick={() => setAccountsOpen(o => !o)}>
              账户 {multi && <span className="aw-note">{entries.length} 个 · 一个账户一张卡</span>}
              <ChevronDown size={15} className={`asp-chev ${accountsOpen ? 'open' : ''}`} />
            </button>
            {accountsOpen && (
              <>
                {addError && addError.agentId === def.id && (
                  <div className="asp-add-error" role="alert">
                    <div className="asp-add-error-head">
                      <AlertTriangle size={15} />
                      <b>添加账户失败</b>
                      <button type="button" className="asp-add-error-close" aria-label="关闭失败提示" onClick={() => setAddError(null)}>×</button>
                    </div>
                    <div className="asp-add-error-body">{addError.head}</div>
                    {addError.raw && (
                      <>
                        <button type="button" className="asp-add-error-toggle" onClick={() => setAddErrorRawOpen(o => !o)}>
                          {addErrorRawOpen ? '收起系统原话' : '查看系统原话'}
                        </button>
                        {addErrorRawOpen && <pre className="asp-add-error-raw">{addError.raw}</pre>}
                      </>
                    )}
                  </div>
                )}
                <div className="asp-accounts">
                  {multi
                    ? entries.map(e => renderEntryCard(def, e))
                    : def.headlessCli
                      ? renderSingleEntryCard(def)
                      : renderAppAccountCard(def)}
                  {multi && (
                    <button className="asp-add-card" onClick={() => void addEntry(def)}>
                      <span className="asp-add-plus">+</span>
                      <span className="asp-add-title">添加账户</span>
                      <span className="aw-note">独立目录 · 独立登录</span>
                    </button>
                  )}
                </div>
                {multi && <p className="aw-note asp-acct-hint">派活默认用最久未用的已启用账户；每个账户一份独立凭据目录，只存你本机登录产生的文件，魔方不收集账号密码。</p>}
                {def.id === 'workbuddy-app' && <p className="aw-note asp-acct-hint">粘贴送达是兜底方式：派活时会把 WorkBuddy 窗口带到前台，任务粘贴后请留意是否已发送。</p>}
                {guide[def.id] && <div className="aw-note">{guide[def.id]}</div>}
              </>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div>
      <div className="aw-cat-row">
        {CATS.map(c => (
          <button key={c.id} className={`aw-cat-card ${cat === c.id ? 'on' : ''}`} onClick={() => setCat(c.id)}>
            <c.icon size={17} />
            <span className="aw-cat-name">{c.name}</span>
            <span className="aw-cat-desc">{c.desc}</span>
          </button>
        ))}
      </div>

      {cat === 'agents' && (
        <>
        <div className="aw-card">
          {/* v0.1.516：全局设置横条独立成卡（预览定版），平台改走下方页签式布局 */}
          <div className="asp-global-bar">
            <div className="aw-agent-main">
              <b>桌面型送达后自动发送（回车）</b>
              <div className="aw-note">派活分三档：有官方命令的走「无头直派」（第一档，如 dsh headless / codex exec / agy）；只有桌面应用时才走「粘贴送达（兜底）」——自动等窗口就绪并粘贴进输入框。开这个开关后，粘贴完连回车一起按、直接发出；关着时只粘贴，你到应用里确认后再按发送。自动粘贴需要辅助功能权限（与翻译功能共用同一个权限）。</div>
            </div>
            <JellyToggle checked={settings.delivery.autoSend} onChange={v => set({ delivery: { autoSend: v } })} />
          </div>
        </div>

        {/* 平台页签行 + 显示设置入口：点页签下方整页换成该平台；页签行内可横向滚动 */}
        <div className="asp-tabs-wrap">
          <div className="asp-tabs" role="tablist" aria-label="平台">
            {visibleDefs.map(def => (
              <button
                key={def.id}
                role="tab"
                aria-selected={selectedDef?.id === def.id}
                className={`asp-tab ${selectedDef?.id === def.id ? 'on' : ''}`}
                onClick={() => setSelPlatform(def.id)}
              >
                <span className={`asp-tab-dot ${settings.enabled[def.id] ? 'on' : ''}`} />
                {def.name}
              </button>
            ))}
            {visibleDefs.length === 0 && <span className="aw-note">全部平台已隐藏，在显示设置里打开任意一个即可恢复。</span>}
          </div>
          <button className="asp-display-btn" aria-expanded={displayOpen} onClick={() => setDisplayOpen(o => !o)}>
            <SlidersHorizontal size={14} /> 显示设置
          </button>
        </div>

        {displayOpen && (
          <div className="aw-card asp-display-panel">
            <div className="asp-display-head">显示设置 <span className="aw-note">已隐藏 {hiddenPlatforms.length} 个</span></div>
            <p className="aw-note">这里的显示开关只管标题栏页签显不显示，不停用平台、不删任何数据。主控、审查者与派活候选要「显示中 + 已启用」两者都满足：只显示但没打开启用开关的平台不会出现在那些选择列表里。</p>
            {AGENT_REGISTRY.map(def => {
              const vis = !hiddenPlatforms.includes(def.id)
              return (
                <div key={def.id} className={`asp-display-row ${vis ? '' : 'off'}`}>
                  <span className="asp-display-name">{def.name}</span>
                  <span className="aw-note">{vis ? '显示中' : '已隐藏'}</span>
                  <JellyToggle
                    checked={vis}
                    onChange={v => set({ hiddenPlatforms: v ? hiddenPlatforms.filter(x => x !== def.id) : [...hiddenPlatforms, def.id] })}
                  />
                </div>
              )
            })}
          </div>
        )}

        {selectedDef ? renderPlatformDetail(selectedDef) : (
          <div className="aw-card asp-empty">
            <b>全部平台已隐藏</b>
            <p className="aw-note">全部平台已隐藏，在显示设置里打开任意一个即可恢复。</p>
          </div>
        )}

        <div className="asp-summary">
          共 {AGENT_REGISTRY.length} 个平台 · 已启用 {AGENT_REGISTRY.filter(d => settings.enabled[d.id]).length} 个 · 已隐藏 {hiddenPlatforms.length} 个 · 派活方式：无头直派优先；无头型启动失败如实报错、不自动降级粘贴
        </div>
        </>
      )}

      {cat === 'relay' && (
        <div className="aw-card">
          <div className="aw-field">
            <span>接力模式</span>
            <label className="aw-radio"><input type="radio" checked={settings.relay.mode === 'ask'} onChange={() => set({ relay: { ...settings.relay, mode: 'ask' } })} /> 先停住询问（额度耗尽时问过我再换人）</label>
            <label className="aw-radio"><input type="radio" checked={settings.relay.mode === 'auto'} onChange={() => set({ relay: { ...settings.relay, mode: 'auto' } })} /> 自动接力（按接力链顺序换人续跑）</label>
            <div className="aw-note">触发接力的情形：CLI 任务因额度耗尽 / 限流失败（自动识别）；任务卡上手动「换人续跑」；桌面型任务手动标「额度耗尽，换人」。接棒者同样过额度护栏（付费路线先停住等你放行）。</div>
          </div>
          <div className="aw-field">
            <span>接力链（上 = 先接棒）</span>
            {chainOrdered.chosen.length === 0 && <div className="aw-note">还没选接棒者，从下面点 ＋ 加入。</div>}
            {chainOrdered.chosen.map((id, i) => {
              const def = AGENT_REGISTRY.find(a => a.id === id)!
              return (
                <div key={id} className="aw-chain-row">
                  <span className="aw-chain-idx">{i + 1}</span>
                  <span className="aw-chain-name">{def.name}</span>
                  <span className={`aw-tag ${def.kind === 'account' ? 'acct' : 'shell'}`}>{def.kind === 'account' ? '账号型' : '空壳型'}</span>
                  {isAgentHidden(settings.hiddenPlatforms, id) && <span className="aw-tag">已隐藏</span>}
                  {!settings.enabled[id] && <span className="aw-tag">未启用</span>}
                  <button className="btn sm ghost" onClick={() => moveChain(id, -1)} aria-label="上移"><ArrowUp size={13} /></button>
                  <button className="btn sm ghost" onClick={() => moveChain(id, 1)} aria-label="下移"><ArrowDown size={13} /></button>
                  <button className="btn sm ghost" onClick={() => set({ relay: { ...settings.relay, chain: chainOrdered.chosen.filter(x => x !== id) } })}>移除</button>
                </div>
              )
            })}
            <div className="aw-chain-add">
              {chainOrdered.rest.map(id => {
                const def = AGENT_REGISTRY.find(a => a.id === id)!
                return (
                  <button key={id} className="btn sm" onClick={() => set({ relay: { ...settings.relay, chain: [...chainOrdered.chosen, id] } })}>＋ {def.name}</button>
                )
              })}
            </div>
          </div>
          <div className="aw-field">
            <span>并行上限（本期生效）</span>
            <label className="aw-bind">
              <span>同时运行的任务数（1–5，默认 3；本地重活全局只许 1 个）</span>
              <select value={settings.parallel.maxParallel} onChange={e => set({ parallel: { maxParallel: Number(e.target.value) } })}>
                {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          </div>
        </div>
      )}

      {cat === 'quota' && (
        <div className="aw-card">
          <div className="aw-agent-row">
            <div className="aw-agent-main">
              <b>只走免费路线</b>
              <div className="aw-note">开着时：空壳型绑定的付费账户在每次派活前都会停住等你放行，绝不静默扣费。账号型用自身额度，不受此限。</div>
            </div>
            <JellyToggle checked={settings.quota.freeOnly} onChange={v => set({ quota: { ...settings.quota, freeOnly: v } })} />
          </div>
          <div className="aw-field">
            <span>花费上限（按魔方账本里 Agent 归因的已记金额）</span>
            <label className="aw-bind"><span>单会话上限（元，空 = 不限）</span>
              <input type="number" min="0" step="0.1" placeholder="不限"
                value={settings.quota.perSessionCap ?? ''}
                onChange={e => set({ quota: { ...settings.quota, perSessionCap: e.target.value === '' ? null : Number(e.target.value) } })} />
            </label>
            <label className="aw-bind"><span>每日上限（元，空 = 不限）</span>
              <input type="number" min="0" step="0.1" placeholder="不限"
                value={settings.quota.dailyCap ?? ''}
                onChange={e => set({ quota: { ...settings.quota, dailyCap: e.target.value === '' ? null : Number(e.target.value) } })} />
            </label>
          </div>
          <div className="aw-field">
            <span>超限动作</span>
            <label className="aw-radio"><input type="radio" checked={settings.quota.overLimit === 'stop'} onChange={() => set({ quota: { ...settings.quota, overLimit: 'stop' } })} /> 停住等确认</label>
            <label className="aw-radio"><input type="radio" checked={settings.quota.overLimit === 'notify'} onChange={() => set({ quota: { ...settings.quota, overLimit: 'notify' } })} /> 只提醒，继续派活</label>
          </div>
        </div>
      )}

      {cat === 'vault' && (
        <div className="aw-card">
          <div className="aw-agent-row">
            <div className="aw-agent-main">
              <b>文件保险箱</b>
              <div className="aw-note">任务开跑前对工作目录存基线，运行中被改/被删文件的上一版自动备份，可一键还原。仅存本机 ~/.ai-credit-manager/agent-vault/，不云同步。跳过 .git、node_modules 等大目录与单文件 &gt; 64MB 的文件。</div>
            </div>
            <JellyToggle checked={settings.vault.enabled} onChange={v => set({ vault: { ...settings.vault, enabled: v } })} />
          </div>
          {!settings.vault.enabled && (
            <div className="aw-risk"><AlertTriangle size={15} /> 保险箱已关闭：Agent 权限默认最大、自动执行，关掉后文件改动<b>不可还原</b>，派活前每次都会要求你勾选风险确认。</div>
          )}
          <div className="aw-field">
            <label className="aw-bind"><span>默认工作目录</span>
              <input type="text" placeholder="如 /Users/你/项目目录（派活时可改）"
                value={settings.vault.workdir}
                onChange={e => set({ vault: { ...settings.vault, workdir: e.target.value } })} />
            </label>
            <label className="aw-bind"><span>保留天数</span>
              <input type="number" min="1" max="365" value={settings.vault.retentionDays}
                onChange={e => set({ vault: { ...settings.vault, retentionDays: Math.max(1, Number(e.target.value) || 30) } })} />
            </label>
            <label className="aw-bind"><span>容量上限（GB）</span>
              <input type="number" min="0.1" step="0.5" value={settings.vault.capGB}
                onChange={e => set({ vault: { ...settings.vault, capGB: Math.max(0.1, Number(e.target.value) || 5) } })} />
            </label>
          </div>
          <div className="aw-field">
            <span>当前占用：{vaultStats.count} 条 · {formatBytes(vaultStats.bytes)}（按当前规则将清理 {prunePreview} 条）</span>
            <button className="btn sm" onClick={() => { onPruneNow(); notify('保险箱清理已执行') }}>立即按规则清理</button>
            <div className="aw-note">每任务占用（含基线镜像）与基线清理入口在「文件保险箱」视图里。基线镜像在 macOS 上优先用 APFS 克隆复制（写时复制、近零成本），失败自动回落普通复制。</div>
          </div>
          <div className="aw-note">关于系统快照：Time Machine 本地快照（tmutil）需要管理员权限，App 内无法调用，故不接入；现行方案就是上面的目录级保险箱（基线 + 上一版），不依赖系统快照。</div>
          <div className="aw-note">权限口径：Agent 在工作目录内默认最大权限、自动执行不逐项确认，安全靠保险箱可还原；目录外写入与外发数据、改系统设置等非文件操作不在最大权限内，派活时单独明示确认。</div>
        </div>
      )}

      {cat === 'master' && (
        <div className="aw-card">
          <div className="aw-field">
            <label className="aw-bind"><span>主控 Agent（未写 #、未指定委派对象时，先交给它拆活）</span>
              <select value={settings.master.masterAgentId} onChange={e => set({ master: { ...settings.master, masterAgentId: e.target.value } })}>
                <option value="">未设置（用第一个可用的，不拆活）</option>
                {masterOpts.map(o => (
                  <option key={o.id} value={o.id} disabled={o.disabled}>{o.label}</option>
                ))}
              </select>
            </label>
            {(() => {
              const m = AGENT_REGISTRY.find(a => a.id === settings.master.masterAgentId)
              if (!m) return <div className="aw-note">未设主控时，不带 # 的任务直接派给第一个可用的 Agent，不做拆活。</div>
              const note = masterDispatchNote(m, detectMap[m.id], !!settings.enabled[m.id], isAgentHidden(settings.hiddenPlatforms, m.id))
              return <div className={note.warn ? 'aw-note warn' : 'aw-note'}>{note.text}</div>
            })()}
          </div>
          <div className="aw-agent-row">
            <div className="aw-agent-main">
              <b>交叉审查</b>
              <div className="aw-note">CLI 型任务完成后，自动把目标 + 输出摘要 + 改动文件清单递给审查者复核，结论回填任务卡；审查费用记审查者名下。桌面型任务没有可审的输出，不自动审查。</div>
            </div>
            <JellyToggle checked={settings.master.crossReview} onChange={v => set({ master: { ...settings.master, crossReview: v } })} />
          </div>
          {settings.master.crossReview && (
            <div className="aw-field">
              <label className="aw-bind"><span>审查者（另一个可真派活的 CLI 型 Agent）</span>
                <select value={settings.master.reviewerAgentId} onChange={e => set({ master: { ...settings.master, reviewerAgentId: e.target.value } })}>
                  <option value="">未选择（审查不会启动，任务卡会如实标注）</option>
                  {reviewerOpts.map(o => (
                    <option key={o.id} value={o.id} disabled={o.disabled}>{o.label}</option>
                  ))}
                </select>
              </label>
              {detectPending
                ? <div className="aw-note">正在检测本机 Agent，审查者候选马上回填。</div>
                : reviewerOpts.length === 0 && <div className="aw-note">当前没有可真派活的 CLI 型 Agent 可作审查者（先在 Agent 管理里安装并启用一个）。</div>}
            </div>
          )}
        </div>
      )}

      {cat === 'remote' && <RemoteAccessCard onOpenAudit={onOpenAudit} />}

      {/* v0.1.518：删除隔离条目的二次确认（连带删本机凭据目录，不留孤儿） */}
      {deleteFor && (
        <div className="aw-modal-backdrop" onClick={() => { if (!deleting) setDeleteFor(null) }}>
          <div className="aw-modal" role="dialog" aria-label="删除账户卡" onClick={e => e.stopPropagation()}>
            <h3>删除账户卡</h3>
            <p className="aw-note">{entryDeleteConfirmText(deleteFor)}</p>
            <div className="aw-modal-actions">
              <button className="btn" disabled={deleting} onClick={() => setDeleteFor(null)}>取消</button>
              <button className="btn danger" disabled={deleting} onClick={() => void confirmDeleteEntry()}>{deleting ? '删除中…' : '确认删除'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
