import { describe, expect, it, beforeEach, beforeAll } from 'vitest'

beforeAll(() => {
  if (!(globalThis as unknown as Record<string, unknown>).localStorage) {
    const m = new Map<string, string>()
    ;(globalThis as unknown as Record<string, unknown>).localStorage = {
      getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
      setItem: (k: string, v: string) => { m.set(k, v) },
      removeItem: (k: string) => { m.delete(k) },
      clear: () => m.clear(),
    }
  }
  if (!(globalThis as unknown as Record<string, unknown>).window) {
    ;(globalThis as unknown as Record<string, unknown>).window = { dispatchEvent: () => true }
  }
})
import {
  defaultPointsSettings, duePointsJobs, readPointsSettings, savePointsSettings,
  recordPointsEntry, readPointsLedger, shanghaiDayKey,
} from './pointsAuto'

describe('pointsAuto 设置', () => {
  beforeEach(() => localStorage.clear())

  it('默认全关，任务风险未确认', () => {
    const s = defaultPointsSettings()
    expect(Object.values(s.enabled).every(v => v === false)).toBe(true)
    expect(s.tasksRiskAck).toBe(false)
    expect(s.hours.travel).toEqual([9, 21])
  })

  it('未确认风险时任务开关读回强制关', () => {
    const s = defaultPointsSettings()
    s.enabled.tasks = true
    savePointsSettings(s)
    expect(readPointsSettings().enabled.tasks).toBe(false)
    s.tasksRiskAck = true
    savePointsSettings(s)
    expect(readPointsSettings().enabled.tasks).toBe(true)
  })
})

describe('duePointsJobs 调度', () => {
  it('只跑已开启且时点已到且未消费的，顺序上报在任务前', () => {
    const s = defaultPointsSettings()
    s.enabled.report = true
    s.enabled.tasks = true
    s.tasksRiskAck = true
    s.enabled.travel = true
    const due = duePointsJobs(s, ['travel@9'], 11)
    expect(due.map(d => d.slot)).toEqual(['report@10', 'tasks@11'])
  })

  it('时点未到不跑，catch-up 晚到补跑', () => {
    const s = defaultPointsSettings()
    s.enabled.streak = true
    expect(duePointsJobs(s, [], 11)).toEqual([])
    expect(duePointsJobs(s, [], 23).map(d => d.slot)).toEqual(['streak@12'])
  })
})

describe('收益账本', () => {
  beforeEach(() => localStorage.clear())

  it('今日合计只算成功，累计累加', () => {
    recordPointsEntry({ at: Date.now(), platform: 'workbuddy', action: '任务奖励', account: 'a', points: 300, energy: 10, message: 'ok', ok: true })
    recordPointsEntry({ at: Date.now(), platform: 'workbuddy', action: '猫猫旅行', account: 'a', points: 50, energy: 0, message: '失败', ok: false })
    const l = readPointsLedger()
    expect(l.todayPoints).toBe(300)
    expect(l.cumulative).toBe(300)
    expect(l.entries).toHaveLength(2)
  })

  it('上海日键格式', () => {
    expect(shanghaiDayKey(Date.UTC(2026, 11, 12, 17, 0))).toBe('2026-12-13')
  })
})
