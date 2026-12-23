// v0.1.715 DUP-04 大文件拆分：保险箱/额度/用量/导出导入弹窗。
// 原 App.tsx 对应段落整块移入，逻辑与 JSX 原样保留，行为不变。
import { useState } from 'react'
import { t } from '../../core/i18n'
import { KeyRound, BarChart3, Trash2, RefreshCw, Wallet, Download, X, Copy } from 'lucide-react'
import { AppState, ProviderDefinition, CreditUnit, QuotaSnapshot } from '../../core/types'
import { PROVIDER_MAP } from '../../data/providers'
import { uid } from '../../core/store'
import { todayISO } from '../../core/store'
import { isVaultInitialized, verifyVault, encryptSecret, fingerprint, getBiometricPassword, MASTER_PASSWORD_MIN_LENGTH, assessMasterPasswordStrength } from '../../core/crypto'
import { type UsageEventInput } from '../../core/csv'
import { type ExportFormat, type ServiceEntry } from '../../core/io'
import { isDesktopApp } from '../../core/openExternal'
import { UNIT_LABEL, MODE_LABEL, type CsvImportPreview, ProviderLogo } from './shared'

export function VaultModal({ initialized, currentPwd, onClose, onInit, notify }: {
  initialized: boolean
  currentPwd: string
  onClose: () => void
  onInit: (pwd: string) => Promise<void>
  notify: (m: string, kind?: 'ok' | 'err') => void
}) {
  const [pwd, setPwd] = useState('')
  const [confirm, setConfirm] = useState('')
  const [revealed, setRevealed] = useState(currentPwd)
  const [viewPwd, setViewPwd] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (!assessMasterPasswordStrength(pwd).ok) { notify(`主密码至少 ${MASTER_PASSWORD_MIN_LENGTH} 位`); return }
    if (pwd !== confirm) { notify('两次密码不一致'); return }
    setBusy(true)
    try { await onInit(pwd); onClose() } finally { setBusy(false) }
  }
  /** 重置：仅清空本页内容，不删除保险箱数据 */
  const resetPage = () => {
    setPwd(''); setConfirm(''); setRevealed(''); setViewPwd('')
    notify('已清空本页内容')
  }
  const reveal = async () => {
    const ok = await verifyVault(viewPwd)
    if (!ok) { notify('主密码错误', 'err'); return }
    setRevealed(viewPwd); setViewPwd('')
  }

  // 已创建保险箱：明文展示当前密码
  if (initialized) {
    return (
      <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
        <div className="modal" style={{ maxWidth: 440 }}>
          <div className="modal-head"><h3>{t('本地保险箱')}</h3><button className="icon-btn" onClick={onClose}><X size={18} /></button></div>
          <div className="modal-body">
            <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 10 }}>{t('当前主密码（明文）')}</div>
            {revealed ? (
              <div className="secret-reveal" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span className="mono" style={{ fontSize: 15, letterSpacing: 1 }}>{revealed}</span>
                <button className="icon-btn" title={t('复制主密码')} onClick={() => { void navigator.clipboard.writeText(revealed).then(() => notify('主密码已复制')).catch(() => notify('复制失败，请手动复制', 'err')) }}><Copy size={14} /></button>
              </div>
            ) : (
              <div className="field">
                <label>{t('输入主密码以查看')}</label>
                <div className="row" style={{ gap: 8 }}>
                  <input className="input" type="password" placeholder={t('输入主密码')} value={viewPwd}
                    onChange={e => setViewPwd(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && viewPwd) void reveal() }} />
                  <button className="btn sm primary" onClick={() => void reveal()} disabled={!viewPwd}>{t('查看')}</button>
                </div>
              </div>
            )}
          </div>
          <div className="modal-foot">
            <button className="btn danger" style={{ marginRight: 'auto' }} onClick={resetPage}>{t('重置')}</button>
            <button className="btn" onClick={onClose}>{t('关闭')}</button>
          </div>
        </div>
      </div>
    )
  }

  // 未创建保险箱：创建密码页
  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 440 }}>
        <div className="modal-head"><h3>{t('创建本地保险箱')}</h3><button className="icon-btn" onClick={onClose}><X size={18} /></button></div>
        <div className="modal-body">
          <div className="field"><label>{t('设置主密码（至少 {n} 位）', { n: MASTER_PASSWORD_MIN_LENGTH })}</label><input className="input" type="text" value={pwd} onChange={e => setPwd(e.target.value)} />{pwd && <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 6 }}>{t('强度：{label}。{hint}', { label: assessMasterPasswordStrength(pwd).label, hint: assessMasterPasswordStrength(pwd).hint })}</div>}</div>
          <div className="field"><label>{t('确认主密码')}</label><input className="input" type="text" value={confirm} onChange={e => setConfirm(e.target.value)} /></div>
        </div>
        <div className="modal-foot">
          <button className="btn danger" style={{ marginRight: 'auto' }} onClick={resetPage}>{t('重置')}</button>
          <button className="btn" onClick={onClose}>{t('取消')}</button>
          <button className="btn primary" onClick={submit} disabled={busy}>{t('创建')}</button>
        </div>
      </div>
    </div>
  )
}

/** 额度录入 / 更新模态框 */
export function QuotaModal({ account, provider, existing, defaultUnit, onClose, onSave }: {
  account: AppState['accounts'][number]; provider: ProviderDefinition; existing?: AppState['quotas'][number];
  defaultUnit?: CreditUnit;
  onClose: () => void;
  onSave: (q: { unit: CreditUnit; used: number; total: number; resetAt?: string; source: QuotaSnapshot['source'] }) => void
}) {
  const [unit, setUnit] = useState<CreditUnit>(existing?.unit ?? defaultUnit ?? 'credit')
  const [total, setTotal] = useState(existing ? String(existing.total) : '')
  const [used, setUsed] = useState(existing ? String(existing.used) : '0')
  const [resetAt, setResetAt] = useState(existing?.resetAt?.slice(0, 10) ?? '')
  const totalNum = Number(total), usedNum = Number(used)
  const valid = total !== '' && !isNaN(totalNum) && totalNum >= 0 && !isNaN(usedNum) && usedNum >= 0
  const pct = valid && totalNum > 0 ? Math.min(100, Math.round(usedNum / totalNum * 100)) : 0

  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 460 }}>
        <div className="modal-head">
          <h3>{existing ? t('更新额度') : t('录入额度')}</h3>
          <button className="icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="modal-body">
          <div className="row" style={{ gap: 10, marginBottom: 16 }}>
            <ProviderLogo provider={provider} size={28} />
            <div style={{ fontSize: 13, fontWeight: 500 }}>{account.label} · {provider.name}</div>
          </div>
          <div className="field-row">
            <div className="field">
              <label>{t('单位')}</label>
              <select className="select" value={unit} onChange={e => setUnit(e.target.value as CreditUnit)}>
                {(Object.keys(UNIT_LABEL) as CreditUnit[]).map(u => <option key={u} value={u}>{t(UNIT_LABEL[u])}</option>)}
              </select>
            </div>
            <div className="field">
              <label>{t('重置/到期日（可选）')}</label>
              <input className="input" type="date" value={resetAt} onChange={e => setResetAt(e.target.value)} />
            </div>
          </div>
          <div className="field-row">
            <div className="field">
              <label>{t('总额度')}</label>
              <input className="input" type="number" min="0" placeholder={t('如 100')} value={total} onChange={e => setTotal(e.target.value)} />
            </div>
            <div className="field">
              <label>{t('已使用')}</label>
              <input className="input" type="number" min="0" placeholder={t('如 20')} value={used} onChange={e => setUsed(e.target.value)} />
            </div>
          </div>
          {valid && totalNum > 0 && (
            <div style={{ background: 'var(--panel-2)', borderRadius: 8, padding: 12 }}>
              <div className="row between" style={{ fontSize: 12.5, marginBottom: 8 }}>
                <span style={{ color: 'var(--text-2)' }}>{t('剩余')} <b style={{ color: 'var(--text)' }}>{Math.max(0, totalNum - usedNum).toLocaleString()} {t(UNIT_LABEL[unit])}</b></span>
                <span className={`tag ${pct >= 90 ? 'red' : pct >= 70 ? 'amber' : 'green'}`}>{t('已用 {pct}%', { pct })}</span>
              </div>
              <div className="progress"><div style={{ width: `${Math.max(pct, 2)}%`, background: pct >= 90 ? 'var(--red)' : pct >= 70 ? 'var(--amber)' : 'var(--green)' }} /></div>
            </div>
          )}
          <div className="desc" style={{ marginTop: 10 }}>{t('来源：手动录入')}{existing ? t(' · 上次更新 {date}', { date: existing.capturedAt.slice(0, 10) }) : ''}</div>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t('取消')}</button>
          <button className="btn primary" disabled={!valid} onClick={() => onSave({
            unit, used: usedNum, total: totalNum,
            resetAt: resetAt ? new Date(`${resetAt}T23:59:59`).toISOString() : undefined,
            source: 'manual',
          })}>{t('保存')}</button>
        </div>
      </div>
    </div>
  )
}

/** 用量记录添加模态框 */
export function UsageModal({ accounts, projectSuggestions: projSug, onClose, onSave }: {
  accounts: AppState['accounts'];
  projectSuggestions?: string[];
  onClose: () => void;
  onSave: (e: UsageEventInput) => void
}) {
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '')
  const [date, setDate] = useState(todayISO())
  const [inputTokens, setInputTokens] = useState('0')
  const [outputTokens, setOutputTokens] = useState('0')
  const [estimatedCost, setEstimatedCost] = useState('0')
  const [model, setModel] = useState('')
  const [project, setProject] = useState('')
  const valid = !!accountId && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    [inputTokens, outputTokens, estimatedCost].every(v => v !== '' && !isNaN(Number(v)) && Number(v) >= 0)

  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 480 }}>
        <div className="modal-head"><h3>{t('添加用量记录')}</h3><button className="icon-btn" onClick={onClose}><X size={18} /></button></div>
        <div className="modal-body">
          {accounts.length === 0 ? (
            <div style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('请先添加一个账户后再录入用量。')}</div>
          ) : (
            <>
              <div className="field-row">
                <div className="field">
                  <label>{t('账户')}</label>
                  <select className="select" value={accountId} onChange={e => setAccountId(e.target.value)}>
                    {accounts.map(a => <option key={a.id} value={a.id}>{a.label} · {PROVIDER_MAP[a.providerId]?.shortName ?? a.providerId}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label>{t('日期')}</label>
                  <input className="input" type="date" value={date} onChange={e => setDate(e.target.value)} />
                </div>
              </div>
              <div className="field-row">
                <div className="field">
                  <label>{t('输入 Tokens')}</label>
                  <input className="input" type="number" min="0" value={inputTokens} onChange={e => setInputTokens(e.target.value)} />
                </div>
                <div className="field">
                  <label>{t('输出 Tokens')}</label>
                  <input className="input" type="number" min="0" value={outputTokens} onChange={e => setOutputTokens(e.target.value)} />
                </div>
              </div>
              <div className="field-row">
                <div className="field">
                  <label>{t('估算费用（元）')}</label>
                  <input className="input" type="number" min="0" step="0.001" value={estimatedCost} onChange={e => setEstimatedCost(e.target.value)} />
                </div>
                <div className="field">
                  <label>{t('模型（可选）')}</label>
                  <input className="input" placeholder={t('如 gpt-4o')} value={model} onChange={e => setModel(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label>{t('项目标签（可选）')}</label>
                <input className="input" list="acm-project-list" placeholder={t('如：短视频项目 / 客户 A（用量页可按项目汇总）')} value={project} onChange={e => setProject(e.target.value)} />
                <datalist id="acm-project-list">{(projSug ?? []).map(p => <option key={p} value={p} />)}</datalist>
              </div>
              <div className="desc">{t('费用为本地估算，以平台官方账单为准。')}</div>
            </>
          )}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t('取消')}</button>
          <button className="btn primary" disabled={!valid} onClick={() => onSave({
            accountId, date,
            inputTokens: Number(inputTokens), outputTokens: Number(outputTokens),
            estimatedCost: Number(estimatedCost), model: model.trim() || undefined,
            project: project.trim() || undefined,
          })}>{t('保存记录')}</button>
        </div>
      </div>
    </div>
  )
}

/** 数据导入确认模态框：选择覆盖或合并 */
/** 导出格式选择弹窗 */
export function ExportModal({ state, onClose, onExport }: {
  state: AppState; onClose: () => void; onExport: (format: ExportFormat, dir?: string) => void
}) {
  const [dir, setDir] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const options: { fmt: ExportFormat; icon: React.ReactNode; title: string; desc: string; tag?: string }[] = [
    { fmt: 'json', icon: <Download size={18} />, title: t('JSON 完整备份'), tag: t('推荐'),
      desc: t('全部数据（{a} 账户 / {q} 额度 / {u} 用量），可完整导回，不含密钥', { a: state.accounts.length, q: state.quotas.length, u: state.usage.length }) },
    { fmt: 'accounts-csv', icon: <KeyRound size={18} />, title: t('账户 CSV'),
      desc: t('平台、名称、模式、API 地址、备注（{n} 条），Excel 可直接打开，不含密钥', { n: state.accounts.length }) },
    { fmt: 'quotas-csv', icon: <Wallet size={18} />, title: t('额度 CSV'),
      desc: t('每个账户最新额度（单位/总额/已用/重置日），可导回匹配账户') },
    { fmt: 'usage-csv', icon: <BarChart3 size={18} />, title: t('用量 CSV'),
      desc: t('日期、账户、输入/输出 Tokens、费用、模型（{n} 条），可导回', { n: state.usage.length }) },
  ]
  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 520 }}>
        <div className="modal-head"><h3>{t('选择导出格式')}</h3><button className="icon-btn" onClick={onClose}><X size={18} /></button></div>
        <div className="modal-body">
          {/* 保存位置选择（桌面端可选目录，Web 端走浏览器下载） */}
          <div className="export-dir-box">
            <div className="row" style={{ gap: 8 }}>
              <span style={{ fontSize: 12.5, color: 'var(--text-2)', flex: 1 }}>{t('保存位置')}</span>
              {isDesktopApp() && <button className="btn sm" disabled={picking} onClick={async () => {
                setPicking(true)
                try {
                  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string) => Promise<string | null> } }
                  const invoke = w.__TAURI_INTERNALS__?.invoke
                  if (!invoke) return
                  const picked = await invoke('choose_save_dir')
                  if (picked) setDir(picked)
                } catch { /* 用户取消或不支持 */ }
                finally { setPicking(false) }
              }}><Download size={13} style={{ transform: 'rotate(180deg)' }} /> {picking ? t('选择中…') : t('选择文件夹')}</button>}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 6, wordBreak: 'break-all' }}>
              {dir ? t('将保存到：{dir}', { dir }) : (isDesktopApp() ? t('未选择 → 使用系统默认下载目录') : t('浏览器下载 → 由浏览器决定保存位置'))}
            </div>
            {dir && <button className="btn sm ghost" style={{ marginTop: 6 }} onClick={() => setDir(null)}>{t('清除，改回默认位置')}</button>}
          </div>
          <div className="provider-picker" style={{ gridTemplateColumns: '1fr', maxHeight: 'none', gap: 8 }}>
            {options.map(o => (
              <button key={o.fmt} className="provider-opt" style={{ padding: 13, alignItems: 'flex-start' }} onClick={() => onExport(o.fmt, dir ?? undefined)}>
                <span style={{ color: 'var(--primary)', marginTop: 2 }}>{o.icon}</span>
                <div style={{ textAlign: 'left', flex: 1 }}>
                  <div className="p-name">{o.title}{o.tag && <span className="tag green" style={{ marginLeft: 8, fontSize: 10 }}>{o.tag}</span>}</div>
                  <div className="desc" style={{ marginTop: 4 }}>{o.desc}</div>
                </div>
              </button>
            ))}
          </div>
        </div>
        <div className="modal-foot"><button className="btn" onClick={onClose}>{t('取消')}</button></div>
      </div>
    </div>
  )
}

/** CSV 导入预览弹窗：显示解析结果，确认后追加 */
export function CsvImportModal({ preview, current, onClose, onImport }: {
  preview: CsvImportPreview; current: AppState; onClose: () => void; onImport: (count: number) => void
}) {
  const title = preview.kind === 'accounts' ? '账户' : preview.kind === 'quotas' ? '额度' : '用量'
  const count = preview.kind === 'accounts'
    ? preview.accounts.accounts.length
    : preview.kind === 'quotas'
      ? preview.quotas.quotas.length
      : preview.events.length
  const rows: string[][] = preview.kind === 'accounts'
    ? preview.accounts.accounts.slice(0, 8).map(a => [a.label, PROVIDER_MAP[a.providerId]?.shortName ?? a.providerId, t(MODE_LABEL[a.mode]), a.note ?? ''])
    : preview.kind === 'quotas'
      ? preview.quotas.quotas.slice(0, 8).map(q => [current.accounts.find(a => a.id === q.accountId)?.label ?? q.accountId, t(UNIT_LABEL[q.unit]), String(q.total), String(q.used)])
      : preview.events.slice(0, 8).map(e => [e.date, current.accounts.find(a => a.id === e.accountId)?.label ?? e.accountId, String(e.inputTokens), String(e.outputTokens), `¥${e.estimatedCost}`])
  const heads = preview.kind === 'accounts' ? ['名称', '平台', '模式', '备注']
    : preview.kind === 'quotas' ? ['账户', '单位', '总额', '已用']
      : ['日期', '账户', '输入', '输出', '费用']
  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 560 }}>
        <div className="modal-head"><h3>{t('导入{title} CSV', { title: t(title) })}</h3><button className="icon-btn" onClick={onClose}><X size={18} /></button></div>
        <div className="modal-body">
          <div style={{ fontSize: 13, marginBottom: 12 }}>{t('识别到 {count} 条{title}记录，将追加到现有数据（不会删除已有内容）：', { count, title: t(title) })}</div>
          {count === 0 ? (
            <div style={{ color: 'var(--text-3)', fontSize: 12.5, padding: 20, textAlign: 'center' }}>{t('未解析到有效数据行，请检查表头格式')}</div>
          ) : (
            <div style={{ maxHeight: 260, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
              <table className="key-table" style={{ fontSize: 12 }}>
                <thead><tr>{heads.map(h => <th key={h}>{t(h)}</th>)}</tr></thead>
                <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
              </table>
            </div>
          )}
          {count > 8 && <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 8 }}>{t('仅预览前 8 条，共 {count} 条', { count })}</div>}
          {preview.kind === 'accounts' && preview.accounts.unknownProviders.length > 0 && (
            <div style={{ fontSize: 11.5, color: 'var(--amber)', marginTop: 8 }}>{t('未识别平台：{list}（将按原 id 保存）', { list: preview.accounts.unknownProviders.join('、') })}</div>
          )}
          {preview.kind === 'quotas' && preview.quotas.unmatched.length > 0 && (
            <div style={{ fontSize: 11.5, color: 'var(--amber)', marginTop: 8 }}>{t('未匹配账户：{list}{more}（这些行已跳过）', { list: preview.quotas.unmatched.slice(0, 5).join('、'), more: preview.quotas.unmatched.length > 5 ? '…' : '' })}</div>
          )}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t('取消')}</button>
          <button className="btn primary" disabled={count === 0} onClick={() => onImport(count)}>{t('确认导入 {count} 条', { count })}</button>
        </div>
      </div>
    </div>
  )
}

/** 第三方 API 服务清单导入：预览 + 主密码加密入库 */
export function ServiceImportModal({ entries, current, sessionPwd, onClose, onImport }: {
  entries: ServiceEntry[]; current: AppState; sessionPwd: string; onClose: () => void;
  onImport: (accounts: AppState['accounts'], quotas: QuotaSnapshot[], pwd: string) => void
}) {
  const [selected, setSelected] = useState<Set<number>>(() => new Set(entries.map((_, i) => i)))
  const [pwd, setPwd] = useState(sessionPwd || getBiometricPassword() || '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const known = new Set(current.accounts.map(a => `${a.providerId}|${a.label}`))
  const dupCount = entries.filter(e => known.has(`${e.providerId}|${e.label}`)).length

  const maskKey = (k: string) => k.length > 12 ? `${k.slice(0, 6)}…${k.slice(-4)}` : (k ? '••••' : t('（空）'))

  const doImport = async () => {
    setErr('')
    if (!isVaultInitialized()) { setErr('请先在「设置 → 安全」创建保险箱，再导入含密钥的清单'); return }
    if (!pwd) { setErr('请输入主密码用于加密密钥'); return }
    setBusy(true)
    try {
      const ok = await verifyVault(pwd)
      if (!ok) { setErr('主密码错误'); return }
      const now = new Date().toISOString()
      const accounts: AppState['accounts'] = []
      const quotas: QuotaSnapshot[] = []
      for (const i of selected) {
        const e = entries[i]
        if (!e.plainKey) continue // 空密钥跳过（如本地服务可能无需密钥）
        const enc = await encryptSecret(e.plainKey, pwd)
        const accId = uid('acc')
        accounts.push({
          id: accId, providerId: e.providerId, label: e.label, mode: 'api',
          encryptedKey: enc, keyFingerprint: fingerprint(e.plainKey),
          apiUrl: e.apiBase || undefined, note: e.note,
          createdAt: now, updatedAt: now,
        })
        if (e.quota) {
          quotas.push({
            id: uid('q'), accountId: accId, unit: 'currency',
            total: e.quota.total, used: 0,
            capturedAt: now, source: 'import',
          })
        }
      }
      onImport(accounts, quotas, pwd)
    } catch (e: any) { setErr(e.message ?? '导入失败') }
    finally { setBusy(false) }
  }

  const toggle = (i: number) => setSelected(prev => {
    const next = new Set(prev); if (next.has(i)) next.delete(i); else next.add(i); return next
  })

  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 660 }}>
        <div className="modal-head"><h3>{t('导入 API 服务清单')}</h3><button className="icon-btn" onClick={onClose}><X size={18} /></button></div>
        <div className="modal-body">
          <div style={{ fontSize: 12.5, color: 'var(--text-2)', marginBottom: 10 }}>
            {t('识别到 {n} 个服务（含密钥）。请选择要导入的项，密钥将用主密码 AES-256-GCM 加密后仅存本机。', { n: entries.length })}
          </div>
          {dupCount > 0 && <div style={{ fontSize: 11.5, color: 'var(--amber)', marginBottom: 8 }}>{t('{n} 项与现有账户重名，将自动跳过。', { n: dupCount })}</div>}
          <div style={{ maxHeight: 280, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
            <table className="key-table" style={{ fontSize: 12 }}>
              <thead><tr><th style={{ width: 34 }}></th><th>{t('名称 / 用途')}</th><th>{t('平台')}</th><th>API Key</th><th>{t('额度')}</th></tr></thead>
              <tbody>
                {entries.map((e, i) => {
                  const p = PROVIDER_MAP[e.providerId]
                  const isDup = known.has(`${e.providerId}|${e.label}`)
                  return (
                    <tr key={i} style={{ opacity: isDup ? 0.5 : 1 }} onClick={() => !isDup && toggle(i)}>
                      <td><input type="checkbox" checked={selected.has(i) && !isDup} disabled={isDup} onChange={() => toggle(i)} onClick={ev => ev.stopPropagation()} /></td>
                      <td><div style={{ fontWeight: 500 }}>{e.label}</div><div style={{ color: 'var(--text-3)', fontSize: 11 }}>{e.note} · {e.model}</div></td>
                      <td>{p?.shortName ?? e.name}</td>
                      <td className="mono" style={{ fontSize: 11 }}>{maskKey(e.plainKey)}</td>
                      <td>{e.quota ? `¥${e.quota.total}` : '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="field" style={{ marginTop: 14 }}>
            <label>{t('主密码（用于加密密钥{extra}）', { extra: isVaultInitialized() ? '' : t(' · 保险箱尚未创建') })}</label>
            <input className="input" type="text" placeholder={t('输入主密码')} value={pwd} onChange={e => setPwd(e.target.value)} />
          </div>
          {err && <div style={{ fontSize: 12, color: 'var(--red)', marginTop: 8 }}>{t(err)}</div>}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t('取消')}</button>
          <button className="btn primary" disabled={busy || selected.size === 0} onClick={() => void doImport()}>
            {busy ? t('加密导入中…') : t('安全导入 {n} 项', { n: selected.size })}
          </button>
        </div>
      </div>
    </div>
  )
}

export function ImportModal({ incoming, current, onClose, onImport }: {
  incoming: AppState; current: AppState; onClose: () => void; onImport: (mode: 'replace' | 'merge') => void
}) {
  const newIds = incoming.accounts.filter(a => !current.accounts.some(c => c.id === a.id)).length
  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 480 }}>
        <div className="modal-head"><h3>{t('导入数据')}</h3><button className="icon-btn" onClick={onClose}><X size={18} /></button></div>
        <div className="modal-body">
          <div className="field">
            <label>{t('导入方式')}</label>
            <div className="provider-picker" style={{ gridTemplateColumns: '1fr', maxHeight: 'none' }}>
              <button className="provider-opt" style={{ padding: 14 }} onClick={() => onImport('merge')}>
                <RefreshCw size={18} style={{ color: 'var(--primary)' }} />
                <div style={{ textAlign: 'left' }}>
                  <div className="p-name">{t('合并（推荐）')}</div>
                  <div className="desc" style={{ marginTop: 4 }}>{t('保留当前数据，追加 {n} 个新账户；相同 id 不重复', { n: newIds })}</div>
                </div>
              </button>
              <button className="provider-opt" style={{ padding: 14 }} onClick={() => onImport('replace')}>
                <Trash2 size={18} style={{ color: 'var(--red)' }} />
                <div style={{ textAlign: 'left' }}>
                  <div className="p-name">{t('覆盖')}</div>
                  <div className="desc" style={{ marginTop: 4 }}>{t('清空当前全部数据，仅保留备份内容（不可撤销）')}</div>
                </div>
              </button>
            </div>
          </div>
        </div>
        <div className="modal-foot"><button className="btn" onClick={onClose}>{t('取消')}</button></div>
      </div>
    </div>
  )
}


/** 通用分页控件（每页 3 条），各列表页复用 */
