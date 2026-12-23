// v0.1.710（SEC-15）：桌面 CSP connect-src 白名单生成。
// 此前 connect-src 裸 https: 放行任意域名（XSS 即可外发本地 Key）；
// 现收敛为枚举白名单：
// - src/core、src/components、src 根文件里字面出现的 https 域名
//   （平台 API、签到/账户池、GitHub raw、账号服务器、Epic/Steam 等）；
// - src/data/providers.ts 的 apiBaseUrl / anthropicApiBaseUrl 域名
//   （账户余额/模型列表直连口径）；
// - 手工域名族（见 FAMILIES，子域名不可枚举的平台）。
// 用户自配端点（自定义 API、TTS 代理、弹幕源、中转、自定义播放列表）
// 与平台返回的临时媒体地址不走 WebView 直连：桌面端经 Rust 代理
// （plugin_http / plugin_http_b64 / plugin_http_media，见 desktopHttp.ts）。
// img-src 去掉 http: 裸放行（https: 保留：邮件/Markdown/海报远程图域名
// 不可枚举，图片无脚本执行面，邮件图另有占位+no-referrer+http 升级 https）；
// media-src https: 保留（原生 HLS/点播流域名不可枚举）；
// frame-src 只放插件帧 + 央视直播间（官方播放页），其余平台页桌面不开内嵌。
// 用法：node scripts/gen-desktop-csp.mjs [--check]（CI 用 --check 守一致）
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname

// 子域名不可枚举、需整族放行的平台（新增须写明原因）
const FAMILIES = [
  'https://*.aliyuncs.com', // 阿里云百炼业务空间专属域名 {WorkspaceId}.cn-beijing.maas.aliyuncs.com
]

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) yield* walk(p)
    else if (/\.(ts|tsx)$/.test(name) && !name.includes('.test.')) yield p
  }
}

export function collectConnectHosts() {
  const hosts = new Set()
  const scan = (text, re) => {
    for (const m of text.matchAll(re)) {
      const h = m[1].replace(/\.$/, '')
      if (h.includes('.') && !h.includes('{') && !h.includes('*')) hosts.add(h)
    }
  }
  for (const dir of ['src/core', 'src/components']) {
    for (const file of walk(join(root, dir))) {
      scan(readFileSync(file, 'utf8'), /https:\/\/([a-zA-Z0-9.*_-]+)/g)
    }
  }
  for (const name of readdirSync(join(root, 'src'))) {
    if (/\.(ts|tsx)$/.test(name) && !name.includes('.test.')) {
      scan(readFileSync(join(root, 'src', name), 'utf8'), /https:\/\/([a-zA-Z0-9.*_-]+)/g)
    }
  }
  const providers = readFileSync(join(root, 'src/data/providers.ts'), 'utf8')
  scan(providers, /(?:apiBaseUrl|anthropicApiBaseUrl):\s*'https:\/\/([a-zA-Z0-9.*_-]+)/g)
  return [...hosts].sort()
}

export function desktopCsp() {
  const connect = [
    "'self'", 'ipc:', 'http://ipc.localhost',
    ...collectConnectHosts().map(h => `https://${h}`),
    ...FAMILIES,
    'http://localhost:*', 'http://127.0.0.1:*',
  ].join(' ')
  return [
    "default-src 'self' ipc: http://ipc.localhost",
    "img-src 'self' asset: http://asset.localhost data: blob: https:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self' 'sha256-VO1ZjD+81xTsvsqT4hSjKp0nOHKkS0UoZYqIjG3PUNQ=' 'wasm-unsafe-eval'",
    "frame-src 'self' acmplugin: http://acmplugin.localhost https://*.cctv.com",
    `connect-src ${connect}`,
    "media-src 'self' blob: data: asset: http://asset.localhost https:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "manifest-src 'self'",
  ].join('; ')
}

const confPath = join(root, 'desktop/src-tauri/tauri.conf.json')
const conf = JSON.parse(readFileSync(confPath, 'utf8'))
const want = desktopCsp()
if (process.argv.includes('--check')) {
  if (conf.app.security.csp !== want) {
    console.error('桌面 CSP 与生成口径不一致：跑 node scripts/gen-desktop-csp.mjs 重新生成')
    process.exit(1)
  }
  console.log(`desktop CSP OK (${collectConnectHosts().length} 个枚举域名)`)
} else {
  conf.app.security.csp = want
  writeFileSync(confPath, `${JSON.stringify(conf, null, 2)}\n`)
  console.log(`desktop CSP 已生成（${collectConnectHosts().length} 个枚举域名 + ${FAMILIES.length} 个域名族）`)
}
