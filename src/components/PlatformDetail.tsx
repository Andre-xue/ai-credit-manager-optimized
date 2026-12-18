import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { t } from '../core/i18n'

/**
 * 平台详情统一模板（652 定版，656 设置下沉）：一行返回按钮 + 面包屑、
 * 顶部汇总一行、账号卡网格。今日收益只在每账号设置小窗
 * 按账号明细（658 删平台详情底部折叠区，勿再加回）。
 * 两个同款齿轮已删：全模块只剩主页右上角带文字「设置」进统一设置页，
 * 平台页/账号卡不再用齿轮（账号设置点卡上文字按钮弹小窗）。
 */

export function CrumbBar({ backLabel, onBack, crumbs, current }: {
  backLabel: string
  onBack: () => void
  crumbs: { label: string; onClick?: () => void }[]
  current: string
}) {
  return (
    <div className="crumbbar">
      <button type="button" className="back-btn" onClick={onBack}>← {backLabel}</button>
      <nav className="crumb-path" aria-label={t('面包屑')}>
        {crumbs.map((c, i) => (
          <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {c.onClick
              ? <button type="button" onClick={c.onClick}>{c.label}</button>
              : <span>{c.label}</span>}
            <span className="sep">›</span>
          </span>
        ))}
        <span className="cur">{current}</span>
      </nav>
    </div>
  )
}

export function SummaryRow({ title, chips, onRefresh, onAdd, addLabel }: {
  title: string
  chips: string[]
  onRefresh?: () => void
  onAdd?: () => void
  addLabel?: string
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '8px 0 14px' }}>
      <span style={{ fontSize: 24, fontWeight: 800, overflowWrap: 'anywhere' }}>{title}</span>
      {chips.map(c => (
        <span key={c} className="home-pill">{c}</span>
      ))}
      <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
        {onRefresh && <button className="btn sm ghost" title={t('刷新')} aria-label={t('刷新')} onClick={onRefresh}><RefreshCw size={14} /></button>}
        {onAdd && <button className="btn sm" onClick={onAdd}>+ {addLabel ?? t('添加账号')}</button>}
      </span>
    </div>
  )
}

/** 设置行（656）：标签定宽一行，控件占满剩余宽并右对齐；小窗/统一设置页共用 */
export function SettingRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="set-row">
      <span className="set-label">{label}</span>
      <span className="set-ctl">{children}</span>
    </div>
  )
}

/** 统一小开关（果冻形） */
export function MiniToggle({ checked, onChange, label }: {
  checked: boolean
  onChange: (v: boolean) => void
  label?: string
}) {
  return (
    <button
      type="button"
      role="switch" aria-checked={checked} aria-label={label}
      onClick={() => onChange(!checked)}
      style={{
        width: 44, height: 26, borderRadius: 999, border: 'none', cursor: 'pointer', position: 'relative',
        background: checked ? '#22c55e' : 'rgba(120,120,140,.35)', transition: 'background .2s', flexShrink: 0,
      }}
    >
      <span style={{
        position: 'absolute', top: 3, left: checked ? 21 : 3, width: 20, height: 20, borderRadius: '50%',
        background: '#fff', transition: 'left .25s cubic-bezier(.34,1.56,.64,1)',
        boxShadow: '0 1px 4px rgba(0,0,0,.22)',
      }} />
    </button>
  )
}

/**
 * 平台紧凑卡 + 国内/国外分页 + 横滑一排/网格一屏（654，预览
 * zhang-hao-qian-dao-zhu-ye-heng-xiang-pai-bu-yu-lan /
 * ji-fen-zi-dong-hua-zhong-xin-she-ji-yu-lan 定版）：账户池主页与
 * 积分自动化主页共用同一套排布，切换真生效并记住选择；未添加弱化
 * （虚线边 + 灰字 + 图标去色），桌面横滑卡 254px、手机 76% 露下一张，
 * 网格桌面 5 列、手机 2 列一屏看全。
 */

export type PlatformRegion = 'cn' | 'global'
export type PlatformLayout = 'scroll' | 'grid'

const LAYOUT_KEY = 'acm.poolPoints.layout'
export function loadPlatformLayout(): PlatformLayout {
  try { return localStorage.getItem(LAYOUT_KEY) === 'grid' ? 'grid' : 'scroll' } catch { return 'scroll' }
}
export function savePlatformLayout(v: PlatformLayout): void {
  try { localStorage.setItem(LAYOUT_KEY, v) } catch { /* 忽略 */ }
}

export interface CompactPlatformCard {
  key: string
  name: string
  short: string
  color: string
  joined: boolean
  badge: string
  badgeKind?: 'in' | 'out' | 'todo' | 'fail'
  value: string
  unit: string
  chip?: string
  chipKind?: 'todo' | 'fail'
  meta: ReactNode
  foot: ReactNode
  /** 698 账户池主页名称-only 时的异常红点（需重登/冷却） */
  alert?: boolean
  onClick: () => void
}


export function PlatformCardSection({ region, onRegion, counts, joinedCount, layout, onLayout, cards, nameOnly, keepRegion }: {
  region: PlatformRegion
  onRegion: (r: PlatformRegion) => void
  counts: { cn: number; global: number }
  joinedCount: number
  layout: PlatformLayout
  onLayout: (v: PlatformLayout) => void
  cards: CompactPlatformCard[]
  /** 696 积分自动化主页预览定版：只显示平台名称+箭头，无地区胶囊/计数/徽标/收益/账号数/自动状态 */
  nameOnly?: boolean
  /** 698 账户池主页：名称-only 但保留下方国内/国外切换 */
  keepRegion?: boolean
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  const [scrollState, setScrollState] = useState({ left: 0, max: 0, width: 0 })
  const updateScroll = () => {
    const el = rowRef.current
    if (!el) return
    setScrollState({ left: el.scrollLeft, max: el.scrollWidth - el.clientWidth, width: el.clientWidth })
  }
  useEffect(() => { updateScroll() }, [layout, region, cards.length])
  const grid = layout === 'grid'
  const thumbW = scrollState.max > 4 ? Math.max(12, (scrollState.width / (scrollState.width + scrollState.max)) * 100) : 100
  const thumbL = scrollState.max > 4 ? (scrollState.left / scrollState.max) * (100 - thumbW) : 0
  return (
    <div>
      <div className="pp-head">
        {(!nameOnly || keepRegion) && <div className="pp-seg" role="tablist" aria-label="分类">
          <button role="tab" aria-selected={region === 'cn'} className={region === 'cn' ? 'on' : ''} onClick={() => onRegion('cn')}>
            国内<span className="pp-n">{counts.cn}</span>
          </button>
          <button role="tab" aria-selected={region === 'global'} className={region === 'global' ? 'on' : ''} onClick={() => onRegion('global')}>
            国外<span className="pp-n">{counts.global}</span>
          </button>
        </div>}
        {!nameOnly && <span className="pp-meta">{cards.length} 个平台 · <b>已接入 {joinedCount}</b></span>}
        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 8, alignItems: 'center' }}>
          <div className="pp-seg" role="tablist" aria-label="排布方式">
            <button aria-pressed={layout === 'scroll'} className={layout === 'scroll' ? 'on' : ''} onClick={() => onLayout('scroll')}>横滑一排</button>
            <button aria-pressed={layout === 'grid'} className={layout === 'grid' ? 'on' : ''} onClick={() => onLayout('grid')}>网格一屏</button>
          </div>
          {!grid && (
            <span className="pp-arrows">
              <button className="pp-arrow" aria-label="向左滚动" disabled={scrollState.left <= 4}
                onClick={() => rowRef.current?.scrollBy({ left: -500, behavior: 'smooth' })}><ChevronLeft size={16} /></button>
              <button className="pp-arrow" aria-label="向右滚动" disabled={scrollState.left >= scrollState.max - 4}
                onClick={() => rowRef.current?.scrollBy({ left: 500, behavior: 'smooth' })}><ChevronRight size={16} /></button>
            </span>
          )}
        </span>
      </div>
      <div ref={rowRef} className={`pp-row${grid ? ' pp-grid' : ''}`} onScroll={updateScroll}>
        {cards.map(c => (
          <div key={c.key} role="button" tabIndex={0} className={`pp-card${c.joined ? '' : ' unadded'}`}
            onClick={c.onClick}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); c.onClick() } }}>
            {nameOnly ? (
              <span className="pp-top">
                <span className="pp-name">{c.name}</span>
                {c.alert && <span aria-label="异常" style={{ width: 8, height: 8, borderRadius: 999, background: '#dc2626', flexShrink: 0 }} />}
                <ChevronRight size={14} style={{ color: 'var(--text-3)', flexShrink: 0, marginLeft: 'auto' }} />
              </span>
            ) : (<>
            <span className="pp-top">
              <span className="pp-tile" style={{ background: c.color }}>{c.short}</span>
              <span className="pp-name">{c.name}</span>
              <span className={`pp-badge ${c.badgeKind ?? (c.joined ? 'in' : 'out')}`}>{c.badge}</span>
              {c.joined && <ChevronRight size={14} style={{ color: 'var(--text-3)', flexShrink: 0 }} />}
            </span>
            <span className="pp-value">
              <span className="pp-num">{c.value}</span>
              <span className="pp-unit">{c.unit}</span>
              {c.chip && <span className={`pp-chip ${c.chipKind ?? ''}`}>{c.chip}</span>}
            </span>
            <span className="pp-cmeta">{c.meta}</span>
            <span className="pp-foot">{c.foot}</span>
            </>)}
          </div>
        ))}
      </div>
      {!grid && scrollState.max > 4 && (
        <div className="pp-progress"><i style={{ width: `${thumbW}%`, left: `${thumbL}%` }} /></div>
      )}
    </div>
  )
}
