/**
 * 随身桌面（v0.1.614 起连接全内部）：设备列表与可信设备名单只存本机，
 * 连接走魔方自有远程/屏幕远程通道（GPL 代码不并入）；文件传输/剪贴板
 * 同步/远端声音/多显示器/桌面墙逐版独立实现进自有通道。
 */
export interface RemoteDevice {
  id: string
  name: string
  /** 魔方设备 ID 或局域网 IP */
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
