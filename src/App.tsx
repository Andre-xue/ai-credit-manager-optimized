// v0.1.715 DUP-04：App.tsx 6895 行拆分——视图/弹窗/设置/解锁等组件组移入
// src/components/app/（shared/sidebarHistory/dashboard/keys/unlockModals/usage/
// accountForms/dataModals/settings），本文件只留 App 主体状态编排与装配。
import { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense, Fragment } from 'react'
import { createPortal } from 'react-dom'
import { sidebarMenuItems, sidebarUpdateHasDot, SETTINGS_AUDIT_TARGET, SETTINGS_ACCOUNT_TARGET, HELP_FEEDBACK_URL, type SettingsNavTarget } from './core/sidebarMenu'
import { TOGGLE_HISTORY_EVENT, clearSessionsData } from './core/chatSessions'
import { loadStoragePrefs, storageDir } from './core/storagePrefs'
import { loadPatrolHours, patrolDue, refreshAllBalances, PATROL_AT_KEY } from './core/balancePatrol'
import { writeApiKeyStorageFile } from './core/apiKeyStorage'
import { t, useLang, setLang, getLang, type Lang } from './core/i18n'
import { refreshKeyUrls } from './core/keyUrls'
import { LayoutDashboard, CalendarDays, KeyRound, BarChart3, Plus, ShieldCheck, RefreshCw, AlertTriangle, Info, Check, X, CircleHelp, Sparkles, Search, Settings, PanelLeftClose, PanelLeftOpen, Cloud, Volume2, RotateCcw, Loader2, CloudOff, ClipboardList, Wrench, ChevronDown, ChevronUp, Puzzle, ArrowLeft, Bot, MoreHorizontal } from 'lucide-react'
import { AppState, AccountView, AppSettings } from './core/types'
import { isLocalProvider } from './core/types'
import { getSystemMemoryGb, startLocalService } from './core/localServices'
import { buildReminders, filterUnsent, markSent, notifyPrefsOf } from './core/reminders'
import { getNotificationPermission, showNotification, scheduleDailyCheckin, cancelDailyCheckin } from './core/notifications'
import { syncVoiceAccounts, setVoiceSessionPwd } from './core/voiceKey'
import { saveTtsConfig } from './core/voice-download'
import { memoryToTier, notifyLocalServiceChanged, initServicesForTier } from './core/localServicesSettings'
import { MemoryTier } from './core/types'
import { PROVIDER_MAP } from './data/providers'
import { loadState, saveState, saveStateDebounced, flushState, uid, updateAccount, removeAccount, upsertQuota, latestQuota, importState, mergeState, addUsageEvent, updateSettings, clearAllData, getStateCorruption, getStateSaveIssue, STATE_SAVE_ISSUE_EVENT, confirmRebuildState, restoreStateFromRaw, type StateCorruption, type StateSaveIssue } from './core/store'
import { readNativeMirror, backupToNative } from './core/persistence'
import { fetchMigrationReport, ackMigrationReport, shouldShowMigrationNotice, migrationNotice, type IdentifierMigrationReport } from './core/identifierMigration'
import { hasOrphanLocalCiphertext, peekDeviceKeyMaterial, resetDeviceKeyExplicit } from './core/deviceKey'
import { TranslatorHost } from './components/TranslatorHost'
import { isValidAccelerator } from './core/hotkey'
import { checkPriceUpdates, loadPriceAlerts, savePriceAlerts, lastPriceCheckAt, type PriceChange } from './core/priceWatch'
import { detectSpendAnomalies } from './core/anomaly'
import { buildMonthlyReport, prevMonthKey } from './core/monthlyReport'
import { summarizeSubscriptions } from './core/subscriptions'
import { projectSuggestions } from './core/projectStats'
import { buildGatewayRoutes, gatewaySetRoutes, gatewayStart, loadGatewayToken, saveGatewayToken, peekGatewayToken } from './core/gateway'
import { hydrateRemoteHost, hydrateRemoteMac } from './core/remoteAccess'
import { hydrateRemoteSelf } from './core/remoteSelf'
import { hydrateMailCaches } from './core/mail'
import { bindVaultPasswordNative, resolveBiometricVaultPassword, unbindVaultPasswordNative } from './core/biometric'
import { saveExportFile } from './core/saveFile'
import { syncWidgetData } from './core/widgetData'
import { totalPortfolioValue } from './core/value'
import { predictExhaustion } from './core/forecast'
import { todayISO } from './core/store'
import { initVault, verifyVault, decryptSecret, resetVault, changeMasterPassword, saveBiometricPassword, getBiometricPassword, clearBiometricPassword, loadBiometricPassword, vaultNeedsIterationUpgrade, upgradeVaultIterations } from './core/crypto'
import { PLUGINS_EVENT } from './core/plugins'
import { setPluginHostHandlers } from './core/pluginRuntime'
import { parseUsageCsv } from './core/csv'
import { type ExportFormat, type ServiceEntry, exportByFormat, detectCsvKind, isJsonImport, parseAccountsCsv, parseQuotasCsv, isServiceList, parseServiceList } from './core/io'
import { openExternal, isDesktopApp, isNativeApp, biometricAvailable, biometricAuth, biometricLabel } from './core/openExternal'
import { createNavHistory, navNavigate, navBack, closeTopOverlay, useOverlayRegistration, type NavHistoryState } from './core/navBack'
import { UpdateModal } from './components/UpdateModal'
import { UpdateReadyPrompt } from './components/UpdateReadyPrompt'
import { APP_VERSION, syncSilentUpdatePrefUi } from './core/updater'
import { initAutoUpdate, getAutoUpdateUiState, subscribeAutoUpdate, reopenUpdatePrompt } from './core/autoUpdate'
import { hydrateLocalStore } from './core/localStore'
import { loadWebdavConfig, loadIcloudSyncConfig, webdavIO, icloudIO, syncChannel, loadAltStatus, type ChannelIO } from './core/altSync'
import { autoCheckinTick, resolveAutoCheckinPassword, countPendingCheckins } from './core/checkinRun'
import { pointsAutoTick } from './core/pointsAuto'
import { marvisKeepaliveTick } from './core/marvis'
import { autoclawKeepaliveTick } from './core/autoclaw'
import { freeGamesCheckDue, runFreeGamesAutoRefresh, summarizeCheckResult } from './core/freeGames'
import { migrateAllOperationalCreds } from './core/credMigration'
import { canUseKeyMaterial, keepUnlockedEnabled, keychainAvailable, keychainDeleteMasterPassword, keychainStoreMasterPassword, refreshKeychainAfterPasswordChange, requiresStepUp, tryKeychainAutoUnlock, migrateKeepUnlockedDefault, type UnlockKind } from './core/persistentUnlock'
import { useServiceController } from './core/useServiceController'
import { watchKeyboardVisibility } from './core/keyboardVisibility'
import { SCREEN_FULLSCREEN_EVENT } from './core/screenRemote'
import { CubeAccountLoginModal } from './components/CubeAccountLogin'
import { restoreAccountSession, hasAccountSession, accountIO, logoutAccount, type CubeUser } from './core/accountServer'
import { CommandPalette, type PaletteItem } from './components/CommandPalette'
import { appendAudit, makeAuditEntry } from './core/auditLog'
import { touchCurrentDevice } from './core/accountDevices'
import { importKeyBackup, parseKeyBackup } from './core/keyBackup'
import { SidebarHistory } from './components/app/sidebarHistory'
import { DashboardView } from './components/app/dashboard'
import { KeysView } from './components/app/keys'
import { DeleteBackupModal } from './components/app/unlockModals'
import { UsageView } from './components/app/usage'
import { LocalAccountFormModal, PlatformPickerModal, SmartPasteModal, AccountFormModal } from './components/app/accountForms'
import { VaultModal, QuotaModal, UsageModal, ExportModal, CsvImportModal, ServiceImportModal, ImportModal } from './components/app/dataModals'
import { SettingsView, SettingsSection } from './components/app/settings'
import { syncTimeText, type Tab, type CsvImportPreview } from './components/app/shared'

// 性能优化：标签页级代码分割 —— 重型视图按需加载，减小首屏解析与内存占用（本地资源加载近乎瞬时）
const ChatTranslateView = lazy(() => import('./components/ChatTranslateView').then(m => ({ default: m.ChatTranslateView })))
const LocalImageView = lazy(() => import('./components/LocalImageView').then(m => ({ default: m.LocalImageView })))
const LocalVideoView = lazy(() => import('./components/LocalVideoView').then(m => ({ default: m.LocalVideoView })))
const WorkshopView = lazy(() => import('./components/WorkshopView').then(m => ({ default: m.WorkshopView })))
const PoolPointsTool = lazy(() => import('./components/PoolPointsTool').then(m => ({ default: m.PoolPointsTool })))
const RemoteDesktopTool = lazy(() => import('./components/RemoteDesktopTool').then(m => ({ default: m.RemoteDesktopTool })))
const AgentWorkbench = lazy(() => import('./components/AgentWorkbench').then(m => ({ default: m.AgentWorkbench })))
const AIView = lazy(() => import('./components/AIView').then(m => ({ default: m.AIView })))
const VoiceSettings = lazy(() => import('./components/VoiceSettings').then(m => ({ default: m.VoiceSettings })))
const CalendarView = lazy(() => import('./components/CalendarView').then(m => ({ default: m.CalendarView })))
const ReportView = lazy(() => import('./components/ReportView').then(m => ({ default: m.ReportView })))
const PluginsView = lazy(() => import('./components/PluginsView').then(m => ({ default: m.PluginsView })))
const GithubRankTool = lazy(() => import('./components/GithubRankTool').then(m => ({ default: m.GithubRankTool })))
const SkillLibTool = lazy(() => import('./components/SkillLibTool').then(m => ({ default: m.SkillLibTool })))
const PhoneMoreView = lazy(() => import('./components/PhoneMoreView').then(m => ({ default: m.PhoneMoreView })))

function App() {
  const [state, setState] = useState<AppState>(() => loadState())

  // 706 BUG-01/02/03：数据损坏冻结/保存失败/设备密钥缺失的界面状态。
  // 损坏时自动保存已在 store 层冻结，这里弹窗让用户导出原始副本、从镜像
  // 恢复或确认重建；保存失败横幅明示未保存；设备密钥缺失横幅明示重新登录。
  const [corruption, setCorruptionUi] = useState<StateCorruption | null>(() => getStateCorruption())
  const [saveIssue, setSaveIssueUi] = useState<StateSaveIssue | null>(() => getStateSaveIssue())
  const [corruptModalOpen, setCorruptModalOpen] = useState(() => !!getStateCorruption())
  const [mirrorStateRaw, setMirrorStateRaw] = useState<string | null>(null)
  const [mirrorChecked, setMirrorChecked] = useState(false)
  const [rebuildConfirm, setRebuildConfirm] = useState(false)
  const [deviceKeyMissing, setDeviceKeyMissing] = useState(false)
  const [resetKeyConfirm, setResetKeyConfirm] = useState(false)
  // 712 SEC-26：桌面标识变更迁移报告（Rust 启动前已迁，成败都弹窗明示一次）
  const [idMigration, setIdMigration] = useState<IdentifierMigrationReport | null>(null)
  useEffect(() => { void fetchMigrationReport().then(r => { if (shouldShowMigrationNotice(r)) setIdMigration(r) }) }, [])

  // 界面语言：settings.language 为准（仅本机，不云同步、不进备份），驱动 i18n 当前语言；useLang 让全树随切换重渲染
  useLang()
  useEffect(() => {
    const want = (state.settings.language as Lang | undefined) ?? 'zh-CN'
    if (want !== getLang()) setLang(want)
  }, [state.settings.language])

  // 启动时拉取最新官方 Key 页地址表（平台改版地址后无需发版即可生效；失败则用内置地址）
  useEffect(() => { void refreshKeyUrls() }, [])

  // 本机物理内存 GB（供内存档位判断与服务联动开关共用）
  const [memGb, setMemGb] = useState(0)
  // 首次启动：按本机内存档位初始化本地服务开关（8G 只开 1 个），仅执行一次
  useEffect(() => {
    let alive = true
    void getSystemMemoryGb().then(gb => {
      if (!alive) return
      setMemGb(gb)
      if (state.settings.localServicesInitialized) {
        // v0.1.400 迁移：老用户 settings 里没有 qwentts 键，默认关（避免重服务默认启用）
        if (state.settings.localServices && !('qwentts' in state.settings.localServices)) {
          setState(prev => ({ ...prev, settings: { ...prev.settings, localServices: { ...prev.settings.localServices, qwentts: false } } }))
        }
        return
      }
      const tier = memoryToTier(gb)
      setState(s => s.settings.localServicesInitialized ? s : ({
        ...s,
        settings: {
          ...s.settings,
          localServices: initServicesForTier(tier),
          localServicesInitialized: true,
        },
      }))
    })
    return () => { alive = false }
  }, [])
  // 同步账户到语音模块（供语音 Key 读取，账户变化时自动失效缓存）
  useEffect(() => { syncVoiceAccounts(state.accounts) }, [state.accounts])
  // 全端默认进入 AI 助手页（v0.1.333 Ethan 定案；此前桌面端默认额度看板）；手机端侧栏抽屉默认隐藏
  // 预览参数仅用于浏览器验收手机端界面，生产环境不会带此参数
  const phonePreview = typeof location !== 'undefined' && (new URLSearchParams(location.search).get('preview') === 'phone' || location.hash.includes('preview=phone'))
  const isPhone = isNativeApp() || phonePreview
  // v0.1.493：485/491 的桌面自绘标题栏条（.app-titlebar）整条撤销——491 已坐实 macOS 真机
  // 走原生标题栏、自绘条只是白占 40px；全局搜索按钮改放侧边栏顶部标题行右端（原折叠
  // 按钮的位置），窗口拖动由系统原生标题栏承担，条上的拖动/双击最大化处理一并删除。
  const [tab, setTab] = useState<Tab>(() => {
    const t = new URLSearchParams(location.search).get('tab')
    // 手机客户端已移除文档问答与本地生成：即使外部带参指向这些页也回落到默认页
    // v0.1.549：手机端整体取消 AI 工坊（含对话翻译），带参指向同样回落
    if (t && ['ai', 'dashboard', 'checkin', 'chat-translate', 'local-image', 'local-video', 'keys', 'usage', 'calendar', 'report', 'voice', 'settings', 'workshop', 'agents', 'more'].includes(t)
      && !(isPhone && (t === 'docs' || t === 'local-image' || t === 'local-video' || t === 'workshop' || t === 'chat-translate'))) return t as Tab
    return 'ai'
  })
  const [sidebarVisible, setSidebarVisible] = useState<boolean>(() => {
    if (phonePreview) return location.hash.includes('drawer') || new URLSearchParams(location.search).get('drawer') === '1'
    if (isPhone) return false
    try { return localStorage.getItem('acm.sidebar.visible') !== '0' } catch { return true }
  })
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [checkinView, setCheckinView] = useState<string | undefined>(undefined)
  // v0.1.493：设置弹窗深链（侧边栏菜单「操作历史」直达 安全隐私→审计日志、账户项直达
  // 账户与数据）：打开时把目标大类+页签作为一次性信号传给 SettingsView，普通打开为 null。
  const [settingsNav, setSettingsNav] = useState<(SettingsNavTarget & { n: number }) | null>(null)
  const openSettingsAt = (target: SettingsNavTarget) => { setSettingsNav({ ...target, n: Date.now() }); setSettingsOpen(true) }
  const closeSettings = () => { setSettingsOpen(false); setSettingsNav(null) }
  const toggleSidebar = () => setSidebarVisible(v => !v)
  // v0.1.493：桌面侧边栏底部弹出菜单（点底部状态卡向上弹）与「关于」小弹窗
  const [sideMenuOpen, setSideMenuOpen] = useState(false)
  const [sideMenuPos, setSideMenuPos] = useState<{ left: number; bottom: number }>({ left: 12, bottom: 76 })
  const sideCardRef = useRef<HTMLButtonElement | null>(null)
  const [aboutOpen, setAboutOpen] = useState(false)
  const toggleSideMenu = () => {
    if (!sideMenuOpen && sideCardRef.current) {
      const r = sideCardRef.current.getBoundingClientRect()
      setSideMenuPos({ left: Math.round(r.left), bottom: Math.round(window.innerHeight - r.top + 8) })
    }
    setSideMenuOpen(v => !v)
  }
  useEffect(() => {
    if (!sideMenuOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSideMenuOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sideMenuOpen])
  // 侧边栏导航分组折叠（v0.1.260）：点分组标题收起该组入口，状态记忆；图标条模式下不生效（图标始终全显）
  const [closedNavGroups, setClosedNavGroups] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('acm.nav.closedGroups') || '[]') } catch { return [] }
  })
  const toggleNavGroup = (label: string) => setClosedNavGroups(prev => {
    const next = prev.includes(label) ? prev.filter(x => x !== label) : [...prev, label]
    try { localStorage.setItem('acm.nav.closedGroups', JSON.stringify(next)) } catch { /* ignore */ }
    return next
  })
  // AI 助手历史会话区（侧边栏 AI 助手下方）：顶栏「会话列表」按钮经事件切换展开/收起
  const [historyOpen, setHistoryOpen] = useState(false)
  useEffect(() => {
    const onToggle = () => { setSidebarVisible(true); setHistoryOpen(v => !v) }
    window.addEventListener(TOGGLE_HISTORY_EVENT, onToggle)
    return () => window.removeEventListener(TOGGLE_HISTORY_EVENT, onToggle)
  }, [])
  // v0.1.549：安卓原生式返回的视图历史栈（纯逻辑在 core/navBack）。openTab 每次
  // 真实切页都把当前视图压栈；系统返回键先关浮层（登记表）、再按栈逐级回退，
  // 栈空且在助手页根部才退出——与原生应用一致。桌面/Web 无系统返回键，不受影响。
  const navHistRef = useRef<NavHistoryState>(createNavHistory(tab))
  // 统一导航：Claude 风格下"设置"走居中弹窗，其余模块正常切 tab
  const openTab = (id: Tab) => {
    // 手机客户端已移除文档问答与本地生成：任何残留入口跳到这些页时回落到 AI 页
    // v0.1.549：AI 工坊与对话翻译在手机端整体取消，残留入口同样回落到 AI 页
    if (isPhone && (id === 'local-image' || id === 'local-video' || id === 'workshop' || id === 'chat-translate')) id = 'ai'
    if (id === 'settings') { setSettingsNav(null); setSettingsOpen(true); if (isPhone) setSidebarVisible(false); return }
    navHistRef.current = navNavigate(navHistRef.current, id)
    setTab(id)
    if (isPhone) setSidebarVisible(false)
    window.scrollTo(0, 0)
  }
  // 接管安卓系统返回键（仅原生端；此前从未接管，手势/按键返回直接退出应用）
  useEffect(() => {
    if (!isNativeApp()) return
    let disposed = false
    let removeListener: (() => void) | null = null
    void (async () => {
      try {
        const { App: CapApp } = await import('@capacitor/app')
        const handle = await CapApp.addListener('backButton', () => {
          // 1) 先关最顶层浮层（模型面板/历史抽屉/筛选面板/各类弹窗，见浮层登记表）
          if (closeTopOverlay()) return
          // 2) 浮层关完，按视图历史栈逐级回退到上一个视图
          const { state: next, target } = navBack(navHistRef.current)
          if (target) {
            navHistRef.current = next
            setTab(target as Tab)
            window.scrollTo(0, 0)
            return
          }
          // 3) 栈空且在根视图（助手页）：退出应用
          void CapApp.exitApp()
        })
        if (disposed) { void handle.remove() } else { removeListener = () => { void handle.remove() } }
      } catch { /* App 插件不可用（旧安装包）时不接管，保持系统默认行为 */ }
    })()
    return () => { disposed = true; removeListener?.() }
  }, [])
  // v0.1.331：工坊工具直达信号（看板瓷砖等外部入口 → 打开工坊并直达工具页）
  const [wsSignal, setWsSignal] = useState<{ tool: string; n: number } | null>(null)
  const openWorkshopTool = (tool: string) => { setWsSignal({ tool, n: Date.now() }); openTab('workshop') }
  useEffect(() => {
    try { localStorage.setItem('acm.sidebar.visible', sidebarVisible ? '1' : '0') } catch { /* 忽略 */ }
  }, [sidebarVisible])
  const [onboardingOff, setOnboardingOff] = useState(() => {
    try { return localStorage.getItem('acm.onboarding.dismissed') === '1' } catch { return false }
  })
  const [addOpen, setAddOpen] = useState(false)
  // 智能粘贴：粘贴 Key 识别平台后，带着 Key 直接打开对应平台的添加账户表单
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteSecret, setPasteSecret] = useState('')
  const [formProviderId, setFormProviderId] = useState<string | null>(null)
  const [vaultOpen, setVaultOpen] = useState(false)
  const [quotaTarget, setQuotaTarget] = useState<string | null>(null)
  const [usageOpen, setUsageOpen] = useState(false)
  const [updateOpen, setUpdateOpen] = useState(false)
  // 后台自动更新状态（v0.1.474）：侧边栏更新入口据此渲染（红点/下载进度/待安装）
  const [autoUpd, setAutoUpd] = useState(() => getAutoUpdateUiState())
  useEffect(() => subscribeAutoUpdate(() => setAutoUpd(getAutoUpdateUiState())), [])
  const [importData, setImportData] = useState<AppState | null>(null)
  const [csvPreview, setCsvPreview] = useState<CsvImportPreview | null>(null)
  const [servicePreview, setServicePreview] = useState<ServiceEntry[] | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const [backupGate, setBackupGate] = useState<{
    ids: string[]
    title: string
    confirmLabel: string
    backupOnly: boolean
    after: () => void
  } | null>(null)
  // v0.1.499：通知改为队列（最多同时 3 条，纵向排队不重叠）——旧实现是单条状态，
  // 快速连发的两条通知（如启停服务连环报错）在真机录屏里被看成两条压盖在一起。
  const [toasts, setToasts] = useState<{ id: number; msg: string; kind: 'ok' | 'err'; ts: number }[]>([])
  const [bioAvailableGlobal, setBioAvailableGlobal] = useState(false)
  const [bioLabel, setBioLabel] = useState('生物识别')
  /**
   * 当前会话已验证的主密码。作用域仅限「API Key 管理页 + 安全设置」这一范畴：
   * 添加账户加密、修改主密码回填等。AI 助手等其余模块不读此值（各自独立解密），
   * 因此 Key 管理页的解锁状态不会影响其他功能。指纹/人脸模式则用 biometric 凭据。
   */
  const [sessionPwd, setSessionPwd] = useState('')
  /**
   * v0.1.486 解锁来源：manual=本会话内当场验过（密码/指纹）；auto=启动时从系统
   * 钥匙串静默恢复。「用 Key 本身」的场景两者等效；看明文/删 Key 数据在 auto 态
   * 必须当场再验一次（step-up，见 persistentUnlock.requiresStepUp）。
   */
  const [unlockKind, setUnlockKind] = useState<UnlockKind>('none')
  /** 当场验证成功后的统一解锁入口：记为 manual；钥匙串托管由下方 effect 按开关统一处理 */
  const unlockSession = useCallback((pwd: string) => {
    setSessionPwd(pwd)
    setUnlockKind(pwd ? 'manual' : 'none')
  }, [])
  /** 统一上锁入口：清会话密码并把解锁来源归零 */
  const lockSession = useCallback(() => {
    setSessionPwd('')
    setUnlockKind('none')
  }, [])
  /** v0.1.518：钥匙串静默恢复出的密码按 auto 态接管（工作台派活取 Key 时按需恢复用，
   *  与启动自动恢复同口径；看明文/删 Key 仍按 auto 态走 step-up） */
  const adoptAutoUnlock = useCallback((pwd: string) => {
    setSessionPwd(pwd)
    setUnlockKind('auto')
  }, [])
  /** 从设置页指纹/人脸解锁后，带入 Key 管理页的初始解锁密码（仅作用于 Key 页） */
  const [keyPageInitialPwd, setKeyPageInitialPwd] = useState('')
  useEffect(() => {
    void biometricAvailable().then(setBioAvailableGlobal)
    void biometricLabel().then(setBioLabel)
    // v0.1.569：指纹副本改设备密钥加密后是异步载入，启动先预热缓存，
    // 各页同步读 getBiometricPassword() 时副本已就绪。
    void loadBiometricPassword()
    touchCurrentDevice()
  }, [])

  useEffect(() => { saveStateDebounced(state) }, [state])
  // 数据存储：API Key 清单文件自动保持最新（v0.1.298）。账户增删改后防抖重写；
  // 清单是密文，不需要会话密码（v0.1.300 起固定密文 JSON）
  const apikeySyncHashRef = useRef('')
  useEffect(() => {
    if (!isDesktopApp()) return
    if (getStateCorruption()) return // 706 BUG-01：损坏期间空状态不覆盖 Key 清单文件
    const prefs = loadStoragePrefs()
    if (!storageDir('apikey', prefs)) return
    const hash = JSON.stringify(state.accounts.map(a => [a.id, a.updatedAt, a.encryptedKey, a.label]))
    if (apikeySyncHashRef.current === hash) return
    const timer = window.setTimeout(() => {
      void writeApiKeyStorageFile(state, prefs).then(r => {
        if (r.ok) apikeySyncHashRef.current = hash
      })
    }, 1500)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.accounts, sessionPwd])
  // 页面隐藏/关闭前立即落盘，避免 250ms 防抖窗口内丢失最后一笔
  useEffect(() => {
    const flush = () => { if (document.visibilityState === 'hidden') flushState() }
    document.addEventListener('visibilitychange', flush)
    window.addEventListener('beforeunload', flushState)
    return () => {
      document.removeEventListener('visibilitychange', flush)
      window.removeEventListener('beforeunload', flushState)
      flushState()
    }
  }, [])

  // 切换模块后重置滚动到顶部，避免从长页面切到短页面时停留在半空造成"一高一低"
  useEffect(() => {
    const id = window.requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })
      document.querySelector('.content')?.scrollTo?.(0, 0)
    })
    return () => window.cancelAnimationFrame(id)
  }, [tab])

  // 用 ref 跟踪最新 state，供稳定回调（定时通知等）读取，避免闭包陈旧
  const stateRef = useRef(state)
  useEffect(() => { stateRef.current = state }, [state])

  const toastSeq = useRef(0)
  const notify = useCallback((msg: string, kind: 'ok' | 'err' = 'ok') => {
    const now = Date.now()
    const id = ++toastSeq.current
    setToasts(prev => {
      // 同一句话 1.5 秒内重复触发（连点、多路重复上报）只保留一条
      if (prev.some(x => x.msg === msg && now - x.ts < 1500)) return prev
      return [...prev.slice(-2), { id, msg, kind, ts: now }]
    })
    window.setTimeout(() => setToasts(prev => prev.filter(x => x.id !== id)), kind === 'err' ? 4500 : 2600)
  }, [])

  // 706 BUG-01/02：订阅 store 的损坏/保存失败事实，横幅与弹窗据此明示；
  // 配额/保存失败当场 toast 一次（store 只在问题变化时发事件，不刷屏）
  useEffect(() => {
    const onIssue = () => {
      const c = getStateCorruption()
      const issue = getStateSaveIssue()
      setCorruptionUi(c)
      setSaveIssueUi(issue)
      if (c) setCorruptModalOpen(true)
      if (issue && issue.kind !== 'blocked-corrupt') notify(issue.message, 'err')
    }
    window.addEventListener(STATE_SAVE_ISSUE_EVENT, onIssue)
    return () => window.removeEventListener(STATE_SAVE_ISSUE_EVENT, onIssue)
  }, [notify])

  // 706 BUG-01：损坏时查恢复镜像里有没有可用状态串，弹窗据此启用恢复
  useEffect(() => {
    if (!corruption) { setMirrorStateRaw(null); setMirrorChecked(false); return }
    let alive = true
    void readNativeMirror().then(mirror => {
      if (!alive) return
      const raw = mirror?.['acm.state.v1']
      let usable: string | null = null
      if (typeof raw === 'string' && raw !== corruption.raw) {
        try {
          const parsed = JSON.parse(raw) as unknown
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) usable = raw
        } catch { /* 镜像也损坏则不可用 */ }
      }
      setMirrorStateRaw(usable)
      setMirrorChecked(true)
    })
    return () => { alive = false }
  }, [corruption])

  // 706 BUG-03：设备密钥缺失但存量 L1 凭据还在 → 横幅明示重新登录，
  // 绝不静默生成新密钥（deviceKey 层已抛错拦截生成）
  const checkDeviceKeyMissing = useCallback(async () => {
    // 读失败（权限等）不判缺失：密钥可能还在，只是读不了，绝不引导重置
    let material: string | null
    try { material = await peekDeviceKeyMaterial() } catch { setDeviceKeyMissing(false); return }
    setDeviceKeyMissing(!material && hasOrphanLocalCiphertext())
  }, [])
  useEffect(() => { void checkDeviceKeyMissing() }, [checkDeviceKeyMissing])

  const exportCorruptRaw = async () => {
    if (!corruption) return
    const r = await saveExportFile(`ai-cube-corrupt-state-${todayISO()}.txt`, corruption.raw)
    if (r.ok) notify(t('原始副本已导出到：{where}（含加密数据，请妥善保管）', { where: r.where ?? '' }))
    else if (!r.cancelled) notify(t('导出失败：{err}', { err: r.error ?? '' }), 'err')
  }
  const restoreFromMirrorState = () => {
    if (!mirrorStateRaw) return
    const restored = restoreStateFromRaw(mirrorStateRaw)
    if (restored) {
      setState(restored)
      setCorruptModalOpen(false)
      setRebuildConfirm(false)
      notify(t('已从恢复镜像恢复数据'))
      void backupToNative()
    } else {
      notify(t('从镜像恢复失败，原始数据仍保留未覆盖'), 'err')
    }
  }
  const rebuildStateConfirmed = () => {
    if (confirmRebuildState(stateRef.current)) {
      setCorruptModalOpen(false)
      setRebuildConfirm(false)
      notify(t('已重建数据，原始副本保留在本机可导出'))
      void backupToNative()
    } else {
      notify(getStateSaveIssue()?.message ?? t('重建保存失败，原始数据仍保留未覆盖'), 'err')
    }
  }
  const resetDeviceKeyConfirmed = async () => {
    try {
      await resetDeviceKeyExplicit()
      setDeviceKeyMissing(false)
      setResetKeyConfirm(false)
      notify(t('设备密钥已重置，请重新登录各账号'))
      void backupToNative()
    } catch (e) {
      notify(t('设备密钥重置失败：{err}', { err: e instanceof Error ? e.message : String(e) }), 'err')
    }
  }

  // 本机关键数据文件层对账（v0.1.510）：Agent 设置/任务/账本与关键偏好以
  // ~/.ai-credit-manager/local-store/ 实体文件为事实源，启动先对账再跑更新链，
  // 更新换包重置 WebView 存储后数据靠文件恢复（2026-11-27 实报的开关全关问题）。
  useEffect(() => { void hydrateLocalStore().then(() => {
    // 705 SEC-05：保持解锁默认关迁移必须等 prefs 文件对账完成再判新老，
    // 存量在用保留开启、新用户落默认关（见 persistentUnlock 迁移口径）
    migrateKeepUnlockedDefault()
    syncSilentUpdatePrefUi()
    void checkDeviceKeyMissing()
  }) }, [])

  // 后台自动更新（v0.1.474，仅桌面端，init 内部自检平台）：启动静默检查与
  // 后台下载、待安装恢复、关窗/退出时自动安装的闸门监听都在 core/autoUpdate
  useEffect(() => { initAutoUpdate({ notify }) }, [notify])

  // 插件系统：给运行时注入宿主回调（通知 + 最新状态源）；插件增删/启停时刷新全树，
  // 让 Key 管理里「查询/刷新余额」按钮随插件适配器的启用状态即时出现/消失
  const [, setPluginTick] = useState(0)
  useEffect(() => {
    setPluginHostHandlers({ notify, getState: () => stateRef.current })
    const on = () => setPluginTick(x => x + 1)
    window.addEventListener(PLUGINS_EVENT, on)
    return () => window.removeEventListener(PLUGINS_EVENT, on)
  }, [notify])

  // 本地服务联动控制器：设置页 / AI翻译 / AI图像 / AI视频 共用的服务开关状态源。
  // 所有开关读写同一份 settings.localServices，任一处切换后各处同步显示。
  const patchSettings = useCallback((patch: Partial<AppSettings>) => {
    setState(s => updateSettings(s, patch))
  }, [])
  const appMemTier: MemoryTier = state.settings.memoryTierOverride ?? memoryToTier(memGb)
  const serviceController = useServiceController(state.settings, patchSettings, appMemTier, notify)

  /** 统一备份门禁：任何删除/备份操作都先走同一个弹窗，备份完成后才执行后续动作 */
  const requestBackup = useCallback((ids: string[], title: string, confirmLabel: string, after: () => void, backupOnly = false) => {
    if (!ids.length) { notify('没有选中的数据'); return }
    setBackupGate({ ids, title, confirmLabel, backupOnly, after })
  }, [notify])

  // ===== 删除撤回：保存删除前的完整快照，5 秒内可恢复 =====
  const [undo, setUndo] = useState<{ snapshot: AppState; label: string } | null>(null)
  const undoTimer = useRef<number | null>(null)
  const scheduleUndo = useCallback((snapshot: AppState, label: string) => {
    if (undoTimer.current !== null) window.clearTimeout(undoTimer.current)
    setUndo({ snapshot, label })
    undoTimer.current = window.setTimeout(() => setUndo(null), 5000)
  }, [])
  const doUndo = useCallback(() => {
    if (!undo) return
    setState(undo.snapshot)
    if (undoTimer.current !== null) window.clearTimeout(undoTimer.current)
    setUndo(null)
    notify('已撤回，数据已恢复')
  }, [undo, notify])

  /** 设置页快捷解锁：生物验证通过后（原生端密码在系统钥匙串、桌面端系统验证），把凭据带入 Key 管理页自动解锁 */
  const handleBioUnlock = useCallback(async () => {
    const pwd = await resolveBiometricVaultPassword(t('验证身份以解锁 API Key 管理'))
    if (!pwd) { notify(t('{bio}验证未通过，或未配置解锁凭据（请先在「解锁方式」中开启）', { bio: t(bioLabel) })); return }
    if (!(await verifyVault(pwd))) { notify('解锁凭据已失效，请重新开启', 'err'); return }
    setKeyPageInitialPwd('')
    window.setTimeout(() => setKeyPageInitialPwd(pwd), 0)
    openTab('keys')
    notify(t('已通过{bio}验证，正在解锁 API Key 管理页', { bio: t(bioLabel) }))
  }, [notify, bioLabel])

  // ============ 自建账号（v0.1.557；v0.1.562 起为唯一的云同步登录） ============
  const [cubeUser, setCubeUser] = useState<CubeUser | null>(null)
  const [cubeLoginOpen, setCubeLoginOpen] = useState(false)
  useEffect(() => {
    let live = true
    void restoreAccountSession().then(u => { if (live && u) setCubeUser(u) })
    return () => { live = false }
  }, [])
  // v0.1.549：App 层主要浮层登记进安卓返回栈——返回键先关最顶层浮层再退视图。
  // 覆盖：设置/平台选择/智能粘贴/添加账户表单/保险箱/登录/备份门禁/关于/更新/
  // 额度录入/用量/导入导出系列弹窗；AI 页与 Key 页的浮层在各自组件内登记。
  useOverlayRegistration('settings', settingsOpen, closeSettings)
  useOverlayRegistration('about', aboutOpen, () => setAboutOpen(false))
  useOverlayRegistration('platform-picker', addOpen, () => setAddOpen(false))
  useOverlayRegistration('smart-paste', pasteOpen, () => setPasteOpen(false))
  useOverlayRegistration('account-form', !!formProviderId, () => { setFormProviderId(null); setPasteSecret('') })
  useOverlayRegistration('vault', vaultOpen, () => setVaultOpen(false))
  useOverlayRegistration('cube-login', cubeLoginOpen, () => setCubeLoginOpen(false))
  useOverlayRegistration('backup-gate', !!backupGate, () => setBackupGate(null))
  useOverlayRegistration('update', updateOpen, () => setUpdateOpen(false))
  useOverlayRegistration('quota-entry', !!quotaTarget, () => setQuotaTarget(null))
  useOverlayRegistration('usage-modal', usageOpen, () => setUsageOpen(false))
  useOverlayRegistration('import-data', !!importData, () => setImportData(null))
  useOverlayRegistration('csv-preview', !!csvPreview, () => setCsvPreview(null))
  useOverlayRegistration('service-preview', !!servicePreview, () => setServicePreview(null))
  useOverlayRegistration('export', exportOpen, () => setExportOpen(false))
  const [, setSyncTick] = useState(0)

  // ---- 备用同步通道（v0.1.352）：WebDAV / iCloud Drive，与云同步独立，云端不可用时照常工作 ----
  const altSyncBusy = useRef(false)
  const [altSyncing, setAltSyncing] = useState(false)
  const [altStatus, setAltStatus] = useState(loadAltStatus)
  const runAltSync = useCallback(async (manual = false) => {
    if (altSyncBusy.current) return
    // 706 BUG-01：状态损坏未处理期间暂停同步，空状态绝不推送覆盖云端数据
    if (getStateCorruption()) { if (manual) notify('本机数据已损坏，处理完成前已暂停同步'); return }
    const jobs: { label: string; io: ChannelIO }[] = []
    const wcfg = await loadWebdavConfig()
    if (wcfg.enabled && wcfg.username.trim()) jobs.push({ label: 'WebDAV', io: webdavIO(wcfg) })
    if (loadIcloudSyncConfig().enabled && isDesktopApp()) jobs.push({ label: 'iCloud Drive', io: icloudIO() })
    // 自建账号 /data 通道（v0.1.557）：登录后自动并列参与，未登录不挂载、不影响其它通道
    if (hasAccountSession()) jobs.push({ label: '自建账号', io: accountIO() })
    if (!jobs.length) { if (manual) notify('备用同步通道还没有启用或配置不完整'); return }
    altSyncBusy.current = true
    setAltSyncing(true)
    try {
      let cur = stateRef.current
      for (const job of jobs) {
        try {
          const r = await syncChannel(job.io, cur, {
            includeLocal: !!cur.settings.syncLocalProviders,
            syncPool: !!cur.settings.syncPoolAccounts,
            masterPwd: sessionPwd || getBiometricPassword() || undefined,
            apply: next => {
              stateRef.current = next
              setState(next)
            },
          })
          cur = r.state
          if (manual) notify(r.action === 'applied' ? `${job.label}：已同步其他设备的最新数据` : r.action === 'pushed' ? `${job.label}：本机数据已推送` : `${job.label}：已是最新，无需同步`)
        } catch (e) {
          if (manual) notify(`${job.label} 同步失败：${(e as Error)?.message ?? String(e)}`)
        }
      }
    } finally {
      altSyncBusy.current = false
      setAltSyncing(false)
      setAltStatus(loadAltStatus())
    }
  }, [notify, sessionPwd])

  // 备用通道自动同步：启动后跑一次，之后每 45 秒与切回前台时各跑一次（未启用时立即返回）
  useEffect(() => {
    const t0 = window.setTimeout(() => { void runAltSync(false) }, 4000)
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void runAltSync(false)
    }, 45000)
    const onVis = () => { if (document.visibilityState === 'visible') void runAltSync(false) }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.clearTimeout(t0)
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [runAltSync])

  const handleCubeLogin = useCallback(async (user: CubeUser) => {
    setCubeLoginOpen(false)
    setCubeUser(user)
    setState(s => appendAudit(s, makeAuditEntry('自建账号登录', user.email)))
    notify(`自建账号已登录：${user.email}`)
    void runAltSync(false)
  }, [notify, runAltSync])

  const handleCubeLogout = useCallback(async () => {
    await logoutAccount()
    setCubeUser(null)
    setState(s => appendAudit(s, makeAuditEntry('自建账号登出')))
    notify('已退出自建账号（本机数据不受影响）')
  }, [notify])

  // ---- 同步状态面派生（v0.1.562）：WorkBuddy 云同步通道摘除后，侧边栏状态条/菜单
  // 账户项/手机同步条统一由自建账号登录态 + 备用通道（WebDAV/iCloud/自建账号）状态派生 ----
  const altLastSyncAt = [altStatus.webdav.lastOkAt, altStatus.icloud.lastOkAt, altStatus.account.lastOkAt]
    .filter((x): x is string => !!x)
    .sort()
    .pop() ?? null
  const altSyncError = altStatus.webdav.lastError || altStatus.icloud.lastError || altStatus.account.lastError || null

  // 已登录自建账号时每 30 秒刷新一次侧边栏「最近同步」相对时间文案
  useEffect(() => {
    if (!cubeUser) return
    const t = window.setInterval(() => setSyncTick(n => n + 1), 30000)
    return () => window.clearInterval(t)
  }, [cubeUser])

  /** 读取文件：自动识别 JSON 备份 / 账户 CSV / 额度 CSV / 用量 CSV */
  /** 导入文本（文件读入与粘贴导入共用）：按内容识别备份/清单/CSV（v0.1.331 抽出） */
  const handleImportText = useCallback((text: string, fileName = 'pasted.txt') => {
      try {
        // API Key 备份文件（JSON / CSV / TXT，按内容识别）
        if (parseKeyBackup(text)) {
          void (async () => {
            try {
              const pwd = sessionPwd || getBiometricPassword() || undefined
              const next = await importKeyBackup(text, stateRef.current, pwd)
              setState(next)
              notify('密钥备份已导入并合并（重复 ID 已覆盖）')
            } catch (e) { notify((e as Error)?.message ?? '备份导入失败') }
          })()
          return
        }
        // 第三方 API 服务清单（数组格式，含明文 Key）
        if (isServiceList(text)) {
          setServicePreview(parseServiceList(text))
          return
        }
        if (isJsonImport(fileName, text)) {
          setImportData(importState(text))
          return
        }
        const kind = detectCsvKind(text)
        if (!kind) { notify('无法识别文件格式：支持密钥备份 JSON/CSV/TXT、账户/额度/用量 CSV'); return }
        const s = stateRef.current
        if (kind === 'accounts') {
          setCsvPreview({ kind, accounts: parseAccountsCsv(text) })
        } else if (kind === 'quotas') {
          setCsvPreview({ kind, quotas: parseQuotasCsv(text, s.accounts) })
        } else {
          setCsvPreview({ kind, events: parseUsageCsv(text, s.accounts) })
        }
      } catch (err: any) { notify(err.message ?? '文件解析失败') }
  }, [notify, sessionPwd])

  const handleImportFile = useCallback((file?: File) => {
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => handleImportText(String(reader.result ?? ''), file.name)
    reader.readAsText(file)
  }, [handleImportText])

  /** 按选择格式导出文件；dir 非空则写入指定目录（桌面端） */
  const doExport = useCallback(async (format: ExportFormat, dir?: string) => {
    const s = stateRef.current
    const { content, ext } = exportByFormat(format, s, latestQuota)
    const suffix = format === 'json' ? 'backup' : format
    const filename = `ai-credit-manager-${suffix}-${todayISO()}.${ext}`
    if (dir && isDesktopApp()) {
      // 桌面端：写入用户选择的目录
      const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string, args: Record<string, unknown>) => Promise<string> } }
      try {
        const invoke = w.__TAURI_INTERNALS__?.invoke
        if (!invoke) throw new Error('桌面端接口不可用')
        const path = await invoke('write_file_to_dir', { dir, filename, content })
        notify(t('已导出到：{path}', { path }))
      } catch (e: any) { notify(e.message ?? '写入文件失败') }
    } else {
      // Web 端：浏览器下载
      const blob = new Blob([content], { type: (format === 'json' ? 'application/json' : 'text/csv') + ';charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a'); a.href = url; a.download = filename; a.click()
      URL.revokeObjectURL(url)
    }
    if (format === 'json') setState(prev => updateSettings(prev, { lastExportAt: new Date().toISOString() }))
    setState(prev => appendAudit(prev, makeAuditEntry(format === 'json' ? '导出备份' : '导出数据', format.toUpperCase())))
  }, [notify])

  const views: AccountView[] = useMemo(() => state.accounts.map((account) => {
    const provider = PROVIDER_MAP[account.providerId]
    const quota = latestQuota(state.quotas, account.id)
    const used = quota?.used ?? 0
    const total = quota?.total ?? 0
    const percent = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0
    let days: number | undefined
    if (quota?.resetAt) days = Math.ceil((new Date(quota.resetAt).getTime() - Date.now()) / 86400000)
    const forecast = quota ? predictExhaustion(state, account.id) : undefined
    return { account, provider, quota, usagePercent: percent, daysUntilReset: days, forecast }
  }), [state])

  // 真签到中心待签数：角标/看板卡同口径（countPendingCheckins 逐来源查实时
  // 状态数 claimable）。v0.1.609 工具大全整页删除后桌面手机统一此口径。
  const [realPendingCheckins, setRealPendingCheckins] = useState(0)
  const realPendingBusyRef = useRef(false)
  useEffect(() => {
    let alive = true
    const refresh = () => {
      if (realPendingBusyRef.current) return
      realPendingBusyRef.current = true
      void countPendingCheckins(sessionPwd || undefined)
        .then(n => { if (alive) setRealPendingCheckins(n) })
        .catch(() => { /* 查不到就保留上次数字 */ })
        .finally(() => { realPendingBusyRef.current = false })
    }
    refresh()
    const onStorage = (e: StorageEvent) => { if (e.key === 'acm.checkin.lastRun.v1') refresh() }
    window.addEventListener('focus', refresh)
    window.addEventListener('storage', onStorage)
    window.addEventListener('acm-checkin-done', refresh)
    return () => {
      alive = false
      window.removeEventListener('focus', refresh)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('acm-checkin-done', refresh)
    }
  }, [sessionPwd, tab])
  const checkinBadgeCount = realPendingCheckins

  // ---- v0.1.564：手机端软键盘弹起时隐藏底部导航（录屏实证：打字时底栏骑在
  // 键盘上方夹住输入框）。检测走 core/keyboardVisibility 的双信号（聚焦 +
  // visualViewport 高度大跌），键盘收起自动恢复。仅手机壳挂载。 ----
  const [kbNavHidden, setKbNavHidden] = useState(false)
  useEffect(() => {
    if (!isPhone) return
    return watchKeyboardVisibility(setKbNavHidden)
  }, [isPhone])

  // ---- v0.1.568：屏幕远程横屏全屏时底部导航退场（ScreenRemoteView 经
  // SCREEN_FULLSCREEN_EVENT 通知），退出全屏恢复。仅手机壳挂载。 ----
  const [screenFsHidden, setScreenFsHidden] = useState(false)
  useEffect(() => {
    if (!isPhone) return
    const onFs = (e: Event) => setScreenFsHidden(!!(e as CustomEvent<{ active?: boolean }>).detail?.active)
    window.addEventListener(SCREEN_FULLSCREEN_EVENT, onFs)
    return () => window.removeEventListener(SCREEN_FULLSCREEN_EVENT, onFs)
  }, [isPhone])

  const runningOut = views.filter((v) =>
    v.forecast?.level === 'exhausted' || v.forecast?.level === 'critical' ||
    (v.forecast?.level === 'warning' && (v.forecast.daysLeft ?? 99) <= state.settings.alertDays),
  )
  const monthCost = state.usage
    .filter((u) => u.date.startsWith(todayISO().slice(0, 7)))
    .reduce((s, u) => s + u.estimatedCost, 0)
  const portfolioValue = totalPortfolioValue(state)

  // ---- 主题：system 跟随系统，light/dark/warm 按设置固定；写入 <html data-theme> ----
  const themePref = state.settings.theme ?? 'system'
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      // v0.1.494：暖色是独立的浅色系主题（暖米色侧栏 + 暖白内容区），不随系统深浅变化
      if (themePref === 'warm') { document.documentElement.dataset.theme = 'warm'; return }
      const dark = themePref === 'dark' || (themePref === 'system' && mq.matches)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    }
    apply()
    if (themePref === 'system') {
      mq.addEventListener('change', apply)
      return () => mq.removeEventListener('change', apply)
    }
  }, [themePref])

  // ---- Mac 系统毛玻璃增强（v0.1.294）：液态玻璃风格 + macOS 桌面端时，
  // 让 Rust 侧给主窗口挂系统 NSVisualEffectView 底材，并给 <html> 挂 sys-glass
  // 让壳/侧边栏底色调透（见 liquid-global.css 第 6 节）；切回经典即撤除 ----
  const uiStylePref = state.settings.uiStyle
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return
    const isMac = /Mac/i.test(navigator.platform ?? '') || /Macintosh|Mac OS/i.test(navigator.userAgent ?? '')
    if (!isMac) return
    // v0.1.594：停挂系统 vibrancy——透明窗口 + NSVisualEffectView 与
    // backdrop-filter/动画在 WKWebView 合成涂抹残影（593 录屏实证）；
    // 液态改实色极光壳底，仍发命令确保旧挂载被撤除
    const enabled = false
    document.documentElement.classList.toggle('sys-glass', enabled)
    const invoke = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } }).__TAURI_INTERNALS__?.invoke
    if (invoke) void invoke('set_window_glass', { enabled }).catch(() => { /* 老版本桌面端无此命令时静默：CSS 玻璃照常 */ })
  }, [uiStylePref])

  // ---- 桌面外壳联动（仅 Tauri）：托盘/快捷键发来导航事件时切页；待签到数同步到菜单栏标题 ----
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return
    let unlisten: (() => void) | undefined
    void (async () => {
      const { listen } = await import('@tauri-apps/api/event')
      unlisten = await listen<string>('acm-navigate', (e) => {
        if (!e.payload) return
        // v0.1.477：'workshop:<tool>' 直达工坊内某个工具（翻译小窗「打开翻译设置」用）
        if (e.payload.startsWith('workshop:')) openWorkshopTool(e.payload.slice('workshop:'.length))
        else if (e.payload.startsWith('checkin:')) { setCheckinView(e.payload.slice('checkin:'.length)); openTab('checkin') }
        else openTab(e.payload as Tab)
      })
    })()
    return () => { unlisten?.() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // ---- 桌面端：把快捷键设置（总开关 + 自定义组合）下发给 Tauri 动态注册 ----
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return
    const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string, a?: Record<string, unknown>) => Promise<unknown> } }
    void w.__TAURI_INTERNALS__?.invoke?.('shortcuts_apply', {
      enabled: state.settings.shortcutsEnabled ?? true,
      // v0.1.451：旧录入（e.key）可能存下坏值（如 Alt+Œ），下发前校验，坏值回退默认组合
      ai: isValidAccelerator(state.settings.shortcutAi ?? '') ? state.settings.shortcutAi : 'CommandOrControl+Shift+A',
      mini: isValidAccelerator(state.settings.shortcutMini ?? '') ? state.settings.shortcutMini : 'CommandOrControl+Shift+M',
    }).catch(() => { /* 旧版本桌面壳没有此命令时忽略，壳内默认快捷键仍生效 */ })
  }, [state.settings.shortcutsEnabled, state.settings.shortcutAi, state.settings.shortcutMini])

  // ---- 桌面端：图标显示位置（Dock / 菜单栏）下发给 Tauri 壳 ----
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return
    const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string, a?: Record<string, unknown>) => Promise<unknown> } }
    void w.__TAURI_INTERNALS__?.invoke?.('icon_display_apply', {
      mode: state.settings.iconDisplay ?? 'both',
    }).catch(() => { /* 旧版本桌面壳没有此命令时忽略 */ })
  }, [state.settings.iconDisplay])

  // ---- 价格变动订阅：启动时（6 小时节流）拉取仓库价格表与本地快照对比，变动记入提醒 ----
  const [priceAlerts, setPriceAlerts] = useState<PriceChange[]>(() => loadPriceAlerts())
  const [priceCheckedAt, setPriceCheckedAt] = useState<string | null>(() => lastPriceCheckAt())
  const [checkingPrices, setCheckingPrices] = useState(false)
  const runPriceCheck = useCallback(async (force: boolean, silent: boolean) => {
    setCheckingPrices(true)
    try {
      const r = await checkPriceUpdates(force)
      setPriceCheckedAt(lastPriceCheckAt())
      if (r.ok && r.changes.length) {
        setPriceAlerts(prev => { const next = [...r.changes, ...prev].slice(0, 30); savePriceAlerts(next); return next })
        const fmt = (c: PriceChange) => `${PROVIDER_MAP[c.providerId]?.shortName ?? c.providerId} ${c.newPrice > c.oldPrice ? '涨价' : '降价'} ¥${c.oldPrice}→¥${c.newPrice}`
        const mine = r.changes.filter(c => stateRef.current.accounts.some(a => a.providerId === c.providerId))
        if (mine.length) notify(t('价格变动提醒：{list}{more}', { list: mine.slice(0, 3).map(fmt).join('；'), more: mine.length > 3 ? t(' 等 {n} 处', { n: mine.length }) : '' }))
        else if (!silent) notify(t('价格表有 {n} 处变动（不涉及你已添加的平台），详见用量页「价格动态」', { n: r.changes.length }))
      } else if (!silent) {
        notify(r.ok ? t('已检查，暂无价格变动') : t('检查失败（{err}），请稍后再试', { err: r.error ?? t('网络不可用') }))
      }
    } finally { setCheckingPrices(false) }
  }, [notify])
  const priceCheckRanRef = useRef(false)
  useEffect(() => {
    if (priceCheckRanRef.current) return
    priceCheckRanRef.current = true
    void runPriceCheck(false, true)
  }, [runPriceCheck])

  // ---- v0.1.707（SEC-09/17/18）：加密本机存储启动 hydrate + 存量迁移 ----
  // 远程令牌/桌面密码/邮件缓存/网关令牌改设备密钥加密存；启动即解密进
  // 内存并把存量明文迁成密文，组件同步读才不落空。网关令牌存量明文在
  // 状态里：迁入加密键后从状态清除（落盘口径 store.stateForDisk 兜底）。
  const encryptedHydrateRef = useRef(false)
  useEffect(() => {
    if (encryptedHydrateRef.current) return
    encryptedHydrateRef.current = true
    void (async () => {
      await Promise.allSettled([hydrateRemoteHost(), hydrateRemoteMac(), hydrateRemoteSelf(), hydrateMailCaches(), loadGatewayToken()])
      const legacyTok = stateRef.current.settings.gatewayToken
      if (legacyTok) {
        if (!peekGatewayToken()) saveGatewayToken(legacyTok)
        setState(prev => updateSettings(prev, { gatewayToken: undefined }))
      }
    })()
  }, [])

  // ---- 本地网关自动开启：解锁保险箱后（且设置开启）注册路由并启动（仅桌面端） ----
  const gatewayAutoRef = useRef(false)
  useEffect(() => {
    if (!sessionPwd) { gatewayAutoRef.current = false; return }
    if (gatewayAutoRef.current) return
    const st = stateRef.current
    if (!('__TAURI_INTERNALS__' in window) || !st.settings.gatewayAutoStart) return
    gatewayAutoRef.current = true
    void (async () => {
      try {
        const tok = (await loadGatewayToken()) || st.settings.gatewayToken || ''
        if (!tok) return
        const routes = await buildGatewayRoutes(st, sessionPwd)
        if (!Object.keys(routes).length) return
        await gatewaySetRoutes(routes)
        await gatewayStart(st.settings.gatewayPort || 8787, tok)
      } catch { /* 网关是增强功能，失败静默 */ }
    })()
  }, [sessionPwd])

  // ---- 保险箱闲置自动上锁：解锁后无操作达到设置时长，清空会话密码并通知 Key 管理页同步上锁 ----
  useEffect(() => {
    const mins = state.settings.autoLockMinutes ?? 0
    if (!sessionPwd || !mins) return
    const lock = () => {
      lockSession()
      window.dispatchEvent(new Event('acm-autolock'))
      notify(t('保险箱已自动上锁（闲置 {mins} 分钟）', { mins }))
    }
    let timer = window.setTimeout(lock, mins * 60_000)
    const reset = () => { window.clearTimeout(timer); timer = window.setTimeout(lock, mins * 60_000) }
    window.addEventListener('pointerdown', reset, { passive: true })
    window.addEventListener('keydown', reset)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pointerdown', reset)
      window.removeEventListener('keydown', reset)
    }
  }, [sessionPwd, state.settings.autoLockMinutes, notify, lockSession])

  // ---- 余额自动巡检：保险箱解锁后（sessionPwd 就绪）静默刷新可查余额平台的官方余额 ----
  // 间隔由设置 → 通用 →「余额自动刷新间隔」决定（本机偏好，默认 6 小时，可关）；
  // 解锁时先按节流检查一次，之后每分钟看一眼是否到期，到期就再巡检一轮——
  // App 长开着也能周期刷新。失败静默，不打扰；无总额度的结果不落快照。
  const balancePatrolRunningRef = useRef(false)
  useEffect(() => {
    if (!sessionPwd) return
    const runPatrol = async () => {
      if (balancePatrolRunningRef.current) return
      const hours = loadPatrolHours()
      const last = Number(localStorage.getItem(PATROL_AT_KEY) ?? 0)
      if (!patrolDue(Date.now(), hours, last)) return
      balancePatrolRunningRef.current = true
      localStorage.setItem(PATROL_AT_KEY, String(Date.now()))
      try {
        await refreshAllBalances(stateRef.current.accounts, sessionPwd, (accountId, r) =>
          setState(s => upsertQuota(s, { accountId, used: r.used, total: r.total!, unit: r.unit, source: 'api' })))
      } finally { balancePatrolRunningRef.current = false }
    }
    void runPatrol()
    const t = window.setInterval(() => { void runPatrol() }, 60 * 1000)
    return () => window.clearInterval(t)
  }, [sessionPwd])

  // ---- 自动签到（v0.1.362；v0.1.372 起锁定也能签；v0.1.421 修解锁触发与指纹副本）：本机开关打开后每天静默签一次 ----
  // 启动/解锁时先查一次（effect 依赖 sessionPwd，解锁会立即重跑一次 tick；v0.1.421 前依赖只有
  // [notify]，解锁后得等下一个 30 分钟 tick），之后每 30 分钟看一眼（覆盖跨午夜常驻）；结果留痕，迷你窗可直接看到。
  // 密码来源见 resolveAutoCheckinPassword：已解锁用会话密码；锁定中用指纹解锁留下的本机副本
  // （`||` 而非 `??`——锁定时会话密码是 ''，`??` 不会落到副本；仅开过指纹解锁的设备才有，
  // 且读取不弹验证框；没开指纹的设备锁定中跳过、解锁后补签）。
  const autoCheckinRunningRef = useRef(false)
  const sessionPwdRef = useRef(sessionPwd)
  sessionPwdRef.current = sessionPwd
  useEffect(() => {
    const tick = async () => {
      if (autoCheckinRunningRef.current) return
      autoCheckinRunningRef.current = true
      try {
        await autoCheckinTick(sessionPwdRef.current, notify)
        // v0.1.611 积分自动化调度：同 tick 补跑已到时点的已开启项（默认全关，无开启即空转）
        await pointsAutoTick(resolveAutoCheckinPassword(sessionPwdRef.current) ?? undefined, notify).catch(() => [])
      } catch { /* 静默：失败原因会在迷你窗/签到页手动刷新时呈现 */ }
      finally { autoCheckinRunningRef.current = false }
    }
    void tick()
    const t = window.setInterval(() => { void tick() }, 60 * 1000)
    return () => window.clearInterval(t)
  }, [notify, sessionPwd])

  // ---- Marvis 登录态保活（v0.1.665）：微信 access token 只有 2 小时，凌晨登录、
  // App 闲置到晚上没人续期，refresh token 跟着死透只能重登。App 运行期间（含桌面
  // 菜单栏常驻）每分钟检查一轮，到期账号提前续期；不需要解锁（凭据设备密钥加密）。
  // App 完全关闭期间无法保活，启动时立即补一轮。 ----
  useEffect(() => {
    // 674：保活必须等文件层 hydrate 完成再跑，否则读到 localStorage 旧镜像里的
    // 旧 refresh token 去续期，终态误标失效并把旧名单写回去（Marvis/AutoClaw 同病）。
    // AutoClaw 674 新增保活（此前无保活，闲置过期三账号一起误报）。
    const run = () => {
      void hydrateLocalStore()
        .then(() => Promise.allSettled([marvisKeepaliveTick(), autoclawKeepaliveTick()]))
        .catch(() => undefined)
    }
    run()
    const t = window.setInterval(run, 60 * 1000)
    return () => window.clearInterval(t)
  }, [])

  // ---- v0.1.486 本机长期解锁（桌面托管 v0.1.525 改本机文件副本）：启动时若
  // 「保持解锁」开且托管副本里有能通过保险箱校验的主密码，静默恢复 Key 使用
  // 能力（记 auto 态）。失败静默回落手动
  // 解锁，不报错不弹框；用户已先手动解锁时不覆盖其 manual 态。自动解锁同样会
  // 触发下方 470 凭据迁移 effect（它依赖 sessionPwd），待迁项可静默迁完。 ----
  const autoUnlockTriedRef = useRef(false)
  useEffect(() => {
    if (autoUnlockTriedRef.current) return
    autoUnlockTriedRef.current = true
    void (async () => {
      const pwd = await tryKeychainAutoUnlock()
      if (pwd && !sessionPwdRef.current) {
        setSessionPwd(pwd)
        setUnlockKind('auto')
      }
    })()
  }, [])

  // ---- v0.1.486：手动解锁成功后，按「保持解锁」开关把主密码写入本机托管副本
  // （含改主密码后 sessionPwd 变为新密码的情况，副本随之换新）。auto 态不重复写。 ----
  useEffect(() => {
    if (!sessionPwd || unlockKind !== 'manual') return
    if (!keepUnlockedEnabled() || !keychainAvailable()) return
    void keychainStoreMasterPassword(sessionPwd)
  }, [sessionPwd, unlockKind])

  // ---- v0.1.470：一次性迁移——每次成功解锁后，把仍为主密码加密的运营凭据
  // （Epic/签到/邮箱/账号池/TMDB）静默换成设备本地密钥加密；迁完这些功能不再
  // 需要解锁。API Key 本身不在迁移范围，仍由主密码加密、照常云同步。 ----
  useEffect(() => {
    if (!sessionPwd) return
    void migrateAllOperationalCreds(sessionPwd).catch(() => { /* 失败不打扰：功能用到旧凭据时会以「一次性迁移」名义再请解锁 */ })
  }, [sessionPwd])

  // ---- v0.1.569：保险箱 PBKDF2 迭代升级（210k → 600k）——任一路径解锁成功后，
  // 若校验记录次数低于目标，按改主密码同款把全部账户密文用 600k 密钥重加密后
  // 才重写校验记录（盐与密码不变，用户无感）。升级失败不打扰：保险箱仍以旧
  // 次数正常工作，下次解锁再试（进行中守卫防并发，失败后清守卫）。 ----
  const iterUpgradeBusyRef = useRef(false)
  useEffect(() => {
    if (!sessionPwd) return
    if (iterUpgradeBusyRef.current) return
    if (!vaultNeedsIterationUpgrade()) return
    iterUpgradeBusyRef.current = true
    void (async () => {
      try {
        const keyAccounts = stateRef.current.accounts.filter(a => a.encryptedKey)
        const renewed = await upgradeVaultIterations(sessionPwd, keyAccounts.map(a => a.encryptedKey!))
        renewed.forEach((cipher, i) => {
          setState(s => ({ ...s, accounts: s.accounts.map(a => a.id === keyAccounts[i].id ? { ...a, encryptedKey: cipher } : a) }))
        })
      } catch { /* 失败不打扰：下次解锁再试 */ }
      finally { iterUpgradeBusyRef.current = false }
    })()
  }, [sessionPwd])

  // ---- 免费游戏定时巡查（v0.1.384；v0.1.421 起解锁也触发；v0.1.502 改为只刷新不领取）----
  // Epic 接口自动领取三条路全堵是定案，定时器不再逐款撞死路线写失败记录：只拉最新
  // 免费列表 + 同步库房已购状态（浏览器/客户端领过的自动显示已入库）。接口领取只在
  // 手动入口（Epic 页立即检查 / 立即领取）。启动/解锁时先看一眼（effect 依赖
  // sessionPwd，解锁会立即重跑一次 tick），之后每 30 分钟看一眼（覆盖跨周四 23:00
  // 换新）。刷新不需要密码：授权已迁本地加密（v0.1.470），旧授权未迁移时库房同步
  // 会静默跳过、列表照常刷新。
  const autoFgRunningRef = useRef(false)
  useEffect(() => {
    const tick = async () => {
      if (autoFgRunningRef.current) return
      if (!freeGamesCheckDue()) return
      const pwd = resolveAutoCheckinPassword(sessionPwdRef.current) ?? undefined
      autoFgRunningRef.current = true
      try {
        const res = await runFreeGamesAutoRefresh(pwd)
        if (sessionPwdRef.current && (res.already.length || res.errors.length)) {
          notify(`免费游戏巡查：${summarizeCheckResult(res)}`)
        }
      } catch { /* 静默：巡查失败不打扰，下次 tick 再试 */ }
      finally { autoFgRunningRef.current = false }
    }
    void tick()
    const t = window.setInterval(() => { void tick() }, 60 * 1000)
    return () => window.clearInterval(t)
  }, [notify, sessionPwd])

  // ---- 全局刷新（v0.1.302）：Key 管理 / 额度看板 / 用量费用三页的「刷新」按钮共用 ----
  // 立即全量拉一遍可查余额平台的官方余额并落快照，同时重置自动巡检计时。
  const [globalRefreshing, setGlobalRefreshing] = useState(false)
  const globalRefreshRef = useRef(false)
  const doGlobalRefresh = async (): Promise<{ supported: number; updated: number; failed: number } | null> => {
    if (globalRefreshRef.current) return null
    if (!sessionPwd) { notify(t('请先解锁保险箱后再刷新（余额需要解密 Key 才能查询）')); return null }
    globalRefreshRef.current = true
    setGlobalRefreshing(true)
    try {
      const res = await refreshAllBalances(stateRef.current.accounts, sessionPwd, (accountId, r) =>
        setState(s => upsertQuota(s, { accountId, used: r.used, total: r.total!, unit: r.unit, source: 'api' })))
      try { localStorage.setItem(PATROL_AT_KEY, String(Date.now())) } catch { /* ignore */ }
      if (res.supported === 0) notify(t('没有可自动刷新余额的账户（仅 DeepSeek、Kimi、硅基流动、OpenRouter、Inferbase 支持）'))
      else if (res.failed === 0) notify(t('已刷新全部余额：{n} 个账户已更新', { n: res.updated }))
      else notify(t('刷新完成：{ok} 个已更新，{fail} 个失败', { ok: res.updated, fail: res.failed }))
      return res
    } finally {
      globalRefreshRef.current = false
      setGlobalRefreshing(false)
    }
  }

  // ---- 菜单栏迷你窗「刷新余额」（v0.1.587）：迷你窗没有保险箱会话，经 Tauri 事件
  // 请主窗口代刷；结果写回本机键，迷你窗靠 storage 事件读到并如实回显（含未解锁） ----
  const doGlobalRefreshRef = useRef(doGlobalRefresh)
  doGlobalRefreshRef.current = doGlobalRefresh
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return
    let unlisten: (() => void) | undefined
    void (async () => {
      const { listen } = await import('@tauri-apps/api/event')
      unlisten = await listen('acm-refresh-balances', () => {
        const writeResult = (ok: boolean, message: string) => {
          try { localStorage.setItem('acm.mini.refreshResult.v1', JSON.stringify({ at: Date.now(), ok, message })) } catch { /* ignore */ }
        }
        if (!sessionPwdRef.current) { writeResult(false, '保险箱未解锁，请打开主窗口解锁后再刷新'); return }
        void doGlobalRefreshRef.current().then(res => {
          if (!res) { writeResult(false, '刷新未执行，请打开主窗口重试'); return }
          if (res.supported === 0) writeResult(false, '没有可自动刷新余额的账户')
          else if (res.failed === 0) writeResult(true, `已刷新 ${res.updated} 个账户`)
          else writeResult(res.updated > 0, `已更新 ${res.updated} 个，${res.failed} 个失败`)
        }).catch(() => writeResult(false, '刷新失败，请打开主窗口重试'))
      })
    })()
    return () => { unlisten?.() }
  }, [])

  // ---- 系统通知提醒引擎：启动时 + 每 15 分钟评估一次，去重后发送 ----
  const notifyPrefs = notifyPrefsOf(state.settings)
  useEffect(() => {
    if (!notifyPrefs.enabled) return
    let cancelled = false
    const run = async () => {
      const perm = await getNotificationPermission()
      if (cancelled || perm !== 'granted') return
      const events = buildReminders({
        now: new Date(),
        prefs: notifyPrefs,
        pendingCheckins: [],
        expiring: views
          .filter((v) => v.daysUntilReset != null && v.daysUntilReset >= 0 && v.daysUntilReset <= state.settings.alertDays)
          .map((v) => ({ accountId: v.account.id, name: v.account.label || v.provider?.name || '账户', days: v.daysUntilReset as number })),
        forecastAlerts: views
          .filter((v) => v.forecast && (v.forecast.level === 'exhausted' || v.forecast.level === 'critical' || (v.forecast.level === 'warning' && (v.forecast.daysLeft ?? 99) <= state.settings.alertDays)))
          .map((v) => ({ accountId: v.account.id, name: v.account.label || v.provider?.name || '账户', daysLeft: v.forecast?.daysLeft ?? 0 })),
        monthCost,
        monthlyBudget: state.settings.monthlyBudget,
        lowBalances: views
          .filter((v) => v.quota?.unit === 'currency' && (v.quota.total - v.quota.used) >= 0 && (v.quota.total - v.quota.used) < (state.settings.lowBalanceThreshold ?? 10))
          .map((v) => ({ accountId: v.account.id, name: v.account.label || v.provider?.name || '账户', remaining: (v.quota!.total - v.quota!.used), symbol: '¥' })),
        spendAnomalies: detectSpendAnomalies(state, todayISO()).map((sa) => {
          const acc = state.accounts.find((a) => a.id === sa.accountId)
          return { ...sa, name: acc?.label || (acc ? PROVIDER_MAP[acc.providerId]?.name : undefined) || '账户' }
        }),
        providerBudgets: Object.entries(state.settings.providerBudgets ?? {})
          .filter(([, b]) => b > 0)
          .map(([providerId, budget]) => ({
            providerId,
            name: PROVIDER_MAP[providerId]?.shortName ?? providerId,
            cost: state.usage
              .filter((u) => u.date.startsWith(todayISO().slice(0, 7)) && state.accounts.find((a) => a.id === u.accountId)?.providerId === providerId)
              .reduce((s, u) => s + u.estimatedCost, 0),
            budget,
          })),
        monthlyReportSummary: (() => {
          const lastMonth = prevMonthKey(todayISO().slice(0, 7))
          const rep = buildMonthlyReport(state, lastMonth)
          return { month: lastMonth, totalCost: rep.totalCost, recordCount: rep.recordCount, topPlatform: rep.byPlatform[0]?.name, deltaPct: rep.costDeltaPct }
        })(),
        subscriptionRenewals: summarizeSubscriptions(state).rows
          .filter((r) => r.daysLeft <= (state.settings.alertDays || 7))
          .map((r) => ({ accountId: r.accountId, name: r.label, days: r.daysLeft, renewAt: r.nextRenewAt })),
        accountBudgets: Object.entries(state.settings.accountBudgets ?? {})
          .filter(([, b]) => b > 0)
          .map(([accountId, budget]) => {
            const acc = state.accounts.find((a) => a.id === accountId)
            return {
              accountId,
              name: acc?.label || (acc ? PROVIDER_MAP[acc.providerId]?.shortName : undefined) || '账户',
              cost: state.usage
                .filter((u) => u.date.startsWith(todayISO().slice(0, 7)) && u.accountId === accountId)
                .reduce((s, u) => s + u.estimatedCost, 0),
              budget,
            }
          }),
      })
      const fresh = filterUnsent(events).slice(0, 3)
      for (const e of fresh) { if (!cancelled) await showNotification(e.title, e.body, e.id) }
      if (fresh.length && !cancelled) markSent(fresh)
    }
    void run()
    const t = window.setInterval(run, 15 * 60 * 1000)
    return () => { cancelled = true; window.clearInterval(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state])

  // 安卓端：把额度摘要同步给桌面小组件（原生小组件读 Preferences 渲染）
  useEffect(() => { if (isNativeApp() && !getStateCorruption()) syncWidgetData(state) }, [state]) // 706 损坏期间空状态不覆盖小组件数据

  // 安卓端：同步每日签到定时通知（App 关闭也能提醒）
  useEffect(() => {
    if (notifyPrefs.enabled && notifyPrefs.checkin) {
      const [h, m] = notifyPrefs.checkinTime.split(':').map((x) => Number(x) || 0)
      void scheduleDailyCheckin(h, m)
    } else {
      void cancelDailyCheckin()
    }
  }, [notifyPrefs.enabled, notifyPrefs.checkin, notifyPrefs.checkinTime])

  const tabs: Array<{ id: Tab; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'ai', label: 'AI 助手', icon: Sparkles },
    { id: 'dashboard', label: '额度看板', icon: LayoutDashboard },
    { id: 'keys', label: 'API Key 管理', icon: KeyRound },
    { id: 'usage', label: '用量与费用', icon: BarChart3 },
    { id: 'calendar', label: '额度日历', icon: CalendarDays },
    { id: 'voice', label: '语音配置', icon: Volume2 },
    { id: 'workshop', label: 'AI 工坊', icon: Wrench },
    { id: 'agents', label: 'Agent 工作台', icon: Bot },
    { id: 'plugins', label: '插件', icon: Puzzle },
    { id: 'settings', label: '设置', icon: Settings },
  ]

  // 侧栏分组（仅布局层：不改变任何 tab id / 路由 / 数据逻辑）
  const navGroups: Array<{ label: string; ids: Tab[] }> = [
    // v0.1.334 Ethan 定案：原「概览」组删除；「AI 创作」置顶，内含 AI 助手与 AI 工坊；额度看板在资产管理
    { label: 'AI 创作', ids: ['ai', 'workshop', 'agents'] },
    { label: '资产管理', ids: ['dashboard', 'keys', 'usage', 'calendar'] },
    { label: '系统', ids: ['voice', 'plugins', 'settings'] },
  ]

  // 移动端底部导航：只保留 5 个高频入口，AI 置于正中，其余从抽屉进入（原 10 个太挤）
  const bottomTabs: Tab[] = ['dashboard', 'workshop', 'ai', 'keys', 'settings']
  const shortLabel: Record<Tab, string> = {
    ai: 'AI', dashboard: '看板', checkin: '积分', remotedesktop: '桌面', githubrank: '排行', skilllib: 'Skill', 'chat-translate': '对话翻译',     'local-image': '本地图像', 'local-video': '本地视频',
    keys: '密钥', usage: '用量', calendar: '日历', report: '报告', voice: '语音', settings: '设置', plugins: '插件', workshop: '工坊', agents: 'Agent', more: '更多',
  }

  // ---- 全局搜索（Cmd/Ctrl+K） ----
  const [paletteOpen, setPaletteOpen] = useState(false)
  useOverlayRegistration('command-palette', paletteOpen, () => setPaletteOpen(false))
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); setPaletteOpen(v => !v) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const paletteItems: PaletteItem[] = useMemo(() => {
    const pages: PaletteItem[] = tabs.map(tabDef => ({ id: `page-${tabDef.id}`, group: t('页面'), title: t(tabDef.label), keywords: tabDef.id, run: () => openTab(tabDef.id) }))
    pages.push({ id: 'page-report', group: t('页面'), title: t('月度报告'), keywords: 'report month 月度 报告 汇总', run: () => openTab('report') })
    const actions: PaletteItem[] = [
      { id: 'act-add', group: t('操作'), title: t('添加账户'), keywords: 'add account new 添加 账户 新建 key', run: () => setAddOpen(true) },
    ]
    const accounts: PaletteItem[] = state.accounts.map(a => ({
      id: `acc-${a.id}`, group: t('账户'),
      title: a.label || PROVIDER_MAP[a.providerId]?.name || a.providerId,
      hint: PROVIDER_MAP[a.providerId]?.shortName,
      keywords: `${a.providerId} ${a.note ?? ''}`,
      run: () => openTab('keys'),
    }))
    return [...pages, ...actions, ...accounts]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.accounts])

  // ---- 审计日志快捷写入 ----
  const audit = useCallback((action: string, detail?: string) => {
    setState(s => appendAudit(s, makeAuditEntry(action, detail)))
  }, [])

  // 手机端侧栏：与桌面端使用同一分组顺序；手机客户端不含文档问答（无本机服务）
  const drawerTabs: Tab[] = (['ai', 'dashboard', 'workshop', 'agents', 'keys', 'usage', 'calendar', 'voice', 'plugins', 'settings'] as Tab[])

  // 界面风格：经典（默认，极简留白）/ 液态玻璃（uiStyle==='liquid' 时挂 liquid-ui，
  // 材质覆盖在 liquid-global.css 最后一层；claude-ui 仍作基础设计系统保留）
  const liquidUi = state.settings.uiStyle === 'liquid'
  const motionOn = state.settings.uiMotion !== false
  const shellClass = [
    'app-shell',
    isPhone ? 'phone-shell' : '',
    'claude-ui',
    liquidUi ? 'liquid-ui' : '',
    motionOn ? 'motion-ui' : 'no-motion',
    sidebarVisible ? '' : 'sidebar-collapsed',
    // v0.1.547：手机端底部导航常驻，has-bottom-nav（内容底部留白）不再依赖开关
    // v0.1.564：键盘弹起、底栏隐藏期间一并撤掉底部留白，输入区拿回全高
    (state.settings.showBottomNav || isPhone) && !kbNavHidden && !screenFsHidden ? 'has-bottom-nav' : '',
    sidebarVisible && closedNavGroups.length > 0 ? 'nav-any-closed' : '',
  ].filter(Boolean).join(' ')

  return (
    <div className={shellClass}>
      {/* v0.1.595：WebGL 全屏折射画布停挂（WKWebView 滚动/拖动与 DOM 错帧双影嫌疑层，彻底停挂验证因果；小控件 rim 改 CSS 高光描边） */}
      {/* v0.1.493：自绘标题栏条已整条删除（见上方 isPhone 处注释），页面整体上移；
          桌面全局搜索按钮在侧边栏顶部标题行右端（下方 brand 行内），手机壳保持 481 形态。 */}
      {/* v0.1.547：手机端不再渲染侧边栏/抽屉——导航全部由底部五格承接，
          「侧栏藏起来找不回」的死状态结构性消除；aside 只剩桌面形态 */}
      {!isPhone && (
      <aside className="sidebar">
        <div className="brand">
          {isPhone ? (
            <>
              <div className="brand-mark"><img src="./pwa-512.png" alt={t('AI 魔方')} className="app-mark-img" /></div>
              <div className="brand-text">
                <div className="brand-name">{t('AI 魔方')}</div>
                <div className="brand-sub">AI CREDIT MANAGER</div>
              </div>
              <button className="icon-btn sidebar-toggle" onClick={() => setSidebarVisible(false)} title={t('关闭菜单')}><X size={19} /></button>
            </>
          ) : sidebarVisible ? (
            <>
              {/* v0.1.493：桌面展开态顶部只留「AI 魔方」文字标题（去掉品牌大图标块），
                  右端是全局搜索按钮（原折叠按钮的位置；折叠改走底部卡菜单） */}
              <div className="brand-text">
                <div className="brand-name">{t('AI 魔方')}</div>
              </div>
              <button className="icon-btn sidebar-search-btn" onClick={() => setPaletteOpen(true)} title={`${t('搜索页面 / 账户 / 工具')} (⌘K)`} aria-label={t('搜索页面 / 账户 / 工具')}>
                <Search size={17} />
              </button>
            </>
          ) : (
            <>
              {/* v0.1.493：桌面折叠态（图标栏）顶部显示 App 方块图标，其下是搜索图标按钮 */}
              <div className="brand-mark"><img src="./pwa-512.png" alt={t('AI 魔方')} className="app-mark-img" /></div>
              <button className="icon-btn sidebar-search-btn" onClick={() => setPaletteOpen(true)} title={`${t('搜索页面 / 账户 / 工具')} (⌘K)`} aria-label={t('搜索页面 / 账户 / 工具')}>
                <Search size={17} />
              </button>
            </>
          )}
        </div>
        <nav className="nav" aria-label={t('主导航')}>
          {navGroups.map((group) => {
            // v0.1.493：桌面端导航删「设置」项（设置只走底部卡弹出菜单，系统组只剩语音/插件）；
            // 手机壳导航与设置入口保持不动。
            const visibleIds = group.ids.filter((id) => (isPhone ? drawerTabs : tabs.map((t) => t.id)).includes(id) && (isPhone || id !== 'settings'))
            if (!visibleIds.length) return null
            const groupClosed = sidebarVisible && closedNavGroups.includes(group.label)
            return (
              <div className="nav-group" key={group.label || 'top'}>
                {group.label !== '' && (
                  <div className="nav-group-label collapsible" onClick={() => toggleNavGroup(group.label)} title={groupClosed ? t('展开分组') : t('收起分组')}>
                    <span>{t(group.label)}</span>
                    {groupClosed && <span className="nav-group-count">{visibleIds.length}</span>}
                    <ChevronDown size={12} className={`nav-group-chevron ${groupClosed ? '' : 'open'}`} />
                  </div>
                )}
                {!groupClosed && visibleIds.map((id) => {
                  const tabDef = tabs.find((x) => x.id === id)!
                  const Icon = tabDef.icon
                  const badge = id === 'dashboard' && runningOut.length > 0 ? runningOut.length : id === 'checkin' && checkinBadgeCount > 0 ? checkinBadgeCount : null
                  return (
                    <Fragment key={tabDef.id}>
                      <button className={`nav-item ${tab === tabDef.id ? 'active' : ''}`}
                        onClick={() => openTab(tabDef.id)} title={t(tabDef.label)}>
                        <span className="nav-item-icon"><Icon size={17} /></span>
                        <span className="nav-item-label">{t(tabDef.label)}</span>
                        {badge ? <span className="badge nav-badge">{badge}</span> : null}
                      </button>
                      {id === 'ai' && sidebarVisible && (
                        <SidebarHistory open={historyOpen} onToggle={() => setHistoryOpen(v => !v)} onNavigate={() => openTab('ai')} />
                      )}
                    </Fragment>
                  )
                })}
              </div>
            )
          })}
        </nav>
        {isPhone ? (
          <>
            {/* 手机壳底部保持原样：同步状态条（点=登录/重试同步）+ 本地优先脚注 */}
            <button
              className="sync-status-bar"
              onClick={() => {
                if (!cubeUser) { setCubeLoginOpen(true); return }
                if (!altSyncing) void runAltSync(true)
              }}
              title={!cubeUser ? t('登录后开启云同步') : altSyncError ? t('同步失败：{err}，点击重试', { err: altSyncError }) : t('点击立即同步')}
            >
              <span className={`status-dot ${!cubeUser ? 'off' : altSyncing ? 'busy' : altSyncError ? 'err' : 'ok'}`} />
              <div className="sync-status-text">
                <b>{!cubeUser ? t('本地模式') : altSyncing ? t('同步中…') : altSyncError ? t('同步失败') : t('已云同步')}</b>
                <span>{!cubeUser
                  ? t('未登录云同步 · 点此登录')
                  : altSyncing
                    ? cubeUser.email
                    : altSyncError
                      ? t('点此重试')
                      : t('最近 {time} · 点此刷新', { time: syncTimeText(altLastSyncAt) })}</span>
              </div>
              <span className="sync-status-icon">{!cubeUser ? <CloudOff size={16} /> : altSyncError ? <AlertTriangle size={16} /> : <Cloud size={16} />}</span>
            </button>
            <div className="sidebar-foot">
              <div className="sidebar-status">
                <span className="status-dot" />
                <div><b>{t('本地优先')}</b><span>{t('数据只保存在此设备')}</span></div>
              </div>
              <div className="compliance">
                {t('仅只读官方接口 · 签到跳转官方页本人操作')}
              </div>
            </div>
          </>
        ) : (
          /* v0.1.493 桌面底部（MangoDisk 式）：状态卡只以 App 图标开头（无状态圆点），
             点击不再直接登录，而是向上弹出菜单（账户项承接原点击行为；474 的独立
             更新行删除，状态并入菜单项与卡上红点）。
             v0.1.494 卡面再简化（Ethan 圈注）：只剩 App 图标 + 一个模式状态词——
             未登录云同步显示「本地」、已登录显示「云端」；副文案整行删除，
             同步中/失败/最近同步等细节只在弹出菜单的账户项里看 */
          <div className="sidebar-bottom">
            <button
              ref={sideCardRef}
              type="button"
              className="side-card"
              aria-haspopup="menu"
              aria-expanded={sideMenuOpen}
              aria-label={!cubeUser ? t('本地') : t('云端')}
              onClick={toggleSideMenu}
            >
              <span className="side-card-mark"><img src="./pwa-512.png" alt="" className="app-mark-img" /></span>
              {sidebarVisible && (
                <span className="side-card-text">
                  <b>{!cubeUser ? t('本地') : t('云端')}</b>
                </span>
              )}
              {sidebarVisible && sidebarUpdateHasDot(autoUpd) && <span className="side-card-dot" />}
              {sidebarVisible && <ChevronUp size={15} className={`side-card-chev${sideMenuOpen ? ' open' : ''}`} />}
              {!sidebarVisible && sidebarUpdateHasDot(autoUpd) && <span className="side-card-dot rail" />}
            </button>
            {sideMenuOpen && createPortal(
              <>
                <div className="side-menu-scrim" onClick={() => setSideMenuOpen(false)} />
                <div className="side-menu" role="menu" style={{ left: sideMenuPos.left, bottom: sideMenuPos.bottom }}>
                  <button
                    type="button"
                    className="side-menu-item side-menu-account"
                    role="menuitem"
                    onClick={() => {
                      setSideMenuOpen(false)
                      if (!cubeUser) { setCubeLoginOpen(true); return }
                      openSettingsAt(SETTINGS_ACCOUNT_TARGET)
                    }}
                  >
                    <span className="side-menu-mark"><img src="./pwa-512.png" alt="" className="app-mark-img" /></span>
                    <span className="side-menu-text">
                      <b>{!cubeUser ? t('登录云同步') : cubeUser.email}</b>
                      <span>{!cubeUser
                        ? t('未登录云同步 · 点此登录')
                        : altSyncing
                          ? t('同步中…')
                          : altSyncError
                            ? t('同步失败')
                            : t('最近 {time} · 点此刷新', { time: syncTimeText(altLastSyncAt) })}</span>
                    </span>
                  </button>
                  <div className="side-menu-sep" />
                  {sidebarMenuItems(autoUpd, { isDesktop: isDesktopApp() }).map((item) => {
                    if (item.id === 'update') {
                      return (
                        <button
                          key="update"
                          type="button"
                          className="side-menu-item"
                          role="menuitem"
                          title={autoUpd.kind === 'deferred'
                            ? t('已安排在关闭窗口时自动安装')
                            : autoUpd.kind === 'available' || autoUpd.kind === 'ready'
                              ? t('更新到 v{ver}', { ver: autoUpd.version })
                              : t('检查更新 · 当前 v{ver}', { ver: APP_VERSION })}
                          onClick={() => {
                            setSideMenuOpen(false)
                            if (autoUpd.kind === 'ready' || autoUpd.kind === 'deferred') reopenUpdatePrompt()
                            else setUpdateOpen(true)
                          }}
                        >
                          {item.busy ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />}
                          <span className="side-menu-label">
                            {autoUpd.kind === 'idle' && t('检查更新 · 当前 v{ver}', { ver: APP_VERSION })}
                            {(autoUpd.kind === 'available' || autoUpd.kind === 'ready' || autoUpd.kind === 'deferred') && t('更新到 v{ver}', { ver: autoUpd.version })}
                            {autoUpd.kind === 'dlError' && t('更新下载失败 · 点此重试')}
                            {autoUpd.kind === 'downloading' && (autoUpd.total
                              ? t('正在下载更新 {pct}%', { pct: Math.min(100, Math.round(autoUpd.downloaded / autoUpd.total * 100)) })
                              : t('正在下载更新…'))}
                            {autoUpd.kind === 'installing' && t('正在安装更新…')}
                          </span>
                          {item.dot && <span className="side-menu-dot" />}
                        </button>
                      )
                    }
                    const conf = {
                      settings: { icon: <Settings size={16} />, label: t('设置'), run: () => { setSettingsNav(null); setSettingsOpen(true) } },
                      audit: { icon: <ClipboardList size={16} />, label: t('操作历史'), run: () => openSettingsAt(SETTINGS_AUDIT_TARGET) },
                      help: { icon: <CircleHelp size={16} />, label: t('帮助与反馈'), run: () => { void openExternal(HELP_FEEDBACK_URL) } },
                      about: { icon: <Info size={16} />, label: t('关于 AI 魔方'), run: () => setAboutOpen(true) },
                      collapse: {
                        icon: sidebarVisible ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />,
                        label: sidebarVisible ? t('收起侧边栏') : t('展开侧边栏'),
                        run: () => toggleSidebar(),
                      },
                    }[item.id as 'settings' | 'audit' | 'help' | 'about' | 'collapse']
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className="side-menu-item"
                        role="menuitem"
                        onClick={() => { setSideMenuOpen(false); conf.run() }}
                      >
                        {conf.icon}
                        <span className="side-menu-label">{conf.label}</span>
                      </button>
                    )
                  })}
                </div>
              </>,
              document.body,
            )}
          </div>
        )}
      </aside>
      )}

      <main className="main">
        <div className={`content ${tab === 'ai' ? 'content-ai' : ''}`}>
          {/* 706 BUG-01/02/03：数据损坏/未保存/设备密钥缺失常驻横幅，
              处理入口常驻可见（隐藏状态必须留找回入口） */}
          {corruption && (
            <div className="banner warn" role="alert">
              <AlertTriangle size={15} />
              <span style={{ flex: 1 }}>{t('本机数据已损坏，自动保存已暂停，原始数据未被覆盖')}</span>
              <button className="btn sm" onClick={() => setCorruptModalOpen(true)}>{t('处理')}</button>
            </div>
          )}
          {!corruption && saveIssue && (
            <div className="banner warn" role="alert">
              <AlertTriangle size={15} />
              <span style={{ flex: 1 }}>{t(saveIssue.message)}</span>
              <button className="btn sm" onClick={() => {
                if (saveState(stateRef.current)) notify(t('已保存'))
                else notify(getStateSaveIssue()?.message ?? t('保存失败'), 'err')
              }}>{t('重试保存')}</button>
            </div>
          )}
          {deviceKeyMissing && (
            <div className="banner warn" role="alert">
              <AlertTriangle size={15} />
              <span style={{ flex: 1 }}>{t('设备密钥缺失，存量登录凭据无法解密，需要重新登录各账号')}</span>
              {resetKeyConfirm ? (
                <>
                  <button className="btn sm danger" onClick={() => void resetDeviceKeyConfirmed()}>{t('确认重置并重新登录')}</button>
                  <button className="btn sm ghost" onClick={() => setResetKeyConfirm(false)}>{t('取消')}</button>
                </>
              ) : (
                <button className="btn sm" onClick={() => setResetKeyConfirm(true)}>{t('重置设备密钥')}</button>
              )}
            </div>
          )}
          <Suspense fallback={<div className="view-skeleton" aria-label={t('加载中…')}><div className="skel-bar w40" /><div className="skel-bar w80" /><div className="skel-bar w65" /><div className="skel-bar w80" /></div>}>
          {tab === 'ai' && <AIView notify={notify} accounts={state.accounts} settings={state.settings} serviceController={isPhone ? undefined : serviceController} prompts={state.prompts ?? []} onPromptsChange={(prompts) => setState(s => ({ ...s, prompts }))}
            phoneShell={isPhone}
            phoneSync={isPhone ? {
              text: !cubeUser ? t('未登录云同步 · 点此登录') : altSyncing ? t('同步中…') : altSyncError ? t('同步失败') : t('已云同步'),
              dot: !cubeUser ? 'off' : altSyncing ? 'busy' : altSyncError ? 'err' : 'ok',
              onClick: () => { if (!cubeUser) { setCubeLoginOpen(true); return } if (!altSyncing) void runAltSync(true) },
            } : undefined}
            onQuickAction={isPhone ? (a) => { if (a === 'usage') openTab('usage'); else openTab('checkin') } : undefined}
          />}
          {tab === 'more' && isPhone && <PhoneMoreView
            onOpenTab={(id) => openTab(id)}
            onOpenSettings={() => openTab('settings')}
            checkinBadge={checkinBadgeCount}
            cloud={{
              dot: !cubeUser ? 'off' : altSyncing ? 'busy' : altSyncError ? 'err' : 'ok',
              title: !cubeUser ? t('本地模式') : altSyncing ? t('同步中…') : altSyncError ? t('同步失败') : t('已云同步'),
              sub: !cubeUser
                ? t('未登录云同步 · 点此登录')
                : altSyncing
                  ? cubeUser.email
                  : altSyncError
                    ? t('同步失败：{err}，点击重试', { err: altSyncError })
                    : t('最近 {time} · 点此刷新', { time: syncTimeText(altLastSyncAt) }),
              onClick: () => { if (!cubeUser) { setCubeLoginOpen(true); return } if (!altSyncing) void runAltSync(true) },
            }}
          />}
          {tab === 'dashboard' && <>
          {isPhone && <div style={{ marginBottom: 10 }}><button className="btn sm ghost" onClick={() => openTab('more')}><ArrowLeft size={14} /> 返回更多</button></div>}
          {state.accounts.length === 0 && !onboardingOff && <div className="onboarding-card">
            <button className="onboarding-close" onClick={() => { try { localStorage.setItem('acm.onboarding.dismissed', '1') } catch { /* 忽略 */ } setOnboardingOff(true) }} title={t('不再显示')}><X size={15} /></button>
            <h3>{t('三步上手 AI 魔方')}</h3>
            <div className="onboarding-steps">
              <div className="onboarding-step">
                <b>{t('1 · 添加账户')}</b>
                <span>{t('把你在用的 AI 平台账户（DeepSeek、Kimi、智谱等）加进来。')}</span>
                <button className="btn sm primary" onClick={() => setAddOpen(true)}><Plus size={14} /> {t('添加账户')}</button>
              </div>
              <div className="onboarding-step">
                <b>{t('2 · 录入额度')}</b>
                <span>{t('在账户卡片上点「录入/更新额度」，看板会自动预测到期时间与耗尽风险。')}</span>
              </div>
              <div className="onboarding-step">
                <b>{t('3 · 开提醒与同步')}</b>
                <span>{t('开启签到/到期提醒，登录云同步后手机与电脑自动对齐。')}</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button className="btn sm" onClick={() => setSettingsOpen(true)}>{t('开启提醒')}</button>
                  <button className="btn sm" onClick={() => setCubeLoginOpen(true)}>{t('登录同步')}</button>
                </div>
              </div>
            </div>
          </div>}
          <section className="bento-grid bento-grid-solo" aria-label={t('概览')}>
            <div className="bento-tile bento-main">
              <div className="bento-label">{t('资源总估值 · {n} 个账户', { n: state.accounts.length })}</div>
              <div className="bento-big">¥{portfolioValue.toFixed(0)}</div>
              <div className="bento-sub">{t('本月已用 ¥{used} / 预算 ¥{budget}', { used: monthCost.toFixed(2), budget: state.settings.monthlyBudget ?? 0 })}<br />{t('单价可在用量页校准')}</div>
              <button className="btn bento-cta" onClick={() => setAddOpen(true)}><Plus size={15} /> {t('添加账户')}</button>
            </div>
          </section>

          <DashboardView views={views} isPhone={isPhone} onRefresh={() => void doGlobalRefresh()} refreshing={globalRefreshing} onAdd={() => setAddOpen(true)} onRemove={(id) => {
            const acc = state.accounts.find(a => a.id === id)
            const doRemove = () => {
              scheduleUndo(stateRef.current, t('账户已移除'))
              setState(s => removeAccount(s, id))
              notify(t('账户「{label}」及关联数据已移除（5 秒内可撤回）', { label: acc?.label ?? '' }))
            }
            // 本地模型删除无需备份（仅存本机、无密钥价值）
            if (acc && isLocalProvider(acc.providerId)) doRemove()
            else requestBackup([id], '删除前必须备份', '确认删除', doRemove)
          }} onRemoveMany={(ids) => {
            const localOnly = ids.every(id => {
              const a = state.accounts.find(x => x.id === id)
              return a && isLocalProvider(a.providerId)
            })
            const doRemove = () => {
              scheduleUndo(stateRef.current, t('已删除 {n} 个账户', { n: ids.length }))
              setState(s => ids.reduce((acc, id) => removeAccount(acc, id), s))
              notify(t('已删除 {n} 个账户（5 秒内可撤回）', { n: ids.length }))
            }
            if (localOnly) doRemove()
            else requestBackup(ids, '删除前必须备份', '确认删除', doRemove)
          }} onEditQuota={(accountId) => setQuotaTarget(accountId)} notify={notify} />

          </>}

          {/* v0.1.609：AI 工具大全整页删除，checkin 页签桌面手机统一真签到中心 */}
          {tab === 'checkin' && (
            <div className="phone-checkin">
              <PoolPointsTool sessionPwd={sessionPwd} notify={notify} onBack={isPhone ? () => openTab('more') : () => openTab('workshop')} backLabel={isPhone ? t('更多') : t('工坊')} onOpenAgents={() => openTab('agents')} onUnlock={unlockSession} initialTab={checkinView ? 'pool' : 'points'} initialView={checkinView} key={checkinView ?? 'home'} />
            </div>
          )}


          {tab === 'remotedesktop' && (
            <div className="phone-checkin">
              <RemoteDesktopTool notify={notify} onBack={() => openTab(isPhone ? 'more' : 'workshop')} />
            </div>
          )}

          {tab === 'githubrank' && (
            <div className="phone-checkin">
              <GithubRankTool notify={notify} onBack={() => openTab(isPhone ? 'more' : 'workshop')} />
            </div>
          )}

          {tab === 'skilllib' && (
            <div className="phone-checkin">
              <SkillLibTool notify={notify} onBack={() => openTab(isPhone ? 'more' : 'workshop')} />
            </div>
          )}

          {tab === 'chat-translate' && <ChatTranslateView accounts={state.accounts} notify={notify} settings={state.settings} serviceController={isPhone ? undefined : serviceController} onBack={() => openWorkshopTool('translate')} />}



          {!isPhone && tab === 'local-image' && <div className="set-content"><button className="btn sm ghost sd-back" onClick={() => openWorkshopTool('image')}><X size={15} /> {t('返回 AI 图像')}</button><LocalImageView notify={notify} serviceController={serviceController} /></div>}

          {!isPhone && tab === 'local-video' && <div className="set-content"><button className="btn sm ghost sd-back" onClick={() => openWorkshopTool('video')}><X size={15} /> {t('返回 AI 视频')}</button><LocalVideoView notify={notify} serviceController={serviceController} /></div>}

          {tab === 'keys' && <KeysView
            state={state} notify={notify} isPhone={isPhone}
            onKeyGroupsChange={(groups) => setState(s => updateSettings(s, { keyGroups: groups }))}
            onSmartPaste={() => setPasteOpen(true)} onAddAccount={() => setAddOpen(true)}
            onRefresh={() => void doGlobalRefresh()} refreshing={globalRefreshing}
            onAudit={audit}
            onImportFile={handleImportFile} onImportText={handleImportText}
            onExport={() => setExportOpen(true)}
            onOpenVault={() => setVaultOpen(true)}
            onQuotaFetched={(accountId, used, total, unit) => {
              setState(s => upsertQuota(s, { accountId, used, total: total ?? used, unit, source: 'api' }))
            }}
            onRemoveKeys={(ids) => {
              audit('删除账户', ids.length === 1 ? (state.accounts.find(a => a.id === ids[0])?.label ?? '账户') : `${ids.length} 个账户`)
              scheduleUndo(stateRef.current, ids.length === 1
                ? t('已删除「{label}」', { label: state.accounts.find(a => a.id === ids[0])?.label ?? t('账户') })
                : t('已删除 {n} 个账户', { n: ids.length }))
              setState(s => ids.reduce((acc, id) => removeAccount(acc, id), s))
              notify(t('已删除 {n} 个账户及关联数据（5 秒内可撤回）', { n: ids.length }))
            }}
            onRequestBackup={(ids, title, confirmLabel, after, backupOnly) => {
              // 本地模型删除跳过备份门禁；真 API Key 保持原流程
              const localOnly = !backupOnly && ids.length > 0 && ids.every(id => {
                const a = state.accounts.find(x => x.id === id)
                return a && isLocalProvider(a.providerId)
              })
              if (localOnly) { after(); return }
              requestBackup(ids, title, confirmLabel, after, backupOnly)
            }}
            onUpdateAccount={(id, patch) => setState(s => updateAccount(s, id, patch))}
            onUnlocked={(pwd) => unlockSession(pwd)}
            stepUpRequired={requiresStepUp(unlockKind)}
            usagePwd={canUseKeyMaterial(unlockKind) ? sessionPwd : ''}
            initialPwd={keyPageInitialPwd}
            bioLabel={bioLabel}
          />}

          {tab === 'calendar' && <CalendarView state={state} />}

          {tab === 'report' && <ReportView state={state} notify={notify} />}

          {tab === 'plugins' && <PluginsView notify={notify} />}

          {tab === 'workshop' && <WorkshopView accounts={state.accounts} sessionPwd={sessionPwd} notify={notify} settings={state.settings} serviceController={isPhone ? undefined : serviceController} onUnlock={unlockSession} openSignal={wsSignal} onOpenTab={(tb) => openTab(tb as Tab)} />}

          {tab === 'agents' && <AgentWorkbench accounts={state.accounts} quotas={state.quotas} sessionPwd={sessionPwd} notify={notify} onUnlocked={unlockSession} onAutoUnlocked={adoptAutoUnlock} onAudit={audit} onOpenAudit={() => openSettingsAt(SETTINGS_AUDIT_TARGET)} />}

          {/* 翻译助手宿主（v0.1.440）：全局快捷键/截图事件在此跑翻译并弹小窗。
              v0.1.473：Alt+E 输入翻译改开置顶输入小窗（宿主直连 Rust），不再
              经 onOpenInput 跳工坊页（旧链在其他应用里按键毫无动静） */}
          <TranslatorHost accounts={state.accounts} sessionPwd={sessionPwd} notify={notify} />

          {tab === 'usage' && <UsageView state={state} notify={notify}
            onRefresh={() => void doGlobalRefresh()} refreshing={globalRefreshing}
            priceAlerts={priceAlerts} priceCheckedAt={priceCheckedAt} checkingPrices={checkingPrices}
            onCheckPrices={() => void runPriceCheck(true, false)}
            onAckPriceAlerts={() => { setPriceAlerts([]); savePriceAlerts([]) }}
            onOpenReport={() => openTab('report')}
            onProviderBudget={(providerId, v) => setState(s => ({ ...s, settings: {
              ...s.settings, providerBudgets: { ...(s.settings.providerBudgets ?? {}), [providerId]: v },
            } }))}
            onAccountBudget={(accountId, v) => setState(s => ({ ...s, settings: {
              ...s.settings, accountBudgets: { ...(s.settings.accountBudgets ?? {}), [accountId]: v },
            } }))}
            onBudget={(v) => setState(s => ({ ...s, settings: { ...s.settings, monthlyBudget: v } }))}
            onPriceChange={(providerId, price) => setState(s => ({ ...s, settings: {
              ...s.settings, unitPrices: { ...s.settings.unitPrices, [providerId]: price },
            } }))}
            onAddUsage={() => setUsageOpen(true)}
            onDeleteUsage={(ids) => setState(s => ({ ...s, usage: s.usage.filter(u => !ids.includes(u.id)) }))}
            onImport={(events) => {
              setState(s => ({ ...s, usage: [
                ...s.usage,
                ...events.map(e => ({ ...e, id: uid('u') })),
              ] }))
              notify(t('已导入 {n} 条用量记录', { n: events.length }))
            }}
          />}

          {tab === 'voice' && <div className="set-content set-content-page">
            <SettingsSection title="语音配置" desc="朗读音色、方言、语速与声音克隆 · 所有配置仅保存在此设备" icon={Volume2} tone="blue">
              <div style={{ padding: '4px 2px 2px' }}><VoiceSettings notify={notify} accounts={state.accounts} sessionPwd={sessionPwd} onUnlock={unlockSession} serviceController={isPhone ? undefined : serviceController} /></div>
            </SettingsSection>
          </div>}

          </Suspense>
        </div>
      </main>

      {/* 设置中心：Claude 风为居中模态弹窗，其他风格仍可经 tab 打开 */}
      {settingsOpen && (() => {
        const node = <SettingsView
          navSignal={settingsNav}
          isPhone={isPhone}
          onClearData={(cats) => {
            const doClear = () => {
              const hasHistory = cats.includes('history')
              const hasArchived = cats.includes('archived')
              if (hasHistory && hasArchived) clearSessionsData('all')
              else if (hasHistory) clearSessionsData('history')
              else if (hasArchived) clearSessionsData('archived')
              setState(s => ({
                ...s,
                accounts: cats.includes('api') ? [] : s.accounts,
                quotas: cats.includes('api') ? [] : s.quotas,
                usage: cats.includes('usage') ? [] : s.usage,
                checkins: cats.includes('calendar') ? [] : s.checkins,
                benefitMarks: cats.includes('calendar') ? [] : s.benefitMarks,
              }))
              notify('所选数据已清空')
            }
            // 勾选了 API 账户与密钥：必须先完成一次备份（备份门禁通过）才执行清空
            if (cats.includes('api') && state.accounts.length > 0) {
              requestBackup(state.accounts.map(a => a.id), '清空 API 账户与密钥前必须备份', '已备份，确认清空', doClear)
            } else doClear()
          }}
          state={state}
          onChange={(patch) => setState(s => updateSettings(s, patch))}
          notify={notify}
          auditEntries={state.audit ?? []}
          onClearAudit={() => { setState(s => ({ ...s, audit: [] })); notify('审计日志已清空') }}
          onImportBackup={(imported) => {
            try { localStorage.setItem('acm.state.pre-import-backup', JSON.stringify(state)) } catch { /* 存不下就忽略，不阻断导入 */ }
            // 界面语言是本机偏好：导入备份不覆盖本机值。网关令牌 707 起
            // 加密存本机专用键、不在状态里，导入不触碰、旧备份带入的
            // 明文令牌字段直接剔除
            setState({ ...imported, settings: { ...imported.settings, gatewayToken: undefined, language: state.settings.language } })
            lockSession()
            // 备份里的保险箱材料属于来源设备/旧密码：本机钥匙串托管的旧主密码随之失效，清掉避免下次启动白试
            void keychainDeleteMasterPassword()
            audit('导入完整备份', `账户 ${imported.accounts.length} 个`)
            notify('备份已导入并覆盖当前数据；保险箱已锁定，请用备份来源的主密码重新解锁')
          }}
          onOpenVault={() => setVaultOpen(true)}
          onChangePassword={async (oldPwd, newPwd) => {
            const keyAccounts = state.accounts.filter(a => a.encryptedKey)
            const ciphers = keyAccounts.map(a => a.encryptedKey!)
            const renewed = await changeMasterPassword(oldPwd, newPwd, ciphers)
            renewed.forEach((cipher, i) => {
              setState(s => ({ ...s, accounts: s.accounts.map(a => a.id === keyAccounts[i].id ? { ...a, encryptedKey: cipher } : a) }))
            })
            if (state.settings.unlockMethod === 'biometric') { void saveBiometricPassword(newPwd); void bindVaultPasswordNative(newPwd) }
            unlockSession(newPwd)
            // v0.1.486：钥匙串托管条目同步换成新密码（开关关时确保条目不存在）
            void refreshKeychainAfterPasswordChange(newPwd)
            audit('修改主密码')
          }}
          onResetVault={() => {
            clearBiometricPassword()
            void unbindVaultPasswordNative()
            void keychainDeleteMasterPassword()
            resetVault()
            lockSession()
            setState(s => ({
              ...s,
              accounts: s.accounts.map(a => ({ ...a, encryptedKey: undefined, keyFingerprint: undefined })),
              settings: { ...s.settings, vaultInitialized: false, unlockMethod: 'password' },
            }))
            notify('保险箱已重置')
          }}
          onBioAvailable={bioAvailableGlobal}
          onBioUnlock={() => void handleBioUnlock()}
          bioLabel={bioLabel}
          sessionPwd={sessionPwd}
          onCheckUpdate={() => setUpdateOpen(true)}
          onClear={() => {
            requestBackup(state.accounts.map(a => a.id), '清空前必须备份', '确认清空', () => {
              void (async () => {
                const bioOk = await biometricAuth(t('验证身份以清空全部业务数据'))
                if (!bioOk) {
                  const unlocked = !!(sessionPwd || getBiometricPassword())
                  if (!unlocked) { notify('请先解锁保险箱或在支持生物识别的设备上验证，未执行清空'); return }
                }
                scheduleUndo(stateRef.current, '全部数据已清空')
                setState(s => clearAllData(s))
                clearSessionsData('all')
                notify('全部数据已清空（业务数据 5 秒内可撤回；聊天记录已清空）')
              })()
            })
          }}
          onAltSync={() => void runAltSync(true)}
          altSyncing={altSyncing}
          altStatus={altStatus}
          cubeUser={cubeUser}
          onCubeLogin={() => setCubeLoginOpen(true)}
          onCubeLogout={() => void handleCubeLogout()}
          onCubeUserChanged={setCubeUser}
        />
        return (
          <div className="set-modal-backdrop" onClick={closeSettings}>
            <div className="set-modal" onClick={e => e.stopPropagation()}>
              <div className="set-modal-head">
                <h2>{t('设置')}</h2>
                <button className="icon-btn" onClick={closeSettings} title={t('关闭')}><X size={18} /></button>
              </div>
              <div className="set-modal-body">{node}</div>
            </div>
          </div>
        )
      })()}

      {/* 底部导航：
          - v0.1.547 手机端：常驻，任何页面可达，不再依赖设置开关与侧边栏抽屉。
          - v0.1.549：第二格由「工坊」改为「签到」（直达签到中心），工坊在手机端
            整体取消；待签角标从「更多」格移到「签到」格；从「更多」进的子页
            （Key/用量/日历等）保持「更多」高亮。
          - v0.1.564：改三格（工作台/助手/更多，助手居中，Ethan 定版）；签到与
            看板撤下底栏、降级为「更多」页内入口（子页里「更多」格保持高亮，
            待签角标随之移到更多页的签到行）；键盘弹起时整栏隐藏（kbNavHidden）。
          - 非手机壳：沿用旧行为（仅设置「底部菜单栏」开启时显示旧五入口）。 */}
      {(isPhone || state.settings.showBottomNav) && (isPhone ? (
        <nav className={`bottom-nav phone-bottom-nav${kbNavHidden ? ' nav-kb-hidden' : ''}${screenFsHidden ? ' nav-fs-hidden' : ''}`} aria-label={t('主导航')}>
          {([
            { id: 'agents' as Tab, label: t('工作台'), icon: Bot, active: tab === 'agents' },
            { id: 'ai' as Tab, label: t('助手'), icon: Sparkles, active: tab === 'ai' },
            { id: 'more' as Tab, label: t('更多'), icon: MoreHorizontal, active: tab === 'more' || tab === 'dashboard' || tab === 'checkin' || tab === 'keys' || tab === 'usage' || tab === 'calendar' || tab === 'report' || tab === 'voice' || tab === 'plugins' },
          ]).map(item => {
            const Icon = item.icon
            return (
              <button key={item.id} className={`bottom-nav-item ${item.active ? 'active' : ''}`} onClick={() => openTab(item.id)}>
                <span className="bottom-nav-icon-wrap"><Icon size={20} /></span>
                <span>{item.label}</span>
              </button>
            )
          })}
        </nav>
      ) : (
        <nav className="bottom-nav">
          {bottomTabs.map(id => {
            const tabDef = tabs.find(x => x.id === id)!
            const Icon = tabDef.icon
            return (
              <button key={tabDef.id} className={`bottom-nav-item ${tab === tabDef.id ? 'active' : ''} ${tabDef.id === 'ai' ? 'center' : ''}`} onClick={() => openTab(tabDef.id)}>
                <Icon size={20} />
                <span>{t(shortLabel[tabDef.id])}</span>
              </button>
            )
          })}
        </nav>
      ))}

      {addOpen && <PlatformPickerModal
        excludeLocal={isPhone}
        onClose={() => setAddOpen(false)}
        onPick={(pid) => {
          // 本地服务账户：开关关闭时弹窗不探测服务，需先打开弹窗内/设置页的服务开关（开关即权威）
          setAddOpen(false); setFormProviderId(pid)
        }}
      />}
      {pasteOpen && <SmartPasteModal
        onClose={() => setPasteOpen(false)}
        onConfirm={(pid, key) => { setPasteOpen(false); setPasteSecret(key); setFormProviderId(pid) }}
      />}
      {formProviderId && isLocalProvider(formProviderId) && <LocalAccountFormModal
        provider={PROVIDER_MAP[formProviderId]} sessionPwd={sessionPwd}
        serviceController={serviceController}
        onStartService={async (key) => {
          // 经服务控制器启动：同步把设置开关对齐为开（含内存互斥处理），
          // 避免弹窗里启动了服务、设置页与本地图像/视频页的开关却仍显示关闭
          if (!serviceController.enabled(key)) {
            await serviceController.toggle(key)
            return { ok: true, message: '' }
          }
          // 开关已开但进程没跑（状态脱节）：直接拉起进程，成功后派发事件让设置页徽标同步（v0.1.428 ⑤）
          const r = await startLocalService(key)
          if (r.ok) notifyLocalServiceChanged(key, true)
          return r
        }}
        onClose={() => { setFormProviderId(null); setAddOpen(true) }}
        onSave={(account, pwd) => {
          setState(s => ({ ...s, accounts: [{ ...account }, ...s.accounts] }))
          if (pwd && !sessionPwd) unlockSession(pwd)
          setFormProviderId(null); setAddOpen(true)
          notify(t('已添加本地模型「{label}」，可继续添加或关闭选择平台', { label: account.label }))
        }}
        notify={notify}
      />}
      {formProviderId && !isLocalProvider(formProviderId) && <AccountFormModal
        provider={PROVIDER_MAP[formProviderId]} sessionPwd={sessionPwd}
        initialSecret={pasteSecret || undefined}
        groupSuggestions={Array.from(new Set(state.accounts.map(a => a.group).filter((g): g is string => !!g))).sort()}
        onClose={() => { setFormProviderId(null); setPasteSecret(''); setAddOpen(true) }}
        onSave={async (data) => {
          setState(s => ({
            ...s,
            accounts: [{ ...data.account }, ...s.accounts],
            quotas: data.quota ? [...s.quotas, data.quota] : s.quotas,
          }))
          if (data.pwd && !sessionPwd) unlockSession(data.pwd)
          // 语音配置(APP)：解密 Key 并同步到语音配置模块，让「第三方语音服务配置」立即显示已配置
          if (data.account.providerId === 'voice-config' && data.account.encryptedKey && data.account.voiceProvider) {
            try {
              const plain = await decryptSecret(data.account.encryptedKey, data.pwd)
              saveTtsConfig({ provider: data.account.voiceProvider as import('./core/voice-download').TtsProviderConfig['provider'], endpoint: '', mode: 'direct', apiKey: plain })
              if (data.pwd) setVoiceSessionPwd(data.pwd)
              notify(t('已添加「{label}」，并同步到语音配置模块', { label: data.account.label }))
            } catch {
              notify(t('已添加「{label}」，但同步语音配置失败，请在语音配置页手动填写', { label: data.account.label }))
            }
          } else {
            notify(t('已添加「{label}」，已置顶到 API Key 管理列表', { label: data.account.label }))
          }
          setFormProviderId(null); setPasteSecret(''); setAddOpen(true)
        }}
      />}
      {vaultOpen && <VaultModal
        initialized={state.settings.vaultInitialized}
        currentPwd={sessionPwd || getBiometricPassword() || ''}
        onClose={() => setVaultOpen(false)} notify={notify}
        onInit={async (pwd) => {
          await initVault(pwd)
          if (state.settings.unlockMethod === 'biometric') { void saveBiometricPassword(pwd); void bindVaultPasswordNative(pwd) }
          setState(s => ({ ...s, settings: { ...s.settings, vaultInitialized: true } }))
          unlockSession(pwd)
          notify('保险箱已创建')
        }}
      />}
      {quotaTarget && (() => {
        const acc = state.accounts.find(a => a.id === quotaTarget)
        if (!acc) return null
        const existing = latestQuota(state.quotas, quotaTarget)
        return <QuotaModal
          account={acc} provider={PROVIDER_MAP[acc.providerId]} existing={existing}
          defaultUnit={state.settings.defaultUnit}
          onClose={() => setQuotaTarget(null)}
          onSave={(q) => { setState(s => upsertQuota(s, { accountId: quotaTarget, ...q })); setQuotaTarget(null); notify('额度已更新') }}
        />
      })()}
      {usageOpen && <UsageModal
        accounts={state.accounts} projectSuggestions={projectSuggestions(state)} onClose={() => setUsageOpen(false)}
        onSave={(e) => { setState(s => addUsageEvent(s, e)); setUsageOpen(false); notify('用量记录已添加') }}
      />}
      {importData && <ImportModal
        incoming={importData} current={state} onClose={() => setImportData(null)}
        onImport={(mode) => {
          const before = stateRef.current
          if (mode === 'replace') {
            setState(importData)
            notify(t('已覆盖导入 {n} 个账户', { n: importData.accounts.length }))
          } else {
            setState(s => mergeState(s, importData))
            notify(t('已合并，新增 {n} 个账户', { n: importData.accounts.filter(a => !before.accounts.some(x => x.id === a.id)).length }))
          }
          setImportData(null)
        }}
      />}
      {csvPreview && <CsvImportModal
        preview={csvPreview} current={state} onClose={() => setCsvPreview(null)}
        onImport={(counts) => {
          const p = csvPreview
          setState(s => {
            if (p.kind === 'accounts') {
              const existing = new Set(s.accounts.map(a => `${a.providerId}|${a.label}`))
              const fresh = p.accounts.accounts.filter(a => !existing.has(`${a.providerId}|${a.label}`))
              return { ...s, accounts: [...s.accounts, ...fresh] }
            }
            if (p.kind === 'quotas') return { ...s, quotas: [...s.quotas, ...p.quotas.quotas] }
            return { ...s, usage: [...s.usage, ...p.events.map(e => ({ ...e, id: uid('u') }))] }
          })
          notify(t('已导入 {n} 条{kind}记录', { n: counts, kind: t(p.kind === 'accounts' ? '账户' : p.kind === 'quotas' ? '额度' : '用量') }))
          setCsvPreview(null)
        }}
      />}
      {servicePreview && <ServiceImportModal
        entries={servicePreview} current={state} sessionPwd={sessionPwd}
        onClose={() => setServicePreview(null)}
        onImport={(accounts, quotas, pwd) => {
          setState(s => {
            const existing = new Set(s.accounts.map(a => `${a.providerId}|${a.label}`))
            const fresh = accounts.filter(a => !existing.has(`${a.providerId}|${a.label}`))
            const freshIds = new Set(fresh.map(a => a.id))
            return {
              ...s,
              accounts: [...s.accounts, ...fresh],
              quotas: [...s.quotas, ...quotas.filter(q => freshIds.has(q.accountId))],
            }
          })
          if (pwd) unlockSession(pwd)
          setServicePreview(null)
          notify(t('已安全导入 {n} 个服务（密钥已加密）', { n: accounts.length }))
        }}
      />}
      {exportOpen && <ExportModal state={state} onClose={() => setExportOpen(false)} onExport={(fmt, dir) => { void doExport(fmt, dir); setExportOpen(false) }} />}
      {backupGate && <DeleteBackupModal
        state={state}
        accountIds={backupGate.ids}
        unlockedPwd={sessionPwd || getBiometricPassword() || undefined}
        title={backupGate.title}
        confirmLabel={backupGate.confirmLabel}
        backupOnly={backupGate.backupOnly}
        notify={notify}
        onClose={() => setBackupGate(null)}
        onDone={() => {
          // 备份完成即更新基准时间（全平台通用，CSV/备忘录/云备份都算）
          setState(prev => updateSettings(prev, { lastExportAt: new Date().toISOString() }))
          const after = backupGate.after; setBackupGate(null); after()
        }}
      />}
      {cubeLoginOpen && <CubeAccountLoginModal onClose={() => setCubeLoginOpen(false)} onSuccess={handleCubeLogin} />}
      {/* 全局搜索入口：桌面端在侧边栏顶部标题行右端（v0.1.493，485/491 的标题栏条已撤），
          ⌘K 亦可唤起。v0.1.549：手机端按 Ethan 定版去掉全部全局搜索入口——原手机壳
          浮钮（非 AI 页）与 AI 页顶栏放大镜（AIView onOpenSearch）均已摘除。 */}
      {paletteOpen && <CommandPalette items={paletteItems} onClose={() => setPaletteOpen(false)} />}
      {updateOpen && <UpdateModal onClose={() => setUpdateOpen(false)} notify={notify} />}
      <UpdateReadyPrompt />
      {/* v0.1.493：「关于 AI 魔方」小弹窗（侧边栏底部菜单进入；内容与设置→关于分段同口径） */}
      {aboutOpen && (
        <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setAboutOpen(false) }}>
          <div className="modal" style={{ maxWidth: 380 }}>
            <div className="modal-head">
              <h3>{t('关于 AI 魔方')}</h3>
              <button className="icon-btn" onClick={() => setAboutOpen(false)} title={t('关闭')}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="about-box">
                <img src="./pwa-512.png" alt={t('AI 魔方')} className="about-mark" />
                <div className="about-name">{t('AI 魔方')}</div>
                <div className="about-ver">v{APP_VERSION}</div>
                <div className="about-note">{t('本地优先 · 个人资源管理工具')}</div>
                <div className="set-about-note"><ShieldCheck size={14} /> {t('数据仅存本机，密钥经 AES-256-GCM 加密，不上传明文')}</div>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* 706 BUG-01：状态损坏处理弹窗——导出原始副本/从镜像恢复/确认重建，
          确认前自动保存冻结、原始数据不被覆盖；暂不处理则横幅常驻 */}
      {corruptModalOpen && corruption && (
        <div className="overlay">
          <div className="modal" style={{ maxWidth: 480 }} role="alertdialog" aria-label={t('本机数据已损坏')}>
            <div className="modal-head">
              <h3>{t('本机数据已损坏')}</h3>
              <button className="icon-btn" onClick={() => { setCorruptModalOpen(false); setRebuildConfirm(false) }} title={t('暂不处理')}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <p>{t('自动保存已暂停，原始数据未被覆盖。')}</p>
              <p>{t('解析失败原因：{err}', { err: corruption.error })}</p>
              <p>{corruption.backupSaved
                ? t('原始副本已另存本机备份，可导出后人工修复。')
                : t('原始副本未能另存备份（存储空间不足），原始数据仍保留在原处未被覆盖。')}</p>
              {mirrorChecked && !mirrorStateRaw && <p>{t('恢复镜像里没有可用的数据副本。')}</p>}
              {rebuildConfirm && <p>{t('重建将以当前界面状态覆盖损坏数据，原始副本仍保留在本机可导出。确认重建？')}</p>}
            </div>
            <div className="modal-foot" style={{ flexWrap: 'wrap', gap: 8 }}>
              {rebuildConfirm ? (
                <>
                  <button className="btn danger" onClick={rebuildStateConfirmed}>{t('确认重建')}</button>
                  <button className="btn ghost" onClick={() => setRebuildConfirm(false)}>{t('返回')}</button>
                </>
              ) : (
                <>
                  <button className="btn" onClick={() => void exportCorruptRaw()}>{t('导出原始副本')}</button>
                  <button className="btn primary" disabled={!mirrorStateRaw} onClick={restoreFromMirrorState}>{t('从镜像恢复')}</button>
                  <button className="btn danger" onClick={() => setRebuildConfirm(true)}>{t('以当前状态重建')}</button>
                  <button className="btn ghost" onClick={() => setCorruptModalOpen(false)}>{t('暂不处理')}</button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
      {/* 712 SEC-26：应用标识变更迁移结果明示（旧目录保留、权限需重授） */}
      {idMigration && (() => { const notice = migrationNotice(idMigration); return (
        <div className="overlay">
          <div className="modal" style={{ maxWidth: 520 }} role="alertdialog" aria-label={notice.title}>
            <div className="modal-head">
              <h3>{notice.title}</h3>
            </div>
            <div className="modal-body">
              {notice.lines.map((line, i) => <p key={i} style={{ wordBreak: 'break-all' }}>{line}</p>)}
            </div>
            <div className="modal-foot">
              <button className="btn primary" onClick={() => { void ackMigrationReport(); setIdMigration(null) }}>{t('知道了')}</button>
            </div>
          </div>
        </div>
      ) })()}
      {undo && <div className="undo-bar">
        <span><Check size={15} /> {undo.label}</span>
        <button onClick={doUndo}><RotateCcw size={14} /> {t('撤回')}</button>
        <i className="undo-countdown" />
      </div>}
      {!undo && toasts.length > 0 && <div className="toast-stack">{toasts.map(x => <div key={x.id} className={x.kind === 'err' ? 'toast err' : 'toast'}>{x.kind === 'err' ? <AlertTriangle size={15} /> : <Check size={15} />} {t(x.msg)}</div>)}</div>}
    </div>
  )
}

/** 同步时间相对文案：刚刚 / N 分钟前 / N 小时前 / 日期 */

export default App
