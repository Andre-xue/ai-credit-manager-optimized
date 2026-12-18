import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
const read = (p: string) => readFileSync(p, 'utf8')
describe('683 小浣熊详情已签与积分主页待签同步', () => {
  it('令牌平台详情实测已签补记留痕', () => {
    const s = read('src/components/CheckinTool.tsx')
    expect(s).toContain("st.state === 'claimed' && !hideCheckin")
    expect(s).toContain('recordAlreadyClaimed(`${meta.name} · ${m.label}`, st.message, st.points)')
  })
  it('待签计数实测已签同样补记，主页进门先实测一轮', () => {
    expect(read('src/core/checkinRun.ts')).toContain("else if (st.state === 'claimed') recordAlreadyClaimed")
    expect(read('src/components/PointsAutoTool.tsx')).toContain('countPendingCheckins(sessionPwd')
  })
})
