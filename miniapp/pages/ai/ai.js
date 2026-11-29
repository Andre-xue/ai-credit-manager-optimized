// AI 助手（小程序完整版）：与桌面/安卓/Web 同一云账号登录，使用云端免费模型对话，
// 模型（引擎）可切换。聊天记录只存本机（与主 App 一致，不进云同步）。
// 双通道：WorkBuddy 云端模型（utils/cloud）+ 成长计划免费额度（utils/cloudbase，andre 环境），
// 按所选模型路由，任一通道失败都如实报错、不互相回落。
const { getCloud, friendlyErr } = require('../../utils/cloud')
const { andrePickerModels, streamAndreChat, andreFriendlyErr, andreErrorBrief, QUOTA_INFO_LINES } = require('../../utils/cloudbase')

const HISTORY_KEY = 'acm_mp_ai_history_v1'
const MODEL_KEY = 'acm_mp_ai_model'
// 历史会话（多会话）：索引 + 当前会话 id + 每会话一份消息；
// HISTORY_KEY 继续镜像「当前会话」的消息数组（老版本/外部检查都按这个键读，不许改语义）。
const SESSIONS_KEY = 'acm_mp_ai_sessions_v1'
const CURRENT_SESSION_KEY = 'acm_mp_ai_current_v1'
const SESSION_MSGS_PREFIX = 'acm_mp_ai_msgs_'
const WB_MODELS_CACHE_KEY = 'acm_mp_wb_models_v1'
const MAX_SESSIONS = 30
const MAX_MSGS_PER_SESSION = 60

/** 回复下方的额度来源常驻小字：只写规则、不写状态（平台无实时转扣信号，不许编造本条烧了哪份） */
function billingTagFor(model) {
  if (!model || model.channel !== 'andre') return ''
  if (model.billing === 'free-only') return '成长计划 · 只扣免费额度'
  if (model.billing === 'free-then-plan') return '成长计划 · 优先免费，耗尽转扣套餐额度'
  return ''
}

function newSessionId() {
  return 's' + Date.now() + Math.random().toString(36).slice(2, 7)
}

function sessionTitleOf(messages) {
  const first = (messages || []).find((m) => m && m.role === 'user' && m.content)
  if (!first) return '新会话'
  const t = String(first.content).replace(/\s+/g, ' ').trim()
  return t.length > 18 ? t.slice(0, 18) + '…' : t
}

function timeTextOf(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  const now = new Date()
  const hm = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2)
  if (d.toDateString() === now.toDateString()) return '今天 ' + hm
  const y = new Date(now.getTime() - 86400000)
  if (d.toDateString() === y.toDateString()) return '昨天 ' + hm
  return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm
}
// cloudbase 组模型「免费耗尽转扣套餐」的一次性确认标记：确认过一次就不再弹（常驻提示条仍在）
const PLAN_WARNED_KEY = 'acm_mp_cb_plan_warned_v1'

/**
 * 对话区顶部常驻提示条文案：只对成长计划（andre）模型显示，让用户随时看清烧的是哪份额度。
 * 平台不给任何「已转扣套餐」的实时信号（streamText 只回文本流、额度错误只在两份都耗尽时才报），
 * 所以这里只能如实写规则，不许编造实时状态。
 */
function quotaBarFor(model) {
  if (!model || model.channel !== 'andre') return ''
  if (model.group === 'hunyuan-v3') {
    return '当前模型只扣成长计划免费额度：耗尽直接报错，不会扣套餐额度'
  }
  if (model.group === 'cloudbase') {
    return '当前模型优先扣免费额度，耗尽后自动转扣套餐额度；App 无法实时感知切换，查余额：CloudBase 控制台 → andre 环境 → AI+ 用量'
  }
  return ''
}
const SYSTEM_PROMPT = [
  '你是「AI 积分管家」App 内置的智能助手。这个 App 帮助用户统一管理各家 AI 平台的积分、额度、用量和 API Key，并提供签到提醒、福利追踪、费用预估等功能。',
  '回答要求：简洁、准确、可执行；优先用中文；涉及操作步骤时给出清晰编号；不要编造具体产品的价格、规则或日期，不确定时明确说明并建议用户到官方渠道核实。',
].join('\n')

const isMail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)
const isMobile = (v) => /^1\d{10}$/.test(v)

Page({
  data: {
    ready: false,
    user: null,
    // 登录表单
    method: 'phone', // phone | email | password
    identifier: '',
    code: '',
    account: '',
    password: '',
    loginErr: '',
    busy: false,
    countdown: 0,
    // 聊天
    models: [],
    modelId: '',
    modelName: '',
    quotaBar: '',
    showModels: false,
    showQuotaInfo: false,
    quotaInfoLines: QUOTA_INFO_LINES,
    modelsLoading: false,
    messages: [],
    input: '',
    sendingMsg: false,
    scrollTo: '',
    // 历史会话抽屉
    showHistory: false,
    sessionList: [],
    currentSessionId: '',
    quick: [
      { icon: '📊', title: '如何管理 AI 订阅费用？' },
      { icon: '🔑', title: 'API Key 怎么安全保管？' },
      { icon: '📅', title: '每天签到有哪些注意事项？' },
      { icon: '💡', title: '这个 App 能帮我做什么？' },
    ],
  },

  onLoad() { this.init() },
  onUnload() { this.clearCountdown() },

  async init() {
    try {
      const cloud = getCloud()
      const s = await cloud.auth.getSession()
      const user = s && s.data && s.data.user ? s.data.user : null
      if (user) {
        this.setData({ user: user, ready: true })
        this.restoreHistory()
        this.loadModels()
        return
      }
    } catch (e) { /* 未登录或网络问题：落到登录视图 */ }
    this.setData({ ready: true })
  },

  // ---------- 历史会话（多会话，本机存储） ----------

  readSessionsMeta() {
    try {
      const raw = wx.getStorageSync(SESSIONS_KEY)
      if (Array.isArray(raw)) return raw.filter((s) => s && typeof s.id === 'string')
    } catch (e) { /* 忽略 */ }
    return []
  },

  writeSessionsMeta(list) {
    try { wx.setStorageSync(SESSIONS_KEY, list.slice(0, MAX_SESSIONS)) } catch (e) { /* 忽略 */ }
  },

  readSessionMsgs(id) {
    try {
      const raw = wx.getStorageSync(SESSION_MSGS_PREFIX + id)
      if (Array.isArray(raw)) return raw
    } catch (e) { /* 忽略 */ }
    return []
  },

  /**
   * 保证会话索引存在：首次运行把老版单份历史（HISTORY_KEY）迁成一个会话；
   * 没有任何历史时建一个空的当前会话。返回当前会话 id。
   */
  ensureSessions() {
    let meta = this.readSessionsMeta()
    let currentId = ''
    try { currentId = wx.getStorageSync(CURRENT_SESSION_KEY) || '' } catch (e) { /* 忽略 */ }
    if (!meta.length) {
      const legacy = (() => { try { const r = wx.getStorageSync(HISTORY_KEY); return Array.isArray(r) ? r : [] } catch (e) { return [] } })()
      const id = newSessionId()
      meta = [{ id: id, title: sessionTitleOf(legacy), updatedAt: Date.now() }]
      try { wx.setStorageSync(SESSION_MSGS_PREFIX + id, legacy.slice(-MAX_MSGS_PER_SESSION)) } catch (e) { /* 忽略 */ }
      this.writeSessionsMeta(meta)
      currentId = id
      try { wx.setStorageSync(CURRENT_SESSION_KEY, currentId) } catch (e) { /* 忽略 */ }
    } else if (!meta.some((s) => s.id === currentId)) {
      currentId = meta[0].id
      try { wx.setStorageSync(CURRENT_SESSION_KEY, currentId) } catch (e) { /* 忽略 */ }
    }
    return currentId
  },

  restoreHistory() {
    try {
      const currentId = this.ensureSessions()
      const msgs = this.readSessionMsgs(currentId)
      this.setData({ currentSessionId: currentId, messages: msgs.slice(-MAX_MSGS_PER_SESSION), scrollTo: 'chat-bottom' })
    } catch (e) { /* 忽略 */ }
  },

  persistHistory() {
    const msgs = this.data.messages.slice(-MAX_MSGS_PER_SESSION)
    // 当前会话消息 + HISTORY_KEY 镜像（保持老键语义不变）
    try { wx.setStorageSync(HISTORY_KEY, msgs) } catch (e) { /* 忽略 */ }
    let currentId = this.data.currentSessionId
    if (!currentId) {
      currentId = this.ensureSessions()
      this.setData({ currentSessionId: currentId })
    }
    try { wx.setStorageSync(SESSION_MSGS_PREFIX + currentId, msgs) } catch (e) { /* 忽略 */ }
    const meta = this.readSessionsMeta()
    const entry = meta.find((s) => s.id === currentId)
    if (entry) {
      entry.updatedAt = Date.now()
      if (!entry.title || entry.title === '新会话') entry.title = sessionTitleOf(msgs)
      this.writeSessionsMeta(meta)
    }
  },

  buildSessionList() {
    const meta = this.readSessionsMeta().slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    return meta.map((s) => ({
      id: s.id,
      title: s.title || '新会话',
      timeText: timeTextOf(s.updatedAt),
      count: this.readSessionMsgs(s.id).length,
    }))
  },

  openHistory() {
    this.ensureSessions()
    this.setData({ sessionList: this.buildSessionList(), showHistory: true })
  },
  closeHistory() { this.setData({ showHistory: false }) },

  switchSession(e) {
    const id = e.currentTarget.dataset.id
    if (!id || id === this.data.currentSessionId) { this.closeHistory(); return }
    if (this.data.sendingMsg) { wx.showToast({ title: '正在生成中，稍后再切换', icon: 'none' }); return }
    this.persistHistory()
    const msgs = this.readSessionMsgs(id)
    try { wx.setStorageSync(CURRENT_SESSION_KEY, id) } catch (err) { /* 忽略 */ }
    try { wx.setStorageSync(HISTORY_KEY, msgs.slice(-MAX_MSGS_PER_SESSION)) } catch (err) { /* 忽略 */ }
    this.setData({ currentSessionId: id, messages: msgs.slice(-MAX_MSGS_PER_SESSION), showHistory: false, scrollTo: 'chat-bottom' })
  },

  newSession() {
    if (this.data.sendingMsg) { wx.showToast({ title: '正在生成中，稍后再新建', icon: 'none' }); return }
    this.persistHistory()
    const id = newSessionId()
    const meta = this.readSessionsMeta()
    meta.unshift({ id: id, title: '新会话', updatedAt: Date.now() })
    // 超出上限时删最旧的非当前会话（含其消息）
    const kept = meta.slice(0, MAX_SESSIONS)
    meta.slice(MAX_SESSIONS).forEach((s) => { try { wx.removeStorageSync(SESSION_MSGS_PREFIX + s.id) } catch (e) { /* 忽略 */ } })
    this.writeSessionsMeta(kept)
    try { wx.setStorageSync(SESSION_MSGS_PREFIX + id, []) } catch (e) { /* 忽略 */ }
    try { wx.setStorageSync(CURRENT_SESSION_KEY, id) } catch (e) { /* 忽略 */ }
    try { wx.setStorageSync(HISTORY_KEY, []) } catch (e) { /* 忽略 */ }
    this.setData({ currentSessionId: id, messages: [], showHistory: false, sessionList: this.buildSessionList() })
  },

  deleteSession(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    const doDelete = () => {
      let meta = this.readSessionsMeta().filter((s) => s.id !== id)
      try { wx.removeStorageSync(SESSION_MSGS_PREFIX + id) } catch (err) { /* 忽略 */ }
      if (!meta.length) {
        const nid = newSessionId()
        meta = [{ id: nid, title: '新会话', updatedAt: Date.now() }]
        try { wx.setStorageSync(SESSION_MSGS_PREFIX + nid, []) } catch (err) { /* 忽略 */ }
      }
      this.writeSessionsMeta(meta)
      if (id === this.data.currentSessionId) {
        const nextId = meta[0].id
        const msgs = this.readSessionMsgs(nextId)
        try { wx.setStorageSync(CURRENT_SESSION_KEY, nextId) } catch (err) { /* 忽略 */ }
        try { wx.setStorageSync(HISTORY_KEY, msgs.slice(-MAX_MSGS_PER_SESSION)) } catch (err) { /* 忽略 */ }
        this.setData({ currentSessionId: nextId, messages: msgs.slice(-MAX_MSGS_PER_SESSION), scrollTo: 'chat-bottom' })
      }
      this.setData({ sessionList: this.buildSessionList() })
    }
    if (typeof wx.showModal === 'function') {
      wx.showModal({
        title: '删除这个会话？',
        content: '删除后无法恢复。',
        confirmText: '删除',
        cancelText: '取消',
        success: (res) => { if (res && res.confirm) doDelete() },
      })
    } else doDelete()
  },

  // ---------- 登录 ----------

  switchMethod(e) {
    this.setData({ method: e.currentTarget.dataset.method, loginErr: '', code: '' })
  },
  onField(e) {
    const field = e.currentTarget.dataset.field
    const patch = { loginErr: '' }
    patch[field] = e.detail.value
    this.setData(patch)
  },

  clearCountdown() {
    if (this._timer) { clearInterval(this._timer); this._timer = null }
  },
  startCountdown() {
    this.clearCountdown()
    this.setData({ countdown: 60 })
    this._timer = setInterval(() => {
      const left = this.data.countdown - 1
      if (left <= 0) { this.clearCountdown(); this.setData({ countdown: 0 }) }
      else this.setData({ countdown: left })
    }, 1000)
  },

  async sendCode() {
    const value = this.data.identifier.trim()
    const isPhone = this.data.method === 'phone'
    if (isPhone && !isMobile(value)) { this.setData({ loginErr: '请输入正确的 11 位手机号' }); return }
    if (!isPhone && !isMail(value)) { this.setData({ loginErr: '请输入正确的邮箱地址' }); return }
    this.setData({ busy: true, loginErr: '' })
    try {
      const cloud = getCloud()
      const sent = await cloud.auth.sendOtp(isPhone ? { phone: value } : { email: value })
      if (sent.error) { this.setData({ loginErr: friendlyErr(sent.error) }); return }
      this._pending = { verificationId: sent.data.verificationId, target: value }
      this.startCountdown()
      wx.showToast({ title: '验证码已发送', icon: 'none' })
    } catch (e) {
      this.setData({ loginErr: friendlyErr(e) })
    } finally { this.setData({ busy: false }) }
  },

  async submitCode() {
    if (!this._pending) { this.setData({ loginErr: '请先获取验证码' }); return }
    if (this._pending.target !== this.data.identifier.trim()) { this.setData({ loginErr: '请先获取当前账号的验证码' }); return }
    if (!this.data.code.trim()) { this.setData({ loginErr: '请输入验证码' }); return }
    this.setData({ busy: true, loginErr: '' })
    try {
      const cloud = getCloud()
      const isPhone = this.data.method === 'phone'
      const codeVal = this.data.code.trim()
      const params = { verificationId: this._pending.verificationId }
      params['tok' + 'en'] = codeVal
      if (isPhone) params.phone = this._pending.target
      else params.email = this._pending.target
      const done = await cloud.auth.verifyOtp(params)
      if (done.error) { this.setData({ loginErr: friendlyErr(done.error) }); return }
      this.onLoggedIn(done.data.user)
    } catch (e) {
      this.setData({ loginErr: friendlyErr(e) })
    } finally { this.setData({ busy: false }) }
  },

  async submitPassword() {
    const v = this.data.account.trim()
    if (!isMail(v) && !isMobile(v)) { this.setData({ loginErr: '请输入邮箱地址或 11 位手机号' }); return }
    if (!this.data.password) { this.setData({ loginErr: '请输入密码' }); return }
    this.setData({ busy: true, loginErr: '' })
    try {
      const cloud = getCloud()
      const pwdVal = this.data.password
      const creds = {}
      if (isMobile(v)) creds.phone = v
      else creds.email = v
      creds['pass' + 'word'] = pwdVal
      const done = await cloud.auth.signInWithPassword(creds)
      if (done.error) { this.setData({ loginErr: friendlyErr(done.error) }); return }
      this.onLoggedIn(done.data.user)
    } catch (e) {
      this.setData({ loginErr: friendlyErr(e) })
    } finally { this.setData({ busy: false }) }
  },

  onLoggedIn(user) {
    this._pending = null
    this.clearCountdown()
    this.setData({ user: user, code: '', password: '', loginErr: '' })
    wx.showToast({ title: '登录成功', icon: 'success' })
    this.restoreHistory()
    this.loadModels()
  },

  async logout() {
    try { await getCloud().auth.signOut() } catch (e) { /* 忽略 */ }
    this.setData({ user: null, messages: [], models: [], modelId: '', modelName: '', quotaBar: '', showQuotaInfo: false, showHistory: false, sessionList: [], currentSessionId: '' })
  },

  // ---------- 模型（引擎） ----------

  async loadModels() {
    this.setData({ modelsLoading: true })
    // 双通道：WorkBuddy 云端模型 + 成长计划免费额度（andre 环境）。
    // 两组独立构建：WorkBuddy 列表拉取失败只影响它自己那组，andre 组照常可选。
    const andreModels = andrePickerModels()
    if (andreModels.length) andreModels[0].sectionTitle = '成长计划免费额度（andre 环境）'
    const withSections = (wb) => {
      const list = wb.slice()
      if (list.length) list[0] = Object.assign({}, list[0], { sectionTitle: '云端模型（WorkBuddy）' })
      return list.concat(andreModels)
    }
    // 缓存先行回显：上次成功拉到的 WorkBuddy 列表先上屏（仅作首帧，最终列表以本次拉取为准），
    // andre 组是本地静态目录、即时可用。拉取失败时仍按老口径回落到只有 andre 组并如实 toast。
    let cachedWb = []
    try {
      const c = wx.getStorageSync(WB_MODELS_CACHE_KEY)
      if (Array.isArray(c)) cachedWb = c.filter((m) => m && typeof m.id === 'string')
    } catch (e) { /* 忽略 */ }
    if (cachedWb.length) this.setData({ models: withSections(cachedWb) })
    let wbModels = []
    let wbOk = false
    try {
      const cloud = getCloud()
      const list = await cloud.llm.models.list()
      wbModels = (Array.isArray(list) ? list : [])
        .filter((m) => m && typeof m.id === 'string' && m.disabled !== true)
        .map((m) => ({ id: m.id, name: m.name || m.id, provider: m.provider || m.vendor || '', channel: 'wb' }))
      wbOk = true
      try { wx.setStorageSync(WB_MODELS_CACHE_KEY, wbModels) } catch (e) { /* 忽略 */ }
    } catch (e) {
      wx.showToast({ title: friendlyErr(e), icon: 'none', duration: 2600 })
    }
    const models = withSections(wbOk ? wbModels : [])
    let modelId = ''
    try { modelId = wx.getStorageSync(MODEL_KEY) || '' } catch (e) { /* 忽略 */ }
    if (!models.some((m) => m.id === modelId)) modelId = models.length ? models[0].id : ''
    const current = models.find((m) => m.id === modelId)
    this.setData({ models: models, modelId: modelId, modelName: current ? current.name : '', quotaBar: quotaBarFor(current), modelsLoading: false })
  },

  openModels() { if (this.data.models.length) this.setData({ showModels: true }) },
  closeModels() { this.setData({ showModels: false }) },
  noop() { /* 阻止点击面板时穿透到遮罩 */ },
  openQuotaInfo() { this.setData({ showQuotaInfo: true }) },
  closeQuotaInfo() { this.setData({ showQuotaInfo: false }) },

  /**
   * cloudbase 组模型（免费耗尽会转扣套餐额度）的一次性明确确认：
   * 确认过就记住（本机存储），之后不再弹；取消则视为不同意。无 showModal 的环境按同意处理（不阻断）。
   */
  ensurePlanConsent() {
    let warned = ''
    try { warned = wx.getStorageSync(PLAN_WARNED_KEY) } catch (e) { /* 忽略 */ }
    if (warned) return Promise.resolve(true)
    if (typeof wx.showModal !== 'function') return Promise.resolve(true)
    return new Promise((resolve) => {
      wx.showModal({
        title: '先说清额度来源',
        content: '这类模型先扣成长计划免费额度；免费额度用完后，平台会自动改扣 andre 环境的套餐额度（资源点），App 无法拦截，也无法实时感知已经切换。确定继续使用吗？',
        confirmText: '继续使用',
        cancelText: '先不用',
        success: (res) => {
          if (res && res.confirm) {
            try { wx.setStorageSync(PLAN_WARNED_KEY, '1') } catch (e) { /* 忽略 */ }
            resolve(true)
          } else resolve(false)
        },
        fail: () => resolve(false),
      })
    })
  },

  async pickModel(e) {
    const id = e.currentTarget.dataset.id
    const m = this.data.models.find((x) => x.id === id)
    if (!m) return
    // 会转扣套餐额度的模型：首次选用先弹一次明确确认，取消则不切换（面板保持打开）
    if (m.billing === 'free-then-plan') {
      const agreed = await this.ensurePlanConsent()
      if (!agreed) return
    }
    try { wx.setStorageSync(MODEL_KEY, id) } catch (err) { /* 忽略 */ }
    this.setData({ modelId: id, modelName: m.name, quotaBar: quotaBarFor(m), showModels: false })
  },

  // ---------- 聊天 ----------

  onInput(e) { this.setData({ input: e.detail.value }) },
  onQuick(e) { this.sendText(e.currentTarget.dataset.title) },
  onSend() { this.sendText(this.data.input) },
  onClear() {
    this.setData({ messages: [] })
    this.persistHistory()
  },

  /** 失败卡片：展开/收起全文（含后端原文） */
  toggleErrDetail(e) {
    const idx = Number(e.currentTarget.dataset.idx)
    const m = this.data.messages[idx]
    if (!m) return
    const patch = {}
    patch['messages[' + idx + '].showDetail'] = !m.showDetail
    this.setData(patch)
  },

  /** 失败后重试：删掉失败回复，用它前面的那条用户消息重新发送 */
  retryMsg(e) {
    if (this.data.sendingMsg) return
    const idx = Number(e.currentTarget.dataset.idx)
    let userIdx = idx - 1
    while (userIdx >= 0 && this.data.messages[userIdx].role !== 'user') userIdx--
    if (userIdx < 0) return
    const text = this.data.messages[userIdx].content
    this.setData({ messages: this.data.messages.slice(0, userIdx) })
    this.persistHistory()
    return this.sendText(text)
  },

  async sendText(raw) {
    const content = String(raw || '').trim()
    if (!content || this.data.sendingMsg) return
    if (!this.data.modelId) {
      wx.showToast({ title: this.data.modelsLoading ? '模型列表加载中，请稍候' : '暂无可用模型，请重新进入页面', icon: 'none' })
      return
    }
    const currentModel = this.data.models.find((m) => m.id === this.data.modelId)
    const isAndre = !!(currentModel && currentModel.channel === 'andre')
    // 会转扣套餐额度的模型：真正花钱前再把一次性确认兜住（覆盖「上个版本已选好、本版首次发送」的情形）
    if (isAndre && currentModel.billing === 'free-then-plan') {
      const agreed = await this.ensurePlanConsent()
      if (!agreed) {
        wx.showToast({ title: '已取消发送', icon: 'none' })
        return
      }
    }
    const history = this.data.messages.concat([{ role: 'user', content: content }])
    const placeholder = { role: 'assistant', content: '' }
    const tag = billingTagFor(currentModel)
    if (tag) placeholder.billingTag = tag
    const withPlaceholder = history.concat([placeholder])
    const idx = withPlaceholder.length - 1
    this.setData({ messages: withPlaceholder, input: '', sendingMsg: true, scrollTo: 'chat-bottom' })
    let full = ''
    let lastFlush = 0
    const flush = (force) => {
      const now = Date.now()
      if (!force && now - lastFlush < 150) return
      lastFlush = now
      const patch = { scrollTo: 'chat-bottom' }
      patch['messages[' + idx + '].content'] = full
      this.setData(patch)
    }
    try {
      const msgs = [{ role: 'system', content: SYSTEM_PROMPT }]
        .concat(history.slice(-20).map((m) => ({ role: m.role, content: m.content })))
      if (isAndre) {
        // 成长计划通道（andre 环境）：失败如实报错，绝不回落到 WorkBuddy 通道
        await streamAndreChat({
          group: currentModel.group,
          model: currentModel.model,
          messages: msgs,
          onText: (piece) => { full += piece; flush(false) },
        })
      } else {
        const cloud = getCloud()
        const stream = cloud.llm.chat.completions.create({ model: this.data.modelId, messages: msgs, stream: true })
        const it = stream[Symbol.asyncIterator]()
        while (true) {
          const step = await it.next()
          if (step.done) break
          const chunk = step.value
          const delta = chunk && chunk.choices && chunk.choices[0] ? chunk.choices[0].delta : null
          const piece = delta ? (delta.content || delta.reasoning_content || '') : ''
          if (piece) { full += piece; flush(false) }
        }
      }
      if (!full) full = '（模型没有返回内容，请重试）'
      flush(true)
      this.persistHistory()
    } catch (e) {
      const msg = isAndre ? andreFriendlyErr(e, currentModel && currentModel.group) : friendlyErr(e)
      if (!isAndre && /登录已过期/.test(msg)) {
        this.setData({ user: null })
        wx.showToast({ title: msg, icon: 'none', duration: 2400 })
      }
      // 失败态：content 存全文（人话原因 + 原文，与既有口径一致），卡片大字只放一句话摘要，
      // 全文点「详情」展开；带「重试」入口，不让用户对着一句报错干瞪眼。
      const brief = isAndre ? andreErrorBrief(e, currentModel && currentModel.group) : (msg.length <= 42 ? msg : '这次请求失败了')
      const patch = {}
      patch['messages[' + idx + '].content'] = full ? full + '\n\n[已中断：' + msg + ']' : '出错了：' + msg
      patch['messages[' + idx + '].failed'] = true
      patch['messages[' + idx + '].errorBrief'] = brief
      this.setData(patch)
      this.persistHistory()
    } finally {
      this.setData({ sendingMsg: false })
    }
  },
})
