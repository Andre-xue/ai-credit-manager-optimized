// v0.1.509：派活分级（第一档无头直派 / 第三档粘贴兜底）+ 多账户条目 纯逻辑单测
import { describe, it, expect } from 'vitest'
import {
  agentDef, effectiveDispatch, dispatchTier, tierLabel, detectHasCli, detectHasApp,
  buildCliInvocation, parseSessionId, isHeadlessInterfaceFailure,
  normalizeAccountEntries, makeAccountEntry, pickEntryLru, agentAvailability,
  buildInstallCommand, loginCommandFor, humanizeAgentError, buildShellEnv, claudeProtocolHint,
  installStageFromLines, formatInstallElapsed, installStallHint,
  installDoneState, installNotFoundHint, INSTALL_VERIFY_GRACE_MS,
  entryKeyEnvPairs, dshEntryKeyState,
  reviewerOptions, masterOptionLabel, masterDispatchNote, masterOptions,
  dispatchTargetOptions, relayAddCandidateIds, parseDelegation, resolveDispatchTargetPreview, taskBoardGroup,
  defaultAgentSettings, type AgentDetectResult, type AgentAccountEntry,
} from './agents'
import { entryProbeIn } from './agentBridge'

const det = (p: Partial<AgentDetectResult>): AgentDetectResult => ({ id: 'x', installed: true, via: '', path: '', ...p })

describe('档位判定：命令在 = 第一档，桌面 App 在不在不影响', () => {
  const dsh = agentDef('dsh')!
  it('命令 + 应用都在 → cli / 第一档', () => {
    const d = det({ cliPath: '/usr/local/bin/dsh', appPath: '/Applications/DeepSeek Harness.app' })
    expect(effectiveDispatch(dsh, d)).toBe('cli')
    expect(dispatchTier(dsh, d)).toBe(1)
    expect(tierLabel(1)).toBe('无头直派')
  })
  it('只有命令、没应用 → 仍是第一档', () => {
    expect(effectiveDispatch(dsh, det({ cliPath: '/usr/local/bin/dsh', appPath: '' }))).toBe('cli')
  })
  it('只有应用、没命令 → open / 第三档粘贴兜底', () => {
    const d = det({ cliPath: '', appPath: '/Applications/DeepSeek Harness.app' })
    expect(effectiveDispatch(dsh, d)).toBe('open')
    expect(dispatchTier(dsh, d)).toBe(3)
    expect(tierLabel(3)).toBe('粘贴送达（兜底）')
  })
  it('都没装 → null', () => {
    expect(effectiveDispatch(dsh, det({ installed: false }))).toBeNull()
    expect(dispatchTier(dsh, undefined)).toBeNull()
  })
  it('旧形状检测结果（只有 via）兜底成立', () => {
    expect(detectHasCli(det({ via: 'cli', path: '/bin/dsh' }))).toBe(true)
    expect(detectHasApp(det({ via: 'app', path: '/Applications/DSH.app' }))).toBe(true)
    expect(effectiveDispatch(dsh, det({ via: 'app', path: '/Applications/DSH.app' }))).toBe('open')
  })
  it('空壳型永远是 cli；无命令的桌面型（WorkBuddy）只有应用走 open', () => {
    expect(effectiveDispatch(agentDef('pi')!, det({ cliPath: '/bin/pi' }))).toBe('cli')
    expect(effectiveDispatch(agentDef('workbuddy-app')!, det({ appPath: '/Applications/WorkBuddy.app' }))).toBe('open')
  })
  it('Codex / Antigravity 同为第一档候选', () => {
    expect(effectiveDispatch(agentDef('codex-desktop')!, det({ cliPath: '/bin/codex', appPath: '' }))).toBe('cli')
    expect(effectiveDispatch(agentDef('antigravity')!, det({ cliPath: '/bin/agy', appPath: '' }))).toBe('cli')
  })
})

describe('主控 / 审查者候选口径（v0.1.584：显示中 + 已启用双开关，审查者再认 effectiveDispatch）', () => {
  const map: Record<string, AgentDetectResult> = {
    dsh: det({ cliPath: '/usr/local/bin/dsh', appPath: '' }),
    antigravity: det({ cliPath: '', appPath: '/Applications/Antigravity.app' }),
    'codex-desktop': det({ cliPath: '/bin/codex', appPath: '' }),
    'workbuddy-app': det({ appPath: '/Applications/WorkBuddy.app' }),
    pi: det({ cliPath: '/bin/pi' }),
  }
  const allEnabled = { dsh: true, antigravity: true, 'codex-desktop': true, 'workbuddy-app': true, pi: true }
  it('DSH / Codex 命令在时进审查者候选；Antigravity 只有应用时不进', () => {
    const opts = reviewerOptions(map, 'pi', 'workbuddy-app', [], allEnabled)
    expect(opts.map(o => o.id)).toEqual(['dsh', 'codex-desktop', 'workbuddy-app', 'pi'])
    expect(opts.find(o => o.id === 'dsh')?.disabled).toBe(false)
    expect(opts.find(o => o.id === 'codex-desktop')?.disabled).toBe(false)
    expect(opts.some(o => o.id === 'antigravity')).toBe(false)
  })
  it('DSH 命令不在（只有应用）时不进审查者候选', () => {
    const appOnly = { ...map, dsh: det({ cliPath: '', appPath: '/Applications/DSH.app' }) }
    expect(reviewerOptions(appOnly, '', '', [], allEnabled).some(o => o.id === 'dsh')).toBe(false)
  })
  it('Antigravity 命令在时进审查者候选', () => {
    const withAgy = { ...map, antigravity: det({ cliPath: '/bin/agy', appPath: '' }) }
    expect(reviewerOptions(withAgy, '', '', [], allEnabled).find(o => o.id === 'antigravity')?.disabled).toBe(false)
  })
  it('与主控相同置灰；旧存档不合格审查者置灰保留回显', () => {
    const opts = reviewerOptions(map, 'pi', 'workbuddy-app', [], allEnabled)
    const pi = opts.find(o => o.id === 'pi')!
    expect(pi.disabled).toBe(true)
    expect(pi.label).toContain('与主控相同')
    const wb = opts.find(o => o.id === 'workbuddy-app')!
    expect(wb.disabled).toBe(true)
    expect(wb.label).toContain('当前不可用')
  })
  it('旧存档审查者定义不存在时置灰保留回显', () => {
    const opts = reviewerOptions(map, '', 'ghost-agent', [], allEnabled)
    const ghost = opts.find(o => o.id === 'ghost-agent')!
    expect(ghost.disabled).toBe(true)
    expect(ghost.label).toContain('定义不存在')
  })
  it('隐藏 Agent 不进主控/审查者/派活选择器/接力候选；当前选中被隐藏置灰回显，恢复显示后重新可选', () => {
    const hidden = ['dsh', 'pi']
    const enabled = { dsh: true, pi: true, 'codex-desktop': true, antigravity: true }
    const masters = masterOptions(map, enabled, hidden, 'dsh')
    expect(masters.some(o => o.id === 'pi')).toBe(false)
    expect(masters.find(o => o.id === 'dsh')).toMatchObject({ disabled: true })
    expect(masters.find(o => o.id === 'dsh')?.label).toContain('已隐藏')
    expect(masterDispatchNote(agentDef('dsh')!, map.dsh, true, true).text).toContain('已隐藏')
    const reviewers = reviewerOptions(map, '', 'dsh', hidden, enabled)
    expect(reviewers.some(o => o.id === 'pi')).toBe(false)
    expect(reviewers.find(o => o.id === 'dsh')).toMatchObject({ disabled: true })
    expect(reviewers.find(o => o.id === 'dsh')?.label).toContain('已隐藏')
    const ready = [agentDef('dsh')!, agentDef('pi')!, agentDef('codex-desktop')!]
    expect(dispatchTargetOptions(ready, hidden, 'auto').map(o => o.id)).toEqual(['codex-desktop'])
    expect(dispatchTargetOptions(ready, hidden, 'pi').find(o => o.id === 'pi')).toMatchObject({ disabled: true })
    expect(dispatchTargetOptions(ready, hidden, 'pi').find(o => o.id === 'pi')?.label).toContain('已隐藏')
    expect(relayAddCandidateIds(['codex-desktop'], hidden, enabled)).not.toContain('dsh')
    expect(relayAddCandidateIds(['codex-desktop'], hidden, enabled)).not.toContain('pi')
    // 恢复显示后重新可选；显式 # 指定不受隐藏影响
    expect(masterOptions(map, enabled, [], '').find(o => o.id === 'dsh')?.disabled).toBe(false)
    expect(reviewerOptions(map, '', '', [], enabled).find(o => o.id === 'dsh')?.disabled).toBe(false)
    expect(dispatchTargetOptions(ready, [], 'auto').map(o => o.id)).toContain('dsh')
    expect(parseDelegation('#DSH 修一下构建').agentId).toBe('dsh')
  })
  it('双开关共同判断：显示中未启用不进候选，已启用但隐藏不进，两者都满足才进；当前选中未启用置灰标注', () => {
    const codexOff = { ...allEnabled, 'codex-desktop': false }
    // Codex 显示中但启用开关关：主控/审查者/接力都不出现
    expect(masterOptions(map, codexOff, [], '').some(o => o.id === 'codex-desktop')).toBe(false)
    expect(reviewerOptions(map, '', '', [], codexOff).some(o => o.id === 'codex-desktop')).toBe(false)
    expect(relayAddCandidateIds([], [], codexOff)).not.toContain('codex-desktop')
    // 打开启用开关后出现
    expect(masterOptions(map, allEnabled, [], '').find(o => o.id === 'codex-desktop')?.disabled).toBe(false)
    expect(reviewerOptions(map, '', '', [], allEnabled).find(o => o.id === 'codex-desktop')?.disabled).toBe(false)
    expect(relayAddCandidateIds([], [], allEnabled)).toContain('codex-desktop')
    // 已启用但隐藏：同样不进
    expect(masterOptions(map, allEnabled, ['codex-desktop'], '').some(o => o.id === 'codex-desktop')).toBe(false)
    expect(reviewerOptions(map, '', '', ['codex-desktop'], allEnabled).some(o => o.id === 'codex-desktop')).toBe(false)
    // 当前主控/审查者未启用：置灰保留回显并标注「未启用」，不静默改选
    const savedMaster = masterOptions(map, codexOff, [], 'codex-desktop').find(o => o.id === 'codex-desktop')!
    expect(savedMaster.disabled).toBe(true)
    expect(savedMaster.label).toContain('未启用')
    const savedReviewer = reviewerOptions(map, '', 'codex-desktop', [], codexOff).find(o => o.id === 'codex-desktop')!
    expect(savedReviewer.disabled).toBe(true)
    expect(savedReviewer.label).toContain('未启用')
    expect(masterDispatchNote(agentDef('codex-desktop')!, map['codex-desktop'], false).text).toContain('未启用')
    // 派活选择器同口径：未启用不进，草稿选中未启用置灰标注
    const ready = [agentDef('codex-desktop')!, agentDef('dsh')!]
    expect(dispatchTargetOptions(ready, [], 'auto', codexOff).map(o => o.id)).toEqual(['dsh'])
    expect(dispatchTargetOptions(ready, [], 'codex-desktop', codexOff).find(o => o.id === 'codex-desktop')?.label).toContain('未启用')
  })
  it('主控标注与说明按有效方式切换：CLI 自动拆活 / 桌面人工拆活 / 未安装或未启用', () => {
    const dsh = agentDef('dsh')!
    expect(masterOptionLabel(dsh, map.dsh, true)).toContain('CLI 型，可自动拆活')
    expect(masterDispatchNote(dsh, map.dsh, true).text).toContain('CLI 型主控')
    const agy = agentDef('antigravity')!
    expect(masterOptionLabel(agy, map.antigravity, true)).toContain('桌面型，整单打开人工拆活')
    expect(masterDispatchNote(agy, map.antigravity, true).text).toContain('桌面应用型主控')
    expect(masterOptionLabel(agentDef('qoder-app')!, undefined, true)).toContain('未安装')
    expect(masterOptionLabel(agentDef('pi')!, map.pi, false)).toContain('未启用')
    expect(masterDispatchNote(agentDef('pi')!, map.pi, false).text).toContain('未启用')
  })
})

describe('任务板目标解析与状态归类（v0.1.585）', () => {
  const map: Record<string, AgentDetectResult> = {
    dsh: det({ cliPath: '/usr/local/bin/dsh', appPath: '' }),
    antigravity: det({ cliPath: '', appPath: '/Applications/Antigravity.app' }),
    pi: det({ cliPath: '/bin/pi' }),
  }
  const ready = [agentDef('pi')!, agentDef('dsh')!, agentDef('antigravity')!]

  it('自动：CLI 型主控标注可自动拆活；桌面型主控标注整单打开人工拆活', () => {
    expect(resolveDispatchTargetPreview({ targetAgent: 'auto', readyAgents: ready, detectMap: map, masterAgentId: 'dsh' })?.text)
      .toBe('自动 → DSH（主控 · 无头直派，可自动拆活）')
    expect(resolveDispatchTargetPreview({ targetAgent: 'auto', readyAgents: ready, detectMap: map, masterAgentId: 'antigravity' })?.text)
      .toBe('自动 → Antigravity（主控 · 桌面型整单打开人工拆活）')
  })

  it('自动：主控不可用时回退第一个就绪者并写明原因；无就绪者不编造目标', () => {
    const p = resolveDispatchTargetPreview({
      targetAgent: 'auto', readyAgents: ready, detectMap: map,
      masterAgentId: 'codex-desktop', masterUnavailableReason: '未启用',
    })
    expect(p?.agentId).toBe('pi')
    expect(p?.text).toContain('主控 Codex 当前不可用（未启用）')
    expect(resolveDispatchTargetPreview({ targetAgent: 'auto', readyAgents: [], detectMap: map, masterAgentId: 'dsh' })).toBeNull()
  })

  it('手动指定与 # 指定优先：只认就绪目标并标注实际方式', () => {
    expect(resolveDispatchTargetPreview({ targetAgent: 'antigravity', readyAgents: ready, detectMap: map })?.text)
      .toBe('目标 → Antigravity（桌面型整单打开）')
    expect(resolveDispatchTargetPreview({ targetAgent: 'auto', parsedAgentId: 'dsh', parsedAgentReady: true, readyAgents: ready, detectMap: map, masterAgentId: 'antigravity' })?.text)
      .toBe('#指定 → DSH（无头直派）')
    expect(resolveDispatchTargetPreview({ targetAgent: 'codex-desktop', readyAgents: ready, detectMap: map })).toBeNull()
    expect(resolveDispatchTargetPreview({ targetAgent: 'auto', parsedAgentId: 'dsh', parsedAgentReady: false, readyAgents: ready, detectMap: map })).toBeNull()
  })

  it('taskBoardGroup 覆盖全部任务状态', () => {
    expect(taskBoardGroup('running')).toBe('running')
    for (const s of ['queued', 'queued-heavy', 'waiting-approval', 'waiting-relay', 'manual', 'failed', 'unresolved'] as const) {
      expect(taskBoardGroup(s)).toBe('pending')
    }
    for (const s of ['done', 'stopped', 'cancelled'] as const) {
      expect(taskBoardGroup(s)).toBe('completed')
    }
  })
})

describe('无头调用形式（按官方文档核实，flags 在任务前）', () => {
  it('DSH headless --json；续跑带 --session-id', () => {
    expect(buildCliInvocation('dsh', '查金价')).toEqual({ command: 'dsh', args: ['--profile', 'headless', '--json', '查金价'] })
    expect(buildCliInvocation('dsh', '继续', 'session-abc')).toEqual({ command: 'dsh', args: ['--profile', 'headless', '--json', '--session-id', 'session-abc', '继续'] })
    // v0.1.517：511 的账号路线覆盖层（--patch）已撤除——任何情况下都不许再出现
    expect(buildCliInvocation('dsh', '查金价')?.args).not.toContain('--patch')
    expect(buildCliInvocation('dsh', '继续', 'session-abc')?.args).not.toContain('--patch')
  })
  it('Codex exec --json；续跑 exec resume 带 thread id', () => {
    expect(buildCliInvocation('codex-desktop', '修 bug')).toEqual({ command: 'codex', args: ['exec', '--json', '--full-auto', '--skip-git-repo-check', '修 bug'] })
    expect(buildCliInvocation('codex-desktop', '继续', 'th-1')).toEqual({ command: 'codex', args: ['exec', 'resume', '--json', '--full-auto', '--skip-git-repo-check', 'th-1', '继续'] })
  })
  it('agy -p + stream-json；续跑带 --conversation', () => {
    expect(buildCliInvocation('antigravity', '写文档')).toEqual({ command: 'agy', args: ['--output-format', 'stream-json', '--print-timeout', '30m', '-p', '写文档'] })
    expect(buildCliInvocation('antigravity', '继续', 'conv-9')?.args).toContain('--conversation')
    expect(buildCliInvocation('antigravity', '继续', 'conv-9')?.args).toContain('conv-9')
  })
  it('空壳型调用不变', () => {
    expect(buildCliInvocation('pi', 'x')).toEqual({ command: 'pi', args: ['-p', 'x'] })
    expect(buildCliInvocation('workbuddy-app', 'x')).toBeNull()
  })
})

describe('会话 id 捕获', () => {
  it('Codex thread.started 的 thread_id', () => {
    const out = '{"type":"thread.started","thread_id":"th-42"}\n{"type":"turn.started"}'
    expect(parseSessionId(out)).toBe('th-42')
  })
  it('DSH 开场 session 事件的 sessionId', () => {
    expect(parseSessionId('{"type":"session","sessionId":"session-xyz"}')).toBe('session-xyz')
  })
  it('agy 结果里的 conversation_id', () => {
    expect(parseSessionId('{"type":"result","conversation_id":"conv-7","ok":true}')).toBe('conv-7')
  })
  it('纯文本 / 垃圾行 → null', () => {
    expect(parseSessionId('hello\n{"broken"')).toBeNull()
  })
})

describe('无头接口失败判定（只认参数/命令类错误，额度失败不降级）', () => {
  it('unknown option / unexpected argument / usage+exit2 → true', () => {
    expect(isHeadlessInterfaceFailure('error: unknown option --json', 1)).toBe(true)
    expect(isHeadlessInterfaceFailure('unexpected argument', 2)).toBe(true)
    expect(isHeadlessInterfaceFailure('Usage: dsh headless [options] <task>', 2)).toBe(true)
  })
  it('额度耗尽 / 未登录 / 一般失败 → false', () => {
    expect(isHeadlessInterfaceFailure('quota exceeded: weekly limit reached', 1)).toBe(false)
    expect(isHeadlessInterfaceFailure('authentication required', 1)).toBe(false)
    expect(isHeadlessInterfaceFailure('something crashed', 1)).toBe(false)
  })
})

describe('多账户条目', () => {
  it('归一化给 DSH / Codex / Antigravity 补原生默认条目，空壳型没有（512 起 agy 多条目）', () => {
    const entries = normalizeAccountEntries(undefined)
    expect(entries.some(e => e.agentId === 'dsh' && e.credDir === 'native' && e.enabled)).toBe(true)
    expect(entries.some(e => e.agentId === 'codex-desktop' && e.credDir === 'native')).toBe(true)
    expect(entries.some(e => e.agentId === 'antigravity' && e.credDir === 'native')).toBe(true)
    expect(entries.some(e => e.agentId === 'pi')).toBe(false)
    // 幂等：再归一化不重复补
    expect(normalizeAccountEntries(entries).filter(e => e.credDir === 'native')).toHaveLength(3)
  })
  it('默认设置自带条目', () => {
    expect(defaultAgentSettings().accounts.length).toBe(3)
  })
  it('新建条目标签按 账号A / 账号B 递增，目录为隔离', () => {
    const base = normalizeAccountEntries(undefined)
    const a = makeAccountEntry('dsh', base, 1000)
    expect(a.label).toBe('账号A')
    expect(a.credDir).toBe('isolated')
    const b = makeAccountEntry('dsh', [...base, a], 2000)
    expect(b.label).toBe('账号B')
    expect(b.id).not.toBe(a.id)
  })
  it('最久未用：lastUsedAt 小者先；同值原生优先；停用跳过', () => {
    const mk = (p: Partial<AgentAccountEntry>): AgentAccountEntry => ({ id: 'e', agentId: 'dsh', label: 'x', credDir: 'isolated', enabled: true, createdAt: 0, ...p })
    const native = mk({ id: 'n', credDir: 'native', lastUsedAt: 5000 })
    const a = mk({ id: 'a', lastUsedAt: 1000 })
    const b = mk({ id: 'b', lastUsedAt: 9000 })
    expect(pickEntryLru([native, a, b])?.id).toBe('a')
    expect(pickEntryLru([native, b])?.id).toBe('n')
    expect(pickEntryLru([mk({ id: 'z', enabled: false, lastUsedAt: 1 }), b])?.id).toBe('b')
    expect(pickEntryLru([mk({ enabled: false })])).toBeUndefined()
  })
  it('可用性：多账户条目全停用 → blocked；有启用条目 → ready 且口径写明档位', () => {
    const st = defaultAgentSettings()
    st.enabled['dsh'] = true
    const d = det({ cliPath: '/bin/dsh', appPath: '' })
    const allOff = st.accounts.map(e => ({ ...e, enabled: false }))
    expect(agentAvailability(agentDef('dsh')!, d, st, [], allOff).state).toBe('blocked')
    const ok = agentAvailability(agentDef('dsh')!, d, st, [], st.accounts)
    expect(ok.state).toBe('ready')
    expect(ok.reason).toContain('无头直派')
  })
  it('检测口径：桌面应用在、命令不在 = 未安装（不算就绪，桌面应用仅兜底）', () => {
    const st = defaultAgentSettings()
    st.enabled['dsh'] = true
    const appOnly = agentAvailability(agentDef('dsh')!, det({ cliPath: '', appPath: '/Applications/DSH.app' }), st, [], st.accounts)
    expect(appOnly.state).toBe('not-installed')
    expect(appOnly.reason).toContain('命令未安装')
    expect(appOnly.reason).toContain('一键安装')
    // Codex / Antigravity 同口径；纯桌面型 WorkBuddy 不受影响（应用即就绪）
    const wb = agentAvailability(agentDef('workbuddy-app')!, det({ appPath: '/Applications/WorkBuddy.app' }), { ...st, enabled: { 'workbuddy-app': true } }, [])
    expect(wb.state).toBe('ready')
  })
})

describe('一键安装命令拼装（逐家与官方口径一致）', () => {
  it('npm 路线：DSH / Codex / Pi / OpenCode / Qwen / Claude Code（带 --loglevel=http 供阶段归纳）', () => {
    expect(buildInstallCommand(agentDef('dsh')!)?.display).toBe('npm install -g @deepseek-ai/dsh --loglevel=http')
    expect(buildInstallCommand(agentDef('codex-desktop')!)?.display).toBe('npm install -g @openai/codex --loglevel=http')
    expect(buildInstallCommand(agentDef('pi')!)?.display).toBe('npm install -g @mariozechner/pi-coding-agent --loglevel=http')
    expect(buildInstallCommand(agentDef('opencode')!)?.display).toBe('npm install -g opencode-ai --loglevel=http')
    expect(buildInstallCommand(agentDef('qwen-code')!)?.display).toBe('npm install -g @qwen-code/qwen-code --loglevel=http')
    expect(buildInstallCommand(agentDef('claude-code')!)?.display).toBe('npm install -g @anthropic-ai/claude-code --loglevel=http')
    const c = buildInstallCommand(agentDef('dsh')!)
    expect(c?.command).toBe('npm')
    expect(c?.args).toEqual(['install', '-g', '@deepseek-ai/dsh', '--loglevel=http'])
    expect(c?.needsNpm).toBe(true)
  })
  it('官方脚本路线：agy / Kimi（curl 官方 install.sh | bash，免 Node）', () => {
    const agy = buildInstallCommand(agentDef('antigravity')!)
    expect(agy?.display).toBe('curl -fsSL https://antigravity.google/cli/install.sh | bash')
    expect(agy?.command).toBe('bash')
    expect(agy?.needsNpm).toBe(false)
    expect(buildInstallCommand(agentDef('kimi-code')!)?.display).toBe('curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash')
  })
  it('纯桌面应用（WorkBuddy / Qoder）没有一键安装', () => {
    expect(buildInstallCommand(agentDef('workbuddy-app')!)).toBeNull()
    expect(buildInstallCommand(agentDef('qoder-app')!)).toBeNull()
  })
})

describe('安装进度反馈（v0.1.579：阶段归纳 / 已用时 / 停滞提示）', () => {
  it('阶段：只有命令回显 = 准备中；http fetch = 下载；postinstall = 脚本；added packages = 收尾', () => {
    expect(installStageFromLines(['$ npm install -g @qwen-code/qwen-code --loglevel=http'])).toBe('preparing')
    expect(installStageFromLines(['npm http fetch GET 200 https://registry.npmjs.org/@qwen-code%2fqwen-code 120ms'])).toBe('downloading')
    expect(installStageFromLines(['npm http fetch GET 200 https://registry.npmjs.org/x/-/x-1.0.0.tgz 800ms', '> pkg@1.0.0 postinstall', '> node install.js'])).toBe('scripts')
    expect(installStageFromLines(['added 120 packages in 45s'])).toBe('finishing')
    // 自末行向前找：收尾行之后又出现下载行时以最新为准
    expect(installStageFromLines(['added 1 package in 1s', 'npm http fetch GET 200 https://registry.npmjs.org/y/-/y-2.0.0.tgz 90ms'])).toBe('downloading')
  })
  it('已用时格式化 m:ss', () => {
    expect(formatInstallElapsed(0)).toBe('0:00')
    expect(formatInstallElapsed(83_000)).toBe('1:23')
    expect(formatInstallElapsed(605_000)).toBe('10:05')
    expect(formatInstallElapsed(3_723_000)).toBe('1:02:03')
  })
  it('selfLogin 五家都有登录指引与命令（选「使用自身登录」时展示）', () => {
    const want: Record<string, string> = {
      pi: 'pi', opencode: 'opencode auth login', 'qwen-code': 'qwen', 'kimi-code': 'kimi login', 'claude-code': 'claude auth login',
    }
    for (const [id, cmd] of Object.entries(want)) {
      const d = agentDef(id)!
      expect(d.selfLogin).toBe(true)
      expect(d.loginCommandNative).toBe(cmd)
      expect(d.loginGuide?.length ?? 0).toBeGreaterThan(10)
    }
    expect(agentDef('qwen-code')!.loginGuide).toContain('2026-04-15')
    expect(agentDef('qwen-code')!.loginGuide).toContain('Qwen Account with Subscription')
  })
  it('安装完成口径（v0.1.580）：宽限内报核实中，宽限后未检测到命令如实报 notFound', () => {
    const none = det({ installed: false })
    expect(installDoneState(none, 0)).toBe('verifying')
    expect(installDoneState(none, INSTALL_VERIFY_GRACE_MS - 1)).toBe('verifying')
    expect(installDoneState(none, INSTALL_VERIFY_GRACE_MS)).toBe('notFound')
    expect(installDoneState(undefined, INSTALL_VERIFY_GRACE_MS + 1000)).toBe('notFound')
    expect(installDoneState(det({ cliPath: '/Users/x/.kimi-code/bin/kimi' }), 0)).toBe('found')
    expect(installNotFoundHint('kimi')).toContain('~/.kimi-code/bin')
    expect(installNotFoundHint('kimi')).toContain('重新检测')
  })
  it('停滞提示：30 秒内无提示，30 秒心跳，3 分钟提示网络可能较慢', () => {
    const t0 = 1_000_000
    expect(installStallHint(t0, t0 + 29_000, true)).toBe('')
    expect(installStallHint(t0, t0 + 30_000, true)).toContain('npm 下载中暂无输出')
    expect(installStallHint(t0, t0 + 45_000, true)).toContain('已等待 45 秒')
    expect(installStallHint(t0, t0 + 180_000, true)).toContain('网络可能较慢')
    expect(installStallHint(t0, t0 + 40_000, false)).toContain('安装脚本暂无新输出')
  })
})

describe('去登录命令原文', () => {
  const native: AgentAccountEntry = { id: 'native-dsh', agentId: 'dsh', label: '默认', credDir: 'native', enabled: true, createdAt: 0 }
  const isolated: AgentAccountEntry = { id: 'ent-dsh-b', agentId: 'dsh', label: '账号A', credDir: 'isolated', enabled: true, createdAt: 1 }
  it('DSH（v0.1.517 新口径）：不再有终端登录命令，指引改走条目绑 Key / 网页版存 Key', () => {
    expect(loginCommandFor(agentDef('dsh')!, native, '/Users/x/.dsh')).toBe('')
    expect(loginCommandFor(agentDef('dsh')!, isolated, '/Users/x/creds/ent-dsh-b')).toBe('')
    expect(agentDef('dsh')!.loginGuide).toContain('绑定 Key 管理里的 DeepSeek 账户')
    expect(agentDef('dsh')!.loginGuide).toContain('网页版')
    expect(agentDef('dsh')!.loginGuide).not.toContain('dsh web')
  })
  it('Codex：原生 codex login / 隔离带 CODEX_HOME', () => {
    const cn: AgentAccountEntry = { ...native, agentId: 'codex-desktop' }
    const ci: AgentAccountEntry = { ...isolated, agentId: 'codex-desktop' }
    expect(loginCommandFor(agentDef('codex-desktop')!, cn, '/Users/x/.codex')).toBe('codex login')
    expect(loginCommandFor(agentDef('codex-desktop')!, ci, '/Users/x/creds/e1')).toBe('CODEX_HOME=/Users/x/creds/e1 codex login')
  })
})

describe('humanizeAgentError（D：报错翻成人话）', () => {
  it('已知模式逐个命中', () => {
    expect(humanizeAgentError('Error: authentication required')).toContain('登录')
    expect(humanizeAgentError('quota exceeded: weekly limit')).toContain('额度')
    expect(humanizeAgentError('429 Too Many Requests')).toContain('限流')
    expect(humanizeAgentError('spawn dsh ENOENT')).toContain('命令不存在')
    expect(humanizeAgentError('fetch failed: ENOTFOUND api.x')).toContain('网络')
    expect(humanizeAgentError('error: unknown option --json')).toContain('调用方式对不上')
  })
  it('未知错误返回空（调用方保留原文案，原始信息留在输出区）', () => {
    expect(humanizeAgentError('something weird happened')).toBe('')
    expect(humanizeAgentError('')).toBe('')
  })
  it('Claude Code 绑非 Anthropic 账户失败时带协议层原因（v0.1.580）', () => {
    const ctx = { anthropicOnly: true, boundNonAnthropic: true }
    expect(humanizeAgentError('API Error: 404 model not found', ctx)).toContain('Anthropic 协议')
    expect(humanizeAgentError('something weird happened', ctx)).toContain('Anthropic 协议')
    expect(humanizeAgentError('something weird happened', { anthropicOnly: true, boundNonAnthropic: false })).toBe('')
  })
  it('Claude Code 免费路线不可用：env 不注入、可用性拦截、协议提示分账户（v0.1.580）', () => {
    expect(buildShellEnv({ kind: 'free' }, undefined, undefined, undefined, 'claude-code')).toEqual({})
    expect(buildShellEnv({ kind: 'free' }, undefined, undefined, undefined, 'qwen-code')).toEqual({
      OPENAI_API_KEY: 'public', OPENAI_BASE_URL: 'https://opencode.ai/zen/v1',
    })
    const claude = agentDef('claude-code')!
    expect(claude.anthropicOnly).toBe(true)
    const st = defaultAgentSettings()
    st.enabled['claude-code'] = true
    st.bindings['claude-code'] = { kind: 'free' }
    const avail = agentAvailability(claude, det({ cliPath: '/usr/local/bin/claude' }), st, [])
    expect(avail.state).toBe('blocked')
    expect(avail.reason).toContain('Anthropic 协议')
    const anthropicAcct = { id: 'a1', providerId: 'anthropic', label: 'Claude 官方', encryptedKey: 'x' } as never
    const otherAcct = { id: 'a2', providerId: 'deepseek', label: 'DeepSeek', encryptedKey: 'x' } as never
    expect(claudeProtocolHint(claude, { kind: 'account', accountId: 'a1' }, anthropicAcct)).toContain('可直接用于 Claude Code')
    expect(claudeProtocolHint(claude, { kind: 'account', accountId: 'a2' }, otherAcct)).toContain('/v1/messages')
    expect(claudeProtocolHint(agentDef('qwen-code')!, { kind: 'free' }, undefined)).toBe('')
  })
  it('v0.1.511（⑤）成类、v0.1.517 改文案：MISSING_CREDENTIAL 给两条补 Key 的路，绝不映射成登录失效', () => {
    const raw = 'MISSING_CREDENTIAL: llm-deepseek: no API key for provider route "deepseek-official"; store DEEPSEEK_API_KEY through the credentials service (the web Models page writes it), or export DEEPSEEK_API_KEY in the launching environment'
    const out = humanizeAgentError(raw)
    expect(out).toContain('还没有可用的 DeepSeek API Key')
    expect(out).toContain('给条目绑定 Key 管理里的 DeepSeek 账户')
    expect(out).toContain('网页版设置→模型里存入 Key 后重试')
    expect(out).not.toContain('登录态失效')
    expect(humanizeAgentError('no API key for provider route "x"')).toContain('还没有可用的 DeepSeek API Key')
  })
  it('v0.1.511（③⑥）：env: node 报错翻成人话（运行时缺失）', () => {
    expect(humanizeAgentError('env: node: No such file or directory')).toContain('运行环境没找到')
  })
})

describe('v0.1.517：DSH 条目 Key 绑定注入与状态口径', () => {
  const FAKE_KEY = 'FAKE-DSH-KEY-517'
  const bound: AgentAccountEntry = {
    id: 'native-dsh', agentId: 'dsh', label: '默认', credDir: 'native', enabled: true, createdAt: 0,
    keyBinding: { kind: 'account', accountId: 'acct-deepseek-1' },
  }
  const unbound: AgentAccountEntry = { id: 'ent-dsh-b', agentId: 'dsh', label: '账号A', credDir: 'isolated', enabled: true, createdAt: 1 }

  it('有绑定 + 有明文 Key → 注入 DEEPSEEK_API_KEY（原生与隔离条目同口径）', () => {
    expect(entryKeyEnvPairs(bound, FAKE_KEY)).toEqual([['DEEPSEEK_API_KEY', FAKE_KEY]])
    expect(entryKeyEnvPairs({ ...bound, credDir: 'isolated' }, FAKE_KEY)).toEqual([['DEEPSEEK_API_KEY', FAKE_KEY]])
  })
  it('无绑定 / 无明文 Key / 条目缺失 → 不注入', () => {
    expect(entryKeyEnvPairs(unbound, FAKE_KEY)).toEqual([])
    expect(entryKeyEnvPairs(bound, undefined)).toEqual([])
    expect(entryKeyEnvPairs(bound, '')).toEqual([])
    expect(entryKeyEnvPairs(undefined, FAKE_KEY)).toEqual([])
  })
  it('条目状态：派活成功过 = 已验证 > 已绑定待验证 > 未配置 Key', () => {
    expect(dshEntryKeyState(bound, true)).toEqual({ state: 'verified', text: '已验证' })
    expect(dshEntryKeyState(unbound, true).state).toBe('verified')
    expect(dshEntryKeyState(bound, false)).toEqual({ state: 'bound', text: '已绑定 Key · 待派活验证' })
    expect(dshEntryKeyState(unbound, false)).toEqual({ state: 'none', text: '未配置 Key' })
  })
  it('探测合成：DSH 只取目录、登录态永不下结论；Codex 口径不受影响', () => {
    const dsh = agentDef('dsh')!
    expect(dsh.probeInconclusive).toBe(true)
    const p = entryProbeIn(dsh, { id: 'native-dsh', credDir: 'native' })!
    expect(p.missingMeans).toBe('unknown')
    expect(p.probeExistsMeans).toBe('unknown')
    expect(p.probeFile).toBe('.credentials.yaml')
    const codex = entryProbeIn(agentDef('codex-desktop')!, { id: 'native-codex-desktop', credDir: 'native' })!
    expect(codex.probeExistsMeans).toBeUndefined()
    expect(codex.missingMeans).toBe('unknown')
  })
  it('探测合成（v0.1.533）：agy/codex 隔离条目缺失即确定未登录，原生口径不动', () => {
    // agy 隔离：查状态目录 .gemini/antigravity-cli；不存在 ⟺ agy 没在这个
    // HOME 跑过 ⟺ 还没登录（'no'）；存在仍只证明跑过（'unknown'）
    const agyIso = entryProbeIn(agentDef('antigravity')!, { id: 'ent-antigravity-x-0', credDir: 'isolated' })!
    expect(agyIso.probePath).toBe('.gemini/antigravity-cli')
    expect(agyIso.missingMeans).toBe('no')
    expect(agyIso.probeExistsMeans).toBe('unknown')
    // agy 原生：登录在钥匙串/原生目录，缺失不下结论
    const agyNat = entryProbeIn(agentDef('antigravity')!, { id: 'native-antigravity', credDir: 'native' })!
    expect(agyNat.missingMeans).toBe('unknown')
    // codex 隔离：建目录时已预置凭据存文件，auth.json 不在 = 还没登录
    const codexIso = entryProbeIn(agentDef('codex-desktop')!, { id: 'ent-codex-x-0', credDir: 'isolated' })!
    expect(codexIso.missingMeans).toBe('no')
    expect(codexIso.probeFile).toBe('auth.json')
  })
  it('DSH 就绪文案不再写「自身登录免 Key」，如实说明官方 API 路线', () => {
    const detFull: AgentDetectResult = { id: 'dsh', installed: true, via: 'cli', path: '/bin/dsh', cliPath: '/bin/dsh' }
    const s = { ...defaultAgentSettings(), enabled: { dsh: true } }
    const avail = agentAvailability(agentDef('dsh')!, detFull, s, [])
    expect(avail.state).toBe('ready')
    expect(avail.reason).toContain('官方 API')
    expect(avail.reason).not.toContain('免 Key')
  })
})
