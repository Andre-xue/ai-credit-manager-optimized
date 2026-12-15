import { useEffect, useState } from 'react'
import { currentAccountId } from '../core/poolCore'
import { accountReserveCredits, setAccountReserveCredits } from '../core/accountSettings'
import { AccountCard } from './AccountSettings'
import {
  listAutoclawAccounts, autoclawSendCode, autoclawLoginWithCode, autoclawAddByPaste,
  refreshAutoclawWallet, removeAutoclawAccount, siteOf, maskPhoneLabel, autoclawAccountPhone,
  listAutoclawPhoneHistory, recordAutoclawPhoneHistory,
} from '../core/autoclaw'
import { t } from '../core/i18n'

/** AutoClaw 账户池管理（v0.1.639；656 统一账号卡 + 小窗）：国内短信登录、双站粘贴兜底。 */
export function AutoclawPoolPanel({ notify }: { notify: (msg: string) => void }) {
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState('')
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [pasteSite, setPasteSite] = useState<'cn' | 'intl'>('cn')
  const [paste, setPaste] = useState('')
  const [history, setHistory] = useState<string[]>([])
  const accounts = listAutoclawAccounts()
  void nonce
  const bump = () => setNonce(n => n + 1)

  const run = async (key: string, fn: () => Promise<string>) => {
    setBusy(key)
    try { notify(await fn()) } catch (e) { notify(e instanceof Error ? e.message : String(e)) }
    setBusy('')
    bump()
  }
  const currentId = currentAccountId(accounts, 'autoclaw')

  // 662：历史登录手机号（加密存本机，删账号仍保留）；现有账号的号一并入历史
  useEffect(() => {
    let alive = true
    void (async () => {
      let list = await listAutoclawPhoneHistory()
      for (const a of listAutoclawAccounts()) {
        const ph = await autoclawAccountPhone(a.id)
        if (ph && !list.includes(ph)) list = await recordAutoclawPhoneHistory(ph)
      }
      if (alive) setHistory(list)
    })()
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce])

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        <input className="input" placeholder={t('国内手机号')} value={phone}
          onChange={e => setPhone(e.target.value)} style={{ width: 160 }} />
        <button className="btn" disabled={!!busy}
          onClick={() => void run('send', async () => { await autoclawSendCode(phone); setCodeSent(true); return t('验证码已发送') })}>
          {busy === 'send' ? t('发送中…') : codeSent ? t('重新发送验证码') : t('发送验证码')}
        </button>
        <input className="input" placeholder={t('验证码')} value={code}
          onChange={e => setCode(e.target.value)} style={{ width: 110 }} />
        <button className="btn primary" disabled={!!busy}
          onClick={() => void run('login', async () => {
            const r = await autoclawLoginWithCode(phone, code)
            setPhone(''); setCode(''); setCodeSent(false)
            setHistory(await listAutoclawPhoneHistory())
            return r.updated ? t('AutoClaw 账号「{label}」凭据已更新', { label: r.meta.label })
              : t('AutoClaw 账号「{label}」已加入账户池', { label: r.meta.label })
          })}>{busy === 'login' ? t('登录中…') : t('短信登录添加')}</button>
      </div>
      {!!history.length && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
          <span style={{ fontSize: 12.5, color: 'var(--text-3)' }}>{t('历史手机号')}</span>
          {history.map(ph => (
            <button key={ph} type="button" className="btn sm" disabled={!!busy}
              title={t('点击发送验证码')}
              onClick={() => void run('send', async () => {
                setPhone(ph); setCode('')
                await autoclawSendCode(ph); setCodeSent(true)
                return t('验证码已发到 {phone}，填上方验证码点短信登录', { phone: maskPhoneLabel(ph) })
              })}>{maskPhoneLabel(ph)}</button>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        <select className="input" value={pasteSite} onChange={e => setPasteSite(e.target.value as 'cn' | 'intl')} style={{ width: 130 }}>
          <option value="cn">{t('国内站')}</option>
          <option value="intl">{t('国际站')}</option>
        </select>
        <input className="input" placeholder={t('粘贴 access token 或 JSON')} value={paste}
          onChange={e => setPaste(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
        <button className="btn" disabled={!!busy || !paste.trim()}
          onClick={() => void run('paste', async () => {
            const r = await autoclawAddByPaste(pasteSite, paste)
            setPaste('')
            return t('AutoClaw 账号「{label}」已加入账户池', { label: r.meta.label })
          })}>{t('粘贴添加')}</button>
      </div>
      {!accounts.length && <div style={{ fontSize: 13, color: 'var(--text-3)' }}>{t('还没有 AutoClaw 账号。')}</div>}
      <div className="acct-cards">
        {accounts.map(a => {
          const isCurrent = a.id === currentId
          const cooling = !!a.cooldownUntil && a.cooldownUntil > Date.now()
          return (
            <AccountCard key={a.id}
              platform="autoclaw" accountId={a.id} defaultName={maskPhoneLabel(a.label)} notify={notify}
              origin={siteOf(a.site).name}
              avatar="A" avatarColor="#e0653a"
              status={a.needsRelogin ? t('需重新登录') : cooling ? t('冷却中') : isCurrent ? t('使用中') : t('正常')}
              statusKind={a.needsRelogin ? 'warn' : isCurrent ? 'use' : 'ok'}
              current={isCurrent}
              showPin
              reserve={{
                value: accountReserveCredits('autoclaw', a.id),
                onChange: v => setAccountReserveCredits('autoclaw', a.id, v),
              }}
              quota={a.wallet
                ? <span className="big">{t('总积分')} <b>{Math.round(a.wallet.total).toLocaleString()}</b></span>
                : <span>{t('额度未查询')}</span>}
              signLine={(a.walletError || a.lastError) ?? undefined}
              signBad={!!(a.walletError || a.lastError)}
              actions={<>
                <button className="btn sm" disabled={busy === a.id}
                  onClick={() => void run(a.id, async () => { await refreshAutoclawWallet(a.id); return t('额度已刷新') })}>
                  {t('刷新额度')}
                </button>
                {a.needsRelogin && (
                  <button className="btn sm primary" disabled={!!busy}
                    onClick={() => void run(`relogin:${a.id}`, async () => {
                      const ph = await autoclawAccountPhone(a.id)
                      if (!ph) throw new Error(t('没存手机号，在上方输入手机号短信登录即可'))
                      setPhone(ph); await autoclawSendCode(ph); setCodeSent(true)
                      return t('验证码已发到 {phone}，填上方验证码点短信登录', { phone: maskPhoneLabel(ph) })
                    })}>{t('重新登录')}</button>
                )}
              </>}
              onRemove={() => { removeAutoclawAccount(a.id); bump() }}
              onChange={bump}
            />
          )
        })}
      </div>
    </div>
  )
}
