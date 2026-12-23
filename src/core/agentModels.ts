// 工作台各 Agent 模型选择（v0.1.717）：此前只有 DevEco 有模型下拉，
// Ethan 问为啥其他无法选择模型。口径：CLI 支持 --model/-m 的给下拉，
// 清单能动态拉的动态拉（agy models / opencode models / pi --list-models），
// 拉不到只给「默认（以 App/CLI 内为准）」+ 已核实别名，不造假清单；
// DSH 无 --model 参数（模型在 DSH 自己配置里），界面明示不给假下拉。

export interface AgentModelSpec {
  /** 动态清单命令（agentRunCapture 的 args）；无则用 fallback */
  listArgs?: string[]
  /** 已核实可用的模型别名（不含 '' 默认项） */
  fallback: string[]
  note: string
}

export const AGENT_MODEL_SPECS: Record<string, AgentModelSpec> = {
  antigravity: {
    listArgs: ['models'], fallback: [],
    note: 'agy models 实时清单（需已登录）；选默认则以 Antigravity 内为准',
  },
  'claude-code': {
    fallback: ['sonnet', 'opus', 'haiku'],
    note: '官方别名 sonnet/opus/haiku；绑 Anthropic 账户时以绑定账户模型为准',
  },
  'codex-desktop': {
    fallback: [],
    note: 'Codex 无模型清单命令，默认以 Codex 内设置为准',
  },
  'kimi-code': {
    fallback: [],
    note: 'Kimi 模型别名在 kimi 配置里，默认以 Kimi 内为准；绑账户时走注入模型',
  },
  opencode: {
    listArgs: ['models'], fallback: [],
    note: 'opencode models 实时清单（provider/model）',
  },
  pi: {
    listArgs: ['--list-models'], fallback: [],
    note: 'pi --list-models 实时清单',
  },
  'qwen-code': {
    fallback: [],
    note: 'Qwen 模型以 qwen 内 /auth 与设置为准',
  },
}

/** 解析动态清单输出：agy 每行 slug 开头；opencode 每行 provider/model；
 *  pi 表格行取含 / 或 - 的首词。宽容去 ANSI/列表符号，去重封顶 80。 */
export function parseAgentModelList(output: string): string[] {
  const out: string[] = []
  for (const raw of String(output ?? '').split('\n')) {
    // eslint-disable-next-line no-control-regex
    const line = raw.replace(/\[[0-9;?]*[A-Za-z]/g, '').trim().replace(/^[•*-]\s*/, '')
    if (!line) continue
    const first = line.split(/\s+/)[0]
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(first)) continue
    if (/^(model|provider|name|id|available|models|usage|error|warning)$/i.test(first)) continue
    if (!first.includes('-') && !first.includes('/') && !first.includes('.')) continue
    if (!out.includes(first)) out.push(first)
    if (out.length >= 80) break
  }
  return out
}

/** agy models 成功且有清单 = 已登录（官方要求登录才能列模型） */
export function agyLoginFromModels(exitCode: number | null, output: string): 'yes' | 'no' | 'unknown' {
  if (parseAgentModelList(output).length) return 'yes'
  if (/not (signed|logged) in|sign in|login|auth/i.test(output)) return 'no'
  if (exitCode !== null && exitCode !== 0) return 'no'
  return 'unknown'
}
