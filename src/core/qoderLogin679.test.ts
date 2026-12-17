import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  buildQoderDeviceLoginUrl, parseQoderDeviceCred, parseQoderDeviceExpiry,
  serializeQoderDeviceCred,
} from './qoderLogin'

describe('679 Qoder 便捷登录（设备授权替代粘贴 PAT）', () => {
  it('国内/国际授权页与官方 CLI 形状一致', () => {
    const cn = new URL(buildQoderDeviceLoginUrl('qoder-cn', 'CH', 'NONCE', 'MID'))
    expect(cn.origin + cn.pathname).toBe('https://qoder.cn/device/selectAccounts')
    expect(cn.searchParams.get('sourceType')).toBe('CLI')
    expect(cn.searchParams.get('challenge')).toBe('CH')
    expect(cn.searchParams.get('challenge_method')).toBe('S256')
    expect(cn.searchParams.get('nonce')).toBe('NONCE')
    expect(cn.searchParams.get('machine_id')).toBe('MID')
    expect(cn.searchParams.get('client_id')).toBeTruthy()
    const intl = new URL(buildQoderDeviceLoginUrl('qoder-intl', 'CH', 'NONCE', 'MID'))
    expect(intl.origin + intl.pathname).toBe('https://qoder.com/device/selectAccounts')
  })

  it('凭据包往返；PAT 不是设备包', () => {
    const cred = { token: 'dt-x', refresh: 'rt-x', expiresAt: 123, userId: 'u1', machineId: 'm1' }
    expect(parseQoderDeviceCred(serializeQoderDeviceCred(cred))).toEqual(cred)
    expect(parseQoderDeviceCred('pt-abc')).toBeNull()
    expect(parseQoderDeviceCred('qoder-device:{bad')).toBeNull()
  })

  it('过期时刻：expires_at 日期优先，expires_in 按秒', () => {
    const now = Date.parse('2026-12-17T00:00:00Z')
    expect(parseQoderDeviceExpiry({ expires_at: '2026-12-18T00:00:00Z' }, now)).toBe(Date.parse('2026-12-18T00:00:00Z'))
    expect(parseQoderDeviceExpiry({ expires_in: 3600 }, now)).toBe(now + 3600_000)
    expect(parseQoderDeviceExpiry({}, now)).toBe(now + 24 * 3600_000)
  })

  it('界面主按钮登录获取、粘贴 PAT 降兜底；续期回写接线', () => {
    const tool = readFileSync(new URL('../components/CheckinTool.tsx', import.meta.url), 'utf8')
    expect(tool).toContain('beginQoderDeviceLogin')
    expect(tool).toContain("t('粘贴 PAT')")
    expect(tool).toContain('onSecretRotated')
    const run = readFileSync(new URL('./checkinRun.ts', import.meta.url), 'utf8')
    expect(run).toContain('onSecretRotated')
    const tc = readFileSync(new URL('./tokenCheckin.ts', import.meta.url), 'utf8')
    expect(tc).toContain('refreshQoderDeviceCred')
    expect(tc).toContain('parseQoderDeviceCred')
  })
})
