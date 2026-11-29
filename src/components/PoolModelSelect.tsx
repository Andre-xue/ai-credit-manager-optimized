import { useCallback, useEffect, useRef, useState } from 'react'
import {
  listPoolMeta, poolModels, getPoolModelPref, setPoolModelPref, onPoolModelPrefChange,
  poolModelOptionLabels, type WbModel,
} from '../core/wbPool'

/**
 * WorkBuddy 账号池模型选择器（v0.1.544）：签到中心账号池管理与翻译面板池详情区共用。
 * 池模型全池共用一个——同一偏好（acm.wbpool.model）、同一消歧文案
 * （poolModelOptionLabels）、改一处经 onPoolModelPrefChange 广播另一处即时同步，
 * 不各存一份。目录拉不到时不放假下拉：如实显示原因（池空/目录未拉到）并给重试入口。
 */
export function PoolModelSelect({ sessionPwd, noteClassName }: {
  sessionPwd: string
  noteClassName?: string
}) {
  const [models, setModels] = useState<WbModel[]>([])
  const [model, setModel] = useState(() => getPoolModelPref())
  const [phase, setPhase] = useState<'loading' | 'ready' | 'empty-pool' | 'no-models'>('loading')
  const [attempt, setAttempt] = useState(0)
  const aliveRef = useRef(true)
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])

  const load = useCallback(async (pwd: string) => {
    if (listPoolMeta().length === 0) { if (aliveRef.current) setPhase('empty-pool'); return }
    if (aliveRef.current) setPhase('loading')
    const ms = await poolModels(pwd).catch(() => [] as WbModel[])
    if (!aliveRef.current) return
    if (ms.length) { setModels(ms); setPhase('ready') }
    else setPhase('no-models')
  }, [])

  useEffect(() => { void load(sessionPwd) }, [load, sessionPwd, attempt])

  // 两处同步：订阅偏好变化（同窗广播 + 跨窗 storage），聚焦时再兜底重读一次
  useEffect(() => onPoolModelPrefChange(m => setModel(m)), [])
  useEffect(() => {
    const onFocus = () => setModel(getPoolModelPref())
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  const note = (children: React.ReactNode) => (
    <span className={noteClassName} style={noteClassName ? undefined : { fontSize: 12.5, color: 'var(--text-3)' }}>{children}</span>
  )

  if (phase === 'loading') return note('正在拉取模型目录…')
  if (phase === 'empty-pool') return note('账号池是空的：先到「每日签到 → 账号池管理」添加 WorkBuddy 账号，再回来选池模型。')
  if (phase === 'no-models') {
    return note(<>模型目录没拉到（账号可能未登录或目录接口异常）。{' '}
      <button className="btn sm" onClick={() => setAttempt(a => a + 1)}>重新拉取</button></>)
  }
  const labels = poolModelOptionLabels(models)
  const prefMissing = !!model && !models.some(m => m.id === model)
  return (
    <select className="select" value={model}
      onChange={e => { setModel(e.target.value); setPoolModelPref(e.target.value) }}>
      <option value="">自动（目录第一个）</option>
      {prefMissing && <option value={model}>{model}（当前已选）</option>}
      {models.map(mo => <option key={mo.id} value={mo.id}>{labels.get(mo.id) ?? mo.name}</option>)}
    </select>
  )
}
