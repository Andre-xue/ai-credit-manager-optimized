// 自建账号登录弹窗（v0.1.557）：AI 魔方自建账号体系的登录入口。
// v0.1.562 起同时承接原「登录以开启云同步」的全部入口（侧边栏/手机同步条/设置等），
// 登录后即走自建账号 /data 通道开启云同步。
// 页签由服务端 /auth/providers 驱动显隐（扫码未开放就不出现，不放假入口）；
// 注册走邮箱验证码 + 管理员人工审核：pending 时明确提示「已提交，等管理员审核
// 通过后可登录」；带邀请码注册直接通过。错误一律透传服务端人话，原文收进详情。

import { useEffect, useRef, useState } from 'react'
import { X, Mail, KeyRound, QrCode, Loader2, UserPlus, ShieldCheck, RefreshCw } from 'lucide-react'
import QRCode from 'qrcode'
import {
  fetchProviders, sendRegisterCode, registerAccount, loginWithPassword,
  qrCreate, qrStatus, qrExchange, visibleAuthTabs, unavailableMethods,
  registerOutcomeMessage, AccountApiError,
  type AccountProviders, type AuthTab, type CubeUser,
} from '../core/accountServer'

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

  useEffect(() => {
    let live = true
    void fetchProviders()
      .then(p => { if (live) setProviders(p) })
      .catch(e => { if (live) setProvidersErr(toErr(e)) })
    return () => { live = false }
  }, [])

  const tabs = visibleAuthTabs(providers)
  const activeTab: AuthTab = tabs.includes(tab) ? tab : 'password'
  const hidden = unavailableMethods(providers)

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
      const r = await registerAccount({ email: v, password: regPassword, code: regCode.trim(), inviteCode })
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

  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 440 }}>
        <div className="modal-head">
          <h3>自建账号</h3>
          <button className="icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="modal-body">
          <div className="notice-box" style={{ marginBottom: 16 }}>
            <ShieldCheck size={15} />
            <div>AI 魔方自建账号（服务器 cube.xandr.asia）：登录后开启云同步，数据经账号服务器在各端之间同步；注册需管理员审核通过后才能登录（有邀请码可免审核）。</div>
          </div>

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
            <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 8, lineHeight: 1.6 }}>
              还没有账号？切到「注册」用邮箱验证码注册，管理员审核通过后即可登录。
            </div>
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
              <ErrBox err={err} />
              <button className="btn primary" style={{ width: '100%', marginTop: 18, justifyContent: 'center' }} onClick={() => void doRegister()} disabled={busy}>
                {busy ? <><Loader2 size={14} className="spin" /> 处理中…</> : <><Mail size={14} /> 提交注册</>}
              </button>
              <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 8, lineHeight: 1.6 }}>
                提交后账号处于待审核状态，管理员通过后才能登录；审核结果不会另行发邮件，过段时间直接试登录即可。
              </div>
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
                {qrState === 'waiting' && '用已登录自建账号的手机端魔方，在「设置 → 账号管理 → 自建账号」里点「扫码确认登录」扫这个码'}
                {qrState === 'confirmed' && '已在手机上确认，正在完成登录…'}
                {qrState === 'expired' && '二维码已过期，请刷新后重新扫'}
              </div>
              <ErrBox err={qrErr} />
              {(qrState === 'expired' || qrState === 'error') && (
                <button className="btn" style={{ marginTop: 10 }} onClick={() => { setQrState('idle'); void startQr() }}>
                  <RefreshCw size={13} /> 刷新二维码
                </button>
              )}
            </div>
          )}

          {hidden.length > 0 && (
            <p style={{ fontSize: 11, color: 'var(--text-3)', margin: '16px 0 0', lineHeight: 1.6 }}>
              暂未开放：{hidden.join('、')}（服务端尚未配置，配置后会自动出现入口）。
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
