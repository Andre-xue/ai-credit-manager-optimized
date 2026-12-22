// v0.1.703（SEC-07/SEC-15/SEC-19）CSP 与 nginx 安全头口径守卫：
// index.html meta、nginx 头、桌面 tauri CSP 三处必须同口径收紧，
// nginx 每个带 add_header 的 location 必须带全安全头（否则丢 server 级头）。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const root = join(__dirname, '..', '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

function directives(csp: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const part of csp.split(';')) {
    const seg = part.trim()
    if (!seg) continue
    const sp = seg.indexOf(' ')
    map.set(sp < 0 ? seg : seg.slice(0, sp), sp < 0 ? '' : seg.slice(sp + 1).trim())
  }
  return map
}

const indexHtml = read('index.html')
const metaCsp = indexHtml.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1] ?? ''
const nginx = read('nginx.conf')
const tauri = JSON.parse(read('desktop/src-tauri/tauri.conf.json')) as {
  app: { security: { csp: string } }
}
const desktopCsp = tauri.app.security.csp

describe('网页版 CSP（SEC-07）', () => {
  it('index.html 带 CSP meta，script/object/base 收紧且无 unsafe-inline/eval', () => {
    expect(metaCsp).not.toBe('')
    const d = directives(metaCsp)
    expect(d.get('default-src')).toBe("'self'")
    expect(d.get('object-src')).toBe("'none'")
    expect(d.get('base-uri')).toBe("'self'")
    expect(d.get('form-action')).toBe("'self'")
    const script = d.get('script-src') ?? ''
    expect(script).toContain("'self'")
    expect(script).not.toContain("'unsafe-inline'")
    expect(script).not.toContain("'unsafe-eval'")
    // 插件帧独立页与官方播放页 iframe、API 直连/远程图片的实际需要保留
    expect(d.get('frame-src')).toContain("'self'")
    expect(d.get('frame-src')).toContain('https:')
    expect(d.get('connect-src')).toContain('https:')
    expect(d.get('connect-src')).toContain('wss:')
    expect(d.get('img-src')).toContain('data:')
    expect(d.get('worker-src')).toContain('blob:')
  })

  it('启动计时内联脚本的哈希与 CSP 中 sha256 一致（三处）', () => {
    const inline = indexHtml.match(/<script>(window\.__bootT0[^<]*)<\/script>/)?.[1] ?? ''
    expect(inline).not.toBe('')
    const hash = createHash('sha256').update(inline).digest('base64')
    expect(metaCsp).toContain(`'sha256-${hash}'`)
    expect(nginx).toContain(`'sha256-${hash}'`)
    expect(desktopCsp).toContain(`'sha256-${hash}'`)
  })

  it('插件帧独立页存在、不带主站 CSP、校验同源父页面', () => {
    const frame = read('public/plugin-frame.html')
    expect(frame).not.toContain('Content-Security-Policy')
    expect(frame).toContain('acm-plugin-frame-init')
    expect(frame).toContain('ev.origin !== selfOrigin')
  })
})

describe('nginx 安全头（SEC-07/SEC-19）', () => {
  it('nginx 主 CSP 与 index meta 一致（仅多 frame-ancestors）', () => {
    const headers = [...nginx.matchAll(/add_header Content-Security-Policy "([^"]+)" always;/g)].map(m => m[1])
    expect(headers.length).toBeGreaterThanOrEqual(3)
    const main = headers.filter(h => h.includes("script-src 'self'"))
    expect(main.length).toBeGreaterThanOrEqual(3)
    for (const h of main) {
      expect(h.replace(/; frame-ancestors 'self'$/, '')).toBe(metaCsp)
    }
  })

  it('每个带 add_header 的 location 都带全四项安全头', () => {
    const blocks = [...nginx.matchAll(/location[^{]*\{([\s\S]*?)\n    \}/g)].map(m => m[1])
    expect(blocks.length).toBeGreaterThanOrEqual(5)
    for (const block of blocks) {
      if (!block.includes('add_header')) continue
      expect(block).toContain('add_header Content-Security-Policy')
      expect(block).toContain('add_header X-Content-Type-Options "nosniff" always;')
      expect(block).toContain('add_header X-Frame-Options')
      expect(block).toContain('add_header Referrer-Policy "strict-origin-when-cross-origin" always;')
    }
  })

  it('插件帧页 location 单独放宽 script 且只许本站嵌入；health 带 always 头', () => {
    const frameBlock = nginx.match(/location = \/plugin-frame\.html \{([\s\S]*?)\n    \}/)?.[1] ?? ''
    expect(frameBlock).toContain("script-src 'unsafe-inline'")
    expect(frameBlock).toContain("frame-ancestors 'self'")
    const health = nginx.match(/location = \/health \{([\s\S]*?)\n    \}/)?.[1] ?? ''
    expect(health).toContain('always;')
    expect(health).toContain('default_type text/plain;')
  })
})

describe('桌面 CSP（SEC-15 能收的收）', () => {
  it('object/base/form/worker/font 收紧，script 仍只放同源+哈希+WASM', () => {
    const d = directives(desktopCsp)
    expect(d.get('object-src')).toBe("'none'")
    expect(d.get('base-uri')).toBe("'self'")
    expect(d.get('form-action')).toBe("'self'")
    expect(d.get('worker-src')).toBe("'self' blob:")
    expect(d.get('font-src')).toBe("'self' data:")
    const script = d.get('script-src') ?? ''
    expect(script).not.toContain("'unsafe-inline'")
    expect(script).not.toContain("'unsafe-eval'")
    // 插件帧仍只许 acmplugin 协议，不因网页版放宽而放宽桌面
    expect(d.get('frame-src')).toContain('acmplugin:')
    expect(d.get('frame-src')).not.toContain('https:')
    // connect https: 保留：用户自配 API 端点域名不可枚举（明示未收）
    expect(d.get('connect-src')).toContain('https:')
    expect(d.get('connect-src')).not.toContain('http: ')
  })
})
