import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { ToolShell } from './WorkshopView'
import { WbPoolPanel } from './WbPoolTool'
import { LegacyMigrationBanner } from './LegacyMigrationBanner'
import { listPoolMeta } from '../core/wbPool'

/**
 * AI 账户池（v0.1.609）：国内 / 国外横向两排（组标 + 胶囊横滚，同免费分类
 * 两排样式）。国内排 WorkBuddy 账号池点开进池管理（原每日签到页的账号池
 * 页签整体迁入：账号列表/添加/轮换冷却/签到状态，数据逻辑不动）；
 * 国外排账号型 Agent（Antigravity / Codex，自身账号登录免 Key）入口
 * 直达 Agent 工作台管理。
 */
export function AccountPoolTool({ sessionPwd, onUnlock, notify, onBack, onOpenAgents }: {
  sessionPwd: string
  onUnlock: (pwd: string) => void
  notify: (msg: string) => void
  onBack: () => void
  onOpenAgents: () => void
}) {
  const [view, setView] = useState<'home' | 'wbpool'>('home')
  const poolCount = listPoolMeta().length

  if (view === 'wbpool') {
    return (
      <ToolShell wide title="WorkBuddy 账号池" desc="账号列表、添加账号、轮换冷却与签到状态；免费模型国内排同池，凭据加密只存本机。" onBack={() => setView('home')}>
        <LegacyMigrationBanner sessionPwd={sessionPwd} onUnlock={onUnlock} />
        <WbPoolPanel sessionPwd={sessionPwd} onUnlock={onUnlock} notify={notify} />
      </ToolShell>
    )
  }

  const capsule = (label: string, tag: string, onClick: () => void) => (
    <button key={label} type="button" className="ai-pop-cat ai-plat-cap" onClick={onClick}>
      <span>{label}</span>
      <span className="ai-model-tag">{tag}</span>
      <ChevronRight size={13} />
    </button>
  )

  return (
    <ToolShell wide title="AI 账户池" desc="国内 / 国外账号型资源一处管理；点开进各自的管理页。" onBack={onBack}>
      <div className="ai-model-pop-plats-rows">
        <div className="ai-model-pop-plats-row">
          <span className="ai-plat-caps-label">国内</span>
          {capsule('WorkBuddy 账号池', poolCount > 0 ? `${poolCount} 个账号` : '未添加', () => setView('wbpool'))}
        </div>
        <div className="ai-model-pop-plats-row">
          <span className="ai-plat-caps-label">国外</span>
          {capsule('Antigravity', '账号登录', onOpenAgents)}
          {capsule('Codex', '账号登录', onOpenAgents)}
        </div>
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--text-3)', marginTop: 12 }}>
        国外账号型 Agent 用自身账号登录、免 Key，在 Agent 工作台里检测与派活；点上方入口直达。
      </div>
    </ToolShell>
  )
}
