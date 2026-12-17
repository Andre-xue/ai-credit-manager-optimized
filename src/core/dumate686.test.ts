import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { slimDumateCredential } from './checkinLogin'

// 686 回归守卫：DuMate 登录成功报「账号没存进去」——整罐 cookie 凭据大、
// 落盘写失败被静默吞。凭据瘦身 + 落盘回读校验 + 加密后回读名单再写。
const tokenPool = readFileSync(new URL('./tokenPool.ts', import.meta.url), 'utf8')
const localStore = readFileSync(new URL('./localStore.ts', import.meta.url), 'utf8')

describe('686 DuMate 捕获入池', () => {
  it('瘦身只留会话相关 cookie，bce-user-info 与会话标记保留', () => {
    const cred = 'bce-user-info=abc; bce-sessionid=xyz; BDUSS=bd; H_PS_PSSID=123; BA_HECTOR=zz; delPer=0; SIGNIN_UC=uc'
    const slim = slimDumateCredential(cred)
    expect(slim).toContain('bce-user-info=abc')
    expect(slim).toContain('bce-sessionid=xyz')
    expect(slim).toContain('BDUSS=bd')
    expect(slim).toContain('SIGNIN_UC=uc')
    expect(slim).not.toContain('H_PS_PSSID')
    expect(slim).not.toContain('BA_HECTOR')
  })
  it('add/update 加密后回读名单，落盘回读校验不静默丢', () => {
    expect(tokenPool).toContain('const cipher = await encryptLocalSecret(secret.trim())')
    expect(tokenPool).toContain('账号保存失败：本地存储写入未生效')
    expect(localStore).toContain('export function writePref(key: string, value: string | null): boolean')
  })
})
