import { describe, it, expect } from 'vitest'
import {
  parseMacBytes, normalizeMacAddress, buildMagicPacket, directedBroadcast, wolTargets,
} from './wol'

describe('parseMacBytes / normalizeMacAddress（v0.1.556 网卡地址解析）', () => {
  it('冒号/连字符/无分隔/大写都认，归一化为小写冒号格式', () => {
    expect(normalizeMacAddress('3C:22:FB:11:22:33')).toBe('3c:22:fb:11:22:33')
    expect(normalizeMacAddress('3c-22-fb-11-22-33')).toBe('3c:22:fb:11:22:33')
    expect(normalizeMacAddress('3C22FB112233')).toBe('3c:22:fb:11:22:33')
    expect(normalizeMacAddress('3c:22:fb:11:22:33')).toBe('3c:22:fb:11:22:33')
  })

  it('非法串、全零与全 FF 一律拒收', () => {
    expect(parseMacBytes('')).toBeNull()
    expect(parseMacBytes('3c:22:fb:11:22')).toBeNull() // 少一段
    expect(parseMacBytes('3c:22:fb:11:22:33:44')).toBeNull() // 多一段
    expect(parseMacBytes('zz:22:fb:11:22:33')).toBeNull() // 非十六进制
    expect(parseMacBytes('00:00:00:00:00:00')).toBeNull() // 占位地址
    expect(parseMacBytes('ff:ff:ff:ff:ff:ff')).toBeNull() // 广播地址本身
    expect(normalizeMacAddress('不是地址')).toBeNull()
  })
})

describe('buildMagicPacket（v0.1.556 WoL 线上格式，字节级）', () => {
  it('102 字节：6×FF 同步流 + MAC 重复 16 次', () => {
    const mac = '3c:22:fb:11:22:33'
    const pkt = buildMagicPacket(mac)
    expect(pkt).not.toBeNull()
    expect(pkt!.length).toBe(102)
    expect([...pkt!.slice(0, 6)]).toEqual([0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
    const macBytes = [0x3c, 0x22, 0xfb, 0x11, 0x22, 0x33]
    for (let i = 0; i < 16; i++) {
      expect([...pkt!.slice(6 + i * 6, 6 + (i + 1) * 6)]).toEqual(macBytes)
    }
  })

  it('不同写法的同一地址构造出完全相同的包', () => {
    const a = buildMagicPacket('AA:BB:CC:DD:EE:FF')
    const b = buildMagicPacket('aa-bb-cc-dd-ee-ff')
    expect(a).not.toBeNull()
    expect([...a!]).toEqual([...b!])
  })

  it('非法地址不构造包', () => {
    expect(buildMagicPacket('00:00:00:00:00:00')).toBeNull()
    expect(buildMagicPacket('xyz')).toBeNull()
  })
})

describe('directedBroadcast / wolTargets（v0.1.556 广播目标）', () => {
  it('/24 定向广播：末位换 255', () => {
    expect(directedBroadcast('192.168.31.48')).toBe('192.168.31.255')
    expect(directedBroadcast('10.0.0.5')).toBe('10.0.0.255')
  })

  it('非法 IP 返回 null', () => {
    expect(directedBroadcast('')).toBeNull()
    expect(directedBroadcast('192.168.1')).toBeNull()
    expect(directedBroadcast('192.168.1.300')).toBeNull()
    expect(directedBroadcast('my-mac.local')).toBeNull()
  })

  it('目标含全广播与定向广播、去重', () => {
    expect(wolTargets('192.168.31.48')).toEqual(['255.255.255.255', '192.168.31.255'])
    expect(wolTargets('')).toEqual(['255.255.255.255'])
    expect(wolTargets('坏地址')).toEqual(['255.255.255.255'])
  })
})
