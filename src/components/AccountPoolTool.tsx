import { useState } from 'react'
import { WbPoolPanel } from './WbPoolTool'
import { LegacyMigrationBanner } from './LegacyMigrationBanner'
import { listPoolMeta, getPoolState, orderPoolCandidates } from '../core/wbPool'
import {
  POOL_STRATEGIES, loadStrategyOverride, effectivePoolStrategy, currentAccountId, accountDisplayName,
} from '../core/poolCore'
import { MarvisPoolPanel } from './MarvisPoolPanel'
import { listMarvisAccounts } from '../core/marvis'
import { AutoclawPoolPanel } from './AutoclawPoolPanel'
import { listAutoclawAccounts, maskPhoneLabel } from '../core/autoclaw'
import { DoubaoPoolPanel } from './DoubaoPoolPanel'
import { listDoubaoAccounts } from '../core/doubaoPool'
import { CheckinTool } from './CheckinTool'
import { listTokenMeta } from '../core/tokenPool'
import { listMmMeta } from '../core/mmPool'
import { platformMeta, type CheckinPlatformId } from '../core/checkinPlatforms'
import {
  SummaryRow, EarningsFold, PlatformCardSection, loadPlatformLayout, savePlatformLayout,
  type CompactPlatformCard, type PlatformLayout, type PlatformRegion,
} from './PlatformDetail'
import { PlatformSettingsSection } from './PlatformSettingsSection'
import { readPointsLedger } from '../core/pointsAuto'
import { readLastCheckinRun, checkinRunIsToday } from '../core/checkinRun'
import { t } from '../core/i18n'

/**
 * 账号/签到账户池（656 设置下沉）：主页只展示平台，点进平台展示账号卡 +
 * 平台设置区（池默认模型/模型列表/分配策略覆盖）；自动化开关在每账号
 * 小窗里，主页/平台页不再有自动化行；全局设置在主页唯一「设置」按钮后。
 * view 由 PoolPointsTool 受控（面包屑/设置按钮/统一设置页跳转共用）。
 */
export function AccountPoolTool({ sessionPwd, onUnlock, notify, onOpenAgents, view, setView }: {
  sessionPwd: string
  onUnlock: (pwd: string) => void
  notify: (msg: string) => void
  onOpenAgents: () => void
  view: string
  setView: (v: string) => void
}) {
  const [region, setRegion] = useState<PlatformRegion>('cn')
  const [layout, setLayout] = useState<PlatformLayout>(loadPlatformLayout)
  const strategyLabel = (platform: string) => {
    const label = POOL_STRATEGIES.find(x => x.id === effectivePoolStrategy(platform))?.label ?? ''
    return loadStrategyOverride(platform) ? t('{label}（覆盖）', { label: t(label) }) : t(label)
  }
  const earnings = (platform: string, unit: string) => {
    if (platform === 'workbuddy') {
      const ledger = readPointsLedger()
      const today = ledger.entries.filter(e => e.platform === 'workbuddy')
      return <EarningsFold totalText={`+${ledger.todayPoints} ${unit}`}
        entries={today.slice().reverse().map(e => ({
          name: e.account, what: e.action,
          amount: e.ok ? (e.points ? `+${e.points} ${unit}` : e.message) : t('失败：{msg}', { msg: e.message }),
          positive: !!e.points,
        }))} />
    }
    const last = readLastCheckinRun()
    const pname = platform === 'doubao' ? '豆包' : platformMeta(platform as CheckinPlatformId).name
    const items = checkinRunIsToday(last) ? (last?.items.filter(i => i.label.startsWith(pname)) ?? []) : []
    const total = items.reduce((a, i) => a + (Number(i.message.match(/\+([\d.]+)/)?.[1]) || 0), 0)
    return <EarningsFold totalText={`+${Math.round(total)} ${unit}`}
      entries={items.map(i => ({ name: i.label, what: t('每日签到'), amount: i.message, positive: i.outcome === 'claimed' }))} />
  }
  const metas = listPoolMeta()
  const state = getPoolState()
  const credits = metas.reduce((a, m) => a + (state[m.id]?.creditRemain ?? 0), 0)
  const creditsKnown = metas.some(m => state[m.id]?.creditRemain !== undefined)

  if (view === 'wbpool') {
    return (<>
      <SummaryRow title="WorkBuddy" chips={[
        t('{n} 个账号', { n: metas.length }),
        t('合计 {n} 积分', { n: creditsKnown ? Math.round(credits).toLocaleString() : '—' }),
        t('策略 {label}', { label: strategyLabel('workbuddy') }),
      ]} />
      <LegacyMigrationBanner sessionPwd={sessionPwd} onUnlock={onUnlock} />
      <WbPoolPanel sessionPwd={sessionPwd} onUnlock={onUnlock} notify={notify} />
      <PlatformSettingsSection platform="workbuddy" title="WorkBuddy" sessionPwd={sessionPwd} notify={notify}>
      </PlatformSettingsSection>
      {earnings('workbuddy', t('积分'))}
    </>)
  }

  if (view === 'marvis') {
    return (<>
      <SummaryRow title="Marvis" chips={[
        t('{n} 个账号', { n: listMarvisAccounts().length }),
        t('策略 {label}', { label: strategyLabel('marvis') }),
      ]} />
      <MarvisPoolPanel notify={notify} />
      <PlatformSettingsSection platform="marvis" title="Marvis" sessionPwd={sessionPwd} notify={notify} />
    </>)
  }

  if (view === 'autoclaw') {
    return (<>
      <SummaryRow title="AutoClaw" chips={[
        t('{n} 个账号', { n: listAutoclawAccounts().length }),
        t('策略 {label}', { label: strategyLabel('autoclaw') }),
      ]} />
      <AutoclawPoolPanel notify={notify} />
      <PlatformSettingsSection platform="autoclaw" title="AutoClaw" sessionPwd={sessionPwd} notify={notify} />
    </>)
  }

  if (view === 'doubao') {
    return (<>
      <SummaryRow title={t('豆包')} chips={[
        t('{n} 个账号', { n: listDoubaoAccounts().length }),
        t('策略 {label}', { label: strategyLabel('doubao') }),
      ]} />
      <DoubaoPoolPanel notify={notify} />
      <PlatformSettingsSection platform="doubao" title={t('豆包')} sessionPwd={sessionPwd} notify={notify} />
      {earnings('doubao', t('额度'))}
    </>)
  }

  if (view.startsWith('checkin:')) {
    const pid = view.slice(8) as CheckinPlatformId
    const name = platformMeta(pid).name
    return (<>
      <SummaryRow title={name} chips={[
        t('{n} 个账号', { n: pid === 'minimax' ? listMmMeta().length : listTokenMeta(pid).length }),
        t('每日签到'),
      ]} />
      <CheckinTool sessionPwd={sessionPwd} onUnlock={onUnlock} notify={notify}
        onOpenPool={() => setView('wbpool')} onlyPlatform={pid} />
      <PlatformSettingsSection platform={pid} title={name} sessionPwd={sessionPwd} notify={notify} />
      {earnings(pid, platformMeta(pid).unit)}
    </>)
  }

  if (view === 'antigravity' || view === 'codex' || view === 'kimi' || view === 'qwen' || view === 'claude') {
    const name = view === 'antigravity' ? 'Antigravity' : view === 'codex' ? 'Codex'
      : view === 'kimi' ? 'Kimi Code' : view === 'claude' ? 'Claude Code' : 'Qwen Code'
    const quotaText = view === 'kimi' ? t('Plus 周额度，官方未开放查询，以 Kimi 内显示为准')
      : view === 'qwen' ? t('订阅额度，官方未开放查询，以 Qwen 内显示为准')
      : t('官方未开放查询，以 App 内显示为准')
    const loginText = view === 'kimi' ? t('在 Agent 工作台点 Kimi Code 自身登录（需 Plus）')
      : view === 'qwen' ? t('在 Agent 工作台点 Qwen Code 自身登录（需订阅）')
      : t('自身账号登录')
    return (<>
      <SummaryRow title={name} chips={[]} />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 12 }}>
        {[[t('账号状态'), loginText], [t('额度口径'), quotaText], [t('派活'), t('Agent 工作台执行')]].map(([k, v]) => (
          <div key={k} style={{ border: '1px solid var(--border)', borderRadius: 16, padding: 16, background: 'var(--panel, transparent)' }}>
            <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{k}</div>
            <div style={{ fontSize: 15, fontWeight: 700, marginTop: 4, overflowWrap: 'anywhere' }}>{v}</div>
          </div>
        ))}
      </div>
      <button className="btn primary" style={{ marginTop: 16 }} onClick={onOpenAgents}>{t('去 Agent 工作台派活')}</button>
    </>)
  }

  // 主页：国内/国外分页、横滑一排/网格一屏、紧凑平台卡（只展示状态，无自动化开关行）
  const lastRun = readLastCheckinRun()
  const signedToday = (pname: string) =>
    checkinRunIsToday(lastRun) && (lastRun?.items.some(i => i.label.startsWith(pname) && i.outcome !== 'error') ?? false)
  const poolFoot = (current: string) => (
    <><span className="pp-dot" /><span className="pp-dim">{t('当前使用')}</span>
      <span style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{current || '—'}</span></>
  )
  const signFoot = (joined: boolean, pname: string) => joined
    ? <><span className={`pp-dot ${signedToday(pname) ? 'ok' : 'todo'}`} /><span className="pp-dim">{t('今日')}</span>
        <span style={{ fontWeight: 600 }}>{signedToday(pname) ? t('已签') : t('待签')}</span></>
    : <span className="pp-add">＋ {t('添加账号')}</span>
  const poolMeta = (n: number, platform: string) => (
    <><b>{n}</b> {t('个账号')} · {t('策略')} <b>{strategyLabel(platform)}</b></>
  )

  const cnCards: CompactPlatformCard[] = [
    {
      key: 'workbuddy', name: t('WorkBuddy 账号池'), short: 'W', color: '#5b8def',
      joined: metas.length > 0, badge: metas.length ? t('已接入') : t('未添加'),
      value: creditsKnown ? Math.round(credits).toLocaleString() : '—', unit: t('合计积分'),
      meta: poolMeta(metas.length, 'workbuddy'),
      foot: metas.length
        ? poolFoot((() => {
            const cur = metas.find(m => m.id === orderPoolCandidates(metas, state, Date.now()).ready[0]?.id)
            return cur ? accountDisplayName('workbuddy', cur.id, cur.label) : ''
          })())
        : <span className="pp-add">＋ {t('添加账号')}</span>,
      onClick: () => setView('wbpool'),
    },
    (() => {
      const ac = listAutoclawAccounts()
      const total = ac.reduce((a, m) => a + (m.wallet?.total ?? 0), 0)
      const known = ac.some(m => m.wallet)
      const cur = ac.find(a => a.id === currentAccountId(ac, 'autoclaw'))
      return {
        key: 'autoclaw', name: 'AutoClaw', short: 'A', color: '#e0653a',
        joined: ac.length > 0, badge: ac.length ? t('已接入') : t('未添加'),
        value: known ? Math.round(total).toLocaleString() : '—', unit: t('合计积分'),
        meta: poolMeta(ac.length, 'autoclaw'),
        foot: ac.length
          ? poolFoot(cur ? accountDisplayName('autoclaw', cur.id, maskPhoneLabel(cur.label)) : '')
          : <span className="pp-add">＋ {t('添加账号')}</span>,
        onClick: () => setView('autoclaw'),
      } satisfies CompactPlatformCard
    })(),
    (() => {
      const mv = listMarvisAccounts()
      const avail = mv.reduce((a, m) => a + (m.wallet?.avail ?? 0), 0)
      const known = mv.some(m => m.wallet)
      const cur = mv.find(a => a.id === currentAccountId(mv, 'marvis'))
      return {
        key: 'marvis', name: 'Marvis', short: 'M', color: '#2aa198',
        joined: mv.length > 0, badge: mv.length ? t('已接入') : t('未添加'),
        value: known ? (avail >= 10000 ? `${(avail / 10000).toFixed(1)}${t('万')}` : String(Math.round(avail))) : '—',
        unit: t('合计可用'),
        meta: poolMeta(mv.length, 'marvis'),
        foot: mv.length
          ? poolFoot(cur ? accountDisplayName('marvis', cur.id, cur.label) : '')
          : <span className="pp-add">＋ {t('添加账号')}</span>,
        onClick: () => setView('marvis'),
      } satisfies CompactPlatformCard
    })(),
    (() => {
      const db = listDoubaoAccounts()
      const cur = db.find(a => a.id === currentAccountId(db, 'doubao'))
      const pending = db.length && !signedToday('豆包') ? db.length : 0
      return {
        key: 'doubao', name: t('豆包'), short: t('豆'), color: '#4a7dd4',
        joined: db.length > 0, badge: db.length ? t('已接入') : t('未添加'),
        value: db.some(a => a.quota) ? t('已查询') : '—', unit: t('额度'),
        chip: pending ? t('{n} 待签到', { n: pending }) : undefined,
        meta: poolMeta(db.length, 'doubao'),
        foot: db.length
          ? poolFoot(cur ? accountDisplayName('doubao', cur.id, cur.label) : '')
          : <span className="pp-add">＋ {t('添加账号')}</span>,
        onClick: () => setView('doubao'),
      } satisfies CompactPlatformCard
    })(),
    ...([
      ['teleagent', '天', '#d6455b', '余额'],
      ['minimax', 'M', '#c0272d', '今日积分'],
      ['lingxi', 'W', '#e03e2d', '每日签到'],
      ['dumate', '百', '#306eff', '每日签到'],
      ['xiaohuanxiong', '小', '#7a5af8', '每日签到'],
      ['qoder-cn', 'Q', '#3c404c', '每日签到'],
    ] as [CheckinPlatformId, string, string, string][]).map(([pid, short, color, unit]) => {
      const n = pid === 'minimax' ? listMmMeta().length : listTokenMeta(pid).length
      const pname = platformMeta(pid).name
      return {
        key: pid, name: pname, short, color,
        joined: n > 0, badge: n ? t('已接入') : t('未添加'),
        value: '—', unit: t(unit),
        meta: <><b>{n}</b> {t('个账号')} · {t('每日签到')}</>,
        foot: signFoot(n > 0, pname),
        onClick: () => setView(`checkin:${pid}`),
      } satisfies CompactPlatformCard
    }),
  ]

  const agentCard = (key: string, name: string, short: string, color: string, badge: string, metaText: string): CompactPlatformCard => ({
    key, name, short, color, joined: true, badge,
    value: '—', unit: t('额度'),
    meta: <>{metaText}</>,
    foot: <><span className="pp-dot" /><span className="pp-dim">{t('派活')}</span>
      <span style={{ fontWeight: 600 }}>{t('Agent 工作台')}</span></>,
    onClick: () => setView(key),
  })
  const globalCards: CompactPlatformCard[] = [
    (() => {
      const n = listTokenMeta('qoder-intl').length
      const pname = platformMeta('qoder-intl').name
      return {
        key: 'qoder-intl', name: pname, short: 'Q', color: '#3c404c',
        joined: n > 0, badge: n ? t('已接入') : t('未添加'),
        value: '—', unit: t('每日签到'),
        meta: <><b>{n}</b> {t('个账号')} · {t('每日签到')}</>,
        foot: signFoot(n > 0, pname),
        onClick: () => setView('checkin:qoder-intl'),
      } satisfies CompactPlatformCard
    })(),
    agentCard('kimi', 'Kimi Code', 'K', '#17181d', t('工作台派活'), t('自身登录 · Plus 周额度')),
    agentCard('antigravity', 'Antigravity', 'A', '#4285f4', t('账号登录'), t('自身登录 · 官方为准')),
    agentCard('codex', 'Codex', 'C', '#10a37f', t('账号登录'), t('自身登录 · 官方为准')),
    agentCard('qwen', 'Qwen Code', 'Q', '#6c3ce9', t('工作台派活'), t('自身登录 · 订阅为准')),
    agentCard('claude', 'Claude Code', 'C', '#d97757', t('账号登录'), t('自身登录 · 订阅为准')),
  ]

  const cards = region === 'cn' ? cnCards : globalCards
  return (
    <PlatformCardSection
      region={region} onRegion={setRegion}
      counts={{ cn: cnCards.length, global: globalCards.length }}
      joinedCount={cards.filter(c => c.joined).length}
      layout={layout}
      onLayout={v => { setLayout(v); savePlatformLayout(v) }}
      cards={cards}
    />
  )
}
