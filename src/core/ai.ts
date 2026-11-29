// AI 助手基础层：对话历史与模型选择的本机存取、系统提示与错误人话化。
// 对话历史仅存本机 localStorage，不纳入账单数据的云同步——聊天是私密且高频的内容，
// 与额度数据分离可避免同步载荷膨胀，也符合用户对对话隐私的预期。
// v0.1.563：原 WorkBuddy 云端模型路线（listModels / streamChat 走云网关 + cloud 会话）
// 已整条摘除，实际对话由 AIView 按所选路线分发（自有账户 / 上游免费 / 账号池 / 本地）。

const HISTORY_KEY = 'acm.ai.history.v1'
const CONV_KEY = 'acm.ai.conversationId'
const MODEL_KEY = 'acm.ai.model'

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  at: number
}

/** 应用 Self-owned 系统提示：始终把助手绑定在「AI 魔方」的业务语境内。 */
export const SYSTEM_PROMPT = [
  '你是「AI 魔方」App 内置的智能助手。这个 App 帮助用户统一管理各家 AI 平台的积分、额度、用量和 API Key，并提供签到提醒、福利追踪、费用预估等功能。',
  '回答要求：简洁、准确、可执行；优先用中文；涉及操作步骤时给出清晰编号；不要编造具体产品的价格、规则或日期，不确定时明确说明并建议用户到官方渠道核实。',
  '如果用户询问额度管理、签到、API Key 安全、费用控制等话题，结合这个 App 的功能给出建议；与产品无关的问题也可以正常回答，但保持礼貌与克制。',
].join('\n')

const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

export function loadHistory(): ChatMessage[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    if (!raw) return []
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr.filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') : []
  } catch { return [] }
}

export function saveHistory(messages: ChatMessage[]): void {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(messages.slice(-100))) } catch { /* 忽略 */ }
}

/** 获取/新建会话 ID（应用自管，用于请求关联；不承诺服务端记忆历史） */
export function getConversationId(): string {
  try {
    let id = localStorage.getItem(CONV_KEY)
    if (!id) { id = uid(); localStorage.setItem(CONV_KEY, id) }
    return id
  } catch { return uid() }
}

export function rotateConversationId(): string {
  const id = uid()
  try { localStorage.setItem(CONV_KEY, id) } catch { /* 忽略 */ }
  return id
}

export function loadModel(): string | null {
  try { return localStorage.getItem(MODEL_KEY) } catch { return null }
}

export function saveModel(id: string): void {
  try { localStorage.setItem(MODEL_KEY, id) } catch { /* 忽略 */ }
}

/** 把网络/接口错误转成用户可读的中文提示 */
export function friendlyAiError(error: unknown): string {
  const e = error as { name?: string; message?: string; code?: string; cors?: boolean }
  if (e?.name === 'AbortError') return '已停止生成'
  if (e?.cors) return '浏览器直连被跨域拦截，请在桌面客户端使用（走本地代理），或检查平台是否开放 API。'
  const msg = e?.message ?? String(error ?? '')
  const low = msg.toLowerCase()
  if (low.includes('quota') || low.includes('credit') || low.includes('额度')) return '模型额度不足，请稍后再试'
  if (low.includes('401') || low.includes('unauthorized') || low.includes('sign in')) return '请先登录后再使用 AI 助手'
  if (low.includes('timeout') || low.includes('timed out') || low.includes('network')) return '网络连接超时，请重试'
  if (low.includes('content_filter') || low.includes('blocked')) return '内容未通过安全检查，请换个说法'
  // 已带「调用失败：」前缀的不重复加；截断放宽到 300 字，确保平台返回的错误详情（如 GLM 的 code/message）能显示出来
  return msg.startsWith('调用失败') ? msg.slice(0, 300) : `调用失败：${msg.slice(0, 300)}`
}
