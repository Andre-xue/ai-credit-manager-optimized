/**
 * 整罐 Cookie 凭据瘦身（686 DuMate 首创，691 扩到灵犀/豆包）：
 * 整罐里大半是统计/追踪项，凭据体积大、加密后整表重写最容易撞
 * localStorage 配额，登录成功却存不进去（690 灵犀真机：凭据抓到、
 * 保存报本地存储写入未生效）。只留会话相关 cookie；体积不大时整罐
 * 保留（689 教训：瘦身可能删掉验证必需的非标准名 cookie），
 * 瘦身后若丢了必需会话 cookie 则回退整罐，不拿可用性换体积。
 */

// 注意不含裸 sid：百度 H_PS_PSSID 等统计 cookie 含 sid 子串，686 已实证须删
const KEEP_WORD = /(session|token|auth|login|user|csrf)/i

const PLATFORM_KEEP: Record<string, { keep: RegExp; required: string[] }> = {
  dumate: { keep: /^(bce-|bduss|stoken|baiduid|signin_uc|cas|passport)/i, required: ['bce-user-info'] },
  lingxi: { keep: /^(wps_|kso_|kdocs|uid$)/i, required: [] },
  doubao: { keep: /^(sessionid|sid_|uid_tt|passport|msToken)/i, required: [] },
}

export function slimWholeJarCredential(platform: string, cred: string): string {
  const cfg = PLATFORM_KEEP[platform]
  if (!cfg || !cred.includes('=')) return cred
  // 小体积整罐保留防瘦身误删必需 cookie（689 口径）
  if (cred.length <= 6000) return cred
  const parts = cred.split(/;\s*/).filter(p => {
    const i = p.indexOf('=')
    if (i <= 0) return false
    const name = p.slice(0, i).trim()
    return cfg.keep.test(name) || KEEP_WORD.test(name)
  })
  if (!parts.length) return cred
  const slim = parts.join('; ')
  for (const req of cfg.required) {
    if (cred.includes(`${req}=`) && !slim.includes(`${req}=`)) return cred
  }
  // 灵犀/豆包必需会话 cookie 任一在瘦身后仍在才采用瘦身版
  if (platform === 'lingxi' && /(wps_sid|kso_sid)=/.test(cred) && !/(wps_sid|kso_sid)=/.test(slim)) return cred
  if (platform === 'doubao' && /(sessionid|sid_tt|uid_tt)/.test(cred) && !/(sessionid|sid_tt|uid_tt)/.test(slim)) return cred
  return slim
}

/** 686 兼容出口：DuMate 瘦身（checkinLogin 与旧测试引用） */
export function slimDumateCredential(cred: string): string {
  return slimWholeJarCredential('dumate', cred)
}
