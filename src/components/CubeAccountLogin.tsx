// 自建账号登录弹窗（v0.1.557）：AI 魔方自建账号体系的登录入口。
// v0.1.562 起同时承接原「登录以开启云同步」的全部入口（侧边栏/手机同步条/设置等），
// 登录后即走自建账号 /data 通道开启云同步。
// 页签由服务端 /auth/providers 驱动显隐（扫码未开放就不出现，不放假入口）；
// 注册走邮箱验证码 + 管理员人工审核：pending 时明确提示「已提交，等管理员审核
// 通过后可登录」；带邀请码注册直接通过。错误一律透传服务端人话，原文收进详情。
// v0.1.573：补 Telegram 登录（网页版同域嵌官方 widget；桌面/手机走浏览器桥
// ticket 流）与 OAuth 第三方登录（providers.oauth 里有哪家才渲染哪家按钮，同走
// ticket 桥）；注册表单补四个可选登记字段（仅登记、供管理员审核）。弹窗内不放
// 常驻说明小字（Ethan 定案）：只留操作反馈（错误/结果/状态变化）。

import { useEffect, useRef, useState } from 'react'
import { X, Mail, KeyRound, QrCode, Loader2, UserPlus, ShieldCheck, RefreshCw, Send } from 'lucide-react'
import QRCode from 'qrcode'
import {
  fetchProviders, sendRegisterCode, registerAccount, loginWithPassword,
  qrCreate, qrStatus, qrExchange, visibleAuthTabs,
  registerOutcomeMessage, AccountApiError, getAccountBaseUrl,
  telegramLogin, telegramTicketStart, runTelegramTicketFlow,
  telegramLoginTicketStart, runTelegramBotLoginFlow,
  oauthTicketStart, runOAuthTicketFlow, oauthProviderLabel, telegramWidgetVisible,
  TicketFlowCancelledError,
  type AccountProviders, type AuthTab, type CubeUser, type TelegramAuthPayload, type TicketFlowHandle,
} from '../core/accountServer'
import { isDesktopApp, isNativeApp, openExternal } from '../core/openExternal'

interface ErrState { msg: string; detail?: string }

function toErr(e: unknown): ErrState {
  if (e instanceof AccountApiError) return { msg: e.message, detail: e.detail || undefined }
  return { msg: (e as Error)?.message ?? String(e) }
}

function ErrBox({ err }: { err: ErrState | null }) {
  if (!err) return null
  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ color: 'var(--red)', fontSize: 12, lineHeight: 1.6 }}>{err.msg}</div>
      {err.detail && (
        <details style={{ marginTop: 4 }}>
          <summary style={{ fontSize: 11, color: 'var(--text-3)', cursor: 'pointer' }}>详情</summary>
          <div style={{ fontSize: 11, color: 'var(--text-3)', whiteSpace: 'pre-wrap', wordBreak: 'break-all', marginTop: 4 }}>{err.detail}</div>
        </details>
      )}
    </div>
  )
}

// ---------------- Telegram 官方 Login Widget（仅网页版同域可用） ----------------

let tgWidgetSeq = 0

/** 嵌官方 widget 脚本；授权完成经全局回调把已验签字段集交回 onAuth。账号区绑定复用同一组件。 */
export function TelegramLoginWidget({ botUsername, size = 'large', onAuth }: {
  botUsername: string
  size?: 'large' | 'medium'
  onAuth: (payload: TelegramAuthPayload) => void
}) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const cbRef = useRef(onAuth)
  cbRef.current = onAuth
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const name = `__acmTgAuth${++tgWidgetSeq}`
    const w = window as unknown as Record<string, unknown>
    w[name] = (user: TelegramAuthPayload) => cbRef.current(user)
    const script = document.createElement('script')
    script.async = true
    script.src = 'https://telegram.org/js/telegram-widget.js?22'
    script.setAttribute('data-telegram-login', botUsername)
    script.setAttribute('data-size', size)
    script.setAttribute('data-radius', '8')
    script.setAttribute('data-request-access', 'write')
    script.setAttribute('data-onauth', `${name}(user)`)
    host.appendChild(script)
    return () => { host.innerHTML = ''; delete w[name] }
  }, [botUsername, size])
  return <div ref={hostRef} style={{ display: 'flex', justifyContent: 'center', minHeight: size === 'large' ? 40 : 32 }} />
}

export function CubeAccountLoginModal({ onClose, onSuccess }: {
  onClose: () => void
  onSuccess: (user: CubeUser) => void
}) {
  const [providers, setProviders] = useState<AccountProviders | null>(null)
  const [providersErr, setProvidersErr] = useState<ErrState | null>(null)
  const [tab, setTab] = useState<AuthTab>('password')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<ErrState | null>(null)

  // 密码登录
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')

  // 注册
  const [regEmail, setRegEmail] = useState('')
  const [regCode, setRegCode] = useState('')
  const [regPassword, setRegPassword] = useState('')
  const [inviteCode, setInviteCode] = useState('')
  const [regPhone, setRegPhone] = useState('')
  const [regWechat, setRegWechat] = useState('')
  const [regQq, setRegQq] = useState('')
  const [regTelegram, setRegTelegram] = useState('')
  const [countdown, setCountdown] = useState(0)
  const [codeSent, setCodeSent] = useState(false)
  const [devMode, setDevMode] = useState(false)
  const [regDone, setRegDone] = useState<string | null>(null)

  // 扫码
  const [qrImg, setQrImg] = useState('')
  const [qrState, setQrState] = useState<'idle' | 'waiting' | 'confirmed' | 'expired' | 'error'>('idle')
  const [qrErr, setQrErr] = useState<ErrState | null>(null)
  const qrTicketRef = useRef<string>('')
  const qrTimerRef = useRef<number | null>(null)

  // 浏览器桥（Telegram / OAuth 共用等待态）
  const [bridge, setBridge] = useState<{ label: string; waitText: string } | null>(null)
  const flowRef = useRef<TicketFlowHandle | null>(null)

  useEffect(() => {
    let live = true
    void fetchProviders()
      .then(p => { if (live) setProviders(p) })
      .catch(e => { if (live) setProvidersErr(toErr(e)) })
    return () => { live = false }
  }, [])

  // 卸载时真停桥轮询；切回前台立即补一轮 poll
  useEffect(() => () => { flowRef.current?.cancel() }, [])
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') flowRef.current?.pollNow() }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  const tabs = visibleAuthTabs(providers)
  const activeTab: AuthTab = tabs.includes(tab) ? tab : 'password'

  const widgetOk = providers ? telegramWidgetVisible({
    telegram: providers.telegram,
    telegramBot: providers.telegramBot,
    desktop: isDesktopApp(),
    native: isNativeApp(),
    pageHostname: typeof location !== 'undefined' ? location.hostname : '',
    baseHostname: (() => { try { return new URL(getAccountBaseUrl()).hostname } catch { return '' } })(),
  }) : false

  const stopQrPoll = () => {
    if (qrTimerRef.current !== null) { window.clearInterval(qrTimerRef.current); qrTimerRef.current = null }
  }
  useEffect(() => stopQrPoll, [])

  const startQr = async () => {
    stopQrPoll()
    setQrErr(null)
    setQrState('idle')
    setQrImg('')
    try {
      const t = await qrCreate()
      qrTicketRef.current = t.ticket
      setQrImg(await QRCode.toDataURL(t.qrContent, { width: 220, margin: 1 }))
      setQrState('waiting')
      qrTimerRef.current = window.setInterval(() => {
        void (async () => {
          try {
            const st = await qrStatus(qrTicketRef.current)
            if (st === 'confirmed') {
              stopQrPoll()
              setQrState('confirmed')
              const user = await qrExchange(qrTicketRef.current)
              onSuccess(user)
            }
          } catch (e) {
            stopQrPoll()
            setQrState('expired')
            setQrErr(toErr(e))
          }
        })()
      }, 2000)
    } catch (e) {
      setQrState('error')
      setQrErr(toErr(e))
    }
  }

  useEffect(() => {
    if (activeTab === 'qr' && qrState === 'idle') void startQr()
    if (activeTab !== 'qr') stopQrPoll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab])

  const doLogin = async () => {
    setErr(null)
    const v = email.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { setErr({ msg: '请输入正确的邮箱地址' }); return }
    if (!password) { setErr({ msg: '请输入密码' }); return }
    setBusy(true)
    try {
      const user = await loginWithPassword(v, password)
      setPassword('')
      onSuccess(user)
    } catch (e) { setErr(toErr(e)) } finally { setBusy(false) }
  }

  const doTelegramWidgetLogin = async (payload: TelegramAuthPayload) => {
    setErr(null)
    setBusy(true)
    try {
      const user = await telegramLogin(payload)
      onSuccess(user)
    } catch (e) { setErr(toErr(e)) } finally { setBusy(false) }
  }

  const cancelBridge = () => {
    flowRef.current?.cancel()
    flowRef.current = null
    setBridge(null)
  }

  /** 桥流通用启动：建票 → 打开验证入口 → 等待态轮询 → 成功走 onSuccess */
  const startBridge = async (
    label: string,
    starter: () => Promise<{ ticket: string; url: string }>,
    runner: (ticket: string) => TicketFlowHandle,
    waitText = `已在浏览器打开 ${label} 验证页，在浏览器里确认后会自动登录`,
    openFailMsg = '没能打开系统浏览器，请检查默认浏览器设置后重试',
  ) => {
    setErr(null)
    try {
      const { ticket, url } = await starter()
      const opened = await openExternal(url)
      if (!opened) { setErr({ msg: openFailMsg }); return }
      const flow = runner(ticket)
      flowRef.current = flow
      setBridge({ label, waitText })
      flow.done.then(user => {
        flowRef.current = null
        setBridge(null)
        onSuccess(user)
      }).catch(e => {
        flowRef.current = null
        setBridge(null)
        if (e instanceof TicketFlowCancelledError) return
        setErr(toErr(e))
      })
    } catch (e) { setErr(toErr(e)) }
  }

  const startTelegramBridge = () => void startBridge(
    'Telegram',
    async () => { const r = await telegramTicketStart('login'); return { ticket: r.ticket, url: r.authUrl } },
    t => runTelegramTicketFlow(t),
  )

  // v0.1.574：机器人深链登录为主入口（直达 Telegram 客户端、不经网页）；
  // 建票失败如实报错，网页验证入口仍在下方可改走。
  const startTelegramBotLogin = () => void startBridge(
    'Telegram',
    async () => { const r = await telegramLoginTicketStart(); return { ticket: r.code, url: r.deepLink } },
    t => runTelegramBotLoginFlow(t),
    '已打开 Telegram，在机器人对话里点 Start 即可完成登录',
    '没能打开 Telegram，请确认已安装 Telegram 后重试',
  )

  const startOAuthBridge = (provider: string) => void startBridge(
    oauthProviderLabel(provider),
    async () => { const r = await oauthTicketStart(provider, 'login'); return { ticket: r.ticket, url: r.startUrl } },
    t => runOAuthTicketFlow(t),
  )

  const doSendCode = async () => {
    setErr(null)
    const v = regEmail.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { setErr({ msg: '请输入正确的邮箱地址' }); return }
    setBusy(true)
    try {
      const r = await sendRegisterCode(v)
      setCodeSent(true)
      setDevMode(r.devMode)
      setCountdown(60)
      const timer = window.setInterval(() => {
        setCountdown(c => { if (c <= 1) { window.clearInterval(timer); return 0 } return c - 1 })
      }, 1000)
    } catch (e) { setErr(toErr(e)) } finally { setBusy(false) }
  }

  const doRegister = async () => {
    setErr(null)
    const v = regEmail.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { setErr({ msg: '请输入正确的邮箱地址' }); return }
    if (!regCode.trim()) { setErr({ msg: '请输入邮箱收到的验证码' }); return }
    if (regPassword.length < 8) { setErr({ msg: '密码至少 8 位' }); return }
    setBusy(true)
    try {
      const r = await registerAccount({
        email: v, password: regPassword, code: regCode.trim(), inviteCode,
        phone: regPhone, wechat: regWechat, qq: regQq, telegram: regTelegram,
      })
      setRegPassword('')
      setRegCode('')
      if (r.status === 'active') {
        setRegDone(registerOutcomeMessage('active'))
        setEmail(v)
      } else {
        setRegDone(registerOutcomeMessage(r.status))
      }
    } catch (e) { setErr(toErr(e)) } finally { setBusy(false) }
  }

  const switchTab = (t: AuthTab) => { setTab(t); setErr(null); setQrErr(null) }
  const handleClose = () => { cancelBridge(); onClose() }

  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) handleClose() }}>
      <div className="modal" style={{ maxWidth: 440 }}>
        <div className="modal-head">
          <h3>自建账号</h3>
          <button className="icon-btn" onClick={handleClose}><X size={18} /></button>
        </div>
        <div className="modal-body">
          {/* 560：传输错误已在 accountServer 人话化（消息自带「连不上账号服务器/超时」+ 代理提示），直接展示、不再叠前缀 */}
          {providersErr && <ErrBox err={providersErr} />}

          <div className="login-methods">
            <button className={`login-method ${activeTab === 'password' ? 'active' : ''}`} onClick={() => switchTab('password')}>
              <KeyRound size={16} /> 密码登录
            </button>
            <button className={`login-method ${activeTab === 'register' ? 'active' : ''}`} onClick={() => switchTab('register')}>
              <UserPlus size={16} /> 注册
            </button>
            {tabs.includes('qr') && (
              <button className={`login-method ${activeTab === 'qr' ? 'active' : ''}`} onClick={() => switchTab('qr')}>
                <QrCode size={16} /> 扫码登录
              </button>
            )}
          </div>

          {activeTab === 'password' && <>
            <label className="form-label" style={{ marginTop: 18 }}>
              邮箱地址
              <input className="input" value={email} onChange={e => { setEmail(e.target.value); setErr(null) }} placeholder="name@example.com" disabled={busy} />
            </label>
            <label className="form-label" style={{ marginTop: 12 }}>
              密码
              <input className="input" type="password" value={password} onChange={e => { setPassword(e.target.value); setErr(null) }} placeholder="账号密码" disabled={busy}
                onKeyDown={e => { if (e.key === 'Enter') void doLogin() }} />
            </label>
            <ErrBox err={err} />
            <button className="btn primary" style={{ width: '100%', marginTop: 18, justifyContent: 'center' }} onClick={() => void doLogin()} disabled={busy}>
              {busy ? <><Loader2 size={14} className="spin" /> 登录中…</> : '登录'}
            </button>

            {bridge ? (
              <div style={{ marginTop: 16, textAlign: 'center' }}>
                <div style={{ fontSize: 12.5, color: 'var(--text-2)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, lineHeight: 1.6 }}>
                  <Loader2 size={14} className="spin" /> {bridge.waitText}
                </div>
                <button className="btn" style={{ marginTop: 10 }} onClick={cancelBridge}>取消等待</button>
              </div>
            ) : <>
              {providers?.telegram && (
                <div style={{ marginTop: 16 }}>
                  {widgetOk && providers.telegramBot ? (
                    <TelegramLoginWidget botUsername={providers.telegramBot} onAuth={p => void doTelegramWidgetLogin(p)} />
                  ) : (
                    <>
                      <button className="btn" style={{ width: '100%', justifyContent: 'center' }} onClick={startTelegramBotLogin} disabled={busy}>
                        <Send size={14} /> 用 Telegram 登录
                      </button>
                      <button className="btn ghost sm" style={{ width: '100%', justifyContent: 'center', marginTop: 6 }} onClick={startTelegramBridge} disabled={busy}>
                        改用网页验证
                      </button>
                    </>
                  )}
                </div>
              )}
              {providers && providers.oauth.length > 0 && (
                <div style={{ marginTop: 16 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 8 }}>第三方账号</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {providers.oauth.map(p => (
                      <button key={p} className="btn" style={{ flex: '1 1 45%', justifyContent: 'center' }} onClick={() => startOAuthBridge(p)} disabled={busy}>
                        用 {oauthProviderLabel(p)} 登录
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>}
          </>}

          {activeTab === 'register' && <>
            {regDone ? <>
              <div className="notice-box" style={{ marginTop: 18 }}>
                <ShieldCheck size={15} />
                <div>{regDone}</div>
              </div>
              <button className="btn primary" style={{ width: '100%', marginTop: 16, justifyContent: 'center' }} onClick={() => { setRegDone(null); setEmail(regEmail); switchTab('password') }}>
                去登录
              </button>
            </> : <>
              <label className="form-label" style={{ marginTop: 18 }}>
                邮箱地址
                <input className="input" value={regEmail} onChange={e => { setRegEmail(e.target.value); setErr(null) }} placeholder="name@example.com" disabled={busy} />
              </label>
              <label className="form-label" style={{ marginTop: 12 }}>
                邮箱验证码
                <div style={{ display: 'flex', gap: 8 }}>
                  <input className="input" value={regCode} onChange={e => { setRegCode(e.target.value); setErr(null) }} placeholder="6 位验证码" disabled={busy} />
                  <button className="btn" type="button" onClick={() => void doSendCode()} disabled={busy || countdown > 0} style={{ whiteSpace: 'nowrap' }}>
                    {countdown > 0 ? `${countdown}s 后重发` : codeSent ? '重新发送' : '获取验证码'}
                  </button>
                </div>
              </label>
              {devMode && (
                <div style={{ fontSize: 11, color: 'var(--amber)', marginTop: 8, lineHeight: 1.6 }}>
                  账号服务器尚未配置发信邮箱（开发模式）：验证码不会真的发到邮箱，请联系管理员在服务器上查验后告知你。
                </div>
              )}
              <label className="form-label" style={{ marginTop: 12 }}>
                设置密码（至少 8 位）
                <input className="input" type="password" value={regPassword} onChange={e => { setRegPassword(e.target.value); setErr(null) }} placeholder="以后用邮箱 + 这个密码登录" disabled={busy} />
              </label>
              <label className="form-label" style={{ marginTop: 12 }}>
                邀请码（可选，有邀请码免审核）
                <input className="input" value={inviteCode} onChange={e => { setInviteCode(e.target.value); setErr(null) }} placeholder="INV-XXXXXX，没有可留空" disabled={busy} />
              </label>
              <div style={{ marginTop: 16 }}>
                <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>联系方式（可选，供管理员审核）</div>
                <label className="form-label" style={{ marginTop: 8 }}>
                  手机号
                  <input className="input" value={regPhone} onChange={e => setRegPhone(e.target.value)} placeholder="仅登记，不是登录验证方式" disabled={busy} />
                </label>
                <label className="form-label" style={{ marginTop: 8 }}>
                  微信号
                  <input className="input" value={regWechat} onChange={e => setRegWechat(e.target.value)} placeholder="仅登记" disabled={busy} />
                </label>
                <label className="form-label" style={{ marginTop: 8 }}>
                  QQ 号
                  <input className="input" value={regQq} onChange={e => setRegQq(e.target.value)} placeholder="仅登记" disabled={busy} />
                </label>
                <label className="form-label" style={{ marginTop: 8 }}>
                  Telegram 号（仅登记）
                  <input className="input" value={regTelegram} onChange={e => setRegTelegram(e.target.value)} placeholder="仅登记，与登录绑定是两回事" disabled={busy} />
                </label>
              </div>
              <ErrBox err={err} />
              <button className="btn primary" style={{ width: '100%', marginTop: 18, justifyContent: 'center' }} onClick={() => void doRegister()} disabled={busy}>
                {busy ? <><Loader2 size={14} className="spin" /> 处理中…</> : <><Mail size={14} /> 提交注册</>}
              </button>
            </>}
          </>}

          {activeTab === 'qr' && (
            <div style={{ marginTop: 18, textAlign: 'center' }}>
              {qrImg && qrState !== 'error' ? (
                <img src={qrImg} alt="扫码登录二维码" style={{ width: 220, height: 220, borderRadius: 8, background: '#fff', padding: 6 }} />
              ) : (
                <div style={{ height: 220, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-3)', fontSize: 12.5 }}>
                  {qrState === 'error' ? '二维码生成失败' : '二维码生成中…'}
                </div>
              )}
              <div style={{ fontSize: 12.5, color: 'var(--text-2)', marginTop: 10, lineHeight: 1.7 }}>
                {qrState === 'waiting' && '等待手机端确认…'}
                {qrState === 'confirmed' && '已确认，正在完成登录…'}
                {qrState === 'expired' && '二维码已过期'}
              </div>
              <ErrBox err={qrErr} />
              {(qrState === 'expired' || qrState === 'error') && (
                <button className="btn" style={{ marginTop: 10 }} onClick={() => { setQrState('idle'); void startQr() }}>
                  <RefreshCw size={13} /> 刷新二维码
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
