import { describe, expect, it, beforeEach, beforeAll } from 'vitest'
import { listRemoteDevices, addRemoteDevice, removeRemoteDevice, patchRemoteDevice } from './remoteDevices'

beforeAll(() => {
  if (!(globalThis as unknown as Record<string, unknown>).localStorage) {
    const m = new Map<string, string>()
    ;(globalThis as unknown as Record<string, unknown>).localStorage = {
      getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
      setItem: (k: string, v: string) => { m.set(k, v) },
      removeItem: (k: string) => { m.delete(k) },
      clear: () => m.clear(),
    }
  }
})

describe('随身桌面设备列表', () => {
  beforeEach(() => localStorage.clear())

  it('添加/可信/删除', () => {
    const d = addRemoteDevice('家里 Mac', '123456789')
    expect(listRemoteDevices()).toHaveLength(1)
    patchRemoteDevice(d.id, { trusted: true })
    expect(listRemoteDevices()[0].trusted).toBe(true)
    removeRemoteDevice(d.id)
    expect(listRemoteDevices()).toHaveLength(0)
  })

  it('名称为空回落地址', () => {
    const d = addRemoteDevice('', '192.168.1.10')
    expect(d.name).toBe('192.168.1.10')
  })
})
