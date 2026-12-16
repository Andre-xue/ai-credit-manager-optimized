import { useState } from 'react'
import { currentAccountId } from '../core/poolCore'
import { accountReserveCredits, setAccountReserveCredits } from '../core/accountSettings'
import { AccountCard } from './AccountSettings'
import { listMarvisAccounts, loginMarvis, refreshMarvisWallet, removeMarvisAccount } from '../core/marvis'
import { t } from '../core/i18n'

export type MarvisPage = 'qq' | 'wx'

/**
 * Marvis 账户池管理（v0.1.638；666 照预览 marvis-qq-wei-xin-fen-zu-yu-lan
 * 原封不动还原）：QQ 账号与微信账号各占整个页面，等宽双半页签整页切换
 * （QQ 蓝/微信青选中整块填色，页签带计数+失效警告），每页只留本类一个
 * 添加按钮、分组头汇总（可用合计+需重新登录数）、账号卡网格（桌面三列
 * 等高底对齐/手机单列）、底部翻页行。计数/合计/失效数由真实账号算。
 */
export function MarvisPoolPanel({ notify, page, onPage }: {
  notify: (msg: string) => void
  page: MarvisPage
  onPage: (p: MarvisPage) => void
}) {
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState('')
  const accounts = listMarvisAccounts()
  void nonce
  const bump = () => setNonce(n => n + 1)

  const doLogin = async (kind: MarvisPage) => {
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
  const groups: Record<MarvisPage, typeof accounts> = {
    qq: accounts.filter(a => a.loginType === '1'),
    wx: accounts.filter(a => a.loginType !== '1'),
  }
  const meta: Record<MarvisPage, { label: string; icon: string; color: string; add: string; busyAdd: string }> = {
    qq: { label: t('QQ 账号'), icon: 'Q', color: '#2f4fd0', add: t('QQ 登录添加'), busyAdd: t('等待 QQ 登录…') },
    wx: { label: t('微信账号'), icon: t('微'), color: '#2f9c8a', add: t('微信扫码添加'), busyAdd: t('等待微信扫码…') },
  }
  const cur = groups[page]
  const curMeta = meta[page]
  const other: MarvisPage = page === 'qq' ? 'wx' : 'qq'
  const availSum = cur.reduce((s, a) => s + (a.wallet?.avail ?? 0), 0)
  const availKnown = cur.some(a => a.wallet)
  const reloginN = cur.filter(a => a.needsRelogin).length

  const switchPage = (p: MarvisPage) => {
    onPage(p)
    // 预览：切页主区滚回顶部
    document.querySelector('.main-scroll, main')?.scrollTo({ top: 0 })
    window.scrollTo({ top: 0 })
  }

  return (
    <div>
      <div className="marvis-pagetabs" role="tablist" aria-label={t('账号类型整页切换')}>
        {(['qq', 'wx'] as MarvisPage[]).map(p => {
          const g = groups[p]
          const bad = g.filter(a => a.needsRelogin).length
          const selected = page === p
          return (
            <button key={p} type="button" role="tab" aria-selected={selected}
              className={`marvis-pagetab${selected ? ' selected' : ''}`}
              style={selected ? { background: meta[p].color } : undefined}
              onClick={() => switchPage(p)}>
              <span className="marvis-pagetab-icon" style={selected ? undefined : { background: meta[p].color }}>{meta[p].icon}</span>
              <span className="marvis-pagetab-label">{meta[p].label}</span>
              <span className="marvis-pagetab-count">{t('{n} 个', { n: g.length })}</span>
              {bad > 0 && <span className="marvis-pagetab-warn">{t('{n} 个需重新登录', { n: bad })}</span>}
            </button>
          )
        })}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '12px 0' }}>
        <button className="btn primary" disabled={!!busy} onClick={() => void doLogin(page)}>
          {busy === page ? curMeta.busyAdd : curMeta.add}
        </button>
      </div>
      <div className="marvis-page">
        <div className="marvis-group-head">
          <span className="marvis-group-icon" style={{ background: curMeta.color }}>{curMeta.icon}</span>
          <h2>{curMeta.label}</h2>
          <span className="home-pill">{t('{n} 个', { n: cur.length })}</span>
          <span className="marvis-group-sum">
            {t('可用合计')} {availKnown ? fmt(availSum) : '—'}
            {' · '}
            {reloginN > 0
              ? <span className="marvis-sum-bad">{t('{n} 个需重新登录', { n: reloginN })}</span>
              : t('全部正常')}
          </span>
        </div>
        {!cur.length && (
          <div style={{ fontSize: 13, color: 'var(--text-3)', padding: '14px 0' }}>
            {t('还没有{label}，点上方登录添加。', { label: curMeta.label })}
          </div>
        )}
        <div className="acct-cards marvis-cards">
          {cur.map(a => {
            const isCurrent = a.id === currentId
            const cooling = !!a.cooldownUntil && a.cooldownUntil > Date.now()
            return (
              <AccountCard key={a.id}
                platform="marvis" accountId={a.id} defaultName={a.label} notify={notify}
                origin={curMeta.label}
                avatar={curMeta.icon} avatarColor={page === 'qq' ? '#2456c8' : '#12a594'}
                status={a.needsRelogin ? t('需重新登录') : cooling ? t('冷却中') : isCurrent ? t('使用中') : t('正常')}
                statusKind={a.needsRelogin ? 'warn' : isCurrent ? 'use' : 'ok'}
                current={isCurrent}
                showPin
                reserve={{
                  value: accountReserveCredits('marvis', a.id),
                  onChange: v => setAccountReserveCredits('marvis', a.id, v),
                }}
                quota={a.wallet ? (<>
                  <span className="big">{t('余额')} <b>{fmt(a.wallet.avail)}</b></span>
                  <span>{t('已用')} <b>{fmt(a.wallet.used)}</b></span>
                  <span>{t('总量')} <b>{fmt(a.wallet.total)}</b></span>
                </>) : <span>{t('余额未查询')}</span>}
                signLine={(a.walletError || a.lastError)
                  ?? (a.wallet ? `${a.wallet.resetEstimated ? t('预计') : ''} ${new Date(a.wallet.resetAt).toLocaleString()} ${t('重置')}` : t('状态加载中…'))}
                signBad={!!(a.walletError || a.lastError)}
                actions={<>
                  <button className="btn sm" disabled={busy === a.id} onClick={() => void refresh(a.id)}>{t('刷新额度')}</button>
                  {a.needsRelogin && (
                    <button className="btn sm primary" disabled={!!busy}
                      onClick={() => void doLogin(page)}>{t('重新登录')}</button>
                  )}
                </>}
                onRemove={() => { removeMarvisAccount(a.id); bump() }}
                onChange={bump}
              />
            )
          })}
        </div>
        <div className="marvis-pager">
          <span>{t('第 {n} 页 · {label} / 共 2 页', { n: page === 'qq' ? 1 : 2, label: curMeta.label })}</span>
          <button type="button" className="btn" onClick={() => switchPage(other)}>
            {page === 'qq' ? t('去微信账号页 →') : t('← 回 QQ 账号页')}
          </button>
        </div>
      </div>
    </div>
  )
}
