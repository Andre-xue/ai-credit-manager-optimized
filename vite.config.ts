import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// v0.1.703（SEC-07）：生产 index.html 带 CSP meta（script-src 'self'）。
// 开发服务器下 @vitejs/plugin-react 会注入内联 preamble、HMR 也要内联/ws，
// 会被该 CSP 拦截导致白屏，故仅 dev(serve) 时剥掉 meta；build 产物保留。
const stripCspInDev: Plugin = {
  name: 'acm-strip-csp-in-dev',
  apply: 'serve',
  transformIndexHtml(html) {
    return html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/i, '')
  },
}

// v0.1.708（SEC-20）：开发/预览服务器默认只绑回环；手机局域网调试时显式
// ACM_DEV_LAN=1 npm run dev 才绑 0.0.0.0 并放开 Host 检查。
const devLan = process.env.ACM_DEV_LAN === '1'
export default defineConfig({
  plugins: [react(), stripCspInDev],
  base: './',
  server: devLan ? { host: '0.0.0.0', allowedHosts: true } : { host: '127.0.0.1' },
  preview: devLan ? { host: '0.0.0.0', allowedHosts: true } : { host: '127.0.0.1' },
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 1000,
  },
})
