import { useEffect, useRef, useState } from 'react'
import {
  b64ToBytes, bytesToB64, clipboardPull, clipboardPush, codecFromAnnexB, adaptQuality,
  fileChunk, keyInput, mouseInput, qualityControl, wheelInput,
  FILE_CHUNK_BYTES, FILE_MAX_BYTES, QUALITY_DEFAULT, QUALITY_STEPS,
} from '../core/desktopSession'

/**
 * 随身桌面桌面主控会话画面（v0.1.616，617 优化）：Rust 帧通道经
 * desktop-frame 事件推 H.264 Annex B 帧，WebCodecs 硬解到 canvas；
 * 鼠标/滚轮/键盘（含组合键）映射输入 JSON 经 remote_desktop_input
 * 密封回传。617：解码队列积压丢 delta 帧保流畅、ping 测 RTT、按
 * fps/队列自适应画质档位下发对端编码器、剪贴板双向同步、文件分片
 * 发送（对端落 ~/Downloads/AI魔方随身桌面）。仅观看不发输入/文件/剪贴板写。
 */
interface FrameEvent { key: boolean; ptsMs: number; dataB64: string }
interface SessionEvent { type?: string; state?: string; message?: string; t?: number; text?: string; name?: string; ok?: boolean }

async function invokeCmd(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string, a?: Record<string, unknown>) => Promise<unknown> } }
  if (!w.__TAURI_INTERNALS__?.invoke) throw new Error('非桌面端环境')
  return w.__TAURI_INTERNALS__.invoke(cmd, args)
}

export function DesktopSessionView({ viewOnly, onEnded, notify }: {
  viewOnly: boolean
  onEnded: (msg: string) => void
  notify: (m: string) => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [status, setStatus] = useState('正在等待画面…')
  const [fps, setFps] = useState(0)
  const [rtt, setRtt] = useState(0)
  const [quality, setQuality] = useState(QUALITY_DEFAULT)
  const [sending, setSending] = useState('')
  const [hideCursor, setHideCursor] = useState(false)
  const viewOnlyRef = useRef(viewOnly)
  viewOnlyRef.current = viewOnly
  const endedRef = useRef(onEnded)
  endedRef.current = onEnded
  const notifyRef = useRef(notify)
  notifyRef.current = notify
  const qualityRef = useRef(QUALITY_DEFAULT)
  const rttRef = useRef(0)
  const sendRaw = (json: string) => { void invokeCmd('remote_desktop_input', { json }).catch(() => {}) }
  const sendRawRef = useRef(sendRaw)
  sendRawRef.current = sendRaw

  useEffect(() => {
    let disposed = false
    let decoder: VideoDecoder | null = null
    let configured = false
    let frames = 0
    let lastFps = 0
    let stableTicks = 0
    const unlisteners: Array<() => void> = []

    const setupDecoder = (codec: string) => {
      decoder?.close()
      decoder = new VideoDecoder({
        output: frame => {
          const canvas = canvasRef.current
          if (canvas) {
            if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
              canvas.width = frame.displayWidth
              canvas.height = frame.displayHeight
            }
            canvas.getContext('2d')?.drawImage(frame, 0, 0)
          }
          frame.close()
          frames++
        },
        error: e => {
          if (disposed) return
          configured = false
          setStatus(`解码出错：${e.message}，等下一个关键帧自愈`)
          sendRawRef.current(JSON.stringify({ type: 'control', action: 'request-keyframe' }))
        },
      })
      decoder.configure({ codec, optimizeForLatency: true })
      configured = true
    }

    void (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event')
        unlisteners.push(await listen<FrameEvent>('desktop-frame', e => {
          if (disposed) return
          // 流畅优先：解码队列积压时丢 delta 帧（关键帧必收），不攒延迟
          if (configured && !e.payload.key && (decoder?.decodeQueueSize ?? 0) > 4) return
          const data = b64ToBytes(e.payload.dataB64)
          if (!configured) {
            if (!e.payload.key) return
            setupDecoder(codecFromAnnexB(data) ?? 'avc1.640028')
            setStatus(viewOnlyRef.current ? '已连接（仅观看）' : '已连接，可直接操作画面')
            sendRawRef.current(qualityControl(qualityRef.current))
          }
          try {
            decoder?.decode(new EncodedVideoChunk({
              type: e.payload.key ? 'key' : 'delta',
              timestamp: e.payload.ptsMs * 1000,
              data,
            }))
          } catch { /* 单帧坏了丢弃，关键帧自愈 */ }
        }))
        unlisteners.push(await listen<SessionEvent>('desktop-session', e => {
          if (disposed) return
          const p = e.payload
          if (p.state === 'ended') endedRef.current(p.message ?? '连接已断开')
          else if (p.type === 'pong' && typeof p.t === 'number') { const r = Math.max(0, Date.now() - p.t); rttRef.current = r; setRtt(r) }
          else if (p.type === 'clipboard' && typeof p.text === 'string') {
            void navigator.clipboard.writeText(p.text)
              .then(() => notifyRef.current('对端剪贴板已同步到本机'))
              .catch(() => notifyRef.current('对端剪贴板已收到，但写入本机失败'))
          } else if (p.type === 'clipboard-ack') notifyRef.current(p.ok ? '剪贴板已同步到对端' : '剪贴板同步到对端失败')
          else if (p.type === 'file-ack') {
            setSending('')
            notifyRef.current(p.ok ? `文件已送达对端下载目录：${p.name ?? ''}` : `文件发送失败：${p.message ?? '对端拒收'}`)
          }
        }))
      } catch (err) {
        if (!disposed) setStatus(`会话事件监听失败：${err instanceof Error ? err.message : String(err)}`)
      }
    })()
    const fpsTimer = setInterval(() => {
      lastFps = frames; setFps(frames); frames = 0
      window.dispatchEvent(new CustomEvent('acm-desktop-stats', { detail: { fps: lastFps, rttMs: rttRef.current } }))
    }, 1000)
    const pingTimer = setInterval(() => {
      sendRawRef.current(JSON.stringify({ type: 'ping', t: Date.now() }))
    }, 3000)
    // 画质自适应：每 3 秒评估，连续两次建议同方向才调档防抖动
    const adaptTimer = setInterval(() => {
      if (!configured) return
      const next = adaptQuality(qualityRef.current, lastFps, decoder?.decodeQueueSize ?? 0)
      if (next === qualityRef.current) { stableTicks = 0; return }
      stableTicks++
      if (stableTicks < 2) return
      stableTicks = 0
      qualityRef.current = next
      setQuality(next)
      sendRawRef.current(qualityControl(next))
    }, 3000)
    return () => {
      disposed = true
      clearInterval(fpsTimer)
      clearInterval(pingTimer)
      clearInterval(adaptTimer)
      unlisteners.forEach(u => u())
      try { decoder?.close() } catch { /* 已关 */ }
    }
  }, [])

  const send = (json: string) => {
    if (viewOnlyRef.current) return
    sendRaw(json)
  }
  const pos = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect()
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }
  }
  let lastMove = 0
  let pendingMove: string | null = null
  let moveRaf = 0

  useEffect(() => {
    const onCursor = (e: Event) => setHideCursor(!!(e as CustomEvent).detail?.hide)
    const onKeyboard = () => canvasRef.current?.focus()
    const onLock = () => { void canvasRef.current?.requestPointerLock?.() }
    window.addEventListener('acm-desktop-cursor', onCursor)
    window.addEventListener('acm-desktop-keyboard', onKeyboard)
    window.addEventListener('acm-desktop-pointer-lock', onLock)
    return () => {
      window.removeEventListener('acm-desktop-cursor', onCursor)
      window.removeEventListener('acm-desktop-keyboard', onKeyboard)
      window.removeEventListener('acm-desktop-pointer-lock', onLock)
    }
  }, [])

  const sendFile = async (file: File) => {
    if (viewOnly) { notify('仅观看模式不能发文件'); return }
    if (file.size > FILE_MAX_BYTES) { notify(`文件超过 ${FILE_MAX_BYTES / 1024 / 1024}MB 上限`); return }
    const buf = new Uint8Array(await file.arrayBuffer())
    const total = Math.max(1, Math.ceil(buf.length / FILE_CHUNK_BYTES))
    for (let seq = 0; seq < total; seq++) {
      const chunk = buf.subarray(seq * FILE_CHUNK_BYTES, (seq + 1) * FILE_CHUNK_BYTES)
      sendRaw(fileChunk(file.name, file.size, seq, total, bytesToB64(chunk)))
      setSending(`发送 ${file.name} ${seq + 1}/${total}`)
      // 让出事件循环，避免大文件堵住画面解码
      await new Promise(r => setTimeout(r, 0))
    }
    setSending(`等待对端确认 ${file.name}…`)
  }

  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8, fontSize: 12.5, color: 'var(--text-3)', flexWrap: 'wrap' }}>
        <span style={{ width: 8, height: 8, borderRadius: 4, background: '#16a34a', display: 'inline-block' }} />
        <span>{status}</span>
        {fps > 0 && <span>{fps} fps</span>}
        {rtt > 0 && <span>延迟 {rtt}ms</span>}
        <span>画质 {QUALITY_STEPS[quality].name}（自适应）</span>
        {sending && <span>{sending}</span>}
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <button className="btn sm" disabled={viewOnly} onClick={() => {
            void navigator.clipboard.readText()
              .then(text => { if (text) { send(clipboardPush(text)); notify('正在同步剪贴板到对端…') } else notify('本机剪贴板是空的') })
              .catch(() => notify('读本机剪贴板失败'))
          }}>剪贴板→对端</button>
          <button className="btn sm" onClick={() => sendRaw(clipboardPull())}>对端剪贴板→本机</button>
          <button className="btn sm" disabled={viewOnly} onClick={() => fileRef.current?.click()}>发送文件</button>
        </span>
        <input ref={fileRef} type="file" style={{ display: 'none' }}
          onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void sendFile(f) }} />
      </div>
      <canvas
        ref={canvasRef}
        tabIndex={0}
        width={1280}
        height={800}
        style={{
          width: '100%', aspectRatio: '16/10', background: '#0b0d14', borderRadius: 14,
          border: '1px solid var(--border)', outline: 'none', cursor: hideCursor ? 'none' : viewOnly ? 'default' : 'crosshair',
        }}
        onMouseMove={e => {
          const p = pos(e)
          pendingMove = mouseInput('move', p.x, p.y)
          const now = Date.now()
          if (now - lastMove < 16) {
            if (!moveRaf) moveRaf = requestAnimationFrame(() => {
              moveRaf = 0
              if (pendingMove) { send(pendingMove); pendingMove = null; lastMove = Date.now() }
            })
            return
          }
          lastMove = now
          send(pendingMove)
          pendingMove = null
        }}
        onMouseDown={e => { const p = pos(e); send(mouseInput('down', p.x, p.y, e.button === 2 ? 'right' : 'left')) }}
        onMouseUp={e => { const p = pos(e); send(mouseInput('up', p.x, p.y, e.button === 2 ? 'right' : 'left')) }}
        onContextMenu={e => e.preventDefault()}
        onWheel={e => {
          const p = pos(e)
          send(wheelInput(p.x, p.y, e.deltaX, e.deltaY))
        }}
        onKeyDown={e => {
          const json = keyInput(e.key, { meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey })
          if (json) { e.preventDefault(); send(json) }
        }}
      />
    </div>
  )
}
