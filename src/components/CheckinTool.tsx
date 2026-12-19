import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CalendarCheck, ChevronDown, KeyRound, Loader2, RefreshCw, UserPlus } from 'lucide-react'
import { ToolShell } from './WorkshopView'
import { LegacyMigrationBanner } from './LegacyMigrationBanner'
import { PlatformIcon } from './PlatformIcon'
import { openExternal } from '../core/openExternal'
import { setAppBusy } from '../core/appBusy'
import {
  minimaxBeginDevice, minimaxPollDevice,
  type MinimaxDeviceFlow,
} from '../core/checkin'
import {
  migrateLegacyWorkbuddyCred, poolAccountStatuses, poolClaimOne, listPoolMeta, removePoolAccount,
  type PoolAccountStatus,
} from '../core/wbPool'
import {
  migrateLegacyMinimaxCred, listMmMeta, addMmAccount, removeMmAccount,
  mmAccountStatuses, mmClaimOne, type MmAccountStatus,
} from '../core/mmPool'
import { getAutoCheckinEnabled, readLastCheckinRun, summarizeCheckinRun, recordCheckinOutcome, recordAlreadyClaimed, clearLastCheckinRun, reconcileCheckinStatus, type CheckinRun } from '../core/checkinRun'
import { platformMeta, TOKEN_PLATFORM_IDS, type CheckinPlatformId } from '../core/checkinPlatforms'
import { CHECKIN_TAB_LABELS, checkinTabCategories, visibleCheckinTabs, readSavedCheckinTab, saveCheckinTab, resolveCheckinTab, type CheckinRegionFilter } from '../core/checkinTabs'
import { listTokenMeta, addTokenAccount, upsertTokenAccount, removeTokenAccount, loadTokenSecret, cacheTokenBalance, updateTokenAccountSecret, exportTokenCredentials, importTokenCredentials, type TokenAccountMeta } from '../core/tokenPool'
import { isQoderPlatform, beginQoderDeviceLogin, pollQoderDeviceLogin } from '../core/qoderLogin'
import { captureCheckinCredential, checkinLoginSupported, newLoginSlot } from '../core/checkinLogin'
import { t } from '../core/i18n'
import { AccountCard, checkinAutoItem, workbuddyAutoItems } from './AccountSettings'
import { saveExportFile } from '../core/saveFile'
import { getTokenStatus, claimToken } from '../core/tokenCheckin'
import { runXhxManualClaimQueue, xhxManualClaimSupported } from '../core/xhxManualClaim'
import type { CheckinStatus } from '../core/checkin'

/**
 * 每日签到工具页（v0.1.356 上线；359 WorkBuddy 走账号池；363 MiniMax 改多账号；
 * 488 账号池管理从工坊迁入本页做大页签）：两个平台都是多账号——逐个查状态、
 * 可逐个签或全部签。凭据加密只存本机（470 起运营凭据走设备本地密钥）。
 */
const PLATFORM_AVATAR: Record<string, { short: string; color: string }> = {
  workbuddy: { short: 'W', color: '#5b8def' }, minimax: { short: 'M', color: '#c0272d' },
  doubao: { short: '豆', color: '#4a7dd4' }, teleagent: { short: '天', color: '#d6455b' },
  lingxi: { short: 'W', color: '#e03e2d' }, dumate: { short: '百', color: '#306eff' },
  xiaohuanxiong: { short: '小', color: '#7a5af8' }, 'qoder-cn': { short: 'Q', color: '#3c404c' },
  'qoder-intl': { short: 'Q', color: '#3c404c' },
}

/** 平台使用说明：默认折叠，点开看凭据怎么拿、怎么用 */
function GuideFold({ id }: { id: CheckinPlatformId }) {
  const [open, setOpen] = useState(false)
  const meta = platformMeta(id)
  return (
    <div style={{ marginTop: 10, borderTop: '1px dashed var(--border)', paddingTop: 8 }}>
      <button className="btn sm ghost" style={{ padding: '2px 6px', fontSize: 12.5 }} onClick={() => setOpen(!open)}>
        <ChevronDown size={14} style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .2s' }} /> 使用说明（怎么拿凭据）
      </button>
      {open && (
        <div style={{ fontSize: 12.5, color: 'var(--text-3)', lineHeight: 1.8, marginTop: 6, padding: '0 6px' }}>
          {meta.guide.map((line, i) => <div key={i}>{line}</div>)}
        </div>
      )}
    </div>
  )
}

interface TokenRow { meta: TokenAccountMeta; status: CheckinStatus | null; error?: string }

/** 令牌类平台的通用区块：粘贴凭据添加账号，状态/签到/移除都走同一套。
 * onMetaChange：增删账号后通知父级刷新页签上的账号数。 */
function TokenPlatformSection({ id, sessionPwd, notify, onMetaChange, bare, compact, hideCheckin, hideLogin, onOpenPool }: { id: CheckinPlatformId; sessionPwd: string; notify: (m: string) => void; onMetaChange?: () => void; bare?: boolean; compact?: boolean; hideCheckin?: boolean; hideLogin?: boolean; onOpenPool?: () => void }) {
  const meta = platformMeta(id)
  const [rows, setRows] = useState<TokenRow[]>([])
  const [busy, setBusy] = useState('')
  // 全局忙碌登记（v0.1.474）：签到/添加等操作进行中登记，供更新安装等待避让
  useEffect(() => {
    setAppBusy(`checkin:${id}`, busy !== '')
    return () => setAppBusy(`checkin:${id}`, false)
  }, [busy, id])
  const [open, setOpen] = useState<boolean | null>(null)
  const [adding, setAdding] = useState(false)
  const [labelInput, setLabelInput] = useState('')
  const [secretInput, setSecretInput] = useState('')
  const [qoderAuthUrl, setQoderAuthUrl] = useState('')
  const qoderPollRef = useRef<number | null>(null)
  useEffect(() => () => { if (qoderPollRef.current) window.clearInterval(qoderPollRef.current) }, [])
  const loginSupported = checkinLoginSupported(id) || isQoderPlatform(id)

  const refreshGen = useRef(0)
  const refresh = useCallback(async () => {
    const gen = ++refreshGen.current
    const metas = listTokenMeta(id)
    setBusy('status')
    // 663：先按存储名单即时入列（保留已有状态），状态查询慢/失败也不让
    // 刚抓取添加的账号列表停在 0 个；查询完再逐个回填状态
    setRows(prev => metas.map(m => prev.find(x => x.meta.id === m.id) ?? { meta: m, status: null }))
    const out: TokenRow[] = []
    for (const m of metas) {
      try {
        const secret = await loadTokenSecret(id, m.id, sessionPwd)
        if (!secret) { out.push({ meta: m, status: null, error: '凭据解不开' }); continue }
        const rawSt = await getTokenStatus(id, secret, { onSecretRotated: ns => updateTokenAccountSecret(id, m.id, ns).then(() => undefined) })
        const st = reconcileCheckinStatus(`${meta.name} · ${m.label}`, rawSt)
        cacheTokenBalance(id, m.id, st.balance) // 674 余额落缓存，账号小窗可读
        // 683 状态同步：详情实测已签（如小浣熊今日已到账 +300）补记今日留痕，
        // 积分自动化主页读留痕算待签，不补记会主页仍待签 0/1 与详情打架
        if (st.state === 'claimed' && !hideCheckin) recordAlreadyClaimed(`${meta.name} · ${m.label}`, st.message, st.points)
        // 699：本次余额查不到（undefined）保留上次缓存显示，不明示 0/未查询
        out.push({ meta: { ...m, balance: st.balance ?? m.balance }, status: st.state === 'unknown' ? null : st, error: st.state === 'unknown' ? st.message : undefined })
      } catch (e) {
        out.push({ meta: m, status: null, error: e instanceof Error ? e.message : '状态查询失败' })
      }
    }
    // 648：旧刷新（登录窗关闭触发的 focus 刷新用旧凭据）不得覆盖新结果
    if (gen !== refreshGen.current) return
    setRows(out)
    setBusy('')
  }, [id, sessionPwd, hideCheckin])

  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    const onWake = () => { void refresh() }
    const onStorage = (e: StorageEvent) => { if (e.key === 'acm.checkin.lastRun.v1') onWake() }
    window.addEventListener('focus', onWake)
    window.addEventListener('storage', onStorage)
    window.addEventListener('acm-checkin-done', onWake)
    return () => {
      window.removeEventListener('focus', onWake)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('acm-checkin-done', onWake)
    }
  }, [sessionPwd, refresh])

  const done = rows.filter(r => r.status?.state === 'claimed').length
  const claimable = rows.filter(r => r.status?.state === 'claimable').length
  const showList = open !== null ? open : !(rows.length > 0 && done === rows.length && claimable === 0 && !rows.some(r => r.error))
  const agg = !rows.length ? '' : claimable > 0 ? `${rows.length} 个账号 · ${claimable} 个待签到` : done === rows.length ? `${rows.length} 个账号 · 今日全部已签 ✓` : `${rows.length} 个账号 · 已签 ${done}`

  const claimOne = async (row: TokenRow) => {
    setBusy(`claim:${row.meta.id}`)
    try {
      const secret = await loadTokenSecret(id, row.meta.id, sessionPwd)
      if (!secret) throw new Error('凭据解不开')
      const r = await claimToken(id, secret, { onSecretRotated: ns => updateTokenAccountSecret(id, row.meta.id, ns).then(() => undefined) })
      recordCheckinOutcome({ label: `${meta.name} · ${row.meta.label}`, outcome: 'claimed', message: r.message, points: r.points })
      notify(`${row.meta.label}：${r.message}`)
      void refresh()
    } catch (e) { notify(e instanceof Error ? e.message : '签到失败') }
    setBusy('')
  }

  // 695 小浣熊一键手动领取：开已登录工作台本人过滑块，检测到账自动关窗串下一个
  const manualClaim = async (onlyAccountId?: string) => {
    setBusy(onlyAccountId ? `manual:${onlyAccountId}` : 'manual-all')
    try {
      await runXhxManualClaimQueue({ sessionPwd, notify, onlyAccountId })
      onMetaChange?.()
      await refresh()
    } catch (e) { notify(e instanceof Error ? e.message : '打开领取窗口失败') }
    setBusy('')
  }
  const manualN = id === 'xiaohuanxiong'
    ? rows.filter(r => r.status?.state === 'unavailable' && /待手动领取/.test(r.status.message)).length : 0

  const claimAll = async () => {
    setBusy('claim-all')
    let n = 0
    for (const row of rows) {
      if (row.status?.state !== 'claimable') continue
      try {
        const secret = await loadTokenSecret(id, row.meta.id, sessionPwd)
        if (!secret) continue
        const r = await claimToken(id, secret, { onSecretRotated: ns => updateTokenAccountSecret(id, row.meta.id, ns).then(() => undefined) })
        recordCheckinOutcome({ label: `${meta.name} · ${row.meta.label}`, outcome: 'claimed', message: r.message, points: r.points })
        n++
      } catch { /* 单个失败不阻塞其余 */ }
    }
    notify(n ? `已给 ${n} 个${meta.name}账号签到` : `没有可签到的${meta.name}账号`)
    setBusy('')
    void refresh()
  }

  const submitAdd = async () => {
    if (!secretInput.trim()) return
    setBusy('add')
    try {
      const m = await addTokenAccount(id, labelInput.trim() || `${meta.name}账号`, secretInput, sessionPwd)
      // 立刻验一次凭据能不能用，坏凭据当场说清
      const st = await getTokenStatus(id, secretInput.trim())
      setAdding(false); setLabelInput(''); setSecretInput('')
      notify(st.state === 'unknown' ? `已添加「${m.label}」，但凭据验证没通过：${st.message}` : `已添加${meta.name}账号：${m.label}`)
      onMetaChange?.()
      void refresh()
    } catch (e) { notify(e instanceof Error ? e.message : '添加失败') }
    setBusy('')
  }

  const loginCapture = async (existing?: TokenRow) => {
    setBusy(existing ? `relogin:${existing.meta.id}` : 'login-capture')
    try {
      // 679 Qoder 便捷登录：官方设备授权页登录确认，轮询自动入池，不用生成粘贴 PAT
      if (isQoderPlatform(id)) {
        const flow = await beginQoderDeviceLogin(id)
        setQoderAuthUrl(flow.authUrl)
        await openExternal(flow.authUrl)
        notify(t('已打开 Qoder 官方登录页，登录授权后自动添加'))
        const deadline = Date.now() + 5 * 60_000
        await new Promise<void>((resolve, reject) => {
          const timer = window.setInterval(() => {
            if (Date.now() > deadline) {
              window.clearInterval(timer); qoderPollRef.current = null
              reject(new Error(t('登录超时（5 分钟），请重试'))); return
            }
            void pollQoderDeviceLogin(id, flow).then(async got => {
              if (!got) return
              window.clearInterval(timer); qoderPollRef.current = null
              try {
                const st = await getTokenStatus(id, got.secret)
                if (st.state === 'unknown') { reject(new Error(t('登录凭据验证没通过，未保存：{msg}', { msg: st.message }))); return }
                const label = existing?.meta.label || labelInput.trim() || got.label || `${meta.name}账号`
                const r = await upsertTokenAccount(id, label, got.secret, existing?.meta.id, { dedupeByLabel: !!(labelInput.trim() || got.label) })
                if (!listTokenMeta(id).some(m => m.id === r.meta.id)) { reject(new Error(t('账号没存进去，请重试'))); return }
                setAdding(false); setLabelInput('')
                notify(r.updated ? t('已更新「{label}」的登录凭据', { label: r.meta.label }) : t('已添加{platform}账号：{label}', { platform: meta.name, label: r.meta.label }))
                onMetaChange?.()
                setRows(prev => {
                  const row: TokenRow = { meta: r.meta, status: st, error: undefined }
                  return prev.some(x => x.meta.id === r.meta.id) ? prev.map(x => x.meta.id === r.meta.id ? row : x) : [...prev, row]
                })
                setOpen(true)
                await refresh()
                resolve()
              } catch (e) { reject(e instanceof Error ? e : new Error(t('登录获取失败，请重试'))) }
            }).catch(() => { /* 瞬时失败继续轮询到超时 */ })
          }, 2000)
          qoderPollRef.current = timer
        }).finally(() => setQoderAuthUrl(''))
        setBusy('')
        return
      }
      // 700 每账号独立存储槽位：重登用该账号原槽位，新账号用新槽位
      // 捕获后绑定，后登不覆盖先登（桌面 data store / 安卓清存储隔离）
      const slot = existing?.meta.storeSlot ?? existing?.meta.id ?? newLoginSlot()
      const cred = await captureCheckinCredential(id, slot)
      const st = await getTokenStatus(id, cred)
      if (st.state === 'unknown') { notify(t('登录凭据验证没通过，未保存：{msg}', { msg: st.message })); return }
      const label = existing?.meta.label || labelInput.trim() || `${meta.name}账号`
      const r = await upsertTokenAccount(id, label, cred, existing?.meta.id, { dedupeByLabel: !!labelInput.trim(), storeSlot: slot })
      // 663：落盘后回读确认入列，没存进去当场报错，不发假「已添加」
      if (!listTokenMeta(id).some(m => m.id === r.meta.id)) throw new Error(t('账号没存进去，请重试'))
      setAdding(false); setLabelInput('')
      notify(r.updated ? t('已更新「{label}」的登录凭据', { label: r.meta.label }) : t('已添加{platform}账号：{label}', { platform: meta.name, label: r.meta.label }))
      onMetaChange?.()
      // 648：抓取成功立刻用验证结果更新该账号卡，再 await 全量刷新，不等手动刷新
      setRows(prev => {
        const row: TokenRow = { meta: r.meta, status: st.state === 'unknown' ? null : st, error: st.state === 'unknown' ? st.message : undefined }
        return prev.some(x => x.meta.id === r.meta.id) ? prev.map(x => x.meta.id === r.meta.id ? row : x) : [...prev, row]
      })
      setOpen(true)
      await refresh()
    } catch (e) { notify(e instanceof Error ? e.message : t('登录获取失败，请重试')) }
    setBusy('')
  }

  return (
    <div style={{ marginTop: bare ? 0 : 16 }}>
      {!bare && <PlatformGroupHead id={id} />}
      <div style={bare ? undefined : { border: '1px solid var(--border)', borderRadius: 14, padding: '14px 16px', background: 'var(--panel)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', justifyContent: bare ? 'flex-end' : undefined }}>
          {!bare && <PlatformIcon id={id} />}
          {!bare && <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>{meta.name}</div>
            <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>{agg || (loginSupported ? t('还没有账号：点「登录获取」登录官方页即可') : '还没有账号：点「添加账号」，按使用说明粘贴凭据')}</div>
          </div>}
          {!bare && rows.length > 0 && <button className="btn sm ghost" onClick={() => setOpen(!showList)}>{showList ? '收起' : '展开'}</button>}
          {!hideLogin && loginSupported && (
            <button className="btn sm primary" disabled={busy === 'login-capture' || !!qoderAuthUrl} onClick={() => void loginCapture()}>
              {busy === 'login-capture' || qoderAuthUrl ? <Loader2 size={14} className="spin" /> : <KeyRound size={14} />} {qoderAuthUrl ? t('等待 Qoder 登录…') : t('登录获取')}
            </button>
          )}
          {!hideLogin && isQoderPlatform(id) && (
            <button className="btn sm ghost" disabled={adding} onClick={() => setAdding(true)}>{t('粘贴 PAT')}</button>
          )}
          {!hideLogin && !loginSupported && (
            <button className="btn sm" disabled={adding} onClick={() => setAdding(true)}><UserPlus size={14} /> 添加账号</button>
          )}
          {rows.length > 0 && (
            <button className="btn sm" disabled={busy === 'status'} onClick={() => void refresh()}>
              {busy === 'status' ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} 刷新
            </button>
          )}
          {!hideCheckin && claimable > 0 && (
            <button className="btn sm primary" disabled={busy === 'claim-all'} onClick={() => void claimAll()}>
              {busy === 'claim-all' ? <Loader2 size={14} className="spin" /> : <CalendarCheck size={14} />} 全部签到（{claimable}）
            </button>
          )}
          {!hideCheckin && manualN > 0 && xhxManualClaimSupported() && (
            <button className="btn sm primary" disabled={busy.startsWith('manual')} onClick={() => void manualClaim()}>
              {busy === 'manual-all' ? <Loader2 size={14} className="spin" /> : <CalendarCheck size={14} />} {t('逐个领取')}（{manualN}）
            </button>
          )}
        </div>

        {!hideLogin && qoderAuthUrl && (
          <div className="ws-result" style={{ marginTop: 10 }}>
            <Loader2 size={14} className="spin" /> {t('在浏览器里登录 Qoder 并确认授权，本页会自动完成添加（约 5 分钟内有效）。要加另一个号，先在浏览器里切换成那个账号再确认。')}
            <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
              <button className="btn sm" onClick={() => void openExternal(qoderAuthUrl)}>{t('重新打开登录页')}</button>
            </div>
          </div>
        )}

        {!hideLogin && adding && (
          <div className="ws-result" style={{ marginTop: 10 }}>
            <div style={{ display: 'grid', gap: 8 }}>
              {bare && <div style={{ fontSize: 12.5, color: 'var(--text-3)', lineHeight: 1.8 }}>{meta.guide.map((line, i) => <div key={i}>{line}</div>)}</div>}
              <input className="input" placeholder="账号备注名（如：我的豆包号）" value={labelInput} onChange={e => setLabelInput(e.target.value)} />
              <textarea className="input" rows={3} placeholder="把凭据粘贴到这里（Cookie / Token / PAT，按下方使用说明获取）" value={secretInput} onChange={e => setSecretInput(e.target.value)} />
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn sm primary" disabled={!secretInput.trim() || busy === 'add'} onClick={() => void submitAdd()}>
                  {busy === 'add' ? <Loader2 size={14} className="spin" /> : null} 保存并验证
                </button>
                <button className="btn sm ghost" onClick={() => { setAdding(false); setSecretInput('') }}>取消</button>
              </div>
            </div>
          </div>
        )}

        {(bare || showList) && rows.length > 0 && (
          <div className="acct-cards" style={{ marginTop: 10 }}>
            {rows.map(r => (
              <AccountCard key={r.meta.id} compact={compact}
                platform={id} accountId={r.meta.id} defaultName={r.meta.label} sessionPwd={sessionPwd} notify={notify}
                origin={t('{platform}账号', { platform: meta.name })}
                avatar={PLATFORM_AVATAR[id]?.short ?? meta.name.slice(0, 1)}
                avatarColor={PLATFORM_AVATAR[id]?.color ?? '#7c3aed'}
                status={hideCheckin
                  ? (r.error ? t('异常') : r.status ? t('可用') : '…')
                  : (r.error ? t('异常') : r.status?.state === 'claimable' ? t('待签到')
                    : r.status?.state === 'claimed' ? t('已签 ✓') : r.status?.state === 'unavailable' ? (/待手动领取|待发放/.test(r.status.message) ? t('待手动领取') : t('不可签')) : '…')}
                statusKind={r.error ? 'warn' : (hideCheckin ? !!r.status : r.status?.state === 'claimed') ? 'ok' : 'idle'}
                automation={hideCheckin ? undefined : [checkinAutoItem(id, r.meta.id, () => setRows(rs => [...rs]))]}
                quota={typeof (r.status?.balance ?? r.meta.balance) === 'number'
                  ? <span className="big">{t('余额')} <b>{Math.round((r.status?.balance ?? r.meta.balance)!).toLocaleString()}</b> {meta.unit}</span>
                  : <span>{t('余额未查询')}</span>}
                signLine={r.error ?? (hideCheckin
                  ? (r.status ? (typeof r.status.balance === 'number' ? t('额度已更新') : t('可用')) : t('状态加载中…'))
                  : (r.status ? r.status.message : t('状态加载中…')))}
                signBad={!!r.error}
                signIdle={!r.error && !r.status}
                actions={<>
                  {!hideCheckin && r.status?.state === 'claimable' && (
                    <button className="btn sm primary" disabled={busy === `claim:${r.meta.id}`}
                      onClick={() => void claimOne(r)}>
                      {busy === `claim:${r.meta.id}` ? <Loader2 size={14} className="spin" /> : <CalendarCheck size={14} />}
                      {t('签到')}{r.status.points ? ` +${r.status.points}` : ''}
                    </button>
                  )}
                  {!hideCheckin && id === 'xiaohuanxiong' && r.status?.state === 'unavailable' && /待手动领取/.test(r.status.message) && xhxManualClaimSupported() && (
                    <button className="btn sm primary" disabled={busy.startsWith('manual')}
                      onClick={() => void manualClaim(r.meta.id)}>
                      {busy === `manual:${r.meta.id}` ? <Loader2 size={14} className="spin" /> : <CalendarCheck size={14} />}
                      {t('去领取')} +300
                    </button>
                  )}
                  {r.error && !hideLogin && loginSupported && (
                    <button className="btn sm primary" disabled={busy === `relogin:${r.meta.id}`}
                      onClick={() => void loginCapture(r)}>
                      {busy === `relogin:${r.meta.id}` ? <Loader2 size={14} className="spin" /> : <KeyRound size={14} />} {t('重新登录')}
                    </button>
                  )}
                  {r.error && hideLogin && onOpenPool && (
                    <button className="btn sm primary" onClick={onOpenPool}>{t('去账户池')}</button>
                  )}
                </>}
                onRemove={() => { removeTokenAccount(id, r.meta.id); onMetaChange?.(); void refresh(); notify(t('已移除该账号（本机凭据已删除）')) }}
                onChange={() => setRows(rs => [...rs])}
              />
            ))}
          </div>
        )}

        {bare && rows.length === 0 && !adding && (
          <div style={{ fontSize: 13, color: 'var(--text-3)', marginTop: 10 }}>
            {hideLogin ? t('还没有账号，账号在账户池统一登录管理。') : t('还没有账号')}
            {hideLogin && onOpenPool && <button className="btn sm" style={{ marginLeft: 10 }} onClick={onOpenPool}>{t('去账户池')}</button>}
          </div>
        )}
        {!bare && <GuideFold id={id} />}
      </div>
    </div>
  )
}

/** 平台分组头：区域 · 分类（656 自动化开关下沉到每账号小窗，这里不再放开关） */
function PlatformGroupHead({ id }: { id: CheckinPlatformId }) {
  const meta = platformMeta(id)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '2px 4px 8px' }}>
      <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-2)', letterSpacing: 0.4 }}>{meta.regionLabel} · {meta.category}</span>
    </div>
  )
}

export function CheckinTool({ sessionPwd, onUnlock, notify, onBack, onOpenPool, onlyPlatform, pointsEntry, poolEntry, onMetaChange }: {
  sessionPwd: string
  onUnlock: (pwd: string) => void
  notify: (msg: string) => void
  /** 缺省 = 独立成页（手机端底部导航直达），不显示「返回工坊」按钮 */
  onBack?: () => void
  /** 676：积分自动化不放添加/登录按钮，空态/失效引导去账户池对应平台统一登录管理 */
  onOpenPool?: (platform?: CheckinPlatformId) => void
  /** v0.1.611：签到中心并入积分自动化后，详情内嵌单平台签到区（无页签/标题） */
  onlyPlatform?: CheckinPlatformId
  /** 661：积分自动化入口——账号小窗精简（删备注名/平台设置，只留启用+自动化+今日收益）；账户池入口不传 */
  pointsEntry?: boolean
  /** 675：账户池入口——积分签到不出现在账户池：待签到/可签到/签到按钮/
   * 全部签到/自动化/今日收益全隐藏，只留账号管理+余额+可用状态；
   * 签到只在积分自动化入口（pointsEntry）出现，全平台同口径 */
  poolEntry?: boolean
  /** 663：增删账号后通知父级（积分自动化/账户池汇总计数同步刷新） */
  onMetaChange?: () => void
}) {
  const [poolStatuses, setPoolStatuses] = useState<PoolAccountStatus[]>([])
  const [mmStatuses, setMmStatuses] = useState<MmAccountStatus[]>([])
  const [mmAuth, setMmAuth] = useState<{ authUrl: string; userCode: string } | null>(null)
  const [lastRun, setLastRun] = useState<CheckinRun | null>(() => readLastCheckinRun())
  const [runOpen, setRunOpen] = useState(false)
  const [runGroups, setRunGroups] = useState<Record<string, boolean>>({})
  useEffect(() => { setRunGroups({}) }, [lastRun?.at])
  // 清空留痕二次确认（v0.1.426）：点一次变「确认清空？」，5 秒内不点第二下自动撤回
  const [confirmClear, setConfirmClear] = useState(false)
  useEffect(() => {
    if (!confirmClear) return
    const t = window.setTimeout(() => setConfirmClear(false), 5000)
    return () => window.clearTimeout(t)
  }, [confirmClear])
  const doClearLastRun = () => {
    if (!confirmClear) { setConfirmClear(true); return }
    setConfirmClear(false)
    clearLastCheckinRun()
    setLastRun(null)
    setRunOpen(false)
    notify(getAutoCheckinEnabled()
      ? '签到记录已清空（自动签到开着，今天会再跑一次，各平台会显示已领）'
      : '签到记录已清空')
  }
  // v0.1.609：WorkBuddy 账号池页签整体迁到工坊「账号/签到」，本页只留签到本身
  const [busy, setBusy] = useState('')
  const [wbOpen, setWbOpen] = useState<boolean | null>(null)
  const [mmOpen, setMmOpen] = useState<boolean | null>(null)
  const pollRef = useRef<number | null>(null)
  // 横向页签（v0.1.403，同看剧 394 样式）：9 个平台各一个页签 + 国内外 × 功能两维筛选；
  // 页签切换状态本机记忆（acm.checkin.tab），筛选是临时的、切页不保存。
  const [activeTab, setActiveTab] = useState<CheckinPlatformId>(() => readSavedCheckinTab())
  const [regionFilter, setRegionFilter] = useState<CheckinRegionFilter>('全部')
  const [catFilter, setCatFilter] = useState('全部')
  const [tokenTick, setTokenTick] = useState(0)
  const categories = checkinTabCategories()
  const visibleTabs = visibleCheckinTabs(regionFilter, catFilter)
  const effectiveTab = onlyPlatform ?? resolveCheckinTab(activeTab, visibleTabs)
  const tokenCounts = useMemo(() => {
    const m: Partial<Record<CheckinPlatformId, number>> = {}
    for (const pid of TOKEN_PLATFORM_IDS) m[pid] = listTokenMeta(pid).length
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokenTick])
  const countFor = (id: CheckinPlatformId) => id === 'workbuddy' ? poolStatuses.length : id === 'minimax' ? mmStatuses.length : tokenCounts[id] ?? 0
  const switchTab = (id: CheckinPlatformId) => { setActiveTab(id); saveCheckinTab(id) }

  const refreshPool = useCallback(async () => {
    setBusy('wb-status')
    try {
      const rows = (await poolAccountStatuses(sessionPwd)).map(s => s.status
        ? { ...s, status: reconcileCheckinStatus(`WorkBuddy · ${s.meta.label}`, s.status) } : s)
      setPoolStatuses(rows)
      // 695：WorkBuddy 已签补记留痕带 points（100/账号），主页收益计入签到
      if (!poolEntry) for (const s of rows) {
        if (s.status?.state === 'claimed') recordAlreadyClaimed(`WorkBuddy · ${s.meta.label}`, s.status.message, s.status.points)
      }
    } finally { setBusy('') }
  }, [sessionPwd, poolEntry])

  const refreshMm = useCallback(async () => {
    setBusy('mm-status')
    try {
      const rows = (await mmAccountStatuses(sessionPwd)).map(s => s.status
        ? { ...s, status: reconcileCheckinStatus(`MiniMax · ${s.meta.label}`, s.status) } : s)
      setMmStatuses(rows)
      // 实测已签补记留痕，主页/提醒不再误报待签到（671）
      for (const s of rows) {
        if (s.status?.state === 'claimed') recordAlreadyClaimed(`MiniMax · ${s.meta.label}`, s.status.message, s.status.points)
      }
    } finally { setBusy('') }
  }, [sessionPwd])

  useEffect(() => {
    let dead = false
    void (async () => {
      await migrateLegacyWorkbuddyCred(sessionPwd || undefined).catch(() => false)
      await migrateLegacyMinimaxCred(sessionPwd || undefined).catch(() => false)
      if (dead) return
      if (listPoolMeta().length) void refreshPool()
      if (listMmMeta().length) void refreshMm()
    })()
    return () => { dead = true }
  }, [sessionPwd, refreshPool, refreshMm])

  useEffect(() => () => { if (pollRef.current) window.clearInterval(pollRef.current) }, [])

  // 与迷你窗/自动签到同步：窗口重新聚焦、或签到留痕被更新时，自动重查各账号状态
  useEffect(() => {
    const onWake = () => {
      setLastRun(readLastCheckinRun())
      setTokenTick(t => t + 1)
      if (listPoolMeta().length) void refreshPool()
      if (listMmMeta().length) void refreshMm()
    }
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'acm.checkin.lastRun.v1') onWake()
      // 菜单栏迷你窗里拨了自动签到开关 → 主页面实时跟上
    }
    window.addEventListener('focus', onWake)
    window.addEventListener('storage', onStorage)
    window.addEventListener('acm-checkin-done', onWake)
    return () => {
      window.removeEventListener('focus', onWake)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('acm-checkin-done', onWake)
    }
  }, [sessionPwd, refreshPool, refreshMm])

  // ---------- MiniMax 添加账号（设备码授权） ----------
  const startMmAuth = async () => {
    setBusy('mm-auth')
    try {
      const flow: MinimaxDeviceFlow = await minimaxBeginDevice()
      setMmAuth({ authUrl: flow.authUrl, userCode: flow.userCode })
      await openExternal(flow.authUrl)
      const deadline = Date.now() + flow.expiresIn * 1000
      const timer = window.setInterval(() => {
        if (Date.now() > deadline) {
          window.clearInterval(timer); setMmAuth(null); notify('授权码已过期，请重新连接'); return
        }
        void minimaxPollDevice(flow).then(async cred => {
          if (!cred) return
          window.clearInterval(timer)
          const meta = await addMmAccount(cred, sessionPwd)
          setMmAuth(null)
          notify(`MiniMax 已添加：${meta.label}`)
          void refreshMm()
        }).catch(e => {
          window.clearInterval(timer); setMmAuth(null)
          notify(e instanceof Error ? e.message : '授权失败')
        })
      }, flow.intervalSecs * 1000)
      pollRef.current = timer
    } catch (e) { notify(e instanceof Error ? e.message : '发起授权失败') } finally { setBusy('') }
  }

  const claimPoolOne = async (id: string, label: string) => {
    setBusy(`wb-claim:${id}`)
    try {
      const r = await poolClaimOne(sessionPwd, id)
      recordCheckinOutcome({ label: `WorkBuddy · ${label}`, outcome: 'claimed', message: r.message, points: r.points })
      notify(`${label}：${r.message}`)
      void refreshPool()
    } catch (e) { notify(e instanceof Error ? e.message : '签到失败') } finally { setBusy('') }
  }

  const claimPoolAll = async () => {
    setBusy('wb-claim-all')
    let done = 0
    for (const s of poolStatuses) {
      if (s.status?.state !== 'claimable') continue
      try {
        const r = await poolClaimOne(sessionPwd, s.meta.id)
        recordCheckinOutcome({ label: `WorkBuddy · ${s.meta.label}`, outcome: 'claimed', message: r.message, points: r.points })
        done++
      } catch { /* 单个失败不阻塞其余 */ }
    }
    notify(done ? `已给 ${done} 个 WorkBuddy 账号签到` : '没有可签到的 WorkBuddy 账号')
    void refreshPool()
    setBusy('')
  }

  const claimMmOne = async (id: string, label: string) => {
    setBusy(`mm-claim:${id}`)
    try {
      const r = await mmClaimOne(sessionPwd, id)
      recordCheckinOutcome({ label: `MiniMax · ${label}`, outcome: 'claimed', message: r.message, points: r.points })
      notify(`${label}：${r.message}`)
      void refreshMm()
    } catch (e) { notify(e instanceof Error ? e.message : '签到失败') } finally { setBusy('') }
  }

  const claimMmAll = async () => {
    setBusy('mm-claim-all')
    let done = 0
    for (const s of mmStatuses) {
      if (s.status?.state !== 'claimable') continue
      try {
        const r = await mmClaimOne(sessionPwd, s.meta.id)
        recordCheckinOutcome({ label: `MiniMax · ${s.meta.label}`, outcome: 'claimed', message: r.message, points: r.points })
        done++
      } catch { /* 单个失败不阻塞其余 */ }
    }
    notify(done ? `已给 ${done} 个 MiniMax 账号签到` : '没有可签到的 MiniMax 账号')
    void refreshMm()
    setBusy('')
  }

  const wbClaimable = poolStatuses.filter(s => s.status?.state === 'claimable').length
  const mmClaimable = mmStatuses.filter(s => s.status?.state === 'claimable').length
  const wbDone = poolStatuses.filter(s => s.status?.state === 'claimed').length
  const mmDone = mmStatuses.filter(s => s.status?.state === 'claimed').length
  const wbShowList = wbOpen ?? (wbClaimable > 0 || poolStatuses.some(x => x.error))
  const mmShowList = mmOpen ?? (mmClaimable > 0 || mmStatuses.some(x => x.error) || !!mmAuth)
  const aggText = (total: number, done: number, claimable: number) =>
    !total ? '' : claimable > 0 ? `${total} 个账号 · ${claimable} 个待签到` : done === total ? `${total} 个账号 · 今日全部已签 ✓` : `${total} 个账号 · 已签 ${done}`

  const body = (<>
      <LegacyMigrationBanner sessionPwd={sessionPwd} onUnlock={onUnlock} />

      {!onlyPlatform && (<div style={{ display: 'flex', alignItems: 'center', gap: 10, border: '1px solid var(--border)', borderRadius: 14, padding: '10px 16px', background: 'var(--panel)', marginBottom: 12 }}>
        <div style={{ flex: 1 }}>
          <b style={{ fontSize: 13.5 }}>自动签到</b>
          <span style={{ fontSize: 12.5, color: 'var(--text-3)', marginLeft: 8 }}>在账号/签到主页右上角「设置」里调度；每个账号的开关在账号设置小窗里。</span>
        </div>
      </div>)}

      {!onlyPlatform && lastRun && (
        <div style={{ marginBottom: 12, border: '1px solid var(--border)', borderRadius: 12, padding: '10px 14px', background: 'var(--panel)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-3)' }}>
            <span style={{ flex: 1, overflowWrap: 'anywhere' }}>
              最近一次签到：{new Date(lastRun.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · {summarizeCheckinRun(lastRun)}
            </span>
            <button className="btn sm ghost" style={{ flexShrink: 0 }} onClick={() => setRunOpen(!runOpen)}>{runOpen ? '收起' : '看明细'}</button>
            <button className="btn sm ghost" style={{ flexShrink: 0, color: confirmClear ? 'var(--danger, #d33)' : undefined }} onClick={doClearLastRun}>{confirmClear ? '确认清空？' : '清空'}</button>
          </div>
          {runOpen && (() => {
            // 与菜单栏迷你窗同一套分组：失败组置顶展开，组头/组尾带本平台今日总积分
            const groups: { platform: string; items: CheckinRun['items']; sum: number; errors: number; done: number }[] = []
            for (const it of lastRun.items) {
              const platform = it.label.split(' · ')[0] || it.label
              let g = groups.find(x => x.platform === platform)
              if (!g) { g = { platform, items: [], sum: 0, errors: 0, done: 0 }; groups.push(g) }
              g.items.push(it)
              if (typeof it.points === 'number') g.sum += it.points
              if (it.outcome === 'error') g.errors++
              if (it.outcome !== 'error') g.done++
            }
            const tier = (g: typeof groups[number]) => g.errors > 0 ? 0 : g.items.some(i => i.outcome === 'claimed') ? 1 : 2
            const ordered = groups.map((g, i) => ({ g, i })).sort((a, b) => tier(a.g) - tier(b.g) || a.i - b.i).map(x => x.g)
            return (
              <div style={{ marginTop: 8, display: 'grid', gap: 2 }}>
                {ordered.map(g => {
                  const open = runGroups[g.platform] ?? g.errors > 0
                  return (
                    <div key={g.platform}>
                      <div onClick={() => setRunGroups(prev => ({ ...prev, [g.platform]: !open }))}
                        style={{ display: 'flex', gap: 7, fontSize: 13, alignItems: 'baseline', cursor: 'pointer', padding: '3px 0' }}>
                        <ChevronDown size={14} style={{ flexShrink: 0, alignSelf: 'center', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .2s', color: 'var(--text-3)' }} />
                        <span style={{ fontWeight: 600 }}>{g.platform}</span>
                        {g.items.length > 1 && <span style={{ color: 'var(--text-3)', fontSize: 12 }}>×{g.items.length} 个账号</span>}
                        <span style={{ marginLeft: 'auto', display: 'flex', gap: 9, alignItems: 'baseline', whiteSpace: 'nowrap' }}>
                          {g.sum > 0 && <b style={{ color: 'var(--accent, #6c5ce7)' }}>今日 +{g.sum}</b>}
                          {g.errors > 0
                            ? <span style={{ color: 'var(--danger, #d33)', fontSize: 12.5 }}>失败 {g.errors}</span>
                            : <span style={{ color: 'var(--text-3)', fontSize: 12.5 }}>{g.done === g.items.length ? '全部已签 ✓' : `已签 ${g.done}/${g.items.length}`}</span>}
                        </span>
                      </div>
                      {open && (
                        <div style={{ display: 'grid', gap: 4, padding: '2px 0 6px 21px' }}>
                          {g.items.map((it, i) => (
                            <div key={i} style={{ display: 'flex', gap: 7, fontSize: 12.5, alignItems: 'baseline' }}>
                              <span style={{ flexShrink: 0 }}>{it.outcome === 'claimed' ? '✅' : it.outcome === 'already' ? '✓' : '⚠️'}</span>
                              <span style={{ color: 'var(--text-3)', overflowWrap: 'anywhere' }}>{it.label.includes(' · ') ? it.label.split(' · ').slice(1).join(' · ') : '账号'}</span>
                              <span style={{ marginLeft: 'auto', whiteSpace: 'nowrap', color: it.outcome === 'error' ? 'var(--danger, #d33)' : 'var(--text-2, inherit)' }}>{it.message}</span>
                            </div>
                          ))}
                          {g.sum > 0 && g.items.length > 1 && (
                            <div style={{ display: 'flex', fontSize: 12, color: 'var(--text-3)', borderTop: '1px dashed var(--border)', paddingTop: 4 }}>
                              <span>本平台今日合计</span>
                              <b style={{ marginLeft: 'auto', color: 'var(--accent, #6c5ce7)' }}>+{g.sum}</b>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          })()}
        </div>
      )}

      {!onlyPlatform && !lastRun && (
        <div style={{ marginBottom: 12, border: '1px dashed var(--border)', borderRadius: 12, padding: '10px 14px', background: 'var(--panel)', fontSize: 12.5, color: 'var(--text-3)' }}>
          还没有签到记录，签到后会在这里显示明细。
        </div>
      )}

      {!onlyPlatform && (<div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, padding: '0 4px', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12.5, color: 'var(--text-3)', flex: 1, minWidth: 200 }}>凭据只存本机、不上云：点「导出凭据」生成加密文件，传到手机后在手机 账号/签到积分自动化页签里点「导入凭据」选它即可（需同一主密码）。</span>
        <button className="btn sm" onClick={async () => {
          try { const text = await exportTokenCredentials(sessionPwd); await saveExportFile('ai-cube-checkin-credentials.json', text); notify('凭据文件已导出（主密码加密）：传到手机后在 账号/签到导入') }
          catch (e) { notify(e instanceof Error ? e.message : '导出失败') }
        }}>导出凭据</button>
        <label className="btn sm" style={{ cursor: 'pointer' }}>
          导入凭据
          <input type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={async e => {
            const f = e.target.files?.[0]; e.target.value = ''
            if (!f) return
            if (!sessionPwd) { notify('导入凭据文件需要先解锁保险箱（用导出文件的主密码解密）'); return }
            try {
              const r = await importTokenCredentials(await f.text(), sessionPwd)
              window.dispatchEvent(new Event('acm-checkin-done'))
              notify(`导入完成：新增 ${r.added} 个账号${r.skipped ? `，跳过 ${r.skipped} 个（已存在或格式不对）` : ''}`)
            } catch (err) { notify(err instanceof Error ? err.message : '导入失败') }
          }} />
        </label>
      </div>)}

      {/* 筛选 + 横向页签：嵌入积分自动化详情时不显示 */}
      {!onlyPlatform && (<>
      <div className="wt-chips" style={{ marginBottom: 8 }}>
        <span style={{ fontSize: 12.5, color: 'var(--text-3)' }}>国内外：</span>
        {(['全部', '国内', '国外'] as const).map(r => (
          <button key={r} className={`wt-chip${regionFilter === r ? ' on' : ''}`} onClick={() => setRegionFilter(r)}>{r}</button>
        ))}
        <span style={{ fontSize: 12.5, color: 'var(--text-3)', marginLeft: 10 }}>功能：</span>
        {['全部', ...categories].map(c => (
          <button key={c} className={`wt-chip${catFilter === c ? ' on' : ''}`} onClick={() => setCatFilter(c)}>{c}</button>
        ))}
      </div>
      <div className="wt-tabs" role="tablist">
        {visibleTabs.map(p => {
          const n = countFor(p.id)
          return (
            <button key={p.id} role="tab" aria-selected={effectiveTab === p.id} className={`wt-tab${effectiveTab === p.id ? ' on' : ''}`} onClick={() => switchTab(p.id)}>
              {CHECKIN_TAB_LABELS[p.id]}
              {n > 0 && <span className="wt-tab-count">{n} 个</span>}
            </button>
          )
        })}
      </div>
      </>)}

      {/* WorkBuddy：账号池 */}
      {effectiveTab === 'workbuddy' && (<>
      {!onlyPlatform && <PlatformGroupHead id="workbuddy" />}
      <div style={onlyPlatform ? undefined : { border: '1px solid var(--border)', borderRadius: 14, padding: '14px 16px', background: 'var(--panel)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', justifyContent: onlyPlatform ? 'flex-end' : undefined }}>
          {!onlyPlatform && <PlatformIcon id="workbuddy" />}
          {!onlyPlatform && <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>WorkBuddy（账号池）</div>
            <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>{aggText(poolStatuses.length, wbDone, wbClaimable) || '池里每个账号每天 100 积分，在工坊「账号/签到」里添加/管理账号'}</div>
          </div>}
          {!onlyPlatform && poolStatuses.length > 0 && (
            <button className="btn sm ghost" onClick={() => setWbOpen(!wbShowList)}>{wbShowList ? '收起' : '展开'}</button>
          )}
          {poolStatuses.length > 0 && (
            <button className="btn sm" disabled={busy === 'wb-status'} onClick={() => void refreshPool()}>
              {busy === 'wb-status' ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} 刷新
            </button>
          )}
          {!poolEntry && wbClaimable > 0 && (
            <button className="btn sm primary" disabled={busy === 'wb-claim-all'} onClick={() => void claimPoolAll()}>
              {busy === 'wb-claim-all' ? <Loader2 size={14} className="spin" /> : <CalendarCheck size={14} />} 全部签到（{wbClaimable}）
            </button>
          )}
        </div>
        {!onlyPlatform && <GuideFold id="workbuddy" />}
        {poolStatuses.length === 0 && (
          <div style={{ fontSize: 13, color: 'var(--text-3)', marginTop: 10 }}>
            {t('还没有账号，账号在账户池统一登录管理。')}
            {onOpenPool && <button className="btn sm" style={{ marginLeft: 10 }} onClick={() => onOpenPool('workbuddy')}>{t('去账户池')}</button>}
          </div>
        )}
        {(onlyPlatform || wbShowList) && (
          <div className="acct-cards" style={{ marginTop: 10 }}>
            {poolStatuses.map(s => (
              <AccountCard key={s.meta.id} compact={pointsEntry}
                platform="workbuddy" accountId={s.meta.id} defaultName={s.meta.label} sessionPwd={sessionPwd} notify={notify}
                origin={t('WorkBuddy 账号')}
                avatar="W" avatarColor="#5b8def"
                status={poolEntry
                  ? (s.error ? t('异常') : s.status ? t('可用') : '…')
                  : (s.error ? t('异常') : s.status?.state === 'claimable' ? t('待签到')
                    : s.status?.state === 'claimed' ? t('已签 ✓') : '…')}
                statusKind={s.error ? 'warn' : (poolEntry ? !!s.status : s.status?.state === 'claimed') ? 'ok' : 'idle'}
                automation={poolEntry ? undefined : workbuddyAutoItems(s.meta.id, () => setTokenTick(x => x + 1), sessionPwd, notify)}
                quota={typeof s.status?.balance === 'number'
                  ? <span className="big">{t('余额')} <b>{Math.round(s.status.balance).toLocaleString()}</b></span>
                  : <span>{t('余额未查询')}</span>}
                signLine={s.error ?? (poolEntry
                  ? (s.status ? (typeof s.status.balance === 'number' ? t('额度已更新') : t('可用')) : t('状态加载中…'))
                  : (s.status ? s.status.message : t('状态加载中…')))}
                signBad={!!s.error}
                signIdle={!s.error && !s.status}
                actions={!poolEntry && s.status?.state === 'claimable' ? (
                  <button className="btn sm primary" disabled={busy === `wb-claim:${s.meta.id}`}
                    onClick={() => void claimPoolOne(s.meta.id, s.meta.label)}>
                    {busy === `wb-claim:${s.meta.id}` ? <Loader2 size={14} className="spin" /> : <CalendarCheck size={14} />}
                    {t('签到')}{s.status.points ? ` +${s.status.points}` : ''}
                  </button>
                ) : undefined}
                onRemove={() => { removePoolAccount(s.meta.id); void refreshPool(); notify(t('已移出池子（本机凭据已删除）')) }}
                onChange={() => setTokenTick(x => x + 1)}
              />
            ))}
          </div>
        )}
      </div>
      </>)}

      {/* MiniMax：多账号 */}
      {effectiveTab === 'minimax' && (<>
      {!onlyPlatform && <div style={{ marginTop: 16 }}>
        <PlatformGroupHead id="minimax" />
      </div>}
      <div style={onlyPlatform ? undefined : { border: '1px solid var(--border)', borderRadius: 14, padding: '14px 16px', background: 'var(--panel)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', justifyContent: onlyPlatform ? 'flex-end' : undefined }}>
          {!onlyPlatform && <PlatformIcon id="minimax" />}
          {!onlyPlatform && <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>MiniMax Code（多账号）</div>
            <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>{aggText(mmStatuses.length, mmDone, mmClaimable) || '每个账号每日签到基础 400 积分，第 4 / 7 天 1,000'}</div>
          </div>}
          {!onlyPlatform && mmStatuses.length > 0 && (
            <button className="btn sm ghost" onClick={() => setMmOpen(!mmShowList)}>{mmShowList ? '收起' : '展开'}</button>
          )}
          {!pointsEntry && (
            <button className="btn sm" disabled={busy === 'mm-auth' || !!mmAuth} onClick={() => void startMmAuth()}>
              {busy === 'mm-auth' ? <Loader2 size={14} className="spin" /> : <UserPlus size={14} />} 添加账号
            </button>
          )}
          {mmStatuses.length > 0 && (
            <button className="btn sm" disabled={busy === 'mm-status'} onClick={() => void refreshMm()}>
              {busy === 'mm-status' ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} 刷新
            </button>
          )}
          {!poolEntry && mmClaimable > 0 && (
            <button className="btn sm primary" disabled={busy === 'mm-claim-all'} onClick={() => void claimMmAll()}>
              {busy === 'mm-claim-all' ? <Loader2 size={14} className="spin" /> : <CalendarCheck size={14} />} 全部签到（{mmClaimable}）
            </button>
          )}
        </div>

        {!pointsEntry && mmAuth && (
          <div className="ws-result" style={{ marginTop: 10 }}>
            <Loader2 size={14} className="spin" /> 在浏览器里确认授权（约 5 分钟内有效），本页会自动完成添加。要加另一个号，先在浏览器里切换成那个账号再确认。
            <div style={{ marginTop: 6 }}>授权码：<b style={{ fontSize: 16, letterSpacing: 2 }}>{mmAuth.userCode}</b>（页面若没自动带上，手动填它）</div>
            <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
              <button className="btn sm" onClick={() => void openExternal(mmAuth.authUrl)}>重新打开授权页</button>
              <button className="btn sm ghost" onClick={() => { if (pollRef.current) window.clearInterval(pollRef.current); setMmAuth(null) }}>取消</button>
            </div>
          </div>
        )}

        {!onlyPlatform && <GuideFold id="minimax" />}
        {mmStatuses.length === 0 && !mmAuth && (
          <div style={{ fontSize: 13, color: 'var(--text-3)', marginTop: 10 }}>
            {pointsEntry ? t('还没有账号，账号在账户池统一登录管理。') : '还没有 MiniMax 账号：点右上「添加账号」，在浏览器登录确认即可；多个号就重复添加（每次换号登录）。'}
            {pointsEntry && onOpenPool && <button className="btn sm" style={{ marginLeft: 10 }} onClick={() => onOpenPool('minimax')}>{t('去账户池')}</button>}
          </div>
        )}

        {(onlyPlatform || mmShowList) && (
          <div className="acct-cards" style={{ marginTop: 10 }}>
            {mmStatuses.map(s => (
              <AccountCard key={s.meta.id} compact={pointsEntry}
                platform="minimax" accountId={s.meta.id} defaultName={s.meta.label} sessionPwd={sessionPwd} notify={notify}
                origin={t('MiniMax 账号')}
                avatar="M" avatarColor="#c0272d"
                status={poolEntry
                  ? (s.error ? t('异常') : s.status ? t('可用') : '…')
                  : (s.error ? t('异常') : s.status?.state === 'claimable' ? t('待签到')
                    : s.status?.state === 'claimed' ? t('已签 ✓') : '…')}
                statusKind={s.error ? 'warn' : (poolEntry ? !!s.status : s.status?.state === 'claimed') ? 'ok' : 'idle'}
                automation={poolEntry ? undefined : [checkinAutoItem('minimax', s.meta.id, () => setTokenTick(x => x + 1))]}
                quota={typeof (s.status?.balance ?? s.meta.balance) === 'number'
                  ? <span className="big">{t('余额')} <b>{Math.round((s.status?.balance ?? s.meta.balance)!).toLocaleString()}</b></span>
                  : <span>{t('余额未查询')}</span>}
                signLine={s.error ?? (poolEntry
                  ? (s.status ? (typeof s.status.balance === 'number' ? t('额度已更新') : t('可用')) : t('状态加载中…'))
                  : (s.status ? s.status.message : t('状态加载中…')))}
                signBad={!!s.error}
                signIdle={!s.error && !s.status}
                actions={!poolEntry && s.status?.state === 'claimable' ? (
                  <button className="btn sm primary" disabled={busy === `mm-claim:${s.meta.id}`}
                    onClick={() => void claimMmOne(s.meta.id, s.meta.label)}>
                    {busy === `mm-claim:${s.meta.id}` ? <Loader2 size={14} className="spin" /> : <CalendarCheck size={14} />}
                    {t('签到')}{s.status.points ? ` +${s.status.points}` : ''}
                  </button>
                ) : undefined}
                onRemove={() => { removeMmAccount(s.meta.id); void refreshMm(); notify(t('已移除该 MiniMax 账号（本机凭据已删除）')) }}
                onChange={() => setTokenTick(x => x + 1)}
              />
            ))}
          </div>
        )}
      </div>
      </>)}

      {effectiveTab && TOKEN_PLATFORM_IDS.includes(effectiveTab) && (
        <TokenPlatformSection key={effectiveTab} id={effectiveTab} sessionPwd={sessionPwd} notify={notify} onMetaChange={() => { setTokenTick(t => t + 1); onMetaChange?.() }} bare={!!onlyPlatform} compact={pointsEntry} hideCheckin={poolEntry} hideLogin={pointsEntry} onOpenPool={onOpenPool ? () => onOpenPool(effectiveTab) : undefined} />
      )}
      {!effectiveTab && (
        <div style={{ fontSize: 13, color: 'var(--text-3)', marginTop: 12 }}>没有符合筛选的平台，换个筛选试试。</div>
      )}
    </>)
  if (onlyPlatform) return body
  return (
    <ToolShell wide title="积分自动化 · 签到" desc="各 AI 平台的每日签到领积分；每个平台可单独关掉自动签到。凭据加密只存本机。" onBack={onBack}>
      {body}
    </ToolShell>
  )
}
