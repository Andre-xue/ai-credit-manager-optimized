import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { loadState } from '../core/store'
import { getBiometricPassword } from '../core/crypto'
import { hasLegacyOperationalCreds } from '../core/credMigration'
import {
  readLastCheckinRun, runAllCheckins, summarizeCheckinRun, checkinRunIsToday,
  getAutoCheckinEnabled, setAutoCheckinEnabled, hasCheckinSources, clearLastCheckinRun, type CheckinRun,
} from '../core/checkinRun'
import {
  buildMiniBalances, miniCheckinErrors, miniCheckinPrimary,
  parseMiniTasks, summarizeMiniTasks, parseMiniLedger, todayUsageSummary,
  freeChainStatusText, type MiniChainRoute,
} from '../core/miniSummary'
import { hydrateLocalStore, readLocalStore } from '../core/localStore'
import { isAccountEnabled } from '../core/keyFilters'
import { chainAvailability, loadChainMode } from '../core/freeChain'
import { inferbaseGate } from '../core/inferbase'
import { oneAiGate } from '../core/oneai'
import { anyApiGate } from '../core/anyapi'
import { tokenRouterGate } from '../core/tokenrouter'
import { hasPoolAccounts } from '../core/wbPool'
import {
  POINTS_JOBS, readPointsSettings, readPointsLedger, duePointsJobs,
  consumedSlotsToday, shanghaiHour, runPointsJob,
} from '../core/pointsAuto'
import type { AppState } from '../core/types'
import { t } from '../core/i18n'

/**
 * 菜单栏迷你窗（桌面端专用，独立窗口 #/mini，v0.1.587 横向标签版）：
 * 顶部横排 4 标签「概览 / 积分 / 额度 / 工作台」，窗口高度固定（Rust 348×470），
 * 切换标签不变高，明细在窗内滚动，底部快捷入口固定。标签带异常角标。
 * 余额刷新经 Tauri 事件请主窗口代刷（保险箱会话只在主窗口），结果回读本机键。
 * 样式用内联 + 自带明暗调色板，不依赖主应用的 CSS 变量作用域。
 */

type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
function tauriInvoke(): InvokeFn | undefined {
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: InvokeFn } }
  return w.__TAURI_INTERNALS__?.invoke
}

const REFRESH_RESULT_KEY = 'acm.mini.refreshResult.v1'

type MiniTab = 'overview' | 'checkin' | 'quota' | 'workbench'

function MiniJellyToggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  const [anim, setAnim] = useState<'on' | 'off' | null>(null)
  const prev = useRef(checked)
  useEffect(() => {
    if (prev.current !== checked) {
      setAnim(checked ? 'on' : 'off')
      prev.current = checked
      const t = window.setTimeout(() => setAnim(null), 360)
      return () => window.clearTimeout(t)
    }
  }, [checked])
  return (
    <button role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
      className={`jelly-toggle ${checked ? 'is-on' : ''}`} aria-label={checked ? '关闭自动签到' : '开启自动签到'}
      style={{ transform: 'scale(0.82)', transformOrigin: 'right center' }}>
      <span className={`jelly-dot ${anim ? `anim-${anim}` : (checked ? 'static-on' : 'static-off')}`} />
    </button>
  )
}

export function MiniView() {
  const [state, setState] = useState<AppState>(() => loadState())
  const [lastRun, setLastRun] = useState<CheckinRun | null>(() => readLastCheckinRun())
  const [autoOn, setAutoOn] = useState(() => getAutoCheckinEnabled())
  const [pointsLedger, setPointsLedger] = useState(() => readPointsLedger())
  const [pointsSettings, setPointsSettings] = useState(() => readPointsSettings())
  const [tab, setTab] = useState<MiniTab>('overview')
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({})
  useEffect(() => { setOpenGroups({}) }, [lastRun?.at])
  const [checking, setChecking] = useState(false)
  const [checkMsg, setCheckMsg] = useState('')
  const [pwdInput, setPwdInput] = useState('')
  const [needPwd, setNeedPwd] = useState(false)
  const [detailOpen, setDetailOpen] = useState(false)
  const [normalOpen, setNormalOpen] = useState(false)
  // 清除记录二次确认：点一次变「确认清除？」，5 秒内不点第二下自动撤回
  const [confirmClear, setConfirmClear] = useState(false)
  useEffect(() => {
    if (!confirmClear) return
    const t = window.setTimeout(() => setConfirmClear(false), 5000)
    return () => window.clearTimeout(t)
  }, [confirmClear])
  const doClearLastRun = () => {
    if (!confirmClear) { setConfirmClear(true); return }
    setConfirmClear(false)
    clearLastCheckinRun()
    setLastRun(null)
    setDetailOpen(false)
    setCheckMsg(getAutoCheckinEnabled()
      ? '签到记录已清除（自动签到开着，今天会再跑一次，各平台会显示已领）'
      : '签到记录已清除')
  }
  const collapseRef = useRef<number | null>(null)
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches)
  const [tasksRaw, setTasksRaw] = useState<string | null>(() => readLocalStore('agents-tasks'))
  const [ledgerRaw, setLedgerRaw] = useState<string | null>(() => readLocalStore('agents-ledger'))
  const [refreshing, setRefreshing] = useState(false)
  const [refreshMsg, setRefreshMsg] = useState('')
  const refreshReqAtRef = useRef(0)

  const refresh = useCallback(() => {
    setState(loadState())
    const run = readLastCheckinRun()
    setLastRun(run)
    if (run && Date.now() - run.at > 120_000 && !run.items.some(i => i.outcome === 'error')) setDetailOpen(false)
    setAutoOn(getAutoCheckinEnabled())
    setPointsLedger(readPointsLedger())
    setPointsSettings(readPointsSettings())
    setTasksRaw(readLocalStore('agents-tasks'))
    setLedgerRaw(readLocalStore('agents-ledger'))
  }, [])

  // 一键签到：全程在本窗完成。v0.1.470 起凭据是本地密钥加密，没密码照样签；
  // 只有旧版凭据还没迁移时才需要主密码（指纹副本或本窗输入）解锁一次完成迁移。
  const doCheckin = async () => {
    if (checking) return
    const pwd = getBiometricPassword() || pwdInput
    if (!pwd && hasLegacyOperationalCreds()) { setNeedPwd(true); setCheckMsg('有旧版加密的签到凭据：输入主密码解锁一次完成迁移，之后签到不再需要密码'); return }
    setChecking(true); setCheckMsg('')
    if (collapseRef.current) window.clearTimeout(collapseRef.current)
    try {
      const run = await runAllCheckins(pwd || undefined)
      // 积分自动化已开启项一并立即运行（与签到同一按钮，数据不重复领）
      for (const j of POINTS_JOBS) {
        if (readPointsSettings().enabled[j.id]) await runPointsJob(j.id, pwd || undefined).catch(() => null)
      }
      setPointsLedger(readPointsLedger())
      setLastRun(run)
      setNeedPwd(false); setPwdInput('')
      setCheckMsg(summarizeCheckinRun(run))
      setDetailOpen(true)
      if (!run.items.some(i => i.outcome === 'error')) {
        collapseRef.current = window.setTimeout(() => { setDetailOpen(false); setCheckMsg('') }, 6000)
      }
    } catch (e) {
      setCheckMsg(e instanceof Error ? e.message : '签到失败')
    } finally { setChecking(false) }
  }

  // 刷新余额：请主窗口代刷（真刷新官方余额），结果经本机键回读；25 秒无结果如实提示
  const doRefreshBalances = () => {
    if (refreshing) return
    const invoke = tauriInvoke()
    if (!invoke) { setRefreshMsg('当前环境无法刷新，请打开主窗口刷新余额'); return }
    refreshReqAtRef.current = Date.now()
    setRefreshing(true)
    setRefreshMsg('')
    void invoke('mini_refresh_balances').catch(() => {
      setRefreshing(false)
      setRefreshMsg('刷新请求没发出去，请打开主窗口刷新余额')
    })
  }

  useEffect(() => {
    void hydrateLocalStore().then(() => refresh())
    const onStorage = () => {
      refresh()
      // 主窗口代刷结果：只认本次请求之后写入的结果
      try {
        const raw = localStorage.getItem(REFRESH_RESULT_KEY)
        if (!raw) return
        const r = JSON.parse(raw) as { at?: number; ok?: boolean; message?: string }
        if (typeof r.at === 'number' && r.at >= refreshReqAtRef.current && refreshReqAtRef.current > 0) {
          refreshReqAtRef.current = 0
          setRefreshing(false)
          setRefreshMsg(r.message ?? (r.ok ? '已刷新' : '刷新失败'))
        }
      } catch { /* 结果键损坏时忽略，超时提示兜底 */ }
    }
    const onFocus = () => refresh()
    window.addEventListener('storage', onStorage)
    window.addEventListener('focus', onFocus)
    const t = window.setInterval(refresh, 30_000)
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onMq = () => setSystemDark(mq.matches)
    mq.addEventListener('change', onMq)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('focus', onFocus)
      window.clearInterval(t)
      mq.removeEventListener('change', onMq)
    }
  }, [refresh])

  useEffect(() => {
    if (!refreshing) return
    const t = window.setTimeout(() => {
      refreshReqAtRef.current = 0
      setRefreshing(false)
      setRefreshMsg('主窗口未响应，请打开主窗口刷新余额')
    }, 25_000)
    return () => window.clearTimeout(t)
  }, [refreshing])

  const themePref = state.settings.theme ?? 'system'
  const dark = themePref === 'dark' || (themePref === 'system' && systemDark)
  const warm = themePref === 'warm'

  const balances = useMemo(() => buildMiniBalances(state), [state])
  const isToday = checkinRunIsToday(lastRun)
  const checkinErrors = miniCheckinErrors(lastRun)
  const pointsDue = duePointsJobs(pointsSettings, consumedSlotsToday(), shanghaiHour())
  const pointsFailures = pointsLedger.entries.filter(e => !e.ok).length
  const pointsBadge = pointsDue.length + pointsFailures + (isToday ? checkinErrors : 0)
  const checkinTodayPoints = isToday && lastRun ? lastRun.items.reduce((sum, i) => sum + (i.points ?? 0), 0) : 0
  const pointsTodayTotal = pointsLedger.todayPoints + checkinTodayPoints
  const checkinPrimary = miniCheckinPrimary(lastRun, isToday)
  const tasksParsed = useMemo(() => parseMiniTasks(tasksRaw), [tasksRaw])
  const tasksSummary = useMemo(() => summarizeMiniTasks(tasksParsed.tasks), [tasksParsed])
  const ledgerParsed = useMemo(() => parseMiniLedger(ledgerRaw), [ledgerRaw])
  const todayUsage = useMemo(() => todayUsageSummary(state, ledgerParsed.entries), [state, ledgerParsed])

  const chainText = useMemo(() => {
    const routes: MiniChainRoute[] = []
    for (const a of state.accounts) {
      if (!isAccountEnabled(a)) continue
      const gate = a.providerId === 'inferbase' ? inferbaseGate(a)
        : a.providerId === 'oneai' ? oneAiGate(a)
        : a.providerId === 'anyapi' ? anyApiGate(a)
        : a.providerId === 'tokenrouter' ? tokenRouterGate(a) : null
      if (!gate?.enabled) continue
      const av = chainAvailability(`${a.providerId}:${a.id}`)
      routes.push({ label: a.label, available: av.available, reason: av.reason })
    }
    try {
      if (hasPoolAccounts()) {
        const av = chainAvailability('wbpool')
        routes.push({ label: 'WorkBuddy 账号池', available: av.available, reason: av.reason })
      }
    } catch { /* 池不可用不计入 */ }
    return freeChainStatusText(loadChainMode(), routes)
  }, [state])

  const invoke = tauriInvoke()
  const goMain = (section?: string) => void invoke?.('show_main', { section: section ?? null })
  const hide = () => void invoke?.('mini_hide')
  const quit = () => void invoke?.('quit_app')

  const c = dark
    ? { bg: '#14161c', card: '#1d2027', border: '#2a2e38', text: '#e8eaee', sub: '#9aa1ad', faint: '#6b7280' }
    : warm
      ? { bg: '#fffdf8', card: '#faf3e0', border: '#eae0c6', text: '#2e2417', sub: '#6f6151', faint: '#a6967e' }
      : { bg: '#ffffff', card: '#f6f6f8', border: '#e7e7ea', text: '#191a1e', sub: '#5f6368', faint: '#9aa0a6' }
  const card: React.CSSProperties = { background: c.card, border: `1px solid ${c.border}`, borderRadius: 14, padding: '12px 14px' }
  const btn: React.CSSProperties = { border: `1px solid ${c.border}`, background: c.card, color: c.text, borderRadius: 10, padding: '7px 10px', fontSize: 12.5, cursor: 'pointer' }
  const primaryBtn: React.CSSProperties = { ...btn, background: 'linear-gradient(135deg,#6d28d9,#9333ea)', color: '#fff', border: 'none', fontWeight: 600 }
  const fmt = (n: number) => n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
  const dataTime = balances.latestCapturedAt
    ? new Date(balances.latestCapturedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : null

  const tabs: Array<{ id: MiniTab; label: string; badge: number }> = [
    { id: 'overview', label: '概览', badge: 0 },
    { id: 'checkin', label: '积分', badge: pointsBadge },
    { id: 'quota', label: '额度', badge: balances.riskCount },
    { id: 'workbench', label: '工作台', badge: tasksSummary.pending },
  ]

  const riskColor = (risk: string) => risk === 'exhausted' ? '#dc2626' : risk === 'low' ? '#d97706' : '#d97706'

  const overviewRow = (label: string, value: string, target: MiniTab, danger = false) => (
    <button onClick={() => setTab(target)} style={{ display: 'flex', width: '100%', alignItems: 'baseline', gap: 8, padding: '8px 2px', background: 'none', border: 'none', borderBottom: `1px solid ${c.border}`, color: c.text, cursor: 'pointer', textAlign: 'left', fontSize: 12.5 }}>
      <span style={{ color: c.sub, flexShrink: 0 }}>{label}</span>
      <span style={{ marginLeft: 'auto', textAlign: 'right', color: danger ? '#dc2626' : c.text, fontWeight: danger ? 600 : 400 }}>{value}</span>
      <span style={{ color: c.faint, flexShrink: 0 }}>›</span>
    </button>
  )

  const miniLiquid = state.settings.uiStyle === 'liquid'
  return (
    <div
      className={miniLiquid ? 'mini-liquid' : undefined}
      onMouseEnter={() => void invoke?.('mini_hover', { inside: true })}
      onMouseLeave={() => void invoke?.('mini_hover', { inside: false })}
      onPointerDownCapture={() => void invoke?.('mini_interacted')}
      onKeyDownCapture={() => void invoke?.('mini_interacted')}
      style={{ height: '100vh', background: c.bg, color: c.text, padding: 14, display: 'flex', flexDirection: 'column', gap: 10, fontFamily: '-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ width: 26, height: 26, borderRadius: 8, background: warm ? 'linear-gradient(135deg,#b85c09,#e09a3e)' : 'linear-gradient(135deg,#6d28d9,#9333ea)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: 14 }}>✦</span>
        <b style={{ fontSize: 14 }}>{t('AI 魔方')}</b>
        <span style={{ marginLeft: 'auto', fontSize: 11, color: c.faint }}>{dataTime ? `余额数据 ${dataTime}` : '暂无余额数据'}</span>
        <button onClick={hide} title={t('收起')} style={{ ...btn, padding: '2px 8px', fontSize: 13 }}>×</button>
      </div>

      {/* v0.1.595：迷你窗同样停挂 WebGL 画布层 */}
      <div role="tablist" data-lg={miniLiquid || undefined} style={{ display: 'flex', gap: 4, background: c.card, border: `1px solid ${c.border}`, borderRadius: 12, padding: 4 }}>
        {tabs.map(tb => (
          <button key={tb.id} role="tab" aria-selected={tab === tb.id} onClick={() => setTab(tb.id)}
            style={{ flex: 1, position: 'relative', border: 'none', borderRadius: 9, padding: '6px 2px', fontSize: 12.5, cursor: 'pointer', background: tab === tb.id ? (warm ? '#b85c09' : '#6d28d9') : 'transparent', color: tab === tb.id ? '#fff' : c.sub, fontWeight: tab === tb.id ? 600 : 400 }}>
            {tb.label}
            {tb.badge > 0 && (
              <span style={{ position: 'absolute', top: 2, right: 4, minWidth: 14, height: 14, borderRadius: 7, background: '#dc2626', color: '#fff', fontSize: 9.5, lineHeight: '14px', padding: '0 3px' }}>{tb.badge}</span>
            )}
          </button>
        ))}
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
        {tab === 'overview' && (
          <div style={card}>
            {overviewRow('积分', `今日 +${pointsTodayTotal}${pointsDue.length ? ` · 待运行 ${pointsDue.length}` : ''}${pointsFailures + (isToday ? checkinErrors : 0) > 0 ? ` · ${pointsFailures + (isToday ? checkinErrors : 0)} 项失败` : ''}`, 'checkin', pointsFailures + (isToday ? checkinErrors : 0) > 0)}
            {overviewRow('额度风险', balances.riskCount > 0 ? `${balances.riskCount} 个需留意` : '暂无风险', 'quota', balances.riskCount > 0)}
            {overviewRow('工作台', tasksParsed.readError ? '读取失败' : tasksSummary.pending > 0 ? `${tasksSummary.pending} 件待放行` : tasksSummary.running > 0 ? `${tasksSummary.running} 件运行中` : '暂无待处理', 'workbench', tasksSummary.pending > 0)}
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, padding: '8px 2px', borderBottom: `1px solid ${c.border}`, fontSize: 12.5 }}>
              <span style={{ color: c.sub, flexShrink: 0 }}>今日用量</span>
              <span style={{ marginLeft: 'auto', textAlign: 'right' }}>{todayUsage.hasData ? todayUsage.items.join(' · ') : '暂无数据'}</span>
            </div>
            <div style={{ padding: '8px 2px 2px', fontSize: 12, color: c.sub }}>{chainText}</div>
          </div>
        )}

        {tab === 'checkin' && (
          <div style={{ ...card, display: 'flex', flexDirection: 'column', maxHeight: '100%', minHeight: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <b style={{ fontSize: 13.5 }}>积分自动化</b>
              <span style={{ fontSize: 11, color: autoOn ? c.sub : c.faint }}>自动签到</span>
              <MiniJellyToggle checked={autoOn} onChange={v => { setAutoOn(v); setAutoCheckinEnabled(v) }} />
              <span style={{ marginLeft: 'auto', fontSize: 11, color: c.faint }}>
                {lastRun ? `${isToday ? '今天' : new Date(lastRun.at).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })} ${new Date(lastRun.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}` : '还没签过'}
              </span>
            </div>
            <div style={{ marginTop: 6, fontSize: 12, color: c.sub }}>
              今日收益 <b style={{ color: '#7c3aed' }}>+{pointsTodayTotal}</b>
              {pointsLedger.todayPoints > 0 && <span>（自动化 +{pointsLedger.todayPoints}）</span>}
              {checkinTodayPoints > 0 && <span>（签到 +{checkinTodayPoints}）</span>}
              <span> · 待运行 {pointsDue.length} 项</span>
              {POINTS_JOBS.filter(j => pointsSettings.enabled[j.id]).length > 0 && (
                <span> · 已开启 {POINTS_JOBS.filter(j => pointsSettings.enabled[j.id]).map(j => j.name).join('/')}</span>
              )}
            </div>
            {pointsDue.length > 0 && (
              <div style={{ marginTop: 4, fontSize: 12, color: '#d97706' }}>
                待运行：{pointsDue.map(d => POINTS_JOBS.find(j => j.id === d.job)?.name).filter(Boolean).join('、')}
              </div>
            )}
            {pointsLedger.entries.length > 0 && (
              <div style={{ marginTop: 4, display: 'grid', gap: 2 }}>
                {pointsLedger.entries.slice(-4).reverse().map((e, i) => (
                  <div key={i} style={{ display: 'flex', gap: 6, fontSize: 12 }}>
                    <span style={{ color: c.sub }}>{e.action} · {e.account}</span>
                    <span style={{ marginLeft: 'auto', color: e.ok ? c.text : '#dc2626' }}>{e.ok ? (e.points ? `+${e.points}` : e.message) : `失败：${e.message}`}</span>
                  </div>
                ))}
              </div>
            )}
            {lastRun && lastRun.items.length > 0 && !detailOpen && (
              <div onClick={() => setDetailOpen(true)} style={{ marginTop: 6, fontSize: 12, color: c.sub, cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {summarizeCheckinRun(lastRun)} <span style={{ color: c.faint }}>· 看明细</span>
              </div>
            )}
            {lastRun && lastRun.items.length > 0 && detailOpen && (() => {
              const groups: { platform: string; items: CheckinRun['items']; sum: number; errors: number; done: number }[] = []
              for (const it of lastRun.items) {
                const platform = it.label.split(' · ')[0] || it.label
                let g = groups.find(x => x.platform === platform)
                if (!g) { g = { platform, items: [], sum: 0, errors: 0, done: 0 }; groups.push(g) }
                g.items.push(it)
                if (typeof it.points === 'number') g.sum += it.points
                if (it.outcome === 'error') g.errors++
                if (it.outcome !== 'error') g.done++
              }
              const tier = (g: typeof groups[number]) => g.errors > 0 ? 0 : g.items.some(i => i.outcome === 'claimed') ? 1 : 2
              const ordered = groups.map((g, i) => ({ g, i })).sort((a, b) => tier(a.g) - tier(b.g) || a.i - b.i).map(x => x.g)
              return (
                <div style={{ marginTop: 7 }}>
                  <div style={{ display: 'grid', gap: 2, maxHeight: 150, overflowY: 'auto' }}>
                    {ordered.map(g => {
                      const open = openGroups[g.platform] ?? g.errors > 0
                      return (
                        <div key={g.platform}>
                          <div onClick={() => setOpenGroups(prev => ({ ...prev, [g.platform]: !open }))}
                            style={{ display: 'flex', gap: 6, fontSize: 12, alignItems: 'baseline', cursor: 'pointer', padding: '2.5px 0' }}>
                            <span style={{ flexShrink: 0, color: c.faint, fontSize: 10 }}>{open ? '▾' : '▸'}</span>
                            <span style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{g.platform}</span>
                            {g.items.length > 1 && <span style={{ color: c.faint, fontSize: 11 }}>×{g.items.length}</span>}
                            <span style={{ marginLeft: 'auto', whiteSpace: 'nowrap', display: 'flex', gap: 7, alignItems: 'baseline' }}>
                              {g.sum > 0 && <b style={{ color: '#7c3aed' }}>今日 +{g.sum}</b>}
                              {g.errors > 0
                                ? <span style={{ color: '#dc2626' }}>失败 {g.errors}</span>
                                : <span style={{ color: c.faint }}>{g.done === g.items.length ? '全部已签 ✓' : `已签 ${g.done}/${g.items.length}`}</span>}
                            </span>
                          </div>
                          {open && (
                            <div style={{ display: 'grid', gap: 3, padding: '1px 0 4px 14px' }}>
                              {g.items.map((it, i) => (
                                <div key={i} style={{ display: 'flex', gap: 6, fontSize: 12, alignItems: 'baseline' }}>
                                  <span style={{ flexShrink: 0 }}>{it.outcome === 'claimed' ? '✅' : it.outcome === 'already' ? '✓' : '⚠️'}</span>
                                  <span style={{ color: c.sub, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.label.includes(' · ') ? it.label.split(' · ').slice(1).join(' · ') : '账号'}</span>
                                  <span style={{ marginLeft: 'auto', whiteSpace: 'nowrap', color: it.outcome === 'error' ? '#dc2626' : c.text }}>{it.message}</span>
                                </div>
                              ))}
                              {g.sum > 0 && g.items.length > 1 && (
                                <div style={{ display: 'flex', fontSize: 11.5, color: c.sub, borderTop: `1px dashed ${c.border}`, paddingTop: 3 }}>
                                  <span>本平台今日合计</span>
                                  <b style={{ marginLeft: 'auto', color: '#7c3aed' }}>+{g.sum}</b>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
                    <button onClick={doClearLastRun} style={{ ...btn, padding: '2px 8px', fontSize: 11, color: confirmClear ? '#dc2626' : c.sub }}>
                      {confirmClear ? '确认清除？' : '清除记录'}
                    </button>
                  </div>
                </div>
              )
            })()}
            {!lastRun && hasCheckinSources() && <div style={{ marginTop: 6, fontSize: 12, color: c.sub }}>点下面「一键立即运行」，签到与已开启的自动化项一起跑，不用打开主窗口。</div>}
            {!hasCheckinSources() && <div style={{ marginTop: 6, fontSize: 12, color: c.sub }}>还没连接签到账号（在主窗口工坊「积分自动化」里添加，WorkBuddy 在 AI 账户池里）。</div>}
            {checkMsg && <div style={{ marginTop: 6, fontSize: 12, color: c.text }}>{checkMsg}</div>}
            {needPwd && (
              <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                <input type="password" placeholder="保险箱主密码" value={pwdInput} onChange={(e) => setPwdInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void doCheckin() }}
                  style={{ flex: 1, minWidth: 0, border: `1px solid ${c.border}`, background: c.bg, color: c.text, borderRadius: 10, padding: '7px 10px', fontSize: 12.5 }} />
                <button onClick={() => void doCheckin()} style={{ ...btn, fontWeight: 600 }}>解锁并签到</button>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              {checkinPrimary === 'done' ? (
                <>
                  <button onClick={() => setDetailOpen(v => !v)} style={{ ...btn, flex: 1 }}>{detailOpen ? '收起明细' : '看明细'}</button>
                  <button onClick={() => goMain('checkin')} style={{ ...btn, flex: 1 }}>打开积分自动化</button>
                </>
              ) : (
                <>
                  <button onClick={() => void doCheckin()} disabled={checking} style={{ ...primaryBtn, flex: 1, opacity: checking ? 0.6 : 1 }}>
                    {checking ? '运行中…' : checkinPrimary === 'retry' ? '重试失败项' : '一键立即运行'}
                  </button>
                  <button onClick={() => goMain('checkin')} style={{ ...btn, flex: 1 }}>打开积分自动化</button>
                </>
              )}
            </div>
            {checkinPrimary === 'retry' && <div style={{ marginTop: 6, fontSize: 11, color: c.faint }}>重试会重新跑一遍，已签平台只会显示已领，不会重复领积分。</div>}
          </div>
        )}

        {tab === 'quota' && (
          <div style={card}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
              <span style={{ fontSize: 12.5, color: c.sub }}>人民币余额合计</span>
              <b style={{ fontSize: 17 }}>¥{fmt(balances.cnyTotal)}</b>
              {balances.hasUsd && <span style={{ fontSize: 12, color: c.sub }}>· 美元 ${fmt(balances.usdTotal)}</span>}
              <button onClick={doRefreshBalances} disabled={refreshing} style={{ ...btn, marginLeft: 'auto', padding: '4px 10px', fontSize: 12, opacity: refreshing ? 0.6 : 1 }}>
                {refreshing ? '刷新中…' : '刷新余额'}
              </button>
            </div>
            <div style={{ marginTop: 4, fontSize: 11, color: c.faint }}>
              {dataTime ? `余额数据更新于 ${dataTime}` : '暂无余额数据'}
              {balances.unknownCount > 0 ? ` · ${balances.unknownCount} 个账户币种未记录，不计入合计` : ''}
            </div>
            {refreshMsg && <div style={{ marginTop: 6, fontSize: 12, color: c.text }}>{refreshMsg}</div>}
            <div style={{ marginTop: 8, display: 'grid', gap: 5 }}>
              {balances.balances.filter(b => b.risk !== 'ok').map(b => (
                <div key={b.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 12.5, gap: 8 }}>
                  <span style={{ color: c.sub, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.name}</span>
                  <span style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <b style={{ color: riskColor(b.risk) }}>{b.symbol}{fmt(b.remaining)}</b>
                    <span style={{ marginLeft: 6, fontSize: 10.5, color: riskColor(b.risk) }}>{b.riskLabel}</span>
                  </span>
                </div>
              ))}
              {balances.balances.length === 0 && <div style={{ fontSize: 12, color: c.faint }}>{t('暂无额度数据，去主窗口添加账户或刷新余额')}</div>}
              {balances.balances.some(b => b.risk === 'ok') && (
                <>
                  <button onClick={() => setNormalOpen(v => !v)} style={{ background: 'none', border: 'none', color: c.faint, fontSize: 11.5, cursor: 'pointer', textAlign: 'left', padding: '2px 0' }}>
                    {normalOpen ? '▾' : '▸'} 其他账户 {balances.balances.filter(b => b.risk === 'ok').length} 个
                  </button>
                  {normalOpen && balances.balances.filter(b => b.risk === 'ok').map(b => (
                    <div key={b.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 12.5, gap: 8 }}>
                      <span style={{ color: c.sub, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.name}</span>
                      <b>{b.symbol}{fmt(b.remaining)}{b.currency === 'unknown' ? '（币种未记录）' : ''}</b>
                    </div>
                  ))}
                </>
              )}
            </div>
            <div style={{ marginTop: 8, fontSize: 12, color: c.sub }}>{chainText}</div>
          </div>
        )}

        {tab === 'workbench' && (
          <div style={card}>
            {tasksParsed.readError ? (
              <div style={{ fontSize: 12.5, color: '#dc2626' }}>工作台任务读取失败，请打开主窗口工作台查看。</div>
            ) : (
              <>
                <div style={{ display: 'flex', gap: 14, fontSize: 12.5 }}>
                  <span>运行中 <b>{tasksSummary.running}</b></span>
                  <span>排队 <b>{tasksSummary.queued}</b></span>
                  <span style={{ color: tasksSummary.pending > 0 ? '#dc2626' : undefined }}>待放行 <b>{tasksSummary.pending}</b></span>
                </div>
                <div style={{ marginTop: 8, fontSize: 12.5, color: c.sub }}>
                  {tasksSummary.latestDone
                    ? `最近完成：${tasksSummary.latestDone.label}（${tasksSummary.latestDone.status === 'done' ? '已完成' : tasksSummary.latestDone.status === 'failed' ? '失败' : tasksSummary.latestDone.status === 'stopped' ? '已停止' : '手动'}）`
                    : tasksSummary.total === 0 ? '暂无任务记录' : '暂无已完成任务'}
                </div>
              </>
            )}
            <button onClick={() => goMain('agents')} style={{ ...primaryBtn, width: '100%', marginTop: 10 }}>打开工作台</button>
          </div>
        )}
      </div>

      <div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button onClick={() => goMain('ai')} style={{ ...btn, flex: 1, padding: '6px 4px', fontSize: 12 }}>助手</button>
          <button onClick={() => goMain('agents')} style={{ ...btn, flex: 1, padding: '6px 4px', fontSize: 12 }}>工作台</button>
          <button onClick={() => goMain('dashboard')} style={{ ...btn, flex: 1, padding: '6px 4px', fontSize: 12 }}>额度</button>
          <button onClick={() => goMain('checkin')} style={{ ...btn, flex: 1, padding: '6px 4px', fontSize: 12 }}>积分</button>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
          <button onClick={quit} style={{ background: 'none', border: 'none', color: c.faint, fontSize: 11, cursor: 'pointer', padding: '2px 4px' }}>退出应用</button>
        </div>
      </div>
    </div>
  )
}
