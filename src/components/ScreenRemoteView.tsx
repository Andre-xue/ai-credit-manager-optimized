// 屏幕远程 · 手机端（v0.1.546）：在 543 远程模式里打开 Mac 的实时画面并
// 控制它（打开任意应用）。画面渲染与触控在原生插件层（MediaCodec +
// TextureView），本组件只管：会话建立、HUD（通道/延迟/帧率/分辨率）、
// 工具栏（触控/鼠标模式、键盘、断开）与各种如实的状态（中转拒绝、
// Mac 未开屏幕远程、没录屏权限、不可达）——不假装、不降级。
//
// v0.1.568 二期：横屏全屏 + 双指缩放。
// - 全屏状态机在 core/screenZoom（off/manual/auto 纯函数）：点原生层画面
//   右下角 ⛶（screenChrome 事件）手动进入；物理旋转到横屏且「横过来自动
//   全屏」开着时自动进入、转回竖屏自动退出。进全屏后底栏退场（经
//   emitScreenFullscreen 通知 App 壳）、安卓返回键先退全屏（浮层登记）。
// - 缩放手势与坐标逆变换全在原生层（双指永远本地缩放；控制模式单指照常
//   发 Mac），本组件只收 screenZoom 倍率事件显示「复位缩放」入口；退出
//   全屏回卡片时调原生 resetZoom 复位 100%（不留放大态死状态）。
// - 全屏工具条只放真能用的键：键盘（复用既有键盘面板）、退出横屏、断开。
//   预览里的「画质」键本版不放：画质在 Mac 助手启动时定死、无运行时切换
//   通道，放了就是假入口（画质打磨另版再议）。
// v0.1.578：横屏画面铺满全屏高度——旧布局工具条在画面上方占高，fitRect
// 被剩余高度卡住导致画面缩成中间一条。工具条改原生悬浮条（setFsChrome
// 同步文案、screenChrome 回传点击），键盘面板打开时才在底部占位。
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Hand, Keyboard, MonitorSmartphone, MousePointer2, RotateCcw, X } from 'lucide-react'
import type { RemoteProbe } from '../core/remoteClient'
import {
  closeScreenSession, emitScreenFullscreen, openScreenSession, ScreenRemoteNative,
  type ScreenStatsEvent,
} from '../core/screenRemote'
import {
  fitRect, loadAutoFullscreenPref, nextScreenFs, orientationRequest,
  type ScreenFsMode,
} from '../core/screenZoom'
import { useOverlayRegistration } from '../core/navBack'

type Phase = 'idle' | 'connecting' | 'live' | 'error' | 'refused'

const CHANNEL_LABEL = { lan: '局域网直连', tailscale: 'Tailscale 直连' } as const

export function ScreenRemoteView({ probe, autoOpen = false, embedded = false }: { probe: RemoteProbe | null; autoOpen?: boolean; embedded?: boolean }) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [message, setMessage] = useState('')
  const [channel, setChannel] = useState<'lan' | 'tailscale'>('lan')
  const [control, setControl] = useState(true)
  const [mode, setMode] = useState<'touch' | 'mouse'>('touch')
  const [kbOpen, setKbOpen] = useState(false)
  const [kbText, setKbText] = useState('')
  const [stats, setStats] = useState<ScreenStatsEvent | null>(null)
  const [dims, setDims] = useState<{ w: number; h: number }>({ w: 1920, h: 1080 })
  const [fsMode, setFsMode] = useState<ScreenFsMode>('off')
  const [zoomScale, setZoomScale] = useState(1)
  const [autoFs, setAutoFs] = useState<boolean>(() => loadAutoFullscreenPref())
  const [fsArea, setFsArea] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const areaRef = useRef<HTMLDivElement | null>(null)
  const fsWrapRef = useRef<HTMLDivElement | null>(null)
  const phaseRef = useRef<Phase>('idle')
  phaseRef.current = phase
  const fsRef = useRef<ScreenFsMode>('off')
  fsRef.current = fsMode
  const landscapeRef = useRef(false)
  const orientReqRef = useRef<string>('')
  const modeRef = useRef<'touch' | 'mouse'>('touch')
  modeRef.current = mode
  // 原生工具条事件在挂载期监听里回调 close/switchMode（两者在下方定义），经 ref 转交最新实现
  const closeRef = useRef<() => Promise<void>>(async () => {})
  const switchModeRef = useRef<(m: 'touch' | 'mouse') => void>(() => {})

  // autoEnabled 每次事件实时读本机偏好：用户刚在设置里关掉开关（本组件
  // 未重挂载）时，旋转不许再自动进全屏——不吃挂载时的旧快照。
  const fsOpts = useCallback(() => ({
    autoEnabled: loadAutoFullscreenPref(),
    live: phaseRef.current === 'live' || phaseRef.current === 'connecting',
  }), [])

  const showSurface = useCallback(() => {
    const el = areaRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    if (r.width < 10 || r.height < 10) return
    // v0.1.558：show 失败不许静默（原生层异常此前会闪退、JS 层又吞掉错误，
    // 用户只看到回桌面）——插件 reject 时落人话错误页；布局期定位失败
    // 原生层另经 screenState 事件回错误，双路都到错误页、绝不白屏假死。
    // v0.1.568：chrome=true 时原生层在画面右下角叠 ⛶ 全屏按钮（DOM 元素
    // 盖不住原生画面层，按钮只能长在原生层）；全屏中不叠（工具条里有退出）。
    void ScreenRemoteNative.show({
      x: r.left, y: r.top, width: r.width, height: r.height,
      chrome: phaseRef.current === 'live' && fsRef.current === 'off',
    }).catch((e: unknown) => {
      if (phaseRef.current === 'live' || phaseRef.current === 'connecting') {
        setPhase('error')
        setMessage(`画面层打开失败：${e instanceof Error ? e.message : String(e)}`)
      }
    })
  }, [])

  const exitFs = useCallback(() => {
    setFsMode(m => nextScreenFs(m, 'exit', fsOpts()))
  }, [fsOpts])

  const enterManual = useCallback(() => {
    setFsMode(m => nextScreenFs(m, 'enterManual', fsOpts()))
  }, [fsOpts])

  const resetZoomUi = useCallback(() => {
    setZoomScale(1)
    void ScreenRemoteNative.resetZoom().catch(() => { /* 非原生环境无此插件 */ })
  }, [])

  // 原生层状态/统计/缩放/全屏按钮监听（挂载一次）
  useEffect(() => {
    let dead = false
    const handles: Array<{ remove: () => Promise<void> }> = []
    void (async () => {
      try {
        handles.push(await ScreenRemoteNative.addListener('screenState', e => {
          if (dead) return
          if (e.state === 'live') {
            setPhase('live')
            showSurface()
            // 打开画面时手机已经横着 → 按自动全屏口径直接进 auto 全屏
            if (landscapeRef.current) setFsMode(m => nextScreenFs(m, 'rotatedLandscape', fsOpts()))
          }
          if (e.state === 'error') {
            setPhase('error')
            setMessage(e.message || '画面连接出错')
            setFsMode(m => nextScreenFs(m, 'sessionEnded', fsOpts()))
            void ScreenRemoteNative.hide().catch(() => {})
          }
          if (e.state === 'closed') {
            if (phaseRef.current === 'live' || phaseRef.current === 'connecting') {
              setPhase('idle')
              setMessage('连接已断开（Mac 那边的工作不会停，任务照常跑）')
            }
            setFsMode(m => nextScreenFs(m, 'sessionEnded', fsOpts()))
            void ScreenRemoteNative.hide().catch(() => {})
          }
        }))
        handles.push(await ScreenRemoteNative.addListener('screenStats', e => { if (!dead) setStats(e) }))
        handles.push(await ScreenRemoteNative.addListener('screenZoom', e => { if (!dead) setZoomScale(e.scale) }))
        handles.push(await ScreenRemoteNative.addListener('screenChrome', e => {
          if (dead) return
          // v0.1.578：横屏工具条长在原生层（悬浮覆盖画面顶部），点击经本事件回壳
          if (e.action === 'enterFullscreen') enterManual()
          else if (e.action === 'exitFullscreen') exitFs()
          else if (e.action === 'toggleKeyboard') setKbOpen(v => !v)
          else if (e.action === 'disconnect') void closeRef.current()
          else if (e.action === 'resetZoom') resetZoomUi()
          else if (e.action === 'toggleMode') switchModeRef.current(modeRef.current === 'touch' ? 'mouse' : 'touch')
        }))
      } catch { /* 非原生环境无此插件，界面保持 idle */ }
    })()
    return () => {
      dead = true
      for (const h of handles) void h.remove().catch(() => {})
      emitScreenFullscreen(false)
      void ScreenRemoteNative.setOrientation({ mode: 'default' }).catch(() => {})
      void closeScreenSession()
    }
  }, [showSurface, enterManual, fsOpts])

  // 滚动/尺寸/全屏形态变化时把原生画面层重新对齐到占位区
  useEffect(() => {
    if (phase !== 'live' && phase !== 'connecting') return
    let timer = 0
    const realign = () => {
      // 滚动中原生画面层跟不上 DOM 会重影：先藏，停稳 160ms 再对齐显示
      void ScreenRemoteNative.hide().catch(() => {})
      window.clearTimeout(timer)
      timer = window.setTimeout(showSurface, 160)
    }
    window.addEventListener('resize', realign)
    window.addEventListener('scroll', realign, true)
    showSurface()
    return () => {
      window.removeEventListener('resize', realign)
      window.removeEventListener('scroll', realign, true)
      window.clearTimeout(timer)
    }
  }, [phase, showSurface, fsMode, fsArea])

  // 全屏进出副作用：底栏退场/恢复；退出全屏回卡片时缩放复位 100%
  useEffect(() => {
    emitScreenFullscreen(fsMode !== 'off')
    if (fsMode === 'off') resetZoomUi()
  }, [fsMode, resetZoomUi])

  // 方向请求：全屏锁横屏；非全屏且自动全屏开着时放开跟随物理方向（等旋转）
  const active = phase === 'live' || phase === 'connecting'
  useEffect(() => {
    const req = orientationRequest(fsMode, active, autoFs)
    if (orientReqRef.current === req) return
    orientReqRef.current = req
    void ScreenRemoteNative.setOrientation({ mode: req }).catch(() => { /* 非原生环境无此插件 */ })
  }, [fsMode, active, autoFs])

  // 物理旋转监听：横过来自动进全屏、转回竖屏自动退出（仅 auto 态）
  useEffect(() => {
    const mq = window.matchMedia('(orientation: landscape)')
    landscapeRef.current = mq.matches
    const onChange = () => {
      landscapeRef.current = mq.matches
      setFsMode(m => nextScreenFs(m, mq.matches ? 'rotatedLandscape' : 'rotatedPortrait', fsOpts()))
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [fsOpts])

  useEffect(() => {
    const onKb = () => setKbOpen(v => !v)
    window.addEventListener('acm-desktop-keyboard', onKb)
    return () => window.removeEventListener('acm-desktop-keyboard', onKb)
  }, [])

  // 全屏时安卓返回键先退全屏（浮层登记表）
  useOverlayRegistration('screen-fullscreen', fsMode !== 'off', exitFs)

  // 全屏视频区尺寸测量（fitRect 定原生层矩形）
  useEffect(() => {
    if (fsMode === 'off') return
    const el = fsWrapRef.current
    if (!el) return
    const read = () => {
      const r = el.getBoundingClientRect()
      setFsArea(prev => (Math.abs(prev.w - r.width) > 1 || Math.abs(prev.h - r.height) > 1 ? { w: r.width, h: r.height } : prev))
    }
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [fsMode])

  const open = useCallback(async (preferred?: 'lan' | 'tailscale') => {
    setAutoFs(loadAutoFullscreenPref())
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

  const autoOpenedRef = useRef(false)
  useEffect(() => {
    if (!autoOpen || autoOpenedRef.current) return
    autoOpenedRef.current = true
    void open()
  }, [autoOpen, open])

  // 连接成功必须出画面：15 秒没首帧明示失败原因，不许黑卡假装已连接
  useEffect(() => {
    if (phase !== 'connecting') return
    const timer = window.setTimeout(() => {
      if (phaseRef.current !== 'connecting') return
      setPhase('error')
      setMessage('连接超时：15 秒没收到画面。确认 Mac 上远程访问与屏幕远程都开着、已给录屏权限，且手机与 Mac 同一局域网/Tailscale。')
      void closeScreenSession()
    }, 15000)
    return () => window.clearTimeout(timer)
  }, [phase])

  const close = useCallback(async () => {
    setFsMode(m => nextScreenFs(m, 'sessionEnded', fsOpts()))
    await closeScreenSession()
    setPhase('idle')
    setStats(null)
    setKbOpen(false)
    setMessage('已断开。Mac 那边的工作不会停，任务照常跑；重新连上就能接着看画面。')
  }, [fsOpts])

  const switchMode = (m: 'touch' | 'mouse') => {
    setMode(m)
    void ScreenRemoteNative.setMode({ mode: m }).catch(() => {})
  }
  closeRef.current = close
  switchModeRef.current = switchMode

  const sendKbText = () => {
    const t = kbText
    if (!t) return
    setKbText('')
    void ScreenRemoteNative.sendText({ text: t }).catch(() => {})
  }

  const statsText = stats
    ? `${stats.rttMs}ms · ${stats.width}×${stats.height} · ${stats.fps} FPS · ${(stats.bitrateKbps / 1000).toFixed(1)} Mbps`
    : '正在测速…'

  // v0.1.578：横屏工具条在原生层悬浮于画面顶部，文案/显隐随状态同步过去
  useEffect(() => {
    void ScreenRemoteNative.setFsChrome({
      visible: fsMode !== 'off',
      statsText: `${CHANNEL_LABEL[channel]} · ${statsText}${!control ? ' · 仅观看（Mac 上设的）' : ''}`,
      zoomScale, control, mode,
    }).catch(() => { /* 非原生环境无此插件 */ })
  }, [fsMode, channel, statsText, zoomScale, control, mode])

  const modeRow = phase === 'live' && control && (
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
      <span className="aw-note">{mode === 'touch' ? '手指点哪儿就点哪儿，拖动即拖拽' : '手指滑动移动光标，点按即点击'}；双指捏合放大画面</span>
    </div>
  )

  const kbPanel = phase === 'live' && control && kbOpen && (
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
  )

  // ---------- 横屏全屏布局 ----------
  // v0.1.578 根因修复：旧布局把工具条排在画面上方占高度，fitRect 被剩余
  // 高度卡住，Mac 画面只能缩成中间一条、左右大黑边。现在画面区铺满整个
  // 横屏（fitRect 按全屏高适配，黑边只出现在比例差处），工具条改原生层
  // 悬浮条覆盖画面顶部（DOM 盖不住原生画面层）；键盘面板打开时才在底部
  // 占位、画面临时让高，关掉即恢复铺满。全屏层经 Portal 挂到 body：
  // 工作台 .aw-wrap 带动画 transform，会成为 fixed 的包含块把全屏层困在
  // 内容区（顶部被吃掉一截），挂 body 后 inset:0 才真对齐视口。
  if (fsMode !== 'off') {
    const fit = fitRect(fsArea.w, fsArea.h, dims.w, dims.h)
    return createPortal(
      <div
        data-testid="screen-fs-root"
        style={{
          position: 'fixed', inset: 0, zIndex: 1300, background: '#000',
          display: 'flex', flexDirection: 'column', boxSizing: 'border-box',
        }}
      >
        <div
          ref={fsWrapRef}
          style={{
            flex: 1, minHeight: 0, display: 'flex',
            alignItems: 'center', justifyContent: 'center', background: '#000',
          }}
        >
          <div
            ref={areaRef}
            data-testid="screen-area"
            style={{
              width: Math.max(0, fit.w), height: Math.max(0, fit.h), background: '#101014',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              color: '#cfd3dc', fontSize: 13, textAlign: 'center', boxSizing: 'border-box',
            }}
          >
            {phase === 'connecting' && <span>正在连接 Mac 的画面…</span>}
          </div>
        </div>
        {kbOpen && (
          <div style={{ background: '#0b0b0f', padding: '0 8px 8px', boxSizing: 'border-box' }}>
            {modeRow}
            {kbPanel}
          </div>
        )}
      </div>,
      document.body,
    )
  }

  // ---------- 竖屏卡片布局 ----------
  return (
    <div className={embedded ? undefined : 'aw-card'} style={embedded ? { background: 'transparent' } : undefined}>
      {!embedded && (<div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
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
      </div>)}

      {probe?.channel === 'relay' && phase === 'idle' && (
        <div className="aw-note" style={{ marginTop: 6 }}>
          现在走的是自建中转——它带不动视频流，看画面要走局域网或 Tailscale 直连（点「打开 Mac 画面」会看到具体提示）。
        </div>
      )}

      {(active || phase === 'error' || phase === 'refused') && (
        <div
          ref={areaRef}
          data-testid="screen-area"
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
        <div className="aw-note" style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }} data-testid="screen-hud">
          <span>
            {CHANNEL_LABEL[channel]} · {statsText}
            {!control && ' · 双指捏合可放大看细节'}
          </span>
          {zoomScale !== 1 && (
            <button className="btn sm" style={{ marginLeft: 'auto' }} onClick={resetZoomUi}>
              <RotateCcw size={13} /> 复位缩放 {Math.round(zoomScale * 100)}%
            </button>
          )}
        </div>
      )}

      {modeRow}
      {kbPanel}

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
