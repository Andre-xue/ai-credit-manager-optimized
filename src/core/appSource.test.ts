// v0.1.715 DUP-04 拆分守卫：src/components/app/ 里每个 .tsx 都必须登记在
// appSource 清单里进源码守卫拼接，新增模块漏登记直接红。
import { describe, it, expect } from 'vitest'
import { listAppSplitFiles, readAppSource, APP_SPLIT_FILES } from './appSource'

describe('715 App 拆分模块登记', () => {
  it('目录内 .tsx 与登记清单完全一致', () => {
    expect(listAppSplitFiles()).toEqual([...APP_SPLIT_FILES].sort())
  })

  it('拼接源码含各视图关键组件（拆分无丢失抽查）', () => {
    const app = readAppSource()
    for (const needle of [
      'function App()',
      'function DashboardView',
      'function KeysView',
      'function UnlockModal',
      'function VaultModal',
      'function UsageView',
      'function SettingsView',
      'function SidebarHistory',
    ]) {
      expect(app).toContain(needle)
    }
  })
})
