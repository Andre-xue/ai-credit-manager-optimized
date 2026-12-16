// v0.1.659 回归守卫：658 小窗自动化行全崩（名称竖排、开关压字、时点
// select 溢出整行）。根因 redesign.css 在 styles.css 之后加载，
// .input{width:100%} 同特异性反压 .auto-hour{width:84px}。时点宽度必须
// 双类特异性 .auto-card .auto-hour，名称单行不换行。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
const styles = read('src/styles.css')
const redesign = read('src/redesign.css')
const main = read('src/main.tsx')

describe('659 小窗自动化行不崩', () => {
  it('redesign 后加载且 .input 宽 100%（根因前提仍在）', () => {
    expect(main.indexOf('styles.css')).toBeLessThan(main.indexOf('redesign.css'))
    expect(redesign).toContain('.input, .select, input.input, select.select { width: 100%')
  })

  it('时点 select 双类特异性定宽，不被 .input 撑满', () => {
    expect(styles).toContain('.auto-card .auto-hour{width:84px;flex:0 0 84px')
    expect(styles).not.toMatch(/(^|\n)\.auto-hour\{/)
  })

  it('名称单行不竖排、行不溢出', () => {
    expect(styles).toContain('.auto-card-name{flex:1 1 auto;min-width:0')
    expect(styles).toContain('white-space:nowrap;overflow:hidden;text-overflow:ellipsis')
    expect(styles).toContain('max-width:100%;box-sizing:border-box;overflow:hidden')
  })
})

describe('659 平台设置进小窗、模型列表去除', () => {
  const acct = read('src/components/AccountSettings.tsx')
  const poolSel = read('src/components/PoolModelSelect.tsx')
  it('小窗横向排分配策略+池默认模型', () => {
    expect(acct).toContain("t('本账号设置')")
    expect(acct).toContain("t('分配策略')")
    expect(acct).toContain('PoolDefaultModelSelect')
  })
  it('平台页平台设置区与模型列表全删', () => {
    for (const f of ['src/components/AccountPoolTool.tsx', 'src/components/PointsAutoTool.tsx']) {
      expect(read(f)).not.toContain('PlatformSettingsSection')
    }
    expect(poolSel).not.toContain('model-list')
    expect(poolSel).not.toContain('刷新模型')
    expect(styles).not.toContain('.plat-set{')
    expect(styles).not.toContain('.model-list{')
  })
})
