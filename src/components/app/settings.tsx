// v0.1.715 DUP-04 大文件拆分：设置视图（含同步/账户/更新等设置段）。
// 原 App.tsx 对应段落整块移入，逻辑与 JSX 原样保留，行为不变。
import { useCallback, useEffect, useRef, useState } from 'react'
import { type SettingsNavTarget } from '../../core/sidebarMenu'
import { loadStoragePrefs, saveStoragePrefs, type StoragePrefs } from '../../core/storagePrefs'
import { visibleSettingsSubTabs, readSavedSettingsSubTabs, saveSettingsSubTab, resolveSettingsSubTab, type SettingsCategory } from '../../core/settingsTabs'
import { loadPatrolHours, savePatrolHours, PATROL_HOUR_OPTIONS } from '../../core/balancePatrol'
import { loadToolCallingEnabled, saveToolCallingEnabled } from '../../core/toolChat'
import { loadViewerPrefs, saveViewerPrefs, listMediaApps, type ViewerPrefs, type MediaAppInfo } from '../../core/viewerPrefs'
import { writeApiKeyStorageFile } from '../../core/apiKeyStorage'
import { t, locale, type Lang } from '../../core/i18n'
import { ShieldCheck, Trash2, RefreshCw, Info, Lock, Download, X, Sparkles, Settings, Eye, Fingerprint, Monitor, Network, Cloud, Database, HardDrive, Palette, Bell, ClipboardList, Upload, Wrench, ChevronDown, ChevronUp, Folder } from 'lucide-react'
import { AppState, CreditUnit } from '../../core/types'
import { mergeToolbarOrder } from '../../core/types'
import { getSystemMemoryGb, checkLocalService, startLocalService, stopLocalService, stopServiceByPort, isServiceAppManaged, comfyScanDesktopEnabled, setComfyScanDesktop, comfyLaunchDesktopEnabled, setComfyLaunchDesktop } from '../../core/localServices'
import { notifyPrefsOf } from '../../core/reminders'
import { getNotificationPermission, requestNotificationPermission, showNotification, type NotificationPermissionState } from '../../core/notifications'
import { LOCAL_SERVICE_KEYS, LOCAL_SERVICE_CHANGED_EVENT, memoryToTier, tierAdvice, maxServicesForTier, isServiceEnabled, planServiceToggle, notifyLocalServiceChanged } from '../../core/localServicesSettings'
import { LocalServiceKey, MemoryTier } from '../../core/types'
import { acceleratorFromEvent, isValidAccelerator } from '../../core/hotkey'
import { buildGatewayRoutes, gatewaySetRoutes, gatewayStart, gatewayStop, gatewayStatus, genGatewayToken, loadGatewayToken, saveGatewayToken, peekGatewayToken, type GatewayStatusInfo } from '../../core/gateway'
import { bindVaultPasswordNative, unbindVaultPasswordNative } from '../../core/biometric'
import { buildBackup, parseBackup, type ParseBackupResult } from '../../core/backup'
import { saveExportFile } from '../../core/saveFile'
import { todayISO } from '../../core/store'
import { verifyVault, saveBiometricPassword, getBiometricPassword, clearBiometricPassword, MASTER_PASSWORD_MIN_LENGTH, assessMasterPasswordStrength } from '../../core/crypto'
import { openExternal, isDesktopApp, isNativeApp } from '../../core/openExternal'
import { APP_VERSION, currentPlatform, loadAutoUpdateEnabled, saveAutoUpdateEnabled, onSilentUpdatePrefChange, readUpdateDiag, openUpdateDiagDir } from '../../core/updater'
import { SilentUpdateSwitch } from '../SilentUpdateSwitch'
import { onLocalStoreHydrated } from '../../core/localStore'
import { loadWebdavConfig, saveWebdavConfig, loadIcloudSyncConfig, saveIcloudSyncConfig, loadAltStatus, webdavTest, webdavHttpBlocked, DEFAULT_WEBDAV, type WebdavConfig } from '../../core/altSync'
import { saveBackupToIcloudDrive } from '../../core/cloudSnapshots'
import { applyKeepUnlockedChange, keepUnlockedEnabled, keychainAvailable, keychainStoreMasterPassword } from '../../core/persistentUnlock'
import { loadAutoFullscreenPref, saveAutoFullscreenPref } from '../../core/screenZoom'
import { CubeSyncSectionBody, CubeAccountSectionBody } from '../CubeAccountSection'
import { type CubeUser } from '../../core/accountServer'
import { UNIT_LABEL, Toggle } from './shared'

export function SettingsSection({ title, desc, icon: Icon, tone = 'indigo', children }: {
  title: string; desc?: string; icon?: typeof Settings; tone?: 'indigo' | 'green' | 'amber' | 'blue' | 'red'; children: React.ReactNode
}) {
  // 分段可折叠：点标题栏收起/展开，设置项多时不用长滚（v0.1.259）
  // 折叠状态按分段标题持久化到本机（v0.1.298，Ethan 要求）：收起过的分段
  // 下次打开设置/重启 App 后仍保持收起，不再每次自动展开
  const [open, setOpen] = useState<boolean>(() => {
    try {
      const m = JSON.parse(localStorage.getItem('acm.set.sections') || '{}') as Record<string, boolean>
      return m[title] !== false
    } catch { return true }
  })
  const toggleOpen = () => setOpen(o => {
    const next = !o
    try {
      const m = JSON.parse(localStorage.getItem('acm.set.sections') || '{}') as Record<string, boolean>
      m[title] = next
      localStorage.setItem('acm.set.sections', JSON.stringify(m))
    } catch { /* ignore */ }
    return next
  })
  return (
    <section className={`set-card ${open ? '' : 'collapsed'}`}>
      <div className="set-card-head collapsible" onClick={toggleOpen} title={open ? t('点击收起') : t('点击展开')}>
        {Icon && <span className={`set-card-icon ${tone}`}><Icon size={17} /></span>}
        <div className="set-card-heading">
          <h3>{t(title)}</h3>
          {desc && <p>{t(desc)}</p>}
        </div>
        <ChevronDown size={16} className={`set-card-chevron ${open ? 'open' : ''}`} />
      </div>
      {open && <div className="set-card-body">{children}</div>}
    </section>
  )
}

/** 数据存储的目录选择控件：按钮 + 按钮下方直接显示已选路径。
 * 路径不能放 SettingsRow 的 desc——claude-ui 样式把 .settings-row-desc 全局隐藏了，
 * 放那里用户永远看不见（v0.1.300 Ethan 反馈后改到这里）。 */
export function StorageDirPicker({ dir, onPick }: { dir: string; onPick: () => void }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 5, maxWidth: 400 }}>
      <button className="btn sm" onClick={onPick}><Folder size={13} /> {t(dir ? '更换文件夹' : '选择文件夹')}</button>
      <div style={{ fontSize: 11.5, color: dir ? 'var(--text-2)' : 'var(--text-3)', wordBreak: 'break-all', textAlign: 'right', lineHeight: 1.45 }}>{dir || t('尚未选择')}</div>
    </div>
  )
}

/** 全局刷新按钮（v0.1.302）：Key 管理 / 额度看板 / 用量费用三页共用 */
export function SettingsRow({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="settings-row">
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 500 }}>{t(title)}</div>
        {desc && <div className="settings-row-desc" style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 3, lineHeight: 1.5 }}>{t(desc)}</div>}
      </div>
      <div style={{ flexShrink: 0 }}>{children}</div>
    </div>
  )
}

/** 设置中心 */
export type ClearCat = 'history' | 'archived' | 'api' | 'usage' | 'calendar'
const CLEAR_CATS: { key: ClearCat; label: string; hint: string }[] = [
  { key: 'history', label: 'AI 聊天历史', hint: '未归档的会话' },
  { key: 'archived', label: '已归档聊天', hint: '已归档的会话' },
  { key: 'api', label: 'API 账户与密钥', hint: '含额度快照' },
  { key: 'usage', label: '用量费用记录', hint: '用量与费用明细' },
  { key: 'calendar', label: '签到与日历数据', hint: '签到记录与福利标记' },
]

/** AI 助手工具栏：工具键 → 设置页显示名（顺序由 mergeToolbarOrder 决定） */
const AI_TOOLBAR_LABELS: Record<string, string> = {
  autoSpeak: '自动朗读', voiceCall: '语音通话', chatSearch: '搜索对话', chatExport: '导出对话',
  myData: '引用我的数据', webSearch: '联网搜索', compare: '多模型对比', sessions: '会话列表', prompts: '提示词', clearChat: '清空对话',
}

export function SettingsView({ state, onChange, notify, onOpenVault, onClear, onChangePassword, onResetVault, onBioAvailable, onBioUnlock, bioLabel, sessionPwd, onAltSync, altSyncing, altStatus, cubeUser, onCubeLogin, onCubeLogout, onCubeUserChanged, onCheckUpdate, auditEntries, onClearAudit, onImportBackup, isPhone, onClearData, navSignal }: {
  cubeUser?: CubeUser | null
  onCubeLogin?: () => void
  onCubeLogout?: () => void
  onCubeUserChanged?: (u: CubeUser) => void
  onClearData?: (cats: ClearCat[]) => void
  isPhone?: boolean
  /** v0.1.493 深链信号：打开时直达指定大类+页签（侧边栏菜单「操作历史」用），null=普通打开 */
  navSignal?: (SettingsNavTarget & { n: number }) | null
  state: AppState
  onChange: (patch: Partial<AppState['settings']>) => void
  notify: (m: string, kind?: 'ok' | 'err') => void
  auditEntries: AppState['audit']
  onClearAudit: () => void
  onImportBackup: (state: AppState) => void
  onOpenVault: () => void
  onClear: () => void
  onChangePassword: (oldPwd: string, newPwd: string) => Promise<void>
  onResetVault: () => void
  onBioAvailable: boolean
  onBioUnlock: () => void
  bioLabel: string
  sessionPwd: string
  onAltSync: () => void
  altSyncing: boolean
  altStatus: ReturnType<typeof loadAltStatus>
  onCheckUpdate: () => void
}) {
  const s = state.settings
  const [confirmClear, setConfirmClear] = useState(false)
  // 数据清理多选（v0.1.255）：勾选类别 → 确认弹窗 → 执行
  const [clearSel, setClearSel] = useState<ClearCat[]>([])
  const [scanDesktop, setScanDesktopState] = useState(() => comfyScanDesktopEnabled())
  // v0.1.486「在这台设备上保持解锁」：仅本机偏好（不进云同步/备份）；
  // 705 新用户默认关、存量保留；文件对账/迁移完成后重读一次防首屏镜像旧值
  const [keepUnlocked, setKeepUnlocked] = useState(() => keepUnlockedEnabled())
  useEffect(() => onLocalStoreHydrated(() => setKeepUnlocked(keepUnlockedEnabled())), [])
  const [launchDesktop, setLaunchDesktopState] = useState(() => comfyLaunchDesktopEnabled())
  // 「静默更新」开关（v0.1.474 建、v0.1.495 改名统一口径；仅桌面、仅本机
  // acm.update.autoEnabled.v1，默认开；与更新弹窗底部的开关同一偏好、广播同步）
  const [autoUpdEnabled, setAutoUpdEnabled] = useState(() => loadAutoUpdateEnabled())
  useEffect(() => onSilentUpdatePrefChange(v => setAutoUpdEnabled(v)), [])
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false)
  const toggleClearCat = (key: ClearCat) => setClearSel(sel => sel.includes(key) ? sel.filter(k => k !== key) : [...sel, key])
  const [confirmReset, setConfirmReset] = useState(false)
  const [pwdOpen, setPwdOpen] = useState(false)
  const [oldPwd, setOldPwd] = useState('')
  const [newPwd, setNewPwd] = useState('')
  const [confirmPwd, setConfirmPwd] = useState('')
  const [pwdBusy, setPwdBusy] = useState(false)
  const [bioSwitchOpen, setBioSwitchOpen] = useState(false)
  const [bioSwitchPwd, setBioSwitchPwd] = useState('')
  const [bioSwitchBusy, setBioSwitchBusy] = useState(false)
  const [setTab, setSetTab] = useState<'general' | 'data' | 'security'>('general')
  // ---- 完整数据备份（导出/导入 JSON 文件） ----
  const backupInputRef = useRef<HTMLInputElement>(null)
  const [pendingImport, setPendingImport] = useState<Extract<ParseBackupResult, { ok: true }> | null>(null)
  const doExportBackup = async () => {
    const r = await saveExportFile(`ai-credit-manager-backup-${todayISO()}.json`, buildBackup(state, APP_VERSION))
    if (r.cancelled) return
    notify(r.ok ? t('完整备份已导出到：{where}（含 Key 密文可离线猜主密码，请妥善保管）', { where: r.where ?? '' }) : t('导出失败：{err}', { err: r.error ?? t('未知错误') }))
  }
  const onBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    const r = parseBackup(await f.text())
    if (!r.ok) { notify(r.error); return }
    setPendingImport(r)
  }
  // ---- 余额自动刷新间隔（本机偏好） ----
  const [patrolHours, setPatrolHours] = useState<number>(() => loadPatrolHours())
  const [toolCalling, setToolCalling] = useState<boolean>(() => loadToolCallingEnabled())
  // ---- 屏幕远程「横过来自动全屏」（仅手机端、本机偏好，v0.1.568） ----
  const [autoFullscreen, setAutoFullscreen] = useState<boolean>(() => loadAutoFullscreenPref())
  // ---- 阅览方式（仅桌面端、本机偏好）：AI 生成的视频/图片用哪个本机软件打开 ----
  const [viewerPrefs, setViewerPrefs] = useState<ViewerPrefs>(() => loadViewerPrefs())
  const [mediaApps, setMediaApps] = useState<MediaAppInfo[]>([])
  const [mediaAppsLoading, setMediaAppsLoading] = useState(false)
  const scanMediaApps = async (force = false) => {
    if (!isDesktopApp()) return
    setMediaAppsLoading(true)
    try { setMediaApps(await listMediaApps(force)) } catch { /* 扫描失败保持空列表 */ } finally { setMediaAppsLoading(false) }
  }
  useEffect(() => { void scanMediaApps() }, [])
  // ---- 保存备份到 iCloud Drive（v0.1.336，独立本地功能；原「云端自动备份」快照节已随
  // WorkBuddy 云同步通道于 v0.1.562 摘除，此入口移到「数据备份」节保留） ----
  const [icloudBusy, setIcloudBusy] = useState(false)
  const doIcloudSave = async () => {
    setIcloudBusy(true)
    const r = await saveBackupToIcloudDrive(state)
    setIcloudBusy(false)
    notify(r.ok ? `已保存到 iCloud Drive：${(r.path ?? '').split('/').pop()}` : (r.error ?? '保存失败'))
  }

  // ---- 数据存储（仅桌面端、本机偏好）：三类文件的自定义存放文件夹 ----
  const [storagePrefs, setStoragePrefs] = useState<StoragePrefs>(() => loadStoragePrefs())
  const patchStorage = (next: StoragePrefs, syncKeys = false) => {
    setStoragePrefs(next)
    saveStoragePrefs(next)
    // API Key 存放刚开启/改了目录时，立刻把当前清单写一份过去
    if (syncKeys) {
      void writeApiKeyStorageFile(state, next).then(r => {
        if (r.ok) notify(t('API Key 清单已保存到：{path}', { path: r.path ?? '' }))
        else if (r.error) notify(t('清单写入失败：{err}', { err: r.error }))
      })
    }
  }
  const pickStorageDir = async (kind: 'apikey' | 'ai' | 'media') => {
    const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string) => Promise<string | null> } }
    const invoke = w.__TAURI_INTERNALS__?.invoke
    if (!invoke) return
    const dir = await invoke('choose_save_dir')
    if (!dir) return
    const next = { ...storagePrefs, [kind]: { ...storagePrefs[kind], dir } }
    patchStorage(next, kind === 'apikey')
  }
  // ---- 备用同步通道配置（v0.1.352，仅本机保存）：WebDAV + iCloud Drive ----
  const [wcfg, setWcfg] = useState<WebdavConfig>({ ...DEFAULT_WEBDAV })
  useEffect(() => { let live = true; void loadWebdavConfig().then(c => { if (live) setWcfg(c) }); return () => { live = false } }, [])
  const patchW = (next: typeof wcfg) => { setWcfg(next); void saveWebdavConfig(next) }
  const [icEnabled, setIcEnabled] = useState(() => loadIcloudSyncConfig().enabled)
  const patchIc = (v: boolean) => { setIcEnabled(v); saveIcloudSyncConfig({ enabled: v }) }
  const [wTest, setWTest] = useState<string | null>(null)
  const [wTesting, setWTesting] = useState(false)
  const doWTest = async () => {
    setWTesting(true)
    try { setWTest(await webdavTest(wcfg)) }
    catch (e) { setWTest(`连接失败：${(e as Error)?.message ?? String(e)}`) }
    finally { setWTesting(false) }
  }
  const altStatusText = (m: { lastOkAt?: string; lastError?: string }) =>
    m.lastError ? `上次失败：${m.lastError}` : m.lastOkAt ? `最近同步：${new Date(m.lastOkAt).toLocaleString(locale())}` : '尚未同步过'

  // ---- 照片图库授权（仅桌面端，v0.1.347）：触发系统弹窗 / 读一次数据库验证权限 ----
  const probePhotosAccess = async () => {
    const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string) => Promise<string> } }
    const invoke = w.__TAURI_INTERNALS__?.invoke
    if (!invoke) return
    try { notify(await invoke('photos_access_probe')) }
    catch (e) { notify(`照片授权未通过：${String(e)}`) }
  }
  // ---- 提醒通知（系统通知） ----
  const np = notifyPrefsOf(s)
  const [notifyPerm, setNotifyPerm] = useState<NotificationPermissionState>('prompt')
  useEffect(() => { void getNotificationPermission().then(setNotifyPerm) }, [])
  const patchNotify = (patch: Partial<typeof np>) => onChange({ notify: { ...np, ...patch } })
  const onToggleNotifyEnabled = async (v: boolean) => {
    if (!v) { patchNotify({ enabled: false }); return }
    const perm = await requestNotificationPermission()
    setNotifyPerm(perm)
    if (perm === 'denied') notify('通知权限被拒绝，请到系统设置里允许本应用发送通知')
    if (perm === 'unsupported') notify('当前平台不支持系统通知')
    patchNotify({ enabled: true })
  }
  const onTestNotification = async () => {
    let perm = await getNotificationPermission()
    if (perm !== 'granted') { perm = await requestNotificationPermission(); setNotifyPerm(perm) }
    if (perm !== 'granted') { notify('未获得通知权限，无法发送测试通知'); return }
    const ok = await showNotification(t('AI 魔方'), t('这是一条测试通知，提醒功能工作正常。'), 'acm-test')
    notify(ok ? '测试通知已发送，请留意系统通知' : '当前平台不支持系统通知')
  }
  // ---- 桌面外壳（仅 Tauri 桌面端）：开机自启开关 ----
  const desktopShell = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  const shortcutMod = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform ?? '') ? '⌘' : 'Ctrl'
  const [autostart, setAutostart] = useState<boolean | null>(null)
  useEffect(() => {
    if (!desktopShell) return
    const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string, a?: Record<string, unknown>) => Promise<unknown> } }
    void w.__TAURI_INTERNALS__?.invoke?.('autostart_is_enabled').then(v => setAutostart(!!v)).catch(() => setAutostart(null))
  }, [desktopShell])
  const onToggleAutostart = async (v: boolean) => {
    const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string, a?: Record<string, unknown>) => Promise<unknown> } }
    try { await w.__TAURI_INTERNALS__?.invoke?.('autostart_set', { enabled: v }); setAutostart(v) }
    catch { notify('设置开机自启失败，请重试') }
  }
  // ---- 静默启动（仅桌面端）：开机自启时不弹主窗口，只常驻菜单栏 ----
  const [silentStart, setSilentStart] = useState<boolean | null>(null)
  useEffect(() => {
    if (!desktopShell) return
    const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string, a?: Record<string, unknown>) => Promise<unknown> } }
    void w.__TAURI_INTERNALS__?.invoke?.('silent_start_get').then(v => setSilentStart(!!v)).catch(() => setSilentStart(null))
  }, [desktopShell])
  const onToggleSilentStart = async (v: boolean) => {
    const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string, a?: Record<string, unknown>) => Promise<unknown> } }
    try { await w.__TAURI_INTERNALS__?.invoke?.('silent_start_set', { enabled: v }); setSilentStart(v) }
    catch { notify('设置静默启动失败，请重试') }
  }
  // ---- 本地统一网关（仅桌面端） ----
  const [gwStatus, setGwStatus] = useState<GatewayStatusInfo | null>(null)
  // v0.1.707（SEC-17）：网关令牌加密存本机专用键，不再进应用状态
  const [gwToken, setGwToken] = useState(() => peekGatewayToken())
  useEffect(() => { let live = true; void loadGatewayToken().then(tok => { if (live && tok) setGwToken(tok) }).catch(() => {}); return () => { live = false } }, [])
  const patchGwToken = (tok: string) => { setGwToken(tok); saveGatewayToken(tok) }
  const [gwBusy, setGwBusy] = useState(false)
  const refreshGw = async () => { try { setGwStatus(await gatewayStatus()) } catch { setGwStatus(null) } }
  useEffect(() => { if (desktopShell) void refreshGw() }, [desktopShell])
  const gwStartFlow = async () => {
    if (!sessionPwd) { notify('请先解锁保险箱，再开启网关（需要解密各账户的 Key 来注册路由）'); return }
    setGwBusy(true)
    try {
      let tok = (await loadGatewayToken()) || gwToken
      if (!tok) { tok = genGatewayToken(); patchGwToken(tok) }
      const routes = await buildGatewayRoutes(state, sessionPwd)
      const models = Object.keys(routes).length
      if (!models) { notify('没有可注册的模型：需要已配 Key、且平台在引擎目录里的账户'); setGwBusy(false); return }
      await gatewaySetRoutes(routes)
      const msg = await gatewayStart(s.gatewayPort || 8787, tok)
      notify(t('{msg} · 已注册 {n} 个模型', { msg, n: models }))
      await refreshGw()
    } catch (e) { notify(t('开启网关失败：{err}', { err: (e as Error)?.message ?? e })) }
    setGwBusy(false)
  }
  const gwStopFlow = async () => {
    setGwBusy(true)
    try { await gatewayStop(); notify('网关已停止，内存中的 Key 路由已清除') } catch { /* 忽略 */ }
    await refreshGw()
    setGwBusy(false)
  }
  // ---- 全局快捷键自定义（桌面端）：组合存 settings，App 壳下发 Tauri 动态注册 ----
  const [recording, setRecording] = useState<'ai' | 'mini' | null>(null)
  // v0.1.451：旧版本存下的坏值（Alt+Œ 等）显示与生效都按默认组合，重录即覆盖
  const accelAi = isValidAccelerator(s.shortcutAi ?? '') ? s.shortcutAi! : 'CommandOrControl+Shift+A'
  const accelMini = isValidAccelerator(s.shortcutMini ?? '') ? s.shortcutMini! : 'CommandOrControl+Shift+M'
  const fmtAccel = (a: string) => a.split('+').map(p => (p === 'CommandOrControl' ? shortcutMod : p)).join('+')
  useEffect(() => {
    if (!recording) return
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopPropagation()
      if (e.code === 'Escape') { setRecording(null); return }
      // v0.1.451：按物理键位 e.code 折算（core/hotkey），不用 e.key——macOS 上
      // Option 组合会把 e.key 改成特殊字符（Œ），曾存出无法注册的坏组合
      const r = acceleratorFromEvent(e)
      if (!r.ok) {
        if (r.reason === 'no-modifier') notify('组合键需至少带一个修饰键（Ctrl/⌘/Alt/Shift）')
        else if (r.reason === 'unsupported') notify('这个主键暂不支持，请用字母、数字、方向键、空格或 F 键')
        return // modifier-only：继续等主键
      }
      const accel = r.accel
      if ((recording === 'ai' ? accelMini : accelAi) === accel) { notify('与另一个快捷键冲突，换个组合'); return }
      onChange(recording === 'ai' ? { shortcutAi: accel } : { shortcutMini: accel })
      setRecording(null)
      notify(t('已设为 {accel}', { accel: fmtAccel(accel) }))
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, accelAi, accelMini])

  // 本地模型服务：检测物理内存 → 档位（Web/手机端检测失败用手动覆盖档位）
  const [memGb, setMemGb] = useState(0)
  useEffect(() => { let alive = true; void getSystemMemoryGb().then(g => { if (alive) setMemGb(g) }); return () => { alive = false } }, [])
  const memTier: MemoryTier = s.memoryTierOverride ?? memoryToTier(memGb)
  const memDetected = memGb > 0
  // 手机客户端没有本机服务概念：「本地模型服务」整段不渲染（判定与 App 壳 isPhone 一致）
  const phoneShell = isNativeApp() || (typeof location !== 'undefined' && (new URLSearchParams(location.search).get('preview') === 'phone' || location.hash.includes('preview=phone')))

  // ---- 右侧横向页签（v0.1.478）：每个大类内部按现有分段归组，点哪个页签只显示哪一组；
  // 选择仅本机记忆（acm.settings.subTabs.v1），不进云同步/备份 ----
  const [savedSubTabs, setSavedSubTabs] = useState(readSavedSettingsSubTabs)
  const subCtx = { hasLocal: !phoneShell || desktopShell }
  const genSub = resolveSettingsSubTab('general', savedSubTabs.general, subCtx)
  const dataSub = resolveSettingsSubTab('data', savedSubTabs.data, subCtx)
  const secSub = resolveSettingsSubTab('security', savedSubTabs.security, subCtx)
  const pickSubTab = (cat: SettingsCategory, id: string) => {
    setSavedSubTabs(prev => ({ ...prev, [cat]: id }))
    saveSettingsSubTab(cat, id)
  }
  // v0.1.493：深链信号生效（弹窗每次打开都是新挂载，挂载时应用一次即可）
  useEffect(() => {
    if (!navSignal) return
    setSetTab(navSignal.cat)
    if (navSignal.sub) pickSubTab(navSignal.cat, navSignal.sub)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navSignal?.n])
  const subTabChips = (cat: SettingsCategory, current: string) => (
    <div className="ws-chips" style={{ marginBottom: 10 }}>
      {visibleSettingsSubTabs(cat, subCtx).map(d => (
        <button key={d.id} className={`chip-btn ${current === d.id ? 'on' : ''}`} onClick={() => pickSubTab(cat, d.id)}>{t(d.label)}</button>
      ))}
    </div>
  )

  // 各服务实时运行状态（null=未检测/非桌面端，字符串=运行中的地址，''=未运行）
  const [serviceStatus, setServiceStatus] = useState<Partial<Record<LocalServiceKey, string | null>>>({})
  const [managedKeys, setManagedKeys] = useState<Partial<Record<LocalServiceKey, boolean>>>({})
  const [busyKey, setBusyKey] = useState<LocalServiceKey | null>(null)
  const refreshServiceStatus = useCallback(() => {
    void Promise.all(LOCAL_SERVICE_KEYS.map(async k => [k, await checkLocalService(k), await isServiceAppManaged(k)] as const))
      .then(rows => {
        // 查过但没在跑记 ''（徽标显示「未运行」）；null 只留给「还没查过」（显示「未检测」）
        setServiceStatus(Object.fromEntries(rows.map(r => [r[0], r[1] ?? ''])))
        setManagedKeys(Object.fromEntries(rows.map(r => [r[0], r[2]])))
      })
  }, [])
  useEffect(() => { refreshServiceStatus() }, [refreshServiceStatus])

  /** 单个服务的状态同步刷新（v0.1.428 ⑤）：别处（语音页开关、添加账户弹窗）启停服务后，
   *  已打开的设置页徽标跟着刷新，不再卡「未检测」；开着但还没监听上时轮询等它起来。 */
  const refreshOneServiceStatus = useCallback((key: LocalServiceKey, enabled?: boolean) => {
    void (async () => {
      const addr = await checkLocalService(key).catch(() => null)
      const managed = await isServiceAppManaged(key).catch(() => false)
      setServiceStatus(prev => ({ ...prev, [key]: addr ?? '' }))
      setManagedKeys(prev => ({ ...prev, [key]: managed }))
      if (enabled && !addr) {
        let tries = 0
        const poll = window.setInterval(() => {
          void checkLocalService(key).then(a => {
            if (a) {
              setServiceStatus(prev => ({ ...prev, [key]: a }))
              setManagedKeys(prev => ({ ...prev, [key]: true }))
              window.clearInterval(poll)
            } else if (++tries >= (key === 'qwentts' ? 30 : 15)) {
              window.clearInterval(poll)
              setServiceStatus(prev => ({ ...prev, [key]: '' }))
            }
          })
        }, 2000)
      }
    })()
  }, [])
  useEffect(() => {
    const onSvc = (e: Event) => {
      const detail = (e as CustomEvent<{ key?: string; enabled?: boolean }>).detail
      const key = detail?.key as LocalServiceKey | undefined
      if (!key || !LOCAL_SERVICE_KEYS.includes(key)) return
      refreshOneServiceStatus(key, detail?.enabled)
    }
    window.addEventListener(LOCAL_SERVICE_CHANGED_EVENT, onSvc)
    return () => window.removeEventListener(LOCAL_SERVICE_CHANGED_EVENT, onSvc)
  }, [refreshOneServiceStatus])

  /** 启动服务后台进程（不打开 GUI 窗口）；启动后轮询状态 */
  const onStartService = async (key: LocalServiceKey) => {
    setBusyKey(key)
    try {
      const r = await startLocalService(key)
      notify(r.message)
      if (r.ok) {
        // 让语音页等其他监听处同步刷新徽标（v0.1.428 ⑤）
        notifyLocalServiceChanged(key, true)
        let tries = 0
        const poll = window.setInterval(() => {
          void checkLocalService(key).then(addr => {
            if (addr) {
              setServiceStatus(prev => ({ ...prev, [key]: addr }))
              setManagedKeys(prev => ({ ...prev, [key]: true }))
              window.clearInterval(poll)
            } else if (++tries >= (key === 'qwentts' ? 30 : 15)) window.clearInterval(poll) // 最多等 ~30s（ComfyUI 首次加载较慢；Qwen3-TTS 模型加载放宽到 ~60s）
          })
        }, 2000)
      }
    } finally { setBusyKey(null) }
  }

  /** 停止由本 App 启动的服务进程（不碰用户手动启动的服务） */
  const onStopService = async (key: LocalServiceKey) => {
    setBusyKey(key)
    try {
      const r = await stopLocalService(key)
      notify(r.message)
      if (r.ok) {
        setServiceStatus(prev => ({ ...prev, [key]: null }))
        setManagedKeys(prev => ({ ...prev, [key]: false }))
      }
    } finally { setBusyKey(null) }
  }

  /** 切换本地服务开关：8G 互斥（开新服务自动停旧服务释放内存）；开启拉起进程，关闭停止端口进程 */
  const onToggleLocalService = async (key: LocalServiceKey) => {
    const plan = planServiceToggle(s, key, memTier)
    if (!plan) return
    const { next, stopKeys, enabled } = plan
    onChange({ localServices: next })
    const name = key === 'ollama' ? 'Ollama' : key === 'comfyui' ? 'ComfyUI' : key === 'qwentts' ? 'Qwen3-TTS' : 'LM Studio'
    // v0.1.499：停止失败回滚（与 useServiceController 同口径）——服务还在跑就把开关
    // 写回「开」并按真实探测回填状态，不许设置已关、服务在跑、再点一次又被当成开启
    const reverts: Partial<Record<LocalServiceKey, boolean>> = {}
    let effectiveEnabled = enabled
    // 互斥：先停掉被挤掉的旧服务（关自己的情况留给下方 else 分支统一处理）
    for (const oldKey of stopKeys) {
      if (oldKey === key) continue
      const r = await stopServiceByPort(oldKey)
      const oldName = oldKey === 'ollama' ? 'Ollama' : oldKey === 'comfyui' ? 'ComfyUI' : oldKey === 'qwentts' ? 'Qwen3-TTS' : 'LM Studio'
      if (r.ok) {
        setServiceStatus(prev => ({ ...prev, [oldKey]: '' }))
        setManagedKeys(prev => ({ ...prev, [oldKey]: false }))
        notifyLocalServiceChanged(oldKey, false)
        notify(t('已关闭 {name} 以释放内存（{msg}）', { name: oldName, msg: r.message }))
      } else {
        reverts[oldKey] = true
        const addr = await checkLocalService(oldKey)
        setServiceStatus(prev => ({ ...prev, [oldKey]: addr ?? '' }))
        notifyLocalServiceChanged(oldKey, true)
        notify(t('{name}：停止失败：{msg}', { name: oldName, msg: r.message }))
      }
    }
    if (enabled) {
      // 开启：若端口已有服务在跑则直接复用，否则拉起进程（LM Studio 无 CLI，跳过）
      const already = await checkLocalService(key)
      if (already) {
        setServiceStatus(prev => ({ ...prev, [key]: already }))
        notify(t('{name} 服务已在运行，已直接启用（{already}）', { name, already }))
      } else if (key !== 'lmstudio') {
        const r = await startLocalService(key)
        notify(t('{name}：{msg}', { name, msg: r.message }))
        if (r.ok) {
          let tries = 0
          const poll = window.setInterval(() => {
            void checkLocalService(key).then(addr => {
              if (addr) { setServiceStatus(prev => ({ ...prev, [key]: addr })); setManagedKeys(prev => ({ ...prev, [key]: true })); window.clearInterval(poll) }
              else if (++tries >= (key === 'qwentts' ? 30 : 15)) {
                window.clearInterval(poll)
                if (key === 'comfyui' && comfyLaunchDesktopEnabled()) {
                  // Desktop 拉起模式：应用已打开但实例还没由用户点开，不算失败——不回滚开关
                  notify('已打开 Comfy Desktop，请在其中打开你的实例，启动后会自动识别')
                } else {
                  // 启动命令返回成功但服务始终没起来 → 回滚开关，避免"已开启却连不上"的状态脱节
                  onChange({ localServices: { ...next, ...reverts, [key]: false } })
                  setServiceStatus(prev => ({ ...prev, [key]: null }))
                  setManagedKeys(prev => ({ ...prev, [key]: false }))
                  notifyLocalServiceChanged(key, false)
                  notify(t('{name} 启动后未能正常监听端口，已自动关闭开关。请确认本机 {key} 可正常运行后重试', { name, key }))
                }
              }
            })
          }, 2000)
        } else {
          // 启动命令直接失败 → 回滚开关（与 useServiceController 的切换逻辑一致）
          onChange({ localServices: { ...next, ...reverts, [key]: false } })
          notifyLocalServiceChanged(key, false)
        }
      } else {
        notify(t('{name} 无 CLI 后台启动方式，请在 LM Studio 应用内手动开启本地服务器', { name }))
      }
    } else {
      // 关闭：停止端口上的进程（含外部启动的），真正释放端口与内存
      const r = await stopServiceByPort(key)
      notify(t('{name}：{msg}', { name, msg: r.ok ? r.message : t('停止失败：{msg}', { msg: r.message }) }))
      if (r.ok) {
        setServiceStatus(prev => ({ ...prev, [key]: '' }))
        setManagedKeys(prev => ({ ...prev, [key]: false }))
      } else {
        // 停止失败：开关回滚为开，状态按真实探测回填（服务还在跑就如实显示在跑）
        reverts[key] = true
        effectiveEnabled = true
        const addr = await checkLocalService(key)
        setServiceStatus(prev => ({ ...prev, [key]: addr ?? '' }))
      }
    }
    if (Object.keys(reverts).length) onChange({ localServices: { ...next, ...reverts } })
    notifyLocalServiceChanged(key, effectiveEnabled)
  }

  /** 切换到指纹解锁：验证主密码后保存到本机，再更新设置 */
  const enableBio = async () => {
    setBioSwitchBusy(true)
    try {
      const ok = await verifyVault(bioSwitchPwd)
      if (!ok) { notify('主密码错误，未切换'); return }
      void saveBiometricPassword(bioSwitchPwd)
      void bindVaultPasswordNative(bioSwitchPwd)
      onChange({ unlockMethod: 'biometric' })
      setBioSwitchOpen(false)
      setBioSwitchPwd('')
      notify('已切换为指纹解锁')
    } finally { setBioSwitchBusy(false) }
  }

  return (
    <>
      <div className="set-hero">
        <div className="set-hero-mark"><Settings size={26} /></div>
        <div className="set-hero-text">
          <h2>{t('设置中心')}</h2>
          <p>{t('管理你的账户、偏好与数据安全 · 所有设置仅保存在此设备')}</p>
        </div>
        <div className="set-hero-badges">
          <span className={`set-badge ${cubeUser ? 'on' : ''}`}><Cloud size={13} /> {cubeUser ? t('云同步已开启') : t('仅本机存储')}</span>
          <span className="set-badge">v{APP_VERSION}</span>
        </div>
      </div>

      <nav className="set-tabs">
        <button className={setTab === 'general' ? 'active' : ''} onClick={() => setSetTab('general')}><Palette size={15} /> {t('偏好设置')}</button>
        <button className={setTab === 'data' ? 'active' : ''} onClick={() => setSetTab('data')}><Database size={15} /> {t('账户与数据')}</button>
        <button className={setTab === 'security' ? 'active' : ''} onClick={() => setSetTab('security')}><ShieldCheck size={15} /> {t('安全隐私')}</button>
      </nav>

      <div className="set-content" key={setTab}>
        {setTab === 'general' && <>
          {subTabChips('general', genSub)}
          {genSub === 'appearance' && (<SettingsSection title="外观设计" desc="界面风格与动态效果" icon={Palette} tone="indigo">
            <SettingsRow title="语言" desc="界面显示语言，切换立即生效并同步到其他设备">
              <select className="select" value={(s.language as Lang | undefined) ?? 'zh-CN'} onChange={e => onChange({ language: e.target.value as Lang })}>
                <option value="zh-CN">简体中文</option>
                <option value="zh-TW">繁體中文</option>
                <option value="en">English</option>
                <option value="ja">日本語</option>
                <option value="ko">한국어</option>
              </select>
            </SettingsRow>
            <SettingsRow title="主题" desc="深色护眼省电；暖色是暖米色侧栏配暖白内容区的柔和风格；跟随系统时随系统外观自动切换">
              <div className="seg-control">
                {([['system', '跟随系统'], ['light', '浅色'], ['dark', '深色'], ['warm', '暖色']] as const).map(([v, label]) => (
                  <button key={v} className={`seg-btn ${(s.theme ?? 'system') === v ? 'active' : ''}`} onClick={() => onChange({ theme: v })}>{t(label)}</button>
                ))}
              </div>
            </SettingsRow>
            <SettingsRow title="界面风格" desc="液态玻璃：全局面板变为半透明毛玻璃，透出底层彩色光晕，苹果 iOS 26 / macOS 26 同款设计语言（Mac 桌面端还会叠加系统毛玻璃底材）；经典风格为现在的纯色界面">
              <div className="seg-control">
                {([['classic', '经典风格'], ['liquid', '液态玻璃']] as const).map(([v, label]) => (
                  <button key={v} className={`seg-btn ${((s.uiStyle === 'liquid') ? 'liquid' : 'classic') === v ? 'active' : ''}`} onClick={() => onChange({ uiStyle: v })}>{t(label)}</button>
                ))}
              </div>
            </SettingsRow>
            <SettingsRow title="动态效果" desc="抽屉滑入、卡片渐入、光斑浮动等动效">
              <Toggle checked={s.uiMotion !== false} onChange={v => onChange({ uiMotion: v })} />
            </SettingsRow>
            {isPhone && <SettingsRow title="底部导航" desc="固定显示在屏幕底部（助手 / 工坊 / 看板 / 工作台 / 更多），任何页面都能切换，不再使用侧边栏抽屉">
              <span className="settings-static-pill">常驻</span>
            </SettingsRow>}
            {isPhone && <SettingsRow title="横过来自动全屏" desc="看 Mac 画面（屏幕远程）时把手机横过来，画面自动进入横屏全屏；关掉则只用画面右下角的全屏按钮手动进入。仅这台手机生效，不同步到其他设备">
              <Toggle checked={autoFullscreen} onChange={v => { setAutoFullscreen(v); saveAutoFullscreenPref(v) }} />
            </SettingsRow>}
          </SettingsSection>)}

          {genSub === 'ai' && (<><SettingsSection title="AI 行为" desc="对话推理与思考偏好，全局生效" icon={Sparkles} tone="indigo">
            <SettingsRow title="AI 思考模式" desc="开启后 AI 对话默认深度推理（答案更严谨，但更慢、消耗更高）；仍可在聊天框单独调整等级。文档问答等模块同步生效。">
              <Toggle checked={!!s.thinkingMode} onChange={v => onChange({ thinkingMode: v })} />
            </SettingsRow>
            <SettingsRow title="AI 记忆" desc="开启后，AI 在任何会话里都会带上全部历史会话的近期上下文，能记住你之前聊过的内容；关闭则每个会话互相独立。开启会多消耗一些 token。">
              <Toggle checked={!!s.aiMemory} onChange={v => onChange({ aiMemory: v })} />
            </SettingsRow>
            <SettingsRow title="免费模型通道" desc="国外 Zen / Kilo 公共网关免 Key 免费模型 + OpenRouter 公开零价清单（调用需自己的 Key），清单每小时实时拉取；国内免费模型来自已添加账户的实时目录与免费/试用额度。AI 助手「免费模型」分类按国内/国外分组。可用性与额度取决于上游和你的网络。">
              <Toggle checked={s.upstreamFree !== false} onChange={v => onChange({ upstreamFree: v })} />
            </SettingsRow>
            <SettingsRow title="对话自动调用工具" desc="开启后，用自有 API 账户聊天时，AI 可自主调用已连接的 MCP 工具（抓网页、读文件、查资料等，工具在「插件」页连接）。仅本机生效、默认关闭；所选模型不支持工具调用时会自动按普通对话回答。">
              <Toggle checked={toolCalling} onChange={v => { setToolCalling(v); saveToolCallingEnabled(v) }} />
            </SettingsRow>
          </SettingsSection>

          <SettingsSection title="AI 助手工具栏" desc="AI 助手右上角「全部功能」菜单里的工具：逐个开关显隐，用上下箭头调整顺序" icon={Wrench} tone="indigo">
            {mergeToolbarOrder(s.aiToolbarOrder).map((key, idx, arr) => (
              <SettingsRow key={key} title={AI_TOOLBAR_LABELS[key]}>
                <div className="row" style={{ gap: 4, alignItems: 'center' }}>
                  <button className="icon-btn" title={t('上移')} disabled={idx === 0} onClick={() => { const next = [...arr]; [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]]; onChange({ aiToolbarOrder: next as string[] }) }}><ChevronUp size={15} /></button>
                  <button className="icon-btn" title={t('下移')} disabled={idx === arr.length - 1} onClick={() => { const next = [...arr]; [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]]; onChange({ aiToolbarOrder: next as string[] }) }}><ChevronDown size={15} /></button>
                  <Toggle checked={s.aiToolbar?.[key] !== false} onChange={v => onChange({ aiToolbar: { ...(s.aiToolbar ?? {}), [key]: v } })} />
                </div>
              </SettingsRow>
            ))}
          </SettingsSection></>)}

          {genSub === 'local' && !phoneShell && (<SettingsSection title="本地模型服务" desc="App 内按需启用，不影响系统服务与其他软件" icon={HardDrive} tone="green">
            <div className="local-mem-info">
              <span className="local-mem-badge">
                {memDetected ? t('已检测物理内存 {gb} GB', { gb: memGb.toFixed(1) }) : t('未获取到系统内存（请在下方选择档位）')}
              </span>
              <span className="local-mem-tier">{t('当前档位：{tier}G · 最多同时开启 {n} 个', { tier: memTier, n: maxServicesForTier(memTier) })}</span>
            </div>
            <div className="local-mem-advice">{t(tierAdvice(memTier))}</div>
            {!memDetected && (
              <div className="local-mem-override">
                <span>{t('内存档位：')}</span>
                <select className="select" style={{ width: 110 }} value={memTier}
                  onChange={e => onChange({ memoryTierOverride: Number(e.target.value) as MemoryTier })}>
                  <option value={8}>{t('8G 及以下')}</option>
                  <option value={16}>{t('16G 左右')}</option>
                  <option value={32}>{t('16G 以上')}</option>
                </select>
              </div>
            )}
            {LOCAL_SERVICE_KEYS.map(key => {
              const label = key === 'ollama' ? 'Ollama' : key === 'comfyui' ? 'ComfyUI' : key === 'qwentts' ? 'Qwen3-TTS' : 'LM Studio'
              const enabled = isServiceEnabled(s, key)
              const status = serviceStatus[key]
              const running = typeof status === 'string' && status.length > 0
              const managed = !!managedKeys[key]
              return (
                <div className="local-service-row" key={key}>
                  <div className="local-service-main">
                    <div className="local-service-title">
                      <span>{t('允许 App 使用 {label}', { label })}</span>
                      <span className={`local-status-badge ${enabled && running ? 'running' : ''}`}>
                        {!enabled ? t('已停用') : status === undefined || status === null ? t('未检测') : running ? (managed ? t('运行中 · App启动') : t('运行中 · 外部')) : t('未运行')}
                      </span>
                    </div>
                    <div className="local-service-desc">
                      {!enabled
                        ? t('已停用：端口进程已停止、内存已释放。打开开关将重新启动服务。')
                        : running
                          ? t('服务地址 {status} · {by}', { status, by: managed ? t('由本 App 启动') : t('由你或其他软件启动') })
                          : t('本机后台服务未启动，打开开关或点「启动」将拉起服务进程（不开图形界面）')}
                    </div>
                  </div>
                  <div className="local-service-actions">
                    {enabled && !running && (
                      <button className="btn sm" disabled={busyKey === key}
                        onClick={() => void onStartService(key)} title={t('仅启动后台服务进程，不打开 GUI')}>
                        {busyKey === key ? t('处理中…') : t('启动')}
                      </button>
                    )}
                    {enabled && running && managed && (
                      <button className="btn sm" disabled={busyKey === key}
                        onClick={() => void onStopService(key)} title={t('停止由本 App 启动的进程')}>
                        {busyKey === key ? t('处理中…') : t('停止')}
                      </button>
                    )}
                    {enabled && running && <button className="btn sm" onClick={refreshServiceStatus} title={t('刷新运行状态')}>{t('刷新')}</button>}
                    <Toggle checked={enabled} onChange={() => void onToggleLocalService(key)} />
                  </div>
                </div>
              )
            })}
            <div className="local-mem-note">
              {t('「允许 App 使用」开启会拉起服务进程，关闭会停止该服务端口上的进程（含其他软件启动的）并释放内存；「启动/停止」单独管理服务进程（不开图形界面、不改系统自启）。LM Studio 无 CLI 后台启动方式，需在其应用内手动开启。')}
            </div>
            {isDesktopApp() && (
              <SettingsRow title="模型扫描覆盖 Comfy Desktop 实例" desc="添加本地模型时，磁盘扫描除 ~/ComfyUI/models 外，同时覆盖 Comfy Desktop 各实例的模型目录与 extra_model_paths.yaml 指向的目录（仅本机设置）">
                <Toggle checked={scanDesktop} onChange={v => { setComfyScanDesktop(v); setScanDesktopState(v) }} />
              </SettingsRow>
            )}
            {isDesktopApp() && (
              <SettingsRow title="ComfyUI 启动时拉起 Comfy Desktop" desc="开启后，在本 App 里开启 ComfyUI（开关或一键启动）将改为打开 Comfy Desktop 应用，还需在其中点开你的实例；关闭则按 ~/ComfyUI 命令行方式启动（仅本机设置）">
                <Toggle checked={launchDesktop} onChange={v => { setComfyLaunchDesktop(v); setLaunchDesktopState(v) }} />
              </SettingsRow>
            )}
          </SettingsSection>)}

          {genSub === 'misc' && (<><SettingsSection title="通用" desc="提醒与预警行为" icon={Settings} tone="indigo">
            <SettingsRow title="签到提醒" desc="在看板与侧栏显示 AI Agent 工具今日待签到数量">
              <Toggle checked={s.checkinReminder} onChange={v => onChange({ checkinReminder: v })} />
            </SettingsRow>
            <SettingsRow title="耗尽预警阈值" desc={t('额度预计剩余不超过 {days} 天时计入"即将耗尽"', { days: s.alertDays })}>
              <select className="select" style={{ width: 90 }} value={s.alertDays} onChange={e => onChange({ alertDays: Number(e.target.value) })}>
                {[1, 3, 7, 14, 30].map(d => <option key={d} value={d}>{t('{d} 天', { d })}</option>)}
              </select>
            </SettingsRow>
            <SettingsRow title="默认额度单位" desc="新账户录入额度时的预选单位">
              <select className="select" style={{ width: 110 }} value={s.defaultUnit} onChange={e => onChange({ defaultUnit: e.target.value as CreditUnit })}>
                {(Object.keys(UNIT_LABEL) as CreditUnit[]).map(u => <option key={u} value={u}>{t(UNIT_LABEL[u])}</option>)}
              </select>
            </SettingsRow>
            <SettingsRow title="每月预算" desc="人民币，超出 90% 时提示">
              <input className="input" type="number" min="0" step="10" value={s.monthlyBudget}
                     onChange={e => onChange({ monthlyBudget: Math.max(0, Number(e.target.value)) })}
                     style={{ width: 100 }} />
            </SettingsRow>
            <SettingsRow title="余额自动刷新间隔" desc="保险箱解锁后，按此间隔静默刷新能自动查余额的平台（DeepSeek、Kimi、硅基流动、OpenRouter、Inferbase）；其余平台无官方接口，不受影响。此设置只保存在本设备">
              <select className="select" style={{ width: 110 }} value={patrolHours} onChange={e => { const v = Number(e.target.value); setPatrolHours(v); savePatrolHours(v) }}>
                {PATROL_HOUR_OPTIONS.map(h => <option key={h} value={h}>{h === 0 ? t('关闭') : t('{h} 小时', { h })}</option>)}
              </select>
            </SettingsRow>
          </SettingsSection>

          {isDesktopApp() && (
          <SettingsSection title="阅览方式" desc="AI 生成的视频/图片用本机软件打开" icon={Eye} tone="indigo">
            <SettingsRow title="视频播放软件" desc="在视频生成结果里点「外部打开」时用它播放">
              <select className="select" style={{ width: 190 }} value={viewerPrefs.video}
                      onChange={e => { const v = { ...viewerPrefs, video: e.target.value }; setViewerPrefs(v); saveViewerPrefs(v) }}>
                <option value="internal">{t('应用内播放')}</option>
                <option value="system">{t('系统默认软件')}</option>
                {mediaApps.filter(a => a.kinds.includes('video')).map(a => <option key={a.path} value={a.path}>{a.name}</option>)}
                {viewerPrefs.video !== 'internal' && viewerPrefs.video !== 'system' && !mediaApps.some(a => a.path === viewerPrefs.video) && (
                  <option value={viewerPrefs.video}>{viewerPrefs.video.split('/').pop()?.replace(/\.app$/, '') ?? viewerPrefs.video}（{t('未检测到')}）</option>
                )}
              </select>
            </SettingsRow>
            <SettingsRow title="图片查看软件" desc="在图片生成结果里点「外部打开」时用它查看，与视频选项互相独立">
              <select className="select" style={{ width: 190 }} value={viewerPrefs.image}
                      onChange={e => { const v = { ...viewerPrefs, image: e.target.value }; setViewerPrefs(v); saveViewerPrefs(v) }}>
                <option value="internal">{t('应用内查看')}</option>
                <option value="system">{t('系统默认软件')}</option>
                {mediaApps.filter(a => a.kinds.includes('image')).map(a => <option key={a.path} value={a.path}>{a.name}</option>)}
                {viewerPrefs.image !== 'internal' && viewerPrefs.image !== 'system' && !mediaApps.some(a => a.path === viewerPrefs.image) && (
                  <option value={viewerPrefs.image}>{viewerPrefs.image.split('/').pop()?.replace(/\.app$/, '') ?? viewerPrefs.image}（{t('未检测到')}）</option>
                )}
              </select>
            </SettingsRow>
            <SettingsRow title="本机软件扫描" desc="按各软件声明可打开的文件类型自动分类；新安装的软件重新打开设置或点重新扫描即可出现">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 12, color: 'var(--text-2)' }}>{mediaAppsLoading ? t('扫描中…') : t('已发现 {v} 个视频软件、{i} 个图片软件', { v: mediaApps.filter(a => a.kinds.includes('video')).length, i: mediaApps.filter(a => a.kinds.includes('image')).length })}</span>
                <button className="btn sm ghost" onClick={() => void scanMediaApps(true)} disabled={mediaAppsLoading}><RefreshCw size={13} /> {t('重新扫描')}</button>
              </div>
            </SettingsRow>
          </SettingsSection>
          )}

          <SettingsSection title="提醒通知" desc="通过系统通知提醒签到、到期、额度告急与预算" icon={Bell} tone="amber">
            <SettingsRow title="开启系统通知" desc={notifyPerm === 'granted' ? '通知权限已获得' : notifyPerm === 'denied' ? '通知权限被拒绝，请到系统设置中开启' : notifyPerm === 'unsupported' ? '当前平台不支持系统通知' : '开启时将请求系统通知权限'}>
              <Toggle checked={np.enabled} onChange={(v) => void onToggleNotifyEnabled(v)} />
            </SettingsRow>
            {np.enabled && <>
              <SettingsRow title="每日签到提醒" desc="到达设定时间后，当天仍有未签到工具时提醒；安卓端关掉 App 也会定时提醒">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input className="input" type="time" value={np.checkinTime} onChange={e => patchNotify({ checkinTime: e.target.value || '09:00' })} style={{ width: 108 }} />
                  <Toggle checked={np.checkin} onChange={v => patchNotify({ checkin: v })} />
                </div>
              </SettingsRow>
              <SettingsRow title="到期提醒" desc={t('订阅/额度在 {days} 天内到期时提醒', { days: s.alertDays })}>
                <Toggle checked={np.expiry} onChange={v => patchNotify({ expiry: v })} />
              </SettingsRow>
              <SettingsRow title="额度告急提醒" desc="按当前用量预测，账户额度即将耗尽时提醒">
                <Toggle checked={np.forecast} onChange={v => patchNotify({ forecast: v })} />
              </SettingsRow>
              <SettingsRow title="预算提醒" desc="本月花费达到预算 90% 以及超支时提醒">
                <Toggle checked={np.budget} onChange={v => patchNotify({ budget: v })} />
              </SettingsRow>
              <SettingsRow title="低余额提醒" desc="账户余额低于阈值时提醒（余额由自动巡检与手动刷新更新）">
                <Toggle checked={np.lowBalance} onChange={v => patchNotify({ lowBalance: v })} />
              </SettingsRow>
              <SettingsRow title="低余额阈值（元）" desc="货币额度账户的剩余额度低于此值时触发低余额提醒">
                <input className="input" type="number" min="0" step="1" value={s.lowBalanceThreshold ?? 10}
                       onChange={e => onChange({ lowBalanceThreshold: Math.max(0, Number(e.target.value)) })}
                       style={{ width: 100 }} />
              </SettingsRow>
              <SettingsRow title="消费异常提醒" desc="某账户单日花费远超近 7 天日均时提醒（防 Key 盗刷/程序跑飞）">
                <Toggle checked={np.anomaly} onChange={v => patchNotify({ anomaly: v })} />
              </SettingsRow>
              <SettingsRow title="月度报告推送" desc="进入新月份后推一条上月消费摘要（总消费、最高平台、环比），每月只推一次">
                <Toggle checked={np.monthlyReport} onChange={v => patchNotify({ monthlyReport: v })} />
              </SettingsRow>
              <SettingsRow title="测试通知" desc="立即发送一条测试通知，确认系统能收到">
                <button className="btn sm" onClick={() => void onTestNotification()}>{t('发送测试')}</button>
              </SettingsRow>
            </>}
          </SettingsSection>

          {desktopShell && <SettingsSection title="桌面端" desc="菜单栏常驻、全局快捷键与开机自启（仅桌面客户端）" icon={Monitor} tone="indigo">
            <SettingsRow title="应用图标显示" desc="仅菜单栏：不在 Dock 显示；仅 Dock：无菜单栏图标，关闭主窗口即退出应用；迷你窗打开后无操作且鼠标移开约 5 秒会自动收起">
              <div style={{ display: 'flex', gap: 6 }}>
                {([['both', '两者都显示'], ['dock', '仅 Dock'], ['menubar', '仅菜单栏']] as const).map(([v, label]) => (
                  <button key={v} className={`btn sm ${((s.iconDisplay ?? 'both') === v) ? 'primary' : ''}`} onClick={() => onChange({ iconDisplay: v })}>{t(label)}</button>
                ))}
              </div>
            </SettingsRow>
            <SettingsRow title="开机自启（登录系统后常驻菜单栏）" desc="开启后开机自动启动，点菜单栏图标打开迷你窗">
              {autostart === null
                ? <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{t('不可用')}</span>
                : <Toggle checked={autostart} onChange={(v) => void onToggleAutostart(v)} />}
            </SettingsRow>
            <SettingsRow title="静默启动" desc="开启后，开机自启时不打开主窗口，只在菜单栏/Dock 常驻，需要时点图标打开；手动启动 App 不受影响">
              {silentStart === null
                ? <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{t('不可用')}</span>
                : <Toggle checked={silentStart} onChange={(v) => void onToggleSilentStart(v)} />}
            </SettingsRow>
            <SettingsRow title="全局快捷键" desc="关闭后两个组合键都不再生效（托盘图标与迷你窗不受影响）">
              <Toggle checked={s.shortcutsEnabled ?? true} onChange={v => onChange({ shortcutsEnabled: v })} />
            </SettingsRow>
            <SettingsRow title="快捷键：呼出 AI 助手" desc="在任何应用中按下即可呼出主窗口并打开 AI 助手；点按钮后按新组合录制">
              <button className="btn sm" onClick={() => setRecording('ai')}>{recording === 'ai' ? t('请按下组合键…（Esc 取消）') : fmtAccel(accelAi)}</button>
            </SettingsRow>
            <SettingsRow title="快捷键：菜单栏迷你窗" desc="点菜单栏图标也可弹出速览；关闭主窗口后应用仍常驻，退出请用托盘菜单">
              <button className="btn sm" onClick={() => setRecording('mini')}>{recording === 'mini' ? t('请按下组合键…（Esc 取消）') : fmtAccel(accelMini)}</button>
            </SettingsRow>
            {(s.shortcutAi || s.shortcutMini) && <SettingsRow title="恢复默认快捷键" desc="回到 ⌘/Ctrl+Shift+A（AI 助手）与 ⌘/Ctrl+Shift+M（迷你窗）">
              <button className="btn sm" onClick={() => onChange({ shortcutAi: undefined, shortcutMini: undefined })}>{t('恢复默认')}</button>
            </SettingsRow>}
          </SettingsSection>}</>)}

          {genSub === 'local' && desktopShell && <SettingsSection title="本地统一网关" desc="在本机开一个 OpenAI 兼容接口（仅 127.0.0.1），Cursor 等工具填这个地址即可用管家里的 Key；按模型名路由，同模型多账户自动故障转移；真实 Key 只存内存，停止即清除" icon={Network} tone="indigo">
            <SettingsRow title={gwStatus?.running ? t('运行中 · {models} 个模型 / {routes} 条路由 · 已处理 {reqs} 次请求', { models: gwStatus.modelCount, routes: gwStatus.routeCount, reqs: gwStatus.requests }) : '网关未运行'} desc="开启需要先解锁保险箱（解密 Key 注册路由，只存内存不落盘）">
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn sm" onClick={() => void refreshGw()}>{t('刷新')}</button>
                {gwStatus?.running
                  ? <button className="btn sm" disabled={gwBusy} onClick={() => void gwStopFlow()}>{t('停止并清除 Key')}</button>
                  : <button className="btn sm primary" disabled={gwBusy} onClick={() => void gwStartFlow()}>{gwBusy ? t('开启中…') : t('开启网关')}</button>}
              </div>
            </SettingsRow>
            <SettingsRow title="接口地址（填到 Cursor 等工具的 OpenAI Base URL）" desc="模型名填引擎目录里的 id（如 deepseek-chat），工具会自动按名路由">
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <code style={{ fontSize: 12 }}>http://127.0.0.1:{s.gatewayPort || 8787}/v1</code>
                <button className="btn sm" onClick={() => { void navigator.clipboard?.writeText(`http://127.0.0.1:${s.gatewayPort || 8787}/v1`); notify('接口地址已复制') }}>{t('复制')}</button>
              </div>
            </SettingsRow>
            <SettingsRow title="访问令牌（工具里的 API Key 填这个）" desc="不是你的真实平台 Key；泄露了重新生成即可（生成后需重启网关生效）">
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input className="input" style={{ width: 190 }} value={gwToken} placeholder={t('尚未生成')} onChange={e => patchGwToken(e.target.value)} />
                <button className="btn sm" onClick={() => patchGwToken(genGatewayToken())}>{t('生成')}</button>
                <button className="btn sm" onClick={() => { void navigator.clipboard?.writeText(gwToken); notify('令牌已复制') }}>{t('复制')}</button>
              </div>
            </SettingsRow>
            <SettingsRow title="监听端口" desc="改端口后需停止再重新开启网关">
              <input className="input" type="number" min={1024} max={65535} style={{ width: 110 }} value={s.gatewayPort ?? 8787} onChange={e => onChange({ gatewayPort: Number(e.target.value) || 8787 })} />
            </SettingsRow>
            <SettingsRow title="解锁保险箱后自动开启" desc="每次解锁后自动注册路由并启动网关（令牌需已生成）">
              <Toggle checked={!!s.gatewayAutoStart} onChange={v => onChange({ gatewayAutoStart: v })} />
            </SettingsRow>
          </SettingsSection>}
        </>}

        {setTab === 'data' && <>
          {subTabChips('data', dataSub)}
          {dataSub === 'sync' && (<><SettingsSection title="云同步" desc="自建账号登录后，跨 Web / 桌面 / 安卓自动同步" icon={Cloud} tone="indigo">
            <SettingsRow
              title={cubeUser ? t('已登录：{name}', { name: cubeUser.email }) : '未登录（仅本机存储）'}
              desc={cubeUser
                ? `数据自动同步 · ${altStatusText(altStatus.account)}`
                : '登录后在任意客户端的数据都会自动同步；不登录也可正常本地使用'}
            >
              {cubeUser ? <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn sm" onClick={onAltSync} disabled={altSyncing}>{altSyncing ? t('同步中…') : t('立即同步')}</button>
                <button className="btn sm ghost" onClick={() => onCubeLogout?.()}>{t('退出')}</button>
              </div> : <button className="btn sm primary" onClick={() => onCubeLogin?.()}>{t('登录 / 注册')}</button>}
            </SettingsRow>
            <SettingsRow title="同步本地模型账户" desc="把 Ollama / ComfyUI 等本地模型账户也同步到云端（其他设备上仅显示记录，仍需本机服务才能调用）">
              <Toggle checked={!!s.syncLocalProviders} onChange={v => onChange({ syncLocalProviders: v })} />
            </SettingsRow>
            <SettingsRow title="同步平台账户" desc="把账户池/签到平台账号（WorkBuddy、Marvis、AutoClaw、豆包等）加密同步到手机/网页：凭据用主密码加密后才上传，其他设备同账号登录并用同一主密码解锁后自动出现，不用逐个重登">
              <Toggle checked={!!s.syncPoolAccounts} onChange={v => onChange({ syncPoolAccounts: v })} />
            </SettingsRow>
            <p className="set-note">自建账号（邮箱 + 密码，支持注册、邀请码与扫码确认）登录后走账号服务器的数据通道同步，与下方 WebDAV / iCloud Drive 通道并列，规则一致：静默覆盖、新盖旧；同步内容包含账户、额度、签到、用量与加密密钥（密文），各端需用同一主密码解锁。</p>
          </SettingsSection>

          <SettingsSection title="WebDAV 同步" desc="备用通道：同步到你自己的网盘（坚果云等），不依赖云端账号" icon={Cloud} tone="indigo">
            <SettingsRow title="启用 WebDAV 同步" desc="开启后自动同步（启动时、每 45 秒、切回前台时），规则与云同步一致：静默覆盖、新盖旧">
              <Toggle checked={wcfg.enabled} onChange={v => patchW({ ...wcfg, enabled: v })} />
            </SettingsRow>
            <SettingsRow title="服务器地址" desc="坚果云默认已填好；其他支持 WebDAV 的网盘改这里；自建服务器用 http 地址时打开下方开关">
              <input className="input" style={{ width: 250 }} value={wcfg.url} onChange={e => patchW({ ...wcfg, url: e.target.value })} placeholder="https://cube.xandr.asia/dav" />
            </SettingsRow>
            {webdavHttpBlocked(wcfg.url, wcfg.allowHttp) && (
              <p className="set-note" style={{ color: 'var(--danger, #c0392b)' }}>当前填的是远程 http 地址：未打开下方「允许 http 地址」开关时会被拦截（http 仅允许本机地址）。</p>
            )}
            <SettingsRow title="允许 http 地址（自建服务器）" desc="你的 WebDAV 服务器只有 http 地址（如自建小站）时打开；坚果云等正规网盘不用开。此开关只保存在本机">
              <Toggle checked={wcfg.allowHttp} onChange={v => patchW({ ...wcfg, allowHttp: v })} />
            </SettingsRow>
            <p className="set-note">http 是明文传输，账号密码与数据在网络上不加密。同步内容本身是加密密文，但仍建议只在可信网络下、连接你自己的服务器时开启。</p>
            <SettingsRow title="账号" desc="坚果云填你的登录邮箱">
              <input className="input" style={{ width: 250 }} value={wcfg.username} onChange={e => patchW({ ...wcfg, username: e.target.value })} placeholder="邮箱" />
            </SettingsRow>
            <SettingsRow title="应用密码" desc="不是登录密码：坚果云网页版 → 账户信息 → 安全设置 → 第三方应用管理 → 添加应用密码">
              <input className="input" style={{ width: 250 }} type="password" value={wcfg.passcode} onChange={e => patchW({ ...wcfg, passcode: e.target.value })} placeholder="应用密码" />
            </SettingsRow>
            <SettingsRow title="文件路径" desc="同步文件在网盘里的位置，不存在会自动创建">
              <input className="input" style={{ width: 250 }} value={wcfg.path} onChange={e => patchW({ ...wcfg, path: e.target.value })} placeholder="AI魔方/sync.json" />
            </SettingsRow>
            <SettingsRow title="立即同步" desc={altStatusText(altStatus.webdav)}>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn sm" disabled={wTesting || !wcfg.username.trim()} onClick={() => void doWTest()}>{wTesting ? '测试中…' : '测试连接'}</button>
                <button className="btn sm primary" disabled={altSyncing || !wcfg.enabled} onClick={onAltSync}>{altSyncing ? '同步中…' : '立即同步'}</button>
              </div>
            </SettingsRow>
            {wTest && <div style={{ marginTop: 8, fontSize: 12.5, color: 'var(--text-2)' }}>{wTest}</div>}
            <p className="set-note">配置与应用密码只保存在本机，不进任何同步与备份。同步内容与云同步口径一致（密钥为密文，需同一主密码解锁）。与云同步可以同时开，以最后修改的一端为准。</p>
          </SettingsSection>

          {desktopShell && (
            <SettingsSection title="iCloud Drive 同步" desc="备用通道（苹果设备）：同步文件放 iCloud Drive，苹果设备间自动同步" icon={Cloud} tone="indigo">
              <SettingsRow title="启用 iCloud Drive 同步" desc="同步文件写在 iCloud Drive 根目录的「AI魔方同步.json」；仅装了 iCloud Drive 的电脑可用，安卓无法使用此通道">
                <Toggle checked={icEnabled} onChange={patchIc} />
              </SettingsRow>
              <SettingsRow title="立即同步" desc={altStatusText(altStatus.icloud)}>
                <button className="btn sm primary" disabled={altSyncing || !icEnabled} onClick={onAltSync}>{altSyncing ? '同步中…' : '立即同步'}</button>
              </SettingsRow>
              <p className="set-note">适合多台苹果设备之间同步；跨安卓请用 WebDAV 通道。两个备用通道可同时开，以最后修改的一端为准。</p>
            </SettingsSection>
          )}

          <SettingsSection title="自建账号同步" desc="自建账号服务器（cube.xandr.asia）的数据同步通道" icon={Cloud} tone="indigo">
            <CubeSyncSectionBody
              cubeUser={cubeUser ?? null}
              accountSyncText={altStatusText(altStatus.account)}
              altSyncing={altSyncing}
              onLoginClick={() => onCubeLogin?.()}
              onLogout={() => onCubeLogout?.()}
              onSyncNow={onAltSync}
            />
          </SettingsSection></>)}

          {dataSub === 'account' && (<SettingsSection title="自建账号" desc="自建账号服务器的账号信息、Passkey 与扫码确认" icon={ShieldCheck} tone="blue">
            <CubeAccountSectionBody
              cubeUser={cubeUser ?? null}
              onLoginClick={() => onCubeLogin?.()}
              onLogout={() => onCubeLogout?.()}
              onUserChanged={u => onCubeUserChanged?.(u)}
              notify={notify}
            />
          </SettingsSection>)}

          {dataSub === 'update' && (<SettingsSection title="应用更新" desc={t('当前版本 v{ver} · 检查并安装新版本', { ver: APP_VERSION })} icon={RefreshCw} tone="green">
            <SettingsRow title="检查更新" desc={isDesktopApp()
              ? '桌面端自动下载安装，完成后自动重启生效'
              : currentPlatform() === 'docker'
                ? 'Docker 版提供可一键复制的更新命令，在终端执行后自动替换实例'
                : currentPlatform() === 'android'
                  ? '安卓端下载最新 APK 覆盖安装，数据不丢失'
                  : '检测新版本并按平台提示更新方式'}>
              <button className="btn sm primary" onClick={onCheckUpdate}><RefreshCw size={14} /> {t('检查更新')}</button>
            </SettingsRow>
            {isDesktopApp() && (
              <SettingsRow title={t('静默更新')} desc={autoUpdEnabled ? t('已开启 · 空闲时自动下载、安装并重启') : t('已关闭 · 需手动下载，下载后自动安装重启')}>
                <SilentUpdateSwitch checked={autoUpdEnabled} onChange={v => { setAutoUpdEnabled(v); saveAutoUpdateEnabled(v) }} />
              </SettingsRow>
            )}
            {isDesktopApp() && (
              <SettingsRow title={t('更新诊断日志')} desc={t('记录检查、下载、安装各环节（不含凭据），更新异常时可打开目录取 diag.log 定位')}>
                <span style={{ display: 'flex', gap: 6 }}>
                  <button className="btn sm" onClick={() => {
                    void readUpdateDiag().then(txt => {
                      if (!txt.trim()) { notify(t('暂无诊断日志')); return }
                      void navigator.clipboard.writeText(txt).then(() => notify(t('诊断日志已复制')))
                    }).catch(() => notify(t('暂无诊断日志')))
                  }}>{t('复制日志')}</button>
                  <button className="btn sm" onClick={() => { void openUpdateDiagDir().catch(() => notify(t('打开目录失败'))) }}>{t('打开目录')}</button>
                </span>
              </SettingsRow>
            )}
          </SettingsSection>)}

          {dataSub === 'datamgmt' && (<SettingsSection title="数据管理" desc="备份、恢复与清理" icon={HardDrive} tone="amber">
            <SettingsRow title="清空全部数据" desc="删除全部账户、额度、签到、用量记录与 AI 聊天历史（含归档）；设置与保险箱保留">
              {confirmClear ? (
                <span style={{ display: 'flex', gap: 6 }}>
                  <button className="btn sm danger" onClick={() => { onClear(); setConfirmClear(false) }}>{t('确认清空')}</button>
                  <button className="btn sm ghost" onClick={() => setConfirmClear(false)}>{t('取消')}</button>
                </span>
              ) : <button className="btn sm danger" onClick={() => setConfirmClear(true)}><Trash2 size={13} /> {t('清空')}</button>}
            </SettingsRow>
            <SettingsRow title="清空历史与数据" desc="按类别勾选要清空的数据（可多选），执行前会再次确认">
              <button className="btn sm danger" disabled={clearSel.length === 0} onClick={() => setClearConfirmOpen(true)}>
                <Trash2 size={13} /> {t('清空所选')}{clearSel.length > 0 ? `（${clearSel.length}）` : ''}
              </button>
            </SettingsRow>
            <div className="clear-cat-list">
              {CLEAR_CATS.map(c => (
                <div key={c.key} className="clear-cat">
                  <div className="clear-cat-text"><span>{t(c.label)}</span><small>{t(c.hint)}</small></div>
                  <Toggle danger checked={clearSel.includes(c.key)} onChange={() => toggleClearCat(c.key)} />
                </div>
              ))}
            </div>
          </SettingsSection>)}
          {clearConfirmOpen && (
            <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setClearConfirmOpen(false) }}>
              <div className="modal" style={{ maxWidth: 420 }}>
                <div className="modal-head"><h3>{t('确认清空')}</h3><button className="icon-btn" onClick={() => setClearConfirmOpen(false)}><X size={18} /></button></div>
                <div className="modal-body">
                  <div style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 10 }}>{t('以下数据将被永久删除，无法恢复：')}</div>
                  <ul style={{ margin: '0 0 6px', paddingLeft: 18, fontSize: 13, lineHeight: 1.9 }}>
                    {CLEAR_CATS.filter(c => clearSel.includes(c.key)).map(c => <li key={c.key}>{t(c.label)}</li>)}
                  </ul>
                  {clearSel.includes('api') && <div style={{ fontSize: 12, color: 'var(--red)' }}>{t('含 API 密钥：点「确认清空」后会先要求完成一次备份，备份成功才会真正执行清空。')}</div>}
                </div>
                <div className="modal-foot">
                  <button className="btn" onClick={() => setClearConfirmOpen(false)}>{t('取消')}</button>
                  <button className="btn danger" onClick={() => { onClearData?.(clearSel); setClearSel([]); setClearConfirmOpen(false) }}>{t('确认清空')}</button>
                </div>
              </div>
            </div>
          )}

          {dataSub === 'sync' && (<SettingsSection title="数据备份" desc="导出/导入完整数据文件，不依赖云同步" icon={Database} tone="green">
            <SettingsRow title="导出完整备份" desc="账户、额度、签到、用量与设置导出为一个 JSON 文件。完整备份含 Key 加密密文与保险箱盐/校验记录（不含明文、也不含主密码），拿到文件的人可离线猜测主密码，请像保管密钥一样保管此文件；不含密文的普通导出（CSV 等）则不带密钥材料">
              <button className="btn sm" onClick={doExportBackup}><Download size={13} /> {t('导出备份')}</button>
            </SettingsRow>
            <SettingsRow title="导入备份" desc="用备份文件覆盖当前全部数据；导入前会自动把当前数据另存到本机（localStorage），后悔了可用那份文件再导回">
              <button className="btn sm" onClick={() => backupInputRef.current?.click()}><Upload size={13} /> {t('选择备份文件')}</button>
              <input ref={backupInputRef} type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={e => void onBackupFile(e)} />
            </SettingsRow>
            {isDesktopApp() && (
              <SettingsRow title="保存到 iCloud Drive" desc="把一份完整备份文件写进这台电脑的 iCloud Drive 文件夹，自动同步到你的 iCloud（内容与导出备份一致，密钥为密文）">
                <button className="btn sm" disabled={icloudBusy} onClick={() => void doIcloudSave()}>{icloudBusy ? '保存中…' : '保存一份到 iCloud'}</button>
              </SettingsRow>
            )}
          </SettingsSection>)}

          {dataSub === 'datamgmt' && isDesktopApp() && (<>
          {!phoneShell && isDesktopApp() && (
          <SettingsSection title="照片图库授权" desc="macOS 要求获得许可后，AI 魔方才能读取照片图库与它的数据库（仅本机）" icon={Folder} tone="blue">
            <SettingsRow title="照片权限" desc="点「打开系统照片权限」去系统设置里给 AI 魔方打开开关（请选完全访问）；或点「触发授权弹窗」让系统直接弹窗询问。应用更新后若再被问一次，是安装包签名变化所致，重新允许即可">
              <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="btn sm" onClick={() => void openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Photos')}>打开系统照片权限</button>
                <button className="btn sm" onClick={() => void probePhotosAccess()}>触发授权弹窗</button>
              </span>
            </SettingsRow>
            <SettingsRow title="授权后能看到什么" desc="图库会读照片数据库，把全部照片和视频都列出来；只在 iCloud 云端、本机还没下载的会标「iCloud 云端」，在照片 App 里打开一次下载到本机后，回到图库刷新即可查看">
              <span style={{ fontSize: 12, color: 'var(--text-3)' }}>授权后回图库点刷新生效</span>
            </SettingsRow>
          </SettingsSection>
          )}
          <SettingsSection title="数据存储" desc="为三类文件指定本机存放文件夹；设置只保存在此设备，不云同步" icon={Folder} tone="blue">
            <SettingsRow title="数据存储" desc="总开关：开启后下面三类各有独立开关，互不影响；关闭则全部按默认方式存放">
              <Toggle checked={storagePrefs.enabled} onChange={v => patchStorage({ ...storagePrefs, enabled: v }, v)} />
            </SettingsRow>
            <SettingsRow title="API Key 存放" desc="全部 Key 生成一份密文清单文件（apikeys.json）放进所选文件夹，增删改后自动更新；密钥备份也默认存到这里">
              <Toggle checked={storagePrefs.apikey.enabled} disabled={!storagePrefs.enabled} onChange={v => patchStorage({ ...storagePrefs, apikey: { ...storagePrefs.apikey, enabled: v } }, v)} />
            </SettingsRow>
            {storagePrefs.enabled && storagePrefs.apikey.enabled && (
              <SettingsRow title="存放文件夹">
                <StorageDirPicker dir={storagePrefs.apikey.dir} onPick={() => void pickStorageDir('apikey')} />
              </SettingsRow>
            )}
            <SettingsRow title="AI 助手文件存放" desc="导出的对话记录、归档会话（自动存为一问一答的 md 文件）默认放进所选文件夹">
              <Toggle checked={storagePrefs.ai.enabled} disabled={!storagePrefs.enabled} onChange={v => patchStorage({ ...storagePrefs, ai: { ...storagePrefs.ai, enabled: v } })} />
            </SettingsRow>
            {storagePrefs.enabled && storagePrefs.ai.enabled && (
              <SettingsRow title="存放文件夹">
                <StorageDirPicker dir={storagePrefs.ai.dir} onPick={() => void pickStorageDir('ai')} />
              </SettingsRow>
            )}
            <SettingsRow title="图像/视频存放" desc="AI 图像、AI 视频生成完成后自动存进所选文件夹；手动点保存时也默认存这里">
              <Toggle checked={storagePrefs.media.enabled} disabled={!storagePrefs.enabled} onChange={v => patchStorage({ ...storagePrefs, media: { ...storagePrefs.media, enabled: v } })} />
            </SettingsRow>
            {storagePrefs.enabled && storagePrefs.media.enabled && (
              <SettingsRow title="存放文件夹">
                <StorageDirPicker dir={storagePrefs.media.dir} onPick={() => void pickStorageDir('media')} />
              </SettingsRow>
            )}
          </SettingsSection>
          </>)}

          {pendingImport && (
            <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setPendingImport(null) }}>
              <div className="modal" style={{ maxWidth: 440 }}>
                <div className="modal-head"><h3 style={{ margin: 0 }}>{t('确认导入备份')}</h3><button className="icon-btn" onClick={() => setPendingImport(null)}><X size={18} /></button></div>
                <div className="modal-body">
                  <p style={{ fontSize: 13, lineHeight: 1.7, marginTop: 0 }}>
                    {t('备份内容：账户 {a} 个 · 用量 {u} 条 · 签到 {c} 条 · 额度快照 {q} 条。', { a: pendingImport.summary.accounts, u: pendingImport.summary.usage, c: pendingImport.summary.checkins, q: pendingImport.summary.quotas })}
                  </p>
                  <p style={{ fontSize: 13, lineHeight: 1.7, color: '#dc2626' }}>
                    {t('导入将覆盖当前全部数据（导入前会自动另存当前数据到本机）。备份里的密钥是密文，导入后请用备份来源设备的同一主密码解锁保险箱。')}
                  </p>
                </div>
                <div className="modal-foot">
                  <button className="btn" onClick={() => setPendingImport(null)}>{t('取消')}</button>
                  <button className="btn primary" onClick={() => { onImportBackup(pendingImport.state); setPendingImport(null) }}>{t('确认导入并覆盖')}</button>
                </div>
              </div>
            </div>
          )}

          {dataSub === 'datamgmt' && (<div className="set-grid-2">
            <SettingsSection title="数据概览" desc="当前本地存储的内容" icon={Database} tone="blue">
              <div className="set-stat"><span>{t('账户')}</span><b>{state.accounts.length}</b></div>
              <div className="set-stat"><span>{t('额度快照')}</span><b>{state.quotas.length}</b></div>
              <div className="set-stat"><span>{t('签到记录')}</span><b>{state.checkins.length}</b></div>
              <div className="set-stat"><span>{t('用量记录')}</span><b>{state.usage.length}</b></div>
            </SettingsSection>
            <SettingsSection title="关于" desc="版本与合规说明" icon={Info} tone="indigo">
              <div className="set-stat"><span>{t('版本')}</span><b className="mono">v{APP_VERSION}</b></div>
              <div className="set-stat"><span>{t('定位')}</span><b style={{ fontSize: 12 }}>{t('本地优先 · 个人资源管理工具')}</b></div>
              <div className="set-about-note"><ShieldCheck size={14} /> {t('数据仅存本机，密钥经 AES-256-GCM 加密，不上传明文')}</div>
            </SettingsSection>
          </div>)}
        </>}

        {setTab === 'security' && <>
          {subTabChips('security', secSub)}
          {secSub === 'audit' && (<SettingsSection title="操作审计日志" desc="查看/复制/删除 Key、导出、改密码、云登录等敏感操作的时间线（只记动作，不记密钥内容；随云同步跨端合并）" icon={ClipboardList} tone="indigo">
            {(auditEntries ?? []).length === 0
              ? <div style={{ fontSize: 12.5, color: 'var(--text-3)', padding: '6px 2px' }}>{t('暂无审计记录。进行查看 Key、导出备份等敏感操作后会出现在这里。')}</div>
              : <>
                <div className="audit-list">
                  {[...(auditEntries ?? [])].slice(-30).reverse().map(e => (
                    <div key={e.id} className="audit-row">
                      <span className="audit-time">{new Date(e.at).toLocaleString(locale())}</span>
                      <span className="audit-action">{t(e.action)}</span>
                      {e.detail && <span className="audit-detail">{e.detail}</span>}
                    </div>
                  ))}
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
                  <button className="btn sm ghost" onClick={onClearAudit}>{t('清空日志')}</button>
                </div>
              </>}
          </SettingsSection>)}
          {secSub === 'vault' && (<><SettingsSection title="密钥保险箱" desc="本地 AES-256-GCM 加密存储" icon={ShieldCheck} tone="green">
            <SettingsRow title="保险箱状态" desc={s.vaultInitialized ? '已启用 · API Key 加密保存' : '未创建 · API Key 将无法加密保存'}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className={`set-status-dot ${s.vaultInitialized ? 'ok' : ''}`} />
                <button className="btn sm" onClick={onOpenVault}>{s.vaultInitialized ? t('管理') : t('创建')}</button>
              </div>
            </SettingsRow>
            <SettingsRow title="解锁方式" desc={onBioAvailable
              ? (bioLabel.includes('人脸') ? t('可选密码或系统人脸解锁（Face ID）') : t('可选密码或系统生物识别解锁（{bio}）', { bio: t(bioLabel) }))
              : '当前设备不支持生物识别，仅可用密码'}>
              <select className="select" style={{ width: 150 }} value={bioSwitchOpen ? 'biometric' : s.unlockMethod}
                onChange={e => {
                  const m = e.target.value as 'biometric' | 'password'
                  if (m === 'password') {
                    clearBiometricPassword()
                    void unbindVaultPasswordNative()
                    onChange({ unlockMethod: 'password' })
                    setBioSwitchOpen(false)
                  } else if (m === 'biometric' && onBioAvailable) {
                    setBioSwitchPwd('')
                    setBioSwitchOpen(true)
                  }
                }}>
                <option value="password">{t('密码解锁')}</option>
                {onBioAvailable && <option value="biometric">
                  {bioLabel.includes('人脸') ? t('系统人脸解锁 (Face ID)') : bioLabel.includes('触控') ? t('系统触控解锁 (Touch ID)') : t('{bio}解锁', { bio: t(bioLabel) })}
                </option>}
              </select>
            </SettingsRow>
            {onBioAvailable && s.vaultInitialized && (
              <SettingsRow title={t('{bio}快速解锁', { bio: t(bioLabel) })} desc={t('验证{bio}后直接进入 API Key 管理页并解锁密钥（仅作用于该页）', { bio: t(bioLabel) })}>
                <button className="btn sm" onClick={onBioUnlock}><Fingerprint size={14} /> {t('验证解锁')}</button>
              </SettingsRow>
            )}
            {bioSwitchOpen && (
              <div className="set-inline-panel">
                <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10 }}>{t('输入主密码以启用{bio}解锁（验证后本机保存）', { bio: t(bioLabel) })}</div>
                <div className="field">
                  <input className="input" type="password" autoFocus placeholder={t('主密码')} value={bioSwitchPwd}
                    onChange={e => setBioSwitchPwd(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && bioSwitchPwd) void enableBio() }} />
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <button className="btn sm primary" disabled={bioSwitchBusy || !bioSwitchPwd} onClick={() => void enableBio()}>{t('确认启用')}</button>
                  <button className="btn sm" onClick={() => { setBioSwitchOpen(false); setBioSwitchPwd('') }}>{t('取消')}</button>
                </div>
              </div>
            )}
            {keychainAvailable() && (
              <SettingsRow title="在这台设备上保持解锁" desc="默认关闭，打开才生效。开启后在本机手动解锁一次，主密码会加密保存在这台设备上（桌面端存本机加密文件、手机端存系统钥匙串），不上传云端；以后打开 App 自动解锁，聊天、健康检查不用再输密码。注意：保持解锁不等于主密码保护——能以你的本机用户身份读取这台设备文件的人，可以恢复 Key 的使用能力（查看 Key 明文和删除 Key 时仍会当场再验一次，只验保险箱主密码或指纹，不会要系统密码）。桌面端不使用系统钥匙串（避免更新后弹系统密码窗），副本与设备密钥以仅当前用户可读的本机文件保存。关掉会立即删掉本机保存的记录，回到每次重启输密码。此设置只保存在本设备">
                <Toggle checked={keepUnlocked} onChange={v => {
                  setKeepUnlocked(v)
                  void applyKeepUnlockedChange(v)
                  // 打开时若本会话已解锁，立即补写钥匙串条目，不必等下次解锁
                  if (v && sessionPwd) void keychainStoreMasterPassword(sessionPwd)
                  notify(v ? '已开启保持解锁（本机；不等于主密码保护）' : '已关闭保持解锁，本机记录已删除')
                }} />
              </SettingsRow>
            )}
            <SettingsRow title="闲置自动上锁" desc="解锁后无操作达到此时长，自动清空会话密码并重新上锁（活动会重置计时）">
              <select className="select" style={{ width: 150 }} value={s.autoLockMinutes ?? 0} onChange={e => onChange({ autoLockMinutes: Number(e.target.value) })}>
                <option value={0}>{t('关闭')}</option>
                <option value={1}>{t('{n} 分钟', { n: 1 })}</option>
                <option value={5}>{t('{n} 分钟', { n: 5 })}</option>
                <option value={15}>{t('{n} 分钟', { n: 15 })}</option>
                <option value={30}>{t('{n} 分钟', { n: 30 })}</option>
              </select>
            </SettingsRow>
            <SettingsRow title="修改主密码" desc="需用原密码验证，所有密钥将重新加密">
              <button className="btn sm" onClick={() => {
                const known = sessionPwd || getBiometricPassword() || ''
                setOldPwd(known); setNewPwd(''); setConfirmPwd(''); setPwdOpen(true)
              }} disabled={!s.vaultInitialized}>{t('修改')}</button>
            </SettingsRow>
            <SettingsRow title="重置保险箱" desc="清除所有密钥与密码，不可恢复">
              {confirmReset ? (
                <span style={{ display: 'flex', gap: 6 }}>
                  <button className="btn sm danger" onClick={() => { onResetVault(); setConfirmReset(false) }}>{t('确认重置')}</button>
                  <button className="btn sm ghost" onClick={() => setConfirmReset(false)}>{t('取消')}</button>
                </span>
              ) : (
                <button className="btn sm danger" onClick={() => setConfirmReset(true)} disabled={!s.vaultInitialized}>{t('重置')}</button>
              )}
            </SettingsRow>
          </SettingsSection>
          <p className="set-note"><Lock size={13} /> {t('主密码用于派生加密密钥；开启「在这台设备上保持解锁」时，主密码只会加密保存在本设备上（桌面端为本机加密文件、手机端为系统钥匙串），绝不上传云端。')}</p></>)}
        </>}
      </div>

      {pwdOpen && (
        <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) { setPwdOpen(false); setOldPwd(''); setNewPwd(''); setConfirmPwd('') } }}>
          <div className="modal" style={{ maxWidth: 400 }}>
            <div className="modal-head"><h3>{t('修改主密码')}</h3><button className="icon-btn" onClick={() => { setPwdOpen(false); setOldPwd(''); setNewPwd(''); setConfirmPwd('') }}><X size={18} /></button></div>
            <div className="modal-body">
              <div className="field">
                <label>{t('原主密码')}</label>
                <input className="input" type="text" autoFocus placeholder={t('输入当前主密码')} value={oldPwd} onChange={e => setOldPwd(e.target.value)} />
              </div>
              <div className="field">
                <label>{t('新主密码（至少 {n} 位）', { n: MASTER_PASSWORD_MIN_LENGTH })}</label>
                <input className="input" type="password" placeholder={t('输入新主密码')} value={newPwd} onChange={e => setNewPwd(e.target.value)} />
                {newPwd && <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 6 }}>{t('强度：{label}。{hint}', { label: assessMasterPasswordStrength(newPwd).label, hint: assessMasterPasswordStrength(newPwd).hint })}</div>}
              </div>
              <div className="field">
                <label>{t('确认新密码')}</label>
                <input className="input" type="password" placeholder={t('再次输入新主密码')} value={confirmPwd} onChange={e => setConfirmPwd(e.target.value)} />
              </div>
            </div>
            <div className="modal-foot" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => { setPwdOpen(false); setOldPwd(''); setNewPwd(''); setConfirmPwd('') }}>{t('取消')}</button>
              <button className="btn primary" disabled={pwdBusy || !oldPwd || !newPwd} onClick={async () => {
                if (!assessMasterPasswordStrength(newPwd).ok) { notify(`新密码至少 ${MASTER_PASSWORD_MIN_LENGTH} 位`); return }
                if (newPwd !== confirmPwd) { notify('两次新密码不一致'); return }
                setPwdBusy(true)
                try {
                  await onChangePassword(oldPwd, newPwd)
                  setPwdOpen(false); setOldPwd(''); setNewPwd(''); setConfirmPwd('')
                  notify('主密码已修改，密钥已重新加密')
                } catch (e: any) { notify(e.message ?? '修改失败') }
                finally { setPwdBusy(false) }
              }}>{t('确认修改')}</button>
            </div>
          </div>
        </div>
      )}

    </>
  )
}

