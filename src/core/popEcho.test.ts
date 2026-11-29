import { describe, expect, it } from 'vitest'
import {
  composePopEcho, popEchoModelName, popEchoPlatformName, popEchoReasoningLabel, popEchoTypeLabel,
  POP_ECHO_FALLBACK_TYPE, POP_ECHO_NO_MODEL,
} from './popEcho'

describe('popEchoModelName（v0.1.543：模型段永不缺失）', () => {
  it('当前模型不在当前目录清单里：回落原始 engineId，不丢段', () => {
    expect(popEchoModelName({
      isAccount: true, selectedEngineName: null, engineId: 'deepseek-v4.1-flash', engineEcho: null,
    })).toBe('deepseek-v4.1-flash')
  })

  it('清单里查不到但有同 id 回显名：用回显名', () => {
    expect(popEchoModelName({
      isAccount: true, selectedEngineName: null,
      engineId: 'glm-5.3', engineEcho: { id: 'glm-5.3', name: 'GLM-5.3' },
    })).toBe('GLM-5.3')
  })

  it('回显名 id 与当前 engineId 不一致时不用（防串号）', () => {
    expect(popEchoModelName({
      isAccount: true, selectedEngineName: null,
      engineId: 'glm-5.2', engineEcho: { id: 'glm-5.3', name: 'GLM-5.3' },
    })).toBe('glm-5.2')
  })

  it('清单里有已选引擎：用清单显示名（最高优先）', () => {
    expect(popEchoModelName({
      isAccount: true, selectedEngineName: 'GLM-5.3 Flash',
      engineId: 'glm-5.3-flash', engineEcho: { id: 'glm-5.3-flash', name: '旧名' },
    })).toBe('GLM-5.3 Flash')
  })

  it('重启后 engineId 为空（选择未恢复前）：占位段，不空', () => {
    expect(popEchoModelName({ isAccount: true, selectedEngineName: null, engineId: '', engineEcho: null }))
      .toBe(POP_ECHO_NO_MODEL)
  })

  it('非账户平台未选/平台不匹配：占位段；正常时用选项模型名', () => {
    expect(popEchoModelName({ isAccount: false, optionModelName: null })).toBe(POP_ECHO_NO_MODEL)
    expect(popEchoModelName({ isAccount: false, optionModelName: '' })).toBe(POP_ECHO_NO_MODEL)
    expect(popEchoModelName({ isAccount: false, optionModelName: 'deepseek-v4.1-flash-1017-free' }))
      .toBe('deepseek-v4.1-flash-1017-free')
  })
})

describe('popEchoTypeLabel（v0.1.543：类型段去「型」、永不缺失）', () => {
  it('去掉尾字「型」', () => {
    expect(popEchoTypeLabel('文本（文字）型')).toBe('文本（文字）')
    expect(popEchoTypeLabel('文本（视图）型')).toBe('文本（视图）')
    expect(popEchoTypeLabel('生图型')).toBe('生图')
    expect(popEchoTypeLabel('通用型')).toBe('通用')
  })

  it('无「型」尾字的原样（免费模型）', () => {
    expect(popEchoTypeLabel('免费模型')).toBe('免费模型')
  })

  it('分类未知时先用存档类型', () => {
    expect(popEchoTypeLabel(null, '生图型')).toBe('生图')
    expect(popEchoTypeLabel('', '文本（视图）型')).toBe('文本（视图）')
  })

  it('分类与存档都未知：回落「通用」不许空', () => {
    expect(popEchoTypeLabel(null)).toBe(POP_ECHO_FALLBACK_TYPE)
    expect(popEchoTypeLabel(undefined, null)).toBe('通用')
  })
})

describe('popEchoPlatformName（09:46 定：平台段简称）', () => {
  it('首批映射走 providers 的 echoName', () => {
    expect(popEchoPlatformName('硅基流动', 'siliconflow')).toBe('硅基')
    expect(popEchoPlatformName('移动云 MoMA', 'moma')).toBe('MoMA')
    expect(popEchoPlatformName('OpenRouter', 'openrouter')).toBe('OR')
    expect(popEchoPlatformName('TokenRouter', 'tokenrouter')).toBe('TR')
    expect(popEchoPlatformName('One AI', 'oneai')).toBe('OneAI')
    expect(popEchoPlatformName('AnyAPI', 'anyapi')).toBe('AnyAPI')
  })

  it('APIsFreeLLM 通道平台名单独映射 FreeLLM', () => {
    expect(popEchoPlatformName('APIsFreeLLM')).toBe('FreeLLM')
  })

  it('未映射平台回落平台名本身（本身已短）', () => {
    expect(popEchoPlatformName('DeepSeek', 'deepseek')).toBe('DeepSeek')
    expect(popEchoPlatformName('WorkBuddy')).toBe('WorkBuddy')
    expect(popEchoPlatformName('Ollama')).toBe('Ollama')
  })
})

describe('popEchoReasoningLabel（09:46 定：推理段只留状态词）', () => {
  it('Off 显示「关闭」，其余为档位词本身，无「推理」二字', () => {
    expect(popEchoReasoningLabel('Off')).toBe('关闭')
    expect(popEchoReasoningLabel('Low')).toBe('Low')
    expect(popEchoReasoningLabel('High')).toBe('High')
    expect(popEchoReasoningLabel('Max')).toBe('Max')
  })
})

describe('composePopEcho（四段齐全，最终形态：简称 · 类型 · 模型 · 状态词）', () => {
  it('平台、类型、模型、推理四段都在', () => {
    const echo = composePopEcho({
      platformName: popEchoPlatformName('GLM', 'glm'), category: '文本（文字）型',
      model: { isAccount: true, selectedEngineName: 'GLM-5.3 Flash', engineId: 'glm-5.3-flash' },
      reasoningLabel: popEchoReasoningLabel('High'),
    })
    expect(echo).toBe('GLM · 文本（文字） · GLM-5.3 Flash · High')
  })

  it('Ethan 09:36 截图场景修复后：四段齐全（原截图只有平台+推理两段）', () => {
    const echo = composePopEcho({
      platformName: popEchoPlatformName('DeepSeek', 'deepseek'), category: '通用型',
      model: { isAccount: true, selectedEngineName: null, engineId: 'deepseek-v4.1-flash', engineEcho: null },
      reasoningLabel: popEchoReasoningLabel('High'),
    })
    expect(echo).toBe('DeepSeek · 通用 · deepseek-v4.1-flash · High')
  })

  it('目录未到达（存档恢复中）：类型用存档、模型用存档回显名', () => {
    const echo = composePopEcho({
      platformName: 'DeepSeek', category: null, savedType: '文本（文字）型',
      model: { isAccount: true, selectedEngineName: null, engineId: 'deepseek-chat', engineEcho: { id: 'deepseek-chat', name: 'DeepSeek Chat' } },
      reasoningLabel: popEchoReasoningLabel('High'),
    })
    expect(echo).toBe('DeepSeek · 文本（文字） · DeepSeek Chat · High')
  })

  it('什么都没选：四段仍齐（类型回落通用、模型占位、推理关闭）', () => {
    const echo = composePopEcho({
      platformName: '免费模型', category: null,
      model: { isAccount: false, optionModelName: null },
      reasoningLabel: popEchoReasoningLabel('Off'),
    })
    expect(echo).toBe('免费模型 · 通用 · 未选模型 · 关闭')
  })
})

describe('popEchoSegments 空段根治（v0.1.547：录屏坏例「免费模型 · 免费模型 · · 关闭」）', () => {
  it('选了免费分类未选模型：平台段不许被分类名冒充、模型段不许空', () => {
    const echo = composePopEcho({
      // 旧调用方在 currentPlatform 为空时拿 t(category) 兜底平台段
      platformName: '免费模型', category: null, savedType: '免费模型',
      model: { isAccount: false, optionModelName: null },
      reasoningLabel: popEchoReasoningLabel('Off'),
    })
    expect(echo).toBe('未选平台 · 免费模型 · 未选模型 · 关闭')
    expect(echo.split(' · ').every(s => s.trim().length > 0)).toBe(true)
  })

  it('平台段为空串：换「未选平台」占位', () => {
    const echo = composePopEcho({
      platformName: '', category: '通用型',
      model: { isAccount: false, optionModelName: 'some-model' },
      reasoningLabel: popEchoReasoningLabel('Low'),
    })
    expect(echo).toBe('未选平台 · 通用 · some-model · Low')
  })

  it('平台段与当前分类同名（已选分类未选平台）：换占位，不与类型段重复', () => {
    const echo = composePopEcho({
      platformName: '文本（文字）型', category: '文本（文字）型',
      model: { isAccount: true, selectedEngineName: null, engineId: '', engineEcho: null },
      reasoningLabel: popEchoReasoningLabel('Off'),
    })
    expect(echo).toBe('未选平台 · 文本（文字） · 未选模型 · 关闭')
  })

  it('已选真实平台与模型时不受影响（平台名与分类不同名照常显示）', () => {
    const echo = composePopEcho({
      platformName: 'Inferbase', category: '免费模型',
      model: { isAccount: false, optionModelName: 'deepseek-v4.1-flash' },
      reasoningLabel: popEchoReasoningLabel('Off'),
    })
    expect(echo).toBe('Inferbase · 免费模型 · deepseek-v4.1-flash · 关闭')
  })
})
