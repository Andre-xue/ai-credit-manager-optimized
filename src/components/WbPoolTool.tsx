import { useCallback, useEffect, useRef, useState } from 'react'
import { CalendarCheck, Loader2, RefreshCw, UserPlus } from 'lucide-react'
import { LegacyMigrationBanner } from './LegacyMigrationBanner'
import { openExternal } from '../core/openExternal'
import { workbuddyBegin, workbuddyPoll, type WorkbuddyFlow } from '../core/checkin'
import { recordCheckinOutcome } from '../core/checkinRun'
import {
  listPoolMeta, addPoolAccount, removePoolAccount, poolCredBox, migrateLegacyWorkbuddyCred,
  getPoolState, patchPoolState, poolModels, poolAccountStatuses, poolClaimOne,
  orderPoolCandidates, poolCredits, runPoolKeepalive,
  type PoolAccountMeta, type PoolAccountState, type PoolAccountStatus, type PoolCreditInfo,
} from '../core/wbPool'
import { loadPoolLedger, summarizePoolLedger } from '../core/poolCore'
import { AccountCard, workbuddyAutoItems } from './AccountSettings'
import { accountDisabled, setAccountDisabled } from '../core/accountSettings'
import { t } from '../core/i18n'
import { allLaneBreakers, clearLaneBreaker } from '../core/freeLane'

/**
 * WorkBuddy 账号池管理（v0.1.359 上线；v0.1.488 从工坊独立页迁入「每日签到」页的
 * 账号池页签）：OAuth 授权入池、多账号状态总览、对话轮换/失败切换的测试台。
 * 池同时供工坊工具的「WorkBuddy 账号池」路线与每日签到使用；存储与凭据不动。
 */
export function WbPoolPanel({ sessionPwd, onUnlock, notify }: {
  sessionPwd: string
  onUnlock: (pwd: string) => void
  notify: (msg: string) => void
}) {
  const [metas, setMetas] = useState<PoolAccountMeta[]>([])
  const [poolState, setPoolState] = useState<Record<string, PoolAccountState>>({})
  const [expires, setExpires] = useState<Record<string, number>>({})
  const [statuses, setStatuses] = useState<PoolAccountStatus[]>([])
  const [busy, setBusy] = useState('')
  const [authing, setAuthing] = useState(false)
  const [credits, setCredits] = useState<PoolCreditInfo[]>([])
  const [breakers, setBreakers] = useState(allLaneBreakers)
  const ledger = summarizePoolLedger(loadPoolLedger())
  const pollRef = useRef<number | null>(null)

  const reloadLocal = useCallback(() => {
    setMetas(listPoolMeta())
    setPoolState(getPoolState())
  }, [])

  const loadExpires = useCallback(async (pwd: string, list: PoolAccountMeta[]) => {
    const out: Record<string, number> = {}
    for (const m of list) {
      const cred = await poolCredBox(m.id, pwd).load()
      if (cred) out[m.id] = cred.expiresAt
    }
    setExpires(out)
  }, [])

  const refreshStatuses = useCallback(async () => {
    setBusy('status')
    try {
      void runPoolKeepalive(sessionPwd).catch(() => [])
      setCredits(await poolCredits(sessionPwd).catch(() => []))
      setBreakers(allLaneBreakers())
      setStatuses(await poolAccountStatuses(sessionPwd))
      // 状态刷新可能刚轮换过 token，顺手预热模型目录缓存（选择器组件自己读缓存）
      await poolModels(sessionPwd).catch(() => [])
    }
    finally { setBusy('') }
  }, [sessionPwd])

  useEffect(() => {
    reloadLocal()
    let dead = false
    void (async () => {
      await migrateLegacyWorkbuddyCred(sessionPwd || undefined).catch(() => false)
      if (dead) return
      reloadLocal()
      const list = listPoolMeta()
      void loadExpires(sessionPwd, list)
      await refreshStatuses()
      if (dead) return
      await poolModels(sessionPwd).catch(() => [])
    })()
    return () => { dead = true }
  }, [sessionPwd, reloadLocal, loadExpires, refreshStatuses])

  useEffect(() => () => { if (pollRef.current) window.clearInterval(pollRef.current) }, [])

  // 与迷你窗/签到页同步：窗口重新聚焦或签到留痕变化时重查状态
  useEffect(() => {
    const onWake = () => {
      reloadLocal()
      void loadExpires(sessionPwd, listPoolMeta())
      void refreshStatuses()
    }
    const onStorage = (e: StorageEvent) => { if (e.key === 'acm.checkin.lastRun.v1') onWake() }
    window.addEventListener('focus', onWake)
    window.addEventListener('storage', onStorage)
    window.addEventListener('acm-checkin-done', onWake)
    return () => {
      window.removeEventListener('focus', onWake)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('acm-checkin-done', onWake)
    }
  }, [sessionPwd, reloadLocal, loadExpires, refreshStatuses])

  const startAuth = async () => {
    setBusy('auth')
    try {
      const flow: WorkbuddyFlow = await workbuddyBegin()
      setAuthing(true)
      await openExternal(flow.authUrl)
      const deadline = Date.now() + 5 * 60 * 1000
      const timer = window.setInterval(() => {
        if (Date.now() > deadline) {
          window.clearInterval(timer); setAuthing(false); notify('等待授权超时，请重试'); return
        }
        void workbuddyPoll(flow).then(async cred => {
          if (!cred) return
          window.clearInterval(timer)
          setAuthing(false)
          const meta = await addPoolAccount(cred, sessionPwd)
          notify(`已入池：${meta.label}`)
          reloadLocal()
          void loadExpires(sessionPwd, listPoolMeta())
          void refreshStatuses()
        }).catch(e => {
          window.clearInterval(timer); setAuthing(false)
          notify(e instanceof Error ? e.message : '授权失败')
        })
      }, 3000)
      pollRef.current = timer
    } catch (e) {
      notify(e instanceof Error ? e.message : '发起授权失败')
    } finally { setBusy('') }
  }

  const claim = async (id: string, label: string) => {
    setBusy(`claim:${id}`)
    try {
      const r = await poolClaimOne(sessionPwd, id)
      recordCheckinOutcome({ label: `WorkBuddy · ${label}`, outcome: 'claimed', message: r.message, points: r.points })
      notify(`${label}：${r.message}`)
      void refreshStatuses()
    } catch (e) { notify(e instanceof Error ? e.message : '签到失败') } finally { setBusy('') }
  }

  const statusOf = (id: string) => statuses.find(s => s.meta.id === id)
  // 三态展示（v0.1.488）：轮换顺序第一位 = 使用中，其余可用 = 待命，冷却中带剩余时间；
  // 停用/异常是既有真实状态，保留不藏。顺序口径与 orderPoolCandidates 一致，只做展示、不改轮换行为。
  const currentId = orderPoolCandidates(metas, poolState, Date.now()).ready[0]?.id

  return (
    <>
      <LegacyMigrationBanner sessionPwd={sessionPwd} onUnlock={onUnlock} />

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        {credits.length > 0 && (
          <span style={{ fontSize: 13 }}>
            池积分合计 <b>{Math.round(credits.reduce((a, c) => a + (c.summary?.totalRemain ?? 0), 0)).toLocaleString()}</b>
            {credits.some(c => (c.summary?.expiringSoon ?? 0) > 0) && (
              <span style={{ color: '#d97706' }}> · 3 天内到期 {Math.round(credits.reduce((a, c) => a + (c.summary?.expiringSoon ?? 0), 0)).toLocaleString()}</span>
            )}
          </span>
        )}
        {ledger.calls > 0 && (
          <span style={{ fontSize: 12.5, color: 'var(--text-3)' }}>
            池账本：{ledger.rounds} 轮 · {ledger.calls} 次调用 · 成功 {ledger.okCalls} · 换号救回 {ledger.rescued}
            {ledger.byAccount.length ? ` · ${ledger.byAccount.slice(0, 3).map(a => `${a.label} ${a.ok}/${a.calls}`).join('、')}` : ''}
          </span>
        )}
      </div>
      {(breakers.zen || breakers.kilo) && (
        <div style={{ fontSize: 12.5, marginBottom: 12, border: '1px solid var(--border)', borderRadius: 12, padding: '8px 12px', background: 'var(--panel)' }}>
          {(['zen', 'kilo'] as const).filter(k => breakers[k]).map(k => (
            <div key={k} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span style={{ flex: 1 }}>{k === 'zen' ? 'Zen' : 'Kilo'} 免费车道断路器：{breakers[k]!.reason}</span>
              <button className="btn sm" onClick={() => { clearLaneBreaker(k); setBreakers(allLaneBreakers()); notify('已清窗，下一次调用将真实重试') }}>换出口后清窗重试</button>
            </div>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button className="btn primary" disabled={authing || busy === 'auth'} onClick={() => void startAuth()}>
          {authing || busy === 'auth' ? <Loader2 size={15} className="spin" /> : <UserPlus size={15} />} {authing ? '等待浏览器授权…' : '添加 WorkBuddy 账号'}
        </button>
        <button className="btn" disabled={busy === 'status'} onClick={() => void refreshStatuses()}>
          {busy === 'status' ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />} 刷新全部状态
        </button>
        <span style={{ fontSize: 12.5, color: 'var(--text-3)' }}>
          共 {metas.length} 个账号
          {(() => { const cool = metas.filter(m => (poolState[m.id]?.cooldownUntil ?? 0) > Date.now()).length; const off = metas.filter(m => poolState[m.id]?.disabled).length; return ` · 可用 ${metas.length - cool - off}${cool ? ` · 冷却 ${cool}` : ''}${off ? ` · 停用 ${off}` : ''}` })()}
          （换号登录确认即可再加）
        </span>
      </div>

      <div className="acct-cards" style={{ marginTop: 12 }}>
        {metas.map(m => {
          const st = poolState[m.id] ?? {}
          const info = statusOf(m.id)
          const exp = expires[m.id]
          const cooling = (st.cooldownUntil ?? 0) > Date.now()
          const coolLeftMin = cooling ? Math.max(1, Math.ceil((st.cooldownUntil! - Date.now()) / 60000)) : 0
          const ci = credits.find(c => c.meta.id === m.id)
          const disabled = !!st.disabled || accountDisabled('workbuddy', m.id)
          const signParts = [
            info?.error ? t('签到查询失败：{msg}', { msg: info.error })
              : info?.status ? `${info.status.message}${info.status.streakDays > 0 ? ` · ${t('连签 {n} 天', { n: info.status.streakDays })}` : ''}` : '',
            exp ? t('令牌 {date} 到期', { date: new Date(exp).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }) }) : '',
            st.lastUsedAt ? t('最近调用 {time}', { time: new Date(st.lastUsedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) }) : '',
            cooling ? t('冷却至 {time}', { time: new Date(st.cooldownUntil!).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) }) : '',
            st.revoked ? t('登录疑似被撤销，请重新添加授权') : '',
            st.lastError ? t('最近错误：{msg}', { msg: st.lastError }) : '',
          ].filter(Boolean)
          return (
            <AccountCard key={m.id}
              platform="workbuddy" accountId={m.id} defaultName={m.label} sessionPwd={sessionPwd} notify={notify}
              origin={[t('WorkBuddy 账号'), m.uid ? `…${m.uid.slice(-6)}` : '', st.pinned ? t('置顶') : ''].filter(Boolean).join(' · ')}
              avatar="W" avatarColor="#5b8def"
              status={cooling ? t('冷却中 · 剩 {n} 分钟', { n: coolLeftMin })
                : info?.error ? t('异常') : m.id === currentId ? t('使用中') : t('待命')}
              statusKind={info?.error ? 'warn' : m.id === currentId ? 'use' : 'ok'}
              current={m.id === currentId}
              showPin
              automation={workbuddyAutoItems(m.id, reloadLocal, sessionPwd, notify)}
              reserve={{
                value: st.reserveCredits,
                onChange: v => {
                  patchPoolState(m.id, { reserveCredits: v })
                  notify(v ? t('「{label}」余额 ≤ {n} 时不派活', { label: m.label, n: v }) : t('「{label}」留底积分已取消', { label: m.label }))
                },
              }}
              disabled={disabled}
              onDisabledChange={v => {
                patchPoolState(m.id, { disabled: v || undefined })
                setAccountDisabled('workbuddy', m.id, v)
              }}
              quota={ci?.error
                ? <span>{t('积分查询失败：{msg}', { msg: ci.error })}</span>
                : ci?.summary
                  ? <span className="big">{t('积分')} <b>{Math.round(ci.summary.totalRemain).toLocaleString()}</b></span>
                  : <span>{t('积分未查询')}</span>}
              signLine={signParts.length ? signParts.join(' · ') : undefined}
              signBad={!!(info?.error || st.revoked || st.lastError)}
              actions={<>
                {info?.status?.state === 'claimable' && (
                  <button className="btn sm primary" disabled={busy === `claim:${m.id}`}
                    onClick={() => void claim(m.id, m.label)}>
                    {busy === `claim:${m.id}` ? <Loader2 size={14} className="spin" /> : <CalendarCheck size={14} />}
                    {t('签到')}{info.status.points ? ` +${info.status.points}` : ''}
                  </button>
                )}
                {cooling && (
                  <button className="btn sm" onClick={() => { patchPoolState(m.id, { cooldownUntil: undefined }); reloadLocal() }}>
                    {t('清除冷却')}
                  </button>
                )}
              </>}
              onRemove={() => { removePoolAccount(m.id); reloadLocal(); notify(t('已移出池子（本机凭据已删除）')) }}
              onChange={reloadLocal}
            />
          )
        })}
      </div>
      {metas.length === 0 && sessionPwd && (
        <div className="ws-result" style={{ marginTop: 12 }}>{t('池子还是空的：点上方「添加 WorkBuddy 账号」，在浏览器里登录确认，账号就入池了。有多个号就重复添加（每次在浏览器里换号登录）。')}</div>
      )}

    </>
  )
}
