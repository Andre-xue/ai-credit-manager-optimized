// 网络错误人话化（v0.1.719）：reqwest/fetch 原文带完整 URL+查询参数
// （device_id/fp/web_tab_id 等）糊脸且无可读原因。统一收口：
// 去掉 URL 参数只留主机，按超时/连接/TLS/DNS 分类给人话+可操作提示。
// 全平台共用（httpCall 传输层 + adapters.errorText 展示层双保险）。

/** 把文本里所有 URL 的查询串/片段剥掉，只留 scheme://host/path */
export function stripUrlParams(text: string): string {
  return (text ?? '').replace(/https?:\/\/[^\s)'"<>]+/gi, (m) => {
    try {
      const u = new URL(m)
      return `${u.protocol}//${u.host}${u.pathname}`
    } catch {
      return m.split(/[?#]/)[0]
    }
  })
}

function hostOf(text: string): string {
  const m = /https?:\/\/([^/\s)'"<>]+)/i.exec(text ?? '')
  return m ? m[1] : ''
}

/**
 * 网络类错误 → 人话。非网络类只剥 URL 参数原样返回（不吞真实业务错误）。
 * hostHint 优先于从原文抠主机（原文已被 Rust 侧剥过时靠它）。
 */
export function friendlyNetworkError(raw: unknown, hostHint?: string): string {
  const text = raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : String((raw as { message?: unknown })?.message ?? raw ?? '')
  if (!text) return '请求失败，原因未知'
  const host = hostHint || hostOf(text)
  const where = host ? `连不上 ${host}` : '网络请求失败'
  const t = text.toLowerCase()
  if (/timed out|timeout|超时|deadline/.test(t)) {
    return `${where}：请求超时。可能是代理/Clash 把该域名绕去了国外节点，或网络不通；切规则模式（国内直连）后点刷新重试`
  }
  if (/dns|name resolution|failed to lookup|域名解析|nodename|getaddrinfo/.test(t)) {
    return `${where}：域名解析失败。检查网络/DNS，或代理软件的 fake-IP 设置后重试`
  }
  if (/certificate|tls|ssl|handshake/.test(t)) {
    return `${where}：TLS 连接失败。可能是代理拦截了加密连接，关掉代理或切规则模式后重试`
  }
  if (/error sending request|connection refused|connection reset|connection closed|connect error|failed to fetch|load failed|networkerror|network error|请求失败/.test(t)) {
    return `${where}：连接没建立起来。可能是代理/Clash 路由问题（全局模式会把国内域名绕去国外节点），切规则模式后点刷新重试；仍不行再重新登录`
  }
  return stripUrlParams(text).slice(0, 300)
}

export function isNetworkErrorText(text: string): boolean {
  return /error sending request|timed out|timeout|connection (refused|reset|closed)|failed to fetch|load failed|networkerror|dns|certificate|tls|handshake/i.test(text ?? '')
}
