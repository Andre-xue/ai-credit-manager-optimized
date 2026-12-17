import { useState } from 'react'
import { Settings } from 'lucide-react'
import { AccountPoolTool } from './AccountPoolTool'
import type { MarvisPage } from './MarvisPoolPanel'
import { PointsAutoTool } from './PointsAutoTool'
import { CrumbBar, SettingRow, MiniToggle } from './PlatformDetail'
import {
  POOL_STRATEGIES, loadPoolStrategy, savePoolStrategy, type PoolStrategy,
} from '../core/poolCore'
import {
  getAutoCheckinEnabled, setAutoCheckinEnabled,
  CHECKIN_SCHEDULE_TIMES, getCheckinScheduleTime, setCheckinScheduleTime,
} from '../core/checkinRun'
import { CHECKIN_PLATFORMS, platformMeta, type CheckinPlatformId } from '../core/checkinPlatforms'
import {
  SELECTOR_PLATFORMS, isSelectorPlatformVisible, setSelectorPlatformVisible,
  type SelectorPlatformId,
} from '../core/modelSelectorVisibility'
import { listPoolMeta } from '../core/wbPool'
import { listMarvisAccounts } from '../core/marvis'
import { listAutoclawAccounts } from '../core/autoclaw'
import { listDoubaoAccounts } from '../core/doubaoPool'
import { listTokenMeta } from '../core/tokenPool'
import { listMmMeta } from '../core/mmPool'
import { t } from '../core/i18n'

/**
 * 账号/签到整合页（656 设置下沉，预览定版）：全模块只剩主页右上角一个
 * 带文字「设置」按钮进统一设置页；返回工坊/全部平台合并为一行返回按钮 +
 * 面包屑；平台页/账号卡不用齿轮。统一设置页只放全局分配策略 + 自动签到
 * 调度（分配策略/池默认模型在每账号小窗改，659）。
 */

const POOL_VIEW_NAMES: Record<string, string> = {
  wbpool: 'WorkBuddy', marvis: 'Marvis', autoclaw: 'AutoClaw', doubao: '豆包',
  antigravity: 'Antigravity', codex: 'Codex', kimi: 'Kimi Code',
  qwen: 'Qwen Code', claude: 'Claude Code',
}

/** 设置卡每平台账号数（真值，未登录明示；与主页平台卡同一数据源） */
function selectorAccountCount(id: SelectorPlatformId): number {
  switch (id) {
    case 'workbuddy': return listPoolMeta().length
    case 'marvis': return listMarvisAccounts().length
    case 'autoclaw': return listAutoclawAccounts().filter(a => a.site === 'cn').length
    case 'autoclaw-intl': return listAutoclawAccounts().filter(a => a.site === 'intl').length
    case 'doubao': return listDoubaoAccounts().length
    case 'minimax': return listMmMeta().length
    default: return listTokenMeta(id as CheckinPlatformId).length
  }
}

function UnifiedSettings({ notify }: { notify: (msg: string) => void }) {
  const [globalStrategy, setGlobalStrategy] = useState<PoolStrategy>(loadPoolStrategy)
  const [, setNonce] = useState(0)
  const bump = () => setNonce(n => n + 1)
  const strategyName = (id: PoolStrategy) =>
    t(POOL_STRATEGIES.find(x => x.id === id)?.label.replace(/（默认）$/, '') ?? id)

  return (<>
    <div className="home-head">
      <h3>{t('设置')}</h3>
      <span className="home-pill">{t('账号/签到')}</span>
    </div>
    <div className="set-grid">
      <section className="set-panel" aria-label={t('全局')}>
        <h4>{t('全局')}</h4>
        <SettingRow label={t('全局分配策略')}>
          <select className="input" style={{ flex: 1, minWidth: 0 }} value={globalStrategy}
            aria-label={t('全局分配策略')}
            onChange={e => {
              const v = e.target.value as PoolStrategy
              setGlobalStrategy(v)
              savePoolStrategy(v)
              notify(t('全局分配策略：{label}', { label: strategyName(v) }))
            }}>
            {POOL_STRATEGIES.map(x => (
              <option key={x.id} value={x.id}>{t(x.label)}</option>
            ))}
          </select>
        </SettingRow>
        <h4 style={{ marginTop: 18 }}>{t('自动签到调度')}</h4>
        <SettingRow label={t('打开 App 后自动签到')}>
          <MiniToggle label={t('打开 App 后自动签到')} checked={getAutoCheckinEnabled()}
            onChange={v => { setAutoCheckinEnabled(v); bump() }} />
        </SettingRow>
        <SettingRow label={t('每日调度时间')}>
          <select className="input" value={getCheckinScheduleTime()} aria-label={t('每日调度时间')}
            onChange={e => { setCheckinScheduleTime(e.target.value); bump() }}>
            {CHECKIN_SCHEDULE_TIMES.map(time => <option key={time} value={time}>{time}</option>)}
          </select>
        </SettingRow>
      </section>
      {/* v0.1.672 模型选择器显示（预览定版）：整宽卡，国内左列/国外右列横向
          并排中间分隔线，手机纵向；每平台开关+账号数，组头 n/m 显示计数联动 */}
      <section className="set-panel sel-vis-panel" aria-label={t('模型选择器显示')}>
        <h4>{t('模型选择器显示')}</h4>
        <div className="sel-vis-sub">{t('关掉的平台不在 AI 助手模型选择器的「账号池」里出现，账号与签到不受影响')}</div>
        <div className="sel-vis-regions">
          {(['cn', 'intl'] as const).map(region => {
            const plats = SELECTOR_PLATFORMS.filter(p => p.region === region)
            const shown = plats.filter(p => isSelectorPlatformVisible(p.id)).length
            return (
              <div key={region} className="sel-vis-col">
                <div className="sel-vis-region">
                  <span className="sel-vis-region-pill">{t(region === 'cn' ? '国内' : '国外')}</span>
                  <span className="sel-vis-count">{t('{n} / {m} 显示', { n: String(shown), m: String(plats.length) })}</span>
                </div>
                {plats.map(p => {
                  const on = isSelectorPlatformVisible(p.id)
                  const n = selectorAccountCount(p.id)
                  return (
                    <div key={p.id} className={`sel-vis-row${on ? '' : ' off'}`}>
                      <span className="sel-vis-ava" style={{ background: p.color }}>{t(p.short)}</span>
                      <span className="sel-vis-grow">
                        <span className="sel-vis-name">{t(p.name)}</span>
                        <span className="sel-vis-meta">{n ? t('{n} 个账号', { n }) : t('未登录')}</span>
                      </span>
                      <MiniToggle label={t(p.name)} checked={on}
                        onChange={v => { setSelectorPlatformVisible(p.id, v); bump() }} />
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </section>
    </div>

  </>)
}

export function PoolPointsTool({ sessionPwd, onUnlock, notify, onBack, backLabel, onOpenAgents, initialTab = 'pool', initialView }: {
  sessionPwd: string
  onUnlock?: (pwd: string) => void
  notify: (msg: string) => void
  onBack: () => void
  /** 返回目的地名（桌面工坊 / 手机更多），面包屑首项同名 */
  backLabel?: string
  onOpenAgents: () => void
  initialTab?: 'pool' | 'points'
  initialView?: string
}) {
  const [tab, setTab] = useState<'pool' | 'points'>(initialTab)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [poolView, setPoolView] = useState(initialView ?? 'home')
  const [pointsSelected, setPointsSelected] = useState<string | null>(null)
  const [marvisPage, setMarvisPage] = useState<MarvisPage>('qq')
  const rootLabel = backLabel ?? t('工坊')
  const isHome = tab === 'pool' ? poolView === 'home' : !pointsSelected
  const detailName = tab === 'pool'
    ? (poolView.startsWith('checkin:')
        ? platformMeta(poolView.slice(8) as CheckinPlatformId).name
        : t(POOL_VIEW_NAMES[poolView] ?? poolView))
    : (CHECKIN_PLATFORMS.find(p => p.id === pointsSelected)?.name ?? pointsSelected ?? '')
  const goHome = () => {
    setSettingsOpen(false)
    if (tab === 'pool') setPoolView('home')
    else setPointsSelected(null)
  }
  const tabBtn = (id: 'pool' | 'points', label: string) => (
    <button key={id} type="button" role="tab" aria-selected={tab === id}
      onClick={() => { setTab(id); setSettingsOpen(false) }}
      style={{
        padding: '8px 20px', borderRadius: 999, fontSize: 14, fontWeight: 600, cursor: 'pointer',
        border: '1px solid var(--border)', minHeight: 38,
        background: tab === id
          ? 'linear-gradient(135deg, var(--accent, #6a3df0), #8b3dff)' : 'var(--panel)',
        color: tab === id ? '#fff' : 'inherit',
      }}>{label}</button>
  )

  if (settingsOpen) {
    return (
      <div>
        <CrumbBar backLabel={t('账号/签到')} onBack={() => setSettingsOpen(false)}
          crumbs={[
            { label: rootLabel, onClick: onBack },
            { label: t('账号/签到'), onClick: () => setSettingsOpen(false) },
          ]}
          current={t('设置')} />
        <UnifiedSettings notify={notify} />
      </div>
    )
  }

  return (
    <div>
      {isHome ? (
        <CrumbBar backLabel={rootLabel} onBack={onBack}
          crumbs={[{ label: rootLabel, onClick: onBack }]} current={t('账号/签到')} />
      ) : (
        <CrumbBar backLabel={t('全部平台')} onBack={goHome}
          crumbs={[
            { label: rootLabel, onClick: onBack },
            { label: t('账号/签到'), onClick: goHome },
            ...(tab === 'pool' && poolView === 'marvis' ? [{ label: 'Marvis' }] : []),
          ]}
          current={tab === 'pool' && poolView === 'marvis'
            ? (marvisPage === 'qq' ? t('QQ 账号') : t('微信账号')) : detailName} />
      )}
      <div role="tablist" aria-label={t('账户池与积分自动化')}
        style={{ display: 'flex', gap: 9, flexWrap: 'wrap', alignItems: 'center' }}>
        {tabBtn('pool', t('账户池'))}
        {tabBtn('points', t('积分自动化'))}
      </div>
      {isHome && (<>
        <div className="home-head">
          <h3>{tab === 'pool' ? t('账号/签到') : t('积分自动化')}</h3>
          {tab === 'pool' ? (<>
            <span className="home-pill">{t('国内')} 10</span>
            <span className="home-pill">{t('国外')} 6</span>
          </>) : (<>
            <span className="home-pill">{t('国内')} {CHECKIN_PLATFORMS.filter(p => p.regionLabel === '国内').length}</span>
            <span className="home-pill">{t('国外')} {CHECKIN_PLATFORMS.filter(p => p.regionLabel === '国外').length}</span>
          </>)}
          <button type="button" className="settings-btn" onClick={() => setSettingsOpen(true)}>
            <Settings size={17} /> {t('设置')}
          </button>
        </div>
      </>)}
      {tab === 'pool'
        ? <AccountPoolTool sessionPwd={sessionPwd} onUnlock={onUnlock ?? (() => {})}
            notify={notify} onOpenAgents={onOpenAgents} view={poolView} setView={setPoolView}
            marvisPage={marvisPage} setMarvisPage={setMarvisPage} />
        : <PointsAutoTool sessionPwd={sessionPwd} notify={notify} onUnlock={onUnlock}
            onOpenPool={pid => { setTab('pool'); setPoolView(pid === 'workbuddy' || !pid ? 'wbpool' : pid === 'doubao' ? 'doubao' : `checkin:${pid}`) }}
            selected={pointsSelected} setSelected={setPointsSelected} />}
    </div>
  )
}
