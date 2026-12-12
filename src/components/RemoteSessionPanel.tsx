import { useEffect, useRef, useState } from 'react'
import {
  ClipboardPaste, FileUp, Gamepad2, Keyboard, MousePointer2, Network,
  RotateCw, Settings2, EyeOff, Pin, X,
} from 'lucide-react'
import { readSessionPrefs, saveSessionPrefs, type RemoteSessionPrefs } from '../core/remoteSession'
import { isDesktopApp, isNativeApp } from '../core/openExternal'
import { ScreenRemoteNative } from '../core/screenRemote'
import { loadAutoFullscreenPref, saveAutoFullscreenPref } from '../core/screenZoom'
import {
  bytesToB64, clipboardPull, clipboardPush, fileChunk, qualityControl,
  FILE_CHUNK_BYTES, FILE_MAX_BYTES, QUALITY_STEPS,
} from '../core/desktopSession'

/**
 * 随身桌面工具面板（v0.1.617 逐项接真功能）：悬浮按钮展开，覆盖画面区。
 * 保留项全部有真实效果（桌面走 remote_desktop_input 密封通道、手机走
 * 原生插件 sendJson 同一通道）：仅观看（会话中切换、被控端权威拦截）、
 * 绝对鼠标（手机触控/鼠标模式切换）、自动旋转（手机自动全屏偏好）、
 * 发送文件（分片落对端下载目录）、键盘（调出键盘面板/聚焦画面）、
 * 游戏模式（高帧率画质档预设）、网络状态（真实 fps/RTT/码率）、
 * 收起鼠标（桌面隐藏本地光标）、固定指针（桌面指针锁定）、
 * 画面设置（画质档下发对端编码器）、剪贴板（双向同步）。
 * 无通道的假按钮已删：声音、共享麦克风、隐私屏、显示器切换。
 */
export function RemoteSessionPanel({ address, notify, onDisconnect, viewOnly, onViewOnly }: {
  address: string
  notify: (m: string) => void
  onDisconnect: (lock: boolean) => void
  viewOnly: boolean
  onViewOnly: (v: boolean) => void
}) {
  const [prefs, setPrefs] = useState<RemoteSessionPrefs>(() => readSessionPrefs())
  const [open, setOpen] = useState(false)
  const [sub, setSub] = useState<'none' | 'quality' | 'network' | 'clipboard'>('none')
  const [confirm, setConfirm] = useState(false)
  const [clipText, setClipText] = useState('')
  const [stats, setStats] = useState<{ fps: number; rttMs: number; bitrateKbps?: number; width?: number; height?: number } | null>(null)
  const [autoRotate, setAutoRotate] = useState(() => loadAutoFullscreenPref())
  const [mouseMode, setMouseMode] = useState<'touch' | 'mouse'>('touch')
  const fileRef = useRef<HTMLInputElement>(null)
  const native = isNativeApp()
  const desktop = isDesktopApp()

  const update = (patch: Partial<RemoteSessionPrefs>) => {
    const next = { ...prefs, ...patch }
    setPrefs(next)
    saveSessionPrefs(next)
  }

  const sendJson = (json: string) => {
    if (native) void ScreenRemoteNative.sendJson({ json }).catch(e => notify(`发送失败：${e instanceof Error ? e.message : String(e)}`))
    else if (desktop) {
      const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string, a?: Record<string, unknown>) => Promise<unknown> } }
      void w.__TAURI_INTERNALS__?.invoke?.('remote_desktop_input', { json }).catch(() => notify('发送失败：会话已断开'))
    }
  }

  // 真实网络状态：手机原生统计 / 桌面会话统计事件
  useEffect(() => {
    let dead = false
    const handles: Array<{ remove: () => Promise<void> }> = []
    if (native) {
      void ScreenRemoteNative.addListener('screenStats', e => { if (!dead) setStats(e) })
        .then(h => handles.push(h)).catch(() => {})
      void ScreenRemoteNative.addListener('screenMessage', e => {
        if (dead) return
        try {
          const p = JSON.parse(e.json) as { type?: string; text?: string; ok?: boolean; name?: string; message?: string }
          if (p.type === 'clipboard' && typeof p.text === 'string') {
            void navigator.clipboard.writeText(p.text)
              .then(() => notify('对端剪贴板已同步到本机'))
              .catch(() => { setClipText(p.text ?? ''); setSub('clipboard'); notify('对端剪贴板已收到（写入本机失败，已填入文本框）') })
          } else if (p.type === 'clipboard-ack') notify(p.ok ? '剪贴板已同步到对端' : '剪贴板同步到对端失败')
          else if (p.type === 'file-ack') notify(p.ok ? `文件已送达对端下载目录：${p.name ?? ''}` : `文件发送失败：${p.message ?? '对端拒收'}`)
        } catch { /* 坏消息忽略 */ }
      }).then(h => handles.push(h)).catch(() => {})
    }
    const onDesktopStats = (e: Event) => {
      const d = (e as CustomEvent).detail as { fps: number; rttMs: number }
      if (!dead) setStats(d)
    }
    window.addEventListener('acm-desktop-stats', onDesktopStats)
    return () => {
      dead = true
      handles.forEach(h => void h.remove().catch(() => {}))
      window.removeEventListener('acm-desktop-stats', onDesktopStats)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [native])

  const setViewOnlyReal = (v: boolean) => {
    onViewOnly(v)
    sendJson(JSON.stringify({ type: 'control', action: 'set-view-only', viewOnly: v }))
    if (native) void ScreenRemoteNative.setControlAllowed({ allowed: !v }).catch(() => {})
    notify(v ? '仅观看已开：输入不再发往对端' : '仅观看已关：可操作对端')
  }

  const sendFiles = async (files: File[]) => {
    if (viewOnly) { notify('仅观看模式不能发文件'); return }
    for (const file of files) {
      if (file.size > FILE_MAX_BYTES) { notify(`${file.name} 超过 ${FILE_MAX_BYTES / 1024 / 1024}MB 上限`); continue }
      const buf = new Uint8Array(await file.arrayBuffer())
      const total = Math.max(1, Math.ceil(buf.length / FILE_CHUNK_BYTES))
      for (let seq = 0; seq < total; seq++) {
        sendJson(fileChunk(file.name, file.size, seq, total,
          bytesToB64(buf.subarray(seq * FILE_CHUNK_BYTES, (seq + 1) * FILE_CHUNK_BYTES))))
        if (seq % 8 === 7) await new Promise(r => setTimeout(r, 0))
      }
      notify(`正在发送 ${file.name}（${total} 片），等对端确认…`)
    }
  }

  const toolBtn = (label: string, icon: React.ReactNode, onClick: () => void, active = false) => (
    <button key={label} onClick={onClick} style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5,
      border: '1px solid var(--border)', borderRadius: 12, padding: '10px 4px',
      background: active ? 'rgba(124,58,237,.14)' : 'transparent',
      color: active ? 'var(--accent, #6c5ce7)' : 'inherit', fontSize: 11.5, cursor: 'pointer',
    }}>
      {icon}{label}
    </button>
  )

  return (
    <div style={{ position: 'absolute', right: 10, bottom: 10, zIndex: 20, maxWidth: 'min(560px, calc(100vw - 32px))' }}>
      {!open && (
        <button aria-label="展开工具面板" onClick={() => setOpen(true)} style={{
          width: 48, height: 48, borderRadius: 24, border: 'none', float: 'right',
          background: 'linear-gradient(135deg,#6d28d9,#9333ea)', color: '#fff', cursor: 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          boxShadow: '0 6px 20px rgba(0,0,0,.35)',
        }}>
          <Settings2 size={21} />
        </button>
      )}
      {open && (
        <div style={{
          padding: 14, border: '1px solid var(--border)', borderRadius: 16,
          background: 'var(--bg, #14161f)', maxHeight: '70vh', overflowY: 'auto',
          boxShadow: '0 12px 36px rgba(0,0,0,.4)',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <span style={{ width: 8, height: 8, borderRadius: 4, background: '#16a34a', display: 'inline-block' }} />
            <b style={{ fontSize: 13.5 }}>已连接</b>
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{address}</span>
            <button className="btn sm" style={{ marginLeft: 'auto', background: '#dc2626', color: '#fff', border: 'none' }}
              onClick={() => setConfirm(true)}>
              断开连接
            </button>
          </div>

          {confirm && (
            <div style={{ border: '1px solid var(--border)', borderRadius: 12, padding: 12, marginBottom: 12, fontSize: 13 }}>
              确认断开与 {address} 的连接？
              <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                <button className="btn sm" style={{ background: '#dc2626', color: '#fff', border: 'none' }}
                  onClick={() => onDisconnect(false)}>断开</button>
                <button className="btn sm" onClick={() => onDisconnect(true)}>锁屏并断开</button>
                <button className="btn sm ghost" onClick={() => setConfirm(false)}>取消</button>
              </div>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(76px, 1fr))', gap: 8 }}>
            {toolBtn('仅观看', <EyeOff size={17} />, () => setViewOnlyReal(!viewOnly), viewOnly)}
            {native && toolBtn('绝对鼠标', <MousePointer2 size={17} />, () => {
              const next = mouseMode === 'touch' ? 'mouse' : 'touch'
              setMouseMode(next)
              void ScreenRemoteNative.setMode({ mode: next }).catch(() => {})
              notify(next === 'touch' ? '绝对鼠标：手指点哪儿光标到哪儿' : '相对鼠标：滑动移动光标、点按点击')
            }, mouseMode === 'touch')}
            {native && toolBtn('自动旋转', <RotateCw size={17} />, () => {
              const next = !autoRotate
              setAutoRotate(next)
              saveAutoFullscreenPref(next)
              notify(next ? '自动旋转已开：横屏自动全屏' : '自动旋转已关')
            }, autoRotate)}
            {toolBtn('发送文件', <FileUp size={17} />, () => fileRef.current?.click())}
            {toolBtn('键盘', <Keyboard size={17} />, () => {
              window.dispatchEvent(new CustomEvent('acm-desktop-keyboard'))
            })}
            {toolBtn('游戏模式', <Gamepad2 size={17} />, () => {
              const next = !prefs.gameMode
              update({ gameMode: next })
              sendJson(qualityControl(next ? QUALITY_STEPS.length - 1 : 2))
              notify(next ? '游戏模式已开：高帧率画质档' : '游戏模式已关：均衡画质档')
            }, prefs.gameMode)}
            {toolBtn('网络状态', <Network size={17} />, () => setSub(sub === 'network' ? 'none' : 'network'), sub === 'network')}
            {desktop && toolBtn('收起鼠标', <MousePointer2 size={17} />, () => {
              const next = !prefs.hideCursor
              update({ hideCursor: next })
              window.dispatchEvent(new CustomEvent('acm-desktop-cursor', { detail: { hide: next } }))
            }, prefs.hideCursor)}
            {desktop && toolBtn('固定指针', <Pin size={17} />, () => {
              window.dispatchEvent(new CustomEvent('acm-desktop-pointer-lock'))
            })}
            {toolBtn('画面设置', <Settings2 size={17} />, () => setSub(sub === 'quality' ? 'none' : 'quality'), sub === 'quality')}
            {toolBtn('剪贴板', <ClipboardPaste size={17} />, () => setSub(sub === 'clipboard' ? 'none' : 'clipboard'), sub === 'clipboard')}
          </div>
          <input ref={fileRef} type="file" multiple style={{ display: 'none' }} onChange={e => {
            const files = [...(e.target.files ?? [])]
            e.target.value = ''
            if (files.length) void sendFiles(files)
          }} />

          {sub === 'quality' && (
            <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 12.5 }}>
              <span>画质</span>
              {QUALITY_STEPS.map((q, i) => (
                <button key={q.name} className="btn sm" onClick={() => {
                  sendJson(qualityControl(i))
                  notify(`画质已切到${q.name}（${q.fps}fps）`)
                }}>{q.name} {q.fps}fps</button>
              ))}
            </div>
          )}
          {sub === 'network' && (
            <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8, fontSize: 12.5 }}>
              {[
                ['帧率', stats ? `${stats.fps} FPS` : '测量中…'],
                ['延迟 RTT', stats ? `${stats.rttMs} ms` : '测量中…'],
                ['码率', stats?.bitrateKbps ? `${(stats.bitrateKbps / 1000).toFixed(1)} Mbps` : '—'],
                ['分辨率', stats?.width ? `${stats.width}×${stats.height}` : '—'],
                ['连接方式', '局域网/Tailscale 直连'],
                ['加密', 'AES-GCM'],
                ['编解码', 'H.264'],
              ].map(([k, v]) => (
                <div key={k} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '8px 10px' }}>
                  <div style={{ color: 'var(--text-3)', fontSize: 11 }}>{k}</div>
                  <div style={{ fontWeight: 600, marginTop: 2 }}>{v}</div>
                </div>
              ))}
            </div>
          )}
          {sub === 'clipboard' && (
            <div style={{ marginTop: 12 }}>
              <textarea className="input" rows={3} placeholder="粘贴要发到对端的文本"
                value={clipText} onChange={e => setClipText(e.target.value)}
                style={{ width: '100%', boxSizing: 'border-box' }} />
              <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                <button className="btn sm" onClick={() => {
                  void navigator.clipboard.readText().then(t => { setClipText(t); notify('已读取本机剪贴板') })
                    .catch(() => notify('读取剪贴板被拒绝，请手动粘贴'))
                }}>读取本机剪贴板</button>
                <button className="btn sm primary" disabled={!clipText || viewOnly} onClick={() => {
                  sendJson(clipboardPush(clipText))
                  notify('正在同步到对端剪贴板…')
                }}>发送到对端</button>
                <button className="btn sm" onClick={() => {
                  sendJson(clipboardPull())
                  notify('正在拉取对端剪贴板…')
                }}>拉取对端剪贴板</button>
              </div>
            </div>
          )}
          <button className="btn sm ghost" style={{ marginTop: 10 }} onClick={() => setOpen(false)}>
            <X size={13} /> 收起面板
          </button>
        </div>
      )}
    </div>
  )
}
