// v0.1.715 DUP-04 大文件拆分：解锁与 Key 弹窗（删除备份/查看/解锁/编辑）。
// 原 App.tsx 对应段落整块移入，逻辑与 JSX 原样保留，行为不变。
import { useEffect, useMemo, useRef, useState } from 'react'
import { storageDir } from '../../core/storagePrefs'
import { t } from '../../core/i18n'
import { ShieldCheck, Trash2, RefreshCw, AlertTriangle, Check, Lock, Unlock, Download, X, Copy, Fingerprint, HardDrive } from 'lucide-react'
import { AppState, ProviderDefinition } from '../../core/types'
import { copyKeyWithAutoClear } from '../../core/clipboard'
import { verifyVault } from '../../core/crypto'
import { errorText } from '../../core/adapters'
import { isDesktopApp } from '../../core/openExternal'
import { NOTE_CATEGORIES, buildNote, categoryFromNote, splitNote, type NoteCategory } from '../../core/modelCategories'
import { classifyModelFunction, functionDistribution, loadFunctionOverrides, saveFunctionOverride, groupByFunction, FUNCTION_LABEL, FUNCTION_ORDER, type ModelFunction } from '../../core/modelFunctions'
import { loadAccountModels, saveAccountModels, manualModelsOf, addManualModel, removeManualModel } from '../../core/accountModels'
import { fetchProviderModels } from '../../core/providerCall'
import { buildKeyBackup, backupToLocalFile, backupToNotes, chooseBackupFolder, isReadableFormat, type KeyBackupMode, type KeyBackupFormat, type KeyBackupFile, type BackupFileFormat } from '../../core/keyBackup'
import { ProviderLogo } from './shared'

export function DeleteBackupModal({ state, accountIds, unlockedPwd, title, confirmLabel, backupOnly = false, notify, onClose, onDone }: {
  state: AppState
  accountIds: string[]
  unlockedPwd?: string
  title: string
  confirmLabel: string
  backupOnly?: boolean
  notify: (m: string, kind?: 'ok' | 'err') => void
  onClose: () => void
  onDone: () => void
}) {
  const [mode, setMode] = useState<KeyBackupMode>('local')
  const [format, setFormat] = useState<KeyBackupFormat>('cipher')
  const [fileFormat, setFileFormat] = useState<BackupFileFormat>('json')
  const [pwd, setPwd] = useState(unlockedPwd ?? '')
  const [busy, setBusy] = useState(false)
  const [backup, setBackup] = useState<KeyBackupFile | null>(null)
  const [location, setLocation] = useState('')
  // 数据存储已指定 API Key 文件夹时，备份默认走该文件夹且不再让选（v0.1.298）
  const keyStoreDir = storageDir('apikey')
  const [backupDir, setBackupDir] = useState<string | null>(() => keyStoreDir)
  const [confirmed, setConfirmed] = useState(false)
  const [codeInput, setCodeInput] = useState('')

  const targets = state.accounts.filter(a => accountIds.includes(a.id))
  const names = targets.slice(0, 3).map(a => a.label).join('、') + (targets.length > 3 ? t(' 等 {n} 个', { n: targets.length }) : '')
  const effectiveFormat: KeyBackupFormat = mode === 'notes' ? 'plain' : format
  const needPwd = effectiveFormat === 'plain' && !unlockedPwd

  const resetBackup = (m: KeyBackupMode, f: KeyBackupFormat) => {
    setMode(m); setFormat(f); setBackup(null); setLocation(''); setConfirmed(false); setCodeInput(''); setBackupDir(keyStoreDir)
  }

  const doBackup = async () => {
    setBusy(true)
    try {
      if (effectiveFormat === 'plain') {
        const p = unlockedPwd || pwd
        if (!p) { notify('请先输入主密码'); return }
        if (!(await verifyVault(p))) { notify('主密码错误', 'err'); return }
      }
      const b = await buildKeyBackup(state, accountIds, effectiveFormat, unlockedPwd || pwd)
      const r = mode === 'local'
        ? await backupToLocalFile(b, backupDir, fileFormat)
        : await backupToNotes(b, fileFormat)
      if (!r.ok) { notify(r.error ?? '备份失败'); return }
      setBackup(b)
      // 备忘录方式：确认码就显示在弹窗里，手输纯属摩擦（Ethan 要求）——生成成功即自动填入输入框；
      // 真正的把关保留在「我已保存」勾选上
      if (mode === 'notes') setCodeInput(b.confirmationCode)
      setLocation(r.location ?? '')
      notify(mode === 'local' ? '备份文件已保存' : '备份内容已就绪，请在备忘录中保存')
    } catch (e) {
      notify((e as Error)?.message ?? '备份失败')
    } finally { setBusy(false) }
  }

  const canDelete = !!backup && confirmed && (mode !== 'notes' || codeInput.trim() === backup.confirmationCode)

  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 560 }}>
        <div className="modal-head"><h3>{t(title)}</h3><button className="icon-btn" onClick={onClose}><X size={18} /></button></div>
        <div className="modal-body">
          <div className="upd-current">{t('即将处理')} <b>{names}</b></div>
          {!backupOnly && <div className="backup-warn"><AlertTriangle size={15} /> {t('删除后只有 5 秒可撤回。请先完成一份长期备份，否则密钥将无法恢复。')}</div>}

          <div className="backup-options">
            <button className={`backup-option ${mode === 'local' ? 'active' : ''}`} onClick={() => resetBackup('local', 'cipher')} disabled={busy}>
              <HardDrive size={17} />
              <span><b>{t('备份到本机文件夹')}</b><small>{t('桌面下载到「下载」，手机写入 Documents 目录')}</small></span>
            </button>
            <button className={`backup-option ${mode === 'notes' ? 'active' : ''}`} onClick={() => resetBackup('notes', 'plain')} disabled={busy}>
              <Download size={17} />
              <span><b>{t('备份到本机备忘录')}</b><small>{t('仅明文；调起系统分享或复制到剪贴板，由你粘贴保存')}</small></span>
            </button>
          </div>

          {mode === 'local' && (
            <>
              <div className="backup-format">
                <span className="field-label" style={{ margin: '0 8px 0 0' }}>{t('文件格式')}</span>
                <button className={`btn sm ${format === 'cipher' ? 'primary' : ''}`} onClick={() => resetBackup('local', 'cipher')}><Lock size={13} /> {t('密文')}</button>
                <button className={`btn sm ${format === 'plain' ? 'primary' : ''}`} onClick={() => resetBackup('local', 'plain')}><Unlock size={13} /> {t('明文')}</button>
              </div>
              <div className="backup-format" style={{ marginTop: 10 }}>
                <span className="field-label" style={{ margin: '0 8px 0 0' }}>{t('文件容器')}</span>
                {(['json', 'csv', 'txt', 'md', 'html', 'xlsx'] as BackupFileFormat[]).map(f => (
                  <button key={f} className={`btn sm ${fileFormat === f ? 'primary' : ''}`} onClick={() => { setFileFormat(f); setBackup(null); setConfirmed(false) }}>{f === 'xlsx' ? 'Excel' : f.toUpperCase()}</button>
                ))}
              </div>
              {isReadableFormat(fileFormat) && (
                <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-3)', lineHeight: 1.6 }}>{t('MD / HTML / Excel 是便于查看的清单格式（名称、余额、链接地址、Key、分组），不能用于恢复导入；恢复备份请用 JSON / CSV / TXT')}</div>
              )}
              {isDesktopApp() && !keyStoreDir && (
                <button className="btn sm" style={{ marginTop: 10 }} onClick={async () => {
                  const dir = await chooseBackupFolder()
                  if (dir) { setBackupDir(dir); setBackup(null); setConfirmed(false); notify(t('备份目录：{dir}', { dir })) }
                  else notify('已取消选择目录')
                }}><HardDrive size={13} /> {backupDir ? t('目录：{dir}', { dir: backupDir }) : t('选择备份文件夹')}</button>
              )}
              {isDesktopApp() && keyStoreDir && (
                <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text-3)', wordBreak: 'break-all' }}>{t('备份将保存到数据存储文件夹：{dir}', { dir: keyStoreDir })}</div>
              )}
            </>
          )}

          {needPwd && (
            <div className="backup-pwd">
              <span className="field-label" style={{ margin: 0 }}>{t('主密码（仅用于本次明文备份，不保存）')}</span>
              <input className="input" type="password" value={pwd} onChange={e => { setPwd(e.target.value); setBackup(null) }} placeholder={t('输入保险箱主密码')} disabled={busy} />
            </div>
          )}

          <button className="btn primary" style={{ width: '100%', marginTop: 16 }} onClick={() => void doBackup()} disabled={busy}>
            {busy ? <RefreshCw size={15} className="spin" /> : <ShieldCheck size={15} />}
            {busy ? t('正在备份…') : mode === 'local' ? t('生成备份文件') : t('生成备忘录备份内容')}
          </button>

          {backup && (
            <div className="backup-success">
              <div className="upd-new ok"><Check size={16} /> {t('备份已完成')}</div>
              <div className="hint" style={{ marginTop: 6 }}>{location}</div>
              {mode === 'notes' && (
                <>
                  <div className="backup-code">{t('确认码 {code}', { code: backup.confirmationCode })}</div>
                  <input className="input" style={{ marginTop: 8 }} value={codeInput} onChange={e => setCodeInput(e.target.value)} placeholder={t('请在备忘录保存后输入确认码')} />
                </>
              )}
              <label className="backup-confirm">
                <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
                {mode === 'notes' ? t('我已将明文备份粘贴到备忘录并保存') : mode === 'local' ? t('我已保存备份文件') : t('我确认密文备份已存入云端')}
              </label>
            </div>
          )}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t('取消')}</button>
          <button className={`btn ${backupOnly ? 'primary' : 'danger'}`} disabled={!canDelete} onClick={() => onDone()}>
            {backupOnly ? <Check size={15} /> : <Trash2 size={15} />} {t(confirmLabel)}
          </button>
        </div>
      </div>
    </div>
  )
}

/** 明文 Key 查看弹窗：显示完整 Key 并可一键复制 */
export function KeyRevealModal({ label, plain, onClose, onCopied }: {
  label: string; plain: string; onClose: () => void; onCopied: () => void
}) {
  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 480 }}>
        <div className="modal-head"><h3>{t('查看 API Key')}</h3><button className="icon-btn" onClick={onClose}><X size={18} /></button></div>
        <div className="modal-body">
          <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 10 }}>{label}</div>
          <div className="secret-reveal" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, fontSize: 13 }}>
            <span className="mono" style={{ wordBreak: 'break-all', lineHeight: 1.6 }}>{plain}</span>
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t('关闭')}</button>
          <button className="btn primary" onClick={async () => {
            if (await copyKeyWithAutoClear(plain)) onCopied()
          }}><Copy size={14} /> {t('复制 Key')}</button>
        </div>
      </div>
    </div>
  )
}

/** 解锁弹窗：按设置只显示指纹或密码一种方式 */
export function UnlockModal({ method, bioAvailable, bioLabel, onClose, onPassword, onBiometric, busy, pwd, setPwd }: {
  method: 'biometric' | 'password'; bioAvailable: boolean; bioLabel: string;
  onClose: () => void; onPassword: (pwd: string) => void; onBiometric: () => Promise<boolean>;
  busy: boolean; pwd: string; setPwd: (v: string) => void
}) {
  const useBio = method === 'biometric' && bioAvailable
  // 指纹/触控模式：弹窗一打开就直接调起系统验证，不再多点一次「验证」按钮；
  // 取消/失败后才落回按钮页可重试。密码模式仍走输入框（v0.1.253）
  const autoBioRef = useRef(false)
  const [bioPrompting, setBioPrompting] = useState(false)
  const [bioFailed, setBioFailed] = useState(false)
  const runBio = async () => {
    setBioFailed(false); setBioPrompting(true)
    const ok = await onBiometric()
    setBioPrompting(false); if (!ok) setBioFailed(true)
  }
  useEffect(() => {
    if (!useBio || autoBioRef.current) return
    autoBioRef.current = true
    void runBio()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useBio])
  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 420 }}>
        <div className="modal-head"><h3>{t('解锁密钥保险箱')}</h3><button className="icon-btn" onClick={onClose}><X size={18} /></button></div>
        <div className="modal-body">
          {useBio ? (
            <div style={{ textAlign: 'center', padding: '12px 0' }}>
              <div style={{
                width: 72, height: 72, borderRadius: '50%', margin: '0 auto 18px',
                background: 'var(--primary-soft)', color: 'var(--primary)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}><Fingerprint size={36} /></div>
              <div style={{ fontSize: 14, fontWeight: 500, marginBottom: 6 }}>{t('使用{bio}解锁', { bio: t(bioLabel) })}</div>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 22 }}>{bioPrompting ? t('请在系统弹窗中完成{bio}验证', { bio: t(bioLabel) }) : t('验证{bio}后显示全部 API Key 明文', { bio: t(bioLabel) })}</div>
              {bioFailed && (<>
                <button className="btn primary" style={{ width: '100%', marginBottom: 14 }} onClick={() => void runBio()} disabled={busy || bioPrompting}>
                  <Fingerprint size={16} /> {t('重新验证{bio}', { bio: t(bioLabel) })}
                </button>
                <div className="field" style={{ textAlign: 'left' }}>
                  <label>{t('或输入主密码解锁')}</label>
                  <input className="input" type="password" autoFocus placeholder={t('输入主密码')} value={pwd}
                    onChange={e => setPwd(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && pwd) onPassword(pwd) }} />
                </div>
                <button className="btn" style={{ width: '100%' }} onClick={() => onPassword(pwd)} disabled={busy || !pwd}>
                  <Unlock size={15} /> {t('用主密码解锁')}
                </button>
              </>)}
            </div>
          ) : (
            <>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 14 }}>{t('输入主密码解锁，解密后本页所有 API Key 将以明文展示。')}</div>
              <div className="field">
                <label>{t('主密码')}</label>
                <input className="input" type="password" autoFocus placeholder={t('输入主密码')} value={pwd}
                  onChange={e => setPwd(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && pwd) onPassword(pwd) }} />
              </div>
              <button className="btn primary" style={{ width: '100%' }} onClick={() => onPassword(pwd)} disabled={busy || !pwd}>
                <Unlock size={15} /> {t('解锁')}
              </button>
            </>
          )}
        </div>
        <div className="modal-foot"><button className="btn" onClick={onClose}>{t('取消')}</button></div>
      </div>
    </div>
  )
}


/** 密钥条目编辑弹窗 */
export function KeyEditModal({ account, provider, currentKey, onClose, onSave, notify, groupSuggestions }: {
  account: AppState['accounts'][number]; provider: ProviderDefinition; currentKey?: string;
  onClose: () => void;
  onSave: (patch: Partial<AppState['accounts'][number]>, newKey?: string) => void;
  notify: (m: string, kind?: 'ok' | 'err') => void
  groupSuggestions: string[]
}) {
  const [label, setLabel] = useState(account.label)
  const [apiUrl, setApiUrl] = useState(account.apiUrl ?? '')
  const [noteCat, setNoteCat] = useState<NoteCategory>(() => categoryFromNote(account.note))
  // v0.1.527：补充说明走 splitNote 拆分——旧写法按冒号再切一刀会把「[对话型] 30天」
  // 这类无冒号备注的补充说明整段丢掉；现在前缀之后有什么留什么，一个字不丢。
  const [noteExtra, setNoteExtra] = useState(() => splitNote(account.note).extra)
  // v0.1.527：模型功能分布（数据来自本机缓存的模型目录，可当场拉取；逐模型可手动改类）
  const [fnModels, setFnModels] = useState<string[]>(() => loadAccountModels()[account.id]?.models ?? [])
  const [fnFetching, setFnFetching] = useState(false)
  const [fnVer, setFnVer] = useState(0)
  const fnOverrides = useMemo(() => loadFunctionOverrides(), [fnVer])
  // v0.1.541：手动添加模型（仅本机）——/models 没列出但平台实际可用的模型按名补入；
  // 展示清单 = 拉取目录 ∪ 手动条目（同 id 以拉取为准，手动条目让位但保留在存储里）
  const [manualVer, setManualVer] = useState(0)
  const manualEntries = useMemo(() => manualModelsOf(account.id), [account.id, manualVer]) // eslint-disable-line react-hooks/exhaustive-deps
  const manualIds = useMemo(() => new Set(manualEntries.map(e => e.id)), [manualEntries])
  const displayModels = useMemo(
    () => [...fnModels, ...manualEntries.map(e => e.id).filter(id => !fnModels.includes(id))],
    [fnModels, manualEntries],
  )
  const [newModelId, setNewModelId] = useState('')
  const [newModelName, setNewModelName] = useState('')
  const [newModelFn, setNewModelFn] = useState<ModelFunction | ''>('')
  // 类型缺省按规则预判（名录/规则/手动改类同一分类链），用户可在下拉里改
  const predictedFn = newModelId.trim() ? classifyModelFunction(account.providerId, newModelId.trim(), undefined, fnOverrides).fn : 'chat'
  const submitManualModel = () => {
    const id = newModelId.trim()
    if (!id) { notify(t('请先填写模型 id')); return }
    if (fnModels.includes(id)) { notify(t('该模型已在拉取目录中，无需手动添加')); return }
    if (manualIds.has(id)) { notify(t('该模型已手动添加过')); return }
    if (!addManualModel(account.id, { id, name: newModelName })) { notify(t('该模型已手动添加过')); return }
    // 类型随添加写入手动改类（仅本机），之后仍可在列表里改类
    saveFunctionOverride(account.providerId, id, newModelFn || predictedFn)
    setNewModelId(''); setNewModelName(''); setNewModelFn('')
    setManualVer(x => x + 1); setFnVer(x => x + 1)
    notify(t('已手动添加模型：{id}', { id }))
  }
  const deleteManualModel = (id: string) => {
    removeManualModel(account.id, id)
    // 添加时写入的改类一并清掉，避免条目删了分类还残留（重新拉取到同名模型时按自动分类走）
    saveFunctionOverride(account.providerId, id, null)
    setManualVer(x => x + 1); setFnVer(x => x + 1)
    notify(t('已删除手动添加的模型：{id}', { id }))
  }
  const fetchFnModels = async () => {
    if (!currentKey) { notify('请先在本页解锁保险箱（点眼睛查看一次 Key），再拉取模型目录'); return }
    setFnFetching(true)
    try {
      const ids = await fetchProviderModels(account, currentKey)
      saveAccountModels(account.id, ids)
      setFnModels(ids)
      notify(`已拉取 ${ids.length} 个模型并按功能分类`)
    } catch (e: any) { notify(errorText(e, '拉取模型列表失败')) }
    finally { setFnFetching(false) }
  }
  const [newKey, setNewKey] = useState('')
  const [group, setGroup] = useState(account.group ?? '')
  const [subOn, setSubOn] = useState(!!account.subscription)
  const [subPrice, setSubPrice] = useState(account.subscription ? String(account.subscription.price) : '')
  const [subCycle, setSubCycle] = useState<'monthly' | 'yearly'>(account.subscription?.cycle ?? 'monthly')
  const [subRenewAt, setSubRenewAt] = useState(account.subscription?.renewAt ?? '')

  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 480 }}>
        <div className="modal-head"><h3>{t('编辑密钥条目')}</h3><button className="icon-btn" onClick={onClose}><X size={18} /></button></div>
        <div className="modal-body">
          <div className="row" style={{ gap: 10, marginBottom: 16 }}>
            <ProviderLogo provider={provider} size={28} />
            <div style={{ fontSize: 13, fontWeight: 500 }}>{provider.name} · {currentKey ? t('已配置密钥') : t('未配置')}</div>
          </div>
          <div className="field">
            <label>{t('名称')}</label>
            <input className="input" value={label} onChange={e => setLabel(e.target.value)} />
          </div>
          <div className="field">
            <label>{t('链接地址 (API)')}</label>
            <div className="row" style={{ gap: 6 }}>
              <input className="input" placeholder={provider.apiBaseUrl ?? 'https://api.example.com/v1'} value={apiUrl} onChange={e => setApiUrl(e.target.value)} />
              {provider.apiBaseUrl && <button className="btn sm" title={t('恢复官方地址')} onClick={() => setApiUrl(provider.apiBaseUrl!)}>{t('官方')}</button>}
            </div>
            {provider.apiBaseUrl && <div className="desc">{t('官方地址：{url}（留空则自动使用此地址）', { url: provider.apiBaseUrl })}</div>}
          </div>
          <div className="field">
            <label>{t('模型分类')}</label>
            <select className="select" value={noteCat} onChange={e => setNoteCat(e.target.value as NoteCategory)}>
              {NOTE_CATEGORIES.map(c => <option key={c} value={c}>{t(c)}</option>)}
            </select>
            <input className="input" style={{ marginTop: 8 }} placeholder={t('补充说明（可选）')} value={noteExtra} onChange={e => setNoteExtra(e.target.value)} />
            <div className="desc">{t('分类决定 AI 助手里该模型的用途与联动')}</div>
          </div>
          <div className="field">
            <label>{t('模型功能分布')}</label>
            {displayModels.length === 0 ? (
              <div className="desc">{t('尚未拉取该账户的模型目录。做一次健康检查，或点下方按钮拉取后，这里会按功能自动分类展示（来源：名录 / 规则 / 实测）。')}</div>
            ) : (
              <>
                <div className="fn-dist-summary">
                  {functionDistribution(account.providerId, displayModels, undefined, fnOverrides).map(d => (
                    <span key={d.fn} className="fn-dist-chip">{FUNCTION_LABEL[d.fn]} {d.count}</span>
                  ))}
                </div>
                <div className="fn-dist-list">
                  {groupByFunction(displayModels, m => classifyModelFunction(account.providerId, m, undefined, fnOverrides).fn).map(g => (
                    <div key={g.fn} className="fn-dist-group">
                      <div className="fn-dist-group-title">{FUNCTION_LABEL[g.fn]}<span>{g.items.length}</span></div>
                      {g.items.map(m => {
                        const v = classifyModelFunction(account.providerId, m, undefined, fnOverrides)
                        const isManual = manualIds.has(m)
                        const manualOnly = isManual && !fnModels.includes(m)
                        const manualName = manualEntries.find(e => e.id === m)?.name
                        return (
                          <div key={m} className="fn-dist-row">
                            <span className="fn-dist-model" title={manualName ? `${manualName}（${m}）` : m}>{m}{manualName ? <span className="fn-dist-manual-name"> · {manualName}</span> : null}</span>
                            <span className="fn-dist-source">{manualOnly ? t('手动添加') : v.source}</span>
                            <select className="select fn-dist-select" value={v.fn} title={t('手动改类（仅本机记住）')}
                              onChange={e => { saveFunctionOverride(account.providerId, m, e.target.value as ModelFunction); setFnVer(x => x + 1) }}>
                              {FUNCTION_ORDER.map(f => <option key={f} value={f}>{FUNCTION_LABEL[f]}</option>)}
                            </select>
                            {isManual && (
                              <button className="icon-btn fn-dist-del" title={t('删除手动添加的模型')} onClick={() => deleteManualModel(m)}>
                                <Trash2 size={13} />
                              </button>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  ))}
                </div>
              </>
            )}
            <button className="btn sm" style={{ marginTop: 8 }} disabled={fnFetching} onClick={() => void fetchFnModels()}>
              {fnFetching ? t('拉取中…') : t('拉取模型目录')}
            </button>
            {/* v0.1.541：手动添加模型——目录里没有、实际能调的模型按名补入（仅本机） */}
            <div className="fn-manual-add">
              <div className="fn-manual-add-title">{t('手动添加模型')}</div>
              <div className="row" style={{ gap: 6 }}>
                <input className="input" style={{ flex: 2 }} placeholder={t('模型 id，如 moonshot-v1-8k-vision-preview')} value={newModelId} onChange={e => setNewModelId(e.target.value)} />
                <input className="input" style={{ flex: 1 }} placeholder={t('显示名（可选）')} value={newModelName} onChange={e => setNewModelName(e.target.value)} />
              </div>
              <div className="row" style={{ gap: 6, marginTop: 6, alignItems: 'center' }}>
                <span style={{ fontSize: 12.5, color: 'var(--text-3)' }}>{t('类型')}</span>
                <select className="select" style={{ flex: 1 }} value={newModelFn || predictedFn} onChange={e => setNewModelFn(e.target.value as ModelFunction)}>
                  {FUNCTION_ORDER.map(f => <option key={f} value={f}>{FUNCTION_LABEL[f]}</option>)}
                </select>
                <button className="btn sm primary" onClick={submitManualModel}>{t('添加')}</button>
              </div>
              <div className="desc">{t('平台未在模型目录里列出、但实际能调用的模型可以按名补进来；仅本机保存，重新拉取目录不会丢失。')}</div>
            </div>
          </div>
          <div className="field">
            <label>{t('保险箱分组（可选）')}</label>
            <input className="input" list="acm-group-list" placeholder={t('如：工作 / 个人 / 项目（留空 = 未分组）')} value={group} onChange={e => setGroup(e.target.value)} />
            <datalist id="acm-group-list">{groupSuggestions.map(g => <option key={g} value={g} />)}</datalist>
            <div className="desc">{t('按用途分组管理密钥；Key 管理页可按组筛选，并按组统计剩余额度')}</div>
          </div>
          <div className="field">
            <label>{t('订阅续费（可选）')}</label>
            <label className="row" style={{ gap: 6, fontSize: 13, alignItems: 'center' }}><input type="checkbox" checked={subOn} onChange={e => setSubOn(e.target.checked)} /> {t('这是订阅制账户（包月/包年）')}</label>
            {subOn && (
              <div className="row" style={{ gap: 6, marginTop: 8 }}>
                <input className="input" type="number" min="0" step="0.01" placeholder={t('价格（元）')} value={subPrice} onChange={e => setSubPrice(e.target.value)} style={{ flex: 1 }} />
                <select className="select" value={subCycle} onChange={e => setSubCycle(e.target.value as 'monthly' | 'yearly')}>
                  <option value="monthly">{t('每月')}</option>
                  <option value="yearly">{t('每年')}</option>
                </select>
                <input className="input" type="date" value={subRenewAt} onChange={e => setSubRenewAt(e.target.value)} style={{ flex: 1.2 }} title={t('下次续费日')} />
              </div>
            )}
            <div className="desc">{t('填好后会出现在用量页「订阅续费」总览里，临近续费日会收到提醒')}</div>
          </div>
          <div className="field">
            <label>{t('更换 API Key（留空表示不修改）')}</label>
            <input className="input" type="password" placeholder={t('留空保持不变')} value={newKey} onChange={e => setNewKey(e.target.value)} />
            <div className="desc">{t('修改密钥需先在主界面解锁保险箱；新密钥将以主密码重新加密。')}</div>
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t('取消')}</button>
          <button className="btn primary" onClick={() => {
            if (!label.trim()) { notify('名称不能为空'); return }
            onSave({ label: label.trim(), apiUrl: apiUrl.trim(), note: buildNote(noteCat, noteExtra), group: group.trim() || undefined, subscription: subOn && Number(subPrice) > 0 && subRenewAt ? { price: Number(subPrice), cycle: subCycle, renewAt: subRenewAt } : undefined }, newKey.trim() || undefined)
          }}>{t('保存')}</button>
        </div>
      </div>
    </div>
  )
}

