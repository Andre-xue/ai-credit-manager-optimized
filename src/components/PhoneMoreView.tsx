// 手机端「更多」页（v0.1.547）：底部导航第五格。手机端没有侧边栏，
// 低频但必须可达的模块与账户入口全部收在这里——每行都是真跳转/真动作：
// Key 管理（增删改在 Key 页内完成）、用量、额度日历、签到中心（带待签角标）、
// 屏幕远程（落到工作台远程模式里的屏幕卡）、语音配置、设置（手机版）、
// 以及顶部同步账户卡（未登录点=登录、同步失败点=重试、已登录点=立即同步，
// 与旧抽屉底部同步条同一行为口径，只是换了常驻可达的位置）。
import type { ReactNode } from 'react'
import {
  KeyRound, BarChart3, CalendarDays, CalendarCheck2, MonitorSmartphone,
  Volume2, Settings, ChevronRight,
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

export function PhoneMoreView({ onOpenTab, onOpenSettings, pendingCheckins, cloud }: {
  /** 落到既有 tab 页（keys/usage/calendar/checkin/agents/voice） */
  onOpenTab: (id: 'keys' | 'usage' | 'calendar' | 'checkin' | 'agents' | 'voice') => void
  onOpenSettings: () => void
  pendingCheckins: number
  cloud: PhoneMoreCloud
}) {
  const rows: MoreRow[] = [
    { id: 'keys', icon: <KeyRound size={19} />, title: t('API Key 管理'), desc: t('账户、类型与开关'), run: () => onOpenTab('keys') },
    { id: 'usage', icon: <BarChart3 size={19} />, title: t('用量与费用'), desc: t('按平台 / 模型的花费'), run: () => onOpenTab('usage') },
    { id: 'calendar', icon: <CalendarDays size={19} />, title: t('额度日历'), desc: t('每天的用量与签到'), run: () => onOpenTab('calendar') },
    {
      id: 'checkin', icon: <CalendarCheck2 size={19} />, title: t('签到中心'), badge: pendingCheckins > 0 ? pendingCheckins : undefined,
      desc: pendingCheckins > 0 ? t('今天还剩 {n} 个待签', { n: pendingCheckins }) : t('今天已全部签完'),
      run: () => onOpenTab('checkin'),
    },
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
