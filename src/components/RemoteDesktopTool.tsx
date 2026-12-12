import { useEffect, useState } from 'react'
import { Copy, Download, Eye, EyeOff, LayoutGrid, Menu, Pencil, Play, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import { ToolShell } from './WorkshopView'
import { RemoteSessionPanel } from './RemoteSessionPanel'
import { isAppInstalled, openLocalApp, openExternal, isDesktopApp } from '../core/openExternal'
import {
  listRemoteDevices, addRemoteDevice, removeRemoteDevice, patchRemoteDevice,
  REMOTE_DESKTOP_PHASES, type RemoteDevice,
} from '../core/remoteDevices'

/**
 * 随身桌面（v0.1.612，CrossDesk 复刻 P0）：界面照 CrossDesk 本体布局——
 * 顶部 ID连接/IP连接分段 + 桌面墙按钮 + 右上菜单；左卡本桌面（本机ID大字+复制、
 * 固定/随机密码切换、显隐/刷新/修改/复制），右卡远程桌面（对端ID输入、仅观看
 * 开关、连接主按钮）；下近期连接（主控/被控分段 + 全部设备筛选 + 空状态）；
 * 底部服务器连接状态。样式走魔方液态玻璃与紫色主按钮，不照搬其配色资产。
 * 远控本体是官方 CrossDesk 客户端独立进程，GPL 代码不并入魔方；
 * 本机 ID/密码在此登记留存（与客户端内设置手动保持一致），文件传输等逐版独立实现。
 */
const BUNDLE_IDS = ['cn.crossdesk.app']
const EXE_NAMES = ['CrossDesk', 'CrossDesk.exe']
const SELF_KEY = 'acm.remoteDesktop.self.v1'

interface SelfInfo { id: string; fixedPwd: string; randomPwd: string; mode: 'fixed' | 'random' }

function readSelf(): SelfInfo {
  try {
    const v = JSON.parse(localStorage.getItem(SELF_KEY) ?? 'null') as SelfInfo | null
    if (v) return { id: v.id ?? '', fixedPwd: v.fixedPwd ?? '', randomPwd: v.randomPwd ?? '', mode: v.mode === 'fixed' ? 'fixed' : 'random' }
  } catch { /* 空 */ }
  return { id: '', fixedPwd: '', randomPwd: genPwd(), mode: 'random' }
}

function genPwd(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789'
  let s = ''
  const buf = new Uint8Array(8)
  crypto.getRandomValues(buf)
  for (const b of buf) s += chars[b % chars.length]
  return s
}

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
  const [installed, setInstalled] = useState<boolean | null>(null)
  const [devices, setDevices] = useState<RemoteDevice[]>(() => listRemoteDevices())
  const [mode, setMode] = useState<'id' | 'ip'>('id')
  const [self, setSelf] = useState<SelfInfo>(() => readSelf())
  const [showPwd, setShowPwd] = useState(false)
  const [editSelf, setEditSelf] = useState(false)
  const [peer, setPeer] = useState('')
  const [viewOnly, setViewOnly] = useState(false)
  const [recentTab, setRecentTab] = useState<'control' | 'controlled'>('control')
  const [filter, setFilter] = useState<'all' | 'trusted'>('all')
  const [menuOpen, setMenuOpen] = useState(false)
  const [session, setSession] = useState<string | null>(null)
  const desktop = isDesktopApp()

  useEffect(() => {
    let dead = false
    void isAppInstalled(BUNDLE_IDS, EXE_NAMES).then(v => { if (!dead) setInstalled(v) })
    return () => { dead = true }
  }, [])

  const saveSelf = (next: SelfInfo) => {
    setSelf(next)
    try { localStorage.setItem(SELF_KEY, JSON.stringify(next)) } catch { /* 忽略 */ }
  }
  const refresh = () => setDevices(listRemoteDevices())
  const copy = (text: string, msg: string) => {
    void navigator.clipboard.writeText(text).catch(() => {})
    notify(msg)
  }

  const openClient = async (): Promise<boolean> => {
    const ok = await openLocalApp(BUNDLE_IDS, EXE_NAMES)
    if (!ok) {
      notify('没能打开 CrossDesk，请确认已安装，或从右上菜单下载官方客户端')
      setInstalled(false)
    }
    return ok
  }

  const connect = async (address: string, device?: RemoteDevice) => {
    const addr = address.trim()
    if (!addr) { notify(mode === 'id' ? '先填对端设备 ID' : '先填对端局域网 IP'); return }
    copy(addr, `${mode === 'id' ? '设备 ID' : 'IP'} ${addr} 已复制，打开 CrossDesk 后粘贴${viewOnly ? '（仅观看）' : ''}连接`)
    if (device) { patchRemoteDevice(device.id, { lastConnectedAt: Date.now() }); refresh() }
    setSession(addr)
    if (desktop) await openClient()
    else await openExternal('https://web.crossdesk.cn') // 手机作控制端：官方 Web 客户端真实画面与键鼠
  }

  const pwd = self.mode === 'fixed' ? self.fixedPwd : self.randomPwd
  const recent = devices
    .filter(d => filter === 'all' || d.trusted)
    .sort((a, b) => b.lastConnectedAt - a.lastConnectedAt)

  return (
    <ToolShell wide title="随身桌面" desc="远程桌面：官方 CrossDesk 客户端负责连接与画面，魔方管设备与可信名单。" onBack={onBack}>
      {/* 顶部：ID/IP 分段 + 桌面墙 + 菜单 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 4, border: '1px solid var(--border)', borderRadius: 12, padding: 4 }}>
          <button style={segBtn(mode === 'id')} onClick={() => setMode('id')}>ID 连接</button>
          <button style={segBtn(mode === 'ip')} onClick={() => setMode('ip')}>IP 连接</button>
        </div>
        <button className="btn sm" onClick={() => notify('桌面墙在后续版本：多设备预览/群控逐版独立实现')}>
          <LayoutGrid size={13} /> 桌面墙
        </button>
        <div style={{ marginLeft: 'auto', position: 'relative' }}>
          <button className="btn sm ghost" aria-label="菜单" onClick={() => setMenuOpen(v => !v)}><Menu size={15} /></button>
          {menuOpen && (
            <div style={{ position: 'absolute', right: 0, top: 34, zIndex: 5, border: '1px solid var(--border)', borderRadius: 12, padding: 6, background: 'var(--panel, #fff)', minWidth: 180, boxShadow: '0 10px 30px rgba(0,0,0,.18)' }}>
              <button className="btn sm ghost" style={{ display: 'flex', width: '100%', justifyContent: 'flex-start' }} onClick={() => { setMenuOpen(false); void openClient() }}>
                <Play size={13} /> 打开 CrossDesk
              </button>
              <button className="btn sm ghost" style={{ display: 'flex', width: '100%', justifyContent: 'flex-start' }} onClick={() => { setMenuOpen(false); void openExternal('https://crossdesk.cn') }}>
                <Download size={13} /> 下载官方客户端
              </button>
              <button className="btn sm ghost" style={{ display: 'flex', width: '100%', justifyContent: 'flex-start' }} onClick={() => { setMenuOpen(false); void openExternal('https://web.crossdesk.cn') }}>
                Web 客户端
              </button>
            </div>
          )}
        </div>
      </div>

      {session && (
        <RemoteSessionPanel address={session} notify={notify} onDisconnect={lock => {
          setSession(null)
          notify(lock ? '已断开，请在 CrossDesk 客户端确认远端已锁屏' : '已断开连接')
        }} />
      )}

      {/* 左本桌面 / 右远程桌面 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 14, marginBottom: 14 }}>
        <div style={cardStyle}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-3)' }}>本桌面</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10 }}>
            {editSelf ? (
              <input className="input" placeholder="本机设备 ID（在 CrossDesk 内查看）" value={self.id}
                onChange={e => saveSelf({ ...self, id: e.target.value })} style={{ flex: 1, fontSize: 16 }} />
            ) : (
              <span style={{ fontSize: 26, fontWeight: 800, letterSpacing: 1 }}>{self.id || '未登记 ID'}</span>
            )}
            <button className="btn sm ghost" style={iconBtn} title="复制本机 ID" onClick={() => self.id && copy(self.id, '本机 ID 已复制')}>
              <Copy size={14} />
            </button>
            <button className="btn sm ghost" style={iconBtn} title="登记/修改本机 ID" onClick={() => setEditSelf(v => !v)}>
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
                onClick={() => { saveSelf({ ...self, randomPwd: genPwd() }); notify('随机密码已刷新，记得在 CrossDesk 内同步') }}>
                <RefreshCw size={14} />
              </button>
            )}
            <button className="btn sm ghost" style={iconBtn} title="复制密码" onClick={() => pwd && copy(pwd, '密码已复制')}>
              <Copy size={14} />
            </button>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 10, lineHeight: 1.6 }}>
            ID 与密码在此登记留存，请与 CrossDesk 客户端内设置保持一致；无人值守密码泄露等于整机沦陷，只给可信设备开。
          </div>
        </div>

        <div style={cardStyle}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-3)' }}>远程桌面</div>
          <input className="input" placeholder={mode === 'id' ? '输入对端设备 ID' : '输入对端局域网 IP（如 192.168.1.10）'}
            value={peer} onChange={e => setPeer(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void connect(peer) }}
            style={{ width: '100%', marginTop: 12, fontSize: 16, boxSizing: 'border-box' }} />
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
            连接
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
          <div style={{ fontSize: 12.5, color: 'var(--text-3)', padding: '18px 0 6px' }}>暂无被控记录（被控记录在 CrossDesk 客户端内查看）。</div>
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
                {d.address} · 在线状态以客户端为准{d.lastConnectedAt ? ` · 上次连接 ${new Date(d.lastConnectedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : ' · 未连接过'}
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
        <span style={{ width: 8, height: 8, borderRadius: 4, background: !desktop ? '#d97706' : installed ? '#16a34a' : '#dc2626', display: 'inline-block' }} />
        {!desktop ? '网页/手机端：用官方 App 或 Web 客户端连接'
          : installed === null ? '正在检测 CrossDesk 客户端…'
          : installed ? 'CrossDesk 客户端已安装，服务器连接状态在客户端内显示'
          : 'CrossDesk 客户端未安装，从右上菜单下载官方包'}
      </div>
    </ToolShell>
  )
}
