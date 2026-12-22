// 应用更新：按平台走各自的更新机制。
// - 桌面 Tauri：官方 updater（检查 → 下载安装 → 重启）
// - Docker/Web：网页无法操作宿主容器/服务器，用 GitHub Releases 检查版本 + 给出可复制的更新指令
// - 微信小程序：wx.getUpdateManager() 官方更新（检查 → 下载 → 重启）
// - 安卓 APK：给出下载最新 APK 的链接（无法静默安装，需用户确认）

import { isDesktopApp, isNativeApp } from './openExternal'
import { withStallWatchdog, UpdateStallError } from './updateStall'
import { readPref, writePref } from './localStore'

import pkg from '../../package.json'

/** 当前版本直接取自 package.json，避免手写常量过期 */
export const APP_VERSION = pkg.version

const REPO = 'Andre-xue/ai-credit-manager-optimized'
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases/latest`
const RELEASES_LIST_API = `https://api.github.com/repos/${REPO}/releases?per_page=10`
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`
/** Tauri 更新清单直链：走 Release 资产 CDN，不经过 api.github.com（未认证 60 次/小时/IP，极易触发限流） */
const LATEST_JSON_URL = `https://github.com/${REPO}/releases/latest/download/latest.json`

/** 更新镜像（v0.1.346；v0.1.702 安全收口 SEC-01/BUG-11）：镜像只加速
 * 下载字节，不决定版本与哈希——latest.json 版本判定以 GitHub 直连为准，
 * 直连不可达时须至少两个镜像给出逐字一致的清单才采信（多源一致）；
 * 安装包在 Rust 侧用内置公钥验 minisign 签名后才安装。 */
export const UPDATE_MIRROR_PREFIXES = [
  'https://gh-proxy.com/https://github.com',
  'https://ghproxy.net/https://github.com',
  'https://ghfast.top/https://github.com',
  'https://github.com',
]
const LATEST_JSON_MIRRORS = UPDATE_MIRROR_PREFIXES.slice(0, 3).map(p => `${p}/${REPO}/releases/latest/download/latest.json`)

/** 拉一个文本 URL：安卓原生端走 CapacitorHttp（原生网络栈、无 CORS 限制）；其余走 fetch */
export async function fetchUrlText(url: string, timeoutMs = 8000): Promise<string> {
  if (isNativeApp()) {
    const { CapacitorHttp } = await import('@capacitor/core')
    const res = await Promise.race([
      CapacitorHttp.request({ url, method: 'GET', responseType: 'text', connectTimeout: timeoutMs, readTimeout: timeoutMs }),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs + 1000)),
    ]) as { status: number; data: unknown }
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`)
    return typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
  }
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: ctl.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.text()
  } finally { clearTimeout(timer) }
}

export type LatestJsonSource = 'direct' | 'mirror'
export interface LatestJsonResult { source: LatestJsonSource; text: string }

/**
 * latest.json 权威判定（v0.1.702，SEC-01/BUG-11）：GitHub 直连结果
 * 优先；直连不可达时，至少两个镜像逐字一致才采信；单个镜像先到
 * 先用（旧 Promise.any 竞速）已废弃——单个第三方镜像不得决定
 * 「哪个版本算最新」。无权威结果返回 null，由调用方回退官方通道/API。
 */
export function pickAuthoritativeLatestJson(results: LatestJsonResult[]): string | null {
  const valid = results.filter(r => parseLatestJson(r.text))
  const direct = valid.find(r => r.source === 'direct')
  if (direct) return direct.text
  const counts = new Map<string, number>()
  for (const r of valid) {
    if (r.source !== 'mirror') continue
    const key = r.text.trim()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  for (const [text, n] of counts) if (n >= 2) return text
  return null
}

/**
 * 并发拉 latest.json（直连 + 3 镜像，单源 6 秒超时），按
 * pickAuthoritativeLatestJson 的口径定论：直连先到用直连，双镜像
 * 一致先形成用多源一致结果；单个镜像抢先返回不予定论，继续等
 * 直连或第二个一致镜像。全部失败/不一致返回 null。
 */
export async function fetchAuthoritativeLatestJson(timeoutMs = 6000): Promise<string | null> {
  const sources: Array<{ source: LatestJsonSource; url: string }> = [
    { source: 'direct', url: LATEST_JSON_URL },
    ...LATEST_JSON_MIRRORS.map(url => ({ source: 'mirror' as const, url })),
  ]
  return new Promise(resolve => {
    const results: LatestJsonResult[] = []
    let settled = 0
    let done = false
    const finish = (v: string | null) => { if (!done) { done = true; resolve(v) } }
    for (const { source, url } of sources) {
      fetchUrlText(url, timeoutMs)
        .then(text => {
          results.push({ source, text })
          const picked = pickAuthoritativeLatestJson(results)
          if (picked) finish(picked)
        })
        .catch(() => { /* 单源失败不影响其余源定论 */ })
        .finally(() => {
          settled += 1
          if (settled === sources.length) finish(pickAuthoritativeLatestJson(results))
        })
    }
  })
}

/** 解析 latest.json（Tauri updater 清单）；无效返回 null */
export function parseLatestJson(text: string): { version: string; notes: string; pubDate?: string } | null {
  try {
    const j = JSON.parse(text) as { version?: string; notes?: string; pub_date?: string }
    const version = (j.version ?? '').replace(/^v/i, '').trim()
    if (!version) return null
    return { version, notes: j.notes ?? '', pubDate: j.pub_date }
  } catch { return null }
}

/** 某版本的 APK 直链（资产名由发布流程固定为 app-release.apk） */
export function apkUrlForVersion(version: string): string {
  const v = version.replace(/^v/i, '')
  return `https://github.com/${REPO}/releases/download/v${v}/app-release.apk`
}

/** 先经 latest.json 查更新（不限流）；清单存在即说明该版本安装包已就绪 */
async function checkViaLatestJson(): Promise<UpdateInfo | null> {
  const text = await fetchAuthoritativeLatestJson()
  if (!text) return null
  const parsed = parseLatestJson(text)
  if (!parsed) return null
  return {
    current: APP_VERSION,
    latest: parsed.version,
    hasUpdate: versionGreater(parsed.version, APP_VERSION),
    releaseUrl: `https://github.com/${REPO}/releases/tag/v${parsed.version}`,
    notes: parsed.notes,
    publishedAt: parsed.pubDate,
    installersReady: true,
  }
}

export type UpdatePlatform = 'desktop' | 'android' | 'docker' | 'web' | 'miniapp'

export function currentPlatform(): UpdatePlatform {
  if (isDesktopApp()) return 'desktop'
  if (typeof wx !== 'undefined' && typeof (wx as WxLike).getUpdateManager === 'function') return 'miniapp'
  if (isNativeApp()) return 'android'
  // Docker 与 Web 都是浏览器；通过端口/域名粗判（docker 常见 8080），供文案区分
  if (typeof location !== 'undefined' && (location.port === '8080' || /docker/i.test(location.hostname))) return 'docker'
  return 'web'
}

/** 版本比较：返回 a > b。忽略前导 v 与非数字后缀 */
function versionGreater(a: string, b: string): boolean {
  const pa = a.replace(/^v/i, '').split(/[.\-]/).map(x => parseInt(x, 10) || 0)
  const pb = b.replace(/^v/i, '').split(/[.\-]/).map(x => parseInt(x, 10) || 0)
  const n = Math.max(pa.length, pb.length)
  for (let i = 0; i < n; i++) {
    const x = pa[i] ?? 0, y = pb[i] ?? 0
    if (x !== y) return x > y
  }
  return false
}

export interface UpdateInfo {
  current: string
  latest: string
  hasUpdate: boolean
  releaseUrl: string
  notes: string
  publishedAt?: string
  /** 网络/接口错误说明；有值时界面展示具体原因而不是"检查网络" */
  error?: string
  /** 该 Release 是否已经上传桌面安装包与更新清单 */
  installersReady?: boolean
  /** true = 最新版桌面包尚未就绪，回退到了最近一个带完整安装包的版本 */
  fallback?: boolean
}

/**
 * 非桌面端（安卓/Web/Docker）拿到 checkReleaseUpdate 结果后，更新弹窗应进入
 * 的状态（v0.1.553）：已是最新必须回 'latest'——旧实现不判 hasUpdate 无条件
 * 进 available/manual，安卓已是最新版仍弹「发现新版本 · 下载最新 APK」。
 * UpdateModal 的非桌面分支只认这个函数的结论，单测以此钉住回归。
 */
export function releaseCheckPhase(info: UpdateInfo | null, platform: UpdatePlatform): 'latest' | 'available' | 'manual' | 'error' {
  if (!info || info.error) return 'error'
  if (!info.hasUpdate) return 'latest'
  return platform === 'android' ? 'available' : 'manual'
}

interface GitHubRelease {
  tag_name: string
  body?: string
  published_at?: string
  assets?: Array<{ name: string; browser_download_url: string }>
  draft?: boolean
  prerelease?: boolean
}

/** 一个 Release 是否带有完整的桌面安装包与更新清单 */
function hasDesktopInstallers(rel: GitHubRelease): boolean {
  const assets = rel.assets ?? []
  return assets.some(a => a.name === 'latest.json')
    && assets.some(a => /\.(dmg|exe|msi|AppImage|deb)$/i.test(a.name))
}

function toInfo(rel: GitHubRelease, fallback: boolean): UpdateInfo {
  const latest = rel.tag_name?.replace(/^v/i, '') ?? ''
  const ready = hasDesktopInstallers(rel)
  return {
    current: APP_VERSION,
    latest,
    hasUpdate: versionGreater(latest, APP_VERSION),
    releaseUrl: `https://github.com/${REPO}/releases/tag/${rel.tag_name}`,
    notes: rel.body ?? '',
    publishedAt: rel.published_at,
    installersReady: ready,
    fallback,
  }
}

/**
 * 从 GitHub Releases 查询最新版本（Web/Docker/安卓用）。
 * requireDesktopInstaller=true（桌面端）时：若最新版桌面包仍在构建，
 * 自动回退到最近一个带完整安装包的版本，界面始终给出可下载按钮。
 */
export async function checkReleaseUpdate(requireDesktopInstaller = false): Promise<UpdateInfo | null> {
  const base: UpdateInfo = {
    current: APP_VERSION, latest: '', hasUpdate: false, releaseUrl: RELEASES_PAGE, notes: '',
  }
  // 首选 latest.json 直链：不走 GitHub API、没有频率限制（v0.1.311，修安卓端检查更新常报限流）
  try {
    const viaJson = await checkViaLatestJson()
    if (viaJson) return viaJson
  } catch { /* 清单不可达 → 回退 API 流程 */ }
  try {
    let rel: GitHubRelease
    try {
      rel = JSON.parse(await fetchUrlText(RELEASES_API)) as GitHubRelease
    } catch (e) {
      const m = (e as Error)?.message ?? ''
      return {
        ...base,
        error: /HTTP 403/.test(m)
          ? 'GitHub 接口触发访问频率限制，请稍后再试（网络正常也会出现）'
          : /HTTP (\d+)/.test(m) ? `GitHub 接口返回 ${m.match(/HTTP (\d+)/)?.[1]}` : `无法连接 GitHub：${m}`,
      }
    }
    const latest = rel.tag_name?.replace(/^v/i, '') ?? ''
    if (!latest) return { ...base, error: 'GitHub 未返回版本号' }

    // 桌面端：最新版如果还没有桌面包，往前找最近一个完整版本
    if (requireDesktopInstaller && !hasDesktopInstallers(rel)) {
      try {
        const list = JSON.parse(await fetchUrlText(RELEASES_LIST_API)) as GitHubRelease[]
        const usable = list.find(r => !r.draft && !r.prerelease && hasDesktopInstallers(r))
        if (usable) return toInfo(usable, true)
      } catch { /* 列表失败按构建中处理 */ }
      // 拉取列表失败或没有可用版本：回报构建中，由界面提示稍后重试
      return { ...toInfo(rel, false), installersReady: false }
    }

    return toInfo(rel, false)
  } catch (e) {
    return { ...base, error: `无法连接 GitHub：${(e as Error)?.message ?? String(e)}` }
  }
}

// ---- 更新链诊断日志（v0.1.498） ----
// 事件经 Rust 命令 append 到 ~/.ai-credit-manager/update/diag.log（Rust 侧
// 的下载/安装/闸门事件也在同一份日志里）。只记事件名与量（版本、通道、
// 字节、耗时、错误类别），detail 由调用方保证不带凭据与敏感参数。

/** 往更新诊断日志记一行（fire-and-forget，非桌面端静默跳过） */
export function updateDiag(event: string, detail = ''): void {
  if (!isDesktopApp()) return
  void (async () => {
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('update_diag_note', { event, detail: detail.replace(/\s+/g, ' ').slice(0, 200) })
    } catch { /* 日志失败不影响更新流程 */ }
  })()
}

/** 读诊断日志全文（设置页「复制日志」用） */
export async function readUpdateDiag(): Promise<string> {
  const { invoke } = await import('@tauri-apps/api/core')
  return await invoke<string>('update_diag_read')
}

/** 诊断日志所在目录（设置页「打开目录」用） */
export async function updateDiagDir(): Promise<string> {
  const { invoke } = await import('@tauri-apps/api/core')
  return await invoke<string>('update_diag_dir')
}

/** 用系统文件管理器打开诊断日志所在目录 */
export async function openUpdateDiagDir(): Promise<void> {
  const dir = await updateDiagDir()
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('open_external_path', { path: dir })
}

/** 双通道都卡死/失败时给用户的人话错误（v0.1.498 定版文案） */
export const UPDATE_STALL_USER_MSG = '下载卡住了，已自动重试仍失败，请检查网络或代理后点重试'

/** 把更新器底层错误翻成可读中文 */
function friendlyUpdateError(e: unknown): string {
  const m = String((e as Error)?.message ?? e ?? '')
  if (/error sending request|failed to fetch|connection|timeout|dns|tcp/i.test(m)) {
    return '连接 GitHub 更新服务器失败（网络抖动或代理问题），请稍后重试'
  }
  if (/signature|public key|verify/i.test(m)) return '更新包签名校验失败，请确认应用为官方版本'
  return m.slice(0, 200)
}

/**
 * 桌面检查更新的总超时预算（v0.1.464）：20 秒封顶，含 latest.json 竞速、插件
 * 检查与一次重试。旧实现对插件 check() 没有任何超时——它按 tauri.conf 的
 * 端点串行查（gh-proxy → ghproxy → github 直连），某个镜像端点挂死就能无限
 * 转圈（Ethan 实机录屏 13 秒以上无结果；沙箱实测同款端点：gh-proxy 25 秒
 * 未返回、ghproxy 12.7 秒、github 直连 1.7 秒——沙箱网络与本机 Clash 路径
 * 不同，只作量级参考）。到点必须如实报超时，不许无限转。
 */
export const DESKTOP_CHECK_BUDGET_MS = 20_000
/** 插件单次检查的等待上限（总预算内还要留重试与回退的余量） */
const PLUGIN_CHECK_ATTEMPT_MS = 12_000

export type DesktopCheckStage = 'connecting' | 'comparing' | 'retrying'

export class CheckTimeoutError extends Error {
  constructor(ms: number) { super(`timeout after ${ms}ms`); this.name = 'CheckTimeoutError' }
}

/** 给任意 Promise 套硬超时：到点以 CheckTimeoutError 拒绝（底层请求不取消，但不再等它） */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, rej) => setTimeout(() => rej(new CheckTimeoutError(ms)), ms)),
  ])
}

/**
 * 桌面端检查更新（v0.1.464 重做检查环节；v0.1.702 安全收口）：
 * 1) 先走 latest.json 权威判定（GitHub 直连为准、双镜像一致才采信，
 *    见 fetchAuthoritativeLatestJson）——已是最新立刻回 upToDate，
 *    有新版立刻回版本号，不再等插件串行慢查；安装环节的快速通道
 *    在 Rust 侧验 minisign 签名，官方通道由插件验签；
 * 2) 仅清单无权威结果（直连不可达且镜像不一致）时才调插件 check()
 *    兜底（端点只留 GitHub 直连，见 tauri.conf），单次等待有上限、
 *    失败重试一次，全程不超过 DESKTOP_CHECK_BUDGET_MS；
 * 3) 超时/失败如实回 error（超时有专属文案）。
 */
export async function checkDesktopUpdate(onStage?: (s: DesktopCheckStage) => void): Promise<{
  version: string; currentVersion: string; body?: string; error?: string; upToDate?: boolean
}> {
  const deadline = Date.now() + DESKTOP_CHECK_BUDGET_MS
  const remain = () => Math.max(0, deadline - Date.now())
  updateDiag('check-start', `current=${APP_VERSION}`)
  onStage?.('connecting')
  let viaJson: UpdateInfo | null = null
  try { viaJson = await checkViaLatestJson() } catch { /* 清单不可达 → 继续走插件检查 */ }
  if (viaJson && !viaJson.hasUpdate) {
    updateDiag('check-result', `uptodate latest=${viaJson.latest}`)
    return { version: viaJson.latest, currentVersion: APP_VERSION, upToDate: true }
  }
  if (viaJson?.hasUpdate) {
    updateDiag('check-result', `found version=${viaJson.latest} channel=manifest`)
    return { version: viaJson.latest, currentVersion: APP_VERSION, body: viaJson.notes }
  }
  onStage?.('comparing')
  let lastErr = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      if (remain() <= 2_000) break
      onStage?.('retrying')
      await new Promise(r => setTimeout(r, 1500)) // 网络抖动重试
      if (remain() <= 1_000) break
    }
    try {
      const { check } = await import('@tauri-apps/plugin-updater')
      const update = await withTimeout(check(), Math.min(PLUGIN_CHECK_ATTEMPT_MS, remain()))
      if (!update) {
        updateDiag('check-result', 'uptodate channel=plugin')
        return { version: APP_VERSION, currentVersion: APP_VERSION, upToDate: true }
      }
      updateDiag('check-result', `found version=${update.version} channel=plugin`)
      return { version: update.version, currentVersion: update.currentVersion, body: update.body }
    } catch (e) {
      lastErr = e instanceof CheckTimeoutError
        ? '检查超时：网络慢或连不上更新服务器，请稍后重试'
        : friendlyUpdateError(e)
    }
  }
  updateDiag('check-result', `error msg=${(lastErr || 'unknown').slice(0, 80)}`)
  return { version: '', currentVersion: APP_VERSION, error: lastErr || '检查更新失败，请稍后重试' }
}

export interface InstallProgress { downloaded: number; total?: number }

/** 最近一次手动安装失败的人话原因（弹窗报错用，不再只有一句「请稍后重试」） */
let lastInstallError = ''
export function getLastInstallError(): string { return lastInstallError }

/** 最近一次「快速通道未通过、已回落官方签名通道」的明示（v0.1.702）：
 * 回落成功也要让用户知道发生过回落及原因，不静默切换通道。 */
let lastInstallNotice = ''
export function getLastInstallNotice(): string { return lastInstallNotice }

/** 桌面端：下载并安装更新。macOS/Linux 安装后需调用 relaunchApp() */
export async function installDesktopUpdate(onProgress?: (p: InstallProgress) => void): Promise<boolean> {
  // 先走镜像快速通道（v0.1.346；v0.1.702 起 Rust 侧 minisign 验签后才装）：
  // 测速选源、慢了自动换、验签、本地安装；任一步失败都回退下面的官方
  // 签名 updater 并明示回落原因，保证更新不会被镜像问题卡死、也不静默换通道。
  // v0.1.498：两条通道都套卡死看门狗（连续 20 秒无字节进展即放弃本通道），
  // 镜像通道内部另有 Rust 线程监督看门狗兜底，两边谁先触发谁生效。
  lastInstallError = ''
  lastInstallNotice = ''
  let mirrorStalled = false
  let mirrorFailReason = ''
  try {
    const fast = await withStallWatchdog(note =>
      installViaMirrorFast(p => { note(p.downloaded); onProgress?.(p) }))
    if (fast) { updateDiag('install-done', 'channel=mirror'); return true }
    mirrorFailReason = '快速通道未拿到可验签的更新包'
  } catch (e) {
    mirrorStalled = e instanceof UpdateStallError
    mirrorFailReason = mirrorStalled ? UPDATE_STALL_USER_MSG : friendlyUpdateError(e)
    updateDiag(mirrorStalled ? 'download-stall' : 'install-fail', `channel=mirror msg=${String((e as Error)?.message ?? e).slice(0, 80)}`)
  }
  // 明示回落（v0.1.702）：快速通道未通过的原因留给界面提示与诊断日志
  lastInstallNotice = `快速更新通道未通过（${mirrorFailReason}），已回落官方签名更新通道`
  updateDiag('fallback-official', `reason=${mirrorFailReason.slice(0, 80)}`)
  try {
    const { check } = await import('@tauri-apps/plugin-updater')
    const update = await withTimeout(check(), PLUGIN_CHECK_ATTEMPT_MS)
    if (!update) { lastInstallError = `${lastInstallNotice}，但官方通道未找到可安装的更新`; return false }
    let downloaded = 0
    let total = 0
    await withStallWatchdog(note => update.downloadAndInstall((event) => {
      if (event.event === 'Started') {
        total = event.data.contentLength ?? 0
        note(0)
        onProgress?.({ downloaded: 0, total })
      } else if (event.event === 'Progress') {
        downloaded += event.data.chunkLength
        note(downloaded)
        onProgress?.({ downloaded, total: total || undefined })
      }
    }))
    updateDiag('install-done', 'channel=plugin')
    return true
  } catch (e) {
    const stalled = e instanceof UpdateStallError
    updateDiag(stalled ? 'download-stall' : 'install-fail', `channel=plugin msg=${String((e as Error)?.message ?? e).slice(0, 80)}`)
    const officialErr = (stalled || mirrorStalled) ? UPDATE_STALL_USER_MSG : friendlyUpdateError(e)
    lastInstallError = `${lastInstallNotice}，官方通道仍失败：${officialErr}`
    return false
  }
}

/** 从权威 latest.json 解析本平台的更新包（版本/相对路径/文件名/签名）；
 * 无可用包或清单未带签名返回 null（回落官方签名通道）。版本判定只认
 * 直连/多源一致的清单，镜像只在 Rust 侧加速下载字节（v0.1.702）。 */
async function resolveMirrorPackage(): Promise<{ version: string; notes?: string; path: string; fileName: string; signature: string } | null> {
  const text = await fetchAuthoritativeLatestJson()
  if (!text) return null
  const manifest = JSON.parse(text) as { version?: string; notes?: string; platforms?: Record<string, { url?: string; signature?: string }> }
  if (!manifest.version || !manifest.platforms) return null
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const keys = /Mac/i.test(ua)
    ? ['darwin-aarch64', 'darwin-x86_64']
    : /Win/i.test(ua)
      ? ['windows-x86_64', 'windows-aarch64']
      : ['linux-x86_64', 'linux-aarch64']
  const key = keys.find(k => manifest.platforms?.[k]?.url && manifest.platforms?.[k]?.signature)
  if (!key) return null
  const url = manifest.platforms[key].url as string
  const signature = manifest.platforms[key].signature as string
  const marker = `github.com/${REPO}/`
  const idx = url.indexOf(marker)
  if (idx < 0) return null
  const path = url.slice(idx + marker.length)
  const fileName = decodeURIComponent(path.split('/').pop() ?? '')
  if (!fileName) return null
  return { version: manifest.version.replace(/^v/i, ''), notes: manifest.notes, path, fileName, signature }
}

/** 镜像快速更新：交给 Rust 测速下载+minisign 验签+复核+安装 */
async function installViaMirrorFast(onProgress?: (p: InstallProgress) => void): Promise<boolean> {
  const pkg = await resolveMirrorPackage()
  if (!pkg || !versionGreater(pkg.version, APP_VERSION)) return false
  const { invoke, Channel } = await import('@tauri-apps/api/core')
  const channel = new Channel<InstallProgress>()
  channel.onmessage = (p) => onProgress?.({ downloaded: p.downloaded, total: p.total || undefined })
  await invoke('update_fast_install', { path: pkg.path, fileName: pkg.fileName, version: pkg.version, signature: pkg.signature, onProgress: channel })
  return true
}

/** 官方通道下载一件更新（只下载不安装），带卡死看门狗；进展同时喂外部回调 */
async function downloadViaPlugin(onProgress?: (p: InstallProgress) => void): Promise<import('@tauri-apps/plugin-updater').Update | null> {
  const { check } = await import('@tauri-apps/plugin-updater')
  const update = await withTimeout(check(), PLUGIN_CHECK_ATTEMPT_MS)
  if (!update) return null
  let downloaded = 0
  let total = 0
  await withStallWatchdog(note => update.download((event) => {
    if (event.event === 'Started') {
      total = event.data.contentLength ?? 0
      note(0)
      onProgress?.({ downloaded: 0, total })
    } else if (event.event === 'Progress') {
      downloaded += event.data.chunkLength
      note(downloaded)
      onProgress?.({ downloaded, total: total || undefined })
    }
  }))
  return update
}

// ---- 待安装更新（v0.1.474 后台自动更新） ----
// 流程：启动静默检查 → 后台把包下载好 → 弹窗问「现在更新 / 稍后」；选稍后
// 则持久化待安装状态并布防 Rust 关窗闸门，用户下次关窗/退出时等任务结束
// 再安装。全部状态仅本机保存、不进云同步；v0.1.510 起经 localStore 的 prefs
// 文件兜底（localStorage 退为镜像），防更新换包重置存储后待安装状态与开关丢失。

const PENDING_KEY = 'acm.update.pending.v1'
const AUTO_KEY = 'acm.update.autoEnabled.v1'
const JUST_KEY = 'acm.update.justUpdated.v1'

export interface PendingUpdate {
  version: string
  notes?: string
  /** mirror = 安装包已落盘（filePath 跨进程存活）；plugin = 已下载对象只在内存里 */
  via: 'mirror' | 'plugin'
  filePath?: string
  fileName?: string
  downloadedAt: number
  /** 用户已选过「稍后」：关窗/退出时自动安装 */
  deferred: boolean
}

export function loadPendingUpdate(): PendingUpdate | null {
  try {
    const raw = readPref(PENDING_KEY)
    if (!raw) return null
    const p = JSON.parse(raw) as PendingUpdate
    if (!p || typeof p.version !== 'string' || !versionGreater(p.version, APP_VERSION)) {
      // 损坏或版本不大于当前的待安装一律作废并清掉，防反复弹/装回旧版。
      // v0.1.503：作废要留痕——2026-11-27 真机「已下载好点现在更新没反应」
      // 的一条嫌疑链就是待安装记录读不回来而全链无声，这里不能再静默。
      writePref(PENDING_KEY, null)
      updateDiag('pending-discarded', `stored=${typeof p?.version === 'string' ? p.version : 'invalid'} current=${APP_VERSION}`)
      return null
    }
    return p
  } catch { return null }
}

/** 持久化待安装状态；返回是否写成功（v0.1.503：写失败不再静默吞——
    localStorage 配额满等情况下 setItem 抛错，旧实现 catch 后无声，导致
    界面显示「已下载好」但安装入口重读记录为空、点了没反应且日志空白） */
export function savePendingUpdate(p: PendingUpdate): boolean {
  try {
    writePref(PENDING_KEY, JSON.stringify(p))
    return true
  } catch (e) {
    updateDiag('pending-persist-fail', `version=${p.version} err=${String((e as Error)?.name ?? e).slice(0, 40)}`)
    return false
  }
}

export function clearPendingUpdate(): void {
  writePref(PENDING_KEY, null)
}

/** 「静默更新」开关：默认开，仅本机保存（v0.1.510 起 prefs 文件兜底） */
export function loadAutoUpdateEnabled(): boolean {
  try { return readPref(AUTO_KEY) !== '0' } catch { return true }
}

export function saveAutoUpdateEnabled(on: boolean): void {
  writePref(AUTO_KEY, on ? '1' : '0')
  // 「静默更新」开关有两处（更新弹窗底部 + 设置页签），同一偏好：保存即广播，
  // 两处监听后同步显示（v0.1.495）。
  try { window.dispatchEvent(new CustomEvent<boolean>('acm-silent-update-pref', { detail: on })) } catch { /* 忽略 */ }
}

/** hydrate 后把文件层恢复出的静默更新偏好广播给两处开关纠正显示（v0.1.510） */
export function syncSilentUpdatePrefUi(): void {
  try { window.dispatchEvent(new CustomEvent<boolean>('acm-silent-update-pref', { detail: loadAutoUpdateEnabled() })) } catch { /* 忽略 */ }
}

/** 订阅「静默更新」偏好变更（两处开关同步显示用） */
export function onSilentUpdatePrefChange(fn: (on: boolean) => void): () => void {
  const h = (e: Event) => fn((e as CustomEvent<boolean>).detail)
  window.addEventListener('acm-silent-update-pref', h)
  return () => window.removeEventListener('acm-silent-update-pref', h)
}

/** 安装前落标记：安装会退出/重启进程，重启回来据此轻提示一次「已更新到 vX」 */
export function markJustUpdated(version: string): void {
  writePref(JUST_KEY, version.replace(/^v/i, ''))
}

export function clearJustUpdated(): void {
  writePref(JUST_KEY, null)
}

/** 读并清除「刚更新完」标记：版本与当前一致才返回（只提示一次） */
export function consumeJustUpdated(): string | null {
  try {
    const v = readPref(JUST_KEY)
    if (!v) return null
    writePref(JUST_KEY, null)
    return v.replace(/^v/i, '') === APP_VERSION ? v.replace(/^v/i, '') : null
  } catch { return null }
}

/** 官方 updater 已下载待安装对象（内存态，进程重启即失） */
let pluginPendingUpdate: import('@tauri-apps/plugin-updater').Update | null = null

/**
 * 后台下载更新包（不安装）：优先镜像快速通道（落盘、可跨进程，Rust 侧
 * minisign 验签后才落盘）；镜像卡死/验签失败时回退官方 updater 的
 * download()（只下载、对象留内存）并在 notice 明示回落原因——两条通道互为
 * 备份，各套 20 秒无进展卡死看门狗（v0.1.498；镜像通道内另有 Rust
 * 线程监督看门狗）。成功后待安装状态已持久化；失败返回人话原因供界面呈现，
 * 不再像旧版那样静默吞掉只留一个红点。
 */
export async function downloadUpdateInBackground(
  onProgress?: (p: InstallProgress) => void,
): Promise<{ pending: PendingUpdate | null; error?: string; notice?: string }> {
  let mirrorStalled = false
  let mirrorFailReason = ''
  try {
    const pkg = await resolveMirrorPackage()
    if (pkg && versionGreater(pkg.version, APP_VERSION)) {
      updateDiag('download-start', `version=${pkg.version} channel=mirror`)
      const { invoke, Channel } = await import('@tauri-apps/api/core')
      const filePath = await withStallWatchdog(note => new Promise<string>((resolve, reject) => {
        const channel = new Channel<InstallProgress>()
        channel.onmessage = (p) => {
          note(p.downloaded)
          onProgress?.({ downloaded: p.downloaded, total: p.total || undefined })
        }
        invoke<string>('update_fast_download', { path: pkg.path, fileName: pkg.fileName, version: pkg.version, signature: pkg.signature, onProgress: channel })
          .then(resolve, reject)
      }))
      const p: PendingUpdate = {
        version: pkg.version, notes: pkg.notes, via: 'mirror',
        filePath, fileName: pkg.fileName, downloadedAt: Date.now(), deferred: false,
      }
      savePendingUpdate(p)
      return { pending: p }
    }
  } catch (e) {
    mirrorStalled = e instanceof UpdateStallError
    mirrorFailReason = mirrorStalled ? UPDATE_STALL_USER_MSG : friendlyUpdateError(e)
    updateDiag(mirrorStalled ? 'download-stall' : 'download-fail', `channel=mirror msg=${String((e as Error)?.message ?? e).slice(0, 80)}`)
    updateDiag('fallback-official', `reason=${mirrorFailReason.slice(0, 80)}`)
    /* 镜像不可用/验签未过 → 回退官方签名通道（notice 明示） */
  }
  const notice = mirrorFailReason
    ? `快速更新通道未通过（${mirrorFailReason}），已回落官方签名更新通道`
    : undefined
  if (notice) lastInstallNotice = notice
  try {
    updateDiag('download-start', 'channel=plugin')
    const update = await downloadViaPlugin(onProgress)
    if (!update) return { pending: null, error: notice ? `${notice}，但官方通道未找到可下载的更新` : '未找到可下载的更新' }
    pluginPendingUpdate = update
    const p: PendingUpdate = {
      version: update.version, notes: update.body, via: 'plugin',
      downloadedAt: Date.now(), deferred: false,
    }
    savePendingUpdate(p)
    updateDiag('download-done', `version=${update.version} channel=plugin`)
    return { pending: p, notice }
  } catch (e) {
    const stalled = e instanceof UpdateStallError
    updateDiag(stalled ? 'download-stall' : 'download-fail', `channel=plugin msg=${String((e as Error)?.message ?? e).slice(0, 80)}`)
    const officialErr = (stalled || mirrorStalled) ? UPDATE_STALL_USER_MSG : friendlyUpdateError(e)
    return { pending: null, error: notice ? `${notice}，官方通道仍失败：${officialErr}` : officialErr }
  }
}

/**
 * 安装一份待安装更新并重启进新版。镜像包走 Rust 装已落盘文件，安装前
 * Rust 强制复核路径/哈希/minisign 签名（v0.1.702）；复核未过不装该包，
 * 明示原因后整段重走官方签名通道。官方通道走内存对象的 install() +
 * relaunch。已下载对象丢失（进程重启过）时同样整段重走。失败返回
 * false 且保留待安装状态，不静默吞掉（调用方负责报错）。
 */
export async function installPendingUpdate(p: PendingUpdate): Promise<boolean> {
  markJustUpdated(p.version)
  updateDiag('install-start', `version=${p.version} via=${p.via}`)
  try {
    if (p.via === 'mirror' && p.filePath && p.fileName) {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('update_install_downloaded', { filePath: p.filePath, fileName: p.fileName, version: p.version })
      clearPendingUpdate()
      return true
    }
    if (p.via === 'plugin' && pluginPendingUpdate) {
      await pluginPendingUpdate.install()
      pluginPendingUpdate = null
      clearPendingUpdate()
      updateDiag('install-done', `version=${p.version} via=plugin relaunch=1`)
      await relaunchApp()
      return true
    }
  } catch (e) {
    // 已下载包复核未过/对象丢失 → 明示后整段重走（快速通道重新验签下载，
    // 仍未过则 installDesktopUpdate 内回落官方签名通道并再次明示）
    const reason = friendlyUpdateError(e)
    lastInstallNotice = `已下载更新包未通过安装前复核（${reason}），已放弃该包并重新走签名更新通道`
    updateDiag('fallback-official', `stage=install-pending reason=${reason.slice(0, 80)}`)
  }
  const noticeBefore = lastInstallNotice
  const ok = await installDesktopUpdate()
  if (ok && noticeBefore && !lastInstallNotice) lastInstallNotice = noticeBefore
  if (ok) {
    clearPendingUpdate()
    updateDiag('install-done', `version=${p.version} via=refetch`)
    await relaunchApp()
    return true
  }
  updateDiag('install-fail', `version=${p.version}`)
  clearJustUpdated()
  return false
}

/** 桌面端：重启应用以启用新版本 */
export async function relaunchApp(): Promise<void> {
  try {
    const { relaunch } = await import('@tauri-apps/plugin-process')
    await relaunch()
  } catch { /* 不支持时忽略，用户可手动重启 */ }
}

/** Docker 更新指令：拉新镜像 → 停旧容器 → 删旧容器 → 起新实例（数据卷保留） */
export function dockerUpdateCommands(): string {
  return [
    '# 更新 AI 魔方 Docker 实例（保留数据卷）',
    'docker pull Andre-xue/ai-credit-manager:latest',
    'docker stop ai-credit-manager 2>/dev/null || true',
    'docker rm ai-credit-manager 2>/dev/null || true',
    'docker run -d --name ai-credit-manager -p 8080:80 -v ai-credit-data:/data --restart unless-stopped Andre-xue/ai-credit-manager:latest',
    '# 完成后刷新本页即可使用新版本',
  ].join('\n')
}

/** 获取最新 APK 下载地址 */
export async function latestApkUrl(): Promise<string | null> {
  // 同样优先 latest.json（不限流；版本判定走直连/多源一致口径），拿到版本号后拼固定资产直链
  try {
    const text = await fetchAuthoritativeLatestJson()
    if (text) {
      const parsed = parseLatestJson(text)
      if (parsed) return apkUrlForVersion(parsed.version)
    }
  } catch { /* 回退 API */ }
  try {
    const rel = JSON.parse(await fetchUrlText(RELEASES_API)) as GitHubRelease
    const apk = rel.assets?.find(a => /\.apk$/i.test(a.name))
    return apk?.browser_download_url ?? RELEASES_PAGE
  } catch { return null }
}

// ---- 微信小程序更新 ----
type WxLike = {
  getUpdateManager?: () => {
    onCheckForUpdate: (cb: (r: { hasUpdate: boolean }) => void) => void
    onUpdateReady: (cb: () => void) => void
    onUpdateFailed: (cb: () => void) => void
    applyUpdate: () => void
  }
  showModal?: (o: Record<string, unknown>) => void
}
declare const wx: WxLike | undefined

/**
 * 小程序：启动时自动检查更新，下载完成后弹窗询问是否重启应用新版本。
 * 平台托管机制：只能更新已发布到微信后台的版本，无法自定义下载安装包。
 */
export function initMiniappUpdate(notify: (m: string) => void): void {
  if (typeof wx === 'undefined' || typeof wx.getUpdateManager !== 'function') return
  try {
    const um = wx.getUpdateManager()
    um.onCheckForUpdate(res => {
      if (res.hasUpdate) notify('发现新版本，正在后台下载…')
    })
    um.onUpdateReady(() => {
      const w = wx as WxLike
      if (w.showModal) {
        w.showModal({
          title: '更新提示',
          content: '新版本已下载完成，重启后即可使用。是否立即重启？',
          confirmText: '立即重启',
          cancelText: '稍后',
          success: (r: { confirm: boolean }) => { if (r.confirm) um.applyUpdate() },
        })
      } else {
        notify('新版本已就绪，请重启小程序')
      }
    })
    um.onUpdateFailed(() => notify('新版本下载失败，请检查网络后重试'))
  } catch { /* 非小程序环境忽略 */ }
}

/** 手动触发小程序更新检查（设置页按钮） */
export function checkMiniappUpdate(notify: (m: string) => void): void {
  initMiniappUpdate(notify)
  notify('已触发更新检查，如有新版本将自动下载')
}
