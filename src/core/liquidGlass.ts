/**
 * v0.1.591：液态玻璃真折射层纯逻辑。
 * 参考 Liquid Glass UI（liquidglass.onemorethink.dev）的设计语言：
 * 真折射边缘、动态高光、弹簧膨胀；实现为自研 WebGL2 单画布引擎
 * （上游组件依赖 React 19 + Tailwind v4，与现行 React 18 栈冲突，
 * 且其克隆包未通过本机执行风险检查，故不抄文件、只借设计口径）。
 * 本模块只放可单测的纯函数，渲染在 components/LiquidGlassLayer.tsx。
 */

/** 真玻璃只上这些控件：侧边栏、横向标签、开关、主按钮、弹窗/菜单、
 *  输入框、手机底栏、迷你窗标签。密数据区（表格/任务/额度列表）不进，
 *  保留可读毛玻璃，控制 WebGL 面数量（M1 8GB 性能与可读性）。 */
export const GLASS_SELECTOR = [
  '.liquid-ui .sidebar',
  '.liquid-ui .seg-control',
  '.liquid-ui .jelly-toggle',
  '.liquid-ui .btn.primary',
  '.liquid-ui .modal',
  '.liquid-ui .set-modal',
  '.liquid-ui .ai-model-menu',
  '.liquid-ui .cmdk-panel',
  '.liquid-ui .bottom-nav',
  '.liquid-ui .input:focus',
  '[data-lg]',
].join(',')

/** 单帧最多绘制的玻璃面数量，超出按优先级截断。 */
export const MAX_GLASS_SURFACES = 48

/** 优先级：弹窗/菜单 > 底栏/侧边栏 > 标签/开关/按钮/输入框。数值小优先。 */
export function glassPriority(className: string, hasDataLg: boolean): number {
  if (/\b(modal|set-modal|ai-model-menu|cmdk-panel)\b/.test(className)) return 0
  if (/\b(bottom-nav|sidebar)\b/.test(className)) return 1
  if (hasDataLg) return 1
  return 2
}

export interface GlassRect { x: number; y: number; w: number; h: number; r: number; priority: number }

/** 过滤不可见/零尺寸面，按优先级排序并截断到上限。 */
export function selectSurfaces(rects: GlassRect[], max = MAX_GLASS_SURFACES): GlassRect[] {
  return rects
    .filter((s) => s.w > 2 && s.h > 2)
    .sort((a, b) => a.priority - b.priority)
    .slice(0, max)
}

/** 弹簧一步积分（半隐式欧拉）：按下膨胀、松开回弹。reduced-motion 时直接落点。 */
export function springStep(
  pos: number, vel: number, target: number, dt: number,
  stiffness = 260, damping = 22, reducedMotion = false,
): { pos: number; vel: number; settled: boolean } {
  if (reducedMotion) return { pos: target, vel: 0, settled: true }
  const step = Math.min(dt, 1 / 30)
  const force = -stiffness * (pos - target) - damping * vel
  const nextVel = vel + force * step
  const nextPos = pos + nextVel * step
  const settled = Math.abs(nextPos - target) < 0.001 && Math.abs(nextVel) < 0.01
  return { pos: settled ? target : nextPos, vel: settled ? 0 : nextVel, settled }
}

/** WebGL2 可用性探测：任何异常都回落 CSS 毛玻璃，绝不白屏。 */
export function supportsWebGL2(
  makeCanvas: () => { getContext: (kind: string) => unknown } | null,
): boolean {
  try {
    const canvas = makeCanvas()
    if (!canvas) return false
    return canvas.getContext('webgl2') != null
  } catch {
    return false
  }
}

/** 圆角半径解析：取计算样式 px 值并夹到半高以内，非法值回落 14。 */
export function parseRadius(raw: string, h: number): number {
  const v = Number.parseFloat(raw)
  if (!Number.isFinite(v) || v < 0) return Math.min(14, h / 2)
  return Math.min(v, h / 2)
}
