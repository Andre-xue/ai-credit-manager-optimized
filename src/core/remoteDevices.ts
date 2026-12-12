/**
 * 随身桌面（v0.1.612 起，CrossDesk 功能复刻分期）：设备列表与可信设备名单
 * 只存本机。远控本体走官方 CrossDesk 客户端独立进程（GPL 代码不并入魔方），
 * 魔方负责入口、设备管理与连接引导；文件传输/剪贴板/远端声音/多显示器/
 * 桌面墙逐版独立实现进自有远程通道。
 */
export interface RemoteDevice {
  id: string
  name: string
  /** CrossDesk 设备 ID 或局域网 IP */
  address: string
  note: string
  trusted: boolean
  lastConnectedAt: number
}

const KEY = 'acm.remoteDesktop.devices.v1'

export function listRemoteDevices(): RemoteDevice[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as RemoteDevice[]
    return Array.isArray(v) ? v.filter(d => d && d.id && d.address) : []
  } catch { return [] }
}

function save(devices: RemoteDevice[]): void {
  try { localStorage.setItem(KEY, JSON.stringify(devices)) } catch { /* 忽略 */ }
}

export function addRemoteDevice(name: string, address: string, note = ''): RemoteDevice {
  const device: RemoteDevice = {
    id: `rd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name: name.trim() || address.trim(),
    address: address.trim(),
    note: note.trim(),
    trusted: false,
    lastConnectedAt: 0,
  }
  save([...listRemoteDevices(), device])
  return device
}

export function removeRemoteDevice(id: string): void {
  save(listRemoteDevices().filter(d => d.id !== id))
}

export function patchRemoteDevice(id: string, patch: Partial<RemoteDevice>): void {
  save(listRemoteDevices().map(d => (d.id === id ? { ...d, ...patch, id: d.id } : d)))
}

/** 复刻分期清单（交付报告同步列剩余项） */
export const REMOTE_DESKTOP_PHASES: { name: string; state: 'done' | 'next' | 'planned' }[] = [
  { name: '入口卡 + 检测/引导安装/一键打开官方客户端', state: 'done' },
  { name: '设备列表 + ID/IP 连接引导 + 可信设备名单', state: 'done' },
  { name: '文件传输（自有远程通道）', state: 'next' },
  { name: '剪贴板同步', state: 'planned' },
  { name: '远端声音', state: 'planned' },
  { name: '多显示器切换', state: 'planned' },
  { name: '桌面墙（多设备预览/群控）', state: 'planned' },
]
