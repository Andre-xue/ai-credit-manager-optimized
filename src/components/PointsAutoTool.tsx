import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Loader2, Play, Plus } from 'lucide-react'
import { ToolShell } from './WorkshopView'
import { CheckinTool } from './CheckinTool'
import { CHECKIN_PLATFORMS, getPlatformEnabled, setPlatformEnabled, type CheckinPlatformId } from '../core/checkinPlatforms'
import { listPoolMeta, poolAccountStatuses, poolCredits } from '../core/wbPool'
import { listMmMeta, mmAccountStatuses } from '../core/mmPool'
import { listTokenMeta, loadTokenSecret } from '../core/tokenPool'
import { getTokenStatus } from '../core/tokenCheckin'
import { getAutoCheckinEnabled, setAutoCheckinEnabled, readLastCheckinRun, checkinRunIsToday } from '../core/checkinRun'
import {
  POINTS_JOBS, POINTS_AUTO_EVENT, readPointsSettings, savePointsSettings, readPointsLedger,
  runPointsJob, type PointsJob, type PointsAutoSettings,
} from '../core/pointsAuto'

/**
 * 积分自动化（v0.1.611）：与 AI 账户池分开的独立页，只管赚积分。
 * 点开是全部平台卡片网格（国内/国外分组），点卡进平台详情：
 * 账号列表 / 自动化开关 / 今日收益明细 / 调度设置四区块横向并排成列。
 * WorkBuddy 五项默认全关逐项开关，任务奖励开启需单独确认风险；
 * 其余渠道每日签到与签到中心同一开关同一数据，不重复领；
 * AutoClaw/Marvis/Codex/Antigravity 为自动到账/刷新状态（渠道接入排 P2）。
 */

function JellyToggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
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
      className={`jelly-toggle ${checked ? 'is-on' : ''}`} aria-label={checked ? '关闭' : '开启'}>
      <span className={`jelly-dot ${anim ? `anim-${anim}` : (checked ? 'static-on' : 'static-off')}`} />
    </button>
  )
}

interface PlatformCard {
  id: string
  name: string
  region: '国内' | '国外'
  kind: 'workbuddy' | 'checkin' | 'status'
  statusText: string
  accountCount: number
}

const STATUS_CARDS: PlatformCard[] = [
  { id: 'autoclaw', name: 'AutoClaw', region: '国内', kind: 'status', statusText: '周福利自动到账 · 渠道接入排 P2', accountCount: 0 },
  { id: 'marvis', name: 'Marvis', region: '国内', kind: 'status', statusText: '每日额度自动刷新 · 渠道接入排 P2', accountCount: 0 },
  { id: 'codex', name: 'Codex', region: '国外', kind: 'status', statusText: '额度自动刷新 · 以 App 内显示为准', accountCount: 0 },
  { id: 'antigravity', name: 'Antigravity', region: '国外', kind: 'status', statusText: '额度自动刷新 · 以 App 内显示为准', accountCount: 0 },
]

function accountCountOf(id: CheckinPlatformId): number {
  if (id === 'workbuddy') return listPoolMeta().length
  if (id === 'minimax') return listMmMeta().length
  return listTokenMeta(id).length
}

const cardStyle: React.CSSProperties = {
  border: '1px solid var(--border)', borderRadius: 14, padding: 14,
  background: 'var(--surface, transparent)', cursor: 'pointer', textAlign: 'left', width: '100%',
}
const blockStyle: React.CSSProperties = {
  border: '1px solid var(--border)', borderRadius: 14, padding: 14, minWidth: 0,
}
const blockTitle: React.CSSProperties = { fontSize: 13, fontWeight: 600, marginBottom: 10 }
const rowStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '7px 0',
}
const subText: React.CSSProperties = { fontSize: 12, color: 'var(--text-3)' }

export function PointsAutoTool({ sessionPwd, notify, onBack, onOpenPool, onUnlock }: {
  sessionPwd: string
  notify: (msg: string) => void
  onBack: () => void
  onUnlock?: (pwd: string) => void
  onOpenPool: () => void
}) {
  const [selected, setSelected] = useState<string | null>(null)
  const [settings, setSettings] = useState<PointsAutoSettings>(() => readPointsSettings())
  const [ledger, setLedger] = useState(() => readPointsLedger())
  const [running, setRunning] = useState<string | null>(null)
  const [confirmTasks, setConfirmTasks] = useState(false)
  const [accounts, setAccounts] = useState<{ label: string; detail: string }[]>([])
  const [accountsLoading, setAccountsLoading] = useState(false)
  const [, setNonce] = useState(0)

  useEffect(() => {
    const refresh = () => { setSettings(readPointsSettings()); setLedger(readPointsLedger()); setNonce(n => n + 1) }
    window.addEventListener(POINTS_AUTO_EVENT, refresh)
    return () => window.removeEventListener(POINTS_AUTO_EVENT, refresh)
  }, [])

  const cards: PlatformCard[] = [
    ...CHECKIN_PLATFORMS.map(p => ({
      id: p.id as string, name: p.name, region: p.regionLabel,
      kind: (p.id === 'workbuddy' ? 'workbuddy' : 'checkin') as PlatformCard['kind'],
      statusText: p.id === 'workbuddy'
        ? `${POINTS_JOBS.filter(j => settings.enabled[j.id]).length}/4 项已开启 · 今日 +${ledger.todayPoints}`
        : getPlatformEnabled(p.id) ? '每日签到已开启' : '每日签到未开启',
      accountCount: accountCountOf(p.id),
    })),
    ...STATUS_CARDS,
  ]

  // 详情账号数据（只读状态，不领分）
  useEffect(() => {
    if (!selected) return
    let dead = false
    setAccountsLoading(true)
    setAccounts([])
    void (async () => {
      try {
        if (selected === 'workbuddy') {
          const [statuses, credits] = await Promise.all([
            poolAccountStatuses(sessionPwd || undefined).catch(() => []),
            poolCredits(sessionPwd || undefined).catch(() => []),
          ])
          if (dead) return
          setAccounts(statuses.map(s => {
            const c = credits.find(x => x.meta.id === s.meta.id)
            const bal = c?.summary ? `余额 ${Math.round(c.summary.totalRemain)}` : ''
            const st = s.error ? s.error : s.status ? `${s.status.message} · 连签 ${s.status.streakDays} 天` : ''
            return { label: s.meta.label, detail: [bal, st].filter(Boolean).join(' · ') || '—' }
          }))
        } else if (selected === 'minimax') {
          const statuses = await mmAccountStatuses(sessionPwd || undefined).catch(() => [])
          if (dead) return
          setAccounts(statuses.map(s => ({
            label: s.meta.label,
            detail: s.error ?? (s.status ? `${s.status.message} · 连签 ${s.status.streakDays} 天${s.status.balance !== undefined ? ` · 余额 ${Math.round(s.status.balance)}` : ''}` : '—'),
          })))
        } else if (CHECKIN_PLATFORMS.some(p => p.id === selected)) {
          const metas = listTokenMeta(selected)
          const rows: { label: string; detail: string }[] = []
          for (const meta of metas) {
            try {
              const secret = await loadTokenSecret(selected, meta.id, sessionPwd || undefined)
              const st = secret ? await getTokenStatus(selected, secret) : null
              rows.push({ label: meta.label, detail: st ? `${st.message}${st.balance !== undefined ? ` · 余额 ${Math.round(st.balance)}` : ''}` : '凭据解不开' })
            } catch (e) {
              rows.push({ label: meta.label, detail: e instanceof Error ? e.message : '状态查询失败' })
            }
          }
          if (!dead) setAccounts(rows)
        }
      } finally {
        if (!dead) setAccountsLoading(false)
      }
    })()
    return () => { dead = true }
  }, [selected, sessionPwd])

  const updateSettings = (next: PointsAutoSettings) => { setSettings(next); savePointsSettings(next) }

  const toggleJob = (job: PointsJob, on: boolean) => {
    if (job === 'tasks' && on && !settings.tasksRiskAck) { setConfirmTasks(true); return }
    updateSettings({ ...settings, enabled: { ...settings.enabled, [job]: on } })
  }

  const runJob = async (job: PointsJob) => {
    setRunning(job)
    try {
      const r = await runPointsJob(job, sessionPwd || undefined)
      notify(`${POINTS_JOBS.find(j => j.id === job)?.name}完成：${r.entries.map(e => e.message).join('；') || '池里还没有账号'}`)
    } catch (e) {
      notify(e instanceof Error ? e.message : '运行失败')
    } finally {
      setRunning(null)
      setLedger(readPointsLedger())
    }
  }

  if (!selected) {
    return (
      <ToolShell wide title="积分自动化" desc="只管赚积分：各渠道领分动作与开关一处管理。App 开着时按时点自动跑，睡过时点醒来补跑。" onBack={onBack}>
        {(['国内', '国外'] as const).map(region => (
          <div key={region} style={{ marginBottom: 18 }}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>{region}</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 12 }}>
              {cards.filter(c => c.region === region).map(c => (
                <button key={c.id} type="button" style={cardStyle} onClick={() => setSelected(c.id)}>
                  <div style={{ fontSize: 15, fontWeight: 600 }}>{c.name}</div>
                  <div style={{ ...subText, marginTop: 6 }}>{c.statusText}</div>
                  <div style={{ ...subText, marginTop: 4 }}>{c.accountCount > 0 ? `${c.accountCount} 个账号` : '未添加账号'}</div>
                </button>
              ))}
            </div>
          </div>
        ))}
      </ToolShell>
    )
  }

  const card = cards.find(c => c.id === selected)
  const isWb = selected === 'workbuddy'
  const checkinMeta = CHECKIN_PLATFORMS.find(p => p.id === selected)
  const todayEntries = ledger.entries.filter(e => e.platform === selected)
  const lastRun = readLastCheckinRun()
  const checkinToday = checkinRunIsToday(lastRun)
    ? (lastRun?.items.filter(i => checkinMeta && i.label.startsWith(checkinMeta.name)) ?? [])
    : []

  return (
    <ToolShell wide title={card?.name ?? selected} desc="该平台全部数据与设置" onBack={onBack}>
      <button className="btn sm ghost" onClick={() => setSelected(null)} style={{ marginBottom: 12 }}>
        <ArrowLeft size={14} /> 全部平台
      </button>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12, alignItems: 'start' }}>
        {/* 账号列表 */}
        <div style={blockStyle}>
          <div style={blockTitle}>账号列表</div>
          {accountsLoading && <div style={subText}><Loader2 size={13} className="spin" /> 查询中…</div>}
          {!accountsLoading && accounts.length === 0 && (
            <div style={subText}>{card?.kind === 'status' ? card.statusText : '还没有账号'}</div>
          )}
          {accounts.map(a => (
            <div key={a.label} style={rowStyle}>
              <span style={{ fontSize: 13 }}>{a.label}</span>
              <span style={{ ...subText, textAlign: 'right' }}>{a.detail}</span>
            </div>
          ))}
          {card?.kind !== 'status' && (
            <button className="btn sm" style={{ marginTop: 10 }} onClick={isWb ? onOpenPool : () => document.getElementById('points-checkin-embed')?.scrollIntoView({ behavior: 'smooth' })}>
              <Plus size={13} /> 添加账号
            </button>
          )}
        </div>

        {/* 自动化开关 */}
        <div style={blockStyle}>
          <div style={blockTitle}>自动化开关</div>
          {isWb && (
            <>
              <div style={rowStyle}>
                <span style={{ fontSize: 13 }}>每日签到<div style={subText}>同一开关同一数据，不重复领</div></span>
                <JellyToggle checked={getPlatformEnabled('workbuddy') && getAutoCheckinEnabled()} onChange={v => {
                  setPlatformEnabled('workbuddy', v); setAutoCheckinEnabled(v); setNonce(n => n + 1)
                }} />
              </div>
              {POINTS_JOBS.map(j => (
                <div key={j.id} style={rowStyle}>
                  <span style={{ fontSize: 13 }}>{j.name}<div style={subText}>{j.desc}</div></span>
                  <JellyToggle checked={settings.enabled[j.id]} onChange={v => toggleJob(j.id, v)} />
                </div>
              ))}
              {confirmTasks && (
                <div style={{ marginTop: 10, fontSize: 12.5, lineHeight: 1.6 }}>
                  任务奖励靠事件链模拟客户端行为打分，收益最大、风控风险也最高，代价是账号本身。确认开启？
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <button className="btn sm primary" onClick={() => {
                      setConfirmTasks(false)
                      updateSettings({ ...settings, tasksRiskAck: true, enabled: { ...settings.enabled, tasks: true } })
                    }}>确认开启</button>
                    <button className="btn sm ghost" onClick={() => setConfirmTasks(false)}>取消</button>
                  </div>
                </div>
              )}
            </>
          )}
          {checkinMeta && !isWb && (
            <div style={rowStyle}>
              <span style={{ fontSize: 13 }}>每日签到<div style={subText}>同一开关同一数据，不重复领</div></span>
              <JellyToggle checked={getPlatformEnabled(checkinMeta.id) && getAutoCheckinEnabled()} onChange={v => {
                setPlatformEnabled(checkinMeta.id, v); setAutoCheckinEnabled(v); setNonce(n => n + 1)
              }} />
            </div>
          )}
          {card?.kind === 'status' && <div style={subText}>{card.statusText}，无需开关。</div>}
        </div>

        {/* 今日收益明细 */}
        <div style={blockStyle}>
          <div style={blockTitle}>今日收益明细</div>
          {isWb && (
            <>
              <div style={rowStyle}><span style={{ fontSize: 13 }}>今日合计</span><span>+{ledger.todayPoints} 积分</span></div>
              <div style={rowStyle}><span style={{ fontSize: 13 }}>累计</span><span>{ledger.cumulative} 积分</span></div>
              {todayEntries.length === 0 && <div style={subText}>今天还没有运行记录</div>}
              {todayEntries.slice(-8).reverse().map((e, i) => (
                <div key={i} style={rowStyle}>
                  <span style={{ fontSize: 12.5 }}>{e.action} · {e.account}</span>
                  <span style={{ ...subText, textAlign: 'right' }}>{e.ok ? (e.points ? `+${e.points}` : e.message) : `失败：${e.message}`}</span>
                </div>
              ))}
            </>
          )}
          {!isWb && checkinToday.length === 0 && <div style={subText}>今天还没有签到记录</div>}
          {!isWb && checkinToday.map((i, k) => (
            <div key={k} style={rowStyle}>
              <span style={{ fontSize: 12.5 }}>{i.label}</span>
              <span style={subText}>{i.message}</span>
            </div>
          ))}
        </div>

        {/* 调度设置 */}
        <div style={blockStyle}>
          <div style={blockTitle}>调度设置</div>
          {isWb && POINTS_JOBS.map(j => (
            <div key={j.id} style={rowStyle}>
              <span style={{ fontSize: 13 }}>{j.name}</span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <select
                  value={settings.hours[j.id][0]}
                  onChange={e => {
                    const h = Number(e.target.value)
                    const hours = j.id === 'travel' ? [h, settings.hours.travel[1] ?? 21] : [h]
                    updateSettings({ ...settings, hours: { ...settings.hours, [j.id]: hours } })
                  }}
                  style={{ fontSize: 12.5 }}
                >
                  {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
                </select>
                <button className="btn sm ghost" disabled={running !== null} onClick={() => void runJob(j.id)}>
                  {running === j.id ? <Loader2 size={13} className="spin" /> : <Play size={13} />} 立即运行
                </button>
              </span>
            </div>
          ))}
          {isWb && <div style={{ ...subText, marginTop: 8 }}>猫猫旅行另有第二时点 {String(settings.hours.travel[1] ?? 21).padStart(2, '0')}:00 回收。App 没开不跑，醒来补跑。</div>}
          {!isWb && <div style={subText}>每日签到在 App 打开/解锁后自动跑，也可在下方签到区立即签。</div>}
        </div>
      </div>
      {checkinMeta && (
        <div id="points-checkin-embed" style={{ marginTop: 16 }}>
          <div style={{ ...blockTitle, marginBottom: 8 }}>签到与账号</div>
          <CheckinTool sessionPwd={sessionPwd} onUnlock={onUnlock ?? (() => {})} notify={notify} onOpenPool={onOpenPool} onlyPlatform={checkinMeta.id} />
        </div>
      )}
    </ToolShell>
  )
}
