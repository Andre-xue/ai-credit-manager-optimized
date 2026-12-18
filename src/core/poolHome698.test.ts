import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const poolPoints = readFileSync(new URL('../components/PoolPointsTool.tsx', import.meta.url), 'utf8')
const accountPool = readFileSync(new URL('../components/AccountPoolTool.tsx', import.meta.url), 'utf8')
const platformDetail = readFileSync(new URL('../components/PlatformDetail.tsx', import.meta.url), 'utf8')

describe('698 账户池标题行整行去除', () => {
  it('账号/签到 国内10 国外6 标题行不再渲染，设置入口保留', () => {
    expect(poolPoints).not.toContain("{t('国内')} 10")
    expect(poolPoints).not.toContain("{t('国外')} 6")
    expect(poolPoints).toContain("isHome && tab === 'pool'")
    expect(poolPoints).toContain('settings-btn')
  })
  it('下方国内/国外切换保留，主页只显示名称+异常红点', () => {
    expect(accountPool).toContain('PlatformCardSection')
    expect(accountPool).toContain('nameOnly')
    expect(accountPool).toContain('keepRegion')
    expect(accountPool).toContain('needsRelogin')
    expect(platformDetail).toContain('c.alert')
    expect(accountPool).toContain("t('当前使用 {name}'")
    expect(accountPool).toContain("t('合计 {n} 积分'")
  })
})
