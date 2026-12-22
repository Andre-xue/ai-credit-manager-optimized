// 自建账号 · 设置页分段（v0.1.557）：
// - CubeSyncSectionBody：同步与备份页签里的「自建账号同步」分段（登录态 + 通道状态 + 服务器地址）
// - CubeAccountSectionBody：账号管理页签里的「自建账号」分段（账号信息 / Passkey 绑定 /
//   我的设备 / 手机扫码确认登录入口）
// v0.1.564：原「账号审核」分段（CubeAdminSectionBody）已全端摘除——App 公开
// 发布，管理入口不进客户端，审核改走服务器 /admin 网页。

import { useEffect, useRef, useState } from 'react'
import { Camera, Loader2, QrCode, X } from 'lucide-react'
import jsQR from 'jsqr'
import {
  getAccountBaseUrl, setAccountBaseUrlOverride, validateAccountBaseUrl, accountBaseUrlIssue,
  bindPasskey, fetchMyDevices,
  qrConfirm, parseQrTicket, AccountApiError,
  passkeyBindVisible, passkeyWebOnlyNote,
  fetchProviders, bindIdentity, telegramBind, telegramTicketStart, runTelegramTicketFlow,
  telegramBindTicketStart, runTelegramBotBindFlow,
  oauthTicketStart, runOAuthTicketFlow, oauthProviderLabel, unboundOAuthProviders,
  telegramWidgetVisible, TicketFlowCancelledError,
  type CubeUser, type AccountProviders, type TelegramAuthPayload, type TicketFlowHandle,
} from '../core/accountServer'
import { isDesktopApp, isNativeApp, openExternal } from '../core/openExternal'
import { loadBotDispatchEnabled, saveBotDispatchEnabled } from '../core/botDispatch'
import { TelegramLoginWidget } from './CubeAccountLogin'

/** 果冻开关（与桌面其他开关同款动效） */
function JellyToggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  const [anim, setAnim] = useState<'on' | 'off' | null>(null)
  const prev = useRef(checked)
  useEffect(() => {
    if (prev.current !== checked) {
      setAnim(checked ? 'on' : 'off')
      prev.current = checked
      const t = window.setTimeout(() => setAnim(null), 360)
      return () => window.clearTimeout(t)
    }
  }, [checked])
  return (
    <button role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
      className={`jelly-toggle ${checked ? 'is-on' : ''}`} aria-label={checked ? '关闭' : '开启'}>
      <span className={`jelly-dot ${anim ? `anim-${anim}` : (checked ? 'static-on' : 'static-off')}`} />
    </button>
  )
}

function errText(e: unknown): string {
  if (e instanceof AccountApiError) return e.message
  return (e as Error)?.message ?? String(e)
}

// v0.1.564（⑤）：行容器允许换行 + 文本列 flex:1 且保底宽 160px。旧写法文本
// 列没有 flex 底线，窄屏下右侧固定宽控件（210px 输入框等 flexShrink:0）会
// 把文本列压到 min-content——中文可逐字断行，于是说明文字被挤成一字一行
// 的窄竖条（Ethan 截图实证，原账号审核节最明显）。保底宽的用意：空间不够
// 时整组控件换到下一行、文本列拿回全宽（只设 minWidth:0 则文本永远可缩、
// 换行永不触发，实测服务器地址行仍被压到 31px）。宽屏布局不变。
const rowWrap: React.CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', padding: '9px 0', borderBottom: '1px solid var(--border-soft, rgba(127,127,127,.14))' }
const rowText: React.CSSProperties = { flex: 1, minWidth: 160 }
const rowTitle: React.CSSProperties = { fontSize: 13, color: 'var(--text-1)' }
const rowDesc: React.CSSProperties = { fontSize: 11.5, color: 'var(--text-3)', marginTop: 2, lineHeight: 1.6 }

// ---------------- 同步分段 ----------------

export function CubeSyncSectionBody({ cubeUser, accountSyncText, altSyncing, onLoginClick, onLogout, onSyncNow }: {
  cubeUser: CubeUser | null
  accountSyncText: string
  altSyncing: boolean
  onLoginClick: () => void
  onLogout: () => void
  onSyncNow: () => void
}) {
  const [base, setBase] = useState(() => getAccountBaseUrl())
  const [baseMsg, setBaseMsg] = useState(() => accountBaseUrlIssue())
  // v0.1.707（SEC-13）：保存前展示完整主机，主机变化须二次点击确认
  const [pendingBase, setPendingBase] = useState('')
  const saveBase = () => {
    const check = validateAccountBaseUrl(base)
    if (!check.ok) { setBaseMsg(check.error ?? '地址不合规'); setPendingBase(''); return }
    const currentHost = validateAccountBaseUrl(getAccountBaseUrl()).host
    if (check.host !== currentHost && pendingBase !== check.url) {
      setPendingBase(check.url)
      setBaseMsg(`将保存为 ${check.url}（完整主机 ${check.host}）：登录令牌与同步数据将发往该主机，确认无误再点一次「保存」`)
      return
    }
    try {
      const v = setAccountBaseUrlOverride(base)
      setBase(v); setPendingBase(''); setBaseMsg(`已保存（主机 ${validateAccountBaseUrl(v).host}）`)
    } catch (e) { setBaseMsg(e instanceof Error ? e.message : String(e)) }
  }
  return (
    <div>
      <div style={rowWrap}>
        <div style={rowText}>
          <div style={rowTitle}>{cubeUser ? `已登录：${cubeUser.email}` : '未登录（此通道未启用）'}</div>
          <div style={rowDesc}>{cubeUser ? `数据多一条同步通道 · ${accountSyncText}` : '登录自建账号后，数据会经你的服务器（/data）多同步一份，与 WebDAV 等通道并列，规则一致：静默覆盖、新盖旧'}</div>
        </div>
        {cubeUser ? (
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            <button className="btn sm" onClick={onSyncNow} disabled={altSyncing}>{altSyncing ? '同步中…' : '立即同步'}</button>
            <button className="btn sm ghost" onClick={onLogout}>退出</button>
          </div>
        ) : (
          <button className="btn sm primary" style={{ flexShrink: 0 }} onClick={onLoginClick}>登录 / 注册</button>
        )}
      </div>
      <div style={rowWrap}>
        <div style={rowText}>
          <div style={rowTitle}>服务器地址</div>
          <div style={rowDesc}>默认 cube.xandr.asia；自建了同款账号服务可改这里（只支持 https，本机调试可用 http://127.0.0.1）。只保存在本机，不进同步与备份{baseMsg ? ` · ${baseMsg}` : ''}</div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          <input className="input" style={{ width: 210 }} value={base} onChange={e => { setBase(e.target.value); setBaseMsg(''); setPendingBase('') }} placeholder="https://cube.xandr.asia" />
          <button className="btn sm" onClick={saveBase}>{pendingBase ? '确认保存' : '保存'}</button>
        </div>
      </div>
      <p className="set-note">登录令牌只保存在本机（设备密钥加密），不进任何同步与备份；账号密码不落盘。与保险箱主密码是两套体系，互不影响。</p>
    </div>
  )
}

// ---------------- 账号分段 ----------------

export function CubeAccountSectionBody({ cubeUser, onLoginClick, onLogout, onUserChanged, notify }: {
  cubeUser: CubeUser | null
  onLoginClick: () => void
  onLogout: () => void
  onUserChanged: (u: CubeUser) => void
  notify: (m: string) => void
}) {
  const [pkBusy, setPkBusy] = useState(false)
  const [pkMsg, setPkMsg] = useState('')
  const [pkDetail, setPkDetail] = useState('')
  const [devices, setDevices] = useState<{ id: string; device?: { name?: string; platform?: string }; lastActiveAt: string; current: boolean }[] | null>(null)
  const [devBusy, setDevBusy] = useState(false)
  const [scanOpen, setScanOpen] = useState(false)
  // v0.1.573：providers（Telegram / OAuth 绑定入口按服务端配置显隐）、绑定桥等待态、登记资料草稿
  const [providers, setProviders] = useState<AccountProviders | null>(null)
  const [tgMsg, setTgMsg] = useState('')
  // v0.1.575：机器人派活开关（仅桌面端，本机偏好，默认开）
  const [botDispatchOn, setBotDispatchOn] = useState(() => loadBotDispatchEnabled())
  const [bindBridge, setBindBridge] = useState<{ label: string; waitTitle: string; waitDesc: string } | null>(null)
  const bindFlowRef = useRef<TicketFlowHandle | null>(null)
  const [idDrafts, setIdDrafts] = useState<Record<string, string>>({})
  const [idBusy, setIdBusy] = useState('')

  useEffect(() => {
    let live = true
    void fetchProviders().then(p => { if (live) setProviders(p) }).catch(() => { /* 拉不到就不显示绑定入口 */ })
    return () => { live = false }
  }, [])
  useEffect(() => () => { bindFlowRef.current?.cancel() }, [])
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') bindFlowRef.current?.pollNow() }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])
  useEffect(() => {
    if (cubeUser) {
      setIdDrafts({
        phone: cubeUser.identities.phone || '',
        wechat: cubeUser.identities.wechat || '',
        qq: cubeUser.identities.qq || '',
        telegram: cubeUser.identities.telegram || '',
      })
    }
  }, [cubeUser])

  if (!cubeUser) {
    return (
      <div>
        <div style={rowWrap}>
          <div style={rowText}>
            <div style={rowTitle}>未登录自建账号</div>
            <div style={rowDesc}>登录后多一条自建服务器同步通道，手机端还能扫码确认其他端的登录</div>
          </div>
          <button className="btn sm primary" style={{ flexShrink: 0 }} onClick={onLoginClick}>登录 / 注册</button>
        </div>
      </div>
    )
  }

  // Passkey 入口收口（560）：只有网页版且页面域名与账号服务器域名一致时
  // WebAuthn 才可能成功；桌面/手机端页面源是本机地址、与 RP ID 永远对不上，
  // 不放点了必失败的按钮，改给人话说明。
  const baseHost = (() => { try { return new URL(getAccountBaseUrl()).hostname } catch { return '' } })()
  const pkBindable = passkeyBindVisible({
    desktop: isDesktopApp(),
    native: isNativeApp(),
    pageHostname: typeof window !== 'undefined' ? window.location.hostname : '',
    baseHostname: baseHost,
  })

  const doBindPasskey = async () => {
    setPkBusy(true)
    setPkMsg('')
    setPkDetail('')
    try {
      const u = await bindPasskey()
      onUserChanged(u)
      setPkMsg('Passkey 已绑定，下次可用 Passkey 快捷登录（网页版）')
    } catch (e) {
      if (e instanceof AccountApiError) { setPkMsg(e.message); setPkDetail(e.detail || '') }
      else { setPkMsg(errText(e)); setPkDetail('') }
    } finally { setPkBusy(false) }
  }

  const doLoadDevices = async () => {
    setDevBusy(true)
    try { setDevices(await fetchMyDevices()) }
    catch (e) { notify(`设备列表加载失败：${errText(e)}`) }
    finally { setDevBusy(false) }
  }

  // ---- v0.1.573：Telegram 绑定 / OAuth 绑定 / 登记资料 ----
  const tgVerified = cubeUser.oauth.includes('telegram')
  const tgValue = cubeUser.identities.telegram || ''
  const tgWidgetOk = providers ? telegramWidgetVisible({
    telegram: providers.telegram,
    telegramBot: providers.telegramBot,
    desktop: isDesktopApp(),
    native: isNativeApp(),
    pageHostname: typeof window !== 'undefined' ? window.location.hostname : '',
    baseHostname: baseHost,
  }) : false

  const cancelBindBridge = () => {
    bindFlowRef.current?.cancel()
    bindFlowRef.current = null
    setBindBridge(null)
  }

  /** 绑定桥通用启动：建票（带会话）→ 打开验证入口 → 等待态轮询 → 成功刷新 user */
  const startBindBridge = async (
    label: string,
    starter: () => Promise<{ ticket: string; url: string }>,
    runner: (ticket: string) => TicketFlowHandle,
    okMsg: string,
    wait: { title: string; desc: string; openFail: string } = {
      title: `已在浏览器打开 ${label} 验证页`,
      desc: '在浏览器里确认后会自动完成绑定',
      openFail: '没能打开系统浏览器，请检查默认浏览器设置后重试',
    },
  ) => {
    try {
      const { ticket, url } = await starter()
      const opened = await openExternal(url)
      if (!opened) { notify(wait.openFail); return }
      const flow = runner(ticket)
      bindFlowRef.current = flow
      setBindBridge({ label, waitTitle: wait.title, waitDesc: wait.desc })
      flow.done.then(u => {
        bindFlowRef.current = null
        setBindBridge(null)
        onUserChanged(u)
        notify(okMsg)
      }).catch(e => {
        bindFlowRef.current = null
        setBindBridge(null)
        if (e instanceof TicketFlowCancelledError) return
        notify(errText(e))
      })
    } catch (e) { notify(errText(e)) }
  }

  const startTelegramBindBridge = () => void startBindBridge(
    'Telegram',
    async () => { const r = await telegramTicketStart('bind'); return { ticket: r.ticket, url: r.authUrl } },
    t => runTelegramTicketFlow(t),
    'Telegram 已绑定，之后可以用它直接登录',
  )

  // v0.1.574：机器人深链绑定为主入口（直达 Telegram 客户端、不经网页）；
  // 建票失败（如服务端未配 bot 用户名）如实报错，网页验证入口仍在旁边可改走。
  const startTelegramBotBind = () => void startBindBridge(
    'Telegram',
    async () => { const r = await telegramBindTicketStart(); return { ticket: r.code, url: r.deepLink } },
    t => runTelegramBotBindFlow(t),
    'Telegram 已绑定，之后可以用它直接登录',
    {
      title: '已打开 Telegram',
      desc: '在机器人对话里点 Start 即可完成绑定',
      openFail: '没能打开 Telegram，请确认已安装 Telegram 后重试',
    },
  )

  const startOAuthBind = (provider: string) => void startBindBridge(
    oauthProviderLabel(provider),
    async () => { const r = await oauthTicketStart(provider, 'bind'); return { ticket: r.ticket, url: r.startUrl } },
    t => runOAuthTicketFlow(t),
    `${oauthProviderLabel(provider)} 已绑定，之后可以用它直接登录`,
  )

  const doTelegramWidgetBind = async (payload: TelegramAuthPayload) => {
    setTgMsg('')
    try {
      const u = await telegramBind(payload)
      onUserChanged(u)
      setTgMsg('已绑定，之后可以用 Telegram 直接登录')
    } catch (e) { setTgMsg(errText(e)) }
  }

  const saveIdentity = async (type: 'phone' | 'wechat' | 'qq' | 'telegram') => {
    setIdBusy(type)
    try {
      const u = await bindIdentity(type, (idDrafts[type] || '').trim() || null)
      onUserChanged(u)
      notify('登记资料已保存')
    } catch (e) { notify(`保存失败：${errText(e)}`) }
    finally { setIdBusy('') }
  }

  const identityFields: { key: 'phone' | 'wechat' | 'qq' | 'telegram'; label: string; placeholder: string }[] = [
    { key: 'phone', label: '手机号', placeholder: '手机号' },
    { key: 'wechat', label: '微信号', placeholder: '微信号' },
    { key: 'qq', label: 'QQ 号', placeholder: 'QQ 号' },
    { key: 'telegram', label: 'Telegram 号', placeholder: 'Telegram 号' },
  ]
  const oauthToBind = unboundOAuthProviders(cubeUser, providers)

  return (
    <div>
      <div style={rowWrap}>
        <div style={rowText}>
          <div style={rowTitle}>{cubeUser.email}</div>
          <div style={rowDesc}>状态：{cubeUser.status === 'active' ? '正常' : cubeUser.status} · 注册于 {new Date(cubeUser.createdAt).toLocaleString()}{cubeUser.oauth.length ? ` · 已绑第三方：${cubeUser.oauth.join('、')}` : ''}</div>
        </div>
        <button className="btn sm ghost" style={{ flexShrink: 0 }} onClick={onLogout}>退出登录</button>
      </div>
      <div style={rowWrap}>
        <div style={rowText}>
          <div style={rowTitle}>Passkey</div>
          <div style={rowDesc}>{cubeUser.passkeyCount > 0 ? `已绑定 ${cubeUser.passkeyCount} 个` : '未绑定'} · {pkBindable ? '绑定后可在网页版用指纹/面容快捷登录' : passkeyWebOnlyNote(baseHost)}{pkMsg ? ` · ${pkMsg}` : ''}</div>
          {pkDetail && (
            <details style={{ marginTop: 4 }}>
              <summary style={{ fontSize: 11, color: 'var(--text-3)', cursor: 'pointer' }}>详情</summary>
              <div style={{ fontSize: 11, color: 'var(--text-3)', whiteSpace: 'pre-wrap', wordBreak: 'break-all', marginTop: 4 }}>{pkDetail}</div>
            </details>
          )}
        </div>
        {pkBindable && (
          <button className="btn sm" style={{ flexShrink: 0 }} disabled={pkBusy} onClick={() => void doBindPasskey()}>
            {pkBusy ? <><Loader2 size={13} className="spin" /> 处理中…</> : '绑定 Passkey'}
          </button>
        )}
      </div>
      <div style={rowWrap}>
        <div style={rowText}>
          <div style={rowTitle}>Telegram</div>
          <div style={rowDesc}>
            {!providers
              ? '正在读取服务端配置…'
              : !providers.telegram
                ? '服务端尚未配置，暂不可绑定'
                : tgVerified
                  ? `已绑定 ${tgValue}，可用 Telegram 直接登录`
                  : tgValue
                    ? `已登记 ${tgValue}（未验证）；绑定后可用 Telegram 直接登录`
                    : '未绑定；绑定后可用 Telegram 直接登录'}
            {tgMsg ? ` · ${tgMsg}` : ''}
          </div>
        </div>
        {providers?.telegram && !tgVerified && (
          tgWidgetOk && providers.telegramBot ? (
            <div style={{ flexShrink: 0 }}>
              <TelegramLoginWidget botUsername={providers.telegramBot} size="medium" onAuth={p => void doTelegramWidgetBind(p)} />
            </div>
          ) : (
            <span style={{ display: 'flex', gap: 6, flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <button className="btn sm" disabled={!!bindBridge} onClick={startTelegramBotBind}>
                绑定 Telegram
              </button>
              <button className="btn sm ghost" disabled={!!bindBridge} onClick={startTelegramBindBridge}>
                改用网页验证
              </button>
            </span>
          )
        )}
      </div>
      {isDesktopApp() && providers?.telegram && tgVerified && (
        <div style={rowWrap}>
          <div style={rowText}>
            <div style={rowTitle}>机器人派活</div>
            <div style={rowDesc}>在 Telegram 机器人里发文字即可派活给工作台 Agent；Mac 在线时自动接收并执行，结果在机器人里发「结果」查询</div>
          </div>
          <JellyToggle checked={botDispatchOn} onChange={v => { setBotDispatchOn(v); saveBotDispatchEnabled(v) }} />
        </div>
      )}
      {oauthToBind.length > 0 && (
        <div style={rowWrap}>
          <div style={rowText}>
            <div style={rowTitle}>第三方账号</div>
            <div style={rowDesc}>绑定后可用对应账号直接登录</div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
            {oauthToBind.map(p => (
              <button key={p} className="btn sm" disabled={!!bindBridge} onClick={() => startOAuthBind(p)}>
                绑定 {oauthProviderLabel(p)}
              </button>
            ))}
          </div>
        </div>
      )}
      {bindBridge && (
        <div style={rowWrap}>
          <div style={rowText}>
            <div style={rowTitle} aria-live="polite"><Loader2 size={13} className="spin" /> {bindBridge.waitTitle}</div>
            <div style={rowDesc}>{bindBridge.waitDesc}</div>
          </div>
          <button className="btn sm" style={{ flexShrink: 0 }} onClick={cancelBindBridge}>取消等待</button>
        </div>
      )}
      <div style={rowWrap}>
        <div style={rowText}>
          <div style={rowTitle}>登记资料</div>
          <div style={rowDesc}>微信 / QQ 没有官方验证码登录通道，只能登记、供管理员审核时核对；改完逐项保存</div>
        </div>
      </div>
      {identityFields.map(f => {
        const verifiedTg = f.key === 'telegram' && tgVerified
        return (
          <div key={f.key} style={rowWrap}>
            <div style={rowText}>
              <div style={rowTitle}>{f.label}</div>
              <div style={rowDesc}>
                {verifiedTg
                  ? '已通过 Telegram 验证绑定（见 Telegram 行）'
                  : cubeUser.identities[f.key] ? `当前：${cubeUser.identities[f.key]}` : '未登记'}
              </div>
            </div>
            {!verifiedTg && (
              <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                <input className="input" style={{ width: 180 }} value={idDrafts[f.key] || ''}
                  onChange={e => setIdDrafts(d => ({ ...d, [f.key]: e.target.value }))} placeholder={f.placeholder} />
                <button className="btn sm" disabled={idBusy === f.key} onClick={() => void saveIdentity(f.key)}>
                  {idBusy === f.key ? '保存中…' : '保存'}
                </button>
              </div>
            )}
          </div>
        )
      })}
      {isNativeApp() && (
        <div style={rowWrap}>
          <div style={rowText}>
            <div style={rowTitle}>扫码确认登录</div>
            <div style={rowDesc}>桌面/网页端登录页出二维码时，用这里扫码确认那台设备登录本账号</div>
          </div>
          <button className="btn sm" style={{ flexShrink: 0 }} onClick={() => setScanOpen(true)}>
            <QrCode size={13} /> 扫码确认
          </button>
        </div>
      )}
      <div style={rowWrap}>
        <div style={rowText}>
          <div style={rowTitle}>我的登录设备</div>
          <div style={rowDesc}>这个账号当前保持登录的设备会话（服务端记录）</div>
        </div>
        <button className="btn sm" style={{ flexShrink: 0 }} disabled={devBusy} onClick={() => void doLoadDevices()}>
          {devBusy ? '加载中…' : devices ? '刷新' : '查看'}
        </button>
      </div>
      {devices && (devices.length === 0
        ? <div className="voice-empty">暂无设备记录</div>
        : devices.map(d => (
          <div key={d.id} className="set-stat" style={{ justifyContent: 'space-between' }}>
            <span>{d.device?.name ?? '未知设备'} · {d.device?.platform ?? ''}{d.current ? ' · 本机' : ''}</span>
            <b style={{ fontSize: 11, color: 'var(--text-3)' }}>最近活跃 {new Date(d.lastActiveAt).toLocaleString()}</b>
          </div>
        )))}
      {scanOpen && <QrScanSheet onClose={() => setScanOpen(false)} notify={notify} />}
    </div>
  )
}

// ---------------- 扫码确认（手机端） ----------------

function QrScanSheet({ onClose, notify }: { onClose: () => void; notify: (m: string) => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<number | null>(null)
  const doneRef = useRef(false)
  const [mode, setMode] = useState<'camera' | 'paste'>('camera')
  const [status, setStatus] = useState('正在打开相机…')
  const [paste, setPaste] = useState('')
  const [busy, setBusy] = useState(false)

  const stopCamera = () => {
    if (timerRef.current !== null) { window.clearInterval(timerRef.current); timerRef.current = null }
    streamRef.current?.getTracks().forEach(t => t.stop())
    streamRef.current = null
  }
  useEffect(() => stopCamera, [])

  const confirmTicket = async (ticket: string) => {
    if (doneRef.current) return
    doneRef.current = true
    stopCamera()
    setBusy(true)
    setStatus('已识别，正在确认…')
    try {
      await qrConfirm(ticket)
      setStatus('已确认，那台设备将自动完成登录')
      notify('扫码登录已确认')
      window.setTimeout(onClose, 1200)
    } catch (e) {
      doneRef.current = false
      setBusy(false)
      setStatus(`确认失败：${errText(e)}`)
    }
  }

  useEffect(() => {
    if (mode !== 'camera') return
    let cancelled = false
    void (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
        if (cancelled) { stream.getTracks().forEach(t => t.stop()); return }
        streamRef.current = stream
        const video = videoRef.current
        if (!video) return
        video.srcObject = stream
        await video.play()
        setStatus('把桌面端登录页上的二维码放进框里')
        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        timerRef.current = window.setInterval(() => {
          if (!video.videoWidth || !ctx || doneRef.current) return
          canvas.width = video.videoWidth
          canvas.height = video.videoHeight
          ctx.drawImage(video, 0, 0)
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
          const found = jsQR(img.data, img.width, img.height)
          if (found?.data) {
            const ticket = parseQrTicket(found.data)
            if (ticket) void confirmTicket(ticket)
            else setStatus('这不是魔方的登录二维码，请对准桌面端登录页上的码')
          }
        }, 350)
      } catch {
        if (!cancelled) {
          setStatus('相机打不开（可能没给相机权限），可以改用粘贴票据')
          setMode('paste')
        }
      }
    })()
    return () => { cancelled = true; stopCamera() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 400 }}>
        <div className="modal-head">
          <h3>扫码确认登录</h3>
          <button className="icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="modal-body">
          {mode === 'camera' ? (
            <video ref={videoRef} playsInline muted style={{ width: '100%', borderRadius: 10, background: '#000', aspectRatio: '3/4', objectFit: 'cover' }} />
          ) : (
            <label className="form-label">
              登录票据（粘贴二维码内容或票据串）
              <input className="input" value={paste} onChange={e => setPaste(e.target.value)} placeholder="aicube://login?ticket=…" disabled={busy} />
            </label>
          )}
          <div style={{ fontSize: 12.5, color: 'var(--text-2)', marginTop: 10, lineHeight: 1.7, display: 'flex', gap: 6, alignItems: 'flex-start' }}>
            <Camera size={14} style={{ flexShrink: 0, marginTop: 3 }} /> <span>{status}</span>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
            {mode === 'camera'
              ? <button className="btn" style={{ flex: 1, justifyContent: 'center' }} onClick={() => { stopCamera(); setMode('paste'); setStatus('粘贴桌面端二维码里的票据内容后确认') }}>改用粘贴票据</button>
              : <button className="btn primary" style={{ flex: 1, justifyContent: 'center' }} disabled={busy || !paste.trim()}
                onClick={() => {
                  const ticket = parseQrTicket(paste)
                  if (!ticket) { setStatus('没认出有效的登录票据，请粘贴完整的二维码内容'); return }
                  void confirmTicket(ticket)
                }}>
                {busy ? <><Loader2 size={13} className="spin" /> 确认中…</> : '确认登录'}
              </button>}
            <button className="btn ghost" onClick={onClose}>取消</button>
          </div>
          <p style={{ fontSize: 11, color: 'var(--text-3)', margin: '12px 0 0', lineHeight: 1.6 }}>
            只确认你自己在桌面/网页端打开的登录二维码；不认识的码不要确认。
          </p>
        </div>
      </div>
    </div>
  )
}
