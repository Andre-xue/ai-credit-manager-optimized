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

export default defineConfig({
  plugins: [react(), stripCspInDev],
  base: './',
  server: { host: '0.0.0.0', allowedHosts: true },
  preview: { host: '0.0.0.0', allowedHosts: true },
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 1000,
  },
})
