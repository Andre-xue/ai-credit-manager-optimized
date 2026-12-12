import { useEffect, useRef } from 'react'
import {
  GLASS_SELECTOR, MAX_GLASS_SURFACES, glassPriority, parseRadius,
  selectSurfaces, springStep, supportsWebGL2, type GlassRect,
} from '../core/liquidGlass'

/**
 * v0.1.591：液态玻璃真折射层（自研 WebGL2 单画布引擎）。
 * 一张全屏透明画布盖在界面之上（pointer-events:none），用 SDF 圆角矩形
 * 给指定控件绘制折射边缘：边缘弯折高光、色散 fringe、指针跟随的动态
 * 高光、按下时弹簧膨胀。控件本体的背景模糊仍由 liquid-global.css 的
 * backdrop-filter 提供；本层只补「真玻璃」的光学边缘与动效。
 * 静止时渲染循环完全停止，指针/滚动/尺寸/ DOM 变化才唤醒；
 * 无 WebGL2 或着色器失败时整层不渲染，回落现有 CSS 毛玻璃，绝不白屏。
 */

const VERT = `#version 300 es
layout(location=0) in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }`

const FRAG = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform vec2 uPointer;
uniform float uDark;
uniform float uSwell;
uniform int uCount;
uniform vec4 uRects[${MAX_GLASS_SURFACES}];
uniform float uRadii[${MAX_GLASS_SURFACES}];
out vec4 fragColor;

float sdRoundBox(vec2 p, vec2 b, float r){
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

void main(){
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec3 col = vec3(0.0);
  float alpha = 0.0;
  for (int i = 0; i < ${MAX_GLASS_SURFACES}; i++){
    if (i >= uCount) break;
    vec4 rc = uRects[i];
    if (px.x < rc.x - 18.0 || px.y < rc.y - 18.0 || px.x > rc.x + rc.z + 18.0 || px.y > rc.y + rc.w + 18.0) continue;
    vec2 center = rc.xy + rc.zw * 0.5;
    vec2 half_ = rc.zw * 0.5;
    float r = uRadii[i];
    vec2 p = px - center;
    float d = sdRoundBox(p, half_, r);
    if (d > 4.0) continue;
    // 边缘法线近似：指向最近边缘外侧
    vec2 n = normalize(p / max(half_, vec2(1.0)) + vec2(0.0001));
    vec2 lightDir = normalize(uPointer - center + vec2(0.0001));
    float facing = clamp(dot(n, lightDir) * 0.5 + 0.5, 0.0, 1.0);
    // v0.1.592：591 边缘带只有 2.5px、alpha 低，浅色素背景上几乎不可见
    // （Ethan 真机反馈「切了没变化」）。折射带加宽到约 12px：贴边镜面线
    // 最亮，向内 12px 渐变衰减，色散 fringe 三通道大错位，顶部另加镜面
    // 高光线，内侧整体一层高光渐变——一眼能看出是玻璃透镜。
    float edgeLine = smoothstep(2.2, 0.0, abs(d + 1.2));
    float band = smoothstep(13.0, 0.0, -d) * step(d, 0.5);
    float bandCore = smoothstep(6.0, 0.0, -d) * step(d, 0.5);
    float topSpec = smoothstep(3.0, 0.0, abs(d + 2.0)) * clamp(-n.y, 0.0, 1.0);
    float inner = smoothstep(26.0, 0.0, -d) * step(d, 0.0);
    float spec = pow(facing, 2.0) * (0.7 + 0.5 * uSwell);
    vec3 fringe = vec3(
      smoothstep(9.0, 0.0, abs(d + 5.5)),
      smoothstep(9.0, 0.0, abs(d + 2.5)),
      smoothstep(9.0, 0.0, abs(d + 0.5)));
    vec3 tint = mix(vec3(1.0), vec3(0.85, 0.88, 1.0), uDark);
    vec3 add = tint * (edgeLine * (0.75 + 0.45 * spec) + bandCore * 0.34 * (0.5 + spec)
                     + band * 0.16 + topSpec * 0.65 + inner * 0.07 * spec)
             + fringe * vec3(0.34, 0.16, 0.40) * (0.55 + 0.65 * spec);
    float a = clamp(edgeLine * 0.95 + bandCore * (0.38 + 0.34 * spec)
                  + band * 0.20 + topSpec * 0.6 + inner * 0.08, 0.0, 0.97);
    col = max(col, add);
    alpha = max(alpha, a);
  }
  if (alpha <= 0.003) discard;
  fragColor = vec4(col, alpha);
}`

interface Surface extends GlassRect { el: Element }

const MODAL_BACKDROP_SELECTOR = '.set-modal-backdrop, .modal-backdrop, .overlay, .aw-modal-backdrop, .mail-modal-backdrop'

function collectSurfaces(): { surfaces: Surface[]; modalOpen: boolean } {
  // v0.1.593：弹窗打开时只画弹窗内小控件——592 画布 z=9999 压过遮罩，
  // 被遮住的控件 rim 还漂浮在弹窗之上（Ethan 录屏实证）。
  const backdrops = document.querySelectorAll(MODAL_BACKDROP_SELECTOR)
  const topModal = backdrops.length ? backdrops[backdrops.length - 1] : null
  const out: Surface[] = []
  document.querySelectorAll(GLASS_SELECTOR).forEach((el) => {
    if (topModal && !topModal.contains(el)) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 2 || rect.height <= 2) return
    if (rect.bottom < 0 || rect.right < 0 || rect.top > window.innerHeight || rect.left > window.innerWidth) return
    const style = window.getComputedStyle(el)
    if (style.visibility === 'hidden' || style.display === 'none') return
    out.push({
      el,
      x: rect.left, y: rect.top, w: rect.width, h: rect.height,
      r: parseRadius(style.borderTopLeftRadius, rect.height),
      priority: glassPriority(el.className && typeof el.className === 'string' ? el.className : '', el.hasAttribute('data-lg')),
    })
  })
  const picked = selectSurfaces(out, MAX_GLASS_SURFACES, { w: window.innerWidth, h: window.innerHeight })
  const pickedSet = new Set(picked)
  return { surfaces: out.filter((s) => pickedSet.has(s)), modalOpen: topModal != null }
}

/**
 * v0.1.592：横向标签选中透镜真滑动——给每个 .seg-control 注入一枚绝对定位
 * 的玻璃胶囊，量 active 按钮的位置/宽度，用 transform 位移滑过去（弹簧曲线
 * 在 CSS），而不是 591 的 active 按钮只缩放。经典风格不挂本层、不注入。
 */
function syncSegLenses() {
  document.querySelectorAll('.liquid-ui .seg-control').forEach((ctrl) => {
    const active = ctrl.querySelector('.seg-btn.active') as HTMLElement | null
    let lens = ctrl.querySelector(':scope > .lg-seg-lens') as HTMLElement | null
    if (!active) { lens?.remove(); return }
    if (!lens) {
      lens = document.createElement('span')
      lens.className = 'lg-seg-lens'
      lens.setAttribute('aria-hidden', 'true')
      ctrl.prepend(lens)
    }
    lens.style.width = `${active.offsetWidth}px`
    lens.style.height = `${active.offsetHeight}px`
    lens.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`
  })
}

function removeSegLenses() {
  document.querySelectorAll('.lg-seg-lens').forEach((el) => el.remove())
}

export function LiquidGlassLayer() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    if (!supportsWebGL2(() => document.createElement('canvas'))) {
      // 无 WebGL2 回落：折射层不画，但 CSS 玻璃与标签滑动透镜照常（592 起
      // CSS 侧本身已明显是玻璃，不只靠 WebGL 层）
      document.documentElement.classList.add('lg-fallback')
      canvas.style.display = 'none'
      syncSegLenses()
      const mo = new MutationObserver(() => syncSegLenses())
      mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
      return () => { mo.disconnect(); removeSegLenses() }
    }
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, stencil: false })
    if (!gl) {
      document.documentElement.classList.add('lg-fallback')
      canvas.style.display = 'none'
      return
    }
    document.documentElement.classList.remove('lg-fallback')

    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)
      if (!sh) return null
      gl.shaderSource(sh, src)
      gl.compileShader(sh)
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { gl.deleteShader(sh); return null }
      return sh
    }
    const vs = compile(gl.VERTEX_SHADER, VERT)
    const fs = compile(gl.FRAGMENT_SHADER, FRAG)
    const prog = gl.createProgram()
    if (!vs || !fs || !prog) {
      document.documentElement.classList.add('lg-fallback')
      canvas.style.display = 'none'
      return
    }
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      document.documentElement.classList.add('lg-fallback')
      canvas.style.display = 'none'
      return
    }
    gl.useProgram(prog)
    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)

    const uRes = gl.getUniformLocation(prog, 'uRes')
    const uPointer = gl.getUniformLocation(prog, 'uPointer')
    const uDark = gl.getUniformLocation(prog, 'uDark')
    const uSwell = gl.getUniformLocation(prog, 'uSwell')
    const uCount = gl.getUniformLocation(prog, 'uCount')
    const uRects = gl.getUniformLocation(prog, 'uRects')
    const uRadii = gl.getUniformLocation(prog, 'uRadii')

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    let pointer = { x: window.innerWidth / 2, y: -200 }
    let swellPos = 0
    let swellVel = 0
    let swellTarget = 0
    let raf = 0
    let running = false
    let lastTs = 0
    let wakeUntil = 0
    let surfaces: Surface[] = []
    let surfacesDirty = true
    let lastCollect = -1000
    let pointerDown = false
    let downPos = { x: 0, y: 0 }
    let dragging = false

    const resize = () => {
      canvas.width = Math.round(window.innerWidth * dpr)
      canvas.height = Math.round(window.innerHeight * dpr)
      canvas.style.width = `${window.innerWidth}px`
      canvas.style.height = `${window.innerHeight}px`
      gl.viewport(0, 0, canvas.width, canvas.height)
      surfacesDirty = true
    }
    resize()

    const draw = (ts: number) => {
      const dt = lastTs ? (ts - lastTs) / 1000 : 1 / 60
      lastTs = ts
      const spring = springStep(swellPos, swellVel, swellTarget, dt, 260, 22, reduced.matches)
      swellPos = spring.pos
      swellVel = spring.vel
      // 指针按下/拖动期间每帧收集（取消 80ms 节流），rim 跟得上控件位移，
      // 不再拖出多层错位副本（592 模型弹窗拖动残影根因之一）
      const collectGap = pointerDown ? 0 : 80
      // 弹窗入场动画（lg-pop .36s）期间控件位置在变、DOM 却不变异：
      // 唤醒窗口内持续标脏重采，动画落定后 rim 与控件对位，不留错位描边
      if (ts < wakeUntil) surfacesDirty = true
      if (surfacesDirty && ts - lastCollect > collectGap) {
        const got = collectSurfaces()
        surfaces = got.surfaces
        // 画布常态 z=60：高于主区、低于模型弹窗(120)/遮罩(70~1200)；
        // 弹窗打开时只画弹窗内控件，临时抬到遮罩之上对位绘制
        canvas.style.zIndex = got.modalOpen ? '1300' : '60'
        syncSegLenses(); surfacesDirty = false; lastCollect = ts
      }
      const rects = new Float32Array(MAX_GLASS_SURFACES * 4)
      const radii = new Float32Array(MAX_GLASS_SURFACES)
      surfaces.forEach((s, i) => {
        const grow = 1 + swellPos * 0.03
        const w = s.w * grow
        const h = s.h * grow
        rects.set([(s.x - (w - s.w) / 2) * dpr, (s.y - (h - s.h) / 2) * dpr, w * dpr, h * dpr], i * 4)
        radii[i] = s.r * dpr
      })
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.uniform2f(uRes, canvas.width, canvas.height)
      gl.uniform2f(uPointer, pointer.x * dpr, pointer.y * dpr)
      gl.uniform1f(uDark, document.documentElement.dataset.theme === 'dark' ? 1 : 0)
      gl.uniform1f(uSwell, swellPos)
      gl.uniform1i(uCount, surfaces.length)
      gl.uniform4fv(uRects, rects)
      gl.uniform1fv(uRadii, radii)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      // 静止停循环：弹簧落定且唤醒窗口过期就停，事件再唤醒
      if (!spring.settled || ts < wakeUntil) {
        raf = requestAnimationFrame(draw)
      } else {
        running = false
        lastTs = 0
      }
    }
    const wake = (ms = 160) => {
      wakeUntil = Math.max(wakeUntil, performance.now() + ms)
      surfacesDirty = true
      if (!running) { running = true; raf = requestAnimationFrame(draw) }
    }

    const onPointerMove = (e: PointerEvent) => {
      pointer = { x: e.clientX, y: e.clientY }
      if (pointerDown && !dragging && Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 4) {
        // 进入拖动：停画 rim + 关大面积 backdrop-filter（html.lg-dragging，
        // 见 liquid-refraction.css），WKWebView 拖动重绘不再涂抹残影
        dragging = true
        document.documentElement.classList.add('lg-dragging')
        canvas.style.opacity = '0'
      }
      wake(120)
    }
    const onPointerDown = (e: PointerEvent) => {
      pointer = { x: e.clientX, y: e.clientY }
      pointerDown = true
      downPos = { x: e.clientX, y: e.clientY }
      if ((e.target as Element | null)?.closest?.(GLASS_SELECTOR)) swellTarget = 1
      wake(300)
    }
    const onPointerUp = () => {
      swellTarget = 0
      pointerDown = false
      if (dragging) {
        dragging = false
        document.documentElement.classList.remove('lg-dragging')
        canvas.style.opacity = '1'
      }
      wake(300)
    }
    const onScroll = () => wake(120)
    const onResize = () => { resize(); wake(200) }
    const onFocus = () => wake(420)
    const observer = new MutationObserver(() => {
      wake(560)
      // 入场动画落定后再采一次，rim 与控件最终位置对位
      window.setTimeout(() => wake(240), 420)
      window.setTimeout(() => wake(240), 760)
    })
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'data-theme'] })

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerdown', onPointerDown, { passive: true })
    window.addEventListener('pointerup', onPointerUp, { passive: true })
    window.addEventListener('scroll', onScroll, { passive: true, capture: true })
    window.addEventListener('resize', onResize)
    window.addEventListener('focusin', onFocus)
    const onAnimEnd = () => wake(240)
    window.addEventListener('animationend', onAnimEnd, true)
    wake(400)

    return () => {
      cancelAnimationFrame(raf)
      document.documentElement.classList.remove('lg-dragging')
      removeSegLenses()
      observer.disconnect()
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('scroll', onScroll, { capture: true })
      window.removeEventListener('resize', onResize)
      window.removeEventListener('focusin', onFocus)
      window.removeEventListener('animationend', onAnimEnd, true)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }, [])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: 'fixed', inset: 0, zIndex: 60,
        pointerEvents: 'none',
      }}
    />
  )
}
