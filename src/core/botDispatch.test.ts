import { describe, expect, it, vi } from 'vitest'
import {
  botDispatchTick, mapLocalStatus,
  type BotDispatchDeps, type BotLocalTaskState,
} from './botDispatch'
import type { BotPendingTask } from './accountServer'

function makeDeps(over: Partial<BotDispatchDeps> = {}) {
  const reports: Array<{ id: string; status: string; result?: string; error?: string }> = []
  let map: Record<string, string> = {}
  const deps: BotDispatchDeps = {
    isEnabled: () => true,
    fetchPending: async () => [],
    createTask: async () => ({ taskId: 'local1' }),
    getLocalTask: () => null,
    cancelLocalTask: async () => true,
    reportStatus: async (id, status, extra) => { reports.push({ id, status, ...extra }) },
    loadMap: () => ({ ...map }),
    saveMap: (m) => { map = { ...m } },
    ...over,
  }
  return { deps, reports, getMap: () => map, setMap: (m: Record<string, string>) => { map = m } }
}

const queued = (id = 'bt1'): BotPendingTask => ({ id, text: '查报错', status: 'queued', cancelRequested: false, createdAt: 1 })

describe('botDispatchTick', () => {
  it('新任务建卡、写映射并回报 running', async () => {
    const { deps, reports, getMap } = makeDeps({ fetchPending: async () => [queued()] })
    await botDispatchTick(deps)
    expect(getMap()).toEqual({ bt1: 'local1' })
    expect(reports).toEqual([{ id: 'bt1', status: 'running' }])
  })

  it('开关关时不发请求', async () => {
    const fetchPending = vi.fn(async () => [queued()])
    const { deps, reports } = makeDeps({ isEnabled: () => false, fetchPending })
    await botDispatchTick(deps)
    expect(fetchPending).not.toHaveBeenCalled()
    expect(reports).toEqual([])
  })

  it('工作台未就绪（create 返回 null）保持排队下轮重试', async () => {
    const { deps, reports, getMap } = makeDeps({
      fetchPending: async () => [queued()],
      createTask: async () => null,
    })
    await botDispatchTick(deps)
    expect(getMap()).toEqual({})
    expect(reports).toEqual([])
  })

  it('指定执行者/核实者透传给建卡', async () => {
    const createTask = vi.fn(async () => ({ taskId: 'local1' }))
    const { deps } = makeDeps({
      fetchPending: async () => [{ ...queued(), agentName: 'Codex', verifierName: 'DSH' }],
      createTask,
    })
    await botDispatchTick(deps)
    expect(createTask).toHaveBeenCalledWith('查报错', 'bt1', { agentName: 'Codex', verifierName: 'DSH' })
  })

  it('指定 Agent 解析失败回报 failed 带没找到原因，不建卡', async () => {
    const { deps, reports, getMap } = makeDeps({
      fetchPending: async () => [{ ...queued(), agentName: '不存在的' }],
      createTask: async () => { throw new Error('没找到名为 不存在的 的 Agent，请确认名字，或不指定 Agent 重新派') },
    })
    await botDispatchTick(deps)
    expect(getMap()).toEqual({})
    expect(reports).toEqual([{ id: 'bt1', status: 'failed', error: '没找到名为 不存在的 的 Agent，请确认名字，或不指定 Agent 重新派' }])
  })

  it('建卡真实失败回报 failed 带人话原因', async () => {
    const { deps, reports } = makeDeps({
      fetchPending: async () => [queued()],
      createTask: async () => { throw new Error('Mac 上没有已启用、可命令行派活的 Agent') },
    })
    await botDispatchTick(deps)
    expect(reports).toEqual([{ id: 'bt1', status: 'failed', error: 'Mac 上没有已启用、可命令行派活的 Agent' }])
  })

  it('终态回报 done 带摘要并清映射', async () => {
    const local: BotLocalTaskState = { status: 'done', summary: '结论：路径写错' }
    const { deps, reports, getMap, setMap } = makeDeps({
      fetchPending: async () => [],
      getLocalTask: () => local,
    })
    setMap({ bt1: 'local1' })
    await botDispatchTick(deps)
    expect(reports).toEqual([{ id: 'bt1', status: 'done', result: '结论：路径写错', error: undefined }])
    expect(getMap()).toEqual({})
  })

  it('取消请求优先：取消本地任务并回报 cancelled', async () => {
    const cancelLocalTask = vi.fn(async () => true)
    const { deps, reports, getMap, setMap } = makeDeps({
      fetchPending: async () => [{ id: 'bt1', text: 'x', status: 'running', cancelRequested: true, createdAt: 1 }],
      cancelLocalTask,
      getLocalTask: () => ({ status: 'running' }),
    })
    setMap({ bt1: 'local1' })
    await botDispatchTick(deps)
    expect(cancelLocalTask).toHaveBeenCalledWith('local1')
    expect(reports).toEqual([{ id: 'bt1', status: 'cancelled' }])
    expect(getMap()).toEqual({})
  })

  it('轮询整体失败静默不抛', async () => {
    const { deps } = makeDeps({ fetchPending: async () => { throw new Error('网络断了') } })
    await expect(botDispatchTick(deps)).resolves.toBeUndefined()
  })
})

describe('mapLocalStatus', () => {
  it('状态映射与摘要截断', () => {
    expect(mapLocalStatus({ status: 'running' })).toBeNull()
    expect(mapLocalStatus({ status: 'waiting-approval' })).toBeNull()
    expect(mapLocalStatus({ status: 'stopped' })).toEqual({ status: 'cancelled' })
    expect(mapLocalStatus({ status: 'failed', summary: '额度不足' })).toEqual({ status: 'failed', error: '额度不足' })
    const long = 'x'.repeat(3000)
    expect(mapLocalStatus({ status: 'done', summary: long })?.result?.length).toBe(1500)
  })
})
