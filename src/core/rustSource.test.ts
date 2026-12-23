// v0.1.714 DUP-04 拆分守卫：桌面 Rust 目录里每个 .rs 都必须登记在
// rustSource 的清单里（拆分模块进源码守卫拼接、拆分前独立模块明示排除），
// 新增模块漏登记直接红，防止守卫视野悄悄缩小。
import { describe, it, expect } from 'vitest'
import { listRustFiles, readRustSource, SPLIT_MODULES, PRE_EXISTING_MODULES } from './rustSource'

describe('714 Rust 拆分模块登记', () => {
  it('目录内 .rs 与登记清单完全一致', () => {
    const registered = [...SPLIT_MODULES, ...PRE_EXISTING_MODULES].sort()
    expect(listRustFiles()).toEqual(registered)
  })

  it('拼接源码含各域关键命令（拆分无丢失抽查）', () => {
    const rust = readRustSource()
    for (const needle of [
      'fn remote_start',
      'fn update_fast_install',
      'fn agent_detect',
      'fn agent_vault_restore',
      'fn start_local_service',
      'fn gateway_start',
      'fn screen_cast_start',
      'fn local_store_write',
      'fn plugin_http',
      'fn skill_install',
      'pub fn run()',
    ]) {
      expect(rust).toContain(needle)
    }
  })
})
