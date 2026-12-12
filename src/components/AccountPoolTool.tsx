import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { ToolShell } from './WorkshopView'
import { WbPoolPanel } from './WbPoolTool'
import { LegacyMigrationBanner } from './LegacyMigrationBanner'
import { listPoolMeta, getPoolState } from '../core/wbPool'

/**
 * AI 账户池（v0.1.615 卡片式）：国内/国外分组、横向排列卡片，卡带
 * 账号数/状态/积分，点卡进管理；解释小字删。未接渠道卡如实标待接入。
 */
export function AccountPoolTool({ sessionPwd, onUnlock, notify, onBack, onOpenAgents }: {
  sessionPwd: string
  onUnlock: (pwd: string) => void
  notify: (msg: string) => void
  onBack: () => void
  onOpenAgents: () => void
}) {
  const [view, setView] = useState<'home' | 'wbpool' | 'antigravity' | 'codex'>('home')
  const metas = listPoolMeta()
  const state = getPoolState()
  const now = Date.now()
  const usable = metas.filter(m => {
    const s = state[m.id]
    return !s?.disabled && !s?.revoked && !(s?.cooldownUntil && s.cooldownUntil > now)
  }).length
  const credits = metas.reduce((a, m) => a + (state[m.id]?.creditRemain ?? 0), 0)
  const creditsKnown = metas.some(m => state[m.id]?.creditRemain !== undefined)

  if (view === 'wbpool') {
    return (
      <ToolShell wide title="WorkBuddy 账号池" desc="" onBack={() => setView('home')}>
        <LegacyMigrationBanner sessionPwd={sessionPwd} onUnlock={onUnlock} />
        <WbPoolPanel sessionPwd={sessionPwd} onUnlock={onUnlock} notify={notify} />
      </ToolShell>
    )
  }

  if (view === 'antigravity' || view === 'codex') {
    const name = view === 'antigravity' ? 'Antigravity' : 'Codex'
    return (
      <ToolShell wide title={name} desc="" onBack={() => setView('home')}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 12 }}>
          {[['账号状态', '自身账号登录'], ['额度口径', '官方未开放查询，以 App 内显示为准'], ['派活', 'Agent 工作台执行']].map(([k, v]) => (
            <div key={k} style={{ border: '1px solid var(--border)', borderRadius: 16, padding: 16, background: 'var(--panel, transparent)' }}>
              <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{k}</div>
              <div style={{ fontSize: 15, fontWeight: 700, marginTop: 4 }}>{v}</div>
            </div>
          ))}
        </div>
        <button className="btn primary" style={{ marginTop: 16 }} onClick={onOpenAgents}>去 Agent 工作台派活</button>
      </ToolShell>
    )
  }

  const card = (name: string, stats: [string, string][], status: string, ok: boolean, onClick: () => void) => (
    <button key={name} type="button" onClick={onClick} style={{
      textAlign: 'left', border: '1px solid var(--border)', borderRadius: 16, padding: 16,
      background: 'var(--panel, transparent)', backdropFilter: 'blur(14px)', cursor: 'pointer',
      color: 'inherit', minWidth: 0,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 15, fontWeight: 700, flex: 1, minWidth: 0 }}>{name}</span>
        <span style={{
          fontSize: 11, padding: '2px 8px', borderRadius: 999,
          background: ok ? 'rgba(22,163,74,.14)' : 'rgba(120,120,140,.16)',
          color: ok ? '#16a34a' : 'var(--text-3)', fontWeight: 600,
        }}>{status}</span>
        <ChevronRight size={14} />
      </div>
      <div style={{ display: 'flex', gap: 16, marginTop: 12, flexWrap: 'wrap' }}>
        {stats.map(([k, v]) => (
          <div key={k}>
            <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{k}</div>
            <div style={{ fontSize: 16, fontWeight: 700, marginTop: 2 }}>{v}</div>
          </div>
        ))}
      </div>
    </button>
  )

  const row = (label: string, cards: React.ReactNode[]) => (
    <div style={{ marginBottom: 18 }}>
      <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>{label}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 12 }}>{cards}</div>
    </div>
  )

  const pending = (name: string) => () => notify(`${name} 渠道待接入，接入后账号与积分在这里管理`)

  return (
    <ToolShell wide title="AI 账户池" desc="" onBack={onBack}>
      {row('国内', [
        card('WorkBuddy 账号池',
          [['账号', String(metas.length)], ['可用', String(usable)], ['积分', creditsKnown ? Math.round(credits).toLocaleString() : '—']],
          metas.length ? '已接入' : '未添加', metas.length > 0, () => setView('wbpool')),
        card('AutoClaw', [['账号', '—'], ['积分', '—']], '待接入', false, pending('AutoClaw')),
        card('Marvis', [['账号', '—'], ['积分', '—']], '待接入', false, pending('Marvis')),
        card('豆包', [['账号', '—'], ['积分', '—']], '待接入', false, pending('豆包')),
        card('Kimi Code', [['账号', '自身登录'], ['额度', 'Plus 起']], '待接入', false, pending('Kimi Code')),
        card('Qwen Code', [['账号', '自身登录'], ['额度', '订阅为准']], '待接入', false, pending('Qwen Code')),
      ])}
      {row('国外', [
        card('Antigravity', [['账号', '自身登录'], ['额度', '官方为准']], '账号登录', true, () => setView('antigravity')),
        card('Codex', [['账号', '自身登录'], ['额度', '官方为准']], '账号登录', true, () => setView('codex')),
        card('Zen / Kilo 免费车道', [['账号', '免 Key'], ['状态', '免费链']], '已接入', true,
          () => notify('免费车道在 AI 助手免费分类里选用，断路器状态在账户池管理页查看')),
      ])}
    </ToolShell>
  )
}
