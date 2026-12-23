// v0.1.713 DUP-01/06/07 测试归并：原版本号测试文件（accountSettings656.test.ts）
// 按功能合并到本文件，断言原样保留（行为用例测行为、界面/源码守卫归并保留）。
import {
  accountAutoEnabled,
  setAccountAuto,
  accountDisabled,
  setAccountDisabled,
  accountReserveCredits,
  setAccountReserveCredits,
  clearAccountSetting,
} from './accountSettings'
import { setPlatformEnabled } from './checkinPlatforms'
import {
  checkinScheduleDue,
  getCheckinScheduleTime,
  setCheckinScheduleTime,
  accountCheckinEnabled,
} from './checkinRun'
import {
  accountJobEnabled,
  readPointsSettings,
  savePointsSettings,
  defaultPointsSettings,
} from './pointsAuto'
import { currentAccountId, orderAccountsByStrategy } from './poolCore'
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
} from 'vitest'

// ===== 合并自 accountSettings656.test.ts（断言不变）=====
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

beforeEach(() => {
  localStorage.clear()
})

describe('656 每账号自动化开关', () => {
  it('没单独设过继承平台开关值，设过后只影响这个号', () => {
    expect(accountAutoEnabled('teleagent', 'a', 'checkin', true)).toBe(true)
    expect(accountAutoEnabled('teleagent', 'a', 'checkin', false)).toBe(false)
    setAccountAuto('teleagent', 'a', 'checkin', false)
    expect(accountAutoEnabled('teleagent', 'a', 'checkin', true)).toBe(false)
    expect(accountAutoEnabled('teleagent', 'b', 'checkin', true)).toBe(true)
    setAccountAuto('teleagent', 'b', 'checkin', true)
    expect(accountAutoEnabled('teleagent', 'b', 'checkin', false)).toBe(true)
  })

  it('签到参与判断：继承平台开关，单账号关只跳过该号，停用恒跳过', () => {
    setPlatformEnabled('teleagent', true)
    expect(accountCheckinEnabled('teleagent', 'a')).toBe(true)
    setAccountAuto('teleagent', 'a', 'checkin', false)
    expect(accountCheckinEnabled('teleagent', 'a')).toBe(false)
    expect(accountCheckinEnabled('teleagent', 'b')).toBe(true)
    setAccountDisabled('teleagent', 'b', true)
    expect(accountCheckinEnabled('teleagent', 'b')).toBe(false)
    setPlatformEnabled('teleagent', false)
    expect(accountCheckinEnabled('teleagent', 'c')).toBe(false)
    setAccountAuto('teleagent', 'c', 'checkin', true)
    expect(accountCheckinEnabled('teleagent', 'c')).toBe(true)
  })

  it('WorkBuddy 任务：继承平台开关，任务奖励没确认风险恒关', () => {
    const s = { ...defaultPointsSettings(), enabled: { report: true, tasks: true, streak: false, travel: false } }
    savePointsSettings(s)
    expect(accountJobEnabled('a', 'report')).toBe(true)
    expect(accountJobEnabled('a', 'streak')).toBe(false)
    expect(accountJobEnabled('a', 'tasks')).toBe(false)
    setAccountAuto('workbuddy', 'a', 'tasks', true)
    expect(accountJobEnabled('a', 'tasks')).toBe(false)
    savePointsSettings({ ...readPointsSettings(), tasksRiskAck: true })
    expect(accountJobEnabled('a', 'tasks')).toBe(true)
    // 平台开关在未确认风险时读回即被强制关，b 继承到的就是关
    expect(accountJobEnabled('b', 'tasks')).toBe(false)
    setAccountAuto('workbuddy', 'b', 'tasks', true)
    expect(accountJobEnabled('b', 'tasks')).toBe(true)
    setAccountAuto('workbuddy', 'b', 'tasks', false)
    expect(accountJobEnabled('b', 'tasks')).toBe(false)
    expect(accountJobEnabled('a', 'tasks')).toBe(true)
  })

  it('停用与留底影响分配，移除清设置', () => {
    const accounts = [{ id: 'a' }, { id: 'b' }]
    setAccountDisabled('marvis', 'a', true)
    expect(accountDisabled('marvis', 'a')).toBe(true)
    expect(currentAccountId(accounts, 'marvis')).toBe('b')
    setAccountDisabled('marvis', 'a', false)
    setAccountReserveCredits('marvis', 'a', 1000)
    expect(accountReserveCredits('marvis', 'a')).toBe(1000)
    const ordered = orderAccountsByStrategy(accounts, 'marvis',
      x => ({ avail: x.id === 'a' ? 500 : 10 }))
    expect(ordered[0].id).toBe('b')
    clearAccountSetting('marvis', 'a')
    expect(accountReserveCredits('marvis', 'a')).toBeUndefined()
  })

  it('每日调度时间：默认 00:05，到点才跑', () => {
    expect(getCheckinScheduleTime()).toBe('00:05')
    expect(checkinScheduleDue(new Date(2026, 11, 15, 0, 4), '00:05')).toBe(false)
    expect(checkinScheduleDue(new Date(2026, 11, 15, 0, 5), '00:05')).toBe(true)
    expect(checkinScheduleDue(new Date(2026, 11, 15, 7, 59), '08:00')).toBe(false)
    expect(checkinScheduleDue(new Date(2026, 11, 15, 8, 0), '08:00')).toBe(true)
    setCheckinScheduleTime('09:00')
    expect(getCheckinScheduleTime()).toBe('09:00')
    setCheckinScheduleTime('99:99')
    expect(getCheckinScheduleTime()).toBe('09:00')
  })
})
