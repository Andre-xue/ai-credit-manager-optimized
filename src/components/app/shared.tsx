// v0.1.715 DUP-04 大文件拆分：共享小件与标签常量（原 App.tsx 顶部类型/标签 + 通用小组件）。
// 原 App.tsx 对应段落整块移入，逻辑与 JSX 原样保留，行为不变。
import { useEffect, useRef, useState } from 'react'
import { t, locale } from '../../core/i18n'
import { getKeyPageUrl, KEYURLS_EVENT } from '../../core/keyUrls'
import { KeyRound, ExternalLink, RefreshCw, CircleHelp, Code2, Sparkles, Search, Image, Mic, PenTool, Film, Layers, Volume2, HardDrive, Globe } from 'lucide-react'
import { ProviderDefinition, CreditUnit, AccountMode } from '../../core/types'
import { type UsageEventInput } from '../../core/csv'
import { parseAccountsCsv, parseQuotasCsv } from '../../core/io'
import { openExternal, isDesktopApp } from '../../core/openExternal'

export type CsvImportPreview =
  | { kind: 'accounts'; accounts: ReturnType<typeof parseAccountsCsv> }
  | { kind: 'quotas'; quotas: ReturnType<typeof parseQuotasCsv> }
  | { kind: 'usage'; events: UsageEventInput[] }

export type Tab = 'ai' | 'dashboard' | 'checkin' | 'remotedesktop' | 'githubrank' | 'skilllib' | 'chat-translate' | 'local-image' | 'local-video' | 'keys' | 'usage' | 'calendar' | 'report' | 'voice' | 'settings' | 'plugins' | 'workshop' | 'agents' | 'more'

export const UNIT_LABEL: Record<CreditUnit, string> = {
  credit: '积分', token: 'Tokens', request: '次', currency: '元', day: '天',
}

export const MODE_LABEL: Record<AccountMode, string> = {
  api: '官方 API', manual: '手动录入', subscription: '订阅制',
}

export const CATEGORY_ICON: Record<ProviderDefinition['category'], typeof Code2> = {
  llm: Sparkles, code: Code2, image: Image, video: Film, voice: Mic,
  search: Search, design: PenTool, embedding: Layers, local: HardDrive, 'voice-config': Volume2, other: CircleHelp,
}

/** 左侧边栏「历史会话」区：挂在 AI 助手导航项下方，默认隐藏，点「展示更多」展开（新→旧排序）。
 *  数据来自 AI 助手的会话存储（localStorage），点击某条整页打开该会话并可继续聊。 */
export function syncTimeText(iso: string | null): string {
  if (!iso) return t('尚未同步')
  const ts = new Date(iso).getTime()
  if (Number.isNaN(ts)) return t('尚未同步')
  const diff = Date.now() - ts
  if (diff < 60_000) return t('刚刚')
  if (diff < 3_600_000) return t('{n} 分钟前', { n: Math.max(1, Math.floor(diff / 60_000)) })
  if (diff < 86_400_000) return t('{n} 小时前', { n: Math.floor(diff / 3_600_000) })
  return new Date(iso).toLocaleDateString(locale())
}

export function StatCard({ icon, color, label, value, hint }: { icon: React.ReactNode; color: string; label: string; value: string; hint: string }) {
  const map: Record<string, { bg: string; fg: string }> = {
    blue: { bg: 'var(--blue-soft)', fg: 'var(--blue)' },
    amber: { bg: 'var(--amber-soft)', fg: 'var(--amber)' },
    red: { bg: 'var(--red-soft)', fg: 'var(--red)' },
    green: { bg: 'var(--green-soft)', fg: 'var(--green)' },
  }
  const c = map[color]
  return (
    <div className="stat-card">
      <div className="stat-top">
        <div className="stat-icon" style={{ background: c.bg, color: c.fg }}>{icon}</div>
        <span className="stat-label">{t(label)}</span>
      </div>
      <div className="stat-value"><span className="me-num" key={value}>{value}</span></div>
      <div className="stat-hint">{t(hint)}</div>
    </div>
  )
}

export function ProviderLogo({ provider, size = 38 }: { provider: ProviderDefinition; size?: number }) {
  // 全局平台图标：优先用打包的官网图标（public/logos/<id>.png），加载失败回退彩色分类图标
  const [err, setErr] = useState(false)
  if (!err) {
    return (
      <div className="ac-logo ac-logo-img" style={{ width: size, height: size }}>
        <img src={`logos/${provider.id}.png`} alt={provider.name} onError={() => setErr(true)} />
      </div>
    )
  }
  const Icon = CATEGORY_ICON[provider.category]
  return (
    <div className="ac-logo" style={{ background: provider.color, width: size, height: size }}>
      <Icon size={size * 0.45} />
    </div>
  )
}

/** 链接地址列的图标按钮：点击直达该平台官方「创建 / 管理 Key」页面（地址自动保持最新，见 core/keyUrls） */
export function KeyPageButton({ provider, notify, accountUrl }: { provider: ProviderDefinition; notify: (m: string, kind?: 'ok' | 'err') => void; accountUrl?: string }) {
  const [, setTick] = useState(0)
  useEffect(() => {
    const h = () => setTick(t => t + 1)
    window.addEventListener(KEYURLS_EVENT, h)
    return () => window.removeEventListener(KEYURLS_EVENT, h)
  }, [])
  const isCustom = provider.id === 'custom-endpoint'
  const url = isCustom ? (accountUrl ?? '') : getKeyPageUrl(provider)
  const isLocal = provider.id.startsWith('local-') || isCustom
  return (
    <button className="icon-btn key-page-btn" title={isCustom ? t('打开服务地址：{url}', { url }) : isLocal ? t('打开官网：{url}', { url }) : t('前往官方创建 / 管理 Key：{url}', { url })}
      onClick={async () => {
        const ok = await openExternal(url)
        if (!ok) notify(t('打开失败，请手动访问：{url}', { url }))
        else if (!isDesktopApp()) notify(isLocal ? t('已在新标签页打开官网') : t('已在新标签页打开官方 Key 页面'))
      }}>
      {isLocal ? <Globe size={15} /> : <KeyRound size={15} />}
    </button>
  )
}

/** 官方外链按钮：桌面端用系统浏览器打开，Web 端开新标签；失败给出可复制的链接提示 */
export function OutLink({ url, label, className = 'btn sm ghost', title, notify, style }: {
  url: string; label: React.ReactNode; className?: string; title?: string;
  notify: (m: string, kind?: 'ok' | 'err') => void; style?: React.CSSProperties
}) {
  return (
    <button className={className} style={{ ...style, display: 'inline-flex', alignItems: 'center', gap: 5 }} title={title}
      onClick={async () => {
        const ok = await openExternal(url)
        if (!ok) notify(t('{reason}，请手动复制：{url}', { reason: isDesktopApp() ? t('系统浏览器打开失败') : t('弹窗被拦截'), url }))
        else if (!isDesktopApp()) notify(t('已在新标签页打开官方页面，请本人操作'))
      }}>
      {label} <ExternalLink size={12} />
    </button>
  )
}

/** 智能打开工具：桌面端默认优先唤醒本机客户端；forceWeb 时强制打开官网（用于「官方下载」） */
export function Pager({ total, page, pageSize, onChange }: {
  total: number; page: number; pageSize: number; onChange: (p: number) => void
}) {
  if (total <= pageSize) return null
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const cur = Math.min(page, pages)
  return (
    <div className="keys-pagination">
      <span>{t('共 {total} 条 · 第 {cur}/{pages} 页', { total, cur, pages })}</span>
      <div className="row" style={{ gap: 6 }}>
        <button className="btn sm" disabled={cur <= 1} onClick={() => onChange(Math.max(1, cur - 1))}>{t('上一页')}</button>
        {Array.from({ length: pages }, (_, i) => i + 1).map(n => (
          <button key={n} className={`btn sm ${n === cur ? 'primary' : ''}`} onClick={() => onChange(n)}>{n}</button>
        ))}
        <button className="btn sm" disabled={cur >= pages} onClick={() => onChange(Math.min(pages, cur + 1))}>{t('下一页')}</button>
      </div>
    </div>
  )
}

/** 批量选择操作条：显示选中数、全选本页、清空、自定义批量操作 */
export function SelectionBar({ selectedCount, totalOnPage, allSelected, onToggleAll, onClear, actions }: {
  selectedCount: number; totalOnPage: number; allSelected: boolean;
  onToggleAll: () => void; onClear: () => void; actions?: React.ReactNode
}) {
  if (totalOnPage === 0 && selectedCount === 0) return null
  return (
    <div className="selection-bar">
      <label className="selection-all" title={t('全选/取消本页')}>
        <input type="checkbox" checked={allSelected} onChange={onToggleAll} /> {t('全选本页')}
      </label>
      <span className="selection-count">{t('已选')} <b>{selectedCount}</b> {t('项')}</span>
      {selectedCount > 0 && (
        <>
          {actions}
          <button className="btn sm ghost" onClick={onClear}>{t('清空选择')}</button>
        </>
      )}
    </div>
  )
}

/** 开关组件 */
export function Toggle({ checked, onChange, danger, disabled }: { checked: boolean; onChange: (v: boolean) => void; danger?: boolean; disabled?: boolean }) {
  // 果冻动画：null=静态，'on'/'off'=正在向对应方向滑动
  const [anim, setAnim] = useState<'on' | 'off' | null>(null)
  const prevChecked = useRef(checked)
  useEffect(() => {
    if (prevChecked.current !== checked) {
      setAnim(checked ? 'on' : 'off')
      prevChecked.current = checked
      const t = window.setTimeout(() => setAnim(null), 360)
      return () => window.clearTimeout(t)
    }
  }, [checked])
  return (
    <button
      role="switch" aria-checked={checked}
      disabled={disabled}
      onClick={() => { if (!disabled) onChange(!checked) }}
      className={`jelly-toggle ${checked ? 'is-on' : ''} ${danger ? 'danger' : ''}`}
      style={disabled ? { opacity: .45, pointerEvents: 'none' } : undefined}
      aria-label={checked ? t('关闭') : t('开启')}
    >
      <span className={`jelly-dot ${anim ? `anim-${anim}` : (checked ? 'static-on' : 'static-off')}`} />
    </button>
  )
}

/** 设置分组容器 */
export function GlobalRefreshButton({ refreshing, onRefresh }: { refreshing: boolean; onRefresh: () => void }) {
  return (
    <button className="btn sm" onClick={onRefresh} disabled={refreshing}
      title={t('立即刷新全部可自动查询的余额（DeepSeek、Kimi、硅基流动、OpenRouter、Inferbase）')}>
      <RefreshCw size={14} style={refreshing ? { animation: 'acm-spin 1s linear infinite' } : undefined} /> {refreshing ? t('刷新中…') : t('刷新')}
    </button>
  )
}

/** 设置行：标题 + 说明 + 控件 */
