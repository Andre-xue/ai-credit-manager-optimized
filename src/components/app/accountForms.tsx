// v0.1.715 DUP-04 大文件拆分：账户添加表单与平台选择/智能粘贴弹窗。
// 原 App.tsx 对应段落整块移入，逻辑与 JSX 原样保留，行为不变。
import { useEffect, useMemo, useRef, useState } from 'react'
import { t } from '../../core/i18n'
import { getKeyPageUrl, VOICE_KEY_PROVIDER } from '../../core/keyUrls'
import { ExternalLink, RefreshCw, Wallet, X, Search } from 'lucide-react'
import { AppState, ProviderDefinition, CreditUnit, QuotaSnapshot } from '../../core/types'
import { isLocalProvider } from '../../core/types'
import { detectLocalServices, checkLocalService, startLocalService, fetchLocalModels, chooseModelFile, type LocalService } from '../../core/localServices'
import { detectModelCapability, shouldHideFromChat, isMotionModule } from '../../core/modelCapability'
import { VOICE_PROVIDERS } from '../../core/voiceProviders'
import { LocalServiceKey } from '../../core/types'
import { PROVIDERS, PROVIDER_MAP, CATEGORY_LABEL, CATEGORY_ORDER } from '../../data/providers'
import { uid } from '../../core/store'
import { detectProviderFromKey, extractKey } from '../../core/keyDetect'
import { isVaultInitialized, verifyVault, encryptSecret, fingerprint, getBiometricPassword } from '../../core/crypto'
import { formatUsageBalance, errorText, NO_BALANCE_API_NOTE } from '../../core/adapters'
import { getAdapterWithPlugins } from '../../core/pluginRuntime'
import { openExternal, isDesktopApp } from '../../core/openExternal'
import { NOTE_CATEGORIES, buildNote, defaultCategoryForProvider, type NoteCategory } from '../../core/modelCategories'
import { saveAccountModels } from '../../core/accountModels'
import { fetchProviderModels } from '../../core/providerCall'
import { type ServiceController } from '../../core/useServiceController'
import { ServiceSwitch } from '../ServiceSwitch'
import { inferbaseLimitsText } from '../../core/inferbase'
import { oneAiLimitsText } from '../../core/oneai'
import { anyApiLimitsText } from '../../core/anyapi'
import { tokenRouterLimitsText } from '../../core/tokenrouter'
import { momaLimitsText } from '../../core/moma'
import { ProviderLogo } from './shared'

export function LocalAccountFormModal({ provider, sessionPwd, onClose, onSave, notify, onStartService, serviceController }: {
  provider: ProviderDefinition; sessionPwd: string;
  onClose: () => void;
  onSave: (account: AppState['accounts'][number], pwd: string) => void;
  notify: (m: string, kind?: 'ok' | 'err') => void;
  /** 一键启动入口：优先走服务控制器（同步开关状态），缺省直接拉进程 */
  onStartService?: (key: LocalServiceKey) => Promise<{ ok: boolean; message: string }>;
  /** 服务开关控制器：开关关闭时弹窗不探测服务（开关即权威），需先打开开关 */
  serviceController?: ServiceController;
}) {
  const [services, setServices] = useState<LocalService[]>([])
  const [selected, setSelected] = useState<LocalService | null>(null)
  const [path, setPath] = useState('')
  const [note, setNote] = useState('')
  const [detecting, setDetecting] = useState(true)
  const [detectErr, setDetectErr] = useState('')
  const [busy, setBusy] = useState(false)
  // 就地输入主密码（无会话解锁/生物识别时）
  const [formPwd, setFormPwd] = useState('')
  const pwdRef = useRef<HTMLInputElement>(null)
  // 探测序号：只有最新一次探测的结果可以落盘，避免旧探测晚返回覆盖新状态
  const detectSeq = useRef(0)
  const setPwdFocus = () => pwdRef.current?.focus()
  const needInlinePwd = !sessionPwd && !getBiometricPassword()
  // 从本地服务拉取的已加载模型列表（选择式输入主入口）
  const [availModels, setAvailModels] = useState<string[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsErr, setModelsErr] = useState('')

  const serviceKey = provider.id === 'local-ollama' ? 'ollama'
    : provider.id === 'local-comfyui' ? 'comfyui' : 'lmstudio'
  // 开关即权威：该服务开关关闭时不探测本机服务（哪怕端口上正好有服务在跑也不显示），
  // 打开开关后才探测。控制器缺省时（异常路径）按开启处理，不挡正常添加。
  const svcEnabled = serviceController ? serviceController.enabled(serviceKey) : true
  /** 拉取当前服务的模型列表 */
  const loadModels = async (svc: LocalService) => {
    setModelsLoading(true); setModelsErr('')
    const r = await fetchLocalModels(serviceKey, svc.url)
    setAvailModels(r.models)
    setModelsErr(r.error ?? '')
    setModelsLoading(false)
  }
  // 选中服务变化时拉取模型列表
  useEffect(() => {
    if (selected) void loadModels(selected)
    else { setAvailModels([]); setModelsErr('') }
  }, [selected?.url])

  // 当前弹窗期望的服务类型（用于过滤探测结果，避免把别的本地服务混进来）
  const expectService = provider.id === 'local-ollama' ? 'Ollama'
    : provider.id === 'local-comfyui' ? 'ComfyUI' : ''
  const detect = async () => {
    // 开关关闭：不探测，直接清空（与设置页开关状态保持一致）
    if (!svcEnabled) { setServices([]); setSelected(null); setDetecting(false); return }
    const seq = ++detectSeq.current
    setDetecting(true); setDetectErr('')
    // 先直查期望服务的默认端口（单服务指纹校验，命中即返回，不必跑全端口扫描）
    if (expectService) {
      const url = await checkLocalService(serviceKey).catch(() => null)
      if (seq !== detectSeq.current) return
      if (url) {
        const port = Number(new URL(url).port) || (serviceKey === 'ollama' ? 11434 : serviceKey === 'comfyui' ? 8188 : 1234)
        const svc: LocalService = { service: expectService, host: '127.0.0.1', port, url }
        setServices([svc]); setSelected(svc); setDetecting(false)
        return
      }
    }
    const r = await detectLocalServices()
    if (seq !== detectSeq.current) return
    // 按 provider 精确匹配：如添加 Ollama 只显示识别为 Ollama 的服务
    const matched = expectService ? r.services.filter(s => s.service === expectService) : r.services
    setServices(matched)
    setDetectErr(r.error ?? '')
    if (matched.length) setSelected(prev => prev && matched.some(s => s.port === prev.port) ? prev : matched[0])
    else setSelected(null)
    setDetecting(false)
  }
  // 开关状态驱动探测：打开（含弹窗打开时已开）→ 探测；关闭 → 作废进行中的探测并清空
  useEffect(() => {
    if (svcEnabled) void detect()
    else { detectSeq.current++; setServices([]); setSelected(null); setDetecting(false) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svcEnabled])

  // 一键启动：探测不到服务时直接在弹窗内拉起本机服务，起来后自动重新探测并选中
  const [starting, setStarting] = useState(false)
  const startService = async () => {
    setStarting(true)
    // 作废进行中的探测并退出「正在探测」状态：启动与探测互不阻塞，按钮点下去立刻有反馈
    detectSeq.current++
    setDetecting(false)
    try {
      const r = onStartService ? await onStartService(serviceKey) : await startLocalService(serviceKey)
      if (!r.ok) { notify(r.message); return }
      notify(t('正在启动 {service}…', { service: expectService || provider.shortName }))
      // 轮询等待服务真正开始监听（最多约 21 秒），命中后自动重新探测
      for (let i = 0; i < 14; i++) {
        await new Promise(res => setTimeout(res, 1500))
        const url = await checkLocalService(serviceKey).catch(() => null)
        if (url) { await detect(); return }
      }
      notify(t('启动命令已执行，但仍未探测到 {service}，请确认本机已正确安装后点「重新探测」', { service: expectService || provider.shortName }))
    } finally { setStarting(false) }
  }

  const submit = async () => {
    if (!selected) { notify('请先选择本机探测到的服务'); return }
    if (!path.trim()) { notify('请选择或输入模型'); return }
    if (isMotionModule(path.trim())) { notify('这是 AnimateDiff 运动模块，不能单独作为模型使用，请选择一个 checkpoint 底模'); return }
    if (!isVaultInitialized()) { notify('请先在「设置 → 安全」创建保险箱'); return }
    // 密码来源：会话解锁 > 生物识别 > 表单内就地输入（不再强制跳转到 Key 管理页解锁）
    const pwd = sessionPwd || getBiometricPassword() || formPwd.trim()
    if (!pwd) { notify('请在下方输入主密码以加密保存'); setPwdFocus(); return }
    setBusy(true)
    try {
      if (!(await verifyVault(pwd))) { notify('主密码错误', 'err'); return }
      // Key 值 = 模型路径地址；apiUrl = 探测到的本机网关（不可改）
      const enc = await encryptSecret(path.trim(), pwd)
      const now = new Date().toISOString()
      const capability = detectModelCapability(path.trim())
      const account: AppState['accounts'][number] = {
        id: uid('acc'), providerId: provider.id, label: path.trim().split(/[\\/]/).pop() || provider.shortName,
        mode: 'api', encryptedKey: enc, keyFingerprint: fingerprint(path.trim()),
        apiUrl: selected.url, note: note.trim() || `本地 ${selected.service}`,
        modelCapability: capability.capability,
        createdAt: now, updatedAt: now,
      }
      onSave(account, pwd)
    } catch (e) { notify((e as Error)?.message ?? '保存失败') }
    finally { setBusy(false) }
  }

  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal account-form-modal" style={{ maxWidth: 520 }}>
        <div className="modal-head">
          <div className="row" style={{ gap: 10 }}>
            <ProviderLogo provider={provider} size={30} />
            <div>
              <h3 style={{ margin: 0 }}>{t('添加本地模型 · {name}', { name: provider.shortName })}</h3>
              <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>{t('网关地址由本机实时探测，不可修改')}</div>
            </div>
          </div>
          <button className="icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="modal-body">
          <div className="form-row">
            <label className="form-label">{t('本机服务（实时探测 · 网关与端口不可改）')}</label>
            {!svcEnabled && serviceController ? (
              <>
                <div className="form-static" style={{ color: 'var(--text-2)' }}>
                  {t('{service} 的服务开关已关闭。关闭时不探测本机服务，打开开关后才能检测并添加。', { service: expectService || provider.shortName })}
                </div>
                <div style={{ marginTop: 8 }}>
                  <ServiceSwitch controller={serviceController} serviceKey={serviceKey} />
                </div>
              </>
            ) : (
              <>
                {detecting ? <div className="form-static">{t('正在探测本机服务…')}</div> : services.length === 0
                  ? <div className="form-static" style={{ color: 'var(--red)' }}>
                      {detectErr || (expectService
                        ? t('未检测到运行中的 {service} 服务，请先在本机启动{portHint}后点「重新探测」', { service: expectService, portHint: expectService === 'Ollama' ? t('（默认端口 11434）') : expectService === 'ComfyUI' ? t('（默认端口 8188）') : '' })
                        : t('未检测到本机本地模型服务，请确认服务已启动'))}
                    </div>
                  : <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {services.map(s => (
                      <button key={`${s.host}:${s.port}`} className={`backup-option ${selected?.port === s.port ? 'active' : ''}`} onClick={() => setSelected(s)}>
                        <span><b>{s.service}</b><small>{s.url}</small></span>
                      </button>
                    ))}
                  </div>}
                <div className="row" style={{ gap: 8, marginTop: 8 }}>
                  <button className="btn sm" onClick={() => void detect()} disabled={detecting || starting}>{t('重新探测')}</button>
                  {serviceKey !== 'lmstudio' && isDesktopApp() && (
                    services.length === 0 ? (
                      <button className="btn sm primary" onClick={() => void startService()} disabled={starting}>
                        {starting ? t('正在启动…') : t('一键启动 {service}', { service: expectService || provider.shortName })}
                      </button>
                    ) : (
                      // 已探测到 = 服务已在运行：按钮常显但禁用，明示状态，避免用户以为 Ollama 没有一键启动
                      <button className="btn sm" disabled>{t('{service} 已在运行', { service: expectService || provider.shortName })}</button>
                    )
                  )}
                </div>
              </>
            )}
          </div>
          <div className="form-row" style={{ marginTop: 12 }}>
            <label className="form-label">{t('选择模型')}
              <span style={{ fontWeight: 400, color: 'var(--text-3)', fontSize: 11 }}>{t('（作为标识加密保存）')}</span>
            </label>
            {/* 主入口：从服务已加载的模型列表选择（自动标注能力类型） */}
            {availModels.length > 0 ? (
              <select className="select" value={path} onChange={e => setPath(e.target.value)} disabled={busy} style={{ width: '100%' }}>
                <option value="">{t('请选择模型…')}</option>
                {availModels.map(m => {
                  const cap = detectModelCapability(m)
                  // 运动模块不是底模：列出但禁用，避免被误选为图像/对话模型
                  return <option key={m} value={m} disabled={isMotionModule(m)}>{m}　[{t(cap.label)}]</option>
                })}
              </select>
            ) : modelsLoading ? (
              <div className="me-skeleton-stack" aria-label={t('正在从本机服务读取模型列表')}>
                <div className="me-skeleton" style={{ height: 14, width: '72%' }} />
                <div className="me-skeleton" style={{ height: 14, width: '55%', marginTop: 8 }} />
                <div className="me-skeleton" style={{ height: 14, width: '63%', marginTop: 8 }} />
              </div>
            ) : (
              <div className="local-model-hint">
                {modelsErr ? t('未能自动读取模型列表：{err}', { err: modelsErr }) : t('本机服务暂无可读取的模型列表')}
              </div>
            )}
            {availModels.some(m => isMotionModule(m)) && (
              <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 6, lineHeight: 1.6 }}>
                {t('列表中灰色的运动模块不能单独添加为账户；它在「AI 视频 · 本地」页里与底模搭配生成视频，直接从 ComfyUI 读取，无需在此添加')}
              </div>
            )}
            {/* 选中模型的能力标注与提示 */}
            {path.trim() && (() => {
              const cap = detectModelCapability(path.trim())
              const hidden = shouldHideFromChat(cap)
              return (
                <div className={`model-cap-hint ${hidden ? 'warn' : ''}`}>
                  <span className="cap-badge">{t(cap.label)}</span>
                  <span>{isMotionModule(path.trim())
                    ? t('这是 AnimateDiff 运动模块，不能单独出图或对话；需在 ComfyUI 的 AnimateDiff 工作流中搭配 SD1.5 底模生成视频。')
                    : hidden
                    ? t('{reason}识别为「{label}」模型，不能用于 AI 聊天对话；添加后会在聊天列表自动隐藏。', { reason: cap.reason, label: t(cap.label) })
                    : cap.capability === 'translation'
                      ? t('翻译专用模型，可走对话接口但更适合翻译任务。')
                      : cap.capability === 'unknown'
                        ? t('未识别类型，默认允许聊天；如实际不能对话请留意。')
                        : t('识别为对话模型，可用于 AI 聊天。')}</span>
                </div>
              )
            })()}
            <div className="local-model-actions">
              <button className="btn sm" disabled={busy || modelsLoading} onClick={() => { if (selected) void loadModels(selected) }}>
                {modelsLoading ? t('读取中…') : t('刷新模型列表')}
              </button>
              <button className="btn sm" disabled={busy} onClick={async () => {
                const picked = await chooseModelFile()
                if (picked) setPath(picked.split(/[\\/]/).pop() || picked)
              }}>{t('浏览本地文件…')}</button>
            </div>
            {/* 兜底：手动输入 */}
            <input className="input" style={{ marginTop: 8 }} value={path} onChange={e => setPath(e.target.value)}
              placeholder={t('也可手动输入模型名，如 llama3:latest')} disabled={busy} />
            <div className="local-model-note">
              {t('优先从服务已加载的模型中选择；「浏览本地文件」仅取文件名作标识。支持格式：Ollama 用自身管理的模型（如 llama3、qwen2.5:7b）；ComfyUI 支持 .gguf / .safetensors / .ckpt / .bin（需放在 ComfyUI 的 models 目录）；LM Studio 支持 .gguf。App 不直接加载文件，实际调用由本机服务完成。')}
            </div>
          </div>
          <div className="form-row" style={{ marginTop: 12 }}>
            <label className="form-label">{t('备注（可选）')}</label>
            <input className="input" value={note} onChange={e => setNote(e.target.value)} placeholder={t('用途说明')} disabled={busy} />
          </div>
          {needInlinePwd && (
            <div className="form-row" style={{ marginTop: 12 }}>
              <label className="form-label">{t('主密码')} <span className="req">*</span> <span style={{ color: 'var(--text-3)', fontWeight: 400 }}>{t('· 用于加密本次保存，输入后本次会话记住')}</span></label>
              <input ref={pwdRef} className="input" type="password" value={formPwd} onChange={e => setFormPwd(e.target.value)} placeholder={t('输入保险箱主密码')} disabled={busy} />
            </div>
          )}
          <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 10, lineHeight: 1.6 }}>
            {t('本地模型仅保存在本机，不参与云同步、备份与导出（路径含本机信息，无跨端意义）。')}
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t('取消')}</button>
          <button className="btn primary" onClick={() => void submit()} disabled={busy || !selected}>{busy ? t('保存中…') : t('添加本地模型')}</button>
        </div>
      </div>
    </div>
  )
}

export function PlatformPickerModal({ onClose, onPick, excludeLocal }: {
  onClose: () => void; onPick: (providerId: string) => void
  /** v0.1.547：手机端不提供本地模型账户（本地服务是桌面专属），选择器里不列本地平台 */
  excludeLocal?: boolean
}) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<ProviderDefinition['category'] | 'all'>('all')
  const q = query.trim().toLowerCase()
  const matched = PROVIDERS.filter(p =>
    (!excludeLocal || !isLocalProvider(p.id)) &&
    (category === 'all' || p.category === category) &&
    (!q || p.name.toLowerCase().includes(q) || p.shortName.toLowerCase().includes(q) || p.id.includes(q)),
  )
  const grouped = CATEGORY_ORDER
    .map(cat => ({ cat, items: matched.filter(p => p.category === cat) }))
    .filter(g => g.items.length > 0)
  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal picker-modal" style={{ maxWidth: 640 }}>
        <div className="modal-head"><h3>{t('选择平台')}</h3><button className="icon-btn" onClick={onClose}><X size={18} /></button></div>
        <div className="modal-body">
          <div style={{ fontSize: 12.5, color: 'var(--text-3)', marginBottom: 12 }}>{t('按模型功能分类 · 共 {n} 个平台', { n: PROVIDERS.filter(p => !excludeLocal || !isLocalProvider(p.id)).length })}</div>
          <div className="row" style={{ gap: 8, marginBottom: 12 }}>
            <div className="search-wrap" style={{ flex: 1 }}>
              <Search size={14} />
              <input className="input" placeholder={t('搜索平台名称…')} value={query} onChange={e => setQuery(e.target.value)} />
            </div>
          </div>
          <div className="category-chips">
            <button className={`chip ${category === 'all' ? 'active' : ''}`} onClick={() => setCategory('all')}>{t('全部')}</button>
            {CATEGORY_ORDER.filter(cat => !excludeLocal || cat !== 'local').map(cat => (
              <button key={cat} className={`chip ${category === cat ? 'active' : ''}`} onClick={() => setCategory(cat)}>{t(CATEGORY_LABEL[cat])}</button>
            ))}
          </div>
          <div className="platform-groups">
            {grouped.length === 0 && <div style={{ padding: 30, textAlign: 'center', color: 'var(--text-3)', fontSize: 13 }}>{t('没有匹配的平台')}</div>}
            {grouped.map(g => (
              <div className="platform-group" key={g.cat}>
                <div className="platform-group-title"><span className={`cat-dot cat-${g.cat}`} />{t(CATEGORY_LABEL[g.cat])} <span className="hint">{g.items.length}</span></div>
                <div className="provider-picker" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
                  {g.items.map(p => (
                    <button key={p.id} className="provider-opt" onClick={() => onPick(p.id)} title={t('添加 {name}', { name: p.name })}>
                      <ProviderLogo provider={p} size={30} />
                      <span className="p-name">{p.shortName}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="modal-foot"><button className="btn" onClick={onClose}>{t('取消')}</button></div>
      </div>
    </div>
  )
}

/** 第二步：填表 —— 平台名(固定) / API链接(只读可跳转) / 备注 / Key+自动余额 */
/** 智能粘贴：粘贴 API Key（可带说明文字）→ 按格式识别平台 → 确认后带着 Key 打开添加账户表单 */
export function SmartPasteModal({ onClose, onConfirm }: {
  onClose: () => void
  onConfirm: (providerId: string, key: string) => void
}) {
  const [text, setText] = useState('')
  const [picked, setPicked] = useState('')
  const detection = useMemo(() => detectProviderFromKey(text), [text])
  const key = useMemo(() => extractKey(text), [text])
  useEffect(() => { if (detection) setPicked(detection.providerId) }, [detection?.providerId])
  const candidates = PROVIDERS.filter(p => !p.id.startsWith('local-'))
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 520 }}>
        <div className="modal-head"><h3 style={{ margin: 0 }}>{t('智能粘贴添加账户')}</h3><button className="icon-btn" onClick={onClose}><X size={18} /></button></div>
        <div style={{ padding: '4px 18px 18px' }}>
          <p style={{ fontSize: 13, lineHeight: 1.6, marginTop: 0, color: 'var(--text-2)' }}>{t('把 API Key 粘贴进来（带说明文字也没关系），按格式自动识别平台；识别不准可以在下面改选。')}</p>
          <textarea
            value={text} onChange={e => setText(e.target.value)} rows={3} autoFocus
            placeholder={t('粘贴 API Key，例如 sk-… / gsk_… / sk-ant-…')}
            style={{ width: '100%', boxSizing: 'border-box', fontFamily: 'monospace', fontSize: 12.5 }}
          />
          {text.trim() && !key && <p style={{ fontSize: 12.5, color: 'var(--red)' }}>{t('没识别到像 Key 的内容（需要一段至少 16 位的字母数字串）。')}</p>}
          {key && (
            <div style={{ marginTop: 10 }}>
              {detection
                ? <p style={{ fontSize: 12.5, margin: 0, color: 'var(--text-2)' }}>{t('识别结果：')}<b>{PROVIDER_MAP[detection.providerId]?.name ?? detection.providerId}</b>{detection.confidence === 'low' ? t('（低置信，请确认）') : ''} · {detection.reason}</p>
                : <p style={{ fontSize: 12.5, margin: 0, color: 'var(--text-2)' }}>{t('这个 Key 的格式没有特征，请手动选择平台：')}</p>}
              <div className="row" style={{ gap: 8, marginTop: 10, alignItems: 'center' }}>
                <span style={{ fontSize: 13 }}>{t('平台')}</span>
                <select className="select" value={picked} onChange={e => setPicked(e.target.value)} style={{ flex: 1 }}>
                  <option value="">{t('请选择平台')}</option>
                  {candidates.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
            </div>
          )}
          <div className="row" style={{ gap: 8, marginTop: 16, justifyContent: 'flex-end' }}>
            <button className="btn" onClick={onClose}>{t('取消')}</button>
            <button className="btn primary" disabled={!key || !picked} onClick={() => onConfirm(picked, key)}>{t('下一步：填写账户信息')}</button>
          </div>
        </div>
      </div>
    </div>
  )
}

export function AccountFormModal({ provider, sessionPwd, onClose, onSave, groupSuggestions, initialSecret }: {
  provider: ProviderDefinition; sessionPwd: string;
  onClose: () => void;
  onSave: (data: { account: AppState['accounts'][number]; quota?: QuotaSnapshot; pwd: string }) => void
  groupSuggestions: string[]
  /** 智能粘贴带入的 Key（预填密钥框） */
  initialSecret?: string
}) {
  const [note, setNote] = useState('')
  const [group, setGroup] = useState('')
  // v0.1.527：外接平台（TokenRouter/One AI/Inferbase/AnyAPI/自定义端点）默认外接型，其余通用型（可手动改）
  const [noteCat, setNoteCat] = useState<NoteCategory>(() => defaultCategoryForProvider(provider.id))
  const [secret, setSecret] = useState(initialSecret ?? '')
  const [balance, setBalance] = useState<string | null>(null)
  // 已获取的剩余额度（结构化保存，提交时生成初始额度快照；label 型结果无快照）
  const [fetchedQuota, setFetchedQuota] = useState<{ total: number; unit: CreditUnit } | null>(null)
  const [fetching, setFetching] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  // 就地输入主密码（无会话解锁/生物识别时）
  const [formPwd, setFormPwd] = useState('')
  const pwdRef = useRef<HTMLInputElement>(null)
  const needInlinePwd = !sessionPwd && !getBiometricPassword()
  const adapter = getAdapterWithPlugins(provider.id)

  const isCustom = provider.id === 'custom-endpoint'
  const [customUrl, setCustomUrl] = useState('')
  const isVoiceCfg = provider.id === 'voice-config'
  // 语音配置(APP)可选服务商（需 API Key 的；system/local 无需 Key，排除）
  const voiceProviderChoices = VOICE_PROVIDERS.filter(p => p.id !== 'system' && p.id !== 'local')
  const [voiceProvider, setVoiceProvider] = useState<string>(voiceProviderChoices[0]?.id ?? 'aliyun')
  const chosenVoice = voiceProviderChoices.find(p => p.id === voiceProvider)

  const apiUrl = isCustom ? customUrl.trim() : (provider.apiBaseUrl ?? '')
  // 语音配置：API 链接用所选服务商官方文档；其余用平台默认
  const keyUrl = isVoiceCfg
    ? (voiceProvider && VOICE_KEY_PROVIDER[voiceProvider] && PROVIDER_MAP[VOICE_KEY_PROVIDER[voiceProvider]]
      ? getKeyPageUrl(PROVIDER_MAP[VOICE_KEY_PROVIDER[voiceProvider]])
      : (chosenVoice?.docs ?? provider.officialUrl))
    : getKeyPageUrl(provider)

  const fetchBalance = async () => {
    setErr('')
    if (!secret.trim()) { setErr('请先输入 API Key'); return }
    if (!adapter.supported) {
      // 有专属说明的平台（如硅基流动接口已下线）优先展示专属人话，不让用户对着下线接口的报错猜
      setBalance(NO_BALANCE_API_NOTE[provider.id] ?? '该平台无公开余额 API，请在官方页面查看后手动录入')
      return
    }
    setFetching(true)
    try {
      const r = await adapter.fetchUsage!(secret.trim())
      setBalance(formatUsageBalance(r))
      if (r.label) setFetchedQuota(null)
      else if (r.remaining !== undefined) setFetchedQuota({ total: r.remaining, unit: 'currency' })
      else setFetchedQuota({ total: Math.max(0, (r.total ?? r.used) - r.used), unit: r.unit })
    } catch (e: any) { setErr(errorText(e, '获取余额失败')); setBalance(null); setFetchedQuota(null) }
    finally { setFetching(false) }
  }

  const reset = () => { setNote(''); setNoteCat(defaultCategoryForProvider(provider.id)); setSecret(''); setBalance(null); setFetchedQuota(null); setErr('') }

  const submit = async () => {
    setErr('')
    if (isCustom && !customUrl.trim()) { setErr('请填写服务地址'); return }
    if (isCustom && !/^https?:\/\//i.test(customUrl.trim())) { setErr('服务地址需以 http:// 或 https:// 开头'); return }
    if (!isCustom && !secret.trim()) { setErr('请填写 API Key'); return }
    // 自定义端点没有 Key 时用占位值加密保存（网关不校验 Bearer；调用链要求 Key 非空）
    const secretVal = isCustom ? (secret.trim() || 'no-key-required') : secret.trim()
    if (!isVaultInitialized()) { setErr('请先在「设置 → 安全」创建保险箱'); return }
    // 密码来源：会话解锁 > 生物识别 > 表单内就地输入（不再强制跳转到 Key 管理页解锁）
    const pwd = sessionPwd || getBiometricPassword() || formPwd.trim()
    if (!pwd) { setErr('请在下方输入主密码以加密保存'); pwdRef.current?.focus(); return }
    setBusy(true)
    try {
      const ok = await verifyVault(pwd)
      if (!ok) { setErr('主密码错误'); return }
      const enc = await encryptSecret(secretVal, pwd)
      const fp = fingerprint(secretVal)
      const customHost = isCustom ? (() => { try { return new URL(customUrl.trim()).host } catch { return customUrl.trim() } })() : ''
      const now = new Date().toISOString()
      // 已获取的余额生成初始额度快照（若成功获取）
      const quotaTotal = fetchedQuota?.total ?? 0
      const account: AppState['accounts'][number] = {
        id: uid('acc'), providerId: provider.id,
        label: isVoiceCfg ? `${chosenVoice?.short ?? '语音'}（语音配置APP）` : isCustom ? `自定义 · ${customHost}` : provider.shortName,
        mode: 'api',
        encryptedKey: enc, keyFingerprint: fp, apiUrl: apiUrl || undefined,
        note: isVoiceCfg ? `[语音配置(APP)] ${chosenVoice?.short ?? ''}${note.trim() ? ' · ' + note.trim() : ''}` : buildNote(noteCat, note),
        group: group.trim() || undefined,
        voiceProvider: isVoiceCfg ? voiceProvider : undefined,
        createdAt: now, updatedAt: now,
      }
      // Inferbase 免费账户余额可能正好是 $0，那是真实余额而非「没查到」，照样生成初始快照
      const quota: QuotaSnapshot | undefined = (quotaTotal > 0 || (provider.id === 'inferbase' && !!fetchedQuota)) ? {
        id: uid('q'), accountId: account.id, unit: fetchedQuota!.unit, total: quotaTotal, used: 0,
        capturedAt: now, source: 'api' as const,
      } : undefined
      onSave({ account, quota, pwd })
      // v0.1.527：添加成功后顺手拉一次模型目录存本机，Key 管理立刻能看到该账户的
      // 功能分布计数（后台静默做，失败不打扰、不影响添加结果）
      if (!isVoiceCfg) {
        void fetchProviderModels(account, secretVal).then(ids => saveAccountModels(account.id, ids)).catch(() => { /* 拉不到不编造，健康检查时再拉 */ })
      }
    } catch (e: any) { setErr(e.message ?? '保存失败') }
    finally { setBusy(false) }
  }

  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal account-form-modal" style={{ maxWidth: 520 }}>
        <div className="modal-head">
          <div className="row" style={{ gap: 10 }}>
            <ProviderLogo provider={provider} size={30} />
            <div>
              <h3 style={{ margin: 0 }}>{t('添加账户')}</h3>
              <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>{t('填写下方信息以添加并加密保存')}</div>
            </div>
          </div>
          <button className="icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="modal-body">
          {/* 行1：平台名（固定写死） */}
          <div className="form-row">
            <label className="form-label">{t('平台名称')}</label>
            <div className="form-static"><ProviderLogo provider={provider} size={22} /> <b>{provider.name}</b><span className="tag gray" style={{ marginLeft: 'auto' }}>{t('固定')}</span></div>
          </div>
          {/* 行2：API 链接地址（只读可点击直达创建 key 页）；自定义端点改为填服务地址 */}
          {isCustom ? (
            <div className="form-row">
              <label className="form-label">{t('服务地址（Base URL）')} <span className="req">*</span></label>
              <input className="input" placeholder="http://127.0.0.1:8000/v1 或 https://example.com/v1" value={customUrl} onChange={e => setCustomUrl(e.target.value)} />
              <div className="form-hint">{t('填 OpenAI 兼容网关地址，如 dsh 独立网关、One API、LM Studio、本地转发端口；模型列表会从该地址自动拉取')}</div>
            </div>
          ) : (
            <div className="form-row">
              <label className="form-label">API {t('链接地址')} <span style={{ color: 'var(--text-3)', fontWeight: 400 }}>{t('· 点击前往官方创建 Key')}</span></label>
              <button className="form-link" onClick={() => { void openExternal(keyUrl); }} title={keyUrl}>
                <span>{isVoiceCfg ? (chosenVoice?.name ?? keyUrl) : (provider.apiBaseUrl || '—')}</span><ExternalLink size={13} />
              </button>
              <div className="form-hint">{t('只读 · 点击上述地址可直达官方 API Key 管理页')}</div>
            </div>
          )}
          {/* 行3：模型分类（语音配置固定，其余写死下拉）+ 可选说明 */}
          <div className="form-row">
            {isVoiceCfg ? (
              <>
                <label className="form-label">{t('语音服务商')} <span className="req">*</span></label>
                <select className="select" value={voiceProvider} onChange={e => { setVoiceProvider(e.target.value); setBalance(null) }}>
                  {voiceProviderChoices.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <div className="form-hint" style={{ marginTop: 6 }}>{chosenVoice?.desc}</div>
                <div className="voice-fixed-cat" style={{ marginTop: 10 }}>{t('🔊 语音配置(APP) · 专用于语音朗读/声音克隆')}</div>
                <input className="input" style={{ marginTop: 8 }} placeholder={t('备注（可选），例如：我的百炼 Key')} value={note} onChange={e => setNote(e.target.value)} />
                <div className="form-hint">{t('此 Key 仅「语音配置」模块使用；AI 聊天不会调用，也不会在聊天模型列表里出现。添加后会自动同步到「语音配置」页。')}</div>
              </>
            ) : (
              <>
                <label className="form-label">{t('模型分类')} <span className="req">*</span> <span style={{ color: 'var(--text-3)', fontWeight: 400 }}>{t('· 决定 AI 助手里该模型的用途与联动')}</span></label>
                <select className="select" value={noteCat} onChange={e => setNoteCat(e.target.value as NoteCategory)}>
                  {NOTE_CATEGORIES.map(c => <option key={c} value={c}>{t(c)}</option>)}
                </select>
                <input className="input" style={{ marginTop: 8 }} placeholder={t('补充说明（可选），例如：日常对话 / 批量生图')} value={note} onChange={e => setNote(e.target.value)} />
                <div className="form-hint">{t('分类按该模型的官方真实用途选择；AI 助手将按此分类展示与调用')}</div>
              </>
            )}
          </div>
          {/* 行3.5：保险箱分组（可选） */}
          <div className="form-row">
            <label className="form-label">{t('保险箱分组（可选）')}</label>
            <input className="input" list="acm-group-list-add" placeholder={t('如：工作 / 个人 / 项目（留空 = 未分组）')} value={group} onChange={e => setGroup(e.target.value)} />
            <datalist id="acm-group-list-add">{groupSuggestions.map(g => <option key={g} value={g} />)}</datalist>
            <div className="form-hint">{t('按用途分组管理；Key 管理页可按组筛选与统计剩余额度')}</div>
          </div>
          {/* 行4：API Key 输入（语音配置无需余额） */}
          <div className="form-row">
            <label className="form-label">API Key {!isCustom && <span className="req">*</span>}
              {provider.id !== 'voice-config' && !isCustom && <span style={{ color: 'var(--text-3)', fontWeight: 400 }}>{t('· 输入后自动获取余额')}</span>}
              {isCustom && <span style={{ color: 'var(--text-3)', fontWeight: 400 }}>{t('· 网关不要求 Key 时可留空')}</span>}
            </label>
            <div className="row" style={{ gap: 8 }}>
              <input className="input" style={{ flex: 1 }} type="text" placeholder={isCustom ? t('没有 Key 可留空') : t('粘贴你的 API Key（明文输入）')} value={secret} onChange={e => { setSecret(e.target.value); setBalance(null) }} />
              {provider.id !== 'voice-config' && !isCustom && (
                <button className="btn sm" onClick={() => void fetchBalance()} disabled={fetching || !secret.trim()}>
                  <RefreshCw size={13} style={fetching ? { animation: 'acm-spin 1s linear infinite' } : undefined} /> {fetching ? t('获取中') : t('获取余额')}
                </button>
              )}
            </div>
            {provider.id !== 'voice-config' && !isCustom && (
              <div className={`balance-box ${balance ? 'has' : ''}`}>
                <Wallet size={13} /> {balance ?? t('余额未获取（可选，可稍后手动录入）')}
              </div>
            )}
            {provider.id === 'inferbase' && (
              <div className="form-hint" style={{ marginTop: 6 }}>
                {inferbaseLimitsText()}。添加后请到「Key 管理」页对这个账户点健康检查做一次真实冒烟（查余额/用量 + 用 auto 模型发一条测试消息），通过后 AI 助手与工坊路线才启用；未通过会显示真实原因，不会自动切换到它。
              </div>
            )}
            {provider.id === 'oneai' && (
              <div className="form-hint" style={{ marginTop: 6 }}>
                {oneAiLimitsText()}。无公开余额接口，余额请在官网控制台查看后手动录入；App 内只按本机发出的调用做请求/token 计数估算（标注「本机估算」）。添加后请到「Key 管理」页对这个账户点健康检查做一次真实冒烟（查 /v1/models 模型列表 + 用免费模型发一条测试消息），通过后 AI 助手与工坊路线才启用；未通过会显示真实原因，不会自动切换到它。
              </div>
            )}
            {provider.id === 'anyapi' && (
              <div className="form-hint" style={{ marginTop: 6 }}>
                {anyApiLimitsText()}。无公开余额接口，余额请在官网控制台查看后手动录入；App 内只按本机发出的调用做请求/token 计数估算（标注「本机估算」）。添加后请到「Key 管理」页对这个账户点健康检查做一次真实冒烟（查 /v1/models 模型列表 + 发一条测试消息），实测通过后 AI 助手与工坊路线才启用并进入自动切换链；未通过会显示真实原因，不会自动切换到它。
              </div>
            )}
            {provider.id === 'moma' && (
              <div className="form-hint" style={{ marginTop: 6 }}>
                {momaLimitsText()}。添加后请到「Key 管理」页对这个账户点健康检查做一次真实冒烟（查 /v1/models 模型列表 + 优先挑九天自营模型发一条测试消息），实测通过后 AI 助手与工坊路线才可手动直选；未通过会显示真实原因。MoMA 默认按量付费，不会自动切换到它。
              </div>
            )}
            {provider.id === 'tokenrouter' && (
              <div className="form-hint" style={{ marginTop: 6 }}>
                {tokenRouterLimitsText()}。无公开余额接口、免费额度未公布，余额请在官网控制台查看后手动录入；App 内只按本机发出的调用做请求/token 计数估算（标注「本机估算」）。添加后请到「Key 管理」页对这个账户点健康检查做一次真实冒烟（用免费模型发一条测试消息），实测通过后 AI 助手与工坊路线才启用并进入自动切换链末位；未通过会显示真实原因，不会自动切换到它。
              </div>
            )}
          </div>
          {needInlinePwd && (
            <div className="form-row">
              <label className="form-label">{t('主密码')} <span className="req">*</span> <span style={{ color: 'var(--text-3)', fontWeight: 400 }}>{t('· 用于加密本次保存，输入后本次会话记住')}</span></label>
              <input ref={pwdRef} className="input" type="password" value={formPwd} onChange={e => setFormPwd(e.target.value)} placeholder={t('输入保险箱主密码')} disabled={busy} />
              <div className="form-hint">{t('Key 会加密保存在本机。查看/删除已保存的 Key 仍需解锁保险箱。')}</div>
            </div>
          )}
          {err && <div className="form-error">{t(err)}</div>}
        </div>
        <div className="modal-foot account-form-foot">
          <button className="btn btn-close" onClick={onClose}>{t('关闭')}</button>
          <button className="btn btn-reset" onClick={reset}>{t('重置')}</button>
          <button className="btn btn-add" onClick={() => void submit()} disabled={busy}>{busy ? t('添加中…') : t('添加')}</button>
        </div>
      </div>
    </div>
  )
}


