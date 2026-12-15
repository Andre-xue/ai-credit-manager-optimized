import { useState, type ReactNode } from 'react'
import { SettingRow } from './PlatformDetail'
import { PoolModelSettingRows } from './PoolModelSelect'
import type { PoolCatalogPlatform } from '../core/poolModelCatalog'
import {
  POOL_STRATEGIES, loadPoolStrategy, loadStrategyOverride, saveStrategyOverride, type PoolStrategy,
} from '../core/poolCore'
import { t } from '../core/i18n'

/**
 * 平台设置区（v0.1.656）：池默认模型 + 模型列表/刷新 + 本平台分配策略覆盖
 * 明摆在各平台详情里（不再藏齿轮）；统一设置页只一览 + 跳转到这里改。
 */
export function PlatformSettingsSection({ platform, title, sessionPwd, notify, children }: {
  platform: PoolCatalogPlatform
  title: string
  sessionPwd?: string
  notify: (msg: string) => void
  children?: ReactNode
}) {
  const [, setNonce] = useState(0)
  const bump = () => setNonce(n => n + 1)
  return (
    <section className="plat-set" aria-label={`${title} ${t('平台设置')}`}>
      <h4>{t('平台设置')} <span className="home-pill">{title}</span></h4>
      <SettingRow label={t('分配策略')}>
        <select className="input" style={{ flex: 1, minWidth: 0 }}
          value={loadStrategyOverride(platform) ?? ''}
          onChange={e => {
            const v = e.target.value as PoolStrategy | ''
            saveStrategyOverride(platform, v || null)
            bump()
            notify(v
              ? t('本平台策略覆盖：{label}', { label: POOL_STRATEGIES.find(x => x.id === v)?.label ?? v })
              : t('已恢复继承全局策略'))
          }}>
          <option value="">{t('继承全局（{label}）', {
            label: POOL_STRATEGIES.find(x => x.id === loadPoolStrategy())?.label ?? '',
          })}</option>
          {POOL_STRATEGIES.map(x => <option key={x.id} value={x.id}>{t(x.label)}</option>)}
        </select>
      </SettingRow>
      <PoolModelSettingRows platform={platform} sessionPwd={sessionPwd} notify={notify} />
      {children}
    </section>
  )
}

