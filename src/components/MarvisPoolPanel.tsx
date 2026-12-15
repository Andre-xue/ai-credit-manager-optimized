import { useState } from 'react'
import { currentAccountId } from '../core/poolCore'
import { accountReserveCredits, setAccountReserveCredits } from '../core/accountSettings'
import { AccountCard } from './AccountSettings'
import { listMarvisAccounts, loginMarvis, refreshMarvisWallet, removeMarvisAccount } from '../core/marvis'
import { t } from '../core/i18n'

/** Marvis 账户池管理（v0.1.638；656 统一账号卡 + 账号设置小窗）：QQ/微信登录入池、钱包真值。 */
export function MarvisPoolPanel({ notify }: { notify: (msg: string) => void }) {
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState('')
  const accounts = listMarvisAccounts()
  void nonce
  const bump = () => setNonce(n => n + 1)

  const doLogin = async (kind: 'qq' | 'wx') => {
    setBusy(kind)
    try {
      const r = await loginMarvis(kind)
      notify(r.updated ? t('Marvis 账号「{label}」凭据已更新', { label: r.meta.label })
        : t('Marvis 账号「{label}」已加入账户池', { label: r.meta.label }))
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy('')
      bump()
    }
  }

  const refresh = async (id: string) => {
    setBusy(id)
    try { await refreshMarvisWallet(id) } catch (e) { notify(e instanceof Error ? e.message : String(e)) }
    setBusy('')
    bump()
  }

  const fmt = (n: number) => n >= 10000 ? `${(n / 10000).toFixed(1)}${t('万')}` : String(Math.round(n))
  const currentId = currentAccountId(accounts, 'marvis')

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <button className="btn primary" disabled={!!busy} onClick={() => void doLogin('qq')}>
          {busy === 'qq' ? t('等待 QQ 登录…') : t('QQ 登录添加')}
        </button>
        <button className="btn" disabled={!!busy} onClick={() => void doLogin('wx')}>
          {busy === 'wx' ? t('等待微信扫码…') : t('微信扫码添加')}
        </button>
      </div>
      {!accounts.length && <div style={{ fontSize: 13, color: 'var(--text-3)' }}>{t('还没有 Marvis 账号，点上方登录添加。')}</div>}
      <div className="acct-cards">
        {accounts.map(a => {
          const isCurrent = a.id === currentId
          const cooling = !!a.cooldownUntil && a.cooldownUntil > Date.now()
          return (
            <AccountCard key={a.id}
              platform="marvis" accountId={a.id} defaultName={a.label} notify={notify}
              origin={a.loginType === '1' ? t('QQ 账号') : t('微信账号')}
              avatar={a.loginType === '1' ? 'Q' : t('微')} avatarColor={a.loginType === '1' ? '#2456c8' : '#12a594'}
              status={a.needsRelogin ? t('需重新登录') : cooling ? t('冷却中') : isCurrent ? t('使用中') : t('正常')}
              statusKind={a.needsRelogin ? 'warn' : isCurrent ? 'use' : 'ok'}
              current={isCurrent}
              showPin
              reserve={{
                value: accountReserveCredits('marvis', a.id),
                onChange: v => setAccountReserveCredits('marvis', a.id, v),
              }}
              quota={a.wallet ? (<>
                <span className="big">{t('可用')} <b>{fmt(a.wallet.avail)}</b></span>
                <span>{t('已用')} <b>{fmt(a.wallet.used)}</b></span>
                <span>{t('总量')} <b>{fmt(a.wallet.total)}</b></span>
              </>) : <span>{t('额度未查询')}</span>}
              resetLine={a.wallet
                ? `${a.wallet.resetEstimated ? t('预计') : ''} ${new Date(a.wallet.resetAt).toLocaleString()} ${t('重置')}`
                : undefined}
              signLine={(a.walletError || a.lastError) ?? undefined}
              signBad={!!(a.walletError || a.lastError)}
              actions={<>
                <button className="btn sm" disabled={busy === a.id} onClick={() => void refresh(a.id)}>{t('刷新额度')}</button>
                {a.needsRelogin && (
                  <button className="btn sm primary" disabled={!!busy}
                    onClick={() => void doLogin(a.loginType === '1' ? 'qq' : 'wx')}>{t('重新登录')}</button>
                )}
              </>}
              onRemove={() => { removeMarvisAccount(a.id); bump() }}
              onChange={bump}
            />
          )
        })}
      </div>
    </div>
  )
}
