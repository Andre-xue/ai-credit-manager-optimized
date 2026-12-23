// v0.1.715 DUP-04 大文件拆分：Key 管理视图（筛选/分组/列表）。
// 原 App.tsx 对应段落整块移入，逻辑与 JSX 原样保留，行为不变。
import { useEffect, useRef, useState } from 'react'
import { t, locale } from '../../core/i18n'
import { VOICE_KEY_PROVIDER } from '../../core/keyUrls'
import { KeyRound, Plus, ShieldCheck, Trash2, RefreshCw, Check, Lock, Unlock, Download, X, Copy, Eye, EyeOff, Pencil, HeartPulse, Loader2, Activity, ClipboardPaste, ChevronDown, SlidersHorizontal } from 'lucide-react'
import { AppState, CreditUnit } from '../../core/types'
import { isLocalProvider } from '../../core/types'
import { PROVIDER_MAP } from '../../data/providers'
import { latestQuota } from '../../core/store'
import { HoldToConfirm } from '../HoldToConfirm'
import { resolveBiometricVaultPassword } from '../../core/biometric'
import { copyKeyWithAutoClear } from '../../core/clipboard'
import { saveExportFile } from '../../core/saveFile'
import { buildEnvExport, buildJsonExport, type ToolExportItem } from '../../core/toolExport'
import { isVaultInitialized, verifyVault, encryptSecret, decryptSecret, fingerprint } from '../../core/crypto'
import { formatUsageBalance, errorText } from '../../core/adapters'
import { getAdapterWithPlugins } from '../../core/pluginRuntime'
import { noteCategory } from '../../core/io'
import { biometricAvailable } from '../../core/openExternal'
import { useOverlayRegistration } from '../../core/navBack'
import { NOTE_CATEGORIES, categoryFromNote, isVoiceConfigAccount, VOICE_CONFIG_DISPLAY } from '../../core/modelCategories'
import { effectiveKeyGroups, createKeyGroup, renameKeyGroup, deleteKeyGroup } from '../../core/keyGroups'
import { checkKeyHealth, loadKeyHealth, saveKeyHealth, HEALTH_LABEL, type KeyHealthResult } from '../../core/healthCheck'
import { KEY_FILTER_ALL, KEY_FILTER_NONE, keyCategories, keyGroups, keyPlatforms, filterKeyAccounts, keyQuotaStats, quotaSelectionDisplay, isAccountEnabled, type KeyQuotaStats } from '../../core/keyFilters'
import { UNIT_LABEL, ProviderLogo, KeyPageButton, Pager, SelectionBar, Toggle, GlobalRefreshButton } from './shared'
import { KeyRevealModal, UnlockModal, KeyEditModal } from './unlockModals'

export function QuotaFilterDropdown({ value, stats, onChange }: { value: string; stats: KeyQuotaStats; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey) }
  }, [open ])
  const cur = quotaSelectionDisplay(value, stats, { all: t('全部'), none: t('未分组') })
  const items: { value: string; name: string; count: number; remain: number }[] = [
    { value: KEY_FILTER_ALL, name: t('全部'), count: stats.all.count, remain: stats.all.remain },
    ...stats.byGroup.map(g => ({ value: g.group, name: g.group, count: g.count, remain: g.remain })),
    { value: KEY_FILTER_NONE, name: t('未分组'), count: stats.none.count, remain: stats.none.remain },
  ]
  return (
    <div className="keys-quota-dd" ref={ref}>
      <button type="button" className="btn sm keys-quota-btn" onClick={() => setOpen(o => !o)} title={t('按分组看剩余额度并筛选')} aria-haspopup="listbox" aria-expanded={open}>
        <span className="keys-quota-btn-text">{t('额度 · {g} ¥{remain}', { g: cur.name, remain: cur.remain })}</span> <ChevronDown size={14} />
      </button>
      {open && (
        <div className="keys-quota-menu" role="listbox">
          {items.map(it => (
            <button type="button" key={it.value} role="option" aria-selected={value === it.value}
              className={`keys-quota-item ${value === it.value ? 'on' : ''}`}
              onClick={() => { onChange(it.value); setOpen(false) }}>
              <span>{t('{g} · {n} 个账户 · 剩余 ¥{remain}', { g: it.name, n: it.count, remain: it.remain.toFixed(1) })}</span>
              {value === it.value && <Check size={14} />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** 分组管理弹窗（v0.1.527）：自建 / 改名 / 删除分组；删组时组内账户回落未分组，绝不删账户 */
export function GroupManagerModal({ groups, counts, onClose, onCreate, onRename, onDelete }: {
  groups: string[]
  counts: Record<string, number>
  onClose: () => void
  onCreate: (name: string) => boolean
  onRename: (oldName: string, newName: string) => boolean
  onDelete: (name: string) => void
}) {
  const [newName, setNewName] = useState('')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [confirmDel, setConfirmDel] = useState<string | null>(null)
  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 460 }}>
        <div className="modal-head"><h3 style={{ margin: 0 }}>{t('管理分组')}</h3><button className="icon-btn" onClick={onClose}><X size={18} /></button></div>
        <div className="modal-body">
          <div style={{ fontSize: 12.5, color: 'var(--text-2)', lineHeight: 1.6, marginBottom: 12 }}>{t('一个账户只归一个组。删除分组只会把组内账户放回「未分组」，不会删除账户。')}</div>
          <div className="group-mgr-list">
            {groups.map(g => (
              <div key={g} className="group-mgr-row">
                {renaming === g ? (
                  <>
                    <input className="input" style={{ flex: 1 }} value={draft} onChange={e => setDraft(e.target.value)} autoFocus
                      onKeyDown={e => { if (e.key === 'Enter' && onRename(g, draft)) setRenaming(null) }} />
                    <button className="btn sm primary" onClick={() => { if (onRename(g, draft)) setRenaming(null) }}>{t('保存')}</button>
                    <button className="btn sm" onClick={() => setRenaming(null)}>{t('取消')}</button>
                  </>
                ) : (
                  <>
                    <span className="group-mgr-name">{g}</span>
                    <span className="group-mgr-count">{counts[g] ?? 0}</span>
                    <button className="btn sm" onClick={() => { setRenaming(g); setDraft(g); setConfirmDel(null) }}>{t('改名')}</button>
                    {confirmDel === g ? (
                      <>
                        <span style={{ fontSize: 12, color: 'var(--red)' }}>{(counts[g] ?? 0) > 0 ? t('组内 {n} 个账户将回到未分组', { n: counts[g] ?? 0 }) : t('确定删除？')}</span>
                        <button className="btn sm danger" onClick={() => { onDelete(g); setConfirmDel(null) }}>{t('确认删除')}</button>
                        <button className="btn sm" onClick={() => setConfirmDel(null)}>{t('取消')}</button>
                      </>
                    ) : (
                      <button className="btn sm" onClick={() => setConfirmDel(g)}>{t('删除')}</button>
                    )}
                  </>
                )}
              </div>
            ))}
            {groups.length === 0 && <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>{t('还没有分组，在下面新建。')}</div>}
          </div>
          <div className="row" style={{ gap: 8, marginTop: 14 }}>
            <input className="input" style={{ flex: 1 }} value={newName} onChange={e => setNewName(e.target.value)} placeholder={t('新分组名，如：工作 / 项目')}
              onKeyDown={e => { if (e.key === 'Enter' && onCreate(newName)) setNewName('') }} />
            <button className="btn primary" onClick={() => { if (onCreate(newName)) setNewName('') }}>{t('新建分组')}</button>
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t('完成')}</button>
        </div>
      </div>
    </div>
  )
}

export function KeysView({ state, notify, onOpenVault, onRemoveKeys, onRequestBackup, onQuotaFetched, onUpdateAccount, onImportFile, onImportText, onExport, onUnlocked, initialPwd, bioLabel, onAudit, isPhone, onRefresh, refreshing: globalRefreshing, onSmartPaste, onAddAccount, stepUpRequired, usagePwd, onKeyGroupsChange }: {
  state: AppState; notify: (m: string, kind?: 'ok' | 'err') => void; onOpenVault: () => void; isPhone?: boolean;
  /** v0.1.527：分组清单变更（自建/改名/删除）写回 AppSettings.keyGroups */
  onKeyGroupsChange?: (groups: string[]) => void;
  /** v0.1.486：钥匙串自动解锁态下，删除 Key 数据必须先当场再验一次（step-up） */
  stepUpRequired?: boolean;
  /** v0.1.486：会话级 Key 使用密码（手动/自动解锁均可）：只供健康检查等「用 Key」场景解密，不用于明文展示 */
  usagePwd?: string;
  onSmartPaste?: () => void; onAddAccount?: () => void;
  onImportFile: (file?: File) => void; onImportText?: (text: string) => void; onExport: () => void;
  onRemoveKeys: (ids: string[]) => void;
  onRequestBackup: (ids: string[], title: string, confirmLabel: string, after: () => void, backupOnly?: boolean) => void;
  onQuotaFetched: (accountId: string, used: number, total: number | undefined, unit: CreditUnit) => void;
  onUpdateAccount: (id: string, patch: Partial<AppState['accounts'][number]>) => void;
  onUnlocked: (pwd: string) => void;
  onRefresh: () => void; refreshing: boolean;
  initialPwd?: string;
  bioLabel?: string
  onAudit: (action: string, detail?: string) => void
}) {
  const [unlockPwd, setUnlockPwd] = useState('')
  const [vaultPwd, setVaultPwd] = useState('')
  const [revealed, setRevealed] = useState<Record<string, string>>({})
  const [showBalance, setShowBalance] = useState<Record<string, boolean>>({})
  const [bioAvailable, setBioAvailable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [unlockOpen, setUnlockOpen] = useState(false)
  const [category, setCategory] = useState('__all__')
  const [groupFilter, setGroupFilter] = useState('__all__')
  const [platform, setPlatform] = useState('__all__')
  const [page, setPage] = useState(1)
  const [pasteImportOpen, setPasteImportOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  // v0.1.527：分组管理弹窗（账户模型目录缓存状态在 health 声明之后）
  const [groupMgrOpen, setGroupMgrOpen] = useState(false)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  const [toolExportOpen, setToolExportOpen] = useState(false)
  const [toolExportFormat, setToolExportFormat] = useState<'env' | 'json'>('env')
  const [revealKeyTarget, setRevealKeyTarget] = useState<{ id: string; label: string; plain: string } | null>(null)
  // v0.1.549：手机端筛选改底部上拉面板（类型/分组/平台三组单选，仍写既有三筛选状态）
  const [filterSheetOpen, setFilterSheetOpen] = useState(false)
  // 点眼睛查看值（余额/Key）时若未解锁：先记下待查看目标，走解锁流程，解锁成功后自动打开查看
  const [pendingView, setPendingView] = useState<{ kind: 'key' | 'balance'; id: string } | null>(null)
  // v0.1.486 step-up：钥匙串自动解锁态下删除 Key 数据，先走本页解锁验证，成功后继续原删除流程
  const pendingStepUpRef = useRef<(() => void) | null>(null)
  const guardDeleteKeys = (ids: string[], proceed: () => void) => {
    const hasKeyData = ids.some(id => {
      const a = state.accounts.find(x => x.id === id)
      return !!a?.encryptedKey && !isLocalProvider(a.providerId)
    })
    if (stepUpRequired && !vaultPwd && hasKeyData) {
      pendingStepUpRef.current = proceed
      setUnlockOpen(true)
      notify('删除 Key 数据前请先验证身份（钥匙串自动解锁不包含删除权限）')
      return
    }
    proceed()
  }
  const [refreshing, setRefreshing] = useState<Set<string>>(new Set())
  // Key 健康检查：结果存本地（healthCheck.ts），逐个/全部探测 /v1/models
  const [health, setHealth] = useState<Record<string, KeyHealthResult>>(() => loadKeyHealth())
  // v0.1.530：模型目录缓存仍由健康检查写入（saveAccountModels），编辑弹窗打开时
  // 直接 loadAccountModels 读；列表行内已不渲染分布计数，故此处不再镜像一份 state。
  const [checking, setChecking] = useState<Set<string>>(new Set())
  const runHealthCheck = async (list: AppState['accounts']) => {
    const targets = list.filter(a => !checking.has(a.id))
    if (!targets.length) return
    setChecking(s => new Set([...s, ...targets.map(a => a.id)]))
    let okN = 0, badN = 0, skipN = 0
    await Promise.all(targets.map(async a => {
      const eff = { ...a, apiUrl: a.apiUrl || PROVIDER_MAP[a.providerId]?.apiBaseUrl || '' }
      // 明文展示仍只认本页解锁（revealed）；健康检查是「用 Key 本身」的场景，
      // v0.1.486 起可用会话密码（含钥匙串自动解锁）解密探测，但不写入 revealed、不展示明文
      let plain = revealed[a.id]
      if (!plain && usagePwd && a.encryptedKey) {
        try { plain = await decryptSecret(a.encryptedKey, usagePwd) } catch { /* 解不开按未解锁跳过 */ }
      }
      const r = await checkKeyHealth(eff, plain)
      if (r.status === 'ok') okN++; else if (r.status === 'skipped') skipN++; else badN++
      setHealth(prev => { const next = { ...prev, [a.id]: r }; saveKeyHealth(next); return next })
      setChecking(s => { const n = new Set(s); n.delete(a.id); return n })
    }))
    if (list.length > 1) notify(t('健康检查完成：正常 {ok}{bad}{skip}', { ok: okN, bad: badN ? t(' · 异常 {n}', { n: badN }) : '', skip: skipN ? t(' · 跳过 {n}（未解锁或无地址）', { n: skipN }) : '' }))
  }
  // v0.1.550：单账户手动刷新余额/查用量在停用态拦截并给提示（自动巡检与「刷新全部」
  // 在 refreshAllBalances 内已统一跳过停用账户）；返回 true 才继续原刷新流程。
  const guardRefreshEnabled = (a: AppState['accounts'][number]): boolean => {
    if (isAccountEnabled(a)) return true
    notify(t('该账户已停用，先启用再刷新余额'))
    return false
  }
  const PAGE_SIZE = 5 // v0.1.597 Ethan 定：Key 表格每页 5 组（桌面表格与手机卡片同口径）
  const keyAccounts = state.accounts.filter(a => a.encryptedKey)

  useEffect(() => { void biometricAvailable().then(setBioAvailable) }, [])
  // 全局自动上锁事件：同步锁上本页（清掉本页会话密码与已显示的明文）
  useEffect(() => {
    const onAutoLock = () => { setVaultPwd(''); setRevealed({}); setUnlockOpen(false); setShowBalance({}); setPendingView(null); setRevealKeyTarget(null) }
    window.addEventListener('acm-autolock', onAutoLock)
    return () => window.removeEventListener('acm-autolock', onAutoLock)
  }, [])
  // 筛选条件变化时重置页码
  useEffect(() => { setPage(1) }, [category, platform])

  const unlockWith = async (pwd: string, viaBio = false): Promise<boolean> => {
    setBusy(true)
    try {
      const ok = await verifyVault(pwd)
      if (!ok) {
        // 633：指纹取回的是旧凭据时不误报「主密码错误」，明示失效并回落密码输入
        notify(viaBio ? t('指纹保存的凭据已失效，请输入主密码解锁') : t('主密码错误'), 'err')
        return false
      }
      const decrypted: Record<string, string> = {}
      for (const a of keyAccounts) {
        try { decrypted[a.id] = await decryptSecret(a.encryptedKey!, pwd) } catch { /* skip */ }
      }
      setRevealed(decrypted)
      setVaultPwd(pwd)
      onUnlocked(pwd)
      setUnlockPwd('')
      setUnlockOpen(false)
      notify('已解锁，密钥已明文展示')
      // v0.1.486 step-up：解锁前发起的删除（自动解锁态）在验证通过后继续走备份门禁流程
      const stepUpAction = pendingStepUpRef.current
      pendingStepUpRef.current = null
      if (stepUpAction) stepUpAction()
      // 解锁前点过眼睛查看某个值：解锁成功后自动完成那次查看
      if (pendingView) {
        const pv = pendingView
        setPendingView(null)
        if (pv.kind === 'balance') {
          setShowBalance(s => ({ ...s, [pv.id]: true }))
        } else {
          const acc = keyAccounts.find(a => a.id === pv.id)
          if (acc && decrypted[pv.id]) { onAudit('查看Key', acc.label); setRevealKeyTarget({ id: acc.id, label: acc.label, plain: decrypted[pv.id] }) }
          else if (acc) notify('该 Key 解密失败，无法查看', 'err')
        }
      }
      return true
    } finally { setBusy(false) }
  }

  /** 锁定保险箱：清掉本页会话密码与全部已显示明文（桌面工具条与手机状态条共用同一动作） */
  const lockVault = () => { setRevealed({}); setVaultPwd(''); setUnlockPwd(''); setRevealKeyTarget(null); setShowBalance({}); setPendingView(null); notify('已锁定') }

  // 从设置页指纹/人脸解锁跳转进来时，用带入的已验证密码自动解锁本页
  const autoUnlockedRef = useRef('')
  useEffect(() => {
    if (initialPwd && initialPwd !== autoUnlockedRef.current && !vaultPwd) {
      autoUnlockedRef.current = initialPwd
      void unlockWith(initialPwd)
    }
  }, [initialPwd])

  /** 从备注提取分类：取 [ xxx ] 或冒号前的部分（keyFilters 内部同口径，旧名已映射新名） */
  const categoryOf = noteCategory
  /** 平台类型徽标显示名（v0.1.527）：语音配置账户显示「语音（配置）型」，其余按备注分类（旧名已映射） */
  const typeDisplayOf = (a: AppState['accounts'][number]) => isVoiceConfigAccount(a.providerId, a.note) ? VOICE_CONFIG_DISPLAY : categoryFromNote(a.note)
  // v0.1.527：类型筛选 = 新清单全量 ∪ 实际出现的类型，每项带条数（渲染处计算）
  const categories = Array.from(new Set([...NOTE_CATEGORIES, ...keyCategories(keyAccounts)]))
  /** 实际在用的分组名（额度统计口径不变，只统在用组） */
  const groupsInUse = keyGroups(keyAccounts)
  /** 分组清单（v0.1.527 可管理）：管理清单 ∪ 在用组名（未管理过时以预置用途组打底） */
  const groups = effectiveKeyGroups(state.settings.keyGroups, groupsInUse)
  /** 平台筛选列表：只列有账户的平台（v0.1.479 新增维度） */
  const platforms = keyPlatforms(keyAccounts)
  /** 「额度」下拉数据：计数按 keyAccounts、剩余按全部账户成员集（与旧版分组额度胶囊同口径） */
  const quotaStats = keyQuotaStats(keyAccounts, state.accounts, state.quotas, groupsInUse)
  const filtered = filterKeyAccounts(keyAccounts, { category, group: groupFilter, platform })
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const currentPage = Math.min(page, totalPages)
  const pageItems = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)

  /** 手机端账户卡片：与桌面表格同一套数据/操作，纵向排布（表格在窄屏会被挤压错位，故手机端不用表格） */
  const renderKeyCard = (a: AppState['accounts'][number]) => {
    const provider = PROVIDER_MAP[a.providerId]
    const plain = revealed[a.id]
    const q = latestQuota(state.quotas, a.id)
    const balance = q ? `${(q.total - q.used).toLocaleString()} ${t(UNIT_LABEL[q.unit])}` : t('未录入')
    const adapter = getAdapterWithPlugins(a.providerId)
    const h = health[a.id]
    const busyH = checking.has(a.id)
    return (
      <div className={`key-card${isAccountEnabled(a) ? '' : ' off'}`} key={a.id}>
        <div className="key-card-head">
          <input type="checkbox" checked={selectedKeys.has(a.id)} onChange={e => {
            const next = new Set(selectedKeys)
            if (e.target.checked) next.add(a.id); else next.delete(a.id)
            setSelectedKeys(next)
          }} />
          <ProviderLogo provider={provider} size={30} />
          <div className="key-card-title">
            <div className="key-name" title={a.label}>{a.label} <span className="type-badge">{typeDisplayOf(a)}</span>{!isAccountEnabled(a) && <span className="off-badge">{t('已停用')}</span>}</div>
            <div className="key-sub">{provider?.shortName ?? a.providerId}</div>
          </div>
          <button className={`health-badge ${busyH ? 'checking' : h ? h.status : 'none'}`} disabled={busyH}
            title={busyH ? t('正在检查…') : h ? t('{label}：{msg}{lat}（{time}）· 点击重新检查', { label: t(HEALTH_LABEL[h.status]), msg: h.message, lat: h.status === 'ok' && h.latencyMs ? `（${h.latencyMs}ms）` : '', time: new Date(h.checkedAt).toLocaleString(locale()) }) : t('未检查 · 点击检查该 Key 是否可用')}
            onClick={() => void runHealthCheck([a])}>
            {busyH ? <Loader2 size={16} style={{ animation: 'acm-spin 1s linear infinite' }} /> : <HeartPulse size={16} />}
          </button>
          {/* v0.1.550：启用/停用果冻开关（549 预览定版的右侧槽位）；外层给 ≥44px 热区，
              与健康徽标并列不挤版面。切换即时生效、无确认（可逆操作） */}
          <span className="key-card-toggle" title={t('启用或停用该账户')}>
            <Toggle checked={isAccountEnabled(a)} onChange={v => onUpdateAccount(a.id, { enabled: v })} />
          </span>
        </div>
        <div className="key-card-row">
          <span className="key-card-label">{t('余额')}</span>
          <div className="row" style={{ gap: 5 }}>
            {showBalance[a.id] && <span className="mono" style={{ fontSize: 12 }}>{balance}</span>}
            <button className="icon-btn" title={showBalance[a.id] ? t('隐藏余额') : t('显示余额（需先解锁保险箱）')}
              onClick={() => {
                if (showBalance[a.id]) { setShowBalance(s => ({ ...s, [a.id]: false })); return }
                if (vaultPwd) { setShowBalance(s => ({ ...s, [a.id]: true })); return }
                setPendingView({ kind: 'balance', id: a.id })
                setUnlockOpen(true)
              }}>{showBalance[a.id] ? <EyeOff size={14} /> : <Eye size={14} />}</button>
            {adapter.supported && <button className="icon-btn" title={t('刷新官方余额')}
              disabled={refreshing.has(a.id)}
              onClick={async () => {
                if (!guardRefreshEnabled(a)) return
                if (!plain) { notify('请先解锁保险箱'); return }
                setRefreshing(s => new Set(s).add(a.id))
                try {
                  const r = await adapter.fetchUsage!(plain)
                  onQuotaFetched(a.id, r.used, r.total, r.unit)
                  notify(t('余额已更新：{balance}', { balance: formatUsageBalance(r) }))
                } catch (e: any) { notify(errorText(e, '获取官方余额失败')) }
                finally { setRefreshing(s => { const n = new Set(s); n.delete(a.id); return n }) }
              }}><RefreshCw size={14} style={refreshing.has(a.id) ? { animation: 'acm-spin 1s linear infinite' } : undefined} /></button>}
          </div>
        </div>
        <div className="key-card-row">
          <span className="key-card-label">API Key</span>
          {/* v0.1.549：卡面直接给打码形态（已解锁时用真 Key 指纹；未解锁只给点状占位，
              不为了显示打码而解密——明文仍只走解锁后的查看路径） */}
          <span className="mono key-card-masked">{plain ? fingerprint(plain) : '••••••••'}</span>
          <button className="icon-btn" title={t('查看完整 Key（需先解锁保险箱）')}
            onClick={() => {
              if (plain) { onAudit('查看Key', a.label); setRevealKeyTarget({ id: a.id, label: a.label, plain }); return }
              setPendingView({ kind: 'key', id: a.id })
              setUnlockOpen(true)
            }}><Eye size={14} /></button>
        </div>
        <div className="key-card-row">
          <span className="key-card-label">{t('官方 Key 页')}</span>
          <KeyPageButton provider={provider.id === 'voice-config' && a.voiceProvider && VOICE_KEY_PROVIDER[a.voiceProvider]
            ? (PROVIDER_MAP[VOICE_KEY_PROVIDER[a.voiceProvider]] ?? provider)
            : provider} notify={notify} accountUrl={a.apiUrl} />
        </div>
        <div className="key-card-row">
          <span className="key-card-label">{t('平台类型')}</span>
          <span className="type-badge">{typeDisplayOf(a)}</span>
        </div>
        <div className="key-card-row">
          <span className="key-card-label">{t('分组')}</span>
          {a.group ? <span className="group-chip">{a.group}</span> : <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{t('未分组')}</span>}
        </div>
        <div className="key-card-actions">
          <button className="key-action" title={t('编辑')} onClick={() => setEditing(a.id)}><Pencil size={15} /></button>
          <button className="key-action" title={t('复制 Key')} onClick={async () => {
            if (!plain) { notify('请先解锁保险箱'); return }
            const okCopy = await copyKeyWithAutoClear(plain)
            if (okCopy) { onAudit('复制Key', a.label); notify('API Key 已复制（30 秒后自动清除剪贴板）') }
            else notify('复制失败，请检查浏览器权限')
          }}><Copy size={15} /></button>
          <button className="key-action" title={t('备份密钥')} onClick={() => onRequestBackup([a.id], '备份密钥', '完成备份', () => notify('备份已完成'), true)}><Download size={15} /></button>
          {adapter.supported && <button className="key-action" title={t('查询官方用量')} onClick={async () => {
            if (!guardRefreshEnabled(a)) return
            if (!plain) { notify('请先解锁保险箱'); return }
            try {
              const r = await adapter.fetchUsage!(plain)
              onQuotaFetched(a.id, r.used, r.total, r.unit)
              notify(r.remaining !== undefined || r.label ? t('查询成功：{balance}', { balance: formatUsageBalance(r) }) : t('查询成功：已用 {used} {unit}', { used: r.used.toLocaleString(), unit: r.unit }))
            } catch (e: any) { notify(errorText(e, '查询失败')) }
          }}><RefreshCw size={15} /></button>}
          <HoldToConfirm title={isLocalProvider(a.providerId) ? t('删除本地模型') : t('删除前必须先备份')} onConfirm={() => guardDeleteKeys([a.id], () => onRequestBackup([a.id], '删除前必须备份', '确认删除', () => {
            onRemoveKeys([a.id])
            setSelectedKeys(prev => { const n = new Set(prev); n.delete(a.id); return n })
            setRevealed(prev => { const n = { ...prev }; delete n[a.id]; return n })
          }))} />
        </div>
      </div>
    )
  }

  // v0.1.549：Key 页浮层登记进安卓返回栈——返回键先关最顶层浮层再退视图。
  // 覆盖：筛选面板/解锁验证/编辑弹窗/分组管理/粘贴导入/工具导出/查看 Key。
  useOverlayRegistration('keys-filter-sheet', filterSheetOpen, () => setFilterSheetOpen(false))
  useOverlayRegistration('keys-unlock', unlockOpen && !vaultPwd, () => setUnlockOpen(false))
  useOverlayRegistration('keys-edit', !!editing, () => setEditing(null))
  useOverlayRegistration('keys-groups', groupMgrOpen, () => setGroupMgrOpen(false))
  useOverlayRegistration('keys-paste-import', pasteImportOpen, () => setPasteImportOpen(false))
  useOverlayRegistration('keys-tool-export', toolExportOpen, () => setToolExportOpen(false))
  useOverlayRegistration('keys-reveal', !!revealKeyTarget, () => setRevealKeyTarget(null))
  const activeFilterCount = (category !== '__all__' ? 1 : 0) + (groupFilter !== '__all__' ? 1 : 0) + (platform !== '__all__' ? 1 : 0)
  const vaultReady = isVaultInitialized()

  return (
    <>
      {isPhone ? (
        /* v0.1.549 手机形态（预览定版）：保险箱状态条 + 整宽添加账户 + 统计小条 +
           一行筛选（面板收三组条件）+ 四格常用操作；数据与回调全部复用桌面同一套，
           桌面渲染路径在下方三元的另一支、零改动。 */
        <div className="keys-phone-head">
          <div className="keys-vault-strip">
            <span className={`status-dot ${vaultPwd ? 'ok' : vaultReady ? 'busy' : 'off'}`} />
            <span className="keys-vault-text">{vaultPwd ? t('保险箱已解锁') : vaultReady ? t('保险箱未解锁') : t('保险箱未创建')}</span>
            {!vaultReady
              ? <button className="btn sm primary" onClick={onOpenVault}>{t('创建保险箱')}</button>
              : vaultPwd
                ? <button className="btn sm" onClick={lockVault}>{t('锁定')}</button>
                : <button className="btn sm primary" onClick={() => setUnlockOpen(true)}>{t('解锁')}</button>}
          </div>
          {onAddAccount && <button className="btn primary keys-add-btn" onClick={onAddAccount}><Plus size={16} /> {t('添加账户')}</button>}
          <div className="keys-stats-line">{t('共 {n} 个账户 · 额度合计 ¥{x}', { n: keyAccounts.length, x: quotaStats.all.remain.toFixed(1) })}</div>
          <div className="keys-phone-filter-row">
            <button className="btn sm" onClick={() => setFilterSheetOpen(true)}>
              <SlidersHorizontal size={14} /> {t('筛选')}
              {activeFilterCount > 0 && <span className="keys-filter-badge">{activeFilterCount}</span>}
            </button>
            <button className="btn sm" onClick={() => setGroupMgrOpen(true)}>{t('管理分组')}</button>
            <span className="keys-phone-spacer" />
            <button className="icon-btn keys-head-icon" onClick={onRefresh} disabled={globalRefreshing} title={t('刷新')} aria-label={t('刷新')}>
              <RefreshCw size={16} style={globalRefreshing ? { animation: 'acm-spin 1s linear infinite' } : undefined} />
            </button>
            <button className="icon-btn keys-head-icon" disabled={checking.size > 0 || keyAccounts.length === 0}
              onClick={() => void runHealthCheck(keyAccounts)}
              title={t('健康检查')} aria-label={t('健康检查')}>
              {checking.size > 0 ? <Loader2 size={16} style={{ animation: 'acm-spin 1s linear infinite' }} /> : <Activity size={16} />}
            </button>
          </div>
          <div className="keys-quick-grid">
            <label className="keys-quick-cell" title={t('导入备份')}>
              <Download size={15} style={{ transform: 'rotate(180deg)' }} /> {t('导入')}
              <input type="file" accept=".json,.csv,.txt,application/json,text/csv" style={{ display: 'none' }} onChange={e => {
                onImportFile(e.target.files?.[0]); e.target.value = ''
              }} />
            </label>
            {onImportText && <button className="keys-quick-cell" onClick={() => setPasteImportOpen(true)}><ClipboardPaste size={15} /> {t('粘贴导入')}</button>}
            <button className="keys-quick-cell" onClick={onExport}><Download size={15} /> {t('导出')}</button>
            {onSmartPaste && <button className="keys-quick-cell" onClick={onSmartPaste}><ClipboardPaste size={15} /> {t('智能粘贴')}</button>}
          </div>
        </div>
      ) : (<>
      <div className="keys-toolbar">
        <GlobalRefreshButton refreshing={globalRefreshing} onRefresh={onRefresh} />
        <button className="btn sm" disabled={checking.size > 0 || keyAccounts.length === 0}
          onClick={() => void runHealthCheck(keyAccounts)}
          title={t('用每个 Key 轻量调用一次平台接口，检查密钥是否可用、服务是否可达（云端 Key 需先解锁保险箱）')}>
          <Activity size={14} /> {checking.size > 0 ? t('检查中（剩 {n}）', { n: checking.size }) : t('健康检查')}
        </button>
        <div className="keys-unlock-group">
          <label className="btn sm" style={{ cursor: 'pointer' }} title={t('导入备份')}>
            <Download size={14} style={{ transform: 'rotate(180deg)' }} /> {t('导入')}
            <input type="file" accept=".json,.csv,.txt,application/json,text/csv" style={{ display: 'none' }} onChange={e => {
              onImportFile(e.target.files?.[0]); e.target.value = ''
            }} />
          </label>
          {onImportText && <button className="btn sm" onClick={() => setPasteImportOpen(true)} title={t('粘贴备份文本导入（备忘录里复制的备份也能粘）')}><ClipboardPaste size={14} /> {t('粘贴导入')}</button>}
          <button className="btn sm" onClick={onExport} title={t('导出备份（不含密钥）')}><Download size={14} /> {t('导出')}</button>
          {!isVaultInitialized() && <button className="btn sm" onClick={onOpenVault}><ShieldCheck size={14} /> {t('创建保险箱')}</button>}
          {vaultPwd ? (
            <button className="btn sm" onClick={lockVault}><Lock size={14} /> {t('锁定')}</button>
          ) : (
            <button className="btn sm primary" onClick={() => setUnlockOpen(true)}><Unlock size={14} /> {t('解锁')}</button>
          )}
        </div>
        <div className="keys-toolbar-end">
          {onSmartPaste && <button className="btn" onClick={onSmartPaste}><ClipboardPaste size={16} /> {t('智能粘贴')}</button>}
          {onAddAccount && <button className="btn primary" onClick={onAddAccount}><Plus size={16} /> {t('添加账户')}</button>}
        </div>
      </div>
      <div className="keys-filter-row">
        <span className="keys-filter-label">{t('筛选')}</span>
        {categories.length > 0 && (
          <select className="select keys-filter-select" value={category} onChange={e => setCategory(e.target.value)} title={t('按类型筛选')}>
            <option value="__all__">{t('全部类型 ({n})', { n: keyAccounts.length })}</option>
            {categories.map(c => <option key={c} value={c}>{c} ({keyAccounts.filter(a => categoryOf(a.note) === c).length})</option>)}
          </select>
        )}
        <select className="select keys-filter-select" value={groupFilter} onChange={e => { setGroupFilter(e.target.value); setPage(1) }} title={t('按保险箱分组筛选（在编辑条目里给 Key 填分组）')}>
          <option value="__all__">{t('全部分组 ({n})', { n: keyAccounts.length })}</option>
          {groups.map(g => <option key={g} value={g}>{g} ({keyAccounts.filter(a => a.group === g).length})</option>)}
          <option value="__none__">{t('未分组 ({n})', { n: keyAccounts.filter(a => !a.group).length })}</option>
        </select>
        <button className="btn sm" onClick={() => setGroupMgrOpen(true)} title={t('新建、改名或删除分组')}>{t('管理分组')}</button>
        <QuotaFilterDropdown value={groupFilter} stats={quotaStats} onChange={v => { setGroupFilter(v); setPage(1) }} />
        <select className="select keys-filter-select" value={platform} onChange={e => setPlatform(e.target.value)} title={t('按平台筛选')}>
          <option value="__all__">{t('全部平台 ({n})', { n: keyAccounts.length })}</option>
          {platforms.map(p => <option key={p.id} value={p.id}>{PROVIDER_MAP[p.id]?.shortName ?? p.id} ({p.count})</option>)}
        </select>
      </div>
      </>)}

      {!isPhone && groupsInUse.length === 0 && keyAccounts.length > 0 && (
        <div className="group-stats">
          <span className="group-stats-label">{t('保险箱分组')}</span>
          <span style={{ fontSize: 12, color: 'var(--text-2)' }}>{t('点任意 Key 的「编辑」填写分组，或用上方「管理分组」维护分组清单；分好组后上方「额度」下拉会按组统计剩余额度，也可按组筛选。')}</span>
        </div>
      )}

      {isPhone ? (
        <div className="key-cards">
          {pageItems.length === 0
            ? (keyAccounts.length === 0 ? (
              <div className="key-cards-empty keys-empty-proper">
                <KeyRound size={40} />
                <div className="keys-empty-title">{t('暂无密钥')}</div>
                <div className="keys-empty-desc">{t('添加账户时选择「官方 API」模式即可保存。')}</div>
                <div className="keys-empty-actions">
                  {onAddAccount && <button className="btn primary" onClick={onAddAccount}><Plus size={15} /> {t('添加账户')}</button>}
                  {onImportText && <button className="btn" onClick={() => setPasteImportOpen(true)}>{t('粘贴导入')}</button>}
                </div>
              </div>
            ) : <div className="key-cards-empty">{t('当前筛选下没有密钥')}</div>)
            : pageItems.map(a => renderKeyCard(a))}
        </div>
      ) : (
      <div className="panel key-table-wrap">
        <table className="key-table">
          <thead>
            <tr>
              <th style={{ width: 32 }}>
                <input type="checkbox" title={t('全选本页')}
                  checked={pageItems.length > 0 && pageItems.every(a => selectedKeys.has(a.id))}
                  onChange={e => {
                    const next = new Set(selectedKeys)
                    if (e.target.checked) pageItems.forEach(a => next.add(a.id))
                    else pageItems.forEach(a => next.delete(a.id))
                    setSelectedKeys(next)
                  }} />
              </th>
              <th style={{ width: 150 }}>{t('名称')}</th>
              <th style={{ width: 110 }}>{t('余额')}</th>
              <th style={{ width: 160 }}>{t('链接地址 (API)')}</th>
              <th style={{ width: 130 }}>API Key</th>
              <th style={{ width: 118 }}>{t('健康状态')}</th>
              <th>{t('平台类型')}</th>
              <th style={{ width: 110 }}>{t('分组')}</th>
              <th style={{ width: 252 }}>{t('操作')}</th>
            </tr>
          </thead>
          <tbody>
            {pageItems.length === 0 ? (
              <tr><td colSpan={9} style={{ textAlign: 'center', color: 'var(--text-3)', padding: 40 }}>
                {keyAccounts.length === 0 ? t('暂无密钥。添加账户时选择「官方 API」模式即可保存。') : t('当前筛选下没有密钥')}
              </td></tr>
            ) : pageItems.map(a => {
              const provider = PROVIDER_MAP[a.providerId]
              const plain = revealed[a.id]
              const q = latestQuota(state.quotas, a.id)
              const balance = q ? `${(q.total - q.used).toLocaleString()} ${t(UNIT_LABEL[q.unit])}` : t('未录入')
              const adapter = getAdapterWithPlugins(a.providerId)
              return (
                <tr key={a.id} className={isAccountEnabled(a) ? undefined : 'key-row-off'}>
                  <td>
                    <input type="checkbox" checked={selectedKeys.has(a.id)} onChange={e => {
                      const next = new Set(selectedKeys)
                      if (e.target.checked) next.add(a.id); else next.delete(a.id)
                      setSelectedKeys(next)
                    }} />
                  </td>
                  <td>
                    <div className="row" style={{ gap: 8 }}>
                      <ProviderLogo provider={provider} size={26} />
                      <div style={{ minWidth: 0 }}>
                        <div className="key-name" title={a.label}>{a.label}</div>
                        <div className="key-sub">{provider?.shortName ?? a.providerId}{!isAccountEnabled(a) && <span className="off-badge">{t('已停用')}</span>}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div className="row" style={{ gap: 5 }}>
                      {showBalance[a.id] && (
                        <span className="mono" style={{ fontSize: 11.5, minWidth: 42 }}>{balance}</span>
                      )}
                      <button className="icon-btn" title={showBalance[a.id] ? t('隐藏余额') : t('显示余额（需先解锁保险箱）')}
                        onClick={() => {
                          if (showBalance[a.id]) { setShowBalance(s => ({ ...s, [a.id]: false })); return }
                          if (vaultPwd) { setShowBalance(s => ({ ...s, [a.id]: true })); return }
                          // 未解锁：先走解锁流程，解锁成功后自动显示（见 unlockWith 的 pendingView 消费）
                          setPendingView({ kind: 'balance', id: a.id })
                          setUnlockOpen(true)
                        }}>{showBalance[a.id] ? <EyeOff size={13} /> : <Eye size={13} />}</button>
                      {adapter.supported && <button className="icon-btn" title={t('刷新官方余额')}
                        disabled={refreshing.has(a.id)}
                        onClick={async () => {
                          if (!guardRefreshEnabled(a)) return
                          if (!plain) { notify('请先解锁保险箱'); return }
                          setRefreshing(s => new Set(s).add(a.id))
                          try {
                            const r = await adapter.fetchUsage!(plain)
                            onQuotaFetched(a.id, r.used, r.total, r.unit)
                            notify(t('余额已更新：{balance}', { balance: formatUsageBalance(r) }))
                          } catch (e: any) { notify(errorText(e, '获取官方余额失败')) }
                          finally { setRefreshing(s => { const n = new Set(s); n.delete(a.id); return n }) }
                        }}><RefreshCw size={13} style={refreshing.has(a.id) ? { animation: 'acm-spin 1s linear infinite' } : undefined} /></button>}
                    </div>
                  </td>
                  <td>
                    <KeyPageButton provider={provider.id === 'voice-config' && a.voiceProvider && VOICE_KEY_PROVIDER[a.voiceProvider]
                      ? (PROVIDER_MAP[VOICE_KEY_PROVIDER[a.voiceProvider]] ?? provider)
                      : provider} notify={notify} accountUrl={a.apiUrl} />
                  </td>
                  <td>
                    <div className="row" style={{ gap: 5 }}>
                      <button className="icon-btn" title={t('查看完整 Key（需先解锁保险箱）')}
                        onClick={() => {
                          if (plain) { onAudit('查看Key', a.label); setRevealKeyTarget({ id: a.id, label: a.label, plain }); return }
                          // 未解锁：先走解锁流程，解锁成功后自动打开查看弹窗
                          setPendingView({ kind: 'key', id: a.id })
                          setUnlockOpen(true)
                        }}><Eye size={13} /></button>
                    </div>
                  </td>
                  <td>
                    {(() => { const h = health[a.id]; const busyH = checking.has(a.id); return (
                      <button className={`health-badge ${busyH ? 'checking' : h ? h.status : 'none'}`} disabled={busyH}
                        title={busyH ? t('正在检查…') : h ? t('{label}：{msg}{lat}（{time}）· 点击重新检查', { label: t(HEALTH_LABEL[h.status]), msg: h.message, lat: h.status === 'ok' && h.latencyMs ? `（${h.latencyMs}ms）` : '', time: new Date(h.checkedAt).toLocaleString(locale()) }) : t('未检查 · 点击检查该 Key 是否可用')}
                        onClick={() => void runHealthCheck([a])}>
                        {busyH
                          ? <Loader2 size={16} style={{ animation: 'acm-spin 1s linear infinite' }} />
                          : <HeartPulse size={16} />}
                      </button> ) })()}
                  </td>
                  <td>
                    <span className="type-badge">{typeDisplayOf(a)}</span>
                  </td>
                  <td>{a.group
                    ? <span className="group-chip">{a.group}</span>
                    : <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{t('未分组')}</span>}</td>
                  <td>
                    <div className="key-actions">
                      <span className="key-toggle-cell" title={t('启用或停用该账户')}>
                        <Toggle checked={isAccountEnabled(a)} onChange={v => onUpdateAccount(a.id, { enabled: v })} />
                      </span>
                      <button className="key-action" title={t('编辑')} onClick={() => setEditing(a.id)}><Pencil size={15} /></button>
                      <button className="key-action" title={t('复制 Key')} onClick={async () => {
                        if (!plain) { notify('请先解锁保险箱'); return }
                        const okCopy = await copyKeyWithAutoClear(plain)
                        if (okCopy) { onAudit('复制Key', a.label); notify('API Key 已复制（30 秒后自动清除剪贴板）') }
                        else notify('复制失败，请检查浏览器权限')
                      }}><Copy size={15} /></button>
                      <button className="key-action" title={t('备份密钥')} onClick={() => onRequestBackup([a.id], '备份密钥', '完成备份', () => notify('备份已完成'), true)}><Download size={15} /></button>
                      {adapter.supported && <button className="key-action" title={t('查询官方用量')} onClick={async () => {
                        if (!guardRefreshEnabled(a)) return
                        if (!plain) { notify('请先解锁保险箱'); return }
                        try {
                          const r = await adapter.fetchUsage!(plain)
                          onQuotaFetched(a.id, r.used, r.total, r.unit)
                          notify(r.remaining !== undefined || r.label ? t('查询成功：{balance}', { balance: formatUsageBalance(r) }) : t('查询成功：已用 {used} {unit}', { used: r.used.toLocaleString(), unit: r.unit }))
                        } catch (e: any) { notify(errorText(e, '查询失败')) }
                      }}><RefreshCw size={15} /></button>}
                      <HoldToConfirm title={isLocalProvider(a.providerId) ? t('删除本地模型') : t('删除前必须先备份')} onConfirm={() => guardDeleteKeys([a.id], () => onRequestBackup([a.id], '删除前必须备份', '确认删除', () => {
                        onRemoveKeys([a.id])
                        setSelectedKeys(prev => { const n = new Set(prev); n.delete(a.id); return n })
                        setRevealed(prev => { const n = { ...prev }; delete n[a.id]; return n })
                      }))} />
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      )}

      <SelectionBar
        selectedCount={selectedKeys.size} totalOnPage={pageItems.length}
        allSelected={pageItems.length > 0 && pageItems.every(a => selectedKeys.has(a.id))}
        onToggleAll={() => {
          const next = new Set(selectedKeys)
          const allOn = pageItems.every(a => next.has(a.id))
          if (allOn) pageItems.forEach(a => next.delete(a.id)); else pageItems.forEach(a => next.add(a.id))
          setSelectedKeys(next)
        }}
        onClear={() => setSelectedKeys(new Set())}
        actions={<>
          <button className="btn sm" disabled={selectedKeys.size === 0} onClick={() => setToolExportOpen(true)}><Download size={13} /> {t('导出工具配置')}</button>
          <button className="btn sm danger" disabled={selectedKeys.size === 0} onClick={() => {
            const ids = Array.from(selectedKeys)
            guardDeleteKeys(ids, () => onRequestBackup(ids, '删除前必须备份', '确认删除', () => {
              onRemoveKeys(ids)
              setRevealed(prev => { const n = { ...prev }; ids.forEach(id => delete n[id]); return n })
              setSelectedKeys(new Set())
            }))
          }}><Trash2 size={13} /> {t('批量删除账户')}</button>
        </>}
      />
      <Pager total={filtered.length} page={page} pageSize={PAGE_SIZE} onChange={setPage} />

      {/* v0.1.549：手机端筛选底部上拉面板——类型/分组/平台三组单选 chip，
          写的仍是既有三筛选状态（与桌面下拉同一数据源、同一过滤口径） */}
      {isPhone && filterSheetOpen && (
        <div className="keys-sheet-mask" onClick={() => setFilterSheetOpen(false)}>
          <div className="keys-sheet" role="dialog" aria-label={t('筛选')} onClick={e => e.stopPropagation()}>
            <div className="keys-sheet-grab" />
            <div className="keys-sheet-head">
              <span>{t('筛选')}</span>
              <button className="icon-btn" onClick={() => setFilterSheetOpen(false)} aria-label={t('关闭')}><X size={16} /></button>
            </div>
            <div className="keys-sheet-group">
              <div className="keys-sheet-label">{t('类型')}</div>
              <div className="keys-chip-wrap">
                <button className={`keys-chip${category === '__all__' ? ' on' : ''}`} onClick={() => setCategory('__all__')}>{t('全部')}</button>
                {categories.map(c => (
                  <button key={c} className={`keys-chip${category === c ? ' on' : ''}`} onClick={() => setCategory(c)}>{c} ({keyAccounts.filter(a => categoryOf(a.note) === c).length})</button>
                ))}
              </div>
            </div>
            <div className="keys-sheet-group">
              <div className="keys-sheet-label">{t('分组')}</div>
              <div className="keys-chip-wrap">
                <button className={`keys-chip${groupFilter === '__all__' ? ' on' : ''}`} onClick={() => { setGroupFilter('__all__'); setPage(1) }}>{t('全部')}</button>
                {groups.map(g => (
                  <button key={g} className={`keys-chip${groupFilter === g ? ' on' : ''}`} onClick={() => { setGroupFilter(g); setPage(1) }}>{g} ({keyAccounts.filter(a => a.group === g).length})</button>
                ))}
                <button className={`keys-chip${groupFilter === '__none__' ? ' on' : ''}`} onClick={() => { setGroupFilter('__none__'); setPage(1) }}>{t('未分组')} ({keyAccounts.filter(a => !a.group).length})</button>
              </div>
            </div>
            <div className="keys-sheet-group">
              <div className="keys-sheet-label">{t('平台')}</div>
              <div className="keys-chip-wrap">
                <button className={`keys-chip${platform === '__all__' ? ' on' : ''}`} onClick={() => setPlatform('__all__')}>{t('全部')}</button>
                {platforms.map(p => (
                  <button key={p.id} className={`keys-chip${platform === p.id ? ' on' : ''}`} onClick={() => setPlatform(p.id)}>{PROVIDER_MAP[p.id]?.shortName ?? p.id} ({p.count})</button>
                ))}
              </div>
            </div>
            <div className="keys-sheet-foot">
              <button className="btn" onClick={() => { setCategory('__all__'); setGroupFilter('__all__'); setPlatform('__all__'); setPage(1) }}>{t('重置')}</button>
              <button className="btn primary" onClick={() => setFilterSheetOpen(false)}>{t('完成')}</button>
            </div>
          </div>
        </div>
      )}

      {groupMgrOpen && (
        <GroupManagerModal
          groups={groups}
          counts={Object.fromEntries(groups.map(g => [g, keyAccounts.filter(a => a.group === g).length]))}
          onClose={() => setGroupMgrOpen(false)}
          onCreate={(name) => {
            const next = createKeyGroup(groups, name)
            if (!next) { notify('分组名不能为空或已存在'); return false }
            onKeyGroupsChange?.(next)
            return true
          }}
          onRename={(oldName, newName) => {
            const next = renameKeyGroup(groups, oldName, newName)
            if (!next) { notify('新分组名不能为空或与已有分组重名'); return false }
            onKeyGroupsChange?.(next)
            state.accounts.filter(a => a.group === oldName).forEach(a => onUpdateAccount(a.id, { group: newName }))
            if (groupFilter === oldName) setGroupFilter(newName)
            notify(`分组已改名为「${newName}」，组内账户已同步`)
            return true
          }}
          onDelete={(name) => {
            const next = deleteKeyGroup(groups, name)
            if (!next) return
            onKeyGroupsChange?.(next)
            const members = state.accounts.filter(a => a.group === name)
            members.forEach(a => onUpdateAccount(a.id, { group: undefined }))
            if (groupFilter === name) setGroupFilter('__all__')
            notify(members.length ? `分组「${name}」已删除，组内 ${members.length} 个账户回到未分组（账户本身未删除）` : `分组「${name}」已删除`)
          }}
        />
      )}

      {editing && (() => {
        const acc = state.accounts.find(a => a.id === editing)
        if (!acc) return null
        return <KeyEditModal
          account={acc} provider={PROVIDER_MAP[acc.providerId]}
          groupSuggestions={groups}
          currentKey={revealed[acc.id]}
          onClose={() => setEditing(null)}
          onSave={(patch, newKey) => {
            onUpdateAccount(acc.id, patch)
            if (newKey !== undefined && newKey !== '') {
              void (async () => {
                if (!vaultPwd) { notify('修改密钥请先解锁保险箱'); return }
                const enc = await encryptSecret(newKey, vaultPwd)
                onUpdateAccount(acc.id, { encryptedKey: enc, keyFingerprint: fingerprint(newKey) })
                setRevealed(s => ({ ...s, [acc.id]: newKey }))
                notify('密钥已更新')
              })()
            }
            setEditing(null)
          }}
          notify={notify}
        />
      })()}

      {toolExportOpen && (() => {
        const items: ToolExportItem[] = []
        const missing: string[] = []
        for (const id of selectedKeys) {
          const a = state.accounts.find(x => x.id === id)
          if (!a) continue
          const plain = revealed[a.id]
          if (plain) items.push({ providerId: a.providerId, label: a.label || PROVIDER_MAP[a.providerId]?.name || a.providerId, apiKey: plain, apiUrl: a.apiUrl || PROVIDER_MAP[a.providerId]?.apiBaseUrl || undefined })
          else missing.push(a.label || a.providerId)
        }
        const doExport = async () => {
          const content = toolExportFormat === 'env' ? buildEnvExport(items) : buildJsonExport(items)
          const r = await saveExportFile(toolExportFormat === 'env' ? 'ai-keys.env' : 'ai-keys.json', content)
          if (r.cancelled) return
          if (!r.ok) { notify(t('导出失败：{err}', { err: r.error ?? t('未知错误') })); return }
          onAudit('导出工具配置', `${items.length} 个 Key · ${toolExportFormat === 'env' ? '.env' : 'JSON'}`)
          notify(t('已导出到：{where}（{n} 个 Key 的配置，明文请妥善保管）', { where: r.where ?? '', n: items.length }))
          setToolExportOpen(false)
        }
        return (
          <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setToolExportOpen(false) }}>
            <div className="modal" style={{ maxWidth: 460 }}>
              <div className="modal-head"><h3 style={{ margin: 0 }}>{t('导出工具配置')}</h3><button className="icon-btn" onClick={() => setToolExportOpen(false)}><X size={18} /></button></div>
              <div className="modal-body">
                <p style={{ fontSize: 13, lineHeight: 1.6, marginTop: 0 }}>{t('把所选 Key 生成其他工具（如 Cursor、各类 CLI / SDK）能直接使用的配置文件。')}</p>
                <div className="form-row">
                  <label className="form-label">{t('格式')}</label>
                  <div className="row" style={{ gap: 8 }}>
                    <button className={`btn sm ${toolExportFormat === 'env' ? 'primary' : ''}`} onClick={() => setToolExportFormat('env')}>{t('.env 环境变量')}</button>
                    <button className={`btn sm ${toolExportFormat === 'json' ? 'primary' : ''}`} onClick={() => setToolExportFormat('json')}>JSON</button>
                  </div>
                </div>
                <p style={{ fontSize: 12.5, color: '#dc2626', lineHeight: 1.6 }}>{t('⚠️ 导出文件包含明文 Key，请妥善保管，不要发给他人或提交到代码仓库。')}</p>
                <p style={{ fontSize: 12.5, color: 'var(--text-2)' }}>{t('可导出 {n} 个{skipped}', { n: items.length, skipped: missing.length ? t('；{m} 个未解锁/无 Key 已跳过（{names}{more}）', { m: missing.length, names: missing.slice(0, 3).join('、'), more: missing.length > 3 ? t(' 等') : '' }) : '' })}</p>
              </div>
              <div className="modal-foot">
                <button className="btn" onClick={() => setToolExportOpen(false)}>{t('取消')}</button>
                <button className="btn primary" disabled={items.length === 0} onClick={doExport}><Download size={14} /> {t('生成并下载')}</button>
              </div>
            </div>
          </div>
        )
      })()}

      {pasteImportOpen && (
        <div className="modal-backdrop" onClick={() => setPasteImportOpen(false)}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 520 }}>
            <h3 style={{ margin: '0 0 6px' }}>{t('粘贴导入')}</h3>
            <p style={{ margin: '0 0 10px', fontSize: 12.5, color: 'var(--text-2)' }}>{t('把备份文本粘贴到下面即可导入：备忘录里那条「AI 魔方密钥备份」笔记全选复制、或备份文件的内容都可以，格式自动识别。')}</p>
            <textarea className="input" rows={9} style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }} value={pasteText}
              onChange={e => setPasteText(e.target.value)} placeholder={t('在此粘贴备份文本…')} />
            <div style={{ display: 'flex', gap: 8, marginTop: 12, justifyContent: 'flex-end' }}>
              <button className="btn sm" onClick={() => { void navigator.clipboard?.readText().then(tx => setPasteText(tx)).catch(() => notify('读取剪贴板失败，请手动粘贴')) }}>{t('从剪贴板粘贴')}</button>
              <button className="btn sm ghost" onClick={() => setPasteImportOpen(false)}>{t('取消')}</button>
              <button className="btn sm primary" disabled={!pasteText.trim()} onClick={() => { onImportText?.(pasteText); setPasteImportOpen(false); setPasteText('') }}>{t('导入')}</button>
            </div>
          </div>
        </div>
      )}
      {unlockOpen && !vaultPwd && <UnlockModal
        method={state.settings.unlockMethod} bioAvailable={bioAvailable} bioLabel={bioLabel ?? '生物'}
        onClose={() => { setUnlockOpen(false); setUnlockPwd(''); setPendingView(null); pendingStepUpRef.current = null }}
        onPassword={(pwd) => void unlockWith(pwd)}
        onBiometric={async () => {
          const pwd = await resolveBiometricVaultPassword(t('验证身份以解锁保险箱'))
          if (!pwd) { notify(t('未通过{bio}验证，请输入主密码解锁', { bio: bioLabel ?? t('生物') }), 'err'); return false }
          return unlockWith(pwd, true)
        }}
        busy={busy} pwd={unlockPwd} setPwd={setUnlockPwd}
      />}

      {revealKeyTarget && <KeyRevealModal
        label={revealKeyTarget.label} plain={revealKeyTarget.plain}
        onClose={() => setRevealKeyTarget(null)}
        onCopied={() => notify('API Key 已复制到剪贴板')}
      />}

    </>
  )
}


/** 删除前强制备份弹窗：三种备份方式，只有备份成功且确认后才允许删除 */
