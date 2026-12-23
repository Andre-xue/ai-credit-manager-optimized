import { describe, it, expect } from 'vitest'
import { AGENT_MODEL_SPECS, parseAgentModelList, agyLoginFromModels } from './agentModels'
import { buildCliInvocation } from './agents'

describe('717 工作台模型选择', () => {
  it('agy/opencode/pi 动态清单，claude 别名，codex/kimi/qwen 只默认不造假', () => {
    expect(AGENT_MODEL_SPECS.antigravity.listArgs).toEqual(['models'])
    expect(AGENT_MODEL_SPECS.opencode.listArgs).toEqual(['models'])
    expect(AGENT_MODEL_SPECS['claude-code'].fallback).toEqual(['sonnet', 'opus', 'haiku'])
    expect(AGENT_MODEL_SPECS['codex-desktop'].fallback).toEqual([])
    expect(AGENT_MODEL_SPECS.dsh).toBeUndefined()
  })
  it('解析 agy models slug 行', () => {
    expect(parseAgentModelList('gemini-3.5-flash-medium Gemini 3.5 Flash (Medium)\nclaude-sonnet-4-6 Claude Sonnet 4.6\n'))
      .toEqual(['gemini-3.5-flash-medium', 'claude-sonnet-4-6'])
  })
  it('agy 登录判定：有清单=已登录，提示登录=未登录', () => {
    expect(agyLoginFromModels(0, 'gemini-3.5-flash-medium x')).toBe('yes')
    expect(agyLoginFromModels(1, 'Please sign in first')).toBe('no')
    expect(agyLoginFromModels(0, '')).toBe('unknown')
  })
  it('各 CLI 模型参数拼装，默认不传', () => {
    expect(buildCliInvocation('antigravity', 't', undefined, { model: 'gemini-x' })?.args).toContain('--model')
    expect(buildCliInvocation('claude-code', 't', undefined, { model: 'opus' })?.args).toEqual(['--model', 'opus', '-p', 't'])
    expect(buildCliInvocation('codex-desktop', 't', undefined, { model: 'gpt-x' })?.args).toContain('-m')
    expect(buildCliInvocation('kimi-code', 't')?.args).toEqual(['-p', 't'])
    expect(buildCliInvocation('opencode', 't', undefined, { model: 'a/b' })?.args).toEqual(['run', '-m', 'a/b', 't'])
  })
})
