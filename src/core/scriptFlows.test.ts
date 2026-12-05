import { describe, it, expect } from 'vitest'
import {
  advanceUninstallFlow, buildUninstallScanPrompts, buildUninstallTrashPrompt,
  extractUninstallChecklist, uninstallFlowSteps, type UninstallFlow,
} from './scriptFlows'

const flow = (patch: Partial<UninstallFlow> = {}): UninstallFlow => ({
  id: 'flow-1', kind: 'uninstall-app', appName: '微信', appPath: '/Applications/微信.app',
  agentId: 'dsh', phase: 'scanning', filesTaskId: 't-files', settingsTaskId: 't-settings',
  createdAt: 1, updatedAt: 1, ...patch,
})

describe('scriptFlows（v0.1.589 卸载流程）', () => {
  it('两步查询提示词只读且要求结构化清单行', () => {
    const p = buildUninstallScanPrompts('微信', '/Applications/微信.app')
    expect(p.files).toContain('只查不删')
    expect(p.settings).toContain('只查不删')
    expect(p.files).toContain('绝对路径 | 大小 | 确定 或 不确定')
    expect(p.settings).toContain('LaunchAgents')
  })

  it('清单提取：分组、大小、不确定默认不勾选、去重、应用本体恒入清单', () => {
    const files = [
      '/Users/andre/Library/Caches/com.tencent.xinWeChat | 120 MB | 确定',
      '/Users/andre/Library/Containers/com.tencent.xinWeChat | 2.1 GB | 确定',
      '/Users/andre/Library/Caches/com.tencent.xinWeChat | 120 MB | 确定',
      '/Users/andre/Documents/WeChat Files | 未知 | 不确定，归属不明',
      '没有路径的一行',
    ].join('\n')
    const settings = [
      '/Applications/微信.app | 900 MB | 确定',
      '/Users/andre/Library/Preferences/com.tencent.xinWeChat.plist | 4 KB | 确定',
      '/Users/andre/Library/LaunchAgents/com.tencent.helper.plist | 1 KB | 需确认',
    ].join('\n')
    const list = extractUninstallChecklist(files, settings, '/Applications/微信.app')
    expect(list).toHaveLength(6)
    const app = list.find(i => i.group === 'app')!
    expect(app.path).toBe('/Applications/微信.app')
    expect(app.checked).toBe(true)
    const uncertain = list.filter(i => i.uncertain)
    expect(uncertain.map(i => i.path)).toEqual([
      '/Users/andre/Documents/WeChat Files',
      '/Users/andre/Library/LaunchAgents/com.tencent.helper.plist',
    ])
    expect(uncertain.every(i => !i.checked)).toBe(true)
    expect(list.find(i => i.path.includes('Caches'))?.sizeText).toBe('120 MB')
    expect(list.find(i => i.path.includes('Preferences'))?.group).toBe('settings')
  })

  it('解析不到路径时清单为空（不编造），应用本体已知时仍入清单', () => {
    expect(extractUninstallChecklist('查完了，没有发现', '无', undefined)).toEqual([])
    expect(extractUninstallChecklist('无', '无', '/Applications/QQ.app')).toHaveLength(1)
  })

  it('删除提示词只含已勾选路径，未勾选绝不出现；无清单时带原文且只处理确定项', () => {
    const list = extractUninstallChecklist(
      '/Users/andre/Library/Caches/a | 1 MB | 确定\n/Users/andre/Documents/b | 2 MB | 不确定',
      '', '/Applications/微信.app')
    const prompt = buildUninstallTrashPrompt(flow({ checklist: list }))
    expect(prompt).toContain('/Users/andre/Library/Caches/a')
    expect(prompt).toContain('/Applications/微信.app')
    expect(prompt).not.toContain('/Users/andre/Documents/b')
    expect(prompt).toContain('不要永久删除')
    const rawPrompt = buildUninstallTrashPrompt(flow({ checklist: [], rawFiles: '原文A', rawSettings: '原文B' }))
    expect(rawPrompt).toContain('原文A')
    expect(rawPrompt).toContain('一律跳过')
  })

  it('阶段推进：两步都完成才进确认门；任一步失败停在该步带真实原因', () => {
    const running = { 't-files': { status: 'running', output: [] }, 't-settings': { status: 'done', output: ['/Applications/微信.app | 1 GB | 确定'] } }
    expect(advanceUninstallFlow(flow(), running)).toBeNull()
    const bothDone = {
      't-files': { status: 'done', output: ['/Users/andre/Library/Caches/a | 1 MB | 确定'] },
      't-settings': { status: 'done', output: ['/Users/andre/Library/Preferences/a.plist | 1 KB | 确定'] },
    }
    const advanced = advanceUninstallFlow(flow(), bothDone)!
    expect(advanced.phase).toBe('awaiting-confirm')
    expect(advanced.checklist?.length).toBe(3)
    const failed = advanceUninstallFlow(flow(), {
      't-files': { status: 'failed', note: '命令未安装', output: [] },
      't-settings': { status: 'running', output: [] },
    })!
    expect(failed.phase).toBe('failed')
    expect(failed.failedStep).toBe('files')
    expect(failed.error).toContain('命令未安装')
    const trashDone = advanceUninstallFlow(flow({ phase: 'trashing', trashTaskId: 't-trash' }), {
      't-trash': { status: 'done', output: ['已移走 3 项'] },
    })!
    expect(trashDone.phase).toBe('done')
  })

  it('步骤状态：确认门等待时删除步未开始，完成后五步全绿', () => {
    const waiting = uninstallFlowSteps(flow({ phase: 'awaiting-confirm' }), {
      't-files': { status: 'done', output: [] }, 't-settings': { status: 'done', output: [] },
    })
    expect(waiting.map(s => s.state)).toEqual(['done', 'done', 'waiting', 'idle', 'idle'])
    const done = uninstallFlowSteps(flow({ phase: 'done', trashTaskId: 't-trash' }), {
      't-files': { status: 'done', output: [] }, 't-settings': { status: 'done', output: [] },
      't-trash': { status: 'done', output: [] },
    })
    expect(done.every(s => s.state === 'done')).toBe(true)
  })
})
