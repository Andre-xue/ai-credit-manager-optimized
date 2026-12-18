import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
const points = readFileSync(new URL('../components/PointsAutoTool.tsx', import.meta.url), 'utf8')
const detail = readFileSync(new URL('../components/PlatformDetail.tsx', import.meta.url), 'utf8')
describe('696 积分自动化主页预览定版', () => {
  it('主页仅名称卡，汇总去今日收益失败改待手动领取', () => {
    expect(points).toContain('nameOnly')
    expect(points).toContain("t('待手动领取')")
    expect(points).not.toContain("t('今日收益')} <b>{gainText}")
    expect(detail).toContain('nameOnly?: boolean')
    expect(detail).toContain('{!nameOnly && <div className="pp-seg"')
  })
})
