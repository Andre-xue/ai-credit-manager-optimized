import { httpCall, parseJson } from './checkin'
import { listMmMeta, mmCredBox } from './mmPool'
import { listTokenMeta, loadTokenSecret } from './tokenPool'
import { loadPinnedCurrent, orderAccountsByStrategy, recordPoolUsage } from './poolCore'

/**
 * 天翼 / MiniMax 账号池聊天（v0.1.671）：两家此前只有签到账号、模型弹窗
 * 账号池不显示（只见 WorkBuddy/Marvis/AutoClaw）。已登录平台补齐进弹窗，
 * 发送走各自已登录凭据：MiniMax 官方 OpenAI 形接口；天翼网页凭据试
 * superCowork 网关（桌面客户端签名限制下失败如实报错，不假装成功）。
 * 固定账号（pinnedCurrent）置首，与账号小窗同一份。
 */

export interface ExtraPoolChatResult { text: string; accountLabel: string }

type Msg = { role: string; content: string }

function extractText(text: string): string {
  const body = parseJson(text)
  if (body) {
    const choices = body.choices as { message?: { content?: unknown }; delta?: { content?: unknown }; text?: unknown }[] | undefined
    const c = choices?.[0]?.message?.content ?? choices?.[0]?.delta?.content ?? choices?.[0]?.text
    if (typeof c === 'string' && c) return c
    if (Array.isArray(c)) {
      const joined = c.map(p => (p && typeof p === 'object' ? String((p as Record<string, unknown>).text ?? '') : '')).join('')
      if (joined) return joined
    }
    const data = (body.data && typeof body.data === 'object' ? body.data : {}) as Record<string, unknown>
    for (const v of [data.content, data.text, data.reply, body.content, body.text]) {
      if (typeof v === 'string' && v) return v
    }
  }
  // SSE 兜底
  let out = ''
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t.startsWith('data:')) continue
    const payload = t.slice(5).trim()
    if (!payload || payload === '[DONE]') continue
    try {
      const j = JSON.parse(payload) as Record<string, unknown>
      const choices = j.choices as { delta?: { content?: string }; message?: { content?: string } }[] | undefined
      out += choices?.[0]?.delta?.content ?? choices?.[0]?.message?.content ?? ''
    } catch { /* 跳过坏行 */ }
  }
  return out
}

export async function minimaxPoolChat(
  messages: Msg[],
  opts: { model?: string; onDelta?: (d: string) => void; sessionPwd?: string },
): Promise<ExtraPoolChatResult> {
  const metas = listMmMeta()
  if (!metas.length) throw new Error('MiniMax 账号池是空的，先到 账号/签到添加 MiniMax 账号')
  const ordered = orderAccountsByStrategy(metas, 'minimax', () => ({}))
  const model = opts.model || 'MiniMax-M4'
  let lastError = ''
  for (const meta of ordered) {
    try {
      const cred = await mmCredBox(meta.id, opts.sessionPwd).load()
      if (!cred?.accessToken) { lastError = `MiniMax ${meta.label} 凭据读不出`; continue }
      const res = await httpCall('POST', 'https://api.minimax.cn/v1/chat/completions', {
        'Content-Type': 'application/json', accept: 'application/json',
        authorization: `Bearer ${cred.accessToken}`,
      }, JSON.stringify({ model, messages, stream: false }))
      const text = res.status === 200 ? extractText(res.text) : ''
      if (text) {
        opts.onDelta?.(text)
        recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: `MiniMax·${meta.label}`, model, ok: true, attempt: 1, chars: text.length })
        return { text, accountLabel: meta.label }
      }
      lastError = `MiniMax ${meta.label} 失败（HTTP ${res.status}）：${res.text.slice(0, 200)}`
      recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: `MiniMax·${meta.label}`, model, ok: false, attempt: 1, chars: 0 })
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e)
    }
  }
  throw new Error(lastError || 'MiniMax 全部账号不可用')
}

const TA_ORIGIN = 'https://agent.teleai.com.cn'

function taChatHeaders(secret: string): Record<string, string> {
  const raw = secret.trim().replace(/^Bearer\s+/i, '')
  let cookie = ''
  let token = ''
  if (raw.includes('=')) {
    cookie = raw.replace(/^cookie:\s*/i, '')
    for (const part of cookie.split(/;\s*/)) {
      const i = part.indexOf('=')
      if (i > 0 && ['operationToken', 'operToken', 'X-Token', 'user_token'].includes(part.slice(0, i).trim())) {
        token = part.slice(i + 1).trim(); break
      }
    }
  } else {
    cookie = `operationToken=${raw}`
    token = raw
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json', accept: 'application/json',
    origin: TA_ORIGIN, referer: `${TA_ORIGIN}/teleagent`,
    'x-app-version': '1.0.0', 'x-os-type': 'web', 'x-channel-id': 'web', 'x-runtime-env': 'prod',
    'x-timestamp': String(Math.floor(Date.now() / 1000)),
    'x-nonce': `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`,
    cookie,
  }
  if (token) headers['x-token'] = token
  return headers
}

export async function teleagentPoolChat(
  messages: Msg[],
  opts: { model?: string; onDelta?: (d: string) => void },
): Promise<ExtraPoolChatResult> {
  const metas = listTokenMeta('teleagent')
  if (!metas.length) throw new Error('天翼账号池是空的，先到 账号/签到添加天翼账号')
  const pinned = loadPinnedCurrent('teleagent')
  const ordered = [...metas].sort((a, b) => (b.id === pinned ? 1 : 0) - (a.id === pinned ? 1 : 0))
  const model = opts.model || 'chat-pro'
  let lastError = ''
  for (const meta of ordered) {
    const secret = await loadTokenSecret('teleagent', meta.id).catch(() => null)
    if (!secret) { lastError = `天翼 ${meta.label} 凭据读不出`; continue }
    for (const path of ['/superCowork/sapi/chat/completions', '/meter/super-agent/chat/completions']) {
      try {
        const res = await httpCall('POST', `${TA_ORIGIN}${path}`, taChatHeaders(secret),
          JSON.stringify({ model, messages, stream: false }))
        const text = res.status === 200 ? extractText(res.text) : ''
        if (text) {
          opts.onDelta?.(text)
          recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: `天翼·${meta.label}`, model, ok: true, attempt: 1, chars: text.length })
          return { text, accountLabel: meta.label }
        }
        lastError = `天翼 ${meta.label} 失败（HTTP ${res.status}）：${res.text.slice(0, 200)}`
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e)
      }
    }
    recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: `天翼·${meta.label}`, model, ok: false, attempt: 1, chars: 0 })
  }
  throw new Error(`${lastError || '天翼全部账号不可用'}（天翼聊天网关可能需桌面客户端签名凭据，网页登录凭据未必能调）`)
}

export function hasTeleagentAccounts(): boolean { return listTokenMeta('teleagent').length > 0 }
export function hasMinimaxAccounts(): boolean { return listMmMeta().length > 0 }
