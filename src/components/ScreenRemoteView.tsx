// 屏幕远程 · 手机端（v0.1.546）：在 543 远程模式里打开 Mac 的实时画面并
// 控制它（打开任意应用）。画面渲染与触控在原生插件层（MediaCodec +
// SurfaceView），本组件只管：会话建立、HUD（通道/延迟/帧率/分辨率）、
// 工具栏（触控/鼠标模式、键盘、断开）与各种如实的状态（中转拒绝、
// Mac 未开屏幕远程、没录屏权限、不可达）——不假装、不降级。
import { useCallback, useEffect, useRef, useState } from 'react'
import { Hand, Keyboard, MonitorSmartphone, MousePointer2, X } from 'lucide-react'
import type { RemoteProbe } from '../core/remoteClient'
import {
  closeScreenSession, openScreenSession, ScreenRemoteNative,
  type ScreenStatsEvent,
} from '../core/screenRemote'

type Phase = 'idle' | 'connecting' | 'live' | 'error' | 'refused'

const CHANNEL_LABEL = { lan: '局域网直连', tailscale: 'Tailscale 直连' } as const

export function ScreenRemoteView({ probe }: { probe: RemoteProbe | null }) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [message, setMessage] = useState('')
  const [channel, setChannel] = useState<'lan' | 'tailscale'>('lan')
  const [control, setControl] = useState(true)
  const [mode, setMode] = useState<'touch' | 'mouse'>('touch')
  const [kbOpen, setKbOpen] = useState(false)
  const [kbText, setKbText] = useState('')
  const [stats, setStats] = useState<ScreenStatsEvent | null>(null)
  const [dims, setDims] = useState<{ w: number; h: number }>({ w: 1920, h: 1080 })
  const areaRef = useRef<HTMLDivElement | null>(null)
  const phaseRef = useRef<Phase>('idle')
  phaseRef.current = phase

  const showSurface = useCallback(() => {
    const el = areaRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    if (r.width < 10 || r.height < 10) return
    // v0.1.558：show 失败不许静默（原生层异常此前会闪退、JS 层又吞掉错误，
    // 用户只看到回桌面）——插件 reject 时落人话错误页；布局期定位失败
    // 原生层另经 screenState 事件回错误，双路都到错误页、绝不白屏假死。
    void ScreenRemoteNative.show({ x: r.left, y: r.top, width: r.width, height: r.height }).catch((e: unknown) => {
      if (phaseRef.current === 'live' || phaseRef.current === 'connecting') {
        setPhase('error')
        setMessage(`画面层打开失败：${e instanceof Error ? e.message : String(e)}`)
      }
    })
  }, [])

  // 原生层状态/统计监听（挂载一次）
  useEffect(() => {
    let dead = false
    const handles: Array<{ remove: () => Promise<void> }> = []
    void (async () => {
      try {
        handles.push(await ScreenRemoteNative.addListener('screenState', e => {
          if (dead) return
          if (e.state === 'live') { setPhase('live'); showSurface() }
          if (e.state === 'error') {
            setPhase('error')
            setMessage(e.message || '画面连接出错')
            void ScreenRemoteNative.hide().catch(() => {})
          }
          if (e.state === 'closed') {
            if (phaseRef.current === 'live' || phaseRef.current === 'connecting') {
              setPhase('idle')
              setMessage('连接已断开（Mac 那边的工作不会停，任务照常跑）')
            }
            void ScreenRemoteNative.hide().catch(() => {})
          }
        }))
        handles.push(await ScreenRemoteNative.addListener('screenStats', e => { if (!dead) setStats(e) }))
      } catch { /* 非原生环境无此插件，界面保持 idle */ }
    })()
    return () => {
      dead = true
      for (const h of handles) void h.remove().catch(() => {})
      void closeScreenSession()
    }
  }, [showSurface])

  // 滚动/尺寸变化时把原生画面层重新对齐到占位区
  useEffect(() => {
    if (phase !== 'live' && phase !== 'connecting') return
    let timer = 0
    const realign = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(showSurface, 120)
    }
    window.addEventListener('resize', realign)
    window.addEventListener('scroll', realign, true)
    showSurface()
    return () => {
      window.removeEventListener('resize', realign)
      window.removeEventListener('scroll', realign, true)
      window.clearTimeout(timer)
    }
  }, [phase, showSurface])

  const open = useCallback(async (preferred?: 'lan' | 'tailscale') => {
    setPhase('connecting')
    setMessage('')
    setStats(null)
    const r = await openScreenSession(preferred)
    if (r.kind === 'started') {
      setChannel(r.channel)
      setControl(r.control)
      if (r.width > 0 && r.height > 0) setDims({ w: r.width, h: r.height })
      // 保持 connecting，等原生层解码出首帧后经 screenState 转 live
      showSurface()
    } else if (r.kind === 'relay-refused') {
      setPhase('refused')
      setMessage(r.message)
    } else {
      setPhase('error')
      setMessage(r.message)
    }
  }, [showSurface])

  const close = useCallback(async () => {
    await closeScreenSession()
    setPhase('idle')
    setStats(null)
    setKbOpen(false)
    setMessage('已断开。Mac 那边的工作不会停，任务照常跑；重新连上就能接着看画面。')
  }, [])

  const switchMode = (m: 'touch' | 'mouse') => {
    setMode(m)
    void ScreenRemoteNative.setMode({ mode: m }).catch(() => {})
  }

  const sendKbText = () => {
    const t = kbText
    if (!t) return
    setKbText('')
    void ScreenRemoteNative.sendText({ text: t }).catch(() => {})
  }

  const active = phase === 'live' || phase === 'connecting'

  return (
    <div className="aw-card">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <MonitorSmartphone size={16} />
        <b>屏幕远程</b>
        <span className="aw-note">在手机上看 Mac 的完整画面并操作它（能打开 Mac 上的任何应用）</span>
        {!control && active && <span className="aw-note" style={{ fontWeight: 600 }}>仅观看（Mac 上设的）</span>}
        <span style={{ marginLeft: 'auto' }}>
          {!active && (
            <button className="btn sm primary" onClick={() => void open()}>打开 Mac 画面</button>
          )}
          {active && (
            <button className="btn sm danger" onClick={() => void close()}><X size={13} /> 断开</button>
          )}
        </span>
      </div>

      {probe?.channel === 'relay' && phase === 'idle' && (
        <div className="aw-note" style={{ marginTop: 6 }}>
          现在走的是自建中转——它带不动视频流，看画面要走局域网或 Tailscale 直连（点「打开 Mac 画面」会看到具体提示）。
        </div>
      )}

      {(active || phase === 'error' || phase === 'refused') && (
        <div
          ref={areaRef}
          style={{
            marginTop: 8, width: '100%', aspectRatio: `${dims.w} / ${dims.h}`,
            background: '#101014', borderRadius: 12, overflow: 'hidden',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: '#cfd3dc', fontSize: 13, textAlign: 'center', padding: 12, boxSizing: 'border-box',
          }}
        >
          {phase === 'connecting' && <span>正在连接 Mac 的画面…</span>}
          {phase === 'error' && <span>{message}</span>}
          {phase === 'refused' && <span>{message}</span>}
        </div>
      )}

      {phase === 'live' && (
        <div className="aw-note" style={{ marginTop: 6 }} data-testid="screen-hud">
          {CHANNEL_LABEL[channel]}
          {stats
            ? ` · ${stats.rttMs}ms · ${stats.width}×${stats.height} · ${stats.fps} FPS · ${(stats.bitrateKbps / 1000).toFixed(1)} Mbps`
            : ' · 正在测速…'}
        </div>
      )}

      {phase === 'live' && control && (
        <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button className={`btn sm${mode === 'touch' ? ' primary' : ''}`} onClick={() => switchMode('touch')}>
            <Hand size={13} /> 触控模式
          </button>
          <button className={`btn sm${mode === 'mouse' ? ' primary' : ''}`} onClick={() => switchMode('mouse')}>
            <MousePointer2 size={13} /> 鼠标模式
          </button>
          <button className={`btn sm${kbOpen ? ' primary' : ''}`} onClick={() => setKbOpen(v => !v)}>
            <Keyboard size={13} /> 键盘
          </button>
          <span className="aw-note">{mode === 'touch' ? '手指点哪儿就点哪儿，拖动即拖拽' : '手指滑动移动光标，点按即点击'}</span>
        </div>
      )}

      {phase === 'live' && control && kbOpen && (
        <div style={{ marginTop: 8 }}>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              value={kbText} onChange={e => setKbText(e.target.value)}
              placeholder="输入要打到 Mac 上的文字…"
              onKeyDown={e => { if (e.key === 'Enter') sendKbText() }}
              style={{ flex: 1, minWidth: 0 }}
            />
            <button className="btn sm primary" disabled={!kbText} onClick={sendKbText}>发送</button>
          </div>
          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
            {[
              ['回车', 'return'], ['退格', 'backspace'], ['Esc', 'escape'], ['Tab', 'tab'], ['空格', 'space'],
            ].map(([label, key]) => (
              <button key={key} className="btn sm" onClick={() => void ScreenRemoteNative.sendKey({ key }).catch(() => {})}>{label}</button>
            ))}
          </div>
        </div>
      )}

      {phase === 'refused' && (
        <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
          <button className="btn sm primary" onClick={() => void open('tailscale')}>改用 Tailscale</button>
          <button className="btn sm" onClick={() => void open('lan')}>改用局域网</button>
        </div>
      )}
      {phase === 'error' && (
        <div style={{ marginTop: 8 }}>
          <button className="btn sm" onClick={() => void open()}>重试</button>
        </div>
      )}
      {phase === 'idle' && message && <div className="aw-note" style={{ marginTop: 6 }}>{message}</div>}
      {phase === 'idle' && !message && (
        <div className="aw-note" style={{ marginTop: 6 }}>需要 Mac 上先打开：Agent 工作台 → 设置 → 远程访问 → 屏幕远程。</div>
      )}
    </div>
  )
}
