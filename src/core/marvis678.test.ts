import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// 678 回归守卫：Marvis QQ 钱包 data:null 误标失效 + 微信账号反复失效
const marvis = readFileSync(new URL('./marvis.ts', import.meta.url), 'utf8')
const localStore = readFileSync(new URL('./localStore.ts', import.meta.url), 'utf8')
const autoclaw = readFileSync(new URL('./autoclaw.ts', import.meta.url), 'utf8')

describe('678 Marvis 钱包空数据与落盘串行', () => {
  it('钱包成功空数据强制续期重试，续期成功仍空不清缓存不标失效', () => {
    expect(marvis).toContain('isMarvisWalletEmptySuccess(res.status, json)')
    expect(marvis).toContain('needsRelogin: false, lastError: undefined, walletError:')
    expect(marvis).toContain('if (cached) return cached')
  })
  it('prefs 整表落盘串行且快照执行时现读，防旧快照回滚新 token', () => {
    expect(localStore).toContain('queuePersist')
    expect(localStore).toContain('persistChain = persistChain.then(run, run)')
  })
  it('AutoClaw 鉴权拒绝冷却到期保活自动复核，钱包成功清冷却', () => {
    expect(autoclaw).toContain('meta.cooldownUntil <= now')
    expect(autoclaw).toContain('needsRelogin: false, cooldownUntil: undefined')
  })
  it('hydrate 后镜像独有设备身份补落文件，不换 device_id/guid', () => {
    expect(localStore).toContain('镜像里有、文件里没有的键')
  })
})
