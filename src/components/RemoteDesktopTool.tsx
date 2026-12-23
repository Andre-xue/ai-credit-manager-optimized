import { useEffect, useRef, useState } from 'react'
import { Copy, Eye, EyeOff, Pencil, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import { ToolShell } from './WorkshopView'
import { RemoteSessionPanel } from './RemoteSessionPanel'
import { isDesktopApp, isNativeApp } from '../core/openExternal'
import { ScreenRemoteView } from './ScreenRemoteView'
import { DesktopSessionView } from './DesktopSessionView'
import { lookupDesktopSignaling, registerDesktopSignaling } from '../core/desktopSession'
import { loadRemoteHost, hydrateRemoteHost, REMOTE_DEFAULT_PORT, formatTlsFingerprint, normalizeTlsFingerprint } from '../core/remoteAccess'
import { parseRemoteAddr } from '../core/remoteClient'
import { readRemoteSelf, saveRemoteSelf, hydrateRemoteSelf, genRemotePassword, formatRemoteId, activeRemotePassword, type RemoteSelfInfo } from '../core/remoteSelf'
import {
  listRemoteDevices, addRemoteDevice, removeRemoteDevice, patchRemoteDevice,
  type RemoteDevice,
} from '../core/remoteDevices'

/**
 * 随身桌面（v0.1.614）：连接全在魔方内部——复用自有远程/屏幕远程通道
 * （ECDH 配对、acm-screencast 采集、手机原生解码与键鼠），不再跳外部
 * 客户端。本机 ID 首次打开自动生成 9 位并持久保存，密码魔方自有登记；
 * 近期连接/可信名单保留，613 工具面板接内部会话。GPL 代码不并入。
 */
const cardStyle: React.CSSProperties = {
  border: '1px solid var(--border)', borderRadius: 16, padding: 18, minWidth: 0,
  background: 'var(--panel, transparent)', backdropFilter: 'blur(14px)',
}
const segBtn = (on: boolean): React.CSSProperties => ({
  border: 'none', borderRadius: 9, padding: '6px 14px', fontSize: 13, cursor: 'pointer',
  background: on ? 'linear-gradient(135deg,#6d28d9,#9333ea)' : 'transparent',
  color: on ? '#fff' : 'var(--text-3)', fontWeight: on ? 600 : 400,
})
const iconBtn: React.CSSProperties = { padding: '4px 7px' }

// 711：对端 TLS 指纹钉扎（按对端 ID 存；IP 连接按地址存）。首次
// TLS 连接捕获后落盘，之后只认该指纹；不一致拒绝且不回落明文。
const DESKTOP_TLS_PINS_KEY = 'acm.desktop.tlsPins.v1'
function loadDesktopTlsPin(peerKey: string): string {
  try {
    const j = JSON.parse(localStorage.getItem(DESKTOP_TLS_PINS_KEY) ?? '{}') as Record<string, string>
    return normalizeTlsFingerprint(j[peerKey] ?? '')
  } catch { return '' }
}
function saveDesktopTlsPin(peerKey: string, fp: string): void {
  try {
    const j = JSON.parse(localStorage.getItem(DESKTOP_TLS_PINS_KEY) ?? '{}') as Record<string, string>
    if (fp) j[peerKey] = fp; else delete j[peerKey]
    localStorage.setItem(DESKTOP_TLS_PINS_KEY, JSON.stringify(j))
  } catch { /* 忽略 */ }
}

export function RemoteDesktopTool({ notify, onBack }: { notify: (m: string) => void; onBack: () => void }) {
  const [devices, setDevices] = useState<RemoteDevice[]>(() => listRemoteDevices())
  const [mode, setMode] = useState<'id' | 'ip'>('id')
  const [self, setSelf] = useState<RemoteSelfInfo>(() => readRemoteSelf())
  const [showPwd, setShowPwd] = useState(false)
  const [fixedDraft, setFixedDraft] = useState<string | null>(null)
  const [peer, setPeer] = useState('')
  const [viewOnly, setViewOnly] = useState(false)
  const [recentTab, setRecentTab] = useState<'control' | 'controlled'>('control')
  const [filter, setFilter] = useState<'all' | 'trusted'>('all')
  const [peerPwd, setPeerPwd] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [session, setSession] = useState<string | null>(null)
  const desktop = isDesktopApp()
  const lastDesktopRef = useRef<{ target: string; id: string; pwd: string; viewOnly: boolean; peer: string; pinKey: string; allowPlain: boolean } | null>(null)
  // 711：TLS 握手失败（对端可能旧版明文）时明示风险、等用户确认才明文重试
  const [plainFallback, setPlainFallback] = useState<{ address: string; device?: RemoteDevice; detail: string } | null>(null)
  const manualStopRef = useRef(false)
  const retriesRef = useRef(0)

  const invokeCmd = async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
    const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string, a?: Record<string, unknown>) => Promise<unknown> } }
    if (!w.__TAURI_INTERNALS__?.invoke) throw new Error('随身桌面连接仅桌面/手机 App 内可用')
    return w.__TAURI_INTERNALS__.invoke(cmd, args) as Promise<T>
  }
  // 本机 ID/密码同步给 Rust 握手校验 + 信令登记（改密码立即生效）
  useEffect(() => {
    if (!desktop || !self.id) return
    void invokeCmd('remote_desktop_set_self', { id: self.id, password: activeRemotePassword(self) }).catch(() => {})
    void invokeCmd<string>('remote_local_ip').then(ip => {
      if (ip) void registerDesktopSignaling(self.id, `${ip}:${REMOTE_DEFAULT_PORT}`)
    }).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desktop, self])


  // v0.1.707（SEC-09）：本机身份加密存，挂载先解密刷新（首屏可能是占位）
  useEffect(() => {
    let live = true
    void hydrateRemoteSelf().then(v => { if (live && v.id) setSelf(v) }).catch(() => {})
    void hydrateRemoteHost().catch(() => {})
    return () => { live = false }
  }, [])
  const saveSelf = (next: RemoteSelfInfo) => { setSelf(next); saveRemoteSelf(next) }
  const refresh = () => setDevices(listRemoteDevices())
  const copy = (text: string, msg: string) => {
    void navigator.clipboard.writeText(text).catch(() => {})
    notify(msg)
  }

  const connect = async (address: string, device?: RemoteDevice, allowPlain = false) => {
    const addr = address.trim()
    if (!addr) { notify(mode === 'id' ? '先填对端设备 ID' : '先填对端局域网 IP'); return }
    if (device) { patchRemoteDevice(device.id, { lastConnectedAt: Date.now() }); refresh() }
    if (isNativeApp()) {
      // 手机作控制端：魔方内部真实会话（ECDH 配对通道 + 原生解码/键鼠）
      const host = loadRemoteHost()
      if (!host) { notify('还没配对桌面：先在工作台远程里与 Mac 配对，配对后这里直接内部连接'); return }
      if (mode === 'ip') {
        const ip = addr.split(':')[0]
        if (ip !== host.lanAddr && ip !== host.tailscaleAddr) {
          notify(`这个 IP 不是已配对桌面的地址（已配对：${host.lanAddr || host.tailscaleAddr}），内部连接只连已配对设备`)
          return
        }
      }
      setSession(addr)
      notify(viewOnly ? '正在内部连接（仅观看）…' : '正在内部连接…')
      return
    }
    // 桌面作主控（v0.1.616）：ID 先查信令、再局域网发现寻址，IP 直连；
    // ID+密码握手后帧通道实时画面+键鼠，全在魔方内部
    if (!peerPwd.trim()) { notify('先填对端连接密码（对端随身桌面里显示的固定/随机密码）'); return }
    setConnecting(true)
    try {
      let target: string | null = null
      if (mode === 'ip') {
        const parsed = parseRemoteAddr(addr)
        target = parsed ? `${parsed.host}:${parsed.port ?? REMOTE_DEFAULT_PORT}` : `${addr}:${REMOTE_DEFAULT_PORT}`
      } else {
        target = await lookupDesktopSignaling(addr)
        if (!target) target = await invokeCmd<string | null>('remote_desktop_discover', { id: addr }).catch(() => null)
        if (!target) {
          notify(`没找到 ID ${addr}：确认对端魔方开着、远程访问已开启，且与本机同一局域网（或已登记信令）`)
          return
        }
      }
      const pinKey = mode === 'id' ? `id:${addr}` : `addr:${target}`
      const expectedFingerprint = loadDesktopTlsPin(pinKey)
      const r = await invokeCmd<{ id: string; width: number; height: number; tls: boolean; fingerprint: string }>('remote_desktop_connect', {
        addr: target, id: mode === 'id' ? addr : '', password: peerPwd.trim(), viewOnly,
        expectedFingerprint: expectedFingerprint || undefined, allowPlain,
      })
      if (r.tls && r.fingerprint) {
        if (!expectedFingerprint) {
          saveDesktopTlsPin(pinKey, r.fingerprint)
          notify(`已连接对端 ${formatRemoteId(r.id)}（加密直连，证书指纹已钉扎：${formatTlsFingerprint(r.fingerprint).slice(0, 24)}…）`)
        } else {
          notify(`已连接对端 ${formatRemoteId(r.id)}${r.width ? `（${r.width}×${r.height}）` : ''}，加密直连，画面在下方`)
        }
      } else {
        notify(`已连接对端 ${formatRemoteId(r.id)}${r.width ? `（${r.width}×${r.height}）` : ''}，注意：本次是明文连接（对端旧版），请把对端魔方更新到新版`)
      }
      lastDesktopRef.current = { target, id: mode === 'id' ? addr : '', pwd: peerPwd.trim(), viewOnly, peer: addr, pinKey, allowPlain }
      manualStopRef.current = false
      retriesRef.current = 0
      setPlainFallback(null)
      setSession(addr)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (msg.startsWith('TLS_FAILED:') && !allowPlain) {
        setPlainFallback({ address, device, detail: msg.replace(/^TLS_FAILED:\s*/, '') })
      } else if (msg.startsWith('TLS_PIN_MISMATCH:')) {
        notify(msg.replace(/^TLS_PIN_MISMATCH:\s*/, ''))
      } else {
        notify(msg)
      }
    } finally {
      setConnecting(false)
    }
  }

  const pwd = activeRemotePassword(self)
  const recent = devices
    .filter(d => filter === 'all' || d.trusted)
    .sort((a, b) => b.lastConnectedAt - a.lastConnectedAt)

  return (
    <ToolShell wide title="随身桌面" desc="" onBack={onBack}>
      {/* 顶部：ID/IP 分段 + 桌面墙 + 菜单 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 4, border: '1px solid var(--border)', borderRadius: 12, padding: 4 }}>
          <button style={segBtn(mode === 'id')} onClick={() => setMode('id')}>ID 连接</button>
          <button style={segBtn(mode === 'ip')} onClick={() => setMode('ip')}>IP 连接</button>
        </div>
      </div>

      {session && (
        <div style={{ position: 'relative', marginBottom: 14 }}>
          {isNativeApp() && <ScreenRemoteView probe={null} autoOpen embedded />}
          {desktop && (
        <DesktopSessionView viewOnly={viewOnly} notify={notify} onEnded={msg => {
          const last = lastDesktopRef.current
          if (!manualStopRef.current && last && retriesRef.current < 3) {
            retriesRef.current += 1
            const attempt = retriesRef.current
            notify(`${msg}，${attempt * 2} 秒后自动重连（第 ${attempt}/3 次）…`)
            setSession(null)
            setTimeout(() => {
              if (manualStopRef.current) return
              void invokeCmd<{ id: string }>('remote_desktop_connect', {
                addr: last.target, id: last.id, password: last.pwd, viewOnly: last.viewOnly,
                expectedFingerprint: loadDesktopTlsPin(last.pinKey) || undefined,
                allowPlain: last.allowPlain,
              }).then(() => { setSession(last.peer); notify('已自动重连') })
                .catch(e => notify(`自动重连失败：${e instanceof Error ? e.message : String(e)}`))
            }, attempt * 2000)
            return
          }
          setSession(null)
          notify(msg)
        }} />
          )}
          <RemoteSessionPanel address={session} notify={notify} viewOnly={viewOnly} onViewOnly={setViewOnly} onDisconnect={lock => {
          manualStopRef.current = true
          if (desktop) void invokeCmd('remote_desktop_disconnect').catch(() => {})
          setSession(null)
          notify(lock ? '已断开（锁屏请在远端确认）' : '已断开连接')
          }} />
        </div>
      )}

      {/* 左本桌面 / 右远程桌面 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 14, marginBottom: 14 }}>
        <div style={cardStyle}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-3)' }}>本桌面</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10 }}>
            <span style={{ fontSize: 26, fontWeight: 800, letterSpacing: 1 }}>{formatRemoteId(self.id)}</span>
            <button className="btn sm ghost" style={iconBtn} title="复制本机 ID" onClick={() => self.id && copy(self.id, '本机 ID 已复制')}>
              <Copy size={14} />
            </button>
            <button className="btn sm ghost" style={iconBtn} title="修改固定密码" onClick={() => { saveSelf({ ...self, mode: 'fixed' }); setFixedDraft(self.fixedPwd) }}>
              <Pencil size={14} />
            </button>
          </div>
          <div style={{ display: 'flex', gap: 4, border: '1px solid var(--border)', borderRadius: 10, padding: 3, marginTop: 14, width: 'fit-content' }}>
            <button style={segBtn(self.mode === 'fixed')} onClick={() => { saveSelf({ ...self, mode: 'fixed' }); if (!self.fixedPwd) setFixedDraft('') }}>固定密码</button>
            <button style={segBtn(self.mode === 'random')} onClick={() => saveSelf({ ...self, mode: 'random' })}>随机密码</button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12 }}>
            {self.mode === 'fixed' && fixedDraft !== null ? (
              <>
                <input className="input" placeholder="设置固定密码（至少 4 位）" value={fixedDraft} autoFocus
                  onChange={e => setFixedDraft(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') (e.currentTarget.nextElementSibling as HTMLButtonElement)?.click() }}
                  style={{ flex: 1 }} />
                <button className="btn sm primary" onClick={() => {
                  const v = (fixedDraft ?? '').trim()
                  if (v.length < 4) { notify('固定密码至少 4 位'); return }
                  saveSelf({ ...self, mode: 'fixed', fixedPwd: v })
                  setFixedDraft(null)
                  notify('固定密码已保存，连接校验即刻按固定密码')
                }}>保存</button>
                <button className="btn sm ghost" onClick={() => setFixedDraft(null)}>取消</button>
              </>
            ) : (
              <span style={{ fontSize: 18, fontWeight: 700, letterSpacing: 2 }}>{pwd ? (showPwd ? pwd : '••••••••') : '未设置'}</span>
            )}
            <button className="btn sm ghost" style={iconBtn} title={showPwd ? '隐藏' : '显示'} onClick={() => setShowPwd(v => !v)}>
              {showPwd ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
            {self.mode === 'random' && (
              <button className="btn sm ghost" style={iconBtn} title="刷新随机密码"
                onClick={() => { saveSelf({ ...self, randomPwd: genRemotePassword() }); notify('随机密码已刷新，旧密码立即失效') }}>
                <RefreshCw size={14} />
              </button>
            )}
            <button className="btn sm ghost" style={iconBtn} title="复制密码" onClick={() => pwd && copy(pwd, '密码已复制')}>
              <Copy size={14} />
            </button>
          </div>
        </div>

        <div style={cardStyle}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-3)' }}>远程桌面</div>
          <input className="input" placeholder={mode === 'id' ? '输入对端设备 ID' : '输入对端局域网 IP（如 192.168.1.10）'}
            value={peer} onChange={e => setPeer(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void connect(peer) }}
            style={{ width: '100%', marginTop: 12, fontSize: 16, boxSizing: 'border-box' }} />
          <input className="input" type="password" placeholder="对端连接密码（无人值守时填）"
            value={peerPwd} onChange={e => setPeerPwd(e.target.value)}
            style={{ width: '100%', marginTop: 10, boxSizing: 'border-box' }} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 14 }}>
            <span style={{ fontSize: 13 }}>仅观看</span>
            <button role="switch" aria-checked={viewOnly} onClick={() => setViewOnly(v => !v)}
              className={`jelly-toggle ${viewOnly ? 'is-on' : ''}`} aria-label="仅观看">
              <span className={`jelly-dot ${viewOnly ? 'static-on' : 'static-off'}`} />
            </button>
            <button className="btn sm ghost" style={{ marginLeft: 'auto' }}
              onClick={() => {
                if (!peer.trim()) { notify('先填对端 ID/IP 再保存为设备'); return }
                addRemoteDevice('', peer); refresh(); notify('已保存到设备列表')
              }}>
              <Plus size={13} /> 保存设备
            </button>
          </div>
          <button className="btn primary" style={{ width: '100%', marginTop: 16, padding: '11px 0', fontSize: 15 }}
            onClick={() => void connect(peer)}>
            {connecting ? '连接中…' : '连接'}
          </button>
          {plainFallback && (
            <div style={{ marginTop: 12, fontSize: 13 }}>
              <div style={{ color: '#b7791f' }}>{plainFallback.detail}</div>
              <div style={{ marginTop: 6 }}>明文连接的风险：画面帧与输入仍有密码派生密钥加密，但连接元数据在局域网内可见，且无法确认对端身份。只在可信家庭网络里用，并尽快把对端更新到新版。</div>
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <button className="btn sm" onClick={() => void connect(plainFallback.address, plainFallback.device, true)}>明示风险，用明文连接旧版</button>
                <button className="btn sm ghost" onClick={() => setPlainFallback(null)}>取消</button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 近期连接 */}
      <div style={{ ...cardStyle, marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 14, fontWeight: 700 }}>近期连接</span>
          <div style={{ display: 'flex', gap: 4, border: '1px solid var(--border)', borderRadius: 10, padding: 3 }}>
            <button style={segBtn(recentTab === 'control')} onClick={() => setRecentTab('control')}>主控记录</button>
            <button style={segBtn(recentTab === 'controlled')} onClick={() => setRecentTab('controlled')}>被控记录</button>
          </div>
          <select value={filter} onChange={e => setFilter(e.target.value as 'all' | 'trusted')} style={{ marginLeft: 'auto', fontSize: 12.5 }}>
            <option value="all">全部设备</option>
            <option value="trusted">可信设备</option>
          </select>
        </div>
        {recentTab === 'controlled' ? (
          <div style={{ fontSize: 12.5, color: 'var(--text-3)', padding: '18px 0 6px' }}>暂无被控记录。</div>
        ) : recent.length === 0 ? (
          <div style={{ fontSize: 12.5, color: 'var(--text-3)', padding: '18px 0 6px' }}>暂无设备，在右卡输入对端 ID 后点「保存设备」。</div>
        ) : recent.map(d => (
          <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 0', borderBottom: '1px solid var(--border)' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                {d.name}
                {d.trusted && <span style={{ marginLeft: 6, fontSize: 11, color: 'var(--accent, #6c5ce7)' }}><ShieldCheck size={11} /> 可信</span>}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                {d.address}{d.lastConnectedAt ? ` · 上次连接 ${new Date(d.lastConnectedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : ' · 未连接过'}
              </div>
            </div>
            <button className="btn sm ghost" style={iconBtn} title={d.trusted ? '取消可信' : '标为可信设备'}
              onClick={() => { patchRemoteDevice(d.id, { trusted: !d.trusted }); refresh() }}>
              <ShieldCheck size={13} />
            </button>
            <button className="btn sm" onClick={() => void connect(d.address, d)}>连接</button>
            <button className="btn sm ghost" style={iconBtn} title="删除" onClick={() => { removeRemoteDevice(d.id); refresh() }}>
              <Trash2 size={13} />
            </button>
          </div>
        ))}
      </div>

    </ToolShell>
  )
}
