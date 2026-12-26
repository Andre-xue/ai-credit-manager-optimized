import { httpCall, parseJson } from './checkin'
import { listTokenMeta, loadTokenSecret, upsertTokenAccount, removeTokenAccount } from './tokenPool'
import { captureCheckinCredential, checkinLoginSupported, newLoginSlot } from './checkinLogin'
import { recordPoolUsage, pinnedFirst, loadPoolDefaultModel } from './poolCore'

/**
 * 豆包账户池渠道（v0.1.640）：依据 xdpool 审计协议事实独立实现。
 * 桌面客户端 UA/Referer 形状 + cookie 会话；账号与签到中心豆包账号
 * 共用同一份凭据（tokenPool doubao），登录一次两处可用。
 * 非公开接口冒充，可能触发风控/改版失效；凭据只存本机加密。
 */

const VERSION = '2.31.4'
const BOT_ID = '7338286299411103781'

export const DOUBAO_MODELS = [
  { id: '0', name: '豆包 快速', rate: '免费' },
  { id: '3', name: '豆包 2.1 Turbo', rate: '专家' },
  { id: 'seed-lite-7b', name: '豆包 2.1 Lite', rate: '限时优惠' },
  { id: '5', name: '豆包 2.1 Pro', rate: '0.65x' },
  { id: '9', name: '豆包 自动', rate: '小额免费' },
]

const CLIENT_PARAMS: Record<string, string> = {
  aid: '582478', real_aid: '582478', version_code: '20800', pc_version: VERSION,
  device_id: '2697515174213273', tea_uuid: '2697515174213273', web_id: '7677868049198630415',
  fp: 'verify_2697515174213273', chromium_version: '147.0.7727.149', runtime_version: '3.39.0',
  channel: 'win', language: 'zh', region: 'CN', sys_region: 'CN', tz_name: 'Asia/Shanghai',
  pkg_type: 'release_version', client_platform: 'pc_client', device_platform: 'web',
  doubao_device_platform: 'desktop', web_platform: 'desktop', samantha_web: '1', 'use-olympus-account': '1',
}

export function doubaoHeaders(cookie: string): Record<string, string> {
  return {
    'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36 SamanthaDoubao/${VERSION}`,
    Referer: 'chrome://doubao-chat/',
    Accept: '*/*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'sec-ch-ua': '"Chromium";v="147", "Not.A/Brand";v="8"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
    'agw-js-conv': 'str',
    'x-flow-trace': `${crypto.randomUUID().replace(/-/g, '')}-${crypto.randomUUID().replace(/-/g, '')}-01`,
    'last-event-id': 'undefined',
    Cookie: cookie,
  }
}

function queryUrl(endpoint: string, cookie: string): string {
  const params = new URLSearchParams({ ...CLIENT_PARAMS, web_tab_id: crypto.randomUUID() })
  const ms = /(?:^|;\s*)msToken=([^;]+)/.exec(cookie)?.[1]
  if (ms) params.set('msToken', ms)
  return `${endpoint}?${params.toString()}`
}

export interface DoubaoQuotaWindow { label: string; usedPercent: number; resetsAt: number }
export interface DoubaoQuota { windows: DoubaoQuotaWindow[]; plan?: string; fetchedAt: number }

const WINDOW_LABELS: Record<number, string> = { 1: '5 小时额度', 2: '周额度', 3: '活动赠送额度' }

export function parseDoubaoQuota(body: Record<string, unknown> | null, now = Date.now()): DoubaoQuota | null {
  const data = body?.data as Record<string, unknown> | undefined
  if (!data) return null
  const windows: DoubaoQuotaWindow[] = []
  for (const sectionKey of ['window_limit_section', 'incentive_quota_section']) {
    const section = data[sectionKey] as { window_limit_groups?: { window_limits?: Record<string, unknown>[] }[] } | undefined
    for (const group of section?.window_limit_groups ?? []) {
      for (const limit of group.window_limits ?? []) {
        const type = Number(limit.window_type ?? 0)
        const label = WINDOW_LABELS[type]
        if (!label) continue
        let used = typeof limit.used_percent === 'number' ? limit.used_percent : undefined
        if (used === undefined) {
          const total = Number(String(limit.total_amount ?? '').replace(/[^0-9.]/g, ''))
          const usedAmt = Number(String(limit.used_amount ?? '').replace(/[^0-9.]/g, ''))
          used = total > 0 ? Math.round((usedAmt / total) * 100) : 0
        }
        const end = Number(limit.end_time ?? 0)
        windows.push({ label, usedPercent: Math.min(100, Math.max(0, used)), resetsAt: end > 1e12 ? end : end > 0 ? end * 1000 : 0 })
      }
    }
  }
  const plan = ((data.current_subscription as { display?: { short_name?: string } } | undefined)?.display?.short_name) || undefined
  return { windows, plan, fetchedAt: now }
}

export interface DoubaoAccountView {
  id: string
  label: string
  quota?: DoubaoQuota
  error?: string
}

const quotaCache = new Map<string, DoubaoAccountView>()

export function listDoubaoAccounts(): DoubaoAccountView[] {
  return listTokenMeta('doubao').map(m => quotaCache.get(m.id) ?? { id: m.id, label: m.label })
}
export function hasDoubaoAccounts(): boolean { return listTokenMeta('doubao').length > 0 }
export const doubaoLoginSupported = (): boolean => checkinLoginSupported('doubao')

export async function refreshDoubaoQuota(id: string): Promise<DoubaoQuota> {
  const meta = listTokenMeta('doubao').find(m => m.id === id)
  const cookie = await loadTokenSecret('doubao', id)
  if (!meta || !cookie) throw new Error('豆包凭据读不出，请重新登录')
  try {
    const res = await httpCall('POST',
      queryUrl('https://www.doubao.com/alice/commerce/sale/subscription/quota/summary/', cookie),
      { ...doubaoHeaders(cookie), 'Content-Type': 'application/json' },
      JSON.stringify({ product_line: 'membership' }),
      // 719：额度是只读查询，网络失败走 IP 直连兜底绕代理域名路由
      { timeoutMs: 20000, directFallback: true })
    const quota = parseDoubaoQuota(parseJson(res.text))
    if (!quota) throw new Error(res.status === 401 || res.status === 403 ? '豆包登录可能已失效，请重新登录' : `额度查询失败（HTTP ${res.status}），点刷新重试；一直失败重新登录`)
    quotaCache.set(id, { id, label: meta.label, quota })
    return quota
  } catch (e) {
    quotaCache.set(id, { id, label: meta.label, error: e instanceof Error ? e.message : String(e) })
    throw e
  }
}

export async function refreshAllDoubaoQuotas(): Promise<void> {
  for (const m of listTokenMeta('doubao')) {
    try { await refreshDoubaoQuota(m.id) } catch { /* 已标注 */ }
  }
}

export async function loginDoubao(existingId?: string): Promise<{ label: string; updated: boolean }> {
  // 700 每账号独立存储槽位，后登不覆盖先登
  const existingMeta = existingId ? listTokenMeta('doubao').find(m => m.id === existingId) : undefined
  const slot = existingMeta?.storeSlot ?? existingMeta?.id ?? newLoginSlot()
  const cookie = await captureCheckinCredential('doubao', slot)
  // 账号名取 passport 接口，拿不到用默认名；保存前验额度接口通不通
  let label = '豆包账号'
  try {
    const res = await httpCall('GET', queryUrl('https://www.doubao.com/passport/account/info/v2/', cookie), doubaoHeaders(cookie), undefined, { timeoutMs: 15000, directFallback: true })
    const json = parseJson(res.text)
    const name = (json?.data as { name?: string } | undefined)?.name
    if (name) label = name
  } catch { /* 用默认名 */ }
  const saved = await upsertTokenAccount('doubao', label, cookie, existingId, { dedupeByLabel: label !== '豆包账号', storeSlot: slot })
  try { await refreshDoubaoQuota(saved.meta.id) } catch { /* 额度错误已标注，账号保留待重试 */ }
  return { label: saved.meta.label, updated: saved.updated }
}

export function removeDoubaoAccount(id: string): void {
  quotaCache.delete(id)
  removeTokenAccount('doubao', id)
}

// ---------------- 聊天 ----------------

export function buildDoubaoBody(prompt: string, modelId: string): Record<string, unknown> {
  const task = ['seed-lite-7b', '5', '9'].includes(modelId)
  const localMessageId = crypto.randomUUID()
  const modeId = task ? '3' : '1'
  const needDeepThink = task ? 10001 : 0
  return {
    messages: [{
      local_message_id: localMessageId,
      message_status: 0,
      content_block: [{
        block_type: 10000,
        block_id: crypto.randomUUID(),
        parent_id: '',
        meta_info: [],
        append_fields: [],
        content: { text_block: { text: prompt, icon_url: '', icon_url_dark: '', summary: '' }, pc_event_block: '' },
      }],
    }],
    option: {
      send_message_scene: '', create_time_ms: Date.now(), collect_id: '', is_audio: false,
      answer_with_suggest: false, agent_mode: 2, tts_switch: false, need_deep_think: needDeepThink,
      click_clear_context: false, from_suggest: false, is_regen: false, is_replace: false,
      is_from_click_option: false, is_from_click_softlink: false, disable_sse_cache: false,
      select_text_action: '', is_select_text: false, resend_for_regen: false, scene_type: 0,
      unique_key: crypto.randomUUID(), start_seq: 0, need_create_conversation: true,
      conversation_init_option: { need_ack_conversation: true },
      ...(task ? { conversation_mode: 2 } : {}),
      conversation_init_ext: { model_item_key: modelId, reasoning_effort: '0', mode_id: modeId },
      regen_query_id: [], edit_query_id: [], regen_instruction: '', no_replace_for_regen: false,
      message_from: 0, shared_app_name: '', shared_app_id: '',
      sse_recv_event_options: { support_chunk_delta: true }, support_lazy_fetch_stream: true,
      is_ai_playground: false, is_old_user: true,
      general_task_param: { server_do_compare: true },
      recovery_option: { is_recovery: false, req_create_time_sec: Math.floor(Date.now() / 1000), append_sse_event_scene: 0 },
      message_storage_type: 0, related_deleted_message_ids: {}, connector_info_list: [],
      model_config: {
        model_item_key: modelId,
        model_extra_params: task ? { input_token_limit: '256k' } : {},
        reasoning_effort: 0,
      },
      aggregate_params: {
        mention_skill_list: '[]', mention_plugin_list: '[]', mention_ext: '[{}]',
        conversation_mode: task ? '2' : '', mode_id: modeId, model_item_key: modelId,
        agent_mode: '2', reasoning_effort: '0', provider_id: '',
      },
    },
    client_meta: {
      local_conversation_id: `local_${crypto.randomUUID()}`,
      conversation_id: '',
      bot_id: BOT_ID,
      last_section_id: '',
      last_message_index: null,
      local_permissions: [
        { permission_name: 'ACCESS_COARSE_LOCATION', status: 1 },
        { permission_name: 'ACCESS_FINE_LOCATION', status: 1 },
        { permission_name: 'ACCESS_BACKGROUND_LOCATION', status: 1 },
      ],
    },
    user_context: [],
    ext: {
      agent_mode: '2', use_deep_think: String(needDeepThink), sub_conv_firstmet_type: '1',
      general_task_param: JSON.stringify({ server_do_compare: true }),
      collection_id: '', is_finish: '1',
      conversation_init_option: JSON.stringify({ need_ack_conversation: true }),
      commerce_credit_config_enable: '0',
    },
  }
}

/** 解析豆包三行帧流，提取正文（跳过思考块 10040 与用户回放 FULL_MSG_NOTIFY） */
export function parseDoubaoStream(text: string): { content: string; errorCode: number; errorMsg: string } {
  let content = ''
  let errorCode = 0
  let errorMsg = ''
  const thinkingIds = new Set<string>()
  const collect = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(collect); return }
    const r = node as Record<string, unknown>
    const blockType = Number(r.block_type ?? 0)
    const blockId = typeof r.block_id === 'string' ? r.block_id : ''
    const parentId = typeof r.parent_id === 'string' ? r.parent_id : ''
    if (blockType === 10040 || (parentId && thinkingIds.has(parentId))) {
      if (blockId) thinkingIds.add(blockId)
      return
    }
    const contentObj = r.content as { text_block?: { text?: unknown } } | undefined
    if (contentObj?.text_block && typeof contentObj.text_block.text === 'string' && blockType !== 10040) {
      content += contentObj.text_block.text
      return
    }
    for (const v of Object.values(r)) collect(v)
  }
  for (const block of text.split(/\r?\n\r?\n/)) {
    let event = ''
    const dataLines: string[] = []
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
    }
    const data = dataLines.join('\n')
    if (!data) continue
    let payload: unknown
    try { payload = JSON.parse(data) } catch { continue }
    if (event === 'STREAM_ERROR') {
      const rec = payload as { error_code?: number; error_msg?: string }
      errorCode = Number(rec.error_code ?? 0)
      errorMsg = rec.error_msg ?? ''
      continue
    }
    if (event === 'STREAM_CHUNK' || event === 'CHUNK_DELTA' || event === 'STREAM_MSG_NOTIFY') {
      collect(payload)
    }
  }
  return { content, errorCode, errorMsg }
}

/** 豆包菜单里一个模型条目 → 清单行；need_upgrade（未订阅）跳过，不放假模型 */
function doubaoMenuEntry(item: unknown): { id: string; name: string; rate: string } | null {
  if (!item || typeof item !== 'object') return null
  const r = item as Record<string, unknown>
  const sub = r.subscribe_config as { need_upgrade?: unknown } | undefined
  if (sub?.need_upgrade === true) return null
  const key = typeof r.model_item_key === 'string' && r.model_item_key ? r.model_item_key
    : typeof r.key === 'string' && r.key ? r.key : ''
  if (!key) return null
  const name = typeof r.name === 'string' && r.name ? r.name : key
  let rate = ''
  if (Array.isArray(r.tag_list)) {
    for (const tag of r.tag_list) {
      const text = tag && typeof tag === 'object' ? String((tag as { text?: unknown }).text ?? '').trim() : ''
      if (/\d+(?:\.\d+)?\s*[xX×]$/.test(text) || /免费/.test(text)) { rate = text; break }
    }
  }
  return { id: key, name, rate }
}

/** modeSelectData 文档 → 模型行（menu_item_list + mode_list.item_list，去重） */
export function parseDoubaoMenuModels(raw: unknown): { id: string; name: string; rate: string }[] {
  let candidate: unknown = raw
  if (candidate && typeof candidate === 'object' && 'data' in candidate) candidate = (candidate as { data: unknown }).data
  if (candidate && typeof candidate === 'object' && 'modeSelectData' in candidate) candidate = (candidate as { modeSelectData: unknown }).modeSelectData
  if (!candidate || typeof candidate !== 'object') return []
  const config = (candidate as { modeSelectConfig?: unknown; menuConfV2?: unknown }).modeSelectConfig
    ?? (candidate as { menuConfV2?: unknown }).menuConfV2
  if (!config || typeof config !== 'object') return []
  const record = config as Record<string, unknown>
  const lists: unknown[] = [record.menu_item_list]
  const modes = record.mode_list as { item_list?: unknown } | undefined
  if (modes && typeof modes === 'object') lists.push(modes.item_list)
  const out: { id: string; name: string; rate: string }[] = []
  const seen = new Set<string>()
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const entry = doubaoMenuEntry(item)
      if (!entry || seen.has(entry.id)) continue
      seen.add(entry.id)
      out.push(entry)
    }
  }
  return out
}

/** 从 /chat/ 页 HTML 里抠内嵌的 modeSelectData JSON（平衡括号扫描，独立实现） */
export function doubaoMenuFromHtml(html: string): unknown {
  const at = html.indexOf('"modeSelectData"')
  if (at < 0) return undefined
  const colon = html.indexOf(':', at + 16)
  if (colon < 0) return undefined
  let start = colon + 1
  while (start < html.length && /\s/.test(html[start])) start++
  if (html[start] !== '{') return undefined
  let depth = 0, inString = false, escaped = false
  for (let i = start; i < html.length; i++) {
    const ch = html[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        try { return JSON.parse(html.slice(start, i + 1)) } catch { return undefined }
      }
    }
  }
  return undefined
}

/**
 * 拉最新模型清单（654，口径据 xdpool 克隆 doubao-menu）：豆包无模型目录接口，
 * 菜单由 /chat/ 页服务端渲染内嵌 modeSelectData，带登录 cookie 读整页解析。
 * 写死清单在前（实测可用），远端发现的补在后面；拉不到抛错由目录层回落。
 */
export async function fetchDoubaoCatalogModels(): Promise<{ id: string; name: string; rate: string }[]> {
  const metas = listTokenMeta('doubao')
  if (!metas.length) throw new Error('豆包账号池是空的')
  let lastError = ''
  for (const meta of metas) {
    try {
      const cookie = await loadTokenSecret('doubao', meta.id)
      if (!cookie) { lastError = '凭据读不出'; continue }
      const res = await httpCall('GET', 'https://www.doubao.com/chat/', {
        ...doubaoHeaders(cookie), Accept: 'text/html',
      }, undefined, { timeoutMs: 20000, directFallback: true })
      if (res.status !== 200) { lastError = `HTTP ${res.status}`; continue }
      const discovered = parseDoubaoMenuModels(doubaoMenuFromHtml(res.text))
      if (!discovered.length) { lastError = '菜单为空'; continue }
      const byId = new Map(DOUBAO_MODELS.map(m => [m.id, { ...m }]))
      for (const m of discovered) {
        const known = byId.get(m.id)
        if (!known) byId.set(m.id, m)
        else if (!known.rate && m.rate) known.rate = m.rate
      }
      return [...byId.values()]
    } catch (e) { lastError = e instanceof Error ? e.message : String(e) }
  }
  throw new Error(`豆包模型目录没拉到（${lastError || '无可用账号'}）`)
}

export async function doubaoChat(
  messages: { role: string; content: string }[],
  opts: { model?: string; onDelta?: (d: string) => void },
): Promise<{ text: string; accountLabel: string }> {
  const metas = pinnedFirst(listTokenMeta('doubao'), 'doubao')
  if (!metas.length) throw new Error('豆包账号池是空的，先到 账号/签到登录豆包')
  const prompt = messages.map(m => (m.role === 'user' ? m.content : `[${m.role}] ${m.content}`)).join('\n\n')
  let lastError = ''
  for (const meta of metas) {
    const model = opts.model || loadPoolDefaultModel('doubao', meta.id) || DOUBAO_MODELS[0].id
    try {
      const cookie = await loadTokenSecret('doubao', meta.id)
      if (!cookie) { lastError = `豆包 ${meta.label} 凭据读不出`; continue }
      const res = await httpCall('POST',
        queryUrl('https://www.doubao.com/chat/completion', cookie),
        { ...doubaoHeaders(cookie), 'Content-Type': 'application/json' },
        JSON.stringify(buildDoubaoBody(prompt, model)))
      const parsed = parseDoubaoStream(res.text)
      if (res.status === 200 && parsed.content && !parsed.errorCode) {
        if (opts.onDelta) opts.onDelta(parsed.content)
        recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: `豆包·${meta.label}`, model: model, ok: true, attempt: 1, chars: parsed.content.length })
        return { text: parsed.content, accountLabel: meta.label }
      }
      lastError = parsed.errorCode === 710022004
        ? '豆包触发风控验证（710022004），请打开豆包手动发一条消息完成验证后再试'
        : `豆包 ${meta.label} 失败（HTTP ${res.status}${parsed.errorCode ? `，码 ${parsed.errorCode}` : ''}）${parsed.errorMsg ? `：${parsed.errorMsg}` : ''}`
      recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: `豆包·${meta.label}`, model: model, ok: false, attempt: 1, chars: 0 })
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e)
      recordPoolUsage({ at: Date.now(), accountId: meta.id, accountLabel: `豆包·${meta.label}`, model: model, ok: false, attempt: 1, chars: 0 })
    }
  }
  throw new Error(lastError || '豆包全部账号不可用')
}
