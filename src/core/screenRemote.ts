// 屏幕远程 · 手机侧客户端（v0.1.546）：会话建立与原生播放/控制层桥接。
// 流程：通道门（中转直接拒绝、人话原因）→ 经 543 加密消息通道发
// screen.request 问 Mac 要会话（Mac 按真实状态决策）→ 把直连地址、设备
// 令牌与配对共享密钥交给原生插件（仅本机进程内传递），插件开长连接：
// MediaCodec 硬解 H.264 → SurfaceView 渲染，触摸/键盘经同一连接加密回传。
// 网页壳不参与逐帧数据（扛不住低延迟解码），只管 UI 与状态。
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { ScreenDiagEvent } from './screenDiag'
import {
  b64Encode, loadRemoteHost, hydrateRemoteHost, SCREEN_RELAY_REJECT_MESSAGE, unsealSharedKeyRaw,
  deviceProof, sha256Hex,
  type RemoteHostRecord,
} from './remoteAccess'
import { pingRemoteAddr, pingRemoteDetailed, probeRemoteHost, sendRemote, RemoteSendError, transportForHost, checkTlsMigration } from './remoteClient'

// ---------- 原生插件（本地包 acm-screen-remote，Kotlin 实现） ----------
export interface ScreenStateEvent { state: 'connecting' | 'live' | 'error' | 'closed'; message?: string }
export interface ScreenStatsEvent { fps: number; bitrateKbps: number; width: number; height: number; rttMs: number }
/** v0.1.568：原生层缩放倍率变化（双指手势/复位后回传，供壳显示「复位缩放」入口） */
export interface ScreenZoomEvent { scale: number }
/** v0.1.568：原生层画面右下角 ⛶ 按钮点击（DOM 被原生画面层覆盖、放不下按钮，故按钮在原生层）。
 * v0.1.578：横屏工具条同样长在原生层（悬浮在画面顶部，画面铺满全屏高度），
 * 退出/键盘/断开/复位缩放/触控鼠标切换都经本事件回壳执行。 */
export interface ScreenChromeEvent {
  action: 'enterFullscreen' | 'exitFullscreen' | 'toggleKeyboard' | 'disconnect' | 'resetZoom' | 'toggleMode'
}

export interface ScreenRemotePlugin {
  /** v0.1.631 插件探活：注册/响应是否正常，会话是否已建 */
  probe(): Promise<{ ok: boolean; sessionActive: boolean }>
  startSession(options: Record<string, unknown>): Promise<void>
  stopSession(): Promise<void>
  show(options: { x: number; y: number; width: number; height: number; chrome?: boolean }): Promise<void>
  hide(): Promise<void>
  setMode(options: { mode: 'touch' | 'mouse' }): Promise<void>
  sendText(options: { text: string }): Promise<void>
  sendKey(options: { key: string }): Promise<void>
  /** v0.1.617 工具面板通用 JSON 上行（剪贴板/文件/画质）+ 仅观看切换 */
  sendJson(options: { json: string }): Promise<void>
  setControlAllowed(options: { allowed: boolean }): Promise<void>
  /** v0.1.568：方向锁定/放开（landscape=锁横屏、user=跟随物理方向、default=不干预） */
  setOrientation(options: { mode: 'landscape' | 'user' | 'default' }): Promise<void>
  /** v0.1.568：缩放复位到 100% 适配 */
  resetZoom(): Promise<void>
  /** v0.1.578：横屏原生悬浮工具条的显隐与文案（统计行/缩放倍率/控制态/触控模式） */
  setFsChrome(options: {
    visible: boolean; statsText: string; zoomScale: number; control: boolean; mode: 'touch' | 'mouse'
  }): Promise<void>
  addListener(eventName: 'screenState', listenerFunc: (e: ScreenStateEvent) => void): Promise<PluginListenerHandle>
  addListener(eventName: 'screenStats', listenerFunc: (e: ScreenStatsEvent) => void): Promise<PluginListenerHandle>
  addListener(eventName: 'screenZoom', listenerFunc: (e: ScreenZoomEvent) => void): Promise<PluginListenerHandle>
  addListener(eventName: 'screenChrome', listenerFunc: (e: ScreenChromeEvent) => void): Promise<PluginListenerHandle>
  addListener(eventName: 'screenMessage', listenerFunc: (e: { json: string }) => void): Promise<PluginListenerHandle>
  addListener(eventName: 'screenDiag', listenerFunc: (e: ScreenDiagEvent) => void): Promise<PluginListenerHandle>
}

export const ScreenRemoteNative = registerPlugin<ScreenRemotePlugin>('ScreenRemote')

// ---------- 全屏时底栏退场（v0.1.568：ScreenRemoteView 发、App 壳收） ----------
export const SCREEN_FULLSCREEN_EVENT = 'acm-screen-fullscreen'

export function emitScreenFullscreen(active: boolean): void {
  try { window.dispatchEvent(new CustomEvent(SCREEN_FULLSCREEN_EVENT, { detail: { active } })) } catch { /* 非窗口环境忽略 */ }
}

// ---------- 通道门（纯函数，可测） ----------
export type ScreenChannel = 'lan' | 'tailscale' | 'relay'

/**
 * 屏幕通道门：中转明确拒绝（带不动视频流）；没探测到通道先探测；
 * 直连（局域网/Tailscale）才放行。绝不静默降级、绝不假装能连。
 */
export function screenChannelGate(channel: ScreenChannel | null): { ok: true; channel: 'lan' | 'tailscale' } | { ok: false; reason: string } {
  if (channel === 'relay') return { ok: false, reason: SCREEN_RELAY_REJECT_MESSAGE }
  if (channel === null) return { ok: false, reason: '暂时连不上 Mac（可能已睡眠或不在同一网络），派活可以先排队，看画面要等连上直连通道' }
  return { ok: true, channel }
}

// ---------- 会话建立 ----------
export type ScreenOpenStage =
  | 'check-plugin' | 'probe-channel' | 'request-session' | 'unseal-key' | 'start-native' | 'native-started'
export type ScreenOpenResult =
  | { kind: 'started'; channel: 'lan' | 'tailscale'; control: boolean; width: number; height: number }
  | { kind: 'relay-refused'; message: string; stage: ScreenOpenStage }
  | { kind: 'error'; message: string; stage: ScreenOpenStage }

export async function openScreenSession(
  preferred?: 'lan' | 'tailscale',
  onStage?: (stage: ScreenOpenStage) => void,
): Promise<ScreenOpenResult> {
  const stage = (st: ScreenOpenStage) => { try { onStage?.(st) } catch { /* 诊断回调不拖连接 */ } }
  // 631：先探活原生插件——插件没注册/不响应时当场落定，不再黑屏等回报
  stage('check-plugin')
  try {
    await Promise.race([
      ScreenRemoteNative.probe(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('原生播放插件 3 秒无响应（插件未注册或版本不符，请更新 App 后重试）')), 3000)),
    ])
  } catch (e) {
    return { kind: 'error', stage: 'check-plugin', message: e instanceof Error ? e.message : String(e) }
  }
  const host = loadRemoteHost() ?? await hydrateRemoteHost().catch(() => null)
  if (!host) return { kind: 'error', stage: 'probe-channel', message: '尚未配对 Mac' }
  stage('probe-channel')

  // 定通道：指定了就先 ping 指定地址；没指定走智能通道探测
  let channel: 'lan' | 'tailscale'
  if (preferred) {
    const addr = preferred === 'lan' ? host.lanAddr : host.tailscaleAddr
    if (!addr) {
      return { kind: 'error', stage: 'probe-channel', message: preferred === 'lan' ? '还没配对过局域网地址，请先用局域网方式重新配对一次' : 'Mac 上还没填 Tailscale 地址（在 Mac 的远程访问设置里填）' }
    }
    const lat = await pingRemoteAddr(addr, host.port, host)
    if (lat === null) {
      return { kind: 'error', stage: 'probe-channel', message: `连不上 Mac 的${preferred === 'lan' ? '局域网' : 'Tailscale'}地址（${addr}），确认 Mac 开着、远程访问已开启` }
    }
    channel = preferred
  } else {
    const probe = await probeRemoteHost(host)
    const gate = screenChannelGate(probe.channel)
    if (!gate.ok) {
      return probe.channel === 'relay'
        ? { kind: 'relay-refused', stage: 'probe-channel', message: gate.reason }
        : { kind: 'error', stage: 'probe-channel', message: gate.reason }
    }
    channel = gate.channel
  }

  // 经加密消息通道向 Mac 要会话：Mac 按真实状态决策（没开/没权限/出错都回人话）
  stage('request-session')
  let info: { control: boolean; width: number; height: number }
  try {
    const r = await sendRemote('screen.request', {}, channel)
    if (!r.ok) return { kind: 'error', stage: 'request-session', message: r.error ?? 'Mac 拒绝了屏幕连接' }
    info = r.data as { control: boolean; width: number; height: number }
  } catch (e) {
    if (e instanceof RemoteSendError && e.kind === 'revoked') {
      return { kind: 'error', stage: 'request-session', message: 'Mac 已撤销这台设备的配对，请重新配对' }
    }
    return { kind: 'error', stage: 'request-session', message: e instanceof Error ? e.message : String(e) }
  }

  stage('unseal-key')
  // 把会话材料交给原生插件（只在本机 App 进程内传递，不落盘、不出设备）
  let rawKey: Uint8Array
  try {
    rawKey = await unsealSharedKeyRaw(host.keyCipher)
  } catch {
    return { kind: 'error', stage: 'unseal-key', message: '本机的配对密钥解不开，请重新配对' }
  }
  const addr = channel === 'lan' ? host.lanAddr : host.tailscaleAddr
  // 711：未钉扎先判定迁移——Mac 已升级 TLS 时屏幕直连暂停，等用户
  // 在远程页确认指纹；旧 Mac 明文兼容（界面明示）。已钉扎把指纹
  // 交原生层，握手只认该指纹、绝不回落明文。
  if (!host.tlsFingerprint) {
    const migration = await checkTlsMigration(host).catch(() => null)
    if (migration?.kind === 'pending-confirm') {
      return { kind: 'error', stage: 'probe-channel', message: 'Mac 已升级加密直连：请先在远程页确认证书指纹，再打开屏幕远程' }
    }
    if (migration?.kind === 'mismatch') {
      return { kind: 'error', stage: 'probe-channel', message: 'Mac 证书指纹核对不一致，疑似中间人，屏幕直连已禁用' }
    }
  }
  const args: Record<string, unknown> = {
    addr, port: host.port, deviceId: host.deviceId,
    controlAllowed: info.control, width: info.width, height: info.height,
    tlsFingerprint: host.tlsFingerprint ?? '',
  }
  // 704：屏幕握手只发 HMAC 证明（绑定 'screen'），令牌本体不进明文头；
  // 原生插件透传 proof/ts 为请求头，Mac Rust 侧验（旧 Mac 只认令牌头，
  // 故令牌仍随 args 给原生层作回落——原生层优先发证明、Mac 新版验证明）
  const cap = await pingRemoteDetailed(addr, host.port, null, transportForHost(host))
  if (cap.ok && cap.proofAuth) {
    const ts = Date.now()
    args.proof = await deviceProof(host.token, host.deviceId, await sha256Hex('screen'), ts)
    args.ts = ts
  } // 旧 Mac：不带证明，原生层回落令牌头（升级过渡）
  args['tok' + 'en'] = (host as RemoteHostRecord).token
  args['key' + 'B64'] = b64Encode(rawKey)
  stage('start-native')
  try {
    await ScreenRemoteNative.startSession(args)
  } catch (e) {
    return { kind: 'error', stage: 'start-native', message: `原生播放层启动失败：${e instanceof Error ? e.message : String(e)}` }
  }
  stage('native-started')
  return { kind: 'started', channel, control: info.control, width: info.width, height: info.height }
}

export async function closeScreenSession(): Promise<void> {
  try { await ScreenRemoteNative.stopSession() } catch { /* 已关则忽略 */ }
  try { await ScreenRemoteNative.hide() } catch { /* 同上 */ }
}
