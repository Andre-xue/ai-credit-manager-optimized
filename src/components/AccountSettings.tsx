import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, Play, X } from 'lucide-react'
import { MiniToggle } from './PlatformDetail'
import {
  accountDisplayName, loadPinnedCurrent, loadRemarkName, savePinnedCurrent, saveRemarkName,
  POOL_STRATEGIES, loadPoolStrategy, loadStrategyOverride, saveStrategyOverride, type PoolStrategy,
} from '../core/poolCore'
import { POOL_CATALOG_PLATFORMS, type PoolCatalogPlatform } from '../core/poolModelCatalog'
import { PoolDefaultModelSelect } from './PoolModelSelect'
import {
  accountAutoEnabled, accountDisabled, clearAccountSetting, setAccountAuto, setAccountAutoHours, setAccountDisabled,
} from '../core/accountSettings'
import { getPlatformEnabled, type CheckinPlatformId } from '../core/checkinPlatforms'
import {
  POINTS_JOBS, accountJobEnabled, accountJobHours, readPointsLedger, readPointsSettings, runPointsJob, savePointsSettings, shanghaiDayKey, type PointsJob,
} from '../core/pointsAuto'
import { checkinRunIsToday, readLastCheckinRun } from '../core/checkinRun'
import { t } from '../core/i18n'

/**
 * 账号卡 + 账号设置小窗（v0.1.656 设置下沉，预览定版）：
 * 卡面顺序固定 备注名（大、优先、长名换行不截断）→ 原账号名 → 状态 →
 * 积分 → 签到状态一行 → 操作；点「账号设置」弹出小窗（桌面居中、
 * 手机底部抽屉，遮罩/×/Esc 关闭），备注名/留底积分/设为当前/
 * 自动化开关（每账号一份）/启用停用/移除都在窗内。
 */

export interface AutoItem {
  id: string
  name: string
  /** 奖励条件一行（695：有无积分、什么条件到账，明示不假自动化） */
  desc?: string
  on: boolean
  onToggle: (v: boolean) => void
  /** 开启前需风险确认（如 WorkBuddy 任务奖励）：点开先出确认块 */
  needsConfirm?: boolean
  confirmText?: string
  onConfirm?: () => void
  /** 运行时点+立即运行（WorkBuddy 四项，每账号一份） */
  schedule?: { hours: number[]; onHours: (h: number[]) => void; onRun: () => Promise<void> }
}

/** 签到类平台的每账号自动化开关：默认继承现平台开关值 */
export function checkinAutoItem(platform: CheckinPlatformId, accountId: string, onChange: () => void): AutoItem {
  return {
    id: 'checkin',
    name: platform === 'doubao' ? t('每日领取') : t('每日签到'),
    on: accountAutoEnabled(platform, accountId, 'checkin', getPlatformEnabled(platform)),
    onToggle: v => { setAccountAuto(platform, accountId, 'checkin', v); onChange() },
  }
}

/** WorkBuddy 五项（每日签到 + 四项积分任务），每账号一份，任务奖励风险门保留 */
export function workbuddyAutoItems(accountId: string, onChange: () => void, sessionPwd?: string, notify?: (m: string) => void): AutoItem[] {
  const settings = readPointsSettings()
  const items: AutoItem[] = [{ ...checkinAutoItem('workbuddy', accountId, onChange), desc: t('有积分：国内版当期 100/账号/天，以服务端 dailyCredit 为准') }]
  for (const j of POINTS_JOBS) {
    items.push({
      id: j.id,
      name: t(j.name),
      desc: t(j.desc),
      on: accountJobEnabled(accountId, j.id, settings),
      needsConfirm: j.id === 'tasks' && !settings.tasksRiskAck,
      confirmText: t('任务奖励靠事件链模拟客户端行为打分，收益最大、风控风险也最高，代价是账号本身。确认开启？'),
      onConfirm: () => {
        savePointsSettings({ ...readPointsSettings(), tasksRiskAck: true })
        setAccountAuto('workbuddy', accountId, 'tasks', true)
        onChange()
      },
      onToggle: (v: boolean) => { setAccountAuto('workbuddy', accountId, j.id as PointsJob, v); onChange() },
      schedule: {
        hours: accountJobHours(accountId, j.id, settings),
        onHours: h => { setAccountAutoHours('workbuddy', accountId, j.id, h); onChange() },
        onRun: async () => {
          const r = await runPointsJob(j.id, sessionPwd || undefined, accountId)
          notify?.(r.entries.length
            ? `${t(j.name)}：${r.entries.map(e => e.message).join('；')}`
            : t('没有账号开启这一项，先在账号设置里打开'))
          onChange()
        },
      },
    })
  }
  return items
}

export interface AccountSettingsProps {
  platform: string
  accountId: string
  /** 原账号名（备注为空时卡面显示它） */
  defaultName: string
  /** 原账号名副行（登录方式/openid 尾号等） */
  origin?: string
  automation?: AutoItem[]
  /** 留底积分（余额型池平台才传；不传不显示这一行） */
  reserve?: { value: number | undefined; onChange: (v: number | undefined) => void }
  /** 设为当前（池平台传 true） */
  showPin?: boolean
  /** 停用状态（缺省走每账号设置存储；WorkBuddy 同步池状态由调用方接管） */
  disabled?: boolean
  onDisabledChange?: (v: boolean) => void
  /** 不传则小窗不显示移除（701 模型选择器账号层） */
  onRemove?: () => void
  removeConfirmText?: string
  /** 任一设置变更后通知父级刷新 */
  onChange: () => void
  /** 小窗内平台设置（分配策略+池默认模型）拉目录/提示用 */
  sessionPwd?: string
  notify?: (msg: string) => void
  /** 661：积分自动化入口精简小窗——删备注名区与平台设置区
   * （分配策略/池默认模型，另含留底/设为当前），只留启用+自动化+今日收益；
   * 675：自动化+今日收益只在积分自动化入口（compact）出现，
   * 账户池入口不传 compact，小窗只留账号/策略设置，不见积分签到 */
  compact?: boolean
}

const RESERVE_PRESETS = [500, 1000, 5000]

function AccountSettingsModal(props: AccountSettingsProps & { onClose: () => void }) {
  const { platform, accountId, defaultName, origin, automation, reserve, showPin, onRemove, onChange, onClose } = props
  const [remark, setRemark] = useState(() => loadRemarkName(platform, accountId) ?? '')
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [confirmItem, setConfirmItem] = useState<AutoItem | null>(null)
  const [runningItem, setRunningItem] = useState<string | null>(null)
  const notifyRun = (e: unknown) => { /* 运行失败由账本记录，窗内不弹 */ void e }
  const [customReserve, setCustomReserve] = useState(
    () => !!reserve?.value && !RESERVE_PRESETS.includes(reserve.value))
  const disabled = props.disabled ?? accountDisabled(platform, accountId)
  const pinned = loadPinnedCurrent(platform) === accountId
  const display = accountDisplayName(platform, accountId, defaultName)
  const remarkRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    const ta = remarkRef.current
    if (ta) { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight}px` }
  }, [remark])

  const saveRemark = () => { saveRemarkName(platform, accountId, remark); onChange() }
  const toggleDisabled = (v: boolean) => {
    if (props.onDisabledChange) props.onDisabledChange(v)
    else setAccountDisabled(platform, accountId, v)
    onChange()
  }

  // 658：小窗 portal 到 .app-shell 直挂——原先嵌在主区里，主区层叠
  // 上下文（液态玻璃层 z1）低于侧边栏 z40，居中窗左半截被侧边栏遮挡；
  // 直挂壳层后 backdrop z90 在侧边栏之上、视口内居中完整显示，主题
  // 变量作用域（.claude-ui 等壳类）不丢。全平台共用此小窗，一处修全。
  const host = document.querySelector('.app-shell') ?? document.body
  return createPortal((
    <div className="acct-modal-backdrop" onClick={onClose}>
      <div className="acct-modal" role="dialog" aria-modal="true"
        aria-label={`${t('账号设置')} · ${display}`} onClick={e => e.stopPropagation()}>
        <div className="acct-set-head">
          <div className="acct-set-head-text">
            <div className="acct-set-title">{t('账号设置')}</div>
            <div className="acct-set-sub">{display}{origin ? ` · ${origin}` : ''}</div>
          </div>
          <button type="button" className="acct-modal-close" aria-label={t('关闭账号设置')} onClick={onClose}>
            <X size={17} />
          </button>
        </div>

        <div className="acct-top-grid">
        {!props.compact && (
        <div className="set-row">
          <span className="set-label">{t('备注名')}</span>
          <span className="set-ctl">
            <textarea ref={remarkRef} className="input" rows={1} maxLength={30}
              aria-label={t('备注名')} placeholder={defaultName} value={remark}
              onChange={e => setRemark(e.target.value)} />
            <button type="button" className="btn sm" onClick={saveRemark}>{t('保存')}</button>
          </span>
        </div>
        )}

        {!props.compact && reserve && (
          <div className="set-row">
            <span className="set-label">{t('留底积分')}</span>
            <span className="set-ctl">
              <select className="input" aria-label={t('留底积分')}
                value={customReserve ? 'custom' : String(reserve.value ?? '')}
                onChange={e => {
                  if (e.target.value === 'custom') { setCustomReserve(true); return }
                  setCustomReserve(false)
                  reserve.onChange(e.target.value ? Number(e.target.value) : undefined)
                  onChange()
                }}>
                <option value="">{t('不限')}</option>
                {RESERVE_PRESETS.map(v => <option key={v} value={v}>{v.toLocaleString()}</option>)}
                <option value="custom">{t('自定义…')}</option>
              </select>
              {customReserve && (
                <input className="input" type="number" min={0} style={{ width: 84 }}
                  aria-label={t('留底积分')} placeholder={t('不限')}
                  defaultValue={reserve.value ?? ''}
                  onBlur={e => {
                    const v = Number(e.target.value)
                    reserve.onChange(v > 0 ? v : undefined)
                    onChange()
                  }} />
              )}
            </span>
          </div>
        )}

        {!props.compact && showPin && (
          <div className="set-row">
            <span className="set-label">{t('当前账号')}</span>
            <span className="set-ctl">
              {pinned ? (<>
                <span className="pinned-note">{t('已固定为当前')}</span>
                <button type="button" className="btn sm"
                  onClick={() => { savePinnedCurrent(platform, null); onChange() }}>{t('取消固定')}</button>
              </>) : (
                <button type="button" className="btn sm"
                  onClick={() => { savePinnedCurrent(platform, accountId); onChange() }}>{t('设为当前')}</button>
              )}
            </span>
          </div>
        )}

        <div className="set-row">
          <span className="set-label">{t('启用')}</span>
          <span className="set-ctl">
            <MiniToggle label={t('启用账号')} checked={!disabled} onChange={v => toggleDisabled(!v)} />
          </span>
        </div>
        </div>

        {!props.compact && (POOL_CATALOG_PLATFORMS as string[]).includes(platform) && (
          <div className="auto-section">
            <div className="auto-section-title">{t('本账号设置')}</div>
            <div className="acct-top-grid">
              <div className="set-row">
                <span className="set-label">{t('分配策略')}</span>
                <span className="set-ctl">
                  <select className="input" aria-label={t('分配策略')}
                    value={loadStrategyOverride(platform, accountId) ?? ''}
                    onChange={e => {
                      const v = e.target.value as PoolStrategy | ''
                      saveStrategyOverride(platform, v || null, accountId)
                      props.notify?.(v
                        ? t('本账号策略：{label}', { label: POOL_STRATEGIES.find(x => x.id === v)?.label ?? v })
                        : t('已恢复继承全局策略'))
                      onChange()
                    }}>
                    <option value="">{t('继承全局（{label}）', {
                      label: POOL_STRATEGIES.find(x => x.id === loadPoolStrategy())?.label ?? '',
                    })}</option>
                    {POOL_STRATEGIES.map(x => <option key={x.id} value={x.id}>{t(x.label)}</option>)}
                  </select>
                </span>
              </div>
              <div className="set-row">
                <span className="set-label">{t(['workbuddy', 'marvis', 'autoclaw', 'doubao'].includes(platform) ? '池默认模型' : '默认模型')}</span>
                <span className="set-ctl">
                  <PoolDefaultModelSelect platform={platform as PoolCatalogPlatform} accountId={accountId} sessionPwd={props.sessionPwd} />
                </span>
              </div>
            </div>
          </div>
        )}

        {props.compact && !!automation?.length && (
          <div className="auto-section">
            <div className="auto-section-title">{t('自动化')}</div>
            <div className="auto-grid">
              {automation.map(it => (
                <div key={it.id} className="auto-card">
                    <span className="auto-card-name">{it.name}{it.desc ? <span style={{ display: 'block', fontSize: 11, color: 'var(--text-3)', fontWeight: 400, marginTop: 2 }}>{it.desc}</span> : null}</span>
                    <MiniToggle label={it.name} checked={it.on} onChange={v => {
                      if (v && it.needsConfirm) { setConfirmItem(it); return }
                      it.onToggle(v)
                    }} />
                  {it.schedule && (<>
                      <select className="input auto-hour" aria-label={t('{name}时点', { name: it.name })}
                        value={it.schedule.hours[0]}
                        onChange={e => {
                          const h = Number(e.target.value)
                          it.schedule!.onHours(it.id === 'travel' ? [h, it.schedule!.hours[1] ?? 21] : [h])
                        }}>
                        {Array.from({ length: 24 }, (_, h) => (
                          <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>
                        ))}
                      </select>
                      <button type="button" className="btn sm" disabled={runningItem !== null}
                        onClick={() => {
                          setRunningItem(it.id)
                          void it.schedule!.onRun().catch(e => notifyRun(e)).finally(() => setRunningItem(null))
                        }}>
                        {runningItem === it.id ? <Loader2 size={13} className="spin" /> : <Play size={13} />} {t('立即运行')}
                      </button>
                  </>)}
                </div>
              ))}
            </div>
          </div>
        )}
        {props.compact && confirmItem && (
          <div className="acct-confirm">
            {confirmItem.confirmText}
            <div className="row">
              <button type="button" className="btn sm primary"
                onClick={() => { confirmItem.onConfirm?.(); setConfirmItem(null) }}>{t('确认开启')}</button>
              <button type="button" className="btn sm ghost" onClick={() => setConfirmItem(null)}>{t('取消')}</button>
            </div>
          </div>
        )}

        {props.compact && (() => {
          const ledger = readPointsLedger().entries.filter(e =>
            e.platform === platform && (e.account === defaultName || e.account === display))
          const last = readLastCheckinRun()
          const sign = checkinRunIsToday(last)
            ? (last?.items.filter(i => i.label.includes(defaultName) || i.label.includes(display)) ?? [])
            : []
          const cards = [
            ...ledger.map(e => ({ name: e.action, date: shanghaiDayKey(e.at).slice(5), amount: e.ok ? (e.points ? `+${e.points}` : e.message) : t('失败'), pos: !!e.points })),
            ...sign.map(i => ({ name: t('每日签到'), date: shanghaiDayKey(last?.at).slice(5), amount: i.message, pos: i.outcome === 'claimed' || i.outcome === 'already' })),
          ]
          // 695：今日收益含签到 points（WorkBuddy 100/账号），不只四项任务账本
          const total = ledger.reduce((a, e) => a + (e.ok ? e.points : 0), 0)
            + sign.reduce((a, i) => a + (i.points ?? 0), 0)
          return (
            <div className="auto-section">
              <div className="auto-section-title">{t('今日收益')}{total > 0 ? ` · +${total}` : ''}</div>
              {cards.length ? (
                <div className="earn-strip">
                  {cards.map((c, i) => (
                    <div key={i} className={`earn-card${c.pos ? ' pos' : ''}`}>
                      <div className="earn-head"><span className="earn-name">{c.name}</span><span className="earn-date">{c.date}</span></div>
                      <div className="earn-amount">{c.amount}</div>
                    </div>
                  ))}
                </div>
              ) : <div className="earn-empty">{t('今天还没有收益记录')}</div>}
            </div>
          )
        })()}

        {onRemove && (
        <div className="set-row">
          <span className="set-label" />
          <span className="set-ctl">
            <button type="button" className="btn sm danger" onClick={() => setConfirmRemove(true)}>
              {t('移除账号')}
            </button>
          </span>
        </div>)}
        {confirmRemove && (
          <div className="acct-confirm">
            {props.removeConfirmText ?? t('移除「{name}」？只从魔方移除，不影响平台账号本身。', { name: display })}
            <div className="row">
              <button type="button" className="btn sm danger" onClick={() => {
                clearAccountSetting(platform, accountId)
                if (loadPinnedCurrent(platform) === accountId) savePinnedCurrent(platform, null)
                onRemove?.()
                onClose()
              }}>{t('确认移除')}</button>
              <button type="button" className="btn sm ghost" onClick={() => setConfirmRemove(false)}>{t('取消')}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  ), host)
}

export type AccountStatusKind = 'use' | 'ok' | 'warn' | 'off' | 'idle'

/** 全平台统一账号卡：备注优先、文字完整不截断、状态一行、操作清爽 */
export function AccountCard(props: AccountSettingsProps & {
  avatar: string
  avatarColor: string
  status: string
  statusKind?: AccountStatusKind
  current?: boolean
  quota?: ReactNode
  resetLine?: ReactNode
  signLine?: ReactNode
  signBad?: boolean
  signIdle?: boolean
  /** 卡面主操作（签到/刷新额度/重新登录等），账号设置按钮自动在前 */
  actions?: ReactNode
  extra?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const disabled = props.disabled ?? accountDisabled(props.platform, props.accountId)
  const display = accountDisplayName(props.platform, props.accountId, props.defaultName)
  return (
    <article className={`acct-card${props.current && !disabled ? ' current' : ''}${disabled ? ' off' : ''}`}>
      <div className="acct-top">
        <div className="acct-avatar" style={{ background: props.avatarColor }}>{props.avatar}</div>
        <div className="acct-names">
          <div className="acct-remark">{display}</div>
          {props.origin && <div className="acct-origin">{props.origin}</div>}
        </div>
        <span className={`acct-status ${disabled ? 'off' : props.statusKind ?? 'idle'}`}>
          {disabled ? t('已停用') : props.status}
        </span>
      </div>
      {props.quota && <div className="acct-quota">{props.quota}</div>}
      {props.resetLine && <div className="acct-reset">{props.resetLine}</div>}
      {props.signLine && (
        <div className={`acct-signline${props.signBad ? ' bad' : props.signIdle ? ' idle' : ''}`}>
          <span className="sdot" />{props.signLine}
        </div>
      )}
      {props.extra}
      <div className="acct-actions">
        <button type="button" className="btn sm expand-btn" aria-haspopup="dialog" aria-expanded={open}
          onClick={() => setOpen(true)}>
          {t('账号设置')}
        </button>
        {props.actions}
      </div>
      {open && <AccountSettingsModal {...props} onClose={() => setOpen(false)} />}
    </article>
  )
}
