import { isDesktopApp, isNativeApp } from './openExternal'
import { registerPlugin } from '@capacitor/core'
import { listTokenMeta, loadTokenSecret, cacheTokenBalance, updateTokenAccountSecret } from './tokenPool'
import { getTokenStatus, xhxUserId } from './tokenCheckin'
import { recordCheckinOutcome } from './checkinRun'

/**
 * 695 小浣熊一键手动领取：每日 300 自 2026-12-09 改手动滑块领取，
 * 滑块由 Ethan 本人过（不绕过验证码）。点「待手动领取」在魔方内打开
 * 该账号已登录的小浣熊工作台（池里凭据注入 cookie，逐账号隔离），
 * 前端轮询状态接口，检测到已到账自动关窗、刷新余额/今日收益，
 * 多账号连着逐个领（领完一个提示并打开下一个）。
 * 关窗未领不误报：状态仍 unavailable 就如实说未领取并停队列。
 */

export const XHX_MANUAL_CLAIM_EVENT = 'xhx-manual-claim-closed'
export const XHX_WORK_URL = 'https://xiaohuanxiong.com/work/home'

export interface XhxCookie { name: string; value: string }

/** 从池里凭据提取要注入的登录 cookie（只认 xhx_token / *raccoon_token） */
export function extractXhxCookies(secret: string): XhxCookie[] {
  const raw = secret.trim().replace(/^Bearer\s+/i, '')
  if (!raw) return []
  if (!raw.includes('=')) return [{ name: 'xhx_token', value: raw }]
  const out: XhxCookie[] = []
  for (const part of raw.split(/;\s*/)) {
    const i = part.indexOf('=')
    if (i <= 0) continue
    const name = part.slice(0, i).trim()
    const value = part.slice(i + 1).trim()
    if (!value) continue
    if ((name === 'xhx_token' || name.endsWith('raccoon_token')) && !out.some(c => c.name === name)) {
      out.push({ name, value })
    }
  }
  return out
}

/** 700 领取窗新凭据回存串号守卫（纯判定，可单测）：
 * - 新凭据查不到身份 → 不回存（验证不过不覆盖）；
 * - 目标账号身份已知且与新凭据不一致 → 串号，不回存；
 * - 目标身份未知（凭据已失效）但新凭据属于池里其他账号 → 残留串号，不回存；
 * - 其余（同号，或失效账号扫码登回本人/新号）→ 回存。 */
export function xhxFreshCredVerdict(args: {
  targetUid: string; freshUid: string; otherUids: string[]
}): 'save' | 'reject-unknown' | 'reject-other-account' {
  if (!args.freshUid) return 'reject-unknown'
  if (args.targetUid) return args.freshUid === args.targetUid ? 'save' : 'reject-other-account'
  return args.otherUids.includes(args.freshUid) ? 'reject-other-account' : 'save'
}

/**
 * 706 BUG-04：新凭据回存判定（可单测）。此前保存失败被 catch 吞掉后仍
 * 更新内存 acc.secret 并提示「已保存」，重启回旧凭据。改：持久化成功
 * 才更新内存并提示已保存；失败保留旧凭据并明示原因原文。
 */
export async function persistFreshXhxSecret(args: {
  acc: { id: string; label: string; secret: string }
  freshSecret: string
  save: (id: string, secret: string) => Promise<boolean>
  notify: (msg: string) => void
}): Promise<boolean> {
  let ok = false
  let reason = ''
  try {
    ok = await args.save(args.acc.id, args.freshSecret)
    if (!ok) reason = '本地存储写入未生效'
  } catch (e) {
    reason = e instanceof Error ? e.message : String(e)
  }
  if (ok) {
    args.acc.secret = args.freshSecret
    args.notify(`「${args.acc.label}」新登录凭据已保存，下次领取免扫码`)
    return true
  }
  args.notify(`「${args.acc.label}」新登录凭据保存失败，已保留旧凭据，下次领取可能仍需扫码（${reason}）`)
  return false
}

interface AcmManualClaimPlugin {
  manualClaim(options: { url: string; title: string; cookies: string[]; allowedHosts: string[]; accountSlot?: string }): Promise<{ outcome: string; credential?: string }>
  closeManualClaim(): Promise<void>
}

export interface XhxManualWindowResult {
  outcome: 'closed' | 'timeout'
  /** 697 兜底：窗内扫码登录后抓到的新凭据，调用方回存账户池下次免扫 */
  credential?: string
}
const AcmLoginCapture = registerPlugin<AcmManualClaimPlugin>('AcmLoginCapture')

export function xhxManualClaimSupported(): boolean {
  return isDesktopApp() || isNativeApp()
}

/** 打开领取窗，等它关闭（用户关/超时/检测到账后我们关）；失败抛原文。
 * 697：开窗注入 cookie+localStorage 登录态（695 只种 HttpOnly cookie，
 * 页面 JS 读不到、仍显示未登录要扫码）；窗内若仍需扫码，扫码后新凭据
 * 随关窗事件回传，队列回存账户池。onGuest=页面仍未登录时明示原因。 */
export async function openXhxManualClaimWindow(
  secret: string, label: string, onGuest?: () => void, accountSlot?: string,
): Promise<XhxManualWindowResult> {
  const cookies = extractXhxCookies(secret)
  if (!cookies.length) throw new Error('该账号凭据里没有小浣熊登录 token，请在账户池重新登录后再领取')
  if (isNativeApp()) {
    const r = await AcmLoginCapture.manualClaim({
      url: XHX_WORK_URL,
      title: `商汤小浣熊领取 · ${label}`,
      cookies: cookies.map(c => `${c.name}=${c.value}`),
      accountSlot,
      allowedHosts: ['xiaohuanxiong.com', 'sensetime.com', 'weixin.qq.com', 'qq.com', 'aliyun.com', 'aliyuncs.com', 'alicdn.com'],
    })
    return { outcome: r.outcome === 'timeout' ? 'timeout' : 'closed', credential: r.credential }
  }
  if (!isDesktopApp()) throw new Error('一键领取只在桌面/安卓 App 内可用，网页版请打开小浣熊页面手动领取')
  const { invoke } = await import('@tauri-apps/api/core')
  const { listen } = await import('@tauri-apps/api/event')
  return new Promise<XhxManualWindowResult>((resolve, reject) => {
    let done = false
    let guestNotified = false
    let unlisten: (() => void) | null = null
    const finish = (err: Error | null, result?: XhxManualWindowResult) => {
      if (done) return
      done = true
      unlisten?.()
      if (err) reject(err); else resolve(result ?? { outcome: 'closed' })
    }
    void listen<{ outcome: string; credential?: string }>(XHX_MANUAL_CLAIM_EVENT, e => {
      if (e.payload.outcome === 'guest') {
        if (!guestNotified) { guestNotified = true; onGuest?.() }
        return
      }
      finish(null, {
        outcome: e.payload.outcome === 'timeout' ? 'timeout' : 'closed',
        credential: e.payload.credential,
      })
    }).then(u => {
      unlisten = u
      if (done) { u(); return }
      invoke('open_xhx_manual_claim', { label, cookies, accountSlot: accountSlot ?? null })
        .catch(err => finish(new Error(err instanceof Error ? err.message : String(err))))
    }).catch(err => finish(err instanceof Error ? err : new Error('监听领取窗口失败')))
  })
}

/** 检测到已到账后主动关领取窗（桌面命令 / 安卓插件关 Activity） */
export async function closeXhxManualClaimWindow(): Promise<void> {
  try {
    if (isNativeApp()) { await AcmLoginCapture.closeManualClaim(); return }
    if (isDesktopApp()) {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('close_xhx_manual_claim')
    }
  } catch { /* 窗已关则忽略 */ }
}

export interface XhxManualClaimResult {
  claimedLabels: string[]
  stoppedLabel?: string
  stoppedReason?: string
}

/**
 * 逐个领取队列：只处理今日待手动领取的账号。
 * 单账号流程：开窗 → 每 3 秒查状态 → claimed 关窗记账；
 * 用户关窗/超时且未到账 → 停队列如实报告，不误报、不强行下一个。
 */
export async function runXhxManualClaimQueue(opts: {
  sessionPwd?: string
  notify: (msg: string) => void
  /** 只领指定账号（详情卡片单领）；缺省领全部待手动领取 */
  onlyAccountId?: string
  pollMs?: number
}): Promise<XhxManualClaimResult> {
  const metas = listTokenMeta('xiaohuanxiong')
    .filter(m => !opts.onlyAccountId || m.id === opts.onlyAccountId)
  if (!metas.length) throw new Error('还没有小浣熊账号，账号在账户池统一登录管理')
  const result: XhxManualClaimResult = { claimedLabels: [] }
  // 706 BUG-04 同口径：服务端轮换凭据回存失败不再静默，每账号明示一次
  const rotatedSaveNotified = new Set<string>()
  const onRotated = (id: string, label: string) => async (ns: string): Promise<void> => {
    let ok = false
    let reason = ''
    try {
      ok = await updateTokenAccountSecret('xiaohuanxiong', id, ns)
      if (!ok) reason = '本地存储写入未生效'
    } catch (e) {
      reason = e instanceof Error ? e.message : String(e)
    }
    if (!ok && !rotatedSaveNotified.has(id)) {
      rotatedSaveNotified.add(id)
      opts.notify(`「${label}」轮换后的新凭据保存失败，已保留旧凭据，下次领取可能需扫码（${reason}）`)
    }
  }
  const queue: { id: string; label: string; secret: string; slot: string }[] = []
  for (const m of metas) {
    const secret = await loadTokenSecret('xiaohuanxiong', m.id, opts.sessionPwd)
    if (!secret) { result.stoppedLabel = m.label; result.stoppedReason = '凭据解不开'; continue }
    const st = await getTokenStatus('xiaohuanxiong', secret, {
      onSecretRotated: onRotated(m.id, m.label),
    })
    cacheTokenBalance('xiaohuanxiong', m.id, st.balance)
    if (st.state === 'claimed') continue
    if (st.state !== 'unavailable') {
      // 699：凭据失效（unknown）不开领取窗假装注入成功，明示重登一次
      // 回存后免扫；其他账号照常排队领取，不被失效账号堵住
      result.stoppedLabel = m.label
      result.stoppedReason = st.message
      opts.notify(`「${m.label}」${st.message}`)
      continue
    }
    queue.push({ id: m.id, label: m.label, secret, slot: m.storeSlot ?? m.id })
  }
  if (!queue.length) {
    if (!result.stoppedReason) opts.notify('小浣熊今日积分已全部到账')
    return result
  }
  for (let idx = 0; idx < queue.length; idx++) {
    const acc = queue[idx]
    opts.notify(`已打开「${acc.label}」的小浣熊领取页，过滑块即可（${idx + 1}/${queue.length}）`)
    let claimed = false
    let windowClosed = false
    const openPromise = openXhxManualClaimWindow(acc.secret, acc.label, () => {
      opts.notify(`「${acc.label}」凭据已失效、页面未登录，扫码重新登录一次即可，登录后新凭据会自动保存、下次免扫`)
    }, acc.slot).then(r => { windowClosed = true; return r })
    // 轮询检测到账（窗开着期间）；关窗后做最后一查再定性
    while (!windowClosed && !claimed) {
      await new Promise(r => setTimeout(r, opts.pollMs ?? 3000))
      if (windowClosed) break
      const st = await getTokenStatus('xiaohuanxiong', acc.secret, {
        onSecretRotated: onRotated(acc.id, acc.label),
      }).catch(() => null)
      if (st?.state === 'claimed') {
        claimed = true
        cacheTokenBalance('xiaohuanxiong', acc.id, st.balance)
        recordCheckinOutcome({
          label: `商汤小浣熊 · ${acc.label}`, outcome: 'claimed',
          message: st.message, points: st.points || 300,
        })
        await closeXhxManualClaimWindow()
      }
    }
    const winResult = await openPromise
    const outcome = winResult.outcome
    // 697 兜底回存：窗内扫码登录抓到新 token 且与池里不同，验证可用后
    // 回存该账号，下次领取免扫；验证不过不覆盖旧凭据。
    if (winResult.credential) {
      const fresh = extractXhxCookies(winResult.credential)
      const old = extractXhxCookies(acc.secret)
      if (fresh.length && fresh[0].value !== old[0]?.value) {
        // 700：回存前按服务端用户 id 校验目标账号——700 前只验「新凭据
        // 能用」，共享 store 里残留的旧账号 token 会被当新凭据覆盖到
        // 本账号上（两账号变同号、只能登一个领取）。串号/查不到身份
        // 都不覆盖，明示原因。
        const [targetUid, freshUid] = await Promise.all([
          xhxUserId(acc.secret), xhxUserId(fresh[0].value),
        ])
        const otherUids: string[] = []
        if (!targetUid && freshUid) {
          for (const m of listTokenMeta('xiaohuanxiong')) {
            if (m.id === acc.id) continue
            const sec = await loadTokenSecret('xiaohuanxiong', m.id, opts.sessionPwd).catch(() => null)
            if (sec) { const u = await xhxUserId(sec); if (u) otherUids.push(u) }
          }
        }
        const verdict = xhxFreshCredVerdict({ targetUid, freshUid, otherUids })
        if (verdict === 'save') {
          const vst = await getTokenStatus('xiaohuanxiong', fresh[0].value).catch(() => null)
          if (vst && vst.state !== 'unknown') {
            // 706 BUG-04：保存成功才更新内存并提示已保存，失败保留旧凭据明示原因
            await persistFreshXhxSecret({
              acc,
              freshSecret: fresh[0].value,
              save: (id, secret) => updateTokenAccountSecret('xiaohuanxiong', id, secret),
              notify: opts.notify,
            })
          } else {
            opts.notify(`「${acc.label}」新登录凭据验证未通过，未保存，已保留旧凭据；请在账户池重新登录一次`)
          }
        } else if (verdict === 'reject-other-account') {
          opts.notify(`「${acc.label}」领取页登录的是另一个小浣熊账号，未覆盖该账号凭据；请在账户池对该账号重新登录一次`)
        }
      }
    }
    if (!claimed) {
      // 关窗瞬间可能刚领完，最后一查定性，防误报未领取
      const st = await getTokenStatus('xiaohuanxiong', acc.secret).catch(() => null)
      if (st?.state === 'claimed') {
        claimed = true
        cacheTokenBalance('xiaohuanxiong', acc.id, st.balance)
        recordCheckinOutcome({
          label: `商汤小浣熊 · ${acc.label}`, outcome: 'claimed',
          message: st.message, points: st.points || 300,
        })
      }
    }
    if (claimed) {
      result.claimedLabels.push(acc.label)
      const next = queue[idx + 1]
      opts.notify(next
        ? `「${acc.label}」已到账，继续下一个「${next.label}」`
        : `「${acc.label}」已到账，小浣熊今日积分领完`)
      continue
    }
    result.stoppedLabel = acc.label
    result.stoppedReason = outcome === 'timeout'
      ? '领取窗口超时（10 分钟）未检测到到账'
      : '窗口已关闭，未检测到到账（还没领取或滑块未完成）'
    opts.notify(`「${acc.label}」${result.stoppedReason}`)
    break
  }
  return result
}
