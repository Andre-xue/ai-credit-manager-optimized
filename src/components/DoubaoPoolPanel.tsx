import { useEffect, useState } from 'react'
import { currentAccountId } from '../core/poolCore'
import { AccountCard, checkinAutoItem } from './AccountSettings'
import {
  listDoubaoAccounts, loginDoubao, refreshDoubaoQuota, refreshAllDoubaoQuotas,
  removeDoubaoAccount, doubaoLoginSupported,
} from '../core/doubaoPool'
import { t } from '../core/i18n'

/** 豆包账户池管理（v0.1.640；656 统一账号卡 + 小窗）：与签到共用账号，登录获取 + 额度窗口。 */
export function DoubaoPoolPanel({ notify }: { notify: (msg: string) => void }) {
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState('')
  const accounts = listDoubaoAccounts()
  void nonce
  const bump = () => setNonce(n => n + 1)

  useEffect(() => { void refreshAllDoubaoQuotas().then(bump) }, [])

  const doLogin = async (existingId?: string) => {
    setBusy(existingId ?? 'login')
    try {
      const r = await loginDoubao(existingId)
      notify(r.updated ? t('豆包账号「{label}」凭据已更新', { label: r.label })
        : t('豆包账号「{label}」已加入账户池', { label: r.label }))
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e))
    }
    setBusy('')
    bump()
  }
  const currentId = currentAccountId(accounts, 'doubao')

  return (
    <div>
      {doubaoLoginSupported()
        ? <button className="btn primary" disabled={!!busy} onClick={() => void doLogin()} style={{ marginBottom: 14 }}>
            {busy === 'login' ? t('等待豆包登录…') : t('登录获取添加')}
          </button>
        : <div style={{ fontSize: 13, color: 'var(--text-3)', marginBottom: 14 }}>
            {t('网页版不支持登录获取，请在桌面或手机 App 登录，或到积分自动化粘贴添加。')}
          </div>}
      {!accounts.length && <div style={{ fontSize: 13, color: 'var(--text-3)' }}>{t('还没有豆包账号。')}</div>}
      <div className="acct-cards">
        {accounts.map(a => {
          const isCurrent = a.id === currentId
          return (
            <AccountCard key={a.id}
              platform="doubao" accountId={a.id} defaultName={a.label} notify={notify}
              origin={a.quota?.plan ? `${t('豆包账号')} · ${a.quota.plan}` : t('豆包账号')}
              avatar={t('豆')} avatarColor="#4a7dd4"
              status={a.error ? t('异常') : isCurrent ? t('使用中') : t('正常')}
              statusKind={a.error ? 'warn' : isCurrent ? 'use' : 'ok'}
              current={isCurrent}
              showPin
              automation={[checkinAutoItem('doubao', a.id, bump)]}
              quota={a.quota?.windows.length
                ? a.quota.windows.map((w, i) => (
                  <span key={w.label} className={i === 0 ? 'big' : undefined}>{i === 0 ? t('余额') : w.label} {t('已用')} <b>{Math.round(w.usedPercent)}%</b></span>
                ))
                : <span>{t('余额未查询')}</span>}
              signLine={a.error ?? (a.quota?.windows[0]?.resetsAt
                ? `${new Date(a.quota.windows[0].resetsAt).toLocaleString()} ${t('重置')}`
                : a.quota ? t('额度已更新') : t('状态加载中…'))}
              signBad={!!a.error}
              actions={<>
                <button className="btn sm" disabled={busy === a.id}
                  onClick={() => { setBusy(a.id); void refreshDoubaoQuota(a.id)
                    .catch(e => notify(e instanceof Error ? e.message : String(e)))
                    .finally(() => { setBusy(''); bump() }) }}>{t('刷新额度')}</button>
                {a.error && doubaoLoginSupported() && (
                  <button className="btn sm primary" disabled={!!busy} onClick={() => void doLogin(a.id)}>{t('重新登录')}</button>
                )}
              </>}
              removeConfirmText={t('移除豆包账号？签到中心同账号也会移除。只从魔方移除，不影响平台账号本身。')}
              onRemove={() => { removeDoubaoAccount(a.id); bump() }}
              onChange={bump}
            />
          )
        })}
      </div>
    </div>
  )
}
