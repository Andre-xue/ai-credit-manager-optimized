// v0.1.582：供 Key 绑定下拉过滤（语音配置/停用/无 Key/非文本类不进下拉）、
// Claude Code 协议收紧、重名文案去重、旧绑定不合格时可用性 blocked
import { describe, it, expect } from 'vitest'
import {
  agentDef, agentAvailability, bindableAccountsForAgent, bindableAccountLabel,
  accountBindBlockReason, providerSupportsAnthropicProtocol,
  defaultAgentSettings, type AgentDetectResult,
} from './agents'
import type { Account } from './types'

const acct = (p: Partial<Account>): Account => ({
  id: 'a', providerId: 'deepseek', label: 'DeepSeek', mode: 'api',
  encryptedKey: 'enc', note: '[通用型]', createdAt: '', updatedAt: '', ...p,
})
const det = (p: Partial<AgentDetectResult>): AgentDetectResult => ({ id: 'x', installed: true, via: '', path: '', ...p })

describe('bindableAccountsForAgent（v0.1.582）', () => {
  const pi = agentDef('pi')!
  it('语音配置/停用/无 Key/视频型/本地账户被过滤，文本类合格账户保留', () => {
    const accounts = [
      acct({ id: 'ok' }),
      acct({ id: 'voice1', providerId: 'voice-config', label: '语音配置', note: '[语音配置(APP)]' }),
      acct({ id: 'voice2', voiceProvider: 'aliyun', label: '百炼语音' }),
      acct({ id: 'off', enabled: false }),
      acct({ id: 'nokey', encryptedKey: undefined }),
      acct({ id: 'video', note: '[视频型]' }),
      acct({ id: 'image', note: '[生图型]' }),
      acct({ id: 'embed', note: '[嵌入型]' }),
      acct({ id: 'local', providerId: 'local-ollama', label: 'Ollama' }),
      acct({ id: 'text', note: '[文本（文字）型]' }),
      acct({ id: 'vision', note: '[文本（视图）型]' }),
      acct({ id: 'ext', providerId: 'oneai', label: 'One AI', note: '[外接型]' }),
    ]
    expect(bindableAccountsForAgent(pi, accounts).map(a => a.id)).toEqual(['ok', 'text', 'vision', 'ext'])
  })
  it('Claude Code 只收 Anthropic 官方与目录明确支持 Anthropic 协议的账户', () => {
    const claude = agentDef('claude-code')!
    const accounts = [
      acct({ id: 'anth', providerId: 'anthropic', label: 'Claude 官方' }),
      acct({ id: 'oneai', providerId: 'oneai', label: 'One AI', note: '[外接型]' }),
      acct({ id: 'ds', providerId: 'deepseek' }),
      acct({ id: 'sf', providerId: 'siliconflow', label: '硅基流动' }),
      acct({ id: 'tr', providerId: 'tokenrouter', label: 'TokenRouter', note: '[外接型]' }),
    ]
    expect(bindableAccountsForAgent(claude, accounts).map(a => a.id)).toEqual(['anth', 'oneai'])
    expect(providerSupportsAnthropicProtocol(acct({ providerId: 'anthropic' }))).toBe(true)
    expect(providerSupportsAnthropicProtocol(acct({ providerId: 'oneai' }))).toBe(true)
    expect(providerSupportsAnthropicProtocol(acct({ providerId: 'siliconflow' }))).toBe(false)
    expect(accountBindBlockReason(claude, accounts[3])).toContain('Anthropic 协议')
  })
  it('重名账户文案可区分（指纹后四位优先，无指纹用序号）', () => {
    const accounts = [
      acct({ id: 's1', providerId: 'siliconflow', label: '硅基流动', keyFingerprint: 'fp-aaaa1111' }),
      acct({ id: 's2', providerId: 'siliconflow', label: '硅基流动', keyFingerprint: 'fp-bbbb2222' }),
      acct({ id: 's3', providerId: 'siliconflow', label: '硅基流动' }),
    ]
    const labels = accounts.map(a => bindableAccountLabel(a, accounts))
    expect(new Set(labels).size).toBe(3)
    expect(labels[0]).toContain('1111')
    expect(labels[1]).toContain('2222')
    expect(labels[2]).toContain('#3')
    expect(labels[0]).toContain('硅基流动 · 硅基流动 · 通用型')
  })
  it('旧绑定不合格账户时可用性 blocked 并说明原因', () => {
    const claude = agentDef('claude-code')!
    const st = defaultAgentSettings()
    st.enabled['claude-code'] = true
    st.bindings['claude-code'] = { kind: 'account', accountId: 'sf' }
    const avail = agentAvailability(claude, det({ cliPath: '/usr/local/bin/claude' }), st, [acct({ id: 'sf', providerId: 'siliconflow', label: '硅基流动' })])
    expect(avail.state).toBe('blocked')
    expect(avail.reason).toContain('Anthropic 协议')
    const st2 = defaultAgentSettings()
    st2.enabled['pi'] = true
    st2.bindings['pi'] = { kind: 'account', accountId: 'off' }
    const avail2 = agentAvailability(pi, det({ cliPath: '/bin/pi' }), st2, [acct({ id: 'off', enabled: false })])
    expect(avail2.state).toBe('blocked')
    expect(avail2.reason).toContain('已停用')
  })
})
