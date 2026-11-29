import { describe, it, expect } from 'vitest'
import { parseRemoteAddr, directBaseUrl } from './remoteClient'

describe('parseRemoteAddr（v0.1.549 配对地址归一化）', () => {
  it('纯 IP：无端口用默认 18923', () => {
    expect(parseRemoteAddr('192.168.1.20')).toEqual({ host: '192.168.1.20', port: 18923 })
  })

  it('IP:端口：输入里的端口优先（真机翻车写法）', () => {
    expect(parseRemoteAddr('198.18.0.1:18932')).toEqual({ host: '198.18.0.1', port: 18932 })
    expect(parseRemoteAddr('192.168.1.20:18923')).toEqual({ host: '192.168.1.20', port: 18923 })
  })

  it('带 scheme / 路径：剥掉协议与路径再解析', () => {
    expect(parseRemoteAddr('http://192.168.1.20:18932')).toEqual({ host: '192.168.1.20', port: 18932 })
    expect(parseRemoteAddr('https://192.168.1.20:18932/remote/ping')).toEqual({ host: '192.168.1.20', port: 18932 })
    expect(parseRemoteAddr('192.168.1.20:18932/')).toEqual({ host: '192.168.1.20', port: 18932 })
  })

  it('带空格：首尾空格容忍', () => {
    expect(parseRemoteAddr('  192.168.1.20:18932  ')).toEqual({ host: '192.168.1.20', port: 18932 })
    expect(parseRemoteAddr(' 192.168.1.20 ')).toEqual({ host: '192.168.1.20', port: 18923 })
  })

  it('主机名与方括号 IPv6 也可解析', () => {
    expect(parseRemoteAddr('my-mac.local:18932')).toEqual({ host: 'my-mac.local', port: 18932 })
    expect(parseRemoteAddr('[fd00::1]:18932')).toEqual({ host: 'fd00::1', port: 18932 })
  })

  it('非法串返回 null（由 UI 给人话提示）', () => {
    expect(parseRemoteAddr('')).toBeNull()
    expect(parseRemoteAddr('   ')).toBeNull()
    expect(parseRemoteAddr('192.168.1.20:abc')).toBeNull()
    expect(parseRemoteAddr('192.168.1.20:99999')).toBeNull()
    expect(parseRemoteAddr('192.168 .1.20')).toBeNull()
    expect(parseRemoteAddr(':18932')).toBeNull()
    expect(parseRemoteAddr('fd00::1')).toBeNull() // 裸 IPv6 不解析
  })
})

describe('directBaseUrl（配对 URL 只含一个端口段）', () => {
  it('用 parseRemoteAddr 的产物拼 URL：只有一个冒号端口段', () => {
    const p = parseRemoteAddr('198.18.0.1:18932')!
    const url = `${directBaseUrl(p.host, p.port)}/remote/pair/request`
    expect(url).toBe('http://198.18.0.1:18932/remote/pair/request')
    // 端口数字只出现一次、且不存在双端口拼接（旧 bug 形态 :18932:18923）
    expect(url.match(/:18932/g)).toHaveLength(1)
    expect(url).not.toContain(':18923')
    expect(url.split('://')[1].split('/')[0].match(/:/g)).toHaveLength(1)
  })

  it('IPv6 host 自动加方括号', () => {
    expect(directBaseUrl('fd00::1', 18923)).toBe('http://[fd00::1]:18923')
  })
})
