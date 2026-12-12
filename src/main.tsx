import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './styles.css'
import './liquid-glass.css'
import './claude-ui.css'
import './motion-effects.css'
import './redesign.css'
import './liquid-global.css'
import './liquid-refraction.css'

// 预览钩子：URL 带 ?preview=phone 时模拟 Capacitor 原生环境，便于在浏览器里预览手机端液态玻璃界面。
// 仅用于开发/验收，正常用户不会带此参数，对生产无影响。
// 注意：垫片必须造 Capacitor 8 的真实形状（只有 isNativePlatform/getPlatform，没有 isNative 属性）——
// v0.1.547 的垫片造了假 isNative，反而把 isNativeApp 误判 .isNative 的真机 bug 盖住了。
if (typeof window !== 'undefined' && (new URLSearchParams(location.search).get('preview') === 'phone' || location.hash.includes('preview=phone'))) {
  const w = window as unknown as { Capacitor?: unknown }
  w.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' }
}

// 手机端禁用双指/双击缩放，呈现原生 App 体验（viewport meta 之外的兜底）
if (typeof window !== 'undefined') {
  document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false })
  document.addEventListener('gesturechange', (e) => e.preventDefault(), { passive: false })
  // 阻止 iOS 双击缩放
  let lastTouch = 0
  document.addEventListener('touchend', (e) => {
    const now = Date.now()
    if (now - lastTouch < 300) e.preventDefault()
    lastTouch = now
  }, { passive: false })
}

/** v0.1.547：启动打点（冷启动慢排查）——记录最近 5 次启动的分段耗时
 * （index.html 内联脚本时刻 → 原生数据恢复完成 → 首帧渲染完成），存本机
 * localStorage acm.startup.v1，真机上可据此定位慢在大头（包解析/数据恢复/首帧）。 */
function recordStartupMark(stage: 'restore' | 'render') {
  try {
    const w = window as unknown as { __bootT0?: number; __acmStartupMarks?: Record<string, number> }
    const marks = (w.__acmStartupMarks ??= {})
    marks[stage] = Math.round(performance.now())
    if (stage !== 'render') return
    const rec = { at: new Date().toISOString(), boot: Math.round(w.__bootT0 ?? 0), restore: marks.restore ?? -1, render: marks.render }
    const raw = localStorage.getItem('acm.startup.v1')
    const arr: unknown[] = raw ? JSON.parse(raw) as unknown[] : []
    arr.push(rec)
    localStorage.setItem('acm.startup.v1', JSON.stringify(arr.slice(-5)))
  } catch { /* 打点失败不影响启动 */ }
}

/** 手机端：先从原生存储恢复数据，再渲染 App（确保更新/重装后数据不丢），最后定时镜像备份。 */
async function bootstrap() {
  // 桌面端菜单栏迷你窗是独立窗口（#/mini）：只读本机状态，不走主应用启动流程
  if (typeof window !== 'undefined' && location.hash.includes('/mini')) {
    const { MiniView } = await import('./components/MiniView')
    ReactDOM.createRoot(document.getElementById('root')!).render(
      <React.StrictMode>
        <MiniView />
      </React.StrictMode>,
    )
    return
  }
  // 翻译助手小窗 / 截图框选层也是独立窗口（v0.1.440）：只渲染各自轻量组件。
  // v0.1.451：框选层窗口必须真透明——index.html 的内联样式与全局 CSS 都给
  // html/body 涂了不透明底色（#f4f4f8 / var(--bg)），440 只清了 body，html 的
  // 底色仍铺满整个窗口，框选层实机就是一整块不透明灰幕。这里在首帧渲染前
  // 给 html 打标记（CSS 以 !important 兜底）并直接清掉 html/body 的内联底色。
  // v0.1.453：451 把小窗也一起打了 trs-window，实机小窗跟着透明——小窗改为
  // 单独的 trs-popwin 标记：页面底色不透明，卡片自带实心背景（见 styles.css）。
  if (typeof window !== 'undefined' && location.hash.includes('/translator-capture')) {
    document.documentElement.classList.add('trs-window')
    document.documentElement.style.background = 'transparent'
    document.body.style.background = 'transparent'
  }
  if (typeof window !== 'undefined' && location.hash.includes('/translator-pop')) {
    document.documentElement.classList.add('trs-popwin')
  }
  if (typeof window !== 'undefined' && location.hash.includes('/translator-pop')) {
    const { TranslatorPop } = await import('./components/TranslatorPop')
    ReactDOM.createRoot(document.getElementById('root')!).render(
      <React.StrictMode>
        <TranslatorPop />
      </React.StrictMode>,
    )
    return
  }
  if (typeof window !== 'undefined' && location.hash.includes('/translator-capture')) {
    const { TranslatorCapture } = await import('./components/TranslatorCapture')
    ReactDOM.createRoot(document.getElementById('root')!).render(
      <React.StrictMode>
        <TranslatorCapture />
      </React.StrictMode>,
    )
    return
  }
  const { restoreFromNative, backupToNative } = await import('./core/persistence')
  await restoreFromNative()
  recordStartupMark('restore')

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
  requestAnimationFrame(() => recordStartupMark('render'))

  // 启动后做一次备份，之后定期备份（页面隐藏时也备份，覆盖绝大多数更新场景）
  void backupToNative()
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void backupToNative()
    })
  }
  window.setInterval(() => void backupToNative(), 30_000)
}

// v0.1.598：滚动期间挂 html.scrolling，液态壳背景切纯色实底，
// 停滚 160ms 后恢复极光——治 WKWebView 滚动整窗重绘双影
if (typeof window !== 'undefined') {
  let scrollIdle = 0
  window.addEventListener('scroll', () => {
    document.documentElement.classList.add('scrolling')
    window.clearTimeout(scrollIdle)
    scrollIdle = window.setTimeout(() => document.documentElement.classList.remove('scrolling'), 160)
  }, { capture: true, passive: true })
}

void bootstrap()
