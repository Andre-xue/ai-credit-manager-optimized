import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { slimDumateCredential } from './checkinLogin'

// 686 回归守卫：DuMate 登录成功报「账号没存进去」——整罐 cookie 凭据大、
// 落盘写失败被静默吞。凭据瘦身 + 落盘回读校验 + 加密后回读名单再写。
const tokenPool = readFileSync(new URL('./tokenPool.ts', import.meta.url), 'utf8')
const localStore = readFileSync(new URL('./localStore.ts', import.meta.url), 'utf8')

describe('686 DuMate 捕获入池', () => {
  it('689：小体积整罐保留防瘦身误删必需 cookie；大体积才瘦身', () => {
    const cred = 'bce-user-info=abc; bce-sessionid=xyz; BDUSS=bd; H_PS_PSSID=123; BA_HECTOR=zz; delPer=0; SIGNIN_UC=uc'
    expect(slimDumateCredential(cred)).toBe(cred)
    const slim = slimDumateCredential(cred + '; pad=' + 'x'.repeat(7000))
    expect(slim).toContain('bce-user-info=abc')
    expect(slim).toContain('bce-sessionid=xyz')
    expect(slim).toContain('BDUSS=bd')
    expect(slim).toContain('SIGNIN_UC=uc')
    expect(slim).not.toContain('H_PS_PSSID')
    expect(slim).not.toContain('BA_HECTOR')
  })
  it('add/update 加密后回读名单，落盘回读校验不静默丢', () => {
    expect(tokenPool).toContain('encryptLocalSecret(slimWholeJarCredential(platform, secret.trim()))') // 691 保存侧瘦身
    expect(tokenPool).toContain('账号保存失败：本地存储写入未生效')
    expect(localStore).toContain('export function writePref(key: string, value: string | null): boolean')
  })
})
