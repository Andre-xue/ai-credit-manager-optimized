import { describe, it, expect, beforeEach } from 'vitest'
import {
  BUILTIN_SCRIPT_TEMPLATES, CUSTOM_SCRIPT_TEMPLATES_KEY, firstPlaceholderRange, heavyModeLabel, inputAfterTemplateBadgeClose,
  loadCustomScriptTemplates, normalizeCustomScriptTemplate, removeCustomScriptTemplate,
  resolveTemplateAgent, saveCustomScriptTemplates, upsertCustomScriptTemplate,
  validateScriptTemplateInput, type ScriptTemplate,
  parsePlaceholders, applyPlaceholderValues, replacePlaceholderInText, unfilledPlaceholders,
  loadRecentTemplateApps, rememberTemplateApp,
} from './scriptTemplates'

// node 环境无 localStorage：内存版 polyfill（同 checkinTabs.test.ts 的做法）
class MemStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}
;(globalThis as any).localStorage = new MemStorage()

const custom = (patch: Partial<ScriptTemplate> = {}): ScriptTemplate => ({
  id: 'custom-1',
  name: '我的模板',
  desc: '说明',
  category: '我的模板',
  text: '请处理 {{目标}}',
  agentId: 'dsh',
  heavyMode: 'light',
  method: '先预览再执行',
  custom: true,
  ...patch,
})

describe('scriptTemplates（v0.1.586 脚本模板）', () => {
  beforeEach(() => { localStorage.clear() })

  it('预置模板含卸载检查与卸载清理两步，且占位符可定位', () => {
    const ids = BUILTIN_SCRIPT_TEMPLATES.map(t => t.id)
    expect(ids).toContain('uninstall-check')
    expect(ids).toContain('uninstall-clean')
    const check = BUILTIN_SCRIPT_TEMPLATES.find(t => t.id === 'uninstall-check')!
    const range = firstPlaceholderRange(check.text)
    expect(range).not.toBeNull()
    expect(check.text.slice(range![0], range![1])).toBe('{{应用名}}')
  })

  it('自定义模板归一化：裁剪空白、补默认值、坏数据丢弃', () => {
    expect(normalizeCustomScriptTemplate({
      id: ' custom-1 ', name: ' 模板 ', text: ' 内容 ', agentId: '', heavyMode: 'bad', method: '',
    })).toMatchObject({
      id: 'custom-1', name: '模板', text: '内容', agentId: 'auto', heavyMode: 'auto', method: '直接执行', custom: true,
    })
    expect(normalizeCustomScriptTemplate({ id: 'x', name: '', text: '内容' })).toBeNull()
    expect(normalizeCustomScriptTemplate(null)).toBeNull()
  })

  it('校验：模板名或内容为空给明确提示', () => {
    expect(validateScriptTemplateInput({ name: ' ', text: '内容' })).toBe('请填写模板名')
    expect(validateScriptTemplateInput({ name: '模板', text: ' ' })).toBe('请填写模板内容')
    expect(validateScriptTemplateInput({ name: '模板', text: '内容' })).toBeNull()
  })

  it('自定义模板增删改与本机存储往返', () => {
    const added = upsertCustomScriptTemplate([], custom())
    expect(added).toHaveLength(1)
    const edited = upsertCustomScriptTemplate(added, custom({ name: '改名后', heavyMode: 'heavy' }))
    expect(edited[0]).toMatchObject({ name: '改名后', heavyMode: 'heavy' })
    saveCustomScriptTemplates(edited)
    expect(localStorage.getItem(CUSTOM_SCRIPT_TEMPLATES_KEY)).toContain('改名后')
    expect(loadCustomScriptTemplates()).toHaveLength(1)
    expect(removeCustomScriptTemplate(edited, 'custom-1')).toEqual([])
  })

  it('建议 Agent 在就绪候选时真切换，不在时回退自动', () => {
    expect(resolveTemplateAgent({ agentId: 'dsh' }, ['dsh', 'antigravity'])).toEqual({ targetAgent: 'dsh', fellBack: false })
    expect(resolveTemplateAgent({ agentId: 'codex-desktop' }, ['dsh'])).toEqual({ targetAgent: 'auto', fellBack: true })
    expect(resolveTemplateAgent({ agentId: 'auto' }, [])).toEqual({ targetAgent: 'auto', fellBack: false })
  })

  it('点模板徽标 ×：已应用模板时清空输入内容，无模板时不误清手写内容', () => {
    const applied = { text: '请检查 {{应用或目录}} 的缓存与残留文件' }
    expect(inputAfterTemplateBadgeClose(applied.text, applied)).toBe('')
    expect(inputAfterTemplateBadgeClose('已改过的模板草稿', applied)).toBe('')
    expect(inputAfterTemplateBadgeClose('手写派活', null)).toBe('手写派活')
  })

  it('占位符解析去重保序，补全值套回原文、未填保留占位符', () => {
    expect(parsePlaceholders('处理 {{文件夹路径}} 按 {{命名规则}} 再看 {{文件夹路径}} 和 {{  }}')).toEqual(['文件夹路径', '命名规则'])
    expect(applyPlaceholderValues('处理 {{文件夹路径}} 按 {{命名规则}}', { '文件夹路径': '/tmp/x' }))
      .toBe('处理 /tmp/x 按 {{命名规则}}')
    expect(unfilledPlaceholders('处理 /tmp/x 按 {{命名规则}}')).toEqual(['命名规则'])
    expect(unfilledPlaceholders('处理 /tmp/x')).toEqual([])
  })

  it('补全字段改动实时替换正文：填入、改值、清空放回占位符', () => {
    const t0 = '清理 {{应用名}} 的残留'
    const t1 = replacePlaceholderInText(t0, '应用名', '', '微信')
    expect(t1).toBe('清理 微信 的残留')
    const t2 = replacePlaceholderInText(t1, '应用名', '微信', 'QQ')
    expect(t2).toBe('清理 QQ 的残留')
    expect(replacePlaceholderInText(t2, '应用名', 'QQ', '')).toBe(t0)
    expect(replacePlaceholderInText('手动改过的正文', '应用名', '微信', 'QQ')).toBe('手动改过的正文')
  })

  it('最近应用名本机记住：最新在前、去重、上限 5 个', () => {
    rememberTemplateApp('微信')
    rememberTemplateApp('QQ')
    rememberTemplateApp('微信')
    expect(loadRecentTemplateApps()).toEqual(['微信', 'QQ'])
    for (const n of ['Arc', 'Spotify', 'Chrome', '腾讯会议']) rememberTemplateApp(n)
    expect(loadRecentTemplateApps()).toEqual(['腾讯会议', 'Chrome', 'Spotify', 'Arc', '微信'])
  })

  it('占位符选区只取第一个，无占位符返回 null', () => {
    expect(firstPlaceholderRange('处理 {{目标}} 和 {{规则}}')).toEqual([3, 9])
    expect(firstPlaceholderRange('没有占位符')).toBeNull()
    expect(heavyModeLabel('heavy')).toBe('重活')
    expect(heavyModeLabel('light')).toBe('轻活')
    expect(heavyModeLabel('auto')).toBe('自动轻重')
  })
})
