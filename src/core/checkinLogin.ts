import { platformMeta, type CheckinLoginConfig, type CheckinPlatformId } from './checkinPlatforms'
import { isDesktopApp, isNativeApp } from './openExternal'
import { registerPlugin } from '@capacitor/core'

export const CHECKIN_LOGIN_EVENT = 'checkin-login-captured'

export interface CapturedCookie { name: string; value: string }

/** 从 cookie 列表按平台配置提取凭据；未登录/缺目标返回 null */
export function extractCredential(cfg: CheckinLoginConfig, cookies: CapturedCookie[]): string | null {
  const clean = cookies.filter(c => c.name && c.value && c.name !== 'acm_doc_cookie')
  // document.cookie 桥接（绕 cookies_for_url 域名/Path 过滤，非 HttpOnly 部分）
  const docBridge = cookies.find(c => c.name === 'acm_doc_cookie' && c.value)
  if (docBridge) {
    let raw = docBridge.value
    try { raw = decodeURIComponent(raw) } catch { /* 原样 */ }
    for (const part of raw.split(/;\s*/)) {
      const i = part.indexOf('=')
      if (i > 0 && !clean.some(c => c.name === part.slice(0, i).trim())) {
        clean.push({ name: part.slice(0, i).trim(), value: part.slice(i + 1).trim() })
      }
    }
  }
  if (!clean.length) return null
  if (cfg.mode === 'value') {
    for (const name of cfg.cookieNames ?? []) {
      const hit = clean.find(c => c.name === name)
      if (hit) return hit.value
    }
    for (const suffix of cfg.cookieNameSuffixes ?? []) {
      const hit = clean.find(c => c.name.endsWith(suffix))
      if (hit) return hit.value
    }
    // localStorage 桥接回传（桌面注入脚本写 acm_ls_capture cookie）
    const bridge = clean.find(c => c.name === 'acm_ls_capture')
    if (bridge && cfg.storageKeys?.length) {
      try { return decodeURIComponent(bridge.value) } catch { return bridge.value }
    }
    return null
  }
  if (cfg.requiredAny?.length && !cfg.requiredAny.some(n => clean.some(c => c.name === n))) return null
  if (cfg.requiredAll?.length && !cfg.requiredAll.every(n => clean.some(c => c.name === n))) return null
  return clean.map(c => `${c.name}=${c.value}`).join('; ')
}

/**
 * 690 前端兜底：整罐模式下 required 会话 cookie 读不到（父域/HttpOnly
 * 限制）但已有登录证据（uid 出现）时，整罐原样交验证接口裁决，不在
 * 前端先判死；没登录证据仍返回 null。桌面关窗/超时恢复同口径。
 */
export function wholeJarFallback(cfg: CheckinLoginConfig, raw: string): string | null {
  if (cfg.mode !== 'whole' || !raw) return null
  const parts = raw.split(/;\s*/).filter(p => {
    const i = p.indexOf('=')
    if (i <= 0) return false
    const name = p.slice(0, i).trim()
    return name !== 'acm_doc_cookie' && name !== 'acm_ls_capture' && name !== 'acm_capture_now' && p.slice(i + 1).trim()
  })
  if (!parts.some(p => p.slice(0, p.indexOf('=')).trim() === 'uid')) return null
  return parts.join('; ')
}

/** 安卓 CookieManager 返回整串，解析后走同一提取逻辑 */
export function extractCredentialFromString(cfg: CheckinLoginConfig, raw: string): string | null {
  const cookies: CapturedCookie[] = []
  for (const part of raw.split(/;\s*/)) {
    const i = part.indexOf('=')
    if (i > 0) cookies.push({ name: part.slice(0, i).trim(), value: part.slice(i + 1).trim() })
  }
  return extractCredential(cfg, cookies)
}

/**
 * DuMate 凭据瘦身（686）：整罐百度 cookie 里大半是统计/追踪项，凭据体积
 * 大、加密落盘最容易撞本地存储上限，登录成功却存不进去。只留会话相关
 * （bce-*、BDUSS/STOKEN/BAIDUID、SIGNIN_UC 及 session/token/auth/login/
 * user 类），签到接口要的 bce-user-info 与会话标记都在保留集内。
 */
export function slimDumateCredential(cred: string): string {
  const keep = /^(bce-|bduss|stoken|baiduid|signin_uc|cas|passport)/i
  const keepWord = /(session|token|auth|login|user)/i
  const parts = cred.split(/;\s*/).filter(p => {
    const i = p.indexOf('=')
    if (i <= 0) return false
    const name = p.slice(0, i).trim()
    return keep.test(name) || keepWord.test(name)
  })
  const slim = parts.length ? parts.join('; ') : cred
  // 689：瘦身可能删掉验证必需的非标准名 cookie；体积不大时整罐保留
  return cred.length <= 6000 ? cred : slim
}

export function checkinLoginSupported(id: CheckinPlatformId): boolean {
  return !!platformMeta(id).login && (isDesktopApp() || isNativeApp())
}

interface AcmLoginCapturePlugin {
  capture(options: { url: string; cookieUrl: string; cookieUrls: string[]; storageKeys: string[]; allowedHosts: string[]; cookieNames: string[]; cookieNameSuffixes: string[]; successPathPrefixes: string[]; requiredAny: string[]; requiredAll: string[]; mode: string; title: string }): Promise<{ cookie: string }>
}
const AcmLoginCapture = registerPlugin<AcmLoginCapturePlugin>('AcmLoginCapture')

/** 打开官方登录页并等凭据抓到；失败抛中文原因（超时/关窗/不支持） */
export async function captureCheckinCredential(id: CheckinPlatformId): Promise<string> {
  const meta = platformMeta(id)
  const cfg = meta.login
  if (!cfg) throw new Error(`${meta.name}凭据是个人访问令牌（PAT），没有可抓的登录 Cookie，请按使用说明生成后粘贴`)
  if (isNativeApp()) {
    const r = await AcmLoginCapture.capture({
      url: cfg.loginUrl, cookieUrl: cfg.cookieUrl, cookieUrls: cfg.cookieUrls ?? [cfg.cookieUrl],
      storageKeys: cfg.storageKeys ?? [], allowedHosts: cfg.allowedHosts,
      cookieNames: cfg.cookieNames ?? [], cookieNameSuffixes: cfg.cookieNameSuffixes ?? [], successPathPrefixes: cfg.successPathPrefixes ?? [], requiredAny: cfg.requiredAny ?? [], requiredAll: cfg.requiredAll ?? [], mode: cfg.mode,
      title: `${meta.name}登录`,
    })
    const cred = extractCredentialFromString(cfg, r.cookie || '') ?? wholeJarFallback(cfg, r.cookie || '')
    if (!cred) throw new Error('没抓到登录凭据，请确认已登录成功后重试')
    return id === 'dumate' ? slimDumateCredential(cred) : cred
  }
  if (!isDesktopApp()) throw new Error('登录获取只在桌面/安卓 App 内可用，网页版请粘贴凭据')
  const { invoke } = await import('@tauri-apps/api/core')
  const { listen } = await import('@tauri-apps/api/event')
  return new Promise<string>((resolve, reject) => {
    let done = false
    let unlisten: (() => void) | null = null
    const timer = window.setTimeout(() => finish(new Error('登录超时（5 分钟），请重试')), 5 * 60_000)
    const finish = (err: Error | null, cred?: string) => {
      if (done) return
      done = true
      window.clearTimeout(timer)
      unlisten?.()
      if (err) reject(err); else resolve(cred!)
    }
    void listen<{ platform: string; outcome: string; credential?: string; message?: string }>(CHECKIN_LOGIN_EVENT, e => {
      if (e.payload.platform !== id) return
      if (e.payload.outcome === 'captured' && e.payload.credential) finish(null, id === 'dumate' ? slimDumateCredential(e.payload.credential) : e.payload.credential)
      else finish(new Error(e.payload.message || '登录未完成，请重试'))
    }).then(u => {
      unlisten = u
      if (done) { u(); return }
      const open = (retry: boolean) => {
        invoke('open_checkin_login', { platform: id }).catch(err => {
          const msg = err instanceof Error ? err.message : String(err)
          // 684：旧登录窗未销毁干净时 Tauri 报 label already exists，稍等重试一次
          if (retry && msg.includes('already exists')) { window.setTimeout(() => open(false), 900); return }
          finish(new Error(msg))
        })
      }
      open(true)
    }).catch(err => finish(err instanceof Error ? err : new Error('监听登录结果失败')))
  })
}
