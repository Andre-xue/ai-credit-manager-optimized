import { readRustSource } from './rustSource'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkReleaseUpdate, releaseCheckPhase, type UpdateInfo } from './updater'

afterEach(() => vi.unstubAllGlobals())

const jsonRes = (data: unknown, ok = true, status = 200) => ({
  ok, status,
  json: async () => data,
  text: async () => JSON.stringify(data),
})

const release = (tag: string, names: string[], extra: Record<string, unknown> = {}) => ({
  tag_name: tag,
  body: `notes for ${tag}`,
  published_at: '2026-11-18T00:00:00Z',
  assets: names.map(name => ({ name, browser_download_url: `https://x/${name}` })),
  ...extra,
})

const DESKTOP = ['latest.json', 'AI.Credit.Manager_0.1.66_aarch64.dmg', 'AI.Credit.Manager_0.1.66_x64-setup.exe']

describe('检查更新：桌面安装包齐全性判断与回退', () => {
  it('最新版已有桌面安装包时不回退，直接返回最新版', async () => {
    const latest = release('v0.1.68', DESKTOP)
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(latest)))
    const info = await checkReleaseUpdate(true)
    expect(info?.latest).toBe('0.1.68')
    expect(info?.fallback).toBe(false)
    expect(info?.installersReady).toBe(true)
  })

  it('最新版缺桌面包时回退到最近一个带完整安装包的正式版', async () => {
    const latest = release('v0.1.69', ['app-debug.apk'])
    const list = [
      latest,
      release('v0.1.68', ['app-debug.apk']),           // 也没有桌面包
      release('v0.1.67', DESKTOP),                      // 最近一个完整版本
      release('v0.1.66', DESKTOP),
      release('v0.1.70', DESKTOP, { draft: true }),     // 草稿，应忽略
    ]
    const fetchMock = vi.fn(async (url: string) =>
      jsonRes(url.includes('/releases?') ? list : latest),
    )
    vi.stubGlobal('fetch', fetchMock)
    const info = await checkReleaseUpdate(true)
    expect(info?.latest).toBe('0.1.67')
    expect(info?.fallback).toBe(true)
    expect(info?.installersReady).toBe(true)
    expect(info?.releaseUrl).toContain('v0.1.67')
  })

  it('列表里没有任何带桌面包的版本时回报构建中，不误报为可下载', async () => {
    const latest = release('v0.1.69', ['app-debug.apk'])
    // latest 端点返回单个对象、list 端点返回只有无桌面包版本的数组
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      jsonRes(url.includes('/releases?') ? [latest] : latest),
    ))
    const info = await checkReleaseUpdate(true)
    expect(info?.installersReady).toBe(false)
    expect(info?.fallback).toBe(false)
  })

  it('非桌面调用不做齐全性判断，直接返回最新版', async () => {
    const latest = release('v0.1.69', ['app-debug.apk'])
    const fetchMock = vi.fn(async () => jsonRes(latest))
    vi.stubGlobal('fetch', fetchMock)
    const info = await checkReleaseUpdate(false)
    expect(info?.latest).toBe('0.1.69')
    // v0.1.311 起先试 latest.json 直链（此处桩返回的不是清单格式，解析失败回退 API）；关键仍是不拉 releases 列表
    expect((fetchMock.mock.calls as unknown[][]).every(c => !String(c[0]).includes('/releases?'))).toBe(true)
  })

  it('GitHub 403 限流给出明确错误', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({}, false, 403)))
    const info = await checkReleaseUpdate(true)
    expect(info?.error).toContain('频率限制')
  })
})

import { parseLatestJson, apkUrlForVersion, withTimeout, CheckTimeoutError, DESKTOP_CHECK_BUDGET_MS } from './updater'

describe('更新检查走 latest.json 直链（v0.1.311，绕开 GitHub API 限流）', () => {
  it('解析 Tauri 更新清单', () => {
    const r = parseLatestJson(JSON.stringify({ version: '0.1.311', notes: 'notes', pub_date: '2026-11-22T00:00:00Z', platforms: {} }))
    expect(r).toEqual({ version: '0.1.311', notes: 'notes', pubDate: '2026-11-22T00:00:00Z' })
    expect(parseLatestJson('{"version":"v0.1.300"}')?.version).toBe('0.1.300')
    expect(parseLatestJson('not json')).toBeNull()
    expect(parseLatestJson('{}')).toBeNull()
  })
  it('按版本拼 APK 固定资产直链', () => {
    expect(apkUrlForVersion('0.1.311')).toBe('https://github.com/Andre-xue/ai-credit-manager-optimized/releases/download/v0.1.311/app-release.apk')
    expect(apkUrlForVersion('v0.1.311')).toContain('/v0.1.311/')
  })
  it('清单可达时 checkReleaseUpdate 不再走 API（不限流）', async () => {
    const manifest = { version: '0.1.311', notes: 'n', pub_date: '2026-11-22T00:00:00Z', platforms: {} }
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('latest.json')) return { ok: true, status: 200, text: async () => JSON.stringify(manifest), json: async () => manifest }
      throw new Error('API should not be called')
    })
    vi.stubGlobal('fetch', fetchMock)
    const info = await checkReleaseUpdate(false)
    expect(info?.latest).toBe('0.1.311')
    expect(info?.installersReady).toBe(true)
    expect(fetchMock.mock.calls.every(c => String(c[0]).includes('latest.json'))).toBe(true)
  })
})

describe('检查更新超时上限（v0.1.464）', () => {
  it('桌面检查总预算 20 秒量级（不许无限转圈）', () => {
    expect(DESKTOP_CHECK_BUDGET_MS).toBe(20_000)
  })
  it('withTimeout：按时完成原样返回', async () => {
    await expect(withTimeout(Promise.resolve(42), 1_000)).resolves.toBe(42)
  })
  it('withTimeout：超时以 CheckTimeoutError 拒绝，不再干等', async () => {
    const slow = new Promise<string>(r => setTimeout(() => r('late'), 5_000))
    await expect(withTimeout(slow, 30)).rejects.toBeInstanceOf(CheckTimeoutError)
  })
  it('withTimeout：底层错误原样透传（不包装成超时）', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), 1_000)).rejects.toThrow('boom')
  })
})

import { beforeEach } from 'vitest'
import {
  loadPendingUpdate, savePendingUpdate, clearPendingUpdate,
  loadAutoUpdateEnabled, saveAutoUpdateEnabled,
  markJustUpdated, consumeJustUpdated, APP_VERSION,
} from './updater'

// 内存版 localStorage polyfill（node 环境）
class MemStorage474 {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}
;(globalThis as unknown as { localStorage: unknown }).localStorage = new MemStorage474()

describe('待安装更新与自动更新开关持久化（v0.1.474）', () => {
  beforeEach(() => { (localStorage as unknown as MemStorage474).clear() })

  it('待安装往返：保存后原样读回（版本/路径/通道/稍后标记）', () => {
    savePendingUpdate({ version: '9.9.9', notes: 'n', filePath: '/tmp/x.dmg', via: 'mirror', deferred: true, downloadedAt: 123 })
    const p = loadPendingUpdate()
    expect(p?.version).toBe('9.9.9')
    expect(p?.filePath).toBe('/tmp/x.dmg')
    expect(p?.via).toBe('mirror')
    expect(p?.deferred).toBe(true)
  })

  it('版本不大于当前版本的待安装自动作废（防装回旧版）', () => {
    savePendingUpdate({ version: '0.0.1', via: 'plugin', deferred: false, downloadedAt: 1 })
    expect(loadPendingUpdate()).toBeNull()
    expect(localStorage.getItem('acm.update.pending.v1')).toBeNull()
  })

  it('损坏的 JSON 不抛错、视为无待安装', () => {
    localStorage.setItem('acm.update.pending.v1', '{oops')
    expect(loadPendingUpdate()).toBeNull()
  })

  it('clearPendingUpdate 清掉待安装', () => {
    savePendingUpdate({ version: '9.9.9', via: 'plugin', deferred: false, downloadedAt: 1 })
    clearPendingUpdate()
    expect(loadPendingUpdate()).toBeNull()
  })

  it('自动更新开关默认开；关掉后读回为关（仅本机键）', () => {
    expect(loadAutoUpdateEnabled()).toBe(true)
    saveAutoUpdateEnabled(false)
    expect(loadAutoUpdateEnabled()).toBe(false)
    saveAutoUpdateEnabled(true)
    expect(loadAutoUpdateEnabled()).toBe(true)
  })

  it('刚更新标记：与当前版本一致才返回且只消费一次', () => {
    markJustUpdated('0.0.1')
    expect(consumeJustUpdated()).toBeNull() // 版本对不上不误报
    markJustUpdated(APP_VERSION)
    expect(consumeJustUpdated()).toBe(APP_VERSION)
    expect(consumeJustUpdated()).toBeNull() // 只提示一次
  })
})

describe('非桌面更新弹窗走向（v0.1.553 回归：已是最新不许误报新版）', () => {
  const info = (over: Partial<UpdateInfo>): UpdateInfo => ({
    current: APP_VERSION, latest: APP_VERSION, hasUpdate: false,
    releaseUrl: 'https://x', notes: '', ...over,
  })

  it('info 桩：同版本在安卓/Web/Docker 一律走 latest，不进 available/manual', () => {
    const same = info({ hasUpdate: false })
    expect(releaseCheckPhase(same, 'android')).toBe('latest')
    expect(releaseCheckPhase(same, 'web')).toBe('latest')
    expect(releaseCheckPhase(same, 'docker')).toBe('latest')
  })

  it('info 桩：更高版本安卓走 available、Web/Docker 走 manual', () => {
    const newer = info({ latest: '9.9.9', hasUpdate: true })
    expect(releaseCheckPhase(newer, 'android')).toBe('available')
    expect(releaseCheckPhase(newer, 'web')).toBe('manual')
    expect(releaseCheckPhase(newer, 'docker')).toBe('manual')
  })

  it('info 桩：检查失败（null / 带 error）走 error', () => {
    expect(releaseCheckPhase(null, 'android')).toBe('error')
    expect(releaseCheckPhase(info({ error: '网络失败' }), 'android')).toBe('error')
  })

  it('真实检查链：latest.json 与当前同版本 → 安卓走向 latest', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ version: APP_VERSION, notes: 'n' })))
    const got = await checkReleaseUpdate()
    expect(got?.hasUpdate).toBe(false)
    expect(releaseCheckPhase(got, 'android')).toBe('latest')
    expect(releaseCheckPhase(got, 'web')).toBe('latest')
  })

  it('真实检查链：latest.json 更高版本 → 安卓 available、Web manual', async () => {
    const parts = APP_VERSION.split('.').map(x => parseInt(x, 10) || 0)
    parts[parts.length - 1] += 1
    const higher = parts.join('.')
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ version: higher, notes: 'n' })))
    const got = await checkReleaseUpdate()
    expect(got?.hasUpdate).toBe(true)
    expect(releaseCheckPhase(got, 'android')).toBe('available')
    expect(releaseCheckPhase(got, 'web')).toBe('manual')
    expect(releaseCheckPhase(got, 'docker')).toBe('manual')
  })
})

import { pickAuthoritativeLatestJson } from './updater'
import { readFileSync } from 'node:fs'

describe('更新链签名校验与权威清单（v0.1.702，SEC-01/BUG-07/BUG-11）', () => {
  const manifest = (v: string) => JSON.stringify({ version: v, notes: 'n', platforms: {} })

  it('pickAuthoritativeLatestJson：单镜像不采信、双镜像一致采信、直连优先', () => {
    // 单个镜像抢先返回（含伪造高版本）不得决定版本
    expect(pickAuthoritativeLatestJson([{ source: 'mirror', text: manifest('9.9.9') }])).toBeNull()
    // 两个镜像逐字一致 → 多源一致采信
    expect(pickAuthoritativeLatestJson([
      { source: 'mirror', text: manifest('0.1.702') },
      { source: 'mirror', text: manifest('0.1.702') },
    ])).toBe(manifest('0.1.702'))
    // 镜像互相不一致且无直连 → 无权威结果
    expect(pickAuthoritativeLatestJson([
      { source: 'mirror', text: manifest('0.1.702') },
      { source: 'mirror', text: manifest('9.9.9') },
    ])).toBeNull()
    // 直连优先于镜像（哪怕镜像已形成一致）
    expect(pickAuthoritativeLatestJson([
      { source: 'mirror', text: manifest('9.9.9') },
      { source: 'mirror', text: manifest('9.9.9') },
      { source: 'direct', text: manifest('0.1.702') },
    ])).toBe(manifest('0.1.702'))
    // 无效清单不计票
    expect(pickAuthoritativeLatestJson([
      { source: 'direct', text: 'not json' },
      { source: 'mirror', text: manifest('0.1.702') },
    ])).toBeNull()
  })

  it('单镜像抢先伪造高版本、直连稍慢返回真版本时，以直连为准', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const u = String(url)
      if (u.startsWith('https://github.com/')) {
        await new Promise(r => setTimeout(r, 60))
        return jsonRes({ version: '0.1.702', notes: 'real', platforms: {} })
      }
      if (u.includes('gh-proxy')) return jsonRes({ version: '9.9.9', notes: 'evil', platforms: {} })
      throw new Error('mirror down')
    })
    vi.stubGlobal('fetch', fetchMock)
    const info = await checkReleaseUpdate(false)
    expect(info?.latest).toBe('0.1.702')
  })

  it('直连不可达、双镜像一致时采信多源一致结果', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const u = String(url)
      if (u.startsWith('https://github.com/')) throw new Error('direct blocked')
      if (u.includes('gh-proxy') || u.includes('ghproxy')) return jsonRes({ version: '0.1.702', notes: 'n', platforms: {} })
      throw new Error('mirror down')
    })
    vi.stubGlobal('fetch', fetchMock)
    const info = await checkReleaseUpdate(false)
    expect(info?.latest).toBe('0.1.702')
  })

  it('直连不可达且镜像不一致时不采信清单，回退 GitHub API', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const u = String(url)
      if (u.includes('api.github.com')) return jsonRes(release('v0.1.703', DESKTOP))
      if (u.startsWith('https://github.com/')) throw new Error('direct blocked')
      if (u.includes('gh-proxy')) return jsonRes({ version: '9.9.9', notes: 'evil', platforms: {} })
      if (u.includes('ghproxy')) return jsonRes({ version: '0.1.702', notes: 'n', platforms: {} })
      throw new Error('mirror down')
    })
    vi.stubGlobal('fetch', fetchMock)
    const info = await checkReleaseUpdate(false)
    expect(info?.latest).toBe('0.1.703')
  })

  it('源码口径：无 Promise.any 竞速、官方端点只留直连、Rust 验签与安装复核在位', () => {
    const updater = readFileSync('src/core/updater.ts', 'utf8')
    expect(updater).not.toContain('Promise.any(')
    expect(updater).toContain('fetchAuthoritativeLatestJson')
    expect(updater).toContain('signature: pkg.signature')
    expect(updater).toContain('已回落官方签名更新通道')
    const conf = JSON.parse(readFileSync('desktop/src-tauri/tauri.conf.json', 'utf8'))
    expect(conf.plugins.updater.endpoints).toEqual([
      'https://github.com/Andre-xue/ai-credit-manager-optimized/releases/latest/download/latest.json',
    ])
    expect(conf.plugins.updater.pubkey).toBeTruthy()
    const cargo = readFileSync('desktop/src-tauri/Cargo.toml', 'utf8')
    expect(cargo).toContain('minisign-verify')
    const lib = readRustSource()
    expect(lib).toContain('fn verify_minisign')
    expect(lib).toContain('minisign_verify::PublicKey::decode')
    expect(lib).toContain('fn verify_downloaded_package')
    // 下载与安装两条入口都必须过复核/验签，不许只改一处
    expect(lib).toContain('verify_downloaded_package(&dest, &file_name, version.as_deref())?;\n        install_downloaded_update')
    expect(lib).not.toContain('SHA256SUMS.txt")')
  })
})
