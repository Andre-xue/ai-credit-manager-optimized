// v0.1.715 DUP-04 大文件拆分：额度看板视图。
// 原 App.tsx 对应段落整块移入，逻辑与 JSX 原样保留，行为不变。
import { useEffect, useState } from 'react'
import { t } from '../../core/i18n'
import { Plus, Trash2, RefreshCw, Wallet, Clock, TrendingUp, X, Search, SlidersHorizontal } from 'lucide-react'
import { AccountView } from '../../core/types'
import { HoldToConfirm } from '../HoldToConfirm'
import { forecastText } from '../../core/forecast'
import { useOverlayRegistration } from '../../core/navBack'
import { UNIT_LABEL, MODE_LABEL, ProviderLogo, OutLink, Pager, SelectionBar } from './shared'

export function DashboardView({ views, onAdd, onRemove, onRemoveMany, onEditQuota, notify, onRefresh, refreshing, isPhone }: {
  views: AccountView[]; onAdd: () => void; onRemove: (id: string) => void; onRemoveMany: (ids: string[]) => void; onEditQuota: (id: string) => void;
  notify: (m: string, kind?: 'ok' | 'err') => void; onRefresh: () => void; refreshing: boolean; isPhone?: boolean
}) {
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const PAGE_SIZE = 6
  // 筛选机制（v0.1.241）：搜索名称/平台、按额度状态、按分组、排序
  const [query, setQuery] = useState('')
  const [dashSearchOpen, setDashSearchOpen] = useState(false)
  const [statusF, setStatusF] = useState<'all' | 'has' | 'none' | 'low'>('all')
  const [groupF, setGroupF] = useState('all')
  const [sortBy, setSortBy] = useState<'default' | 'remainDesc' | 'remainAsc' | 'percentDesc' | 'name'>('default')
  const dashGroups = Array.from(new Set(views.map(v => v.account.group).filter((g): g is string => !!g))).sort()
  const filtering = query.trim() !== '' || statusF !== 'all' || groupF !== 'all'
  // v0.1.566：手机端筛选收进底部上拉面板（形态对齐 549 Key 页筛选面板）；
  // 三项状态与桌面下拉共用同一套（statusF/groupF/sortBy），只是换容器与入口。
  const [filterSheetOpen, setFilterSheetOpen] = useState(false)
  useOverlayRegistration('dash-filter-sheet', !!isPhone && filterSheetOpen, () => setFilterSheetOpen(false))
  const activeFilterCount = (statusF !== 'all' ? 1 : 0) + (groupF !== 'all' ? 1 : 0) + (sortBy !== 'default' ? 1 : 0)
  const resetDashFilters = () => { setQuery(''); setStatusF('all'); setGroupF('all'); setSortBy('default') }
  const filtered = (() => {
    const q = query.trim().toLowerCase()
    const list = views.filter(v => {
      if (q && !`${v.account.label} ${v.provider.name}`.toLowerCase().includes(q)) return false
      if (statusF === 'has' && !v.quota) return false
      if (statusF === 'none' && v.quota) return false
      if (statusF === 'low' && !(v.quota && v.usagePercent >= 70)) return false
      if (groupF === '__none' && v.account.group) return false
      if (groupF !== 'all' && groupF !== '__none' && v.account.group !== groupF) return false
      return true
    })
    const remain = (v: AccountView) => (v.quota ? v.quota.total - v.quota.used : -1)
    switch (sortBy) {
      case 'remainDesc': list.sort((a, b) => remain(b) - remain(a)); break
      case 'remainAsc': list.sort((a, b) => remain(a) - remain(b)); break
      case 'percentDesc': list.sort((a, b) => b.usagePercent - a.usagePercent); break
      case 'name': list.sort((a, b) => a.account.label.localeCompare(b.account.label, 'zh')); break
      default: break
    }
    return list
  })()
  useEffect(() => { setPage(1) }, [views.length, query, statusF, groupF, sortBy])
  const cur = Math.min(page, Math.max(1, Math.ceil(filtered.length / PAGE_SIZE)))
  const pageViews = filtered.slice((cur - 1) * PAGE_SIZE, cur * PAGE_SIZE)
  if (views.length === 0) {
    return (
      <div className="empty me-stack">
        <div className="stat-icon" style={{ background: 'var(--primary-soft)', color: 'var(--primary)', margin: '0 auto' }}><Wallet size={22} /></div>
        <h3 className="me-text-layer">{t('还没有账户')}</h3>
        <p className="me-text-layer">{t('添加一个你自己的 AI 平台账户，开始统一管理积分与额度')}</p>
        <button className="btn primary" onClick={onAdd}><Plus size={15} /> {t('添加第一个账户')}</button>
      </div>
    )
  }
  return (
    <>
      <div className="section-head">
        <h2>{t('账户额度')} <span className="hint">{filtering ? t('{f} / {n} 个账户', { f: filtered.length, n: views.length }) : t('{n} 个账户', { n: views.length })}</span></h2>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {dashSearchOpen ? (
            <label className="dash-search" style={{ width: 220 }}>
              <Search size={14} />
              <input value={query} autoFocus onChange={e => setQuery(e.target.value)} placeholder={t('搜索账户名 / 平台…')}
                onKeyDown={e => { if (e.key === 'Escape') { setQuery(''); setDashSearchOpen(false) } }} />
              <button className="dash-search-clear" onClick={() => { setQuery(''); setDashSearchOpen(false) }} title={t('关闭')} aria-label={t('关闭')}><X size={13} /></button>
            </label>
          ) : (
            <button type="button" className="btn sm dash-head-icon-btn" title={t('搜索账户')} aria-label={t('搜索账户')} onClick={() => setDashSearchOpen(true)}>
              <Search size={15} />{query.trim() && <span className="ai-search-dot" />}
            </button>
          )}
          <button type="button" className="btn sm dash-head-icon-btn" title={t('刷新额度')} aria-label={t('刷新额度')} disabled={refreshing} onClick={onRefresh}>
            <RefreshCw size={15} style={refreshing ? { animation: 'acm-spin 1s linear infinite' } : undefined} />
          </button>
          <button type="button" className="btn sm dash-head-icon-btn" title={t('添加账户')} aria-label={t('添加账户')} onClick={onAdd}><Plus size={15} /></button>
        </div>
      </div>
      {isPhone ? (
        /* v0.1.566 手机形态：筛选区只剩一行——搜索框 + 「筛选」按钮（带生效计数徽标）；
           状态/分组/排序三项收进底部上拉面板。根因记录：原三排原生 select 在手机上
           每排占满整行（区高 160px），且 .select 的 10px 上下内边距叠加固定 34px 高
           在 border-box 下把文字内容盒压到 10px（小于 13.5px 字号行高），安卓 WebView
           按内容盒渲染 select 文字 → 字形被上下挤压变形；桌面 Chromium 忽略该内边距
           故桌面无此象。本版手机端不再渲染这三个 select，根因随之消失。 */
        <div className="dash-filters dash-filters-phone">
          <label className="dash-search dash-search-phone">
            <Search size={14} />
            <input value={query} onChange={e => setQuery(e.target.value)} placeholder={t('搜索账户名 / 平台…')} />
            {query && <button className="dash-search-clear" onClick={() => setQuery('')} title={t('清除搜索')}><X size={13} /></button>}
          </label>
          <button className="btn dash-filter-btn" onClick={() => setFilterSheetOpen(true)}>
            <SlidersHorizontal size={14} /> {t('筛选')}
            {activeFilterCount > 0 && <span className="keys-filter-badge">{activeFilterCount}</span>}
          </button>
        </div>
      ) : (
      <div className="dash-filters">
        <select className="select dash-filter-select" value={statusF} onChange={e => setStatusF(e.target.value as typeof statusF)} title={t('按额度状态筛选')}>
          <option value="all">{t('全部状态')}</option>
          <option value="has">{t('已录入额度')}</option>
          <option value="none">{t('未录入额度')}</option>
          <option value="low">{t('额度告急（已用 ≥70%）')}</option>
        </select>
        <select className="select dash-filter-select" value={groupF} onChange={e => setGroupF(e.target.value)} title={t('按分组筛选')}>
          <option value="all">{t('全部分组')}</option>
          {dashGroups.map(g => <option key={g} value={g}>{g}</option>)}
          <option value="__none">{t('未分组')}</option>
        </select>
        <select className="select dash-filter-select" value={sortBy} onChange={e => setSortBy(e.target.value as typeof sortBy)} title={t('排序方式')}>
          <option value="default">{t('默认排序')}</option>
          <option value="remainDesc">{t('剩余：高 → 低')}</option>
          <option value="remainAsc">{t('剩余：低 → 高')}</option>
          <option value="percentDesc">{t('已用占比：高 → 低')}</option>
          <option value="name">{t('名称 A–Z')}</option>
        </select>
        {filtering && <button className="btn sm ghost" onClick={() => { setQuery(''); setStatusF('all'); setGroupF('all') }}>{t('清除筛选')}</button>}
      </div>
      )}
      {isPhone && filterSheetOpen && (
        <div className="keys-sheet-mask" onClick={() => setFilterSheetOpen(false)}>
          <div className="keys-sheet" role="dialog" aria-label={t('筛选')} onClick={e => e.stopPropagation()}>
            <div className="keys-sheet-grab" />
            <div className="keys-sheet-head">
              <span>{t('筛选')} <span className="keys-sheet-count">{t('{f} / {n} 个账户', { f: filtered.length, n: views.length })}</span></span>
              <button className="icon-btn" onClick={() => setFilterSheetOpen(false)} aria-label={t('关闭')}><X size={16} /></button>
            </div>
            <div className="keys-sheet-group">
              <div className="keys-sheet-label">{t('额度状态')}</div>
              <div className="keys-chip-wrap">
                <button className={`keys-chip${statusF === 'all' ? ' on' : ''}`} onClick={() => setStatusF('all')}>{t('全部状态')}</button>
                <button className={`keys-chip${statusF === 'has' ? ' on' : ''}`} onClick={() => setStatusF('has')}>{t('已录入额度')}</button>
                <button className={`keys-chip${statusF === 'none' ? ' on' : ''}`} onClick={() => setStatusF('none')}>{t('未录入额度')}</button>
                <button className={`keys-chip${statusF === 'low' ? ' on' : ''}`} onClick={() => setStatusF('low')}>{t('额度告急（已用 ≥70%）')}</button>
              </div>
            </div>
            <div className="keys-sheet-group">
              <div className="keys-sheet-label">{t('分组')}</div>
              <div className="keys-chip-wrap">
                <button className={`keys-chip${groupF === 'all' ? ' on' : ''}`} onClick={() => setGroupF('all')}>{t('全部分组')}</button>
                {dashGroups.map(g => (
                  <button key={g} className={`keys-chip${groupF === g ? ' on' : ''}`} onClick={() => setGroupF(g)}>{g}</button>
                ))}
                <button className={`keys-chip${groupF === '__none' ? ' on' : ''}`} onClick={() => setGroupF('__none')}>{t('未分组')}</button>
              </div>
            </div>
            <div className="keys-sheet-group">
              <div className="keys-sheet-label">{t('排序')}</div>
              <div className="keys-chip-wrap">
                <button className={`keys-chip${sortBy === 'default' ? ' on' : ''}`} onClick={() => setSortBy('default')}>{t('默认排序')}</button>
                <button className={`keys-chip${sortBy === 'remainDesc' ? ' on' : ''}`} onClick={() => setSortBy('remainDesc')}>{t('剩余：高 → 低')}</button>
                <button className={`keys-chip${sortBy === 'remainAsc' ? ' on' : ''}`} onClick={() => setSortBy('remainAsc')}>{t('剩余：低 → 高')}</button>
                <button className={`keys-chip${sortBy === 'percentDesc' ? ' on' : ''}`} onClick={() => setSortBy('percentDesc')}>{t('已用占比：高 → 低')}</button>
                <button className={`keys-chip${sortBy === 'name' ? ' on' : ''}`} onClick={() => setSortBy('name')}>{t('名称 A–Z')}</button>
              </div>
            </div>
            <div className="keys-sheet-foot">
              <button className="btn" onClick={resetDashFilters}>{t('重置')}</button>
              <button className="btn primary" onClick={() => setFilterSheetOpen(false)}>{t('完成')}</button>
            </div>
          </div>
        </div>
      )}
      {filtered.length === 0 && (
        <div className="empty" style={{ padding: '28px 0' }}>
          <p>{t('当前筛选下没有账户')}</p>
          <button className="btn sm" onClick={() => { setQuery(''); setStatusF('all'); setGroupF('all') }}>{t('清除筛选')}</button>
        </div>
      )}
      <SelectionBar
        selectedCount={selected.size} totalOnPage={pageViews.length}
        allSelected={pageViews.length > 0 && pageViews.every(v => selected.has(v.account.id))}
        onToggleAll={() => {
          const next = new Set(selected)
          const allOn = pageViews.every(v => next.has(v.account.id))
          if (allOn) pageViews.forEach(v => next.delete(v.account.id)); else pageViews.forEach(v => next.add(v.account.id))
          setSelected(next)
        }}
        onClear={() => setSelected(new Set())}
        actions={<button className="btn sm danger" onClick={() => {
          onRemoveMany(Array.from(selected))
          setSelected(new Set())
        }}><Trash2 size={13} /> {t('批量删除')}</button>}
      />
      <div className="account-grid">
        {pageViews.map((v) => {
          const percent = v.usagePercent
          const color = percent >= 90 ? 'var(--red)' : percent >= 70 ? 'var(--amber)' : 'var(--green)'
          const hasQuota = !!v.quota
          return (
            <div className={`account-card selectable ${selected.has(v.account.id) ? 'selected' : ''}`} key={v.account.id}>
              <input className="item-check" type="checkbox" title={t('选择此账户')}
                checked={selected.has(v.account.id)} onChange={e => {
                  const next = new Set(selected)
                  if (e.target.checked) next.add(v.account.id); else next.delete(v.account.id)
                  setSelected(next)
                }} />
              <div className="ac-head">
                <ProviderLogo provider={v.provider} />
                <div style={{ minWidth: 0 }}>
                  <div className="ac-title">{v.account.label}</div>
                  <div className="ac-mode">
                    <span>{v.provider.name}</span>
                    <span style={{ color: 'var(--border-strong)' }}>·</span>
                    <span>{t(MODE_LABEL[v.account.mode])}</span>
                  </div>
                </div>
                <div className="ac-menu">
                  <div className="dots">
                    <button className="icon-btn" title={t('录入/更新额度')} onClick={() => onEditQuota(v.account.id)}><RefreshCw size={14} /></button>
                    <HoldToConfirm title={t('移除账户')} onConfirm={() => onRemove(v.account.id)} />
                  </div>
                </div>
              </div>
              {hasQuota ? (
                <>
                  <div className="ac-quota">
                    <div className="ac-quota-num">
                      <span className="me-num" key={`q-${v.account.id}-${v.quota!.used}`}>{(v.quota!.total - v.quota!.used).toLocaleString()}</span>
                      <small>{t(UNIT_LABEL[v.quota!.unit])}</small>
                    </div>
                    <div className="ac-quota-label">{t('剩余 / 共 {total}', { total: v.quota!.total.toLocaleString() })}</div>
                  </div>
                  <div className="progress"><div style={{ width: `${Math.max(percent, 2)}%`, background: color }} /></div>
                  <div className="ac-foot">
                    <span className={`tag ${percent >= 90 ? 'red' : percent >= 70 ? 'amber' : 'green'}`}>
                      {t('已用 {percent}%', { percent })}
                    </span>
                    {v.daysUntilReset !== undefined
                      ? <span><Clock size={11} style={{ verticalAlign: '-1px' }} /> {v.daysUntilReset > 0 ? t('{days} 天后重置', { days: v.daysUntilReset }) : t('即将重置')}</span>
                      : <span style={{ color: 'var(--text-3)' }}>{t('更新日期：{date}', { date: v.quota!.capturedAt.slice(0, 10) })}</span>}
                  </div>
                  {v.forecast && v.forecast.level !== 'insufficient' && (
                    <div className={`forecast ${v.forecast.level}`} title={t('依据：{basis} · {samples} 个样本{exhaust}', { basis: v.forecast.basis === 'quota-history' ? t('额度历史') : t('用量记录'), samples: v.forecast.samples, exhaust: v.forecast.exhaustDate ? t(' · 预计 {date}', { date: v.forecast.exhaustDate }) : '' })}>
                      <TrendingUp size={13} />
                      <span>{forecastText(v.forecast)}</span>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div style={{ padding: '10px 0 14px', fontSize: 13, color: 'var(--text-3)' }}>{t('尚未录入额度')}</div>
                  <div className="ac-foot">
                    <button className="btn sm" onClick={() => onEditQuota(v.account.id)}><RefreshCw size={13} /> {t('录入额度')}</button>
                    <OutLink url={v.provider.usageUrl} label={t('官方用量页')} notify={notify} style={{ color: 'var(--primary)' }} />
                  </div>
                </>
              )}
            </div>
          )
        })}
      </div>
      <Pager total={filtered.length} page={page} pageSize={PAGE_SIZE} onChange={setPage} />
    </>
  )
}

/** AI 工具目录：地区 → 签到 → 功能 → 平台 多级筛选 + 使用量排序 + 每页 3 项分页 */
