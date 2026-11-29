// 局域网唤醒 Wake-on-LAN（v0.1.556，手机端专属功能）：Mac 合盖睡眠时，
// 手机向局域网广播 magic packet 把它唤醒。WebView 没有 UDP 能力，构造包
// 与参数在这一层（纯函数、可测），真正发送走原生插件 acm-wol（Kotlin
// DatagramSocket）。桌面端不需要（Mac 不唤醒自己），小程序不做。
import { registerPlugin } from '@capacitor/core'
import { b64Encode, isNativeApp, type RemoteHostRecord } from './remoteAccess'

// ---------- MAC 地址与 magic packet（纯函数） ----------

/**
 * 解析网卡硬件地址为 6 字节：容忍冒号/连字符/点分/无分隔、大写小写；
 * 全零与全 FF 不是任何网卡的地址（前者是占位、后者是广播本身），拒收。
 */
export function parseMacBytes(input: string): Uint8Array | null {
  const hex = (input ?? '').replace(/[:\-. ]/g, '')
  if (!/^[0-9a-fA-F]{12}$/.test(hex)) return null
  const out = new Uint8Array(6)
  for (let i = 0; i < 6; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  if (out.every(b => b === 0) || out.every(b => b === 0xff)) return null
  return out
}

/** 归一化为小写冒号格式（aa:bb:cc:dd:ee:ff）；解析不了返回 null */
export function normalizeMacAddress(input: string): string | null {
  const bytes = parseMacBytes(input)
  if (!bytes) return null
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join(':')
}

/**
 * magic packet：6 字节 0xFF 同步流 + 目标 MAC 重复 16 次 = 102 字节，
 * 这是 WoL 的线上格式，字节级由单测钉死。
 */
export function buildMagicPacket(mac: string): Uint8Array | null {
  const bytes = parseMacBytes(mac)
  if (!bytes) return null
  const packet = new Uint8Array(102)
  packet.fill(0xff, 0, 6)
  for (let i = 0; i < 16; i++) packet.set(bytes, 6 + i * 6)
  return packet
}

/**
 * 按 /24 网段算定向广播：同网段末位换 255。家用路由器绝大多数是 /24；
 * 就算网段更宽，255.255.255.255 全广播那一路也还在，原生层还会按手机
 * 当前 Wi-Fi 的 DhcpInfo 再补一路真实定向广播，三路并行不靠单一假设。
 */
export function directedBroadcast(ip: string): string | null {
  const parts = (ip ?? '').split('.')
  if (parts.length !== 4) return null
  const nums = parts.map(p => (/^\d{1,3}$/.test(p) ? Number(p) : NaN))
  if (nums.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null
  return `${nums[0]}.${nums[1]}.${nums[2]}.255`
}

/** 发送目标：全广播 + Mac 所在网段的定向广播（去重、去无效） */
export function wolTargets(lanAddr: string): string[] {
  const out = ['255.255.255.255']
  const directed = directedBroadcast(lanAddr)
  if (directed && !out.includes(directed)) out.push(directed)
  return out
}

// ---------- 原生插件（本地包 acm-wol，Kotlin 实现） ----------
export interface WolSendOptions {
  /** 目标网卡硬件地址（归一化小写冒号格式），插件只作校验/日志 */
  mac: string
  /** 102 字节 magic packet 的 base64 */
  packetBase64: string
  /** 广播目标（插件会再补一路当前 Wi-Fi 的定向广播） */
  targets: string[]
  /** WoL 端口（插件对 9 号口还会顺带发 7 号口，老设备两种监听都有） */
  port: number
  /** 重复轮数：睡眠中的网卡要多喊几声才醒 */
  repeats: number
  /** 首轮间隔 ms，插件按轮递增（intervalMs × 轮次） */
  intervalMs: number
}

export interface AcmWolPlugin {
  sendWol(options: WolSendOptions): Promise<{ sent: number }>
}

export const AcmWol = registerPlugin<AcmWolPlugin>('AcmWol')

export const WOL_PORT = 9
export const WOL_REPEATS = 4
export const WOL_INTERVAL_MS = 400

/**
 * 向配对的 Mac 发唤醒信号。失败抛人话 Error（UI 直接显示）：
 * 没存地址、非安卓 App 环境、原生发送失败，原因分开说清，不许静默。
 */
export async function wakeMac(host: RemoteHostRecord): Promise<{ sent: number }> {
  const mac = host.macAddr ? normalizeMacAddress(host.macAddr) : null
  if (!mac) throw new Error('还没存下这台 Mac 的网卡地址，暂时唤不醒它')
  const packet = buildMagicPacket(mac)
  if (!packet) throw new Error('这台 Mac 的网卡地址格式不对，暂时唤不醒它')
  if (!isNativeApp()) throw new Error('唤醒信号只能在安卓 App 里发（浏览器发不了局域网广播包）')
  try {
    return await AcmWol.sendWol({
      mac,
      packetBase64: b64Encode(packet),
      targets: wolTargets(host.lanAddr),
      port: WOL_PORT,
      repeats: WOL_REPEATS,
      intervalMs: WOL_INTERVAL_MS,
    })
  } catch (e) {
    throw new Error(`唤醒信号没发出去：${e instanceof Error ? e.message : String(e)}`)
  }
}
