// v0.1.663 回归守卫：商汤小浣熊登录抓取成功 toast 已添加但账号列表 0 个。
// 修：刷新先按存储名单即时入列、单账号状态失败不拖垮整列、落盘回读确认、
// 父级汇总计数同步刷新。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
const checkin = read('src/components/CheckinTool.tsx')

describe('663 抓取后入列刷新', () => {
  it('refresh 先即时入列再查状态，单账号异常不中断整列', () => {
    expect(checkin).toContain('setRows(prev => metas.map(m => prev.find(x => x.meta.id === m.id) ?? { meta: m, status: null }))')
    expect(checkin).toContain("error: e instanceof Error ? e.message : '状态查询失败'")
  })
  it('登录抓取落盘回读确认，没存进去不发假已添加', () => {
    expect(checkin).toContain('if (!listTokenMeta(id).some(m => m.id === r.meta.id))')
  })
  it('父级汇总计数同步：积分自动化与账户池都接 onMetaChange', () => {
    expect(read('src/components/PointsAutoTool.tsx')).toContain('onMetaChange={() => setNonce(n => n + 1)}')
    expect(read('src/components/AccountPoolTool.tsx')).toContain('onMetaChange={() => setNonce(n => n + 1)}')
    expect(checkin).toContain('onMetaChange={() => { setTokenTick(t => t + 1); onMetaChange?.() }}')
  })
})
