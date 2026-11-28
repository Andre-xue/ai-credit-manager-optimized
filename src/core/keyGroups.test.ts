import { describe, it, expect } from 'vitest'
import { effectiveKeyGroups, createKeyGroup, renameKeyGroup, deleteKeyGroup, PRESET_KEY_GROUPS } from './keyGroups'

describe('effectiveKeyGroups 生效清单', () => {
  it('未管理过：预置用途组打底 + 在用组追加，同名不重复', () => {
    expect(effectiveKeyGroups(undefined, [])).toEqual(PRESET_KEY_GROUPS)
    expect(effectiveKeyGroups(undefined, ['工作', '翻译'])).toEqual([...PRESET_KEY_GROUPS, '工作'])
  })
  it('已管理：以管理清单为准，在用但不在清单里的组仍会出现（能筛能管）', () => {
    expect(effectiveKeyGroups(['我的组'], ['我的组', '野组'])).toEqual(['我的组', '野组'])
    expect(effectiveKeyGroups([], ['野组'])).toEqual(['野组'])
  })
  it('空白名与重复名被清掉', () => {
    expect(effectiveKeyGroups([' A ', 'A', ''], [])).toEqual(['A'])
  })
})

describe('createKeyGroup / renameKeyGroup / deleteKeyGroup', () => {
  const list = ['AI 助手', '备用']
  it('新建：追加到末尾；重名/空名返回 null', () => {
    expect(createKeyGroup(list, '工作')).toEqual(['AI 助手', '备用', '工作'])
    expect(createKeyGroup(list, '备用')).toBeNull()
    expect(createKeyGroup(list, '  ')).toBeNull()
  })
  it('改名：原位替换；与他组重名/旧名不存在返回 null；同名改名是无操作成功', () => {
    expect(renameKeyGroup(list, '备用', '应急')).toEqual(['AI 助手', '应急'])
    expect(renameKeyGroup(list, '备用', 'AI 助手')).toBeNull()
    expect(renameKeyGroup(list, '不存在', 'x')).toBeNull()
    expect(renameKeyGroup(list, '备用', '备用')).toEqual(list)
  })
  it('删组：只删清单项（账户回落由界面层处理）；不存在返回 null', () => {
    expect(deleteKeyGroup(list, '备用')).toEqual(['AI 助手'])
    expect(deleteKeyGroup(list, '不存在')).toBeNull()
  })
})
