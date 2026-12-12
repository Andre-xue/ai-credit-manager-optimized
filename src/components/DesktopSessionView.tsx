import { useEffect, useRef, useState } from 'react'
import { b64ToBytes, codecFromAnnexB, keyInput, mouseInput } from '../core/desktopSession'

/**
 * 随身桌面桌面主控会话画面（v0.1.616）：Rust 帧通道经 desktop-frame 事件
 * 推 H.264 Annex B 帧，这里 WebCodecs 硬解到 canvas；鼠标/键盘事件映射成
 * 输入 JSON 经 remote_desktop_input 密封回传对端注入。仅观看时不发输入。
 */
interface FrameEvent { key: boolean; ptsMs: number; dataB64: string }
interface SessionEvent { type?: string; state?: string; message?: string }

async function invokeCmd(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (c: string, a?: Record<string, unknown>) => Promise<unknown> } }
  if (!w.__TAURI_INTERNALS__?.invoke) throw new Error('非桌面端环境')
  return w.__TAURI_INTERNALS__.invoke(cmd, args)
}

export function DesktopSessionView({ viewOnly, onEnded }: { viewOnly: boolean; onEnded: (msg: string) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [status, setStatus] = useState('正在等待画面…')
  const [fps, setFps] = useState(0)
  const viewOnlyRef = useRef(viewOnly)
  viewOnlyRef.current = viewOnly
  const endedRef = useRef(onEnded)
  endedRef.current = onEnded

  useEffect(() => {
    let disposed = false
    let decoder: VideoDecoder | null = null
    let configured = false
    let frames = 0
    let fpsTimer: ReturnType<typeof setInterval> | null = null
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
        error: e => { if (!disposed) setStatus(`解码出错：${e.message}，等下一个关键帧自愈`) },
      })
      decoder.configure({ codec, optimizeForLatency: true })
      configured = true
    }

    void (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event')
        unlisteners.push(await listen<FrameEvent>('desktop-frame', e => {
          if (disposed) return
          const data = b64ToBytes(e.payload.dataB64)
          if (!configured) {
            if (!e.payload.key) return // 等关键帧再配解码器
            setupDecoder(codecFromAnnexB(data) ?? 'avc1.640028')
            setStatus(viewOnlyRef.current ? '已连接（仅观看）' : '已连接，可直接操作画面')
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
          if (e.payload.state === 'ended') endedRef.current(e.payload.message ?? '连接已断开')
        }))
      } catch (err) {
        if (!disposed) setStatus(`会话事件监听失败：${err instanceof Error ? err.message : String(err)}`)
      }
    })()
    fpsTimer = setInterval(() => { setFps(frames); frames = 0 }, 1000)
    return () => {
      disposed = true
      if (fpsTimer) clearInterval(fpsTimer)
      unlisteners.forEach(u => u())
      try { decoder?.close() } catch { /* 已关 */ }
    }
  }, [])

  const send = (json: string) => {
    if (viewOnlyRef.current) return
    void invokeCmd('remote_desktop_input', { json }).catch(() => {})
  }
  const pos = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect()
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }
  }
  let lastMove = 0

  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8, fontSize: 12.5, color: 'var(--text-3)' }}>
        <span style={{ width: 8, height: 8, borderRadius: 4, background: '#16a34a', display: 'inline-block' }} />
        <span>{status}</span>
        {fps > 0 && <span>{fps} fps</span>}
        {!viewOnly && <span>点画面后键盘输入直达对端</span>}
      </div>
      <canvas
        ref={canvasRef}
        tabIndex={0}
        width={1280}
        height={800}
        style={{
          width: '100%', aspectRatio: '16/10', background: '#0b0d14', borderRadius: 14,
          border: '1px solid var(--border)', outline: 'none', cursor: viewOnly ? 'default' : 'crosshair',
        }}
        onMouseMove={e => {
          const now = Date.now()
          if (now - lastMove < 33) return
          lastMove = now
          const p = pos(e)
          send(mouseInput('move', p.x, p.y))
        }}
        onMouseDown={e => { const p = pos(e); send(mouseInput('down', p.x, p.y, e.button === 2 ? 'right' : 'left')) }}
        onMouseUp={e => { const p = pos(e); send(mouseInput('up', p.x, p.y, e.button === 2 ? 'right' : 'left')) }}
        onContextMenu={e => e.preventDefault()}
        onKeyDown={e => {
          const json = keyInput(e.key)
          if (json) { e.preventDefault(); send(json) }
        }}
      />
    </div>
  )
}
