import { useEffect, useState } from 'react'
import { CheckinTool } from './CheckinTool'
import { POINTS_PLATFORMS, type CheckinPlatformId } from '../core/checkinPlatforms'
import { listPoolMeta } from '../core/wbPool'
import { listMmMeta } from '../core/mmPool'
import { listTokenMeta } from '../core/tokenPool'
import {
  SummaryRow, PlatformCardSection, loadPlatformLayout, savePlatformLayout,
  type CompactPlatformCard, type PlatformLayout, type PlatformRegion,
} from './PlatformDetail'
import {
  readLastCheckinRun, checkinRunIsToday, runAllCheckins, accountCheckinEnabled, countPendingCheckins,
} from '../core/checkinRun'
import {
  POINTS_JOBS, POINTS_AUTO_EVENT, readPointsLedger, anyAccountJobEnabled,
} from '../core/pointsAuto'
import { t } from '../core/i18n'
import { runXhxManualClaimQueue, xhxManualClaimSupported } from '../core/xhxManualClaim'

/**
 * 积分自动化（656 设置下沉）：主页只展示平台状态（无自动化开关行），
 * 点进平台是账号卡（自动化开关在每账号小窗，WorkBuddy 五项）；
 * 本入口小窗精简（661：删备注名/平台设置，只留启用+自动化+今日收益，
 * 备注与分配策略/池默认模型去账户池入口改）；全局调度在主页唯一「设置」按钮后的统一设置页。
 * selected 由 PoolPointsTool 受控（面包屑共用）。
 */

function accountIdsOf(id: CheckinPlatformId): string[] {
  if (id === 'workbuddy') return listPoolMeta().map(m => m.id)
  if (id === 'minimax') return listMmMeta().map(m => m.id)
  return listTokenMeta(id).map(m => m.id)
}

export function PointsAutoTool({ sessionPwd, notify, onOpenPool, onUnlock, selected, setSelected }: {
  sessionPwd: string
  notify: (msg: string) => void
  onUnlock?: (pwd: string) => void
  onOpenPool: (platform?: CheckinPlatformId) => void
  selected: string | null
  setSelected: (v: string | null) => void
}) {
  const [region, setRegion] = useState<PlatformRegion>('cn')
  const [layout, setLayout] = useState<PlatformLayout>(loadPlatformLayout)
  const [ledger, setLedger] = useState(() => readPointsLedger())
  const [running, setRunning] = useState<string | null>(null)
  const [, setNonce] = useState(0)

  // 683 状态同步：进主页先实测一轮各平台状态（已签补记留痕），
  // 不然只读留痕时小浣熊详情已签 +300、主页仍待签 0/1
  useEffect(() => {
    let dead = false
    void countPendingCheckins(sessionPwd || undefined)
      .then(() => { if (!dead) setNonce(n => n + 1) }).catch(() => {})
    return () => { dead = true }
  }, [sessionPwd])

  useEffect(() => {
    const refresh = () => { setLedger(readPointsLedger()); setNonce(n => n + 1) }
    window.addEventListener(POINTS_AUTO_EVENT, refresh)
    return () => window.removeEventListener(POINTS_AUTO_EVENT, refresh)
  }, [])

  if (!selected) {
    const last = readLastCheckinRun()
    const today = checkinRunIsToday(last) ? (last?.items ?? []) : []
    const failed = today.filter(i => i.outcome === 'error').length
    const pending = POINTS_PLATFORMS.filter(pl =>
      accountIdsOf(pl.id).some(id => accountCheckinEnabled(pl.id, id))
      && !today.some(i => i.label.startsWith(pl.name))).length
    const byUnit = new Map<string, number>()
    // 695：今日收益 = 四项任务账本 + 各平台签到留痕 points（WorkBuddy 签到
    // 100/账号此前没计入，主页只剩任务 +24 被误读成签到只给 24）
    byUnit.set(t('积分'), ledger.todayPoints)
    for (const i of today) {
      const pl = POINTS_PLATFORMS.find(x => i.label.startsWith(x.name))
      const gain = i.points ?? Number(i.message.match(/\+([\d.]+)/)?.[1] ?? 0)
      if (pl && gain > 0) byUnit.set(pl.unit, (byUnit.get(pl.unit) ?? 0) + gain)
    }
    const gainText = [...byUnit.entries()].filter(([, v]) => v > 0)
      .map(([u, v]) => `+${Math.round(v)} ${u}`).join(' · ') || '+0'
    const CARD_STYLE: Record<string, { short: string; color: string }> = {
      workbuddy: { short: 'W', color: '#5b8def' },
      'qoder-cn': { short: 'Q', color: '#3c404c' },
      'qoder-intl': { short: 'Q', color: '#3c404c' },
      minimax: { short: 'M', color: '#c0272d' },
      doubao: { short: '豆', color: '#4a7dd4' },
      xiaohuanxiong: { short: '小', color: '#7a5af8' },
      teleagent: { short: '天', color: '#d6455b' },
      lingxi: { short: 'W', color: '#e03e2d' },
      dumate: { short: '百', color: '#306eff' },
    }
    const compact = (meta: typeof POINTS_PLATFORMS[number]): CompactPlatformCard => {
      const accountIds = accountIdsOf(meta.id)
      const joined = accountIds.length > 0
      const items = today.filter(i => i.label.startsWith(meta.name))
      const failN = items.filter(i => i.outcome === 'error').length
      // 694：pending=待手动领取（如小浣熊滑块），不算失败也不冒充已签
      const manualN = items.filter(i => i.outcome === 'pending').length
      const doneN = items.filter(i => i.outcome === 'claimed' || i.outcome === 'already').length
      const pendN = joined ? Math.max(0, accountIds.length - doneN - failN - manualN) : 0
      const checkinGain = items.reduce((a, i) => a + (i.points ?? (Number(i.message.match(/\+([\d.]+)/)?.[1]) || 0)), 0)
      const gain = meta.id === 'workbuddy' ? ledger.todayPoints + checkinGain : checkinGain
      const task = meta.id === 'doubao' ? t('每日领取') : t('每日签到')
      const badge = !joined ? t('未添加') : failN > 0 ? t('失败') : manualN > 0 ? t('待手动领取') : pendN > 0 ? t('待签') : t('已接入')
      const footText = !joined ? null
        : manualN > 0 && failN === 0 && pendN === 0 ? t('{n} 个待手动领取', { n: manualN })
        : pendN === 0 && failN === 0 && manualN === 0 ? t('今日已签')
        : failN > 0 && doneN === 0 ? t('{n} 个失败 · 待重试', { n: failN })
        : t('今日 {done}/{total} 已签', { done: doneN, total: accountIds.length })
      const autoText = meta.id === 'workbuddy'
        ? t('{n}/5 项已开启', { n: POINTS_JOBS.filter(j => anyAccountJobEnabled(j.id)).length
            + (accountIds.some(id => accountCheckinEnabled('workbuddy', id)) ? 1 : 0) })
        : accountIds.some(id => accountCheckinEnabled(meta.id, id)) ? t('自动已开启') : t('自动未开启')
      return {
        key: meta.id, name: meta.name,
        short: CARD_STYLE[meta.id]?.short ?? meta.name.slice(0, 1),
        color: CARD_STYLE[meta.id]?.color ?? '#7c3aed',
        joined, badge,
        badgeKind: !joined ? 'out' : failN > 0 ? 'fail' : (pendN > 0 || manualN > 0) ? 'todo' : 'in',
        value: joined ? `+${Math.round(gain)}` : '—',
        unit: joined ? t('今日{unit}', { unit: meta.unit }) : task,
        chip: failN > 0 ? t('{n} 失败', { n: failN }) : manualN > 0 ? t('{n} 待手动领取', { n: manualN }) : pendN > 0 ? t('{n} 待签', { n: pendN }) : undefined,
        chipKind: failN > 0 ? 'fail' : 'todo',
        meta: <><b>{accountIds.length}</b> {t('个账号')} · {task} · {autoText}{meta.id === 'workbuddy' && (checkinGain > 0 || ledger.todayPoints > 0)
          ? <> · {t('签到')} +{Math.round(checkinGain)} · {t('任务')} +{Math.round(ledger.todayPoints)}</> : null}</>,
        foot: !joined
          ? <span className="pp-add">{t('账号在账户池统一登录管理')}</span>
          : <>
              <span className={`pp-dot ${failN > 0 ? 'fail' : (pendN > 0 || manualN > 0) ? 'todo' : 'ok'}`} />
              <span style={{ overflowWrap: 'anywhere' }}>{footText}</span>
              {meta.id === 'xiaohuanxiong' && manualN > 0 && xhxManualClaimSupported() && (
                <button className="btn sm primary" style={{ marginLeft: 'auto' }}
                  disabled={running !== null}
                  onClick={e => {
                    e.stopPropagation()
                    setRunning('xhx-manual')
                    void runXhxManualClaimQueue({ sessionPwd: sessionPwd || undefined, notify })
                      .catch(err => notify(err instanceof Error ? err.message : t('打开领取窗口失败')))
                      .finally(() => { setRunning(null); setLedger(readPointsLedger()); setNonce(n => n + 1) })
                  }}>{running === 'xhx-manual' ? t('领取中…') : t('去领取')}</button>
              )}
            </>,
        onClick: () => setSelected(meta.id),
      }
    }
    const regionCards = POINTS_PLATFORMS
      .filter(p => (region === 'cn') === (p.regionLabel === '国内')).map(compact)
    return (<>
      <div style={{
        display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap',
        border: '1px solid var(--border)', borderRadius: 14, padding: '10px 14px',
        marginBottom: 14, fontSize: 13,
      }}>
        <span>{t('今日收益')} <b>{gainText}</b></span>
        <span>{t('待运行')} <b style={pending ? { color: '#d97706' } : undefined}>{pending}</b></span>
        <span>{t('失败')} <b style={failed ? { color: '#dc2626' } : undefined}>{failed}</b></span>
        <span style={{ marginLeft: 'auto' }}>
          <button className="btn sm primary" disabled={running !== null || pending === 0} onClick={() => {
            setRunning('all')
            void runAllCheckins(sessionPwd || undefined)
              .then(r => notify(t('签到完成：{ok}/{total} 成功', {
                ok: r.items.filter(i => i.outcome !== 'error').length, total: r.items.length,
              })))
              .catch(e => notify(e instanceof Error ? e.message : t('运行失败')))
              .finally(() => { setRunning(null); setLedger(readPointsLedger()); setNonce(n => n + 1) })
          }}>{running === 'all' ? t('运行中…') : pending > 0 ? t('立即运行全部') : t('今日已完成')}</button>
        </span>
      </div>
      <PlatformCardSection
        region={region} onRegion={setRegion}
        counts={{
          cn: POINTS_PLATFORMS.filter(p => p.regionLabel === '国内').length,
          global: POINTS_PLATFORMS.filter(p => p.regionLabel === '国外').length,
        }}
        joinedCount={regionCards.filter(c => c.joined).length}
        layout={layout}
        onLayout={v => { setLayout(v); savePlatformLayout(v) }}
        cards={regionCards}
      />
    </>)
  }

  const meta = POINTS_PLATFORMS.find(p => p.id === selected)
  if (!meta) return null
  const isWb = selected === 'workbuddy'
  const lastRun = readLastCheckinRun()
  const checkinToday = checkinRunIsToday(lastRun)
    ? (lastRun?.items.filter(i => i.label.startsWith(meta.name)) ?? [])
    : []
  const checkinGain = checkinToday.reduce((a, i) => a + (i.points ?? (Number(i.message.match(/\+([\d.]+)/)?.[1]) || 0)), 0)
  const todayTotal = isWb ? ledger.todayPoints + checkinGain : checkinGain

  return (<>
    <SummaryRow
      title={meta.name}
      chips={[
        t('{n} 个账号', { n: accountIdsOf(meta.id).length }),
        t('今日 +{n} {unit}', { n: Math.round(todayTotal), unit: meta.unit }),
        ...(isWb ? [`${t('签到')} +${Math.round(checkinGain)}`, `${t('任务')} +${Math.round(ledger.todayPoints)}`] : []),
      ]}
    />
    <CheckinTool sessionPwd={sessionPwd} onUnlock={onUnlock ?? (() => {})} notify={notify}
      onOpenPool={onOpenPool} onlyPlatform={meta.id} pointsEntry
      onMetaChange={() => setNonce(n => n + 1)} />
  </>)
}
