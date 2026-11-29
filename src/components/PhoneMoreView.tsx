// 手机端「更多」页（v0.1.547）：底部导航「更多」格。手机端没有侧边栏，
// 低频但必须可达的模块与账户入口全部收在这里——每行都是真跳转/真动作：
// Key 管理（增删改在 Key 页内完成）、用量、额度日历、
// 屏幕远程（落到工作台远程模式里的屏幕卡）、语音配置、设置（手机版）、
// 以及顶部同步账户卡（未登录点=登录、同步失败点=重试、已登录点=立即同步，
// 与旧抽屉底部同步条同一行为口径，只是换了常驻可达的位置）。
// v0.1.549：签到已升为底部导航独立格（待签角标也在那格），本页不再重复放签到中心行。
// v0.1.564：底栏改三格（工作台/助手/更多），签到与额度看板撤下底栏、降级到
// 本页前两行（功能完整保留，点入为完整子页）；待签角标随之移到签到行。
import type { ReactNode } from 'react'
import {
  KeyRound, BarChart3, CalendarDays, MonitorSmartphone,
  Volume2, Settings, ChevronRight, LayoutDashboard, CalendarCheck2,
} from 'lucide-react'
import { t } from '../core/i18n'

export interface PhoneMoreCloud {
  /** 状态点：ok 已同步 / off 未登录 / busy 同步中 / err 同步失败 */
  dot: 'ok' | 'off' | 'busy' | 'err'
  title: string
  sub: string
  onClick: () => void
}

interface MoreRow {
  id: string
  icon: ReactNode
  title: string
  desc: string
  badge?: number
  run: () => void
}

export function PhoneMoreView({ onOpenTab, onOpenSettings, cloud, checkinBadge }: {
  /** 落到既有 tab 页（dashboard/checkin/keys/usage/calendar/agents/voice） */
  onOpenTab: (id: 'dashboard' | 'checkin' | 'keys' | 'usage' | 'calendar' | 'agents' | 'voice') => void
  onOpenSettings: () => void
  cloud: PhoneMoreCloud
  /** 今日待签数（真签到中心口径）；>0 时显示在签到行角标 */
  checkinBadge?: number
}) {
  const rows: MoreRow[] = [
    { id: 'dashboard', icon: <LayoutDashboard size={19} />, title: t('额度看板'), desc: t('总估值、体检与账户额度'), run: () => onOpenTab('dashboard') },
    { id: 'checkin', icon: <CalendarCheck2 size={19} />, title: t('每日签到'), desc: t('各平台签到领积分'), badge: checkinBadge && checkinBadge > 0 ? checkinBadge : undefined, run: () => onOpenTab('checkin') },
    { id: 'keys', icon: <KeyRound size={19} />, title: t('API Key 管理'), desc: t('账户、类型与开关'), run: () => onOpenTab('keys') },
    { id: 'usage', icon: <BarChart3 size={19} />, title: t('用量与费用'), desc: t('按平台 / 模型的花费'), run: () => onOpenTab('usage') },
    { id: 'calendar', icon: <CalendarDays size={19} />, title: t('额度日历'), desc: t('每天的用量与签到'), run: () => onOpenTab('calendar') },
    { id: 'screen', icon: <MonitorSmartphone size={19} />, title: t('屏幕远程'), desc: t('在工作台里连接家里 Mac 的画面'), run: () => onOpenTab('agents') },
    { id: 'voice', icon: <Volume2 size={19} />, title: t('语音配置'), desc: t('朗读与语音服务配置'), run: () => onOpenTab('voice') },
    { id: 'settings', icon: <Settings size={19} />, title: t('设置'), desc: t('只含手机端相关的项'), run: onOpenSettings },
  ]
  return (
    <div className="more-page">
      <button className="more-sync-card" onClick={cloud.onClick}>
        <span className={`status-dot ${cloud.dot}`} />
        <span className="more-sync-text">
          <b>{cloud.title}</b>
          <span>{cloud.sub}</span>
        </span>
        <ChevronRight size={16} className="more-row-chev" />
      </button>
      <div className="more-list">
        {rows.map(r => (
          <button key={r.id} className="more-row" onClick={r.run}>
            <span className="more-row-icon">{r.icon}</span>
            <span className="more-row-text">
              <b>{r.title}</b>
              <span>{r.desc}</span>
            </span>
            {r.badge ? <span className="badge nav-badge">{r.badge}</span> : null}
            <ChevronRight size={16} className="more-row-chev" />
          </button>
        ))}
      </div>
    </div>
  )
}
