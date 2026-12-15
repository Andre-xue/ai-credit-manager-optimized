import { useCallback, useEffect, useRef, useState } from 'react'
import {
  listPoolMeta, getPoolModelPref, setPoolModelPref, onPoolModelPrefChange,
} from '../core/wbPool'
import { loadPoolDefaultModel, savePoolDefaultModel } from '../core/poolCore'
import {
  currentPoolModels, refreshPoolModels, POOL_MODELS_EVENT,
  type PoolCatalogPlatform, type PoolCatalogResult,
} from '../core/poolModelCatalog'
import { t } from '../core/i18n'

/**
 * 池模型选择（654）：清单走 poolModelCatalog——打开自动拉、缓存一天、
 * 拉不到回落写死清单；池默认模型 per 平台，在每账号设置小窗里改（659）。
 * WorkBuddy 默认模型沿用既有偏好（acm.wbpool.model，翻译面板共用），
 * 其余平台用 poolCore 的 per 平台默认模型。
 */

function usePoolCatalog(platform: PoolCatalogPlatform, sessionPwd?: string) {
  const [result, setResult] = useState<PoolCatalogResult>(() => currentPoolModels(platform))
  const [refreshing, setRefreshing] = useState(false)
  const aliveRef = useRef(true)
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])

  const refresh = useCallback(async (force: boolean) => {
    setRefreshing(true)
    try {
      const r = await refreshPoolModels(platform, { force, sessionPwd })
      if (aliveRef.current) setResult(r)
      return r
    } finally {
      if (aliveRef.current) setRefreshing(false)
    }
  }, [platform, sessionPwd])

  // 打开即自动拉（缓存一天内 refreshPoolModels 直接回缓存，不发请求）
  useEffect(() => { void refresh(false) }, [refresh])
  // 别处拉到新清单（助手/另一入口）即时同步
  useEffect(() => {
    const onEvt = (e: Event) => {
      const p = (e as CustomEvent<{ platform: string }>).detail?.platform
      if (p === platform) setResult(currentPoolModels(platform))
    }
    window.addEventListener(POOL_MODELS_EVENT, onEvt)
    return () => window.removeEventListener(POOL_MODELS_EVENT, onEvt)
  }, [platform])

  return { result, refreshing, refresh }
}

/** 池默认模型下拉（659：进每账号设置小窗；模型列表/刷新区全去除，
 * 选项仍走目录自动获取+缓存，打开小窗即拉） */
export function PoolDefaultModelSelect({ platform, sessionPwd }: {
  platform: PoolCatalogPlatform
  sessionPwd?: string
}) {
  const { result } = usePoolCatalog(platform, sessionPwd)
  const [model, setModel] = useState(() => platform === 'workbuddy' ? getPoolModelPref() : loadPoolDefaultModel(platform))
  useEffect(() => {
    if (platform !== 'workbuddy') return
    return onPoolModelPrefChange(m => setModel(m))
  }, [platform])
  const pick = (v: string) => {
    setModel(v)
    if (platform === 'workbuddy') setPoolModelPref(v)
    else savePoolDefaultModel(platform, v)
  }
  const prefMissing = !!model && !result.models.some(m => m.id === model)
  return (
    <select className="input" value={model} onChange={e => pick(e.target.value)} aria-label={t('默认模型')}
      style={{ flex: 1, minWidth: 0 }}>
      <option value="">{t('自动（清单第一个）')}</option>
      {prefMissing && <option value={model}>{model}{t('（当前已选）')}</option>}
      {result.models.map(m => (
        <option key={m.id} value={m.id}>{m.name}{m.note ? `（${m.note}）` : ''}</option>
      ))}
    </select>
  )
}

/**
 * WorkBuddy 池模型选择器（翻译面板共用）：与齿轮行同一偏好、同一目录，
 * 改一处经 onPoolModelPrefChange 广播另一处即时同步。
 */
export function PoolModelSelect({ sessionPwd, noteClassName }: {
  sessionPwd: string
  noteClassName?: string
}) {
  const { result } = usePoolCatalog('workbuddy', sessionPwd)
  const [model, setModel] = useState(() => getPoolModelPref())
  useEffect(() => onPoolModelPrefChange(m => setModel(m)), [])
  useEffect(() => {
    const onFocus = () => setModel(getPoolModelPref())
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  if (listPoolMeta().length === 0) {
    return (
      <span className={noteClassName} style={noteClassName ? undefined : { fontSize: 12.5, color: 'var(--text-3)' }}>
        账号池是空的：先到「账号/签到」添加 WorkBuddy 账号，再回来选池模型。
      </span>
    )
  }
  const prefMissing = !!model && !result.models.some(m => m.id === model)
  return (
    <select className="select" value={model}
      onChange={e => { setModel(e.target.value); setPoolModelPref(e.target.value) }}>
      <option value="">自动（清单第一个）</option>
      {prefMissing && <option value={model}>{model}（当前已选）</option>}
      {result.models.map(m => (
        <option key={m.id} value={m.id}>{m.name}{m.note ? `（${m.note}）` : ''}</option>
      ))}
    </select>
  )
}
