// 屏幕远程二期（v0.1.568）：横屏全屏状态机 + 双指缩放纯变换 + 本机偏好。
//
// 缩放模型（与安卓插件 ScreenZoom.kt 同式镜像，改一处必须同步另一处）：
// - 「区域」是 TS 壳给原生层的画面矩形，恒与画面同比例（卡片走 aspect-ratio、
//   全屏走 fitRect），所以区域内 fit 缩放就是画面恰好铺满区域。
// - 缩放态 = 倍率 z（相对 fit，[0.5, 2]）+ 平移 pan（区域像素，相对居中位）。
// - 显示矩形 disp：尺寸 = 区域 × z，左上角 = 居中位 + pan。
// - 原生层把播放 View 摆成 disp 大小并由裁剪容器（=区域）裁掉溢出：z>1 时
//   View 大于区域、负边距露中间一块；z<1 时 View 小于区域、四周留黑。
//   两种情况下 View 本地坐标 → 画面归一化都是 local/视图尺寸，映射恒等式化。
// - 平移钳制：z<=1 画面不许移出区域；z>1 画面不许露出区域外的空白——
//   任何缩放态都找得回全貌（双击/复位回 z=1），不留「藏起来找不回」的死状态。

/** 「横过来自动全屏」本机偏好键（仅本机、不进同步/备份；缺省 = 开） */
export const SCREEN_AUTO_FS_KEY = 'acm.screen.autoFullscreen.v1'

export function loadAutoFullscreenPref(): boolean {
  try { return localStorage.getItem(SCREEN_AUTO_FS_KEY) !== '0' } catch { return true }
}

export function saveAutoFullscreenPref(v: boolean): void {
  try { localStorage.setItem(SCREEN_AUTO_FS_KEY, v ? '1' : '0') } catch { /* 存不下不阻断使用 */ }
}

// ---------- 几何 ----------

export const ZOOM_MIN = 0.5
export const ZOOM_MAX = 2

export interface ZoomRect { x: number; y: number; w: number; h: number }
export interface ZoomPan { panX: number; panY: number }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** 区域内按画面比例居中适配的最大矩形（全屏布局给原生层定矩形用） */
export function fitRect(areaW: number, areaH: number, frameW: number, frameH: number): ZoomRect {
  if (!(areaW > 0) || !(areaH > 0) || !(frameW > 0) || !(frameH > 0)) return { x: 0, y: 0, w: 0, h: 0 }
  const s = Math.min(areaW / frameW, areaH / frameH)
  const w = frameW * s
  const h = frameH * s
  return { x: (areaW - w) / 2, y: (areaH - h) / 2, w, h }
}

export function clampZoom(z: number): number {
  return clamp(z, ZOOM_MIN, ZOOM_MAX)
}

/** 缩放后画面在区域坐标系中的显示矩形 */
export function zoomDisplayRect(areaW: number, areaH: number, z: number, panX: number, panY: number): ZoomRect {
  const w = areaW * z
  const h = areaH * z
  return { x: (areaW - w) / 2 + panX, y: (areaH - h) / 2 + panY, w, h }
}

/** 平移钳制：|pan| 不超过「显示尺寸与区域尺寸之差」的一半（z=1 时恒为 0） */
export function clampPan(areaW: number, areaH: number, z: number, panX: number, panY: number): ZoomPan {
  const mx = Math.abs(areaW - areaW * z) / 2
  const my = Math.abs(areaH - areaH * z) / 2
  // 钳到 ±0 时 Math.min/max 会留下 -0，归一成 0（与 Kotlin 侧同口径）
  const norm = (v: number) => (v === 0 ? 0 : v)
  return { panX: norm(clamp(panX, -mx, mx)), panY: norm(clamp(panY, -my, my)) }
}

/**
 * 捏合变换（原生手势每帧调用）：以上一帧焦点下的画面点为锚——锚点画面坐标
 * 在新倍率下仍落在当前焦点处。焦点不动时即定点缩放；焦点平移时画面跟手平移
 * （双指拖动）。触边时平移被钳制、锚点允许略偏。
 * prevFocal/focal 都是区域坐标；newZ 是目标倍率（调用方传 当前倍率×手势因子）。
 */
export function pinchTransform(
  areaW: number, areaH: number, z: number, panX: number, panY: number,
  prevFocalX: number, prevFocalY: number, focalX: number, focalY: number, newZ: number,
): { z: number; panX: number; panY: number } {
  const zc = clampZoom(newZ)
  const cur = zoomDisplayRect(areaW, areaH, z, panX, panY)
  const pnx = (prevFocalX - cur.x) / cur.w
  const pny = (prevFocalY - cur.y) / cur.h
  const w2 = areaW * zc
  const h2 = areaH * zc
  const x2 = focalX - pnx * w2
  const y2 = focalY - pny * h2
  const pan = clampPan(areaW, areaH, zc, x2 - (areaW - w2) / 2, y2 - (areaH - h2) / 2)
  return { z: zc, panX: pan.panX, panY: pan.panY }
}

/** 区域坐标 → 画面归一化坐标（不钳制：落在信箱区时 <0 或 >1，发送前由调用方钳 0..1） */
export function viewPointToFrame(
  areaW: number, areaH: number, z: number, panX: number, panY: number, x: number, y: number,
): { nx: number; ny: number } {
  const d = zoomDisplayRect(areaW, areaH, z, panX, panY)
  return { nx: (x - d.x) / d.w, ny: (y - d.y) / d.h }
}

/** 画面归一化坐标 → 区域坐标（viewPointToFrame 的逆） */
export function framePointToView(
  areaW: number, areaH: number, z: number, panX: number, panY: number, nx: number, ny: number,
): { x: number; y: number } {
  const d = zoomDisplayRect(areaW, areaH, z, panX, panY)
  return { x: d.x + nx * d.w, y: d.y + ny * d.h }
}

// ---------- 全屏状态机 ----------

/** off = 竖屏卡片；manual = 点「横屏」手动进入；auto = 物理旋转自动进入 */
export type ScreenFsMode = 'off' | 'manual' | 'auto'

export type ScreenFsEvent =
  | 'enterManual'
  | 'exit'
  | 'rotatedLandscape'
  | 'rotatedPortrait'
  | 'sessionEnded'

export interface ScreenFsOpts {
  /** 「横过来自动全屏」开关（本机偏好） */
  autoEnabled: boolean
  /** 会话是否在连接中/直播中（没画面时旋转不进全屏） */
  live: boolean
}

/**
 * 全屏状态转移（纯函数）：
 * - 手动进入只认 enterManual；旋转进全屏只发生在 auto 且开关开、有画面时；
 * - auto 态转回竖屏自动退出；manual 态方向被原生锁在横屏，不受旋转事件影响；
 * - exit / sessionEnded 任何态都回 off。
 */
export function nextScreenFs(mode: ScreenFsMode, event: ScreenFsEvent, opts: ScreenFsOpts): ScreenFsMode {
  switch (event) {
    case 'exit':
    case 'sessionEnded':
      return 'off'
    case 'enterManual':
      return opts.live ? 'manual' : mode
    case 'rotatedLandscape':
      return mode === 'off' && opts.autoEnabled && opts.live ? 'auto' : mode
    case 'rotatedPortrait':
      return mode === 'auto' ? 'off' : mode
  }
}

/**
 * 该状态下要请原生层设的方向：
 * - 全屏中：锁横屏（手动/自动都一样，防抖动翻转）；
 * - 非全屏但会话进行中且自动全屏开着：放开为 user（跟随设备物理方向，
 *   这样横过来才能触发旋转事件进 auto 全屏；仍尊重系统旋转锁定偏好）；
 * - 其余：default（恢复系统/应用默认，不干预）。
 */
export function orientationRequest(mode: ScreenFsMode, live: boolean, autoEnabled: boolean): 'landscape' | 'user' | 'default' {
  if (mode !== 'off') return 'landscape'
  if (live && autoEnabled) return 'user'
  return 'default'
}
