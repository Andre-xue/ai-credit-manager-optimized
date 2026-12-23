import {
  AGENT_REGISTRY,
  agentDef,
  buildCliInvocation,
  defaultAgentSettings,
  agentAvailability,
  quotaGate,
  capCheck,
  buildShellEnv,
  parseDelegation,
  pickStartable,
  isHeavyTask,
  parseCliUsage,
  summarizeLedger,
  ledgerSpentSince,
  loadAgentSettings,
  saveAgentSettings,
  markAgentVerified,
  loginStateText,
  loadDispatchDraft,
  saveDispatchDraft,
  resolveDispatchDraft,
  defaultDispatchDraft,
  nextCardWorkdirOnSettingsChange,
  type AgentDispatchDraft,
  multiAccountCapable,
  normalizeAccountEntries,
  entryEnvPairs,
  entryCredDecision,
  loginCommandFor,
  nativeEntryId,
  entryDisplayName,
  renameAccountEntry,
  setEntryIdentity,
  resolveBotExecutor,
  resolveBotVerifier,
  entryDeleteConfirmText,
  entryDeleteNotice,
  fillLoginGuide,
  type AgentSettings,
  type AgentLedgerEntry,
  bindableAccountsForAgent,
  bindableAccountLabel,
  accountBindBlockReason,
  providerSupportsAnthropicProtocol,
  type AgentDetectResult,
  kimiCodeRouteForAccount,
  kimiCodeUnverifiedSuffix,
  kimiCodeProtocolHint,
} from './agents'
import { Account } from './types'
import { describe, it, expect } from 'vitest'

const acct = (id: string, providerId: string, extra: Partial<Account> = {}): Account => ({
  id, providerId, label: `账户-${id}`, mode: 'api', encryptedKey: 'cipher-x',
  createdAt: '2026-01-01', updatedAt: '2026-01-01', ...extra,
})

const settings = (patch: Partial<AgentSettings> = {}): AgentSettings => ({
  ...defaultAgentSettings(), ...patch,
})

const det = (id: string, installed = true) => ({ id, installed, via: installed ? 'cli' : '', path: '' })

describe('注册表分类与资格', () => {
  it('两类齐全：账号型 6 家（含 DevEco）、空壳型 5 家', () => {
    expect(AGENT_REGISTRY.filter(a => a.kind === 'account').map(a => a.id))
      .toEqual(['dsh', 'antigravity', 'codex-desktop', 'deveco', 'workbuddy-app', 'qoder-app'])
    expect(AGENT_REGISTRY.filter(a => a.kind === 'shell').map(a => a.id))
      .toEqual(['pi', 'opencode', 'qwen-code', 'kimi-code', 'claude-code'])
  })
  it('资格如实标注：Claude Code 免费不含、Codex 免费限量、Antigravity 模型下线提示', () => {
    expect(agentDef('claude-code')?.qualification).toContain('免费档不含')
    expect(agentDef('codex-desktop')?.qualification).toContain('免费档可用')
    expect(agentDef('antigravity')?.qualification).toContain('2026-11-30')
  })
  it('CLI 派活命令按官方约定', () => {
    expect(buildCliInvocation('pi', '干活')).toEqual({ command: 'pi', args: ['-p', '干活'] })
    expect(buildCliInvocation('opencode', '干活')).toEqual({ command: 'opencode', args: ['run', '干活'] })
    expect(buildCliInvocation('qwen-code', '干活')).toEqual({ command: 'qwen', args: ['-p', '干活'] })
    expect(buildCliInvocation('claude-code', '干活')).toEqual({ command: 'claude', args: ['-p', '干活'] })
    expect(buildCliInvocation('kimi-code', '干活')?.command).toBe('kimi')
    // v0.1.509：DSH 有官方 headless 通道（形式在 agentTier.test.ts 详测）；真无调用形式的是纯桌面型
    expect(buildCliInvocation('dsh', '干活')).toEqual({ command: 'dsh', args: ['--profile', 'headless', '--json', '干活'] })
    expect(buildCliInvocation('workbuddy-app', '干活')).toBeNull()
  })
})

describe('可用性判定', () => {
  const pi = agentDef('pi')!
  const cc = agentDef('claude-code')!
  const dsh = agentDef('dsh')!
  it('未安装 → not-installed 带安装指引', () => {
    const r = agentAvailability(pi, det('pi', false), settings(), [])
    expect(r.state).toBe('not-installed')
    expect(r.reason).toContain('npm install')
  })
  it('已装未启用 → disabled', () => {
    expect(agentAvailability(pi, det('pi'), settings(), []).state).toBe('disabled')
  })
  it('空壳型未绑定 → blocked；Claude Code 写明免费档不含', () => {
    const s = settings({ enabled: { 'claude-code': true, pi: true } })
    const r = agentAvailability(cc, det('claude-code'), s, [])
    expect(r.state).toBe('blocked')
    expect(r.reason).toContain('免费档不含')
    expect(agentAvailability(pi, det('pi'), s, []).state).toBe('blocked')
  })
  it('绑定已删除账户 → blocked；绑定免费路线 → ready', () => {
    const s = settings({
      enabled: { pi: true },
      bindings: { pi: { kind: 'account', accountId: 'gone' } },
    })
    expect(agentAvailability(pi, det('pi'), s, []).state).toBe('blocked')
    const s2 = settings({ enabled: { pi: true }, bindings: { pi: { kind: 'free' } } })
    expect(agentAvailability(pi, det('pi'), s2, []).state).toBe('ready')
  })
  it('627 Kimi Code 自身登录：未绑定明示 Plus/免费档无额度，选 self 即 ready 且不注入 Key', () => {
    const kimi = agentDef('kimi-code')!
    expect(kimi.selfLogin).toBe(true)
    expect(kimi.loginCommandNative).toBe('kimi login')
    expect(kimi.qualification).toContain('免费档无')
    const s = settings({ enabled: { 'kimi-code': true } })
    const blocked = agentAvailability(kimi, det('kimi-code'), s, [])
    expect(blocked.state).toBe('blocked')
    expect(blocked.reason).toContain('Plus 周额度')
    const s2 = settings({ enabled: { 'kimi-code': true }, bindings: { 'kimi-code': { kind: 'self' } } })
    const ready = agentAvailability(kimi, det('kimi-code'), s2, [])
    expect(ready.state).toBe('ready')
    expect(ready.reason).toContain('不注入 Key')
    expect(buildShellEnv({ kind: 'self' }, undefined, undefined)).toEqual({})
  })
  it('账号型启用即 ready（v0.1.517：DSH 改走官方 API 路线，不再写免 Key）', () => {
    const s = settings({ enabled: { dsh: true } })
    const r = agentAvailability(dsh, det('dsh'), s, [])
    expect(r.state).toBe('ready')
    expect(r.reason).toContain('官方 API')
    expect(r.reason).not.toContain('免 Key')
    // 其余账号登录型（Codex）仍是自身登录免 Key 口径
    const s2 = settings({ enabled: { 'codex-desktop': true } })
    const r2 = agentAvailability(agentDef('codex-desktop')!, det('codex-desktop'), s2, [])
    expect(r2.state).toBe('ready')
    expect(r2.reason).toContain('免 Key')
  })
})

describe('额度护栏', () => {
  const pi = agentDef('pi')!
  const accounts = [acct('a1', 'deepseek')]
  it('只走免费 + 绑定付费账户 → 必须人工放行', () => {
    const s = settings()
    const g = quotaGate(s, pi, { kind: 'account', accountId: 'a1' }, accounts)
    expect(g.decision).toBe('approval')
    if (g.decision === 'approval') expect(g.reason).toContain('账户-a1')
  })
  it('免费路线 / 自身登录 / 关掉只走免费 → 直过', () => {
    const s = settings()
    expect(quotaGate(s, pi, { kind: 'free' }, accounts).decision).toBe('pass')
    expect(quotaGate(s, pi, { kind: 'self' }, accounts).decision).toBe('pass')
    const s2 = settings({ quota: { ...s.quota, freeOnly: false } })
    expect(quotaGate(s2, pi, { kind: 'account', accountId: 'a1' }, accounts).decision).toBe('pass')
  })
  it('上限：stop 挡、notify 只提醒、未超 ok', () => {
    const s = settings({ quota: { freeOnly: true, perSessionCap: 10, dailyCap: 20, overLimit: 'stop' } })
    expect(capCheck(s, 5, 5)).toBe('ok')
    expect(capCheck(s, 20, 0)).toBe('over-stop')
    expect(capCheck(s, 0, 10)).toBe('over-stop')
    const s2 = settings({ quota: { ...s.quota, overLimit: 'notify' } })
    expect(capCheck(s2, 25, 0)).toBe('over-notify')
  })
})

describe('环境变量注入', () => {
  it('免费路线给 Zen 端点，不带任何用户 Key', () => {
    const env = buildShellEnv({ kind: 'free' }, undefined, undefined)
    expect(env.OPENAI_BASE_URL).toContain('opencode.ai')
    expect(env.OPENAI_API_KEY).toBe('public')
  })
  it('自身登录不注入', () => {
    expect(buildShellEnv({ kind: 'self' }, undefined, undefined)).toEqual({})
  })
  it('OpenAI 兼容账户注入 OPENAI_*，Anthropic 账户注入 ANTHROPIC_*（去掉 /v1）', () => {
    const ds = acct('a1', 'deepseek')
    const env = buildShellEnv({ kind: 'account', accountId: 'a1' }, ds, 'sk-test-123')
    expect(env.OPENAI_API_KEY).toBe('sk-test-123')
    expect(env.OPENAI_BASE_URL).toBe('https://api.deepseek.com/v1')
    const an = acct('a2', 'anthropic')
    const env2 = buildShellEnv({ kind: 'account', accountId: 'a2' }, an, 'sk-ant-1')
    expect(env2.ANTHROPIC_API_KEY).toBe('sk-ant-1')
    expect(env2.ANTHROPIC_BASE_URL).toBe('https://api.anthropic.com')
    expect(env2.OPENAI_API_KEY).toBeUndefined()
  })
})

describe('# 委派解析', () => {
  it('#名称 / #id 命中并剥离前缀', () => {
    expect(parseDelegation('#DSH 修一下构建')).toMatchObject({ agentId: 'dsh', taskText: '修一下构建' })
    expect(parseDelegation('#claude-code 写个脚本')).toMatchObject({ agentId: 'claude-code', taskText: '写个脚本' })
    expect(parseDelegation('#Pi 干活')).toMatchObject({ agentId: 'pi', taskText: '干活' })
  })
  it('带空格的名称（Codex 桌面端）按最长前缀命中', () => {
    expect(parseDelegation('#Codex 桌面端 看一下这个报错')).toMatchObject({ agentId: 'codex-desktop', taskText: '看一下这个报错' })
    expect(parseDelegation('#Claude Code 写脚本')).toMatchObject({ agentId: 'claude-code', taskText: '写脚本' })
  })
  it('未知 # 标记如实回报 unknownToken；无 # 时 agentId 为空', () => {
    const r = parseDelegation('#不存在 干活')
    expect(r.agentId).toBeNull()
    expect(r.unknownToken).toBe('不存在')
    expect(parseDelegation('普通任务')).toMatchObject({ agentId: null, unknownToken: null })
  })
})

describe('调度：并行上限与重活锁', () => {
  const T = (id: string, heavy: boolean, status = 'queued') => ({ id, heavy, status })
  it('并行上限 3：4 个轻活只放 3 个', () => {
    expect(pickStartable([T('1', false), T('2', false), T('3', false), T('4', false)], 3)).toEqual(['1', '2', '3'])
  })
  it('已有 2 个在跑，只补 1 个', () => {
    const tasks = [T('r1', false, 'running'), T('r2', false, 'running'), T('q1', false), T('q2', false)]
    expect(pickStartable(tasks, 3)).toEqual(['q1'])
  })
  it('重活锁：一个重活在跑，第二个重活排队，轻活照常', () => {
    const tasks = [T('h1', true, 'running'), T('h2', true), T('l1', false)]
    expect(pickStartable(tasks, 3)).toEqual(['l1'])
  })
  it('两个重活排队时只放一个', () => {
    expect(pickStartable([T('h1', true), T('h2', true), T('l1', false)], 3)).toEqual(['h1', 'l1'])
  })
  it('isHeavyTask 关键词与手动标', () => {
    expect(isHeavyTask('帮我跑一下构建')).toBe(true)
    expect(isHeavyTask('run the tests please')).toBe(true)
    expect(isHeavyTask('写一首诗')).toBe(false)
    expect(isHeavyTask('写一首诗', true)).toBe(true)
    expect(isHeavyTask('帮我跑一下构建', false)).toBe(false)
  })
})

describe('v0.1.511（②）：已验证标记与登录态文案', () => {
  it('markAgentVerified 幂等：首次时间保留、再标记不覆盖', () => {
    const s0 = defaultAgentSettings()
    const s1 = markAgentVerified(s0, 'antigravity', 111)
    expect(s1.verifiedAgents).toEqual({ antigravity: 111 })
    const s2 = markAgentVerified(s1, 'antigravity', 222)
    expect(s2.verifiedAgents).toEqual({ antigravity: 111 })
    expect(markAgentVerified(s1, 'dsh', 333).verifiedAgents).toEqual({ antigravity: 111, dsh: 333 })
  })
  it('标记随 settings 存读往返不丢（510 落盘口径）', () => {
    const s = markAgentVerified(defaultAgentSettings(), 'antigravity', 999)
    saveAgentSettings(s)
    const back = loadAgentSettings()
    expect(back.verifiedAgents?.antigravity).toBe(999)
  })
  it('loginStateText：钥匙串口径不再说「读不到」、已验证优先', () => {
    expect(loginStateText('yes')).toBe('已登录')
    expect(loginStateText('no')).toBe('未登录')
    expect(loginStateText('unknown', { probeMissing: 'unknown' })).toBe('钥匙串保管，魔方读不到')
    expect(loginStateText('unknown', { probeMissing: 'unknown' })).not.toBe('读不到')
    expect(loginStateText('unknown', { probeMissing: 'unknown', verifiedAt: 5 })).toBe('已验证（派活成功）')
    expect(loginStateText(undefined)).toBe('检测中…')
  })
  it('DSH 指引（v0.1.517 新口径）：无终端登录命令，改走条目绑 Key / 网页版存 Key', () => {
    const dsh = agentDef('dsh')!
    expect(dsh.loginCommandNative).toBeUndefined()
    expect(dsh.loginCommandIsolated).toBeUndefined()
    expect(dsh.loginGuide).toContain('绑定 Key 管理里的 DeepSeek 账户')
    expect(dsh.loginGuide).toContain('网页版')
    expect(dsh.loginGuide).not.toContain('dsh web')
  })
})

describe('v0.1.512（④）：Antigravity HOME 型多条目', () => {
  it('Antigravity 开多条目且注册表不再有「仅单账户」限制', () => {
    const agy = agentDef('antigravity')!
    expect(agy.credIsolation).toBe('home')
    expect(multiAccountCapable(agy)).toBe(true)
    expect(agy.multiAccountNote).toBeUndefined()
    expect(agentDef('dsh')!.credIsolation).toBe('env')
    expect(agentDef('codex-desktop')!.credIsolation).toBe('env')
    expect(multiAccountCapable(agentDef('workbuddy-app')!)).toBe(false)
  })
  it('条目归一化补 Antigravity 原生条目（与 DSH/Codex 同口径）', () => {
    const entries = normalizeAccountEntries([])
    const agy = entries.find(e => e.id === nativeEntryId('antigravity'))
    expect(agy).toMatchObject({ agentId: 'antigravity', credDir: 'native', enabled: true })
  })
  it('entryEnvPairs：HOME 型注入 HOME、env 型注入凭据变量、原生/无目录不注入', () => {
    const agy = agentDef('antigravity')!
    const dsh = agentDef('dsh')!
    const ent = (agentId: string, credDir: 'native' | 'isolated') => ({
      id: 'e1', agentId, label: '条目', credDir, enabled: true, createdAt: 1,
    })
    expect(entryEnvPairs(agy, ent('antigravity', 'isolated'), '/home/u/.ai-credit-manager/agents/creds/antigravity/e1'))
      .toEqual([['HOME', '/home/u/.ai-credit-manager/agents/creds/antigravity/e1']])
    expect(entryEnvPairs(dsh, ent('dsh', 'isolated'), '/x/dsh/e1')).toEqual([['DSH_HOME', '/x/dsh/e1']])
    expect(entryEnvPairs(agy, ent('antigravity', 'native'), '/x')).toEqual([])
    expect(entryEnvPairs(agy, ent('antigravity', 'isolated'), '')).toEqual([])
  })
  it('隔离条目登录命令：Antigravity 走 HOME={dir} agy', () => {
    const agy = agentDef('antigravity')!
    const ent = (credDir: 'native' | 'isolated') => ({
      id: 'e2', agentId: 'antigravity', label: '条目', credDir, enabled: true, createdAt: 1,
    })
    expect(loginCommandFor(agy, ent('isolated'), '/dir/agy/e2')).toBe('HOME=/dir/agy/e2 agy')
    expect(loginCommandFor(agy, ent('native'), '')).toBe('agy')
  })
  // v0.1.533 问题一：派活前置检查裁决——目录真缺失与还没登录必须分开报，
  // 旧误报文案「读不到该账户的凭据目录」不许再出现
  it('entryCredDecision：未登录的隔离条目报「还没登录」并带真实路径的登录命令全文', () => {
    const agy = agentDef('antigravity')!
    const dir = '/Users/u/.ai-credit-manager/agents/creds/antigravity/ent-antigravity-x-0'
    const ent = { id: 'ent-antigravity-x-0', agentId: 'antigravity', label: '账号A', credDir: 'isolated' as const, enabled: true, createdAt: 1 }
    const d = entryCredDecision(agy, ent, { dirPath: dir, dirExists: true, login: 'no' })
    expect(d.ok).toBe(false)
    if (!d.ok) {
      expect(d.error).toContain('还没登录')
      expect(d.error).toContain(`HOME=${dir} agy`)
      expect(d.error).not.toContain('读不到该账户的凭据目录')
    }
  })
  it('entryCredDecision：凭据目录真的不在了报目录问题 + 自愈指引（删卡重加）', () => {
    const agy = agentDef('antigravity')!
    const dir = '/Users/u/.ai-credit-manager/agents/creds/antigravity/ent-antigravity-x-0'
    const ent = { id: 'ent-antigravity-x-0', agentId: 'antigravity', label: '账号A', credDir: 'isolated' as const, enabled: true, createdAt: 1 }
    for (const st of [
      { dirPath: dir, dirExists: false, login: 'unknown' as const },
      undefined,
    ]) {
      const d = entryCredDecision(agy, ent, st)
      expect(d.ok).toBe(false)
      if (!d.ok) {
        expect(d.error).toContain('凭据目录不见了')
        expect(d.error).toContain('删掉这张账户卡')
        expect(d.error).toContain('重新添加账户')
        expect(d.error).not.toContain('读不到该账户的凭据目录')
      }
    }
  })
  it('entryCredDecision：目录在、登录态未知（agy 口径）→ 放行并注入 HOME', () => {
    const agy = agentDef('antigravity')!
    const dir = '/Users/u/.ai-credit-manager/agents/creds/antigravity/ent-antigravity-x-0'
    const ent = { id: 'ent-antigravity-x-0', agentId: 'antigravity', label: '账号A', credDir: 'isolated' as const, enabled: true, createdAt: 1 }
    const d = entryCredDecision(agy, ent, { dirPath: dir, dirExists: true, login: 'unknown' })
    expect(d).toEqual({ ok: true, pairs: [['HOME', dir]] })
  })
  it('entryCredDecision：DSH 隔离条目现查到目录即放行（DSH_HOME 注入），目录没了同样分开报', () => {
    const dsh = agentDef('dsh')!
    const ent = { id: 'ent-dsh-x-0', agentId: 'dsh', label: '账号B', credDir: 'isolated' as const, enabled: true, createdAt: 1 }
    expect(entryCredDecision(dsh, ent, { dirPath: '/x/dsh/e1', dirExists: true, login: 'unknown' }))
      .toEqual({ ok: true, pairs: [['DSH_HOME', '/x/dsh/e1']] })
    const d = entryCredDecision(dsh, ent, { dirPath: '/x/dsh/e1', dirExists: false, login: 'unknown' })
    expect(d.ok).toBe(false)
    if (!d.ok) expect(d.error).toContain('凭据目录不见了')
  })
  it('entryCredDecision：原生条目只拦确定未登录，其余放行且不注入', () => {
    const codex = agentDef('codex-desktop')!
    const ent = { id: 'native-codex-desktop', agentId: 'codex-desktop', label: '默认（现有登录）', credDir: 'native' as const, enabled: true, createdAt: 0 }
    const d = entryCredDecision(codex, ent, { dirPath: '/Users/u/.codex', dirExists: true, login: 'no' })
    expect(d.ok).toBe(false)
    if (!d.ok) {
      expect(d.error).toContain('还没登录')
      expect(d.error).toContain('codex login')
    }
    expect(entryCredDecision(codex, ent, { dirPath: '/Users/u/.codex', dirExists: true, login: 'unknown' }))
      .toEqual({ ok: true, pairs: [] })
    expect(entryCredDecision(codex, ent, undefined)).toEqual({ ok: true, pairs: [] })
  })
})

describe('用量解析与账本汇总', () => {
  it('Claude Code JSON 输出解析 usage', () => {
    const out = '前置输出\n{"type":"result","usage":{"input_tokens":1200,"output_tokens":300},"total_cost_usd":0.02}'
    expect(parseCliUsage(out)).toEqual({ inputTokens: 1200, outputTokens: 300, costUsd: 0.02 })
    expect(parseCliUsage('普通文本没有 JSON')).toBeNull()
  })
  it('汇总：账号型只计任务数不计金额；空壳型按账户汇总', () => {
    const entries: AgentLedgerEntry[] = [
      { id: '1', taskId: 't1', agentId: 'dsh', agentName: 'dsh', kind: 'account', startedAt: 100, endedAt: 200, durationMs: 1000, status: 'manual', costYuan: null },
      { id: '2', taskId: 't2', agentId: 'pi', agentName: 'Pi', kind: 'shell', accountId: 'a1', accountLabel: '账户-a1', startedAt: 100, endedAt: 300, durationMs: 2000, status: 'done', costYuan: 0.5 },
      { id: '3', taskId: 't3', agentId: 'pi', agentName: 'Pi', kind: 'shell', accountId: 'a1', accountLabel: '账户-a1', startedAt: 100, endedAt: 300, durationMs: 500, status: 'done', costYuan: null },
    ]
    const s = summarizeLedger(entries)
    expect(s.totalTasks).toBe(3)
    expect(s.totalCostYuan).toBeCloseTo(0.5)
    expect(s.accountKindAgents).toEqual([{ agentId: 'dsh', agentName: 'DSH', tasks: 1, durationMs: 1000 }])
    expect(s.byAgent.find(a => a.agentId === 'dsh')?.agentName).toBe('DSH')
    expect(s.byAccount).toEqual([{ accountId: 'a1', accountLabel: '账户-a1', tasks: 2, costYuan: 0.5, costUsd: 0, tokens: 0 }])
    expect(ledgerSpentSince(entries, 50)).toBeCloseTo(0.5)
    expect(ledgerSpentSince(entries, 1000)).toBe(0)
  })
})

describe('v0.1.515：条目改名与身份', () => {
  it('entryDisplayName：没改名回落默认名、改名用新名、纯空白名回落', () => {
    const s = defaultAgentSettings()
    const e = s.accounts.find(x => x.agentId === 'antigravity')!
    expect(entryDisplayName(e)).toBe('默认（现有登录）')
    expect(entryDisplayName({ ...e, customLabel: '主号' })).toBe('主号')
    expect(entryDisplayName({ ...e, customLabel: '  ' })).toBe('默认（现有登录）')
  })
  it('renameAccountEntry：改名只动目标条目、id 与凭据目录不变；清空回落默认名；没变化返回原引用', () => {
    const s0 = defaultAgentSettings()
    const target = s0.accounts.find(x => x.agentId === 'dsh')!
    const s1 = renameAccountEntry(s0, target.id, '  小号  ')
    const renamed = s1.accounts.find(x => x.id === target.id)!
    expect(renamed.customLabel).toBe('小号')
    expect(renamed.id).toBe(target.id)
    expect(renamed.credDir).toBe(target.credDir)
    expect(entryDisplayName(renamed)).toBe('小号')
    expect(s1.accounts.filter(x => x.id !== target.id)).toEqual(s0.accounts.filter(x => x.id !== target.id))
    const s2 = renameAccountEntry(s1, target.id, '')
    expect(entryDisplayName(s2.accounts.find(x => x.id === target.id)!)).toBe('默认（现有登录）')
    expect(renameAccountEntry(s0, target.id, '')).toBe(s0)
  })
  it('改名与身份随 settings 存读往返不丢', () => {
    const s0 = defaultAgentSettings()
    const target = s0.accounts.find(x => x.agentId === 'codex-desktop')!
    const s1 = setEntryIdentity(renameAccountEntry(s0, target.id, '工作号'), target.id, 'x998***@gmail.com')
    saveAgentSettings(s1)
    const back = loadAgentSettings()
    const e = back.accounts.find(x => x.id === target.id)!
    expect(entryDisplayName(e)).toBe('工作号')
    expect(e.identity).toBe('x998***@gmail.com')
    expect(setEntryIdentity(s1, target.id, 'x998***@gmail.com')).toBe(s1)
  })
})

describe('v0.1.515：parseCliUsage 认 agy 嵌套 usage', () => {
  it('result.usage（全程总量、在最后一行）优先命中', () => {
    const out = [
      '{"event":"step_update","step_update":{"step_index":8,"step_type":"agent_response","usage":{"input_tokens":2768,"output_tokens":810,"total_tokens":3578}}}',
      '{"event":"result","result":{"status":"SUCCESS","response":"x","usage":{"input_tokens":20297,"output_tokens":1408,"total_tokens":21705}}}',
    ].join('\n')
    expect(parseCliUsage(out)).toEqual({ inputTokens: 20297, outputTokens: 1408, costUsd: 0 })
  })
  it('只有 step_update.usage 时也能吃到', () => {
    const out = '{"event":"step_update","step_update":{"step_index":0,"usage":{"input_tokens":100,"output_tokens":20}}}'
    expect(parseCliUsage(out)).toEqual({ inputTokens: 100, outputTokens: 20, costUsd: 0 })
  })
})

describe('v0.1.518：登录指引补「按 CLI 顶部账号改名」', () => {
  it('Antigravity / Codex 指引写明 CLI 顶部看账号、回来改名不会认错', () => {
    for (const id of ['antigravity', 'codex-desktop']) {
      const g = agentDef(id)!.loginGuide!
      expect(g).toContain('CLI 界面顶部会显示当前登录的账号')
      expect(g).toContain('把条目改成那个名字，就不会认错')
      // fillLoginGuide 填目录后同样带这句（添加账户后的指引消息走它）
      expect(fillLoginGuide(agentDef(id)!, '/tmp/creds-x')).toContain('把条目改成那个名字，就不会认错')
    }
  })
  it('DSH 指引（无 CLI 登录界面）：改成所绑账户的名字，不会认错；517 口径不回退', () => {
    const g = agentDef('dsh')!.loginGuide!
    expect(g).toContain('把条目改成所绑 DeepSeek 账户的名字，就不会认错')
    expect(g).toContain('绑定 Key 管理里的 DeepSeek 账户')
    expect(g).not.toContain('dsh web')
  })
})

describe('v0.1.518：删除隔离条目的文案合成', () => {
  const entry = { id: 'ent-antigravity-x-0', agentId: 'antigravity', label: '账号A', credDir: 'isolated' as const, enabled: true, createdAt: 1 }
  it('确认文案：说清删卡 + 本机登录文件、账号本身不受影响、重加要重新登录；用改名后的显示名', () => {
    const t = entryDeleteConfirmText({ ...entry, customLabel: '小号' })
    expect(t).toContain('「小号」')
    expect(t).toContain('本机的登录文件会一并删掉')
    expect(t).toContain('账号本身不受影响')
    expect(t).toContain('重新添加需要重新登录一次')
  })
  it('结果提示：目录删成功 = 卡与登录文件都删了', () => {
    const t = entryDeleteNotice(entry, true, '/Users/x/.ai-credit-manager/agents/creds/antigravity/ent-antigravity-x-0')
    expect(t).toContain('已删除账户卡「账号A」')
    expect(t).toContain('登录文件也一并删掉了')
    expect(t).not.toContain('没能删掉')
  })
  it('结果提示：目录删失败 = 卡仍删除，但如实说登录文件还在并给位置', () => {
    const dir = '/Users/x/.ai-credit-manager/agents/creds/antigravity/ent-antigravity-x-0'
    const t = entryDeleteNotice(entry, false, dir)
    expect(t).toContain('账户卡「账号A」已删除')
    expect(t).toContain('没能删掉')
    expect(t).toContain(dir)
  })
  it('结果提示：删失败且不知道位置时不编造路径', () => {
    const t = entryDeleteNotice(entry, false, '')
    expect(t).toContain('没能删掉')
    expect(t).not.toContain('位置在')
  })
})

describe('v0.1.519（①）：派活卡草稿持久化', () => {
  const draft: AgentDispatchDraft = {
    input: '写了一半的任务', targetAgent: 'dsh', entryPick: 'ent-dsh-x-0',
    workdir: '/Users/andre/Downloads/Other', heavyMode: 'heavy', outsideOk: true,
  }
  it('草稿恢复优先级：有草稿全部字段以草稿为准，没草稿才用默认值', () => {
    expect(resolveDispatchDraft(draft, '/settings/default')).toEqual(draft)
    expect(resolveDispatchDraft(null, '/settings/default')).toEqual({
      input: '', targetAgent: 'auto', entryPick: 'auto',
      workdir: '/settings/default', heavyMode: 'auto', outsideOk: false,
    })
    expect(defaultDispatchDraft('/x').workdir).toBe('/x')
  })
  it('草稿里被清空的工作目录不许被默认值填回来', () => {
    const cleared = { ...draft, workdir: '' }
    expect(resolveDispatchDraft(cleared, '/settings/default').workdir).toBe('')
  })
  it('存/读往返一致；派活成功后只清任务文本、目录与选择保留（组件口径的纯逻辑面）', () => {
    saveDispatchDraft(draft)
    const back = loadDispatchDraft()
    expect(back).toEqual(draft)
    // 派活成功时组件只 setInput('')，其余字段保持——落盘后仍是这个形状
    saveDispatchDraft({ ...back!, input: '' })
    const after = loadDispatchDraft()
    expect(after?.input).toBe('')
    expect(after?.workdir).toBe(draft.workdir)
    expect(after?.targetAgent).toBe(draft.targetAgent)
    expect(after?.entryPick).toBe(draft.entryPick)
    expect(after?.heavyMode).toBe('heavy')
    expect(after?.outsideOk).toBe(true)
  })
})

describe('v0.1.558（③）：工作目录双向同步的跟随判定', () => {
  it('卡未分叉（值=上次对齐值）时，设置改动 → 卡跟随新值', () => {
    expect(nextCardWorkdirOnSettingsChange('/old', '/old', '/new')).toBe('/new')
  })
  it('卡已分叉（用户在卡上改过）时，设置改动 → 卡保持不动', () => {
    expect(nextCardWorkdirOnSettingsChange('/card-fork', '/old', '/new')).toBe('/card-fork')
  })
  it('设置值没变 → 原样返回（卡值与分叉状态都不动）', () => {
    expect(nextCardWorkdirOnSettingsChange('/same', '/same', '/same')).toBe('/same')
    expect(nextCardWorkdirOnSettingsChange('/fork', '/old', '/old')).toBe('/fork')
  })
  it('卡被清空且与对齐值一致（清空也是对齐态）→ 设置新值跟随填入', () => {
    expect(nextCardWorkdirOnSettingsChange('', '', '/filled')).toBe('/filled')
  })
})

describe('v0.1.576：机器人指定 Agent 解析', () => {
  const s = () => settings({ enabled: { dsh: true, antigravity: true, 'codex-desktop': true, pi: true } })
  it('按平台名命中条目（大小写不敏感）', () => {
    const r = resolveBotExecutor('codex', s())
    expect(r.ok).toBe(true)
    if (r.ok) { expect(r.def.id).toBe('codex-desktop'); expect(r.entry?.agentId).toBe('codex-desktop') }
  })
  it('按条目 customLabel 命中', () => {
    const st = s()
    st.accounts = st.accounts.map(e => (e.agentId === 'antigravity' ? { ...e, customLabel: 'xwj' } : e))
    const r = resolveBotExecutor('XWJ', st)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.def.id).toBe('antigravity')
  })
  it('空壳型无条目时按启用开关命中', () => {
    const r = resolveBotExecutor('Pi', s())
    expect(r.ok).toBe(true)
    if (r.ok) { expect(r.def.id).toBe('pi'); expect(r.entry).toBeUndefined() }
  })
  it('名字不存在如实报没找到，不静默改派', () => {
    const r = resolveBotExecutor('不存在的', s())
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('没找到名为 不存在的 的 Agent')
  })
  it('未启用如实报未启用', () => {
    const r = resolveBotExecutor('OpenCode', s())
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('未启用')
  })
  it('条目停用报未启用', () => {
    const st = s()
    st.accounts = st.accounts.map(e => (e.agentId === 'dsh' ? { ...e, enabled: false } : e))
    const r = resolveBotExecutor('DSH', st)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('未启用')
  })
  it('粘贴型 Agent 不能命令行派活', () => {
    const r = resolveBotExecutor('WorkBuddy', settings({ enabled: { 'workbuddy-app': true } }))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('不能命令行派活')
  })
  it('核实者解析到 Agent id；不存在报核实 Agent 没找到', () => {
    const ok = resolveBotVerifier('DSH', s())
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.agentId).toBe('dsh')
    const bad = resolveBotVerifier('不存在的', s())
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toContain('核实 Agent')
  })
})

// ===== 合并自 agentBindable582.test.ts（断言不变）=====
{
// v0.1.582：供 Key 绑定下拉过滤（语音配置/停用/无 Key/非文本类不进下拉）、
// Claude Code 协议收紧、重名文案去重、旧绑定不合格时可用性 blocked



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
}

// ===== 合并自 agentKimi628.test.ts（断言不变）=====
{
// v0.1.628：Kimi Code 供 Key 下拉逐项核协议——官方文档明示 shell 里的
// OPENAI_API_KEY 等变量不被 Kimi Code 读取，旧注入是假入口；改走官方
// KIMI_MODEL_* 临时供应商通道，下拉只留协议/模型已核平台，未实测标未验证



const acct = (p: Partial<Account>): Account => ({
  id: 'a', providerId: 'deepseek', label: 'x', mode: 'api',
  encryptedKey: 'enc', note: '[通用型]', createdAt: '', updatedAt: '', ...p,
})
const det = (p: Partial<AgentDetectResult>): AgentDetectResult => ({ id: 'kimi-code', installed: true, via: '', path: '', cliPath: '/bin/kimi', ...p })
const kimi = agentDef('kimi-code')!

describe('Kimi Code 供 Key 白名单（v0.1.628）', () => {
  it('截图八项逐项判定：硅基/Inferbase/MoMA 不进下拉，其余进', () => {
    const accounts = [
      acct({ id: 'sf', providerId: 'siliconflow', label: '硅基流动' }),
      acct({ id: 'tr', providerId: 'tokenrouter', label: 'TokenRouter', note: '[外接型]' }),
      acct({ id: 'moma', providerId: 'moma', label: 'MoMA' }),
      acct({ id: 'one', providerId: 'oneai', label: 'One AI', note: '[外接型]' }),
      acct({ id: 'ib', providerId: 'inferbase', label: 'Inferbase', note: '[外接型]' }),
      acct({ id: 'glm', providerId: 'glm', label: 'GLM', note: '[文本（文字）型]' }),
      acct({ id: 'kim', providerId: 'kim', label: 'Kimi' }),
      acct({ id: 'ds', providerId: 'deepseek', label: 'DeepSeek', note: '[文本（文字）型]' }),
    ]
    expect(bindableAccountsForAgent(kimi, accounts).map(a => a.id)).toEqual(['tr', 'one', 'glm', 'kim', 'ds'])
    expect(accountBindBlockReason(kimi, accounts[0])).toContain('没有预置模型')
    expect(accountBindBlockReason(kimi, accounts[4])).toContain('8192')
    expect(accountBindBlockReason(kimi, accounts[2])).toContain('没有预置模型')
  })
  it('未验证标注：GLM/TokenRouter/One AI 标，Kimi 本体/DeepSeek 不标', () => {
    expect(kimiCodeUnverifiedSuffix(kimi, acct({ providerId: 'glm' }))).toBe('（未验证）')
    expect(kimiCodeUnverifiedSuffix(kimi, acct({ providerId: 'tokenrouter', note: '[外接型]' }))).toBe('（未验证）')
    expect(kimiCodeUnverifiedSuffix(kimi, acct({ providerId: 'kim' }))).toBe('')
    expect(kimiCodeUnverifiedSuffix(kimi, acct({ providerId: 'deepseek' }))).toBe('')
    expect(kimiCodeUnverifiedSuffix(agentDef('pi')!, acct({ providerId: 'glm' }))).toBe('')
  })
  it('通义端点占位符未填真实地址时不可绑，填了可绑', () => {
    expect(kimiCodeRouteForAccount(acct({ providerId: 'qwen' }))).toBeNull()
    expect(accountBindBlockReason(kimi, acct({ providerId: 'qwen' }))).toContain('业务空间')
    expect(kimiCodeRouteForAccount(acct({ providerId: 'qwen', apiUrl: 'https://ws1.cn-beijing.maas.aliyuncs.com/compatible-mode/v1' }))?.modelId).toBe('qwen3.8-flash')
  })
  it('旧存档绑了硅基流动时可用性 blocked 并说明，不静默改绑', () => {
    const st = defaultAgentSettings()
    st.enabled['kimi-code'] = true
    st.bindings['kimi-code'] = { kind: 'account', accountId: 'sf' }
    const avail = agentAvailability(kimi, det({}), st, [acct({ id: 'sf', providerId: 'siliconflow', label: '硅基流动' })])
    expect(avail.state).toBe('blocked')
    expect(avail.reason).toContain('没有预置模型')
  })
})

describe('Kimi Code 环境注入（v0.1.628）', () => {
  it('绑 Kimi 本体走 kimi 协议 + KIMI_MODEL_*，不注入 OPENAI_*', () => {
    const env = buildShellEnv({ kind: 'account', accountId: 'k' }, acct({ id: 'k', providerId: 'kim' }), 'sk-x', undefined, 'kimi-code')
    expect(env).toEqual({
      KIMI_MODEL_NAME: 'kimi-k2.7-code',
      KIMI_MODEL_API_KEY: 'sk-x',
      KIMI_MODEL_PROVIDER_TYPE: 'kimi',
      KIMI_MODEL_BASE_URL: 'https://api.moonshot.cn/v1',
    })
  })
  it('绑 DeepSeek 走 openai 协议；绑 Anthropic 走 anthropic 协议且 base 去 /v1', () => {
    const ds = buildShellEnv({ kind: 'account', accountId: 'd' }, acct({ providerId: 'deepseek' }), 'sk-d', undefined, 'kimi-code')
    expect(ds.KIMI_MODEL_PROVIDER_TYPE).toBe('openai')
    expect(ds.KIMI_MODEL_NAME).toBe('deepseek-flash')
    expect(ds.KIMI_MODEL_BASE_URL).toBe('https://api.deepseek.com/v1')
    const an = buildShellEnv({ kind: 'account', accountId: 'a' }, acct({ providerId: 'anthropic' }), 'sk-a', undefined, 'kimi-code')
    expect(an.KIMI_MODEL_PROVIDER_TYPE).toBe('anthropic')
    expect(an.KIMI_MODEL_BASE_URL).toBe('https://api.anthropic.com')
  })
  it('绑不在清单的平台不注入任何变量冒充可用', () => {
    expect(buildShellEnv({ kind: 'account', accountId: 's' }, acct({ providerId: 'siliconflow' }), 'sk-s', undefined, 'kimi-code')).toEqual({})
  })
  it('免费路线走 Zen 免费模型 KIMI_MODEL_*；其他 Agent 免费路线不变', () => {
    const env = buildShellEnv({ kind: 'free' }, undefined, undefined, undefined, 'kimi-code')
    expect(env.KIMI_MODEL_NAME).toBe('deepseek-v4.1-flash-free')
    expect(env.KIMI_MODEL_PROVIDER_TYPE).toBe('openai')
    expect(env.OPENAI_API_KEY).toBeUndefined()
    const qwen = buildShellEnv({ kind: 'free' }, undefined, undefined, undefined, 'qwen-code')
    expect(qwen.OPENAI_API_KEY).toBe('public')
  })
  it('派活命令新版口径：kimi -p（无旧 --print）', () => {
    expect(buildCliInvocation('kimi-code', '修 bug')).toEqual({ command: 'kimi', args: ['-p', '修 bug'] })
  })
  it('协议提示说明通道与未验证', () => {
    expect(kimiCodeProtocolHint(kimi, { kind: 'free' }, undefined)).toContain('未')
    expect(kimiCodeProtocolHint(kimi, { kind: 'account', accountId: 'g' }, acct({ providerId: 'glm', label: 'GLM' }))).toContain('未经真机验证')
    expect(kimiCodeProtocolHint(agentDef('pi')!, { kind: 'free' }, undefined)).toBe('')
  })
})
}
