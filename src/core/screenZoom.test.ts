import { describe, expect, it } from 'vitest'

// vitest 为 node 环境：补一个内存版 localStorage（沿 accountServer.test 口径）
class MemStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}
;(globalThis as unknown as { localStorage: unknown }).localStorage = new MemStorage()

import {
  ZOOM_MAX, ZOOM_MIN, clampPan, clampZoom, fitRect, framePointToView,
  loadAutoFullscreenPref, nextScreenFs, orientationRequest, pinchTransform,
  saveAutoFullscreenPref, viewPointToFrame, zoomDisplayRect,
} from './screenZoom'

// 区域 400×250（16:10），画面 1440×900（同比例）
const AW = 400
const AH = 250

describe('fitRect', () => {
  it('同比例时恰好铺满', () => {
    expect(fitRect(AW, AH, 1440, 900)).toEqual({ x: 0, y: 0, w: 400, h: 250 })
  })
  it('区域更宽时左右信箱、高度吃满', () => {
    const r = fitRect(800, 250, 1440, 900)
    expect(r.h).toBe(250)
    expect(r.w).toBe(400)
    expect(r.x).toBe(200)
    expect(r.y).toBe(0)
  })
  it('区域更高时上下信箱、宽度吃满', () => {
    const r = fitRect(400, 500, 1440, 900)
    expect(r.w).toBe(400)
    expect(r.h).toBe(250)
    expect(r.x).toBe(0)
    expect(r.y).toBe(125)
  })
  it('坏输入回零矩形', () => {
    expect(fitRect(0, 250, 1440, 900)).toEqual({ x: 0, y: 0, w: 0, h: 0 })
    expect(fitRect(AW, AH, 0, 900).w).toBe(0)
  })
  // v0.1.578：横屏全屏按整个视口适配（工具条悬浮不占高），画面高度吃满、
  // 黑边只出现在左右比例差处；旧布局工具条占高时高度被卡小（914×297 只剩 475 宽）
  it('横屏视口下画面高度吃满全屏', () => {
    const r = fitRect(914, 411, 1440, 900)
    expect(r.h).toBe(411)
    expect(r.w).toBeCloseTo(657.6)
    expect(r.x).toBeCloseTo((914 - 657.6) / 2)
    expect(r.y).toBe(0)
  })
  it('横屏视口下点按落点往返还原正确', () => {
    // 区域 = 横屏 fit 矩形（657.6×411），放大 1.5 倍带平移时画面点↔区域点互逆
    const w = 657.6
    const h = 411
    const pan = clampPan(w, h, 1.5, 40, -20)
    const p = framePointToView(w, h, 1.5, pan.panX, pan.panY, 0.25, 0.75)
    const back = viewPointToFrame(w, h, 1.5, pan.panX, pan.panY, p.x, p.y)
    expect(back.nx).toBeCloseTo(0.25)
    expect(back.ny).toBeCloseTo(0.75)
    // z=1 时区域中心即画面中心
    const c = viewPointToFrame(w, h, 1, 0, 0, w / 2, h / 2)
    expect(c.nx).toBeCloseTo(0.5)
    expect(c.ny).toBeCloseTo(0.5)
  })
})

describe('clampZoom', () => {
  it('钳在 [0.5, 2]', () => {
    expect(clampZoom(0.1)).toBe(ZOOM_MIN)
    expect(clampZoom(9)).toBe(ZOOM_MAX)
    expect(clampZoom(1.25)).toBe(1.25)
  })
})

describe('zoomDisplayRect + clampPan', () => {
  it('z=1 无平移即区域本身', () => {
    expect(zoomDisplayRect(AW, AH, 1, 0, 0)).toEqual({ x: 0, y: 0, w: AW, h: AH })
  })
  it('z=2 居中时左上角为负（裁剪态）', () => {
    expect(zoomDisplayRect(AW, AH, 2, 0, 0)).toEqual({ x: -200, y: -125, w: 800, h: 500 })
  })
  it('z=0.5 居中时四周留黑', () => {
    expect(zoomDisplayRect(AW, AH, 0.5, 0, 0)).toEqual({ x: 100, y: 62.5, w: 200, h: 125 })
  })
  it('z=1 平移恒钳为 0', () => {
    expect(clampPan(AW, AH, 1, 80, -40)).toEqual({ panX: 0, panY: 0 })
  })
  it('z=2 平移上限 = 尺寸差一半，画面始终盖满区域', () => {
    const p = clampPan(AW, AH, 2, 9999, -9999)
    expect(p).toEqual({ panX: 200, panY: -125 })
    const d = zoomDisplayRect(AW, AH, 2, p.panX, p.panY)
    expect(d.x).toBeGreaterThanOrEqual(-d.w + AW) // 右缘不露白
    expect(d.x).toBeLessThanOrEqual(0)
    expect(d.y + d.h).toBeGreaterThanOrEqual(AH)
  })
  it('z=0.5 平移上限让画面始终留在区域内', () => {
    const p = clampPan(AW, AH, 0.5, 9999, 9999)
    expect(p).toEqual({ panX: 100, panY: 62.5 })
    const d = zoomDisplayRect(AW, AH, 0.5, p.panX, p.panY)
    expect(d.x).toBeGreaterThanOrEqual(0)
    expect(d.y + d.h).toBeLessThanOrEqual(AH)
  })
})

describe('viewPointToFrame / framePointToView（坐标逆变换）', () => {
  it('z=1 时区域四角即画面四角', () => {
    expect(viewPointToFrame(AW, AH, 1, 0, 0, 0, 0)).toEqual({ nx: 0, ny: 0 })
    expect(viewPointToFrame(AW, AH, 1, 0, 0, AW, AH)).toEqual({ nx: 1, ny: 1 })
    expect(viewPointToFrame(AW, AH, 1, 0, 0, 200, 125)).toEqual({ nx: 0.5, ny: 0.5 })
  })
  it('z=2 居中：区域中心仍是画面中心，区域左上角是画面 (0.25, 0.25)', () => {
    expect(viewPointToFrame(AW, AH, 2, 0, 0, 200, 125)).toEqual({ nx: 0.5, ny: 0.5 })
    const c = viewPointToFrame(AW, AH, 2, 0, 0, 0, 0)
    expect(c.nx).toBeCloseTo(0.25)
    expect(c.ny).toBeCloseTo(0.25)
  })
  it('z=2 带平移：给定缩放/平移，Mac 坐标按逆变换正确还原', () => {
    // 平移到右下极限：画面左上角与区域左上角对齐 → 区域 (0,0) = 画面 (0,0)
    const pan = clampPan(AW, AH, 2, 9999, 9999)
    expect(pan).toEqual({ panX: 200, panY: 125 })
    expect(viewPointToFrame(AW, AH, 2, pan.panX, pan.panY, 0, 0)).toEqual({ nx: 0, ny: 0 })
    // 区域右下角此时落在画面 (0.5, 0.5)
    const br = viewPointToFrame(AW, AH, 2, pan.panX, pan.panY, AW, AH)
    expect(br.nx).toBeCloseTo(0.5)
    expect(br.ny).toBeCloseTo(0.5)
  })
  it('往返一致：任意缩放/平移下 frame∘view = 恒等', () => {
    for (const [z, px, py] of [[1, 0, 0], [2, 120, -60], [0.5, 30, 20], [1.6, -45, 33]] as const) {
      const pan = clampPan(AW, AH, z, px, py)
      for (const [x, y] of [[0, 0], [123, 45], [AW, AH], [200, 125]] as const) {
        const f = viewPointToFrame(AW, AH, z, pan.panX, pan.panY, x, y)
        const back = framePointToView(AW, AH, z, pan.panX, pan.panY, f.nx, f.ny)
        expect(back.x).toBeCloseTo(x)
        expect(back.y).toBeCloseTo(y)
      }
    }
  })
  it('z=0.5 信箱区点位映射到画面外（<0），供发送方钳制', () => {
    const f = viewPointToFrame(AW, AH, 0.5, 0, 0, 0, 0)
    expect(f.nx).toBeLessThan(0)
    expect(f.ny).toBeLessThan(0)
  })
})

describe('pinchTransform', () => {
  it('焦点不动、以中心为锚放大，中心画面点不动', () => {
    const r = pinchTransform(AW, AH, 1, 0, 0, 200, 125, 200, 125, 2)
    expect(r.z).toBe(2)
    expect(r.panX).toBeCloseTo(0)
    expect(r.panY).toBeCloseTo(0)
    const f = viewPointToFrame(AW, AH, r.z, r.panX, r.panY, 200, 125)
    expect(f.nx).toBeCloseTo(0.5)
    expect(f.ny).toBeCloseTo(0.5)
  })
  it('焦点不动、以左上角为锚放大到 2x：该角画面点 (0,0) 保持在原位', () => {
    const r = pinchTransform(AW, AH, 1, 0, 0, 0, 0, 0, 0, 2)
    const f = viewPointToFrame(AW, AH, r.z, r.panX, r.panY, 0, 0)
    expect(f.nx).toBeCloseTo(0)
    expect(f.ny).toBeCloseTo(0)
  })
  it('倍率不变、焦点平移 +40px：画面跟手平移 +40（双指拖动）', () => {
    const r = pinchTransform(AW, AH, 2, 0, 0, 200, 125, 240, 125, 2)
    expect(r.z).toBe(2)
    expect(r.panX).toBeCloseTo(40)
    expect(r.panY).toBeCloseTo(0)
    // 锚点画面坐标 (0.5, 0.5) 仍落在新焦点 (240,125) 处
    const f = viewPointToFrame(AW, AH, r.z, r.panX, r.panY, 240, 125)
    expect(f.nx).toBeCloseTo(0.5)
    expect(f.ny).toBeCloseTo(0.5)
  })
  it('倍率被钳制，平移不越界', () => {
    const r = pinchTransform(AW, AH, 1, 0, 0, 399, 249, 399, 249, 10)
    expect(r.z).toBe(ZOOM_MAX)
    const d = zoomDisplayRect(AW, AH, r.z, r.panX, r.panY)
    expect(d.x).toBeLessThanOrEqual(0)
    expect(d.x + d.w).toBeGreaterThanOrEqual(AW)
  })
  it('缩小到 0.5 后画面回到区域内', () => {
    const r = pinchTransform(AW, AH, 2, 100, 50, 200, 125, 200, 125, 0.5)
    expect(r.z).toBe(0.5)
    const d = zoomDisplayRect(AW, AH, r.z, r.panX, r.panY)
    expect(d.x).toBeGreaterThanOrEqual(0)
    expect(d.y).toBeGreaterThanOrEqual(0)
    expect(d.x + d.w).toBeLessThanOrEqual(AW)
    expect(d.y + d.h).toBeLessThanOrEqual(AH)
  })
})

describe('nextScreenFs 全屏状态机', () => {
  const on = { autoEnabled: true, live: true }
  it('手动进入只在有画面时', () => {
    expect(nextScreenFs('off', 'enterManual', on)).toBe('manual')
    expect(nextScreenFs('off', 'enterManual', { autoEnabled: true, live: false })).toBe('off')
  })
  it('旋转进全屏需 auto 开关开 + 有画面', () => {
    expect(nextScreenFs('off', 'rotatedLandscape', on)).toBe('auto')
    expect(nextScreenFs('off', 'rotatedLandscape', { autoEnabled: false, live: true })).toBe('off')
    expect(nextScreenFs('off', 'rotatedLandscape', { autoEnabled: true, live: false })).toBe('off')
  })
  it('auto 态转回竖屏自动退出；manual 态不受旋转影响', () => {
    expect(nextScreenFs('auto', 'rotatedPortrait', on)).toBe('off')
    expect(nextScreenFs('manual', 'rotatedPortrait', on)).toBe('manual')
    expect(nextScreenFs('manual', 'rotatedLandscape', on)).toBe('manual')
  })
  it('exit / sessionEnded 任何态回 off', () => {
    expect(nextScreenFs('manual', 'exit', on)).toBe('off')
    expect(nextScreenFs('auto', 'exit', on)).toBe('off')
    expect(nextScreenFs('auto', 'sessionEnded', on)).toBe('off')
    expect(nextScreenFs('manual', 'sessionEnded', on)).toBe('off')
  })
})

describe('orientationRequest', () => {
  it('全屏中锁横屏', () => {
    expect(orientationRequest('manual', true, true)).toBe('landscape')
    expect(orientationRequest('auto', true, false)).toBe('landscape')
  })
  it('非全屏 + 有画面 + 自动开关开 → user（等物理旋转）', () => {
    expect(orientationRequest('off', true, true)).toBe('user')
  })
  it('其余回 default 不干预', () => {
    expect(orientationRequest('off', true, false)).toBe('default')
    expect(orientationRequest('off', false, true)).toBe('default')
  })
})

describe('「横过来自动全屏」本机偏好', () => {
  it('缺省开；存 0 关、存 1 开', () => {
    localStorage.clear()
    expect(loadAutoFullscreenPref()).toBe(true)
    saveAutoFullscreenPref(false)
    expect(loadAutoFullscreenPref()).toBe(false)
    saveAutoFullscreenPref(true)
    expect(loadAutoFullscreenPref()).toBe(true)
  })
})
