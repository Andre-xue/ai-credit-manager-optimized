// 自建账号 · 设置页分段（v0.1.557）：
// - CubeSyncSectionBody：同步与备份页签里的「自建账号同步」分段（登录态 + 通道状态 + 服务器地址）
// - CubeAccountSectionBody：账号管理页签里的「自建账号」分段（账号信息 / Passkey 绑定 /
//   我的设备 / 手机扫码确认登录入口）
// - CubeAdminSectionBody：账号管理页签里的「账号审核」分段（管理员令牌本机加密保存，
//   待审核列表 + 通过/拒绝；没有令牌就只有一个入口行，普通用户看不到审核内容）

import { useEffect, useRef, useState } from 'react'
import { Camera, Check, Loader2, QrCode, ShieldCheck, X } from 'lucide-react'
import jsQR from 'jsqr'
import {
  getAccountBaseUrl, setAccountBaseUrlOverride, bindPasskey, fetchMyDevices,
  qrConfirm, parseQrTicket, AccountApiError,
  passkeyBindVisible, passkeyWebOnlyNote,
  saveAdminToken, loadAdminToken, hasAdminToken, clearAdminToken,
  adminListUsers, adminReviewUser,
  type CubeUser, type AdminUser,
} from '../core/accountServer'
import { isDesktopApp, isNativeApp } from '../core/openExternal'

function errText(e: unknown): string {
  if (e instanceof AccountApiError) return e.message
  return (e as Error)?.message ?? String(e)
}

const rowWrap: React.CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '9px 0', borderBottom: '1px solid var(--border-soft, rgba(127,127,127,.14))' }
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
  const [baseMsg, setBaseMsg] = useState('')
  return (
    <div>
      <div style={rowWrap}>
        <div>
          <div style={rowTitle}>{cubeUser ? `已登录：${cubeUser.email}` : '未登录（此通道未启用）'}</div>
          <div style={rowDesc}>{cubeUser ? `数据多一条同步通道 · ${accountSyncText}` : '登录自建账号后，数据会经你的服务器（/data）多同步一份，与 WorkBuddy 云、WebDAV 并列，规则一致：静默覆盖、新盖旧'}</div>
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
        <div>
          <div style={rowTitle}>服务器地址</div>
          <div style={rowDesc}>默认 cube.xandr.asia；自建了同款账号服务可改这里。只保存在本机，不进同步与备份{baseMsg ? ` · ${baseMsg}` : ''}</div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          <input className="input" style={{ width: 210 }} value={base} onChange={e => { setBase(e.target.value); setBaseMsg('') }} placeholder="https://cube.xandr.asia" />
          <button className="btn sm" onClick={() => { const v = setAccountBaseUrlOverride(base); setBase(v); setBaseMsg('已保存') }}>保存</button>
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

  if (!cubeUser) {
    return (
      <div>
        <div style={rowWrap}>
          <div>
            <div style={rowTitle}>未登录自建账号</div>
            <div style={rowDesc}>自建账号与 WorkBuddy 云账号并列：登录后多一条自建服务器同步通道，手机端还能扫码确认其他端的登录</div>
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

  return (
    <div>
      <div style={rowWrap}>
        <div>
          <div style={rowTitle}>{cubeUser.email}</div>
          <div style={rowDesc}>状态：{cubeUser.status === 'active' ? '正常' : cubeUser.status} · 注册于 {new Date(cubeUser.createdAt).toLocaleString()}{cubeUser.oauth.length ? ` · 已绑第三方：${cubeUser.oauth.join('、')}` : ''}</div>
        </div>
        <button className="btn sm ghost" style={{ flexShrink: 0 }} onClick={onLogout}>退出登录</button>
      </div>
      <div style={rowWrap}>
        <div>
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
      {isNativeApp() && (
        <div style={rowWrap}>
          <div>
            <div style={rowTitle}>扫码确认登录</div>
            <div style={rowDesc}>桌面/网页端登录页出二维码时，用这里扫码确认那台设备登录本账号</div>
          </div>
          <button className="btn sm" style={{ flexShrink: 0 }} onClick={() => setScanOpen(true)}>
            <QrCode size={13} /> 扫码确认
          </button>
        </div>
      )}
      <div style={rowWrap}>
        <div>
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

// ---------------- 管理员审核分段 ----------------

export function CubeAdminSectionBody({ notify }: { notify: (m: string) => void }) {
  const [tokenSaved, setTokenSaved] = useState<boolean | null>(null)
  const [tokenInput, setTokenInput] = useState('')
  const [users, setUsers] = useState<AdminUser[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')

  useEffect(() => { void hasAdminToken().then(setTokenSaved) }, [])

  const loadPending = async () => {
    setBusy(true)
    setErr('')
    setNote('')
    try {
      const token = await loadAdminToken()
      if (!token) { setErr('管理员令牌未保存'); return }
      const list = await adminListUsers(token, 'pending')
      setUsers(list)
      if (!list.length) setNote('目前没有待审核的注册')
    } catch (e) { setErr(errText(e)) } finally { setBusy(false) }
  }

  const doSaveToken = async () => {
    const v = tokenInput.trim()
    if (!v) { setErr('请先粘贴管理员令牌'); return }
    setErr('')
    try {
      // saveAdminToken 内部回读校验通过才算成功；失败如实报错：
      // 不置「已保存」、输入保留方便重试（559 修旧版无条件谎报已保存）
      await saveAdminToken(v)
    } catch (e) { setErr(errText(e)); return }
    setTokenInput('')
    setTokenSaved(true)
    notify('管理员令牌已保存（本机加密）')
    void loadPending()
  }

  const doReview = async (u: AdminUser, action: 'approve' | 'reject') => {
    setBusy(true)
    setErr('')
    try {
      const token = await loadAdminToken()
      await adminReviewUser(token, u.id, action)
      notify(action === 'approve' ? `已通过：${u.email}` : `已拒绝：${u.email}`)
      await loadPending()
    } catch (e) { setErr(errText(e)); setBusy(false) }
  }

  return (
    <div>
      {tokenSaved === false && (
        <div style={rowWrap}>
          <div>
            <div style={rowTitle}>管理员令牌</div>
            <div style={rowDesc}>仅管理员本人需要：填入服务器的管理员令牌后，这里会出现待审核注册列表。令牌只保存在本机（设备密钥加密），不回显、不进日志。普通用户不用填。</div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            <input className="input" type="password" style={{ width: 180 }} value={tokenInput} onChange={e => setTokenInput(e.target.value)} placeholder="粘贴管理员令牌" />
            <button className="btn sm primary" onClick={() => void doSaveToken()}>保存</button>
          </div>
        </div>
      )}
      {tokenSaved && (
        <div style={rowWrap}>
          <div>
            <div style={rowTitle}>待审核注册</div>
            <div style={rowDesc}>管理员令牌已保存（本机加密）。通过后对方即可登录；拒绝后对方登录会提示已被拒绝。{note ? ` ${note}` : ''}</div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            <button className="btn sm" disabled={busy} onClick={() => void loadPending()}>{busy ? '加载中…' : '加载待审核'}</button>
            <button className="btn sm ghost" onClick={() => { clearAdminToken(); setTokenSaved(false); setUsers(null) }}>清除令牌</button>
          </div>
        </div>
      )}
      {err && <div style={{ color: 'var(--red)', fontSize: 12, marginTop: 8, display: 'flex', gap: 6, alignItems: 'center' }}><ShieldCheck size={13} /> {err}</div>}
      {users && users.map(u => (
        <div key={u.id} className="set-stat" style={{ justifyContent: 'space-between' }}>
          <span>{u.email} · {new Date(u.createdAt).toLocaleString()}{u.inviteCodeUsed ? ` · 邀请码 ${u.inviteCodeUsed}` : ''}</span>
          <span style={{ display: 'flex', gap: 6 }}>
            <button className="btn sm" disabled={busy} onClick={() => void doReview(u, 'approve')}><Check size={13} /> 通过</button>
            <button className="btn sm ghost" style={{ color: 'var(--red, #d92d20)' }} disabled={busy} onClick={() => void doReview(u, 'reject')}>拒绝</button>
          </span>
        </div>
      ))}
    </div>
  )
}
