import { useEffect, useState } from 'react'
import { Copy, Eye, EyeOff, LayoutGrid, Pencil, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import { ToolShell } from './WorkshopView'
import { RemoteSessionPanel } from './RemoteSessionPanel'
import { isDesktopApp, isNativeApp } from '../core/openExternal'
import { ScreenRemoteView } from './ScreenRemoteView'
import { DesktopSessionView } from './DesktopSessionView'
import { lookupDesktopSignaling, registerDesktopSignaling } from '../core/desktopSession'
import { loadRemoteHost, REMOTE_DEFAULT_PORT } from '../core/remoteAccess'
import { parseRemoteAddr } from '../core/remoteClient'
import { readRemoteSelf, saveRemoteSelf, genRemotePassword, formatRemoteId, activeRemotePassword, type RemoteSelfInfo } from '../core/remoteSelf'
import {
  listRemoteDevices, addRemoteDevice, removeRemoteDevice, patchRemoteDevice,
  REMOTE_DESKTOP_PHASES, type RemoteDevice,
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

export function RemoteDesktopTool({ notify, onBack }: { notify: (m: string) => void; onBack: () => void }) {
  const [devices, setDevices] = useState<RemoteDevice[]>(() => listRemoteDevices())
  const [mode, setMode] = useState<'id' | 'ip'>('id')
  const [self, setSelf] = useState<RemoteSelfInfo>(() => readRemoteSelf())
  const [showPwd, setShowPwd] = useState(false)
  const [editSelf, setEditSelf] = useState(false)
  const [peer, setPeer] = useState('')
  const [viewOnly, setViewOnly] = useState(false)
  const [recentTab, setRecentTab] = useState<'control' | 'controlled'>('control')
  const [filter, setFilter] = useState<'all' | 'trusted'>('all')
  const [peerPwd, setPeerPwd] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [session, setSession] = useState<string | null>(null)
  const desktop = isDesktopApp()

  const invokeCmd = async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
    const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string, a?: Record<string, unknown>) => Promise<unknown> } }
    if (!w.__TAURI_INTERNALS__?.invoke) throw new Error('随身桌面连接仅桌面/手机 App 内可用')
    return w.__TAURI_INTERNALS__.invoke(cmd, args) as Promise<T>
  }
  // 本机 ID/密码同步给 Rust 握手校验 + 信令登记（改密码立即生效）
  useEffect(() => {
    if (!desktop) return
    void invokeCmd('remote_desktop_set_self', { id: self.id, password: activeRemotePassword(self) }).catch(() => {})
    void invokeCmd<string>('remote_local_ip').then(ip => {
      if (ip) void registerDesktopSignaling(self.id, `${ip}:${REMOTE_DEFAULT_PORT}`)
    }).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desktop, self])


  const saveSelf = (next: RemoteSelfInfo) => { setSelf(next); saveRemoteSelf(next) }
  const refresh = () => setDevices(listRemoteDevices())
  const copy = (text: string, msg: string) => {
    void navigator.clipboard.writeText(text).catch(() => {})
    notify(msg)
  }

  const connect = async (address: string, device?: RemoteDevice) => {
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
      const r = await invokeCmd<{ id: string; width: number; height: number }>('remote_desktop_connect', {
        addr: target, id: mode === 'id' ? addr : '', password: peerPwd.trim(), viewOnly,
      })
      setSession(addr)
      notify(`已连接对端 ${formatRemoteId(r.id)}${r.width ? `（${r.width}×${r.height}）` : ''}，画面在下方`)
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e))
    } finally {
      setConnecting(false)
    }
  }

  const pwd = activeRemotePassword(self)
  const recent = devices
    .filter(d => filter === 'all' || d.trusted)
    .sort((a, b) => b.lastConnectedAt - a.lastConnectedAt)

  return (
    <ToolShell wide title="随身桌面" desc="远程桌面：连接在魔方内部完成，画面与键鼠走自有加密通道。" onBack={onBack}>
      {/* 顶部：ID/IP 分段 + 桌面墙 + 菜单 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 4, border: '1px solid var(--border)', borderRadius: 12, padding: 4 }}>
          <button style={segBtn(mode === 'id')} onClick={() => setMode('id')}>ID 连接</button>
          <button style={segBtn(mode === 'ip')} onClick={() => setMode('ip')}>IP 连接</button>
        </div>
        <button className="btn sm" onClick={() => notify('桌面墙在后续版本：多设备预览/群控逐版独立实现')}>
          <LayoutGrid size={13} /> 桌面墙
        </button>
      </div>

      {session && isNativeApp() && <ScreenRemoteView probe={null} />}
      {session && desktop && (
        <DesktopSessionView viewOnly={viewOnly} onEnded={msg => { setSession(null); notify(msg) }} />
      )}
      {session && (
        <RemoteSessionPanel address={session} notify={notify} onDisconnect={lock => {
          if (desktop) void invokeCmd('remote_desktop_disconnect').catch(() => {})
          setSession(null)
          notify(lock ? '已断开（锁屏请在远端确认）' : '已断开连接')
        }} />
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
            <button className="btn sm ghost" style={iconBtn} title="修改固定密码" onClick={() => setEditSelf(v => !v)}>
              <Pencil size={14} />
            </button>
          </div>
          <div style={{ display: 'flex', gap: 4, border: '1px solid var(--border)', borderRadius: 10, padding: 3, marginTop: 14, width: 'fit-content' }}>
            <button style={segBtn(self.mode === 'fixed')} onClick={() => saveSelf({ ...self, mode: 'fixed' })}>固定密码</button>
            <button style={segBtn(self.mode === 'random')} onClick={() => saveSelf({ ...self, mode: 'random' })}>随机密码</button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12 }}>
            {self.mode === 'fixed' && editSelf ? (
              <input className="input" placeholder="固定密码" value={self.fixedPwd}
                onChange={e => saveSelf({ ...self, fixedPwd: e.target.value })} style={{ flex: 1 }} />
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
          <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 10, lineHeight: 1.6 }}>
            本机 ID 首次打开自动生成并保存在本机；密码为魔方自有登记，无人值守密码泄露等于整机沦陷，只给可信设备开。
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
                {d.address} · 内部通道连接{d.lastConnectedAt ? ` · 上次连接 ${new Date(d.lastConnectedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : ' · 未连接过'}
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
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>复刻进度</div>
          {REMOTE_DESKTOP_PHASES.map(p => (
            <div key={p.name} style={{ display: 'flex', gap: 8, padding: '3px 0', fontSize: 12.5 }}>
              <span>{p.state === 'done' ? '✅' : p.state === 'next' ? '▶️' : '⏳'}</span>
              <span style={{ color: p.state === 'done' ? 'inherit' : 'var(--text-3)' }}>{p.name}</span>
            </div>
          ))}
        </div>
      </div>

      {/* 底部服务器连接状态 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-3)' }}>
        <span style={{ width: 8, height: 8, borderRadius: 4, background: '#16a34a', display: 'inline-block' }} />
        {isNativeApp() ? '手机控制端：内部加密通道直连已配对桌面' : desktop ? '桌面端：ID 信令/局域网发现寻址，ID+密码握手后实时画面与键鼠' : '网页端：连接请在桌面/手机 App 内完成'}
      </div>
    </ToolShell>
  )
}
