// v0.1.715 DUP-04 大文件拆分：用量视图。
// 原 App.tsx 对应段落整块移入，逻辑与 JSX 原样保留，行为不变。
import { useEffect, useMemo, useState } from 'react'
import { t, locale } from '../../core/i18n'
import { CalendarCheck2, BarChart3, Plus, Trash2, Wallet, TrendingUp, Download } from 'lucide-react'
import { AppState } from '../../core/types'
import { PROVIDER_MAP } from '../../data/providers'
import { type PriceChange } from '../../core/priceWatch'
import { rankProvidersByValue, rankModelsByValue } from '../../core/valueRank'
import { summarizeSubscriptions } from '../../core/subscriptions'
import { summarizeByProject } from '../../core/projectStats'
import { forecastMonthSpend } from '../../core/spendForecast'
import { saveExportFile } from '../../core/saveFile'
import { monthlySpendByPlatform, DEFAULT_UNIT_PRICES, OFFICIAL_PRICES_AS_OF, officialUnitPrice, priceDrifted } from '../../core/value'
import { todayISO } from '../../core/store'
import { parseUsageCsv, type UsageEventInput } from '../../core/csv'
import { UNIT_LABEL, StatCard, Pager, SelectionBar, GlobalRefreshButton } from './shared'

export function UsageView({ state, notify, onBudget, onAddUsage, onImport, onPriceChange, onDeleteUsage, onProviderBudget, onAccountBudget, onOpenReport, priceAlerts, priceCheckedAt, checkingPrices, onCheckPrices, onAckPriceAlerts, onRefresh, refreshing }: {
  state: AppState; notify: (m: string, kind?: 'ok' | 'err') => void; onBudget: (v: number) => void;
  onAddUsage: () => void;
  onDeleteUsage: (ids: string[]) => void;
  onImport: (events: UsageEventInput[]) => void
  onPriceChange: (providerId: string, price: number) => void
  onProviderBudget: (providerId: string, v: number) => void
  onAccountBudget: (accountId: string, v: number) => void
  onOpenReport: () => void
  priceAlerts: PriceChange[]; priceCheckedAt: string | null; checkingPrices: boolean
  onCheckPrices: () => void; onAckPriceAlerts: () => void
  onRefresh: () => void; refreshing: boolean
}) {
  const [selectedUsage, setSelectedUsage] = useState<Set<string>>(new Set())
  const [rankTab, setRankTab] = useState<'provider' | 'model'>('provider')
  const month = todayISO().slice(0, 7)
  const monthEvents = state.usage.filter(u => u.date.startsWith(month))
  const [usagePage, setUsagePage] = useState(1)
  const USAGE_PAGE_SIZE = 3
  useEffect(() => { setUsagePage(1) }, [monthEvents.length])
  const usageCur = Math.min(usagePage, Math.max(1, Math.ceil(monthEvents.length / USAGE_PAGE_SIZE)))
  const pagedUsage = monthEvents.slice().reverse().slice((usageCur - 1) * USAGE_PAGE_SIZE, usageCur * USAGE_PAGE_SIZE)
  const totalCost = monthEvents.reduce((s, u) => s + u.estimatedCost, 0)
  const totalIn = monthEvents.reduce((s, u) => s + u.inputTokens, 0)
  const totalOut = monthEvents.reduce((s, u) => s + u.outputTokens, 0)
  const budget = state.settings.monthlyBudget
  const budgetPct = budget > 0 ? Math.min(100, Math.round(totalCost / budget * 100)) : 0

  const byDay = useMemo(() => {
    const map: Record<string, number> = {}
    monthEvents.forEach(u => { map[u.date] = (map[u.date] ?? 0) + u.estimatedCost })
    return Object.entries(map).sort((a, b) => a[0].localeCompare(b[0])).slice(-14)
  }, [monthEvents])

  const maxDay = Math.max(...byDay.map(d => d[1]), 0.01)
  const spendByPlatform = monthlySpendByPlatform(state, month)
  const ownedProviders = Array.from(new Set(state.accounts.map(a => a.providerId)))
  const prices = state.settings.unitPrices ?? {}
  const effectivePrices = { ...DEFAULT_UNIT_PRICES, ...prices }
  const rankRows = rankTab === 'provider' ? rankProvidersByValue(state) : rankModelsByValue(state)
  const subSummary = summarizeSubscriptions(state)
  const projectRows = summarizeByProject(state, month)
  const spendFc = forecastMonthSpend(state)

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 10 }}>
        <GlobalRefreshButton refreshing={refreshing} onRefresh={onRefresh} />
      </div>
      <div className="stats-grid">
        <StatCard icon={<Wallet size={17} />} color="blue" label="本月费用" value={`¥${totalCost.toFixed(2)}`} hint="本地估算" />
        <StatCard icon={<BarChart3 size={17} />} color="green" label="本月 Tokens" value={(totalIn + totalOut).toLocaleString()} hint={t('输入 {input} · 输出 {output}', { input: totalIn.toLocaleString(), output: totalOut.toLocaleString() })} />
        <StatCard icon={<TrendingUp size={17} />} color="amber" label="预算使用" value={`${budgetPct}%`} hint={t('预算 ¥{budget}', { budget: budget.toFixed(0) })} />
        <StatCard icon={<CalendarCheck2 size={17} />} color="blue" label="记录天数" value={String(new Set(monthEvents.map(u => u.date)).size)} hint="本月已记录" />
      </div>

      <div className="split">
        <div className="panel" style={{ padding: 18 }}>
          <div className="section-head" style={{ marginTop: 0 }}><h2>{t('费用趋势')} <span className="hint">{t('近 14 天')}</span></h2></div>
          {byDay.length === 0 ? <div style={{ color: 'var(--text-3)', fontSize: 13, padding: '20px 0' }}>{t('暂无数据')}</div> : (
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: 130, paddingTop: 10 }}>
              {byDay.map(([date, cost]) => (
                <div key={date} style={{ flex: 1, textAlign: 'center' }} title={`${date}: ¥${cost.toFixed(2)}`}>
                  <div style={{ background: 'var(--primary)', borderRadius: '4px 4px 0 0', height: `${Math.max(4, cost / maxDay * 96)}px`, marginBottom: 5 }} />
                  <div style={{ fontSize: 9, color: 'var(--text-3)' }}>{date.slice(8)}</div>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="panel" style={{ padding: 18 }}>
          <div className="section-head" style={{ marginTop: 0 }}><h2>{t('预算设置')}</h2></div>
          <div className="field">
            <label>{t('每月预算（元）')}</label>
            <input className="input" type="number" min="0" step="10" defaultValue={budget}
                   onBlur={e => { const v = Number(e.target.value); if (!isNaN(v) && v >= 0) { onBudget(v); notify('预算已更新') } }} />
          </div>
          <div className="progress" style={{ height: 8 }}><div style={{ width: `${budgetPct}%`, background: budgetPct >= 90 ? 'var(--red)' : 'var(--primary)' }} /></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--text-3)', marginTop: 6 }}>
            <span>{t('已用 ¥{used}', { used: totalCost.toFixed(2) })}</span><span>{t('预算 ¥{budget}', { budget: budget.toFixed(0) })}</span>
          </div>
          <button className="btn sm" style={{ marginTop: 12 }} onClick={onOpenReport}>{t('查看月度报告 →')}</button>
        </div>
      </div>

      <div className="section-head"><h2>{t('按平台消费结构')} <span className="hint">{t('本月')}</span></h2></div>
      <div className="panel" style={{ padding: 18 }}>
        {spendByPlatform.length === 0 ? (
          <div style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('暂无消费数据')}</div>
        ) : spendByPlatform.map(p => (
          <div key={p.providerId} style={{ marginBottom: 13 }}>
            <div className="row between" style={{ fontSize: 12.5, marginBottom: 6 }}>
              <span style={{ fontWeight: 500 }}>{p.name}</span>
              <span style={{ color: 'var(--text-2)' }}>¥{p.cost.toFixed(2)} · {(p.share * 100).toFixed(0)}%</span>
            </div>
            <div className="progress"><div style={{ width: `${Math.max(2, p.share * 100)}%`, background: 'var(--primary)' }} /></div>
          </div>
        ))}
      </div>

      <div className="section-head"><h2>{t('分平台预算')} <span className="hint">{t('本月 · 留空或 0 表示不限；超 90% 会提醒')}</span></h2></div>
      <div className="panel" style={{ padding: 18 }}>
        {ownedProviders.length === 0 ? (
          <div style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('添加账户后可为各平台单独设置月预算')}</div>
        ) : Array.from(new Set([...ownedProviders, ...Object.keys(state.settings.providerBudgets ?? {})])).map(pid => {
          const spend = spendByPlatform.find(p => p.providerId === pid)?.cost ?? 0
          const pb = state.settings.providerBudgets?.[pid] ?? 0
          const pct = pb > 0 ? Math.min(100, Math.round(spend / pb * 100)) : 0
          return (
            <div className="settings-row" key={pid}>
              <span style={{ fontSize: 13 }}>{PROVIDER_MAP[pid]?.shortName ?? pid}
                <span style={{ color: 'var(--text-3)', fontSize: 11.5, marginLeft: 8 }}>{t('本月已花 ¥{spend}{pct}', { spend: spend.toFixed(2), pct: pb > 0 ? ` · ${pct}%` : '' })}</span>
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {pb > 0 && <span className="progress" style={{ width: 90 }}><span style={{ display: 'block', height: '100%', width: `${pct}%`, background: pct >= 100 ? 'var(--red)' : pct >= 90 ? 'var(--amber)' : 'var(--primary)' }} /></span>}
                <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{t('预算 ¥')}</span>
                <input className="input" type="number" min="0" step="10" style={{ width: 96 }}
                  defaultValue={pb || ''}
                  placeholder={t('不限')}
                  key={`${pid}-${pb}`}
                  onBlur={e => { const v = Number(e.target.value); if (!isNaN(v) && v >= 0 && v !== pb) { onProviderBudget(pid, v); notify(v > 0 ? '分平台预算已更新' : '已取消该平台预算') } }} />
              </span>
            </div>
          )
        })}
      </div>

      <div className="section-head"><h2>{t('分账户预算')} <span className="hint">{t('本月 · 给单个 Key/账户单独设上限；留空或 0 表示不限，超 90% 会提醒')}</span></h2></div>
      <div className="panel" style={{ padding: 18 }}>
        {state.accounts.length === 0 ? (
          <div style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('添加账户后可为单个账户单独设置月预算')}</div>
        ) : state.accounts
          .filter(a => (state.settings.accountBudgets?.[a.id] ?? 0) > 0 || monthEvents.some(u => u.accountId === a.id))
          .map(a => {
            const spend = monthEvents.filter(u => u.accountId === a.id).reduce((s, u) => s + u.estimatedCost, 0)
            const ab = state.settings.accountBudgets?.[a.id] ?? 0
            const pct = ab > 0 ? Math.min(100, Math.round(spend / ab * 100)) : 0
            return (
              <div className="settings-row" key={a.id}>
                <span style={{ fontSize: 13 }}>{a.label || PROVIDER_MAP[a.providerId]?.shortName || a.providerId}
                  <span style={{ color: 'var(--text-3)', fontSize: 11.5, marginLeft: 8 }}>{t('{platform} · 本月已花 ¥{spend}{pct}', { platform: PROVIDER_MAP[a.providerId]?.shortName ?? a.providerId, spend: spend.toFixed(2), pct: ab > 0 ? ` · ${pct}%` : '' })}</span>
                </span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {ab > 0 && <span className="progress" style={{ width: 90 }}><span style={{ display: 'block', height: '100%', width: `${pct}%`, background: pct >= 100 ? 'var(--red)' : pct >= 90 ? 'var(--amber)' : 'var(--primary)' }} /></span>}
                  <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{t('预算 ¥')}</span>
                  <input className="input" type="number" min="0" step="10" style={{ width: 96 }}
                    defaultValue={ab || ''}
                    placeholder={t('不限')}
                    key={`${a.id}-${ab}`}
                    onBlur={e => { const v = Number(e.target.value); if (!isNaN(v) && v >= 0 && v !== ab) { onAccountBudget(a.id, v); notify(v > 0 ? '分账户预算已更新' : '已取消该账户预算') } }} />
                </span>
              </div>
            )
          })}
        {state.accounts.length > 0 && state.accounts.every(a => (state.settings.accountBudgets?.[a.id] ?? 0) <= 0 && !monthEvents.some(u => u.accountId === a.id)) && (
          <div style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('本月暂无消费的账户不显示；给账户所在行填预算即可单独管控')}</div>
        )}
      </div>

      <div className="section-head"><h2>{t('订阅续费')} <span className="hint">{t('订阅制账户的固定支出与下次续费日 · 在 API Key 管理里编辑账户填写订阅信息')}</span></h2></div>
      <div className="panel" style={{ padding: 18 }}>
        {subSummary.rows.length === 0
          ? <div style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('暂无订阅账户。订阅制账户（如包月/包年套餐）在 API Key 管理里编辑该账户，勾选「这是订阅制账户」并填价格、周期和下次续费日，就会汇总到这里。')}</div>
          : <>
            {subSummary.rows.map(r => (
              <div key={r.accountId} className="row between" style={{ padding: '7px 0', borderBottom: '1px solid var(--border)' }}>
                <span style={{ fontSize: 13.5 }}>{r.label} <span className="hint">{r.platform}</span></span>
                <span style={{ fontSize: 13.5 }}>{t('¥{price} / {cycle} · 下次续费 {date}', { price: r.price.toFixed(2), cycle: r.cycle === 'monthly' ? t('月') : t('年'), date: r.nextRenewAt })} <b style={{ color: r.daysLeft <= 7 ? 'var(--red)' : r.daysLeft <= 30 ? 'var(--amber, #d97706)' : 'var(--text-3)' }}>{r.daysLeft === 0 ? t('今天') : t('{days} 天后', { days: r.daysLeft })}</b></span>
              </div>
            ))}
            <div className="row between" style={{ paddingTop: 10 }}>
              <span style={{ fontSize: 13, color: 'var(--text-2)' }}>{t('每月固定支出合计（年付按月摊销）')}</span>
              <b>¥{subSummary.monthlyTotal.toFixed(2)}</b>
            </div>
          </>}
      </div>

      <div className="section-head"><h2>{t('性价比榜')} <span className="hint">{t('按你的实际用量统计 · ¥/百万 token，越低越划算（样本需 ≥1 万 token）')}</span></h2>
        <div className="row" style={{ gap: 6 }}>
          <button className={`btn sm ${rankTab === 'provider' ? 'primary' : 'ghost'}`} onClick={() => setRankTab('provider')}>{t('按平台')}</button>
          <button className={`btn sm ${rankTab === 'model' ? 'primary' : 'ghost'}`} onClick={() => setRankTab('model')}>{t('按模型')}</button>
        </div>
      </div>
      <div className="panel" style={{ padding: 18 }}>
        {rankRows.length === 0
          ? <div style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('暂无足够样本：某个{kind}的累计用量达到 1 万 token 后会出现在这里。', { kind: rankTab === 'provider' ? t('平台') : t('模型') })}</div>
          : rankRows.slice(0, 10).map((r, i) => (
            <div key={r.key} className="row between" style={{ padding: '7px 0', borderBottom: '1px solid var(--border)' }}>
              <span style={{ fontSize: 13.5 }}>{i + 1}. {r.name}</span>
              <span style={{ fontSize: 13.5 }}><b>¥{r.perMillion.toFixed(2)}</b> {t('/ 百万 token')} <span className="hint">{t('共 {tokens} 万 token · 花 ¥{cost}', { tokens: (r.tokens / 10000).toFixed(1), cost: r.cost.toFixed(2) })}</span></span>
            </div>
          ))}
      </div>

      <div className="section-head"><h2>{t('本月消费预测')} <span className="hint">{t('按本月日均速度推算到月底，提前看会不会超预算')}</span></h2></div>
      <div className="panel" style={{ padding: 18 }}>
        {spendFc.spent <= 0
          ? <div style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('本月暂无消费记录。')}</div>
          : <div style={{ fontSize: 13.5, lineHeight: 1.9 }}>
              {t('本月已过 {elapsed}/{total} 天 · 已花', { elapsed: spendFc.daysElapsed, total: spendFc.daysInMonth })} <b>¥{spendFc.spent.toFixed(2)}</b> {t('· 日均 ¥{avg}', { avg: spendFc.dailyAvg.toFixed(2) })}<br />
              {t('按当前速度，月底预计总消费')} <b style={{ fontSize: 15 }}>¥{spendFc.projected.toFixed(2)}</b>
              {state.settings.monthlyBudget > 0 && (
                <> {t('· 月预算 ¥{budget} ——', { budget: state.settings.monthlyBudget.toFixed(0) })} {spendFc.projected > state.settings.monthlyBudget
                  ? <b style={{ color: 'var(--red)' }}>{t('预计超支 ¥{over}，注意控制', { over: (spendFc.projected - state.settings.monthlyBudget).toFixed(2) })}</b>
                  : <span style={{ color: '#16a34a' }}>{t('在预算内（预计用 {pct}%）', { pct: (spendFc.projected / state.settings.monthlyBudget * 100).toFixed(0) })}</span>}</>
              )}
            </div>}
      </div>

      <div className="section-head"><h2>{t('按项目汇总')} <span className="hint">{t('给用量记录打项目标签后，这里看每个项目花了多少 · 添加用量记录时填写「项目标签」')}</span></h2></div>
      <div className="panel" style={{ padding: 18 }}>
        {projectRows.length === 0
          ? <div style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('暂无用量记录。')}</div>
          : projectRows.map(r => (
            <div key={r.project} className="row between" style={{ padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
              <span style={{ fontSize: 13.5 }}>{r.project} <span className="hint">{t('{count} 笔', { count: r.count })}</span></span>
              <span style={{ fontSize: 13 }}>{t('本月 ¥{month} · 累计', { month: r.monthCost.toFixed(2) })} <b>¥{r.totalCost.toFixed(2)}</b> {t('· {tokens} 万 token', { tokens: (r.tokens / 10000).toFixed(1) })}</span>
            </div>
          ))}
      </div>

      <div className="section-head"><h2>{t('价格动态')} <span className="hint">{t('官方参考单价变动订阅 · 每 6 小时自动检查')}</span></h2></div>
      <div className="panel" style={{ padding: 18 }}>
        <div className="row between" style={{ marginBottom: priceAlerts.length ? 10 : 6 }}>
          <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
            {priceCheckedAt
              ? t('上次检查：{time}', { time: new Date(priceCheckedAt).toLocaleString(locale(), { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) })
              : t('尚未检查')} {t('· 平台调价时自动记录，涉及你账户的变动会弹窗提醒')}
          </span>
          <button className="btn sm" disabled={checkingPrices} onClick={onCheckPrices}>{checkingPrices ? t('检查中…') : t('检查更新')}</button>
        </div>
        {priceAlerts.length === 0 ? (
          <div style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('暂无价格变动')}</div>
        ) : <>
          {priceAlerts.map((c, i) => (
            <div key={`${c.providerId}-${c.detectedAt}-${i}`} className="settings-row">
              <span style={{ fontSize: 13 }}>{PROVIDER_MAP[c.providerId]?.name ?? c.providerId}
                <span style={{ color: 'var(--text-3)', fontSize: 11.5, marginLeft: 8 }}>{t('{date} 检测到', { date: new Date(c.detectedAt).toLocaleDateString(locale()) })}</span>
              </span>
              <span style={{ fontSize: 12.5, fontWeight: 500, color: c.newPrice > c.oldPrice ? '#dc2626' : '#16a34a' }}>
                {c.newPrice > c.oldPrice ? t('↑ 涨价') : t('↓ 降价')} ¥{c.oldPrice} → ¥{c.newPrice} {t('/ 单位')}
              </span>
            </div>
          ))}
          <div style={{ textAlign: 'right', marginTop: 8 }}>
            <button className="btn sm ghost" onClick={onAckPriceAlerts}>{t('全部知道了')}</button>
          </div>
        </>}
      </div>

      <div className="section-head"><h2>{t('额度单价校准')} <span className="hint">{t('用于资源总估值 · 官方参考价 {asOf}', { asOf: OFFICIAL_PRICES_AS_OF })}</span></h2></div>
      <div className="panel" style={{ padding: 18 }}>
        {ownedProviders.length === 0 ? (
          <div style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('添加账户后可校准对应平台的单价')}</div>
        ) : (<>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
            <button className="btn sm" onClick={() => {
              let changed = 0
              for (const pid of ownedProviders) {
                const off = officialUnitPrice(pid)
                if (off !== undefined && priceDrifted(effectivePrices[pid] ?? DEFAULT_UNIT_PRICES.default, off)) { onPriceChange(pid, off); changed++ }
              }
              notify(changed ? t('已按官方参考价校准 {n} 个平台', { n: changed }) : '所有平台单价已与官方参考价一致')
            }} title={t('把已收录平台的单价一键填为官方参考价（不同模型价格差异较大，仅作估值参考）')}>{t('按官方价自动校准')}</button>
          </div>
          {ownedProviders.map(pid => { const off = officialUnitPrice(pid); const eff = effectivePrices[pid] ?? DEFAULT_UNIT_PRICES.default; const drift = priceDrifted(eff, off); return (
          <div className="settings-row" key={pid}>
            <span style={{ fontSize: 13 }}>{PROVIDER_MAP[pid]?.shortName ?? pid}</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {drift && <span style={{ fontSize: 11.5, color: 'var(--amber, #d97706)' }}>{t('官方参考 ¥{price}', { price: off ?? 0 })}</span>}
              {drift && <button className="btn sm ghost" onClick={() => onPriceChange(pid, off!)}>{t('采用')}</button>}
              <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{t('元 / {unit}', { unit: t(UNIT_LABEL[state.quotas.find(q => q.accountId === state.accounts.find(a => a.providerId === pid)?.id)?.unit ?? 'credit']) })}</span>
              <input className="input" type="number" min="0" step="0.0001"
                value={eff}
                onChange={e => onPriceChange(pid, Math.max(0, Number(e.target.value)))}
                style={{ width: 100 }} />
            </span>
          </div> ) })}
        </>)}
      </div>

      <div className="section-head"><h2>{t('用量记录')} <span className="hint">{t('{n} 条', { n: monthEvents.length })}</span></h2></div>
      <SelectionBar
        selectedCount={selectedUsage.size} totalOnPage={pagedUsage.length}
        allSelected={pagedUsage.length > 0 && pagedUsage.every(u => selectedUsage.has(u.id))}
        onToggleAll={() => {
          const next = new Set(selectedUsage)
          const allOn = pagedUsage.every(u => next.has(u.id))
          if (allOn) pagedUsage.forEach(u => next.delete(u.id)); else pagedUsage.forEach(u => next.add(u.id))
          setSelectedUsage(next)
        }}
        onClear={() => setSelectedUsage(new Set())}
        actions={<button className="btn sm danger" onClick={() => {
          onDeleteUsage(Array.from(selectedUsage)); notify(t('已删除 {n} 条记录', { n: selectedUsage.size })); setSelectedUsage(new Set())
        }}><Trash2 size={13} /> {t('批量删除')}</button>}
      />
      <div className="panel">
        <table>
          <thead><tr>
            <th style={{ width: 32 }}><input type="checkbox" title={t('全选本页')}
              checked={pagedUsage.length > 0 && pagedUsage.every(u => selectedUsage.has(u.id))}
              onChange={e => {
                const next = new Set(selectedUsage)
                if (e.target.checked) pagedUsage.forEach(u => next.add(u.id)); else pagedUsage.forEach(u => next.delete(u.id))
                setSelectedUsage(next)
              }} /></th>
            <th>{t('日期')}</th><th>{t('账户')}</th><th>{t('模型')}</th><th>{t('输入 Tokens')}</th><th>{t('输出 Tokens')}</th><th>{t('估算费用')}</th>
          </tr></thead>
          <tbody>
            {monthEvents.length === 0 ? <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-3)', padding: 30 }}>{t('暂无记录')}</td></tr> :
              pagedUsage.map(u => {
                const acc = state.accounts.find(a => a.id === u.accountId)
                return (
                  <tr key={u.id}>
                    <td><input type="checkbox" checked={selectedUsage.has(u.id)} onChange={e => {
                      const next = new Set(selectedUsage)
                      if (e.target.checked) next.add(u.id); else next.delete(u.id)
                      setSelectedUsage(next)
                    }} /></td>
                    <td className="mono">{u.date}</td>
                    <td>{acc?.label ?? '—'}</td>
                    <td className="mono">{u.model ?? '—'}</td>
                    <td className="mono">{u.inputTokens.toLocaleString()}</td>
                    <td className="mono">{u.outputTokens.toLocaleString()}</td>
                    <td>¥{u.estimatedCost.toFixed(3)}</td>
                  </tr>
                )
              })}
          </tbody>
        </table>
      </div>
      <Pager total={monthEvents.length} page={usagePage} pageSize={USAGE_PAGE_SIZE} onChange={setUsagePage} />
      <div style={{ marginTop: 14, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className="btn sm" onClick={onAddUsage}><Plus size={13} /> {t('手动添加记录')}</button>
        <label className="btn sm" style={{ cursor: 'pointer' }}>
          <Download size={13} style={{ transform: 'rotate(180deg)' }} /> {t('导入 CSV')}
          <input type="file" accept=".csv,text/csv" style={{ display: 'none' }} onChange={(e) => {
            const file = e.target.files?.[0]
            if (!file) return
            const reader = new FileReader()
            reader.onload = () => {
              try {
                const events = parseUsageCsv(String(reader.result), state.accounts)
                if (events.length === 0) { notify(t('未解析到有效记录，请检查 CSV 格式')); return }
                onImport(events)
              } catch (err: any) { notify(err.message ?? 'CSV 解析失败') }
            }
            reader.readAsText(file)
            e.target.value = ''
          }} />
        </label>
        <button className="btn sm ghost" onClick={async () => {
          const csv = 'date,account,inputTokens,outputTokens,cost,model\n2026-01-01,我的账户,1000,500,0.15,gpt-4o\n'
          const r = await saveExportFile('usage-template.csv', '\ufeff' + csv)
          if (r.cancelled) return
          notify(r.ok ? t('模板已保存到：{where}', { where: r.where ?? '' }) : t('导出失败：{err}', { err: r.error ?? t('未知错误') }))
        }}><Download size={13} /> {t('CSV 模板')}</button>
        <span style={{ fontSize: 11.5, color: 'var(--text-3)', alignSelf: 'center' }}>{t('列：date, account, inputTokens, outputTokens, cost, model')}</span>
      </div>
    </>
  )
}

/** 第一步：选择要添加的平台 */
/** 本地模型独立添加页：路径为 Key，网关端口由本机实时探测（只读不可改） */
