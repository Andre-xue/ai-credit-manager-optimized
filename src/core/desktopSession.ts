/**
 * 随身桌面桌面主控会话（v0.1.616）：帧解码参数、输入映射与 ID 信令寻址。
 * 帧通道本体在 Rust（remote_desktop_connect，AES-GCM 密封、密码握手），
 * 前端只管 WebCodecs 解码渲染与键鼠事件映射；信令走自有服务
 * cube.xandr.asia 的 /desktop/register|lookup，查不到回落局域网 UDP 发现
 * （Rust remote_desktop_discover），两条路都如实报错、不假装连上。
 */
import { ACCOUNT_DEFAULT_BASE } from './accountServer'

/** 从 Annex B 关键帧里找 SPS（NAL type 7）拼 WebCodecs codec 串 avc1.PPCCLL */
export function codecFromAnnexB(data: Uint8Array): string | null {
  for (let i = 0; i + 4 < data.length; i++) {
    const isStart = data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0 && data[i + 3] === 1
    const isStart3 = data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1
    const nalAt = isStart ? i + 4 : isStart3 ? i + 3 : -1
    if (nalAt < 0 || nalAt + 3 >= data.length) continue
    if ((data[nalAt] & 0x1f) !== 7) continue
    const hex = (b: number) => b.toString(16).padStart(2, '0').toUpperCase()
    return `avc1.${hex(data[nalAt + 1])}${hex(data[nalAt + 2])}${hex(data[nalAt + 3])}`
  }
  return null
}

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

// ---------- 输入映射（口径同 acm-screencast inject） ----------
export function mouseInput(action: 'move' | 'down' | 'up' | 'click', x: number, y: number, button: 'left' | 'right' = 'left'): string {
  return JSON.stringify({
    type: 'input', kind: 'mouse', action,
    x: Math.min(Math.max(x, 0), 1), y: Math.min(Math.max(y, 0), 1), button,
  })
}

const SPECIAL_KEYS: Record<string, string> = {
  Enter: 'return', Tab: 'tab', Escape: 'escape', Backspace: 'backspace',
  Delete: 'forwarddelete', ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
  ' ': 'space', Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown',
  CapsLock: 'capslock',
  F1: 'f1', F2: 'f2', F3: 'f3', F4: 'f4', F5: 'f5', F6: 'f6',
  F7: 'f7', F8: 'f8', F9: 'f9', F10: 'f10', F11: 'f11', F12: 'f12',
}

export interface KeyMods { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean }

/**
 * 键盘事件 → 输入 JSON（v0.1.617 组合键）：带 Cmd/Ctrl/Alt 时走 key+mods
 * （对端按虚拟键码+修饰标志注入，Cmd+C/V/Tab 等真组合）；无修饰特殊键走
 * key、单字符走 text（Unicode 注入）。纯修饰键本身返回 null。
 */
export function keyInput(key: string, mods: KeyMods = {}): string | null {
  if (['Meta', 'Control', 'Alt', 'Shift'].includes(key)) return null
  const modList = [
    mods.meta ? 'cmd' : '', mods.ctrl ? 'ctrl' : '', mods.alt ? 'alt' : '', mods.shift ? 'shift' : '',
  ].filter(Boolean)
  const special = SPECIAL_KEYS[key]
  if (special) return JSON.stringify({ type: 'input', kind: 'key', key: special, ...(modList.length ? { mods: modList } : {}) })
  if (key.length === 1) {
    if (modList.some(m => m !== 'shift')) {
      return JSON.stringify({ type: 'input', kind: 'key', key: key.toLowerCase(), mods: modList })
    }
    return JSON.stringify({ type: 'input', kind: 'text', text: key })
  }
  return null
}

/** 滚轮输入（v0.1.617）：delta 钳制防触控板惯性刷爆通道 */
export function wheelInput(x: number, y: number, deltaX: number, deltaY: number): string {
  const clamp = (v: number) => Math.min(Math.max(Math.round(v), -600), 600)
  return JSON.stringify({
    type: 'input', kind: 'wheel',
    x: Math.min(Math.max(x, 0), 1), y: Math.min(Math.max(y, 0), 1),
    dx: clamp(deltaX), dy: clamp(deltaY),
  })
}

// ---------- 画质自适应（v0.1.617） ----------
export interface QualityStep { name: string; fps: number; bitrate: number }
export const QUALITY_STEPS: QualityStep[] = [
  { name: '流畅', fps: 15, bitrate: 1_500_000 },
  { name: '均衡', fps: 24, bitrate: 3_500_000 },
  { name: '清晰', fps: 30, bitrate: 6_000_000 },
  { name: '高清', fps: 45, bitrate: 10_000_000 },
]
export const QUALITY_DEFAULT = 2

/** 按实测 fps/解码队列决定升降档：队列积压或帧率远低目标降档，余量充足升档 */
export function adaptQuality(step: number, fps: number, queue: number): number {
  const cur = QUALITY_STEPS[step]
  if (!cur) return QUALITY_DEFAULT
  if (queue > 4 || (fps > 0 && fps < cur.fps * 0.55)) return Math.max(0, step - 1)
  if (queue <= 1 && fps >= cur.fps * 0.9 && step < QUALITY_STEPS.length - 1) return step + 1
  return step
}

export function qualityControl(step: number): string {
  const q = QUALITY_STEPS[Math.min(Math.max(step, 0), QUALITY_STEPS.length - 1)]
  return JSON.stringify({ type: 'control', action: 'set-quality', fps: q.fps, bitrate: q.bitrate })
}

// ---------- 剪贴板 / 文件（v0.1.617，走同一密封通道） ----------
export const FILE_CHUNK_BYTES = 256 * 1024
export const FILE_MAX_BYTES = 50 * 1024 * 1024

export function clipboardPush(text: string): string {
  return JSON.stringify({ type: 'clipboard', text: text.slice(0, 200_000) })
}
export function clipboardPull(): string {
  return JSON.stringify({ type: 'clipboard-get' })
}
export function fileChunk(name: string, size: number, seq: number, total: number, dataB64: string): string {
  return JSON.stringify({ type: 'file', name, size, seq, total, dataB64 })
}
export function bytesToB64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(bin)
}

// ---------- ID 信令（cube.xandr.asia 自有服务） ----------
export function parseSignalingAddr(v: unknown): string | null {
  if (!v || typeof v !== 'object') return null
  const addr = (v as Record<string, unknown>).addr
  if (typeof addr !== 'string') return null
  return /^\d{1,3}(\.\d{1,3}){3}:\d{2,5}$/.test(addr.trim()) ? addr.trim() : null
}

async function signalingFetch(path: string, init?: RequestInit): Promise<unknown> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 3500)
  try {
    const res = await fetch(`${ACCOUNT_DEFAULT_BASE}${path}`, { ...init, signal: ctrl.signal })
    if (!res.ok) return null
    return await res.json().catch(() => null)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** 把本机 ID → 局域网地址登记到信令服务（best-effort，失败不影响局域网发现） */
export async function registerDesktopSignaling(id: string, addr: string): Promise<boolean> {
  if (!/^\d{9}$/.test(id) || !parseSignalingAddr({ addr })) return false
  const r = await signalingFetch('/desktop/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, addr }),
  })
  return !!r && typeof r === 'object' && (r as Record<string, unknown>).ok === true
}

/** 按 ID 查信令服务拿对端地址；查不到返回 null（调用方回落局域网发现） */
export async function lookupDesktopSignaling(id: string): Promise<string | null> {
  const digits = id.replace(/\D/g, '')
  if (digits.length !== 9) return null
  return parseSignalingAddr(await signalingFetch(`/desktop/lookup?id=${digits}`))
}
